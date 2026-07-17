# 本体数据层管理 Demo —— 表设计与可视化后台交互

> 状态：初稿（待研讨定稿后再开工实现）
> 来源：与 AI-Assistant 项目关于「对标 Palantir Ontology」的研讨，本 demo 只做**数据层**（元数据 + 身份 + 对象存储 + 运维回路），语义层的派生/枚举作为属性配置顺带覆盖，动作层暂不做（表结构留扩展位）。
> 贯穿示例：制造业「客户催货」场景 —— CRM / ERP / OMS / WMS 四个 mock 源系统 + 客户（Customer）/ 销售订单（SalesOrder）/ 订单行（OrderLine）三个对象类型。

---

## 0. Demo 的边界拍板

| 决策点 | 拍板 | 理由 |
|---|---|---|
| 源系统 | 4 个 **mock 源**内嵌在 demo 后端（独立 controller + JSON 种子数据），不接真实系统 | demo 要能真的跑同步/穿透，但不能依赖外部环境 |
| 物化对象存储 | **单表 JSONB**（`ont_object`），不按对象类型动态建物理表 | 新增对象类型零 DDL，建模工作台可以纯配置驱动；代价是没有列级索引，demo 数据量下无所谓。Palantir 生产级是物理分表，文档里注明这是 demo 简化 |
| 本体主键策略 | 支持两种：**借用权威源 ID** / **平台自铸**（`c_xxx` 前缀短 ID），建对象类型时选择 | 把研讨中的两个流派都做出来，可对比体验 |
| 动作层 | 不做，但 `property_def.write_class` 等字段留位 | 控制 demo 范围 |
| 数据库 | PostgreSQL + Flyway，**端口 5434**（本机 5432 被 mediaforge、5433 被 ai_assistant 占用） | 沿用既有栈 |

---

## 1. 表清单（四组共 11 张 + mock 种子）

### A. 元数据组 —— FDE 的「设计图」，后台建模工作台编辑

**A1. `source_system` 源系统注册**

| 列 | 类型 | 说明 |
|---|---|---|
| id | BIGSERIAL PK | |
| code | VARCHAR UK | `crm` / `erp` / `oms` / `wms` |
| name | VARCHAR | 显示名（如「销售易CRM」） |
| base_url | VARCHAR | demo 里指向内嵌 mock controller，如 `/mock/crm` |
| status | VARCHAR | `ACTIVE` / `DISABLED` |
| last_probe_at / probe_ok | TIMESTAMPTZ / BOOL | 连通性探测结果 |

**A2. `object_type_def` 对象类型定义**

| 列 | 类型 | 说明 |
|---|---|---|
| id | BIGSERIAL PK | |
| api_name | VARCHAR UK | `Customer` / `SalesOrder` / `OrderLine` |
| display_name | VARCHAR | 客户 / 销售订单 / 订单行 |
| pk_strategy | VARCHAR | `BORROW`（借用权威源ID）/ `MINT`（自铸，配 `pk_prefix` 如 `c_`） |
| pk_source_system_id | FK→source_system | pk_strategy=BORROW 时：谁是出生地/权威源 |
| pk_source_field | VARCHAR | 借用哪个源字段（如 CRM 的 `crm_id`） |
| description | TEXT | 业务口径说明（给人也给 agent 看） |
| status | VARCHAR | `DRAFT` / `ACTIVE`（发布需通过完整性校验，见 §2.2） |

**A3. `property_def` 属性定义 —— 数据层的核心资产表**

| 列 | 类型 | 说明 |
|---|---|---|
| id | BIGSERIAL PK | |
| object_type_id | FK→object_type_def | |
| api_name / display_name | VARCHAR | `credit_hold` / 信用冻结 |
| data_type | VARCHAR | `STRING/INT/DECIMAL/MONEY/DATE/BOOL/ENUM` |
| mode | VARCHAR | **`MATERIALIZED`（物化）/ `VIRTUAL`（虚拟穿透）/ `DERIVED`（派生计算）** |
| source_system_id | FK→source_system | 物化/虚拟时：来源系统 |
| source_field | VARCHAR | 物化时：源记录里的字段路径 |
| resolver_config | JSONB | 虚拟时：`{call, params, extract, cache_ttl_s, on_error}` |
| derive_formula | TEXT | 派生时：表达式，如 `wms.available - safety_stock`（demo 用受限表达式求值） |
| transform_config | JSONB | 码表映射 `{"30":"拣货中",...,"__unknown__":"ALERT"}`、单位换算、格式归一 |
| freshness_sla_s | INT | 新鲜度承诺（秒）；物化=同步周期，虚拟=缓存 TTL |
| force_refresh_on_action | BOOL | 「读可旧、写前必新」标记（动作层扩展位，demo 只展示） |
| is_required / sort_order | | |

**A4. `link_def` 关系定义**

| 列 | 类型 | 说明 |
|---|---|---|
| id | BIGSERIAL PK | |
| api_name / display_name | VARCHAR | `customer` / 所属客户 |
| from_object_type_id / to_object_type_id | FK | SalesOrder → Customer |
| cardinality | VARCHAR | `N:1` / `1:N` |
| join_rule | JSONB | 怎么连：`{"from_prop":"cust_code","via":"alias","alias_system":"erp"}` —— 声明「订单上的 ERP 客户编码要先过别名表翻译再连」 |

### B. 身份组 —— 人机共建的「户口本」

**B5. `entity_alias` 别名映射（研讨中那张最值钱的表）**

| 列 | 类型 | 说明 |
|---|---|---|
| id | BIGSERIAL PK | |
| object_type_id | FK | |
| ontology_id | VARCHAR | 本体主键值（`AC-3301` 或自铸 `c_a8f3x`） |
| alias_system | VARCHAR | 来源命名空间：`erp` / `oms` / `wechat_note` / `shortname` |
| alias_value | VARCHAR | `100234` / `华东精密-王工` / `华东精密` |
| confidence | NUMERIC(3,2) | 1.0=强证据/人工拍板，0.9=运行时确认 |
| confirmed_by | VARCHAR | `AUTO:tax_no` / `FDE:张伟` / `USER:销售-李莉` |
| created_at | TIMESTAMPTZ | |
| UK(object_type_id, alias_system, alias_value) | | 一个叫法只能指向一个对象 |

**B6. `alias_candidate` 待确认队列**

| 列 | 类型 | 说明 |
|---|---|---|
| id | BIGSERIAL PK | |
| object_type_id | FK | |
| alias_system / alias_value | VARCHAR | 待归户的外部叫法 |
| candidate_ontology_id | VARCHAR | 算法给出的候选归属 |
| score | NUMERIC(3,2) | 相似度分 |
| evidence | JSONB | `{"name_sim":0.83,"tax_no_match":false,"normalized":"苏州光电"}` —— 工作台高亮展示 |
| status | VARCHAR | `PENDING` / `ACCEPTED` / `REJECTED` |
| decided_by / decided_at | | 裁决即写回 entity_alias |

### C. 对象组 —— 机器同步的「缓存本体」

**C7. `ont_object` 物化对象通用存储（demo 简化：单表 JSONB）**

| 列 | 类型 | 说明 |
|---|---|---|
| id | BIGSERIAL PK | |
| object_type_id | FK | |
| ontology_id | VARCHAR | |
| props | JSONB | **只含物化+派生落库属性**；虚拟属性永远不落这里 |
| synced_at | TIMESTAMPTZ | 行级新鲜度戳 |
| UK(object_type_id, ontology_id) | | |

> 虚拟属性零存储：查询时按 `property_def.resolver_config` 现场穿透 mock 源，短缓存进内存/Caffeine，响应里带 `fetched_at`。

### D. 运行组 —— 让结构「持续为真」的回路

**D8. `sync_task` 同步任务**：object_type_id + source_system_id 粒度，`cron_expr`、`last_watermark`、`enabled`。

**D9. `sync_run` 同步运行历史**：task_id、started/finished、status、`stats` JSONB（`fetched/matched/upserted/unmatched_to_candidates/dq_alerts` 五个计数——正好对应研讨里同步任务的五个动作）。

**D10. `dq_alert` 数据质量告警**：property_def_id、ontology_id、raw_value、rule（`UNKNOWN_ENUM/TYPE_ERROR/REQUIRED_MISSING`）、status（`OPEN/RESOLVED`）。「未知码值不静默塞给 LLM，在边界上变工单」的落地。

**D11. `virtual_fetch_log` 穿透日志（可选，观测用）**：property_def_id、ontology_id、latency_ms、cache_hit、fetched_at。对象浏览器的「3 秒前实时」徽章数据来源。

### E. Mock 源系统（不算本体的表）

不建库表，用 JSON 种子文件 + `/mock/{crm|erp|oms|wms}/**` 内嵌接口模拟。种子数据里**预埋三个剧情**：
1. 华东精密：CRM/ERP 税号一致 → 演示强证据自动归户；
2. 「苏州光电仪器」vs「苏州光电子仪器」：名称相似度 0.83 → 演示待确认队列；
3. OMS 里埋一张 `status="35"` 的订单 → 演示未知码值 DQ 告警 → 补码表 → 重放。

### ER 总览

```mermaid
erDiagram
    source_system ||--o{ property_def : "属性来源"
    source_system ||--o{ object_type_def : "主键权威源"
    object_type_def ||--o{ property_def : "拥有属性"
    object_type_def ||--o{ link_def : "from/to"
    object_type_def ||--o{ entity_alias : ""
    object_type_def ||--o{ ont_object : ""
    entity_alias }o--|| ont_object : "ontology_id 归户"
    alias_candidate }o--|| object_type_def : ""
    sync_task ||--o{ sync_run : ""
    property_def ||--o{ dq_alert : ""
```

---

## 2. 可视化后台：五个页面与操作逻辑

导航即数据层的建设顺序：**源系统 → 建模 → 身份对齐 → 对象浏览 → 同步监控**。

### 2.1 源系统管理
- 列表 + 注册表单（code/name/base_url），「测试连通」按钮（探测 mock 端点，回写 probe_ok）。
- 交互范式对齐 AI-Assistant 模型配置模块的「接入/连通性验证」。

### 2.2 本体建模工作台（核心页面）
- **布局**：左侧对象类型树（含 DRAFT/ACTIVE 状态徽章），右侧三个 tab：属性 / 关系 / 主键策略。
- **新建对象类型向导**：display_name → api_name（自动驼峰化）→ 主键策略二选一（BORROW：选权威源+源字段；MINT：填前缀）→ 说明。
- **新建属性的关键交互（demo 的灵魂）**：选 `mode` 后表单动态切换——
  - 物化：选源系统 → 下拉源字段（**从 mock 源实时拉样例记录**供选择和预览）→ 同步周期 → 转换规则；
  - 虚拟：resolver 表单（调用路径/参数模板/extract JSONPath/缓存 TTL/降级策略）→ 「试跑一次」按钮现场穿透并展示原始返回与提取结果；
  - 派生：公式编辑框 + 依赖属性选择，实时用样例数据试算。
- **码表映射编辑器**：左列自动汇总源系统实际出现过的码值（扫 mock 数据），右列填业务枚举；底部「未知值策略」单选：告警 / 放行原值。
- **发布（DRAFT→ACTIVE）完整性校验**：主键策略完整、必填属性都有来源、枚举属性都有码表、link 的 join_rule 可解析；不过则逐条列出。ACTIVE 后源字段映射改动需重新发布（版本语义从简，不做快照）。

### 2.3 身份对齐工作台
- **Tab1 待确认队列**：候选对左右并排卡片（外部叫法及其原始记录 vs 候选本体对象 360° 摘要），`evidence` 高亮（名称相似度、归一化后串、税号是否命中）；「是同一个 / 不是 / 跳过」三键 + 快捷键，支持批量勾选接受高分段。裁决 ACCEPTED → 自动写入 entity_alias（confidence=score，confirmed_by=当前用户）。
- **Tab2 别名台账**：按 ontology_id 聚合，一行一个对象、别名为 chips（悬浮显示 alias_system/confidence/confirmed_by）；支持手工新增别名、失效错误别名。
- 顶部统计条：已归户数 / 待确认数 / 覆盖率——让「这张表越用越厚」可见。

### 2.4 对象浏览器（数据层建设成果的验收页）
- 对象类型切换 → 实例列表（物化属性列 + synced_at）→ 点进 **对象 360° 详情**：
  - 属性卡片：每个值带**来源徽章**——`CRM·物化·08:00同步` / `WMS·实时·3秒前` / `派生·公式`；虚拟属性带「刷新」按钮即时重新穿透；
  - 别名区：该对象所有叫法 chips；
  - 关系区：按 link_def 渲染关联对象（客户→订单列表→订单行），点击跳转——**对象图导航**；
  - 演示降级：停用某 mock 源后，虚拟属性显示「值不可用 + 最后成功值 + 时间戳」。
- 顶部一个**自然语言式检索框**（demo 简化：输入任意叫法 → 走 entity_alias 精确/模糊匹配 → 命中直达、多候选列出、未命中提示进对齐队列）——直观演示「华东精密催货」第一跳。

### 2.5 同步与质量监控
- 任务列表：水位线、上次/下次运行、开关、「立即同步」；
- run 详情：五计数（拉取/归户命中/落库/未归户转候选/DQ 告警）+ 耗时；
- DQ 告警清单：未知码值告警行内给「去补码表」按钮 → 跳建模工作台码表编辑器 → 补完回来「重放」该告警涉及的记录。

### Demo 演示动线（一次讲完数据层五步）

1. 源系统页看四个 mock 源已注册 → 2.2 建 Customer（BORROW CRM）+ SalesOrder + 属性三种 mode 各建几个 → 发布 → 2.5 手动触发同步，看五计数 → 2.3 清待确认队列（苏州光电案例） → 2.5 处理 status=35 告警补码表重放 → 2.4 检索「华东精密」直达对象 360°，看新鲜度徽章、刷新虚拟库存、沿 link 走到订单行。

---

## 3. 工程结构与技术栈

```
Onto-demo/
├── backend/    Spring Boot 3 + JDK21 + Maven；Flyway V1__init.sql（上述 11 张表）；
│               mock 源 controller + resources/mockdata/*.json；同步引擎（Spring Scheduling）；
│               穿透 resolver（RestClient + Caffeine 缓存）
├── frontend/   Vue3 + Vite + Pinia + Element Plus；五个页面各一路由
├── docker-compose.yml   PostgreSQL 16（宿主端口 5434）
└── docs/
```

分层与规范沿用 AI-Assistant 约定（Controller→Service→Repository、ResultVO、Scoped CSS 等）。demo 不接 LLM——数据层本身不含模型调用；「agent 怎么消费」用对象浏览器的检索框和 360° 页示意。

## 4. 待研讨定稿的点

1. **`ont_object` 单表 JSONB** 的简化是否接受（生产形态应是按类型物理分表 + 列索引）；
2. **对象浏览器要不要加一个「agent 视角」只读 API**（`GET /api/ontology/objects/{type}/{id}` 返回带血缘元数据的对象 JSON）——演示「本体是 agent 的取数面」，成本低，建议做；
3. 建模工作台的**版本语义**从简（改了重发布、不留快照）是否可接受；
4. 身份对齐的**运行时确认**（会话内顺嘴确认那条链路）本 demo 无会话载体，用台账页「手工新增别名」代偿，是否够用。
