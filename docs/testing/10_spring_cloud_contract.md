---
description: YAML 与 Groovy 契约、基类与生成的测试、stubs jar、Stub Runner、迁移到 Stubborn
---

# Spring Cloud Contract

> 前置阅读：[契约测试](./9_contract_test)

Spring Cloud Contract 由提供方维护契约，插件据此生成验证测试和 WireMock 桩。本篇讲契约写法、基类与生成的测试、消费者的 Stub Runner、契约存放与迁移到 Stubborn Contract，基线为 Spring Boot 4。

---

## 一、生产者：依赖与插件

版本基线：JDK 21、Spring Boot 4.0（Spring Cloud Contract 的最后一版 5.0.3 随 Spring Cloud 2025.1 发布，对应 Boot 4.0，故本篇不跟随工程基线 4.1）、Spring Cloud Contract 5.0.3。

示例沿用 [契约测试](./9_contract_test#二、消费者驱动契约) 的场景：billing-service（账单服务）调用 order-service 的 `GET /api/orders/{id}` 查询订单，order-service 是提供方。

::: warning 项目归属变化
2026 年 7 月 Spring 团队宣布把 Spring Cloud Contract 移交给其创始人维护，以 Stubborn Contract（stubborn.sh）的名义继续开发，仍为 Apache 2.0 开源。Spring Cloud 2025.1.0～2025.1.2 管理的是 5.0.x（最后一版为 2025.1.2 中的 5.0.3），**2025.1.3 起 `spring-cloud-dependencies` 不再包含它**，后续版本也不会再收录，因此下面的示例显式导入 `spring-cloud-contract-dependencies` 5.0.3。新项目或准备长期使用的项目，建议规划迁移到 Stubborn Contract，见第五节。
:::

order-service 引入验证器依赖和 Maven 插件。插件在 `generate-test-sources` 阶段读取 `src/test/resources/contracts` 下的契约，生成 JUnit 测试；在 `package` 阶段把契约转换成 WireMock 映射，打成 `-stubs.jar`：

```xml
<properties>
    <spring-cloud-contract.version>5.0.3</spring-cloud-contract.version>
</properties>

<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>org.springframework.cloud</groupId>
            <artifactId>spring-cloud-contract-dependencies</artifactId>
            <version>${spring-cloud-contract.version}</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <dependency>
        <groupId>org.springframework.cloud</groupId>
        <artifactId>spring-cloud-starter-contract-verifier</artifactId>
        <scope>test</scope>
    </dependency>
</dependencies>

<build>
    <plugins>
        <plugin>
            <groupId>org.springframework.cloud</groupId>
            <artifactId>spring-cloud-contract-maven-plugin</artifactId>
            <version>${spring-cloud-contract.version}</version>
            <extensions>true</extensions>
            <configuration>
                <testFramework>JUNIT5</testFramework>
                <baseClassForTests>com.example.order.contract.ContractVerifierBase</baseClassForTests>
            </configuration>
        </plugin>
    </plugins>
</build>
```

`testFramework` 默认就是 `JUNIT5`（生成 Jupiter 测试，在 JUnit 6 平台上直接运行），`testMode` 默认 `MOCKMVC`，即生成的测试通过 RestAssured MockMvc 调用控制器，不启动真实服务器。

---

## 二、写契约：YAML 或 Groovy DSL

契约按消费者分目录存放，目录名会成为生成的测试类名（`contracts/billing` 生成 `BillingTest`）：

```yaml
# src/test/resources/contracts/billing/shouldReturnOrderById.yml
description: 账单服务按订单号查询订单
name: should_return_order_by_id
request:
  method: GET
  url: /api/orders/o-1001
  headers:
    Accept: application/json
response:
  status: 200
  headers:
    Content-Type: application/json
  body:
    id: o-1001
    customerId: c-2001
    amount: 99.90
    status: PAID
  matchers:
    body:
      - path: $.customerId
        type: by_regex
        value: "c-[0-9]+"
      - path: $.amount
        type: by_type
      - path: $.status
        type: by_regex
        value: "CREATED|PAID|CANCELLED"
```

```groovy
// src/test/resources/contracts/billing/shouldReturn404WhenOrderMissing.groovy
import org.springframework.cloud.contract.spec.Contract

Contract.make {
    description "订单不存在时返回 404"
    name "should_return_404_when_order_missing"
    request {
        method GET()
        url "/api/orders/o-404"
        headers {
            accept(applicationJson())
        }
    }
    response {
        status NOT_FOUND()
    }
}
```

`matchers` 决定验证的严格程度：没有匹配器的字段（如 `id`）要求值完全相等；`by_regex` 只要求符合正则；`by_type` 只要求类型一致。**对提供方而言，匹配器越宽松，契约越不脆弱**：客户号具体是多少不重要，格式对就行。

---

## 三、生产者：基类与生成的测试

生成的测试都继承基类，基类负责把被测控制器准备好，并把依赖的服务打桩成契约需要的状态：

```java
package com.example.order.contract;

import static org.mockito.BDDMockito.given;
import static org.mockito.Mockito.mock;

import java.math.BigDecimal;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;

import com.example.order.OrderController;
import com.example.order.OrderService;
import com.example.order.OrderView;

import io.restassured.module.mockmvc.RestAssuredMockMvc;

public abstract class ContractVerifierBase {

    @BeforeEach
    void setUp() {
        OrderService orderService = mock(OrderService.class);
        given(orderService.findById("o-1001"))
                .willReturn(Optional.of(new OrderView("o-1001", "c-2001", new BigDecimal("99.90"), "PAID")));
        given(orderService.findById("o-404")).willReturn(Optional.empty());

        RestAssuredMockMvc.standaloneSetup(new OrderController(orderService));
    }
}
```

`./mvnw verify` 时插件在 `target/generated-test-sources/contracts` 下生成 `BillingTest`，每条契约对应一个 `validate_<契约名>` 方法：用 RestAssured MockMvc 发出契约中的请求，再逐项断言状态码、响应头，无匹配器的字段断言值相等，`by_regex` 字段断言匹配正则，`by_type` 字段断言类型。生成的代码不要手改，契约变了重新构建即可。

基类只用 `standaloneSetup` 装配控制器、Mock 掉服务层，契约测试就聚焦在「HTTP 层的输入输出」上，不连数据库，速度与单元测试相当。需要全局异常处理、序列化配置等 Spring 行为时，改用 `@WebMvcTest` 切片加 `RestAssuredMockMvc.mockMvc(mockMvc)`。

构建产物除了普通 jar，还有 `order-service-1.0.0-stubs.jar`，里面是契约原文和转换后的 WireMock 映射（`META-INF/<groupId>/<artifactId>/<version>/mappings/...`）。`./mvnw deploy` 把它和主 jar 一起发布到 Nexus / Artifactory。

---

## 四、消费者：Stub Runner

billing-service 引入 `spring-cloud-starter-contract-stub-runner`，测试时 Stub Runner 下载 order-service 的桩 jar，在指定端口启动 WireMock 并加载映射：

```java
import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.cloud.contract.stubrunner.spring.AutoConfigureStubRunner;
import org.springframework.cloud.contract.stubrunner.spring.StubRunnerProperties;

@SpringBootTest(properties = "order-service.base-url=http://localhost:8091")
@AutoConfigureStubRunner(
        ids = "com.example:order-service:+:stubs:8091",
        stubsMode = StubRunnerProperties.StubsMode.LOCAL)
class OrderClientStubRunnerTest {

    @Autowired
    OrderClient orderClient;

    @Test
    void readsOrderFromProducerStub() {
        assertThat(orderClient.findOrder("o-1001"))
                .hasValueSatisfying(order -> {
                    assertThat(order.status()).isEqualTo("PAID");
                    assertThat(order.amount()).isEqualByComparingTo("99.90");
                });
    }

    @Test
    void returnsEmptyWhenOrderMissing() {
        assertThat(orderClient.findOrder("o-404")).isEmpty();
    }
}
```

被测的 `OrderClient` 是 billing-service 里基于 `RestClient` 的普通客户端，404 时返回 `Optional.empty()`：

```java
import java.math.BigDecimal;
import java.util.Optional;

import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;

public class OrderClient {

    private final RestClient restClient;

    public OrderClient(RestClient.Builder builder, String baseUrl) {
        this.restClient = builder.baseUrl(baseUrl).build();
    }

    public Optional<OrderSummary> findOrder(String orderId) {
        return Optional.ofNullable(restClient.get()
                .uri("/api/orders/{id}", orderId)
                .accept(MediaType.APPLICATION_JSON)
                .exchange((request, response) -> {
                    if (response.getStatusCode() == HttpStatus.NOT_FOUND) {
                        return null;
                    }
                    return response.bodyTo(OrderSummary.class);
                }));
    }

    public record OrderSummary(String id, String customerId, BigDecimal amount, String status) {
    }
}
```

`ids` 的格式是 `groupId:artifactId:版本:分类器:端口`，版本写 `+` 表示最新。`stubsMode` 决定从哪里取桩：

| 模式 | 来源 | 场景 |
|------|------|------|
| `CLASSPATH` | 测试 classpath 上的桩 jar（作为 test 依赖引入） | 版本固定、离线构建 |
| `LOCAL` | 本机 Maven 仓库 `~/.m2` | 本地联调：先在 order-service 执行 `mvn install` |
| `REMOTE` | `repositoryRoot` 指定的远程仓库 | CI 中拉取提供方已发布的桩 |

这个测试与 [契约测试](./9_contract_test#一、契约测试解决什么问题) 第一节「自己 Mock 对方」的区别在于：桩来自 order-service 的契约，而 order-service 的 CI 已经用同一份契约验证过实现。order-service 改了字段却没改契约，它自己的生成测试会失败；改了契约，billing-service 下次拉到新桩时测试会失败，两边都无法悄悄破坏兼容。

---

## 五、契约放在哪里，以及迁移到 Stubborn

**契约的存放方式**有两种：放在提供方仓库（上面的做法，消费者给提供方提 PR 修改契约），或者放在一个所有团队共享的**契约仓库**里，提供方插件通过 `contractsMode`、`contractsRepositoryUrl` 从仓库拉取契约。服务多、团队多时，共享仓库便于集中评审；服务少时，放在提供方仓库最简单。

**迁移到 Stubborn Contract**：Stubborn 官方声明它「不是分叉也不是重写」，契约 DSL、验证器、Stub Runner 的工作方式保持不变，变化集中在坐标和包名：

| 项目 | Spring Cloud Contract | Stubborn Contract |
|------|-----------------------|-------------------|
| groupId | `org.springframework.cloud` | `sh.stubborn` |
| 验证器 starter | `spring-cloud-starter-contract-verifier` | `stubborn-contract-starter-verifier` |
| Stub Runner starter | `spring-cloud-starter-contract-stub-runner` | `stubborn-contract-starter-stub-runner` |
| Maven 插件 | `spring-cloud-contract-maven-plugin` | `stubborn-contract-maven-plugin` |
| BOM | `spring-cloud-contract-dependencies` | `stubborn-contract-dependencies` |
| Java 包 | `org.springframework.cloud.contract...` | `sh.stubborn.contract...` |

Stubborn 提供了 OpenRewrite 配方 `sh.stubborn.contract.migration.MigrateFromSpringCloudContract`（位于 `sh.stubborn:stubborn-contract-migration`），一次性替换依赖坐标、Java 包名和配置属性，并移除 JUnit 4 相关用法。它在 2026 年 8 月发布 0.1.0，目前仍是 0.x 版本，迁移前先在一个服务上试跑并对比生成的测试与桩。

---

## 小结

- 契约用 YAML 或 Groovy DSL 写在提供方的 `src/test/resources/contracts` 下，按消费者分目录；匹配器越宽松，契约越不脆弱
- Maven 插件为每条契约生成继承基类的测试，默认通过 RestAssured MockMvc 调用控制器，并打出 `-stubs.jar` 随主 jar 发布
- 消费者用 `@AutoConfigureStubRunner` 按 `ids` 拉取桩并启动 WireMock，`stubsMode` 决定从 classpath、本机仓库还是远程仓库取桩
- 契约可以放在提供方仓库，也可以放在共享契约仓库集中评审
- 2026 年起移交 Stubborn Contract，Spring Cloud 2025.1.3 不再管理其版本，需显式导入 5.0.3 BOM，或用官方 OpenRewrite 配方迁移

## 参考资料

- Spring Cloud Contract 参考文档：[Spring Cloud Contract Reference](https://docs.spring.io/spring-cloud-contract/reference/)
- Spring Cloud Contract 入门（生产者与消费者）：[Developing Your First Spring Cloud Contract-based Application](https://docs.spring.io/spring-cloud-contract/reference/getting-started/first-application.html)
- Spring Cloud 2025.1.0 发布说明：[Spring Cloud 2025.1.0 (aka Oakwood) has been released](https://spring.io/blog/2025/11/25/spring-cloud-2025-1-0-aka-oakwood-has-been-released/)
- Spring Cloud Contract 移交公告：[A New Home for Spring Cloud Contract: Transitioning to Stubborn.sh](https://spring.io/blog/2026/07/06/spring-cloud-contract-transition-to-stubbornsh/)
- Stubborn Contract 官网与迁移指南：[stubborn.sh](https://stubborn.sh)

> 下一篇：[Pact JVM](./11_pact) —— Pact JVM 与 spring7 模块、消费者测试、提供方状态、Broker 版本选择器、can-i-deploy
