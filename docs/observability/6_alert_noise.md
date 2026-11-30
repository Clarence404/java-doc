---
description: 降噪手段、告警质量度量、值班衔接、误报与漏报案例、Grafana Alerting 分工与规则、Webhook 回调
---

# 告警降噪与 Grafana Alerting

> 前置阅读：[Alertmanager 路由与通知](./5_alertmanager)、[可用性度量](/high-avail/1_sla_slo)

规则和路由配好之后，还要持续压低噪声、补上漏报，告警才能一直被值班人信任。本篇讲降噪手段与告警质量度量、误报与漏报案例、Grafana Alerting 的分工与配置，基线为 Prometheus 3。

---

## 一、降噪与值班

### 1、降噪手段

| 手段 | 解决的问题 | 做法 |
|------|-----------|------|
| `for` 持续时间 | 瞬时毛刺触发告警 | 症状类 2–10 分钟，资源类 10–15 分钟；必须短于「用户能容忍的发现时间」 |
| `keep_firing_for` | 指标在阈值附近抖动，反复触发和恢复 | 对容易抖动的规则设置 5–10 分钟 |
| 最小流量条件 | 低峰期少量请求失败导致比例飙高 | 错误率规则加 `and 请求速率 > N` |
| 分组 | 一次故障产生几十条消息 | `group_by` 按服务和告警名聚合 |
| 抑制 | 根因与症状同时告警 | 高等级压低等级、上游压下游 |
| 燃烧速率告警 | 固定阈值要么太敏感、要么太迟钝 | 按错误预算消耗速度告警，长短双窗口，见下文 |
| 分级通知 | 所有告警都打电话 | 只有 critical 呼叫，warning 进群，info 进邮件或工单 |

固定阈值告警（「错误率 > 5%」）的根本问题是没有考虑持续时间与影响面：1% 的错误率持续一整天，可能比 10% 持续一分钟更伤 SLO。成熟的做法是让 critical 告警以错误预算燃烧速率为准，长短双窗口同时满足才触发，具体公式、阈值表和 recording rule 写法见 [可用性度量](/high-avail/1_sla_slo) 第三节，这里不再重复。该页示例用的 `severity: page` 与本篇的 `critical` 是同一个含义，团队内统一一套取值即可。

### 2、度量告警质量

降噪需要数据支撑。Prometheus 会为每个 pending / firing 告警生成 `ALERTS` 序列，可以直接用来做告警质量看板：

```promql
# 过去 7 天各告警处于 firing 的评估次数排行（乘以评估间隔即为触发时长）
topk(10, sum by (alertname) (count_over_time(ALERTS{alertstate="firing"}[7d])))
```

定期（建议每周值班交接时）回顾以下指标，配合 [故障应急与复盘](/high-avail/11_incident_response) 第二节的值班负担统计：

- **每班告警数与夜间呼叫次数**：负担过重说明告警或系统稳定性需要治理
- **可行动率**：收到后确实采取了处理动作的告警占比，长期低于一半的规则应该修改或删除
- **漏报**：由用户反馈或客服先发现的故障，说明对应的症状告警缺失
- **MTTD**：从故障开始到告警触发的时间，衡量 `for` 和阈值是否合理

每条告警都应有负责人。新增告警需要说明对应的用户影响和 Runbook；连续一个季度没有触发、或触发后从不处理的告警，进入清理清单。

### 3、值班衔接

告警发出之后的事情（确认、定级、止血、升级、复盘）属于故障应急流程，见 [故障应急与复盘](/high-avail/11_incident_response)。告警侧要做的是让这个流程更顺：告警标题直接说明「哪个服务、什么症状、多严重」；注解带上 Runbook、Grafana 看板和最近变更的链接；critical 告警交给值班平台负责未确认自动升级，而不是靠 `repeat_interval` 在群里反复刷。

---

## 二、误报与漏报案例

### 1、误报

| 现象 | 原因 | 改进 |
|------|------|------|
| 凌晨错误率告警，实际只有 3 个请求失败了 2 个 | 低流量下比例失真 | 加最小流量条件，或改用燃烧速率告警 |
| 每次发布都收到 InstanceDown | 滚动重启期间实例短暂不可抓取 | `for` 大于单实例重启时间；实例级告警只发 warning，服务级用 `OrderServiceAllDown` |
| 告警「触发 → 恢复 → 触发」刷屏 | 指标在阈值附近抖动 | 设置 `keep_firing_for`，或拉开触发阈值 |
| 规则多出一份重复告警 | Prometheus 双副本推送时带了不同的 `replica` 外部标签 | 推送前去掉副本标签，让 Alertmanager 去重 |
| 一条 critical 压掉了别的服务的 warning | 抑制规则 `equal` 中的标签在两边都缺失，被视为相等 | 规则统一补齐 `application` 等标签 |

### 2、漏报

| 现象 | 原因 | 改进 |
|------|------|------|
| 服务被误删，没有任何告警 | 目标从服务发现中消失，`up` 序列不存在 | `absent()` 兜底，如 `OrderServiceAllDown` |
| 升级 Spring Boot 后延迟告警再也没响过 | 指标名或标签变化，规则匹配不到数据 | promtool 单元测试 + 升级检查清单；对关键指标加 `absent()` 守卫 |
| 网关挂了，应用错误率一切正常 | 请求根本没到达应用，应用侧指标没有分母 | 黑盒拨测 + 网关 / 入口层指标告警 |
| 故障期间群里一片安静 | Alertmanager 宕机、适配器 token 过期或被限流 | Watchdog 心跳发到外部服务，长时间收不到心跳即告警；对 `alertmanager_notifications_failed_total` 的增长告警 |
| 只告警 5xx，401 风暴没人知道 | 认证服务故障导致大量 4xx，被当成客户端错误 | 对关键接口的 4xx 比例突增单独告警，或以业务成功率作为 SLI |

告警链路自身的健康检查可以这样写：

```yaml
# 加入 meta 规则组：Alertmanager 通知发送失败
- alert: AlertmanagerNotificationsFailing
  expr: sum by (integration) (rate(alertmanager_notifications_failed_total[5m])) > 0
  for: 10m
  labels:
    severity: critical
  annotations:
    summary: "Alertmanager 通过 {{ $labels.integration }} 发送通知持续失败"
    runbook_url: "https://wiki.example.com/runbook/alerting#notifications-failing"
```

通知渠道本身坏了，这条告警可能也发不出去，所以 Watchdog 心跳要发到**独立于本链路**的外部服务，由它在收不到心跳时走另一条渠道（如短信）通知。

---

## 三、Grafana Alerting 与 Alertmanager

Grafana 自带告警功能（Grafana 9 起默认使用统一告警，11 起移除了旧版面板告警），其通知层本身基于 Alertmanager 实现，也可以把告警转发给外部 Alertmanager。

### 1、与 Prometheus 规则的分工

| 维度 | Prometheus 规则 + Alertmanager | Grafana Alerting |
|------|-------------------------------|-----------------|
| 规则数据源 | 只能用 PromQL（Loki Ruler 用 LogQL） | Grafana 支持的任意数据源，可跨源组合（如 Prometheus + MySQL） |
| 配置方式 | YAML 文件，进 Git，promtool 校验和单测 | 以 UI 为主，也支持文件 provisioning、API 与 Terraform |
| 通知渠道 | 内置邮件、企业微信应用、Slack 等，钉钉 / 飞书群需适配器 | 联系点内置钉钉、企业微信等更多渠道 |
| 规则评估位置 | Prometheus 本地评估，不依赖 Grafana 可用 | Grafana 服务端评估，Grafana 故障时告警也停止 |
| 适合场景 | 核心服务告警、规则即代码、平台团队统一治理 | 数据源分散、业务方自助配置、看板与告警一体 |

建议：核心服务的告警规则以 Prometheus 规则文件为准，进仓库、走评审和测试；Grafana Alerting 用于非 Prometheus 数据源（如业务库中的订单量、时序库里的设备数据）和业务方自助的告警。无论用哪种，路由、分级、抑制和 Runbook 的原则都相同，最好让两者共用同一个 Alertmanager 做通知，避免出现两套路由规则。

### 2、Grafana 告警规则的组成

一条 Grafana 告警规则由查询和两步表达式串成，下面以「业务库里每分钟支付失败的订单超过 50 笔」为例，数据源是 MySQL：

| 步骤 | 作用 | 示例 |
|------|------|------|
| Query | 查出时间序列；查询按维度分组时，每条序列各自成为一个告警实例 | `SELECT $__timeGroupAlias(created_at, '1m'), COUNT(*) AS failed FROM payment_order WHERE $__timeFilter(created_at) AND status = 'FAILED' GROUP BY 1 ORDER BY 1` |
| Reduce 表达式 | 把每条序列压成一个值 | `Last` 或 `Mean` |
| Threshold 表达式 | 与阈值比较 | `> 50` |

其余配置大多能在 Prometheus 规则里找到对应：

| 配置项 | 说明 | 相当于 Prometheus 规则的 |
|--------|------|------------------------|
| Pending period | 条件持续多久才从 Pending 进入 Alerting，如 `2m`，过滤瞬时抖动 | `for` |
| Labels | 如 `severity=critical`、`team=order`，通知策略按标签路由 | `labels` |
| No data 处理 | 查询一条序列都没返回时怎么办：默认进入 No Data 状态，可选 Alerting、Normal、Keep last state | 用 `absent()` 兜底 |
| Error 处理 | 查询出错或超时时怎么办：默认进入 Error 状态，可选项同上 | 无，靠 Prometheus 自身的规则评估失败指标 |

告警实例的状态流转是 Normal → Pending → Alerting，条件解除后回到 Normal 并发送恢复通知。No data 有两处容易想错：

- **默认的 No Data 状态发出的是另一条告警**：Grafana 会另生成一条名为 `DatasourceNoData` 的告警（标签是规则名与数据源，没有查询里的维度），它和原规则的告警不是同一个实例，原来按告警名或维度配的通知策略、静默不一定对它生效。「数据不来本身就是故障」的规则（拨测结果、心跳、设备上报）把 No data 处理改成 Alerting，让它按规则本身的告警发出
- **只少了一条序列不算 No data**：按维度分组的查询里某个维度不再出数据、其他维度还有，这个告警实例会在连续两次评估缺失后被当作已恢复清掉，不会进入 No Data。要盯住「某一个对象不再上报」，得单独写一条算「距离最后一次上报多久」的规则，设备数据的例子见 [遥测数据链路 · Grafana 告警](/iot/3_platform/2_data#_2、grafana-告警)

### 3、联系点与 Webhook 回调

联系点（Contact point）相当于 Alertmanager 的 receiver。钉钉、企业微信直接选内置的 DingDing、WeCom 类型，填机器人地址即可，不需要 [Alertmanager 路由与通知 · 通知渠道接入](./5_alertmanager#三、通知渠道接入) 那样的适配器；飞书没有内置类型，仍然走 Webhook 加适配器。通知策略（Notification policy）相当于路由树：按 `severity` 等标签把告警路由到不同联系点，分组等待、分组间隔与重复间隔的含义与 [Alertmanager 路由与通知 · 分组与三个时间参数](./5_alertmanager#_3、分组与三个时间参数) 中的 `group_wait`、`group_interval`、`repeat_interval` 相同。

需要把告警写进自家的工单或告警系统时，加一个 **Webhook** 联系点回调后端，并在联系点上配置 Authorization 头凭据。请求体与 Alertmanager 的 webhook 格式基本一致，每条告警带一个 `fingerprint`。接收端要校验凭据，并按 `fingerprint` 幂等处理，因为同一条告警在恢复之前会按重复间隔反复通知：

```java
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

// 以下三个类型分属不同文件；请求体里用不到的字段不声明，Spring Boot 默认忽略未知字段
public record GrafanaAlert(String status, String fingerprint,
                           Map<String, String> labels, Map<String, String> annotations) {}

public record GrafanaWebhook(String status, List<GrafanaAlert> alerts) {}

@RestController
@RequestMapping("/api/grafana")
public class GrafanaAlertController {

    private final AlarmService alarmService;       // 业务告警服务：按 fingerprint 幂等开 / 关告警
    private final byte[] expectedAuth;

    public GrafanaAlertController(AlarmService alarmService,
                                  @Value("${alert.grafana-webhook-token}") String token) {
        this.alarmService = alarmService;
        this.expectedAuth = ("Bearer " + token).getBytes(StandardCharsets.UTF_8);
    }

    @PostMapping("/alert")
    public ResponseEntity<Void> receive(@RequestHeader(value = HttpHeaders.AUTHORIZATION, required = false) String auth,
                                        @RequestBody GrafanaWebhook body) {
        if (auth == null || !MessageDigest.isEqual(expectedAuth, auth.getBytes(StandardCharsets.UTF_8))) {
            return ResponseEntity.status(401).build();
        }
        for (GrafanaAlert alert : body.alerts()) {
            if ("firing".equals(alert.status())) {
                // labels 里带着查询的分组维度（如订单渠道、设备 ID），业务侧据此关联到具体对象
                alarmService.open(alert.fingerprint(), alert.labels(), alert.annotations());
            } else {
                alarmService.close(alert.fingerprint());
            }
        }
        return ResponseEntity.noContent().build();
    }
}
```

- **常量时间比较**：`MessageDigest.isEqual` 的耗时不随第几个字节不同而变化，避免按响应耗时逐字节猜出凭据
- **一次请求多条告警**：同一分组的告警合并在 `alerts` 数组里，触发与恢复可能同时出现，所以逐条看 `alert.status()`，不看最外层的 `status`
- **处理失败返回 5xx**：不要吞掉异常后仍返回 2xx，否则 Grafana 认为已送达，这条告警要等到下一个重复间隔才会再来

---

## 小结

- 降噪靠 `for`、`keep_firing_for`、最小流量条件、分组、抑制与分级通知，critical 告警以 SLO 燃烧速率为准
- 用 `ALERTS` 序列、可行动率、漏报与 MTTD 等告警质量数据持续清理噪声，每条告警都要有负责人
- 误报常见于低流量、滚动发布、指标抖动和副本标签；漏报常见于目标消失、指标改名、请求没到应用和告警链路自身故障
- Watchdog 心跳发到独立于本链路的外部服务，并对 `alertmanager_notifications_failed_total` 的增长告警，保证告警链路本身可被监控
- 核心告警用 Prometheus + Alertmanager 管成代码，Grafana Alerting 补充其他数据源：规则按查询 → Reduce → Threshold 配置，「数据不来就是故障」的规则把 No data 设为 Alerting，Webhook 回调要鉴权并按 fingerprint 幂等

相关内容：SLO、错误预算和燃烧速率的计算见 [可用性度量](/high-avail/1_sla_slo)；故障分级（P0–P3）、On-call 排班、升级路径和复盘见 [故障应急与复盘](/high-avail/11_incident_response)。

## 参考资料

- 告警实践：[Prometheus Alerting best practices](https://prometheus.io/docs/practices/alerting/)
- Grafana 告警：[Grafana Alerting](https://grafana.com/docs/grafana/latest/alerting/)
- Grafana 的 No Data 与 Error 状态：[No Data and Error states](https://grafana.com/docs/grafana/latest/alerting/fundamentals/alert-rule-evaluation/state-and-health/)
- Grafana 序列消失后的告警实例：[Stale alert instances](https://grafana.com/docs/grafana/latest/alerting/fundamentals/alert-rule-evaluation/stale-alert-instances/)
- Grafana 联系点与 Webhook：[Contact points](https://grafana.com/docs/grafana/latest/alerting/fundamentals/notifications/contact-points/)、[Configure the webhook notifier for Alerting](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier/)
- SRE 告警理念：[Google SRE Book - Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/)

> 下一篇：[OpenTelemetry](./7_opentelemetry) —— 组成与成熟度、Java agent 2.x、Spring Boot 接入对比、Collector 管道、K8s 部署
