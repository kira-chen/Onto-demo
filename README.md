# Onto-demo —— 本体数据层管理 Demo

对标 Palantir Ontology 的**数据层**（元数据 / 身份对齐 / 对象存储 / 运维回路）管理应用 demo，用于研讨和验证本体建设方法论。贯穿示例为制造业「客户催货」场景（CRM / ERP / OMS / WMS 四个内嵌 mock 源系统）。

- 设计文档（表结构 + 后台交互）：`docs/design/数据层管理demo-表设计与后台交互.md`
- 接口清单：`docs/api/后台接口清单.md`
- 技术栈：Spring Boot 3 + JDK 21 + PostgreSQL(Flyway) / Vue 3 + Vite + Pinia + Element Plus

## 启动

### 方式一：纯前端 + 浏览器存数据（默认，推荐体验）

自 2026-09-18 起前端内置一层**浏览器数据层**（`frontend/src/local/`，参照 iWorker-Frontend 的 mock + localStorage 模式）：
全部 `/api` 请求在浏览器内处理，数据镜像到本机 localStorage，**不需要后端与数据库**。后端代码保持冻结、不再随功能变动调整。

```bash
cd frontend && npm install && npm run dev      # http://localhost:5175
```

- 数据只在本机浏览器里（按域名 + 端口隔离）；`?resetLocal=1` 打开一次回出厂态，`?exportLocal=1` 导出当前数据 JSON；
- 大模型调用仍然可用：复制 `frontend/.env.local.example` 为 `.env.local` 填入密钥，Vite dev server 把 `/llm/**` 代理到模型服务并注入密钥，**密钥不进浏览器**；未配置时 AI 建模自动降级为规则引擎；
- 打包：`npm run build` 产出 `frontend/dist/`（约 2 MB，内含两个场景包的全部样例数据），**打包后同样默认走浏览器数据层**，不需要后端；
  - 本机查看打包结果：`npm run preview`（http://localhost:5185，带模型代理）；
  - 交给别人：把 dist 放到任意静态服务器即可。路由是 history 模式，服务器需把未知路径回退到 `index.html`；纯静态托管没有模型代理，AI 建模自动降级为规则引擎，查询体验页不可用；
- 表结构、接口契约与后端完全一致（表名 / 字段名 = JPA 实体 JSON），`docs/api/后台接口清单.md` 仍是唯一口径。

### 方式二：完整后端（Spring Boot + PostgreSQL）

```bash
# 1. 数据库（宿主端口 5434）
docker-compose up -d

# 2. 后端（端口 8890，Flyway 自动建表并注册四个 mock 源）
cd backend && mvn spring-boot:run

# 3. 前端（端口 5175，代理 /api /mock 到 8890）；frontend/.env.local 写 VITE_LOCAL_DATA=0 关闭本地数据层
cd frontend && npm install && npm run dev
```

## 演示动线（2026-10-19 起，菜单按本体分层：① 数据接入 → ② 本体模型 → ③ 本体使用）

以「炼化设备智能运维」场景为主线：

1. **场景包**（① 数据接入）：点「炼化设备智能运维」这一行的「装入」。装入后自动全量同步一次，五个来源系统、十个同步任务随之登记；
2. **数据接入**：看来源系统（可停用一个，演示实时字段降级）、同步任务与增量水位、同步时发现的数据问题（码表外枚举 → 「去翻译这个代码」→ 补码表 → 核销）；
3. **身份合并**：点检 App 里手写的设备名进了待确认队列，在短名单里确认是哪台设备；叫法对照表里的对象可直接点到详情；
4. **业务对象**（② 本体模型）：看对象 / 字段 / 关联 / 归户规则；**AI 建模**可用数据样例自动生成模型；
5. **对象查询**（③ 本体使用）：搜「常底泵A」直达设备 360°：字段来源与新鲜度、实时振动、沿关系到工单 / 缺陷 / 位号；
   - 「可以对它算什么」：一键跑**函数**（健康评分、开单建议……）；
   - 「可以对它做什么」：执行**动作**（变更设备状态；对缺陷「按缺陷生成工单」——参数可直接取开单建议函数给出的草稿，新工单作为真实对象挂到设备下，设备的累计工单数随之 +1，处置有审计）；
6. **函数**：四个内置规则算子可执行、可看源码、可在线改阈值与逻辑后试跑 / 保存 / 恢复内置，也可新建；
7. **动作**：动作声明（参数、前置规则、副作用、参数来源函数）与审计留痕；
8. **AI 问答**：示例问题随场景包；AI 通过检索 / 取数 / 函数回答「先修哪台」「要不要开单」，用户明确要求时才会调用动作；回答里的对象编号可点。

重复演示：「场景包」列表里点该场景这一行的「清空」（只清它自己装进来的内容，别的场景不受影响）；要连本机全部数据一起复位，用「④ 其他 · 本地数据 → 复位到出厂状态」。

端到端自测（Node，不需要浏览器）：`cd frontend && node scripts/selftest/build.mjs && node scripts/selftest/run-all.mjs`；AI 问答真实链路（需 dev server 与 `.env.local` 密钥）：`set -a; source .env.local; set +a; SELFTEST_LLM=1 node scripts/selftest/build.mjs && node scripts/selftest/ai.test.mjs`。

## 功能与数据解耦：场景包

系统引擎不含任何业务场景知识。一个业务场景 = 一份**场景包 JSON**（源系统 + 集合数据 + 本体模型 + 同步任务），见 `docs/design/场景包规范.md`：

- 「客户催货」是内置场景包（`backend/src/main/resources/scenarios/customer-chasing/`）；
- 「炼化设备智能运维」是第二个内置场景包（仅前端本地形态：`frontend/src/local/assets/scenarios/equipment-ops/`，五个源系统、九张表、746 条样例数据，可与客户催货同时装入）。数据由 `node frontend/scripts/gen-equipment-ops-data.mjs` 生成，说明见 `docs/design/设备智能运维-数据样例说明.md`；侧边栏「场景包」列表里点「查看 / 编辑」可直接查看并修改它的源表；
- 侧边栏「① 数据接入 · 场景包」是场景包列表页：每个场景包可「查看 / 编辑」源数据（按系统看表；字段旁标出它被本体哪个属性取用；改动只存本机浏览器，可一键恢复出厂）、可「装入」与「清空」；运行时注入新场景的接口 `POST /api/scenarios/import-json` 保留，页面无入口（demo 阶段场景包由项目方准备）；
- 目标形态：把原始场景数据交给 AI → AI 按规范产出场景包 → 一次 API 调用配入系统，发布校验与建模工作台兜底复核；
- 给 AI 准备材料用 `docs/templates/AI场景材料模板.md`（**受控文档：修改须先经项目负责人确认**）。

## AI 建模（内置 AI 入口）

侧边栏「② 本体模型 · AI 建模」：把多系统数据样例和一段业务描述交给系统，AI 自动生成业务对象模型（含假设清单供人工复核），支持完整人工修改，改好后一键启用到「业务对象」。

- 接入 Claude：复制 `backend/config/application-local.yml.example` 为 `application-local.yml` 填入 API Key（文件已 gitignore，密钥不入库）；
- 未配置 AI 时自动降级为内置规则引擎，只做字段类型等机械推断，可先体验流程；
- 该模块独立成页，后续可针对其他用户角色单独开放。

## 语义层构成

对标 Palantir Ontology 的语义层，本 demo 覆盖：

| 概念 | 落法 |
| --- | --- |
| 对象类型 / 属性 / 关系 | `object_type_def` / `property_def` / `link_def`，草稿→发布两态 |
| 属性三态 | 物化（定时同步）/ 虚拟（读时穿透，带 TTL 与降级）/ 派生（受限表达式）。注：VIRTUAL 是本 demo 扩展，非 Palantir 标准语义 |
| **值类型** | `value_type`：基础类型 + 命名约束（如统一社会信用代码 = STRING + 18 位正则）。**同步写入时强校验**（2026-09-21 起），违规值不落库、转数据质量工单 |
| **共享属性类型** | `shared_property_type`：可跨对象类型复用的属性定义；属性经 `shared_property_type_id` 引用它 |
| **接口** | `interface_type`：一组共享属性；对象类型 `implements` 它以获得多态可检索性（`{interface:X}` 检索） |
| 血缘 | 属性级来源徽章 + agent 视图的 lineage 元数据 |
| 身份 | **归户策略**声明在对象类型的 `identity_config` 上（语义层事实）；ID 映射表与待确认队列是**语义层之下的解析层**（Palantir 在 pipeline 做，本 demo 上提到管理后台） |
| 对象集 | `POST /api/object-sets/resolve`，可过滤 / 沿关系穿越 / 并交差组合 / 按接口多态检索 |
| 访问控制 | 属性级敏感级 × 角色许可级，判定集中在 `AccessPolicy`，所有取数出口共用 |

> **与 Palantir 公开概念模型的对齐边界**：Object Type / Property / Link Type / Shared Property Type / Interface / Value Type / Object Set 的**结构与关联关系**已对齐；但这是参照公开概念模型搭的教学地基，非 1:1 复刻（Palantir 内部 schema 不公开）。各语义件原定位是只立「结构 + 关联 + 发布校验」，2026-09-21/23 两轮已补齐**值类型强校验**与**多态对象集参与并交差**；仅**共享属性复用重构工具**未做（见扩展清单第 13 条）。缺口：Function（动力层）、分支/版本、Scenario（动态层）；Link Type 仅支持 N:1 出边 / 1:N 入边，M:N 未实现，`cardinality` 目前是纯标注。

**归户策略为什么挂在对象类型上**：「Customer 靠税号识别」是关于这个对象类型本身的事实，不是某一条同步
任务的运行参数。挂在任务上会导致同一类型接 N 个源系统时出现 N 份可能互相矛盾的声明。详见
`docs/design/场景包规范.md` §3.5。

## demo 简化说明（与生产形态的差异）

- 物化对象单表 JSONB（`ont_object`），生产应按类型物理分表 + 列索引；
- 访问控制只到属性级，没有行级/对象级策略，也没有按用途授权（purpose-based access control）；无登录会话，角色由 `X-Onto-Role` 头传入；
- Object Set 在内存里求解（demo 数据量小），生产应下推为 SQL / 索引查询；
- 版本语义从简：改结构回 DRAFT 重新发布，不留快照；
- 运行时身份确认无会话载体，用台账页「手工新增别名」代偿；
- mock 源内嵌在后端（`/mock/**`），虚拟属性穿透走真实 HTTP 回环。
