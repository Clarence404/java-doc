---
description: 不丢的两档定义、设备留副本等回执、写入总线后才确认、EMQX 内存持久会话、从单活选主到身份池多活
---

# 可靠上报与接入层主备

> 前置阅读：[设备接入与鉴权](./1_access)、[通信协议](../1_basics/1_protocol)、[分布式锁](/distributed/4_lock)

设备收到 PUBACK 不等于数据已经进了平台：Broker 可能在把消息交给下一跳之前崩溃。本篇讲 Conduit 怎么定义「不丢」、设备侧的回执与重发、transport 的确认顺序与 EMQX 会话选择，以及接入层从 Redis 锁单活多备走到身份池多活的来历，基线为 JDK 21、Spring Boot 3.5。

---

## 一、「不丢」指的是什么

先把话说准。Conduit 对上报数据的承诺分两档，区别只在报文顶层有没有 `id`：

| 设备 | 保证 | 哪些情况会丢 |
|------|------|-------------|
| 带 `id`（可靠上报，V0.2-R2） | 端到端：设备收到**平台业务回执**之前保留本地副本，超时原样重发 | 设备自己断电且待确认队列没有落盘 |
| 不带 `id` | 逐跳 QoS 1：每一跳收妥后才向上一跳确认 | EMQX 进程重启或崩溃、会话队列溢出（有计数） |

「逐跳」指链路上的四跳各自守住「下一跳收妥前不松手」：

| 跳 | 谁在等确认 | 确认点 |
|----|-----------|--------|
| 设备 → EMQX | 设备等 PUBACK | EMQX 收到（**不代表落盘**） |
| EMQX → transport | EMQX 等订阅端的 PUBACK | transport 把消息写进 Redis Streams 成功 |
| transport → Redis | transport 等 `XADD` 返回 | Redis 已刷盘（`appendfsync always`） |
| Redis → server | 消费组等 `XACK` | 写入 InfluxDB 与最新值都成功，见 [数据流水线](./4_pipeline) |

后三跳都在平台自己手里，e2e 验证过杀 server、杀 transport 都不丢。**唯一守不住的是第一跳**：PUBACK 由 EMQX 发出，而 EMQX 把消息交给 transport 之前如果被强杀，这条已确认的消息就没了。所以端到端的兜底只能交给设备，这是 V0.2-R2 做的事。

![可靠上报的确认链路与实例接管](../../assets/iot/conduit-reliable-uplink.svg)

上半部分是 ①～⑦ 的确认链路：消息由持有对应 MQTT 身份的那个 transport 实例接收。下半部分是实例崩溃后的接管：它持有的身份租约 15 秒后过期，其他实例在下一次检查时按配额抢走这些身份，用同一个 clientId 重连，EMQX 会话里排队的消息随之补发。2026-11-19 之前是单活选主、由备实例整体接管，见第六节；身份池的设计见 [transport 多活与连接风暴](./3_transport_multi_active)。

MQTT QoS 与会话的通用原理见 [通信协议](../1_basics/1_protocol)，客户端侧的写法见 [MQTT 客户端](../2_access/3_mqtt_client)，这里只讲 Conduit 的取舍。

---

## 二、为什么 PUBACK 不够

这不是推理出来的，是 2026-10-19 用独立的测试容器实测出来的（[持久性验证](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/durability-validation.md)）。做法：订阅端先建好持久会话后离线，发布端发 500 条 QoS 1 并逐条等到 PUBACK，然后注入故障，恢复后看订阅端能取回多少。当时 EMQX 5.10.5 还开着磁盘持久会话。

| 故障 | 轮次 | 500 条中未取回 | 会话恢复 |
|------|-----|---------------|---------|
| 强杀 EMQX 进程 | 1 | 15 | 是 |
| 强杀 EMQX 进程 | 2 | 124 | 是 |
| 强杀 EMQX 进程 | 3 | 0 | 是 |
| 客户机强制重启 | 1 | 0 | 是 |
| 客户机强制重启 | 2 | 500 | 否 |
| 客户机强制重启 | 3 | 500 | 否 |

丢的都是尾部、且都已经 PUBACK。报告里对照了 EMQX `e5.10.5` 标签的源码：持久消息以 `sync => false` 提交，经 `gen_server:cast` 异步排队，默认 100 毫秒刷新一次，底层 RocksDB 的写选项为空。也就是说 PUBACK 发出时消息还在内存缓冲里，把刷新间隔调小也消不掉「异步排队」和「底层刷盘」这两道边界。

同一轮实验还顺带定了 Redis 的刷盘策略：客户机强制重启时，`appendfsync everysec` 三轮分别丢 99、100、100 条已确认的写入，`always` 三轮都是 0。代价是单连接 `XADD` 吞吐从 27,855 条/秒降到 5,643 条/秒，Conduit 选了 `always`，因为 transport 正是拿 `XADD` 的返回当作「可以向上一跳确认」的依据。

结论只有一条路：**第一跳绕不开、调参也救不了，那就让设备在收到平台回执前不删本地副本**。此后平台内部任何一环崩溃，设备重发即可。

---

## 三、设备侧：留副本、等回执、原样重发

### 1、协议契约

上行报文不变，只是把原来「可选、仅用于追踪」的 `id` 改成了开关：

```json
{ "id": "dev01-000123", "ts": 1760400000000, "params": { "Ua": 220.1 } }
```

| 字段 | 规则 |
|------|------|
| `id` | 字符串，1～128 个字符，同一设备内唯一，建议「设备标识 + 单调序号」；带上即启用可靠上报 |
| `ts` | 带 `id` 时必填，重发时保持不变 |

`ts` 必填是重发不产生重复点的前提：时序库按「同设备、同时间戳」覆盖，缺 `ts` 时平台用接收时间，重发一次就多一个点。缺 `ts` 时平台照常回执，只记一行 WARN（同一设备每分钟最多一行），不拒绝也不进死信，因为拒绝只会让设备无限重发。

回执：

| 项 | 取值 |
|----|------|
| 主题 | `conduit/{productKey}/{deviceKey}/down/ack` |
| 内容 | `{"id": "<上行的 id>", "ts": <平台接收时间毫秒>}` |
| QoS | 0 |
| 粒度 | 一条上行一条回执，不合并 |

- **为什么是 QoS 0**：回执丢了的后果只是设备重发，而重发是安全的；用 QoS 1 的话设备离线期间 EMQX 会替它攒一堆回执，这些数据设备上线后本来就要重发
- **回执表示「平台已持久接收」，不表示「已入库」**：确认点是写入 Redis 总线成功，物模型校验在之后的流水线里做；校验不合格的测点照样被剔除并留死信记录，重发改变不了结果。等写完 InfluxDB 再回执会把链路拉长，而 Redis 之后的重试本来就由流水线保证
- **ACL 不用改**：设备已有的订阅权限 `conduit/+/{deviceKey}/down/#` 覆盖回执主题

### 2、参考实现：模拟器的待确认队列

`conduit-simulator` 既是演示设备，也是设备开发者的参考实现。核心是每台设备一个 [`PendingReportQueue`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-simulator/src/main/java/dev/conduit/simulator/PendingReportQueue.java)：

```java
synchronized boolean offer(String id, String topic, byte[] payload, long sentAt) {
    if (reports.size() >= capacity || reports.containsKey(id)) {
        return false;                       // 满了就不收：上游暂停产生新数据，不丢旧的
    }
    reports.put(id, new PendingReport(id, topic, payload, sentAt));
    return true;
}

synchronized boolean acknowledge(String id) {
    return reports.remove(id) != null;      // 回执按 id 出队，乱序到达也对
}

synchronized List<PendingReport> claimExpired(long now, Duration timeout) {
    // 领取所有超时消息用于重发，同时把发送时间推进到 now，防止并发重复重发
}
```

- **payload 入队后只读**：重发的 `id`、`ts`、测点值与第一次完全相同
- **超时 30 秒重发**（`SIM_ACK_TIMEOUT_MS`），**队列上限 1000**（`SIM_MAX_PENDING`）
- **满了背压而不是丢弃**：暂停产生新数据，不删最旧的

::: warning 模拟器的队列只在内存
它用来验证平台侧。真实设备必须把待确认队列写进本地存储，先落盘再发送，否则设备自己断电照样丢数据。
:::

断网恢复后的重连与补传节奏，设备接入指南另有规定（随机延迟重连、每台每秒补传不超过 1 条、积压一律带 `id`），来历是一次 2.5 万台的断网补传压测，见 [transport 多活与连接风暴](./3_transport_multi_active)。

---

## 四、transport：写入总线成功后才确认

transport 用 HiveMQ MQTT Client 的手动确认。每条连接收到消息后组装成 `RawMessage`，交给本实例唯一的合批提交器 [`SharedBatcher`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/mqtt/SharedBatcher.java)：本实例所有连接的消息合成一批 `XADD`，写成功后按提交顺序逐条回调（微批的参数留给 [数据流水线](./4_pipeline)，为什么要实例内合批见 [transport 多活与连接风暴](./3_transport_multi_active)）。确认顺序写在回调里，见 [`MqttProtocolAdapter#onPublish`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/mqtt/MqttProtocolAdapter.java)：

```java
// 回调只在整批写入总线成功之后、在合批线程上按提交顺序执行
batcher.submit(message, () -> !s.stopping, () -> {
    try {
        if (t.type() == MessageType.PROPERTY) {
            sendReliableAck(s, t, message);       // 先发业务回执
        }
    } finally {
        acknowledge(publish);                     // 再向 EMQX 确认；回执出任何异常都照样确认
    }
});
```

合批器这一侧（节选）：

```java
private void commit(List<Entry> batch) {
    List<Entry> written = publishAllWithRetry(batch);   // 反复提交到全部写入总线
    if (written == null) {
        return;                                          // 合批器关闭：一条都不回调，也就不 ACK
    }
    for (Entry e : written) {
        if (!e.live().getAsBoolean()) {
            continue;                                    // 所属会话已停：不回 PUBACK，由 EMQX 重投给接手者
        }
        e.onCommitted().run();                           // 业务回执 + PUBACK
    }
}
```

- **顺序固定为「XADD 成功 → 业务回执 → PUBACK」**：任何一步之前崩溃，EMQX 那边这条消息都还是未确认，连接重连或身份被接管后会重投
- **失败的条目原地阻塞重试，不跳过**：EMQX 的 `mqtt.retry_interval` 默认是 `infinity`，已投递未确认的消息不会重传，只在客户端重连时才重投；一条失败后放着不管，就永久占住一个在途槽位，攒满窗口后 EMQX 不再投递，整条接入链路停摆。重试按 1 秒起翻倍、30 秒封顶
- **每轮只重新提交还没成功的条目**：Redis 管道不是原子的，一批里可以部分成功，逐条区分才不会把已写入的重复写一遍
- **会话已停的条目不写、不确认**：每次写入前（含每次重试前）剔除所属连接已停止的条目，消息留在 EMQX 会话里，由接手这个身份的连接重新收到
- **回执失败只记 WARN**：不重试；回执抛异常也照样 PUBACK（放在 `finally` 里），设备收不到回执自然会重发。早先回执的同步异常会吞掉 PUBACK，让这条消息一直占着在途槽位，2026-11-19 终审时修掉
- **确认失败不当作总线失败**：消息已在总线里，重复投递交给 Broker 的至少一次语义
- **合批线程不会被一个 `Error` 杀死**：意外错误只放弃当前批（不 ACK，等连接重连时由 EMQX 重投），循环继续，计入 `conduit.transport.batcher.failures`

回执只对上行属性数据发（`MessageType.PROPERTY`）：EMQX 的上下线事件不回执，V0.4-A1 新增的设备指令回执 `up/reply` 也不回执。要不要回执由 [`ReliableUplink#extract`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/mqtt/ReliableUplink.java) 决定：用流式解析只看顶层的 `id` 与 `ts`，其余字段直接跳过；不是 JSON 对象、`id` 不是 1～128 个字符的字符串、载荷超过 64 KB，都当作没带 `id`。这样 transport 不必知道产品用哪种解码器，仍然只是「搬运」。

---

## 五、EMQX 会话怎么选

transport 离线（重启、实例宕机后身份待接管）期间，设备还在上报，这些消息要有地方排队。MQTT 的做法是订阅端用持久会话：`cleanStart=false` 加一个会话过期时间，Broker 按 clientId 替离线的订阅端攒消息。

| 配置 | 值 | 在哪 |
|------|----|------|
| `cleanStart` | `false` | transport 连接参数 |
| 会话过期 | 86400 秒（`session-expiry-seconds`） | transport 连接参数 |
| `durable_sessions.enable` | `false`（磁盘持久会话关闭） | EMQX |
| 设备会话的队列 `mqtt.max_mqueue_len` | 50000（EMQX 默认 1000） | EMQX，`EMQX_MAX_MQUEUE_LEN` |
| transport 会话的队列（zone `transport`） | 每个身份 60000，默认 16 个身份合计约 96 万条 | EMQX，`EMQX_TRANSPORT_MAX_MQUEUE_LEN` |
| `mqtt.max_inflight` | 512（拆分部署 1024） | EMQX，`EMQX_MAX_INFLIGHT` |
| `force_shutdown.max_heap_size` | 256MB，实际按 1.5 倍即 384 MB 触发 | EMQX，单个连接进程的堆上限 |
| `force_shutdown.max_mailbox_size` | 10000；zone `transport` 为 200000 | EMQX，单个连接进程的信箱上限 |

transport 连的是 EMQX 只供它使用的内部监听器（1884，zone `transport`），设备连 1883。transport 的信箱和队列单独放宽，是因为断网补传的洪峰曾把订阅连接的信箱冲过 1 万条、连接被强杀、内存会话随之丢失，来历见 [transport 多活与连接风暴](./3_transport_multi_active)。

EMQX 5 的持久会话有两种，区别在离线消息放哪：

| | 内存持久会话 | 磁盘持久会话（`durable_sessions`） |
|--|-------------|----------------------------------|
| 离线消息 | 会话进程里的内存队列 mqueue | 内置的持久存储 |
| 订阅端断开重连 | 补发 | 补发 |
| EMQX 重启 | **未投递的消息丢失** | 设计上保留 |
| 积压过大时 | 溢出丢弃，计入 `mqueue_dropped`，停压后自愈 | 实测静默楔死 |

V0.2-R 最初选的是磁盘持久会话，2026-10-28 关掉了，结论先放这里：3,000 条/秒压测约 70 秒后投递永久停止，而连接、健康检查、两侧日志全是正常的；重启 transport 触发会话重放，连接进程超堆被杀，再重连再被杀，唯一的出路是丢弃会话连同里面约 29 万条积压。同样负载换成内存会话，丢弃有计数、停压后自己排空。**失败模式从「静默、整批、必须人工」变成「可见、有界、自愈」**，排查过程与数据见 [压测与瓶颈排查](./10_capacity)。

选内存会话要接受两件事：

- **mqueue 有上限，溢出就丢**：默认 1000 条太小。V0.2-R 立项前实测过，订阅端离线期间发 2000 条 QoS 1，默认配置重连后只收到 1000 条。transport 会话的队列要盖住实例宕机到身份被接管的窗口
- **EMQX 重启不保留未投递的消息**：这正是第一节「不带 `id` 的设备会丢」的来源，也是可靠上报存在的理由

还有一条容易忽略的约束：**mqueue 住在连接进程的堆里，和 `max_heap_size` 共用一个上限**。所以规则是调大队列前先确认堆的余量，而不是反过来上调堆上限。这条约束被实测撞到过两次：

- **10-28 容量压测**：把队列填满 100000 条时，会话进程的堆涨到 513 MB，超过上限被杀，整个队列随之丢失，折合每条约 5.4 KB
- **11-12 拆分部署压到崩溃**：队列先试 10 万，过载时连接先被堆超限反复强杀；改为 5 万后零强杀，15,000 条/秒以内无损。11-13 起全部部署包统一为队列 5 万、信箱 10000、开启强杀、堆 256MB（[会话上限设计](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-12-split-emqx-capped-session-design.md)）

transport 会话的队列后来单独放进 zone `transport`，堆上限仍沿用全局值；按每条 1.9～5.4 KB 估算 EMQX 内存的方法也在 [transport 多活与连接风暴](./3_transport_multi_active) 里。

---

## 六、单活多备：Redis 锁选主

这是 V0.2-R（2026-10-16）到 2026-11-19 的接入层设计，**已由身份池多活取代**，代码里的 `leader/` 包已删除。下面只交代它是什么、为什么当初这样定、哪些做法留了下来，多活的设计、代码与验证见 [transport 多活与连接风暴](./3_transport_multi_active)。

**为什么当初只让一个实例连 EMQX**：持久会话按 clientId 记账。两个 transport 各用各的 clientId 订阅同一个过滤器，每条消息会被投两份；想让它们分摊就得用共享订阅，而 V0.2-R 立项时实测 EMQX 5.8.6 的磁盘持久会话拒绝共享订阅（SUBACK 返回 `Shared Subscriptions not supported`）。于是定了「所有实例共用一组 clientId，同一时刻只有主实例连接」，切换时新主用同一组 clientId 连上去，就接管了同一组会话和里面排着的消息。

**怎么选主**：Redis 键 `conduit:transport:leader`，值为实例 id；抢锁、续期、释放是三段先比对值再操作的 Lua，抢锁比 `SET NX PX` 多一支「键里已经是本实例就续上」。抢锁每 2 秒、续期每 5 秒、ttl 15 秒；续期失败（锁不属于自己、Redis 报错或超时）立即断开全部连接下台，Redis 不可用时全体待命。主实例崩溃时备实例最长约 17 秒接管（ttl 加一次抢锁间隔），之后还要连接、订阅。原理见 [分布式锁](/distributed/4_lock)。

**负载下强杀主实例**：2026-10-29 在压测机上按 10,000 条/秒持续发压，第 40 秒 `docker kill` 主 transport（[压测报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-10-29-vm-max-throughput.md) 第 6 节）。客户端实发与 InfluxDB 行数都是 1,199,999，EMQX 丢弃与死信都是 0；备实例约 25 秒后接管，流水线多处理的 1,742 条是重复（主实例被杀的瞬间已写入 Redis、还没向 EMQX 确认的消息被重投），InfluxDB 按同设备同时间戳覆盖吸收掉了。这是「至少一次 + 下游幂等」在一次真实切换里的完整样子，多活之后同样成立。

**为什么拆掉**：10-28 磁盘持久会话已关、10-29 共享订阅已恢复，单活的前提不在了，代价却还在：同一时刻只有一个实例工作，吞吐受单实例限制、不能横向扩展；Redis 一次命令超时就整体切换（11-16 压测中 AOF 重写导致续锁失败，另一实例 23 秒后接管）。2026-11-17 路线图把它记为历史包袱，11-19 实施身份池多活。

**留下来的做法**：

- 租约的三段 Lua 原样沿用，只是从一把锁变成 K 个身份各一把；旧选主键只用来检测旧版是否还在运行，新版不写它（混跑保护）
- **续期失败立即断开**：宁可短暂没人接，也不能让两个实例同时连同一个 clientId
- **不用 HiveMQ 的自动重连**：断线后先确认仍持有，再重连；否则失去资格的一方会自动连回来，用同样的 clientId 把接手者踢掉，两边互踢
- **任期号**：启动连接可能要等几秒，期间可能已经失去资格；连接在发出 CONNECT 之前和订阅之前各查一次
- **`connected` 从严**：SUBACK 里只要有一个订阅被拒就算启动失败；HiveMQ 只在全部被拒时才让 future 异常完成，部分被拒要自己查
- **正常停止要给够时间**：先断开 MQTT 再释放租约，Compose 默认只等 10 秒，两个 transport 都配 `stop_grace_period: 20s`

---

## 七、主实例的多条连接与共享订阅

2026-10-29 起，单活的主实例不再只开一条连接，而是开多条（默认 4，11-16 改为 8），用共享订阅分摊投递。原因是压测定位出来的：EMQX 里每条连接是一个 Erlang 进程，单核封顶，单连接时全平台上行挤过同一个进程，信箱持续增长直至被强杀，数据见 [压测与瓶颈排查](./10_capacity)。多活之后这些规则大部分保留下来，只是连接分散到了各个实例上：

| 项 | 10-29（单活） | 现在（多活） |
|----|-------------|-------------|
| 连接从哪来 | 主实例开全部 K 条 | 身份池的 K 个身份按配额分到各实例，默认 K = 16 |
| clientId | 第 0 条 `conduit-transport`，第 i 条 `conduit-transport-i` | 相同；必须保留 `conduit-` 前缀，transport 的超级用户鉴权靠它 |
| 订阅 | `$share/conduit-transport/conduit/+/+/up/#` | 相同 |
| 分发策略 | `hash_clientid`，单设备保序 | `round_robin`，下游不依赖顺序，负载更均匀 |
| 上下线事件 `$SYS/...` | 只由第 0 条订阅 | 由持有身份 0 的实例订阅 |
| 从单连接升级 | 第 0 条沿用旧 clientId 接管旧会话，订阅成功后退订旧的非共享过滤器 | 相同，由持有身份 0 的实例执行 |
| 只有一条 | 旧 clientId、普通订阅、不退订，即回退开关 | K = 1 仍是回退开关 |

退订旧过滤器这一步的细节：旧部署在 EMQX 里留着 clientId 为 `conduit-transport`、挂着非共享订阅的会话。沿用这个 clientId 接管它，会话里排队的消息照常补发；但不处理那条旧订阅，这条连接会继续通过它收到**全部**上行，共享订阅形同虚设。退订只影响之后新消息的路由；全新安装时 EMQX 回 `NO_SUBSCRIPTIONS_EXISTED`，视为成功；其他原因码视为启动失败，宁可连不上也不带着一条全量的非共享订阅静默运行。

设计共享订阅时最大的疑问是：**组内成员全部离线时，EMQX 会不会直接丢？** 10-29 用 4 个持久会话的探测成员各发 6,000 条测过：全员离线后重连补收 6,000 条、零丢弃；4 个中 1 个离线时，在线 3 个收 4,518 条，离线者重连补收 1,481 条。**派给离线成员的消息排进它的会话、等它回来，不改派给别的成员。** 这个行为正是身份池要「固定身份、由别的实例接管同一个 clientId」的原因。

::: warning 分发策略的键在 mqtt 下
`shared_subscription_strategy` 写在 `broker` 下面（环境变量 `EMQX_BROKER__...`）会被 EMQX 5.10 静默忽略，命令照样成功。这类「命令成功但没生效」的配置，一律以回读运行中的值为准。
:::

---

## 八、验证

端到端的验证在 `conduit-e2e` 模块，`-Pe2e` 才运行：Testcontainers 起 PostgreSQL、Redis、InfluxDB 3、EMQX 的临时环境，本地以 jar 启动 1 个 server 和 3 个 transport（初始 K = 16），测试代码扮演设备并直接杀进程。和本篇相关的五个场景各 10 台设备、每台 50 条，断言三件事：**InfluxDB 里恰好 500 条、没有死信、消费组里没有未确认的消息**。

| 场景 | 故障注入 | 靠什么不丢 |
|------|---------|-----------|
| 1 | 发送中途强杀 server，3 秒后重启 | 消费组未确认消息被重新认领 |
| 2 | 强杀任一 transport | 其他实例接管它的身份，会话队列补发 |
| 3 | 3 个 transport 都结束约 20 秒再启动 | EMQX 内存会话的 mqueue |
| 4 | 重启 EMQX 容器 | 带 `id` 的设备重发 |
| 5 | SIGKILL 强杀 EMQX 再原地启动 | 带 `id` 的设备重发 |

场景 4 的预期是随会话选择一起改的：磁盘持久会话时期它用普通设备，换成内存会话后未投递消息不再保留，改用带 `id` 的设备。为了确认场景 4、5 不是「重启时恰好没有在途消息」而空过，测试设备加了重发计数：两个场景各重发 20 条，确实触发了重发（样本只有一次，没有评估波动）。其余场景（设备连内部监听器被拒、扩缩容、在线调大 K、指令往返）见 [transport 多活与连接风暴](./3_transport_multi_active)，到 2026-11-25 共 11 个场景全部通过。

| 结论 | 证据 | 类型 |
|------|------|------|
| 故障场景计数恰好、无死信、无待确认 | [`ReliabilityE2EIT`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-e2e/src/test/java/dev/conduit/e2e/ReliabilityE2EIT.java)，[V0.2-R2 测试报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-10-20-reliable-uplink.md)、[会话修复验证报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-10-28-session-wedge-fix-verification.md) | e2e |
| 带 `id` 的上报在写入总线后收到回执，内容与 `id` 一致 | [`MqttProtocolAdapterIT#acknowledgesAReliablePropertyAfterWritingItToTheBus`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/mqtt/MqttProtocolAdapterIT.java) | 集成 |
| 停止期间发布的消息重连后全部收到；同 clientId 的第二条连接踢掉第一条 | 同上，`#receivesEveryMessagePublishedWhileStopped`、`#aSecondConnectionWithTheSameClientIdKicksTheFirstWhichStaysDown` | 集成 |
| 回执在写入总线之后、PUBACK 之前；回执发送失败或抛异常照样 PUBACK；会话停止后不 ACK 待写条目 | [`MqttProtocolAdapterTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/mqtt/MqttProtocolAdapterTest.java) | 单元 |
| 写成功才回调、只重试失败条目、整批异常后不重复也不漏回调、已停会话的条目不写不 ACK | [`SharedBatcherTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/mqtt/SharedBatcherTest.java) | 单元 |
| 顶层 `id` / `ts` 的提取，非法 JSON、非法 `id`、超大载荷不启用回执 | [`ReliableUplinkTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/mqtt/ReliableUplinkTest.java) | 单元 |
| 回执乱序也按 `id` 出队、超时重发内容不变、队列满时拒收 | [`PendingReportQueueTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-simulator/src/test/java/dev/conduit/simulator/PendingReportQueueTest.java) | 单元 |
| 各身份的 clientId、共享过滤器、上下线事件只由身份 0 订阅、序号可超过启动时的 K | [`MultiConnectionTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/mqtt/MultiConnectionTest.java) | 单元 |

单活时期的选主测试（`RedisLeaderLockIT`、`LeaderElectionIT` 等）随 `leader/` 包一起删除，身份分配的测试见 [transport 多活与连接风暴](./3_transport_multi_active)。

### 正常交接与旧版 EMQX 的补发错位

V0.2-R 做完时留过一个已知问题：主 transport **正常停止**（发了 DISCONNECT）时，停止瞬间已收到未确认的消息，在新主接管后被 EMQX 5.8.6 的磁盘持久会话以错误的内容重发，重发的是早已确认过的旧消息，导致少量丢失；强杀反而不复现。2026-10-19 把各部署包统一到 EMQX 5.10.5 之后，专项实验 9 次结果全部正确，没有再复现。

这个结论只覆盖「transport 正常交接」，和第二节「Broker 自己被强杀会丢已确认消息」是两个不同的故障边界：前者已解决，后者由可靠上报覆盖。多活之后身份的让出与接管频繁得多（扩缩容、再平衡），走的是同一条「断开 → 别的实例用同一 clientId 接管」路径。

---

## 九、已知限制

- **Broker 被强杀、断电或重启**：不带 `id` 的设备会丢已 PUBACK 但还没投递给 transport 的消息，这是设备接入契约里明确写出来的缺口；带 `id` 的设备由本地副本覆盖。`id` 目前仍是可选，改成必填是对外契约的收紧，没有做
- **设备自己断电**：平台管不到。模拟器的队列只在内存，真实设备要自己落盘
- **回执不代表入库**：InfluxDB 的 2xx 表示数据进了操作系统页缓存而不是磁盘，断电可能丢掉内核回写窗口内的数据；补救手段是从 Redis 上行流按时间范围重放，见 [时序存储与历史查询](./5_telemetry)
- **幂等靠同设备同 `ts` 覆盖**，没有按「设备 + id」去重：设备不带 `ts` 且回执又丢了时，重发会多出一个时间不同、值相同的点
- **会话队列有界**：transport 离线或 Redis 不可用期间，消息排在 EMQX 内存会话里（默认每个身份 6 万条），溢出即丢并计入 `dropped_msgs`；实例宕机到身份被接手约 15～17 秒，这段时间该实例那一份消息晚到但不丢
- **补传洪峰的时延**：数据守恒，但 2.5 万台断网补传期间 p99 仍超过 1 秒，靠设备侧随机延迟与限速补传缓解，见 [transport 多活与连接风暴](./3_transport_multi_active)
- **持久性验证的范围**：客户机强制重启模拟不了物理磁盘或控制器断电，结论限于那套虚拟机与存储栈

---

## 小结

- 「不丢」分两档：带 `id` 的设备端到端不丢，不带的只有逐跳 QoS 1；差别来自第一跳，EMQX 的 PUBACK 不代表落盘，实测强杀能丢掉已确认的尾部消息
- 设备带 `id` 与 `ts` 上报，本地留副本；平台在写入 Redis 总线成功后发 QoS 0 回执，含义是「已持久接收」而不是「已入库」；收不到就原样重发，靠同设备同 `ts` 覆盖吸收重复
- transport 的顺序是「XADD 成功 → 业务回执 → PUBACK」，由实例级合批器在整批写成功后回调；失败条目原地阻塞重试，回执出错也照样 PUBACK，不留下未确认的消息占住在途窗口
- EMQX 用内存持久会话：`cleanStart=false`、会话保留 86400 秒；设备会话队列 5 万，transport 会话走专用 zone，每个身份 6 万；mqueue 与连接堆共用上限，调大队列前先看堆；磁盘持久会话在积压下会静默楔死，已关闭
- 接入层原是 Redis 锁单活多备，为磁盘持久会话不支持共享订阅而定；10-29 主实例开多条连接共享订阅，10,000 条/秒下强杀主实例零丢失；2026-11-19 前提不在后改为身份池多活，续期失败立即断开、不用自动重连等安全规则保留下来
- 共享订阅不把离线成员的消息改派，这是身份池必须固定 clientId、由其他实例接管的原因
- 实测：e2e 故障场景计数恰好；多活的设计、扩缩容验证与 K 的取舍见 [transport 多活与连接风暴](./3_transport_multi_active)

## 参考资料

- Conduit IoT · 持久性验证：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/durability-validation.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/durability-validation.md)
- Conduit IoT · V0.2-R 可靠性加固设计：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-10-16-conduit-v0.2r-reliability-design.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-10-16-conduit-v0.2r-reliability-design.md)
- Conduit IoT · V0.2-R2 端到端可靠上报设计：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-10-20-conduit-reliable-uplink-design.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-10-20-conduit-reliable-uplink-design.md)
- Conduit IoT · EMQX 会话楔死修复设计：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-10-28-conduit-emqx-session-wedge-fix-design.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-10-28-conduit-emqx-session-wedge-fix-design.md)
- Conduit IoT · transport 多连接共享订阅设计：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-10-29-conduit-transport-shared-subscription-design.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-10-29-conduit-transport-shared-subscription-design.md)
- Conduit IoT · 拆分部署 EMQX 会话上限设计：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-12-split-emqx-capped-session-design.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-12-split-emqx-capped-session-design.md)
- Conduit IoT · transport 身份池多活设计：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-17-conduit-transport-multi-active-design.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-17-conduit-transport-multi-active-design.md)
- Conduit IoT · 设备接入指南：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/device-integration.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/device-integration.md)
- EMQX 文档：[https://docs.emqx.com/zh/emqx/latest/](https://docs.emqx.com/zh/emqx/latest/)
- Redis 文档 · Persistence：[https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/)
- MQTT Version 5.0（OASIS）：[https://docs.oasis-open.org/mqtt/mqtt/v5.0/mqtt-v5.0.html](https://docs.oasis-open.org/mqtt/mqtt/v5.0/mqtt-v5.0.html)

> 下一篇：[transport 多活与连接风暴](./3_transport_multi_active) —— 单活多备的局限、断网补传冲垮订阅连接、内部监听器、身份池与精确配额、升级回退与混跑保护、K 取 16 的依据
