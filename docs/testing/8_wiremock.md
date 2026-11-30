---
description: WireMock 与 Mockito 分工、standalone 依赖、请求匹配、延迟与故障模拟、Spring 集成
---

# WireMock

> 前置阅读：[测试替身与 Mockito 基础](./3_mockito)、[集成测试](./6_integration_test)

WireMock 在本地端口启动一个真实的 HTTP 服务端，用来顶替支付网关这类外部接口。本篇讲 WireMock 与 Mockito 的分工、依赖选择、请求匹配与故障模拟、在 Spring 测试中使用，基线为 WireMock 3。

---

## 一、Mockito 和 WireMock 的分工

版本基线：JDK 21、Spring Boot 4.x、WireMock 3.13。

业务测试里 Mock 的是 `PaymentClient` 接口；但 `PaymentClient` 的 HTTP 实现本身也需要测：URL、请求头、JSON 字段名、超时、4xx / 5xx 的处理。这一层用 Mockito Mock `RestClient` 毫无意义，要用一个真实的 HTTP 服务端来顶替支付网关。

| 工具 | 层次 | 适用 |
|------|------|------|
| Mockito | 进程内对象 | 业务逻辑测试，Mock 自己的接口 |
| `MockRestServiceServer` | 拦截 Spring 的 `RestClient` / `RestTemplate` | 只测 Spring HTTP 客户端代码，不走真实网络，见 [Spring Boot 测试](/spring-boot/10_testing) 的 `@RestClientTest` |
| WireMock | 真实 HTTP 服务端（本地端口） | 与客户端实现无关，覆盖真实网络栈：序列化、超时、连接错误、延迟 |

---

## 二、被测适配器

`PaymentClient` 接口与 `PaymentResult` 来自 [测试替身与 Mockito 基础](./3_mockito#_2、贯穿全文的被测代码) 的下单服务示例，这里测它的 HTTP 实现：

```java
public class HttpPaymentClient implements PaymentClient {

    private final RestClient restClient;

    public HttpPaymentClient(RestClient.Builder builder, String baseUrl) {
        this.restClient = builder.baseUrl(baseUrl).build();
    }

    @Override
    public PaymentResult charge(long orderId, BigDecimal amount) {
        ChargeResponse response = restClient.post()
                .uri("/payments")
                .contentType(MediaType.APPLICATION_JSON)
                .body(new ChargeRequest(orderId, amount))
                .retrieve()
                .body(ChargeResponse.class);
        return new PaymentResult(response.paymentId(), "SUCCESS".equals(response.status()));
    }

    public record ChargeRequest(long orderId, BigDecimal amount) {
    }

    public record ChargeResponse(String paymentId, String status) {
    }
}
```

---

## 三、依赖

```xml
<dependency>
    <groupId>org.wiremock</groupId>
    <artifactId>wiremock-standalone</artifactId>
    <version>3.13.2</version>
    <scope>test</scope>
</dependency>
```

WireMock 3 的 groupId 是 `org.wiremock`（2.x 是 `com.github.tomakehurst`），要求 Java 11+，JUnit Jupiter 扩展 `WireMockExtension` / `@WireMockTest` 已包含在内。主构件 `wiremock` 依赖 Jetty 11，另有 `wiremock-jetty12` 变体；Spring Boot 4 通过依赖管理把 Jetty 统一到自己的版本，两者容易出现 Jetty 类版本不一致（`NoSuchMethodError`）。在 Boot 项目里推荐用 `wiremock-standalone`：它把 Jetty 等依赖打包并重定位到 WireMock 自己的包名下，不和应用的依赖冲突。

3.x 从 3.13.1 起进入维护模式，WireMock 团队的开发重心在 4.x（仍是 beta，默认 Jetty 12）。

---

## 四、测试

```java
import java.math.BigDecimal;
import java.net.http.HttpClient;
import java.time.Duration;

import com.github.tomakehurst.wiremock.junit5.WireMockExtension;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClient;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.containing;
import static com.github.tomakehurst.wiremock.client.WireMock.equalTo;
import static com.github.tomakehurst.wiremock.client.WireMock.equalToJson;
import static com.github.tomakehurst.wiremock.client.WireMock.matchingJsonPath;
import static com.github.tomakehurst.wiremock.client.WireMock.okJson;
import static com.github.tomakehurst.wiremock.client.WireMock.post;
import static com.github.tomakehurst.wiremock.client.WireMock.postRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.serviceUnavailable;
import static com.github.tomakehurst.wiremock.client.WireMock.urlEqualTo;
import static com.github.tomakehurst.wiremock.core.WireMockConfiguration.wireMockConfig;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class HttpPaymentClientTest {

    @RegisterExtension
    static WireMockExtension wm = WireMockExtension.newInstance()
            .options(wireMockConfig().dynamicPort())
            .build();

    private HttpPaymentClient client;

    @BeforeEach
    void setUp() {
        // 本地明文 HTTP 上固定 HTTP/1.1，避免 JDK HttpClient 发起 h2c 升级
        var httpClient = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build();
        var requestFactory = new JdkClientHttpRequestFactory(httpClient);
        requestFactory.setReadTimeout(Duration.ofMillis(500));
        client = new HttpPaymentClient(RestClient.builder().requestFactory(requestFactory), wm.baseUrl());
    }

    @Test
    void chargeSuccess() {
        wm.stubFor(post(urlEqualTo("/payments"))
                .withHeader("Content-Type", containing("application/json"))
                .withRequestBody(matchingJsonPath("$.orderId", equalTo("1001")))
                .willReturn(okJson("""
                        {"paymentId":"pay-1","status":"SUCCESS"}
                        """)));

        PaymentResult result = client.charge(1001L, new BigDecimal("59.80"));

        assertThat(result).isEqualTo(new PaymentResult("pay-1", true));
        wm.verify(1, postRequestedFor(urlEqualTo("/payments"))
                .withRequestBody(equalToJson("""
                        {"orderId": 1001, "amount": 59.80}
                        """)));
    }

    @Test
    void serverErrorSurfacesAsException() {
        wm.stubFor(post(urlEqualTo("/payments")).willReturn(serviceUnavailable()));

        assertThatThrownBy(() -> client.charge(1001L, new BigDecimal("59.80")))
                .isInstanceOf(HttpServerErrorException.class);
    }

    @Test
    void slowResponseTimesOut() {
        wm.stubFor(post(urlEqualTo("/payments"))
                .willReturn(aResponse().withFixedDelay(2_000).withStatus(200)));

        assertThatThrownBy(() -> client.charge(1001L, new BigDecimal("59.80")))
                .isInstanceOf(ResourceAccessException.class);
    }
}
```

要点：

- `dynamicPort()` 每次启动随机端口，避免 CI 上端口冲突；`static` 字段让整个测试类共用一个服务端，每个测试方法之间 WireMock 会自动清空桩和请求记录
- 匹配 JSON 金额时注意数值语义：`matchingJsonPath("$.amount", equalTo("59.80"))` 会失败，因为 JSONPath 取出的数值会被规范成 `59.8`；整体比较请求体用 `equalToJson`，按 JSON 语义比较
- 超时与 5xx 是 WireMock 相比 Mockito 最有价值的地方：`withFixedDelay` 模拟慢响应、`serviceUnavailable()` 模拟网关故障，`aResponse().withFault(Fault.CONNECTION_RESET_BY_PEER)` 还能模拟连接被重置。超时、重试该怎么配见 [超时、重试与隔离](/high-avail/4_timeout_retry_bulkhead)
- 测试用的 `HttpClient` 固定 HTTP/1.1：JDK `HttpClient` 默认尝试 HTTP/2，在明文 HTTP 上会发起 h2c 升级，带请求体的 POST 与 WireMock 3 的 Jetty 配合时可能出现连接被重置

---

## 五、在 Spring 测试中使用

在 `@SpringBootTest` 里，用 `@DynamicPropertySource` 把 `wm.baseUrl()` 写进支付网关地址属性即可，写法见 [Spring Boot 测试](/spring-boot/10_testing) 第二节的「测试专用属性」。WireMock 官方也提供 Spring Boot 集成（`org.wiremock.integrations:wiremock-spring-boot`，`@EnableWireMock` 自动启动服务端并注入属性），使用前在其发布说明里确认支持的 Boot 版本。

WireMock 只能证明「客户端按我理解的协议工作」。对方接口改了字段，WireMock 桩不会知道；服务双方都在团队内时，用 [契约测试](./9_contract_test) 让桩由提供方的契约生成。

---

## 小结

- 业务测试 Mock 自己的 `PaymentClient` 接口；接口的 HTTP 实现用 WireMock 这种真实 HTTP 服务端测 URL、请求头、JSON 字段、超时与错误处理
- WireMock 3 的 groupId 是 `org.wiremock`；Boot 项目选 `wiremock-standalone`，避免 Jetty 版本冲突；3.x 已进入维护模式
- `dynamicPort()` 避免端口冲突，`static` 字段让整个测试类共用一个服务端；请求体金额用 `equalToJson` 按 JSON 语义比较
- `withFixedDelay`、`serviceUnavailable()`、`withFault` 模拟慢响应、网关故障和连接重置；测试用的 JDK `HttpClient` 固定 HTTP/1.1
- Spring 测试里用 `@DynamicPropertySource` 注入 `wm.baseUrl()`；WireMock 桩发现不了对方接口的改动，服务双方都在团队内时用 [契约测试](./9_contract_test)

## 参考资料

- WireMock JUnit Jupiter 集成：[WireMock JUnit 5+ Jupiter](https://wiremock.org/docs/junit-jupiter/)
- WireMock 请求匹配：[Request Matching](https://wiremock.org/docs/request-matching/)
- WireMock 故障与延迟模拟：[Simulating Faults](https://wiremock.org/docs/simulating-faults/)
- WireMock 与 Jetty 12：[Using WireMock with Jetty 12](https://wiremock.org/docs/jetty-12/)
- WireMock Spring Boot 集成：[WireMock Spring Boot Integration](https://wiremock.org/docs/spring-boot/)

> 下一篇：[契约测试](./9_contract_test) —— 消费者驱动契约、Spring Cloud Contract 与 Pact 选型、消息契约、OpenAPI、落地规则
