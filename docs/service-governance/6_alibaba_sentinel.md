---
description: 资源定义与兜底、流控熔断与热点规则、OpenFeign 集成、Nacos 规则持久化、Slot 链
---

# Sentinel

> 前置阅读：[流量治理](./5_traffic_governance)、[Spring Cloud Alibaba](./6_alibaba)

Sentinel 是 Spring Cloud Alibaba 中负责流控、熔断与系统保护的组件。本篇讲资源定义与兜底、常用规则、OpenFeign 集成、Nacos 规则持久化与 Slot 链，基线为 Spring Cloud 2025.1。

---

## 一、资源定义与兜底

引入 starter 并连接控制台：

```xml
<dependency>
  <groupId>com.alibaba.cloud</groupId>
  <artifactId>spring-cloud-starter-alibaba-sentinel</artifactId>
</dependency>
```

```yaml
spring:
  cloud:
    sentinel:
      transport:
        dashboard: 127.0.0.1:8858   # Sentinel 控制台；本地还跑着 Nacos 3.x 控制台时避开 8080
      eager: true                    # 启动即连接控制台，不等第一次请求
```

用 `@SentinelResource` 定义资源，并指定被拦截与出错时的兜底方法：

```java
@Service
public class OrderService {

    @SentinelResource(
        value = "createOrder",                  // 资源名，控制台按它配规则
        blockHandler = "createOrderBlocked",    // 被流控 / 熔断时的处理
        fallback = "createOrderFallback")       // 业务异常时的降级
    public OrderResult createOrder(OrderRequest req) { ... }

    // 签名 = 原方法参数 + BlockException（必须 public，位于同类或 blockHandlerClass 指定的类中）
    public OrderResult createOrderBlocked(OrderRequest req, BlockException ex) {
        return OrderResult.busy("系统繁忙，请稍后重试");
    }

    public OrderResult createOrderFallback(OrderRequest req, Throwable t) {
        return OrderResult.degraded();
    }
}
```

`blockHandler` 只处理规则触发抛出的 `BlockException`（流控、熔断、系统保护）；`fallback` 处理业务代码抛出的异常。两者都配置时，`BlockException` 走 `blockHandler`。

## 二、常用规则

| 规则 | 关键参数 | 典型用法 |
|------|---------|---------|
| **流控** | QPS / 并发线程数；快速失败 / Warm Up / 匀速排队 | 秒杀入口限 QPS，冷启动用 Warm Up |
| **熔断降级** | 慢调用比例 / 异常比例 / 异常数 | 慢调用比例超阈值时熔断一段时间 |
| **热点参数** | 对方法某个参数的特定值单独限流 | 对爆款 skuId 单独限流 |
| **系统自适应** | Load / CPU / 入口 RT / 并发 / 全局 QPS | 整机保护的最后防线 |
| **集群流控** | Token Server 统一发放令牌，按集群总量计数 | 需要严格控制集群总 QPS 的接口 |

各类规则的原理与阈值设定见高可用模块：[熔断](/high-avail/5_circuit_breaking)、[降级](/high-avail/6_degradation)、[限流与过载保护](/high-avail/7_rate_limiting)。

## 三、规则代码示例

生产环境规则应来自配置中心（见[规则持久化](#五、规则持久化-nacos-数据源)），代码方式适合单测和本地调试。

```java
// 1. 流控：queryOrder 单机 100 QPS，超出快速失败
FlowRule flowRule = new FlowRule("queryOrder");
flowRule.setGrade(RuleConstant.FLOW_GRADE_QPS);
flowRule.setCount(100);
flowRule.setControlBehavior(RuleConstant.CONTROL_BEHAVIOR_DEFAULT);  // 快速失败
FlowRuleManager.loadRules(Collections.singletonList(flowRule));
```

```java
// 2. 热点参数：queryItem 第 0 个参数（itemId）每个值 50 QPS，爆款 1001 单独放宽到 200 QPS
ParamFlowRule paramRule = new ParamFlowRule("queryItem")
        .setParamIdx(0)
        .setGrade(RuleConstant.FLOW_GRADE_QPS)
        .setCount(50);
ParamFlowItem hotItem = new ParamFlowItem()
        .setObject(String.valueOf(1001L))
        .setClassType(long.class.getName())
        .setCount(200);
paramRule.setParamFlowItemList(Collections.singletonList(hotItem));
ParamFlowRuleManager.loadRules(Collections.singletonList(paramRule));
```

```java
// 3. 熔断：慢调用比例（RT > 500ms 的比例超过 60% 熔断 10s）
DegradeRule slowRule = new DegradeRule("callDownstream")
        .setGrade(CircuitBreakerStrategy.SLOW_REQUEST_RATIO.getType())
        .setCount(500)                 // 慢调用 RT 阈值（ms）
        .setSlowRatioThreshold(0.6)
        .setMinRequestAmount(10)       // 最小请求数
        .setStatIntervalMs(10_000)     // 统计窗口（ms）
        .setTimeWindow(10);            // 熔断时长（s）

// 4. 熔断：异常比例（5s 内异常比例超过 50% 熔断 5s）
DegradeRule errorRule = new DegradeRule("callDownstream")
        .setGrade(CircuitBreakerStrategy.ERROR_RATIO.getType())
        .setCount(0.5)
        .setMinRequestAmount(5)
        .setStatIntervalMs(5_000)
        .setTimeWindow(5);

DegradeRuleManager.loadRules(List.of(slowRule, errorRule));
```

```java
// 5. 熔断状态变化监听：打开 / 半开 / 关闭时上报日志与告警（log 为所在类的 SLF4J Logger）
EventObserverRegistry.getInstance().addStateChangeObserver("logObserver",
        (prevState, newState, rule, snapshotValue) ->
                log.warn("熔断状态变化 {} -> {}，资源={}，快照值={}",
                        prevState, newState, rule.getResource(), snapshotValue));
```

## 四、与 OpenFeign 集成

开启后每个 Feign 接口方法自动成为 Sentinel 资源，**资源名格式为 `HTTP方法:协议://服务名/路径`**，如 `GET:http://order-service/api/orders/{id}`，控制台和规则里都按这个名字配置。

```yaml
feign:
  sentinel:
    enabled: true   # 开启 Feign 对 Sentinel 的支持，否则 fallback / fallbackFactory 不生效
```

```java
@FeignClient(name = "order-service", fallbackFactory = OrderClientFallbackFactory.class)
public interface OrderClient {

    @GetMapping("/api/orders/{id}")
    Result<Order> getOrder(@PathVariable("id") Long id);

    @PostMapping("/api/orders")
    Result<String> createOrder(@RequestBody CreateOrderRequest req);
}
```

```java
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.cloud.openfeign.FallbackFactory;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

// fallbackFactory 能拿到异常原因，比 fallback 更适合区分「熔断拒绝」与「下游报错」
@Component
public class OrderClientFallbackFactory implements FallbackFactory<OrderClient> {

    private static final Logger log = LoggerFactory.getLogger(OrderClientFallbackFactory.class);

    @Override
    public OrderClient create(Throwable cause) {
        return new OrderClient() {
            @Override
            public Result<Order> getOrder(Long id) {
                log.warn("订单查询降级 id={}, cause={}", id, cause.toString());
                return Result.fail(503, "订单服务暂不可用，请稍后重试");
            }

            @Override
            public Result<String> createOrder(CreateOrderRequest req) {
                // 写操作不能静默返回成功，抛出让调用方感知失败
                throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "订单服务不可用，创建失败", cause);
            }
        };
    }
}
```

OpenFeign 已功能冻结，新项目的调用方式与 Resilience4j 方案见 [服务调用](./3_communication) 与 [流量治理](./5_traffic_governance)。网关层流控使用 `spring-cloud-alibaba-sentinel-gateway` 适配模块，与 Gateway Server WebFlux 在 Boot 4 上的兼容性以 SCA 发布说明为准。

## 五、规则持久化（Nacos 数据源）

**默认规则只存在应用内存，重启即丢，生产必须持久化。** 引入 `sentinel-datasource-nacos` 后，应用启动时从 Nacos 拉取规则并监听变更：

```xml
<dependency>
  <groupId>com.alibaba.csp</groupId>
  <artifactId>sentinel-datasource-nacos</artifactId>
</dependency>
```

```yaml
spring:
  cloud:
    sentinel:
      datasource:
        flow-rules:                       # 名称自定义，每种规则一个数据源
          nacos:
            server-addr: ${nacos.server-addr}
            namespace: ${nacos.namespace}
            data-id: ${spring.application.name}-flow-rules
            group-id: SENTINEL_GROUP
            data-type: json
            rule-type: flow               # flow / degrade / param-flow / system / authority
        degrade-rules:
          nacos:
            server-addr: ${nacos.server-addr}
            namespace: ${nacos.namespace}
            data-id: ${spring.application.name}-degrade-rules
            group-id: SENTINEL_GROUP
            data-type: json
            rule-type: degrade
```

Nacos 开启客户端 API 鉴权（`nacos.core.auth.enabled=true`，生产建议开启）后，数据源同样需要配置 `username` / `password`。Nacos 中 `order-service-degrade-rules` 的内容（`grade` 0 = 慢调用比例，1 = 异常比例，2 = 异常数）：

```json
[
  {
    "resource": "callDownstream",
    "grade": 0,
    "count": 500,
    "slowRatioThreshold": 0.6,
    "minRequestAmount": 10,
    "statIntervalMs": 10000,
    "timeWindow": 10
  }
]
```

::: warning 数据流向是单向的
`sentinel-datasource-nacos` 只负责 **Nacos → 应用** 的拉取与监听。开源 Sentinel 控制台默认把规则直接推送到应用内存，**不会写回 Nacos**，控制台上改的规则在应用重启后丢失，还可能被 Nacos 的下一次推送覆盖。两种做法：

- 约定只在 Nacos 中修改规则，控制台仅用于查看监控
- 改造 Dashboard，实现 `DynamicRuleProvider` / `DynamicRulePublisher` 读写 Nacos（官方源码 test 目录下有 Nacos 示例），实现「控制台 → Nacos → 应用」
:::

## 六、Slot 链：规则是怎么生效的

每个资源对应一条 `ProcessorSlotChain`，`SphU.entry()`（`@SentinelResource` 底层也是它）按顺序穿过一串 Slot：前面的 Slot 负责建调用树和统计，后面的 Slot 拿统计结果做规则检查，任何一个检查不通过就抛 `BlockException` 子类（`FlowException`、`DegradeException` 等），交给 `blockHandler`。

| 顺序 | Slot | 职责 |
|------|------|------|
| 1 | `NodeSelectorSlot` | 按调用上下文（Context）建调用路径树，为每个入口生成 `DefaultNode`，供「链路」模式流控使用 |
| 2 | `ClusterBuilderSlot` | 为资源建全局唯一的 `ClusterNode`（不分入口汇总 RT、QPS、线程数），并按调用方 `origin` 建来源节点 |
| 3 | `StatisticSlot` | 先放行给后面的 Slot 检查，再按结果记数：通过数、线程数、RT、异常数、被拦截数；底层是滑动窗口（`LeapArray`，秒级默认 2 个 500ms 的格子） |
| 4 | `AuthoritySlot` | 按调用方 `origin` 做黑白名单 |
| 5 | `SystemSlot` | 系统自适应保护，只对入口流量（`EntryType.IN`）按 Load、CPU、平均 RT、并发线程数、入口 QPS 判断 |
| 6 | `FlowSlot` | 按流控规则判断 QPS / 线程数，支持直接、关联、链路三种模式和三种流控效果 |
| 7 | `DegradeSlot` | 熔断器状态机：按慢调用比例、异常比例、异常数打开熔断，到期后半开探测 |

`StatisticSlot` 排在规则 Slot 前面，却在它们之后才记数：规则 Slot 读到的是此前窗口里的数据，本次请求是否通过要等检查完才知道。2、3 之间还有一个只记录拦截日志的 `LogSlot`；热点参数限流的 `ParamFlowSlot` 来自 `sentinel-parameter-flow-control` 扩展包，排在 `SystemSlot` 与 `FlowSlot` 之间。

Slot 链本身可以扩展：1.7.2 起 `ProcessorSlot` 就是 SPI 接口（之前是 `SlotChainBuilder`），自定义 Slot 继承 `AbstractLinkedProcessorSlot`，用 `@Spi(order = ...)` 指定位置（数值越小越靠前，内置 Slot 从 `NodeSelectorSlot` 的 -10000 到 `DegradeSlot` 的 -1000），再在 `META-INF/services/com.alibaba.csp.sentinel.slotchain.ProcessorSlot` 里登记全类名。

---

## 小结

- 用 `@SentinelResource` 定义资源，`blockHandler` 处理规则拦截抛出的 `BlockException`，`fallback` 处理业务异常
- 常用规则：流控、熔断降级（慢调用比例 / 异常比例 / 异常数）、热点参数、系统自适应、集群流控；代码方式只适合单测和本地调试
- Feign 集成需 `feign.sentinel.enabled`，资源名格式为 `HTTP方法:协议://服务名/路径`；写操作降级不能静默返回成功
- 生产规则必须持久化到 Nacos，数据流向是 Nacos → 应用，控制台改的规则不会写回
- 规则靠 Slot 链生效：先建调用树与统计节点，再依次过黑白名单、系统保护、流控、熔断，可用 SPI 插入自定义 Slot

## 参考资料

- Sentinel：[https://sentinelguard.io/zh-cn/docs/introduction.html](https://sentinelguard.io/zh-cn/docs/introduction.html)
- Sentinel 工作主流程（Slot 链）：[https://sentinelguard.io/zh-cn/docs/basic-implementation.html](https://sentinelguard.io/zh-cn/docs/basic-implementation.html)

> 下一篇：[Spring Cloud Stream](./7_stream) —— Binder 抽象、函数式编程模型、StreamBridge、消费组 / 分区 / 重试死信、切换 MQ、选型判断
