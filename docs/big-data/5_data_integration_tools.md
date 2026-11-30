---
description: DataX 作业配置、SeaTunnel 批量与 CDC、Kafka Connect 入湖、Flink CDC、实时选型
---

# 数据集成工具：DataX、SeaTunnel 与 CDC

> 前置阅读：[数据集成](./5_data_integration)、[CDC 工具](/database/4_practice/8_cdc_tools)

数据集成工具分离线批量和实时增量两类。本篇讲 DataX、SeaTunnel、Kafka Connect 与 Flink CDC 的配置和选型，基线为 Flink CDC 3.6。

---

## 一、DataX：离线批量同步

DataX 是阿里开源的离线同步框架，把同步抽象成 **Reader → Framework → Writer**：Reader 插件读源端，Writer 插件写目标端，Framework 负责切分任务、并发、限速、脏数据统计。一个 Job 按 `splitPk` 切成多个 Task，Task 被分到若干 TaskGroup，每个 Task 由一个 Channel（读写线程对）执行。

### 1、作业 JSON：MySQL 订单增量写入 Hive ODS

先在 Hive 中建好目标表和当天分区（DataX 只负责写文件，不会帮你建表和登记分区）：

```sql
CREATE TABLE IF NOT EXISTS ods.ods_order_info_inc (
  order_id     BIGINT,
  user_id      BIGINT,
  shop_id      BIGINT,
  amount       DECIMAL(18, 2),
  status       STRING,
  order_time   TIMESTAMP,
  update_time  TIMESTAMP
)
PARTITIONED BY (dt STRING)
ROW FORMAT DELIMITED FIELDS TERMINATED BY '\t'
STORED AS TEXTFILE;

ALTER TABLE ods.ods_order_info_inc ADD IF NOT EXISTS PARTITION (dt = '2026-10-09');
```

作业文件 `order_info_inc.json`：

```json
{
  "job": {
    "setting": {
      "speed": {
        "channel": 4
      },
      "errorLimit": {
        "record": 0,
        "percentage": 0
      }
    },
    "content": [
      {
        "reader": {
          "name": "mysqlreader",
          "parameter": {
            "username": "datax_reader",
            "password": "${src_password}",
            "column": ["order_id", "user_id", "shop_id", "amount", "status", "order_time", "update_time"],
            "splitPk": "order_id",
            "where": "update_time >= '${start}' AND update_time < '${end}'",
            "connection": [
              {
                "table": ["order_info"],
                "jdbcUrl": ["jdbc:mysql://mysql-order-replica:3306/shop?useSSL=false&serverTimezone=Asia/Shanghai"]
              }
            ]
          }
        },
        "writer": {
          "name": "hdfswriter",
          "parameter": {
            "defaultFS": "hdfs://namenode:8020",
            "fileType": "text",
            "path": "/user/hive/warehouse/ods.db/ods_order_info_inc/dt=${dt}",
            "fileName": "order_info",
            "column": [
              {"name": "order_id", "type": "BIGINT"},
              {"name": "user_id", "type": "BIGINT"},
              {"name": "shop_id", "type": "BIGINT"},
              {"name": "amount", "type": "STRING"},
              {"name": "status", "type": "STRING"},
              {"name": "order_time", "type": "TIMESTAMP"},
              {"name": "update_time", "type": "TIMESTAMP"}
            ],
            "writeMode": "truncate",
            "fieldDelimiter": "\t"
          }
        }
      }
    ]
  }
}
```

运行（`-p` 传入作业里的 `${变量}`，值里不要带空格）：

```bash
python bin/datax.py \
  -p "-Ddt=2026-10-09 -Dstart=2026-10-09 -Dend=2026-10-10 -Dsrc_password=${SRC_PASSWORD}" \
  job/order_info_inc.json
```

逐项说明：

- **读从库**：`jdbcUrl` 指向只读副本，避免大查询影响主库；`jdbcUrl` 和 `table` 都是数组，必须放在 `connection` 里
- **`splitPk`**：按主键范围切分成多个 Task 并发读，只支持整数主键；不配则单线程读整张表。实际并发受 `channel` 限制
- **`where` 用左闭右开**：`[start, end)` 保证相邻两天既不重不漏；`update_time` 上要有索引，并且业务更新时必须刷新它（`ON UPDATE CURRENT_TIMESTAMP` 或由 ORM 统一维护）
- **`writeMode: truncate`**：写入前清空目标目录下以 `fileName` 为前缀的文件，同一天重跑结果不变，这是离线同步幂等的关键；`append` 重跑会产生重复数据
- **金额声明为 `STRING`**：文本文件里写原样的 `199.00`，由 Hive 按表上的 `DECIMAL(18,2)` 解析，避免经过 `DOUBLE` 丢精度；`fieldDelimiter` 必须与建表语句一致
- **`errorLimit`**：脏数据（类型转换失败等）超过阈值就让作业失败；对账要求严格的表设为 0
- **密码不要写死在 JSON 里**：由调度系统从密钥管理中取出后经环境变量传入；生产上 Hive 表推荐用 ORC / Parquet（`fileType: "orc"`），文本格式只是为了示例直观

`python bin/datax.py -r mysqlreader -w hdfswriter` 可以打印一对 Reader / Writer 的配置模板。

### 2、DataX 的局限

- **只做批**：没有 CDC，捕获不到硬删除，时效受调度周期限制
- **单机进程**：一个 Job 跑在一台机器上，靠多开进程和调度系统分摊，没有分布式容错，失败只能整体重跑
- **不感知表结构**：`column` 写死列名，上游加列不会自动同步；写 `"column": ["*"]` 则上游一改列序就会错位写入
- **社区活跃度下降**：开源版最近一次发布停在 2023 年，新的湖仓目标端（Iceberg、Paimon）需要自己写插件或借助社区分支

存量的 DataX 作业稳定运行就不必急着迁；新建平台、需要 CDC 或湖仓写入时，优先考虑 SeaTunnel 或 Flink CDC。

---

## 二、SeaTunnel：多引擎的数据集成平台

SeaTunnel 的连接器（Connector-V2）与执行引擎解耦，同一份配置可以跑在三种引擎上：

| 引擎 | 启动方式 | 特点 |
|------|----------|------|
| Zeta（SeaTunnel Engine） | `bin/seatunnel.sh` | 官方自研、默认推荐；支持批、流、CDC 多表同步、Schema 演进，资源占用小，可单机或集群部署 |
| Flink | `bin/start-seatunnel-flink-15-connector-v2.sh`（1.15～1.18）、`flink-13`（1.12～1.14） | 复用已有 Flink 集群；官方文档列出的是 Flink 1.x，与本站 Flink 2.2 基线的集群不能直接复用 |
| Spark | `bin/start-seatunnel-spark-3-connector-v2.sh`（Spark 3.x） | 复用已有 Spark 集群，适合批量场景 |

### 1、批量同步：MySQL 订单写入 Doris

配置使用 HOCON 格式，由 `env`、`source`、`transform`（可选）、`sink` 四段组成：

```hocon
env {
  job.mode = "BATCH"
  parallelism = 4
}

source {
  Jdbc {
    url = "jdbc:mysql://mysql-order-replica:3306/shop?serverTimezone=Asia/Shanghai"
    driver = "com.mysql.cj.jdbc.Driver"
    user = "st_reader"
    password = "${SRC_PASSWORD}"
    query = "select order_id, user_id, shop_id, amount, status, order_time, update_time from order_info where update_time >= '${start}' and update_time < '${end}'"
    partition_column = "order_id"
    fetch_size = 5000
    plugin_output = "order_info"
  }
}

sink {
  Doris {
    plugin_input = "order_info"
    fenodes = "doris-fe:8030"
    query-port = 9030
    username = "st_writer"
    password = "${DORIS_PASSWORD}"
    database = "ods"
    table = "ods_order_info_inc"
    sink.label-prefix = "ods_order_info_inc_${start}_${run_id}"
    sink.enable-2pc = "true"
    doris.config {
      format = "json"
      read_json_by_line = "true"
    }
    schema_save_mode = "CREATE_SCHEMA_WHEN_NOT_EXIST"
    data_save_mode = "APPEND_DATA"
  }
}
```

```bash
# 变量值不能含空格；密码不经 -i 传，直接读环境变量 SRC_PASSWORD / DORIS_PASSWORD
./bin/seatunnel.sh --config config/order_info_to_doris.conf \
  -i start=2026-10-09 -i end=2026-10-10 -i run_id=$(date +%s) \
  -m cluster
```

- `plugin_output` / `plugin_input` 用来连接上下游（旧名 `result_table_name` / `source_table_name` 已废弃）
- MySQL 驱动 Jar 需要自行放到 `$SEATUNNEL_HOME/lib/`（Zeta 引擎）
- Doris 目标表建议用 **Unique Key 模型**，`APPEND_DATA` 加主键覆盖写，重跑同一时间窗结果不变；`sink.enable-2pc` 开启两阶段提交，此时 label 为「前缀 + checkpoint ID」，`sink.label-prefix` 要全局唯一，所以前缀里带上每次运行的 `run_id`，否则重跑同一窗口会生成同名 label 而被 Doris 拒绝；重跑幂等靠的是 Unique Key 覆盖，不是 label
- `-m local` 在本机启动一个临时引擎，调试用；`-m cluster`（默认）提交到已部署的 Zeta 集群

### 2、实时同步：MySQL-CDC 多表入湖

把 `job.mode` 改为 `STREAMING`、Source 换成 `MySQL-CDC`，就成了一条实时同步链路：

```hocon
env {
  job.mode = "STREAMING"
  parallelism = 2
  checkpoint.interval = 60000
}

source {
  MySQL-CDC {
    url = "jdbc:mysql://mysql-order:3306/shop"
    username = "st_cdc"
    password = "${CDC_PASSWORD}"
    table-names = ["shop.order_info", "shop.order_item"]
    startup.mode = "initial"
    server-id = "5401-5404"
    schema-changes.enabled = true
  }
}

sink {
  Paimon {
    warehouse = "s3://lake/paimon"
    database = "ods"
    table = "ods_${table_name}_inc"
    paimon.table.write-props = {
      changelog-producer = "input"
    }
  }
}
```

- `startup.mode = "initial"` 先做全量快照再接 binlog；`server-id` 给范围，每个并行读取线程占一个，且不能与其他 binlog 客户端冲突
- `${table_name}` 是 Sink 的保留占位符，按上游表名分别写入 `ods.ods_order_info_inc`、`ods.ods_order_item_inc`
- `schema-changes.enabled` 默认关闭，开启后上游的加列、删列、改名等变更会传给支持 Schema 演进的 Sink（Paimon Sink 支持加列、删列、类型拓宽等）；对 S3 的访问参数按 Paimon Sink 文档配置

### 3、DataX 与 SeaTunnel 怎么选

| 维度 | DataX | SeaTunnel |
|------|-------|-----------|
| 处理模式 | 只有批 | 批、流、CDC |
| 执行形态 | 单机多线程 | Zeta 集群，或跑在 Flink / Spark 上 |
| 容错 | 失败整体重跑 | 基于 checkpoint 断点续传 |
| 多表 / 整库同步 | 一个 Job 一张表（可多张同构表） | 原生支持多表、正则匹配表名 |
| 自动建表与 Schema 演进 | 不支持 | `schema_save_mode` 自动建表，CDC 场景支持 Schema 演进 |
| 湖仓目标端 | 需自研插件 | Iceberg、Paimon、Hudi、Doris、StarRocks 等官方连接器 |
| 社区 | 开源版更新停滞 | ASF 顶级项目，持续发版 |
| 上手成本 | 低，一个 JSON 一个命令 | 中，需要部署引擎集群 |

---

## 三、实时同步：Kafka Connect 与 Flink CDC

MySQL 的 binlog 与账号前置配置、Canal / Debezium 的事件结构见 [CDC 工具](/database/4_practice/8_cdc_tools)。

### 1、Debezium + Kafka Connect

Debezium MySQL Connector 作为 Source 把每张表的变更写入一个 Kafka 主题（`<topic.prefix>.<库>.<表>`），再由 Sink Connector 写到目标端。Kafka 在中间起到**缓冲和多路分发**的作用：同一份订单变更可以同时供湖仓入湖、搜索索引更新、缓存失效等多个下游消费。Kafka Connect 的概念与 Debezium Source 的完整配置见 [Kafka Streams 与 Connect · Kafka Connect](/messaging/4_kafka_streams#二、kafka-connect)，这里给出写入 Iceberg 的 Sink（Iceberg 1.7 起官方自带 Kafka Connect Sink）：

```json
{
  "name": "iceberg-order-info-sink",
  "config": {
    "connector.class": "org.apache.iceberg.connect.IcebergSinkConnector",
    "tasks.max": "2",
    "topics": "mysql-order.shop.order_info",
    "transforms": "unwrap",
    "transforms.unwrap.type": "io.debezium.transforms.ExtractNewRecordState",
    "transforms.unwrap.add.fields": "op,source.ts_ms",
    "transforms.unwrap.delete.tombstone.handling.mode": "rewrite",
    "iceberg.tables": "ods.ods_order_info_changelog",
    "iceberg.tables.auto-create-enabled": "true",
    "iceberg.tables.evolve-schema-enabled": "true",
    "iceberg.catalog.type": "rest",
    "iceberg.catalog.uri": "http://polaris:8181/api/catalog",
    "iceberg.catalog.warehouse": "lake",
    "iceberg.catalog.credential": "${env:POLARIS_CREDENTIAL}",
    "iceberg.control.commit.interval-ms": "60000"
  }
}
```

- `ExtractNewRecordState` 把 Debezium 的 `before` / `after` 信封展开成一行；`add.fields` 追加 `__op`（c / u / d / r）和 `__source_ts_ms`；`rewrite` 把删除事件改写成带 `__deleted = true` 的普通记录，删除信息不会丢
- 这样写出的是一张**只追加的变更日志表**，再由下游 Spark 作业按主键取最新一条 `MERGE` 进 ODS 当前表（写法见 [数据集成 · 增量合并进当前表](./5_data_integration#_3、增量合并进当前表)）；比起让 Sink 直接 upsert，这种两段式更容易回溯和对账
- Sink 按 `commit.interval-ms` 周期性地协调各 Task 统一提交一个 Iceberg 快照（默认 5 分钟），依赖 Kafka 事务（KIP-447）实现精确一次；间隔越短，小文件越多
- `${env:...}` 需要在 Connect Worker 配置中启用 `EnvVarConfigProvider`；写入带 Schema 的表要求消息有 Schema（Avro + Schema Registry，或开启 `schemas.enable` 的 JSON）

### 2、Flink CDC

Flink CDC（3.6 兼容 Flink 1.20 / 2.2）不经过 Kafka，直接从 binlog 读到目标表：全量快照阶段无锁并行读取，结束后自动切换到 binlog，两阶段的衔接由框架保证。只做"把业务库整库复制到湖仓 / Doris"时，用 YAML 数据管道一个配置文件即可，自动建表并跟随上游 DDL；要在同步途中做关联、聚合时用 CDC Source 加 Flink SQL。增量快照原理、管道写法与精确一次的边界见 [Flink CDC](/flink/6_cdc)，本篇不再重复。

### 3、实时链路选型

| 场景 | 推荐 |
|------|------|
| 同一份变更要供多个下游消费（入湖 + 搜索 + 缓存失效） | Debezium + Kafka，下游各自用 Sink 或消费者 |
| 只把业务库整库复制到 Paimon / Doris / StarRocks，要求自动建表和 Schema 演进 | Flink CDC YAML 管道，或 SeaTunnel MySQL-CDC |
| 同步途中要做维表关联、打宽、聚合 | Flink CDC Source + Flink SQL |
| 已有 Kafka Connect 集群、团队不熟 Flink | Debezium + Kafka Connect + Iceberg Sink |
| 源库种类多（MySQL、PostgreSQL、Oracle、MongoDB 混合） | Debezium 覆盖最广，其次 Flink CDC |

无论哪种方案，实时链路都要监控三件事：**同步延迟**（源端提交时间与目标端可见时间之差）、**binlog 保留是否够长**（作业停机时间必须短于 binlog 保留期，否则只能重新全量）、**目标端提交是否卡住**（checkpoint 失败、Sink 提交超时）。

---

## 小结

- DataX 是"Reader + Writer"的单机批同步框架，关键配置是 `splitPk`、左闭右开的 `where` 与 `writeMode: truncate`；只做批、无分布式容错、不感知表结构，社区已停滞，新平台优先 SeaTunnel
- SeaTunnel 的连接器与引擎解耦，可跑在 Zeta、Flink、Spark 上，原生支持多表、CDC、自动建表和 Schema 演进；写 Doris 开启两阶段提交时 label 前缀要带 `run_id`，重跑幂等靠 Unique Key 覆盖
- 实时入湖：多下游共享变更用 Debezium + Kafka Connect（Iceberg 官方 Sink），写成只追加的变更日志表再 `MERGE`；整库复制和流中加工用 Flink CDC
- 实时链路都要监控同步延迟、binlog 保留期与目标端提交是否卡住
- 全量与增量怎么衔接、幂等写入、对账和表结构变更见 [数据集成](./5_data_integration)

## 参考资料

- DataX：[DataX GitHub](https://github.com/alibaba/DataX)、[DataX 快速开始](https://github.com/alibaba/DataX/blob/master/userGuid.md)
- DataX 插件文档：[MysqlReader](https://github.com/alibaba/DataX/blob/master/mysqlreader/doc/mysqlreader.md)、[HdfsWriter](https://github.com/alibaba/DataX/blob/master/hdfswriter/doc/hdfswriter.md)
- SeaTunnel 配置与变量替换：[SeaTunnel Config File](https://seatunnel.apache.org/docs/3.0.0/introduction/concepts/config)、[Sink 参数占位符](https://seatunnel.apache.org/docs/3.0.0/introduction/configuration/sink-options-placeholders)、[Schema 演进](https://seatunnel.apache.org/docs/3.0.0/introduction/configuration/schema-evolution)
- SeaTunnel 连接器：[JDBC Source](https://seatunnel.apache.org/docs/3.0.0/connectors/source/Jdbc)、[MySQL-CDC Source](https://seatunnel.apache.org/docs/3.0.0/connectors/source/MySQL-CDC)、[Doris Sink](https://seatunnel.apache.org/docs/3.0.0/connectors/sink/Doris)、[Paimon Sink](https://seatunnel.apache.org/docs/3.0.0/connectors/sink/Paimon)
- SeaTunnel 引擎与命令：[Command Usage](https://seatunnel.apache.org/docs/3.0.0/engines/command/usage)、[Quick Start With Flink](https://seatunnel.apache.org/docs/3.0.0/getting-started/locally/quick-start-flink)、[Zeta 本地模式部署](https://seatunnel.apache.org/docs/3.0.0/engines/zeta/local-mode-deployment)
- SeaTunnel 版本发布：[SeaTunnel Releases](https://github.com/apache/seatunnel/releases)
- Iceberg Kafka Connect Sink：[Kafka Connect](https://iceberg.apache.org/docs/latest/kafka-connect/)
- Debezium：[Debezium MySQL Connector](https://debezium.io/documentation/reference/stable/connectors/mysql.html)、[New Record State Extraction](https://debezium.io/documentation/reference/stable/transformations/event-flattening.html)、[Debezium Releases](https://debezium.io/releases/)
- Kafka Connect 配置提供者：[Kafka Connect - Externalizing Secrets](https://kafka.apache.org/documentation/#connect_configproviders)
- Flink CDC：[Flink CDC Documentation](https://nightlies.apache.org/flink/flink-cdc-docs-stable/)、[Flink CDC 3.6.0 Release Announcement](https://flink.apache.org/2026/03/30/apache-flink-cdc-3.6.0-release-announcement/)

> 下一篇：[任务调度](./6_scheduling) —— DAG 依赖、数据时间与运行时间、DolphinScheduler、补数与重跑、幂等分区覆盖、Airflow 3、SLA
