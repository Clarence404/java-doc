---
description: OIDC Client 登录、客户端凭证调下游、资源服务器校验、Keycloak 角色映射与单点登出
---

# OIDC 与 Keycloak

> 前置阅读：[OIDC](/security/3_oidc)、[单点登录](/security/4_sso)、[SSO 协议接入：LDAP、CAS 与 SAML2](./11_sso_protocols)

OIDC 是 Spring 应用接入单点登录最常用的协议，Keycloak 是常见的 OIDC Provider。本篇讲 OIDC Client、资源服务器与 Keycloak 的角色映射和单点登出，基线为 Spring Security 7。

---

## 一、OIDC Client 与资源服务器

授权码 + PKCE 流程见 [OIDC](/security/3_oidc)。

### 1、Web 应用作为 OIDC Client

```xml
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-security-oauth2-client</artifactId>
</dependency>
```

一个门户应用：用户通过授权码模式登录，后台再用客户端凭证调订单服务。`registration` 通过 `provider` 字段关联到同一个授权服务器（两者同名时可省略 `provider`）：

```yaml
spring:
  security:
    oauth2:
      client:
        registration:
          sso:                                   # registrationId，用户登录：授权码模式
            provider: auth
            client-id: order-web
            client-secret: ${SSO_CLIENT_SECRET}
            scope: openid, profile, email        # 必须包含 openid 才会走 OIDC
            authorization-grant-type: authorization_code
            # redirect-uri 默认 {baseUrl}/login/oauth2/code/{registrationId}，一般不必写
          order-api:                             # 服务间调用：客户端凭证模式（见下一小节）
            provider: auth
            client-id: order-web-backend
            client-secret: ${ORDER_BACKEND_SECRET}
            authorization-grant-type: client_credentials
            scope: order.read
        provider:
          auth:
            issuer-uri: https://auth.example.com   # 启动时读取 /.well-known/openid-configuration，自动发现所有端点与 JWKS
```

```java
@Configuration
@EnableWebSecurity
public class OidcClientConfig {

    @Bean
    SecurityFilterChain securityFilterChain(HttpSecurity http) throws Exception {
        return http
            .authorizeHttpRequests(a -> a
                .requestMatchers("/", "/error").permitAll()
                .anyRequest().authenticated())
            .oauth2Login(Customizer.withDefaults())     // 授权码登录
            .oauth2Client(Customizer.withDefaults())    // 让应用以客户端身份获取令牌调下游
            .build();
    }
}
```

登录成功后用 `@AuthenticationPrincipal OidcUser user` 取当前用户（`getSubject()`、`getFullName()`、`getEmail()`），示例见第二节。Spring Security 在这套配置下自动完成：

- 生成 `state` 与 `nonce`，回调时核对；Security 7 起 `ClientSettings.requireProofKey` 默认为 `true`，授权码模式的客户端（公共与机密）都默认启用 PKCE；授权服务器不支持机密客户端 PKCE 时设为 `false` 关闭
- 用 JWKS 校验 ID Token 的签名、`iss`、`aud`、`exp`、`nonce`（`OidcIdTokenValidator`），并按需调用 UserInfo 合并 claims，得到 `OidcUser`
- 登出走 RP-Initiated Logout（`OidcClientInitiatedLogoutSuccessHandler`）、接收后端通道登出（`.oidcLogout(l -> l.backChannel(...))`）的写法见第二节

### 2、调用下游 API：客户端凭证

给 `RestClient` 加上 `OAuth2ClientHttpRequestInterceptor`，按注册的 `authorization-grant-type` 获取令牌、过期前自动刷新，并加上 `Authorization` 头：

```java
import static org.springframework.security.oauth2.client.web.client.RequestAttributeClientRegistrationIdResolver.clientRegistrationId;

@Bean
RestClient orderRestClient(RestClient.Builder builder, OAuth2AuthorizedClientManager manager) {
    return builder
        .baseUrl("https://order.example.com")
        .requestInterceptor(new OAuth2ClientHttpRequestInterceptor(manager))  // 自动获取、缓存、刷新令牌
        .build();
}

// 调用时指定用哪个注册换令牌
String order = orderRestClient.get()
    .uri("/orders/{id}", id)
    .attributes(clientRegistrationId("order-api"))
    .retrieve()
    .body(String.class);
```

- 若下游用 HTTP Interface 声明，可在接口或方法上加 `@ClientRegistrationId("order-api")`，再注册一个 `OAuth2RestClientHttpServiceGroupConfigurer.from(manager)` Bean，效果相同（Spring Security 7 支持类型级注解）
- 默认的 `OAuth2AuthorizedClientManager` 依赖当前 HTTP 请求；在定时任务等没有请求上下文的线程里调用客户端凭证，需要自定义一个 `AuthorizedClientServiceOAuth2AuthorizedClientManager`

### 3、微服务作为资源服务器

微服务不参与登录，只校验网关或前端传来的 access_token：

```xml
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-security-oauth2-resource-server</artifactId>
</dependency>
```

```yaml
spring:
  security:
    oauth2:
      resourceserver:
        jwt:
          issuer-uri: https://auth.example.com   # 自动获取 JWK Set 并校验 iss
          audiences: order-service               # 校验 aud，防止其他服务的 Token 被拿来调用本服务
```

默认只把 `scope` 映射为 `SCOPE_xxx` 权限。Keycloak 的角色在 access_token 的 `realm_access.roles` 中，需要自定义转换器：

```java
@Configuration
@EnableWebSecurity
@EnableMethodSecurity
public class ResourceServerConfig {

    @Bean
    SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        return http
            .authorizeHttpRequests(a -> a
                .requestMatchers("/actuator/health").permitAll()
                .requestMatchers("/admin/**").hasRole("admin")
                .anyRequest().authenticated())
            .oauth2ResourceServer(rs -> rs.jwt(jwt ->
                jwt.jwtAuthenticationConverter(keycloakJwtConverter())))
            .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .build();
    }

    private JwtAuthenticationConverter keycloakJwtConverter() {
        JwtGrantedAuthoritiesConverter scopes = new JwtGrantedAuthoritiesConverter();  // 保留 SCOPE_xxx
        JwtAuthenticationConverter converter = new JwtAuthenticationConverter();
        converter.setPrincipalClaimName("preferred_username");
        converter.setJwtGrantedAuthoritiesConverter(jwt -> {
            Collection<GrantedAuthority> authorities = new ArrayList<>(scopes.convert(jwt));
            Map<String, Object> realmAccess = jwt.getClaimAsMap("realm_access");
            if (realmAccess != null && realmAccess.get("roles") instanceof Collection<?> roles) {
                roles.forEach(r -> authorities.add(new SimpleGrantedAuthority("ROLE_" + r)));
            }
            return authorities;
        });
        return converter;
    }
}
```

---

## 二、Keycloak 实战

Keycloak / MaxKey 都是标准 OIDC Provider，对接方式与第一节相同，只需把 `issuer-uri` 指向 realm。

### 1、配置

```yaml
spring:
  security:
    oauth2:
      client:
        registration:
          keycloak:
            client-id: my-app
            client-secret: ${KEYCLOAK_SECRET}
            authorization-grant-type: authorization_code
            scope: openid, profile, email
        provider:
          keycloak:
            issuer-uri: https://keycloak.example.com/realms/my-realm
```

### 2、过滤器链：登录 + 双向单点登出

一条过滤器链同时完成三件事：OIDC 登录、接收 Keycloak 的 Back-Channel 登出通知、用户在本应用点注销时通知 Keycloak（RP-Initiated Logout）。

```java
@Configuration
@EnableWebSecurity
public class KeycloakSecurityConfig {

    @Bean
    SecurityFilterChain filterChain(HttpSecurity http,
                                    ClientRegistrationRepository clientRegistrationRepository) throws Exception {
        // RP-Initiated Logout：从 issuer 元数据发现 end_session_endpoint，自动带上 id_token_hint
        OidcClientInitiatedLogoutSuccessHandler logoutSuccessHandler =
            new OidcClientInitiatedLogoutSuccessHandler(clientRegistrationRepository);
        logoutSuccessHandler.setPostLogoutRedirectUri("{baseUrl}");   // 需在 Keycloak 客户端登记为合法回跳地址

        return http
            .authorizeHttpRequests(a -> a
                .requestMatchers("/public/**").permitAll()
                .anyRequest().authenticated())
            .oauth2Login(Customizer.withDefaults())
            .logout(l -> l.logoutSuccessHandler(logoutSuccessHandler))
            .oidcLogout(l -> l.backChannel(Customizer.withDefaults()))   // 接收 Keycloak 的登出通知
            .build();
    }
}
```

不要用 `logoutSuccessUrl` 手工拼 Keycloak 的登出地址：Keycloak 18 起要求请求携带 `id_token_hint`（或 `client_id`）才能按 `post_logout_redirect_uri` 回跳，否则停在确认页或直接拒绝。`OidcClientInitiatedLogoutSuccessHandler` 会自动处理这些参数。

### 3、角色映射

**Keycloak 默认只把 `realm_access.roles` 放进 access_token**，ID Token 和 UserInfo 中没有。所以在 `oauth2Login` 应用里读角色有两个前提选项：

- 在 Keycloak 的 Client Scopes → `roles` → Mappers → `realm roles` 中打开「Add to ID token」（或「Add to userinfo」）
- 或者不在登录端取角色，而是让后端资源服务器从 access_token 读取（见第一节第 3 小节），这也是微服务架构中更常见的做法

打开 ID Token 映射后，用 `GrantedAuthoritiesMapper` 把角色加入权限集合（容器中存在该 Bean 时 `oauth2Login` 会自动使用）：

```java
@Bean
GrantedAuthoritiesMapper keycloakAuthoritiesMapper() {
    return authorities -> {
        Set<GrantedAuthority> mapped = new HashSet<>(authorities);
        for (GrantedAuthority authority : authorities) {
            if (authority instanceof OidcUserAuthority oidc) {
                Map<String, Object> realmAccess = oidc.getIdToken().getClaimAsMap("realm_access");
                if (realmAccess != null && realmAccess.get("roles") instanceof Collection<?> roles) {
                    roles.forEach(r -> mapped.add(new SimpleGrantedAuthority("ROLE_" + r)));
                }
            }
        }
        return mapped;
    };
}
```

```java
@GetMapping("/me")
public Map<String, Object> me(@AuthenticationPrincipal OidcUser user) {
    return Map.of(
        "sub",   user.getSubject(),                        // 用户唯一 ID，关联本地账号用它而不是用户名
        "name",  Objects.requireNonNullElse(user.getFullName(), ""),
        "email", Objects.requireNonNullElse(user.getEmail(), ""),
        "roles", user.getAuthorities().stream().map(GrantedAuthority::getAuthority).toList()
    );
}
```

### 4、单点登出要点

Front-Channel / Back-Channel 原理对比见 [OIDC](/security/3_oidc)，SLO 方案选型见 [单点登录](/security/4_sso)。

| 方向 | 触发方 | Spring 配置 | Keycloak 配置 |
|------|--------|-------------|---------------|
| 应用 → Keycloak | 用户在本应用点注销 | `OidcClientInitiatedLogoutSuccessHandler` | 客户端「Valid post logout redirect URIs」 |
| Keycloak → 应用 | 用户在其他应用或 Keycloak 注销 | `.oidcLogout(l -> l.backChannel(...))` | 客户端「Backchannel logout URL」填 `{baseUrl}/logout/connect/back-channel/{registrationId}` |

- Back-Channel 是服务器对服务器的 POST，Keycloak 必须能直接访问应用地址（内网地址或网关地址）
- Spring 默认把「OIDC Provider 会话 ↔ 应用会话」的对应关系保存在内存里，多实例部署时要提供共享的 `OidcSessionRegistry` 实现，否则登出通知落到 A 实例时，B 实例上的会话不会失效

---

## 小结

- OIDC Client 只需 `issuer-uri` 自动发现端点，`scope` 必须包含 `openid`；Security 7 起授权码模式默认启用 PKCE
- 调下游用 `OAuth2ClientHttpRequestInterceptor` 自动获取、缓存、刷新令牌；没有请求上下文的线程要自定义 `AuthorizedClientServiceOAuth2AuthorizedClientManager`
- 资源服务器校验 `iss` 与 `aud`，Keycloak 角色从 access_token 的 `realm_access.roles` 读取
- Keycloak 默认不把角色放进 ID Token，登录端读角色要先开 mapper，或交给资源服务器处理
- 注销用 `OidcClientInitiatedLogoutSuccessHandler`（自动带 `id_token_hint`），接收登出用 `oidcLogout().backChannel()`，多实例需共享 `OidcSessionRegistry`

## 参考资料

- Spring Security OAuth2 Login：[https://docs.spring.io/spring-security/reference/servlet/oauth2/login/index.html](https://docs.spring.io/spring-security/reference/servlet/oauth2/login/index.html)
- Spring Security OIDC Logout：[https://docs.spring.io/spring-security/reference/servlet/oauth2/login/logout.html](https://docs.spring.io/spring-security/reference/servlet/oauth2/login/logout.html)
- Keycloak 文档：[https://www.keycloak.org/documentation](https://www.keycloak.org/documentation)

> 下一篇：[Spring Authorization Server](./13_authorization_server) —— SAS 并入 Security 7、双过滤器链、JDBC 持久化、客户端注册、签名密钥与 Token 定制
