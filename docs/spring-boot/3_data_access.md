---
description: 持久化选型、数据源与 JdbcClient、事务装配、多数据源与 dynamic-datasource、分页对比
---

# 数据访问

> 前置阅读：[事务管理](/spring/4_transaction)、[MySQL 基础](/database/1_mysql/0_basics)

Spring Boot 的数据访问可选 JdbcClient、JPA 或 MyBatis-Plus。本篇讲场景选型、数据源与 JdbcClient、事务装配、多数据源与分页，基线为 Spring Boot 4。

---

## 一、持久化方案选型

| 方案 | 风格 | 适用场景 |
|------|------|---------|
| `JdbcClient`（Framework 6.1+） | 手写 SQL，Fluent API，结果映射到 record | 报表、统计、少量表的轻量服务，或在 ORM 项目中补充复杂查询 |
| Spring Data JDBC | 聚合根映射，无懒加载、无持久化上下文 | 领域模型清晰、想要 Repository 但不想要 JPA 复杂性 |
| Spring Data JPA（Hibernate 7） | 对象映射，派生查询，自动生成 SQL | 标准 CRUD、领域模型较复杂、团队熟悉 JPA |
| MyBatis | 手写 SQL（XML / 注解），完全可控 | 复杂 SQL、性能敏感、DBA 参与 SQL 审核 |
| MyBatis-Plus | MyBatis 增强，内置单表 CRUD 与条件构造器 | 国内项目主流，单表操作多、复杂查询仍写 XML |

一个项目里可以组合使用，例如 JPA 负责写模型、`JdbcClient` 负责报表查询，它们共用同一个数据源和事务管理器。ORM 框架本身的原理与对比见 [ORM 框架](/database/4_practice/3_orm_framework)。

JPA 与 MyBatis-Plus 的接入分别见 [Spring Data JPA](./3_data_jpa)、[MyBatis-Plus](./3_data_mybatis_plus)。

---

## 二、数据源与 JdbcClient

### 1、数据源与连接池

```yaml
spring:
  datasource:
    url: jdbc:mysql://localhost:3306/shop?rewriteBatchedStatements=true
    username: shop_app
    password: ${DB_PASSWORD}          # 密钥不写进配置文件
    hikari:
      maximum-pool-size: 20
      minimum-idle: 20                # 与最大值相同，固定大小的池更稳定
      connection-timeout: 3s          # 等待连接的最长时间
      max-lifetime: 30m               # 小于数据库 wait_timeout
```

Boot 默认使用 HikariCP，引入 `spring-boot-starter-jdbc`（JPA / MyBatis 的 starter 已间接包含）即自动配置 `DataSource`、`JdbcTemplate`、`JdbcClient` 与事务管理器。连接池大小的估算与参数含义见 [数据库连接池](/database/4_practice/2_connection_pool)。

### 2、JdbcClient

```java
public record OrderSummary(Long id, String orderNo, BigDecimal totalAmount) {}

@Repository
@RequiredArgsConstructor
public class OrderQueryDao {

    private final JdbcClient jdbcClient;

    public Optional<OrderSummary> findSummary(long id) {
        return jdbcClient.sql("SELECT id, order_no, total_amount FROM orders WHERE id = :id")
            .param("id", id)
            .query(OrderSummary.class)          // 列名下划线自动映射到 record 组件
            .optional();
    }

    public int cancelExpired(LocalDateTime deadline) {
        return jdbcClient.sql("UPDATE orders SET status = 'CANCELLED' WHERE status = 'PENDING' AND created_at < :deadline")
            .param("deadline", deadline)
            .update();
    }
}
```

---

## 三、事务装配

事务的传播行为、隔离级别与失效场景在 [事务管理](/spring/4_transaction) 详细展开，这里只讲 Boot 做了什么：

- **不需要 `@EnableTransactionManagement`**，Boot 自动开启注解事务
- **事务管理器按依赖自动选择**：只有 JDBC / MyBatis 时是 `JdbcTransactionManager`；引入 JPA 后是 `JpaTransactionManager`，它同样管理同一数据源上的 JDBC / MyBatis 操作，两者可以混用在一个事务里
- 全局默认超时：`spring.transaction.default-timeout=30s`；`spring.transaction.rollback-on-commit-failure=true` 让提交失败时也执行回滚
- 自己声明多个 `DataSource` 时，Boot 只会为唯一或标了 `@Primary` 的那个数据源创建事务管理器；其他数据源要自己声明事务管理器，并用 `@Transactional("orderTransactionManager")` 指定

```java
@Service
@RequiredArgsConstructor
public class OrderAppService {

    private final OrderMapper orderMapper;
    private final InventoryMapper inventoryMapper;

    @Transactional(rollbackFor = Exception.class)   // 默认只回滚 RuntimeException 和 Error
    public Long createOrder(Order order, List<OrderItem> items) {
        orderMapper.insert(order);
        for (OrderItem item : items) {
            int rows = inventoryMapper.deduct(item.getSkuId(), item.getQuantity());
            if (rows == 0) {
                throw new BusinessException("库存不足: " + item.getSkuId());  // 运行时异常，触发回滚
            }
        }
        return order.getId();
    }
}
```

最常见的失效原因是同类方法自调用（不经过代理），机制见 [AOP](/spring/2_aop)。

---

## 四、多数据源

只需按事务 `readOnly` 做一主一从路由时，手写 `AbstractRoutingDataSource` + `LazyConnectionDataSourceProxy` 就够了（第 1 小节）；多个库、多个分组时用 baomidou 的 dynamic-datasource（第 2 小节）。两种写法的事务陷阱是同一类，见第 3 小节。

### 1、手写路由：按事务只读切换

只需要读写分离、不需要分片时，可以用 Spring 的 `AbstractRoutingDataSource` 按事务是否只读路由。需要分片或多个副本负载均衡时，用 ShardingSphere 的读写分离规则，见 [分库分表与中间件](/database/4_practice/4_sharding)。

```yaml
app:
  datasource:
    primary:
      jdbc-url: jdbc:mysql://primary:3306/mydb?sslMode=REQUIRED
      username: app
      password: ${DB_PASSWORD}
      pool-name: primary-pool
      maximum-pool-size: 10
    replica:
      jdbc-url: jdbc:mysql://replica:3306/mydb?sslMode=REQUIRED
      username: app_ro
      password: ${DB_RO_PASSWORD}
      pool-name: replica-pool
      maximum-pool-size: 10
```

```java
public class ReadWriteRoutingDataSource extends AbstractRoutingDataSource {

    @Override
    protected Object determineCurrentLookupKey() {
        return TransactionSynchronizationManager.isCurrentTransactionReadOnly() ? "replica" : "primary";
    }
}
```

```java
@Configuration
public class DataSourceConfig {

    @Bean
    @ConfigurationProperties("app.datasource.primary")
    public HikariDataSource primaryDataSource() {
        return DataSourceBuilder.create().type(HikariDataSource.class).build();
    }

    @Bean
    @ConfigurationProperties("app.datasource.replica")
    public HikariDataSource replicaDataSource() {
        return DataSourceBuilder.create().type(HikariDataSource.class).build();
    }

    @Bean
    public ReadWriteRoutingDataSource routingDataSource(HikariDataSource primaryDataSource,
                                                        HikariDataSource replicaDataSource) {
        ReadWriteRoutingDataSource routing = new ReadWriteRoutingDataSource();
        routing.setTargetDataSources(Map.of("primary", primaryDataSource, "replica", replicaDataSource));
        routing.setDefaultTargetDataSource(primaryDataSource);
        return routing;
    }

    @Bean
    @Primary
    public DataSource dataSource(ReadWriteRoutingDataSource routingDataSource) {
        return new LazyConnectionDataSourceProxy(routingDataSource);
    }
}
```

三个容易踩的点：

- **属性名用 `jdbc-url`**：`DataSourceBuilder` 构建 `HikariDataSource` 后由 `@ConfigurationProperties` 直接绑定 Hikari 的属性，Hikari 的属性叫 `jdbcUrl`，写 `url` 会启动失败
- **必须包一层 `LazyConnectionDataSourceProxy`**：事务管理器在开启事务时就会获取连接，此时 `readOnly` 标志还没设置到线程上，路由总是落到主库；代理把真正取连接推迟到第一条 SQL 执行时
- **参数名注入**：两个 `HikariDataSource` Bean 按参数名匹配 Bean 名；自定义 `DataSource` 后 Boot 的自动配置会退出，事务管理器与 ORM 使用标了 `@Primary` 的代理

业务代码在只读方法上标注 `@Transactional(readOnly = true)` 即走副本。Spring Framework 6.1.2 起 `LazyConnectionDataSourceProxy` 自身也支持 `setReadOnlyDataSource(...)`，只有一主一从时可以省掉自定义的路由类。

需要按注解、租户等显式切换（而不是按 `readOnly`）时，路由键放在 `ThreadLocal` 里，`determineCurrentLookupKey()` 返回它，为 `null` 时落到默认数据源：

```java
public final class DataSourceContextHolder {
    private static final ThreadLocal<String> CONTEXT = new ThreadLocal<>();
    public static void set(String key) { CONTEXT.set(key); }
    public static String get() { return CONTEXT.get(); }
    public static void clear() { CONTEXT.remove(); }
}

DataSourceContextHolder.set("replica");
try {
    return userMapper.selectList(null);
} finally {
    DataSourceContextHolder.clear();   // 不清理会残留在线程池线程上，影响后续请求
}
```

- **切面顺序**：没有 `LazyConnectionDataSourceProxy` 时，设置路由键的切面必须比事务切面先执行（`@Order` 值更小），已进入事务后再切换不会生效
- 不想自己维护这套代码时用 baomidou 的 dynamic-datasource（`@DS` 注解），见下一小节

### 2、dynamic-datasource

```xml
<dependency>
    <groupId>com.baomidou</groupId>
    <!-- Boot 4；Boot 3.x 为 dynamic-datasource-spring-boot3-starter；不带后缀的 starter 只适用于 Boot 2 -->
    <artifactId>dynamic-datasource-spring-boot4-starter</artifactId>
    <version>4.5.0</version>
</dependency>
```

```yaml
spring:
  datasource:
    dynamic:
      primary: master
      strict: true                 # 找不到数据源时报错，而不是悄悄回落到 primary
      datasource:
        master:
          url: jdbc:mysql://master:3306/shop
          username: shop_app
          password: ${DB_PASSWORD}
        slave_1:                   # 下划线前的 slave 为分组名，@DS("slave") 在组内负载均衡
          url: jdbc:mysql://slave1:3306/shop
          username: shop_ro
          password: ${DB_RO_PASSWORD}
```

```java
@Service
@RequiredArgsConstructor
public class UserQueryService {

    private final UserMapper userMapper;

    @DS("slave")
    public List<User> listActive() {
        return userMapper.selectList(Wrappers.<User>lambdaQuery().eq(User::getStatus, 1));
    }
}
```

### 3、路由原理与事务陷阱

![dynamic-datasource 的路由过程](../assets/spring-boot/dynamic-datasource.svg)

- **外层已开启 `@Transactional` 时，内层 `@DS` 切换无效**：事务开始时连接已经从 primary 取出并绑定到当前线程，后续操作都复用这个连接。读写分离时，「在写事务里调一个 `@DS("slave")` 的查询」实际上查的是主库
- 一个方法里需要操作多个数据源时，`@DSTransactional` 提供本地多数据源事务，但它不是真正的分布式事务，提交阶段部分失败仍会不一致；跨库强一致写入见 [分布式事务](/distributed/5_transaction)
- `@DS` 依赖 Spring AOP 代理，同类方法自调用时注解不生效
- 从库存在复制延迟，「写完立即读」的场景要强制读主库；读写分离与分库分表的整体方案见 [分库分表与中间件](/database/4_practice/4_sharding)

---

## 五、分页

| 对比 | Spring Data（JPA / JDBC） | MyBatis-Plus |
|------|--------------------------|--------------|
| 页码起点 | **0** | **1** |
| 请求对象 | `PageRequest.of(page, size, sort)` | `new Page<>(current, size)` |
| 总数查询 | 返回 `Page` 时自动执行 count；用 `Slice` 可省掉 | 默认执行 count；`page.setSearchCount(false)` 关闭 |
| 前置条件 | 无 | 注册 `PaginationInnerInterceptor` 并引入 `mybatis-plus-jsqlparser` |

两边的完整写法见 [Spring Data JPA](./3_data_jpa#二、repository) 与 [MyBatis-Plus](./3_data_mybatis_plus#四、自动填充与插件)。

```java
// Spring Data：页码从 0 开始
Page<Order> p1 = orderRepository.findByStatus(OrderStatus.PAID,
    PageRequest.of(0, 20, Sort.by("createdAt").descending()));
p1.getContent();          // 当前页数据
p1.getTotalElements();    // 总记录数

// MyBatis-Plus：页码从 1 开始
Page<User> p2 = userMapper.selectPage(new Page<>(1, 20),
    Wrappers.<User>lambdaQuery().orderByDesc(User::getCreatedAt));
p2.getRecords();
p2.getTotal();
```

- Controller 直接接收 `Pageable` 参数时，可设置 `spring.data.web.pageable.one-indexed-parameters=true` 让前端从 1 开始传
- 不要把 Spring Data 的 `PageImpl` 直接作为接口返回值序列化，它的 JSON 结构不稳定；转换成自定义分页 DTO，或使用 `@EnableSpringDataWebSupport(pageSerializationMode = VIA_DTO)`
- 大表深分页（`LIMIT 1000000, 20`）会扫描并丢弃大量行，改用基于上一页最后一个 id 的游标分页

---

## 小结

- 选型：轻量查询用 `JdbcClient`，标准 CRUD 用 JPA，复杂 SQL 用 MyBatis / MyBatis-Plus，可以在一个项目中组合
- Boot 默认使用 HikariCP，`JdbcClient` 手写 SQL，结果按列名映射到 record
- Boot 自动开启注解事务并按依赖选择事务管理器，多数据源时需要显式指定事务管理器
- dynamic-datasource 在 Boot 4 使用 `dynamic-datasource-spring-boot4-starter`；外层事务开启后 `@DS` 切换无效，跨库写入需要分布式事务
- Spring Data 页码从 0 开始，MyBatis-Plus 从 1 开始；深分页改用游标

## 参考资料

- Spring Boot SQL Databases：[https://docs.spring.io/spring-boot/reference/data/sql.html](https://docs.spring.io/spring-boot/reference/data/sql.html)
- JdbcClient：[https://docs.spring.io/spring-framework/reference/data-access/jdbc/core.html](https://docs.spring.io/spring-framework/reference/data-access/jdbc/core.html)
- dynamic-datasource：[https://github.com/baomidou/dynamic-datasource](https://github.com/baomidou/dynamic-datasource)

> 下一篇：[Spring Data JPA](./3_data_jpa) —— 实体映射与不用 @Data 的原因、open-in-view、Repository 派生查询与分页、审计、常见问题
