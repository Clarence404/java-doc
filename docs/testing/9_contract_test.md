---
description: 消费者驱动契约、Spring Cloud Contract 与 Pact 选型、消息契约、OpenAPI、落地规则
---

# 契约测试

> 前置阅读：[WireMock](./8_wiremock)、[集成测试](./6_integration_test)、[微服务设计模式](/microservices/3_patterns)

契约测试在端到端测试和 Mock 之间保证服务之间的接口兼容。本篇讲消费者驱动契约、Spring Cloud Contract 与 Pact 怎么选、消息契约、与 OpenAPI 的关系、落地关注点，基线为 Spring Boot 4。

---

## 一、契约测试解决什么问题

版本基线：JDK 21、Spring Boot 4.0（Spring Cloud Contract 的最后一版 5.0.3 随 Spring Cloud 2025.1 发布，对应 Boot 4.0，故本篇不跟随工程基线 4.1）、Spring Cloud Contract 5.0.3、Pact JVM 4.7.5、pact-broker-cli 0.9。

微服务之间的调用有两种常见测法，各有硬伤：

- **端到端测试**：把 billing-service、order-service 和它们的数据库全部部署起来跑真实调用。能发现问题，但慢、环境难维护，一个服务挂了所有用例都红，失败时也很难判断是谁的错
- **调用方自己 Mock 对方**：billing-service 用 WireMock 或 Mockito 模拟 order-service 的响应。快且稳定，但 Mock 是调用方「以为」的接口：order-service 把 `amount` 改名为 `totalAmount`，Mock 不会知道，测试照样全绿，上线后才报错

契约测试的思路是把「调用方以为的接口」写成一份双方都要遵守的契约：**调用方用契约生成的桩做测试，提供方用同一份契约验证自己的实现**。契约变了，双方的测试至少有一边会失败，而且都在各自的 CI 里、不需要把对方部署起来。

| 测试类型 | 验证什么 | 需要部署对方吗 | 速度 | 失败时能定位到 |
|----------|----------|----------------|------|----------------|
| 单元测试 | 本服务内部逻辑 | 否 | 毫秒级 | 具体方法 |
| 集成测试 | 本服务与数据库、MQ 的配合 | 否（用容器） | 秒级 | 本服务的某个组件 |
| 契约测试 | 两个服务对接口的理解一致 | 否 | 秒级 | 哪个交互、哪个字段不兼容 |
| 端到端测试 | 整条业务链路 | 是 | 分钟级 | 往往只知道「流程失败了」 |

契约测试不验证业务逻辑正不正确（那是提供方自己单元测试的事），只验证**请求和响应的结构与语义约定**：路径、方法、请求头、状态码、字段名和类型、哪些字段必有。

服务内部与数据库、中间件的配合见 [集成测试](./6_integration_test) 和 [Testcontainers](./7_testcontainers)。

---

## 二、消费者驱动契约

![消费者驱动契约流程](../assets/testing/contract-test-cdc-flow.svg)

契约由谁来写，决定了它的约束力。**消费者驱动契约**（Consumer-Driven Contract，CDC）让调用方提出契约：

1. **消费者写测试**：billing-service 在测试里声明「我会发这样的请求，期望收到包含这些字段的响应」，对着工具提供的 Mock 服务端运行，测试通过后产出契约文件
2. **契约交给提供方**：通过 Broker、制品库或 Git 仓库传递
3. **提供方验证**：order-service 在自己的 CI 中拉取所有消费者的契约，逐条把请求打到自己的实现上，比对响应是否满足契约
4. **部署前检查**：任何一方要部署时，先确认目标环境中对端的版本与自己的版本互相验证通过

CDC 带来的一个重要性质：**契约只包含消费者真正用到的字段**。order-service 的响应有 20 个字段，billing-service 只用 4 个，契约里就只有这 4 个。order-service 删除或改名其他 16 个字段时，验证照样通过；只有动到有人在用的字段才会失败。提供方因此能准确知道「这个字段还有谁在用」，放心演进接口。

两个常用工具的分工思路不同：

- **Spring Cloud Contract**：契约文件放在**提供方仓库**，由提供方生成测试和桩，消费者下载桩来测试。消费者通过给提供方仓库提 PR 来「驱动」契约
- **Pact**：契约由**消费者测试生成**，发布到 Pact Broker，提供方从 Broker 拉取验证。更贴近 CDC 的原意，也支持多语言

本篇与 [Spring Cloud Contract](./10_spring_cloud_contract)、[Pact JVM](./11_pact) 两篇的示例中，billing-service（账单服务）调用 order-service 的 `GET /api/orders/{id}` 查询订单，并消费 order-service 发出的 OrderCreated 事件。

---

## 三、两者怎么选

| 维度 | Spring Cloud Contract | Pact |
|------|-----------------------|------|
| 契约由谁产出 | 提供方仓库中的 YAML / Groovy 文件 | 消费者测试自动生成 |
| 语言生态 | JVM 为主（Stub Runner 也有 Docker 版供其他语言使用） | 多语言：Java、JS、Go、Python、.NET、Rust 等 |
| 契约交换 | Maven 制品库中的 stubs jar，或共享契约 Git 仓库 | Pact Broker / PactFlow |
| 部署安全检查 | 无内建机制，需要自己按版本管理桩 | can-i-deploy + 部署记录，开箱即用 |
| 提供方测试 | 插件生成的测试类，继承基类 | 运行时加载契约并回放，状态方法准备数据 |
| 消费者测试 | 用下载的 WireMock 桩 | 对 Pact Mock 服务端测试 |
| 项目状态 | 2026 年起移交 Stubborn Contract 维护 | Pact Foundation 持续维护 |

选择建议：

- **团队全是 Spring / JVM、已经在用 Spring Cloud Contract**：继续用，规划迁移到 Stubborn Contract，坐标与包名的替换有官方配方
- **多语言团队、或新引入契约测试**：优先 Pact，Broker 和 can-i-deploy 直接解决「两个版本能不能一起上线」这个最难的问题
- **调用方是外部客户、数量不可控**：CDC 不适用（你没法让外部客户写契约），改用 OpenAPI 规范 + 破坏性变更检查，见第五节

---

## 四、消息契约

异步消息同样有契约：OrderCreated 事件的字段被 billing-service 依赖，order-service 改名字段一样会悄悄破坏消费方。两个工具都支持消息契约，思路与 HTTP 相同，只是「请求 - 响应」换成了「触发 - 发出的消息」。

**Spring Cloud Contract** 的消息契约由提供方触发，`triggeredBy` 是基类（见 [Spring Cloud Contract](./10_spring_cloud_contract#三、生产者-基类与生成的测试)）中的方法名，生成的测试调用它后从目标通道接收消息并校验：

```yaml
# src/test/resources/contracts/events/orderCreated.yml
description: 订单创建后发布 OrderCreated 事件
label: order_created
input:
  triggeredBy: publishOrderCreated()
outputMessage:
  sentTo: order-created
  headers:
    contentType: application/json
  body:
    orderId: o-1001
    customerId: c-2001
    amount: 99.90
  matchers:
    body:
      - path: $.orderId
        type: by_regex
        value: "o-[0-9]+"
```

生成的测试通过 `ContractVerifierMessaging` 收消息，基类需要配置消息验证环境（`@AutoConfigureMessageVerifier`，以及 Spring Cloud Stream 测试绑定器、Kafka 或 RabbitMQ 的对应支持）。消费者侧用 Stub Runner 的 `StubTrigger.trigger("order_created")` 按 `label` 触发桩发出消息。

**Pact** 的消息契约用 V4 的异步消息交互。消费者声明期望收到的消息内容，测试只验证自己的消息处理逻辑能解析它，不需要真实的 Broker：

```java
import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import au.com.dius.pact.consumer.MessagePactBuilder;
import au.com.dius.pact.consumer.dsl.PactDslJsonBody;
import au.com.dius.pact.consumer.junit5.PactConsumerTest;
import au.com.dius.pact.consumer.junit5.PactTestFor;
import au.com.dius.pact.consumer.junit5.ProviderType;
import au.com.dius.pact.core.model.PactSpecVersion;
import au.com.dius.pact.core.model.V4Interaction;
import au.com.dius.pact.core.model.V4Pact;
import au.com.dius.pact.core.model.annotations.Pact;

@PactConsumerTest
@PactTestFor(providerName = "order-service", providerType = ProviderType.ASYNCH,
        pactVersion = PactSpecVersion.V4)
class OrderCreatedEventPactTest {

    @Pact(consumer = "billing-service")
    V4Pact orderCreated(MessagePactBuilder builder) {
        return builder
                .expectsToReceive("an OrderCreated event")
                .withMetadata(Map.of("contentType", "application/json"))
                .withContent(new PactDslJsonBody()
                        .stringMatcher("orderId", "o-\\d+", "o-1001")
                        .stringType("customerId", "c-2001")
                        .decimalType("amount", 99.90))
                .toPact(V4Pact.class);
    }

    @Test
    void parsesOrderCreatedEvent(List<V4Interaction.AsynchronousMessage> messages) {
        byte[] payload = messages.get(0).getContents().getContents().getValue();
        JsonNode event = JsonMapper.builder().build().readTree(payload);

        assertThat(event.get("orderId").asString()).startsWith("o-");
    }
}
```

提供方用 `@PactVerifyProvider` 方法产出真实的消息内容供比对，测试目标换成 `MessageTestTarget`。同一份契约文件里同时有 HTTP 和消息交互时，在 [Pact JVM](./11_pact#三、提供方验证) 的 `OrderProviderPactTest` 中按交互类型切换目标，并增加产出消息的方法（`MessageTestTarget` 位于 `au.com.dius.pact.provider.junit5`，`PactVerifyProvider` 与 `MessageAndMetadata` 位于 `au.com.dius.pact.provider`）：

```java
@BeforeEach
void setUp(PactVerificationContext context) {
    if (context.getInteraction().isAsynchronousMessage()) {
        context.setTarget(new MessageTestTarget());
    } else {
        Spring7MockMvcTestTarget target = new Spring7MockMvcTestTarget();
        target.setControllers(new OrderController(orderService));
        context.setTarget(target);
    }
}

@PactVerifyProvider("an OrderCreated event")
MessageAndMetadata orderCreatedEvent() {
    OrderCreatedEvent event = new OrderCreatedEvent("o-1001", "c-2001", new BigDecimal("99.90"));
    byte[] payload = JsonMapper.builder().build().writeValueAsBytes(event);
    return new MessageAndMetadata(payload, Map.of("contentType", "application/json"));
}
```

`@PactVerifyProvider` 的描述与消费者 `expectsToReceive(...)` 逐字一致。这个方法应该调用生产代码里真正构造事件的逻辑（例如事件工厂或序列化器），而不是在测试里手写一个对象，否则验证的只是测试自己。消息的序列化格式（JSON、Avro、Protobuf）若已由 Schema Registry 管理兼容性，契约测试主要补充「消费者实际依赖哪些字段」这层信息，Kafka 侧的兼容策略见 [消息队列](/messaging/0_overview)。

---

## 五、与 OpenAPI 规范的关系

OpenAPI 规范和契约测试经常被放在一起比较，它们回答的是不同问题：

| | OpenAPI + 破坏性变更检查 | 消费者驱动契约 |
|---|---|---|
| 描述的是 | 提供方**提供了什么**：全部接口、全部字段 | 消费者**用了什么**：用到的交互和字段 |
| 能发现 | 删除接口、删除字段、新增必填参数等结构性破坏 | 某个消费者依赖的字段或行为被改动 |
| 不能发现 | 「这个字段有没有人用」；实现与规范是否一致需另行校验 | 没有消费者声明的部分 |
| 适用 | 对外开放的 API、消费者不可控 | 内部服务之间、消费者可协作 |

两者可以叠加：用 OpenAPI 作为接口文档与代码生成的来源，在 CI 中用 oasdiff 拦截结构性破坏（见 [API 文档 · CI 中的规范检查](/engineering/5_api_doc#六、ci-中的规范检查)），同时对内部调用方用 CDC 守住真实依赖。PactFlow 的双向契约测试（Bi-Directional Contract Testing）把这两者结合：提供方上传 OpenAPI 规范与自测结果，消费者上传 Pact 契约，由平台比对二者是否兼容，适合提供方不愿或不能运行 Pact 验证的场景。版本号与废弃策略见 [API 设计规范](/engineering/4_api_design_rule)。

OpenAPI 规范本身、代码生成和 oasdiff 破坏性变更检查见 [API 文档](/engineering/5_api_doc)。

---

## 六、落地关注点

### 1、契约写什么、不写什么

- **只写消费者依赖的东西**：用到的字段、必须的状态码、关键请求头。不要把提供方响应原样复制进契约，否则提供方任何无关改动都会打破契约
- **用匹配器代替具体值**：ID、时间戳、金额写类型或正则匹配，除非消费者确实依赖具体取值（例如状态枚举）
- **不测业务规则**：「金额超过 1 万要审批」是提供方单元测试的事。契约只关心「请求格式对时返回 200 且有这些字段」「订单不存在时返回 404」
- **覆盖消费者真正处理的错误分支**：消费者对 404、409 有不同处理逻辑时，为每个分支写一条交互；只是统一报错的分支不必逐一列出

### 2、提供方状态要可维护

状态名是双方共享的「接口」，用业务语言描述前提（`order o-1001 exists and is paid`），不要写实现细节（`insert row into orders table`）。提供方的状态方法尽量复用测试数据构建器，状态数量多了以后集中放在一个基类里维护。

### 3、兼容性规则

提供方演进接口时遵循「宽进严出」：

- 新增响应字段：安全，消费者契约不会要求「不能有多余字段」
- 新增可选请求参数：安全
- 删除或改名字段、改变类型、收紧取值范围：只有在所有消费者契约都不再依赖时才可以，can-i-deploy 会给出答案
- 必须破坏兼容时：先发布新字段或新版本接口，等消费者迁移并发布新契约后，再删除旧字段（扩展 - 迁移 - 收缩）

消费者也要做「宽容的读者」：反序列化时忽略未知字段（Spring Boot 默认的 Jackson 配置即如此），不要因为提供方多返回一个字段就失败。

### 4、CI 门禁与所有权

- 契约测试作为普通测试在每个 PR 上运行；提供方的验证失败、消费者 can-i-deploy 不通过，都应阻止部署
- 新契约用 pending 机制引入，避免消费者的新需求在提供方尚未实现时把提供方主干弄红
- 明确所有权：契约变更由消费者发起，提供方评审；共享契约仓库要有 CODEOWNERS
- 契约测试不能完全替代端到端测试：保留少量覆盖核心链路的冒烟测试，验证网关、鉴权、服务发现等契约覆盖不到的部分

---

## 小结

- 契约测试把「调用方以为的接口」固化成双方都要验证的契约，用秒级、互不依赖的测试替代大部分端到端测试，并能准确指出哪个交互、哪个字段不兼容
- 消费者驱动契约只包含消费者真正用到的字段，提供方因此能知道每个字段还有谁在用
- Spring Cloud Contract 的契约放在提供方仓库、已移交 Stubborn Contract 维护；Pact 由消费者测试生成契约，Broker 与 can-i-deploy 开箱即用，多语言或新引入时优先 Pact
- 消息契约与 HTTP 契约思路一致；对外 API 用 OpenAPI + oasdiff，内部服务用 CDC，两者互补
- 契约只写消费者依赖的字段并多用匹配器，提供方状态用业务语言描述，接口演进遵循「扩展 - 迁移 - 收缩」，pending 与 can-i-deploy 构成 CI 门禁
- 两种工具的具体写法见 [Spring Cloud Contract](./10_spring_cloud_contract) 和 [Pact JVM](./11_pact)

## 参考资料

- Pact 文档首页：[Pact Docs](https://docs.pact.io/)
- Spring Cloud Contract 参考文档：[Spring Cloud Contract Reference](https://docs.spring.io/spring-cloud-contract/reference/)
- Spring Cloud Contract 移交公告：[A New Home for Spring Cloud Contract: Transitioning to Stubborn.sh](https://spring.io/blog/2026/07/06/spring-cloud-contract-transition-to-stubbornsh/)
- Stubborn Contract 官网与迁移指南：[stubborn.sh](https://stubborn.sh)
- Pact JVM 消费者 JUnit 5：[JUnit 5 consumer](https://docs.pact.io/implementation_guides/jvm/consumer/junit5)
- Pact JVM 提供方 JUnit 5：[JUnit 5 provider](https://docs.pact.io/implementation_guides/jvm/provider/junit5)
- can-i-deploy：[Can I Deploy](https://docs.pact.io/pact_broker/can_i_deploy)

> 下一篇：[Spring Cloud Contract](./10_spring_cloud_contract) —— YAML 与 Groovy 契约、基类与生成的测试、stubs jar、Stub Runner、迁移到 Stubborn
