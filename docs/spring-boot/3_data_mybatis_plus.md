---
description: Boot 4 starter 与 jsqlparser、实体与 Mapper、条件构造器、Service 层、填充与插件
---

# MyBatis-Plus

> 前置阅读：[数据访问](./3_data_access)

MyBatis-Plus 是 MyBatis 的增强，内置单表 CRUD 与条件构造器。本篇讲依赖、实体与 Mapper、Service 层、自动填充与分页等插件，基线为 Spring Boot 4。

---

## 一、依赖

MyBatis-Plus 从 3.5.13 起提供 Boot 4 专用 starter；3.5.9 起分页插件依赖的 jsqlparser 拆成了独立模块，不引入则分页插件无法使用：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>com.baomidou</groupId>
            <artifactId>mybatis-plus-bom</artifactId>
            <version>3.5.17</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <dependency>
        <groupId>com.baomidou</groupId>
        <!-- Boot 4；Boot 3.x 为 mybatis-plus-spring-boot3-starter -->
        <artifactId>mybatis-plus-spring-boot4-starter</artifactId>
    </dependency>
    <dependency>
        <groupId>com.baomidou</groupId>
        <!-- 分页插件需要；JDK 8 项目用 mybatis-plus-jsqlparser-4.9 -->
        <artifactId>mybatis-plus-jsqlparser</artifactId>
    </dependency>
</dependencies>
```

```yaml
mybatis-plus:
  mapper-locations: classpath*:mapper/**/*.xml
  configuration:
    map-underscore-to-camel-case: true
  global-config:
    db-config:
      id-type: auto
      logic-delete-field: deleted
      logic-delete-value: 1
      logic-not-delete-value: 0
```

## 二、实体与 Mapper

```java
@Data                                   // 无关联映射的单表实体，用 @Data 没有 JPA 那些问题
@TableName("users")
public class User {

    @TableId(type = IdType.AUTO)
    private Long id;

    private String username;
    private String phone;
    private Integer status;             // 1 正常，0 禁用

    @TableField(fill = FieldFill.INSERT)
    private LocalDateTime createdAt;

    @TableField(fill = FieldFill.INSERT_UPDATE)
    private LocalDateTime updatedAt;

    @TableLogic
    private Integer deleted;            // 逻辑删除：查询时自动追加 deleted = 0

    @Version
    private Integer version;            // 乐观锁，需注册 OptimisticLockerInnerInterceptor
}

@Mapper
public interface UserMapper extends BaseMapper<User> {

    // 复杂 SQL 写在 XML 或注解里；#{} 是预编译参数，${} 是字符串拼接，有注入风险
    @Select("SELECT * FROM users WHERE phone = #{phone} AND deleted = 0")
    Optional<User> findByPhone(String phone);
}
```

## 三、Service 层

```java
public interface UserService extends IService<User> {
    Page<User> listByCondition(String username, int page, int size);
    boolean updatePhone(Long userId, String phone);
}

@Service
public class UserServiceImpl extends ServiceImpl<UserMapper, User> implements UserService {

    @Override
    public Page<User> listByCondition(String username, int page, int size) {
        // Lambda 条件构造器：类型安全，避免硬编码列名；逻辑删除条件由 @TableLogic 自动追加
        LambdaQueryWrapper<User> wrapper = Wrappers.<User>lambdaQuery()
            .like(StringUtils.isNotBlank(username), User::getUsername, username)
            .orderByDesc(User::getCreatedAt);
        return page(new Page<>(page, size), wrapper);   // MP 页码从 1 开始
    }

    @Override
    public boolean updatePhone(Long userId, String phone) {
        return lambdaUpdate()
            .set(User::getPhone, phone)
            .eq(User::getId, userId)
            .update(new User());                         // 传入实体才会触发 updateFill 填充 updatedAt，无参 update() 不触发
    }
}
```

`StringUtils` 为 `com.baomidou.mybatisplus.core.toolkit.StringUtils`。`saveBatch` 默认按 1000 条一批提交，MySQL 需要在 URL 上加 `rewriteBatchedStatements=true` 才会真正合并成批量 INSERT。

## 四、自动填充与插件

```java
@Component
public class AutoFillHandler implements MetaObjectHandler {

    @Override
    public void insertFill(MetaObject metaObject) {
        LocalDateTime now = LocalDateTime.now();
        this.strictInsertFill(metaObject, "createdAt", LocalDateTime.class, now);
        this.strictInsertFill(metaObject, "updatedAt", LocalDateTime.class, now);
    }

    @Override
    public void updateFill(MetaObject metaObject) {
        this.strictUpdateFill(metaObject, "updatedAt", LocalDateTime.class, LocalDateTime.now());
    }
}

@Configuration
public class MybatisPlusConfig {

    @Bean
    public MybatisPlusInterceptor mybatisPlusInterceptor() {
        MybatisPlusInterceptor interceptor = new MybatisPlusInterceptor();
        interceptor.addInnerInterceptor(new PaginationInnerInterceptor(DbType.MYSQL));  // 需要 mybatis-plus-jsqlparser
        interceptor.addInnerInterceptor(new OptimisticLockerInnerInterceptor());
        interceptor.addInnerInterceptor(new BlockAttackInnerInterceptor());             // 拦截无 WHERE 的全表更新 / 删除
        return interceptor;
    }
}
```

分页的用法以及与 Spring Data 的对比见 [数据访问](./3_data_access#五、分页)。

---

## 小结

- MyBatis-Plus 在 Boot 4 使用 `mybatis-plus-spring-boot4-starter`；3.5.9 起分页插件需要额外引入 `mybatis-plus-jsqlparser`；`@TableLogic` 会自动追加逻辑删除条件
- `#{}` 是预编译参数，`${}` 是字符串拼接，有注入风险；复杂 SQL 写在 XML 或注解里
- Lambda 条件构造器类型安全；`lambdaUpdate()` 传入实体才会触发 `updateFill`
- `saveBatch` 要配合 MySQL URL 上的 `rewriteBatchedStatements=true` 才会合并成批量 INSERT
- 页码从 1 开始；分页、乐观锁、防全表更新都要在 `MybatisPlusInterceptor` 中注册

## 参考资料

- MyBatis-Plus：[https://baomidou.com/](https://baomidou.com/)

> 下一篇：[数据库版本迁移](./4_flyway) —— Flyway 原理与命名、Boot 4 依赖、迁移锁、Liquibase 与回滚、上线实践
