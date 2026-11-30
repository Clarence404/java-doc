---
description: 告警路由流程、路由树与 amtool、分组与三个时间参数、抑制、静默、集群高可用、钉钉与飞书通知接入
---

# Alertmanager 路由与通知

> 前置阅读：[Prometheus 告警规则](./4_alert_rules)

Alertmanager 接收 Prometheus 推来的告警，负责分组、抑制、静默和路由，再送到各通知渠道。本篇讲路由树与分组参数、抑制静默与集群高可用、钉钉与飞书接入，基线为 Prometheus 3。

---

## 一、Alertmanager 路由与通知

示例沿用 [Prometheus 告警规则](./4_alert_rules) 中 order-service 的规则，版本为 Prometheus 3.x、Alertmanager 0.34（2026 年 10 月）。

### 1、整体流程

![告警路由流程](../assets/observability/alerting-routing.svg)

Prometheus 只负责「判断是否触发」，并在告警 firing 期间持续把它重复推送给 Alertmanager。Alertmanager 负责后面所有事情：把同类告警合并成一条通知（分组）、在根因告警存在时压制症状告警（抑制）、在变更窗口内临时屏蔽（静默）、按标签决定发给谁（路由），并在告警恢复时发送恢复通知。

### 2、路由树

```yaml
# alertmanager.yml
global:
  smtp_smarthost: smtp.example.com:587
  smtp_from: alertmanager@example.com
  smtp_auth_username: alertmanager@example.com
  smtp_auth_password_file: /etc/alertmanager/secrets/smtp_password
  smtp_require_tls: true

route:
  receiver: default-email                 # 根路由：兜底接收者，所有告警都从这里进入
  group_by: [alertname, application]
  group_wait: 30s
  group_interval: 5m
  repeat_interval: 4h
  routes:
    - matchers:
        - alertname="Watchdog"
      receiver: deadmans-switch
      group_wait: 0s
      group_interval: 1m
      repeat_interval: 1m
    - matchers:
        - severity="critical"
      receiver: oncall-critical
      group_wait: 10s
      repeat_interval: 1h
    - matchers:
        - team="order"
        - severity="warning"
      receiver: order-team-dingtalk
    - matchers:
        - severity="info"
      receiver: default-email
      active_time_intervals: [workhours]  # 只在工作时间发送

time_intervals:
  - name: workhours
    time_intervals:
      - weekdays: ['monday:friday']
        times:
          - start_time: '09:00'
            end_time: '19:00'
        location: Asia/Shanghai

receivers:
  - name: default-email
    email_configs:
      - to: order-team@example.com
        send_resolved: true
  - name: oncall-critical
    webhook_configs:
      - url: http://alert-adapter.monitoring:8080/feishu/order-oncall   # 飞书值班群，见第三节
        max_alerts: 20
      - url: https://oncall.example.com/api/alertmanager                 # 值班平台负责电话 / 短信与升级
  - name: order-team-dingtalk
    webhook_configs:
      - url: http://prometheus-webhook-dingtalk.monitoring:8060/dingtalk/order-team/send
  - name: deadmans-switch
    webhook_configs:
      - url: https://heartbeat.example.com/ping/order-prod
        send_resolved: false
```

路由匹配规则：

- 告警从根路由进入，**按顺序**尝试子路由，命中第一个就停止；需要同时发给多个子路由时，在该子路由上写 `continue: true`
- 子路由未写的参数（`group_by`、各种 interval）继承父路由
- `matchers` 是一个列表，列表内各条件之间是「与」关系；支持 `=`、`!=`、`=~`、`!~`。旧的 `match` / `match_re` 已废弃
- `active_time_intervals` 表示只在时间段内发送，`mute_time_intervals` 表示时间段内不发送；时间段统一定义在顶层 `time_intervals`，默认时区是 UTC，必须显式写 `location`

改完路由后，用 amtool 验证某组标签会落到哪个接收者：

```bash
amtool check-config alertmanager.yml
amtool config routes test --config.file=alertmanager.yml severity=critical team=order
amtool config routes show --config.file=alertmanager.yml
```

### 3、分组与三个时间参数

`group_by` 中标签值相同的告警归为一组，一组只发一条通知。滚动发布导致 10 个实例同时抓取失败时，值班人收到的是一条「OrderServiceInstanceDown，10 个实例」，而不是 10 条消息。

| 参数 | 默认值 | 作用 |
|------|-------|------|
| `group_wait` | 30s | 新分组出现后，等待这么久再发第一条通知，让同一批告警凑齐 |
| `group_interval` | 5m | 分组内有新告警加入或有告警恢复时，距离上一条通知至少间隔这么久再发 |
| `repeat_interval` | 4h | 分组内容没变化时，多久重复提醒一次 |

- `group_by` 太粗（如只按 `alertname`）会把不同服务的告警混在一起；太细（如包含 `instance`）则失去聚合效果。特殊值 `group_by: ['...']` 表示按全部标签分组，等于关闭分组
- critical 路由把 `group_wait` 调小、`repeat_interval` 调到 1h；warning 和 info 保持默认或更长，避免同一件事反复刷屏

---

## 二、抑制、静默与高可用

### 1、抑制：根因出现时压制症状

```yaml
# alertmanager.yml（续）
inhibit_rules:
  # 同一告警同时存在 critical 和 warning 时，只发 critical
  - source_matchers:
      - severity="critical"
    target_matchers:
      - severity="warning"
    equal: [alertname, application]
  # 服务整体不可用时，不再单独发该服务的延迟、连接池等告警
  - source_matchers:
      - alertname="OrderServiceAllDown"
    target_matchers:
      - severity=~"warning|info"
    equal: [application]
```

含义是：当存在匹配 `source_matchers` 的 firing 告警时，匹配 `target_matchers` 且 `equal` 中所有标签值都相同的告警不再发送。两个注意点：

- **`equal` 中的标签两边都缺失也算「相等」**。如果规则漏写了 `application` 标签，一条 critical 告警可能压掉其他服务的 warning。这也是 [Prometheus 告警规则](./4_alert_rules#_2、order-service-的规则文件) 要在规则里补齐标签的原因
- 抑制规则要保守，宁可多收一条也不要误压。典型用法只有两类：高等级压低等级、上游根因压下游症状（如节点宕机压制该节点上所有 Pod 告警）

### 2、静默：计划内的临时屏蔽

静默按匹配条件在一段时间内屏蔽告警，用于计划内变更、已知问题处理中等场景。可以在 Alertmanager UI 上创建，也可以用 amtool：

```bash
# 发布窗口内静默 order-service 的错误率告警 2 小时
amtool silence add alertname=OrderServiceHighErrorRate application=order-service \
  --duration=2h --comment="v2.3.1 发布窗口，变更单 CHG-1024" \
  --alertmanager.url=http://alertmanager:9093

amtool silence query --alertmanager.url=http://alertmanager:9093
amtool silence expire <silence-id> --alertmanager.url=http://alertmanager:9093
```

静默必须带**到期时间和说明**（谁、为什么、关联哪个变更或故障），并且范围越窄越好。长期静默往往意味着这条告警本身就不该存在，应该回头修改或删除规则，而不是一直静默。周期性的维护窗口用 `time_intervals` 配置，不要每次手工建静默。

### 3、高可用

Alertmanager 以集群方式运行，实例之间通过 gossip 协议（默认端口 9094）同步静默和「哪些通知已经发过」：

```bash
alertmanager --config.file=/etc/alertmanager/alertmanager.yml \
  --cluster.listen-address=0.0.0.0:9094 \
  --cluster.peer=alertmanager-1:9094 \
  --cluster.peer=alertmanager-2:9094
```

- Prometheus 要把告警**同时发给所有实例**（[Prometheus 告警规则](./4_alert_rules#_1、告警的生命周期) 中 `alerting.alertmanagers` 要列全），由集群内部去重；挂负载均衡只发给其中一个，反而会在实例故障时丢告警
- 高可用的 Prometheus 双副本各自评估规则、各自推送，Alertmanager 按标签去重；两个副本 `external_labels` 中用于区分副本的标签（如 `replica`）要在 `alerting.alert_relabel_configs` 中用 `labeldrop` 去掉，否则会被当成两组告警
- 在 Kubernetes 中由 Prometheus Operator 的 `Alertmanager` 资源管理副本数和集群参数，路由可以拆到各团队命名空间的 `AlertmanagerConfig` 中

---

## 三、通知渠道接入

### 1、渠道与接入方式

| 渠道 | 接入方式 | 说明 |
|------|---------|------|
| 邮件 | 内置 `email_configs` | 适合 info 级与日报类通知；默认不发恢复通知，需要时显式写 `send_resolved: true` |
| 企业微信应用消息 | 内置 `wechat_configs` | 走企业微信应用接口，需要 `corp_id`、`api_secret`、`agent_id` |
| 企业微信群机器人 | 自建或社区 webhook 适配器 | 群机器人的 Webhook 不是 Alertmanager 的格式，需要转换 |
| 钉钉群机器人 | 社区适配器 prometheus-webhook-dingtalk | 默认监听 8060 端口，按 target 名区分机器人 |
| 飞书群机器人 | 自建或社区 webhook 适配器 | 支持签名校验，下面给出一个 Spring Boot 实现 |
| 值班平台 | 内置 `pagerduty_configs`、`opsgenie_configs` 等，或 webhook | 电话 / 短信、自动升级、排班交给专业平台 |

Alertmanager 的 `webhook_configs` 会以固定的 JSON 格式（`version: "4"`，包含 `status`、`commonLabels`、`commonAnnotations`、`alerts` 数组等字段）POST 到目标地址，各 IM 适配器的工作就是把它翻译成对应机器人的消息格式。

钉钉适配器的配置：

```yaml
# prometheus-webhook-dingtalk 的 config.yml
targets:
  order-team:
    url: https://oapi.dingtalk.com/robot/send?access_token=<access_token>
    secret: <signing_secret>      # 机器人开启「加签」时填写
```

Alertmanager 中对应的地址是 `http://<适配器地址>:8060/dingtalk/order-team/send`。`access_token` 与签名密钥用 Kubernetes Secret 挂载，不要提交到仓库。

### 2、自建飞书适配器

适配器逻辑很简单，自建的好处是消息格式、@ 人规则、多租户路由都可控。下面是一个基于 Spring Boot 4（依赖 `spring-boot-starter-webmvc`）的最小实现，Alertmanager 的 `oncall-critical` 接收者把告警发到 `/feishu/order-oncall`。

```java
package com.example.alertadapter;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import java.util.List;
import java.util.Map;

// Alertmanager webhook 请求体中用到的字段
@JsonIgnoreProperties(ignoreUnknown = true)
public record AlertmanagerPayload(
        String status,
        Map<String, String> commonLabels,
        List<Alert> alerts) {

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Alert(
            String status,
            Map<String, String> labels,
            Map<String, String> annotations,
            String startsAt) {
    }
}
```

```java
package com.example.alertadapter;

import java.util.Map;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "alert-adapter.feishu")
public record FeishuProperties(Map<String, Target> targets) {

    public record Target(String webhookUrl, String secret) {
    }
}
```

```java
package com.example.alertadapter;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;

@RestController
@RequestMapping("/feishu")
public class FeishuAlertController {

    private static final int MAX_ALERTS_IN_MESSAGE = 10;   // 飞书单条消息体不超过 20 KB

    private final FeishuProperties properties;
    private final RestClient restClient = RestClient.create();

    public FeishuAlertController(FeishuProperties properties) {
        this.properties = properties;
    }

    @PostMapping("/{target}")
    public ResponseEntity<Void> forward(@PathVariable String target,
                                        @RequestBody AlertmanagerPayload payload) {
        FeishuProperties.Target config = properties.targets().get(target);
        if (config == null) {
            return ResponseEntity.notFound().build();
        }
        long timestamp = Instant.now().getEpochSecond();       // 秒级时间戳
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("timestamp", String.valueOf(timestamp));
        body.put("sign", sign(timestamp, config.secret()));
        body.put("msg_type", "text");
        body.put("content", Map.of("text", render(payload)));

        Map<String, Object> response = restClient.post()
                .uri(config.webhookUrl())
                .contentType(MediaType.APPLICATION_JSON)
                .body(body)
                .retrieve()
                .body(new ParameterizedTypeReference<>() {
                });
        // 飞书业务失败时 HTTP 仍是 200，靠 code 判断；返回 5xx 让 Alertmanager 重试
        Object code = response == null ? null : response.get("code");
        if (!(code instanceof Number number) || number.intValue() != 0) {
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).build();
        }
        return ResponseEntity.ok().build();
    }

    // 签名：以「timestamp + 换行 + secret」为密钥，对空字符串做 HmacSHA256，再 Base64
    static String sign(long timestamp, String secret) {
        try {
            String stringToSign = timestamp + "\n" + secret;
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(stringToSign.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return Base64.getEncoder().encodeToString(mac.doFinal(new byte[0]));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("飞书签名计算失败", e);
        }
    }

    private static String render(AlertmanagerPayload payload) {
        StringBuilder text = new StringBuilder()
                .append('[').append(payload.status().toUpperCase()).append("] ")
                .append(payload.commonLabels().getOrDefault("alertname", "unknown"))
                .append("，共 ").append(payload.alerts().size()).append(" 条\n");
        payload.alerts().stream().limit(MAX_ALERTS_IN_MESSAGE).forEach(alert -> text
                .append("- ").append(alert.labels().getOrDefault("severity", "-"))
                .append(" | ").append(alert.annotations().getOrDefault("summary", ""))
                .append(" | 开始于 ").append(alert.startsAt()).append('\n')
                .append("  Runbook：").append(alert.annotations().getOrDefault("runbook_url", "无"))
                .append('\n'));
        if (payload.alerts().size() > MAX_ALERTS_IN_MESSAGE) {
            text.append("其余 ").append(payload.alerts().size() - MAX_ALERTS_IN_MESSAGE)
                    .append(" 条请到 Alertmanager 查看");
        }
        return text.toString();
    }
}
```

启动类加 `@ConfigurationPropertiesScan` 让 `FeishuProperties` 生效，配置从环境变量注入：

```yaml
alert-adapter:
  feishu:
    targets:
      order-oncall:
        webhook-url: ${FEISHU_ORDER_ONCALL_URL}
        secret: ${FEISHU_ORDER_ONCALL_SECRET}
```

实现要点：

- **失败要返回 5xx**：Alertmanager 对网络错误和 5xx 会重试，对一般的 4xx 不重试。飞书业务失败（签名错误、限流）HTTP 状态仍是 200，必须解析 `code`
- **注意频率限制**：飞书自定义机器人每分钟 100 次、每秒 5 次，分组和 `max_alerts` 本身就是在控制消息量
- **Webhook 地址即凭证**：任何拿到地址的人都能往群里发消息，地址与签名密钥都放在 Secret 中
- 适配器本身也是告警链路的一环，要部署多副本，并对 `alertmanager_notifications_failed_total` 设置告警（见 [告警降噪与 Grafana Alerting · 漏报](./6_alert_noise#_2、漏报)）

---

## 小结

- Alertmanager 依次做分组、抑制、静默、路由，`group_wait` / `group_interval` / `repeat_interval` 控制通知节奏；`matchers` 取代废弃的 `match`
- 路由按顺序尝试子路由、命中第一个即停，需要多发时写 `continue: true`；改完用 amtool 验证落到哪个接收者
- 抑制规则要保守，`equal` 中的标签两边都缺失也算相等；静默必须带到期时间和说明，周期性维护窗口用 `time_intervals`
- 集群通过 gossip 同步静默和通知状态，Prometheus 要把告警发给全部实例，双副本推送前去掉副本标签
- 钉钉、飞书、企业微信群机器人通过 webhook 适配器接入，适配器失败要返回 5xx 让 Alertmanager 重试，Webhook 地址与密钥放在 Secret 中

降噪手段、误报与漏报案例，以及 Grafana Alerting 与 Alertmanager 的分工见 [告警降噪与 Grafana Alerting](./6_alert_noise)。

## 参考资料

- Alertmanager 概念（分组、抑制、静默、高可用）：[Alertmanager](https://prometheus.io/docs/alerting/latest/alertmanager/)
- Alertmanager 配置：[Alertmanager Configuration](https://prometheus.io/docs/alerting/latest/configuration/)
- Alertmanager 版本：[Alertmanager Releases](https://github.com/prometheus/alertmanager/releases)
- amtool：[Alertmanager README](https://github.com/prometheus/alertmanager#amtool)
- Alertmanager 与 AlertmanagerConfig 资源：[Prometheus Operator API reference](https://prometheus-operator.dev/docs/api-reference/api/)
- 钉钉适配器：[prometheus-webhook-dingtalk](https://github.com/timonwong/prometheus-webhook-dingtalk)
- 飞书自定义机器人（签名校验、频率限制）：[自定义机器人使用指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot)

> 下一篇：[告警降噪与 Grafana Alerting](./6_alert_noise) —— 降噪手段、告警质量度量、值班衔接、误报与漏报案例、Grafana Alerting 分工与规则、Webhook 回调
