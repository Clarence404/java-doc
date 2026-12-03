---
description: 单活多备的局限、断网补传冲垮订阅连接、内部监听器、身份池与精确配额、升级回退与混跑保护、K 取 16 的依据
---

# transport 多活与连接风暴

> 前置阅读：[可靠上报与接入层主备](./3_reliable_uplink)、[海量连接与连接风暴](../2_access/7_connection_storm)

Conduit 的 transport 原本同一时刻只有主实例在工作，2026-11 的一轮断网补传压测和「EMQX 直写」对照之后，改成了所有实例同时工作的身份池多活。本篇讲补传洪峰怎样冲垮订阅连接与内部监听器的修法、身份池的分配规则与代码、升级回退、验证数据和 K 取 16 的依据，基线为 JDK 21、Spring Boot 3.5。

---

## 一、单活多备为什么不够了

[上一篇](./3_reliable_uplink) 讲的接入层是单活多备：所有 transport 实例共用一组 clientId，靠 Redis 锁 `conduit:transport:leader` 选主，只有主实例连 EMQX；2026-10-29 起主实例开多条连接、用共享订阅分摊投递（默认 4 条，11-16 改为 8 条）。

这个模型的来历是一次被迫的取舍。V0.2-R 立项时（10-16）用的是 EMQX 5.8.6 的磁盘持久会话，实测它拒绝共享订阅，只好让所有实例共用 clientId、同一时刻只有一个实例在线。但 10-28 磁盘持久会话已经关掉，10-29 共享订阅也恢复了，前提早就不在，单活却一直没拆。路线图在 11-17 把它记为「历史包袱」，列在架构短板第 1 项（[roadmap-saas.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/roadmap-saas.md) 第 2 节）。

单活的代价有三条：

| 代价 | 表现 |
|------|------|
| 吞吐受单个实例限制 | 多个实例只为故障切换，不分摊工作；多连接分摊的只是 EMQX 侧的投递 |
| 不能横向扩展 | 加实例不加能力，路线图的「transport 多开」无从谈起 |
| 一次 Redis 抖动就整体切换 | 11-16 画像压测中，Redis 后台 AOF 重写期间命令超时超过 2 秒，主实例续锁失败下台，另一实例 23 秒后才接管全部 8 条连接；计数守恒，但这段时间入库停顿（[内部监听器验收报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-16-transport-internal-listener.md) 第 3 节） |

真正逼着动手的是同一周的另一件事：断网补传。

---

## 二、连接风暴：断网补传冲垮订阅连接

2026-11-16 在拆分部署（EMQX 与应用各一台 8 核虚拟机）上做了两种冲击测试，设备画像是 2.5 万台、每条 30 个测点，上报间隔 70% 每 60 秒、25% 每 15 秒、5% 每秒（平均约 1,958 条/秒），一半设备带 `id`（[连接风暴报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-16-connect-storm-outage-replay.md)）。压测方法与合格判据见 [压测与瓶颈排查](./10_capacity)。

### 1、集中上线没有问题

| 建连速度 | 2.5 万台建连用时 | CONNACK p99 | 被拒 | 计数守恒 |
|---------|----------------|------------|-----|---------|
| 全体约 2,000 台/秒 | 43 秒 | 63.0 ms | 0 | 228,009 = 228,009 |
| 全体约 10,000 台/秒 | 40 秒 | 65.8 ms | 0 | 228,018 = 228,018 |
| 不限速（实际约 1,200 台/秒，发压机上限） | 21 秒 | 522.4 ms | 0 | 228,010 = 228,010 |

全部一次通过鉴权，零掉线。第一档按判据记了不合格，原因只是 EMQX 报了 1 次 `runq_overload` 过载告警。发压机先到了顶，EMQX 与鉴权回调自身的建连上限还没测到。

### 2、断网补传少了 25 万条

做法：稳态第 300 秒起全部设备断网 300 秒，期间照常生成报文、原样存在本地（`ts` 与 `id` 不变）；恢复后同时重连，每台每秒补 5 条。

| 轮次 | PUBACK / InfluxDB 行 | 缺失 | EMQX 丢弃 | transport 连接被强杀 |
|------|--------------------|------|----------|-------------------|
| 修正后发压器 | 2,280,246 / 2,029,852 | 250,394 | 1 | 5 次（被杀时信箱最大 44,243 条） |
| 旧发压器 | 2,255,745 / 1,907,307 | 348,438 | 173,771（全部 `no_subscribers`） | 4 条全部被杀，其中 1 条又被杀 1 次 |

失效过程在 EMQX 日志里很清楚：

1. 2.5 万台设备同时重连、同时补传，EMQX 把洪峰投递给 transport 的订阅连接
2. 订阅连接进程的信箱超过 10,000 条上限，EMQX 按 `force_shutdown` 把连接强杀（`check_oom_shutdown, reason => mailbox_overflow`）
3. transport 用的是内存持久会话，连接被杀、会话随之销毁，排队和在途的消息**静默丢失，任何丢弃计数器都不记**
4. 订阅连接全部被杀的几秒里，共享订阅组没有成员，新到的消息按 `no_subscribers` 直接丢弃

修正后那一轮的 EMQX 丢弃计数只有 1，缺失的 25 万条几乎全是被销毁会话里的消息。这正是 10-28 改用内存持久会话时预先写明的风险（见 [上一篇 · EMQX 会话怎么选](./3_reliable_uplink#五、emqx-会话怎么选)）。

按设备类型拆开看，可靠上报的价值一目了然：

| 设备 | 发出 | 入库 | 缺失 | 没收到业务回执 |
|------|------|------|------|-------------|
| 带 `id` | 1,127,793 | 1,003,181 | 124,612 | 127,162 |
| 不带 `id` | 1,152,453 | 1,026,671 | 125,782 | 收不到回执，设备无从得知 |

回执在 `XADD` 成功之后才发，所以缺失的消息全落在「没收到回执」里，真实设备会原样重发，最终不丢；不带 `id` 的 12.6 万条是在收到 PUBACK 之后被静默丢掉的。

::: tip 发压器自己也出过错
旧发压器在断网恢复时每个进程连续阻塞调用 2,500 次 `reconnect()`，期间 18～42 秒不读套接字，重连时延和「每台补 1 条」那一轮的 2,970 台掉线都是它造成的。改为按建连速度匀速重连、边连边读之后重跑，结论不变。压测数字先怀疑发压端，是 [压测与瓶颈排查](./10_capacity) 里反复出现的教训。
:::

### 3、限速为什么不行

报告里试了两种限速：

- **监听器建连限速 `max_conn_rate = 200/s`**：同一场景守恒成立、零强杀，但 2.5 万台首次上线用了 723 秒，首次被拒 18,343 台，退避 4 轮后仍有 3,046 台没连上。能止损，代价太大
- **每连接消息限速 `messages_rate`**：只按单条连接计，没有全体合计；而且 transport 当时和设备共用同一个监听器，一打开 transport 也被限住。不可用

### 4、修法：transport 专用的内部监听器

问题的根子是设备连接和 transport 的订阅连接用同一套会话上限：设备连接各管自己那一点流量，订阅连接却要接住全平台的洪峰。所以当天定的方案是给 transport 单开一个监听器和 zone（[内部监听器设计](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-16-conduit-transport-internal-listener-design.md)）：

| 项 | 设备监听器 `tcp:default` | 内部监听器 `tcp:internal` |
|----|------------------------|-------------------------|
| 端口（容器内） | 1883 | 1884 |
| zone | `default` | `transport` |
| 信箱上限 `force_shutdown.max_mailbox_size` | 10,000 | 200,000 |
| 单个会话的队列 `mqtt.max_mqueue_len` | 50,000 | 当时 100,000，现在 60,000（见第九节） |
| 堆上限、在途窗口 | 全局值 | 继承全局值，不上调 |
| 鉴权 | 全局 HTTP 鉴权链 | 自己的鉴权链，回调多带请求头 `X-Conduit-Listener: internal` |

堆上限不上调是 10-29 定下的规矩（会话队列住在连接进程的堆里，调大队列前先看堆的余量），所以这里只放宽信箱和队列。

zone 放宽之后，设备要是能连上内部监听器，就能借它占用 EMQX 内存。所以 server 的鉴权回调按请求头区分，内部监听器上只放行 transport（[`MqttAuthService`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/java/dev/conduit/server/mqttauth/MqttAuthService.java)）：

```java
public Decision authenticate(String clientId, String username, String password, boolean internalListener) {
    // internalListener 来自请求头 X-Conduit-Listener: internal，写死在 EMQX 内部监听器的鉴权链里，设备伪造不了
    if (internalListener && !username.equals(props.transportUsername())) {
        return deny(Outcome.DEVICE_ON_INTERNAL_LISTENER, clientId);
    }
    // ……其余与设备监听器相同
}
```

transport 的默认端口随之改为 1884，连接数从 4 改为 8（8 × 10 万 = 80 万条缓冲，大于实测洪峰积压约 70 万条）。同一断网补传场景重跑（[验收报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-16-transport-internal-listener.md)）：

| 指标 | 修正前 | 内部监听器 |
|------|-------|-----------|
| PUBACK / InfluxDB 行 | 2,280,246 / 2,029,852 | **2,280,243 / 2,280,243** |
| 订阅连接被强杀 | 5 次 | 0 |
| 订阅连接信箱峰值 | 44,243（上限 1 万） | 1,887（上限 20 万） |
| 会话队列峰值 | — | 27,098（上限 10 万） |
| 会话进程堆峰值 | — | 34 MB（上限 256 MB） |
| 补传期间 p99 | 1,683 ms | 1,739 ms |

数据守住了，时延没有：补传期间 p99 仍超过 1 秒，另有 1 次 `runq_overload`。所有者决定不把它当验收不通过，而是写进设备接入规范（[设备接入指南](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/device-integration.md) 4.3 节），从源头削平洪峰：

- **重连加随机延迟**：网络恢复后先等 0～60 秒内的随机时长再连；失败按指数退避（如 2、4、8… 秒，上限 5 分钟），同样加抖动
- **控制补传节奏**：积压按时间顺序补，每台每秒不超过 1 条，新数据排在积压之后
- **积压用可靠上报**：每条带 `id`、保持原始 `ts`，收到业务回执才删本地副本；**不要以 PUBACK 判断补传完成**

退避与抖动的通用做法见 [海量连接与连接风暴](../2_access/7_connection_storm)。

::: warning 会话参数在创建时就固定了
transport 改连 1884 后，用同一组 clientId 接管了原来在 1883 上建的会话，队列上限仍是旧的 5 万。必须用 `emqx ctl clients kick` 丢弃一次旧会话，transport 重连时才按新 zone 重建。后面每次改队列长度、改 K 都会碰到这一条。
:::

---

## 三、transport 还要不要

修完洪峰，单活的问题还在。11-17 所有者先问了一个更根本的问题：EMQX 自带数据集成，能不能让它直接把消息写进总线，干脆去掉 transport？于是在应用主机上起了一套独立的验证环境，分别测了 EMQX 直写 Kafka 和直写 Redis Streams（[Kafka 直写报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-17-emqx-kafka-sink-spike.md)、[对照报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-17-transport-necessity.md)）：

| | transport（当时，内部监听器 + 单活） | EMQX 直写 Kafka | EMQX 直写 Redis Streams |
|--|------|------|------|
| 设备收到 PUBACK 的含义 | EMQX 已收到 | 相同 | 相同 |
| 总线停 60 秒 | 排在 EMQX 会话队列，transport 重试 | 动作缓冲可落盘，不丢 | 默认 45 秒超时即丢，少 3.5～4.8 万条；改成永不过期后仍有 17 条判失败不重试 |
| 强杀 EMQX | 会话队列丢失 | 内存缓冲全丢；磁盘缓冲丢约 2%（3,250 条） | 全丢，「溢写磁盘」也不跨重启保留 |
| 补传洪峰（2.5 万台） | 守恒 | 守恒，p99 3,361 ms | EMQX 被系统 OOM 强杀，全部设备掉线（测试环境内存紧张放大了结果） |
| 总线恢复后重复 | 少 | 缩小版 500 台：74,999 条写成 744,563 条，单条最多 22 次；`max_inflight = 1` 时只多 18 条 | 少 |
| 业务回执 | transport 写入后发 | 需改为 server 入库后发 | 同左 |

结论是「要不要 transport 取决于总线用什么，而不是集群大小」：总线是 Kafka，transport 可以去掉；总线是 Redis Streams，直写比 transport 弱。报告建议统一上 Kafka，所有者当天的决定是**保留 transport，改为横向扩展，而且以后要能无限扩展**；同时确认两条前提：下游不依赖消息顺序，本次只做 transport 多活，总线分区、Redis 集群、换 MQ 另立项。

下游不依赖顺序这一条有现成的依据：最新值按测点比较 `ts`，InfluxDB 按（设备, `ts`）幂等写入，在线状态有 `since` 守护，见 [时序存储与历史查询](./5_telemetry)。

---

## 四、设计决定：身份池

设计文档 11-17 写成、11-18 按讨论修订（[多活设计](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-17-conduit-transport-multi-active-design.md)），11-19 实施。

### 1、为什么身份要从池里取

最直接的多活写法是每个实例用自己的 clientId 加入共享订阅组。行不通，原因在共享订阅的一个行为上。10-29 设计共享订阅时，在压测机上用 4 个持久会话的探测成员各发 6,000 条实测过：

| 场景 | EMQX 收到 | 丢弃 | 结果 |
|------|----------|------|------|
| 全员在线 | 6,000 | 0 | 实收 6,000 |
| 全员离线（保留会话）后重连 | 6,000 | 0 | 重连后补收 6,000 |
| 4 个中 1 个离线 | 5,999 | 0 | 在线 3 个收 4,518，离线者重连补收 1,481 |

**派给离线成员的消息排进它的会话、等它回来，不改派给别的成员。** 单活时这是好事：新主用同一组 clientId 接管，就补回了切换窗口里的消息。多活时它决定了设计：实例宕机后，必须有别的实例用**同一个 clientId** 把会话接过去；如果每个实例用自己独有的名字，宕机实例那一份消息会一直卡在 EMQX 里，直到会话过期被丢弃。

所以 transport 先定一个身份池：K 个大家都知道名字的 MQTT 身份，`conduit-transport`、`conduit-transport-1` … `conduit-transport-{K-1}`。每个身份是共享订阅组 `$share/conduit-transport/conduit/+/+/up/#` 的一个成员，对应 EMQX 上的一个内存持久会话；身份只是连接与会话，不承载数据。一个实例就是「当前持有哪些身份」，加减实例只是身份在实例之间迁移，不用重新分片，也不用搬数据。

### 2、Redis 里的三个键

| 键 | 类型 | 内容 |
|----|------|------|
| `conduit:transport:pool-size` | string | 身份池大小 K。不存在时由第一个实例按配置写入，此后以 Redis 为准，只增不减 |
| `conduit:transport:id:{i}` | string，TTL 15 秒 | 身份 i 的租约，值为持有者的 instanceId（主机名-进程号-8 位随机十六进制） |
| `conduit:transport:members` | zset | 存活实例，分值是最近一次心跳的毫秒数，取 Redis 服务端时钟（`TIME`），避免各机器时钟不一致 |

旧选主键 `conduit:transport:leader` 新版只检查是否存在、从不写入，用来做混跑保护（第六节）。

### 3、精确配额

每个实例算出自己该持有几个身份。存活实例按 id 字典序排成长度为 N 的列表，本实例位置为 p：

`quota = ⌊K / N⌋ + (p < K mod N ? 1 : 0)`

各实例用同一份有序列表计算，配额合计恰为 K、两两相差不超过 1，全部身份都有人持有。比如 K = 16、N = 3，配额是 6 / 5 / 5。设计初稿只给上限 ⌈K / N⌉，结果会停在 6 / 6 / 4 这类不均的状态；10 个实例分 64 个身份时停在 7 × 9 + 1。验收时先写了 3 实例与 10 实例的收敛测试，旧算法下正是这样失败的，改成精确配额（`7114ba2`）后通过。

### 4、每 2 秒一次检查

| 参数（`conduit.transport.allocation`） | 默认值 | 说明 |
|------|-------|------|
| `initial-pool-size` | 16 | Redis 里没有 `pool-size` 时写入的初始 K，2026-12-02 之前为 64 |
| `lease-ttl` | 15s | 身份租约有效期，与原选主锁一致 |
| `renew-interval` | 5s | 单独续期的间隔，必须短于 `lease-ttl`；每次检查也会续期全部持有的身份 |
| `tick-interval` | 2s | 检查间隔 |
| `member-ttl` | 15s | 心跳超过这个时长视为实例下线 |
| `rebalance-stable` | 10s | 成员列表稳定这么久，才让出多余的身份 |
| `pool-alert-ratio` | 0.5 | 存活实例数超过 K 的这个比例时告警 |

每次检查做五件事：

1. 写心跳，读出存活实例列表与当前的 K
2. 按上面的公式算本实例的配额
3. 续期自己持有的全部身份；续期失败（被别人占了、已过期或 Redis 出错）的身份立即停掉对应的连接
4. 持有数少于配额：按本实例的偏好顺序抢空闲身份，每抢到一个就启动对应的连接
5. 持有数多于配额、且成员列表已稳定 10 秒：按偏好顺序从后往前，每轮让出一个

几处取舍：

- **偏好顺序用 rendezvous hash**：每个（实例, 身份序号）对有一个确定的分数，每个实例尽量拿回自己偏好的那批身份，减少不必要的迁移；分数只取决于实例 id 与序号，K 调大时已有序号的相对顺序不变
- **按列表而不是人数判断稳定**：一个实例下线、另一个同时加入时人数不变，各实例的位置却变了
- **让出时一次一个**：给接手的实例留时间，避免成员抖动时成批来回迁移
- **让出时不等在途批写完**：已投递给本实例、还没回 PUBACK 的消息，会在会话被接管后由 EMQX 重投，只会重复不会丢；攒批等待只有 5 毫秒，设计里写明「实测重复偏多再加排空」
- **续期失败的安全规则与单活相同**：宁可短暂没人接，也不能让两个实例同时连同一个 clientId

### 5、其他几项决定

| 决定 | 原因 |
|------|------|
| 共享订阅分发从 `hash_clientid` 改为 `round_robin` | `hash_clientid` 是为了单设备保序；下游不依赖顺序后，轮询负载更均匀，个别高频设备也不会压满某一条连接。压测对比过一次再定稿（第八节） |
| 实例内合批写总线（本次必做） | K 变大后流量分散到更多连接，各连接自己攒的批变小、写 Redis 次数增加；改为每个实例一个 `SharedBatcher`，本实例所有连接的消息一起 `XADD`，成功后再分别回各自的 PUBACK |
| K 只能在线调大，缩小放到以后 | 身份里没有数据，K 变大只是 EMQX 按新的成员数重新分配设备；缩小要先把多出的会话排空，否则它们会继续收消息、卡在 EMQX 里 |
| 实例数逼近 K 时告警，人工调大 | 存活实例数超过 K × 0.5 时记 WARN（每 10 分钟最多一次）；自动翻倍以后再做 |
| K = 1 是回退开关 | 只有一个身份、普通订阅，由字典序最小的存活实例持有，等价于单活；此时忽略 Redis 中的其他 K |
| 身份 0 的特殊职责跟着身份走 | 谁持有身份 0，谁订阅上下线事件 `$SYS/...`、谁在从单连接升级时退订旧的非共享过滤器 |

---

## 五、关键代码

代码在 [`allocation/`](https://github.com/Clarence404/conduit-iot/tree/83f63df/conduit-transport/src/main/java/dev/conduit/transport/allocation) 包，它整个取代了原来的 `leader/` 包（`LeaderElection`、`RedisLeaderLock` 等已删除）。

### 1、配额与偏好序

纯函数，无状态，见 [`IdentityShares`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/allocation/IdentityShares.java)：

```java
public static int quota(int poolSize, List<String> sortedMembers, String self) {
    int n = sortedMembers.size();
    int p = sortedMembers.indexOf(self);
    if (p < 0) {            // 本实例不在列表中（心跳还没写进去）：视为排在末尾，末位永远分不到余数
        p = n;
        n++;
    }
    return poolSize / n + (p < poolSize % n ? 1 : 0);
}

public static List<Integer> preference(String instanceId, int poolSize) {
    long seed = (long) instanceId.hashCode() << 32;
    // 每个序号的分数 = splitmix64(seed ^ i)，按分数降序排；分数只取决于实例 id 与序号，K 变大时已有序号的顺序不变
    ...
}
```

### 2、租约与心跳

租约的抢占、续期、释放沿用原选主锁的三段 Lua，只是键从一个变成了 K 个：抢占时「键已是本实例 id 就续上，键不存在就写入，否则失败」，续期与释放都先比对 id，锁过期被别人抢到之后，旧持有者的续期和释放都不生效。新增的是心跳，见 [`RedisIdentityLeaseStore`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/allocation/RedisIdentityLeaseStore.java)：

```lua
-- KEYS[1] = conduit:transport:members，ARGV[1] = 实例 id，ARGV[2] = member-ttl 毫秒
local t = redis.call('TIME')                                     -- 用 Redis 服务端时钟，不用各实例本机时钟
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
redis.call('ZADD', KEYS[1], now, ARGV[1])                        -- 写自己的心跳
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', '(' .. (now - tonumber(ARGV[2])))  -- 清掉超时的成员
return redis.call('ZRANGE', KEYS[1], 0, -1)
```

`ZRANGE` 按分值排序，各实例看到的顺序不同，所以 Java 侧拿到结果后再按字典序重排，保证大家算配额时用的是同一份列表。

`pool-size` 的读取用 `SETNX`：键不存在时写入初始值再读一次，并发写入时以先写者为准。读到的值不是正整数（运维写错）时抛 `InvalidPoolSizeException`，分配器记一次 ERROR、保持当前 K，续期与抢占照常，不当作 Redis 不可达。

### 3、一次检查

[`IdentityAllocator#tick`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/allocation/IdentityAllocator.java)（节选，去掉了日志与指标）：

```java
public void tick() {
    List<String> memberList;
    int k;
    try {
        memberList = store.heartbeat(props.memberTtl());   // 写心跳，读存活实例（字典序）
        k = readPoolSize();                                 // 读 K；非法值保持当前 K
    } catch (RuntimeException e) {
        redisFailed("heartbeat", e);
        renewAll();                                         // Redis 出错也要续期：续不上的身份立即停
        return;
    }
    Instant now = clock.instant();
    updateMembers(memberList, now);                         // 列表变了就重新计时「稳定多久」
    updatePoolSize(k);                                      // 只增不减；变小只 WARN 一次并忽略
    alertIfPoolTooSmall(now);

    int quota = IdentityShares.quota(poolSize, memberList, store.instanceId());
    boolean renewOk = renewAll();
    superviseAdapters();                                    // 断线的、到期该重试的身份提交一次启动
    if (!renewOk) {
        return;                                             // 本轮有 Redis 错误：不抢也不让
    }
    if (held.size() < quota) {
        if (!legacyLeaderBlocks(now)) {                     // 旧版选主键还在：不抢
            acquireUpTo(quota);
        }
    } else if (held.size() > quota && isMembershipStable(now)) {
        releaseOne();                                       // 成员列表稳定 10 秒后，每轮让出一个
    }
}
```

### 4、续期失败与启动失败

续期失败的处理决定了「同一个 clientId 不会同时连在两个实例上」（节选，略有简化）：

```java
private boolean renewAll() {
    String redisProblem = null;
    for (int i : new TreeSet<>(held.keySet())) {
        if (redisProblem != null) {
            lose(i, "not renewed after " + redisProblem);  // 已经出过错：其余身份不再逐个等 Redis 超时，直接停
            continue;
        }
        try {
            if (store.renew(i)) {
                continue;
            }
            lose(i, "held by another instance or expired");
        } catch (RuntimeException e) {
            redisProblem = "Redis error: " + e.getMessage();
            lose(i, redisProblem);
        }
    }
    return redisProblem == null;
}

private void lose(int i, String problem) {
    held.remove(i);              // 先移出持有表：适配器的 stillValid 立即变 false
    startRetries.remove(i);      // 丢了的身份不再重试启动
    stopAdapter(i, adapters.get(i));   // 再在当前线程同步断开，不排队
}
```

- **出过一次 Redis 错就停掉其余身份**：否则每个身份各等一次 2 秒的命令超时，身份一多整轮就可能拖过 15 秒的租约期，这期间别的实例已经能抢到租约，而本实例还连着同一个 clientId
- **持有校验交给连接本身**：启动时调用 `adapter.start(() -> stillHolds(i, t))`，`t` 是每次抢到身份时新分配的任期号；连接在发出 CONNECT 之前和订阅之前各查一次，失去身份后不会再连上 EMQX
- **不用 HiveMQ 自动重连**：断线只置「需要重连」标志，由下一轮检查续期确认仍持有后再重连，这条沿用单活时的做法
- **启动失败不阻塞别的身份**：连接的启停在一条单线程执行器上做，每个启动任务只尝试一次，失败记下下次尝试时刻（1 秒起翻倍、最多 10 秒），由之后的检查重新提交；同一身份最多一个排队任务。这是终审时修的（`a4adb19`）：之前在执行器线程上循环重试，一个始终起不来的身份会占住唯一的线程，本实例其他身份都启动不了

### 5、实例内合批

所有连接的消息进同一个 [`SharedBatcher`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/mqtt/SharedBatcher.java)，按 `batch-size`（默认 64）和 `batch-delay`（5 毫秒）合成一批 `XADD`，写成功后按提交顺序回调，各连接分别发业务回执、回 PUBACK。确认顺序的规则和单活时一样，见 [上一篇 · 写入总线成功后才确认](./3_reliable_uplink#四、transport-写入总线成功后才确认)。多活带来的新规则有两条：

- **会话已停的条目不写、不回执**：身份被让出或丢失后，它攒在批里的消息在写入前就剔除，留在 EMQX 会话里由接手的实例重新收到；已写入、但回调前会话已停的也不回 PUBACK
- **合批线程捕获 `Throwable`**：一个实例只有一条合批线程，只捕获 `RuntimeException` 时，一个 `Error` 就能杀死它，此后本实例所有连接都不再 ACK，而健康检查要等投递停滞才变 DOWN。现在意外错误只放弃当前批、计入 `conduit.transport.batcher.failures`，循环继续；`OutOfMemoryError` 由 JVM 参数 `-XX:+ExitOnOutOfMemoryError` 直接退出、由容器重启策略拉起

V0.4-A1 的设备指令也走这套身份：transport 以消费组 `conduit-transport-down` 读下行流，消费者名是 instanceId，经本实例已连接的身份以 QoS 1 发给设备；本实例一个已连接身份都没有时不读，条目留给别的实例（[`DownlinkDispatcher`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/downlink/DownlinkDispatcher.java)）。

---

## 六、升级、回退与混跑保护

### 1、新旧版本不能混跑

旧版靠一把选主锁持有全部身份，新版按身份租约分配，两者同时运行会用同样的 clientId 互相踢掉对方的连接。所以升级只能「先停全部旧版，再启新版」，中间的空档消息排在 EMQX 会话队列里。

为了防止有人漏停，新版检测到旧选主键还在时不抢身份：

```java
private boolean legacyLeaderBlocks(Instant now) {
    if (!store.legacyLeaderPresent()) {              // conduit:transport:leader 不存在
        return false;
    }
    // 每分钟最多记一次 ERROR：旧单活实例仍在运行或它的锁还没过期，新旧版本不能同时跑
    return true;                                     // 本轮不抢；已持有的身份照常续期
}
```

旧实例全部停止后，这个键最多 15 秒就过期，新版随即开始抢身份。部署说明还补了一种情况：键没有过期时间（比如手工写入的），确认旧实例确已全停后直接 `DEL`。

### 2、升级步骤

以拆分部署为例（[`deploy/split/README.md`](https://github.com/Clarence404/conduit-iot/blob/83f63df/deploy/split/README.md) 第 5 节，独立部署见 [`deploy/standalone/README.md`](https://github.com/Clarence404/conduit-iot/blob/83f63df/deploy/standalone/README.md)），选设备流量低的时候：

1. 停掉全部旧 transport
2. EMQX 主机设 zone `transport` 单连接队列 6 万、分发策略 `round_robin`，重建 EMQX（内存会话不跨重建保留，设备会断开重连）
3. 丢弃 8 个旧会话（已重建则会话已不存在，报 not found 可忽略）：会话参数在创建时固定，不丢弃就沿用旧队列上限
4. 应用主机设 `TRANSPORT_POOL_SIZE=16`，启动新版两个 transport
5. 回读：两个实例 `held` 之和为 16、各 8，`members` 为 2，`poolSize` 为 16，EMQX 共享订阅数为 16

K 由 `TRANSPORT_POOL_SIZE` 设定（兼容旧变量 `TRANSPORT_MQTT_CONNECTIONS`），它同时决定 `conduit.transport.mqtt.connections`（是否用共享订阅）与 `allocation.initial-pool-size`，两者不等则启动失败：只单独改了其中一个，就会出现「K = 1 却用了共享订阅」或「K > 1 却用普通订阅」。

### 3、调大 K

`redis-cli SET conduit:transport:pool-size <新 K>`，各实例下一轮检查（2 秒内）读到并抢占新身份；新身份第一次连接时，EMQX 按 zone `transport` 的参数建会话，自动加入共享组。调大前先按第九节的公式核对 EMQX 主机内存。读到更小的值只记 WARN 并忽略。

### 4、回退不能只改配置重启

身份 1～K−1 的会话是共享组的持久成员，保留 24 小时；停掉持有它们的 transport 后，EMQX 仍把消息分给这些离线成员。以 K = 16 为例：

- **回退到 K = 1**：身份 0 用普通订阅照收全量，数据不丢；但 15 个离线会话各排满 6 万条后开始丢弃，按估算占 EMQX 约 1.7～4.9 GB 内存，持续 24 小时
- **回退到旧版（8 个身份）**：身份 8～15 的离线会话分走 8/16 的上行，这部分不会入库，直到会话过期或被清掉

所以回退要先停全部新版 transport，再重建 EMQX 或 kick 目标 K 以上的全部身份（排队的消息随之丢弃），然后删除 `conduit:transport:pool-size`，最后启动 K = 1 或旧版。删键这一步不能省：K = 1 的实例会把它写成 1，而 K 只增不减，不删以后就改不回多身份。回退到旧版要先把队列改回 10 万再重建 EMQX，只重建一次，否则会再丢一次会话与积压。步骤见拆分部署说明第 7 节。

2026-12-02 默认 K 从 64 改为 16 时同样要清会话：已有部署继续用 64 是安全的（Redis 键优先、只增不减），要改成 16 就得重建 EMQX、删键、再启动，不能只 kick 身份 16～63，否则身份 0～15 沿用 1.5 万的队列上限，总缓冲只剩 24 万条（第 8 节）。

---

## 七、健康检查与指标

健康检查组件从 `leader` 改为 `allocation`（[`AllocationHealthIndicator`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/allocation/AllocationHealthIndicator.java)）：

```json
{
  "status": "UP",
  "components": {
    "allocation": {
      "status": "UP",
      "details": {
        "session": { "…": "本实例持有的各身份的会话指标" },
        "instanceId": "transport-a-1-3f9c2a1b",
        "held": 8,
        "members": 2,
        "poolSize": 16,
        "connected": true
      }
    }
  }
}
```

- **UP 的条件**：分配器在运行，持有的身份全部已连接且订阅获批，会话监控没有判定投递停滞
- **一个身份都没持有也是 UP**：实例数多于 K 时的空闲实例、刚启动还没分到身份的实例都是正常状态，不能让编排工具把它重启
- **持有的身份在重连期间是 DOWN**
- **会话监控只看自己持有的身份**：每个实例经 EMQX REST API 轮询本实例身份的会话，告警七项（丢弃、队列水位、积压绝对值、会话内存、投递停滞、持久会话被意外启用、批大于窗口），只有「投递停滞」置 DOWN；另轮询 EMQX 节点内存，占比 ≥ 80% 时告警

指标：仪表 `conduit.transport.identities.held`、`conduit.transport.pool.size`、`conduit.transport.members`；计数 `conduit.transport.identities.moved{reason=acquire|release|lost}` 与 `conduit.transport.batcher.failures`。日志的分级：抢到、让出身份与成员变化记 INFO，丢失身份记 WARN，启动失败首次 WARN、之后 DEBUG。

---

## 八、怎么验证

### 1、单元、集成与 e2e

| 结论 | 证据 | 类型 |
|------|------|------|
| 配额按位置分配、合计恰为 K；本实例不在列表时排末尾；偏好序稳定，K 变大时已有序号顺序不变 | [`IdentitySharesTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/allocation/IdentitySharesTest.java) | 单元 |
| 只抢到配额、稳定后才让出、续期失败与 Redis 出错立即停连接、K 调大抢新身份、变小忽略、非法 K、旧选主键阻止抢占、启动失败按 1/2/4/8/10/10 秒退避且不阻塞别的身份；3 实例经历崩溃与重启后收敛到精确配额，10 实例均分 64 个身份 | [`IdentityAllocatorTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/allocation/IdentityAllocatorTest.java) | 单元 |
| 租约比对 id、到期失效；心跳按服务端时钟清掉超时成员；`pool-size` 只初始化一次、非正整数被拒；能检测旧选主键 | [`RedisIdentityLeaseStoreIT`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/allocation/RedisIdentityLeaseStoreIT.java) | 集成（真实 Redis） |
| 多条连接合成一批、写成功才回调、只重试失败条目、已停会话的条目不写不 ACK、总线或回调抛 `Error` 后后续批照常提交 | [`SharedBatcherTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/mqtt/SharedBatcherTest.java) | 单元 |
| 未持有身份时 UP、持有的身份未连接时 DOWN、投递停滞时 DOWN | [`AllocationHealthIndicatorTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/allocation/AllocationHealthIndicatorTest.java) | 单元 |
| 故障、扩缩容、调大 K 下计数恰好、无死信、无待确认，最终全部身份有人持有且相差不超过 1 | [`ReliabilityE2EIT`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-e2e/src/test/java/dev/conduit/e2e/ReliabilityE2EIT.java) | e2e |

终审修复（`18b14e4`、`a4adb19`）之后，transport 单元 161 个、集成 15 个，e2e 10 个场景全部通过（695.4 秒）。e2e 用 Testcontainers 起 EMQX 等依赖，本地以 jar 启动 1 个 server 和 3 个 transport，初始 K = 16，和多活直接相关的场景：

| 场景 | 故障注入 | 验证的机制 |
|------|---------|-----------|
| 2 | 强杀任一 transport | 其他实例接手它的身份，会话队列中的积压补齐 |
| 3 | 3 个 transport 都结束，约 20 秒后重启 | 内存持久会话的 mqueue 兜底 |
| 6 | 负载下从 1 个实例扩到 3 个 | 身份按配额迁移，迁移中不丢 |
| 7 | 负载下从 3 个缩到 1 个（正常停止） | 停止的实例释放身份，剩下的接手 |
| 8 | 同时强杀 2 个 | 剩下的实例接手全部身份 |
| 9 | 负载下把 K 从 16 调到 32 | 各实例抢占新身份，新会话自动加入共享组 |

V0.4-A1 之后又加了场景 10（下发指令途中强杀一个 transport，下行条目被别的实例认领重发、设备按 `id` 去重），11 个场景全部通过（730.8 秒，[指令验收报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-25-v0.4a1-device-commands.md)）。

### 2、拆分部署压测

2026-11-19 在同一套拆分环境上部署两个 transport（当时 K = 64、单连接队列 1.5 万），和 11-16 的单活基线对比（[多活验收报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-19-transport-multi-active.md)）：

| 场景 | 版本 | 计数守恒 | p99 | 应用 / EMQX 主机 CPU | 结论 |
|------|------|---------|-----|-------------------|------|
| 画像 2.5 万台 + 负载下强杀一个 transport | 多活 | 1,140,111 = 1,140,111 | 36 ms | 30% / 32% | ✅ |
| 画像 2.5 万台 | 单活 | 1,140,117 = 1,140,117 | 41 ms | 31% / 28% | ❌（398 条回执丢弃） |
| 每秒 1 条 8,000 台 | 多活 | 2,399,956 = 2,399,956 | 20 ms | 65% / 68% | ✅ |
| 每秒 1 条 8,000 台 | 单活 | 2,399,979 = 2,399,979 | 42 ms | 58% / 57% | ✅ |
| 断网补传 2.5 万台 | 多活 | 2,280,255 = 2,280,255 | 3,785 ms | 26% / 30% | ❌（p99，过载告警 5 次） |
| 断网补传 2.5 万台 | 单活 | 2,280,243 = 2,280,243 | 1,739 ms | 27% / 26% | ❌（p99，过载告警 1 次） |

强杀那一轮的时间线（每 5 秒回读两个实例的 `held / members`）：

| 时刻 | 事件 |
|------|------|
| 16:49:21 | `docker kill` 第二个 transport |
| 16:49:37 | 第一个实例持有 64 个身份、`members` 为 1，**16 秒接管完毕** |
| 16:50:47 | 重启被杀的实例，16:50:58 就绪，持有 0 |
| 16:51:04 起 | 成员列表稳定，第一个实例每轮让出一个 |
| 16:52:20 | 回到 32 / 32，约 76 秒 |

鉴权计数 `transport/allow` 为 64：接管 32 次、回迁 32 次。业务回执 563,889 / 563,889，一条不少。

分发策略也在这里对比了：画像档两者相当（`round_robin` p99 36 ms，`hash_clientid` 38 ms）；断网补传档 `hash_clientid` 更差，p99 5,464 ms、34 台运行中掉线、丢弃 86 条，于是保留 `round_robin`。

### 3、留下的问题

功能和可靠性过了，性能留了一个尾巴：

- **断网补传时延回退**：p99 3,785 ms 对单活 1,739 ms，重连 CONNACK p99 4,082 ms 对 546 ms，EMQX 过载告警 5 次对 1 次
- **稳态 CPU 更高**：对照最接近的单活基线，两台虚拟机的 CPU 高 7～11 个百分点
- **「多活 p99 更好」不成立**：每秒 1 条档同日还有一轮单活 p99 只有 16 ms，单活自己两轮就差一倍多，只能说两者在同一量级

报告列出的候选原因是订阅连接从 8 条增至 64 条，补传洪峰时 EMQX 的调度开销更大；分发策略已经排除。所有者决定先合并、后查，下一步对照留给了 K。

---

## 九、K 取多少：从 64 到 16

### 1、先排除 GC 的干扰

12-02 回头查性能时，先发现 server 与 transport 都在用 SerialGC：容器内存上限低于 1792 MB 时 JVM 默认选它，8,000 条/秒下 server Full GC 单次最长 7.2 秒。基线两轮都不合格（可信的那轮 p99 3,060 ms、掉线 38 台）。改为显式 G1、同时给 Lettuce 加连接池之后，K = 64 两轮合格（p99 211 / 638 ms）。K 的对照都在这之后做（[性能压测报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-12-02-perf-gc-redis-pool-k.md) 第 4、5 节），G1 与连接池的定位过程见 [压测与瓶颈排查](./10_capacity)。

### 2、每秒 1 条 8,000 台

三种 K 的总缓冲都约 96 万条（K × 单连接队列：16 × 6 万、8 × 12 万、64 × 1.5 万）：

| K | 轮次 | 结论 | 掉线 | p99 | 应用 / EMQX 主机 CPU |
|---|-----|------|-----|-----|-------------------|
| 64 | G1 + 池第 1、2 轮 | ✅ ✅ | 0 | 211 / 638 ms | 70 / 70%、70 / 71% |
| 64 | 复测 | ❌ | 415 | 6,374 ms | 68 / 70% |
| 16 | 第 1、2 轮 | ✅ ✅ | 0 | 43 / 32 ms | 65 / 66% |
| 8 | 第 1、2 轮 | ✅ ✅ | 0 | 17 / 22 ms | 61 / 61%、60 / 63% |

K = 64 复测那一轮，EMQX 日志有 `long_schedule` 46 次、`runq_overload` 4 次（调度器过载）；K = 16、K = 8 四轮都是 0 次。两个 transport 进程的 CPU：K = 64 约 6.3～7.2%，K = 16 约 5.5%，K = 8 约 4.4～5.0%。报告的结论是：多活后稳态 CPU 上升、p99 回退，**主要来自订阅连接数（K），而不是多活本身**。

### 3、断网补传

第一次 K 对照被环境干扰了：InfluxDB 容器只有 2 GB，写缓冲超过内存阈值后强制快照，期间写入超时，总线积压涨到 60～90 万，K = 16 和 64 都缺数，报告明确写「不能据此判断优劣」。InfluxDB 内存上限改为 4 GB、停掉 EMQX 主机上一套无关的开发服务之后，同条件重跑：

| 指标 | K = 16 | K = 64 |
|------|--------|--------|
| 发出 / PUBACK / InfluxDB 行 | 2,280,242 三者相等 | 2,279,077 三者相等 |
| EMQX 丢弃 | 0 | 4 |
| 掉线 | 0 | 12 |
| p99 | 3,120 ms | 11,004 ms |
| 重连 CONNACK p99 | 1,256 ms | 28,119 ms |
| 总线积压峰值 | 82,369 | 207,026 |
| 应用 / EMQX 主机 CPU | 27% / 33% | 37% / 42% |

两者都守恒，也都只因 p99 超过 1,000 ms 不合格；但 K = 16 零丢弃、零掉线，p99 和重连 CONNACK p99 分别约为 K = 64 的 28% 和 4.5%，积压峰值约 40%。真实画像 2.5 万台 K = 16 也合格（p99 129 ms）。

### 4、决定

所有者 12-02 批准：默认 K 由 64 改为 16，zone `transport` 单连接队列由 1.5 万改为 6 万，总缓冲仍约 96 万条（`cf66532`）。

**不取 K = 8**，虽然它的稳态略好：一个实例至少要持有一个身份才有活干，存活实例数超过 K × 0.5 就告警，K = 16 给横向扩展留的余量更多（8 个实例以内不告警）。

### 5、EMQX 内存怎么估

调大 K 之前要算 EMQX 扛不扛得住全部积压到上限的情况，仓库给的公式是：

**EMQX 占用 ≈ K × 单连接队列 × 每条 1.9～5.4 KB**

两个系数都是实测值：1.9 KB 是 11-12 压测中 30 秒采样的最大值；5.4 KB 是 10-28 队列填满 10 万条、会话进程堆涨到 513 MB 被强杀时的折合值，当时载荷只有约 60 字节，**载荷更大时占用更多**。

| 配置 | 单个身份 | 全部身份 |
|------|---------|---------|
| K = 64、队列 1.5 万（11-19） | 约 28～79 MB | 约 1.7～4.9 GB |
| K = 16、队列 6 万（现默认） | 约 111～316 MB（按同一口径折算） | 约 1.7～4.9 GB |

- **调大 K 时总量同步放大**：K 调到 64 而队列仍是 6 万，就是 64 × 6 万 = 384 万条；需要时同步调小单连接队列，保持总量不变。11-19 的设计文档专门提醒过，独立部署 `.env` 里若还留着旧的 10 万，64 个会话约要 12～35 GB
- **单个身份仍受连接堆上限约束**：zone `transport` 只放宽了信箱和队列，堆上限继承全局的 256 MB（实际按 1.5 倍即 384 MB 触发强杀）。按 5.4 KB 折算，6 万条约 316 MB，离强杀线不远，这是本文按仓库口径做的折算，不是仓库实测
- **运行中有两道告警**：单个会话积压 ≥ 5 万条告警；EMQX 节点内存占比 ≥ 80% 告警。11-12 那次 EMQX 被整机 OOM 杀掉、约 932 万条已确认消息丢失时，transport 健康检查一直是 UP，这两项就是那之后补的（[会话上限设计](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-12-split-emqx-capped-session-design.md)）

---

## 十、已知限制

- **补传洪峰的时延没有解决**：K = 16 断网补传仍是 p99 3,120 ms，按判据不合格；现在靠设备接入规范的随机延迟与限速补传从源头削峰
- **实例宕机有约 15～17 秒的接手窗口**：租约与心跳 15 秒过期后才被接手，这段时间该实例那一份消息排在 EMQX 会话里，数据不丢但会晚到
- **Redis 抖动的影响面不比单活小**：Redis AOF 重写期间命令超时会让所有实例同时丢失续期失败的身份；ttl 15 秒、命令超时 2 秒是否偏紧还没查，记在 backlog
- **不支持缩小 K**：多出的会话要先排空，还没做；改小只能停机重建 EMQX
- **不支持新旧混跑，保护也不完整**：只在持有数不足配额时检查旧选主键，新实例已持满后再启动旧版不会告警，重连路径也不受保护，双方会互踢身份 0～7
- **停机可能超时**：`IdentityAllocator.stop()` 逐个停连接（每个最长约 7 秒），EMQX 卡住时持有 32 个身份就会超过 `stop_grace_period: 20s`，租约改靠 15 秒过期
- **慢 Redis 下续期会落后**：续期逐个执行，Redis 变慢但不报错时，排在后面的身份可能超过租约期仍连着；EMQX 接管时会踢掉旧连接，后果是重复而不是丢失
- **没有按设备的分区归属**：总线仍是一个 Redis Streams 流，server 多实例只共享消费组；规则引擎的有状态处理需要「每台设备任一时刻只归一个实例」，总线按 `hash(deviceKey)` 分区要在 V0.5 开工前定方案
- **合批器假定总线不会永久拒绝单条记录**：Redis Streams 成立；将来换 Kafka 等 MQ，一条被永久拒绝会卡住整个实例的回执，届时要按条进死信
- **数字来自本机虚拟机**：三台虚拟机在同一台物理机上，发压机与宿主机共用 CPU，报告明确写了不得外推到物理机或云主机；更高档位需要分机发压

上面几条小项都记在 [`backlog-v0.2.md`](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/backlog-v0.2.md)「2026-11-19 transport 身份池多活遗留」一节。

---

## 小结

- 单活多备是 V0.2-R 为磁盘持久会话（不支持共享订阅）被迫采用的，前提消失后成了历史包袱：吞吐受单实例限制、不能横向扩展、Redis 一抖就整体切换
- 2.5 万台断网补传的洪峰把 transport 订阅连接的信箱冲过 1 万条，连接被强杀、内存会话销毁，静默丢了 25 万条；给 transport 单开内部监听器和 zone（信箱 20 万）后守恒、零强杀，时延问题交给设备侧的随机延迟与限速补传
- EMQX 直写对照表明「要不要 transport」取决于总线：直写 Kafka 可以替代，直写 Redis Streams 更弱；所有者决定保留 transport、改为横向扩展
- 身份池：K 个固定 clientId 共享 EMQX 会话，实例按 Redis 租约分摊，精确配额 `⌊K/N⌋ + (p < K mod N ? 1 : 0)` 让各实例相差不超过 1；固定身份是因为共享订阅不把离线成员的消息改派
- 安全规则沿用单活：续期失败立即断开、不用自动重连、任期号挡住失去身份后的连接；新旧版本不能混跑，新版看到旧选主键就不抢
- K 只增不减，回退必须先清掉多出的会话并删 `pool-size` 键
- 验证：e2e 覆盖杀任一实例、扩缩容、同时杀两个、在线调大 K；拆分部署负载下强杀一个实例 16 秒接管、计数守恒
- 多活后的时延回退主要来自订阅连接数：12-02 对照中 K = 16 稳态与断网补传都优于 64，默认 K 改为 16、单连接队列 6 万，EMQX 内存按 K × 队列 × 1.9～5.4 KB 估算

## 参考资料

- Conduit IoT · transport 身份池多活设计：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-17-conduit-transport-multi-active-design.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-17-conduit-transport-multi-active-design.md)
- Conduit IoT · transport 身份池多活实施计划：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/plans/2026-11-19-transport-multi-active.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/plans/2026-11-19-transport-multi-active.md)
- Conduit IoT · transport 内部监听器设计：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-16-conduit-transport-internal-listener-design.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-16-conduit-transport-internal-listener-design.md)
- Conduit IoT · 拆分部署 EMQX 会话上限设计：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-12-split-emqx-capped-session-design.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-12-split-emqx-capped-session-design.md)
- Conduit IoT · 集中上线与断网补传压测报告：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-16-connect-storm-outage-replay.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-16-connect-storm-outage-replay.md)
- Conduit IoT · transport 内部监听器验收报告：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-16-transport-internal-listener.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-16-transport-internal-listener.md)
- Conduit IoT · EMQX 直写 Kafka 验证报告：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-17-emqx-kafka-sink-spike.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-17-emqx-kafka-sink-spike.md)
- Conduit IoT · transport 必要性对照报告：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-17-transport-necessity.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-17-transport-necessity.md)
- Conduit IoT · transport 身份池多活验收报告：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-19-transport-multi-active.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-19-transport-multi-active.md)
- Conduit IoT · G1、Redis 连接池与身份数 K 对照压测报告：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-12-02-perf-gc-redis-pool-k.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-12-02-perf-gc-redis-pool-k.md)
- Conduit IoT · K = 16 断网补传补测交接：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/handoffs/2026-12-02-perf-k16-outage-retest.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/handoffs/2026-12-02-perf-k16-outage-retest.md)
- Conduit IoT · 拆分部署说明（升级、调大 K、回退）：[https://github.com/Clarence404/conduit-iot/blob/83f63df/deploy/split/README.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/deploy/split/README.md)
- Conduit IoT · 设备接入指南：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/device-integration.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/device-integration.md)
- Conduit IoT · Roadmap：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/roadmap-saas.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/roadmap-saas.md)
- EMQX 文档：[https://docs.emqx.com/zh/emqx/latest/](https://docs.emqx.com/zh/emqx/latest/)

> 下一篇：[数据流水线](./4_pipeline) —— 总线接口与 Redis Streams 实现、消费与认领、重试与死信、批处理、微批、积压观测
