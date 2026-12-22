// 站点目录：模块、分组与命名的唯一数据源（纯数据，config.js 与首页组件共用）
//
// 由这里自动生成：
//   - 导航栏（分组下拉 / 平铺两种风格）
//   - 面包屑名称（模块目录与 subdirs 子目录）
//   - 侧边栏（按目录自动读取；sidebar 按起始编号分组；subdirs 让子目录成为分组）
//   - 首页（模块的 name / desc / stub，分组的 name / tagline），以及首页的推荐博客、页脚
//   - 面试题解：答案页的分组（SUMMARY.sidebar）与「对应题目清单」（模块的 interview 字段）
//
// 新增模块：在所属分组的 modules 中加一项，dir 为 docs/ 下的目录名，入口页为 <dir>/0_overview.md
// 模块字段：
//   name     正式名称（面包屑、首页、平铺导航）
//   nav      导航栏短名，可选，不写则用 name
//   dir      docs/ 下的目录名
//   desc     首页星表中的一行简介
//   stub     首页模块名旁的徽标文字（如「编写中」「选读」），可选
//   sidebar  按起始编号分组的侧边栏，可选：[{text, from}]，编号 ≥ from 的文章归入该组（0_overview 与 90 号以后的附录、99_interview 不分组）
//   interview 本模块 99_interview 题单的答案页（docs/interview/ 下的文件名），用于面试题解导航表的「对应题目清单」列；
//            题单页本身写 <InterviewList page="15_mq" />，由答案页自动生成（一页对应多个模块时加 groups="1-10"）
//   subdirs  子目录分组，可选：{'1_mysql': 'MySQL'} 或 {'1_mysql': {title, sidebar?}}；title 同时用于面包屑

// 面试题解（导航栏第一项，不参与首页的分组卡片）
export const SUMMARY = {
    name: '面试题解',
    dir: 'interview',
    stripSuffix: '面试题解答',
    sidebar: [
        {text: '基础体系', from: 1},
        {text: '框架生态', from: 7},
        {text: '数据存储', from: 12},
        {text: '分布式', from: 16},
        {text: '架构设计', from: 19},
        {text: '三高架构', from: 23},
        {text: '研发效能', from: 26},
        {text: '运维保障', from: 29},
        {text: '物联网', from: 33},
        {text: 'AI 应用', from: 34},
        {text: '数据计算', from: 35},
    ],
};

export const GROUPS = [
    {
        name: '基础体系', tagline: '语言、运行时、算法、操作系统与网络，后端的地基', modules: [
            {
                name: 'Java', dir: 'java', interview: ['1_java', '2_concurrent'],
                desc: '语言机制 / 集合 / IO / 并发（JMM、锁、线程池、CompletableFuture、虚拟线程）/ 版本特性',
                sidebar: [
                    {text: '综合', from: 1},
                    {text: '语言机制', from: 10},
                    {text: '核心类库', from: 17},
                    {text: '并发', from: 22},
                ],
            },
            {
                name: 'JVM', dir: 'jvm', interview: ['3_jvm'],
                desc: '内存结构 / 类加载 / 字节码执行 / GC 原理与收集器 / JIT / GC 调优 / 诊断与故障排查',
                sidebar: [
                    {text: '运行时', from: 1},
                    {text: '垃圾回收', from: 4},
                    {text: '编译与诊断', from: 7},
                ],
            },
            {
                name: '数据结构与算法', nav: '算法', dir: 'algorithms', interview: ['4_algorithms'],
                desc: '复杂度 / 数据结构 / 基础算法 / 算法技巧 / 刷题实战',
                subdirs: {'1_data_structures': '数据结构', '2_algorithms': '基础算法', '3_patterns': '算法技巧', '4_practice': '刷题实战'},
            },
            {name: '操作系统', dir: 'os', interview: ['5_computer_os'], desc: '进程线程与协程 / 用户态与系统调用 / 内存与 Page Cache / CPU 缓存与伪共享 / Load / 进程间通信 / 文件与磁盘 IO'},
            {name: '网络协议', dir: 'protocols', interview: ['6_network'], desc: 'TCP/UDP / HTTP / HTTPS 与 TLS / DNS / RPC / 数据库、邮件、文件协议'},
        ],
    },
    {
        name: '框架生态', tagline: 'Spring 全家桶、网络框架，以及选读的 Vert.x 与 Quarkus', modules: [
            {
                name: 'Spring', dir: 'spring', interview: ['7_spring'],
                desc: 'IoC / AOP / 事务 / MVC / WebFlux / Cache / Retry / 事件 / Security / Batch 与 Integration',
                sidebar: [
                    {text: '核心特性', from: 1},
                    {text: '常用组件', from: 5},
                    {text: '响应式 Web', from: 8},
                    {text: '安全', from: 9},
                    {text: '批处理与集成', from: 14},
                ],
            },
            {
                name: 'Spring Boot', dir: 'spring-boot', interview: ['8_spring_boot'],
                desc: '自动配置 / 配置管理 / Web / 数据访问与 Flyway / 中间件集成 / 异步与定时 / 接口文档 / 自定义 Starter / 日志 / 测试 / Actuator / 版本演进 / 启动优化',
                sidebar: [
                    {text: '开发基础', from: 1},
                    {text: '功能集成', from: 6},
                    {text: '测试与运维', from: 10},
                    {text: '扩展与演进', from: 12},
                ],
            },
            {name: 'Netty', dir: 'netty', interview: ['9_netty'], desc: 'IO 模型 / Reactor / Channel 与 Pipeline / ByteBuf / 粘包拆包与私有协议 / 心跳 / WebSocket / SSE / 生产调优'},
            {
                name: 'Vert.x 与 Quarkus', dir: 'java-frameworks', interview: ['10_vertx', '11_quarkus'],
                desc: 'Spring 体系之外的选型参考：Event Loop / Event Bus / 响应式数据访问 / 构建期增强 / 原生镜像 / Spring 迁移 / 其他框架', stub: '选读',
                subdirs: {'1_vertx': 'Vert.x', '2_quarkus': 'Quarkus'},
            },
        ],
    },
    {
        name: '数据存储', tagline: '关系型、NoSQL、缓存与消息中间件', modules: [
            {
                name: '关系数据库', dir: 'database', interview: ['12_db'],
                desc: '存储引擎与选型 / MySQL / PostgreSQL / MariaDB、国产库与分布式数据库 / 工程实践：JDBC 驱动、连接池、ORM、分库分表、Schema 变更、监控诊断、备份恢复、CDC',
                subdirs: {
                    '0_fundamentals': '原理与选型',
                    '1_mysql': {title: 'MySQL', sidebar: [{text: '核心原理', from: 1}, {text: '生产实践', from: 7}]},
                    '2_postgresql': 'PostgreSQL',
                    '3_relational': '其他关系库',
                    '4_practice': {title: '工程实践', sidebar: [{text: '应用接入', from: 1}, {text: '扩展与变更', from: 4}, {text: '运维与同步', from: 6}]},
                },
            },
            {
                name: 'NoSQL', dir: 'nosql', interview: ['13_nosql'],
                desc: '键值与嵌入式 / MongoDB / HBase、ClickHouse、Doris / 时序 / 图 / 搜索与 Elasticsearch',
                sidebar: [
                    {text: '键值与嵌入式', from: 1},
                    {text: '文档数据库', from: 3},
                    {text: '列式与 OLAP', from: 5},
                    {text: '时序数据库', from: 8},
                    {text: '图数据库', from: 11},
                    {text: '搜索与 Elasticsearch', from: 13},
                ],
            },
            {
                name: 'Redis 与缓存', dir: 'cache', interview: ['14_cache'],
                desc: 'Redis / Redisson / Caffeine / 两级缓存 / JetCache / 缓存一致性 / 缓存最佳实践',
                sidebar: [
                    {text: 'Redis 原理', from: 1},
                    {text: 'Redis 应用', from: 4},
                    {text: '本地与多级缓存', from: 7},
                    {text: '一致性与规范', from: 10},
                ],
            },
            {
                name: '消息队列', dir: 'messaging', interview: ['15_mq'],
                desc: '可靠性与幂等 / 顺序与积压 / Kafka / RocketMQ / RabbitMQ / Pulsar / 选型',
                // 基础篇在前不分组；每种 MQ 一组（架构 + 生产与消费）；9 号起（Pulsar 与其他 MQ、选型）恢复平铺
                sidebar: [
                    {text: 'Kafka', from: 2},
                    {text: 'RocketMQ', from: 5},
                    {text: 'RabbitMQ', from: 7},
                    {from: 9},
                ],
            },
        ],
    },
    {
        name: '分布式', tagline: '分布式理论与机制、微服务拆分与 Spring Cloud 落地', modules: [
            {
                name: '分布式基础', dir: 'distributed', interview: ['16_distributed'],
                desc: 'CAP / Raft / 一致性哈希 / 分布式 ID / 分布式锁 / 分布式事务 / 会话 / 调度与工作流',
                sidebar: [
                    {text: '理论', from: 1},
                    {text: '协调与一致性', from: 3},
                    {text: '会话与任务', from: 6},
                ],
            },
            {name: '微服务设计', dir: 'microservices', interview: ['17_microservices'], desc: '从单体到微服务 / 服务拆分 / 设计模式 / 服务间通信与契约 / 调用顺序性'},
            {
                name: '服务治理', dir: 'service-governance', interview: ['18_service_governance'],
                desc: '注册发现 / API 网关 / 服务调用 / 配置中心 / 流量治理 / Spring Cloud Alibaba / Stream / Dubbo / 服务网格',
                sidebar: [
                    {text: 'Spring Cloud 主线', from: 1},
                    {text: 'Dubbo 与服务网格', from: 8},
                ],
            },
        ],
    },
    {
        name: '架构设计', tagline: '从代码设计到架构落地', modules: [
            {
                name: '设计模式', dir: 'patterns', interview: ['19_patterns'],
                desc: 'GoF 23 种模式，结合 JDK / Spring 源码',
                sidebar: [
                    {text: '创建型', from: 1},
                    {text: '结构型', from: 6},
                    {text: '行为型', from: 13},
                ],
            },
            {name: '系统架构', dir: 'architecture', interview: ['20_architecture'], desc: '架构模式 / DDD / 工程结构与分包 / 幂等 / 冷热分离 / 对象存储 / 分布式文件系统 / 权限系统 / 主数据'},
            {
                name: '业务场景', dir: 'scenario', interview: ['21_scenario', '22_scenario_highlights'],
                desc: '设计方法 / 商品详情 / 购物车 / 优惠券 / 库存 / 票务 / 订单 / 支付 / 售后与退款 / 账户与记账 / 排队与预约 / 秒杀 / 红包 / 抽奖 / 排行榜 / 积分 / Feed 流 / 评论 / 计数 / IM / 通知中心 / 协同编辑 / LBS / 推荐 / 短链 / 搜索 / 大文件上传 / 扫码登录 / 延迟任务 / 风控 / 海量数据',
                sidebar: [
                    {text: '方法论', from: 1},
                    {text: '交易与资金', from: 3},
                    {text: '营销活动', from: 11},
                    {text: '内容与社交', from: 15},
                    {text: '通用能力', from: 21},
                    {text: '海量数据', from: 26},
                ],
            },
            {
                name: '项目演进', dir: 'project', interview: ['22_scenario_highlights'],
                desc: '以订单服务为例，从单体到分布式：工程搭建 / 数据建模 / 缓存 / 异步 / 拆分 / 一致性 / 稳定性 / 发布',
            },
        ],
    },
    {
        name: '三高架构', tagline: '性能、容量与可用性的系统级策略', modules: [
            {name: '高性能', dir: 'high-perf', interview: ['23_high_perf'], sidebar: [{text: '实战实验', from: 12}], desc: '指标 / 方法论 / Profiler / JMH / 池化与异步 / IO 与数据库优化 / JVM 与代码级优化 / 案例 / 四篇实测实验'},
            {name: '高并发', dir: 'high-con', interview: ['24_high_con'], sidebar: [{text: '实战实验', from: 9}], desc: '接入层 / 水平扩展 / 缓存架构 / 削峰 / 数据层扩展 / 热点 / 容量规划 / 四篇实测实验'},
            {name: '高可用', dir: 'high-avail', interview: ['25_high_avail'], sidebar: [{text: '实战实验', from: 12}], desc: 'SLA / 冗余切换 / 负载均衡 / 超时重试 / 熔断降级限流 / 优雅上下线 / 多活容灾 / 混沌工程 / 应急复盘 / 四篇实测实验'},
        ],
    },
    {
        name: '研发效能', tagline: '测试工程、DevOps 与工程效率', modules: [
            {
                name: '测试工程', dir: 'testing', interview: ['26_testing'],
                desc: '测试分层 / JUnit 6 / AssertJ / Mockito / TDD / 集成测试 / Testcontainers / WireMock / 契约测试 / 性能测试 / 接口与 E2E',
                sidebar: [
                    {text: '单元测试', from: 1},
                    {text: '集成与契约', from: 6},
                    {text: '性能与端到端', from: 12},
                ],
            },
            {name: 'DevOps', dir: 'devops', interview: ['27_devops'], desc: 'Git 工作流 / CI/CD / Code Review / 开发规范 / 发布策略 / 制品与环境'},
            {name: '工程效率', dir: 'engineering', interview: ['28_engineering'], desc: '构建工具 / 开发工具 / 代码质量 / Arthas 诊断 / 依赖治理 / API 文档与规范'},
        ],
    },
    {
        name: '运维保障', tagline: '排障手册、云原生、可观测性与安全', modules: [
            {
                name: '实战手册', dir: 'handbook', interview: ['29_handbook'],
                desc: '常用命令速查 / 线上故障案例：现象、排查、根因、修复与预防',
                subdirs: {'1_cheatsheet': '速查表', '2_incidents': '故障案例'},
            },
            {
                name: '云原生', dir: 'cloud-native', interview: ['30_cloud_native'],
                desc: 'Linux / 虚拟化 / Docker / Kubernetes / Gateway API / Helm / Argo CD / 服务网格 / Terraform / Ansible / IaC 实践 / 云平台 / Cloudflare / VPS',
                sidebar: [
                    {text: '操作系统', from: 1},
                    {text: '虚拟化', from: 3},
                    {text: '容器编排', from: 5},
                    {text: 'IaC 基建', from: 11},
                    {text: '云平台', from: 13},
                ],
            },
            {name: '可观测性', dir: 'observability', interview: ['31_observability'], desc: '日志 / 指标与 PromQL / 链路追踪 / 告警 / OpenTelemetry / 持续剖析'},
            {name: '应用安全', dir: 'security', interview: ['32_security'], desc: '认证登录与 MFA / JWT / OAuth2 / OIDC / SSO / RBAC / API 安全 / 数据安全 / 漏洞防护 / 零信任'},
        ],
    },
    {
        // 只有一个模块的分组：导航下拉里列出「总览 + 模块内的各个分组」（见 config.js 的 groupNav），不再只有孤零零一项
        name: '物联网', tagline: '协议、设备接入与平台能力，再到 Conduit 平台实战', modules: [
            {
                name: 'IoT', dir: 'iot', interview: ['33_iot'],
                desc: '协议 / 平台选型 / 边缘计算 / 设备安全与注册 / 网关与子设备 / 海量连接 / 物模型 / 遥测数据链路 / 设备影子 / 指令下发 / OTA / 规则引擎与告警 / Conduit 平台实战',
                subdirs: {'1_basics': '协议与选型', '2_access': '接入与安全', '3_platform': '平台能力', '4_practice': '平台实战'},
            },
        ],
    },
    {
        name: 'AI 应用', tagline: '大模型应用开发：框架、RAG、Agent、MCP，到智能客服实战', modules: [
            {
                name: 'AI', dir: 'ai', interview: ['34_ai'],
                desc: '大模型基础与选型 / Prompt 与 Function Calling / Spring AI / LangChain4j / Embedding 与向量库 / RAG / Agent / MCP / 本地模型与微调 / 评估上线 / AI 编程工具 / AI 应用实战',
                subdirs: {'1_concepts': '基础概念', '2_frameworks': 'Java 框架', '3_integration': '模型接入', '4_core_tech': 'RAG 与向量检索', '5_advanced': 'Agent 与工程化', '6_tools': 'AI 编程工具', '7_practice': 'AI 应用实战'},
            },
        ],
    },
    {
        name: '数据计算', tagline: '大数据与实时计算，以及音视频处理', modules: [
            {name: '大数据', dir: 'big-data', interview: ['35_bigdata'], desc: '数仓建模 / Spark / 数据湖 / 数据集成 / 调度 / OLAP / 数据治理 / 实时数仓'},
            {name: 'Flink', dir: 'flink', interview: ['36_flink'], desc: 'DataStream / 时间与窗口 / 状态与容错 / Flink SQL / CDC / 部署调优'},
            {name: '音视频', dir: 'media', interview: ['37_media'], desc: '编码与封装 / 流媒体协议 / FFmpeg / 流媒体服务器 / WebRTC / 直播 / 点播 / 监控接入'},
        ],
    },
];

// ---------- 首页 ----------

// 首页「延伸阅读」
// 版本基线：全站默认版本的唯一来源。docs:check 对照它检查总览页「版本基线」行与文章引言「基线为」句中的版本写法，
// interview/92_versions 页（<VersionBaseline />）据此生成速查表。升级时先改这里，再按 docs:check 的清单逐处修改
// 版本只写主版本号；版本线本身就带次版本的（如 MySQL 8.4、Netty 4.2、Spring Cloud 2025.1、Kubernetes 1.37）写到次版本
// 多个版本用「 / 」分隔，文章写其中任意一个都算一致；exceptions 登记有意写的其他版本（path 为 docs/ 下的路径前缀）
export const BASELINE = {
    date: '2026 年 10 月',
    versions: [
        {cat: '语言与运行时', name: 'JDK', ver: '21 / 25'},
        {cat: '语言与运行时', name: 'Linux', ver: '6'},
        {cat: '框架', name: 'Spring Framework', ver: '7'},
        {cat: '框架', name: 'Spring Boot', ver: '4'},
        {cat: '框架', name: 'Spring Cloud', ver: '2025.1'},
        {cat: '框架', name: 'Spring Security', ver: '7'},
        {cat: '框架', name: 'Spring AI', ver: '2'},
        {cat: '框架', name: 'Netty', ver: '4.2'},
        {cat: '框架', name: 'Vert.x', ver: '5'},
        {cat: '框架', name: 'Quarkus', ver: '3'},
        {cat: '数据存储', name: 'MySQL', ver: '8.4'},
        {cat: '数据存储', name: 'PostgreSQL', ver: '18'},
        {cat: '数据存储', name: 'Redis', ver: '8'},
        {cat: '数据存储', name: 'Valkey', ver: '9'},
        {cat: '数据存储', name: 'Elasticsearch', ver: '9'},
        {cat: '中间件', name: 'Kafka', ver: '4'},
        {cat: '中间件', name: 'RocketMQ', ver: '5'},
        {cat: '中间件', name: 'RabbitMQ', ver: '4'},
        {cat: '中间件', name: 'Redisson', ver: '4'},
        {cat: '中间件', name: 'Caffeine', ver: '3'},
        {cat: '大数据', name: 'Flink', ver: '2.2'},
        {cat: '大数据', name: 'Spark', ver: '4.2'},
        {cat: '云原生', name: 'Kubernetes', ver: '1.37'},
        {cat: '云原生', name: 'Helm', ver: '4'},
        {cat: '云原生', name: 'Argo CD', ver: '3'},
        {cat: '云原生', name: 'Prometheus', ver: '3'},
        {cat: '工具链', name: 'Maven', ver: '3.9'},
        {cat: '工具链', name: 'Gradle', ver: '9'},
        {cat: '工具链', name: 'JUnit', ver: '6'},
        {cat: '工具链', name: 'Mockito', ver: '5'},
        {cat: '工具链', name: 'Testcontainers', ver: '2'},
        {cat: '工具链', name: 'Arthas', ver: '4'},
    ],
    exceptions: [
        {path: 'flink/', name: 'JDK', ver: '17'},
        // IoT 平台实战跟随配套仓库 conduit-iot 的版本
        {path: 'iot/4_practice/', name: 'Spring Boot', ver: '3.5'},
    ],
};

// 重定向：文章搬家后旧地址自动跳到新地址（@vuepress/plugin-redirect），键为旧路径、值为新路径，均不带 .html
export const REDIRECTS = {
    // 2026-11：Spring SSO、测试工程、告警按产品拆分；测试工程分「单元测试 / 集成与契约 / 性能与端到端」三组
    '/spring/11_single_sign_on': '/spring/11_sso_protocols',
    '/spring/12_batch': '/spring/14_batch',
    '/spring/13_integration': '/spring/15_integration',
    '/testing/1_unit_test': '/testing/1_junit',
    '/testing/2_mock': '/testing/3_mockito',
    '/testing/3_integration_test': '/testing/6_integration_test',
    '/testing/4_tdd': '/testing/5_tdd',
    '/testing/5_testcontainers': '/testing/7_testcontainers',
    '/testing/6_contract_test': '/testing/9_contract_test',
    '/testing/7_performance_test': '/testing/12_performance_test',
    '/testing/8_api_e2e_test': '/testing/15_api_e2e_test',
    '/observability/4_alerting': '/observability/4_alert_rules',
    '/observability/5_opentelemetry': '/observability/7_opentelemetry',
    '/observability/6_profiling': '/observability/8_profiling',
    // 2026-11：NoSQL 与消息队列按产品拆分文章，每类 / 每种 MQ 一组；旧地址跳到拆分后的第一篇
    '/nosql/1_kv_db': '/nosql/1_kv_store',
    '/nosql/2_document_db': '/nosql/3_mongodb_basics',
    '/nosql/3_column_db': '/nosql/6_clickhouse',
    '/nosql/4_time_series_db': '/nosql/8_tsdb',
    '/nosql/5_graph_db': '/nosql/11_graph_db',
    '/nosql/6_search_db': '/nosql/13_search_db',
    '/nosql/7_search_es': '/nosql/14_search_es',
    '/nosql/8_search_es_practice': '/nosql/15_search_es_practice',
    '/messaging/2_kafka_client': '/messaging/3_kafka_client',
    '/messaging/3_rocketmq': '/messaging/5_rocketmq',
    '/messaging/4_rabbitmq': '/messaging/7_rabbitmq',
    '/messaging/5_other_mq': '/messaging/9_other_mq',
    '/messaging/6_selection': '/messaging/10_selection',
    // 2026-11：NoSQL 分「数据模型 / 搜索与 Elasticsearch」两组，图数据库提到 5 号，搜索三篇改为 6 / 7 / 8 号
    '/nosql/6_graph_db': '/nosql/11_graph_db',
    '/nosql/5_search_db': '/nosql/13_search_db',
    '/nosql/5_search_es': '/nosql/14_search_es',
    '/nosql/5_search_es_practice': '/nosql/15_search_es_practice',
    // 2026-11：分布式基础分「理论 / 协调与一致性 / 会话与任务」三段重排；「分布式架构」并入微服务的「从单体到微服务」；微服务通信与调用顺序性换序
    '/distributed/2_theorem': '/distributed/1_theorem',
    '/distributed/9_consistent_hashing': '/distributed/2_consistent_hashing',
    '/distributed/8_id_generator': '/distributed/3_id_generator',
    '/distributed/3_lock': '/distributed/4_lock',
    '/distributed/4_transaction': '/distributed/5_transaction',
    '/distributed/5_session': '/distributed/6_session',
    '/distributed/6_job_scheduler': '/distributed/7_job_scheduler',
    '/distributed/7_work_flow': '/distributed/8_work_flow',
    '/microservices/4_call_ordering': '/microservices/5_call_ordering',
    '/microservices/5_communication': '/microservices/4_communication',
    '/distributed/1_distributed': '/microservices/1_pros_and_cons',
    // 2026-11：数据库并成五组（原理与选型 / MySQL / PostgreSQL / 其他关系库 / 工程实践），MySQL 组内按「基础 → 核心原理 → 生产实践」重排
    '/database/1_mysql/4_topic_execution': '/database/1_mysql/1_topic_execution',
    '/database/1_mysql/6_topic_innodb': '/database/1_mysql/2_topic_innodb',
    '/database/1_mysql/2_topic_index': '/database/1_mysql/3_topic_index',
    '/database/1_mysql/3_topic_transaction': '/database/1_mysql/4_topic_transaction',
    '/database/1_mysql/7_topic_replication': '/database/1_mysql/6_topic_replication',
    '/database/1_mysql/1_table_design': '/database/1_mysql/7_table_design',
    '/database/4_scale_out/1_distributed_db': '/database/3_relational/2_distributed_db',
    '/database/5_access/1_jdbc_driver': '/database/4_practice/1_jdbc_driver',
    '/database/5_access/2_connection_pool': '/database/4_practice/2_connection_pool',
    '/database/5_access/3_orm_framework': '/database/4_practice/3_orm_framework',
    '/database/4_scale_out/0_sharding': '/database/4_practice/4_sharding',
    '/database/6_backup_cdc/0_backup_recovery': '/database/4_practice/7_backup_recovery',
    '/database/6_backup_cdc/1_cdc_tools': '/database/4_practice/8_cdc_tools',
    '/database/6_backup_cdc/2_binlog_connector_source': '/database/4_practice/9_binlog_connector_source',
    // 2026-11：PostgreSQL 组的版本特性挪到最后，其余四篇编号各提前一位
    '/database/2_postgresql/1_feature': '/database/2_postgresql/5_feature',
    '/database/2_postgresql/2_topic_mvcc': '/database/2_postgresql/1_topic_mvcc',
    '/database/2_postgresql/3_topic_index': '/database/2_postgresql/2_topic_index',
    '/database/2_postgresql/4_topic_advanced_sql': '/database/2_postgresql/3_topic_advanced_sql',
    '/database/2_postgresql/5_topic_replication': '/database/2_postgresql/4_topic_replication',
    // 2026-11：数据库最后一组改名「备份与变更订阅」，目录改为 6_backup_cdc，组内顺序改为 备份恢复 → CDC 工具 → binlog 连接器原理
    '/database/6_sync_backup/2_backup_recovery': '/database/4_practice/7_backup_recovery',
    '/database/6_sync_backup/0_cdc_tools': '/database/4_practice/8_cdc_tools',
    '/database/6_sync_backup/1_binlog_connector_source': '/database/4_practice/9_binlog_connector_source',
    // 2026-11：数据库模块重新分组（基础与选型 / MySQL / PostgreSQL / 其他关系库 / 分库分表与分布式数据库 / 应用接入 / 数据同步与备份），
    // MySQL 组内按阅读顺序重排，分布式文件系统搬到系统架构
    '/database/0_fundamentals/1_storage_fs': '/architecture/5_storage_fs',
    '/database/1_mysql/3_table_design': '/database/1_mysql/7_table_design',
    '/database/1_mysql/4_topic_index': '/database/1_mysql/3_topic_index',
    '/database/1_mysql/5_topic_transaction': '/database/1_mysql/4_topic_transaction',
    '/database/1_mysql/6_topic_execution': '/database/1_mysql/1_topic_execution',
    '/database/1_mysql/7_topic_explain': '/database/1_mysql/5_topic_explain',
    '/database/1_mysql/8_topic_innodb': '/database/1_mysql/2_topic_innodb',
    '/database/1_mysql/9_topic_replication': '/database/1_mysql/6_topic_replication',
    '/database/1_mysql/3_fallible_point': '/database/1_mysql/8_fallible_point',
    '/database/1_mysql/1_feature': '/database/1_mysql/9_feature',
    '/database/1_mysql/2_maria_db': '/database/3_relational/0_maria_db',
    '/database/3_relational/0_other_rdbms': '/database/3_relational/1_other_rdbms',
    '/database/5_practice/3_sharding': '/database/4_practice/4_sharding',
    '/database/3_relational/1_distributed_db': '/database/3_relational/2_distributed_db',
    '/database/4_access/3_jdbc_driver': '/database/4_practice/1_jdbc_driver',
    '/database/4_access/2_connection_pool': '/database/4_practice/2_connection_pool',
    '/database/4_access/1_orm_framework': '/database/4_practice/3_orm_framework',
    '/database/5_practice/0_cdc_tools': '/database/4_practice/8_cdc_tools',
    '/database/5_practice/1_binlog_connector_source': '/database/4_practice/9_binlog_connector_source',
    '/database/5_practice/2_backup_recovery': '/database/4_practice/7_backup_recovery',
    // 2026-11：业务场景按业务域重新分组（方法论 / 交易与资金 / 营销活动 / 内容与社交 / 通用能力 / 海量数据），文件按新顺序重排编号
    '/scenario/13_product_detail': '/scenario/3_product_detail',
    '/scenario/19_cart': '/scenario/4_cart',
    '/scenario/15_coupon': '/scenario/5_coupon',
    '/scenario/22_inventory': '/scenario/6_inventory',
    '/scenario/5_order_system': '/scenario/7_order_system',
    '/scenario/14_payment': '/scenario/8_payment',
    '/scenario/4_seckill': '/scenario/11_seckill',
    '/scenario/11_red_packet': '/scenario/12_red_packet',
    '/scenario/7_rank_system': '/scenario/14_rank_system',
    '/scenario/8_feed_stream': '/scenario/15_feed_stream',
    '/scenario/21_comment': '/scenario/16_comment',
    '/scenario/16_im': '/scenario/18_im',
    '/scenario/20_notification': '/scenario/19_notification',
    '/scenario/12_geo_nearby': '/scenario/20_geo_nearby',
    '/scenario/6_shorturl': '/scenario/21_shorturl',
    '/scenario/9_search_system': '/scenario/22_search_system',
    '/scenario/10_file_upload': '/scenario/23_file_upload',
    '/scenario/18_qr_login': '/scenario/24_qr_login',
    '/scenario/23_delay_task': '/scenario/25_delay_task',
    '/scenario/2_big_data': '/scenario/26_big_data',
    '/scenario/3_massive_data': '/scenario/27_massive_data',
    '/scenario/3_reconcile': '/scenario/28_reconcile',
    '/scenario/3_sheet_export': '/scenario/29_sheet_export',
    // 2026-11：导航里「架构设计」排到「三高架构」前面，面试题解的编号跟着调整
    '/interview/19_high_perf': '/interview/23_high_perf',
    '/interview/20_high_con': '/interview/24_high_con',
    '/interview/21_high_avail': '/interview/25_high_avail',
    '/interview/22_patterns': '/interview/19_patterns',
    '/interview/23_architecture': '/interview/20_architecture',
    '/interview/24_scenario': '/interview/21_scenario',
    '/interview/25_scenario_highlights': '/interview/22_scenario_highlights',
    // 2026-11：IoT 改为按子目录分组（协议与选型 / 接入与安全 / 平台能力 / 平台实战），以下是全部旧地址
    '/iot/1_protocol': '/iot/1_basics/1_protocol',
    '/iot/2_platform': '/iot/1_basics/2_platform',
    '/iot/2_platform_emqx': '/iot/1_basics/3_emqx_deploy',
    '/iot/3_edge': '/iot/1_basics/4_edge',
    '/iot/5_security': '/iot/2_access/1_security',
    '/iot/6_mqtt_client': '/iot/2_access/3_mqtt_client',
    '/iot/7_modbus': '/iot/2_access/4_modbus',
    '/iot/8_netty_gateway': '/iot/2_access/6_netty_gateway',
    '/iot/9_data': '/iot/3_platform/2_data',
    '/iot/9_device_shadow': '/iot/3_platform/3_device_shadow',
    '/iot/10_ota': '/iot/3_platform/5_ota',
    '/iot/11_rule_engine': '/iot/3_platform/6_rule_engine',
    '/iot/12_conduit_intro': '/iot/4_practice/0_intro',
    '/iot/13_conduit_access': '/iot/4_practice/1_access',
    '/iot/14_conduit_thing_model': '/iot/4_practice/2_thing_model',
    '/iot/15_conduit_reliable_uplink': '/iot/4_practice/3_reliable_uplink',
    '/iot/16_conduit_pipeline': '/iot/4_practice/4_pipeline',
    '/iot/17_conduit_telemetry': '/iot/4_practice/5_telemetry',
    '/iot/18_conduit_tenant': '/iot/4_practice/6_tenant',
    '/iot/22_conduit_capacity': '/iot/4_practice/10_capacity',
    '/iot/23_conduit_deploy': '/iot/4_practice/11_deploy',
    '/iot/4_data': '/iot/3_platform/2_data',
    '/iot/8_device_shadow': '/iot/3_platform/3_device_shadow',
    '/iot/9_netty_gateway': '/iot/2_access/6_netty_gateway',
    // 2026-10：database/4_nosql 拆为独立的 NoSQL 模块
    '/database/4_nosql/0_column_db': '/nosql/6_clickhouse',
    '/database/4_nosql/1_time_series_db': '/nosql/8_tsdb',
    '/database/4_nosql/2_document_db': '/nosql/3_mongodb_basics',
    '/database/4_nosql/3_search_db': '/nosql/13_search_db',
    '/database/4_nosql/3_search_es': '/nosql/14_search_es',
    '/database/4_nosql/3_search_es_practice': '/nosql/15_search_es_practice',
    '/database/4_nosql/4_graph_db': '/nosql/11_graph_db',
    // 2026-10：数据库模块重新分组（基础与选型、更多关系库、应用接入、数据同步与运维）
    '/database/6_reference/1_selection_guide': '/database/0_fundamentals/2_selection_guide',
    '/database/3_relational/2_orm_framework': '/database/4_practice/3_orm_framework',
    '/database/5_practice/3_connection_pool': '/database/4_practice/2_connection_pool',
    '/database/6_reference/2_jdbc_driver': '/database/4_practice/1_jdbc_driver',
    '/database/6_reference/0_binlog_connector_source': '/database/4_practice/9_binlog_connector_source',
    '/database/5_practice/1_backup_recovery': '/database/4_practice/7_backup_recovery',
    '/database/5_practice/2_sharding': '/database/4_practice/4_sharding',
    // 2026-10：子目录里的「MySQL 基础」「PostgreSQL 基础」不再占用 0_overview 文件名（总览页专用）
    '/database/1_mysql/0_overview': '/database/1_mysql/0_basics',
    '/database/2_postgresql/0_overview': '/database/2_postgresql/0_basics',
    // 2026-10：Spring Cloud 模块并入微服务模块（2026-11 这些文章拆为微服务治理模块，spring-cloud/ 旧地址直接跳到 service-governance/）
    '/spring-cloud/0_overview': '/service-governance/0_overview',
    '/spring-cloud/1_service_registry': '/service-governance/1_service_registry',
    '/spring-cloud/2_api_gateway': '/service-governance/2_api_gateway',
    '/spring-cloud/3_communication': '/service-governance/3_communication',
    '/spring-cloud/4_config_center': '/service-governance/4_config_center',
    '/spring-cloud/5_service_governance': '/service-governance/5_traffic_governance',
    '/spring-cloud/6_alibaba': '/service-governance/6_alibaba',
    '/spring-cloud/7_stream': '/service-governance/7_stream',
    '/spring-cloud/99_interview': '/service-governance/99_interview',
    '/microservices/1_service_split': '/microservices/2_service_split',
    '/microservices/2_patterns': '/microservices/3_patterns',
    '/microservices/3_service_mesh': '/service-governance/9_service_mesh',
    '/microservices/4_dubbo': '/service-governance/8_dubbo',
    // 2026-11：面试题解答案页与模块一一对应，按导航分组顺序重新编号（NoSQL、工程效率拆出独立答案页）
    '/interview/4_computer_os': '/interview/5_computer_os',
    '/interview/4_network': '/interview/6_network',
    '/interview/5_spring': '/interview/7_spring',
    '/interview/5_spring_boot': '/interview/8_spring_boot',
    '/interview/6_netty': '/interview/9_netty',
    '/interview/6_vertx': '/interview/10_vertx',
    '/interview/6_quarkus': '/interview/11_quarkus',
    '/interview/7_db': '/interview/12_db',
    '/interview/8_cache': '/interview/14_cache',
    '/interview/9_mq': '/interview/15_mq',
    '/interview/10_distributed': '/interview/16_distributed',
    '/interview/11_microservices': '/interview/17_microservices',
    '/interview/11_spring_cloud': '/interview/18_service_governance',
    '/interview/12_high_perf': '/interview/23_high_perf',
    '/interview/13_high_con': '/interview/24_high_con',
    '/interview/14_high_avail': '/interview/25_high_avail',
    '/interview/17_patterns': '/interview/19_patterns',
    '/interview/15_architecture': '/interview/20_architecture',
    '/interview/16_scenario': '/interview/21_scenario',
    '/interview/16_scenario_highlights': '/interview/22_scenario_highlights',
    '/interview/20_testing': '/interview/26_testing',
    '/interview/20_devops': '/interview/27_devops',
    '/interview/20_handbook': '/interview/29_handbook',
    '/interview/21_cloud_native': '/interview/30_cloud_native',
    '/interview/22_observability': '/interview/31_observability',
    '/interview/23_security': '/interview/32_security',
    '/interview/24_iot': '/interview/33_iot',
    '/interview/25_ai': '/interview/34_ai',
    '/interview/26_bigdata': '/interview/35_bigdata',
    '/interview/26_flink': '/interview/36_flink',
    '/interview/27_media': '/interview/37_media',
    // 2026-11：Spring Cloud 相关文章从微服务模块拆为微服务治理模块（service-governance/），微服务剩余文章重新编号；Spring Cloud 答案页改名
    '/microservices/10_service_registry': '/service-governance/1_service_registry',
    '/microservices/11_api_gateway': '/service-governance/2_api_gateway',
    '/microservices/12_communication': '/service-governance/3_communication',
    '/microservices/13_config_center': '/service-governance/4_config_center',
    '/microservices/14_service_governance': '/service-governance/5_traffic_governance',
    '/microservices/15_alibaba': '/service-governance/6_alibaba',
    '/microservices/16_stream': '/service-governance/7_stream',
    '/microservices/20_dubbo': '/service-governance/8_dubbo',
    '/microservices/21_service_mesh': '/service-governance/9_service_mesh',
    '/interview/18_spring_cloud': '/interview/18_service_governance',
    // 2026-11：Dubbo 与服务网格从微服务架构模块搬到微服务治理模块，归入「其他路线」分组
    '/microservices/5_dubbo': '/service-governance/8_dubbo',
    '/microservices/6_service_mesh': '/service-governance/9_service_mesh',
    // 2026-11：Vert.x 与 Quarkus 两个模块合并为「Vert.x 与 Quarkus」（java-frameworks/，选读），文章分到 1_vertx/、2_quarkus/ 子目录
    '/vertx/0_overview': '/java-frameworks/0_overview',
    '/vertx/1_basics': '/java-frameworks/1_vertx/1_basics',
    '/vertx/2_core': '/java-frameworks/1_vertx/2_core',
    '/vertx/3_eventbus': '/java-frameworks/1_vertx/3_eventbus',
    '/vertx/4_web': '/java-frameworks/1_vertx/4_web',
    '/vertx/5_data': '/java-frameworks/1_vertx/5_data',
    '/vertx/6_production': '/java-frameworks/1_vertx/6_production',
    '/vertx/99_interview': '/java-frameworks/99_interview',
    '/quarkus/0_overview': '/java-frameworks/0_overview',
    '/quarkus/1_basics': '/java-frameworks/2_quarkus/1_basics',
    '/quarkus/2_rest_data': '/java-frameworks/2_quarkus/2_rest_data',
    '/quarkus/3_native': '/java-frameworks/2_quarkus/3_native',
    '/quarkus/4_reactive': '/java-frameworks/2_quarkus/4_reactive',
    '/quarkus/5_from_spring': '/java-frameworks/2_quarkus/5_from_spring',
    '/quarkus/6_other_frameworks': '/java-frameworks/2_quarkus/6_other_frameworks',
    '/quarkus/99_interview': '/java-frameworks/99_interview',
};

// 学习路线（interview/91_routes 页的 <LearningRoutes />）：按目标跨模块挑文章，标题与简介自动取文章的 H1 与 description
// 字段：name 路线名、for 适合谁、time 总用时；stages 为阶段：title、time（可选）、note（可选提示）、items（docs/ 下的文章路径，不带 .md）
export const ROUTES = [
    {
        name: '新人入职', for: '刚加入 Java 后端团队，先能按团队规范写代码、上线，再慢慢深入', time: '约两周',
        stages: [
            {title: '团队规范', time: '第 1–2 天', items: ['devops/1_git_workflow', 'devops/3_dev_standards', 'devops/2_code_review', 'handbook/1_cheatsheet/1_git', 'handbook/1_cheatsheet/7_build']},
            {title: '工程与框架', time: '第 3–5 天', items: ['architecture/2_package_structure', 'spring-boot/1_spring_boot', 'spring-boot/5_config', 'spring-boot/2_web_dev', 'engineering/4_api_design_rule', 'spring-boot/3_data_access', 'spring-boot/9_logging']},
            {title: '数据与缓存', time: '第 6–8 天', items: ['database/1_mysql/7_table_design', 'database/1_mysql/3_topic_index', 'database/1_mysql/4_topic_transaction', 'database/1_mysql/8_fallible_point', 'cache/5_redis_practice', 'cache/10_cache_consistency']},
            {title: '测试与上线', time: '第 9–10 天', items: ['testing/1_junit', 'spring-boot/10_testing', 'devops/4_ci_cd', 'devops/7_release_strategy', 'observability/1_logging', 'handbook/1_cheatsheet/0_linux']},
        ],
    },
    {
        name: '面试冲刺', for: '一周后有面试，以答案页为主，配合题单的自测模式', time: '7 天',
        stages: [
            {title: 'Java 与并发', time: 'Day 1', items: ['interview/1_java', 'interview/2_concurrent', 'java/28_topic_thread_pool']},
            {title: 'JVM、操作系统与网络', time: 'Day 2', items: ['interview/3_jvm', 'interview/5_computer_os', 'interview/6_network']},
            {title: 'Spring 全家桶', time: 'Day 3', items: ['interview/7_spring', 'interview/8_spring_boot', 'interview/18_service_governance']},
            {title: '数据库、缓存与 MQ', time: 'Day 4', items: ['interview/12_db', 'interview/14_cache', 'interview/15_mq']},
            {title: '分布式与三高', time: 'Day 5', items: ['interview/16_distributed', 'interview/17_microservices', 'interview/24_high_con', 'interview/25_high_avail']},
            {title: '系统设计与项目', time: 'Day 6', items: ['scenario/1_design_method', 'interview/21_scenario', 'interview/22_scenario_highlights', 'interview/20_architecture']},
            {title: '查漏补缺', time: 'Day 7', note: '打开各模块的「高频面试题」，切到自测模式、范围选「只看不会」，把标过的题再过一遍', items: ['interview/4_algorithms', 'algorithms/4_practice/2_concurrency_coding', 'interview/90_glossary']},
        ],
    },
    {
        name: '从 CRUD 到架构', for: '做了几年业务开发，想往架构方向走，按系统长大的顺序读', time: '约 1–2 个月',
        stages: [
            {title: '把单体写扎实', items: ['database/0_fundamentals/1_storage_engine', 'database/1_mysql/7_table_design', 'database/1_mysql/5_topic_explain', 'architecture/3_idempotence', 'cache/10_cache_consistency', 'architecture/2_package_structure']},
            {title: '引入中间件', items: ['messaging/1_basics', 'high-con/4_async_peak_shaving', 'distributed/4_lock', 'distributed/5_transaction', 'distributed/3_id_generator']},
            {title: '拆分与治理', items: ['distributed/1_theorem', 'microservices/2_service_split', 'microservices/3_patterns', 'architecture/2_ddd', 'high-avail/4_timeout_retry_bulkhead', 'high-avail/5_circuit_breaking']},
            {title: '扛住流量', items: ['high-con/3_cache_architecture', 'high-con/5_data_scaling', 'high-con/6_hotspot', 'high-con/8_capacity_planning', 'high-avail/9_multi_active']},
            {title: '系统设计', items: ['scenario/1_design_method', 'scenario/11_seckill', 'scenario/7_order_system', 'scenario/17_counter']},
            {title: '串成一个项目', items: ['project/0_overview', 'project/7_consistency', 'project/8_stability', 'project/10_retrospective']},
        ],
    },
    {
        name: '线上问题排查', for: '开始值班、需要处理线上故障，先有工具，再懂原理，最后看真实案例', time: '约 2 周',
        stages: [
            {title: '先把工具备好', items: ['handbook/1_cheatsheet/0_linux', 'handbook/1_cheatsheet/3_arthas', 'handbook/1_cheatsheet/4_jvm', 'engineering/7_diagnosis', 'jvm/8_monitoring_tools']},
            {title: '方法与原理', items: ['high-perf/2_methodology', 'os/5_load_cpu', 'jvm/9_troubleshooting', 'high-perf/3_profilers']},
            {title: '看得见系统', items: ['observability/1_logging', 'observability/2_metrics', 'observability/3_tracing', 'observability/8_profiling']},
            {title: '典型案例', items: ['handbook/2_incidents/3_cpu_high', 'handbook/2_incidents/0_heap_oom', 'handbook/2_incidents/2_full_gc', 'handbook/2_incidents/4_thread_pool_exhausted', 'handbook/2_incidents/6_slow_sql_pool', 'handbook/2_incidents/12_mq_backlog', 'handbook/2_incidents/18_load_high_cpu_low']},
            {title: '应急与复盘', items: ['high-avail/11_incident_response']},
        ],
    },
];

export const REFS = [
    {title: 'Java 全栈知识体系', host: 'pdai.tech', url: 'https://www.pdai.tech', desc: '体系完整，适合系统梳理'},
    {title: '小傅哥 bugstack 虫洞栈', host: 'bugstack.cn', url: 'https://bugstack.cn', desc: '源码解析与实战案例见长'},
    {title: '互联网公司常用框架源码赏析', host: 'doocs.org', url: 'https://schunter.doocs.org', desc: '框架源码深度解读'},
];

// 首页页脚
export const FOOTER = 'MIT 协议 | 版权所有 © 2025-至今 Clarence';

export const overviewLink = (dir) => `/${dir}/0_overview`;
