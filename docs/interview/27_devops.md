---
description: 分支与评审、CI/CD、制品与供应链、发布策略与回滚、DORA 指标
---

# DevOps 面试题解答

> 题目清单见 [DevOps 面试题](/devops/99_interview)，细节见 [DevOps 总览](/devops/0_overview)；构建、依赖、诊断与 API 规范见 [工程效率面试题解答](/interview/28_engineering)。
>
> 版本基线：Git 2.56、GitHub Actions、Kubernetes 1.37、Argo Rollouts 1.10、SemVer 2.0.0、SLSA 1.2。

## 一、Git 工作流与 Code Review

### Q1：主干开发和 Git Flow 有什么区别？怎么选？

**一句话**：主干开发只有 `main` 一个长期分支，功能分支一两天内合回去、在 `main` 上打 tag 发版；Git Flow 多一条 `develop` 和一堆 release / hotfix 分支，只适合要同时维护多个已发布版本的产品。

| 模型 | 长期分支 | 发版方式 | 适合 |
|------|---------|---------|------|
| 主干开发 / GitHub Flow | 只有 `main` | `main` 上打 tag | 持续交付的服务端项目 |
| Git Flow | `main` + `develop` | 从 `release/*` 发版再合回两边 | SDK、私有化部署等多版本产品 |

- 主干开发的前提：`main` 始终可发布，未完成的功能用 Feature Flag（功能开关）藏起来，而不是在分支上囤几周
- 环境差异不靠分支表达，同一个制品从测试环境一路晋级到生产
- 紧急修复也先进 `main`；要给旧版本打补丁时从 tag 拉 `release/1.4.x`，再用 `cherry-pick -x` 把修复摘过去
- Git Flow 的作者 2020 年也写了反思：持续交付的 Web 服务建议改用 GitHub Flow

→ 详见 [Git 工作流](/devops/1_git_workflow#一、分支模型选型)

### Q2：merge、rebase、squash 合并有什么区别？团队怎么约定？

**一句话**：merge 保留分支历史并多出一个合并提交，rebase 把提交挪到最新主干后面、历史是一条直线，squash 把整个 PR 压成一个提交；主干开发一般「`main` 只允许 squash，功能分支用 rebase 跟上主干」。

- squash：一个 PR 对应 `main` 上一个提交，回滚和生成变更日志都方便；分支里的「wip」「改评审意见」不会进主干
- squash 后 PR 标题就是主干上的提交信息，所以 PR 标题必须按 Conventional Commits 写
- 跟上主干用 `git rebase origin/main`，不要反复把 `main` merge 进功能分支
- 变基后强推用 `--force-with-lease --force-if-includes`（远程被别人更新过就拒绝覆盖），只用于自己的分支
- 规则集开启「线性历史 + 只允许 squash」，`main` 上就不会出现合并提交

**常见坑**：撤销一个合并提交要写 `git revert -m 1`，指明保留主干一侧。

→ 详见 [Git 工作流](/devops/1_git_workflow#_4、squash-合并下以-pr-标题为准)、[分支保护规则集](/devops/1_git_workflow#_1、main-的推荐规则集)

### Q3：Conventional Commits 是什么？和版本号有什么关系？

**一句话**：一种提交信息格式 `type(scope)!: subject`，type 写清这次改了什么性质的东西，工具就能据此自动算下一个版本号、生成变更日志。

- `feat` → 次版本号 +1，`fix` → 修订号 +1；任何 type 带 `!` 或 `BREAKING CHANGE` 脚注 → 主版本号 +1
- `refactor`、`docs`、`test`、`build`、`ci`、`chore` 不影响版本号
- release-please、semantic-release 这类工具读提交历史自动发版
- 校验放两层：本地钩子（pre-commit 框架或 `core.hooksPath`）尽早提醒，CI 再校验 PR 标题兜底
- 本地钩子能被 `--no-verify` 跳过，所以 CI 那一层不能省

→ 详见 [Git 工作流](/devops/1_git_workflow#四、commit-规范-conventional-commits)

### Q4：怎么把 Code Review 做好？

**一句话**：Review 的目标是让主干代码只变好不变差、顺便共享知识；做法是「先机器后人工」，PR 要小、响应要快，阻塞意见要明确标出来。

- PR 净改动不超过 400 行，首次响应在 1 个工作日内；大改动按「先重构、后行为」拆开
- 格式、测试、静态分析、安全扫描都交给 CI，CI 没绿不请人看；人只看设计、正确性、边界这些机器判断不了的
- 用规则集强制：CODEOWNERS 指派负责人、新提交使旧批准作废、最后一次推送要别人批准、评论全部解决才能合并
- 评论用 Conventional Comments（`issue`、`suggestion`、`nitpick` 等标签），阻塞合并的必须带 `(blocking)`
- AI 评审只提供线索，批准权留给人；AI 写的代码按同一标准审

**常见坑**：把 Review 指标拿去考核个人，结果大家走过场点 Approve。

→ 详见 [Code Review](/devops/2_code_review#二、流程-先机器-后人工)

## 二、CI/CD 与制品

### Q5：持续集成、持续交付、持续部署有什么区别？一条好的流水线做哪些事？

**一句话**：CI 是每次提交自动构建测试；持续交付是每个通过 CI 的提交都能发布、上生产点一下审批；持续部署连这一下都自动。好的流水线「PR 跑门禁、合并后构建一次、tag 只做晋级」。

| 事件 | 跑什么 |
|------|--------|
| PR 指向 main | 编译、测试、质量门禁、安全扫描，作为合并的必需检查 |
| 合并到 main | 构建镜像（只此一次）、签发来源证明、部署 test |
| 推送 tag `v*` | 找到该提交已有的镜像加版本标签，部署 staging；验收后手动审批晋级生产 |

- 三条原则：一次构建多处晋级、制品不可变（按 SHA / digest 标识）、门禁前移到 PR 上
- 最小权限：顶层只给 `contents: read`，写权限按 Job 单独申请
- `concurrency` 让 PR 只保留最新一次运行、同一环境串行部署；依赖和镜像层用缓存提速

→ 详见 [CI/CD](/devops/4_ci_cd#一、流水线的组成)

### Q6：为什么要按 digest 部署，而不是部署 `latest`？

**一句话**：tag 是可以被改指向的名字，digest（`image@sha256:...`）是内容哈希、永远指向同一份字节；按 digest 部署才能保证测过的和上线的是同一个东西，也能追溯和回滚。

- `latest` 内容会变，无法追溯；而且 Deployment 里镜像字符串没变，`kubectl set image` 根本不会触发滚动更新
- 回滚就是把 digest 改回上一个；即使有人覆盖了某个 tag，线上也不受影响
- 签名和来源证明也都针对 digest，签 tag 没有意义
- 镜像仓库开启 tag 不可变，release 仓库禁止重复部署同一版本
- 发布时不要重新构建：tag 触发重新 `mvn package` 会产出不同的 digest，等于没测过

→ 详见 [制品与版本管理](/devops/5_artifact_version#_2、按-digest-部署)、[CI/CD 常见坑](/devops/4_ci_cd#七、常见坑)

### Q7：语义化版本怎么递增？Maven 的 SNAPSHOT 和 RELEASE 有什么区别？

**一句话**：SemVer 是 `MAJOR.MINOR.PATCH`，不兼容改动升主版本、兼容的新功能升次版本、修 bug 升修订号；SNAPSHOT 是 Maven 的「开发中、内容会变」的版本，生产只能用不可变的 RELEASE。

| 维度 | SNAPSHOT | RELEASE |
|------|----------|---------|
| 部署 | 每次生成带时间戳的唯一版本 | 一个版本只能部署一次 |
| 依赖解析 | 按策略（默认每天）检查远端更新 | 解析一次后不再变 |
| 适用 | 开发期联调 | 上线、被别人依赖的产物 |

- 预发版本排在正式版之前：`alpha < beta < rc < 正式版`；`+` 后的构建元数据比较时忽略
- `0.y.z` 表示初始开发阶段，任何变更都可能不兼容；已发布版本不得修改，修错只能发新版
- CI 里用 enforcer 的 `requireReleaseDeps` 拦住依赖 SNAPSHOT 的发布

→ 详见 [制品与版本管理](/devops/5_artifact_version#二、版本号规范)

### Q8：软件供应链安全怎么做？签名、SBOM、来源证明分别是什么？

**一句话**：要回答三个问题：镜像里有什么（SBOM）、是不是我们流水线构建的（签名）、用哪份源码哪个流程构建的（来源证明）；然后在部署时强制校验。

- SBOM：机器可读的组件清单，漏洞爆发时几分钟就能查出受影响的服务
- 签名：cosign keyless 模式不用管私钥，用 CI 的 OIDC 令牌换短期证书，签名记录进公开透明日志
- 来源证明（Provenance）：记录哪个仓库、哪个提交、哪个 workflow 构建，格式遵循 SLSA，GitHub 用 `actions/attest` 生成
- SLSA 构建等级：L1 有来源证明、L2 由托管平台签名、L3 构建环境隔离、证明无法篡改
- 部署防线：集群准入用 Kyverno `ImageValidatingPolicy` 拒绝未签名的镜像，先 Audit 观察再切 Deny

→ 详见 [制品与版本管理](/devops/5_artifact_version#六、供应链安全-签名、溯源与部署验证)

### Q9：CI 流水线本身有哪些安全风险？怎么防？

**一句话**：流水线手里有制品仓库和集群的写权限，是供应链攻击的首选目标；核心做法是第三方 Action 固定 SHA、部署用 OIDC 短期凭证、不执行陌生人的代码、用户输入不直接拼进 Shell。

- 固定到完整提交 SHA：2026 年 3 月 trivy-action 的版本标签被强推到恶意提交，只有按 SHA 引用的流水线没中招
- OIDC 代替长期密钥：GitHub 签发的令牌只有几分钟有效，去云上换来的临时凭证默认 1 小时，仓库里没有能泄露的 AccessKey
- 不要用 `pull_request_target` 检出 fork 代码：等于拿仓库权限执行陌生人的代码
- 表达式注入：PR 标题这类用户可控内容先放进 `env`，再在 `run` 里引用
- 生产环境配必需审批人，审批前 Job 连 OIDC 令牌都拿不到

→ 详见 [CI/CD](/devops/4_ci_cd#六、流水线自身的安全)

### Q10：多环境怎么划分？环境差异怎么处理？

**一句话**：一般分 dev / test / staging / prod 四层，四个环境跑同一个镜像 digest，差异只来自注入的配置和密钥；晋级的是制品，不是代码。

- dev 做 PR 预览，test 跟随 `main`，staging 与生产同规格，prod 只部署 staging 验证过的 digest
- 晋级落地为改 GitOps 仓库中对应环境的 digest，回滚就是 `git revert`
- Jar 里不写默认激活的 Profile：漏配环境变量时宁可启动失败，也不要带着 dev 配置静默运行
- 密钥不进 Git：K8s Secret 只是 Base64，用 External Secrets、Sealed Secrets 或 Vault；各环境凭证互不相同
- Namespace 不是安全边界：生产用独立集群，非生产按命名空间隔离并配额度和网络策略

→ 详见 [环境管理](/devops/6_env_management#一、标准四环境分层)

### Q11：Jenkins、GitLab CI、GitHub Actions 怎么选？Jenkins 流水线有哪些常见坑？

**一句话**：代码放在哪，就优先用哪家自带的：GitHub 用 Actions，GitLab 用 GitLab CI，流水线配置和代码放在一起，不用自己维护构建服务器；Jenkins 适合存量任务多、或者要跑在完全隔离内网里的团队。不管用哪个，约定都一样：镜像用 commit 标识，打 tag 发布的是 main 上已经构建好的镜像，不重新构建。

- Jenkins 用 Multibranch Pipeline，`branch`、`tag` 条件才生效
- Jenkins 顶层写 `agent none`，生产审批的 `input` 放在分配构建机之前，等审批时不占机器
- 密钥放在单引号 `sh` 里由 Shell 展开，`docker login` 用 `--password-stdin`，避免明文进日志
- GitLab CI 用 `workflow.rules` 只为 MR、默认分支和版本 tag 建流水线；用 `id_tokens` 换云上的临时凭证，生产环境设为受保护环境并手动触发

**常见坑**：Jenkins 生产部署阶段先占了构建机再等审批，审批拖一天，机器就被占一天。

→ 详见 [Jenkins 与 GitLab CI](/devops/4_ci_cd_jenkins_gitlab)、[CI/CD](/devops/4_ci_cd)

## 三、发布策略与度量

### Q12：滚动、蓝绿、金丝雀发布有什么区别？怎么选？

**一句话**：滚动是分批替换实例，蓝绿是两套完整环境一次切全部流量，金丝雀是先放一小部分流量看指标再逐步放大；默认滚动，高风险变更用金丝雀，新旧版本不能共存时用蓝绿。

| 方式 | 回滚速度 | 额外资源 | 适用 |
|------|---------|---------|------|
| 滚动 | 慢（再滚一遍） | 少 | 常规迭代、无状态服务 |
| 蓝绿 | 秒级（切回旧环境） | 双倍 | 重大版本、不能新旧并存 |
| 金丝雀 | 快（权重归零） | 少 | 核心链路、高风险变更 |

- 滚动用 `maxUnavailable: 0` + `maxSurge` 保证可用实例不减少；新旧版本会同时处理请求，接口和表结构要前后兼容
- 蓝绿切换不是瞬时的：长连接还会留在旧环境，旧环境要保留到观察期结束
- 金丝雀按比例分流要靠入口层权重（Gateway API HTTPRoute）；Argo Rollouts 能按步骤放量、用 Prometheus 指标自动分析，不达标自动回滚

→ 详见 [发布策略](/devops/7_release_strategy#一、发布方式全景)、[渐进式交付](/devops/7_release_strategy#五、渐进式交付-argo-rollouts)

### Q13：Feature Flag（功能开关）解决什么问题？有什么成本？

**一句话**：开关把「部署」和「发布」分开：代码先上线但默认关闭，再按用户、租户、比例逐步打开，出问题关开关就止损，比回滚部署快得多。

- 主干开发靠它让半成品安全合入 `main`，不用长期分支
- 典型放量：内部账号 → 1% → 5% → 全量，每一步看和金丝雀相同的 SLO 指标
- 配置中心实现时用 `@ConfigurationProperties` 承载，才能随配置推送刷新；`@Value` 字段拿不到新值
- 开关是技术债：发布开关全量后 1–2 个迭代内删掉，每个开关登记负责人和预计删除时间
- 开关多了用专业平台，OpenFeature 提供与厂商无关的 API；生产开关修改要留审计

→ 详见 [环境管理 · 功能开关](/devops/6_env_management#五、功能开关-feature-flag)、[发布策略](/devops/7_release_strategy#六、功能开关与暗发布)

### Q14：发布出问题怎么回滚？数据库变更怎么保证能回滚？

**一句话**：第一原则是「代码可以随时退，数据不能退」；代码按发布方式各有回滚手段，表结构按「先扩展后收缩」演进，让回滚代码时不需要回滚数据。

- 滚动：`kubectl rollout undo`；蓝绿：selector 指回旧版本；金丝雀：`argo rollouts abort` 权重归零；开关：直接关
- 用了 Argo CD 自动同步时，回滚要在配置仓库 `git revert`，直接改集群会被同步改回去
- 扩展：新增列（可空或有默认值），新代码双写新旧字段
- 迁移：回填历史数据，切换为读新字段；收缩：观察至少一个发布周期后再删旧列
- 改列名、改类型同样拆成「加新列 → 双写 → 切读 → 删旧列」

**常见坑**：发布脚本 `ADD COLUMN`、回滚脚本 `DROP COLUMN`，一回滚就丢掉发布后写入的数据。

→ 详见 [发布策略](/devops/7_release_strategy#八、回滚)

### Q15：DORA 指标有哪些？怎么用？

**一句话**：DORA 是衡量软件交付效能的通用标尺，目前五项：三项看吞吐（快不快），两项看不稳定性（稳不稳），研究结论是两者并不冲突。

| 类别 | 指标 | 含义 |
|------|------|------|
| 吞吐 | 变更前置时间 | 代码提交到上生产的时长 |
| 吞吐 | 部署频率 | 一段时间内生产部署的次数 |
| 吞吐 | 失败部署恢复时间 | 失败部署从发生到恢复的时长 |
| 不稳定性 | 变更失败率 | 部署后需要回滚或热修复的比例 |
| 不稳定性 | 部署返工率 | 由生产事故触发的计划外部署占比 |

- 旧的 MTTR 已改为「失败部署恢复时间」，只算变更引起的故障；返工率是 2024 年新增的
- 2025 年报告不再给 Elite / High / Medium / Low 分档，网上的「Elite 前置时间小于 1 小时」只是旧版参考
- 只看团队自己的趋势，不在团队间排名、更不能考核个人，否则很快被刷数

→ 详见 [DevOps 总览](/devops/0_overview#三、交付效能度量-dora)
