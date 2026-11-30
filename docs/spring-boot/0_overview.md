# Spring Boot 总览

Spring Boot 模块从启动流程与自动配置原理出发，覆盖 Web、数据访问、中间件集成、配置、监控、Starter、版本演进、日志、测试与启动部署优化，只讲 Boot 在 Framework 之上的装配、配置与工程实践。

**版本基线（2026 年 10 月）**：Spring Boot 4、Spring Framework 7、JDK 21 / 25

---

## 一、模块导航

<ModuleNav />

---

## 二、推荐阅读路径

1. 先读 [启动流程与自动配置](./1_spring_boot)，理解“约定优于配置”的实现原理。
2. 再读 [Web 开发](./2_web_dev)、[数据访问](./3_data_access)（ORM 框架按项目选读 [Spring Data JPA](./3_data_jpa) 或 [MyBatis-Plus](./3_data_mybatis_plus)）与 [数据库版本迁移](./4_flyway)，覆盖日常 CRUD 开发的主干。
3. 然后读 [配置管理](./5_config)、[中间件集成](./6_middleware)、[异步任务与定时任务](./7_async_schedule) 与 [接口文档](./8_api_doc)。
4. 接着读 [日志](./9_logging) 与 [Spring Boot 测试](./10_testing)，补齐日常开发的基础设施。
5. 最后读 [Actuator 监控](./11_actuator)、[自定义 Starter](./12_custom_starter) 与 [启动与部署优化](./13_startup)，面向生产运维与组件封装。
6. 从 2.x / 3.x 升级时再读 [Spring Boot 版本演进](./14_versions)，它不依赖前面各篇，也可以单独查阅。

[高频面试题](./99_interview) 只列题目，答案在 [Spring Boot 面试题解答](/interview/8_spring_boot)。

---

## 三、关联模块

Spring Framework 本身的 IoC、AOP、事务与 MVC 机制在 [Spring 总览](/spring/0_overview) 模块讲解。3.x 的差异在文中单独标注。

- [Spring 总览](/spring/0_overview)：IoC、AOP、事务、MVC 等 Framework 机制，本模块只讲 Boot 层面的装配
- [服务治理总览](/service-governance/0_overview)：注册发现、网关、服务调用等 Spring Cloud 组件
- [测试工程总览](/testing/0_overview)：测试分层、Mock 与 Testcontainers
- [可观测性总览](/observability/0_overview)：日志采集、指标与链路追踪平台
- [版本演进](/java/2_version)：各 JDK 版本的语言与平台特性
- [优雅上下线与变更](/high-avail/8_graceful_release)：优雅停机、服务预热与数据库变更的发布顺序

## 参考资料

- Spring Boot 参考文档：[https://docs.spring.io/spring-boot/](https://docs.spring.io/spring-boot/)
- Spring Boot 项目页：[https://spring.io/projects/spring-boot](https://spring.io/projects/spring-boot)
- Spring Boot Release Notes：[https://github.com/spring-projects/spring-boot/wiki](https://github.com/spring-projects/spring-boot/wiki)
