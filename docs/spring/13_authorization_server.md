---
description: SAS 并入 Security 7、双过滤器链、JDBC 持久化、客户端注册、签名密钥与 Token 定制
---

# Spring Authorization Server

> 前置阅读：[OAuth2](/security/2_oauth2)、[OIDC](/security/3_oidc)、[OIDC 与 Keycloak](./12_oidc_keycloak)

Spring Authorization Server（SAS）是 Spring 官方的授权服务器实现，用来自建认证中心。本篇讲版本变化、最小配置、持久化与客户端注册、签名密钥与生产要点，基线为 Spring Security 7。

---

## 一、版本变化

Spring Authorization Server（SAS）是 Spring 官方的 OAuth 2.1 / OIDC 1.0 授权服务器实现。**自 Spring Security 7.0 起，SAS 并入 Spring Security 主项目**，1.5.x 是最后一个独立发布的版本线：

- Maven 坐标仍是 `org.springframework.security:spring-security-oauth2-authorization-server`，版本改为跟随 Spring Security（7.x）
- Boot 4 starter：`spring-boot-starter-security-oauth2-authorization-server`
- DSL 入口变成 `HttpSecurity#oauth2AuthorizationServer(...)`，不再需要 `OAuth2AuthorizationServerConfigurer` 加 `http.with(...)` 的写法

自建还是用 Keycloak：需要深度定制登录流程、Token 内容、与自有用户体系紧耦合时自建；只想要开箱即用的用户管理、社交登录、管理后台时用 Keycloak。

---

## 二、最小可用配置

```xml
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-security-oauth2-authorization-server</artifactId>
</dependency>
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-jdbc</artifactId>   <!-- 客户端与授权记录持久化 -->
</dependency>
```

授权服务器需要**两条过滤器链**：第一条只匹配协议端点（`/oauth2/authorize`、`/oauth2/token`、`/.well-known/*` 等），第二条负责用户登录。

```java
@Configuration
@EnableWebSecurity
public class AuthorizationServerConfig {

    @Bean
    @Order(1)
    SecurityFilterChain authorizationServerFilterChain(HttpSecurity http) throws Exception {
        http
            .oauth2AuthorizationServer(as -> {
                http.securityMatcher(as.getEndpointsMatcher());   // 只接管协议端点
                as.oidc(Customizer.withDefaults());               // 开启 OIDC：UserInfo、Discovery、RP-Initiated Logout
            })
            .authorizeHttpRequests(a -> a.anyRequest().authenticated())
            // 浏览器访问授权端点未登录时，跳转到登录页
            .exceptionHandling(e -> e.defaultAuthenticationEntryPointFor(
                new LoginUrlAuthenticationEntryPoint("/login"),
                new MediaTypeRequestMatcher(MediaType.TEXT_HTML)));
        return http.build();
    }

    @Bean
    @Order(2)
    SecurityFilterChain loginFilterChain(HttpSecurity http) throws Exception {
        return http
            .authorizeHttpRequests(a -> a.anyRequest().authenticated())
            .formLogin(Customizer.withDefaults())   // 生产环境换成自定义登录页，用户来自 UserDetailsService
            .build();
    }

    @Bean
    AuthorizationServerSettings authorizationServerSettings() {
        return AuthorizationServerSettings.builder()
            .issuer("https://auth.example.com")    // 固定 issuer，集群与反向代理后必须显式设置
            .build();
    }
}
```

---

## 三、客户端与授权记录持久化

默认的内存实现重启即丢失，生产环境用 JDBC 实现。建表脚本在 jar 包内 `org/springframework/security/oauth2/server/authorization/` 目录下（`client/oauth2-registered-client-schema.sql`、`oauth2-authorization-schema.sql`、`oauth2-authorization-consent-schema.sql`），用 Flyway 纳入版本管理。

```java
@Configuration
public class AuthorizationStoreConfig {

    @Bean
    RegisteredClientRepository registeredClientRepository(JdbcTemplate jdbcTemplate) {
        return new JdbcRegisteredClientRepository(jdbcTemplate);
    }

    @Bean
    OAuth2AuthorizationService authorizationService(JdbcTemplate jdbcTemplate,
                                                    RegisteredClientRepository clients) {
        return new JdbcOAuth2AuthorizationService(jdbcTemplate, clients);
    }

    @Bean
    OAuth2AuthorizationConsentService authorizationConsentService(JdbcTemplate jdbcTemplate,
                                                                  RegisteredClientRepository clients) {
        return new JdbcOAuth2AuthorizationConsentService(jdbcTemplate, clients);
    }
}
```

---

## 四、注册客户端：授权码 + PKCE 与客户端凭证

```java
@Component
@RequiredArgsConstructor
public class ClientInitializer implements ApplicationRunner {

    private final RegisteredClientRepository clients;
    private final PasswordEncoder passwordEncoder;

    @Override
    public void run(ApplicationArguments args) {
        // 1. 前端 SPA / App：公共客户端，没有 secret，必须用 PKCE
        if (clients.findByClientId("order-spa") == null) {
            clients.save(RegisteredClient.withId(UUID.randomUUID().toString())
                .clientId("order-spa")
                .clientAuthenticationMethod(ClientAuthenticationMethod.NONE)
                .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE)
                .redirectUri("https://order.example.com/callback")
                .postLogoutRedirectUri("https://order.example.com/")
                .scope(OidcScopes.OPENID)
                .scope(OidcScopes.PROFILE)
                .clientSettings(ClientSettings.builder().requireProofKey(true).build())
                // 默认不给公共客户端（认证方式 none）签发 Refresh Token，令牌过期后重新走授权码；需要长会话改用 BFF
                .tokenSettings(TokenSettings.builder()
                    .accessTokenTimeToLive(Duration.ofMinutes(15))
                    .build())
                .build());
        }
        // 2. 服务间调用：机密客户端，客户端凭证模式，没有用户参与
        if (clients.findByClientId("report-job") == null) {
            clients.save(RegisteredClient.withId(UUID.randomUUID().toString())
                .clientId("report-job")
                .clientSecret(passwordEncoder.encode(System.getenv("REPORT_JOB_SECRET")))
                .clientAuthenticationMethod(ClientAuthenticationMethod.CLIENT_SECRET_BASIC)
                .authorizationGrantType(AuthorizationGrantType.CLIENT_CREDENTIALS)
                .scope("order.read")
                .build());
        }
    }
}
```

简单场景（本地联调）也可以只用配置，由 Boot 自动生成内存版 `RegisteredClientRepository`：

```yaml
spring:
  security:
    oauth2:
      authorizationserver:
        issuer: https://auth.example.com
        client:
          portal-web:
            registration:
              client-id: portal-web
              client-secret: ${PORTAL_CLIENT_SECRET_HASH}   # 存 {bcrypt} 前缀的哈希，不存明文
              client-authentication-methods: client_secret_basic
              authorization-grant-types: authorization_code, refresh_token
              redirect-uris: https://portal.example.com/login/oauth2/code/portal
              scopes: openid, profile, order.read
            require-authorization-consent: true
          portal-backend:
            registration:
              client-id: portal-backend
              client-secret: ${PORTAL_BACKEND_SECRET_HASH}
              client-authentication-methods: client_secret_basic
              authorization-grant-types: client_credentials
              scopes: order.read
```


---

## 五、签名密钥与 Token 定制

```java
@Bean
JWKSource<SecurityContext> jwkSource(KeyStoreKeyProvider keyProvider) {
    // 从密钥库 / KMS 加载固定 RSA 密钥，不要每次启动随机生成：
    // 随机密钥会导致重启后旧 Token 全部验签失败，多实例之间签名也不一致
    RSAKey current = keyProvider.currentRsaKey();
    RSAKey previous = keyProvider.previousRsaKey();   // 轮换期间同时发布新旧公钥
    return new ImmutableJWKSet<>(new JWKSet(List.of(current, previous)));
}

// 把用户角色写入 access_token，资源服务器即可直接鉴权
@Bean
OAuth2TokenCustomizer<JwtEncodingContext> tokenCustomizer() {
    return context -> {
        if (OAuth2TokenType.ACCESS_TOKEN.equals(context.getTokenType())
                && context.getPrincipal().getAuthorities() != null) {
            Set<String> roles = context.getPrincipal().getAuthorities().stream()
                .map(GrantedAuthority::getAuthority)
                .filter(a -> a.startsWith("ROLE_"))
                .collect(Collectors.toSet());
            context.getClaims().claim("roles", roles);
        }
    };
}
```

`KeyStoreKeyProvider` 是示意的自定义组件，负责从 PKCS12 密钥库或 KMS 读出 `RSAKey`。

---

## 六、生产要点

- issuer 固定且与对外域名一致，资源服务器用同一个 `issuer-uri` 校验
- 授权记录表（`oauth2_authorization`）会持续增长，需要定时清理过期记录
- 登录页、同意页自定义，叠加 MFA、验证码、登录失败锁定（见 [API 安全](/security/6_api_security)）
- 密钥定期轮换：先发布新公钥，再切换签名私钥，旧公钥保留到旧 Token 全部过期

---

## 小结

- SAS 自 Spring Security 7 起并入主项目，Boot 4 starter 为 `spring-boot-starter-security-oauth2-authorization-server`，DSL 入口为 `oauth2AuthorizationServer(...)`
- 授权服务器需要两条过滤器链：一条只接管协议端点，一条负责用户登录；issuer 固定且与对外域名一致
- 客户端、授权记录、授权同意用 JDBC 实现持久化，建表脚本用 Flyway 纳入版本管理，授权记录表要定时清理
- 前端 SPA / App 用公共客户端 + 授权码 + PKCE，服务间调用用机密客户端 + 客户端凭证
- 签名密钥从密钥库 / KMS 加载固定密钥并定期轮换；只要开箱即用的用户管理时用 Keycloak，见 [OIDC 与 Keycloak](./12_oidc_keycloak)

## 参考资料

- Spring Authorization Server：[https://docs.spring.io/spring-security/reference/servlet/oauth2/authorization-server/index.html](https://docs.spring.io/spring-security/reference/servlet/oauth2/authorization-server/index.html)

> 下一篇：[Spring Batch 批处理](./14_batch) —— Chunk 读写、Tasklet、流程控制、重启语义、分区扩展、监控、Batch 6 变化
