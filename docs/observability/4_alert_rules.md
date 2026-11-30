---
description: 好告警四条标准、告警来源分层、告警生命周期、规则写法、promtool 单测、PrometheusRule
---

# Prometheus 告警规则

> 前置阅读：[指标监控](./2_metrics)、[Actuator 监控](/spring-boot/11_actuator)、[可用性度量](/high-avail/1_sla_slo)

告警是指标出异常时把问题及时、准确通知到人的机制，规则决定什么情况下该叫人。本篇讲好告警标准、告警来源分层、Prometheus 告警规则的写法与测试，基线为 Prometheus 3。

---

## 一、什么是好告警

示例以 order-service 为对象，版本为 Prometheus 3.x、Alertmanager 0.34（2026 年 10 月）。

### 1、四条标准

告警的唯一目的是**让人采取行动**。每多一条无须处理的告警，值班人对下一条告警的信任就少一分，最后真正的故障被淹没在噪声里。一条合格的告警应同时满足：

| 标准 | 含义 | 反例 |
|------|------|------|
| 可行动 | 收到后有明确的事要做，且必须由人做 | 「CPU 使用率 80%」，看完什么也不用做 |
| 对准症状 | 告警用户能感知到的问题（失败、变慢、不可达），而不是内部原因 | 「某个线程池队列有积压」，但接口成功率和延迟都正常 |
| 紧急度匹配通知方式 | 需要立即处理的才打电话，其余进群或进工单 | 磁盘 7 天后写满，半夜电话叫醒值班 |
| 有 Runbook | 每条告警附处置手册链接：含义、影响、排查步骤、止血手段 | 告警只有一句「order-service 异常」 |

「对准症状」不等于不监控原因。原因类指标（线程池、连接池、GC、磁盘）照样采集、上看板，只是**不直接呼叫人**：它们作为 warning 进群、作为定位线索出现在 Runbook 里，或者作为「快要出事」的预警（如磁盘按趋势预测写满）。

| 层次 | 示例 | 通知方式 |
|------|------|---------|
| 症状（用户可感知） | 下单成功率下降、P99 超标、拨测失败、错误预算快速燃烧 | critical：电话 / 短信 + 值班群 |
| 原因（即将影响用户） | 连接池等待、消费积压持续增长、老年代 GC 后仍接近满 | warning：团队工作群 |
| 趋势（需要计划处理） | 磁盘 3 天内写满、证书 14 天内过期 | info：邮件或工单 |

告警级别（critical / warning / info）与故障级别（P0–P3）是两回事：前者决定**怎么通知**，后者是故障发生后对**影响范围**的判定，后者见 [故障应急与复盘](/high-avail/11_incident_response) 第一节。

### 2、告警来源分层

| 来源 | 工具 | 发现什么 | 特点 |
|------|------|---------|------|
| 黑盒探测 | blackbox_exporter、外部拨测平台 | 从用户视角看「能不能访问」：DNS、TLS、HTTP 状态码 | 最接近用户感受；应用完全收不到请求时只有它能发现 |
| 指标 | Prometheus 告警规则 | 错误率、延迟、饱和度、资源 | 主力，规则表达力强、成本低 |
| 日志 | Loki Ruler、Elasticsearch Watcher | 特定错误关键字、异常堆栈突增 | 适合指标覆盖不到的场景，查询成本高，规则要少而精 |
| 链路 | Trace 后端的 RED 指标（由 Span 派生） | 某条调用链、某个下游的延迟与错误 | 通常先转成指标再告警，而不是直接对 Span 告警 |

实践中以指标告警为主、黑盒探测兜底，日志告警只用于少数「只在日志里出现」的信号（如对账失败、支付回调验签失败）。Loki Ruler 的规则格式与 Prometheus 相同，只是 `expr` 写 LogQL。下例的流标签沿用 [日志体系](./1_logging) 的 OTel 采集路线：Loki 把资源属性 `k8s.namespace.name`、`service.name` 转成标签 `k8s_namespace_name`、`service_name`，用 Fluent Bit 等其他 Agent 时按实际标签名替换：

```yaml
# Loki ruler 规则文件：订单服务错误日志占比超过 5%
groups:
  - name: order-service-logs
    rules:
      - alert: OrderServiceErrorLogRatioHigh
        expr: |
          sum by (service_name) (rate({k8s_namespace_name="order", service_name="order-service"} |= "ERROR" [5m]))
          /
          sum by (service_name) (rate({k8s_namespace_name="order", service_name="order-service"} [5m]))
          > 0.05
        for: 10m
        labels:
          severity: warning
          team: order
        annotations:
          summary: "order-service ERROR 日志占比 {{ $value | humanizePercentage }}"
          runbook_url: "https://wiki.example.com/runbook/order-service#error-log-ratio"
```

日志的采集与结构化见 [日志体系](./1_logging)，链路派生指标见 [链路追踪](./3_tracing)。

---

## 二、Prometheus 告警规则

### 1、告警的生命周期

Prometheus 按 `evaluation_interval`（全局默认 1m）周期性计算规则表达式，表达式返回的**每条时间序列**都是一个告警实例：

| 状态 | 含义 |
|------|------|
| inactive | 表达式没有返回该序列 |
| pending | 表达式返回了该序列，但持续时间还不到 `for` |
| firing | 持续时间达到 `for`，Prometheus 开始把告警推给 Alertmanager |

- **`for`**：条件必须连续满足这么久才触发，过滤瞬时毛刺。中途有一次不满足就回到 inactive，重新计时
- **`keep_firing_for`**：条件不再满足后继续保持 firing 一段时间，防止指标在阈值附近来回跳时反复「触发 → 恢复 → 触发」
- **`labels`**：附加到告警上的标签，用于 Alertmanager 路由和抑制，`severity`、`team` 是最常用的两个
- **`annotations`**：给人看的信息，`summary`、`description`、`runbook_url` 是约定俗成的键，可以用 `{{ $labels.xxx }}` 和 `{{ $value }}` 模板

Prometheus 侧的接入配置：

```yaml
# prometheus.yml
global:
  evaluation_interval: 1m
rule_files:
  - /etc/prometheus/rules/*.yml
alerting:
  alertmanagers:
    - static_configs:
        - targets: ['alertmanager-0:9093', 'alertmanager-1:9093', 'alertmanager-2:9093']
```

注意 `targets` 要列出**全部** Alertmanager 实例，不要在前面挂负载均衡，原因见 [Alertmanager 路由与通知 · 高可用](./5_alertmanager#_3、高可用)。

### 2、order-service 的规则文件

下面的规则依赖 [Actuator 监控](/spring-boot/11_actuator) 中的配置：指标带公共标签 `application`，并开启了 `http.server.requests` 的直方图桶（否则没有 `_bucket` 序列，P99 无法计算）。抓取任务名为 `order-service`。

```yaml
# /etc/prometheus/rules/order-service-alerts.yml
groups:
  - name: order-service-availability
    rules:
      # 单个实例抓取失败：其余副本仍在服务，进群即可
      - alert: OrderServiceInstanceDown
        expr: up{job="order-service"} == 0
        for: 2m
        labels:
          severity: warning
          team: order
          application: order-service
        annotations:
          summary: "order-service 实例 {{ $labels.instance }} 抓取失败"
          description: "实例已连续 2 分钟无法抓取 /actuator/prometheus，检查进程、探针与网络策略。"
          runbook_url: "https://wiki.example.com/runbook/order-service#instance-down"

      # 全部实例不可用，或抓取目标从服务发现中消失
      - alert: OrderServiceAllDown
        expr: sum(up{job="order-service"}) == 0 or absent(up{job="order-service"})
        for: 1m
        labels:
          severity: critical
          team: order
          application: order-service
        annotations:
          summary: "order-service 没有任何可用实例"
          runbook_url: "https://wiki.example.com/runbook/order-service#all-down"

      # 5xx 比例超过 5%，且每秒请求数大于 1，避免低流量时一两个错误就触发
      - alert: OrderServiceHighErrorRate
        expr: |
          (
            sum by (application) (rate(http_server_requests_seconds_count{application="order-service", status=~"5.."}[5m]))
            /
            sum by (application) (rate(http_server_requests_seconds_count{application="order-service"}[5m]))
          ) > 0.05
          and
          sum by (application) (rate(http_server_requests_seconds_count{application="order-service"}[5m])) > 1
        for: 5m
        labels:
          severity: critical
          team: order
        annotations:
          summary: "order-service 5xx 比例 {{ $value | humanizePercentage }}"
          runbook_url: "https://wiki.example.com/runbook/order-service#high-error-rate"

      # P99 延迟超过 1 秒，排除 Actuator 端点
      - alert: OrderServiceHighLatencyP99
        expr: |
          histogram_quantile(0.99,
            sum by (application, le) (
              rate(http_server_requests_seconds_bucket{application="order-service", uri!~"/actuator.*"}[5m])
            )
          ) > 1
        for: 10m
        labels:
          severity: warning
          team: order
        annotations:
          summary: "order-service P99 延迟 {{ $value | humanizeDuration }}"
          runbook_url: "https://wiki.example.com/runbook/order-service#high-latency"

  - name: order-service-saturation
    rules:
      # 老年代 GC 后存活数据接近上限：内存泄漏或堆偏小的信号
      - alert: OrderServiceOldGenNearlyFull
        expr: |
          jvm_gc_live_data_size_bytes{application="order-service"}
          /
          jvm_gc_max_data_size_bytes{application="order-service"} > 0.85
        for: 15m
        labels:
          severity: warning
          team: order
        annotations:
          summary: "{{ $labels.instance }} 老年代 GC 后占用 {{ $value | humanizePercentage }}"
          runbook_url: "https://wiki.example.com/runbook/order-service#old-gen"

      # Hikari 连接池有线程持续排队等连接
      - alert: OrderServiceDbPoolPending
        expr: max by (application, instance, pool) (hikaricp_connections_pending{application="order-service"}) > 5
        for: 5m
        labels:
          severity: warning
          team: order
        annotations:
          summary: "{{ $labels.instance }} 连接池 {{ $labels.pool }} 等待线程 {{ $value }}"
          runbook_url: "https://wiki.example.com/runbook/order-service#db-pool"

      # Kafka 消费积压超过 1 万条且仍在增长（指标来自 kafka_exporter）
      - alert: OrderConsumerLagGrowing
        expr: |
          sum by (consumergroup, topic) (kafka_consumergroup_lag{consumergroup="order-service"}) > 10000
          and
          sum by (consumergroup, topic) (delta(kafka_consumergroup_lag{consumergroup="order-service"}[10m])) > 0
        for: 10m
        labels:
          severity: warning
          team: order
          application: order-service
        annotations:
          summary: "{{ $labels.topic }} 消费积压 {{ $value }} 条且持续增长"
          runbook_url: "https://wiki.example.com/runbook/order-service#consumer-lag"

  - name: order-service-probe
    rules:
      # 黑盒拨测：从集群外访问下单健康接口失败
      - alert: OrderApiProbeFailed
        expr: probe_success{job="blackbox-order-api"} == 0
        for: 2m
        labels:
          severity: critical
          team: order
          application: order-service
        annotations:
          summary: "拨测 {{ $labels.instance }} 失败"
          runbook_url: "https://wiki.example.com/runbook/order-service#probe-failed"

  - name: meta
    rules:
      # 告警链路心跳：永远触发，由外部心跳服务检测「长时间没收到」
      - alert: Watchdog
        expr: vector(1)
        labels:
          severity: none
        annotations:
          summary: "告警链路心跳，始终处于 firing 状态"
```

几个写法上的要点：

- **`and` 保留左侧的值**：错误率规则里 `$value` 是比例而不是 QPS，所以注解里能用 `humanizePercentage`
- **`by` 子句两侧要一致**：`and` 按标签集合做匹配，左右两边都 `sum by (application)` 才能对上
- **用 `absent()` 兜底**：目标从服务发现中消失时 `up` 序列根本不存在，`up == 0` 永远不会触发
- **规则标签补齐 `application`**：`up` 和 `kafka_consumergroup_lag` 本身没有 `application` 标签，在规则里补上，Alertmanager 才能按它统一分组和抑制
- **阈值来自 SLO 和压测，而不是拍脑袋**：P99 的 1 秒、错误率的 5% 应与 [可用性度量](/high-avail/1_sla_slo) 中的 SLO 对齐

告警表达式中重复出现的计算（如各服务的错误率）应提取为 recording rule 预先计算，[可用性度量 · 燃烧速率告警](/high-avail/1_sla_slo#_2、燃烧速率告警) 中的规则就是这种写法；PromQL 本身见 [指标监控](./2_metrics)。

### 3、用 promtool 测试规则

规则也是代码，应该在 CI 中校验语法并做单元测试。先检查语法：

```bash
promtool check rules /etc/prometheus/rules/order-service-alerts.yml
```

再为关键规则写测试，用合成的时间序列验证「何时 pending、何时 firing、注解渲染成什么样」：

```yaml
# order-service-alerts.test.yml
rule_files:
  - order-service-alerts.yml
evaluation_interval: 1m
tests:
  - interval: 1m
    input_series:
      # 前 2 分钟正常，之后持续抓取失败
      - series: 'up{job="order-service", instance="order-1:8081"}'
        values: '1 1 0x10'
    alert_rule_test:
      - eval_time: 3m
        alertname: OrderServiceInstanceDown
        exp_alerts: []          # 只失败了 1 分钟，仍在 pending
      - eval_time: 5m
        alertname: OrderServiceInstanceDown
        exp_alerts:
          - exp_labels:
              severity: warning
              team: order
              application: order-service
              job: order-service
              instance: order-1:8081
            exp_annotations:
              summary: "order-service 实例 order-1:8081 抓取失败"
              description: "实例已连续 2 分钟无法抓取 /actuator/prometheus，检查进程、探针与网络策略。"
              runbook_url: "https://wiki.example.com/runbook/order-service#instance-down"
```

```bash
promtool test rules order-service-alerts.test.yml
```

测试只比对 firing 的告警，pending 状态视为「没有告警」。Spring Boot 或 Micrometer 升级时指标名、标签可能变化，这类测试配合 `absent()` 守卫能尽早发现「规则还在、但再也匹配不到数据」的问题。

### 4、在 Kubernetes 中管理规则

用 kube-prometheus-stack（安装见 [Helm](/cloud-native/8_helm)）时，规则以 `PrometheusRule` 资源随应用一起交付，Prometheus Operator 自动加载：

```yaml
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: order-service-alerts
  namespace: order
  labels:
    release: monitoring        # 需匹配 Prometheus 的 ruleSelector，默认是 Helm release 名
spec:
  groups:
    - name: order-service-availability
      rules:
        - alert: OrderServiceInstanceDown
          expr: up{job="order-service"} == 0
          for: 2m
          labels:
            severity: warning
            team: order
            application: order-service
          annotations:
            summary: "order-service 实例 {{ $labels.instance }} 抓取失败"
            runbook_url: "https://wiki.example.com/runbook/order-service#instance-down"
```

规则写好却不生效，最常见的原因就是标签和 `ruleSelector` 对不上。规则文件和应用代码放在同一仓库，由 [CI/CD](/devops/4_ci_cd) 运行 promtool 校验后再通过 GitOps 同步。

规则触发之后，分组、抑制、静默和通知渠道都交给 Alertmanager，见 [Alertmanager 路由与通知](./5_alertmanager)。

---

## 小结

- 告警只为驱动行动：对准用户可感知的症状，紧急度决定通知方式，每条带 Runbook
- 以指标告警为主、黑盒探测兜底，日志告警只用于少数「只在日志里出现」的信号
- Prometheus 规则用 `for` 过滤毛刺、`keep_firing_for` 防抖、`absent()` 防漏，标签决定路由，注解给人看
- 规则里补齐 `application` 等标签，阈值与 SLO 对齐，重复出现的计算提取为 recording rule
- 规则进仓库并用 promtool 校验与单测；Kubernetes 中以 `PrometheusRule` 交付，标签要匹配 `ruleSelector`

相关内容：SLO、错误预算和燃烧速率的计算见 [可用性度量](/high-avail/1_sla_slo)；应用侧如何暴露 `/actuator/prometheus` 指标见 [Actuator 监控](/spring-boot/11_actuator) 第六节；Prometheus 长期存储与高可用见 [时序数据库概览](/nosql/8_tsdb)。

## 参考资料

- 告警规则：[Prometheus Alerting rules](https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/)
- 规则单元测试：[Unit testing for rules](https://prometheus.io/docs/prometheus/latest/configuration/unit_testing_rules/)
- 模板函数（humanizePercentage 等）：[Template reference](https://prometheus.io/docs/prometheus/latest/configuration/template_reference/)
- 告警实践：[Prometheus Alerting best practices](https://prometheus.io/docs/practices/alerting/)
- PrometheusRule：[Prometheus Operator API reference](https://prometheus-operator.dev/docs/api-reference/api/)
- Loki 告警规则：[Loki Alerting and recording rules](https://grafana.com/docs/loki/latest/alert/)
- SRE 告警理念：[Google SRE Book - Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/)

> 下一篇：[Alertmanager 路由与通知](./5_alertmanager) —— 告警路由流程、路由树与 amtool、分组与三个时间参数、抑制、静默、集群高可用、钉钉与飞书通知接入
