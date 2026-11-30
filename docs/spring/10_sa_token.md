---
description: 依赖与配置、注解鉴权与 StpInterface、异常处理、踢人封禁与二级认证、WebFlux、SSO 三种模式
---

# Sa-Token

> 前置阅读：[安全框架对比](./10_auth_framework)、[单点登录](/security/4_sso)

Sa-Token 是国产轻量级权限认证框架，以静态工具类 `StpUtil` 完成登录与鉴权。本篇讲依赖与配置、注解与编程式鉴权、踢人封禁、WebFlux 接入与 SSO 三种模式，基线为 Spring Boot 4。

---

## 一、Sa-Token 实战

### 1、依赖

Sa-Token 按 Boot 大版本拆分 starter，用 BOM 统一版本，避免各模块版本漂移：

```xml
<dependencyManagement>
    <dependencies>
        <dependency>
            <groupId>cn.dev33</groupId>
            <artifactId>sa-token-bom</artifactId>
            <version>1.46.0</version>
            <type>pom</type>
            <scope>import</scope>
        </dependency>
    </dependencies>
</dependencyManagement>

<dependencies>
    <!-- Boot 4.x；Boot 3.x 用 sa-token-spring-boot3-starter，Boot 2.x 用 sa-token-spring-boot-starter -->
    <dependency>
        <groupId>cn.dev33</groupId>
        <artifactId>sa-token-spring-boot4-starter</artifactId>
    </dependency>
    <!-- 可选：会话数据存 Redis（基于 Spring Data Redis 的 RedisTemplate），集群部署必选 -->
    <dependency>
        <groupId>cn.dev33</groupId>
        <artifactId>sa-token-redis-template</artifactId>
    </dependency>
    <dependency>
        <groupId>org.apache.commons</groupId>
        <artifactId>commons-pool2</artifactId>
    </dependency>
</dependencies>
```

```yaml
sa-token:
  token-name: Authorization   # 前端放在请求头 Authorization 中
  timeout: 86400              # Token 有效期（秒），-1 永不过期
  active-timeout: 1800        # 最低活跃频率（秒），超时未访问则冻结
  is-concurrent: true         # 允许同账号多端同时登录
  is-share: false             # 多次登录不复用 Token，便于按端踢下线
  token-style: uuid
  is-log: false
```

### 2、登录 / 登出

```java
@RestController
@RequestMapping("/api/auth")
@RequiredArgsConstructor
public class AuthController {

    private final UserService userService;
    private final PasswordEncoder passwordEncoder;   // 例如 BCryptPasswordEncoder，需自行声明 Bean

    @PostMapping("/login")
    public SaResult login(@RequestBody @Valid LoginDTO dto) {
        User user = userService.findByUsername(dto.username());
        if (user == null || !passwordEncoder.matches(dto.password(), user.getPasswordHash())) {
            return SaResult.error("用户名或密码错误");   // 不区分「用户不存在」与「密码错误」
        }
        StpUtil.login(user.getId(), "PC");             // 第二个参数为设备类型，可按端踢下线
        return SaResult.data(StpUtil.getTokenInfo());
    }

    @PostMapping("/logout")
    public SaResult logout() {
        StpUtil.logout();
        return SaResult.ok();
    }

    @GetMapping("/me")
    public SaResult me() {
        return SaResult.data(StpUtil.getLoginIdAsLong());
    }
}

public record LoginDTO(@NotBlank String username, @NotBlank String password) {}
```

### 3、注册拦截器：注解鉴权的前提

`@SaCheckLogin` / `@SaCheckRole` 等注解**由 `SaInterceptor` 解析**，不注册拦截器时注解不生效，这是最常见的接入错误。

```java
@Configuration
public class SaTokenConfig implements WebMvcConfigurer {

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        // 1. 注解鉴权；2. 路由级兜底：除登录接口外全部要求登录
        registry.addInterceptor(new SaInterceptor(handler ->
                    SaRouter.match("/**")
                            .notMatch("/api/auth/login", "/actuator/health")
                            .check(r -> StpUtil.checkLogin())))
                .addPathPatterns("/**");
    }
}
```

### 4、权限 / 角色校验

```java
@RestController
@RequestMapping("/api/users")
@RequiredArgsConstructor
public class UserController {

    private final UserService userService;

    @SaCheckRole("admin")
    @DeleteMapping("/{id}")
    public SaResult delete(@PathVariable Long id) {
        userService.delete(id);
        return SaResult.ok();
    }

    @SaCheckPermission("user:edit")
    @PutMapping("/{id}")
    public SaResult update(@PathVariable Long id, @RequestBody UserUpdateDTO dto) {
        userService.update(id, dto);
        return SaResult.ok();
    }
}

// 编程式鉴权：适合按数据动态判断的场景
@Service
@RequiredArgsConstructor
public class OrderService {

    private final OrderRepository orderRepo;

    public void deleteOrder(Long orderId) {
        StpUtil.checkPermission("order:delete");   // 无权限抛 NotPermissionException
        orderRepo.deleteById(orderId);
    }
}
```

### 5、实现权限数据接口

框架在鉴权时回调 `StpInterface` 取权限码与角色码。该方法**每次鉴权都会调用**，应读缓存而不是直接查库：

```java
@Component
@RequiredArgsConstructor
public class StpInterfaceImpl implements StpInterface {

    private final PermissionCacheService permissionCache;   // 内部可用 Caffeine / Redis 缓存

    @Override
    public List<String> getPermissionList(Object loginId, String loginType) {
        return permissionCache.permissionCodes(Long.parseLong(loginId.toString()));
        // 如 ["user:list", "user:edit", "order:delete"]，支持通配符 "user:*"
    }

    @Override
    public List<String> getRoleList(Object loginId, String loginType) {
        return permissionCache.roleCodes(Long.parseLong(loginId.toString()));
    }
}
```

权限缓存的失效与刷新策略见 [权限系统架构设计](/architecture/6_access_control)。

### 6、统一异常处理

鉴权失败抛出的是 Sa-Token 自己的异常，需要映射成合适的 HTTP 状态码：

```java
@RestControllerAdvice
public class SaTokenExceptionHandler {

    @ExceptionHandler(NotLoginException.class)
    public ResponseEntity<SaResult> notLogin(NotLoginException e) {
        // e.getType() 区分：未提供 Token / Token 无效 / 已过期 / 被顶下线 / 被踢下线
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(SaResult.error(e.getMessage()));
    }

    @ExceptionHandler({NotPermissionException.class, NotRoleException.class})
    public ResponseEntity<SaResult> forbidden(SaTokenException e) {
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(SaResult.error("无访问权限"));
    }
}
```

### 7、踢人、封禁与二级认证

```java
StpUtil.kickout(userId);                 // 踢下线：该账号所有 Token 失效，再访问抛 NotLoginException
StpUtil.kickout(userId, "PC");           // 只踢 PC 端
StpUtil.logout(userId);                  // 强制注销（与踢人的区别：提示语不同）

StpUtil.disable(userId, 86400);          // 封禁 1 天：登录时需先 StpUtil.checkDisable(userId)
StpUtil.isDisable(userId);
StpUtil.untieDisable(userId);            // 解封

StpUtil.openSafe(120);                   // 二级认证：敏感操作前再次验证密码，有效 120 秒
StpUtil.checkSafe();                     // 未处于二级认证状态则抛 NotSafeException
```

> 封禁不会自动踢下线：封禁后通常紧跟一次 `kickout`，否则已登录的会话仍然有效。

### 8、WebFlux 项目

响应式项目换用 reactor starter，并用全局过滤器 `SaReactorFilter` 代替拦截器：

```xml
<dependency>
    <groupId>cn.dev33</groupId>
    <artifactId>sa-token-reactor-spring-boot4-starter</artifactId>
</dependency>
```

```java
@Configuration
public class SaTokenReactorConfig {

    @Bean
    public SaReactorFilter saReactorFilter() {
        return new SaReactorFilter()
            .addInclude("/**")
            .addExclude("/api/auth/login")
            .setAuth(obj -> SaRouter.match("/**", r -> StpUtil.checkLogin()))
            .setError(e -> SaResult.error(e.getMessage()));
    }
}
```

Spring Cloud Gateway 统一鉴权也采用这种方式，网关与服务的鉴权分工见 [权限系统架构设计](/architecture/6_access_control)。

### 9、SSO 与 OAuth2 插件

- **SSO**：`sa-token-sso` 提供同域、跨域共享 Redis、跨域独立 Redis 三种模式，接入代码见[下一节](#二、sa-token-sso-接入)
- **OAuth2**：`sa-token-oauth2` 可搭建简单的 OAuth2 授权服务；需要标准 OIDC、与第三方 IdP 互通时，优先用 [Spring Authorization Server](./13_authorization_server) 或 Keycloak（见 [OIDC 与 Keycloak](./12_oidc_keycloak)）

---

## 二、Sa-Token SSO 接入

Sa-Token 本身的依赖与配置见[上一节](#一、sa-token-实战)，SSO 原理见 [单点登录](/security/4_sso)。`sa-token-sso` 提供三种模式：

| 模式 | 场景 | ticket 校验方式 |
|------|------|----------------|
| 模式一 | 同一顶级域名（共享 Cookie） | 不需要 ticket，共享 Redis 会话 |
| 模式二 | 跨域，各系统可连同一个 Redis | Client 直接读 Redis 校验 ticket |
| 模式三 | 跨域，且 Client 不能连认证中心的 Redis | Client 通过 HTTP 调认证中心校验 ticket（`is-http: true`） |

### 1、依赖

```xml
<!-- 版本由 sa-token-bom 统一管理，见第一节「依赖」 -->
<dependency>
    <groupId>cn.dev33</groupId>
    <artifactId>sa-token-spring-boot4-starter</artifactId>
</dependency>
<dependency>
    <groupId>cn.dev33</groupId>
    <artifactId>sa-token-sso</artifactId>
</dependency>
<dependency>
    <groupId>cn.dev33</groupId>
    <artifactId>sa-token-redis-template</artifactId>
</dependency>
<dependency>
    <groupId>org.apache.commons</groupId>
    <artifactId>commons-pool2</artifactId>
</dependency>
```

### 2、认证中心（SSO Server）

认证中心 `application.yml`：

```yaml
sa-token:
  sso-server:
    ticket-timeout: 300                  # ticket 有效期（秒）
    clients:
      order-web:                         # 逐个登记接入的子系统
        client: order-web
        allow-url: https://order.example.com/sso/login   # 回调白名单，生产环境禁止写 *
        secret-key: ${SSO_ORDER_WEB_SECRET}               # 参数签名密钥，与子系统一致
```

```java
@RestController
@RequiredArgsConstructor
public class SsoServerController {

    private final UserService userService;
    private final PasswordEncoder passwordEncoder;

    // 统一处理 /sso/auth（授权）、/sso/doLogin（登录）、/sso/signout（单点注销）等端点
    @RequestMapping("/sso/*")
    public Object ssoRequest() {
        return SaSsoServerProcessor.instance.dister();
    }

    @Autowired
    private void configSso(SaSsoServerTemplate ssoServerTemplate) {
        // 未登录时返回登录页（前后端分离时返回 JSON，由前端跳转）
        ssoServerTemplate.strategy.notLoginView = () -> new ModelAndView("sso-login");
        // 账号密码校验
        ssoServerTemplate.strategy.doLoginHandle = (name, pwd) -> {
            User user = userService.findByUsername(name);
            if (user == null || !passwordEncoder.matches(pwd, user.getPasswordHash())) {
                return SaResult.error("用户名或密码错误");
            }
            StpUtil.login(user.getId());
            return SaResult.ok().setData(StpUtil.getTokenValue());
        };
    }
}
```

### 3、业务子系统（SSO Client）

子系统 `application.yml`：

```yaml
sa-token:
  sso-client:
    client: order-web
    server-url: https://sso.example.com   # 认证中心地址
    secret-key: ${SSO_ORDER_WEB_SECRET}
    # is-http: true                       # 模式三：不连认证中心的 Redis，改为 HTTP 校验 ticket
```

```java
@RestController
public class SsoClientController {

    // 统一处理 /sso/login（跳转认证中心 / ticket 换登录态）、/sso/logout（单点注销）、/sso/pushC（接收推送）
    @RequestMapping("/sso/*")
    public Object ssoRequest() {
        return SaSsoClientProcessor.instance.dister();
    }
}
```

两个 yml 分别属于两个独立应用，不能合并到同一个文件中（同一 YAML 文件里出现两次顶层 `sa-token:` 键是非法的）。

---

## 小结

- Sa-Token 按 Boot 大版本选 starter（Boot 4 用 `sa-token-spring-boot4-starter`），用 `sa-token-bom` 统一版本；集群部署必须接 Redis
- 注解鉴权依赖 `SaInterceptor`，不注册拦截器注解不生效；`StpInterface` 每次鉴权都会回调，要读缓存
- 鉴权异常统一映射：`NotLoginException` → 401，`NotPermissionException` / `NotRoleException` → 403
- 封禁不等于踢下线，封禁后要 `kickout`；WebFlux 用 reactor starter + `SaReactorFilter`
- SSO 按「同域 / 跨域同 Redis / 跨域 HTTP 校验」选模式，`allow-url` 必须是白名单
- 需要标准 OIDC、与第三方 IdP 互通时，优先用 Spring Authorization Server 或 Keycloak，而不是 `sa-token-oauth2`

## 参考资料

- Sa-Token 官方文档（含 SSO）：[https://sa-token.com/doc.html](https://sa-token.com/doc.html)

> 下一篇：[SSO 协议接入：LDAP、CAS 与 SAML2](./11_sso_protocols) —— 接入方式速览、LDAP 统一账号认证、CAS Client 接入、SAML2 SP 与 metadata
