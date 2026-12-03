---
description: 物模型服务与参数校验、在线下发、下行流经 transport、按 id 去重、指令状态机与超时清扫、宕机认领重发
---

# 设备指令下发

> 前置阅读：[物模型与解码](./2_thing_model)、[指令下发与服务调用](../3_platform/4_command)

V0.4-A1 给 Conduit 补上第一条下行链路：运维人员在设备详情页对一台在线设备调用物模型里定义的服务，几秒内看到设备的执行结果并留下记录。本篇讲服务定义与参数校验、下发接口、经 transport 的下行流、设备回执与去重、指令状态机与超时清扫，以及指令消息在流水线里的位置，基线为 JDK 21、Spring Boot 3.5。

---

## 一、要解决的问题

V0.4 之前 Conduit 只有上行：设备能上报，平台不能给设备发任何东西，设备能订阅的下行 topic 只用来收可靠上报的业务回执 `down/ack`。通用的做法在 [指令下发与服务调用](../3_platform/4_command) 里讲过：请求与应答怎么配对、命令状态机、幂等与超时、离线设备怎么办。落到 Conduit 上，[设计文档](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-25-conduit-v0.4a1-device-commands-design.md) 先写了一份「失败标准」，即使功能能用，出现下面任何一条也算没做好：

| 失败标准 | 对应的设计 |
|---------|-----------|
| 设备超时没回执，却显示「失败」或「未执行」 | 状态区分「确定没执行」（`NOT_SENT`）与「结果未知」（`TIMED_OUT`），见第六节 |
| 设备离线时指令被静默丢弃，用户看不到原因 | 下发前查在线状态，离线直接返回 409，见第三节 |
| 一条指令被设备执行两次，而协议没有给设备去重的依据 | 每条指令带全局唯一的 `id`，设备按 `id` 去重，见第五节 |
| 下发阻塞上行 | 下行用独立的流和独立的线程；指令消息排在属性写库之后处理，见第四、七节 |
| 越权：对无权访问的设备下发，或看到其他租户的指令记录 | 设备一律先经租户与范围过滤取得，回执按租户、设备、指令 id 三者匹配 |

V0.4-A「设备控制最小闭环」被拆成三步，各自单独写设计文档：A1 单设备指令（本篇）、A2 期望属性与设备影子（离线下发）、A3 批量任务。所以 A1 刻意做得窄：只对在线设备下发，不排队、不能取消，没有批量，服务只定义输入参数，回执里的 `data` 原样保存、不校验。

![单设备指令的下行与回执：server 写下行流，transport 消费后以 QoS 1 发布，发送报告与设备回执沿上行流回到流水线改写状态](../../assets/iot/conduit-command-flow.svg)

---

## 二、物模型里的服务

[物模型与解码](./2_thing_model) 里讲过，V0.2-A 只做了物模型三要素里的属性，服务当时就写明「留给下行命令那一版」。V0.4-A1 新增表 `product_service`（[`V11__device_commands.sql`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/resources/db/migration/V11__device_commands.sql)），一个产品一组服务。演示数据里智能水表的「开关阀」是这样定义的（[`V12__command_demo_seed.sql`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/resources/db/migration/V12__command_demo_seed.sql)）：

```json
{
  "identifier": "setValve", "name": "开关阀", "description": "远程开启或关闭水表阀门",
  "inputParams": [
    {"identifier": "open", "name": "开阀", "dataType": "BOOL", "required": true,
     "min": null, "max": null, "decimals": null, "enumItems": null, "unit": null}
  ],
  "timeoutSeconds": 10
}
```

| 字段 | 规则 |
|------|------|
| `identifier` | `^[A-Za-z][A-Za-z0-9_]{0,63}$`，同一产品内唯一，与属性的标识规则相同 |
| `inputParams` | jsonb 数组，最多 16 个；类型 DOUBLE / INT / BOOL / TEXT / ENUM，上下限、小数位、枚举项的约束规则与属性相同；`required` 缺省为必填 |
| `timeoutSeconds` | 5～60 秒，默认 10；指令的有效期 `expiresAt` 就是下发时间加这个值 |

- **约束检查复用属性的规则**：[`ServiceRules`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/java/dev/conduit/server/thingmodel/ServiceRules.java) 把参数的类型与约束交给 `PropertyRules` 检查，只多一条「整数类型不能设置小数位」；数据库再用 `check` 约束守一遍标识格式、超时范围和「参数必须是数组」
- **只有输入参数**：输出参数定义不在 A1 范围内，设备回执的 `data` 原样存、原样展示
- **指令记录存快照**：`device_command` 保存下发时的服务标识与参数，服务之后被改名或删除，已有记录不受影响，回执照常更新状态
- **接口与权限**：`GET/POST /api/v1/products/{productKey}/services`、`PUT/DELETE …/services/{identifier}`，读需要 `product.read`，写需要 `product.manage`；界面上产品物模型分「属性」「服务」两个子标签

### 1、下发时的参数校验

服务定义规定了参数长什么样，下发时由 [`CommandParamValidator`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/java/dev/conduit/server/command/CommandParamValidator.java) 逐个检查，并把值规范化成之后直接存储、直接下发的类型：

| 类型 | 接受 | 拒绝 |
|------|------|------|
| BOOL | JSON 布尔值 | `"yes"`、`1` |
| INT | JSON 整数 | `1.0` 这样的小数写法 |
| DOUBLE | 有限数字，按 `decimals` 四舍五入后再判上下限 | `1e400` 这种超出 double 范围的数字、舍入后溢出的数字 |
| ENUM | 与某个枚举项相等的整数 | 不在枚举里的值 |
| TEXT | 字符串，不超过 256 字符 | 超长文本 |

- **对象和数组一律拒绝**，未定义的多余参数也拒绝；值为 JSON `null` 视同没传
- **一次报全部错误**：返回 400，消息形如「参数 open：必须是布尔值；参数 x：未定义的参数」，不建记录
- **为什么平台要校验**：参数错了设备一样会回执失败，但那时记录已经建了、指令已经发了；在入口拦住，设备收到的永远是符合定义的参数

物模型的类型体系、上下限和小数位的含义见 [物模型与解码](./2_thing_model)，这里不再重复。

---

## 三、下发接口：只对在线设备

`POST /api/v1/devices/{deviceKey}/commands`，请求体 `{"service":"setValve","params":{"open":false}}`，成功返回 202 和 PENDING 状态的指令记录。[`CommandService#issue`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/java/dev/conduit/server/command/CommandService.java) 的检查顺序是固定的，**任一步失败都不建记录**：

| 步 | 检查 | 失败时 |
|----|------|-------|
| ① | 取设备，经租户与项目 / 站点范围过滤 | 404（范围外与不存在一样） |
| ② | 设备是否启用 | 409 `DEVICE_DISABLED` |
| ③ | 设备是否在线（Redis 在线状态 `online = true`） | 409 `DEVICE_OFFLINE`「设备不在线，不能下发指令」 |
| ④ | 服务是否存在 | 404 `SERVICE_NOT_FOUND` |
| ⑤ | 参数是否合格 | 400，列出全部不合格参数 |
| ⑥ | 同一设备未结束（PENDING / SENT）的指令是否已达 5 条 | 409 `TOO_MANY_PENDING` |

离线直接拒绝，对应通用篇「离线设备」三种策略里的「立即失败」。A1 只服务交互式控制：运维点一下按钮、几秒内要看到结果，排队到设备上线再执行属于期望状态那一类，留给 A2 的设备影子，两类下行的区别见 [指令下发与服务调用](../3_platform/4_command)。

### 1、先落库，后写流

```java
tx.execute(status -> {
    // 锁设备行后再计数：并发下发同一设备时串行，不会同时越过上限
    if (deviceMapper.lockById(device.getId()) == null) {
        throw ApiException.notFound("设备不存在: " + device.getDeviceKey());
    }
    Long pending = commands.selectCount(/* device_id = ? and status in ('PENDING','SENT') */);
    if (pending != null && pending >= props.maxPendingPerDevice()) {
        throw new ApiException(HttpStatus.CONFLICT, "…", "TOO_MANY_PENDING");
    }
    commands.insert(row);                                  // PENDING
    return null;
});
try {
    downlink.publish(new DownlinkCommand(row.getId(), productKey, device.getDeviceKey(), "down/service",
            payload, expiresAt.toEpochMilli()));           // 事务已提交，再写下行流
} catch (RuntimeException e) {
    throw new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "下发结果未知，请查看指令记录",
            "COMMAND_DISPATCH_UNCERTAIN");
}
```

- **顺序是「先提交，再写流」**：反过来，transport 可能在记录还没提交时就发出指令，回执回来找不到记录。事务回滚时不会写流
- **写流失败返回 503 而不是 500**：Redis 客户端超时但命令其实已执行的情况下，没法确定写进去没有。记录保持 PENDING，由超时清扫转为「结果未知」，提示用户去看指令记录
- **不用 `afterCommit` 回调**：类注释写了原因，那里抛的异常会被事务管理器吞掉或包装，接口就没法如实返回 503
- **锁设备行再计数**：同一设备的并发下发串行化，5 条的上限不会被两个请求同时越过
- **日志**：每条下发记一行 INFO（指令 id、设备、服务、操作人），不记参数值

### 2、下发报文

transport 发给设备的报文由 server 拼好，原样放进下行流：

```json
{ "id": "c-01JD3K9QZ7X4N2V8M5T6R1B0AC", "service": "setValve", "params": { "open": false },
  "ts": 1764000000000, "expiresAt": 1764000010000 }
```

`id` 是 `c-` 加 26 位 ULID（[`CommandIds`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/java/dev/conduit/server/command/CommandIds.java)，不引第三方依赖），既是表 `device_command` 的主键，也是协议里配对请求与回执、设备去重用的那个 `id`。`ts` 与 `expiresAt` 截到毫秒，库里的 `created_at`、`expires_at` 与之严格一致。

---

## 四、下行链路：经 transport 发出

### 1、为什么不让 server 直接发

设计文档比较了三种方案，2026-11-25 选了 B：

| 方案 | 做法 | 取舍 |
|------|------|------|
| A | server 调 EMQX 的发布接口 `/api/v5/publish` | 最快、不加组件；但下发只认 EMQX，以后 TCP、HTTP 设备连在 transport 上，届时要另开一条下发路径 |
| **B（选定）** | server 写下行流 `conduit:stream:down`，transport 消费后用自己的 MQTT 连接发布 | 上下行都经协议层，以后加适配器直接复用；代价是多一条 Redis 流和 transport 里一个消费者 |
| C | server 自带 MQTT 客户端 | 把 transport 的连接、鉴权、重连在 server 再做一遍，同样只认 MQTT |

这延续了 [平台实战概览](./0_intro) 里「接入与业务分进程」的分工：server 不碰任何设备协议，回执的路三种方案都一样，设备发 `up/reply`，沿上行链路回到 server。

### 2、DownlinkBus：与上行总线分开的一条流

```java
// conduit-common：下行指令总线，server 发布，transport 以消费组拉取
public interface DownlinkBus {
    String publish(DownlinkCommand command);
    void ensureGroup(String group);
    List<DownlinkDelivery> read(String group, String consumer, int count, Duration block);
    List<DownlinkDelivery> claimStale(String group, String consumer, Duration minIdle, int count);
    void ack(String group, List<String> ids);
}
```

[`DownlinkBus`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-common/src/main/java/dev/conduit/common/command/DownlinkBus.java) 与上行的 `MessageBus` 语义相同，都是至少一次：先处理后 ack，崩溃遗留的条目靠认领接手。实现 [`RedisDownlinkBus`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-common/src/main/java/dev/conduit/common/command/RedisDownlinkBus.java) 的用法也一样：`XADD`（`MAXLEN ~ 100000` 近似裁剪）、`XREADGROUP`、`XPENDING … IDLE` 加 `XCLAIM` 认领、`XACK`，命令层面的细节见 [数据流水线](./4_pipeline)。

| 设定 | 取值 |
|------|------|
| 条目字段 | `cid`（指令 id）、`pk`、`dk`、`topic`（如 `down/service`）、`payload`（上节的 JSON）、`expiresAt` |
| 消费组 | `conduit-transport-down`，所有 transport 实例共用，每个实例一个消费者，名字是实例的 instanceId |
| 坏条目 | 缺字段或 `expiresAt` 不是数字的条目记 ERROR、直接 ack 跳过，不让它留在待确认列表里每次都被认领、堵住消费者 |

### 3、transport 怎么发

到本篇对应的提交，transport 已经是多个实例同时工作，各实例经 Redis 租约分摊若干个 MQTT 身份（默认 16 个），每个身份一条连接。[`DownlinkDispatcher`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/downlink/DownlinkDispatcher.java) 每一轮：

1. **本实例没有已连接的身份就不读也不认领**：条目留在流里给别的实例，避免拿到手里却发不出去
2. **先认领，再读新条目**：认领空闲 ≥ 30 秒的遗留条目，再 `XREADGROUP` 读新的，每次最多 32 条
3. **逐条处理**：轮流选一个已连接的身份，以 QoS 1 发布到 `conduit/{productKey}/{deviceKey}/down/service`，等 EMQX 的 PUBACK 至多 10 秒
4. **把结论写回上行流，写成功后才 ack 下行条目**：结论是一条类型为 `COMMAND_DISPATCH` 的 `RawMessage`（[`CommandDispatch`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-common/src/main/java/dev/conduit/common/command/CommandDispatch.java)），结果放在 attributes 里，和遥测走同一条上行流、同一个流水线

```java
if (c.expiresAt() <= now) {
    // 已过期：首次投递确定没发出；认领来的，前一个实例可能已经发出，不能断言没执行
    outcome = d.deliveryCount() <= 1 ? NOT_SENT : UNKNOWN;
    reason  = d.deliveryCount() <= 1 ? "EXPIRED_BEFORE_SEND" : "TAKEOVER_UNKNOWN";
} else {
    DispatchOutcome published = publish(c, now);    // 等 PUBACK 至多 10 秒
    if (published == null) {
        return;                                     // 异常、超时、无可用连接：不报、不 ack，留给认领
    }
    if (published == DispatchOutcome.SENT) {
        outcome = SENT;  reason = null;  at = clock.millis();
    } else {                                        // PUBACK 原因码「无匹配订阅者」
        outcome = d.deliveryCount() <= 1 ? NOT_SENT : UNKNOWN;
        reason  = d.deliveryCount() <= 1 ? "NO_SUBSCRIBER" : "TAKEOVER_UNKNOWN";
    }
}
upBus.publish(CommandDispatch.toMessage(c.productKey(), c.deviceKey(), c.commandId(), outcome, reason, at));
bus.ack(props.group(), List.of(d.id()));
```

上面是 `handle` 方法的骨架，三元表达式是为了排版做的合并，原文是 `if` 分支。几个要点：

- **「无匹配订阅者」是 MQTT 5 的 PUBACK 原因码**：EMQX 收下了发布但没有任何订阅者，说明设备当时没订阅下发 topic，这是「确定没送到」的证据；其他错误码、断线、超时都不是，按结果未知处理（不报、不 ack）
- **带 MQTT 5 消息过期间隔**：取剩余有效期向上取整、至少 1 秒（[`MqttProtocolAdapter#publishDownlink`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/mqtt/MqttProtocolAdapter.java)）。设备刚离线、但持久会话还在 EMQX 时，指令在会话队列里到期就被丢弃，不会在几小时后设备上线时才送达。这是通用篇说的「第二道保险」，第一道是下发前查在线
- **`SENT` 只代表 EMQX 收下了**：QoS 1 的 PUBACK 来自 Broker 而不是设备，设备收没收到、执没执行，只能看回执
- **下发不拖慢上行**：分发器是独立的单个守护线程 `transport-downlink`，与上行的合批提交器不共享锁；一条发布失败不影响同批其他条目；循环每轮捕获 `Throwable`，不让唯一的线程静默死掉
- **停止顺序**：分发器的生命周期相位高于身份分配器，Spring 停止时先停下发再停连接，不会往正在关闭的连接上发布

### 4、transport 宕机：认领、重发与去重

transport 在「发布」和「ack」之间被强杀，下行条目就停在消费组的待确认列表里。其他实例每轮先认领空闲超过 `claim-idle` 的条目，未过期的照常再发一次。同一指令因此可能到达设备两次，这是有意的取舍：**宁可重发，也不让已提交的指令丢失**，重复交给设备按 `id` 去重（第五节）。

认领有两个细节都是 2026-11-25 整分支终审时改的：

| 改了什么 | 原因 |
|---------|------|
| `claim-idle` 默认值从 10 秒改为 30 秒 | 单次发布等 PUBACK 最长 10 秒；认领门槛不比它大，发布还在等应答时条目就会被别的实例认领重发（[`DownlinkProperties`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/main/java/dev/conduit/transport/downlink/DownlinkProperties.java)） |
| 认领来的条目（投递次数大于 1）无订阅者或已过期，报 `UNKNOWN(TAKEOVER_UNKNOWN)` 而不是 `NOT_SENT` | 前一个实例可能已经把指令送到、设备执行后才断开；此刻没有订阅者，证明不了设备没执行 |

这和上行可靠性的思路一致：每一跳都是下游确认之后才确认上游（下行条目在发送报告写进上行流之后才 ack），代价是可能重复，由接收方幂等吸收。上行那边的同一套做法见 [可靠上报与接入层主备](./3_reliable_uplink)。

---

## 五、设备回执与按 id 去重

设备执行后向 `conduit/{productKey}/{deviceKey}/up/reply` 发布回执，QoS 1：

```json
{ "id": "c-01JD3K9QZ7X4N2V8M5T6R1B0AC", "code": 0, "message": "ok", "data": { "valve": "closed" } }
```

| 字段 | 规则 |
|------|------|
| `id` | 必填，原样带回下发的 `id` |
| `code` | 必填整数：0 成功，非 0 失败，`-1` 约定为「设备判定已过期、未执行」 |
| `message` | 可选，最长 256 字符 |
| `data` | 可选 JSON 对象，序列化后不超过 4 KiB；平台原样保存与展示，不校验 |

transport 的 topic 解析识别 `reply`，把它包成 `COMMAND_REPLY` 写进上行流；回执不会再触发 `down/ack` 业务回执，设备不需要为回执重发。流水线里：

- **回执不合法**（不是 JSON、缺 `id`、`code` 不是整数、超长、含 NUL 字符）进死信 `INVALID_REPLY`，不改任何指令
- **按租户、设备、指令 id 三者匹配**：租户取自身份缓存，不信消息内容，`device_key` 取自 topic；设备拿别的设备的指令 id 回执，匹配不到，进死信 `UNKNOWN_COMMAND`。这是租户隔离在下行方向的延伸，规则见 [多租户与授权](./6_tenant)

### 1、设备必须做的两件事

接入指南 [`device-integration.md`](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/device-integration.md) 第 6 节把它写成了设备侧的硬性要求：

- **按 `id` 去重**：已执行过的 `id` 不再执行，直接重发上次的回执。缓存至少保留 60 秒（服务超时的上限），设备时钟有偏差时建议更长
- **过期不执行**：收到时已过 `expiresAt` 的指令不执行，回执 `code = -1`；设备时钟偏差大时应先校时

指南附了一份 paho-mqtt 的 Python 示例，Java 的参考实现是模拟器的 [`CommandResponder`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-simulator/src/main/java/dev/conduit/simulator/CommandResponder.java)：最近 1000 个 `id` 与回执放进一个 LRU 的 `LinkedHashMap`，重复的 `id` 直接回放缓存的回执、不改设备状态；不回执的指令也记进缓存，重复收到同样不回执；回执前随机延迟 200～800 毫秒，模拟执行耗时。去重缓存的通用写法见 [指令下发与服务调用](../3_platform/4_command#五、关键设计点)。

示例里还有一个容易漏的细节：**每次（重）连接后都要重新订阅**。不保留会话的设备重连会丢掉订阅，这期间平台下发会得到「无订阅者」，记为未下发。

---

## 六、指令状态机

### 1、六个状态

| 状态 | 界面文字 | 含义 | 谁推进 |
|------|---------|------|-------|
| `PENDING` | 待发送 | 平台已受理，记录已落库、已写下行流 | 下发接口 |
| `SENT` | 已发送 | EMQX 已以成功码回 PUBACK | transport 的发送报告 |
| `SUCCEEDED` | 成功 | 设备回执 `code = 0` | 设备回执 |
| `FAILED` | 失败 | 设备回执 `code ≠ 0`，含 `-1`（设备判定已过期） | 设备回执 |
| `NOT_SENT` | 未下发 | **确定没执行**：首次投递时无订阅者（`NO_SUBSCRIBER`），或发送前已过期（`EXPIRED_BEFORE_SEND`） | transport 的发送报告 |
| `TIMED_OUT` | 结果未知 | **不确定**：已发出但到期没收到回执，或一直没收到发送报告（`NO_DISPATCH_REPORT`），或接手的实例无法确认（`TAKEOVER_UNKNOWN`） | 超时清扫、`UNKNOWN` 报告 |

和通用篇 [指令下发与服务调用](../3_platform/4_command#四、命令的生命周期) 的状态表对照：`NOT_SENT` 相当于通用篇的 `EXPIRED`（设备根本没收到，可以放心重发），只是多了「无订阅者」这个来源；`TIMED_OUT` 的语义完全一致，设备可能已经执行，重发前要先确认。没有 `DELIVERED`：A1 的协议里设备只回一次最终结果。

整套规则只有一条原则：**只有拿到确定证据才判「没执行」，其余不确定的一律是「结果未知」；之后到达的更确定的证据可以改写较早的状态。** 所以 `SUCCEEDED`、`FAILED` 是终态，`NOT_SENT` 与 `TIMED_OUT` 是**暂定终态**。

### 2、改写规则

[`CommandTransitions`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/java/dev/conduit/server/command/CommandTransitions.java) 是一组纯函数，输入当前状态和一个事件，输出「改成什么」或「什么都不改」：

| 事件 | 改写哪些源状态 | 结果 |
|------|--------------|------|
| SENT 报告 | PENDING、NOT_SENT、没有 `sent_at` 的 TIMED_OUT | SENT；若发出时刻已过 `expiresAt`，直接记 TIMED_OUT。填 `sent_at`、清空 `failure_reason` |
| NOT_SENT 报告 | PENDING、没有 `sent_at` 的 TIMED_OUT | NOT_SENT，带原因 |
| UNKNOWN 报告 | PENDING | TIMED_OUT，带原因 `TAKEOVER_UNKNOWN` |
| 设备回执 | PENDING、SENT、TIMED_OUT、NOT_SENT | `code = 0` 为 SUCCEEDED，否则 FAILED；源为 TIMED_OUT 或 NOT_SENT 时标 `late_reply` |
| 清扫 | SENT 且已过期；PENDING 且过期超过宽限期 | TIMED_OUT（后者带 `NO_DISPATCH_REPORT`） |

```java
public static Optional<Change> onDispatch(Status current, boolean sentAtRecorded, Outcome outcome,
                                          String reason, long at, long expiresAt) {
    boolean undecided = current == Status.PENDING || (current == Status.TIMED_OUT && !sentAtRecorded);
    return switch (outcome) {
        case SENT -> undecided || current == Status.NOT_SENT
                ? Optional.of(new Change(at > expiresAt ? Status.TIMED_OUT : Status.SENT, null, false,
                        current == Status.NOT_SENT))          // 推翻 NOT_SENT 时调用方记 WARN
                : Optional.empty();
        case NOT_SENT -> undecided ? Optional.of(new Change(Status.NOT_SENT, reason, false, false)) : Optional.empty();
        case UNKNOWN -> current == Status.PENDING
                ? Optional.of(new Change(Status.TIMED_OUT, reason, false, false)) : Optional.empty();
    };
}
```

几条规则背后的考虑：

- **SENT 报告可以推翻 NOT_SENT**（终审加的）：「已发出」比「没发出」更确定。同一指令的两份报告可能被乱序处理，流水线有 4 个消费者并发、消息还会被认领重投，先处理到的可能是后产生的 NOT_SENT。推翻时记一行 WARN，用于排查
- **有 `sent_at` 的 TIMED_OUT 不再受发送报告影响**：报告过已发出的指令可能已经执行，晚到的 NOT_SENT 不能把它判成「没执行」；重复的 SENT 也不把它拉回 SENT，免得和清扫来回翻转
- **回执任何时候到都算数**：超时之后才到的回执照样改成成功或失败，标 `late_reply = true`，界面注明「超时后回执」。通用篇讲过原因：命令记录要反映设备实际做了什么
- **重复的报告与回执不改任何字段**：规则返回「不改」，流水线对至少一次投递因此是幂等的

写库由 [`CommandStatusUpdater`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/java/dev/conduit/server/command/CommandStatusUpdater.java) 完成：读当前状态 → 算改写 → 带源状态条件的 `UPDATE`。匹配 0 行说明另一个写入者（清扫、另一个流水线消费者）先改了状态，就重读重算，最多 5 轮；仍然失败就抛可恢复异常，**绝不在没写进去的情况下返回「已处理」**。这条是评审时修的：两个写入方同时更新时，回执曾经可能被确认却没有写入。

### 3、超时清扫

[`CommandSweeper`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/java/dev/conduit/server/command/CommandSweeper.java) 自带一个守护线程，每 2 秒执行两条条件语句：

| 规则 | 条件 | 结果 |
|------|------|------|
| 已发出没回执 | `status = 'SENT' and expires_at < now` | TIMED_OUT |
| 一直没有发送报告 | `status = 'PENDING' and expires_at < now - 30 秒` | TIMED_OUT（`NO_DISPATCH_REPORT`） |

- **清扫从不产生 NOT_SENT**：它手里没有任何「没发出」的证据，只知道「到点了还没结论」
- **PENDING 多等 30 秒宽限期**（`conduit.command.dispatch-grace`）：发送报告和遥测走同一条上行流，积压时会晚到，宽限期让它有机会先到
- **多实例安全**：每条都是单条带条件的 `UPDATE`，多个 server 同时跑结果一样
- **跨租户且不刷日志**：清扫要扫所有租户，经 `callAsSystemQuietly` 进入系统模式，只在确有改动时记一行 INFO，否则每 2 秒一行。这是项目「跨租户访问必须留 INFO」规则目前唯一的例外
- **保留 90 天**：同一个线程每天删一次 `created_at` 超过 90 天的记录

---

## 七、流水线里：指令消息排在属性写库之后

发送报告与回执都进上行流，和遥测混在同一批里被 [`PipelineProcessor`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/main/java/dev/conduit/server/pipeline/PipelineProcessor.java) 读到。问题在于两者的存储不同：遥测写 InfluxDB 和 Redis，指令状态在 PostgreSQL。流水线对「下游暂时不可用」的默认处理是原地退避、不限次数（见 [数据流水线](./4_pipeline)），如果指令更新也这样做，PostgreSQL 一挂，任何一条回执都会让所在消费者的遥测入库停摆，违反了「下发不得阻塞上行」。

终审修复（`94fa9aa`）把处理顺序改成这样：

```java
// 逐条分流：属性进 properties，上下线即时处理，指令消息只收集不处理
case COMMAND_REPLY, COMMAND_DISPATCH -> commandMessages.add(new PendingCommand(delivery, message));
...
ack(immediateAcks);
if (!properties.isEmpty()) {
    writeProperties(properties);          // 写 InfluxDB、最新值，然后 XACK
}
processCommands(commandMessages, known);  // 最后才改写指令状态
```

- **先写属性并 ack，再处理同批的指令消息**：PostgreSQL 再慢，也不影响这一批的遥测落库
- **指令更新遇可恢复错误不原地重试**：PostgreSQL 不可用、乐观并发连续 5 轮失败、身份查询暂时失败时，该条不 ack、不进死信，空闲 60 秒后由流水线现有的认领机制重投，消耗一次投递次数
- **代价写在规则里**：PostgreSQL 故障持续到超过最大投递次数（5 次）时，回执进死信 `MAX_DELIVERY_EXCEEDED`，对应指令由清扫记为 TIMED_OUT，也就是「结果未知」，不会错判成失败
- **日志不刷屏**：可恢复失败首次 WARN、之后 DEBUG，恢复时一行 INFO

---

## 八、界面与演示

设备详情页多了「控制」标签（`?tab=control`，[`CommandPanel.vue`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-ui/src/components/CommandPanel.vue)）：选服务后按参数定义生成表单（BOOL 单选、ENUM 下拉、数值带上下限与单位、TEXT 输入框），设备离线时发送按钮旁提示「设备离线，无法下发」，只读身份隐藏发送区。

- **发送后每秒轮询这一条直到终态**，最长轮询服务超时加 35 秒，覆盖清扫的 30 秒宽限期（终审时从加 5 秒改上来）；离开标签或切换设备时立即停止轮询
- **状态颜色区分两种「没成功」**：TIMED_OUT 橙色「结果未知」，NOT_SENT 灰色「未下发」并显示原因
- **用轮询不用推送**：指令有效期最长 60 秒，每秒查一次单条记录就够了，这是设计文档里明确的取舍

演示租户的产品由 V12 预置了服务，模拟器按服务响应。验收报告里部署到拆分环境后的实测：

| 场景 | 结果 |
|------|------|
| 智能水表 `setValve(open=false)` | SUCCEEDED，1.1 秒；下一次上报 `flow=0.0`、`valve=0` |
| 智能水表 `selfTest` | FAILED，code 2，「自检未通过（演示）」 |
| 参数类型错误（`open="yes"`） | HTTP 400 |
| 光伏逆变器 `setPowerLimit(50)` | SUCCEEDED；`pac` 5.06 → 2.94 kW |
| 光伏逆变器 `diagnose`（模拟器不回执） | TIMED_OUT，11.3 秒（超时 10 秒加清扫间隔） |
| 离线设备下发 | HTTP 409 `DEVICE_OFFLINE`「设备不在线，不能下发指令」，该设备指令记录为 0 |

---

## 九、验证

[验收报告](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-25-v0.4a1-device-commands.md) 的全量结果（提交 `ddb5088`）：后端单元测试 2,739 个、集成测试 364 个，前端 476 个，e2e 11 个场景，全部通过；本次没有压测。终审修复（`bd81f30`、`94fa9aa`、`17a6938`）之后在 `17a6938` 上复测，单元 2,750 个、集成 365 个（新增「NOT_SENT 被 SENT 报告推翻后回执成功」），前端 476 个，e2e 场景 10 单独运行通过。

| 结论 | 证据 | 类型 |
|------|------|------|
| 参数按类型、必填、上下限、枚举、长度校验，超大数字被拒而不是崩溃，一次列出全部错误 | [`CommandParamValidatorTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/test/java/dev/conduit/server/command/CommandParamValidatorTest.java) | 单元 |
| 在线设备下发建 PENDING 并在提交后写流；离线、停用拒绝且不建记录；第 6 条未结束指令被拒；写流失败 503 且记录保持 PENDING；提交失败不写流 | [`CommandApiIT`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/test/java/dev/conduit/server/command/CommandApiIT.java) | 集成 |
| 授权在 enforce 与 shadow 两种模式下都按设计生效 | [`CommandApiEnforceIT`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/test/java/dev/conduit/server/command/CommandApiEnforceIT.java)、`CommandApiIT#shadowModeViewerCannotIssueButCanReadAndForeignDeviceIs404` | 集成 |
| 下行流读写一致；未确认的条目被另一个消费者认领，投递次数为 2；坏条目被跳过不堵消费者 | [`RedisDownlinkBusIT`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-common/src/test/java/dev/conduit/common/command/RedisDownlinkBusIT.java) | 集成（真实 Redis） |
| 无已连接身份不读不认领；发送报告写成功才 ack；认领来的条目无订阅者或已过期报 UNKNOWN；发布失败或超时不报不 ack | [`DownlinkDispatcherTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/downlink/DownlinkDispatcherTest.java) | 单元 |
| 真实 EMQX 下：订阅的设备收到带过期间隔的下发；无订阅者得到 NO_SUBSCRIBER；过期的指令在离线设备回来后不送达 | [`MqttProtocolAdapterIT`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-transport/src/test/java/dev/conduit/transport/mqtt/MqttProtocolAdapterIT.java) | 集成 |
| 状态改写的全部合法与非法转换、重复报告与回执不改字段、清扫只产生 TIMED_OUT | [`CommandTransitionsTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/test/java/dev/conduit/server/command/CommandTransitionsTest.java) | 单元 |
| 并发竞争时重读重算，一直输则抛可恢复异常而不是静默丢回执 | [`CommandStatusUpdaterTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/test/java/dev/conduit/server/command/CommandStatusUpdaterTest.java) | 单元 |
| 端到端的状态流转：超时后回执改写为成功、SENT 报告推翻 NOT_SENT、伪造他人指令 id 进死信、服务删除后回执照常、并发的 SENT 报告与回执最终为 SUCCEEDED | [`CommandLifecycleIT`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/test/java/dev/conduit/server/command/CommandLifecycleIT.java) | 集成 |
| 指令消息在属性写库并 ack 之后处理；数据库故障时不原地重试、不阻塞同批属性；数据库恢复后重投成功 | [`PipelineProcessorTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/test/java/dev/conduit/server/pipeline/PipelineProcessorTest.java) 中 `#commandMessagesAreProcessedAfterThePropertyWriteAndAck` 等 | 单元 |
| 清扫按规则改状态、每天清理一次、异常不让定时线程停摆 | [`CommandSweeperTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-server/src/test/java/dev/conduit/server/command/CommandSweeperTest.java) | 单元 |
| 模拟器重复 `id` 回放缓存回执且不改状态、过期回执 -1、缓存只留最近 1000 条 | [`CommandResponderTest`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-simulator/src/test/java/dev/conduit/simulator/CommandResponderTest.java) | 单元 |
| transport 宕机下 20 条指令全部成功，每条只执行一次 | [`ReliabilityE2EIT#scenario10CommandRoundTripSurvivesTransportKill`](https://github.com/Clarence404/conduit-iot/blob/83f63df/conduit-e2e/src/test/java/dev/conduit/e2e/ReliabilityE2EIT.java) | e2e |

### 1、e2e 场景 10：强杀 transport 下的指令往返

环境是 1 个 server、3 个 transport。给一台会回执的设备定义一个超时 60 秒的服务（留出 30 秒认领加重发的时间），连续下发 20 条，断言每条最终都是 SUCCEEDED、设备对每个 `id` 恰好执行一次。场景前后改过一版：

| 版本 | 做法 | 结果 |
|------|------|------|
| 第一版 | 每条下发后等到终态，再强杀 transport | 每条约 50 毫秒就完成，强杀从未赶上在途指令，验证不到接手重发 |
| 第二版（`033c2ee`） | 第 6～10 条背靠背集中下发，随后立即强杀一个 transport | 这 5 条耗时 178～277 毫秒；设备收到 1 条重复投递，按 `id` 去重后 20 条全部成功、每条只执行一次 |

收到的那 1 条重复投递说明被杀实例手里的在途指令被另一个 transport 认领重发了，设备的去重也生效了。但能不能命中在途指令取决于时序：终审修复后的复测里设备就没有收到重复投递。所以报告把「接手重发」的确定性验证交给了单元测试（`DownlinkDispatcherTest`）与集成测试（`RedisDownlinkBusIT` 的认领用例），e2e 证明的是整条链路在真实故障下的结果。完整 e2e（11 个场景）用时 730.8 秒，场景 10 单独运行 143.3 秒。

---

## 十、已知限制

- **只对在线设备下发**：离线即拒绝，不排队、不补发；离线下发、期望值与上报值对比、版本号是 A2 设备影子的范围，见 [设备影子](../3_platform/3_device_shadow)（通用设计）
- **没有批量、没有取消**：按组或站点选设备、灰度、速率限制、失败阈值中止、取消都留给 A3 批量任务；有效期最长 60 秒，单条取消意义不大
- **`SENT` 不等于设备收到**：PUBACK 来自 EMQX；设备收到但没回执的，只能落到「结果未知」
- **暂定终态被改写后界面不会自动刷新**：轮询在 NOT_SENT 或 TIMED_OUT 处就停了，之后被晚到的报告或回执改写，要手动刷新才能看到
- **PostgreSQL 长时间故障会丢回执的结论**：回执重投超过 5 次进死信，指令停在「结果未知」，设备实际的执行结果只能去死信流里找
- **去重完全依赖设备**：平台保证同一指令只用同一个 `id`，但不检查设备是否真的去重；不按规范实现的设备在 transport 宕机时可能执行两次
- **没有压测**：报告写明下行量远小于上行，没有评估指令对上行吞吐的影响，留到 A3 批量下发时再测；下发用的 inflight 计入所在连接的窗口，没有单独限流
- **界面未人工核对**：控制标签、物模型「服务」子标签和深色主题由前端测试覆盖，验收时没有在浏览器里看过；只读账号隐藏发送区也只由测试覆盖

V0.4 整体还差得多。路线图写的是「已有对在线设备的单设备指令（V0.4-A1）」，缺少离线下发与设备影子、属性同步、批量任务、网关 / 子设备、OTA 和完整的凭据生命周期；规则引擎与告警排在 V0.5。站内对应的是三篇通用设计文章：[设备影子](../3_platform/3_device_shadow)、[OTA 升级](../3_platform/5_ota)、[规则引擎与告警](../3_platform/6_rule_engine)，以及 [网关与子设备](../2_access/5_gateway_subdevice)。

---

## 小结

- V0.4-A1 打通了「server → transport → 设备」的下行与「设备 → 平台」的回执，A2 影子、A3 批量都建在这条链路上
- 物模型新增服务：标识规则与属性相同，最多 16 个输入参数，超时 5～60 秒（默认 10）；下发时逐个校验参数，不合格 400、不建记录
- 下发接口按「范围 → 停用 → 在线 → 服务 → 参数 → 未结束上限 5 条」检查，离线直接 409；事务提交后才写下行流，写流结果不确定时返回 503、记录交给清扫
- 下行经 Redis 流 `conduit:stream:down` 交给 transport，以 QoS 1 发布并带 MQTT 5 消息过期间隔；发送报告写进上行流成功后才 ack 下行条目，实例宕机后条目空闲 30 秒被认领重发
- 设备必须按 `id` 去重、过期不执行；回执按租户、设备、指令 id 匹配，伪造他人 id 进死信
- 状态机的原则是「只有确定证据才判没执行」：NOT_SENT 与 TIMED_OUT 是暂定终态，SENT 报告可推翻 NOT_SENT，回执任何时候到都改写；清扫每 2 秒只产生「结果未知」
- 指令消息在同批属性写库并 ack 之后处理，PostgreSQL 故障不阻塞遥测入库，代价是回执可能因重投超限停在「结果未知」
- 验证：单元 2,739 / 集成 364 / 前端 476 / e2e 11 个场景，终审后复测单元 2,750 / 集成 365；e2e 场景 10 强杀 transport，20 条全部成功，1 条重复投递被设备去重

## 参考资料

- Conduit IoT · V0.4-A1 单设备指令设计：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-25-conduit-v0.4a1-device-commands-design.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/specs/2026-11-25-conduit-v0.4a1-device-commands-design.md)
- Conduit IoT · V0.4-A1 实施计划：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/plans/2026-11-25-v0.4a1-device-commands.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/superpowers/plans/2026-11-25-v0.4a1-device-commands.md)
- Conduit IoT · V0.4-A1 单设备指令验收测试：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-25-v0.4a1-device-commands.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/test-reports/2026-11-25-v0.4a1-device-commands.md)
- Conduit IoT · 设备接入指南（接收平台指令）：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/device-integration.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/device-integration.md)
- Conduit IoT Roadmap：[https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/roadmap-saas.md](https://github.com/Clarence404/conduit-iot/blob/83f63df/docs/roadmap-saas.md)
- MQTT Version 5.0（PUBACK 原因码、消息过期间隔）：[https://docs.oasis-open.org/mqtt/mqtt/v5.0/mqtt-v5.0.html](https://docs.oasis-open.org/mqtt/mqtt/v5.0/mqtt-v5.0.html)
- Redis 文档 · Streams：[https://redis.io/docs/latest/develop/data-types/streams/](https://redis.io/docs/latest/develop/data-types/streams/)

> 下一篇：[压测与瓶颈排查](./10_capacity) —— 计数守恒与阶梯压测、流水线批处理、会话楔死、EMQX 单连接封顶、虚拟网卡丢包、断网补传、G1 与 K 调优、JFR
