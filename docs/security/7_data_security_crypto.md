---
description: AES-GCM、非对称加密与签名、密码哈希、国密算法、信封加密与 KMS、Vault 与 OpenBao、密钥轮换
---

# 加密算法与密钥管理

> 前置阅读：[数据安全](./7_data_security)、[HTTPS 与 TLS](/protocols/3_https_tls)

加密算法决定存储中的数据能否被读懂，密钥管理决定这层保护是否真的有效。本篇讲 AES-GCM、密码哈希、国密算法、信封加密与 Vault，基线为 JDK 21。

---

## 一、加密算法与密码哈希

传输加密见 [HTTPS 与 TLS](/protocols/3_https_tls)。

### 对称加密：首选 AES-GCM

| 模式 | 说明 | 结论 |
|------|------|------|
| AES-GCM | 认证加密（AEAD），同时保证机密性和完整性，篡改后解密直接失败 | 首选 |
| AES-CBC | 需要随机 IV 和填充，本身不防篡改，必须再加 HMAC（先加密后 MAC），实现不当会有填充预言攻击 | 仅为兼容旧系统 |
| AES-ECB | 相同明文块产生相同密文块，会泄露数据模式；问题出在模式，与密钥长度无关 | 禁止使用 |

GCM 有两条硬性规则：

- **同一个密钥下 IV 绝不能重复**。IV 重复会同时破坏机密性和完整性：攻击者可以算出两段明文的异或，还能伪造认证标签
- **随机生成 96 位 IV 时，同一个密钥最多加密约 2^32 条消息**（NIST SP 800-38D 的限制），超过之前必须轮换密钥。字段加密的数据量大时，用信封加密给每条记录或每批记录分配独立的数据密钥，就不会碰到这个上限

```java
import java.nio.ByteBuffer;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

public final class AesGcm {

    private static final int IV_BYTES = 12;     // 96 位 IV，GCM 推荐长度
    private static final int TAG_BITS = 128;    // 认证标签 128 位
    private static final SecureRandom RANDOM = new SecureRandom();

    private AesGcm() {
    }

    /** 输出格式：IV(12 字节) + 密文 + 认证标签(16 字节) */
    public static byte[] encrypt(SecretKey key, byte[] plaintext, byte[] aad) throws GeneralSecurityException {
        byte[] iv = new byte[IV_BYTES];
        RANDOM.nextBytes(iv);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, iv));
        cipher.updateAAD(aad);
        byte[] ciphertext = cipher.doFinal(plaintext);
        return ByteBuffer.allocate(IV_BYTES + ciphertext.length).put(iv).put(ciphertext).array();
    }

    public static byte[] decrypt(SecretKey key, byte[] message, byte[] aad) throws GeneralSecurityException {
        if (message.length < IV_BYTES + TAG_BITS / 8) {
            throw new AEADBadTagException("ciphertext too short");
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, message, 0, IV_BYTES));
        cipher.updateAAD(aad);
        return cipher.doFinal(message, IV_BYTES, message.length - IV_BYTES);
    }
}
```

- 每次加密都新建 IV，用 `SecureRandom` 生成；`Cipher` 实例不是线程安全的，每次调用新建
- AAD（附加认证数据）不加密但参与认证，适合放"这段密文属于哪张表、哪条记录、哪个字段"，例如 `"user:10086:phone"`。这样攻击者把 A 用户的密文拷到 B 用户名下，解密会直接失败
- 密钥用 `KeyGenerator.getInstance("AES")` 配合 `init(256)` 生成，或由 KMS 下发，不要用字符串直接当密钥

### 非对称加密与签名

公钥可以公开分发，私钥自己保管。非对称算法比对称算法慢几个数量级，**不用于加密大量数据**，主要用在：

| 场景 | 常用算法 |
|------|----------|
| JWT / 接口签名 | RS256（RSA）、ES256（ECDSA P-256）、EdDSA（Ed25519） |
| 加密对称密钥 | RSA-OAEP，或 ECDH 协商出共享密钥 |
| TLS 密钥交换 | ECDHE（X25519）；主流浏览器和 CDN 已部署后量子混合方案 X25519MLKEM768 |

### 密码哈希

密码不能可逆加密，只能用**专门的慢哈希**单向处理。MD5、SHA-1、SHA-256 直接哈希密码的问题不在彩虹表（加了盐彩虹表就失效了），而在于**太快**：GPU 每秒能算数十亿次，泄露后可以大规模暴力猜解。慢哈希通过可调的计算量和内存消耗，把单次猜测的成本抬高几个数量级。

| 算法 | 推荐参数（OWASP Password Storage Cheat Sheet） | 说明 |
|------|-----------------------------------------------|------|
| Argon2id | m=19 MiB、t=2、p=1（最低配置） | 首选，内存困难，抗 GPU / ASIC |
| scrypt | N=2^17、r=8、p=1 | Argon2 不可用时的选择 |
| bcrypt | cost ≥ 10 | 老系统常用；只处理前 72 字节 |
| PBKDF2-HMAC-SHA256 | 60 万次迭代 | 需要 FIPS 合规时使用 |

在 Spring Security 中用 `DelegatingPasswordEncoder`，存储格式为 `{id}哈希值`，前缀记录算法，换算法时老数据仍能校验：

```java
import java.util.Map;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.crypto.argon2.Argon2PasswordEncoder;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.DelegatingPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

@Configuration
public class PasswordConfig {

    @Bean
    PasswordEncoder passwordEncoder() {
        Map<String, PasswordEncoder> encoders = Map.of(
                // saltLength, hashLength, parallelism, memory(KiB), iterations：OWASP 推荐的 m=19 MiB, t=2, p=1
                "argon2", new Argon2PasswordEncoder(16, 32, 1, 19 * 1024, 2),
                "bcrypt", new BCryptPasswordEncoder());   // 兼容存量 {bcrypt} 哈希，默认 strength 为 10
        return new DelegatingPasswordEncoder("argon2", encoders);   // 新密码用 argon2
    }
}
```

- `PasswordEncoderFactories.createDelegatingPasswordEncoder()` 在 Spring Security 7 中默认仍用 bcrypt 编码新密码；想默认用 Argon2id 就像上面这样自己构造
- `Argon2PasswordEncoder` 依赖 BouncyCastle，需要引入 `org.bouncycastle:bcprov-jdk18on`；Spring Security 7 另外提供基于 Password4j 的 `Argon2Password4jPasswordEncoder` 等实现，引入 `com.password4j:password4j` 即可使用
- **平滑升级**：提供一个 `UserDetailsPasswordService` Bean，用户下次登录成功时，如果 `upgradeEncoding` 判断哈希需要升级（算法或参数变了），Spring Security 会用新算法重新哈希并调用它保存，无需强制所有人改密码
- 参数以单次校验 200～500ms 为目标在生产机型上压测确定；登录接口要配合限流和失败锁定，否则慢哈希会被用来打满 CPU

### 国密算法：SM2 / SM3 / SM4

国密算法是国家密码管理局发布的商用密码算法，已成为国家标准，并进入 ISO/IEC 国际标准。三个最常用的分别对位国际算法：

| 算法 | 类型 | 对位的国际算法 | 关键参数 | 国家标准 |
|------|------|---------------|---------|---------|
| SM2 | 椭圆曲线公钥算法：签名、密钥交换、加密 | ECDSA、ECDH、RSA | 256 位曲线 `sm2p256v1` | GB/T 32918 |
| SM3 | 密码杂凑（哈希） | SHA-256 | 256 位摘要 | GB/T 32905 |
| SM4 | 分组密码 | AES-128 | 128 位密钥、128 位分组 | GB/T 32907 |

**什么时候必须用**：《密码法》（2020-01-01 施行）要求关键信息基础设施使用商用密码进行保护并开展安全性评估；等保第三级及以上系统、政务云、金融、电力等行业项目，通常要通过依据 GB/T 39786-2021《信息系统密码应用基本要求》的商用密码应用安全性评估（密评）。落到技术上，就是用国密算法替换上面的 AES / SHA-256 / RSA，且密钥最好放在经认证的密码机或密码服务中。面向海外或没有密评要求的系统，继续用 AES-GCM 等国际算法即可。具体适用范围以项目合同和测评机构意见为准。

**Java 中的支持**：OpenJDK 不内置国密算法，常用 Bouncy Castle（`org.bouncycastle:bcprov-jdk18on`）作为 JCA Provider，写法与 AES、ECDSA 基本一致：

```java
import java.security.*;
import java.security.spec.ECGenParameterSpec;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.bouncycastle.jce.provider.BouncyCastleProvider;

Security.addProvider(new BouncyCastleProvider());

// SM3：摘要
byte[] digest = MessageDigest.getInstance("SM3", "BC").digest(data);

// SM4-GCM：与前文 AES-GCM 的规则相同，12 字节随机 IV、同一密钥下 IV 不重复
KeyGenerator kg = KeyGenerator.getInstance("SM4", "BC");
kg.init(128);
SecretKey sm4Key = kg.generateKey();
Cipher cipher = Cipher.getInstance("SM4/GCM/NoPadding", "BC");
cipher.init(Cipher.ENCRYPT_MODE, sm4Key, new GCMParameterSpec(128, iv));
byte[] ciphertext = cipher.doFinal(plaintext);

// SM2：签名算法 SM3withSM2
KeyPairGenerator kpg = KeyPairGenerator.getInstance("EC", "BC");
kpg.initialize(new ECGenParameterSpec("sm2p256v1"));
KeyPair keyPair = kpg.generateKeyPair();
Signature signer = Signature.getInstance("SM3withSM2", "BC");
signer.initSign(keyPair.getPrivate());
signer.update(data);
byte[] signature = signer.sign();
```

对接时最容易出问题的是双方约定不一致：

- **SM2 签名的用户 ID**：签名前要把用户 ID 混入摘要，未指定时默认 `1234567812345678`；对方用了别的 ID，验签必然失败，需要通过 `SM2ParameterSpec` 显式设置
- **SM2 密文顺序**：标准规定密文按 C1C3C2 排列，Bouncy Castle 底层 `SM2Engine` 的默认顺序是 C1C2C3，与银行、密码机对接前先确认格式，必要时指定 `SM2Engine.Mode.C1C3C2`
- **SM4 的模式**：与 AES 一样不要用 ECB；`Cipher.getInstance("SM4")` 在 Bouncy Castle 中默认就是 ECB，务必写全 `SM4/GCM/NoPadding`（或 CBC + HMAC-SM3）
- **SM3 也是快速哈希**：不能直接用来存密码，有国密要求时用 PBKDF2 + HMAC-SM3 等慢哈希方案
- **传输层**：国密 TLS 有两条路线，国内的 TLCP（GB/T 38636，双证书）和 TLS 1.3 国密套件（RFC 8998）；JDK 自带的 JSSE 两者都不支持，需要腾讯 Kona SM Suite 等第三方实现，或者在网关、负载均衡（如支持国密的 Nginx / Tongsuo）上终止国密 TLS，后端仍走普通 TLS

---

## 二、密钥管理

加密做得再好，密钥和密文放在一起就等于没加密。密钥管理要回答：密钥放在哪、谁能用、多久换一次、泄露了怎么办。

JWT 签名密钥的轮换见 [JWT 令牌机制](./1_jwt)。

### 密钥生命周期

![密钥生命周期与轮换重叠期](../assets/security/security-key-lifecycle.svg)

- **生成**：用 CSPRNG（`SecureRandom`）或在 KMS / HSM 内生成，主密钥最好从生成起就不离开 HSM
- **存储与分发**：放在 KMS 或 Vault，应用按自身身份（K8s ServiceAccount、云上实例角色）获取使用权限，而不是拿到一份可以拷走的密钥文件
- **轮换**：定期（常见做法为每年一次，高敏感数据更短）或怀疑泄露时立即轮换。轮换后新数据用新版本加密，旧版本进入"只解密"状态，直到存量数据重新加密完成才撤销、销毁
- **记录版本**：密文旁边存密钥版本号（或 KMS 返回的密文本身已带版本），解密时按版本选密钥

### 信封加密

直接拿 KMS 主密钥加密业务数据行不通：每次加解密都要远程调用，单次请求还有大小限制。**信封加密**用两层密钥解决：

![信封加密流程](../assets/security/security-envelope-encryption.svg)

- **主密钥（CMK / KEK）**：存放在 KMS / HSM 内部，永不导出，只用来加解密数据密钥
- **数据密钥（DEK）**：由 KMS 生成，同时返回明文和用主密钥加密后的密文。应用用明文 DEK 在本地加密数据后立即丢弃，只把加密后的 DEK 和数据密文存在一起
- **解密**：把加密后的 DEK 交给 KMS 解开，再在本地解密数据。KMS 的每次调用都受访问策略控制并留下审计记录
- **轮换主密钥**只需重新加密 DEK，不用重新加密全部数据

以 AWS SDK for Java 2.x 为例（阿里云、腾讯云 KMS 的接口名称相同或类似）：

```java
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;
import software.amazon.awssdk.core.SdkBytes;
import software.amazon.awssdk.services.kms.KmsClient;
import software.amazon.awssdk.services.kms.model.DataKeySpec;
import software.amazon.awssdk.services.kms.model.GenerateDataKeyResponse;

public class EnvelopeCipher {

    /** 加密后的 DEK 与数据密文一起落库 */
    public record EncryptedRecord(byte[] encryptedDataKey, byte[] ciphertext) {
    }

    private final KmsClient kms;
    private final String keyArn;

    public EnvelopeCipher(KmsClient kms, String keyArn) {
        this.kms = kms;
        this.keyArn = keyArn;
    }

    public EncryptedRecord encrypt(byte[] plaintext, byte[] aad) throws Exception {
        GenerateDataKeyResponse dataKey = kms.generateDataKey(r -> r.keyId(keyArn).keySpec(DataKeySpec.AES_256));
        byte[] rawKey = dataKey.plaintext().asByteArray();
        try {
            SecretKey dek = new SecretKeySpec(rawKey, "AES");
            return new EncryptedRecord(dataKey.ciphertextBlob().asByteArray(), AesGcm.encrypt(dek, plaintext, aad));
        } finally {
            java.util.Arrays.fill(rawKey, (byte) 0);   // 尽快清除明文 DEK
        }
    }

    public byte[] decrypt(EncryptedRecord record, byte[] aad) throws Exception {
        byte[] rawKey = kms.decrypt(r -> r.keyId(keyArn)
                        .ciphertextBlob(SdkBytes.fromByteArray(record.encryptedDataKey())))
                .plaintext().asByteArray();
        try {
            return AesGcm.decrypt(new SecretKeySpec(rawKey, "AES"), record.ciphertext(), aad);
        } finally {
            java.util.Arrays.fill(rawKey, (byte) 0);
        }
    }
}
```

每条记录都调用一次 KMS 成本高、延迟大，常见优化是把解密后的 DEK 在内存里缓存几分钟，或者一个 DEK 加密一批记录（注意 GCM 的消息数上限）。不想自己写的话，可以用 AWS Encryption SDK、Google Tink 这类封装好信封加密和密钥缓存的库。

### 密钥存放方案对比

| 方案 | 安全性 | 适用场景 |
|------|--------|----------|
| 写在代码或配置文件里 | 极低 | 任何情况都不要用 |
| 环境变量 | 低（进程信息、崩溃转储里可见） | 开发、测试 |
| K8s Secret | 中（etcd 默认明文，需开启静态加密并收紧 RBAC） | 容器化应用，配合 External Secrets 从 Vault / KMS 同步 |
| 配置中心加密字段（Nacos、Apollo、Jasypt） | 中（主密钥仍要找地方放） | 过渡方案 |
| Vault / OpenBao | 高 | 自建，需要动态凭证、多云或混合云 |
| 云 KMS / Secrets Manager | 高 | 云上应用，主密钥不出 HSM |
| 专用 HSM | 极高 | 金融、支付等有合规要求的场景 |

### Vault 与 OpenBao

HashiCorp 在 2023 年 8 月把 Vault 的许可证从 MPL 2.0 改为 BSL 1.1（商业源码许可证）：自用不受影响，但不能拿它做与 HashiCorp 竞争的托管服务。社区随后从最后一个 MPL 版本（1.14）分叉出 **OpenBao**，现为 OpenSSF 下的项目，API 与 Vault 基本兼容。新项目选型时两者都可以，看重商业支持和企业功能选 Vault，看重开源许可证选 OpenBao。

Spring Cloud Vault 通过 Spring Boot 的 ConfigData 机制加载密钥，**必须写 `spring.config.import`**（旧的 bootstrap 上下文方式已经不再默认启用）：

```yaml
spring:
  config:
    import: vault://
  cloud:
    vault:
      uri: https://vault.example.com:8200
      authentication: KUBERNETES      # 用 Pod 的 ServiceAccount 认证，不需要在配置里放 token
      kubernetes:
        role: order-service           # Vault 中绑定了 ServiceAccount 与命名空间的角色
        kubernetes-path: kubernetes
      kv:
        enabled: true
        backend: secret
        default-context: order-service
      database:
        enabled: true
        role: order-db-role           # Vault 按角色动态签发有时效的数据库账号
        backend: database
```

数据库动态凭证默认注入到 `spring.datasource.username` 和 `spring.datasource.password`，Spring Boot 自动配置的数据源直接就能用，不需要再写 `@Value`。如果要注入到别的属性，用 `spring.cloud.vault.database.username-property` / `password-property` 指定。动态凭证有租约期限，Spring Cloud Vault 会自动续租；租约到期换新账号时，连接池里的旧连接要能平滑淘汰（设置合理的 `max-lifetime`）。

### Jasypt：配置加密的过渡方案

Jasypt 把配置值加密成 `ENC(...)`，启动时用主密钥解密，适合暂时上不了 Vault / KMS 的项目：

```yaml
jasypt:
  encryptor:
    password: ${JASYPT_MASTER_KEY}             # 主密钥从环境变量注入，不进仓库
    algorithm: PBEWITHHMACSHA512ANDAES_256

spring:
  datasource:
    password: ENC(密文)
```

它的问题是主密钥本身仍然要找地方放，也没有轮换和审计能力。`jasypt-spring-boot-starter` 当前版本为 4.0.x，README 标注支持 Spring Boot 3.5+，在 Spring Boot 4 上使用前先验证兼容性。

### 轮换与泄露应急

计划内轮换的步骤：

1. 在 KMS / Vault 中生成新版本密钥，新旧版本同时可用于解密
2. 应用切换为用新版本加密（配置刷新或滚动重启）
3. 后台任务把存量数据用新版本重新加密（信封加密下只需重新加密 DEK）
4. 确认没有数据再引用旧版本后，禁用并最终销毁旧版本
5. 每一步都写入审计日志

JWT 签名密钥的轮换（`kid` + JWKS 新旧公钥并存）见 [JWT 令牌机制](./1_jwt)，这里不重复。

发现密钥泄露时：

1. **立即吊销**泄露的密钥或凭证，不等轮换周期
2. **使派生凭证失效**：用该密钥签发的令牌、会话一并作废
3. **查审计日志**，确定泄露时间窗口内的所有访问
4. **生成新密钥**并重新加密受影响的数据
5. 涉及个人信息的，按 PIPL / GDPR 要求评估是否需要通知用户和监管部门

---

## 小结

- 密码用 Argon2id（m=19 MiB、t=2、p=1）或 bcrypt，通过 `DelegatingPasswordEncoder` 的 `{id}` 前缀和 `UserDetailsPasswordService` 在登录时平滑升级；快速哈希的问题是太快，不是彩虹表
- 对称加密用 AES-GCM：每次随机 12 字节 IV、128 位标签，同一密钥下 IV 绝不重复，随机 IV 时每个密钥最多加密约 2^32 条消息；用 AAD 把密文绑定到具体记录
- 有密评要求的系统用国密替换：SM4 对位 AES、SM3 对位 SHA-256、SM2 对位 ECDSA / RSA；Java 通过 Bouncy Castle 使用，对接前先对齐 SM2 用户 ID、密文顺序（C1C3C2）和 SM4 模式
- 信封加密：主密钥不出 KMS，数据密钥加密后与密文一起存放，轮换主密钥只需重新加密数据密钥；Vault 自 2023 年起为 BSL 许可，OpenBao 是开源分叉；Spring Cloud Vault 要用 `spring.config.import: vault://`
- 密钥轮换时新旧版本并存、旧版本只解密，存量数据重新加密后再销毁；发现泄露立即吊销、作废派生凭证并查审计日志
- 数据分级与审计日志见 [数据安全](./7_data_security)，加密后的字段怎么查询、怎么脱敏见 [字段级加密与数据脱敏](./7_data_security_masking)

## 参考资料

- OWASP 密码存储：[Password Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)
- OWASP 密码学存储：[Cryptographic Storage Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)
- GCM 规范：[NIST SP 800-38D - Galois/Counter Mode](https://csrc.nist.gov/pubs/sp/800/38/d/final)
- 密钥管理：[NIST SP 800-57 Part 1 Rev. 5 - Recommendation for Key Management](https://csrc.nist.gov/pubs/sp/800/57/pt1/r5/final)
- Argon2 规范：[RFC 9106 - Argon2 Memory-Hard Function](https://www.rfc-editor.org/rfc/rfc9106)
- Spring Security 密码存储：[Password Storage](https://docs.spring.io/spring-security/reference/features/authentication/password-storage.html)
- Spring Cloud Vault：[Spring Cloud Vault Reference](https://docs.spring.io/spring-cloud-vault/reference/)
- 信封加密概念：[AWS KMS Concepts - Envelope Encryption](https://docs.aws.amazon.com/kms/latest/developerguide/kms-cryptography.html#enveloping)
- 国家标准全文公开系统（GB/T 32918 SM2、GB/T 32905 SM3、GB/T 32907 SM4、GB/T 39786）：[https://openstd.samr.gov.cn/](https://openstd.samr.gov.cn/)
- 国家密码管理局：[https://www.oscca.gov.cn/](https://www.oscca.gov.cn/)
- 国家法律法规数据库（《密码法》）：[https://flk.npc.gov.cn/](https://flk.npc.gov.cn/)
- TLS 1.3 国密套件：[RFC 8998 - ShangMi (SM) Cipher Suites for TLS 1.3](https://www.rfc-editor.org/rfc/rfc8998)
- Bouncy Castle Java 文档：[https://www.bouncycastle.org/documentation/documentation-java/](https://www.bouncycastle.org/documentation/documentation-java/)
- 腾讯 Kona SM Suite：[https://github.com/Tencent/TencentKonaSMSuite](https://github.com/Tencent/TencentKonaSMSuite)
- OpenBao：[OpenBao Documentation](https://openbao.org/docs/)

> 下一篇：[字段级加密与数据脱敏](./7_data_security_masking) —— 加密层级对比、应用层字段加密、盲索引、脱敏规则、Jackson 3 接口脱敏、日志脱敏
