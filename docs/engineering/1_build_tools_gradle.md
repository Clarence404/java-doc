---
description: Gradle 9 要点、Boot 插件与依赖管理、Version Catalog、构建缓存、依赖排查
---

# Gradle

> 前置阅读：[构建工具](./1_build_tools)

Gradle 用 Kotlin 或 Groovy DSL 描述构建，是 Maven 之外另一种主流的 Java 构建工具。本篇讲 Gradle 9 要点、Spring Boot 项目配置、Version Catalog、构建缓存与依赖排查，基线为 Gradle 9。

---

## 一、Gradle 9 要点

版本基线：Gradle 9.8、Spring Boot 4.1.x、JDK 21。依赖调解规则与 Maven 的差异见 [构建工具 · 依赖调解](./1_build_tools#三、依赖调解)。

| 项目 | 说明 |
|------|------|
| 运行环境 | Gradle 9 自身需要 JDK 17+ 运行；编译项目用的 JDK 通过 toolchain 单独指定，两者解耦 |
| DSL | Kotlin DSL（`build.gradle.kts`）自 8.2 起是新项目默认，有类型检查和 IDE 补全；Groovy DSL 仍支持 |
| 依赖版本 | 用 Version Catalog（`gradle/libs.versions.toml`）集中管理 |
| 配置缓存 | 缓存「配置阶段」的结果，第二次构建直接跳到执行阶段，需在 `gradle.properties` 中开启 |
| 冲突解决 | 默认选最高版本，与 Maven 的最短路径规则不同 |

始终通过 Gradle Wrapper（`./gradlew`）执行构建，升级用 `./gradlew wrapper --gradle-version 9.8.1`，并提交 `gradlew`、`gradlew.bat` 与 `gradle/wrapper/` 目录。

---

## 二、Spring Boot 项目的 build.gradle.kts

只应用 `org.springframework.boot` 插件**不会**引入依赖版本管理，此时不写版本的 starter 无法解析。需要同时应用 `io.spring.dependency-management` 插件（Boot 插件检测到它后会自动导入 Boot 的 BOM）：

```kotlin
// build.gradle.kts
plugins {
    java
    id("org.springframework.boot") version "4.1.1"
    id("io.spring.dependency-management") version "1.1.7"
}

group = "com.example"
version = "1.0.0-SNAPSHOT"

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(21)
    }
}

repositories {
    mavenCentral()
}

dependencies {
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
    compileOnly("org.projectlombok:lombok")
    annotationProcessor("org.projectlombok:lombok")
    testImplementation("org.springframework.boot:spring-boot-starter-webmvc-test")
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

tasks.withType<Test> {
    useJUnitPlatform()
}
```

另一种做法是不用 dependency-management 插件，改用 Gradle 原生的平台依赖，构建更快，但不能再用 `extra["logback.version"]` 这类属性覆盖托管版本：

```kotlin
dependencies {
    implementation(platform(org.springframework.boot.gradle.plugin.SpringBootPlugin.BOM_COORDINATES))
    annotationProcessor(platform(org.springframework.boot.gradle.plugin.SpringBootPlugin.BOM_COORDINATES))
    implementation("org.springframework.boot:spring-boot-starter-webmvc")
}
```

`platform` 只作用于声明它的配置及继承该配置的配置，所以 `annotationProcessor` 这类独立配置需要单独声明一次。

---

## 三、Version Catalog

```toml
# gradle/libs.versions.toml
[versions]
spring-boot = "4.1.1"
mapstruct = "1.6.3"

[libraries]
mapstruct = { module = "org.mapstruct:mapstruct", version.ref = "mapstruct" }
mapstruct-processor = { module = "org.mapstruct:mapstruct-processor", version.ref = "mapstruct" }

[plugins]
spring-boot = { id = "org.springframework.boot", version.ref = "spring-boot" }
spring-dependency-management = { id = "io.spring.dependency-management", version = "1.1.7" }
```

```kotlin
// build.gradle.kts 中按类型安全的访问器引用，连字符变成点
plugins {
    java
    alias(libs.plugins.spring.boot)
    alias(libs.plugins.spring.dependency.management)
}

dependencies {
    implementation(libs.mapstruct)
    annotationProcessor(libs.mapstruct.processor)
}
```

Catalog 只是「版本与坐标的集中声明」，不会像 BOM 那样约束传递依赖；需要约束传递依赖时仍要用 platform / BOM。Renovate 和 Dependabot 都能直接识别并升级 `libs.versions.toml`。

---

## 四、gradle.properties 与构建缓存

`.properties` 文件**不支持行尾注释**：`org.gradle.caching=true  # 注释` 会把整串文字当成值，开关实际没有生效。注释必须单独成行：

```properties
# gradle.properties
# 本地构建缓存：任务输出按输入哈希缓存，clean 之后也能复用
org.gradle.caching=true
# 配置缓存：跳过重复的配置阶段
org.gradle.configuration-cache=true
# 多模块并行执行
org.gradle.parallel=true
# Gradle Daemon 的堆大小（Daemon 默认已开启，无需再配置 org.gradle.daemon）
org.gradle.jvmargs=-Xmx2g -Dfile.encoding=UTF-8
```

配置缓存遇到不兼容的插件时默认让构建失败，排查期可以临时加 `--configuration-cache-problems=warn`，但不要把 `warn` 长期写进配置，它可能让缓存命中时基于不完整的状态执行。

`org.gradle.caching=true` 只开启**本机**的构建缓存。要让 CI 与开发机之间复用任务输出，还要在 `settings.gradle.kts` 中配置远程缓存，通常只允许 CI 写入：

```kotlin
// settings.gradle.kts
buildCache {
    remote<HttpBuildCache> {
        url = uri("https://gradle-cache.example.com/cache/")
        isPush = System.getenv("CI") != null
        credentials {
            username = System.getenv("GRADLE_CACHE_USER")
            password = System.getenv("GRADLE_CACHE_PASSWORD")
        }
    }
}
```

---

## 五、Gradle 中排查依赖

```bash
# 某个配置的完整依赖树（-> 表示版本被冲突解决改写）
./gradlew dependencies --configuration runtimeClasspath

# 等价于 Maven 的 -Dincludes：某个依赖为什么是这个版本、从哪里来
./gradlew dependencyInsight --dependency guava --configuration runtimeClasspath
```

---

## 小结

- Gradle 9 自身需要 JDK 17+ 运行，编译用的 JDK 由 toolchain 单独指定；始终通过 `./gradlew` 执行并提交 Wrapper 文件
- 只应用 Boot 插件不会引入依赖版本管理，要同时应用 `io.spring.dependency-management` 插件，或用 `platform` 导入 Boot BOM（`annotationProcessor` 要单独声明一次）
- Version Catalog 集中声明版本与坐标，但不约束传递依赖，约束传递依赖仍要用 platform / BOM
- 构建缓存、配置缓存与并行在 `gradle.properties` 中开启，`.properties` 注释必须单独成行；跨机器复用任务输出要配远程缓存，通常只允许 CI 写入
- 冲突解决默认选最高版本，排查用 `dependencies` 看依赖树、`dependencyInsight` 看某个依赖的来源

## 参考资料

- Spring Boot Gradle 插件依赖管理：[Managing Dependencies](https://docs.spring.io/spring-boot/gradle-plugin/managing-dependencies.html)
- Gradle 兼容性矩阵：[Compatibility Matrix](https://docs.gradle.org/current/userguide/compatibility.html)
- Gradle Version Catalog：[Version Catalogs](https://docs.gradle.org/current/userguide/version_catalogs.html)
- Gradle 配置缓存：[Configuration Cache](https://docs.gradle.org/current/userguide/configuration_cache_enabling.html)
- Gradle 构建缓存：[Build Cache](https://docs.gradle.org/current/userguide/build_cache.html)

> 下一篇：[依赖治理](./2_dependency_governance) —— BOM 策略、Enforcer 约束、Renovate / Dependabot、漏洞扫描、License 与 SBOM
