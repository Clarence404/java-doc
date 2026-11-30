---
description: Gatling Java DSL 与注入模型、断言门禁、JMeter 线程组与 Open Model、命令行、工具选型
---

# Gatling 与 JMeter

> 前置阅读：[性能测试](./12_performance_test)、[k6 实战](./13_k6)

Gatling 用 Java DSL 写压测场景、与业务代码同仓构建，JMeter 协议覆盖广、很多团队已有 .jmx 资产。本篇讲 Gatling 注入模型与断言、JMeter 线程组与命令行执行、压测工具怎么选，基线为 Gatling 3、JMeter 5。

---

## 一、Gatling：Java DSL

工具版本：Gatling 3.16（Maven 插件 4.21）。

团队希望压测脚本和业务代码使用同一种语言、同一套构建工具时，Gatling 是更自然的选择：场景用 Java 编写，放在 `src/test/java` 下，由 Maven 插件运行。Gatling 的注入模型同样分开放（`injectOpen`）和闭合（`injectClosed`），同一个场景里不能混用两类注入步骤。

```xml
<dependencies>
  <dependency>
    <groupId>io.gatling.highcharts</groupId>
    <artifactId>gatling-charts-highcharts</artifactId>
    <version>3.16.0</version>
    <scope>test</scope>
  </dependency>
</dependencies>

<build>
  <plugins>
    <plugin>
      <groupId>io.gatling</groupId>
      <artifactId>gatling-maven-plugin</artifactId>
      <version>4.21.12</version>
    </plugin>
  </plugins>
</build>
```

与 [k6 实战](./13_k6#二、脚本) 脚本对应的下单 + 查单场景：

```java
package com.example.order.perf;

import static io.gatling.javaapi.core.CoreDsl.*;
import static io.gatling.javaapi.http.HttpDsl.*;

import io.gatling.javaapi.core.ScenarioBuilder;
import io.gatling.javaapi.core.Simulation;
import io.gatling.javaapi.http.HttpProtocolBuilder;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ThreadLocalRandom;
import java.util.stream.Stream;

public class OrderSimulation extends Simulation {

    private static final String BASE_URL = System.getProperty("baseUrl", "http://localhost:8080");

    private final HttpProtocolBuilder httpProtocol = http
            .baseUrl(BASE_URL)
            .acceptHeader("application/json")
            .contentTypeHeader("application/json");

    // 无限 Feeder：每个虚拟用户取一组随机的 userId / productId
    private final Iterator<Map<String, Object>> orderFeeder = Stream.generate(
                    () -> Map.<String, Object>of(
                            "userId", ThreadLocalRandom.current().nextLong(1, 100_001),
                            "productId", ThreadLocalRandom.current().nextLong(1001, 2001)))
            .iterator();

    private final ScenarioBuilder createAndQuery = scenario("create-and-query-order")
            .feed(orderFeeder)
            .exec(http("POST /api/orders")
                    .post("/api/orders")
                    .body(StringBody("{\"userId\":#{userId},\"productId\":#{productId},\"quantity\":1}"))
                    .check(status().is(201))
                    .check(jsonPath("$.id").saveAs("orderId")))
            .pause(1)
            .exec(http("GET /api/orders/{id}")
                    .get("/api/orders/#{orderId}")
                    .check(status().is(200)));

    {
        setUp(createAndQuery.injectOpen(
                        rampUsersPerSec(5).to(50).during(120), // 2 分钟内到达率从 5/s 升到 50/s
                        constantUsersPerSec(50).during(360)))  // 保持 50/s 共 6 分钟
                .protocols(httpProtocol)
                .assertions(
                        global().responseTime().percentile(99.0).lt(500),
                        global().failedRequests().percent().lt(1.0),
                        details("POST /api/orders").responseTime().percentile(95.0).lt(300));
    }
}
```

```bash
./mvnw gatling:test \
  -Dgatling.simulationClass=com.example.order.perf.OrderSimulation \
  -DbaseUrl=http://order-service.perf.svc:8080
```

要点：

- `injectOpen` 里的「用户」是按到达率注入的，每个用户走完场景就结束，对应 k6 的到达率执行器；`rampUsersPerSec(...).to(...)` 是到达率的线性爬坡。
- `#{userId}` 是 Gatling 表达式语言，引用 Feeder 或 `saveAs` 存入会话的值。
- 任意一条断言失败，本次模拟就判定为失败，可用作 CI 门禁。运行结束后在 `target/gatling/` 下生成 HTML 报告。
- 字段初始化与实例初始化块按书写顺序执行，字段写在初始化块之前，所以 `setUp` 写在初始化块里可以安全引用上面的字段。

---

## 二、JMeter 5.6：命令行模式

JMeter 的优势是协议覆盖广、有 GUI 方便录制和调试，很多测试团队已有大量 `.jmx` 资产。内置取样器覆盖 HTTP、JDBC、JMS、TCP、LDAP、FTP、SMTP 等；gRPC、Dubbo、Kafka 需要第三方插件。JMeter 5.6.x 支持 Java 8 及以上运行，官方推荐 Java 17 或更高版本。

### 1、线程组语义

| 配置 | 含义 |
|------|------|
| Number of Threads | 线程数，即闭合模型下的并发用户数 |
| Ramp-up period | 所有线程在多少秒内依次启动完毕 |
| Loop Count | 每个线程执行的循环次数 |
| Specify Thread lifetime → Duration | 线程运行时长 |

同时设置了循环次数和持续时间时，**先达到哪个条件就先停止**，并不是持续时间优先。按时长控制压测时，把 Loop Count 设为 Infinite。

需要按到达率压测时，用 Open Model Thread Group（官方标注为实验性），它用表达式描述到达率的变化：

```text
rate(0) random_arrivals(2 min) rate(50/sec) random_arrivals(6 min) rate(50/sec) random_arrivals(2 min) rate(0)
```

含义与 [k6 实战](./13_k6#二、脚本) 示例的下单场景相同：2 分钟内从 0 线性升到每秒 50 次，保持 6 分钟，再用 2 分钟降到 0。

### 2、命令行执行

压测必须用非 GUI 模式，GUI 只用于编写和调试脚本。参数通过 `-J` 传入，`.jmx` 里用 `${__P(threads,50)}`、`${__P(duration,600)}`、`${__P(host,localhost)}` 读取，同一份脚本就能在不同环境和负载下复用：

```bash
# -n 非 GUI；-t 测试计划；-l 结果文件；-j 运行日志
# -e 结束后生成 HTML 报告；-o 报告目录（必须不存在或为空）；-f 先删除已有结果文件和报告目录
jmeter -n -t perf/order.jmx -l results.jtl -j jmeter.log \
  -e -o report -f \
  -Jthreads=100 -Jduration=600 -Jhost=order-service.perf.svc

# 只根据已有结果文件重新生成报告
jmeter -g results.jtl -o report-regenerated
```

### 3、断言与门禁

JMeter 的 Duration Assertion 是**逐个样本**判定的：单个响应超过设定的毫秒数就标记为失败，它不能表达「P99 < 500ms」。分位数只出现在事后生成的 HTML 报告里（报告目录中的 `statistics.json` 也有一份机器可读的汇总）。所以在 CI 里用 JMeter 做门禁，需要额外写一步解析结果并判定；如果门禁是主要诉求，直接用 k6 的阈值或 Gatling 的断言更省事。

### 4、工具怎么选

| 工具 | 脚本 | 负载模型 | 门禁 | 适合 |
|------|------|---------|------|------|
| k6 | JavaScript / TypeScript | 开放、闭合都内置 | 阈值失败即非零退出码 | 研发自测、CI 门禁、API 压测 |
| Gatling | Java / Kotlin / Scala DSL | 开放、闭合都内置 | 断言失败即模拟失败 | Java 团队，脚本与代码同仓同构建 |
| JMeter | GUI 编辑的 XML（.jmx） | 默认闭合，开放模型为实验性 | 需自行解析结果 | 多协议、已有 .jmx 资产、测试团队主导 |
| wrk2 | 命令行 + Lua | 固定速率 | 无 | 单接口快速摸底 |

---

## 小结

- Gatling 场景用 Java 写在 `src/test/java`，由 Maven 插件运行；同一个场景里不能混用 `injectOpen` 与 `injectClosed`
- `injectOpen` 按到达率注入用户，`rampUsersPerSec(...).to(...)` 是到达率线性爬坡；任一断言失败即模拟失败，可直接做 CI 门禁
- JMeter 线程组是闭合模型，循环次数与持续时间先到先停；按到达率压测用实验性的 Open Model Thread Group
- JMeter 压测用非 GUI 模式，参数用 `-J` 传入、`__P` 读取；Duration Assertion 逐样本判定，P99 门禁要自行解析结果
- 选型：研发自测与 CI 门禁选 k6，Java 团队同仓同构建选 Gatling，多协议与已有 .jmx 资产选 JMeter，单接口快速摸底用 wrk2

## 参考资料

- Gatling 注入模型：[Injection](https://docs.gatling.io/concepts/injection/)
- Gatling 断言：[Assertions](https://docs.gatling.io/concepts/assertions/)
- Gatling Maven 插件：[Maven plugin](https://docs.gatling.io/integrations/build-tools/maven-plugin/)
- JMeter 命令行参数：[Getting Started: CLI mode](https://jmeter.apache.org/usermanual/get-started.html)
- JMeter 组件参考（Thread Group、Open Model Thread Group、Duration Assertion）：[Component Reference](https://jmeter.apache.org/usermanual/component_reference.html)
- wrk2（固定速率与协调遗漏修正）：[GitHub 仓库](https://github.com/giltene/wrk2)

> 下一篇：[接口自动化与端到端测试](./15_api_e2e_test) —— 测试边界、REST Assured、测试数据与临时环境、Playwright、Flaky 治理、CI 分层与拨测
