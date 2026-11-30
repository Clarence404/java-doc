---
description: 门禁全景与覆盖率口径、Spotless、Checkstyle、SpotBugs / PMD / Error Prone
---

# 代码质量

> 前置阅读：[构建工具](./1_build_tools)、[JUnit 6 与参数化测试](/testing/1_junit)

代码质量门禁用自动化工具在合并前拦住格式、规范、缺陷与架构问题。本篇讲门禁全景与覆盖率口径、Spotless 格式化、Checkstyle 规范检查与 SpotBugs / PMD / Error Prone 缺陷检查，基线为 JDK 21。

---

## 一、质量门禁全景

插件版本以 2026 年 10 月 Maven Central 为准，基线为 JDK 21、Spring Boot 4。

![PR 流水线中的质量门禁](../assets/engineering/code-quality-gate-pipeline.svg)

每个工具管一件事，绑定到 Maven 生命周期的不同阶段，一条 `mvn verify` 全部跑完：

| 工具 | 管什么 | 绑定阶段 | 失败即中断构建 |
|------|--------|----------|----------------|
| **Spotless** | 代码格式（缩进、换行、import 顺序） | `verify`（默认） | 是 |
| **Checkstyle** | 格式化管不到的规范（命名、魔法数字、空 catch） | `validate` | 是 |
| **Error Prone** | 编译期 bug 模式（可选） | `compile` | 是 |
| **ArchUnit** | 分层与依赖规则 | `test`（作为单元测试运行） | 是 |
| **JaCoCo** | 覆盖率采集、报告与整体底线 | `test` 采集，`verify` 出报告 | 只拦整体底线 |
| **SpotBugs / PMD** | 字节码 / 源码级缺陷模式 | `verify` | 是 |
| **Sonar** | 汇总问题与覆盖率，按「新代码」判定质量门禁 | `verify` 之后单独执行 | 由 `sonar.qualitygate.wait` 决定 |

原则有三条：

- **左移**：同样的规则在 IDE 里就能看到（IDEA 格式化配置、SonarQube for IDE 的 Connected Mode），CI 只做兜底
- **只卡新代码**：老项目一次性清零不现实，门禁只要求「这次改动不引入新问题」，存量债务单独排期
- **一个口径**：覆盖率等阈值只在 Sonar 质量门禁里定义一次，其他地方引用，不各写一套

本篇讲表中前四类工具；ArchUnit、JaCoCo 与 Sonar 的配置和技术债管理见 [ArchUnit、JaCoCo 与 Sonar 质量门禁](./3_code_quality_gate)。

### 覆盖率阈值口径（全站统一）

| 层级 | 阈值 | 作用 |
|------|------|------|
| **Sonar 质量门禁：新代码覆盖率** | **≥ 80%**（Sonar way 默认） | 唯一的合并门槛，PR 不达标不能合并 |
| JaCoCo `check`：整体行覆盖率 | 设为当前实际值附近的底线（如 60%），只升不降 | 防止整体大幅回退，不作为合并依据 |
| 整体覆盖率数值 | 不设硬性目标 | 仪表盘上看趋势，供排期补测试参考 |

---

## 二、格式化：Spotless + EditorConfig

Checkstyle 只会报告格式问题，不会修。格式交给**格式化器自动完成**，CI 只检查「是否已格式化」，评审时就不再讨论空格和换行。

### 1、Spotless

```xml
<plugin>
  <groupId>com.diffplug.spotless</groupId>
  <artifactId>spotless-maven-plugin</artifactId>
  <version>3.10.3</version>
  <configuration>
    <!-- 老项目可只检查相对 main 有改动的文件，CI 中 checkout 需 fetch-depth: 0 -->
    <!-- <ratchetFrom>origin/main</ratchetFrom> -->
    <java>
      <palantirJavaFormat/>
      <removeUnusedImports/>
    </java>
  </configuration>
  <executions>
    <execution>
      <goals>
        <goal>check</goal>
      </goals>
    </execution>
  </executions>
</plugin>
```

- 本地执行 `mvn spotless:apply` 一键格式化，`spotless:check` 默认绑定在 `verify` 阶段，未格式化即失败
- 格式化器二选一：**google-java-format**（2 空格缩进、100 列）或 **palantir-java-format**（4 空格、120 列，更接近多数 Java 团队习惯）。本文用 palantir，下面的 EditorConfig 与 Checkstyle 也按 4 空格、120 列配置
- IDEA 安装对应格式化插件（palantir-java-format / google-java-format）后，`Ctrl+Alt+L` 与 CI 结果一致

### 2、EditorConfig

覆盖 Java 以外的文件（YAML、Markdown、SQL），所有主流 IDE 原生识别：

```ini
# .editorconfig（项目根目录）
root = true

[*]
charset = utf-8
end_of_line = lf
indent_style = space
indent_size = 4
max_line_length = 120
trim_trailing_whitespace = true
insert_final_newline = true

[*.{yml,yaml,json}]
indent_size = 2

[*.md]
trim_trailing_whitespace = false
```

---

## 三、Checkstyle：格式化管不到的规范

### 1、插件配置

```xml
<plugin>
  <groupId>org.apache.maven.plugins</groupId>
  <artifactId>maven-checkstyle-plugin</artifactId>
  <version>3.6.0</version>
  <dependencies>
    <!-- 插件默认内置 Checkstyle 9.3，显式升级引擎版本 -->
    <dependency>
      <groupId>com.puppycrawl.tools</groupId>
      <artifactId>checkstyle</artifactId>
      <version>14.3.0</version>
    </dependency>
  </dependencies>
  <configuration>
    <configLocation>config/checkstyle/checkstyle.xml</configLocation>
    <consoleOutput>true</consoleOutput>
    <failOnViolation>true</failOnViolation>
    <violationSeverity>warning</violationSeverity>
  </configuration>
  <executions>
    <execution>
      <id>checkstyle</id>
      <phase>validate</phase>
      <goals>
        <goal>check</goal>
      </goals>
    </execution>
  </executions>
</plugin>
```

几个容易配错的点：

- **`check` 是否失败看 `failOnViolation`（默认 true）+ `violationSeverity`（默认 error）**：只有达到该级别的违规才会让构建失败。旧配置里常见的 `failsOnError` 同样只对 error 级别的违规生效
- 插件自带的 `google_checks.xml` 把所有违规报为 **warning**，配默认的 `violationSeverity=error` 时有违规也照样通过；而且它要求 2 空格缩进、100 列，与 4 空格的 EditorConfig 冲突。直接用 `configLocation` 引用内置文件时写 `google_checks.xml` 即可，不用拷到项目里
- 升级 Checkstyle 引擎后先本地跑一次 `mvn checkstyle:check`，个别检查项在大版本间会改名或移除

### 2、规则文件

格式交给 Spotless 后，Checkstyle 只保留格式化器管不到的规则。`config/checkstyle/checkstyle.xml`：

```xml
<?xml version="1.0"?>
<!DOCTYPE module PUBLIC
    "-//Checkstyle//DTD Checkstyle Configuration 1.3//EN"
    "https://checkstyle.org/dtds/configuration_1_3.dtd">
<module name="Checker">
  <property name="severity" value="error"/>
  <module name="SuppressWarningsFilter"/>
  <module name="LineLength">
    <property name="max" value="120"/>
  </module>
  <module name="TreeWalker">
    <module name="SuppressWarningsHolder"/>
    <module name="AvoidStarImport"/>
    <module name="UnusedImports"/>
    <module name="EmptyCatchBlock"/>
    <module name="MagicNumber"/>
    <module name="VisibilityModifier"/>
    <module name="HideUtilityClassConstructor"/>
    <module name="FinalClass"/>
    <module name="CyclomaticComplexity">
      <property name="max" value="10"/>
    </module>
    <module name="MethodLength">
      <property name="max" value="80"/>
    </module>
  </module>
</module>
```

| 规则 | 作用 |
|------|------|
| `LineLength` | 行长不超过 120（自 Checkstyle 8.24 起必须放在 `Checker` 下，不能放进 `TreeWalker`） |
| `MagicNumber` | 禁止魔法数字，默认放过 -1、0、1、2 |
| `EmptyCatchBlock` | 禁止空 catch 块 |
| `VisibilityModifier` | 成员变量必须 private（常量除外） |
| `HideUtilityClassConstructor` | 只有静态方法的工具类必须有私有构造器 |
| `FinalClass` | 只有私有构造器的类必须声明为 final |
| `CyclomaticComplexity` | 单方法圈复杂度不超过 10 |
| `SuppressWarningsHolder` + `SuppressWarningsFilter` | 允许用 `@SuppressWarnings("checkstyle:magicnumber")` 局部豁免 |

团队已采用《阿里巴巴 Java 开发手册》时，可改用 P3C 规则集（基于 PMD），与本节二选一，不要两套命名规则同时开。

---

## 四、缺陷检查：SpotBugs、PMD 与 Error Prone

### 1、SpotBugs

SpotBugs 分析编译后的字节码，找的是「能编译通过但运行时会出错」的模式：

```xml
<plugin>
  <groupId>com.github.spotbugs</groupId>
  <artifactId>spotbugs-maven-plugin</artifactId>
  <version>4.10.4.1</version>
  <configuration>
    <effort>Max</effort>
    <threshold>Medium</threshold>
    <failOnError>true</failOnError>
    <excludeFilterFile>config/spotbugs/exclude.xml</excludeFilterFile>
  </configuration>
  <executions>
    <execution>
      <goals>
        <goal>check</goal>
      </goals>
    </execution>
  </executions>
</plugin>
```

`threshold` 设为 `Low` 会带来大量低价值告警，一般从 `Medium` 起步。下面是它真正能报出的典型模式（括号里是 Bug 类型代码，可在官方 Bug descriptions 里查到）：

```java
class SpotBugsSamples {

    // 反例：用 == 比较字符串内容（ES_COMPARING_PARAMETER_STRING_WITH_EQ）
    boolean isPaidBad(String status) {
        return status == "PAID";
    }

    // 正例
    boolean isPaid(String status) {
        return "PAID".equals(status);
    }

    // 反例：trim() 返回新字符串，结果被丢掉（RV_RETURN_VALUE_IGNORED）
    String normalizeBad(String name) {
        name.trim();
        return name;
    }

    // 正例
    String normalize(String name) {
        return name.trim();
    }

    // 反例：vip 为 false 时 level 为 null，随后被解引用（NP_NULL_ON_SOME_PATH）
    int levelLengthBad(boolean vip) {
        String level = null;
        if (vip) {
            level = "GOLD";
        }
        return level.length();
    }

    // 反例：调用装箱类型构造器（DM_NUMBER_CTOR），new Integer(int) 自 JDK 16 起标记为待移除
    Integer boxBad() {
        return new Integer(42);
    }

    // 正例：Integer.valueOf 会复用 -128~127 的缓存
    Integer box() {
        return Integer.valueOf(42);
    }
}
```

`EI_EXPOSE_REP` / `EI_EXPOSE_REP2`（getter 直接返回可变字段、构造器直接保存外部传入的可变对象）在 Spring Bean、Lombok 实体上误报很多，常见做法是在 `exclude.xml` 里按包排除：

```xml
<?xml version="1.0" encoding="UTF-8"?>
<FindBugsFilter xmlns="https://github.com/spotbugs/filter/3.0.0">
  <Match>
    <Bug pattern="EI_EXPOSE_REP,EI_EXPOSE_REP2"/>
    <Package name="~com\.example\.order\.(dto|entity|config)(\..*)?"/>
  </Match>
</FindBugsFilter>
```

### 2、PMD

PMD 分析源码，规则覆盖最佳实践、易错写法、复杂度和重复代码（CPD）。与 SpotBugs 部分重叠，团队一般选一个为主：

```xml
<plugin>
  <groupId>org.apache.maven.plugins</groupId>
  <artifactId>maven-pmd-plugin</artifactId>
  <version>3.28.0</version>
  <configuration>
    <targetJdk>21</targetJdk>
    <printFailingErrors>true</printFailingErrors>
  </configuration>
  <executions>
    <execution>
      <goals>
        <goal>check</goal>
      </goals>
    </execution>
  </executions>
</plugin>
```

不配 `rulesets` 时使用插件自带的默认规则集；要自定义时用 PMD 7 的分类规则，如 `/category/java/bestpractices.xml`、`/category/java/errorprone.xml`，再逐条排除不适用的规则。

### 3、Error Prone

Error Prone 是 Google 的 javac 插件，在**编译期**报错，例如格式化字符串参数个数不符、对 `equals` 参数类型永远不相等的比较、忽略 `Future` 返回值等。它需要配置 `maven-compiler-plugin` 的 `annotationProcessorPaths` 和 `-Xplugin:ErrorProne`，并在 `.mvn/jvm.config` 里为 javac 开放若干内部包；当前版本要求用 JDK 21 及以上运行编译器。配置细节随版本变化，按官方安装文档操作。适合愿意把「编译通过」标准提高的团队，可与 SpotBugs 并用。

---

## 小结

- 质量门禁分层：Spotless 管格式、Checkstyle 管规范、SpotBugs / PMD / Error Prone 找缺陷、ArchUnit 守架构、JaCoCo 采覆盖率，Sonar 统一判定
- 覆盖率口径：合并门槛只有一个，即 Sonar 质量门禁的新代码覆盖率 ≥ 80%；JaCoCo `check` 只做只升不降的整体底线，整体覆盖率看趋势
- 格式交给格式化器自动完成，Checkstyle 只留格式化器管不到的规则；`google_checks.xml` 默认 warning 级别，配 `violationSeverity` 才会失败
- SpotBugs 从 `Medium` 阈值起步，误报多的 `EI_EXPOSE_REP` 按包排除；PMD 与 SpotBugs 二选一为主
- Error Prone 在编译期报错，可与 SpotBugs 并用，配置按官方安装文档随版本调整

ArchUnit、JaCoCo、Sonar 门禁与技术债管理见 [ArchUnit、JaCoCo 与 Sonar 质量门禁](./3_code_quality_gate)；评审清单见 [Code Review](/devops/2_code_review)，代码坏味道示例见 [开发规范](/devops/3_dev_standards)，依赖漏洞与许可证扫描见 [依赖治理](./2_dependency_governance)。

## 参考资料

- Spotless Maven 插件：[spotless-maven-plugin](https://github.com/diffplug/spotless/tree/main/plugin-maven)
- Maven Checkstyle 插件：[check 目标参数](https://maven.apache.org/plugins/maven-checkstyle-plugin/check-mojo.html)
- Maven Checkstyle 插件升级引擎版本：[Upgrading Checkstyle at Runtime](https://maven.apache.org/plugins/maven-checkstyle-plugin/examples/upgrading-checkstyle.html)
- Checkstyle 检查项列表：[Checks](https://checkstyle.org/checks.html)
- SpotBugs Maven 插件：[spotbugs-maven-plugin](https://spotbugs.github.io/spotbugs-maven-plugin/)
- SpotBugs Bug 类型说明：[Bug descriptions](https://spotbugs.readthedocs.io/en/latest/bugDescriptions.html)
- SpotBugs 过滤文件：[Filter file](https://spotbugs.readthedocs.io/en/latest/filter.html)
- Maven PMD 插件：[maven-pmd-plugin](https://maven.apache.org/plugins/maven-pmd-plugin/)
- Error Prone 安装：[Error Prone Installation](https://errorprone.info/docs/installation)
- EditorConfig：[editorconfig.org](https://editorconfig.org/)

> 下一篇：[ArchUnit、JaCoCo 与 Sonar 质量门禁](./3_code_quality_gate) —— ArchUnit 架构测试、JaCoCo 覆盖率采集、Sonar 质量门禁与新代码、技术债管理
