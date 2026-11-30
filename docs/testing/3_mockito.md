---
description: 五种测试替身、Mockito 5 上手、打桩与 BDDMockito、参数匹配与捕获、验证交互、严格桩、Spy
---

# 测试替身与 Mockito 基础

> 前置阅读：[JUnit 6 与参数化测试](./1_junit)

测试替身用来顶替被测代码的外部依赖，Mockito 是 Java 里最常用的替身框架。本篇讲五种测试替身、Mockito 打桩与参数匹配、验证交互、严格桩与 Spy，基线为 Mockito 5。

---

## 一、测试替身：Mock 只是其中一种

版本基线：JDK 21、Spring Boot 4.x、Mockito 5.x（Boot 4.0 管理的是 5.20，Maven Central 上最新为 5.24）。

### 1、五种替身

「测试替身」（Test Double）是 Gerard Meszaros 在《xUnit Test Patterns》里提出的统称：测试时用来顶替真实依赖的对象。日常说的「Mock 一下」其实混用了好几种：

| 替身 | 行为 | 测试里怎么用 | 订单服务里的例子 |
|------|------|--------------|------------------|
| Dummy | 什么都不做，只为凑参数 | 传进去但永远不会被调用 | 校验失败分支里用不到的 `OrderEventPublisher` |
| Stub | 对调用返回预设值 | 给被测对象喂输入，断言**返回值和状态** | 让 `PaymentClient` 固定返回「支付成功」 |
| Spy | 包住真实对象，记录调用，可局部改写 | 大部分走真实逻辑，个别方法打桩 | 包一层真实的价格计算器，只改其中一个折扣方法 |
| Mock | 预设期望并**验证交互** | 断言「某个调用发生了、参数是什么」 | 验证支付成功后发布了 `OrderPaidEvent` |
| Fake | 有真实逻辑的轻量实现 | 当作真实依赖使用，不关心调用细节 | 用 `HashMap` 实现的 `InMemoryOrderRepository` |

Mockito 的 `mock()` 生成的对象既能当 Stub（`when...thenReturn`）也能当 Mock（`verify`），所以两者常被混为一谈。区分它们的意义在于**断言方式不同**：

- **状态验证**：调用被测方法后检查返回值或对象状态。对查询类依赖（读仓储、查价格、查库存）只需要 Stub，不应该 `verify`
- **行为验证**：检查被测对象对外发出了什么调用。只用在「调用本身就是业务结果」的地方：扣款、发消息、发通知、写审计日志

一条实用规则：**查询打桩，命令验证**。对查询方法 `verify` 只会把测试和实现细节绑死，换一种等价写法测试就红。

### 2、贯穿全文的被测代码

下单服务：先落库拿到订单号，调支付网关扣款，成功则发布事件，最后再保存一次状态。四个依赖分别是仓储、支付客户端、事件发布器和时钟。

```java
public record OrderItem(String skuId, int quantity, BigDecimal unitPrice) {

    public BigDecimal subtotal() {
        return unitPrice.multiply(BigDecimal.valueOf(quantity));
    }
}

public record CreateOrderCommand(String userId, List<OrderItem> items) {}
public record PaymentResult(String paymentId, boolean success) {}
public record OrderPaidEvent(long orderId, BigDecimal amount) {}
public enum OrderStatus { CREATED, PAID, PAYMENT_FAILED }

public interface OrderRepository {
    Order save(Order order);
    Optional<Order> findById(long id);
}

public interface PaymentClient {
    PaymentResult charge(long orderId, BigDecimal amount);
}

public interface OrderEventPublisher {
    void publish(OrderPaidEvent event);
}
```

```java
public class Order {

    private Long id;
    private final String userId;
    private final List<OrderItem> items;
    private final Instant createdAt;
    private OrderStatus status = OrderStatus.CREATED;
    private String paymentId;

    public Order(String userId, List<OrderItem> items, Instant createdAt) {
        this.userId = userId;
        this.items = List.copyOf(items);
        this.createdAt = createdAt;
    }

    public void assignId(long id) {          // 由仓储在首次保存时分配
        if (this.id == null) {
            this.id = id;
        }
    }

    public BigDecimal total() {
        return items.stream().map(OrderItem::subtotal).reduce(BigDecimal.ZERO, BigDecimal::add);
    }

    public void markPaid(String paymentId) {
        this.status = OrderStatus.PAID;
        this.paymentId = paymentId;
    }

    public void markPaymentFailed() {
        this.status = OrderStatus.PAYMENT_FAILED;
    }

    public Long getId() { return id; }
    public String getUserId() { return userId; }
    public List<OrderItem> getItems() { return items; }
    public Instant getCreatedAt() { return createdAt; }
    public OrderStatus getStatus() { return status; }
    public String getPaymentId() { return paymentId; }
}
```

```java
public class OrderService {

    private final OrderRepository repository;
    private final PaymentClient paymentClient;
    private final OrderEventPublisher publisher;
    private final Clock clock;

    public OrderService(OrderRepository repository, PaymentClient paymentClient,
                        OrderEventPublisher publisher, Clock clock) {
        this.repository = repository;
        this.paymentClient = paymentClient;
        this.publisher = publisher;
        this.clock = clock;
    }

    public Order place(CreateOrderCommand command) {
        if (command.items().isEmpty()) {
            throw new IllegalArgumentException("订单至少包含一个商品");
        }
        Order order = repository.save(new Order(command.userId(), command.items(), Instant.now(clock)));

        PaymentResult result = paymentClient.charge(order.getId(), order.total());
        if (result.success()) {
            order.markPaid(result.paymentId());
            publisher.publish(new OrderPaidEvent(order.getId(), order.total()));
        } else {
            order.markPaymentFailed();
        }
        return repository.save(order);
    }
}
```

全部依赖通过构造器注入，时间通过 `Clock` 注入——这是代码「好测」的前提。依赖藏在方法内部 `new` 或静态调用里时，就只能靠 [Mockito 进阶](./4_mockito_advanced#二、静态方法、构造器与-final-类) 里的重型手段。

---

## 二、Mockito 5 上手

### 1、依赖

Spring Boot 项目里 `spring-boot-starter-test` 已经带了 `mockito-core` 和 `mockito-junit-jupiter`，版本由 Boot 管理，不需要额外声明。非 Boot 项目单独引入：

```xml
<dependency>
    <groupId>org.mockito</groupId>
    <artifactId>mockito-junit-jupiter</artifactId>
    <version>5.24.0</version>
    <scope>test</scope>
</dependency>
```

`mockito-junit-jupiter` 会传递引入 `mockito-core`。Mockito 5 有两个和老版本不同的地方：

- **默认 mock maker 改为 inline**：基于字节码插桩（Byte Buddy + Java agent），可以直接 Mock `final` 类、`final` 方法、枚举和静态方法，不再需要单独引入 `mockito-inline`，老项目里的这个依赖可以删掉
- **最低 Java 11**：inline mock maker 依赖 agent，在 JDK 21+ 上要显式挂载，见 [Mockito 进阶](./4_mockito_advanced#三、jdk-21-显式挂载-mockito-agent)

确实需要老的「生成子类」方式时（例如某些不支持 agent 的运行环境），可以在 `src/test/resources/mockito-extensions/org.mockito.plugins.MockMaker` 文件里写一行 `mock-maker-subclass` 切回去，代价是不能再 Mock `final` 和静态方法。

### 2、第一个测试

```java
import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Captor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class OrderServiceTest {

    @Mock
    OrderRepository repository;

    @Mock
    PaymentClient paymentClient;

    @Mock
    OrderEventPublisher publisher;

    @Captor
    ArgumentCaptor<OrderPaidEvent> eventCaptor;

    private final Clock clock = Clock.fixed(Instant.parse("2026-10-01T08:00:00Z"), ZoneOffset.UTC);

    private OrderService service;

    @BeforeEach
    void setUp() {
        service = new OrderService(repository, paymentClient, publisher, clock);
    }

    @Test
    void paidOrderPublishesEvent() {
        saveAssignsId(1001L);
        when(paymentClient.charge(eq(1001L), any(BigDecimal.class)))
                .thenReturn(new PaymentResult("pay-1", true));

        Order order = service.place(command());

        assertThat(order.getStatus()).isEqualTo(OrderStatus.PAID);
        assertThat(order.getCreatedAt()).isEqualTo(Instant.parse("2026-10-01T08:00:00Z"));

        verify(publisher).publish(eventCaptor.capture());
        OrderPaidEvent event = eventCaptor.getValue();
        assertThat(event.orderId()).isEqualTo(1001L);
        assertThat(event.amount()).isEqualByComparingTo("59.80");
    }

    private void saveAssignsId(long id) {
        when(repository.save(any(Order.class))).thenAnswer(invocation -> {
            Order order = invocation.getArgument(0);
            order.assignId(id);
            return order;
        });
    }

    private static CreateOrderCommand command() {
        return new CreateOrderCommand("u1", List.of(new OrderItem("sku-1", 2, new BigDecimal("29.90"))));
    }
}
```

几个要点：

- `MockitoExtension` 负责初始化 `@Mock`、`@Spy`、`@Captor`、`@InjectMocks` 字段，每个测试方法拿到的都是全新的 Mock，并在测试结束时检查严格桩（第六节）
- 时钟用 `Clock.fixed` 的真实对象，不 Mock：`Clock` 是值语义的依赖，固定一个时间点比打桩更直接
- 被测对象在 `@BeforeEach` 里手动 `new`：构造器签名一变就编译报错，比 `@InjectMocks` 的静默失败更可靠
- 金额用 `isEqualByComparingTo`：`BigDecimal` 的 `equals` 会比较精度，`59.80` 与 `59.8` 不相等

### 3、@InjectMocks 的规则

`@InjectMocks` 让 Mockito 自动创建被测对象并注入 `@Mock` / `@Spy` 字段，按顺序尝试三种方式：

| 顺序 | 方式 | 规则 |
|------|------|------|
| 1 | 构造器注入 | 选参数最多的构造器，按类型匹配 Mock；**找不到匹配的参数时传 `null`** |
| 2 | Setter 注入 | 只在使用无参构造器时尝试，按类型、再按名称匹配 |
| 3 | 字段注入 | 同上，直接写字段 |

注入失败不会报错，只会留下 `null`，等到运行时才 NPE。所以它适合依赖少、全是接口的简单类：

```java
@ExtendWith(MockitoExtension.class)
class OrderQueryServiceTest {

    @Mock
    OrderRepository repository;

    @InjectMocks
    OrderQueryService queryService;   // 通过构造器把上面的 Mock 注入进去

    @Test
    void throwsWhenMissing() {
        when(repository.findById(404L)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> queryService.statusOf(404L))
                .isInstanceOf(OrderNotFoundException.class);
    }
}
```

`OrderService` 这种还依赖 `Clock` 的类就不适合：没有 `Clock` 类型的 Mock，构造器会收到 `null`。

---

## 三、打桩

### 1、常用写法

| 写法 | 作用 |
|------|------|
| `when(x.m()).thenReturn(v)` | 返回固定值；`thenReturn(a, b)` 或链式 `.thenReturn(a).thenReturn(b)` 依次返回，最后一个值重复 |
| `when(x.m()).thenThrow(e)` | 抛出异常，测异常分支 |
| `when(x.m()).thenAnswer(inv -> ...)` | 根据入参动态计算返回值 |
| `doReturn / doThrow / doAnswer / doNothing().when(x).m()` | 用于 `void` 方法、Spy，以及覆盖已有的桩 |
| 不打桩 | 返回「空值」：`null`、`0`、`false`、空集合、空 `Optional`、空 `Stream` |

异常分支与 `void` 方法：

```java
@Test
void gatewayTimeoutPropagates() {
    saveAssignsId(1001L);
    when(paymentClient.charge(anyLong(), any()))
            .thenThrow(new IllegalStateException("支付网关超时"));

    assertThatThrownBy(() -> service.place(command()))
            .isInstanceOf(IllegalStateException.class)
            .hasMessage("支付网关超时");
    verify(publisher, never()).publish(any());
}

@Test
void publishFailureAfterCharge() {
    saveAssignsId(1001L);
    when(paymentClient.charge(anyLong(), any())).thenReturn(new PaymentResult("pay-1", true));
    doThrow(new IllegalStateException("MQ 不可用")).when(publisher).publish(any());

    assertThatThrownBy(() -> service.place(command())).hasMessage("MQ 不可用");
}
```

第二个测试把一个真实问题暴露了出来：钱已经扣了，事件却没发出去，订单状态也没保存。Mock 让这种「中途失败」的场景很容易构造，至于怎么修（本地事务 + Outbox、补偿）是设计问题，见 [分布式事务](/distributed/5_transaction)。

### 2、BDDMockito

BDDMockito 只是换了一套和 given / when / then 结构对应的方法名，功能完全相同。Spring 官方示例和 [Spring Boot 测试](/spring-boot/10_testing) 一篇都用这种风格：

```java
import static org.mockito.BDDMockito.given;
import static org.mockito.BDDMockito.then;
import static org.mockito.BDDMockito.willAnswer;

@Test
void paidOrderPublishesEvent() {
    // given
    willAnswer(invocation -> {
        Order order = invocation.getArgument(0);
        order.assignId(1001L);
        return order;
    }).given(repository).save(any(Order.class));
    given(paymentClient.charge(anyLong(), any())).willReturn(new PaymentResult("pay-1", true));

    // when
    Order order = service.place(command());

    // then
    assertThat(order.getStatus()).isEqualTo(OrderStatus.PAID);
    then(publisher).should().publish(any(OrderPaidEvent.class));
}
```

| Mockito | BDDMockito |
|---------|------------|
| `when(x.m()).thenReturn(v)` | `given(x.m()).willReturn(v)` |
| `doThrow(e).when(x).m()` | `willThrow(e).given(x).m()` |
| `verify(x, times(2)).m()` | `then(x).should(times(2)).m()` |
| `verifyNoMoreInteractions(x)` | `then(x).shouldHaveNoMoreInteractions()` |

团队选一种统一即可，不要在同一个测试类里混用。

---

## 四、参数匹配与捕获

### 1、匹配器规则

- 一个调用里**要么全用匹配器，要么全用具体值**。`charge(1001L, any())` 会抛 `InvalidUseOfMatchersException`，要写成 `charge(eq(1001L), any())`
- `any()` 匹配任何值包括 `null`；`any(BigDecimal.class)` 不匹配 `null`，并且检查类型
- 基本类型用 `anyLong()`、`anyInt()`，`any()` 在基本类型参数上会因拆箱 `null` 而 NPE
- 匹配器只能在打桩和 `verify` 里用，不能存到变量里复用，也不能当作普通返回值

自定义条件用 `argThat`。金额要按数值比较，不能用 `eq(new BigDecimal("59.80"))`：

```java
verify(paymentClient).charge(eq(1001L), argThat(amount -> amount.compareTo(new BigDecimal("59.80")) == 0));
```

### 2、ArgumentCaptor 与 assertArg

被测方法内部 `new` 出来的对象（事件、实体、请求体）无法在测试里事先构造，就用 `ArgumentCaptor` 把实参捕获出来再断言，见第二节的 `eventCaptor`。几条用法：

- 用 `@Captor` 字段声明，泛型类型（如 `ArgumentCaptor<List<OrderItem>>`）不会有未检查转换警告
- 多次调用时用 `getAllValues()` 拿全部实参，`getValue()` 只返回最后一次
- 只在 `verify` 里捕获，**不要在打桩时用 `capture()`**：桩命中与否和断言混在一起，失败信息难以理解

Mockito 5.3 起还可以用 `assertArg` 在验证时直接对实参做断言，省掉 Captor 字段：

```java
verify(publisher).publish(assertArg(event -> {
    assertThat(event.orderId()).isEqualTo(1004L);
    assertThat(event.amount()).isEqualByComparingTo("59.80");
}));
```

只断言一次调用时 `assertArg` 更简洁；要比较多次调用的实参顺序时用 `ArgumentCaptor`。

---

## 五、验证交互

| 写法 | 含义 |
|------|------|
| `verify(x).m()` | 恰好调用 1 次，等价 `times(1)` |
| `verify(x, times(2)).m()` | 恰好 2 次 |
| `verify(x, never()).m()` | 从未调用 |
| `verify(x, atLeastOnce()).m()` / `atMost(n)` | 至少 / 至多 |
| `verifyNoInteractions(x, y)` | 这些 Mock 上没有发生任何调用 |
| `verifyNoMoreInteractions(x)` | 除已验证的调用外没有别的调用 |
| `inOrder(x, y).verify(...)` | 按顺序验证 |

```java
@Test
void failedPaymentDoesNotPublish() {
    saveAssignsId(1002L);
    when(paymentClient.charge(anyLong(), any())).thenReturn(new PaymentResult(null, false));

    Order order = service.place(command());

    assertThat(order.getStatus()).isEqualTo(OrderStatus.PAYMENT_FAILED);
    verify(publisher, never()).publish(any());
    verify(repository, times(2)).save(any(Order.class));
}

@Test
void emptyItemsRejectedBeforeAnyCall() {
    assertThatThrownBy(() -> service.place(new CreateOrderCommand("u1", List.of())))
            .isInstanceOf(IllegalArgumentException.class);

    verifyNoInteractions(repository, paymentClient, publisher);
}

@Test
void chargeHappensAfterFirstSaveAndBeforeEvent() {
    saveAssignsId(1003L);
    when(paymentClient.charge(anyLong(), any())).thenReturn(new PaymentResult("pay-3", true));

    service.place(command());

    InOrder inOrder = inOrder(repository, paymentClient, publisher);
    inOrder.verify(repository).save(any(Order.class));
    inOrder.verify(paymentClient).charge(eq(1003L), any());
    inOrder.verify(publisher).publish(any());
    inOrder.verify(repository).save(any(Order.class));
}
```

验证要克制：

- `never()` 和 `verifyNoInteractions` 适合守住「失败时不能产生副作用」这类业务规则，价值很高
- `inOrder` 只在顺序本身有业务含义时用（先落库拿到订单号才能扣款）
- `verifyNoMoreInteractions` 不要在每个测试末尾例行调用，它会让任何新增的无害调用都打破测试，Mockito 官方文档也明确不推荐这样用
- `verify(repository, times(2)).save(...)` 这类断言已经接近实现细节；能用 Fake 仓储查最终状态时，优先查状态（见 [Mockito 进阶](./4_mockito_advanced#一、fake-与「什么时候不要-mock」)）

---

## 六、严格桩

`MockitoExtension` 默认使用 `Strictness.STRICT_STUBS`，会把两类问题直接变成测试失败：

| 异常 | 触发条件 | 通常说明 |
|------|----------|----------|
| `UnnecessaryStubbingException` | 打了桩但整个测试都没用上 | 桩是从别的测试复制过来的死代码，或者被测代码已经不走这条路 |
| `PotentialStubbingProblem` | 打桩的参数和实际调用的参数对不上 | 被测代码传错了参数，或测试数据写错，例如桩写 `findById(1001L)` 而实际调用 `findById(1002L)` |

没有严格桩时，参数不匹配的调用会静默返回 `null` / 空值，测试要么莫名 NPE，要么带着错误的前提通过。严格桩让失败信息直接指向桩和调用的位置。

确实需要宽松的地方显式声明，范围越小越好：

```java
@BeforeEach
void setUp() {
    service = new OrderService(repository, paymentClient, publisher, Clock.systemUTC());
    // 公共桩：校验失败的测试不会调用 save，标记为 lenient 避免误报
    lenient().when(repository.save(any(Order.class))).thenAnswer(invocation -> {
        Order order = invocation.getArgument(0);
        order.assignId(1001L);
        return order;
    });
}
```

| 范围 | 写法 |
|------|------|
| 单个桩 | `lenient().when(...)` |
| 单个 Mock | `@Mock(strictness = Mock.Strictness.LENIENT)` |
| 整个测试类 | `@MockitoSettings(strictness = Strictness.LENIENT)` |

把整个类降级为 `LENIENT` 等于关掉了这道检查，一般只在迁移老测试时临时使用。

---

## 七、Spy：部分 Mock

`spy(realObject)` 包住一个真实对象：没打桩的方法走真实逻辑，打了桩的方法返回预设值，同时记录所有调用。

最常见的坑是对 Spy 用 `when(...)`：`when(spy.m())` 会**先真实执行一次** `spy.m()`，真实方法有副作用或会抛异常时就出问题。对 Spy 打桩一律用 `doReturn`：

```java
@Test
void whenOnSpyCallsRealMethod() {
    List<String> skus = spy(new ArrayList<>());

    // when(...) 会先真实调用一次 skus.get(0)，空列表直接抛异常
    assertThatThrownBy(() -> when(skus.get(0)).thenReturn("sku-1"))
            .isInstanceOf(IndexOutOfBoundsException.class);
}

@Test
void doReturnDoesNotCallRealMethod() {
    List<String> skus = spy(new ArrayList<>());

    doReturn("sku-1").when(skus).get(0);   // 不触发真实调用
    skus.add("sku-2");                    // 其余方法仍走真实实现

    assertThat(skus.get(0)).isEqualTo("sku-1");
    assertThat(skus).hasSize(1);
    verify(skus).add("sku-2");
}
```

其他注意点：

- `spy()` 会**复制**传入对象的字段生成新实例，之后对原对象的修改不会反映到 Spy 上，测试里只使用 Spy 引用
- 想对被测类本身打 Spy（让它调用自己的另一个方法时返回假值），说明这个类职责过多，应该把那部分逻辑拆成独立的协作者
- Spy 适合包装难以构造的遗留对象，或者验证「真实逻辑跑完后调用了什么」；新代码很少需要它

---

## 小结

- 测试替身分 Dummy / Stub / Spy / Mock / Fake；查询依赖打桩、断言状态，命令依赖才 `verify`
- Mockito 5 默认 inline mock maker，能 Mock `final` 类和静态方法，`mockito-inline` 依赖可以删除
- `MockitoExtension` + `@Mock` + 手动构造被测对象是最稳的组合；`@InjectMocks` 注入失败会静默留下 `null`
- 匹配器全有或全无；被测代码内部创建的对象用 `ArgumentCaptor` 或 `assertArg` 断言；金额用 `compareTo` 语义比较
- 严格桩（默认开启）会把多余的桩和参数不匹配变成失败，需要宽松时用最小范围的 `lenient()`
- Spy 打桩用 `doReturn`；对被测类自身打 Spy 说明该拆类了；Fake、静态与构造 Mock、JDK 21+ 挂载 agent 见 [Mockito 进阶](./4_mockito_advanced)

## 参考资料

- Mockito 类文档（各特性的权威说明）：[Mockito Javadoc](https://javadoc.io/doc/org.mockito/mockito-core/latest/org/mockito/Mockito.html)
- Mockito 5 发布说明（默认 inline mock maker、最低 Java 11）：[Mockito v5.0.0 Release](https://github.com/mockito/mockito/releases/tag/v5.0.0)
- 严格桩：[Strictness Javadoc](https://javadoc.io/doc/org.mockito/mockito-core/latest/org/mockito/quality/Strictness.html)
- JUnit Jupiter 扩展：[MockitoExtension Javadoc](https://javadoc.io/doc/org.mockito/mockito-junit-jupiter/latest/org/mockito/junit/jupiter/MockitoExtension.html)
- 测试替身分类：[Martin Fowler - Mocks Aren't Stubs](https://martinfowler.com/articles/mocksArentStubs.html)

> 下一篇：[Mockito 进阶](./4_mockito_advanced) —— Fake 与不该 Mock 的场景、静态与构造 Mock、JDK 21+ 挂载 agent、@MockitoBean
