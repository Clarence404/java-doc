# Spring 总览

本模块讲 Spring Framework 本身的机制与常用组件（IoC、AOP、MVC / WebFlux、事务），以及 Spring Security、Batch、Integration 等周边项目。

**版本基线（2026 年 10 月）**：Spring Framework 7、Spring Boot 4、Spring Security 7、JDK 21 / 25

---

## 一、模块导航

<ModuleNav />

---

## 二、推荐阅读路径

按侧边栏分组顺序阅读，每篇末尾的「下一篇」串起整条链路。

**核心特性（1–4）**

1. [IoC 容器](./1_ioc)：refresh 流程、依赖注入、Bean 定义来源、作用域、生命周期、扩展点与循环依赖
2. [AOP](./2_aop)：通知类型与执行顺序、切点表达式、代理选择、自调用失效
3. [MVC](./3_mvc)：DispatcherServlet 流程、参数解析与校验、消息转换、ProblemDetail 异常处理、API 版本
4. [事务管理](./4_transaction)：@Transactional 原理、传播行为、回滚规则、编程式事务与失效场景

**常用组件（5–7）**

5. [Cache 抽象](./5_cache)：缓存注解、CacheManager、Redis 序列化与常见陷阱
6. [Retry 重试](./6_retry)：退避策略与熔断，Framework 7 内置弹性注解
7. [事件机制](./7_event)：同步 / 异步事件、事务事件与事件驱动解耦

**响应式 Web（8）**

8. [WebFlux](./8_webflux)：Reactor、背压、WebClient 与 R2DBC

**安全（9–13）**

9. [Spring Security](./9_security)：过滤器链、JWT、方法级与动态权限
10. [安全框架对比](./10_auth_framework)：Spring Security、Shiro、Sa-Token 的取舍；Sa-Token 的鉴权与 SSO 接入见 [Sa-Token](./10_sa_token)
11. [SSO 协议接入：LDAP、CAS 与 SAML2](./11_sso_protocols)：企业内部系统的统一账号与老牌 SSO 协议
12. [OIDC 与 Keycloak](./12_oidc_keycloak)：OIDC 客户端登录、微服务作为资源服务器、Keycloak 角色映射与单点登出
13. [Spring Authorization Server](./13_authorization_server)：自建认证中心、客户端注册、签名密钥与 Token 定制

**批处理与集成（14–15）**

14. [Spring Batch 批处理](./14_batch)：Job / Step、分块读写与重启
15. [Spring Integration](./15_integration)：消息通道、集成 DSL 与 Camel 对比

**题目清单（99）**：[高频面试题](./99_interview)，答案见 [Spring 面试题解答](/interview/7_spring)。

---

## 三、核心模块与版本演进

### 1、Framework 核心模块

| 模块 | 内容 |
|------|------|
| `spring-core` | 基础工具、`Resource` 抽象、类型转换基础、注解元数据（`MergedAnnotations`） |
| `spring-beans` | `BeanFactory`、`BeanDefinition`、依赖注入与 Bean 生命周期 |
| `spring-context` | `ApplicationContext`、注解配置、事件、国际化、校验、调度、缓存抽象 |
| `spring-expression` | SpEL 表达式语言 |
| `spring-aop` / `spring-aspects` | 基于代理的 AOP、AspectJ 集成 |
| `spring-tx` | 事务抽象（`PlatformTransactionManager`、`@Transactional`） |
| `spring-jdbc` / `spring-orm` / `spring-r2dbc` | `JdbcClient` / `JdbcTemplate`、JPA / Hibernate 集成、响应式 SQL |
| `spring-web` / `spring-webmvc` / `spring-webflux` | HTTP 抽象与客户端、Servlet 栈 MVC、响应式 Web |
| `spring-messaging` / `spring-websocket` | 消息抽象、WebSocket 与 STOMP |
| `spring-test` | `TestContext` 框架、MockMvc、`@MockitoBean` |

Spring Boot 不是 Framework 的替代品：它在 Framework 之上提供依赖版本管理、自动配置（Boot 3+/4 通过 `META-INF/spring/...AutoConfiguration.imports` 注册）、内嵌 Web 服务器与外部化配置，原理见 [启动流程与自动配置](/spring-boot/1_spring_boot)。

### 2、版本演进

| 版本 | 发布 | 关键变化 |
|------|------|----------|
| 5.x | 2017 | JDK 8+；WebFlux 响应式栈；Kotlin 支持；5.3 为最后一个 javax 版本（对应 Boot 2.x） |
| 6.0 | 2022.11 | JDK 17+；`javax.*` → `jakarta.*`（Jakarta EE 9+）；AOT 与 GraalVM 原生镜像；HTTP Interface；`ProblemDetail`（RFC 7807 / 9457）；非 public 方法可被 CGLIB 代理事务化（对应 Boot 3.0） |
| 6.1 | 2023.11 | 虚拟线程支持（[虚拟线程](/java/30_topic_virtual_thread)）；`RestClient`、`JdbcClient`；MVC 内置方法参数校验；CRaC 检查点（对应 Boot 3.2） |
| 6.2 | 2024.11 | Bean 后台初始化；`@MockitoBean` / `@MockitoSpyBean`；`@EnableTransactionManagement(rollbackOn = ALL_EXCEPTIONS)`；单例锁机制重构（对应 Boot 3.4 / 3.5） |
| 7.0 | 2025.11 | Jakarta EE 11（Servlet 6.1）；JSpecify 空安全注解；默认 Jackson 3（Jackson 2 支持废弃）；MVC / WebFlux 内置 API 版本控制；`@Retryable` / `@ConcurrencyLimit` 内置弹性注解；`@ImportHttpServices` 注册 HTTP 服务客户端；`HttpMessageConverters` 构建器（对应 Boot 4.0） |
| 7.1 | 2026.11（计划） | `RestTemplate` 加 `@Deprecated`，推荐 `RestClient`，计划 8.0 移除（对应 Boot 4.2）；截至 2026-10 仍为里程碑版，稳定版为 7.0.x |

Spring Boot 各版本的升级清单与支持周期见 [Spring Boot 版本演进](/spring-boot/14_versions)。

---

## 四、关联模块

Spring Boot 的自动配置与工程化放在 [Spring Boot](/spring-boot/0_overview) 模块，Spring Cloud 微服务组件放在 [微服务](/microservices/0_overview) 模块。最低要求 JDK 17；与 Framework 6.x / Boot 3.x 行为不同的地方在文中单独标出。

- [Spring Boot](/spring-boot/0_overview)：自动配置、Starter、配置体系、测试与启动优化；版本差异见 [Spring Boot 版本演进](/spring-boot/14_versions)
- [服务治理总览](/service-governance/0_overview)：Spring Cloud 的注册发现、网关、服务调用、配置中心与治理
- [Java · 动态代理](/java/16_topic_proxy)：JDK 代理与 CGLIB 的实现细节，AOP 与事务的底层
- [Java · 虚拟线程](/java/30_topic_virtual_thread)：Framework 6.1 / Boot 3.2 起的虚拟线程支持
- [关系数据库 · MySQL 事务与锁](/database/1_mysql/4_topic_transaction)：隔离级别、MVCC 与锁，事务管理的数据库侧
- [应用安全](/security/0_overview)：JWT、OAuth2、OIDC、SSO 的协议原理
- [Spring 面试题解答](/interview/7_spring)：本模块高频问题的答案汇总

## 参考资料

- Spring Framework 参考文档：[https://docs.spring.io/spring-framework/reference/](https://docs.spring.io/spring-framework/reference/)
- Spring Framework 项目页：[https://spring.io/projects/spring-framework](https://spring.io/projects/spring-framework)
- 各项目版本亮点：[https://spring.io/projects/release-highlights/](https://spring.io/projects/release-highlights/)
