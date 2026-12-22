# Java Doc

**Java Backend Technology Knowledge Base**

A personal technical documentation site built with [VitePress](https://vitepress.dev/), systematically covering backend development, distributed systems, cloud-native, and emerging technologies.

🌐 **Live Site**: [java-doc on GitHub Pages](https://clarence404.github.io/java-doc/)

---

## Coverage

| Nav Group | Modules |
|-----------|---------|
| **面试题解** | Java / JVM / DB / Cache / MQ / 分布式 / 三高 / IoT / AI 等各方向高频题解答 |
| **基础体系** | Java / JVM / 数据结构与算法 / 操作系统 / 网络协议 |
| **框架生态** | Spring / Spring Boot / Netty / Vert.x 与 Quarkus（选读） |
| **数据存储** | 关系数据库 / NoSQL / Redis 与缓存 / 消息队列 |
| **分布式** | 分布式基础 / 微服务设计 / 服务治理 |
| **架构设计** | 设计模式 / 系统架构 / 业务场景 / 项目演进 |
| **三高架构** | 高性能 / 高并发 / 高可用 |
| **研发效能** | 测试工程 / DevOps / 工程效率 |
| **运维保障** | 实战手册 / 云原生 / 可观测性 / 应用安全 |
| **物联网** | IoT |
| **AI 应用** | AI（大模型基础 / RAG / Agent / MCP / Spring AI / LangChain4j / 应用实战） |
| **数据计算** | 大数据 / Flink / 音视频 |

---

## Project Structure

```
java-doc/
├── docs/
│   ├── .vitepress/         # VitePress 配置与主题
│   │   ├── site.js         # 站点唯一数据源：模块、分组、侧边栏、跳转、学习路线、首页推荐
│   │   ├── config.mts      # 读取 site.js，生成导航 / 侧边栏 / 题单等数据、旧地址跳转、中文搜索
│   │   ├── theme/          # 组件（首页、ModuleNav、InterviewList 等）与样式 custom.css
│   │   ├── homeStats.js    # 首页统计（文章数 / 题数 / SVG 数）
│   │   ├── slugify.js      # 标题锚点规则
│   │   └── search.ts       # 本地搜索的中文分词
│   ├── public/             # 静态资源（logo、图标）
│   ├── ai/                 # AI：大模型基础 / RAG / Agent / MCP / Spring AI / LangChain4j / 应用实战
│   ├── algorithms/         # 数据结构与算法（复杂度 / 数据结构 / 基础算法 / 算法技巧 / 刷题实战）
│   ├── architecture/       # 系统架构 / DDD / 幂等 / 对象存储 / 分布式文件系统 / 权限系统
│   ├── big-data/           # 大数据：数仓建模 / Spark / 数据湖 / 数据集成 / 调度 / OLAP / 数据治理 / 实时数仓
│   ├── cache/              # Redis / Redisson / Caffeine / 多级缓存 / 缓存一致性
│   ├── cloud-native/       # Linux / Docker / Kubernetes / Helm / Argo CD / IaC / VPS
│   ├── database/           # 关系数据库：原理与选型 / MySQL / PostgreSQL / 工程实践（分库分表、Schema 变更、备份恢复、CDC）
│   ├── devops/             # Git 工作流 / CI/CD / Code Review / 开发规范 / 发布策略
│   ├── distributed/        # 分布式理论 / 一致性哈希 / 分布式 ID / 锁 / 事务 / 会话 / 调度与工作流
│   ├── engineering/        # 工程效率：构建工具 / 开发工具 / 代码质量 / Arthas 诊断 / 依赖治理 / API 规范
│   ├── flink/              # Flink：DataStream / 窗口 / 状态与容错 / SQL / CDC / 部署调优
│   ├── handbook/           # 实战手册：命令速查 / 线上故障案例
│   ├── high-avail/         # 高可用：SLA / 冗余切换 / 限流熔断降级 / 多活容灾 / 优雅上下线 / 混沌工程
│   ├── high-con/           # 高并发：水平扩展 / 缓存架构 / 削峰 / 数据层扩展 / 热点 / 容量规划
│   ├── high-perf/          # 高性能：指标 / 方法论 / JMH / 池化与异步 / IO 与数据库优化 / Profiler
│   ├── interview/          # 面试题解：各方向答案页 / 术语表 / 学习路线 / 版本基线
│   ├── iot/                # 物联网：协议 / 平台选型 / 接入与安全 / 物模型 / 遥测 / 设备影子 / OTA / Conduit 实战
│   ├── java/               # Java：语言机制 / IO / 集合 / 并发 / 版本特性
│   ├── java-frameworks/    # Vert.x 与 Quarkus（选读）
│   ├── jvm/                # JVM：内存结构 / 类加载 / GC / JIT / 调优 / 诊断
│   ├── media/              # 音视频：编码与封装 / FFmpeg / 流媒体 / WebRTC / 直播 / 点播
│   ├── messaging/          # 消息队列：Kafka / RocketMQ / RabbitMQ / Pulsar / 选型
│   ├── microservices/      # 微服务设计：拆分 / 设计模式 / 通信与契约 / 调用顺序性
│   ├── netty/              # Netty：IO 模型 / Reactor / ByteBuf / 编解码 / 心跳 / WebSocket / SSE
│   ├── nosql/              # NoSQL：键值与嵌入式 / MongoDB / 列式与 OLAP / 时序 / 图 / 搜索与 Elasticsearch
│   ├── observability/      # 可观测性：日志 / 指标与 PromQL / 链路追踪 / 告警 / OpenTelemetry / 持续剖析
│   ├── os/                 # 操作系统：进程线程 / 系统调用 / 内存与 Page Cache / CPU 缓存 / IPC / 文件 IO
│   ├── patterns/           # 设计模式：23 种 GoF 模式
│   ├── project/            # 项目演进：以订单服务为例，从单体到分布式
│   ├── protocols/          # 网络协议：TCP/UDP / HTTP / TLS / DNS / RPC / 数据库 / 邮件 / 文件
│   ├── scenario/           # 业务场景：交易资金 / 营销活动 / 内容社交 / 通用能力 / 海量数据
│   ├── security/           # 应用安全：认证授权 / API 安全 / 数据安全 / 漏洞防护 / 零信任
│   ├── service-governance/ # 服务治理：Spring Cloud / Dubbo / 服务网格
│   ├── spring/             # Spring Framework：IoC / AOP / 事务 / MVC / WebFlux / Security / Batch
│   ├── spring-boot/        # Spring Boot：自动配置 / Web / 数据访问 / 中间件 / 测试 / 版本演进
│   └── testing/            # 测试工程：JUnit 6 / AssertJ / Mockito / TDD / 集成与契约 / 性能与 E2E
├── scripts/                # 质量检查脚本（SVG 规范 / 文章规范 / 站内链接与锚点）
├── .github/
│   └── workflows/
│       └── deploy-docs.yml # GitHub Pages 自动部署
├── CLAUDE.md / AGENTS.md   # AI 协作规范与项目约定
└── package.json
```

---

## Getting Started

**Requirements:** Node.js >= 22.18.0 (the repository's `.nvmrc` pins the CI baseline)

```bash
# Install dependencies
npm install --legacy-peer-deps

# Start dev server
npm run docs:dev
```

Visit [http://localhost:1000/java-doc/](http://localhost:1000/java-doc/)

---

## Build & Deploy

```bash
# Production build
npm run docs:build

# Quality check (SVG rules, content conventions, internal links & anchors)
npm run docs:check
```

Deployment is automated via GitHub Actions on every push to `main`: the site is built and checked first, then published through the official GitHub Pages artifact workflow.

---

> "Practice is the sole criterion for testing truth."
