---
description: Fake 与不该 Mock 的场景、静态与构造 Mock、JDK 21+ 挂载 agent、@MockitoBean
---

# Mockito 进阶

> 前置阅读：[测试替身与 Mockito 基础](./3_mockito)

会打桩和验证之后，更难的是判断什么时候不该 Mock、依赖被写死时怎么办。本篇讲 Fake 与不该 Mock 的东西、静态与构造 Mock、JDK 21+ 挂载 Mockito agent、Spring 中的 Mock，基线为 Mockito 5。

---

## 一、Fake 与「什么时候不要 Mock」

示例沿用 [测试替身与 Mockito 基础](./3_mockito#_2、贯穿全文的被测代码) 中的下单服务 `OrderService` 及其依赖接口。

### 1、判断流程

![Mock 决策流程](../assets/testing/mock-decision.svg)

Mock 的本质是把测试和「依赖如何被调用」绑定在一起。依赖越稳定、越容易构造，Mock 的收益越低、维护成本越高。

### 2、不要 Mock 的东西

- **值对象和数据载体**：`OrderItem`、`Money`、`LocalDate`、DTO、record。直接 `new` 一个真实值，Mock 它们只会让测试更长、更脆
- **自己写的简单协作者**：纯计算、无 I/O 的类（价格计算器、校验器、映射器）一起参与测试即可。按「类」为单位隔离并不是单元测试的要求，单元指的是一个**行为**
- **不属于你的类型**：`RestClient`、`JdbcTemplate`、`KafkaTemplate`、第三方 SDK。Mock 它们等于在测试里重新猜一遍别人的 API 行为，猜错了测试照样绿。正确做法是在边界上包一层自己的接口（如 `PaymentClient`），业务测试 Mock 这个接口，接口的实现用 WireMock 或 Testcontainers 做集成测试
- **时间、随机数、UUID**：注入 `Clock`、`Supplier<UUID>` 或 `RandomGenerator`，测试里传固定值的真实实现

### 3、仓储优先用 Fake

仓储被 Mock 时，测试要么写一堆 `when(repository.findById(...))`，要么 `verify(repository).save(...)`；被测代码多查一次、少存一次，测试就要跟着改。换成内存实现后，测试只关心最终状态：

```java
public class InMemoryOrderRepository implements OrderRepository {

    private final Map<Long, Order> store = new ConcurrentHashMap<>();
    private final AtomicLong sequence = new AtomicLong(1000);

    @Override
    public Order save(Order order) {
        if (order.getId() == null) {
            order.assignId(sequence.incrementAndGet());
        }
        store.put(order.getId(), order);
        return order;
    }

    @Override
    public Optional<Order> findById(long id) {
        return Optional.ofNullable(store.get(id));
    }
}
```

```java
class OrderServiceFakeTest {

    private final InMemoryOrderRepository repository = new InMemoryOrderRepository();
    private final List<OrderPaidEvent> published = new ArrayList<>();
    private final PaymentClient alwaysSuccess = (orderId, amount) -> new PaymentResult("pay-" + orderId, true);

    private final OrderService service =
            new OrderService(repository, alwaysSuccess, published::add, Clock.systemUTC());

    @Test
    void paidOrderIsPersisted() {
        Order order = service.place(new CreateOrderCommand("u1",
                List.of(new OrderItem("sku-1", 2, new BigDecimal("29.90")))));

        assertThat(repository.findById(order.getId()))
                .hasValueSatisfying(saved -> assertThat(saved.getStatus()).isEqualTo(OrderStatus.PAID));
        assertThat(published).singleElement()
                .satisfies(event -> assertThat(event.amount()).isEqualByComparingTo("59.80"));
    }
}
```

这个测试一个 Mockito 调用都没有：单方法接口直接用 lambda 和方法引用当 Stub / 记录器，比 Mock 更短也更好读。

Fake 的前提是它的行为和真实实现一致。Fake 放在测试源码里与生产代码一起维护，真实的 JPA / JDBC 实现另用 [`@DataJpaTest`](/spring-boot/10_testing) + [Testcontainers](./7_testcontainers) 测，两边各管一半。

### 4、过度 Mock 的信号

| 信号 | 说明 |
|------|------|
| 一个测试里 `when` 超过五六个 | 被测类依赖太多，考虑拆分 |
| 测试比被测代码长好几倍，全是打桩 | 测的是调用顺序，不是行为 |
| Mock 返回 Mock（`when(a.getB()).thenReturn(b)`） | 违反迪米特法则，被测代码在「穿透」对象图 |
| 重构不改行为，测试却大面积变红 | 测试绑定在实现细节上 |
| 所有测试都绿，上线后集成出错 | Mock 的行为和真实依赖不一致，缺少集成测试兜底 |

---

## 二、静态方法、构造器与 final 类

inline mock maker 让 Mockito 能够 Mock 静态方法和构造过程。能做到不等于应该做：需要它们，基本都说明依赖没有被注入，而是写死在代码里。

### 1、mockStatic

被测代码直接调用静态工厂：

```java
public final class OrderNumbers {

    private OrderNumbers() {
    }

    public static String next() {
        return "ORD-" + UUID.randomUUID();
    }
}

public class InvoiceService {

    public String newInvoiceNo() {
        return "INV-" + OrderNumbers.next();   // 静态调用写死在方法里
    }
}
```

```java
@Test
void mockStaticFactory() {
    try (MockedStatic<OrderNumbers> mocked = mockStatic(OrderNumbers.class)) {
        mocked.when(OrderNumbers::next).thenReturn("ORD-TEST-1");

        assertThat(new InvoiceService().newInvoiceNo()).isEqualTo("INV-ORD-TEST-1");
        mocked.verify(OrderNumbers::next);
    }
    // 离开 try 块后恢复真实实现
    assertThat(OrderNumbers.next()).startsWith("ORD-").isNotEqualTo("ORD-TEST-1");
}
```

规则：

- **必须用 try-with-resources**（或手动 `close()`）。静态 Mock 不关闭会一直生效，污染同一线程上后续运行的测试
- 只在**当前线程**生效。被测代码把调用丢到线程池或 `CompletableFuture` 里时，那边看到的仍是真实实现
- 同一个类在同一线程上不能同时注册两次静态 Mock
- 不要 Mock `java.lang`、`java.time` 等 JDK 核心类的静态方法（如 `LocalDateTime.now()`），这类场景应注入 `Clock`

重构后完全不需要 `mockStatic`：

```java
public class InvoiceService {

    private final Supplier<String> orderNumbers;

    public InvoiceService(Supplier<String> orderNumbers) {   // 生产传 OrderNumbers::next
        this.orderNumbers = orderNumbers;
    }

    public String newInvoiceNo() {
        return "INV-" + orderNumbers.get();
    }
}

// 测试：new InvoiceService(() -> "ORD-TEST-1")
```

### 2、mockConstruction

依赖在方法内部 `new` 出来，外部无法替换：

```java
public class RefundHttpClient {

    private final String baseUrl;

    public RefundHttpClient(String baseUrl) {
        this.baseUrl = baseUrl;
    }

    public int post(String paymentId) {
        throw new UnsupportedOperationException("真实网络调用：" + baseUrl);
    }
}

public class LegacyRefundService {

    public boolean refund(String paymentId) {
        RefundHttpClient client = new RefundHttpClient("https://pay.example.com");   // 在方法里 new 依赖
        return client.post(paymentId) == 200;
    }
}
```

```java
@Test
void mockConstructedClient() {
    try (MockedConstruction<RefundHttpClient> mocked = mockConstruction(RefundHttpClient.class,
            (mock, context) -> {
                assertThat(context.arguments().get(0)).isEqualTo("https://pay.example.com");
                when(mock.post("pay-1")).thenReturn(200);
            })) {

        assertThat(new LegacyRefundService().refund("pay-1")).isTrue();

        assertThat(mocked.constructed()).hasSize(1);
        verify(mocked.constructed().get(0)).post("pay-1");
    }
}
```

作用域内每次 `new RefundHttpClient(...)` 都会得到一个 Mock，初始化回调里可以读构造参数、给新 Mock 打桩；同样只对当前线程、只在 try 块内生效。

### 3、为什么是坏味道

| 手段 | 暴露的问题 | 正确的改法 |
|------|------------|------------|
| `mockStatic` | 依赖通过静态方法隐式获取，调用方无法替换 | 把静态调用包成接口或 `Supplier` / `Function` 注入 |
| `mockConstruction` | 依赖在方法内部创建，生命周期和配置写死 | 构造器注入依赖或注入工厂 |
| Mock `final` 第三方类 | 业务代码直接依赖第三方 SDK | 包一层自己的接口（防腐层） |

`mockStatic` / `mockConstruction` 的合理用途是**给遗留代码加护栏**：先用它们写测试把现有行为锁住，然后重构成可注入的结构，最后删掉这些测试里的静态 / 构造 Mock。

### 4、final 类

Mockito 5 默认就能 Mock `final` 类和方法，Kotlin 的类默认都是 `final`，这一点对 Kotlin 项目尤其有用：

```java
class FinalClassTest {

    static final class SmsSdk {                 // 模拟第三方 SDK 里的 final 类
        String send(String phone, String text) {
            throw new IllegalStateException("真实发送");
        }
    }

    @Test
    void mockFinalClass() {
        SmsSdk sdk = mock();                    // 4.10+：类型从变量声明推断
        when(sdk.send("13800000000", "已支付")).thenReturn("msg-1");

        assertThat(sdk.send("13800000000", "已支付")).isEqualTo("msg-1");
    }
}
```

技术上可行，但上面「不要 Mock 不属于你的类型」的原则依然适用：业务代码应该依赖自己的 `SmsSender` 接口，SDK 只出现在接口实现里。

---

## 三、JDK 21+：显式挂载 Mockito agent

### 1、为什么会有警告

inline mock maker 需要一个 Java agent 来改写字节码。Mockito 默认在运行时把 Byte Buddy agent 动态附加到当前 JVM。JDK 21 的 [JEP 451](https://openjdk.org/jeps/451) 开始对「运行时动态加载 agent」打印警告，并计划在未来版本默认禁止。于是在 JDK 21+ 上跑测试时会看到两类输出：

- JVM 的警告：提示有 agent 被动态加载，未来版本将默认禁止
- Mockito 自己的提示：说明它正在自附加（self-attaching），未来 JDK 上将失效，建议按文档把 Mockito 配置成 agent

现在测试仍然能通过，但应趁早改成启动时用 `-javaagent` 挂载。启动参数加载的 agent 不受 JEP 451 影响。

### 2、Maven

```xml
<properties>
    <!-- 没有 JaCoCo 等插件设置 argLine 时，给一个空值，避免 @{argLine} 无法替换 -->
    <argLine></argLine>
</properties>

<build>
    <plugins>
        <plugin>
            <groupId>org.apache.maven.plugins</groupId>
            <artifactId>maven-dependency-plugin</artifactId>
            <executions>
                <execution>
                    <goals>
                        <goal>properties</goal>
                    </goals>
                </execution>
            </executions>
        </plugin>
        <plugin>
            <groupId>org.apache.maven.plugins</groupId>
            <artifactId>maven-surefire-plugin</artifactId>
            <configuration>
                <argLine>@{argLine} -javaagent:${org.mockito:mockito-core:jar}</argLine>
            </configuration>
        </plugin>
    </plugins>
</build>
```

- `maven-dependency-plugin` 的 `properties` 目标会为每个依赖生成一个指向本地 jar 的属性，`${org.mockito:mockito-core:jar}` 就是 Mockito jar 的路径
- `@{argLine}` 是 Surefire 的延迟替换语法，用来保留 JaCoCo 等插件追加的参数。如果项目里没有任何插件设置 `argLine`，`@{argLine}` 会原样传给 JVM 导致启动失败，所以要像上面那样声明一个空的 `argLine` 属性
- 集成测试由 Failsafe 运行时，在 `maven-failsafe-plugin` 里做同样的配置
- Spring Boot 父 POM 已经管理了这两个插件的版本，不用写 `<version>`

### 3、Gradle（Kotlin DSL）

```kotlin
val mockitoAgent = configurations.create("mockitoAgent")

dependencies {
    testImplementation("org.mockito:mockito-core")
    mockitoAgent("org.mockito:mockito-core") { isTransitive = false }
}

tasks.test {
    jvmArgumentProviders.add(CommandLineArgumentProvider {
        listOf("-javaagent:${mockitoAgent.asPath}")
    })
}
```

不写版本号依赖 `io.spring.dependency-management` 插件为所有配置提供版本；如果用 Gradle 平台（`platform(...)`）管理版本，需要给 `mockitoAgent` 配置也加上同一个平台，或者写明版本，保证 agent 和测试类路径上的 Mockito 是同一个版本。

---

## 四、Spring 中的 Mock

Spring 上下文里替换 Bean 用 Spring Framework 的 `@MockitoBean` / `@MockitoSpyBean`（`org.springframework.test.context.bean.override.mockito` 包）。Spring Boot 的 `@MockBean` / `@SpyBean` 在 Boot 3.4 废弃、**Boot 4.0 已删除**，升级时改注解和 import 即可。

使用原则只有一条：**能不用就不用**。本篇和 [测试替身与 Mockito 基础](./3_mockito) 里的测试都没有启动 Spring，直接 `new` 被测对象并传入 `@Mock`，毫秒级完成。只有在切片测试（`@WebMvcTest` 里 Mock Controller 依赖的 Service）或必须启动上下文的集成测试里才用 `@MockitoBean`，而且它会参与上下文缓存键，Mock 组合不统一会让测试套件反复启动上下文。具体用法、共享 Mock 的组合注解、缓存问题都在 [Spring Boot 测试](/spring-boot/10_testing) 第三、四、八节，这里不重复。

Spring 上下文里的 `@MockitoBean`、切片测试和上下文缓存见 [Spring Boot 测试](/spring-boot/10_testing)，真实数据库与中间件的集成测试见 [集成测试](./6_integration_test) 和 [Testcontainers](./7_testcontainers)。

---

## 小结

- 值对象、自己的简单协作者不 Mock；仓储优先用 Fake；第三方类型包一层自己的接口再 Mock
- 一个测试里桩太多、Mock 返回 Mock、重构不改行为测试却大面积变红，都是过度 Mock 的信号
- `mockStatic` / `mockConstruction` 必须放在 try-with-resources 里，只对当前线程生效；它们是给遗留代码加护栏的工具，最终目标是重构成可注入
- Mockito 5 默认能 Mock `final` 类；JDK 21+ 上用 `-javaagent` 显式挂载，避免依赖即将被禁止的动态附加
- Spring 上下文里的替身用 `@MockitoBean` / `@MockitoSpyBean`，能不用就不用，细节见 Spring Boot 测试
- 调用外部 HTTP 的适配器怎么测见 [WireMock](./8_wiremock)

## 参考资料

- Mockito 类文档（inline mock maker、静态与构造 Mock、Java 21+ agent 配置）：[Mockito Javadoc](https://javadoc.io/doc/org.mockito/mockito-core/latest/org/mockito/Mockito.html)
- 动态加载 agent 的限制：[JEP 451: Prepare to Disallow the Dynamic Loading of Agents](https://openjdk.org/jeps/451)
- 测试替身分类：[Martin Fowler - Mocks Aren't Stubs](https://martinfowler.com/articles/mocksArentStubs.html)
- Spring Framework Bean 覆盖（`@MockitoBean`）：[Bean Overriding in Tests](https://docs.spring.io/spring-framework/reference/testing/testcontext-framework/bean-overriding.html)

> 下一篇：[TDD 测试驱动开发](./5_tdd) —— 红-绿-重构循环、订单计价完整演练、伦敦派与芝加哥派、遗留代码、适用边界、与 AI 编码助手配合
