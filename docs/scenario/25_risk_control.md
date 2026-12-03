---
description: 事前事中事后、决策接口超时与失败策略、规则与名单热更新、滑动窗口特征、设备指纹与团伙图谱、处置手段、误杀度量
---

# 风控系统

> 前置阅读：[限流与过载保护](/high-avail/7_rate_limiting)、[规则引擎与告警](/iot/3_platform/6_rule_engine)、[时间、水位线与窗口](/flink/3_time_window)

风控在登录、领券、下单、提现等关键动作上判断请求是否可信，决定放行、验证还是拦截。本篇讲三段式架构、规则与名单、实时特征、团伙识别与误杀度量，基线为 Redis 8、Flink 2.2。

---

## 一、需求与挑战

### 1、要防什么

| 场景 | 典型攻击 | 损失 |
|------|------|------|
| 注册 | 接码平台批量注册、模拟器养号 | 本身不亏钱，是后面薅羊毛、刷单、引流的原料 |
| 登录 | 撞库、暴力破解、盗号 | 用户资产被盗、客诉，见 [认证与登录 · 限流、锁定与撞库](/security/1_authentication#_4、限流、锁定与撞库) |
| 营销 | 羊毛党批量领券、刷抽奖、刷新人礼 | 营销预算被少数人拿走，真实用户领不到 |
| 交易 | 盗卡支付、套现、刷单炒信、恶意退款 | 直接资金损失、渠道拒付罚金 |
| 内容 | 广告、引流、刷评论刷赞 | 社区质量下降、监管风险 |
| 提现与转账 | 盗号后转出、洗钱 | 资金出站后很难追回 |

秒杀、优惠券、抽奖、评论、售后各自的防刷手段已经写在 [秒杀 · 接入层：静态化、防刷与限流](./11_seckill#三、接入层-静态化、防刷与限流)、[优惠券和营销 · 防刷](./5_coupon#五、防刷)、[抽奖 · 防刷](./13_lottery#七、防刷)、[评论系统 · 防刷与风控](./16_comment#十、防刷与风控)、[售后与退款 · 防刷](./9_after_sale#八、防刷)。本篇讲的是它们背后共用的那个风控服务。

### 2、非功能要求

| 维度 | 要求 | 为什么 |
|------|------|------|
| 延迟 | 同步决策 P99 ≤ 50 ms | 它串在登录、下单的主链路上，慢多少业务就慢多少 |
| 可用性 | 风控故障不能拖垮业务 | 每个场景要有明确的失败策略，不能一律放行或一律拒绝 |
| 可审计 | 每一次决策都能回答「为什么」 | 客诉、申诉、监管问询、策略复盘都要查当时的特征和命中规则 |
| 迭代速度 | 新规则分钟级上线 | 攻击手法按天变，发版周期跟不上 |
| 准确 | 误杀与漏放都要可度量 | 拦错一个正常用户的代价，经常比放过一个坏人还高 |

### 3、挑战

- **对抗性**：攻击者会反复试探阈值，拦截时返回的信息越具体，对方调整得越快
- **实时特征**：「同一设备 1 小时内登录过几个账号」要在请求到来的几毫秒内算出来
- **团伙**：每个账号单独看都正常，200 个账号共用 3 台设备、同一个收货地址才是异常
- **标签滞后**：盗卡的拒付要几周后才到，策略效果不能当天下结论，见第七节

---

## 二、整体架构：事前、事中、事后

![风控系统：事前、事中、事后](../assets/scenario/risk-control-arch.svg)

| 阶段 | 做什么 | 时效 |
|------|------|------|
| 事前 | 名单、设备指纹、长窗口特征与团伙分提前算好写进 Redis；规则在策略平台编写、回放、灰度 | 分钟到天 |
| 事中 | 业务同步调用决策服务：查名单 → 取特征 → 跑规则 → 给结论，同时累加实时计数 | 几十毫秒 |
| 事后 | 决策日志和业务结果（支付成功、退款、投诉）进 Kafka，Flink 算实时特征，离线做回放、团伙挖掘、人审，结果回流成名单和规则 | 秒到天 |

**事中只读不算**：凡是能提前算好的都放到事前和事后，同步路径只做查表和简单计数，这是延迟能压到几十毫秒的前提。

### 1、决策接口

```http
POST /risk/v1/decide
{
  "requestId": "r-20261203-8f2a",          // 幂等与审计关联
  "scene": "WITHDRAW",                      // 场景决定用哪套策略、超时多少、失败怎么办
  "userId": 10086,
  "deviceToken": "dt.eyJ...",               // 客户端 SDK 上报后服务端签发，见第五节
  "ip": "203.0.113.24",
  "ext": {"amount": 500000, "cardId": "c-91"}   // 场景相关字段，金额单位为分
}

200 OK
{
  "decision": "REVIEW",                     // PASS / CHALLENGE / REVIEW / REJECT
  "actions": ["DELAY_SETTLE"],              // 处置建议，由业务执行
  "reasonCode": "WD_NEW_DEVICE",            // 只给业务和客服看，不透给最终用户
  "degraded": false
}
```

风控只给结论，**处置由业务执行**：弹验证码、转人审、延迟到账都是业务自己的流程，风控不反向调用业务接口，两边的依赖只有这一个接口。

### 2、延迟预算

以 P99 50 ms 为目标拆分决策服务内部的耗时：

| 步骤 | 预算 | 做法 |
|------|------|------|
| 解析、校验设备令牌 | 1–2 ms | 本地验签，不查库 |
| 名单 + 特征读取 | 5–10 ms | 一次 pipeline 把名单、计数、团伙分全部读回来 |
| 实时计数写入 | 2–5 ms | 与读取合并成同一批 Lua 调用 |
| 规则执行 | 2–5 ms | 规则预先编译，内存里执行 |
| 模型打分（可选） | 10–20 ms | 独立子超时，超时只用规则结论 |
| 写审计日志 | 0 ms | 异步，不在响应路径上 |

调用方的超时设成略大于风控 P99（如 80 ms），**不重试**：重试只会让业务更慢，还会把一次故障放大成两倍流量。超时、隔离与熔断的通用做法见 [超时、重试与隔离](/high-avail/4_timeout_retry_bulkhead) 和 [熔断](/high-avail/5_circuit_breaking)。

### 3、失败策略：按场景决定放行还是拒绝

风控超时、报错或被熔断时返回什么，是每个场景的配置，不是全局开关。判断依据只有一条：**错放的损失能不能追回，与错拦的代价相比哪个大**。

| 场景 | 风控不可用时 | 理由 |
|------|------|------|
| 浏览、搜索、评论、点赞 | 放行（fail-open），事后补扫 | 损失小且可撤回，评论可以删；拦下所有正常用户等于服务故障 |
| 注册 | 放行，账号打「未经风控」标记，恢复后补扫 | 注册本身不亏钱；新人权益延迟到补扫后发放 |
| 登录 | 降级为加验证：常用设备放行，新设备要短信或验证码 | 全放行等于给撞库开门，全拒绝等于全站登录故障 |
| 领券、抽奖 | 按中风险处理：加验证码，或只出兜底奖 | 和 [优惠券和营销 · 防刷](./5_coupon#五、防刷) 的做法一致 |
| 下单、支付 | 小额放行，超过阈值的大额转人审 | 交易链路不能停，大额才值得多一步 |
| 提现、转账、改绑手机或银行卡 | 拒绝或挂起延后处理（fail-closed） | 资金一旦出站很难追回，晚几小时到账的代价远小于被盗转 |

业务侧的封装：

```java
public RiskDecision decide(RiskRequest req) {
    SceneConfig scene = sceneConfigs.get(req.scene());          // 超时、兜底结论都按场景配置
    try {
        return riskClient.decideAsync(req)                      // 返回 CompletableFuture<RiskDecision>
                .orTimeout(scene.timeoutMs(), TimeUnit.MILLISECONDS)
                .join();
    } catch (CompletionException e) {                           // 超时、网络错误、熔断打开都走这里
        RiskDecision fallback = scene.fallbackDecision().degraded();   // PASS / CHALLENGE / REVIEW / REJECT
        degradeLog.record(req, fallback, e.getCause());         // 记下降级的请求，恢复后补扫
        return fallback;
    }
}
```

`degraded` 标记会一路带进审计日志：恢复后按它把降级期间放行的请求拉出来补扫，命中的账号补做处置。整个风控也要有一个人工降级开关，规则出 bug 导致大面积误拦时，一键切到各场景的兜底结论，开关的做法见 [降级](/high-avail/6_degradation)。

### 4、审计日志

每一次决策都写一条，包括降级的和只陪跑不生效的规则命中：

```json
{
  "requestId": "r-20261203-8f2a",
  "scene": "WITHDRAW",
  "subject": {"userId": 10086, "deviceId": "d-7c1e", "ip": "203.0.113.24"},
  "features": {"withdraw_cnt_24h": 3, "device_accts_7d": 1, "gang_score": 0},
  "hits": [{"rule": "R_WD_NEW_DEVICE", "version": 4, "action": "REVIEW", "shadow": false}],
  "ruleSnapshot": 1287,
  "decision": "REVIEW",
  "degraded": false,
  "costMs": 18,
  "ts": "2026-12-03T10:15:30.123+08:00"
}
```

- **记特征值本身**，而不是只记命中了哪条规则：事后回放新规则、解释「为什么拦我」都要用当时的值，事后重算的特征已经变了
- **记规则版本**：同一条规则改过阈值后，旧的审计记录仍能对上当时的版本
- **异步写**：先进进程内队列，再批量发 Kafka；发送失败落本地文件、后台补传，审计不能阻塞决策
- 手机号、身份证、银行卡只存哈希或脱敏值，见 [字段级加密与数据脱敏](/security/7_data_security_masking)；明细进 [ClickHouse](/nosql/6_clickhouse) 按天分区，热数据保留 30 天，冷数据按合规要求归档

---

## 三、规则引擎与名单

### 1、规则怎么表达

规则 = 条件 + 动作 + 分数，条件只能引用两类变量：特征 `f.*` 和名单 `l.*`。

```json
{
  "ruleCode": "R_LOGIN_DEVICE_MULTI_ACCT",
  "scene": "LOGIN",
  "version": 7,
  "condition": "f.device_login_accts_1h >= 5 && !l.white_device",
  "action": "CHALLENGE",
  "score": 40,
  "stage": "GRAY",
  "grayPercent": 10
}
```

条件由运营在策略平台上填写，执行时必须限制能力：不能调任意 Java 方法、不能死循环。首选 CEL，其次是开启沙箱的 AviatorScript，各引擎的对比见 [规则引擎与告警 · 表达式引擎选型](/iot/3_platform/6_rule_engine#_1、表达式引擎选型)。规则之间有复杂推理关系时才考虑 Drools。

一个场景的多条规则合成一个结论，有两种方式：

| 方式 | 做法 | 适合 |
|------|------|------|
| 最严动作 | 命中的规则里取最严的动作：REJECT > REVIEW > CHALLENGE > PASS | 规则少、每条都是硬条件 |
| 打分 | 命中规则的分数相加，再按区间映射：0–39 放行、40–69 验证、70–89 人审、90 以上拒绝 | 规则多、单条信号弱，要叠加判断 |

实践中两种并用：名单类、硬限额类规则直接给动作，其余规则累加分数。规则存在 MySQL 的规则表里，`(rule_code, version)` 唯一，每次修改都新增一个版本行、不原地更新，审计记录里的 `rule + version` 永远能找到当时的条件。

### 2、热更新

规则只有几百到几千条，全部加载进内存、预先编译。发布时策略平台写库并递增全局快照版本号，再通过 MQ 广播或配置中心通知各实例拉取：

```java
public class RuleEngine {

    private volatile RuleSnapshot current;               // 快照：版本号 + 按场景分组、已编译的规则

    public void reload(long version) {
        RuleSnapshot next = RuleSnapshot.compile(ruleRepo.loadActive(), version); // 有一条编译失败就整体失败
        current = next;                                  // 原子替换引用，进行中的决策不受影响
    }

    public Decision decide(RiskContext ctx) {
        RuleSnapshot snap = current;                     // 一次决策只读这一份快照
        Decision d = snap.evaluate(ctx);
        return d.withSnapshotVersion(snap.version());    // 版本号写进审计日志
    }
}
```

- 编译失败时保留旧快照并告警，不能让一条写错的规则把整个场景清空
- 实例启动时先加载完规则再接流量；广播丢失由定时比对版本号兜底
- 规则缓存、按作用域建索引、广播通知的完整实现见 [规则引擎与告警 · 规则缓存与热更新](/iot/3_platform/6_rule_engine#六、规则缓存与热更新)；Flink 作业里的规则用广播流下发，见 [状态与容错 · Broadcast State](/flink/4_state_checkpoint#_2、broadcast-state)

### 3、灰度与陪跑

一条新规则的生命周期：**草稿 → 回放 → 陪跑 → 灰度 → 全量**。回放用历史数据离线评估，在第七节展开；陪跑和灰度是线上机制：

- **陪跑（SHADOW）**：规则照常执行，命中只写进审计日志（`shadow: true`），不参与结论。用来看真实流量下的命中量和命中了谁
- **灰度（GRAY）**：按主体哈希取一部分用户生效，同一用户每次落在同一侧，结论不会忽左忽右

```java
boolean inGray(RuleDef rule, String subjectId) {
    // String.hashCode 由 Java 规范定义，跨实例结果一致；拼上 ruleCode，不同规则的灰度人群互相独立
    return Math.floorMod((rule.code() + ":" + subjectId).hashCode(), 100) < rule.grayPercent();
}
```

### 4、黑白灰名单

| 名单 | 命中后 | 例子 | 注意 |
|------|------|------|------|
| 黑名单 | 直接拒绝或只给最低权益 | 确认的欺诈账号、团伙设备、接码平台号段 | 必须带来源、原因和过期时间 |
| 白名单 | 跳过部分规则 | 内部测试账号、已核实的大客户 | 只跳过误杀率高的规则，不跳过全部：白名单账号也会被盗 |
| 灰名单 | 加强校验、进入观察 | 被举报待核实、关联过黑名单设备 | 定期复核，转黑或移除 |

名单的维度有用户、设备、IP、手机号、身份证哈希、银行卡哈希、收货地址哈希。存储上每条一个 key，过期交给 TTL：

```text
SET risk:list:black:device:d-7c1e '{"src":"gang-job","reason":"团伙设备","by":"system"}' EX 2592000
```

- 一次决策要查五六个维度，用 pipeline 一次往返读回；Cluster 下这些 key 落在不同槽，不能用一个 `MGET`
- **名单必须会过期**：IP 会被回收重新分配，手机号会二次放号，永久黑名单会让误杀越积越多
- 机房 IP 段、代理出口这类按网段的名单，加载进本地内存按起始地址排序，二分查找，不逐个 IP 写 Redis
- 布隆过滤器有误判，只能用于灰名单（命中后加强校验），不能直接拒绝

---

## 四、实时特征与滑动窗口计数

### 1、特征长什么样

风控特征大多是「维度 × 时间窗 × 聚合」：

| 特征 | 维度 | 窗口 | 聚合 |
|------|------|------|------|
| 同一 IP 注册数 | IP | 10 分钟 | 计数 |
| 同一设备登录过的账号数 | 设备 | 1 小时 / 7 天 | 去重计数 |
| 用户提现次数与金额 | 用户 | 24 小时 | 计数、求和 |
| 同一收货地址关联账号数 | 地址哈希 | 7 天 | 去重计数 |
| 注册到首单的间隔 | 用户 | 跨事件 | 时间差 |

计数在决策时就写入，**被拒绝的请求也要计**：攻击者被拦下后还在重试，这本身就是信号。

### 2、Redis ZSet：精确滑动窗口

每个事件一个成员，分数是时间戳，读之前先删掉窗口外的成员：

```lua
-- KEYS[1] = risk:zw:withdraw:{userId}
-- ARGV[1] = 当前毫秒时间戳  ARGV[2] = 窗口毫秒数  ARGV[3] = 事件 id（成员必须唯一，否则同毫秒的事件会互相覆盖）
local now = tonumber(ARGV[1])
local win = tonumber(ARGV[2])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - win)
redis.call('ZADD', KEYS[1], now, ARGV[3])
redis.call('PEXPIRE', KEYS[1], win)
return redis.call('ZCARD', KEYS[1])
```

结果精确，代价是内存与窗口内事件数成正比。适合频次低、要求准的特征，例如每日提现次数；同一 IP 每秒上百次请求的计数用它就太贵了。时间戳由应用传入，多实例之间几毫秒的时钟偏差对风控阈值没有影响。限流里的同一种写法见 [限流与过载保护 · 分布式限流：Redis + Lua 滑动窗口](/high-avail/7_rate_limiting#五、分布式限流-redis-lua-滑动窗口)。

### 3、分桶计数

把窗口切成固定的桶，例如 1 小时切成 12 个 5 分钟桶，每个桶是 Hash 的一个字段，读取时把最近 12 个桶相加。Redis 7.4 起 Hash 支持字段级过期（`HEXPIRE`），旧桶自己消失：

```lua
-- KEYS[1] = risk:bc:login_ip:{ip}
-- ARGV[1] = 当前桶号（epoch 秒 / 桶长）  ARGV[2] = 桶数 N  ARGV[3] = 桶长秒数
local cur, n, len = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
redis.call('HINCRBY', KEYS[1], cur, 1)
redis.call('HEXPIRE', KEYS[1], n * len + 60, 'FIELDS', 1, cur)
local sum = 0
for i = cur - n + 1, cur do
    local v = redis.call('HGET', KEYS[1], i)
    if v then sum = sum + tonumber(v) end
end
return sum
```

内存只和桶数有关，与事件数无关；误差最多是一个桶：窗口边界每 5 分钟跳一次，「最近 1 小时」实际统计的是最近 55 到 60 分钟。

去重计数用每桶一个 HyperLogLog：写入 `PFADD risk:hll:{d-7c1e}:dev_accts:20261203 10086`，读取时把 7 天的 key 一起传给 `PFCOUNT`，返回的是它们并集的基数（标准误差约 0.81%）。多 key 的 `PFCOUNT` 在 Cluster 下要求同槽，所以设备 id 放在 hash tag `{}` 里。**去重计数不能按天相加**：同一个账号每天都登录，7 天加起来会算成 7 个，必须用并集。HyperLogLog 的原理见 [Redis 基础 · HyperLogLog](/cache/1_redis_base#_2、hyperloglog)，单 key 写入过热时的分片做法见 [计数服务 · 热点计数分片](./17_counter#六、热点计数分片)。

### 4、Flink 窗口

长窗口、多事件源、跨事件的特征交给 Flink，在事后链路里算好，写回 Redis 给决策服务读：

```sql
-- 同一收货地址 7 天内关联的账号数，每小时更新一次
INSERT INTO redis_feature_sink
SELECT addr_hash, window_end, COUNT(DISTINCT user_id) AS accts_7d
FROM TABLE(HOP(TABLE order_events, DESCRIPTOR(event_time), INTERVAL '1' HOUR, INTERVAL '7' DAY))
GROUP BY addr_hash, window_start, window_end;
```

- 滑动窗口里每条数据会进入「窗口长 ÷ 步长」个窗口，上例是 168 个，状态很大；步长更小时改用 `KeyedProcessFunction` 自己维护按天的桶，见 [时间、水位线与窗口 · 窗口类型](/flink/3_time_window#四、窗口类型)
- Flink 的结果有秒级延迟，**算不到当前这一次请求**：同一秒内的爆发只能靠决策时同步写 Redis 计数识别
- 「连续失败 N 次后成功」这类有序模式用 Flink CEP，见 [实战场景 · 实时风控：CEP 识别异常登录](/flink/8_scenarios#二、实时风控-cep-识别异常登录)

### 5、准确与成本怎么取舍

| 做法 | 准确性 | 成本 | 用在哪 |
|------|------|------|------|
| ZSet 滑动窗口 | 精确 | 内存随事件数增长 | 低频、硬限额：提现次数、改绑次数 |
| 分桶 Hash | 误差一个桶 | 固定，每 key 十几个字段 | 高频计数：IP、设备的请求数 |
| 分桶 HyperLogLog | 约 0.81% | 每 key 最多 12 KB，低基数时只有几十到几百字节 | 去重计数：设备关联账号数 |
| Flink 窗口 | 精确或近似，有秒级延迟 | 集群与状态存储 | 长窗口、跨事件、多数据源 |

风控阈值本身就是经验值，计数差几个百分点不会改变结论，所以多数特征选近似的做法。只有直接决定「能不能做」的硬限额（每天最多提现 3 次）要精确，而且业务库里还要再校验一次，不能只信 Redis。

---

## 五、设备指纹与关联图谱

### 1、设备指纹

账号和 IP 都很便宜，设备是黑产成本最高的环节，所以设备识别是风控的基础。

| 环节 | 做法 |
|------|------|
| 采集 | 客户端 SDK 采集系统版本、机型、屏幕、传感器、时区语言；浏览器采集 UA、Canvas、WebGL、字体等 |
| 生成 id | 服务端根据属性生成 deviceId；属性部分变化（系统升级、换浏览器版本）时按相似度匹配回原 id |
| 签发令牌 | 返回服务端签名的 deviceToken，后续请求必须携带；令牌缺失、伪造、与属性对不上，本身就是风险信号 |
| 环境检测 | 模拟器、root / 越狱、改机工具、Hook 框架、群控特征，命中即加分 |
| 系统级证明 | Android 用 Play Integrity API、iOS 用 App Attest 与 DeviceCheck，由系统证明「是正版 App 跑在真实设备上」 |

几个限制要心里有数：Android 10 起普通应用读不到 IMEI、序列号这类不可重置的标识；iOS 读取 IDFA 需要用户授权，IDFV 在同一开发者的 App 全部卸载后会变；Safari、Firefox 都在主动对抗浏览器指纹。设备指纹做不到 100% 稳定，是一个概率信号。采集范围还要符合个人信息保护的「告知同意、最小必要」要求，只采风控用得上的字段。

### 2、关联图谱识别团伙

把账号、设备、手机号、IP、收货地址、银行卡作为节点，「账号用过这台设备」「账号绑定这张卡」作为带时间的边，团伙就是图上异常密集的一块：

| 信号 | 图上的样子 |
|------|------|
| 设备农场 | 一台设备连着几十个账号 |
| 收货地址聚集 | 上百个新账号指向同一个地址或同一栋楼 |
| 资金归集 | 多个账号的钱最终转到同一张卡 |
| 黑名单扩散 | 与已确认的欺诈账号在两跳之内 |

```cypher
// 当前设备两跳之内关联到多少个黑名单账号
MATCH (d:Device {id: $deviceId})<-[:USES]-(:Account)-[:USES]->(:Device)<-[:USES]-(b:Account)
WHERE b.risk = 'BLACK'
RETURN count(DISTINCT b) AS blackNeighbors
```

- **在线不跑图查询**：多跳查询的耗时不稳定，离线（或准实时）用连通分量、社区发现算出每个节点的团伙 id 和团伙分，写进 Redis，同步路径只读这个分数
- 只有提现、大额支付这类低 QPS、高价值的场景，才在严格子超时下做一两跳的在线查询；人审调查时在图上展开看全貌
- **超级节点要剔除**：公共 WiFi、公司出口 IP、快递驿站、学校宿舍地址天然连着成千上万个账号，不处理会把正常用户连成一个大团伙。IP 这类弱关系边的权重要低，或者只在短时间窗内算关联

图数据库的适用场景与选型见 [图数据库概览](/nosql/11_graph_db)，Cypher 与 nGQL 的写法见 [Neo4j 与 NebulaGraph](/nosql/12_neo4j_nebula)。

---

## 六、处置手段

拦截不是唯一的选择。处置按风险分级，越往下用户感知越强：

| 手段 | 做法 | 适合 |
|------|------|------|
| 放行 + 打标 | 照常通过，账号进入观察，后续请求阈值收紧 | 低风险、信号弱 |
| 降权 | 评论仅自己可见、热度权重归零、抽奖只出兜底奖 | 内容与营销：对方不知道自己被识别，不会换号重试 |
| 验证码 / 滑块 | 弹人机校验 | 疑似脚本；只能抬高成本，打码平台可以破解 |
| 二次验证 | 短信、人脸、MFA | 疑似盗号：新设备登录、异地改密 |
| 限额 | 降低单笔和每日额度 | 交易与提现，既不完全拒绝，又控制住最大损失 |
| 延迟到账 | 提现、积分、返现冻结一段时间再到账 | 把「必须当场判断」变成「有几小时到几天事后分析」，到点执行见 [延迟任务](./25_delay_task) |
| 人工审核 | 生成审核案件，审核员看特征、图谱、历史后处理 | 高价值、规则拿不准 |
| 拒绝 / 封禁 | 拒绝本次请求，严重的封号、封设备 | 确认的欺诈 |

- **延迟到账是性价比最高的手段**：大多数异常在几小时内会通过投诉、关联账号被封等方式暴露，资金还没出站就能拦住
- 拒绝时返回笼统的提示（「操作存在风险，请稍后重试」），不告诉对方命中了哪条规则；具体原因只给客服和申诉审核看
- 每个处置都要可撤销：封禁、冻结、降权都记录操作人、原因和到期时间，申诉成功能一键恢复
- 人审结论是最可靠的标签，要回流到样本库，用于下一轮回放与模型训练

---

## 七、误杀与漏放的度量

### 1、怎么量

| 指标 | 定义 | 难点 |
|------|------|------|
| 拦截率 | 被拦截（含验证、人审）的请求占比 | 最容易算，突变通常意味着规则出 bug 或遭遇攻击 |
| 准确率 | 命中的样本里真正是坏人的比例 | 要靠人审、投诉、拒付等标签，标签滞后几天到几周 |
| 召回率 | 坏人里被拦下的比例 | 漏掉的坏人往往没有标签，只能用事后暴露的损失估 |
| 验证码通过率 | 被要求验证的请求里通过的比例 | 正常用户几乎都能通过，通过率高说明误杀多 |
| 申诉成功率 | 申诉后解封的比例 | 直接反映误杀 |

被拒绝的请求看不到「如果放行会怎样」，所以对拦截类规则，**优先用弱处置（验证码、延迟到账）上线**，从通过率和事后暴露情况观察效果，确认准确后再升级为拒绝。

### 2、上线前回放

用审计日志里的历史特征快照重新跑一遍新规则，和已有的标签对比：

```sql
-- ClickHouse：回放结果 replay_hit(replay_id, request_id, rule_code, hit) 关联标签 risk_label(request_id, label)
SELECT
    countIf(r.hit)                              AS hits,
    countIf(r.hit AND l.label = 'FRAUD')        AS hit_fraud,
    countIf(r.hit AND l.label = 'NORMAL')       AS hit_normal,
    countIf(NOT r.hit AND l.label = 'FRAUD')    AS miss_fraud
FROM replay_hit AS r
LEFT JOIN risk_label AS l USING (request_id)
WHERE r.replay_id = 42 AND r.rule_code = 'R_LOGIN_DEVICE_MULTI_ACCT';
```

- 准确率 ≈ `hit_fraud / (hit_fraud + hit_normal)`，召回率 ≈ `hit_fraud / (hit_fraud + miss_fraud)`；没有标签的样本要单独看数量，不能默认是正常用户
- 回放还要看**影响面**：新规则会多拦多少用户、多少交易金额，是否集中在某个渠道或某个地区
- 回放只能用当时记下来的特征。新规则依赖新特征时，要**先上线特征、陪跑积累几天数据，再回放规则**

### 3、观察期与自动熔断

- 陪跑 1–7 天，看命中量和命中样本的抽检结果；灰度按 1% → 10% → 50% → 100% 放量，每一步观察至少一个完整的业务周期（如包含一个晚高峰）
- 每条规则的命中率进监控，和过去 7 天同时段相比突增就告警，见 [指标监控](/observability/2_metrics)
- **规则级自动熔断**：单条规则命中率超过上限（例如登录场景超过 5%），自动降为陪跑只记录，并通知策略负责人。一条阈值写错的规则可能在几分钟内拦下几十万正常用户，靠人发现来不及

### 4、申诉

用户在被拦截、被封禁的页面能直接发起申诉，申诉生成人审案件并带上那次决策的审计记录。申诉成功就解除处置、移出名单，样本标为误杀回流；同一条规则的误杀申诉集中出现时，提醒策略负责人复查。名单自动过期、处置有到期时间，是误杀不累积的兜底。

---

## 八、容量估算

以下为经验量级，只用于粗估，实际以压测为准。假设 **DAU 5000 万，接入风控的关键动作人均每天 6 次**：

**决策 QPS**：5000 万 × 6 = 3 亿次 / 天，平均 3 亿 ÷ 10⁵ ≈ 3000 QPS；大促峰值按 10 倍算，约 3.5 万 QPS。

**决策服务**：单实例按 2000 QPS 估（规则执行 + 一次 Redis pipeline），3.5 万 ÷ 2000 ≈ 18 台，多可用区 1.5 倍冗余约 27 台。

**Redis 访问量**：每次决策读名单约 6 个 key、读特征约 15 个、写计数约 5 次，合计约 25 条命令，峰值 3.5 万 × 25 ≈ 88 万次 / 秒。单分片按 10 万简单命令、Lua 再打折扣计算，按 50% 水位规划需要约 18–20 个主分片。

**Redis 内存**：计数特征按一小时内活跃的用户、设备、IP 合计 1 亿个对象、每个对象 4 个分桶 Hash、每个约 200 字节，约 80 GB；去重特征只给设备做 7 天按天的 HyperLogLog，3000 万设备 × 7 × 约 300 字节（低基数时为稀疏编码）≈ 63 GB；名单与团伙分相比之下很小。总量约 150 GB，分到 20 个主分片每片约 7.5 GB。

**审计日志**：单条约 1.5 KB，3 亿条 / 天 ≈ 450 GB 原始数据；ClickHouse 列存压缩按 5–10 倍估，每天 45–90 GB，保留 180 天约 8–16 TB（单副本）。Kafka 峰值 3.5 万条 / 秒 ≈ 52 MB/s，按每分区几千条 / 秒保守估算，取 16–24 个分区，同时满足下游 Flink 与入库的消费并行度。

峰值系数、冗余与压测方法见 [容量评估与规划](/high-con/8_capacity_planning)。

---

## 小结

- 风控分事前、事中、事后三段：能提前算的放到事前和事后，同步决策只查表和做简单计数，P99 才能压在几十毫秒
- 决策接口只给结论，处置由业务执行；调用方设短超时、不重试，失败时按场景走兜底结论：浏览评论放行、登录加验证、提现转账拒绝或挂起，降级的请求打标事后补扫
- 每一次决策都写审计日志，记特征值、规则版本和结论，异步发送不阻塞决策；它同时是回放和申诉的数据来源
- 规则用受限表达式（CEL、沙箱 Aviator）描述，按版本只增不改，整份快照编译后原子替换；上线走回放、陪跑、灰度、全量
- 名单分黑白灰，必须带来源和过期时间；白名单只跳过部分规则，布隆过滤器只用于灰名单
- 实时特征按准确与成本取舍：硬限额用 ZSet 精确窗口并在业务库复核，高频计数用分桶 Hash，去重用 HyperLogLog 求并集，长窗口与跨事件交给 Flink 写回 Redis
- 设备指纹是概率信号，配合系统级证明使用；团伙识别在图上离线算出团伙分，在线只读分数，注意剔除超级节点
- 处置要分级、可撤销，延迟到账把同步判断变成事后判断；拦截类规则先用弱处置上线，靠验证码通过率、申诉和人审标签度量误杀，规则命中率突增自动降为陪跑

## 参考资料

- OWASP Automated Threats to Web Applications：[https://owasp.org/www-project-automated-threats-to-web-applications/](https://owasp.org/www-project-automated-threats-to-web-applications/)
- Redis Sorted Sets：[https://redis.io/docs/latest/develop/data-types/sorted-sets/](https://redis.io/docs/latest/develop/data-types/sorted-sets/)
- Redis HyperLogLog：[https://redis.io/docs/latest/develop/data-types/probabilistic/hyperloglogs/](https://redis.io/docs/latest/develop/data-types/probabilistic/hyperloglogs/)
- Redis HEXPIRE：[https://redis.io/docs/latest/commands/hexpire/](https://redis.io/docs/latest/commands/hexpire/)
- Flink Windows：[https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/)
- Flink Broadcast State Pattern：[https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/fault-tolerance/broadcast_state/](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/fault-tolerance/broadcast_state/)
- CEL（Common Expression Language）：[https://cel.dev/](https://cel.dev/)
- Android Play Integrity API：[https://developer.android.com/google/play/integrity](https://developer.android.com/google/play/integrity)
- Apple DeviceCheck 与 App Attest：[https://developer.apple.com/documentation/devicecheck](https://developer.apple.com/documentation/devicecheck)
- W3C Mitigating Browser Fingerprinting in Web Specifications：[https://www.w3.org/TR/fingerprinting-guidance/](https://www.w3.org/TR/fingerprinting-guidance/)

> 下一篇：[海量数据架构选型](./26_big_data) —— 存储扩展、深分页与预计算、日志链路与 ES 写入、Flink 实时聚合、HyperLogLog UV 统计
