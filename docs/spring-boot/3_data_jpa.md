---
description: 实体映射与不用 @Data 的原因、open-in-view、Repository 派生查询与分页、审计、常见问题
---

# Spring Data JPA

> 前置阅读：[数据访问](./3_data_access)、[事务管理](/spring/4_transaction)

Spring Data JPA 以 Hibernate 7 做对象映射，方法名即可派生查询。本篇讲实体类、Repository、审计与常见问题，基线为 Spring Boot 4。

---

## 一、实体类

引入 starter：

```xml
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-data-jpa</artifactId>
</dependency>
```

```java
@Entity
@Table(name = "orders")
@Getter
@Setter
@NoArgsConstructor(access = AccessLevel.PROTECTED)   // JPA 需要无参构造，但不对外暴露
@EntityListeners(AuditingEntityListener.class)
public class Order {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, length = 50, unique = true)
    private String orderNo;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "customer_id")
    private Customer customer;                     // 同包下的另一个实体

    @OneToMany(mappedBy = "order", cascade = CascadeType.ALL, orphanRemoval = true)
    private List<OrderItem> items = new ArrayList<>();

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 20)
    private OrderStatus status;

    @Column(precision = 12, scale = 2)
    private BigDecimal totalAmount;

    @CreatedBy
    private String createdBy;

    @CreatedDate
    private LocalDateTime createdAt;

    @LastModifiedDate
    private LocalDateTime updatedAt;

    public Order(String orderNo, Customer customer) {
        this.orderNo = orderNo;
        this.customer = customer;
        this.status = OrderStatus.PENDING;
    }

    // 双向关联由一方统一维护，避免两边不一致
    public void addItem(OrderItem item) {
        items.add(item);
        item.setOrder(this);
    }

    // 基于 id 的 equals：新建实体 id 为 null 时只与自身相等
    @Override
    public boolean equals(Object o) {
        if (this == o) return true;
        if (!(o instanceof Order other)) return false;
        return id != null && id.equals(other.getId());
    }

    // 固定值：保证实体持久化前后（id 从 null 变为有值）hashCode 不变
    @Override
    public int hashCode() {
        return getClass().hashCode();
    }
}
```

**JPA 实体不要用 `@Data`**：

| `@Data` 生成的方法 | 问题 |
|-------------------|------|
| `toString()` | 访问懒加载关联，事务外触发 `LazyInitializationException`；双向关联互相调用导致 `StackOverflowError` |
| `equals()` / `hashCode()` | 基于全部字段：遍历集合触发额外查询；实体放入 `HashSet` 后字段变化就再也找不到 |
| 全部 setter | `id`、审计字段也能被随意修改，破坏封装 |

用 `@Getter` / `@Setter` + 手写基于 id 的 `equals`，需要 `toString` 时只包含基本字段。

```yaml
spring:
  jpa:
    open-in-view: false          # 默认 true 会在整个请求期间占用连接，并掩盖懒加载问题
    hibernate:
      ddl-auto: validate         # 生产只校验；表结构变更交给 Flyway
    properties:
      hibernate:
        jdbc:
          batch_size: 50
        order_inserts: true
```

方言（dialect）由 Hibernate 6+ 根据数据库元数据自动识别，**不要再手动配置 `hibernate.dialect`**，显式指定反而会收到废弃告警。

## 二、Repository

```java
public interface OrderRepository extends JpaRepository<Order, Long> {

    // 方法名派生查询
    Optional<Order> findByOrderNo(String orderNo);
    boolean existsByOrderNo(String orderNo);
    long countByStatus(OrderStatus status);
    List<Order> findByStatusAndCreatedAtBetween(OrderStatus status,
                                                LocalDateTime start,
                                                LocalDateTime end);

    // 分页 + 排序
    Page<Order> findByStatus(OrderStatus status, Pageable pageable);

    // 一次查出订单与明细，避免 N+1
    @EntityGraph(attributePaths = "items")
    Optional<Order> findWithItemsById(Long id);

    // JPQL
    @Query("SELECT o FROM Order o WHERE o.customer.id = :customerId AND o.status = :status")
    List<Order> findByCustomerAndStatus(@Param("customerId") Long customerId,
                                        @Param("status") OrderStatus status);

    // 批量更新：绕过持久化上下文，执行后清空一级缓存，避免读到旧对象
    @Modifying(clearAutomatically = true)
    @Query("UPDATE Order o SET o.status = :status WHERE o.id = :id")
    int updateStatus(@Param("id") Long id, @Param("status") OrderStatus status);
}
```

```java
@Service
@RequiredArgsConstructor
public class OrderQueryService {

    private final OrderRepository orderRepository;

    @Transactional(readOnly = true)
    public Page<OrderVO> list(OrderStatus status, int page, int size) {
        // PageRequest 页码从 0 开始，前端传 1 开始时要减 1
        Pageable pageable = PageRequest.of(page - 1, size, Sort.by("createdAt").descending());
        return orderRepository.findByStatus(status, pageable).map(OrderVO::from);
    }
}
```

`@Modifying` 方法必须在事务中执行，事务边界放在 Service 层，不要在 Repository 上随手加 `@Transactional`。

## 三、审计

```java
@Configuration
@EnableJpaAuditing                     // 不开启时 @CreatedDate 等注解不生效
public class JpaAuditingConfig {

    @Bean
    public AuditorAware<String> auditorAware() {
        return () -> Optional.ofNullable(SecurityContextHolder.getContext().getAuthentication())
            .filter(auth -> auth.isAuthenticated() && !(auth instanceof AnonymousAuthenticationToken))
            .map(Authentication::getName);
    }
}
```

## 四、常见问题

| 问题 | 原因 | 处理 |
|------|------|------|
| `LazyInitializationException` | 事务结束后访问懒加载关联 | 在事务内用 fetch join / `@EntityGraph` 取齐数据，或直接查询 DTO 投影；不要靠开启 `open-in-view` 掩盖 |
| N+1 查询 | 遍历列表时逐个触发懒加载 | `@EntityGraph`、`JOIN FETCH`、`hibernate.default_batch_fetch_size` |
| 批量插入很慢 | `IDENTITY` 主键让 Hibernate 无法批量插入 | 大批量写入改用 `JdbcClient` / `JdbcTemplate.batchUpdate`，或使用序列 / 雪花 ID |
| `save()` 多发了一条查询 | 实体 id 已有值时 `save()` 走 `merge`，先查后更 | 新建实体不要手动设 id，或实现 `Persistable#isNew` |
| 只读查询也有脏检查开销 | 实体被持久化上下文跟踪 | `@Transactional(readOnly = true)`，或查询 DTO 投影 |

---

## 小结

- JPA 实体不用 `@Data`，用 `@Getter` / `@Setter` + 基于 id 的 `equals`；关闭 `open-in-view`，不手动配置方言
- `@Modifying` 加 `clearAutomatically = true`，事务边界放在 Service 层；审计需要 `@EnableJpaAuditing` 与 `AuditorAware`
- `PageRequest` 页码从 0 开始，前端传 1 开始时要减 1
- 懒加载与 N+1 用 `@EntityGraph` / `JOIN FETCH` 在事务内取齐数据；`IDENTITY` 主键无法批量插入，大批量写入改用 `JdbcClient` / `JdbcTemplate.batchUpdate`

## 参考资料

- Spring Data JPA：[https://docs.spring.io/spring-data/jpa/reference/](https://docs.spring.io/spring-data/jpa/reference/)
- Spring Boot SQL Databases：[https://docs.spring.io/spring-boot/reference/data/sql.html](https://docs.spring.io/spring-boot/reference/data/sql.html)

> 下一篇：[MyBatis-Plus](./3_data_mybatis_plus) —— Boot 4 starter 与 jsqlparser、实体与 Mapper、条件构造器、Service 层、填充与插件
