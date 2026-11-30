---
description: Security / Sa-Token / Shiro 对比、Shiro 3 接入、并存与迁移、选型建议
---

# 安全框架对比

> 前置阅读：[Spring Security](./9_security)

Spring Security、Sa-Token、Apache Shiro 是常见的三种认证授权框架。本篇对比三者定位与版本状态，讲 Shiro 3 的接入，以及并存、迁移与选型。

---

## 一、三大框架对比

| 对比项 | Spring Security | Sa-Token | Apache Shiro |
|--------|----------------|----------|-------------|
| 定位 | Spring 官方安全框架 | 国产轻量级权限认证框架 | Apache 通用 Java 安全框架 |
| 当前版本（2026-10） | 7.x（随 Boot 4） | 1.46.x | 3.0.x |
| Boot 4 支持 | 原生 | `sa-token-spring-boot4-starter` | Shiro 3 起支持 Boot 3 / 4 |
| 集成模型 | Servlet 过滤器链 + `AuthorizationManager` | 拦截器 / 注解 + 静态工具类 `StpUtil` | `SecurityManager` + `Realm` + 过滤器 |
| 功能完整度 | 完整（表单、OAuth2、SAML2、LDAP、方法安全） | 较完整（会话、踢人、封禁、二级认证、SSO、OAuth2） | 基础（认证、授权、会话、加密） |
| Boot 集成 | 自动配置，开箱即用 | starter + 少量 yml | 有 starter，但过滤器链、Realm 需自行组合 |
| 分布式会话 | 配合 Spring Session 或无状态 JWT | 内置 Redis 持久化插件 | 需自行实现 `SessionDAO` |
| OAuth2 / OIDC 服务端 | 内置 Authorization Server（Security 7 起并入主项目） | `sa-token-oauth2` 插件 | 无 |
| 响应式（WebFlux） | 支持 | 支持（`sa-token-reactor-spring-boot4-starter`） | 不支持 |
| 学习曲线 | 高 | 低 | 中 |
| 社区状态 | 活跃（Spring 生态） | 活跃（国内社区为主） | 维护节奏慢，1.x / 2.x 已 EOL |

一句话：**Spring Security 能力最全、与 Spring 生态绑定最深；Sa-Token 上手最快、API 最直白；Shiro 适合非 Spring 或遗留项目。**

权限模型（RBAC / ABAC）见 [权限模型：RBAC 与 ABAC](/security/5_rbac_abac)；OAuth2 / JWT 见 [OAuth2](/security/2_oauth2) / [JWT 令牌机制](/security/1_jwt)；SSO 原理见 [单点登录](/security/4_sso)。Sa-Token 的依赖配置、注解鉴权、踢人封禁与 SSO 接入代码见 [Sa-Token](./10_sa_token)。

---

## 二、Apache Shiro

### 1、版本现状

- **Shiro 3.0**（2026 年 6 月发布）：JDK 17 起步，只支持 Jakarta EE（不再有 `javax` 版本），支持 Spring 6 / 7 与 Spring Boot 3 / 4；JDK 25+ 上用 Scoped Values 替代 ThreadLocal 绑定 `Subject`
- 默认安全加固：路径匹配默认大小写不敏感、默认过滤器链加入 `NoAccessFilter`、默认放行 CORS 预检请求；`PrincipalCollection` 默认实现改为不可变（升级时注意）
- **Shiro 1.x / 2.x 已 EOL**，新项目或升级 Boot 4 时应直接上 3.x

### 2、接入

```xml
<dependency>
    <groupId>org.apache.shiro</groupId>
    <artifactId>shiro-spring-boot-web-starter</artifactId>
    <version>3.0.1</version>
</dependency>
```

```java
public class UserRealm extends AuthorizingRealm {

    private final UserService userService;

    public UserRealm(UserService userService, CredentialsMatcher matcher) {
        super(matcher);                       // 密码比对交给 CredentialsMatcher，不在 Realm 里手写
        this.userService = userService;
    }

    // 授权：返回角色与权限
    @Override
    protected AuthorizationInfo doGetAuthorizationInfo(PrincipalCollection principals) {
        Long userId = (Long) principals.getPrimaryPrincipal();
        SimpleAuthorizationInfo info = new SimpleAuthorizationInfo();
        info.setRoles(userService.getRoleCodes(userId));
        info.setStringPermissions(userService.getPermissionCodes(userId));
        return info;
    }

    // 认证：只负责按用户名取出凭证
    @Override
    protected AuthenticationInfo doGetAuthenticationInfo(AuthenticationToken token)
            throws AuthenticationException {
        String username = (String) token.getPrincipal();
        User user = userService.findByUsername(username);
        if (user == null) {
            throw new UnknownAccountException();
        }
        return new SimpleAuthenticationInfo(user.getId(), user.getPasswordHash(), getName());
    }
}

@Configuration
public class ShiroConfig {

    @Bean
    public Realm userRealm(UserService userService) {
        return new UserRealm(userService, new PasswordMatcher());   // 校验 DefaultPasswordService 生成的哈希
    }

    // starter 会自动创建 SecurityManager 与 ShiroFilter，只需声明过滤器链
    @Bean
    public ShiroFilterChainDefinition shiroFilterChainDefinition() {
        DefaultShiroFilterChainDefinition chain = new DefaultShiroFilterChainDefinition();
        chain.addPathDefinition("/api/auth/login", "anon");
        chain.addPathDefinition("/api/admin/**", "authc, roles[admin]");
        chain.addPathDefinition("/**", "authc");
        return chain;
    }
}
```

方法级鉴权用 `@RequiresRoles` / `@RequiresPermissions`，由 starter 自动注册的 AOP Advisor 解析。

---

## 三、并存与迁移

### 1、不要叠加两个安全框架

项目已经引入 Spring Security（哪怕只是为了 OAuth2 Client 或 Actuator 鉴权），就不要再叠加 Sa-Token 或 Shiro。两套框架各有一份「当前用户」上下文和一条过滤器链，结果是：

- 认证状态不一致：一边已登录、一边认为匿名
- 过滤器顺序难以控制，CSRF、CORS、Session 策略互相干扰
- 排查问题时需要同时理解两套机制

只是需要 Spring Security 的某个工具（如 `PasswordEncoder`），引入 `spring-security-crypto` 即可，不会带入过滤器链。

### 2、Shiro 迁移到 Spring Security

| Shiro | Spring Security |
|-------|-----------------|
| `Realm#doGetAuthenticationInfo` | `UserDetailsService` + `PasswordEncoder`（或自定义 `AuthenticationProvider`） |
| `Realm#doGetAuthorizationInfo` | `UserDetails#getAuthorities()`，复杂规则用 `AuthorizationManager` |
| `ShiroFilterChainDefinition`（anon / authc / roles） | `SecurityFilterChain` 的 `authorizeHttpRequests` |
| `@RequiresRoles` / `@RequiresPermissions` | `@EnableMethodSecurity` + `@PreAuthorize` |
| `SecurityUtils.getSubject()` | `SecurityContextHolder.getContext().getAuthentication()` |
| `SessionDAO`（分布式会话） | Spring Session（Redis / JDBC） |
| `HashedCredentialsMatcher` | `DelegatingPasswordEncoder`（`{bcrypt}` 等前缀，可兼容旧哈希） |

迁移要点：先用 `DelegatingPasswordEncoder` 兼容旧密码哈希，用户登录成功后再升级为新算法（`UserDetailsPasswordService`）；权限码保持不变，只替换校验入口，按 URL 分批切换。

---

## 四、选型建议

| 场景 | 推荐 |
|------|------|
| Spring Boot 标准企业项目，需要与 Spring 生态（OAuth2、Actuator、Spring Session）深度集成 | Spring Security |
| 微服务 + OAuth2 / OIDC，需要自建授权服务器 | Spring Security + Spring Authorization Server（或 Keycloak） |
| 国内中小项目，追求开发速度，需要踢人、封禁、多端登录等会话管理能力 | Sa-Token（集群部署加 Redis 插件） |
| 非 Spring 的 Java 项目，或存量 Shiro 项目 | Shiro 3.x；存量项目升级 Boot 4 时评估是否迁移到 Spring Security |
| 已使用 Spring Security 的项目 | 继续使用，不叠加其他框架 |

---

## 小结

- Spring Security 7 能力最全，OAuth2 授权服务器已并入主项目；Sa-Token 上手最快；Shiro 3.0 支持 Boot 4，1.x / 2.x 已 EOL
- Sa-Token 的接入、鉴权、踢人封禁与 SSO 单独成篇，见 [Sa-Token](./10_sa_token)
- Shiro 接入只需声明 `Realm` 与 `ShiroFilterChainDefinition`，密码比对交给 `CredentialsMatcher`
- 一个应用只用一个安全框架；Shiro 迁移 Spring Security 按「Realm → UserDetailsService / AuthorizationManager」映射，密码用 `DelegatingPasswordEncoder` 平滑过渡

## 参考资料

- Sa-Token 官方文档：[https://sa-token.com/doc.html](https://sa-token.com/doc.html)
- Apache Shiro：[https://shiro.apache.org/documentation.html](https://shiro.apache.org/documentation.html)
- Apache Shiro 3.0.0 发布说明：[https://shiro.apache.org/blog/2026/06/apache-shiro-300-released.html](https://shiro.apache.org/blog/2026/06/apache-shiro-300-released.html)
- Spring Security：[https://docs.spring.io/spring-security/reference/](https://docs.spring.io/spring-security/reference/)

> 下一篇：[Sa-Token](./10_sa_token) —— 依赖与配置、注解鉴权与 StpInterface、异常处理、踢人封禁与二级认证、WebFlux、SSO 三种模式
