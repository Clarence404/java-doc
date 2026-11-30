# 工程效率总览

工程效率模块关注 Java 后端工程师每天手上用的东西：构建工具、IDE 与调试、代码质量与依赖治理、Arthas / JFR 线上诊断，以及 API 设计规范与接口文档。

**版本基线（2026 年 10 月）**：JDK 21、Spring Boot 4、Spring Cloud 2025.1、Maven 3.9、Gradle 9、JaCoCo 0.8.14、springdoc-openapi 3.x、Arthas 4

---

## 一、模块导航

![工程效率链路](../assets/engineering/overview-efficiency-map.svg)

<ModuleNav />

---

## 二、推荐阅读路径

1. **先把工程搭稳**：读 [构建工具](./1_build_tools) 掌握生命周期、作用域、依赖调解与多模块结构（Gradle 项目读 [Gradle](./1_build_tools_gradle)），再读 [依赖治理](./2_dependency_governance) 建立 BOM、版本约束、漏洞扫描、自动升级和 SBOM 的闭环。
2. **再守住质量**：读 [代码质量](./3_code_quality) 把格式化与静态检查接进构建，再读 [ArchUnit、JaCoCo 与 Sonar 质量门禁](./3_code_quality_gate) 守住架构约定、覆盖率与质量门禁。
3. **统一接口约定**：读 [API 设计规范](./4_api_design_rule) 定下 URL、状态码、错误格式与版本策略，再读 [API 文档](./5_api_doc) 让文档从代码生成并进入 CI。
4. **提升日常效率**：按需读 [开发工具](./6_dev_tools)，调整 IDE、远程调试与接口调试工具。
5. **线上问题定位**：读 [线上诊断](./7_diagnosis) 掌握 Arthas 的常用命令与容器环境下的注意事项。

复习时用 [高频面试题](./99_interview) 自测，答案在 [工程效率面试题解答](/interview/28_engineering)。

---

## 三、关联模块

本模块只写「工程内部」的工具与规范：流水线编排、Git 分支模型（全站统一为 trunk-based / GitHub Flow）、制品签名与发布策略在 [DevOps 总览](/devops/0_overview)；单元测试、Mock、集成测试在 [测试工程总览](/testing/0_overview)。版本注意：Boot 4 默认使用 Jackson 3（groupId 为 `tools.jackson.core`）；Maven 4.0 尚未 GA；运行 Gradle 9 需要 JDK 17+。

- CI/CD 流水线 → [CI/CD](/devops/4_ci_cd)；Git 工作流 → [Git 工作流](/devops/1_git_workflow)
- PR 模板与评审清单 → [Code Review](/devops/2_code_review)；命名与代码坏味道示例 → [开发规范](/devops/3_dev_standards)
- Nexus、镜像标签、制品签名与溯源 → [制品与版本管理](/devops/5_artifact_version)
- Lombok / MapStruct / Guava 等效率库 → [效率工具库](/java/98_dev_tool)
- JDK 自带诊断工具（jstack / jmap / jcmd / JFR）→ [诊断工具](/jvm/8_monitoring_tools)；按故障类型排查 → [故障排查](/jvm/9_troubleshooting)
- async-profiler 与火焰图 → [性能分析工具](/high-perf/3_profilers)
- 测试体系 → [测试工程总览](/testing/0_overview)；Spring Boot 测试切片 → [Spring Boot 测试](/spring-boot/10_testing)
- SpringDoc 集成细节 → [接口文档](/spring-boot/8_api_doc)；Boot 版本升级 → [Spring Boot 版本演进](/spring-boot/14_versions)
- 接口幂等 → [幂等设计](/architecture/3_idempotence)；接口鉴权、限流与签名 → [API 安全](/security/6_api_security)
