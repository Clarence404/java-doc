---
description: Pact JVM 与 spring7 模块、消费者测试、提供方状态、Broker 版本选择器、can-i-deploy
---

# Pact JVM

> 前置阅读：[契约测试](./9_contract_test)

Pact 由消费者测试生成契约，经 Pact Broker 交给提供方验证。本篇讲消费者测试、提供方验证、Pact Broker 与版本选择器、发布契约与 can-i-deploy，基线为 Spring Boot 4。

---

## 一、依赖

版本基线：JDK 21、Spring Boot 4.0、Pact JVM 4.7.5、pact-broker-cli 0.9。

示例沿用 [契约测试](./9_contract_test#二、消费者驱动契约) 的场景：billing-service（账单服务）是消费者，order-service 是提供方；被测的 `OrderClient` 见 [Spring Cloud Contract](./10_spring_cloud_contract#四、消费者-stub-runner)。

```xml
<!-- 消费者 billing-service -->
<dependency>
    <groupId>au.com.dius.pact.consumer</groupId>
    <artifactId>junit5</artifactId>
    <version>4.7.5</version>
    <scope>test</scope>
</dependency>

<!-- 提供方 order-service：Spring 7 / Spring Boot 4 用 spring7 模块 -->
<dependency>
    <groupId>au.com.dius.pact.provider</groupId>
    <artifactId>spring7</artifactId>
    <version>4.7.5</version>
    <scope>test</scope>
</dependency>
```

Pact JVM 4.7.x 需要 JDK 17+，对应 Pact 规范 V4。提供方的 Spring 集成按 Framework 大版本分了模块：`junit5spring` 编译自 Spring 5，`spring6` 对应 Spring 6，`spring7` 对应 Spring 7 / Boot 4。在 Boot 4 项目里误用 `junit5spring` 的 `MockMvcTestTarget`，运行时会因为 `MockHttpServletRequestBuilder` 的方法签名变化抛 `NoSuchMethodError`。

---

## 二、消费者测试

消费者测试分两部分：`@Pact` 方法声明期望的交互，`@Test` 方法让真实的 `OrderClient` 去调用 Pact 启动的 Mock 服务端：

```java
import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;

import org.junit.jupiter.api.Test;
import org.springframework.web.client.RestClient;

import au.com.dius.pact.consumer.MockServer;
import au.com.dius.pact.consumer.dsl.PactDslJsonBody;
import au.com.dius.pact.consumer.dsl.PactDslWithProvider;
import au.com.dius.pact.consumer.junit5.PactConsumerTest;
import au.com.dius.pact.consumer.junit5.PactTestFor;
import au.com.dius.pact.core.model.PactSpecVersion;
import au.com.dius.pact.core.model.V4Pact;
import au.com.dius.pact.core.model.annotations.Pact;

@PactConsumerTest
@PactTestFor(providerName = "order-service", pactVersion = PactSpecVersion.V4)
class OrderClientPactTest {

    @Pact(consumer = "billing-service")
    V4Pact paidOrder(PactDslWithProvider builder) {
        return builder
                .given("order o-1001 exists and is paid")
                .uponReceiving("get order o-1001")
                    .method("GET")
                    .path("/api/orders/o-1001")
                    .headers("Accept", "application/json")
                .willRespondWith()
                    .status(200)
                    .headers(Map.of("Content-Type", "application/json"))
                    .body(new PactDslJsonBody()
                            .stringValue("id", "o-1001")
                            .stringMatcher("customerId", "c-\\d+", "c-2001")
                            .decimalType("amount", 99.90)
                            .stringMatcher("status", "CREATED|PAID|CANCELLED", "PAID"))
                .toPact(V4Pact.class);
    }

    @Pact(consumer = "billing-service")
    V4Pact missingOrder(PactDslWithProvider builder) {
        return builder
                .given("order o-404 does not exist")
                .uponReceiving("get missing order o-404")
                    .method("GET")
                    .path("/api/orders/o-404")
                .willRespondWith()
                    .status(404)
                .toPact(V4Pact.class);
    }

    @Test
    @PactTestFor(pactMethod = "paidOrder")
    void readsPaidOrder(MockServer mockServer) {
        OrderClient client = new OrderClient(RestClient.builder(), mockServer.getUrl());

        assertThat(client.findOrder("o-1001"))
                .hasValueSatisfying(order -> assertThat(order.status()).isEqualTo("PAID"));
    }

    @Test
    @PactTestFor(pactMethod = "missingOrder")
    void returnsEmptyForMissingOrder(MockServer mockServer) {
        OrderClient client = new OrderClient(RestClient.builder(), mockServer.getUrl());

        assertThat(client.findOrder("o-404")).isEmpty();
    }
}
```

- `@PactConsumerTest` 等价于 `@ExtendWith(PactConsumerTestExt.class)`；`pactVersion` 显式写成 V4，让 Mock 服务端与生成的契约文件都按 Pact 规范 V4 处理，与 `@Pact` 方法返回的 `V4Pact` 保持一致
- `given(...)` 是**提供方状态**：一段双方约定的文字，提供方验证时据此准备数据。它描述前提，不描述实现
- `stringMatcher`、`decimalType` 等匹配器与 Spring Cloud Contract 的 `by_regex`、`by_type` 作用相同，示例值只用于 Mock 响应
- 如果 `OrderClient` 实际发出的请求与声明不符（路径拼错、少了请求头），或者声明的交互没有被调用，测试失败，契约不会生成

测试通过后，Maven 项目在 `target/pacts/billing-service-order-service.json` 生成契约文件（Gradle 为 `build/pacts`）。文件按 V4 规范记录每条交互的类型（`Synchronous/HTTP`、`Asynchronous/Messages`）、提供方状态、请求、响应示例和 `matchingRules`（如 `$.customerId` 的正则），这份 JSON 就是要交给提供方验证的契约。

---

## 三、提供方验证

order-service 加载契约，为每条交互生成一个测试，按提供方状态准备数据后回放请求。下面先用本地目录加载，便于理解：

```java
import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;

import java.math.BigDecimal;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.TestTemplate;
import org.junit.jupiter.api.extension.ExtendWith;

import com.example.order.OrderController;
import com.example.order.OrderService;
import com.example.order.OrderView;

import au.com.dius.pact.provider.junit5.PactVerificationContext;
import au.com.dius.pact.provider.junit5.PactVerificationInvocationContextProvider;
import au.com.dius.pact.provider.junitsupport.Provider;
import au.com.dius.pact.provider.junitsupport.State;
import au.com.dius.pact.provider.junitsupport.loader.PactFolder;
import au.com.dius.pact.provider.spring.spring7.Spring7MockMvcTestTarget;

@Provider("order-service")
@PactFolder("pacts")
class OrderProviderPactTest {

    private final OrderService orderService = mock(OrderService.class);

    @BeforeEach
    void setUp(PactVerificationContext context) {
        Spring7MockMvcTestTarget target = new Spring7MockMvcTestTarget();
        target.setControllers(new OrderController(orderService));
        context.setTarget(target);
    }

    @TestTemplate
    @ExtendWith(PactVerificationInvocationContextProvider.class)
    void verifyPact(PactVerificationContext context) {
        context.verifyInteraction();
    }

    @State("order o-1001 exists and is paid")
    void paidOrderExists() {
        given(orderService.findById("o-1001"))
                .willReturn(Optional.of(new OrderView("o-1001", "c-2001", new BigDecimal("99.90"), "PAID")));
    }

    @State("order o-404 does not exist")
    void orderMissing() {
        given(orderService.findById("o-404")).willReturn(Optional.empty());
    }
}
```

- `@PactFolder("pacts")` 从测试 classpath 的 `pacts` 目录加载契约，演示时把消费者生成的 JSON 复制到 `src/test/resources/pacts` 即可
- `@Provider` 的名字必须与消费者 `@PactTestFor(providerName)` 一致，否则加载不到契约
- `@State` 方法的文字与消费者 `given(...)` 逐字匹配；找不到对应的状态方法时验证失败
- `Spring7MockMvcTestTarget` 用 MockMvc 直接调用控制器，不占端口；要验证过滤器、安全配置等完整链路时，改用 `@SpringBootTest(webEnvironment = RANDOM_PORT)` 加 `HttpTestTarget("localhost", port)`，在状态方法里往测试库写数据

---

## 四、接入 Pact Broker

本地目录只适合演示。真实项目通过 **Pact Broker**（开源，可用 `pactfoundation/pact-broker` 镜像自建）或其托管版 PactFlow 交换契约。Broker 记录每个契约来自消费者的哪个版本和分支、被提供方的哪个版本验证过、各环境当前部署了哪些版本，从而回答「这两个版本能不能一起上线」。

提供方改为从 Broker 加载，并用**消费者版本选择器**决定验证哪些契约：

```java
import au.com.dius.pact.provider.junitsupport.Provider;
import au.com.dius.pact.provider.junitsupport.loader.PactBroker;
import au.com.dius.pact.provider.junitsupport.loader.PactBrokerAuth;
import au.com.dius.pact.provider.junitsupport.loader.PactBrokerConsumerVersionSelectors;
import au.com.dius.pact.provider.junitsupport.loader.SelectorBuilder;

@Provider("order-service")
@PactBroker(
        url = "${pactbroker.url}",
        authentication = @PactBrokerAuth(token = "${pactbroker.auth.token}"),
        providerBranch = "${pact.provider.branch}",
        enablePendingPacts = "true",
        includeWipPactsSince = "2026-01-01")
class OrderProviderBrokerPactTest {

    @PactBrokerConsumerVersionSelectors
    static SelectorBuilder consumerVersionSelectors() {
        return new SelectorBuilder()
                .mainBranch()
                .deployedOrReleased()
                .matchingBranch();
    }

    // setUp、verifyPact 与 @State 方法同上
}
```

| 配置 | 含义 |
|------|------|
| `mainBranch()` | 每个消费者主干分支上的最新契约 |
| `deployedOrReleased()` | 每个消费者当前已部署到各环境的版本的契约，保证不会破坏线上的调用方 |
| `matchingBranch()` | 与提供方当前分支同名的消费者分支，便于双方在同名特性分支上协同开发 |
| `enablePendingPacts` | 提供方从未验证通过的新契约标记为 pending，验证失败不让提供方构建变红，避免消费者的新需求阻塞提供方 |
| `includeWipPactsSince` | 把该日期之后新出现、尚未被选择器选中的契约也纳入验证（WIP），提前暴露问题 |

验证结果需要回传 Broker，在测试 JVM 上设置系统属性：`pact.verifier.publishResults=true`、`pact.provider.version`（建议用 Git 提交 SHA）、`pact.provider.branch`。只在 CI 中开启回传，本地运行不要污染 Broker 的数据。

---

## 五、发布契约与 can-i-deploy

版本号统一用 Git 提交 SHA，分支用 Git 分支名，这是 Pact 官方推荐的做法：每个版本唯一对应一次构建。消费者流水线的关键步骤：

```yaml
# billing-service/.github/workflows/ci.yml（节选）
jobs:
  contract:
    runs-on: ubuntu-24.04
    env:
      PACT_BROKER_BASE_URL: ${{ vars.PACT_BROKER_BASE_URL }}
      PACT_BROKER_TOKEN: ${{ secrets.PACT_BROKER_TOKEN }}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-java@v6
        with:
          distribution: temurin
          java-version: '21'
          cache: maven
      - run: ./mvnw -B -ntp test
      - uses: pact-foundation/pact-broker-cli@v0.9.0
      - name: Publish pacts
        run: >
          pact-broker-cli publish target/pacts
          --consumer-app-version ${{ github.sha }}
          --branch ${{ github.head_ref || github.ref_name }}

  deploy-production:
    needs: contract
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-24.04
    environment: production
    env:
      PACT_BROKER_BASE_URL: ${{ vars.PACT_BROKER_BASE_URL }}
      PACT_BROKER_TOKEN: ${{ secrets.PACT_BROKER_TOKEN }}
    steps:
      - uses: pact-foundation/pact-broker-cli@v0.9.0
      - name: Can I deploy?
        run: >
          pact-broker-cli can-i-deploy
          --pacticipant billing-service
          --version ${{ github.sha }}
          --to-environment production
          --retry-while-unknown 12
          --retry-interval 10
      - name: Deploy
        run: ./deploy.sh production
      - name: Record deployment
        run: >
          pact-broker-cli record-deployment
          --pacticipant billing-service
          --version ${{ github.sha }}
          --environment production
```

- **can-i-deploy** 查询 Broker 的兼容矩阵：billing-service 的这个版本，是否与 production 环境中当前部署的 order-service 版本互相验证通过。没有通过或结果未知时返回非零退出码，流水线停在部署之前
- `--retry-while-unknown` 用于等待提供方的验证结果：消费者刚发布新契约时，提供方的验证可能还在跑
- **record-deployment** 告诉 Broker「这个版本已在 production」，`deployedOrReleased()` 选择器和后续的 can-i-deploy 都依赖这条记录，部署成功后一定要执行
- 提供方的流水线对称：运行验证测试并回传结果，部署前同样 `can-i-deploy --pacticipant order-service`，部署后 `record-deployment`
- 在 Broker 上配置 `contract_requiring_verification_published` 类型的 Webhook，消费者发布了需要验证的新契约时自动触发提供方的验证构建，不必等提供方下次提交代码

流水线的整体编排、环境与审批见 [CI/CD](/devops/4_ci_cd)。

---

## 小结

- Pact JVM 4.7 需要 JDK 17+，对应 Pact 规范 V4；Boot 4 的提供方用 `spring7` 模块，误用 `junit5spring` 会抛 `NoSuchMethodError`
- 消费者用 `@Pact` 方法声明交互、`@Test` 方法让真实客户端调用 Mock 服务端，通过后生成 V4 契约文件
- 提供方用 `@Provider` 加载契约，`@State` 方法按提供方状态准备数据，`Spring7MockMvcTestTarget` 回放请求
- Pact Broker 记录契约、验证结果与部署记录，用版本选择器、pending、WIP 管理验证范围，验证结果只在 CI 回传
- 版本号用 Git 提交 SHA；can-i-deploy + record-deployment 构成部署门禁，Webhook 让新契约自动触发提供方验证
- 消息契约的 Pact 写法见 [契约测试](./9_contract_test#四、消息契约)

## 参考资料

- Pact 文档首页：[Pact Docs](https://docs.pact.io/)
- Pact JVM 项目（支持的 JDK、Spring 模块）：[pact-jvm](https://github.com/pact-foundation/pact-jvm)
- Pact JVM 消费者 JUnit 5：[JUnit 5 consumer](https://docs.pact.io/implementation_guides/jvm/consumer/junit5)
- Pact JVM 提供方 JUnit 5：[JUnit 5 provider](https://docs.pact.io/implementation_guides/jvm/provider/junit5)
- 版本号建议：[Versioning in the Pact Broker](https://docs.pact.io/getting_started/versioning_in_the_pact_broker)
- can-i-deploy：[Can I Deploy](https://docs.pact.io/pact_broker/can_i_deploy)
- pact-broker-cli：[Pact Broker CLI](https://docs.pact.io/implementation_guides/cli/pact-broker-cli)

> 下一篇：[性能测试](./12_performance_test) —— 六类性能测试、开放与闭合模型、协调遗漏、指标与阈值、环境与数据规范、CI 分层运行、瓶颈分析
