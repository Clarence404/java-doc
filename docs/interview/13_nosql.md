---
description: 键值与嵌入式、MongoDB、HBase、ClickHouse、Doris、时序库、图库、Elasticsearch
---

# NoSQL 面试题解答

> 题目清单见 [NoSQL 面试题](/nosql/99_interview)，细节见 [NoSQL 总览](/nosql/0_overview)；关系库与分库分表见 [关系数据库面试题解答](/interview/12_db)。

## 一、键值与嵌入式

### Q1：RocksDB 是什么？为什么 TiKV、Flink、Kafka Streams 都用它？

**一句话**：RocksDB 不是一个服务，而是嵌进进程里的 KV 引擎库，数据存在本机磁盘，底层是 LSM-Tree，写入快、能存 TB 级。这些系统都需要「在本机持久化大量状态、又不想多一次网络调用」，高可用交给上层自己做。

- LSM：写入先进内存表和 WAL，写满后刷成文件，后台再合并，所以随机写也很快
- 列族：一个库里分多个逻辑「表」，各自调参，但跨列族的批量写仍是原子的
- 支持快照、范围扫描和事务；同一个目录只能被一个进程打开
- 高可用靠上层：TiKV 用 Raft 复制，Flink 靠 Checkpoint，Kafka Streams 靠 changelog topic

**常见坑**：Java 里的 RocksDB 对象占的是堆外内存，不关闭就泄漏，表现为堆正常但容器被 OOM Kill。

→ 详见 [键值存储：RocksDB、TiKV 与 etcd](/nosql/1_kv_store#二、嵌入式-kv-引擎-rocksdb)

### Q2：etcd 适合存什么？它的 revision 和 Watch 是怎么回事？

**一句话**：etcd 是用 Raft 保证强一致的小型 KV，只适合存配置、选主、服务元数据这类「量小但必须正确」的数据，Kubernetes 的全部集群状态就存在里面。它给每次写入编一个全局递增的 revision，旧版本按 revision 保留，Watch 从指定 revision 开始推送变更，所以断线重连也不会漏事件。

- 限制：单个请求默认最大 1.5 MiB，存储默认 2 GiB 配额，超了整个集群变只读
- 每个 key 记录创建时、最后修改时的 revision 和修改次数，可用来做乐观锁
- Lease：带过期时间的租约，进程挂了不续约，绑定的 key 自动删除，用来做临时节点和锁
- 旧版本要定期压缩，压缩后再从老 revision 读或 Watch 会报错，只能全量重读

**常见坑**：把业务数据或大 value 塞进 etcd，或部署在慢盘上，结果配额打满、频繁选主。

→ 详见 [键值存储：RocksDB、TiKV 与 etcd](/nosql/1_kv_store#四、强一致小数据-kv-etcd)

### Q3：单元测试用 H2 代替 MySQL 有什么问题？SQLite、DuckDB 又适合什么场景？

**一句话**：H2 启动快、不用 Docker，但它只是「部分兼容」生产库的语法，不会模拟真实的函数、锁和执行计划，测试全绿上线却报错是常事；只要用到数据库特有功能，就该改用 Testcontainers 跑真实库。SQLite 和 DuckDB 则是正经的嵌入式数据库，一个管本地存储，一个管本地分析。

| 嵌入式库 | 适合 |
|------|------|
| H2 | 不涉及方言的极简测试 |
| SQLite | 客户端、边缘设备、IoT 网关的本地库 |
| DuckDB | 单机分析，直接查 Parquet / CSV |

- H2 兼容模式不覆盖 `jsonb`、`SKIP LOCKED` 等特性，升级 2.x 还会遇到关键字冲突
- SQLite 开 WAL 后读写互不阻塞，但同一时刻只能有一个写者

→ 详见 [嵌入式数据库：SQLite、H2 与 DuckDB](/nosql/2_embedded_db)

## 二、文档数据库

### Q4：MongoDB 如何建模？多文档事务有哪些限制？

**一句话**：一起读的数据就放一起：一对一、一对少量且一起读写的子数据直接内嵌（订单和订单项），一对大量、多对多或要单独访问的用引用（用户和订单）。单个文档的写入本身是原子的，能内嵌就能避开多文档事务。

- 单文档上限 16MB，会不断增长的数组（评论、日志）不要内嵌
- 多文档事务：默认要在 60 秒内完成，官方建议一次不超过 1000 个文档，冲突时要重试
- 写入默认要多数节点确认（`w: "majority"`）；从从节点读可能读到旧数据
- 分片键要覆盖主要查询条件；单调递增的键做范围分片会形成写热点

→ 详见 [MongoDB 基础](/nosql/3_mongodb_basics#二、文档建模)、[MongoDB 集群与事务 · 多文档事务](/nosql/4_mongodb_cluster#三、多文档事务)

### Q5：MongoDB 副本集怎么保证写入不丢？分片键怎么选？

**一句话**：写入默认要多数节点确认（`w: "majority"`，5.0 起是默认值）才返回，主节点挂了以后选出的新主一定有这条数据，不会回滚。分片键决定数据落在哪个分片，既要把写入打散，又要覆盖最主要的查询条件。

- 副本集：主节点处理所有写入，从节点异步拉取 oplog（操作日志）回放；主节点挂了，剩下的节点投票选新主，通常十几秒内完成
- 从节点上读可能读到旧数据，「刚写完就要读到」的场景读主节点，或用因果一致性会话
- 哈希分片写入均匀，但范围查询要问遍所有分片；范围分片按范围查得快，但用自增 ID、时间戳当键会把新写入都压到最后一个分片
- 常用复合分片键：`{ user_id: 1, created_at: 1 }`，前一个打散，后一个支持按时间查

**常见坑**：查询不带分片键会广播到所有分片，分片越多越慢；分片键选错了，5.0 起能在线重新分片，但代价很大。

→ 详见 [MongoDB 集群与事务](/nosql/4_mongodb_cluster#一、副本集-replica-set)、[MongoDB 集群与事务](/nosql/4_mongodb_cluster#二、分片集群-sharding)

## 三、列式与 OLAP

### Q6：HBase、ClickHouse、Doris / StarRocks 有什么区别？ClickHouse 为什么不适合频繁更新？

**一句话**：HBase 是按行键排序的超大 KV 存储，擅长海量数据按 key 随机读写；ClickHouse、Doris、StarRocks 是列式分析数据库，每列单独存、压缩率高，擅长大范围统计。ClickHouse 每次写入都生成一个不可修改的数据块，改和删只能打标记或重写整块，所以不适合频繁更新。

| 对比 | 擅长 |
|------|------|
| HBase | 海量数据按 key 读写 |
| ClickHouse | 单张大宽表的分析，速度最快 |
| Doris / StarRocks | 多表 JOIN、实时更新、兼容 MySQL 协议 |

- ClickHouse 写入要攒批：每次至少 1000 行，最好 1 万～10 万行
- HBase 的行键单调递增会形成写热点，用哈希前缀或加盐打散

→ 详见 [Doris 与 StarRocks](/nosql/7_doris_starrocks#四、选型对比)

### Q7：HBase 的 RowKey 怎么设计？为什么建表要预分区？

**一句话**：RowKey 决定数据存在哪个 Region（按 RowKey 范围切出来的数据分片），也决定了能怎么查。以时间戳或自增 ID 开头，新数据会全部落在最后一个 Region 上，形成写热点，要用哈希前缀、反转或加盐打散；但新表默认只有一个 Region，不预分区的话，打散了也还是写在同一台机器上。

- 哈希前缀：把 `hash(userId) % 16` 放在最前面，既打散写入，又保留按用户查的能力
- 反转：手机号这类前缀集中、尾部离散的字段，反转后再当 RowKey
- 设计原则：唯一、散列、尽量短（每个 Cell 都要存一份 RowKey）、最常用的查询维度放在前缀
- 预分区：建表时按前缀切好 Region，如 `SPLITS => ['01_', '02_', ...]`

**常见坑**：加了前缀后，原本一次的范围扫描要拆成 N 次分别扫再合并；要按时间范围查的，前缀用业务维度的哈希，不要用全局随机盐。

→ 详见 [HBase](/nosql/5_hbase#六、rowkey-设计)

### Q8：ClickHouse 的 MergeTree 是怎么工作的？为什么会报 Too many parts？

**一句话**：每次 INSERT 都生成一个不可修改的数据块（Part），后台再把小 Part 合并成大 Part，思路和 LSM 一样。数据在 Part 内按 `ORDER BY` 排好序，每 8192 行记一个稀疏索引标记，所以按排序键前缀过滤很快。一条一条地写会造出大量小 Part，合并跟不上就报 `Too many parts`。

- `PARTITION BY`：按月或按天分区，过期数据整个分区删掉，不用逐行删
- `ORDER BY`：决定物理顺序，也是默认主键；高频过滤的列放前面，基数低的在前
- 写入要攒批：每次至少 1000 行，最好 1 万～10 万行；客户端多而零散时开 `async_insert`
- 改和删：轻量级 DELETE / UPDATE 只打标记或只写变更的列；`ALTER ... UPDATE` 会重写整个 Part，只适合低频批量修正

**常见坑**：分区切得太细（按小时、按用户）同样会造出大量 Part。

→ 详见 [ClickHouse](/nosql/6_clickhouse#三、mergetree-引擎)、[ClickHouse](/nosql/6_clickhouse#八、写入与性能建议)

### Q9：Doris 怎么导入数据？Stream Load 失败了重试会不会重复写入？

**一句话**：按数据来源选：文件和批量推送用 Stream Load（HTTP 请求，一次一个事务），持续消费 Kafka 用 Routine Load，从 MySQL 实时同步用 Flink CDC，业务代码里零散的小写入开 Group Commit。Stream Load 每批带一个 label，同一个 label 不会被导入两次，所以重试时沿用原来的 label 就不会重复。

| 返回状态 | 处理 |
|------|------|
| `Success` | 完成 |
| `Publish Timeout` | 已提交、稍后可见，不要重试 |
| `Label Already Exists` | 已经导入过，不要换 label 重发 |
| `Fail` | 看 `ErrorURL` 里的错误行，修正后用原 label 重试 |

- Routine Load 被系统暂停时，`SHOW ROUTINE LOAD` 看原因，修正后 `RESUME`；`STOP` 掉的任务不能恢复
- 每条 `INSERT ... VALUES` 都是一次导入事务，频繁的小写入会产生大量数据版本，用 Group Commit 在服务端合并提交

**常见坑**：失败后换个新 label 重发，结果上一次其实已经成功，数据就重复了。

→ 详见 [Doris 与 StarRocks](/nosql/7_doris_starrocks#三、数据导入)

## 四、时序数据库

### Q10：时序数据为什么不用 MySQL 存？时序库怎么选？

**一句话**：时序数据写得多、按时间追加、按时间段统计、过期按时间整批删。MySQL 扛不住这么高频的写入，按时间删数据要 DELETE 海量行，压缩也差；时序数据库在这些方面都专门做了优化：按时间分块存储、列式压缩、整块过期删除、自动降采样。

| 场景 | 推荐 |
|------|------|
| 系统监控告警 | Prometheus |
| 已经在用 PostgreSQL | TimescaleDB |
| 工业 IoT、设备采集 | TDengine、IoTDB |

- 已经有 Prometheus 的监控场景，长期存储接 Thanos、Mimir 这类方案，不必另起一套时序库

**常见坑**：时序数据库里把 user_id、订单号这种取值很多的字段当标签，序列数会爆炸。

→ 详见 [时序数据库概览](/nosql/8_tsdb#四、选型对比)

### Q11：InfluxDB 1.x、2.x、3 有什么区别？TimescaleDB 的连续聚合解决什么问题？

**一句话**：InfluxDB 三代几乎是三个产品：1.x、2.x 用 Go 写、自研 TSM 存储；3 用 Rust 重写，数据存成 Parquet 放在对象存储上，查询改用 SQL。新项目选 3，前两代只做存量维护。TimescaleDB 是 PostgreSQL 扩展，连续聚合就是自动增量刷新的物化视图：把原始数据预先汇总成按小时、按天的统计，看板直接读结果。

| 版本 | 查询语言 | 存储 |
|------|---------|------|
| 1.x | InfluxQL | TSM |
| 2.x | Flux / InfluxQL | TSM |
| 3 | SQL / InfluxQL | Parquet + 对象存储 |

- Flux 已进入维护模式，3 不再支持，新项目别在 Flux 上投入
- 3 的开源版（3 Core）是单节点，多节点在商业版
- 连续聚合必须加刷新策略才会自动刷新，只建视图不会更新

→ 详见 [InfluxDB](/nosql/9_influxdb#一、版本演进)、[TimescaleDB](/nosql/10_timescaledb#五、连续聚合-降采样)

## 五、图数据库

### Q12：什么时候需要图数据库？Neo4j 和 NebulaGraph 怎么选？

**一句话**：要查三层以上的关系（朋友的朋友的朋友、资金链路、风控团伙）时才值得上图数据库。关系型数据库每多一层就多一次 JOIN；图数据库的节点直接存着指向邻居的指针，每一跳的代价只和这个点连了多少条边有关，和整张图多大无关。一两层的关系用 SQL 递归查询就够了。

| 场景 | 推荐 |
|------|------|
| 中等规模、要用图算法（最短路径、社区发现） | Neo4j |
| 十亿以上点边、要水平扩展、国产化 | NebulaGraph |
| 已有 PostgreSQL、图查询只是辅助 | Apache AGE |

- Neo4j 社区版是单机，集群在企业版；NebulaGraph 原生分布式，但没有跨分区的 ACID 事务
- 遍历的数据量按「平均边数的 N 次方」增长，图数据库也改变不了，查询要限定关系类型、方向和深度

**常见坑**：超级节点（关注者上百万的大 V、公共设备）会让遍历瞬间爆炸，要单独处理。

→ 详见 [图数据库概览](/nosql/11_graph_db#三、选型对比)、[Neo4j 与 NebulaGraph](/nosql/12_neo4j_nebula)

## 六、搜索与 Elasticsearch

### Q13：Elasticsearch 为什么能快速全文检索？写入后为什么不能立刻搜到？

**一句话**：ES 用的是倒排索引，就像书后面的索引页：从「词」直接查到「包含它的文档列表」，不用逐篇扫描。写入的数据先在内存里，要等 refresh（默认每 1 秒一次）生成新的段文件后才能被搜到，所以叫「近实时」。

- 写入先进内存缓冲，同时写 Translog（事务日志）保证不丢
- refresh：生成新段、可以被搜到；flush：把段真正写到磁盘并清空 Translog
- 后台会合并小段，删除的文档在合并时才真正清除
- 中文分词：默认分词器把中文切成单字，要用 IK 等中文分词插件

**常见坑**：主分片数建好后不能直接改，规划时要留余量。

→ 详见 [Elasticsearch 原理](/nosql/14_search_es#_1、倒排索引)、[Elasticsearch 原理](/nosql/14_search_es#_2、refresh、translog-与-flush)

### Q14：ES 深分页怎么做？数据如何从数据库同步到 ES？

**一句话**：`from + size` 默认最多翻到第 10000 条，越往后越慢；翻页用 `search_after` 配合 PIT（固定一个时间点的视图），`scroll` 只用于离线导出。同步数据时以数据库为准，通过 CDC 或消息队列捕获变更，再写入 ES。

- `search_after`：带上上一页最后一条的排序值往后查，和游标翻页一个思路
- 同步：Outbox、MQ 或 CDC 捕获变更，组装成完整文档写入 ES
- 消息可能乱序或重复：用版本号或更新时间，旧版本不覆盖新版本
- 全量重建：建新索引，导完后用别名一次切过去

**常见坑**：在业务代码里同时写数据库和 ES（双写），一边失败就不一致，优先用 CDC 或可靠消息。

→ 详见 [Elasticsearch 实战](/nosql/15_search_es_practice#三、深分页)、[Elasticsearch 实战](/nosql/15_search_es_practice#五、与-mysql-同步)

### Q15：ES 一次搜索请求是怎么执行的？相关性分数怎么算？

**一句话**：分两步走：先问每个分片「你那边最相关的是哪几条」，只拿回 ID 和分数（Query 阶段）；协调节点汇总排序后，再去对应分片取文档内容（Fetch 阶段）。分数默认用 BM25 算。

- 协调节点：接收请求的那个节点，负责分发查询、合并结果
- 每个分片都要返回 `from + size` 条，所以翻得越深，要排序的数据越多
- BM25 三个因素：词在文档里出现越多分越高（但有上限）、词越稀有分越高、字段越短命中越有分量
- 词的稀有程度按分片统计，数据少时排序会有偏差，可用 `dfs_query_then_fetch` 先汇总全局词频

**常见坑**：想调业务排序（销量、新品）去改 BM25 参数，应该用 `function_score` 或重排。

→ 详见 [Elasticsearch 原理](/nosql/14_search_es#六、读流程)

### Q16：ES 集群怎么选主？怎么防止脑裂？

**一句话**：有资格当主的节点互相投票，必须拿到过半数的票才能当选；网络断开时最多只有一边能凑够半数，另一边选不出主、不接受写入，所以不会出现两个主节点各写各的（脑裂）。

- 主节点：管理索引、Mapping、分片放在哪，不负责存数据
- 生产环境放 3 个专用主节点，能容忍挂 1 个；2 个时挂任何一个都凑不够半数
- 7.0 起投票名单由 ES 自动维护，老版本要手工配的 `minimum_master_nodes` 已经去掉
- `cluster.initial_master_nodes` 只在新集群第一次启动时用，之后要删掉

**常见坑**：数据节点、主节点混用，大查询把节点打满后主节点失联，集群反复选主。

→ 详见 [Elasticsearch 原理](/nosql/14_search_es#_2、选主、脑裂与-quorum)

### Q17：text 和 keyword 有什么区别？对象数组为什么会查出错误结果？

**一句话**：`text` 会先分词再建索引，用来做全文搜索；`keyword` 不分词、整个值当一个词，用来精确匹配、排序和聚合。两种都要就用 multi-field，一个字段同时存两份。

- 订单号、手机号这类标识存 `keyword`，不要存成数字类型
- 对象数组默认会被「拍平」：`[{红,L},{蓝,M}]` 变成颜色 `[红,蓝]`、尺码 `[L,M]`，搜「红色 M 码」也会命中
- 解决：把组合拼成一个字段（`红_M`）或一个 SKU 一篇文档；必须逐个匹配时用 `nested`（每个元素存成隐藏子文档，更新代价大）
- 生产索引设 `dynamic: strict`，防止乱写字段把 Mapping 撑爆

**常见坑**：对 `text` 字段聚合报错就去开 `fielddata`，会把数据全塞进堆内存，应改为聚合 `.keyword` 子字段。

→ 详见 [Elasticsearch 实战](/nosql/15_search_es_practice#一、mapping-设计)

### Q18：bool 查询里 must 和 filter 有什么区别？聚合靠什么实现？

**一句话**：两者都要求必须命中，区别是 `must` 会算相关性分数，`filter` 不算分而且结果能缓存。「是不是」的条件（状态、类目、价格区间）放 `filter`，「有多相关」的关键词放 `must`。

| 子句 | 必须命中 | 算分 | 可缓存 |
|------|---------|------|-------|
| `must` | 是 | 是 | 否 |
| `filter` | 是 | 否 | 是 |

- 聚合和排序读的是 doc_values：磁盘上按列存的一份数据，`keyword`、数字、日期默认都有
- `terms` 聚合在多分片下是近似值，要更准就调大 `shard_size`
- 只要统计结果时写 `size: 0`，结果能进缓存

→ 详见 [Elasticsearch 实战](/nosql/15_search_es_practice#二、查询与聚合)

### Q19：ES 字段类型建错了怎么改？日志这类数据的索引怎么管理？

**一句话**：字段类型建好后改不了，只能新建索引把数据重灌进去；业务一直通过别名访问，灌完后一次请求把别名从旧索引切到新索引，用户无感知。日志用数据流 + ILM 按大小或时间自动换新索引、过期整个删掉。

- 别名：索引的「外号」，切换是原子的，不会出现指向空的瞬间
- 重建期间先开增量同步写新索引，再做全量导入，用版本号防止旧数据覆盖新数据
- ILM 滚动：当前索引到 50GB 或满 1 天就自动建新索引接着写
- 主分片数不够可以用 `_split` 按倍数拆，不一定要重建

**常见坑**：日志按条 `delete_by_query` 删过期数据，又慢又占资源，应该按索引整个删。

→ 详见 [Elasticsearch 实战](/nosql/15_search_es_practice#四、索引生命周期)

### Q20：ES 写入慢、集群变 yellow 或 red 怎么排查？

**一句话**：写入慢先看是不是一条条写、刷新太频繁；导入时用批量写、暂停 refresh、去掉副本。yellow 是有副本没分配，red 是有主分片没分配、那部分数据不能读写，先用 `allocation/explain` 看原因。

- 批量写：`_bulk` 每批 5~15MB，返回 429 要退避重试
- 实时性要求不高就把 `refresh_interval` 调到 30 秒，导入时设成 `-1`
- 单节点配了副本一定是 yellow；磁盘到 85% 不再分配新分片，95% 索引变只读
- 查询慢开慢日志，再用 `profile` 看慢在哪个子查询

**常见坑**：每次写入都带 `refresh=true` 强制刷新，生成大量小段，写入和查询一起变慢。

→ 详见 [Elasticsearch 实战](/nosql/15_search_es_practice#六、性能调优)、[Elasticsearch 实战](/nosql/15_search_es_practice#_1、集群-red-与-yellow)
