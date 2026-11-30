---
description: 接入方式速览、LDAP 统一账号认证、CAS Client 接入、SAML2 SP 与 metadata
---

# SSO 协议接入：LDAP、CAS 与 SAML2

> 前置阅读：[单点登录](/security/4_sso)、[Spring Security](./9_security)

Spring 应用可通过 LDAP、CAS、SAML2、OIDC 接入单点登录。本篇先速览各接入方式，再讲 LDAP、CAS、SAML2 三类协议的接入，基线为 Spring Security 7。

---

## 一、接入方式速览

| 协议 | Boot 4 依赖 | Spring 扮演的角色 | 典型对接方 | 详见 |
|------|------------|------------------|-----------|------|
| LDAP | `spring-boot-starter-ldap` + `spring-security-ldap` | 用统一账号库做认证（不是 SSO 票据） | OpenLDAP、AD | [本篇第二节](#二、ldap) |
| CAS | `spring-security-cas` | CAS Client | Apereo CAS | [本篇第三节](#三、cas) |
| SAML2 | `spring-boot-starter-security-saml2` | Service Provider（SP） | ADFS、Okta、企业 IdP | [本篇第四节](#四、saml2) |
| OIDC | `spring-boot-starter-security-oauth2-client` | Relying Party（OIDC Client） | Keycloak、MaxKey、Okta、Entra ID | [OIDC 与 Keycloak](./12_oidc_keycloak) |
| JWT 资源服务器 | `spring-boot-starter-security-oauth2-resource-server` | 资源服务器，校验 access_token | 任意 OAuth2 授权服务器 | [OIDC 与 Keycloak · 微服务作为资源服务器](./12_oidc_keycloak#_3、微服务作为资源服务器) |
| 自建认证中心 | `spring-boot-starter-security-oauth2-authorization-server` | OAuth2 / OIDC 授权服务器 | 自家各子系统 | [Spring Authorization Server](./13_authorization_server) |

> Boot 4 起 OAuth2 相关 starter 统一加上 `security-` 前缀，旧名 `spring-boot-starter-oauth2-client` 等仍可用但已废弃。

SSO 原理（三方票据模型、方案对比与选型、CAS 票据、单点登出、IAM 平台）见 [单点登录](/security/4_sso)；OIDC 协议见 [OIDC](/security/3_oidc)；OAuth2 协议见 [OAuth2](/security/2_oauth2)；JWT 见 [JWT 令牌机制](/security/1_jwt)。

使用 Sa-Token 的项目，SSO 接入见 [安全框架对比 · Sa-Token SSO 接入](./10_auth_framework#三、sa-token-sso-接入)。

---

## 二、LDAP

LDAP 只是统一账号库，不是 SSO 票据方案，定位说明见 [单点登录](/security/4_sso)。

```xml
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-ldap</artifactId>   <!-- 自动配置 LdapContextSource -->
</dependency>
<dependency>
    <groupId>org.springframework.security</groupId>
    <artifactId>spring-security-ldap</artifactId>
</dependency>
```

```yaml
spring:
  ldap:
    urls: ldaps://ldap.example.com:636
    base: dc=example,dc=com
    username: cn=readonly,dc=example,dc=com   # 只读查询账号，用于搜索用户与组
    password: ${LDAP_PASSWORD}
```

```java
@Configuration
@EnableWebSecurity
public class LdapSecurityConfig {

    @Bean
    SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        return http
            .authorizeHttpRequests(a -> a.anyRequest().authenticated())
            .formLogin(Customizer.withDefaults())
            .build();
    }

    // Boot 自动配置的 LdapContextSource 实现了 BaseLdapPathContextSource
    @Bean
    AuthenticationManager ldapAuthenticationManager(BaseLdapPathContextSource contextSource) {
        LdapBindAuthenticationManagerFactory factory =
            new LdapBindAuthenticationManagerFactory(contextSource);
        factory.setUserDnPatterns("uid={0},ou=people");            // 相对 spring.ldap.base
        // 从 ou=groups 下查用户所属组，组名映射为 ROLE_xxx
        factory.setLdapAuthoritiesPopulator(
            new DefaultLdapAuthoritiesPopulator(contextSource, "ou=groups"));
        return factory.createAuthenticationManager();
    }
}
```

AD 域控用 `ActiveDirectoryLdapAuthenticationProvider` 更简单（按 `userPrincipalName` 绑定）。本地开发可用 `spring.ldap.embedded.*` 启动内嵌 UnboundID 服务器。

---

## 三、CAS

CAS 票据流程（TGC / ST）见 [单点登录](/security/4_sso)。已使用 Spring Security 的应用用 `spring-security-cas`（版本由 Spring Security BOM 管理，会传递引入 Apereo `cas-client-core`）：

```xml
<dependency>
    <groupId>org.springframework.security</groupId>
    <artifactId>spring-security-cas</artifactId>
</dependency>
```

```java
@Configuration
@EnableWebSecurity
public class CasSecurityConfig {

    private static final String CAS_SERVER = "https://cas.example.com/cas";

    @Bean
    ServiceProperties serviceProperties() {
        ServiceProperties sp = new ServiceProperties();
        sp.setService("https://app-a.example.com/login/cas");   // 回调地址，CasAuthenticationFilter 默认处理 /login/cas
        sp.setSendRenew(false);
        return sp;
    }

    @Bean
    CasAuthenticationProvider casAuthenticationProvider(ServiceProperties sp,
                                                        UserDetailsService userDetailsService) {
        CasAuthenticationProvider provider = new CasAuthenticationProvider();
        provider.setServiceProperties(sp);
        provider.setTicketValidator(new Cas30ServiceTicketValidator(CAS_SERVER));   // CAS 3.0 协议，可返回属性
        provider.setAuthenticationUserDetailsService(
            new UserDetailsByNameServiceWrapper<>(userDetailsService));             // 用户名 → 本地角色
        provider.setKey("app-a-cas-provider");
        return provider;
    }

    @Bean
    SecurityFilterChain filterChain(HttpSecurity http, ServiceProperties sp,
                                    CasAuthenticationProvider provider) throws Exception {
        CasAuthenticationEntryPoint entryPoint = new CasAuthenticationEntryPoint();
        entryPoint.setLoginUrl(CAS_SERVER + "/login");
        entryPoint.setServiceProperties(sp);

        CasAuthenticationFilter casFilter = new CasAuthenticationFilter();
        casFilter.setAuthenticationManager(new ProviderManager(provider));
        // 手动添加的认证过滤器需显式把认证结果存入 Session
        casFilter.setSecurityContextRepository(new HttpSessionSecurityContextRepository());

        return http
            .authorizeHttpRequests(a -> a.anyRequest().authenticated())
            .exceptionHandling(e -> e.authenticationEntryPoint(entryPoint))   // 未登录 → 跳 CAS 登录页
            .addFilter(casFilter)
            .build();
    }
}
```

`Cas30ServiceTicketValidator` 来自 `org.apereo.cas.client.validation` 包。不使用 Spring Security 的老项目，也可以直接用 Apereo 的 `org.apereo.cas.client:cas-client-support-springboot`（4.x 为 Jakarta 线，版本不受 Boot BOM 管理，必须显式写版本，并在配置类上加 `@EnableCasClient`，否则 `cas.*` 配置不生效）。服务端部署用官方 [cas-overlay-template](https://github.com/apereo/cas-overlay-template)。

---

## 四、SAML2

SAML2 角色与 metadata 信任机制见 [单点登录](/security/4_sso)。

```xml
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-security-saml2</artifactId>
</dependency>
```

SAML2 模块基于 OpenSAML（Spring Security 7 默认使用 `OpenSaml5AuthenticationProvider`），OpenSAML 发布在 Shibboleth 仓库，构建时需要加上：

```xml
<repositories>
    <repository>
        <id>shibboleth-releases</id>
        <url>https://build.shibboleth.net/maven/releases/</url>
        <snapshots><enabled>false</enabled></snapshots>
    </repository>
</repositories>
```

```yaml
# Spring Security 作为 SP 对接企业 IdP，registrationId = okta
spring:
  security:
    saml2:
      relyingparty:
        registration:
          okta:
            assertingparty:
              metadata-uri: https://xxx.okta.com/app/xxx/sso/saml/metadata   # 从 metadata 读取 IdP 证书与端点
```

```java
@Bean
SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
    return http
        .authorizeHttpRequests(a -> a.anyRequest().authenticated())
        .saml2Login(Customizer.withDefaults())
        .saml2Logout(Customizer.withDefaults())    // SAML 单点登出
        .saml2Metadata(Customizer.withDefaults())  // 暴露 SP metadata 供 IdP 导入
        .build();
}
```

在 IdP 侧需要登记：

- **ACS 地址**（断言消费端点）：`{baseUrl}/login/saml2/sso/{registrationId}`
- **SP Entity ID**：默认 `{baseUrl}/saml2/service-provider-metadata/{registrationId}`；开启 `saml2Metadata()` 后 metadata 默认发布在 `/saml2/metadata`，同时响应 `/saml2/metadata/{registrationId}` 和上面的 Entity ID 路径

角色映射：断言中的组属性在 `Saml2AuthenticatedPrincipal#getAttribute(...)` 中，用 `GrantedAuthoritiesMapper` 或自定义 `OpenSaml5AuthenticationProvider` 的 response 转换器映射为 `ROLE_xxx`。

---

## 小结

- LDAP 只是统一账号库，不是 SSO 票据方案；CAS、SAML2、OIDC 才走票据或令牌，OIDC 与自建认证中心见后两篇
- Boot 4 的 OAuth2 starter 改名为 `spring-boot-starter-security-oauth2-*`；SAML2 用 `spring-boot-starter-security-saml2`，OpenSAML 需加 Shibboleth 仓库
- LDAP 需要 `spring-security-ldap` + `spring.ldap.*` 配置，AD 域控用 `ActiveDirectoryLdapAuthenticationProvider`
- CAS 优先用 `spring-security-cas`，手动添加的 `CasAuthenticationFilter` 要显式设置 `SecurityContextRepository`；Apereo starter 需显式版本和 `@EnableCasClient`
- SAML2 在 IdP 侧登记 ACS 地址与 SP Entity ID，断言中的组属性用 `GrantedAuthoritiesMapper` 映射为 `ROLE_xxx`

## 参考资料

- Spring Security LDAP：[https://docs.spring.io/spring-security/reference/servlet/authentication/passwords/ldap.html](https://docs.spring.io/spring-security/reference/servlet/authentication/passwords/ldap.html)
- Spring Security SAML2：[https://docs.spring.io/spring-security/reference/servlet/saml2/index.html](https://docs.spring.io/spring-security/reference/servlet/saml2/index.html)

> 下一篇：[OIDC 与 Keycloak](./12_oidc_keycloak) —— OIDC Client 登录、客户端凭证调下游、资源服务器校验、Keycloak 角色映射与单点登出
