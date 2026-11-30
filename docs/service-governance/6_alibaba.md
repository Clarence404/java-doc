---
description: 版本对齐、Nacos 部署要点、Seata AT 模式接入与配置、整体组合架构
---

# Spring Cloud Alibaba

> 前置阅读：[流量治理](./5_traffic_governance)

Nacos + Sentinel + Seata 是国内最常用的 Spring Cloud 组合。本篇讲版本对齐、Nacos 部署要点、Seata AT 模式的两阶段机制与生产配置，以及整体组合架构。

---

## 一、定位与版本对齐

| 能力 | 抽象层 | Alibaba 落地实现 |
|------|-------|-----------------|
| 注册发现 | [注册发现](./1_service_registry) | Nacos Discovery |
| 配置中心 | [配置中心](./4_config_center) | Nacos Config |
| 限流熔断 | [流量治理](./5_traffic_governance) | Sentinel |
| 分布式事务 | [分布式事务](/distributed/5_transaction) | Seata |
| 消息驱动 | [Spring Cloud Stream](./7_stream) | RocketMQ Binder |

**版本对齐是第一大坑**：Spring Boot、Spring Cloud、Spring Cloud Alibaba 三者强绑定，必须按官方版本说明对表选择。

| Spring Cloud Alibaba | Spring Cloud | Spring Boot | Nacos | Sentinel | Seata | RocketMQ |
|------|------|------|------|------|------|------|
| 2025.1.0.0 | 2025.1.x（Oakwood） | 4.0.x | 3.1.1 | 1.8.9 | 2.5.0 | 5.3.1 |
| 2025.0.0.0 | 2025.0.x（Northfields） | 3.5.x | 3.0.3 | 1.8.9 | 2.5.0 | 5.3.1 |

Spring Cloud 2025.1.2 起支持 Boot 4.1，升级 Boot 小版本前先确认 SCA 对应版本已发布；SCA 2025.1.0.0 的官方对表只写了 Boot 4.0.x，没有声明 4.1，示例仓库 [mall-evolution](https://github.com/Clarence404/mall-evolution) 实测 Boot 4.1.2 + Spring Cloud 2025.1.4 + SCA 2025.1.0.0 可用；Boot 3.5 的开源支持已于 2026-06 结束，2025.0 这一行只适合存量项目。

```xml
<parent>
  <groupId>org.springframework.boot</groupId>
  <artifactId>spring-boot-starter-parent</artifactId>
  <version>4.0.6</version>
</parent>

<dependencyManagement>
  <dependencies>
    <dependency>
      <groupId>org.springframework.cloud</groupId>
      <artifactId>spring-cloud-dependencies</artifactId>
      <version>2025.1.1</version>
      <type>pom</type>
      <scope>import</scope>
    </dependency>
    <dependency>
      <groupId>com.alibaba.cloud</groupId>
      <artifactId>spring-cloud-alibaba-dependencies</artifactId>
      <version>2025.1.0.0</version>
      <type>pom</type>
      <scope>import</scope>
    </dependency>
  </dependencies>
</dependencyManagement>
```

上面的 Boot 与 Spring Cloud 补丁版本仅作示意，以发布说明中的组合为准。SCA 2025.1 起不再支持 bootstrap 配置，Nacos 配置统一用 `spring.config.import` 加载。

---

## 二、Nacos

Nacos 的注册发现机制（gRPC 长连接、临时与持久实例、保护阈值）见 [注册发现](./1_service_registry)，配置接入与刷新链路见 [配置中心](./4_config_center)。生产部署要点：

- 集群至少 3 节点，外置 MySQL 存储，客户端配置多个地址或通过 VIP / 域名访问
- 放通端口：8848（HTTP）、9848（客户端 gRPC）、9849（节点间 gRPC）；Nacos 3.x 的控制台使用独立端口（文档示例为 8080）
- Nacos 3.x 服务端要求 JDK 17，控制台默认开启鉴权；客户端 API 鉴权（`nacos.core.auth.enabled`）默认关闭，生产应打开，客户端配置 `spring.cloud.nacos.username` / `password`
- 命名空间、分组、dataId 的规划在接入前定好，后期迁移代价很大

---

## 三、Sentinel：流控与熔断

Sentinel 负责流控、熔断与系统保护：用 `@SentinelResource` 定义资源，`blockHandler` 处理规则拦截、`fallback` 处理业务异常，生产规则持久化到 Nacos，数据流向是 Nacos → 应用。依赖与控制台、常用规则、OpenFeign 集成、规则持久化与 Slot 链见 [Sentinel](./6_alibaba_sentinel)。

---

## 四、Seata：分布式事务

**能不用分布式事务就不用**：优先考虑事务消息、本地消息表、对账补偿，Seata 是「必须同步得到一致结果」时的选项。各方案的原理与选型见 [分布式事务](/distributed/5_transaction)，本节只讲 Seata 在 Spring Cloud 中的落地。

### 1、依赖与版本

Seata 已进入 Apache 基金会，2.1 起 Maven groupId 为 `org.apache.seata`（2.0.0 及以前为 `io.seata`），包名同步改为 `org.apache.seata.*`（保留了兼容旧 `io.seata` 包名的过渡模块）。SCA 2025.1 的 BOM 自带 Seata 2.5.0，可显式覆盖到最新稳定版 2.6.0；无论选哪个，seata-server 与客户端版本保持一致。

```xml
<dependency>
  <groupId>com.alibaba.cloud</groupId>
  <artifactId>spring-cloud-starter-alibaba-seata</artifactId>
</dependency>
```

### 2、AT 模式两阶段

AT 模式由 TC（独立部署的 seata-server）、TM（`@GlobalTransactional` 发起方）、RM（参与方的数据源代理）协作：一阶段业务 SQL 与 `undo_log` 同一本地事务提交并持有全局锁，二阶段提交时异步删日志、回滚时按前镜像补偿。两阶段流程、读写隔离与回滚失败的原因见 [分布式事务 · AT 模式](/distributed/5_transaction#_3、at-模式)，本篇只讲接入。

### 3、代码与配置

`@GlobalTransactional` 只加在事务发起方（完整示例见 [分布式事务 · AT 模式](/distributed/5_transaction#_3、at-模式)），参与方只需接入 Seata 数据源代理。客户端配置：

```yaml
seata:
  application-id: order-service
  tx-service-group: order_tx_group
  service:
    vgroup-mapping:
      order_tx_group: default       # 事务分组映射到 TC 集群名
  registry:
    type: nacos                     # 通过 Nacos 发现 seata-server
    nacos:
      server-addr: 127.0.0.1:8848
      application: seata-server
      group: SEATA_GROUP
```

- 每个参与方的业务库都要建 `undo_log` 表；参与方方法不加 `@GlobalTransactional`
- 全局事务 ID（XID）需要随调用透传，Seata starter 为 OpenFeign 等常用客户端自动处理；其他客户端要自行把 `RootContext.getXID()` 放入请求头 `TX_XID`，并在下游绑定
- 下游返回错误码而不抛异常时，发起方要自己判断并抛出异常，否则全局事务会被提交
- seata-server 生产使用 db 或 raft 存储模式，多节点部署

### 4、模式选择

Spring Cloud 链路里默认用 AT（关系库常规 CRUD，零侵入）；资金类、需要资源预留或涉及非数据库资源用 TCC，长流程用 Saga，强一致低并发用 XA。四种模式的一致性、隔离与性能对比见 [分布式事务 · 四种模式](/distributed/5_transaction#_2、四种模式)，TCC 的空回滚、悬挂、幂等见 [TCC](/distributed/5_transaction#三、tcc)。

---

## 五、整体组合架构

| 层次 | 组件 | 说明 |
|------|------|------|
| 网关 | Spring Cloud Gateway（Server WebFlux） | 配合 Sentinel 网关流控适配模块 |
| 注册 / 配置 | Nacos 集群（3 节点 + MySQL） | 临时实例走 gRPC 长连接 |
| 服务通信 | HTTP Service Clients / OpenFeign + LoadBalancer | 存量 Feign 接 Sentinel 降级 |
| 流控熔断 | Sentinel + Nacos 规则持久化 | 规则只在 Nacos 修改 |
| 分布式事务 | Seata（AT 模式，seata-server 注册进 Nacos） | 仅用于必须同步一致的链路 |
| 消息 | RocketMQ（Spring Cloud Stream Binder 或原生客户端） | 事务消息覆盖大部分最终一致场景 |
| 可观测 | Micrometer Tracing + SkyWalking / Prometheus | 链路、指标、日志关联 traceId |

![Spring Cloud Alibaba 技术栈](../assets/service-governance/sca-stack.svg)

---

## 小结

- Boot 4.0 对应 Spring Cloud 2025.1 与 SCA 2025.1.0.0（Nacos 3.1.1、Sentinel 1.8.9、Seata 2.5.0），Boot 3.5 对应 2025.0 系列；同时导入 Spring Cloud 与 SCA 两个 BOM
- SCA 2025.1 取消 bootstrap，Nacos 配置统一 `spring.config.import`；Nacos 机制细节在注册发现与配置中心两篇
- Sentinel 用 `@SentinelResource` 定义资源，生产规则只在 Nacos 修改；规则写法、Feign 集成与 Slot 链见 [Sentinel](./6_alibaba_sentinel)
- Seata 归属 Apache，2.1 起包名 `org.apache.seata`；接入要点：发起方加 `@GlobalTransactional`、各参与库建 `undo_log`、XID 随调用透传、下游返回错误码时发起方要主动抛异常
- 分布式事务能不用就不用，模式选择与理论在分布式基础模块

## 参考资料

- Spring Cloud Alibaba：[https://sca.aliyun.com/](https://sca.aliyun.com/)
- 版本说明：[https://sca.aliyun.com/docs/2025.x/overview/version-explain/](https://sca.aliyun.com/docs/2025.x/overview/version-explain/)
- Apache Seata：[https://seata.apache.org/](https://seata.apache.org/)
- Nacos：[https://nacos.io/docs/latest/what-is-nacos/](https://nacos.io/docs/latest/what-is-nacos/)

> 下一篇：[Sentinel](./6_alibaba_sentinel) —— 资源定义与兜底、流控熔断与热点规则、OpenFeign 集成、Nacos 规则持久化、Slot 链
