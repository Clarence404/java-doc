---
description: 离线与实时链路对比、全量 + 增量策略、增量合并、幂等写入、对账与校验和、表结构变更
---

# 数据集成

> 前置阅读：[数仓分层与建模](./2_data_warehouse)、[数据湖与湖仓](./4_lakehouse)、[CDC 工具](/database/4_practice/8_cdc_tools)

数据集成负责把业务库、日志和外部系统的数据按时效同步进数据平台，并与源头对得上。本篇讲离线与实时链路的分工、全量与增量衔接、幂等写入、对账和表结构变更，基线为 Flink CDC 3.6。

---

## 一、数据集成全景

数据集成要回答的问题是：**业务数据怎么可靠地、按约定的时效进入数据平台，并且进来之后和源头对得上**。一个电商平台的数据来源通常有三类：业务库（订单、商品、用户）、行为日志（App / Web 埋点）、外部系统（物流、广告投放、支付对账单）。本篇示例统一用电商订单：MySQL 订单库 `shop.order_info` 同步到湖仓 ODS 层。

离线同步用 DataX / SeaTunnel，实时入湖用 Debezium + Kafka Connect 或 Flink CDC。版本基线：DataX `datax_v202309`、SeaTunnel 3.0（2.3.x 文档已标为不再维护）、Debezium 3.x、Flink CDC 3.6、Iceberg 1.12，均为 Apache License 2.0。

![数据集成架构：离线批量 + 实时增量，源端与目标端对账](../assets/big-data/integration-sync-architecture.svg)

| 维度 | 离线批量同步 | 实时增量同步 |
|------|--------------|--------------|
| 时效 | T+1 或小时级 | 秒级到分钟级 |
| 读取方式 | 按 SQL 查询源表（全量或按时间增量） | 订阅 binlog / WAL 变更日志 |
| 对源库影响 | 集中时段的大查询，需走从库、限速 | 持续但轻量，只读日志 |
| 能否捕获删除 | 不能（硬删除的行查不到） | 能，事件里带删除和更新前的值 |
| 运维形态 | 调度系统按周期拉起，跑完即结束 | 常驻作业，需要监控延迟与断点续传 |
| 典型工具 | DataX、SeaTunnel（批模式）、Spark JDBC | Debezium + Kafka Connect、Flink CDC、SeaTunnel CDC |
| 适用 | 维表、外部系统、对时效不敏感的报表 | 订单、库存等需要分钟级可见、要感知删除的核心表 |

两条链路不是二选一：核心交易表走实时，同时保留一条离线全量链路做兜底与对账；维表、配置表这种小表每天全量覆盖最简单可靠。

DataX、SeaTunnel、Debezium + Kafka Connect 与 Flink CDC 的作业配置和选型见 [数据集成工具：DataX、SeaTunnel 与 CDC](./5_data_integration_tools)，本篇接着讲同步策略：全量与增量怎么衔接、怎么做到幂等、怎么对账、上游改表结构怎么办。

---

## 二、全量 + 增量：同步策略设计

### 1、三种同步方式

| 方式 | 做法 | 前提 | 适用 |
|------|------|------|------|
| 每日全量 | 每天整表导出，覆盖当天分区或整表 | 表不大（百万行以内） | 维表、配置表、字典表 |
| 时间戳增量 | 按 `update_time` 拉取一个时间窗内变化的行，合并进全量表 | 有可靠的更新时间列与索引，业务不做硬删除 | 中大型业务表的离线同步 |
| CDC 增量 | 订阅变更日志，按主键 upsert / delete | 开启 ROW 格式 binlog，保留期足够 | 核心交易表、需要感知删除的表 |

时间戳增量有三个经典坑：

- **硬删除丢失**：被 `DELETE` 的行不会出现在增量里，目标端永远留着。业务改为软删除（`is_deleted` 标记），或对这类表改用 CDC，或定期全量对比补删
- **长事务导致漏数**：一个事务 9:59 写入、10:01 才提交，`update_time` 是 9:59，而 10:00 截止的那一批查询时它还不可见，下一批又从 10:00 开始。解决办法是**窗口重叠**：每批多往前拉一段（如 10 分钟），靠幂等合并消除重复
- **更新时间不可靠**：批量脚本直接改库没刷 `update_time`。这类变更只能靠 CDC 或定期全量兜底

### 2、首次全量与增量的衔接

- **CDC 工具**：Flink CDC、Debezium（`snapshot.mode=initial`）、SeaTunnel MySQL-CDC 都内置"先全量快照、再从快照时刻的 binlog 位点接续"，衔接点由工具保证，直接用即可
- **离线链路**：先做一次全量初始化，记下开始时间 T0；之后的增量从 `T0 - 重叠窗口` 开始拉，靠主键合并去重
- **离线全量 + 实时增量混合**：先启动 CDC 作业（从当前位点开始，暂不消费或写入暂存表），再做离线全量，最后从全量开始时刻之前的位点回放增量合并。关键原则是**增量的起点必须早于全量的快照时刻**，宁可重叠，不可留缝

### 3、增量合并进当前表

ODS 增量分区（或 [数据集成工具 · Debezium + Kafka Connect](./5_data_integration_tools#_1、debezium-kafka-connect) 写出的变更日志表）合并进 DWD 当前表，用湖表的 `MERGE INTO` 实现：

```sql
MERGE INTO lake.dwd.dwd_trade_order_full t
USING (
  SELECT order_id, user_id, shop_id, amount, status, order_time, update_time, is_deleted
  FROM (
    SELECT *,
           ROW_NUMBER() OVER (PARTITION BY order_id ORDER BY update_time DESC) AS rn
    FROM lake.ods.ods_order_info_inc
    WHERE dt = '2026-10-09'
  ) x
  WHERE rn = 1
) s
ON t.order_id = s.order_id
WHEN MATCHED AND s.is_deleted = 1 THEN DELETE
WHEN MATCHED AND s.update_time >= t.update_time THEN UPDATE SET
  user_id = s.user_id, shop_id = s.shop_id, amount = s.amount,
  status = s.status, order_time = s.order_time, update_time = s.update_time
WHEN NOT MATCHED AND s.is_deleted = 0 THEN INSERT
  (order_id, user_id, shop_id, amount, status, order_time, update_time)
  VALUES (s.order_id, s.user_id, s.shop_id, s.amount, s.status, s.order_time, s.update_time);
```

- 增量表带软删除标记 `is_deleted`（CDC 链路由变更日志里的 `__deleted` / `__op` 转换而来）
- 先用 `ROW_NUMBER` 在批内按主键去重，否则同一主键在一批里出现多次时，`MERGE` 会因"一个目标行匹配多个源行"而报错
- `s.update_time >= t.update_time` 防止重叠窗口或乱序带来的旧数据覆盖新数据；同一条数据重复合并结果不变
- 软删除标记在合并时转成物理删除，或保留为 DWD 的一个字段，按数仓规范决定

---

## 三、幂等写入

调度重试、手工补数、实时作业从 checkpoint 恢复，都会让同一批数据被写入不止一次。同步链路必须做到**写一次和写多次结果相同**：

| 目标端 | 幂等手段 | 说明 |
|--------|----------|------|
| Hive / 湖表分区 | 分区覆盖写 | Hive `INSERT OVERWRITE ... PARTITION (dt=...)`；DataX `writeMode: truncate`；Spark 设置 `spark.sql.sources.partitionOverwriteMode=dynamic` 后 `INSERT OVERWRITE` 只替换涉及的分区 |
| Iceberg / Hudi / Delta | `MERGE INTO` 按主键合并 | 见第二节，带版本比较条件 |
| Paimon | 主键表 | 同主键后写覆盖先写，`sequence.field` 指定按业务时间判断新旧 |
| Doris / StarRocks | Unique Key / Primary Key 模型 | 同主键覆盖；配合 Stream Load 的 label 去重，同一 label 不会重复导入 |
| MySQL 等关系库 | `INSERT ... ON DUPLICATE KEY UPDATE` 或先删后插（同一事务） | 目标表必须有主键或唯一键 |
| Kafka | 幂等生产者 + 事务 | 见 [Kafka 生产与消费 · 幂等生产者与事务](/messaging/3_kafka_client#三、幂等生产者与事务-exactly-once)；下游消费者仍需自行去重 |

几条原则：

- **只追加的写入天然不幂等**：日志类数据只能追加时，按"批次号 / 分区"覆盖写，或在下游按事件 ID 去重
- **重跑粒度与覆盖粒度一致**：作业按天重跑，就按天分区覆盖；按小时重跑却按天覆盖，会把同一天其他小时的数据清掉
- **两阶段提交管"恰好一次可见"**：Flink 的事务型 Sink、SeaTunnel Doris 的 `sink.enable-2pc` 保证故障恢复后不重复提交，但人工重跑同一时间窗仍要靠主键或分区覆盖

业务系统中的幂等设计（唯一索引、Token、状态机）见 [幂等设计](/architecture/3_idempotence)。

---

## 四、一致性校验与对账

"任务成功"不等于"数据对了"：源端有过滤条件写错、时区错位、字符截断、脏数据被跳过，作业都可能照样成功。对账就是**在源端和目标端按同一口径各算一遍，比较结果**。

### 1、校验层级

| 层级 | 比较内容 | 成本 | 能发现 |
|------|----------|------|--------|
| 行数 | `COUNT(*)` | 最低 | 漏数、重复 |
| 关键指标汇总 | `SUM(amount)`、`COUNT(DISTINCT user_id)` | 低 | 金额精度丢失、错行 |
| 分桶校验和 | 每行拼接后求哈希，按主键分桶求和 | 中 | 任意字段内容不一致，并定位到桶 |
| 抽样逐行比对 | 抽取部分主键全字段对比 | 高 | 具体哪一行、哪一列不同 |

### 2、行数与校验和对账

源端 MySQL（在从库上执行）：

```sql
SELECT order_id % 64 AS bucket,
       COUNT(*)      AS cnt,
       SUM(amount)   AS amt,
       SUM(CRC32(CONCAT_WS('|', order_id, user_id, shop_id, amount, status,
                           DATE_FORMAT(update_time, '%Y-%m-%d %H:%i:%s')))) AS chk
FROM order_info
WHERE order_time >= '2026-10-09' AND order_time < '2026-10-10'
GROUP BY order_id % 64;
```

目标端 Spark SQL：

```sql
SELECT order_id % 64 AS bucket,
       COUNT(*)      AS cnt,
       SUM(amount)   AS amt,
       SUM(crc32(concat_ws('|',
             CAST(order_id AS STRING), CAST(user_id AS STRING), CAST(shop_id AS STRING),
             CAST(amount AS STRING), status,
             date_format(update_time, 'yyyy-MM-dd HH:mm:ss')))) AS chk
FROM lake.dwd.dwd_trade_order_full
WHERE order_time >= TIMESTAMP '2026-10-09 00:00:00'
  AND order_time <  TIMESTAMP '2026-10-10 00:00:00'
GROUP BY order_id % 64;
```

- **两边的拼接结果必须逐字节相同**：数字统一转字符串（`DECIMAL(18,2)` 两边都输出 `199.00`）、时间统一格式与时区（Spark 会话时区 `spark.sql.session.timeZone` 要与 MySQL 连接时区一致）、`CONCAT_WS` 两边都会跳过 `NULL`
- **按主键分桶**：总数对不上时，只需在不一致的桶里继续下钻，不用全表逐行比
- **时间窗选稳定的数据**：实时链路的数据一直在变，对账选 T-1 这类已经稳定的窗口，或在源端与目标端取同一时刻的快照（Iceberg 用 `TIMESTAMP AS OF`）
- **口径一致**：目标端如果做过清洗（过滤测试订单、合并软删除），源端的统计 SQL 要用相同条件

### 3、把对账变成流程

- 对账作为同步任务的**下游节点**挂在调度 DAG 中，失败时阻断后续加工，避免错误数据流到报表（见 [任务调度](./6_scheduling)）
- 设定容忍阈值：实时链路允许极小的延迟误差，离线 T+1 必须完全一致
- 差异处理：按分区重跑同步；多次重跑仍不一致的，转人工排查源端异常写入
- 对账结果、差异明细沉淀为数据质量指标，纳入 [数据治理](./8_governance) 的质量监控

---

## 五、表结构变更处理

上游业务库改表结构是同步链路最常见的故障来源：加了一列下游没有、改了类型写入失败、改了列名数据错位。

### 1、各类变更的风险

| 变更 | 风险 | 推荐处理 |
|------|------|----------|
| 末尾加可空列 | 低 | 允许自动同步到下游 |
| 拓宽类型（`INT → BIGINT`、`VARCHAR(64) → VARCHAR(128)`） | 低 | 允许自动同步；湖表只支持安全拓宽 |
| 删列 | 中：下游报表引用该列会失败 | 下游先标记废弃，确认无引用后再删 |
| 改列名 | 高：按名字映射的链路数据丢失或错位 | 视为"加新列 + 迁移 + 删旧列"，走变更流程 |
| 收窄类型、改语义（金额从元改为分） | 高：静默写错 | 禁止直接改，新建列或新表 |
| 改主键 | 高：upsert 语义改变 | 重建下游表并全量重刷 |

### 2、各工具的能力

| 工具 | 表结构变更处理 |
|------|----------------|
| DataX | 不感知，列名写死在 JSON 里；新增列被忽略，删列会让作业报错 |
| SeaTunnel | CDC Source 开启 `schema-changes.enabled` 后，把 DDL 传给支持演进的 Sink |
| Debezium | 记录 schema 历史，变更后的消息携带新 Schema；能否落地取决于 Sink 与 Converter（Iceberg Sink 开启 `iceberg.tables.evolve-schema-enabled` 后自动加列） |
| Flink CDC 管道 | `schema.change.behavior` 控制 DDL 的应用策略（宽松、尝试演进、严格演进、忽略、报错），见 [Flink CDC](/flink/6_cdc) |
| Iceberg / Paimon | 支持加列、删列、改名、安全拓宽，均为元数据操作 |

### 3、流程比工具更重要

- **DDL 走变更单**：业务库的 DDL 必须经过评审，同步链路负责人是评审人之一；兼容性规则（只加列、只拓宽）写进开发规范
- **先下游、后上游**：需要下游配合的变更（如改类型），先改湖表 / OLAP 表结构，再执行上游 DDL
- **自动演进设白名单**：只对加列、拓宽开启自动同步，删列、改名、收窄统一转成告警，人工确认后处理
- **监控 Schema 差异**：每天比对源表与目标表的列定义，发现漂移及时告警

---

## 小结

- 数据集成分离线批量和实时增量两类：离线按 SQL 拉取，简单但感知不到硬删除；实时订阅 binlog，时效高、能拿到删除，但需要常驻运维。核心表走实时、离线全量兜底是常见组合
- 各工具的配置与选型见 [数据集成工具：DataX、SeaTunnel 与 CDC](./5_data_integration_tools)
- 时间戳增量要防硬删除、长事务和不可靠的更新时间；全量与增量衔接的原则是增量起点早于全量快照，宁重叠不留缝
- 幂等靠分区覆盖、主键合并、带版本比较的 `MERGE`，重跑粒度要与覆盖粒度一致
- 对账按行数、指标汇总、分桶校验和逐层下钻，两端拼接口径必须逐字节一致，并作为调度 DAG 的阻断节点
- 表结构变更要分级处理：加列、拓宽可自动演进，删列、改名、收窄走变更流程
- 本篇只讲同步链路的设计与选型：同步任务的定时触发与依赖编排见 [任务调度](./6_scheduling) 与 [分布式调度](/distributed/7_job_scheduler)，数据质量规则的平台化见 [数据治理](./8_governance)

## 参考资料

- Debezium：[Debezium MySQL Connector](https://debezium.io/documentation/reference/stable/connectors/mysql.html)、[New Record State Extraction](https://debezium.io/documentation/reference/stable/transformations/event-flattening.html)、[Debezium Releases](https://debezium.io/releases/)
- Flink CDC：[Flink CDC Documentation](https://nightlies.apache.org/flink/flink-cdc-docs-stable/)、[Flink CDC 3.6.0 Release Announcement](https://flink.apache.org/2026/03/30/apache-flink-cdc-3.6.0-release-announcement/)
- Iceberg MERGE INTO：[Spark Writes](https://iceberg.apache.org/docs/latest/spark-writes/)

> 下一篇：[数据集成工具：DataX、SeaTunnel 与 CDC](./5_data_integration_tools) —— DataX 作业配置、SeaTunnel 批量与 CDC、Kafka Connect 入湖、Flink CDC、实时选型
