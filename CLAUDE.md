# AI-Assistant（发布仓协同约定）

## 项目简介

AI-Assistant —— 面向企业专业岗位的「AI 同事」应用的**管理后台 + 后端服务 + 配置分发契约层**。FDE（前线部署工程师）在管理后台编排岗位 / 技能 / 连接器（MCP·API）/ 记忆等能力，平台以岗位包（zip）等下发物经对外分发 API 交付客户端运行时。项目概览与启动步骤见 `README.md`。

## 重要约束

- **技术栈只用下列已定栈，不擅自新增技术栈 / 语言 / 运行时**；确需新增，先停下说明原因并征得项目负责人同意（普通库/依赖、Docker 镜像属正常项目依赖，可正常使用）。
- **禁止执行 git push**：本仓库只做本地 Git 版本管理，不配置远程、不推送；代码交换由项目负责人统一对接合并。
- 提交信息格式：`类型(模块): 描述`，类型包括 feat / fix / docs / style / refactor / test / chore。

### 接口契约变更铁律（最高优先级）

客户端对外接口契约——即《`docs/api/客户端接口文档-合并终版.md`》所覆盖的端点、出入参字段、错误体与错误码、鉴权方式、岗位包 zip 结构与各下发物 schema、句柄/ID 规则等——的**任何改动，无论改文档还是改代码实现，动手前必须先提交项目负责人确认**，未经确认一律不得修改。

- 确认通过后按合并终版 §1.6 契约变更流程执行（提案 → 双方交叉审 → 两份文档同步），并同步通知客户端。
- 纯内部实现重构（不改任何对外可见行为与字段）不受本条限制，但改动方须自证契约层零变化。

## 技术栈

- **后端：** JDK 21 + Spring Boot 3 + Maven，PostgreSQL（pgvector）+ Flyway
- **前端：** Vue 3 + Vite + Pinia + Element Plus + Axios
- **容器/编排：** Docker + docker-compose（本地可用 Colima）
- **大模型接入：** 多模型适配层（配置化 + fallback / 熔断能力，见 `docs/architecture/ai-adapter/`）

## 后端编码规范

- 遵循阿里巴巴 Java 开发手册
- 代码分层：Controller → Service → Repository
- 统一异常处理，统一响应格式（ResultVO）
- 日志规范：关键操作必须记录日志，禁止 `System.out.println`
- 所有对外接口必须有参数校验
- 单元测试覆盖率不低于 70%
- 接口遵循 RESTful 规范
- **数据库迁移：** 已应用的 Flyway 迁移（`db/migration/` 下既有版本）一律不改，只新增
- **AI 调用规范：** 模型 ID / 参数 / prompt 模板一律配置化，不硬编码；每个核心 AI 调用必须有 fallback 路径与可观测埋点（vendor / 模型 / 耗时 / 成本 / 输出质量）。fallback 口径：**能力必须内建、路径存在且可配置开启**，非运行时强制常开；单 provider 场景退避重试 + 优雅失败即为正确落地。详见 `docs/architecture/ai-adapter/AI调用韧性-fallback熔断设计.md`

## 前端编码规范

- 使用 Vue 3 Composition API（`<script setup>` 语法）
- 组件化开发，单一职责原则
- 状态管理统一使用 Pinia
- UI 组件库采用 Element Plus
- 统一封装 HTTP 请求（axios 拦截器）
- CSS 采用 Scoped CSS 方案
- 关键交互需有 loading 态和错误态处理
- 文件命名：组件 PascalCase，工具函数 camelCase
- 视觉与交互遵循 `docs/frontend/` 下的设计语言规范（Notion 风格令牌与双主题）

## 安全红线

- 真实密钥只放 `backend/config/application-local.yml`（已 gitignore，从同目录 `.example` 生成），绝不写入代码 / 文档 / 日志 / Git
- 数据库备份（*.sql.gz / pg_backup*.sql 等）、运行落盘数据（backend/data 等）一律不入库（.gitignore 已覆盖，新增同类产物须确认被忽略）

## 可选：角色分工参考

`.claude/agents/` 内附一套按角色（产品 / 架构 / 前后端 / AI 专家 / 测试等）划分的 Claude Code 子 agent 定义，`.claude/commands/pm.md` 为配套的任务分解命令。这是可选的工作方式参考，不构成对协作流程的强制约定。
