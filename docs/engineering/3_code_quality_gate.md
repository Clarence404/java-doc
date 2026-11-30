---
description: ArchUnit 架构测试、JaCoCo 覆盖率采集、Sonar 质量门禁与新代码、技术债管理
---

# ArchUnit、JaCoCo 与 Sonar 质量门禁

> 前置阅读：[代码质量](./3_code_quality)、[JUnit 6 与参数化测试](/testing/1_junit)

ArchUnit、JaCoCo 与 Sonar 负责质量门禁的后半段：守住架构约定、采集覆盖率，并在合并前统一判定。本篇讲 ArchUnit 架构测试、JaCoCo 覆盖率、Sonar 质量门禁与技术债管理，基线为 JDK 21。

---

## 一、ArchUnit：把架构约定写成测试

分层约束只写在文档里，几个月后就会出现 Controller 直接调 Repository。ArchUnit 把这类约定变成普通的 JUnit 测试，随 `mvn test` 执行：

```xml
<dependency>
  <groupId>com.tngtech.archunit</groupId>
  <artifactId>archunit-junit5</artifactId>
  <version>1.5.1</version>
  <scope>test</scope>
</dependency>
```

```java
import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.junit.AnalyzeClasses;
import com.tngtech.archunit.junit.ArchTest;
import com.tngtech.archunit.lang.ArchRule;

import static com.tngtech.archunit.library.Architectures.layeredArchitecture;
import static com.tngtech.archunit.library.GeneralCodingRules.NO_CLASSES_SHOULD_USE_FIELD_INJECTION;
import static com.tngtech.archunit.library.GeneralCodingRules.NO_CLASSES_SHOULD_USE_JAVA_UTIL_LOGGING;

@AnalyzeClasses(packages = "com.example.order", importOptions = ImportOption.DoNotIncludeTests.class)
class ArchitectureTest {

    @ArchTest
    static final ArchRule layers = layeredArchitecture()
            .consideringOnlyDependenciesInLayers()
            .layer("Controller").definedBy("..controller..")
            .layer("Service").definedBy("..service..")
            .layer("Repository").definedBy("..repository..")
            .whereLayer("Controller").mayNotBeAccessedByAnyLayer()
            .whereLayer("Service").mayOnlyBeAccessedByLayers("Controller")
            .whereLayer("Repository").mayOnlyBeAccessedByLayers("Service");

    @ArchTest
    static final ArchRule constructorInjection = NO_CLASSES_SHOULD_USE_FIELD_INJECTION;

    @ArchTest
    static final ArchRule noJul = NO_CLASSES_SHOULD_USE_JAVA_UTIL_LOGGING;
}
```

- `consideringOnlyDependenciesInLayers()` 只检查层与层之间的依赖，不管对 JDK、Spring 等外部类的依赖
- 老项目一次性修不完时，用 `FreezingArchRule.freeze(rule)` 把现有违规记录为基线，只拦新增违规
- DDD / 六边形架构的包结构同样可以描述，见 [DDD](/architecture/2_ddd)

---

## 二、JaCoCo：覆盖率采集

阈值怎么定（Sonar 新代码覆盖率是唯一合并门槛，JaCoCo `check` 只做整体底线）见 [代码质量 · 覆盖率阈值口径（全站统一）](./3_code_quality#覆盖率阈值口径-全站统一)。

```xml
<plugin>
  <groupId>org.jacoco</groupId>
  <artifactId>jacoco-maven-plugin</artifactId>
  <version>0.8.15</version>
  <executions>
    <execution>
      <id>prepare-agent</id>
      <goals>
        <goal>prepare-agent</goal>
      </goals>
    </execution>
    <execution>
      <id>report</id>
      <phase>verify</phase>
      <goals>
        <goal>report</goal>
      </goals>
      <configuration>
        <excludes>
          <exclude>**/config/**</exclude>
          <exclude>**/*Application.class</exclude>
        </excludes>
      </configuration>
    </execution>
    <execution>
      <id>check</id>
      <goals>
        <goal>check</goal>
      </goals>
      <configuration>
        <excludes>
          <exclude>**/config/**</exclude>
          <exclude>**/*Application.class</exclude>
        </excludes>
        <rules>
          <rule>
            <element>BUNDLE</element>
            <limits>
              <!-- 整体底线：取当前实际值附近，只升不降；合并门槛看 Sonar 新代码覆盖率 -->
              <limit>
                <counter>LINE</counter>
                <value>COVEREDRATIO</value>
                <minimum>0.60</minimum>
              </limit>
            </limits>
          </rule>
        </rules>
      </configuration>
    </execution>
  </executions>
</plugin>
```

- **0.8.14 起正式支持 Java 25，0.8.15 支持 Java 26**；用较新 JDK 编译时 JaCoCo 版本过旧会在插桩时报不支持的 class 文件版本
- `prepare-agent` 通过 `argLine` 属性把 agent 传给 Surefire。如果 POM 里自己写了 `<argLine>`，要写成 `<argLine>@{argLine} -Xmx1g</argLine>`，否则 agent 被覆盖，覆盖率为 0
- `excludes` 只放在 `report` / `check` 上，它们匹配的是 class 文件路径；`prepare-agent` 的 `excludes` 语义是类名，混写容易误以为生效
- `report` 产出的 `target/site/jacoco/jacoco.xml` 是 Sonar 默认读取的路径，无需额外配置；多模块项目用 `report-aggregate` 在单独的聚合模块里合并报告
- Lombok 生成的代码不应计入覆盖率，在 `lombok.config` 加 `lombok.addLombokGeneratedAnnotation = true` 即可被 JaCoCo 自动过滤，见 [效率工具库](/java/98_dev_tool)

| 计数器 | 含义 | 怎么看 |
|--------|------|--------|
| **LINE** | 被执行到的行 | 最直观，Sonar 的覆盖率由行和分支综合计算 |
| **BRANCH** | `if` / `switch` / 三目运算的分支 | 比行覆盖更能反映测试是否走到异常路径 |
| **METHOD** / **CLASS** | 至少执行过一次的方法 / 类 | 粒度太粗，只做参考 |

覆盖率高不代表测试有效：没有断言的测试照样能把覆盖率刷到 100%。想衡量断言质量可以引入变异测试工具 PIT（pitest），它会故意修改代码，看测试能否发现。

---

## 三、Sonar：汇总与质量门禁

### 1、产品与模式

2024 年底起 Sonar 产品线更名：

| 现在的名字 | 以前的名字 | 说明 |
|------------|-----------|------|
| **SonarQube Server** | SonarQube（Developer / Enterprise / Data Center） | 自建，商业版支持分支与 PR 分析 |
| **SonarQube Community Build** | SonarQube Community Edition | 自建免费版，只分析主分支 |
| **SonarQube Cloud** | SonarCloud | SaaS，开源项目可免费使用 |
| **SonarQube for IDE** | SonarLint | IDE 插件，Connected Mode 下与服务端规则同步 |

问题分类有两种模式：

- **MQR 模式**（Multi-Quality Rule，新安装默认）：一个问题按影响的软件质量归类为 Security、Reliability、Maintainability，严重度为 Blocker / High / Medium / Low / Info
- **Standard Experience**：沿用 Bug / Vulnerability / Code Smell 三类与 Blocker / Critical / Major / Minor / Info 严重度

两种模式下 **Security Hotspot** 都单独存在：它不是确定的漏洞，而是需要人工确认的敏感代码（如自建加密、关闭 CSRF），评审后标记为 Safe 或 Fixed。

### 2、质量门禁与「新代码」

内置的 **Sonar way** 门禁只看新代码，四个条件：

| 条件 | 阈值 |
|------|------|
| 新代码问题数 | 0（或新代码可靠性 / 安全性 / 可维护性评级均为 A） |
| 新增安全热点 | 100% 已评审 |
| 新代码覆盖率 | ≥ 80% |
| 新代码重复率 | ≤ 3% |

- 新代码改动少于 20 行时，覆盖率和重复率条件不生效（fudge factor，默认开启），避免改一行配置就被覆盖率卡住
- 「新代码」的定义在项目设置里选：主干开发（trunk-based / GitHub Flow）建议设为 **Reference branch = main**，PR 分析时以目标分支为基准
- 建议直接沿用 Sonar way，确需调整时复制一份再改，不要把条件放宽到「允许 N 个新问题」

### 3、Maven 扫描配置

在 `pluginManagement` 固定扫描器版本（不固定会自动用最新版），项目级参数写进 `properties`：

```xml
<properties>
  <sonar.projectKey>order-service</sonar.projectKey>
  <sonar.coverage.exclusions>**/config/**,**/*Application.java</sonar.coverage.exclusions>
</properties>

<build>
  <pluginManagement>
    <plugins>
      <plugin>
        <groupId>org.sonarsource.scanner.maven</groupId>
        <artifactId>sonar-maven-plugin</artifactId>
        <version>5.8.0.7211</version>
      </plugin>
    </plugins>
  </pluginManagement>
</build>
```

当前扫描器要求用 **Java 21+** 运行 Maven（被分析的项目可以编译到更低版本）。`sonar.coverage.exclusions` 只把文件排除在覆盖率统计之外，问题照常检查；要连问题一起排除用 `sonar.exclusions`。

### 4、在 CI 中执行

下面是 GitHub Actions 中构建、测试、分析一步完成的关键步骤，完整工作流（触发、权限、Action 固定到 SHA）见 [CI/CD](/devops/4_ci_cd)：

流水线怎么编排（触发条件、Job 依赖、分支保护）见 [CI/CD](/devops/4_ci_cd)。

```yaml
steps:
  - uses: actions/checkout@v7
    with:
      fetch-depth: 0          # Sonar 需要完整历史来识别新代码和 blame 信息
  - uses: actions/setup-java@v6
    with:
      distribution: temurin
      java-version: '21'
      cache: maven
  - name: Build, test and analyze
    env:
      SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
      SONAR_HOST_URL: ${{ vars.SONAR_HOST_URL }}
    run: >-
      mvn -B verify
      org.sonarsource.scanner.maven:sonar-maven-plugin:sonar
      -Dsonar.qualitygate.wait=true
```

- `SONAR_TOKEN`、`SONAR_HOST_URL` 环境变量会被扫描器直接读取，不必再用 `-D` 重复传一遍；不设 `SONAR_HOST_URL` 时默认连 SonarQube Cloud
- `sonar.qualitygate.wait=true` 让扫描器等待服务端计算出门禁结果，**门禁失败则这一步失败**，再配合分支保护的必需检查项阻断合并
- 用商业版或 SonarQube Cloud 时，PR 分析结果会回写到 PR 页面，评审人可以直接看到新问题列表

---

## 四、技术债管理

### 1、识别与量化

| 想找什么 | 在 Sonar 里怎么看 |
|----------|-------------------|
| 修复成本最高的问题 | Issues → 按 Software Quality = Maintainability 过滤，按 Effort 排序 |
| 复杂度最高的方法 | Measures → Complexity → 按文件排序，单方法圈复杂度超过 10 的优先拆 |
| 重复最多的文件 | Measures → Duplications → 重复率最高的文件 |
| 整体趋势 | Activity 页看技术债、覆盖率、问题数随版本的变化 |

### 2、渐进式偿还

- **童子军规则（Boy Scout Rule）**：每次修改代码时顺手让它比改之前更干净；质量门禁只卡新代码，正好与之配合
- **按顺序重构**：先补测试再重构（没有测试的重构就是在赌）→ 拆长方法（一个方法只做一件事）→ 按单一职责拆上帝类 → 抽出接口隔离外部依赖，方便测试替身
- **单独排期**：在迭代中固定留出一部分容量还债，从「改动频繁 + 复杂度高」的文件开始，收益最大
- **冻结基线**：ArchUnit 的 `FreezingArchRule`、Spotless 的 `ratchetFrom`、Sonar 的「新代码」都是同一个思路：存量不追究，增量不放过

### 3、TODO 规范

```java
// 统一格式：类型[分类]: 说明 + 跟踪单号，便于搜索和统计
// TODO[tech-debt]: 临时同步调用，v2.0 前改为异步处理 ORDER-123
// FIXME[perf]: N+1 查询，待引入批量接口 ORDER-145
// HACK[compat]: 兼容旧数据格式，历史数据清理后删除 ORDER-160
```

- 没有跟踪单号的 TODO 很快变成永久代码；Sonar 默认规则也会把 TODO 标记为问题提醒处理
- IDEA 的 TODO 工具窗口（View → Tool Windows → TODO）可按自定义模式过滤，提交时勾选 Check TODO 会在提交前列出新增的 TODO
---

## 小结

- ArchUnit 把分层与编码约定写成 JUnit 测试，随 `mvn test` 执行；老项目用 `FreezingArchRule` 冻结现有违规，只拦新增
- JaCoCo 用 0.8.14+ 以支持 Java 25，自定义 `argLine` 时保留 `@{argLine}`；`check` 只做只升不降的整体底线，合并门槛看 Sonar 新代码覆盖率
- Sonar 产品已更名为 SonarQube Server / Community Build / Cloud / for IDE；内置 Sonar way 门禁只看新代码，主干开发把新代码基准设为 main
- CI 中 `fetch-depth: 0` 加 `sonar.qualitygate.wait=true`，再用分支保护阻断合并
- 技术债的核心思路是冻结存量、卡住增量，再按「改动频繁 + 复杂度高」排期偿还

## 参考资料

- Sonar 质量门禁：[Introduction to quality gates](https://docs.sonarsource.com/sonarqube-server/latest/quality-standards-administration/managing-quality-gates/introduction-to-quality-gates/)
- SonarScanner for Maven：[SonarScanner for Maven](https://docs.sonarsource.com/sonarqube-server/latest/analyzing-source-code/scanners/sonarscanner-for-maven/)
- Sonar 新代码定义：[About new code](https://docs.sonarsource.com/sonarqube-server/latest/user-guide/about-new-code/)
- Sonar CI 中等待门禁结果：[CI integration overview](https://docs.sonarsource.com/sonarqube-server/latest/analyzing-source-code/ci-integration/overview/)
- ArchUnit 用户指南：[ArchUnit User Guide](https://www.archunit.org/userguide/html/000_Index.html)
- JaCoCo Maven 插件：[JaCoCo Maven Plug-in](https://www.jacoco.org/jacoco/trunk/doc/maven.html)
- JaCoCo 版本变更：[Change History](https://www.jacoco.org/jacoco/trunk/doc/changes.html)

> 下一篇：[API 设计规范](./4_api_design_rule) —— URL 与方法、状态码、统一响应与 Problem Details、分页、版本控制与废弃
