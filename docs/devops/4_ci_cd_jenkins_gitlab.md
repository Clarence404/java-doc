---
description: Jenkins 声明式流水线、审批不占执行器、凭证与覆盖率、GitLab CI 规则与 OIDC
---

# Jenkins 与 GitLab CI

> 前置阅读：[CI/CD](./4_ci_cd)

Jenkins 与 GitLab CI 是 GitHub Actions 之外常见的两种流水线平台。本篇给出 CI/CD 主流水线的等价写法：Jenkins 声明式流水线，以及 GitLab CI 的触发规则、受保护环境与 OIDC 部署。

---

## 一、Jenkins Pipeline

适合私有化部署、需要对接内部系统或已有 Jenkins 平台的团队。下面的 Jenkinsfile 假设运行在 Multibranch Pipeline 中（`branch`、`tag` 条件只在多分支 / 组织类型的任务里生效），并启用了 tag 发现；需要 Pipeline、Credentials Binding、JUnit、Coverage、Kubernetes CLI、SonarQube Scanner 插件。

```groovy
// Jenkinsfile
pipeline {
    // 顶层不占执行器：等待人工审批时不会白白占着 Agent
    agent none

    options {
        timeout(time: 60, unit: 'MINUTES')
        disableConcurrentBuilds()
        buildDiscarder(logRotator(numToKeepStr: '30'))
    }

    environment {
        REGISTRY = 'registry.example.com'
        IMAGE    = 'registry.example.com/acme/order-service'
    }

    stages {
        stage('CI') {
            agent { label 'docker' }
            stages {
                stage('构建与测试') {
                    steps {
                        sh './mvnw -B -ntp verify'
                    }
                    post {
                        always {
                            junit testResults: 'target/surefire-reports/*.xml', allowEmptyResults: true
                            recordCoverage(tools: [[parser: 'JACOCO', pattern: 'target/site/jacoco/jacoco.xml']])
                        }
                    }
                }

                stage('质量门禁') {
                    steps {
                        withSonarQubeEnv('SonarQube') {
                            sh './mvnw -B -ntp org.sonarsource.scanner.maven:sonar-maven-plugin:sonar'
                        }
                        timeout(time: 10, unit: 'MINUTES') {
                            waitForQualityGate abortPipeline: true
                        }
                    }
                }

                stage('构建并推送镜像') {
                    when { branch 'main' }
                    steps {
                        withCredentials([usernamePassword(credentialsId: 'registry-cred',
                                usernameVariable: 'REG_USER', passwordVariable: 'REG_PASS')]) {
                            // 单引号：由 Shell 展开变量，密钥不经过 Groovy 插值
                            sh '''
                                echo "$REG_PASS" | docker login "$REGISTRY" -u "$REG_USER" --password-stdin
                                docker build -t "$IMAGE:sha-$GIT_COMMIT" .
                                docker push "$IMAGE:sha-$GIT_COMMIT"
                            '''
                        }
                    }
                }

                stage('部署 test') {
                    when { branch 'main' }
                    steps {
                        withKubeConfig([credentialsId: 'kubeconfig-test']) {
                            sh '''
                                kubectl -n test set image deployment/order-service app="$IMAGE:sha-$GIT_COMMIT"
                                kubectl -n test rollout status deployment/order-service --timeout=5m
                            '''
                        }
                    }
                }

                stage('部署 staging') {
                    when { tag 'v*' }
                    steps {
                        withKubeConfig([credentialsId: 'kubeconfig-staging']) {
                            sh '''
                                kubectl -n staging set image deployment/order-service app="$IMAGE:sha-$GIT_COMMIT"
                                kubectl -n staging rollout status deployment/order-service --timeout=5m
                            '''
                        }
                    }
                }
            }
        }

        stage('部署生产') {
            when {
                tag 'v*'
                beforeInput true
            }
            input {
                message 'staging 验收通过，确认晋级到生产环境？'
                ok '发布'
                submitter 'release-managers'
            }
            agent { label 'docker' }
            steps {
                withKubeConfig([credentialsId: 'kubeconfig-production']) {
                    sh '''
                        kubectl -n production set image deployment/order-service app="$IMAGE:sha-$GIT_COMMIT"
                        kubectl -n production rollout status deployment/order-service --timeout=5m
                    '''
                }
            }
        }
    }

    post {
        failure {
            mail to: 'order-team@example.com',
                 subject: "构建失败：${env.JOB_NAME} #${env.BUILD_NUMBER}",
                 body: "详情：${env.BUILD_URL}"
        }
    }
}
```

与旧写法相比的几处修正：

- **审批不占执行器**：顶层 `agent none`，生产阶段的 `input` 在分配 Agent 之前执行，等审批的几个小时里不占用构建机；`beforeInput true` 让非 tag 构建在弹出审批前就跳过
- **密钥不插值**：`docker login` 放在单引号 `sh` 中、用 `--password-stdin`，避免密钥出现在命令行和 Jenkins 的不安全插值警告里
- **显式命名空间**：每条 kubectl 都带 `-n`，不依赖 kubeconfig 的当前上下文；各环境使用不同的凭证
- **覆盖率**：旧的 JaCoCo 插件已停止维护，改用 Coverage 插件的 `recordCoverage`
- **制品不可变**：镜像标签用 `sha-<commit>`，镜像仓库开启标签不可变（Harbor、ECR 都支持），tag 构建部署的就是 main 上已构建的那个镜像

---

## 二、GitLab CI 对照

GitLab CI 的概念与 [CI/CD](./4_ci_cd) 中的 GitHub Actions 基本对应：`stages` / `job` 对应 Job，`rules` 对应触发条件，`environment` 加受保护环境对应审批，`id_tokens` 对应 OIDC。

```yaml
# .gitlab-ci.yml
stages: [build, deploy]

workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
    - if: $CI_COMMIT_TAG =~ /^v/

variables:
  MAVEN_OPTS: "-Dmaven.repo.local=$CI_PROJECT_DIR/.m2/repository"

build:
  stage: build
  image: eclipse-temurin:21-jdk
  script:
    - ./mvnw -B -ntp verify
  cache:
    key:
      files: [pom.xml]
    paths: [.m2/repository]
  artifacts:
    when: always
    reports:
      junit: target/surefire-reports/TEST-*.xml
    paths: [target/*.jar]
    expire_in: 1 week

deploy-production:
  stage: deploy
  image: registry.example.com/tools/deployer:1.0   # 内部镜像，含 aws CLI 与 kubectl
  rules:
    - if: $CI_COMMIT_TAG =~ /^v/
      when: manual
  environment: production
  id_tokens:
    AWS_ID_TOKEN:
      aud: sts.amazonaws.com
  script:
    - echo "$AWS_ID_TOKEN" > /tmp/web-identity-token
    - export AWS_WEB_IDENTITY_TOKEN_FILE=/tmp/web-identity-token AWS_ROLE_ARN="$DEPLOY_ROLE_ARN"
    - aws eks update-kubeconfig --name "$EKS_CLUSTER" --region "$AWS_REGION"
    - kubectl -n production set image deployment/order-service app="$CI_REGISTRY_IMAGE:sha-$CI_COMMIT_SHA"
    - kubectl -n production rollout status deployment/order-service --timeout=5m
```

- `workflow.rules` 只为 MR、默认分支和 `v*` tag 创建流水线，不会出现分支流水线与 MR 流水线重复
- `id_tokens` 让 GitLab 签发带指定 `aud` 的 JWT，AWS CLI 读取 `AWS_WEB_IDENTITY_TOKEN_FILE` 与 `AWS_ROLE_ARN` 后自动换取临时凭证；`DEPLOY_ROLE_ARN` 等放在 CI/CD 变量中
- `production` 设为受保护环境并指定可部署人员，`when: manual` 的按钮才只对他们可点；test（默认分支）与 staging（tag）的部署 Job 写法相同，只换 `environment`、命名空间并去掉 `when: manual`，tag 流水线先自动部署 staging，验收后再点生产
- 镜像构建 Job 可用 Docker-in-Docker 或 Buildah，思路与 GitHub Actions 相同，此处从略

---

## 小结

- Jenkinsfile 运行在 Multibranch Pipeline 中，`branch`、`tag` 条件才生效；顶层 `agent none`，生产阶段的 `input` 在分配 Agent 之前执行，等审批不占构建机
- 密钥放在单引号 `sh` 中由 Shell 展开，`docker login` 用 `--password-stdin`；每条 kubectl 显式带 `-n`，各环境使用不同凭证
- 测试与覆盖率报告用 `junit` 与 Coverage 插件的 `recordCoverage`，质量门禁用 `withSonarQubeEnv` + `waitForQualityGate`
- GitLab CI 用 `workflow.rules` 只为 MR、默认分支与 `v*` tag 创建流水线；`id_tokens` 换取云端临时凭证，受保护环境加 `when: manual` 控制生产部署
- 两个平台沿用同一套约定：镜像用 `sha-<commit>` 标识，tag 构建部署的是 main 上已构建的镜像

## 参考资料

- Jenkins 声明式流水线语法：[Pipeline Syntax](https://www.jenkins.io/doc/book/pipeline/syntax/)
- Jenkins Coverage 插件：[Coverage](https://plugins.jenkins.io/coverage/)
- Jenkins Kubernetes CLI 插件：[Kubernetes CLI](https://plugins.jenkins.io/kubernetes-cli/)
- GitLab CI/CD YAML 语法：[CI/CD YAML syntax reference](https://docs.gitlab.com/ci/yaml/)
- GitLab OIDC：[OpenID Connect (OIDC) Authentication Using ID Tokens](https://docs.gitlab.com/ci/secrets/id_token_authentication/)

> 下一篇：[制品与版本管理](./5_artifact_version) —— SemVer 与 SNAPSHOT、Nexus / Harbor、digest 部署、cosign 签名、SLSA 溯源
