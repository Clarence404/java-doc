---
description: AssertJ 金额与异常断言、软断言与递归比较、Clock 与随机数注入、固定时钟扩展、测试数据构建器
---

# AssertJ、测试数据与时间控制

> 前置阅读：[JUnit 6 与参数化测试](./1_junit)

AssertJ 让断言更易读、失败信息更具体，可控的时间与测试数据让用例可重复、只写关心的字段。本篇讲 AssertJ 流式断言、时间与随机数的注入、固定时钟扩展、测试数据构建器，基线为 JUnit 6。

---

## 一、AssertJ 流式断言

示例沿用 [JUnit 6 与参数化测试](./1_junit#一、单元测试的边界与被测代码) 中的订单计价服务 `PriceCalculator` 和测试类 `PriceCalculatorTest`（字段 `calculator`、固定时刻 `NOW`），`aCoupon()`、`singleLine()` 来自第三节的测试数据构建器。

JUnit 自带的 `assertEquals` 够用，但 AssertJ 的链式写法可读性更好、失败信息更具体，IDE 输入 `.` 就能补全可用的断言。统一从 `org.assertj.core.api.Assertions` 静态导入。

### 1、BigDecimal 比较：注意精度

```java
// 失败：BigDecimal.equals 比较精度，20 与 20.00 不相等
assertThat(quote.couponDiscount()).isEqualTo(new BigDecimal("20"));

// 通过：按数值比较
assertThat(quote.couponDiscount()).isEqualByComparingTo("20");
```

金额断言一律用 `isEqualByComparingTo`。record 的 `equals` 同样逐字段调用 `BigDecimal.equals`，整体比较时要换比较器（见下文递归比较）。

### 2、异常断言

```java
@Test
@DisplayName("到期时刻起券失效")
void rejectsCouponAtExpiry() {
    Coupon coupon = aCoupon().code("EXPIRING").expiresAt(NOW).build();

    assertThatThrownBy(() -> calculator.quote(singleLine("150.00", 1), MemberLevel.NORMAL, coupon))
            .isInstanceOf(CouponExpiredException.class)
            .hasMessage("coupon expired: EXPIRING");
}

@Test
void rejectsEmptyOrder() {
    assertThatIllegalArgumentException()
            .isThrownBy(() -> calculator.quote(List.of(), MemberLevel.NORMAL))
            .withMessageContaining("at least one line");
}

@Test
void rejectsNonPositiveQuantity() {
    // 先捕获再断言，适合 given-when-then 结构
    Throwable thrown = catchThrowable(() -> singleLine("10.00", 0));

    assertThat(thrown)
            .isInstanceOf(IllegalArgumentException.class)
            .hasMessage("quantity must be positive: 0");
}
```

三种写法等价，按可读性选择。不要用 `try { ...; fail(); } catch (...) {}` 的老写法，也不要只断言异常类型而不看消息：同一类型的异常可能来自完全不同的分支。

### 3、软断言：一次看到所有失败

一个测试要核对一个对象的多个字段时，普通断言在第一个失败处就停了；软断言收集全部失败一起报告：

```java
@Test
@DisplayName("折扣与满减叠加后跌破包邮线，要补运费")
void couponMayCancelFreeShipping() {
    // given：金卡会员，120 元商品，满 100 减 20 的券
    List<OrderLine> lines = singleLine("120.00", 1);
    Coupon coupon = aCoupon().build();

    // when
    PriceQuote quote = calculator.quote(lines, MemberLevel.GOLD, coupon);

    // then：120 -> 9 折 108 -> 减 20 得 88 -> 不满 99，加 10 元运费
    SoftAssertions.assertSoftly(softly -> {
        softly.assertThat(quote.itemsTotal()).isEqualByComparingTo("120.00");
        softly.assertThat(quote.memberDiscount()).isEqualByComparingTo("12.00");
        softly.assertThat(quote.couponDiscount()).isEqualByComparingTo("20.00");
        softly.assertThat(quote.shippingFee()).isEqualByComparingTo("10.00");
        softly.assertThat(quote.payable()).isEqualByComparingTo("98.00");
    });
}
```

这个用例还说明了一个容易漏掉的业务边界：优惠叠加后金额跌破包邮线，运费会重新出现。

### 4、递归比较与集合断言

```java
@Test
void comparesWholeQuoteIgnoringBigDecimalScale() {
    PriceQuote quote = calculator.quote(singleLine("39.90", 2), MemberLevel.NORMAL);

    assertThat(quote)
            .usingRecursiveComparison()
            .withComparatorForType(BigDecimal::compareTo, BigDecimal.class)
            .isEqualTo(new PriceQuote(
                    new BigDecimal("79.8"), BigDecimal.ZERO, BigDecimal.ZERO,
                    BigDecimal.TEN, new BigDecimal("89.8")));
}

@Test
void extractsFieldsFromLines() {
    List<OrderLine> lines = List.of(
            new OrderLine("SKU-1", new BigDecimal("39.90"), 2),
            new OrderLine("SKU-2", new BigDecimal("9.90"), 1));

    assertThat(lines)
            .hasSize(2)
            .extracting(OrderLine::sku, OrderLine::quantity)
            .containsExactly(tuple("SKU-1", 2), tuple("SKU-2", 1));

    assertThat(lines)
            .filteredOn(line -> line.quantity() > 1)
            .singleElement()
            .extracting(OrderLine::sku)
            .isEqualTo("SKU-1");
}
```

- `usingRecursiveComparison()` 逐字段比较，不依赖被测类的 `equals`；`ignoringFields("id", "createdAt")` 可以排除生成值
- `extracting` + `tuple` 一次比较集合里多个字段；`containsExactly` 要求顺序一致，`containsExactlyInAnyOrder` 不要求
- 文件、`Optional`、日期也有专门断言，如 `assertThat(path).content()`、`assertThat(optional).contains(x)`、`assertThat(instant).isBefore(...)`

---

## 二、时间与随机数

### 1、注入 Clock

依赖系统时间的代码（券过期、订单超时、按日期生成编号）是单元测试最常见的不确定性来源。做法是把「现在」变成依赖注入进来：

- 生产代码只通过注入的 `java.time.Clock` 获取时间：`clock.instant()`、`LocalDateTime.now(clock)`，不直接调用 `Instant.now()`、`System.currentTimeMillis()`
- 测试里用 `Clock.fixed(instant, zone)` 固定时刻，用 `Clock.offset(base, duration)` 构造相对时刻
- Spring 应用里把 `Clock` 声明成 Bean，业务类通过构造器注入：

```java
@Configuration
class ClockConfig {

    @Bean
    Clock clock() {
        return Clock.system(ZoneId.of("Asia/Shanghai"));
    }
}
```

有了固定时钟，就能精确测试边界：第一节的 `rejectsCouponAtExpiry` 把过期时刻设为「现在」，验证「到期时刻起失效」；再加一个「到期前一秒仍可使用」，两个用例夹住 `isBefore` 这条判断：

```java
@Test
@DisplayName("到期前一秒仍可使用")
void acceptsCouponOneSecondBeforeExpiry() {
    Coupon coupon = aCoupon().expiresAt(NOW.plusSeconds(1)).build();

    PriceQuote quote = calculator.quote(singleLine("150.00", 1), MemberLevel.NORMAL, coupon);

    assertThat(quote.couponDiscount()).isEqualByComparingTo("20");
}
```

同一个 `Clock` Bean 在 Spring 集成测试里也能替换：用 Framework 6.2+ 的 `@TestBean` 换成固定时钟，它按字段名查找同名的静态工厂方法：

```java
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;

import org.springframework.test.context.bean.override.convention.TestBean;

class OrderTimeoutIT extends AbstractIT {

    @TestBean
    Clock clock;

    static Clock clock() {
        return Clock.fixed(Instant.parse("2026-10-01T10:00:00Z"), ZoneOffset.UTC);
    }

    // 被测的 OrderTimeoutService 构造器注入 Clock；以固定时间为基准构造 createdAt，断言 29 分钟未超时、31 分钟超时
}
```

`@TestBean` 参与上下文缓存键，只在确实依赖时间的测试类里用；纯逻辑部分直接在单元测试里 `new` 业务类、传入 `Clock.fixed(...)` 更简单。集成测试基类 `AbstractIT` 见 [集成测试](./6_integration_test)。

### 2、注入随机数

订单号生成器同时依赖时间和随机数，两者都注入：

```java
package com.example.order.pricing;

import java.time.Clock;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.random.RandomGenerator;

/** 订单号：ORD + 下单时刻（yyyyMMddHHmmss，按 Clock 的时区） + 4 位随机数 */
public class OrderNoGenerator {

    private static final DateTimeFormatter FORMAT = DateTimeFormatter.ofPattern("yyyyMMddHHmmss");

    private final Clock clock;
    private final RandomGenerator random;

    public OrderNoGenerator(Clock clock, RandomGenerator random) {
        this.clock = clock;
        this.random = random;
    }

    public String next() {
        return "ORD" + LocalDateTime.now(clock).format(FORMAT)
                + String.format("%04d", random.nextInt(10_000));
    }
}
```

```java
package com.example.order.pricing;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.util.SplittableRandom;
import java.util.random.RandomGenerator;

import org.junit.jupiter.api.Test;

class OrderNoGeneratorTest {

    // UTC 00:30 = 北京时间 08:30，订单号按 Clock 的时区格式化
    final Clock clock = Clock.fixed(Instant.parse("2026-10-10T00:30:00Z"), ZoneId.of("Asia/Shanghai"));

    @Test
    void composesTimestampAndRandomSuffix() {
        RandomGenerator fixedRandom = new RandomGenerator() {
            @Override
            public long nextLong() {
                return 0L;
            }

            @Override
            public int nextInt(int bound) {
                return 42;
            }
        };

        String orderNo = new OrderNoGenerator(clock, fixedRandom).next();

        assertThat(orderNo).isEqualTo("ORD202610100830000042");
    }

    @Test
    void sameSeedProducesSameSequence() {
        OrderNoGenerator first = new OrderNoGenerator(clock, new SplittableRandom(7));
        OrderNoGenerator second = new OrderNoGenerator(clock, new SplittableRandom(7));

        assertThat(first.next()).isEqualTo(second.next())
                .matches("ORD20261010083000\\d{4}");
    }
}
```

- `java.util.random.RandomGenerator`（Java 17）是所有随机数实现的公共接口，生产代码注入它，测试里换成返回固定值的实现，或固定种子的 `SplittableRandom`
- 第一个测试同时验证了时区：固定时刻是 UTC 00:30，按 `Asia/Shanghai` 格式化成 08:30。依赖 JVM 默认时区的代码在本地和 CI（通常是 UTC）上会得到不同结果

### 3、用扩展把固定时钟变成注解

多个测试类都要固定时钟时，可以写一个 JUnit 扩展，把时刻声明在注解上。JUnit Jupiter 的扩展点主要有这几类：

| 扩展点 | 用途 | 典型实现 |
|--------|------|----------|
| `BeforeEachCallback` / `AfterEachCallback` 等 | 在生命周期前后插入逻辑 | 清理数据、记录耗时 |
| `ParameterResolver` | 给测试方法、构造器注入参数 | `@TempDir`、`MockitoExtension` 注入 `@Mock` 参数 |
| `TestExecutionExceptionHandler` | 处理测试抛出的异常 | 失败时打印诊断信息 |
| `ExecutionCondition` | 决定是否执行 | `@EnabledOnOs`、`@EnabledIfEnvironmentVariable` |
| `TestInstancePostProcessor` | 测试实例创建后处理 | `SpringExtension` 给测试类注入 Bean |

固定时钟用 `ParameterResolver` 实现：

```java
package com.example.order.pricing;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

import org.junit.jupiter.api.extension.ExtendWith;

/** 给测试方法注入一个固定时刻的 Clock 参数 */
@Target({ElementType.TYPE, ElementType.METHOD})
@Retention(RetentionPolicy.RUNTIME)
@ExtendWith(FixedClockExtension.class)
public @interface FixedClock {

    /** ISO-8601 时刻，如 2026-10-10T00:00:00Z */
    String value();

    String zone() default "Asia/Shanghai";
}
```

```java
package com.example.order.pricing;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;

import org.junit.jupiter.api.extension.ExtensionContext;
import org.junit.jupiter.api.extension.ParameterContext;
import org.junit.jupiter.api.extension.ParameterResolutionException;
import org.junit.jupiter.api.extension.ParameterResolver;
import org.junit.platform.commons.support.AnnotationSupport;

public class FixedClockExtension implements ParameterResolver {

    @Override
    public boolean supportsParameter(ParameterContext parameterContext, ExtensionContext extensionContext) {
        return parameterContext.getParameter().getType() == Clock.class;
    }

    @Override
    public Object resolveParameter(ParameterContext parameterContext, ExtensionContext extensionContext) {
        // 方法上的注解优先，其次是类上的
        FixedClock config = extensionContext.getTestMethod()
                .flatMap(m -> AnnotationSupport.findAnnotation(m, FixedClock.class))
                .or(() -> AnnotationSupport.findAnnotation(extensionContext.getRequiredTestClass(), FixedClock.class))
                .orElseThrow(() -> new ParameterResolutionException("missing @FixedClock"));
        return Clock.fixed(Instant.parse(config.value()), ZoneId.of(config.zone()));
    }
}
```

`@FixedClock` 上标注了 `@ExtendWith`，所以它是一个组合注解：用到它的地方自动注册扩展，测试里直接声明 `Clock` 参数：

```java
class CouponExpiryTest {

    final Coupon coupon = aCoupon().expiresAt(Instant.parse("2026-12-31T16:00:00Z")).build();

    @Test
    @FixedClock("2026-12-31T15:59:59Z")
    void usableBeforeExpiry(Clock clock) {
        PriceQuote quote = new PriceCalculator(clock).quote(singleLine("150.00", 1), MemberLevel.NORMAL, coupon);

        assertThat(quote.couponDiscount()).isEqualByComparingTo("20");
    }

    @Test
    @FixedClock("2026-12-31T16:00:00Z")
    void expiredAtDeadline(Clock clock) {
        PriceCalculator calculator = new PriceCalculator(clock);

        assertThatExceptionOfType(CouponExpiredException.class)
                .isThrownBy(() -> calculator.quote(singleLine("150.00", 1), MemberLevel.NORMAL, coupon));
    }
}
```

---

## 三、测试数据构建器

### 1、问题：准备数据的代码比断言还长

直接 `new Coupon("FULL100-20", new BigDecimal("100.00"), new BigDecimal("20.00"), Instant.parse(...))` 有两个问题：每个测试都要写全所有字段，读者分不清哪个字段才是这个测试关心的；构造器一加字段，所有测试都要改。

### 2、Builder：默认值有效，测试只改关心的字段

```java
package com.example.order.pricing;

import java.math.BigDecimal;
import java.time.Instant;

/** 测试数据构建器：默认值是一张「有效、满 100 减 20」的券，测试只改自己关心的字段 */
public final class CouponBuilder {

    private String code = "FULL100-20";
    private BigDecimal threshold = new BigDecimal("100.00");
    private BigDecimal amount = new BigDecimal("20.00");
    private Instant expiresAt = Instant.parse("2026-12-31T16:00:00Z");

    private CouponBuilder() {
    }

    public static CouponBuilder aCoupon() {
        return new CouponBuilder();
    }

    public CouponBuilder code(String code) {
        this.code = code;
        return this;
    }

    public CouponBuilder threshold(String threshold) {
        this.threshold = new BigDecimal(threshold);
        return this;
    }

    public CouponBuilder amount(String amount) {
        this.amount = new BigDecimal(amount);
        return this;
    }

    public CouponBuilder expiresAt(Instant expiresAt) {
        this.expiresAt = expiresAt;
        return this;
    }

    public Coupon build() {
        return new Coupon(code, threshold, amount, expiresAt);
    }
}
```

```java
package com.example.order.pricing;

import java.math.BigDecimal;
import java.util.List;

public final class TestOrders {

    private TestOrders() {
    }

    /** 单行订单：sku 与测试无关，固定即可 */
    public static List<OrderLine> singleLine(String unitPrice, int quantity) {
        return List.of(new OrderLine("SKU-1", new BigDecimal(unitPrice), quantity));
    }
}
```

于是 `aCoupon().threshold("0").amount("50").build()` 一眼就能看出：这个测试只关心门槛和面额。几条约定：

- **默认值必须构成合法对象**，并且尽量「无聊」：不触发任何特殊分支，特殊情况由测试显式设置
- **金额参数用字符串**，避免 `new BigDecimal(0.1)` 这类浮点误差，也让测试更短
- Builder 放在 `src/test/java`，与被测类同包；多个模块共用时可以打成 `test-jar` 或独立的测试夹具模块
- 与之相对的 **Object Mother**（`TestCoupons.expired()`、`TestCoupons.full100minus20()`）适合少数固定场景，场景一多就会膨胀，两者可以结合：Mother 返回预设好的 Builder

建造者模式本身见 [建造者模式](/patterns/4_creational_builder)。

---

## 小结

- AssertJ：金额用 `isEqualByComparingTo`，异常用 `assertThatThrownBy`，多字段用软断言或递归比较
- 依赖系统时间和随机数的代码注入 `Clock`、`RandomGenerator`，测试里用固定时刻、固定返回值或固定种子；Spring 集成测试用 `@TestBean` 替换 `Clock` Bean
- 多个测试类都要固定时钟时，用 `ParameterResolver` 扩展加组合注解 `@FixedClock` 注入 `Clock` 参数
- 测试数据构建器让每个测试只出现它关心的字段：默认值合法且「无聊」，金额参数用字符串
- Mockito 的用法见 [测试替身与 Mockito 基础](./3_mockito)

## 参考资料

- AssertJ 核心断言：[AssertJ Core](https://assertj.github.io/doc/#assertj-core)
- JUnit 6 用户指南（扩展模型）：[JUnit User Guide](https://docs.junit.org/current/user-guide/)
- java.time.Clock：[Clock (Java SE 21)](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/time/Clock.html)
- RandomGenerator：[RandomGenerator (Java SE 21)](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/random/RandomGenerator.html)

> 下一篇：[测试替身与 Mockito 基础](./3_mockito) —— 五种测试替身、Mockito 5 上手、打桩与 BDDMockito、参数匹配与捕获、验证交互、严格桩、Spy
