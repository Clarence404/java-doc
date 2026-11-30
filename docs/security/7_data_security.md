---
description: 数据分级与合规、PIPL 与 GDPR、数据安全三篇分工、审计日志字段、AOP 记录、存储与防篡改
---

# 数据安全

> 前置阅读：[API 安全](./6_api_security)、[HTTPS 与 TLS](/protocols/3_https_tls)

数据安全覆盖数据从采集到删除的整个生命周期。本篇讲数据分级与合规、加密与脱敏两篇的分工、审计日志，基线为 JDK 21。

---

## 一、数据分级与合规

生命周期要求：采集时分级、传输时加密、存储时加密、使用时脱敏、操作时审计、删除时可证明。传输加密见 [HTTPS 与 TLS](/protocols/3_https_tls)，其余环节分在三篇里，代码基线为 JDK 21、Spring Boot 4 / Spring Security 7：

| 文章 | 生命周期环节 | 内容 |
|------|--------------|------|
| 数据安全（本篇） | 采集、操作 | 数据分级与合规、审计日志 |
| [加密算法与密钥管理](./7_data_security_crypto) | 存储 | AES-GCM、密码哈希、国密 SM2 / SM3 / SM4、信封加密与 KMS、Vault 与 OpenBao、密钥轮换与泄露应急 |
| [字段级加密与数据脱敏](./7_data_security_masking) | 存储、使用 | 加密放在哪一层、盲索引、脱敏规则、接口输出脱敏、日志脱敏 |

分级结果决定后两篇的措施用在哪些字段上，所以先读本篇的分级，再按需读加密与脱敏。

### 先分级，再定措施

不同数据的保护强度应该不同，否则要么处处过度加密拖垮性能，要么关键数据裸奔。一个常见的四级划分：

| 级别 | 示例 | 存储 | 展示 | 日志 |
|------|------|------|------|------|
| 公开 | 商品信息、公告 | 明文 | 原样 | 可记录 |
| 内部 | 订单号、内部配置 | 明文，限制访问 | 原样 | 可记录 |
| 敏感（个人信息） | 姓名、手机号、地址、邮箱 | 字段加密或库级加密 | 脱敏 | 脱敏后记录 |
| 高度敏感 | 证件号、银行卡、生物特征、健康信息、密码、密钥 | 字段加密 + 独立密钥；密码只存哈希 | 默认不展示，查看需授权并审计 | 禁止记录 |

分级结果要落到数据字典里（哪张表哪个字段是什么级别），作为加密、脱敏、权限和审计规则的依据。

### 合规要求落到技术上

| 法规 | 生效时间 | 对技术侧的主要要求 |
|------|----------|--------------------|
| 《数据安全法》 | 2021-09-01 | 数据分类分级保护，重要数据的风险评估与报送 |
| 《个人信息保护法》（PIPL） | 2021-11-01 | 告知同意、最小必要；敏感个人信息需单独同意并采取严格保护措施；支持查询、更正、删除；个人信息出境需走安全评估、标准合同或认证 |
| 《网络数据安全管理条例》 | 2025-01-01 | 细化个人信息处理、重要数据保护和数据出境的义务 |
| GDPR（欧盟） | 2018-05-25 | 设计即隐私（Privacy by Design）、被遗忘权、数据可携带、72 小时内通报数据泄露；罚款最高可达全球年营业额 4% 或 2000 万欧元 |

PIPL 所说的敏感个人信息包括生物识别、宗教信仰、特定身份、医疗健康、金融账户、行踪轨迹，以及不满 14 周岁未成年人的个人信息。技术上通常落实为：最小化采集、加密存储、访问审计、留存期满自动删除或匿名化、支持用户导出和注销。具体合规判断以法务意见为准。

---

## 二、审计日志

### 为什么要审计日志

- **合规**：等保 2.0、PIPL、GDPR、SOC 2 都要求记录对敏感数据的访问和变更，《网络安全法》要求网络日志留存不少于 6 个月
- **追溯**：事故发生后还原"谁、在什么时候、对什么数据、做了什么"
- **检测**：发现账号被盗用、内部人员批量导出等异常行为

### 记录哪些字段

| 字段 | 说明 | 示例 |
|------|------|------|
| `operator_id` | 操作者 ID | `10086` |
| `action` | 操作类型 | `user:delete`、`order:export` |
| `target_type` / `target_id` | 操作对象 | `User` / `12345` |
| `before` / `after` | 变更前后的值（JSON，敏感字段先脱敏，规则见 [字段级加密与数据脱敏](./7_data_security_masking)） | `{"status":"active"}` |
| `result` / `error_msg` | 结果与失败原因 | `FAILED` / `权限不足` |
| `client_ip` / `user_agent` | 来源 | `203.0.113.10` |
| `trace_id` | 链路 ID，关联应用日志与链路追踪 | `4bf92f3577b34da6` |
| `created_at` | 操作时间（UTC） | `2026-10-10T08:00:00Z` |

### 用 AOP 记录

```java
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

@Target(ElementType.METHOD)
@Retention(RetentionPolicy.RUNTIME)
public @interface AuditLog {
    String action();
    String targetType() default "";
}
```

```java
import java.time.Duration;
import java.time.Instant;
import org.aspectj.lang.ProceedingJoinPoint;
import org.aspectj.lang.annotation.Around;
import org.aspectj.lang.annotation.Aspect;
import org.slf4j.MDC;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

@Aspect
@Component
public class AuditLogAspect {

    private final AuditLogService auditLogService;

    public AuditLogAspect(AuditLogService auditLogService) {
        this.auditLogService = auditLogService;
    }

    @Around("@annotation(auditLog)")
    public Object around(ProceedingJoinPoint pjp, AuditLog auditLog) throws Throwable {
        AuditLogEntry entry = new AuditLogEntry();
        entry.setAction(auditLog.action());
        entry.setTargetType(auditLog.targetType());
        entry.setOperatorId(currentUser());
        entry.setClientIp(clientIp());
        entry.setTraceId(MDC.get("traceId"));
        Instant start = Instant.now();
        try {
            Object result = pjp.proceed();
            entry.setResult("SUCCESS");
            return result;
        } catch (Throwable e) {
            entry.setResult("FAILED");
            entry.setErrorMsg(e.getMessage());
            throw e;
        } finally {
            entry.setDurationMillis(Duration.between(start, Instant.now()).toMillis());
            auditLogService.save(entry);
        }
    }

    private static String currentUser() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        return auth == null ? "anonymous" : auth.getName();
    }

    private static String clientIp() {
        // 前提：已配置 server.forward-headers-strategy，且只信任来自可信代理的 X-Forwarded-For
        return RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attrs
                ? attrs.getRequest().getRemoteAddr()
                : null;
    }
}
```

```java
@AuditLog(action = "user:delete", targetType = "User")
@DeleteMapping("/users/{id}")
public void deleteUser(@PathVariable long id) {
    userService.delete(id);
}
```

- **来源 IP 不要直接读 `X-Forwarded-For` 头**：客户端可以随便伪造。设置 `server.forward-headers-strategy=native`（由 Tomcat 的 RemoteIpValve 处理）并配置可信代理网段，之后 `getRemoteAddr()` 拿到的才是可信的客户端地址
- **写入方式**：合规要求"必须记下来"的操作要同步写入或先写本地可靠队列，异步写丢了就等于没记；普通操作可以异步
- 审计日志单独一条管道，与应用日志分开存储和授权，日志管道设计见 [日志体系](/observability/1_logging)，Logback 配置见 [Spring Boot · 日志](/spring-boot/9_logging)

### 存储与防篡改

| 存储 | 特点 | 适用场景 |
|------|------|----------|
| 数据库只追加表 | 简单，便于结构化查询 | 中小规模 |
| Kafka → 消费落库 | 解耦，高吞吐 | 高并发写入 |
| Elasticsearch / OpenSearch | 检索与可视化分析 | 大规模，需要检索 |
| 对象存储（开启对象锁 / WORM） | 成本低，写入后不可修改 | 合规归档、长期保留 |

审计日志**不允许修改和删除**：应用账号对审计表只授予 `INSERT` 和 `SELECT`，归档写入开启对象锁的存储；要求更高时可以给每条记录加上前一条记录的哈希形成哈希链，任何篡改都能被发现。

---

## 小结

- 先给数据分级，再按级别决定加密、脱敏、日志和访问控制规则；PIPL 和 GDPR 落到技术上就是最小化采集、加密存储、访问审计、到期删除、支持用户行使权利
- 审计日志记录谁、何时、对什么数据、做了什么，单独存储、只追加、可防篡改，来源 IP 只信任可信代理传来的值
- 加密算法、密码哈希、国密与密钥管理见 [加密算法与密钥管理](./7_data_security_crypto)
- 字段级加密、盲索引与接口和日志脱敏见 [字段级加密与数据脱敏](./7_data_security_masking)

## 参考资料

- 《中华人民共和国个人信息保护法》：[中国人大网](http://www.npc.gov.cn/npc/c2/c30834/202108/t20210820_313088.html)
- GDPR 全文：[Regulation (EU) 2016/679](https://eur-lex.europa.eu/eli/reg/2016/679/oj)

> 下一篇：[加密算法与密钥管理](./7_data_security_crypto) —— AES-GCM、非对称加密与签名、密码哈希、国密算法、信封加密与 KMS、Vault 与 OpenBao、密钥轮换
