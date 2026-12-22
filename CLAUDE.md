# java-doc 知识库总览

> Java 后端技术知识体系文档站，基于 VitePress 构建，覆盖从基础原理到系统架构的完整知识图谱。
> 定位：开发总结 + 工程实践参考手册。

---

## 项目结构

```
docs/
├── ai/             AI：框架 / RAG / Agent / MCP / API 接入 / 工具 / AI 应用实战
├── algorithms/     数据结构与算法
├── architecture/   系统架构 / DDD / 幂等 / 对象存储与分布式文件系统 / 访问控制
├── big-data/       大数据：数仓建模 / Spark / 数据湖 / 数据集成 / 调度 / OLAP / 治理 / 实时数仓
├── cache/          Redis 与缓存：Redis / Caffeine / 两级缓存 / 缓存一致性
├── cloud-native/   云原生：Linux / Docker / Kubernetes / VPS
├── database/       关系数据库：原理与选型 / MySQL / PostgreSQL / 其他关系库（含分布式数据库）/ 工程实践（应用接入、分库分表、Schema 变更、监控诊断、备份恢复与 CDC）
├── devops/         DevOps：Git 工作流 / CI/CD / Code Review / 团队规范
├── distributed/    分布式基础：理论（分布式理论、一致性哈希）/ 协调与一致性（ID、锁、事务）/ 会话与任务（会话、调度、工作流）
├── engineering/    工程效率：构建 / 工具链 / 代码质量 / 线上诊断 / API 规范
├── flink/          Flink：DataStream / 时间与窗口 / 状态与容错 / SQL / CDC / 部署调优
├── handbook/       实战手册：速查表 / 故障案例
├── high-avail/     高可用：SLA / 冗余切换 / 限流熔断降级 / 多活容灾 / 优雅上下线 / 实验（下游变慢、重试风暴与幂等、滚动发布、突发流量）
├── high-con/       高并发：水平扩展 / 缓存架构 / 削峰 / 数据层扩展 / 热点 / 容量规划 / 实验（多级缓存、异步削峰、热点库存、连接池与实例数）
├── high-perf/      高性能：指标 / 方法论 / 基准测试 / 池化与异步 / IO 与数据库优化 / Profiler / 实验（耗时定位、数据访问、收集器与预热、微基准）
├── interview/      面试题解（各方向答案页「X 面试题解答」）
├── iot/            物联网：协议与选型（协议 / 平台 / EMQX / 边缘计算）/ 接入与安全（设备安全、设备注册与生命周期、MQTT 客户端、Modbus、网关与子设备、Netty 接入网关、海量连接与连接风暴）/ 平台能力（物模型、遥测数据链路、设备影子、指令下发、OTA、规则引擎与告警）/ 平台实战（Conduit IoT）
├── java/           Java 语言：语言机制 / IO / 集合 / 并发 / 版本特性
├── java-frameworks/ Vert.x 与 Quarkus（选读）：1_vertx/（Event Loop / Verticle / Event Bus / Web / 响应式数据访问）、2_quarkus/（构建期增强 / REST 与 Panache / 原生镜像 / 响应式 / 其他 Java 框架）
├── jvm/            JVM 原理与调优
├── media/          音视频：编码与封装 / 流媒体协议 / FFmpeg / 流媒体服务器 / WebRTC / 直播 / 点播 / 监控接入
├── messaging/      消息队列：基础 / Kafka / RocketMQ / RabbitMQ / Pulsar 与其他 MQ / 选型（每种 MQ 分架构、生产与消费两篇）
├── microservices/  微服务设计：从单体到微服务 / 服务拆分 / 设计模式 / 服务间通信与契约 / 调用顺序性
├── netty/          IO 模型 / Reactor / 核心组件 / ByteBuf / 编解码与私有协议 / 心跳 / WebSocket / SSE / 生产调优
├── nosql/          NoSQL：键值与嵌入式 / 文档（MongoDB）/ 列式与 OLAP（HBase、ClickHouse、Doris）/ 时序 / 图 / 搜索与 Elasticsearch，按产品分篇
├── observability/  可观测性：日志 / 指标 / 链路追踪 / 告警 / OpenTelemetry
├── os/             操作系统：进程线程 / 内核态与系统调用 / 内存与 Page Cache / CPU 缓存 / Load / IPC
├── patterns/       设计模式（23 种 GoF）
├── project/        项目演进：以订单服务为例，从单体到分布式的工程决策串讲
├── protocols/      网络协议：TCP/UDP / HTTP / HTTPS 与 TLS / DNS / RPC / 数据库 / 邮件 / 文件
├── scenario/       业务场景：方法论 / 交易与资金 / 营销活动 / 内容与社交 / 通用能力 / 海量数据，各场景的处理方案
├── security/       应用安全：认证授权 / API 安全 / 数据安全 / 漏洞防护 / 零信任
├── service-governance/ 服务治理：Spring Cloud 主线（注册发现 / 网关 / 服务调用 / 配置中心 / 流量治理 / Alibaba / Stream）/ Dubbo / 服务网格
├── spring/         Spring Framework / 事务 / MVC / WebFlux / Security / Batch / Integration
├── spring-boot/    Spring Boot：自动配置 / Web / 数据访问 / 日志 / 测试 / 版本演进 / 启动优化
└── testing/        测试工程：单元测试（JUnit、AssertJ、Mockito、TDD）/ 集成与契约（集成测试、Testcontainers、WireMock、契约测试）/ 性能与端到端
```

---

## 模块索引

| 模块 | 路径 | 覆盖主题 |
|------|------|----------|
| 面试专题 | `docs/interview/` | 各方向答案页（Java / DB / 缓存 / JVM / Spring / MQ / 分布式 / 三高 等） |
| Java 特性 | `docs/java/` | 语言机制 / IO / 集合 / 并发（JMM、锁、JUC、线程池） / 版本特性 |
| JVM | `docs/jvm/` | 内存结构 / 类加载 / GC / 调优 |
| 数据结构与算法 | `docs/algorithms/` | 数据结构 / 搜索 / 排序 / DP / LeetCode |
| 设计模式 | `docs/patterns/` | 23 种 GoF 模式 |
| Spring | `docs/spring/` | IoC / AOP / 事务 / MVC / WebFlux / Security / Batch / Integration |
| Spring Boot | `docs/spring-boot/` | 自动配置 / Web / 数据访问 / Flyway / 日志 / 测试 / 版本演进 / 启动优化 |
| 测试工程 | `docs/testing/` | JUnit / AssertJ / Mockito / TDD / 集成测试 / Testcontainers / WireMock / 契约测试 / 性能测试（k6、Gatling、JMeter）/ 接口与 E2E |
| Netty | `docs/netty/` | IO 模型 / Reactor / 核心组件 / ByteBuf / 私有协议 / 心跳 / WebSocket / SSE / 生产调优 |
| Vert.x 与 Quarkus（选读） | `docs/java-frameworks/` | Vert.x：Event Loop / Verticle / Event Bus / Web / 响应式数据访问 / 集群；Quarkus：构建期增强 / REST 与 Panache / 原生镜像 / 响应式 / Spring 迁移 / 其他 Java 框架 |
| Flink | `docs/flink/` | DataStream / 时间与窗口 / 状态与容错 / Flink SQL / CDC / 部署调优 |
| 分布式基础 | `docs/distributed/` | 分布式理论 / 一致性哈希 / 分布式 ID / 分布式锁 / 分布式事务 / 会话 / 调度与工作流 |
| 高并发 | `docs/high-con/` | 水平扩展 / 缓存架构 / 削峰 / 数据层扩展 / 热点 / 容量规划 / 四篇实测实验 |
| 高可用 | `docs/high-avail/` | SLA / 冗余切换 / 限流熔断降级 / 多活容灾 / 优雅上下线 / 四篇实测实验 |
| 高性能 | `docs/high-perf/` | 指标 / 方法论 / JMH / 池化与异步 / IO 与数据库优化 / Profiler / 四篇实测实验 |
| 消息队列 | `docs/messaging/` | 基础 / Kafka / RocketMQ / RabbitMQ / Pulsar / 选型 |
| 微服务设计 | `docs/microservices/` | 从单体到微服务 / 拆分 / 设计模式 / 服务间通信与契约 / 调用顺序性 |
| 服务治理 | `docs/service-governance/` | Spring Cloud 主线（注册发现 / API 网关 / 服务调用 / 配置中心 / 流量治理 / Spring Cloud Alibaba / Spring Cloud Stream）/ Dubbo 与服务网格 |
| 关系数据库 | `docs/database/` | 原理与选型 / MySQL / PostgreSQL / 其他关系库（含分布式数据库）/ 工程实践：JDBC 驱动、连接池与 ORM、分库分表、Schema 变更与数据迁移、监控与诊断、备份恢复与 CDC |
| NoSQL | `docs/nosql/` | 键值与嵌入式 / MongoDB / HBase、ClickHouse、Doris / 时序（InfluxDB、TimescaleDB）/ 图 / 搜索与 Elasticsearch |
| Redis 与缓存 | `docs/cache/` | Redis / Caffeine / 两级缓存 |
| 系统架构 | `docs/architecture/` | 架构设计 / DDD / 幂等 / 对象存储 / 分布式文件系统 |
| 项目演进 | `docs/project/` | 工程搭建 / 数据建模 / 接口设计 / 缓存 / 异步 / 服务拆分 / 一致性 / 稳定性 / 可观测与发布 |
| 业务场景 | `docs/scenario/` | 方法论 / 交易与资金（商品详情、购物车、优惠券、库存、票务、订单、支付、售后与退款、账户与记账、排队与预约）/ 营销活动（秒杀、红包、抽奖、排行榜、积分）/ 内容与社交（Feed、评论、计数、IM、通知中心、协同编辑、LBS、推荐）/ 通用能力（短链、搜索、大文件上传、扫码登录、延迟任务、风控）/ 海量数据 |
| 云原生 | `docs/cloud-native/` | Linux 运维 / Docker / Kubernetes / Helm / Terraform / Ansible / VPS |
| DevOps | `docs/devops/` | Git 工作流 / CI/CD / Code Review / 团队规范 |
| 工程效率 | `docs/engineering/` | 构建工具 / 开发工具 / 代码质量 / 线上诊断 / API 规范 |
| 实战手册 | `docs/handbook/` | 常用命令速查表 / 线上故障案例 |
| 可观测性 | `docs/observability/` | 日志 / 指标 / 链路追踪 / 告警 / OpenTelemetry / 持续剖析 |
| 操作系统 | `docs/os/` | 进程线程与协程 / 用户态与系统调用 / 内存与 Page Cache / CPU 缓存与伪共享 / Load / 进程间通信 / 文件与磁盘 IO |
| 网络协议 | `docs/protocols/` | TCP/UDP / HTTP / TLS / DNS / gRPC / 数据库、邮件、文件协议 |
| 应用安全 | `docs/security/` | 认证授权 / API 安全 / 数据安全 / 漏洞防护 / 零信任 |
| IoT | `docs/iot/` | 物联网架构 / 协议 / 平台选型 / 边缘计算 / 接入与安全（设备安全、设备注册与生命周期、网关与子设备、海量连接与连接风暴）/ 平台能力（物模型、遥测数据链路、设备影子、指令下发与服务调用、OTA、规则引擎与告警）/ 平台实战（Conduit IoT：接入鉴权、物模型、可靠上报、transport 多活、流水线、时序存储、多租户、指令下发、压测、部署） |
| AI | `docs/ai/` | Function Calling / Spring AI / LangChain4j / RAG / Agent / MCP / API 接入 / 评估上线 / AI 工具 / AI 应用实战（智能客服） |
| 大数据 | `docs/big-data/` | 数仓建模 / Spark / 数据湖 / 数据集成 / 调度 / OLAP 与数据服务 / 数据治理 / 实时数仓 |
| 音视频 | `docs/media/` | 编码与封装 / 流媒体协议 / FFmpeg / 流媒体服务器 / WebRTC / 直播 / 点播 / 监控接入 |

---

## 推荐学习路径

```
基础层：  Java 特性 → JVM → 数据结构与算法 → 操作系统 → 网络协议
框架层：  Spring → Spring Boot → Netty →（选读）Vert.x 与 Quarkus
数据层：  关系数据库 → NoSQL → Redis 与缓存 → 消息队列
分布式：    分布式基础 → 微服务设计 → 服务治理
架构层：  设计模式 → 系统架构 → 业务场景 → 项目演进
三高架构：高性能 → 高并发 → 高可用
研发效能：测试工程 → DevOps → 工程效率
运维保障：实战手册 → 云原生 → 可观测性 → 应用安全
新兴层：  IoT → AI → 大数据 → Flink → 音视频
面试：    interview/ 各专题汇总复习
```

---

## 文档约定

- 文件命名：`数字_主题.md`，数字前缀决定侧边栏顺序，全部使用下划线分隔
- 模块入口：每个模块的 `0_overview.md` 为总览页，标题统一为「X 总览」（X 为 `site.js` 中的模块名，西文名后加空格，如「JVM 总览」「关系数据库总览」）（模块简介 + 导航表 + 推荐阅读路径 + 关联模块），正文从 1 号开始；导航表统一写 `<ModuleNav />`，由各文章的 frontmatter `description` 自动生成，不再手写
- 文章 frontmatter：每篇文章开头写一行 `description`（覆盖内容，「、」或「 / 」分隔的要点，15–60 字，不加逗号与句号；总览页不写，题单页 `99_interview` 统一写「X 方向题目清单」，不受 15 字下限约束），供总览页导航表与网页 meta 使用，`docs:check` 会检查字数与标点；侧边栏、导航表中的显示名取 `# 标题`；若标题以所在分组名开头，侧边栏自动去掉该前缀（如 MySQL 组内「MySQL 索引」显示为「索引」），H1 本身保持完整（用于页面标题与搜索）；标题不加「专项 - 」之类的修饰前缀，概述类页面统一叫「概览」
- 面试题：题目和答案只写在 `docs/interview/` 的答案页（H1「X 面试题解答」，分组 `##` + 题目 `### Q<n>：`）；模块内 `99_interview.md`（H1「高频面试题」）不手写题目，只放 `<InterviewList page="15_mq" />`，构建时从答案页自动生成可点击的题单（一页对应多个模块时加 `groups="1-10"` 取部分分组）；答案页与模块一一对应（Java、Vert.x 与 Quarkus、业务场景各两页，项目演进共用项目难点与亮点页的「项目演进串讲」分组），文件编号按导航分组与模块顺序排列，首页面试题解卡片与侧边栏都按这个顺序显示
- 答案页写法（简洁口语化，每题 8–12 行）：`**一句话**：` 大白话结论 → 3–5 条一行要点（术语后跟一句通俗解释）→ 至多一张小对比表 → 可选 `**常见坑**：` 1–2 条 → `→ 详见` 链接正文；对比类题目（「A 和 B 的区别」）表格是答案主体时，可写成「一句话 → 对比表 → 要点」，要点接着表格补充；JEP 编号、版本沿革、边界细节留在正文，不写进答案页；例外：项目难点与亮点页（`22_scenario_highlights`）用「一句话 / 背景问题 / 方案要点 / 可量化的效果 / 追问」五段式，每题约 20 行
- 站点目录：除文章本身外，所有配置只在 `docs/.vitepress/site.js` 维护（模块、分组、名称、侧边栏分组、子目录、答案页对应关系、首页推荐博客 / 页脚）；侧边栏、总览页导航卡片和首页都由它与文章自动生成，不在其他文件重复维护；唯一例外是顶部菜单把哪些分组并在一起（`docs/.vitepress/config.mts` 的 `MENUS`）
- 站点框架：VitePress 默认主题加少量定制，代码都在 `docs/.vitepress/`：`config.mts`（侧边栏、导航、题单 / 学习路线 / 本篇相关面试题的数据、旧地址跳转、中文搜索）、`theme/`（组件与样式 `custom.css`）、`homeStats.js`（首页统计）、`slugify.js`（标题锚点规则，与 VitePress 渲染的 id 一致）、`search.ts`（本地搜索的中文分词）；组件的数据经虚拟模块 `virtual:site-data/*` 提供；静态资源（logo、图标）在 `docs/public/`
- 分组侧边栏：篇数较多的模块（interview / java / jvm / spring / spring-boot / scenario / patterns / nosql / cache / distributed / service-governance / cloud-native / testing），以及带实验篇的 high-perf（1–11 号原理篇不分组，12 号起归入「实战实验」）、high-con（1–8 号原理篇不分组，9 号起归入「实战实验」）与 high-avail（1–11 号原理篇不分组，12 号起归入「实战实验」）在 `site.js` 对应模块的 `sidebar` 字段里写每组的起始编号 `from`，编号 ≥ `from` 的文章自动归入该组，组内编号可以不连续，不写 `text` 的分组（如 messaging 的 `{from: 9}`）表示从该编号起恢复平铺（`0_overview`、90 号以后的附录与 `99_interview` 不分组；interview 另用 `stripSuffix` 去掉标题末尾的「面试题解答」）；ai / algorithms / database / handbook / iot / java-frameworks 按子目录自动分组（iot 的 `4_practice` 里 7 号是设备指令下发，设备影子的实现篇同号续接为 `7_shadow`，8–9 号预留给 OTA、规则引擎在 Conduit 的实现篇），子目录在 `subdirs` 登记
- 子目录名称：子目录的中文名登记在模块的 `subdirs` 字段，用作侧边栏分组名；新增子目录时同步添加，否则不会成为侧边栏分组
- 首页：`docs/index.md`（`layout: page`，正文只有 `<HomeEditorial />`，杂志式 Bento 首页），实现在 `.vitepress/theme/components/home/HomeEditorial.vue`；内容全部来自 `site.js`（模块、分组、推荐博客、页脚）与文章（开发总结速查取答案页的标题与 description）；文章数 / 题数 / 答案页数 / SVG 数由 `.vitepress/homeStats.js` 在构建时自动统计；分组配色按分组数量从品牌渐变自动取色
- 模块边界：同一主题只保留一个主文档，其他模块用一句话概括 + 链接，不重复展开；三高模块写系统级策略，具体技术细节链接到 cache / database / messaging / jvm 等模块
- 文件夹命名：全小写，多单词使用连字符（kebab-case），如 `cloud-native`、`spring-boot`
- 图片存放：`docs/assets/<模块名>/`
- 提示框：带标题的用容器写法 `::: warning 待补充` … `:::`（类型 tip / warning / danger / info）；`> [!tip]` 只能单独成行、不能在同一行写标题，否则不渲染；待补充内容用 `::: warning 待补充`
- 文章开头（H1 之后）只有两样：一行前置阅读引用 `> 前置阅读：[A](..)、[B](..)`（只放链接，最多 3 个，不加括号说明，没有可省略），以及最多 2 句、约 60–90 字的引言（是什么 + 「本篇讲 A、B、C，基线为 X」，版本只写主版本号）；不写「本篇目标」（讲什么交给 frontmatter `description` 和右侧目录），「某某内容见哪里」的指路句放进对应章节或小结，开头不放提示框；总览页开头同理：最多 2 句引言 + 一行「**版本基线（年月）**：A x、B y」（不写发布日期与许可证），定位、分工、示例说明放进后面的章节；参考资料统一放在文末 `## 参考资料` 小节（位于 `## 小结` 之后、「> 下一篇」导航行之前）
- 改动同步：改名、搬家、调整分组或删除文章时，在同一次改动里同步所有引用——站内链接（地址与链接文字）、旧地址跳转（`site.js` 的 `REDIRECTS`）、`site.js` 的模块 / 子目录 / `ROUTES` / `BASELINE`、首页、答案页与题单（含 `groups=` 范围与题号引用）、术语表、学习路线、总览页的分组说明与阅读路径、「下一篇」导航、本文件的结构说明；提交前全站搜索旧名称与旧路径确认没有残留；`docs:check` 会检查链接文字与目标标题是否对得上、跳转表是否指向现有文章
- 站点部署：GitHub Actions → `.github/workflows/deploy-docs.yml`
- 规范文件同步：`CLAUDE.md` 与 `AGENTS.md` 内容保持完全一致（AGENTS.md 供其他 AI 编码工具读取），修改其中一个时必须同步更新另一个

## 目录维护

站点有哪些模块、怎么分组、叫什么名字，统一在 `docs/.vitepress/site.js` 配置；模块里有哪些文章、什么顺序、导航表里写什么，由 Markdown 文件本身决定。

### 新增一篇文章（只改 1 处）

在模块目录（或其子目录）里新建一个 `.md`，编号接在已有文章之后：

```markdown
---
description: 要点一、要点二、要点三
---

# 文章标题
```

侧边栏、总览页导航卡片（`<ModuleNav />`）、首页文章数会自动更新，无需改任何配置。开发服务器下新增文件需重启后才出现在侧边栏和导航表中。

### 数据来源

| 数据 | 来源 | 作用在哪里 |
|------|------|------------|
| 分组 `name` / `tagline` | `site.js` | 首页分组卡片的名称与标语、合并菜单（工程运维、专题）里的分段名 |
| 模块 `name` | `site.js` | 首页、顶部菜单下拉中的模块名 |
| 模块 `nav`（可选） | `site.js` | 导航栏短名，不写则用 `name` |
| 模块 `dir` | `site.js` | 对应 `docs/` 下的目录，入口固定为 `<dir>/0_overview.md` |
| 模块 `desc` / `stub` | `site.js` | 首页分组卡片中的模块简介与「编写中」徽标 |
| 模块 `sidebar`（可选） | `site.js` | 侧边栏分组，每组只写起始编号 `from` |
| 模块 `subdirs`（可选） | `site.js` | 子目录分组：中文名、组内分段 |
| 侧边栏分组展开 | 自动 | 所有分组默认收起，只展开当前页面所在的分组 |
| 侧边栏条目文字与顺序 | Markdown 文件 | 第一个 `# 标题`（以分组名开头时自动去掉该前缀）；顺序取文件名数字前缀 |
| 面试题解「对应题目清单」 | `site.js` | 模块的 `interview` 字段（本模块题单对应的答案页） |
| 模块题单（`99_interview`） | 答案页 | `<InterviewList page="…" />` 读取答案页的分组与题目自动生成 |
| 总览页导航表「覆盖内容」 | Markdown 文件 | frontmatter `description` |
| 文章末尾「本篇相关面试题」 | 答案页 | 构建时从每道题的「→ 详见」链接反推，写入被引用文章 frontmatter 的 `relatedQuestions`，由主题 Layout 的 `doc-after` 插槽渲染，不改文章 |
| 文章数 / 题数 / 答案页数 / SVG 数 | `.vitepress/homeStats.js` | 构建时扫描 `docs/` 自动统计，首页使用 |
| 首页推荐博客、页脚 | `site.js` 的 `REFS` / `FOOTER` | 首页 |
| 版本基线 | `site.js` 的 `BASELINE` | `interview/92_versions`（`<VersionBaseline />`）；`docs:check` 据此检查总览页「版本基线」行与引言「基线为」句 |
| 学习路线 | `site.js` 的 `ROUTES` | `interview/91_routes`（`<LearningRoutes />`），文章标题与简介取文章 H1 与 `description` |

### 操作步骤

| 我想… | 要改哪里 |
|------|----------|
| 新增一篇文章 | 只新建 `.md`（`description` + `# 标题`，编号接在已有文章之后） |
| 新开一个侧边栏分组 | 在 `site.js` 该模块的 `sidebar` 加一项 `{text, from}` |
| 新增子目录 | 在 `site.js` 该模块的 `subdirs` 登记中文名，否则不会成为侧边栏分组 |
| 新增一个模块 | 新建 `docs/<dir>/0_overview.md`（导航表写 `<ModuleNav />`），在 `site.js` 对应分组加一条（`name` / `dir` / `desc`）；本文件的「项目结构」「模块索引」仅为概览，以 `site.js` 为准 |
| 模块改名 | 改 `site.js` 的 `name`（导航短名改 `nav`）；总览页 `0_overview.md` 的 `# 标题`属于文章内容，按需同步 |
| 文章改名或搬家 | 改标题或 `git mv` 文件；搬家时在 `site.js` 的 `REDIRECTS` 加「旧路径 → 新路径」；再按「改动同步」逐项改引用，`docs:check` 通过后才算完成 |
| 新增答案页 | 在 `docs/interview/` 新建并编号（带 `description`，H1「X 面试题解答」），在 `site.js` 对应模块的 `interview` 字段加上该文件名；模块的 `99_interview.md` 写 `<InterviewList page="文件名" />`；如需新分组，改 `site.js` 中 `SUMMARY.sidebar` |
| 调整首页推荐博客 / 页脚 | 改 `site.js` 的 `REFS` / `FOOTER` |
| 升级版本基线 | 先改 `site.js` 的 `BASELINE`，再按 `docs:check` 列出的不一致处逐一修改；有意写其他版本的登记到 `exceptions` |
| 调整学习路线 | 改 `site.js` 的 `ROUTES`（阶段里只写文章路径，`docs:check` 会报出不存在的路径） |
| 新增一个分组（方向） | `site.js` 的 `GROUPS` 加一项，配色自动生成；在 `config.mts` 的 `MENUS` 里把它放进一个顶部菜单（漏放时构建会输出 `[nav]` 警告）；面试题解的 `SUMMARY.sidebar` 同步加同名分组 |

构建时若有文章缺少 `description`，控制台会输出 `[module-nav]` 警告并列出文件。

改完后执行 `npm run docs:build`，再执行 `npm run docs:check`（SVG 规范、文章规范、站内链接与锚点，脚本在 `scripts/`）；两者都通过才算完成，CI 也会在部署前跑同样的检查，不通过不会部署。

## 画图规范

- **禁止**在 Markdown 代码块（` ``` `）内用 ASCII 字符画流程图、时序图、架构图
- **必须**输出 SVG 文件，保存到 `docs/assets/<模块名>/`，Markdown 用 `![描述](../assets/xxx/yyy.svg)` 引用
- SVG 必须携带 CSS 变量，同时支持亮色/暗色主题：

```css
:root {
  --fg:#1a1a2e; --muted:#6b7280; --bg:#f8f9fc; --card:#ffffff; --border:#e2e8f0;
  --p:#6366f1;  --b:#0284c7;    --g:#059669;   --y:#d97706;   --r:#dc2626;
}
:root[data-theme="dark"] {
  --fg:#e5e7eb; --muted:#9ca3af; --bg:#1a1a2e; --card:#252540; --border:#3a3a5c;
  --p:#818cf8;  --b:#38bdf8;    --g:#34d399;   --y:#fbbf24;   --r:#f87171;
}
@media (prefers-color-scheme: dark) {
  :root { /* 同 dark 值 */ }
}
```

- 已有的旧图不强制改动，除非明确要求

## SVG 绘图质量规范

> 以下规范适用于所有新绘制的 SVG，修改已有 SVG 时同样需遵守。

### 文字间距

- **文字基线距所在 `<rect>` 底边 ≥ 12px**（`<text>` 的 `y` 属性是基线，下行字母还会向下延伸约 3px）
- 同一 `<rect>` 内多行文字，最后一行基线必须满足上述要求
- 违例示例：`<rect y="100" height="30"/>` + `<text y="130">`（基线恰好在底边，无留白）

### 箭头首尾贴框

- **起点贴源框边**（距源框边 0px，线尾与框线相接）
- **终点距目标框边 2px**（`markerWidth=7` + `refX=6` 时箭头尖端超出端点约 1px，尖端恰好触到框线）；**不得穿入框内，也不得留出可见空隙（>5px）**
- 同时适用于 `<line>` 和 `<path>` 元素：
  - `<line>` 修改 `x1/y1`（起点）与 `x2/y2`（终点）
  - `<path>` 修改 `d` 属性中首/末坐标
- 斜向箭头同理：两端沿线方向延伸至框缘（终点留 2px）

### 框线不重叠

- **兄弟 `<rect>` 元素之间间距 ≥ 8px**（同行或同列布局均适用）
- 验证方式：`rect1.x + rect1.width + 8 ≤ rect2.x`（水平方向）

### 比例合理

- **含 2 行及以上文字的 `<rect>` 高度 ≥ 60px**
- 层级图中各层高度应与内容量相称；同组兄弟层最矮不应低于最高的 50%

### 留白一致

- **viewBox 上下留白差值 ≤ 10px**（上留白 = 第一个元素 `y`；下留白 = `viewBox height - 末尾元素底边`）
- 顶部空白 > 30px 时须添加图表标题（`<text>` 居中，`font-weight="700"`，`font-size="14"`）
- 推荐留白：上 20px、下 20px；有标题时上留白约 10px（标题占用剩余空间）

### 标签不压线

- **箭头旁的文字标注必须完全在箭头线上方或下方，不得与箭头线交叉**
- 水平箭头标注：标注 `y` ≤ 箭头 `y1 - 3`（放在线上方）或 ≥ 箭头 `y1 + font-size + 3`（放在线下方）

### 模块间距均匀

- **同一 SVG 中各层/组之间的间距（含箭头区域）应保持一致，最大间距差值 ≤ 8px**
- 间距定义：上一层底边 → 下一层顶边的距离
- 违例示例：层A→层B 间距 58px，层B→层C 间距 38px（差值 20px）
- 修正方式：统一为相同间距（如均取 46px），同步调整各层 y 坐标

### 层内布局：标题居中 + 内容对称分布

- **层/卡片的标题（tag）使用 `text-anchor="middle"` 水平居中**，x 取层宽中心
- **层内文本内容按列对称分布**，避免全部堆在左侧造成右侧大片留白：
  - 2 条内容：左列 x ≈ 层宽 1/4，右列 x ≈ 层宽 3/4，均使用 `text-anchor="middle"`
  - 3 条内容：前两条左右各占 1/4 和 3/4，第三条居中（x = 层宽 1/2）
  - 4 条及以上：均分为 2 × 2 网格，各列 x 取对应四等分位置
- 列中心 x 计算参考（rect.x=10, width=660）：左列 x=170，右列 x=510，中列 x=340

### 箭头线身可见

- **连接两个元素的箭头必须有可见的线段身体，不能仅有箭头头部**
- 要求：箭头所在间距（上层底边 → 下层顶边）**≥ 30px**，确保线身长度 ≥ 18px
- 线段端点规则：`y1 = 上层底边`，`y2 = 下层顶边 - 2`（结合"箭头首尾贴框"规范）
- 违例示例：层间距 16px → 线身仅 10px，视觉上只见箭头头部
- 修正方式：增大层间距至 30px，同步下移后续层的 `y` 坐标及文字坐标，并更新 viewBox 高度

### 行内左右分列：右侧文字不溢出

- **同一 `<rect>` 内左右并排的文字，右侧列必须使用 `text-anchor="end"`，x 取 `rect.x + rect.width - 10`**
- 适用场景：层/行内左侧放标题+副标题，右侧放描述（典型如 DDD 分层图）
- 违例示例：`<rect x="20" width="520"/>` + `<text x="380">长描述文字</text>`（文字可延伸到 580，超出 viewBox）
- 修正方式：`<text x="530" text-anchor="end">长描述文字</text>`（530 = 20 + 520 − 10）

### 自动校验

新绘制或修改 SVG 后，运行校验脚本自检（可传目录或单个文件，缺省扫描全部）：

```bash
python scripts/svg_lint.py docs/assets/<模块名>/<文件名>.svg
```

脚本按下方审查清单做机械检查；估宽为近似值，临界告警需人工复核。

### 箭头 marker 定义

- `<marker>` 必须同时定义 `refX` 与 `refY`，且 **`refY = markerHeight / 2`**（缺 refY 或不居中会导致箭头头垂直错位，视觉呈"哑铃/T 字"形）
- 标准模板：`<marker markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">`

### 审查清单（修改 SVG 后自检）

```
□ marker 定义含 refX 与 refY，且 refY = markerHeight / 2
□ 每个 <rect> 内所有 <text> 基线距底边 ≥ 12px
□ 箭头起点贴源框边（0px）、终点距目标框边 2px（尖端触框），不穿入框内也无可见空隙
□ 所有同行/同列 <rect> 之间间距 ≥ 8px，无重叠
□ 含多行文字的 <rect> 高度 ≥ 60px
□ viewBox 上下留白差值 ≤ 10px
□ 箭头标注文字不与箭头线交叉，且水平居中于线段中点（贴线上方或下方）
□ 框宽须容纳最长一行文字（估宽 ≈ CJK×字号 + ASCII×0.55字号），文字不得压到框线
□ 层级图各层之间间距差值 ≤ 8px（无大片留白）
□ 层内文本均匀分布，无单侧大面积空白
□ 行内右侧描述文字使用 text-anchor="end"，不超出 rect 右边界
□ 箭头所在层间距 ≥ 30px，线身长度 ≥ 18px，不能只有箭头头部
```
