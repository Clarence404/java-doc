---
description: 按时段切片的号源模型、放号与抢号、虚拟排队与放行速率、爽约与候补递补、防黄牛、到点提醒、容量估算
---

# 排队与预约

> 前置阅读：[库存扣减与防超卖](./6_inventory)、[秒杀](./11_seckill)、[延迟任务](./25_delay_task)

预约把医生、餐桌、窗口的服务能力按时段切成号源分给用户，比商品库存多了到点作废、放号洪峰和爽约。本篇讲号源建模、放号抢号、虚拟排队、爽约候补与防黄牛，基线为 MySQL 8.4、Redis 8。

---

## 一、需求与挑战

### 1、典型场景

| 场景 | 号源是什么 | 特点 |
|------|------|------|
| 医院挂号 | 医生 × 日期 × 时段，每个时段若干个号 | 每天固定时间放未来第 N 天的号，专家号几秒约满；实名就诊，有退号截止时间 |
| 餐厅订位 | 桌型 × 日期 × 用餐时段 | 容量按桌算不按人算；周末晚市集中，爽约直接损失营业额 |
| 政务预约 | 办事大厅窗口 × 事项 × 时段 | 同一事项每人限约一次；量不大，但月初、政策变更后会集中 |
| 新品抢购排队 | 首发批次的购买资格 | 先登记或排队拿资格，再限时下单；本质是一个只开一次的号源 |

### 2、挑战

| 挑战 | 说明 |
|------|------|
| 放号洪峰 | 号源在固定时刻同时开放，流量是平时的几十到上百倍，而且集中在少数热门资源上 |
| 不可超约 | 多约出去的号意味着现场排长队、医生加班，不能靠事后退款解决 |
| 到点作废 | 时段开始后剩余的号就没用了，不能结转，也不能再被约走 |
| 公平 | 先到先得要真的按先后，不能谁刷得快谁赢；手动用户和脚本要拉开差距 |
| 爽约 | 号被占了人却不来，有限的服务能力被浪费 |
| 黄牛 | 脚本抢号再加价转卖，或者「退号—再约」点对点倒手 |

---

## 二、整体架构

| 组件 | 职责 |
|------|------|
| 号源服务 | 排班模板、号源生成、停诊加号，放号前把号源预热到 Redis |
| 排队服务 | 虚拟等候室：发排队令牌、回答排队进度、按速率放行、换发放行凭证 |
| 预约服务 | 校验放行凭证与资格，扣号建单、取消改约、签到、候补递补 |
| Redis | 余号与限约的原子判断（只做加速，丢失后可从 MySQL 重建）、排队序号与放行水位 |
| MySQL | 号源与预约单的权威数据，所有扣号最终都落在条件更新上 |
| MQ / 延迟任务 | 取消后的回流与候补匹配、爽约判定、到点提醒 |
| 风控服务 | 实名校验结果、设备与行为评分，在入队和提交两处调用 |

平时流量不大，用户直接访问预约服务；只有放号前后才打开等候室，让请求先排队再按下游容量放进来。

---

## 三、预约名额建模：按时段切片的号源

### 1、号源和库存的异同

号源扣减的骨架和商品库存一样：判断和扣减必须是一条原子的条件更新，各种做法的对比见 [库存扣减与防超卖 · 防超卖](./6_inventory#六、防超卖)；付费挂号的预占、支付确认、超时释放也和 [库存扣减与防超卖 · 预占与释放](./6_inventory#五、预占与释放) 完全相同。不同的地方都来自「号源和时间绑定」：

| 维度 | 商品库存 | 号源 |
|------|------|------|
| 时间 | 不过期，今天卖不完明天接着卖 | 属于某天某个时段，时段开始后作废 |
| 补货 | 可以入库 | 产能固定，医生一天只能看这么多人，只能临时加号 |
| 超卖的代价 | 缺货退款，用户损失有限 | 现场排队、服务质量下降，所以不可超约 |
| 用户维度限制 | 每人限购几件 | 按实名主体限约：同一人同一医生同一天一个号、同时持有不超过 N 个 |
| 释放 | 关单、退款回补 | 退号截止前取消回补；爽约不回补，时段已经过了 |
| 热点 | 单个爆款 SKU | 少数专家、热门时段，但每个热门资源的号很少（几十个） |

### 2、表结构

```sql
-- 号源：一个资源一天一个时段一行
CREATE TABLE booking_slot (
  slot_id          BIGINT PRIMARY KEY,
  resource_id      BIGINT NOT NULL,           -- 医生 / 桌型 / 办事窗口
  slot_date        DATE NOT NULL,
  start_time       TIME NOT NULL,
  end_time         TIME NOT NULL,
  capacity         INT NOT NULL,              -- 本时段可约数，加号减号改这里
  booked           INT NOT NULL DEFAULT 0,    -- 已约数，取消且无人递补时减回
  release_at       DATETIME(3) NOT NULL,      -- 放号时间
  stop_at          DATETIME(3) NOT NULL,      -- 停止预约时间
  cancel_deadline  DATETIME(3) NOT NULL,      -- 退号截止时间
  status           VARCHAR(16) NOT NULL,      -- OPEN / SUSPENDED（停诊）
  UNIQUE KEY uk_resource_time (resource_id, slot_date, start_time),
  CONSTRAINT chk_booked CHECK (booked >= 0 AND booked <= capacity)
);

-- 预约单
CREATE TABLE booking (
  id           BIGINT PRIMARY KEY,
  booking_no   VARCHAR(32) NOT NULL,          -- 提交时生成的幂等号
  slot_id      BIGINT NOT NULL,
  person_id    BIGINT NOT NULL,               -- 实名主体：就诊人 / 办事人
  user_id      BIGINT NOT NULL,               -- 操作账号，一个账号可以绑定几个就诊人
  seq_no       INT NULL,                      -- 号序型才有：时段内的就诊序号
  status       VARCHAR(16) NOT NULL,          -- BOOKED / CHECKED_IN / CANCELLED / NO_SHOW
  active_key   VARCHAR(64) NULL,              -- 有效期间 = 实名主体:资源:日期，取消或爽约后置 NULL
  created_at   DATETIME(3) NOT NULL,
  UNIQUE KEY uk_booking_no (booking_no),
  UNIQUE KEY uk_active (active_key),
  KEY idx_slot_status (slot_id, status),
  KEY idx_person (person_id, created_at)
);
```

- **`active_key` 做限约**：「同一人同一医生同一天只能有一个有效预约」交给唯一约束，取消后置 NULL 就能重新约。InnoDB 的唯一索引允许多个 NULL，所以已取消的记录不会互相冲突
- **`CHECK` 兜底**：MySQL 8.0.16 起 `CHECK` 约束会真正执行，任何路径把 `booked` 加到超过 `capacity` 都会报错；减号时如果已约数大于新容量也会被拒绝，这正是想要的
- **号序型**：医院常按序号叫号，每个号有预计就诊时间。这时像座位一样预先给每个号生成一行 `slot_number(slot_id, seq_no, status, booking_no)`，扣号时取序号最小的空号，做法与 [票务：选座与票池](./6_ticketing) 的场次座位一致；餐厅、政务只需要数量，用 `capacity / booked` 就够

### 3、到点作废：在读的时候判断

号源不需要定时任务去把状态改成「已开放」「已截止」，时间窗口直接写进扣号的条件里：

```sql
-- 先插预约单（撞 uk_booking_no 说明是重复提交，撞 uk_active 说明当天已约过）
INSERT INTO booking (id, booking_no, slot_id, person_id, user_id, status, active_key, created_at)
VALUES (?, ?, ?, ?, ?, 'BOOKED', ?, NOW(3));

-- 再扣号：放号后、停约前、未停诊、未约满，四个条件和扣减在同一条语句里
UPDATE booking_slot
SET booked = booked + 1
WHERE slot_id = ? AND status = 'OPEN'
  AND NOW(3) >= release_at AND NOW(3) < stop_at
  AND booked < capacity;
-- 影响 0 行则回滚整个事务；号序型再执行：
-- UPDATE slot_number SET status = 'BOOKED', booking_no = ?
-- WHERE slot_id = ? AND status = 'AVAILABLE' ORDER BY seq_no LIMIT 1;
```

- **时间以数据库为准**：`NOW(3)` 取的是数据库时钟，各应用实例的时钟偏差不会让某台机器提前几秒放号；前端倒计时也要按服务端时间校准
- **先插单再扣号**：并发的重复提交，第二个会在插入时等第一个事务提交后撞唯一键，不会重复扣号，和 [秒杀](./11_seckill) 消费端的顺序一致
- 「能在读的时候判断就不用定时任务」是到点类需求的通用结论，见 [同类问题横向对照 · 到点执行](./2_cross_scenario#六、到点执行)；Redis 里的号源 key 过期时间设到停约时间之后，到点自然消失

### 4、停诊与加号

- **停诊**：号源改为 `SUSPENDED`，之后的扣号条件自然不成立；已约的人由后台任务分批处理：自动退号（付费的原路退款）并发停诊通知，有同科室其他医生余号时推荐改约
- **加号**：`capacity = capacity + n`，同时 `HINCRBY` Redis 余号；加出来的号先给候补，没有候补再公开，规则和取消回流一样
- **改约**：等价于「取消旧号 + 约新号」，在一个事务里先取消（`active_key` 置 NULL）再插新单，新号约不上就整体回滚，旧号保留；同一医生当天改时段时，下文的 Redis 脚本要走跳过「当天已约」判断的改约分支

---

## 四、放号与抢号

### 1、放号的瞬时洪峰

放号时刻的流量有三个特点：

- **读远多于写**：大部分请求是刷新余号，提交预约只占一小部分
- **热点集中但每个热点很小**：几百个医生里只有少数专家被抢，每位专家一个时段只有十几到几十个号，几秒就约满，之后的请求全是无效的
- **用户会反复重试**：报错或者「系统繁忙」会让用户狂点刷新，失败越多流量越大

所以思路和 [秒杀](./11_seckill) 一样是逐层拦截，只多了一层等候室把重试变成排队。

### 2、预热

- **号源提前生成**：按排班模板提前几天生成 `booking_slot`，放号前十几分钟把每个「医生-日期」的余号装进 Redis，每个时段一个字段：`HSET bk:{doctorId:date}:left slotId capacity`
- **余号展示走缓存**：列表页和医生页一次 `HGETALL` 取回整天各时段的余号，实例本地缓存 1 秒；展示有 1 秒延迟没关系，提交时以扣号为准
- **约满标记**：某个时段扣到 0 后，在实例本地记一个约满标记，后续请求不再访问 Redis；有人取消回补时广播清除，标记本身带几秒 TTL 兜底，做法见 [秒杀 · 本地售罄标记](./11_seckill#_4、本地售罄标记)
- **页面与资源**：静态页、医生介绍、排班图放 CDN；放号前扩容实例、预热连接池

### 3、按批放号

把「所有号同一秒开放」拆开，是最便宜的削峰手段：

| 做法 | 说明 |
|------|------|
| 错峰放号 | 不同科室、不同医院放号时间错开，如内科 8:00、外科 8:30 |
| 分批放号 | 同一批号分两次放，如 8:00 放一半、14:00 放另一半，上班时间抢不到的人还有机会 |
| 渠道配额 | 号源按窗口、电话、App、社区转诊划配额，各渠道互不抢；本质是带渠道标记的冻结，见 [库存扣减与防超卖 · 多仓与渠道库存](./6_inventory#_3、多仓与渠道库存) |
| 登记加抽签 | 热门号源（新品首发、限量政务名额）开放一段登记期，结束后抽签决定资格，中签者限时确认；洪峰变成一段时间里的平缓登记，也不再拼手速，抽签过程可验证的做法见 [抽奖 · 定时开奖：让结果可以被验证](./13_lottery#_3、定时开奖-让结果可以被验证) |

### 4、抢号：一个 Lua 脚本判限约并扣号

限约判断和扣余号必须在一个脚本里原子完成，理由同 [秒杀 · 一个 Lua 脚本完成限购与扣减](./11_seckill#_2、一个-lua-脚本完成限购与扣减)：分两次调用会出现「记了已约、号却没扣到」的中间状态。

```lua
-- KEYS[1] = bk:{doctorId:date}:left     Hash：slotId -> 剩余号数
-- KEYS[2] = bk:{doctorId:date}:persons  Set：当天已约过这位医生的实名主体
-- ARGV[1] = slotId  ARGV[2] = personId
-- 返回：>=0 剩余号数；-1 约满；-2 当天已约过；-3 未放号或未预热
local left = redis.call('HGET', KEYS[1], ARGV[1])
if not left then
  return -3
end
if redis.call('SISMEMBER', KEYS[2], ARGV[2]) == 1 then
  return -2
end
left = tonumber(left)
if left <= 0 then
  return -1
end
redis.call('HINCRBY', KEYS[1], ARGV[1], -1)
redis.call('SADD', KEYS[2], ARGV[2])
return left - 1
```

- 余号用 Hash 的字段而不是独立的 key：字段扣到 0 仍然存在，能区分「约满」和「未预热」；一个医生一天的各时段也一次就能读出来展示
- 两个 key 用 `{doctorId:date}` 做 hash tag，保证 Redis Cluster 下在同一个槽；热门专家集中在一个分片上，但他的号很少，约满后请求被本地约满标记挡掉
- 脚本成功后同步执行上一节的建单事务；事务失败就执行回补脚本（`SREM` 成功才 `HINCRBY +1`，可以重复执行），思路同 [秒杀 · 回补脚本](./11_seckill#_3、回补脚本)
- 跨医生的「同时持有不超过 N 个有效预约」无法和单个医生的 key 放在同一个槽，在 Lua 之前按实名主体单独计数预检即可；这条规则偶尔多出一个影响很小，不值得让所有 key 挤进一个槽
- Redis 扣成功、进程在建单前崩溃会少约，靠定时比对 Redis 已约集合与预约单补回，见 [秒杀 · 对账：兜住少卖](./11_seckill#_2、对账-兜住少卖)

预约通常要当场告诉用户约到了哪个时段、第几号，所以建单默认同步完成；Redis 已经把请求挡到不超过号源总数，数据库压力有限。号源总量很大、同步写跟不上时，再改成 [秒杀](./11_seckill) 的 MQ 异步落库，前端显示「处理中」并轮询结果。

### 5、限流

网关按用户、设备、IP 限制刷新余号和提交的频率，查询走缓存阈值放宽，提交阈值按下游扣号能力设置。被限流时不要回「系统繁忙」，那只会让用户立刻重试；放号期间打开等候室，把超出的请求变成排队。限流算法与分层落地见 [限流与过载保护](/high-avail/7_rate_limiting)，一次性令牌、验证码等防刷手段见 [秒杀 · 防刷](./11_seckill#_2、防刷)。

---

## 五、虚拟排队

限流只能拒绝，排队可以让人等。等候室把放号瞬间的几百万请求变成一条有序的队伍，按下游能承受的速度一批批放进来，用户看得到自己排第几、还要等多久。用户侧排队的几种形式见 [异步与削峰 · 用户侧排队](/high-con/4_async_peak_shaving#三、用户侧排队)，这里讲等候室的具体做法。

![虚拟排队与放行](../assets/scenario/reservation-queue.svg)

### 1、排队令牌

用户进入等候室时，服务端用 `INCR queue:{eventId}:seq` 取一个递增序号，签发一个排队令牌：

```java
/** 排队令牌：eventId.userId.seq.expireAt.签名，服务端无状态验签 */
public record QueueTokens(SecretKeySpec key) {          // 密钥放配置中心，定期轮换

    public String issue(long eventId, long userId, long seq, Instant expireAt) {
        String payload = eventId + "." + userId + "." + seq + "." + expireAt.getEpochSecond();
        return payload + "." + sign(payload);
    }

    /** 签名正确、属于当前用户且未过期时返回 seq，否则返回 -1 */
    public long verify(String token, long eventId, long userId) {
        int i = token.lastIndexOf('.');
        if (i < 0) return -1;
        String payload = token.substring(0, i);
        if (!MessageDigest.isEqual(sign(payload).getBytes(StandardCharsets.US_ASCII),      // 常量时间比较
                token.substring(i + 1).getBytes(StandardCharsets.US_ASCII))) return -1;
        String[] f = payload.split("\\.");                   // 验签通过，格式一定是自己签发的
        boolean valid = Long.parseLong(f[0]) == eventId && Long.parseLong(f[1]) == userId
                && Instant.now().getEpochSecond() <= Long.parseLong(f[3]);
        return valid ? Long.parseLong(f[2]) : -1;
    }

    private String sign(String payload) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");           // Mac 不是线程安全的，每次新建
            mac.init(key);
            return Base64.getUrlEncoder().withoutPadding()
                    .encodeToString(mac.doFinal(payload.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }
}
```

- **签名防伪造**：序号写在令牌里，改小一位签名就对不上；验签不查 Redis，轮询再多也不压存储。也可以直接用 HS256 的 JWT，注意事项见 [JWT 令牌机制](/security/1_jwt)
- **绑定用户**：令牌里带 `userId`，验签时和登录态比对，令牌被分享出去别人也用不了
- **一人一个位置**：入队时先 `SET queue:{eventId}:user:{userId} seq NX`，已经排过的直接返回原来的序号，多开页面、反复刷新都不会多占位置，也不会把自己刷到队尾
- **会过期**：令牌有效期覆盖整个排队时段（如 2 小时）；离开再回来，令牌没过期就保留位置
- **开始前到达的人**：如果允许提前进入等候室，开始那一刻按到达先后排会奖励提前挂脚本的人，可以把开始前到达的这批人随机打乱后再发序号，开始之后到达的按先后排

### 2、放行速率按下游容量算

放行器每秒执行一次，把放行水位 `queue:{eventId}:admitted` 往前推进 R。序号不超过水位的用户在下一次轮询时换到一张**放行凭证**（同样是签名令牌，几分钟有效），预约接口只认放行凭证，绕过等候室直接调接口的请求在网关就被拒掉。

R 不是拍脑袋定的，按下游能承受的量反推：

| 量 | 含义 | 示例 |
|------|------|------|
| C | 预约服务能承受的提交量（压测得出，取 70%～80% 作为安全水位） | 10,000 次/秒 |
| k | 每个放进来的人平均提交几次（约满换时段、重试） | 2 |
| R = C ÷ k | 每秒放行人数 | 5,000 人/秒 |

- **闭环调整**：放行凭证有人拿了不用，有人一次就成功，实际负载和估算总有偏差。放行器同时看预约服务的 p99 耗时和错误率，超过阈值就减小 R，恢复后再慢慢加回去；更稳的做法是按「同时在办理的人数」控制，人数上限按 Little 定律由吞吐和平均办理时长算出，见 [限流与过载保护 · 并发数限流与 Little 定律](/high-avail/7_rate_limiting#_1、并发数限流与-little-定律)
- Cloudflare Waiting Room 用的也是这两个量：同时活跃的用户数上限，加每分钟新放进的用户数上限，官方建议活跃数设在源站容量的 75% 左右
- **约满就停**：号源全部约满后停止放行，并在轮询结果里告诉仍在排队的人「已约满，可登记候补」，不要让人白等
- **放行器只能有一个**：多个实例同时推进水位会放进双倍的人；用分布式调度保证单实例执行，水位推进写成 `INCRBY` 一步完成

### 3、排队进度：轮询还是推送

- **前方人数** = 自己的序号 − 放行水位；**预计等待** = 前方人数 ÷ R
- 水位全局只有一个值，各实例本地缓存 1 秒，一次轮询只需要验签和读本地变量，几乎不访问 Redis

| 方式 | 做法 | 适合 |
|------|------|------|
| 轮询 | 响应里带下次轮询间隔，排得越靠后间隔越长（如 3～30 秒），并加随机抖动避免同一时刻集中轮询 | 几十万到几百万人同时排队；无状态、易扩容，是等候室的常见选择 |
| 推送 | SSE 或 WebSocket 长连接，水位变化时推给用户 | 排队人数不多、要求进度实时；几百万条长连接本身就要专门的接入层 |

推送的实现见 [SSE（Server-Sent Events）](/netty/11_sse) 与 [WebSocket](/netty/10_websocket)。即便用推送，也要保留轮询作为断线后的兜底。

### 4、几个容易做错的地方

- **入队本身也是热点**：所有人在同一秒 `INCR` 同一个 key，单个分片扛得住约 10 万次/秒的简单命令；再大就按医院、按科室分成多个队列，每个队列独立放行
- **排队页不能回源**：等候室页面是纯静态的，放 CDN；只有入队和轮询两个接口是动态的
- **放行凭证要限次**：一张凭证在有效期内允许提交几次（换时段要重试），次数记在 Redis 里，防止拿到凭证的脚本无限提交
- **等候室要能降级**：排队服务故障时，按开关直接关闭等候室并把限流阈值调低，而不是把所有人挡在外面

---

## 六、爽约与候补

### 1、取消与爽约

- **取消**：退号截止前可以取消。`UPDATE booking SET status = 'CANCELLED', active_key = NULL WHERE booking_no = ? AND status = 'BOOKED'`，影响 1 行才继续，并在同一事务里写一条「号源回流」事件（本地消息表），由回流消费者决定这个号给候补还是重新开放；提交后从 Redis 的当天已约集合里 `SREM` 这个人，他才能重新约
- **退号截止**：截止后不能在线取消，到时不来就算爽约。截止时间由业务定，医院常见是就诊前一天某个时刻或时段开始前几小时
- **爽约判定**：时段结束（或签到截止）后，把仍是 `BOOKED` 的记为 `NO_SHOW`。同一时段的预约截止时间相同，所以**一个时段一个延迟任务**，而不是一单一个：`UPDATE booking SET status = 'NO_SHOW', active_key = NULL WHERE slot_id = ? AND status = 'BOOKED'`
- **信用规则**：爽约记一条 `no_show_record(person_id, booking_no, occurred_at)`（`booking_no` 唯一，任务重跑不会重复记）；常见规则如 90 天内爽约 3 次，暂停预约若干天。限制状态在入队和提交前检查，被限制的人不用排队
- **要不要超约**：航空公司、部分餐厅会按历史爽约率故意多订一些；医疗和政务一般不这么做，多约的代价由到场的人承担，靠信用规则和候补把爽约率压下来

### 2、候补递补

```sql
CREATE TABLE waitlist (
  id              BIGINT PRIMARY KEY,
  person_id       BIGINT NOT NULL,
  resource_id     BIGINT NOT NULL,
  slot_date       DATE NOT NULL,
  accept_from     TIME NOT NULL,          -- 能接受的时间范围
  accept_to       TIME NOT NULL,
  status          VARCHAR(16) NOT NULL,   -- WAITING / OFFERED / FULFILLED / EXPIRED / CANCELLED
  offer_slot_id   BIGINT NULL,
  offer_expire_at DATETIME(3) NULL,
  created_at      DATETIME(3) NOT NULL,
  KEY idx_match (resource_id, slot_date, status, created_at)
);
```

回流的号**先给候补，再回公开池**：

1. 取消事务提交后，回流消费者按 `(resource_id, slot_date)` 查时间范围匹配的最早一条 `WAITING` 记录
2. 有人候补：这个号不回到 Redis 余号里，直接给候补者。有两种兑现方式：
   - **自动兑现**：候补时已预付或授权，系统直接替他建预约单（`booked` 不变，新单替旧单），然后通知结果，和 [票务：选座与票池 · 退票与回流](./6_ticketing#五、退票与回流) 的候补优先一样
   - **通知确认**：给候补者发一个限时名额（如 15 分钟），状态改为 `OFFERED`，同时登记一个到期的延迟任务；到期没确认就 `OFFERED → EXPIRED`，号传给下一位
3. 没人候补，或时段开始前已经来不及走确认流程（如只剩半小时）：`booked - 1` 并 `HINCRBY` Redis 余号，重新公开

- 回流的号绕开公开池，脚本就没法盯着取消瞬间去抢，「退号—再约」的点对点倒手也就做不成
- 递补通知是高优先级消息，不能和营销短信排在同一个队列里，见 [消息通知中心 · 优先级与隔离](./19_notification#五、优先级与隔离)
- 匹配消费者按 `(resource_id, slot_date)` 串行处理（MQ 按这个键选队列），避免同一个号被两个消费者同时分给两个人；兜底仍是预约单的唯一约束和号源的条件更新

---

## 七、防黄牛

黄牛的手法有两类：用脚本抢在普通用户前面占号（OWASP 自动化威胁里的 OAT-005 Scalping），以及占着号不用、转手时再退号让买家接手。对应的手段分在实名、限次、风控三层：

| 手段 | 做法 |
|------|------|
| 实名预约、到场核验 | 号源绑定实名主体，就诊、办事时核对证件；预约后不能改就诊人，号就没法转卖。证件号加密存储，限约用盲索引做等值查询，见 [字段级加密与数据脱敏 · 盲索引：加密后仍能精确查询](/security/7_data_security_masking#盲索引-加密后仍能精确查询) |
| 限制绑定 | 一个账号最多绑定几个就诊人，解绑后若干天内不能再绑，批量账号难以周转 |
| 限次 | 同一人同一医生同一天一个号、同时持有不超过 N 个；一段时间内取消次数过多也限制预约，专门针对倒手 |
| 设备与环境 | 设备指纹、模拟器与改机识别、IP 段与代理识别；同一设备登录大量账号直接拦截 |
| 行为 | 从打开页面到提交的耗时、点击轨迹、请求间隔的规律性，脚本往往是毫秒级、间隔整齐 |
| 关联分析 | 账号、设备、手机号、支付账号连成关系图，找出共用设备的账号团伙，见 [图数据库概览](/nosql/11_graph_db) |
| 接口签名 | 请求签名与时间戳防重放，脚本无法直接拼请求，见 [API 安全 · 接口签名与防重放](/security/6_api_security#三、接口签名与防重放) |
| 回流不公开 | 取消的号先给候补，见上一节 |

- **高风险不一定直接拒绝**：中风险加验证码；高风险可以照常排队，但放行时排到后面，或在提交时静默失败，直接拒绝会告诉对方被识别了，做法与 [抽奖 · 防刷](./13_lottery#七、防刷) 的风控分类似
- **风控调用要能降级**：放号高峰风控服务超时，按中风险处理（加验证码），不能拖垮整条预约链路，同 [优惠券和营销 · 防刷](./5_coupon#五、防刷)；设备指纹、团伙识别、规则与名单的整体设计见 [风控系统](./25_risk_control)

---

## 八、到点提醒

| 提醒 | 时间 | 精度 |
|------|------|------|
| 前一天提醒 | 就诊前一天傍晚 | 小时级，可以打散 |
| 临近提醒 | 时段开始前 2 小时 | 分钟级 |
| 候补名额到期 | 发出名额后 15 分钟 | 分钟级，要能取消（确认后不再触发） |
| 停诊通知 | 停诊操作后立即 | 实时，不走延迟任务 |

- **按时段聚合，不按预约单**：同一时段的人提醒时间相同，到点一个任务查出这个时段所有 `BOOKED` 的预约逐个发送。取消、改约的人在查询时自然不在里面，不需要取消提醒任务，任务数也从「预约单数」降到「时段数」
- **前一天提醒要打散**：几十万条提醒不能都在 18:00 整点发出，在 18:00～20:00 内按资源随机分配触发时间，见 [延迟任务 · 大量任务同一时刻到期](./25_delay_task#_5、大量任务同一时刻到期)
- **需要取消的任务**：候补名额到期、餐厅订位的单人提醒这类一单一个的任务，候补者确认、用户取消时要撤掉，用支持取消的延迟任务服务而不是不能取消的 MQ 定时消息，见 [延迟任务 · 任务取消与修改](./25_delay_task#_4、任务取消与修改)
- **到点只是信号**：发送前再查一次预约状态，已取消、已签到的不发
- **走通知中心**：渠道选择、夜间免打扰、频控都交给通知中心；停诊通知属于不受免打扰限制的服务类消息，见 [消息通知中心 · 频控与免打扰](./19_notification#六、频控与免打扰)

---

## 九、容量估算

以一个城市级预约挂号平台为例：接入 200 家医院，每天 8:00 放第 7 天的号，共 30 万个；放号前后约 200 万人在线，每家医院一个等候室。以下为经验量级，实际以压测为准。

| 环节 | 计算 | 结果 |
|------|------|------|
| 入队 | 200 万人集中在前 10 秒：2,000,000 ÷ 10 | 20 万次/秒，分到 200 个队列；最热的医院按 20% 计约 4 万次/秒，仍在单分片能力内 |
| 轮询 | 2,000,000 ÷ 平均间隔 5 秒 | 40 万 QPS；只验签和读本地水位，单实例按 2 万 QPS 计需 20 台，1.5 倍冗余部署 30 台 |
| 余号查询 | 放行进来的人每秒约 5,000 人，每人刷新约 5 次 | 2.5 万 QPS，实例本地缓存承接，回源 Redis 每实例每个热门 key 每秒 1 次 |
| 放行 | R = 10,000 次提交/秒 ÷ 人均 2 次 | 每秒放行 5,000 人；200 万人全部放完约 400 秒，号源约满的医院会提前停止放行 |
| Redis 扣号 | 不超过提交量 | 1 万次/秒以内，分散在各「医生-日期」的 key 上 |
| 数据库写 | 30 万个号 × 每单 3 次写（插预约单、更新号源、取号序），大部分在前 5 分钟：900,000 ÷ 300 | 3,000 次/秒，按医院分 8 个库，每库不到 400 次/秒 |
| 存储 | 300,000 × 365 × 400 B（含索引）≈ 4.4 × 10^10 B | 约 41 GB/年，历史预约按年归档 |
| 提醒 | 前一天提醒 30 万条打散在 2 小时内：300,000 ÷ 7,200 | 约 42 条/秒 |

可以看到真正的压力在**入队和轮询**，而不是扣号和数据库：等候室把 200 万人挡在外面，数据库只承接和号源数量相当的写入。速算方法见 [系统设计方法论 · 容量估算](./1_design_method#四、容量估算)，峰值预估、冗余系数与压测见 [容量评估与规划](/high-con/8_capacity_planning)。

---

## 小结

- 号源是「资源 × 日期 × 时段」的库存：扣减骨架与 [库存扣减与防超卖](./6_inventory) 相同，区别在于到点作废、产能固定、按实名主体限约
- 放号、停约时间直接写进扣号的条件更新，时间以数据库为准；限约交给 `active_key` 唯一约束，取消后置 NULL 即可重约
- 放号洪峰靠预热、本地约满标记、错峰与分批放号削平；热门号源可以改成登记加抽签，不再拼手速
- 抢号用一个 Lua 脚本判限约并扣余号，成功后同步建单，Redis 只做拦截，数据库条件更新兜底
- 虚拟排队发签名的排队令牌，一人一个位置；放行速率按下游提交能力反推并闭环调整，约满立即停止放行；进度默认用服务端控制间隔的轮询
- 取消的号先给候补再回公开池；爽约按时段批量判定并计入信用，医疗和政务一般不超约
- 防黄牛分实名、限次、设备与行为风控三层，回流不公开让倒手失效；提醒按时段聚合、前一天提醒打散发送

## 参考资料

- Cloudflare Waiting Room：[https://developers.cloudflare.com/waiting-room/](https://developers.cloudflare.com/waiting-room/)
- Cloudflare Waiting Room 配置项（Total active users / New users per minute）：[https://developers.cloudflare.com/waiting-room/reference/configuration-settings/](https://developers.cloudflare.com/waiting-room/reference/configuration-settings/)
- OWASP Automated Threats to Web Applications：[https://owasp.org/www-project-automated-threats-to-web-applications/](https://owasp.org/www-project-automated-threats-to-web-applications/)
- MySQL 8.4 CHECK 约束：[https://dev.mysql.com/doc/refman/8.4/en/create-table-check-constraints.html](https://dev.mysql.com/doc/refman/8.4/en/create-table-check-constraints.html)
- MySQL 8.4 UPDATE 语句：[https://dev.mysql.com/doc/refman/8.4/en/update.html](https://dev.mysql.com/doc/refman/8.4/en/update.html)
- Redis Scripting with Lua：[https://redis.io/docs/latest/develop/programmability/eval-intro/](https://redis.io/docs/latest/develop/programmability/eval-intro/)
- RFC 2104 HMAC：[https://www.rfc-editor.org/rfc/rfc2104](https://www.rfc-editor.org/rfc/rfc2104)

> 下一篇：[秒杀](./11_seckill) —— 分层拦截、防刷、Lua 原子预扣、MQ 可靠投递与对账、幂等落库、超时关单、容量估算
