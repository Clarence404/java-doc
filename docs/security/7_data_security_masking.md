---
description: 加密层级对比、应用层字段加密、盲索引、脱敏规则、Jackson 3 接口脱敏、日志脱敏
---

# 字段级加密与数据脱敏

> 前置阅读：[数据安全](./7_data_security)、[加密算法与密钥管理](./7_data_security_crypto)

字段级加密让数据库里只剩密文，脱敏让接口和日志只露出必要的部分。本篇讲加密放在哪一层、盲索引、接口输出脱敏和日志脱敏，基线为 JDK 21。

---

## 一、字段级加密与盲索引

### 加密放在哪一层

| 层级 | 做法 | 能防住 | 防不住 |
|------|------|--------|--------|
| 磁盘 / 云盘加密 | 云厂商默认开启、LUKS | 硬盘被拿走 | 能登录数据库的人 |
| 数据库透明加密（TDE） | MySQL InnoDB 表空间加密、云数据库 TDE | 数据文件和备份文件泄露 | DBA、SQL 注入、应用账号泄露 |
| 应用层字段加密 | 应用写库前加密，读出后解密 | 以上全部，加上 DBA 和数据库层面的泄露 | 应用自身被攻破 |

高度敏感字段（证件号、银行卡、手机号）适合应用层字段加密。代价是数据库里只有密文，无法直接按这些字段查询、排序、模糊匹配。加密算法（AES-GCM + AAD）与密钥的存放、轮换见 [加密算法与密钥管理](./7_data_security_crypto)。

### 盲索引：加密后仍能精确查询

做法是额外存一列 **盲索引**：用一个独立的密钥对规范化后的明文做 HMAC。查询时对输入做同样的计算，按盲索引列精确匹配：

```sql
CREATE TABLE customer (
  id           BIGINT PRIMARY KEY,
  phone_cipher VARBINARY(256) NOT NULL,   -- AES-GCM 密文，AAD 绑定 id 与字段名
  phone_bidx   CHAR(64)       NOT NULL,   -- HMAC-SHA256(索引密钥, 规范化手机号)
  key_version  INT            NOT NULL,
  KEY idx_phone_bidx (phone_bidx)
);
```

```java
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.HexFormat;
import java.util.Locale;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

public final class BlindIndex {

    private final SecretKeySpec indexKey;   // 与加密密钥分开管理

    public BlindIndex(byte[] indexKey) {
        this.indexKey = new SecretKeySpec(indexKey, "HmacSHA256");
    }

    public String of(String value) {
        String normalized = value.strip().toLowerCase(Locale.ROOT);   // 规范化：去空格、统一大小写
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(indexKey);
            return HexFormat.of().formatHex(mac.doFinal(normalized.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 不可用", e);
        }
    }
}
```

```java
// 查询：对输入算盲索引，再按索引列查
List<Customer> found = customerRepository.findByPhoneBidx(blindIndex.of(inputPhone));
```

使用盲索引要注意：

- **只支持精确匹配**。需要按后四位查时，单独为后四位再建一个盲索引；模糊搜索需要分词后为每个词建索引，会泄露更多信息，要权衡
- **索引密钥必须和加密密钥分开**，并同样放在 KMS / Vault。手机号、证件号这类取值空间小的字段，索引密钥一旦泄露就能被穷举还原
- **不要用不带密钥的 SHA-256 做索引**：11 位手机号的全部取值几秒钟就能算完
- 盲索引会暴露"哪些记录的值相同"，这是为了能查询而接受的信息泄露
- 读写时机可以用 JPA 的 `AttributeConverter` 或 MyBatis 的 `TypeHandler` 统一处理加解密，业务代码只看到明文

---

## 二、数据脱敏

### 脱敏规则

| 数据类型 | 规则 | 示例 |
|----------|------|------|
| 手机号 | 保留前 3 位和后 4 位 | `138****5678` |
| 身份证号 | 保留前 6 位和后 4 位 | `110101********1234` |
| 银行卡号 | 只保留后 4 位 | `**** **** **** 6789` |
| 邮箱 | 用户名只保留首字符 | `a***@example.com` |
| 姓名 | 只保留姓 | `张*` |

```java
public enum SensitiveType { PHONE, ID_CARD, BANK_CARD, EMAIL, NAME }
```

```java
public final class Desensitize {

    private Desensitize() {
    }

    public static String apply(SensitiveType type, String value) {
        if (value == null || value.isEmpty()) {
            return value;
        }
        return switch (type) {
            case PHONE -> keep(value, 3, 4);
            case ID_CARD -> keep(value, 6, 4);
            case BANK_CARD -> value.length() <= 4 ? "****" : "**** **** **** " + value.substring(value.length() - 4);
            case EMAIL -> email(value);
            case NAME -> value.substring(0, 1) + "*".repeat(Math.max(1, value.length() - 1));
        };
    }

    /** 保留前 head 位和后 tail 位，长度不足时整体遮盖 */
    private static String keep(String value, int head, int tail) {
        if (value.length() <= head + tail) {
            return "*".repeat(value.length());
        }
        return value.substring(0, head) + "*".repeat(value.length() - head - tail)
                + value.substring(value.length() - tail);
    }

    private static String email(String value) {
        int at = value.indexOf('@');
        if (at <= 0) {               // 没有 @ 或用户名为空（如 "@x.com"）
            return "***";
        }
        return value.charAt(0) + "***" + value.substring(at);
    }
}
```

### 接口输出自动脱敏（Jackson 3）

Spring Boot 4 默认使用 Jackson 3，包名从 `com.fasterxml.jackson` 改为 `tools.jackson`（注解包 `com.fasterxml.jackson.annotation` 保持不变）。序列化器的基类从 `JsonSerializer` 变为 `ValueSerializer`，`ContextualSerializer` 接口被移除，`createContextual` 直接定义在 `ValueSerializer` 上：

```java
import com.fasterxml.jackson.annotation.JacksonAnnotationsInside;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;
import tools.jackson.databind.annotation.JsonSerialize;

@Target({ElementType.FIELD, ElementType.METHOD})
@Retention(RetentionPolicy.RUNTIME)
@JacksonAnnotationsInside
@JsonSerialize(using = SensitiveSerializer.class)
public @interface Sensitive {
    SensitiveType value();
}
```

```java
import tools.jackson.core.JsonGenerator;
import tools.jackson.databind.BeanProperty;
import tools.jackson.databind.SerializationContext;
import tools.jackson.databind.ValueSerializer;
import tools.jackson.databind.ser.std.StdSerializer;

public class SensitiveSerializer extends StdSerializer<String> {

    private final SensitiveType type;

    public SensitiveSerializer() {          // Jackson 通过无参构造创建，再调用 createContextual
        this(null);
    }

    private SensitiveSerializer(SensitiveType type) {
        super(String.class);
        this.type = type;
    }

    @Override
    public ValueSerializer<?> createContextual(SerializationContext ctxt, BeanProperty property) {
        Sensitive sensitive = property == null ? null : property.getAnnotation(Sensitive.class);
        return sensitive == null ? this : new SensitiveSerializer(sensitive.value());
    }

    @Override
    public void serialize(String value, JsonGenerator gen, SerializationContext ctxt) {
        gen.writeString(type == null ? value : Desensitize.apply(type, value));
    }
}
```

```java
public record UserView(
        long id,
        @Sensitive(SensitiveType.NAME) String name,
        @Sensitive(SensitiveType.PHONE) String phone,
        @Sensitive(SensitiveType.ID_CARD) String idCard) {
}
```

仍在用 Jackson 2 的项目（Spring Boot 3.x，或 Boot 4 下显式切回 Jackson 2）对应写法是继承 `com.fasterxml.jackson.databind.JsonSerializer` 并实现 `ContextualSerializer`，逻辑相同。

接口层脱敏只是"展示时遮住"，数据库里存的仍是原值（或密文）。需要查看完整信息的场景（客服核实身份）应走单独的接口，校验权限并写审计日志（见 [数据安全 · 审计日志](./7_data_security#二、审计日志)）。

### 日志脱敏

日志是敏感数据泄露最常见的渠道，按"源头不打、兜底再遮"两层处理：

- **源头不打**：不要直接 `log.info("{}", request)` 打印整个请求对象；含敏感字段的 record / DTO 重写 `toString()` 把字段替换为 `******`；请求日志过滤器排除 `Authorization`、`Cookie`、`X-Signature` 等头和密码、Token 字段
- **兜底遮盖**：在 Logback 中用 `%replace` 或自定义转换器，按正则把手机号、证件号遮住，防止漏网
- **禁止记录**：密码（含错误密码）、完整 Token、密钥、银行卡完整卡号、CVV

```java
public record LoginRequest(String username, String password) {
    @Override
    public String toString() {
        return "LoginRequest[username=" + username + ", password=******]";
    }
}
```

Logback 的配置方式和结构化日志见 [Spring Boot · 日志](/spring-boot/9_logging)，日志采集管道上的脱敏处理见 [日志体系](/observability/1_logging)。

---

## 小结

- 磁盘加密和 TDE 防不住 DBA 与应用账号泄露，高度敏感字段用应用层字段加密，代价是无法直接按密文查询、排序、模糊匹配
- 字段级加密后用盲索引（独立密钥的 HMAC）做精确查询；索引密钥与加密密钥分开管理，不要用不带密钥的 SHA-256
- 加解密用 JPA 的 `AttributeConverter` 或 MyBatis 的 `TypeHandler` 统一处理，业务代码只看到明文
- 接口输出用 Jackson 3 的 `ValueSerializer` 加 `createContextual` 按注解自动脱敏；查看完整信息走单独接口，校验权限并写审计日志
- 日志按"源头不打、兜底再遮"处理，密码、完整 Token、密钥、完整卡号和 CVV 禁止记录

## 参考资料

- OWASP 密码学存储：[Cryptographic Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)
- Jackson 3 迁移：[Jackson 3.0 Migration Guide](https://github.com/FasterXML/jackson/blob/main/jackson3/MIGRATING_TO_JACKSON_3.md)

> 下一篇：[常见漏洞与防护](./8_vulnerabilities) —— OWASP Top 10:2025、注入、XSS、CSRF、SSRF、反序列化、XXE、路径穿越与上传、越权
