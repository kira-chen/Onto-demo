# Onto-demo —— 本体数据层管理 Demo

对标 Palantir Ontology 的**数据层**（元数据 / 身份对齐 / 对象存储 / 运维回路）管理应用 demo，用于研讨和验证本体建设方法论。贯穿示例为制造业「客户催货」场景（CRM / ERP / OMS / WMS 四个内嵌 mock 源系统）。

- 设计文档（表结构 + 后台交互）：`docs/design/数据层管理demo-表设计与后台交互.md`
- 接口清单：`docs/api/后台接口清单.md`
- 技术栈：Spring Boot 3 + JDK 21 + PostgreSQL(Flyway) / Vue 3 + Vite + Pinia + Element Plus

## 启动

```bash
# 1. 数据库（宿主端口 5434）
docker-compose up -d

# 2. 后端（端口 8890，Flyway 自动建表并注册四个 mock 源）
cd backend && mvn spring-boot:run

# 3. 前端（端口 5175，代理 /api /mock 到 8890）
cd frontend && npm install && npm run dev
```

## 演示动线（数据层五步）

1. **源系统**页：四个 mock 源已注册，「测试连通」；
2. 顶栏「加载示例模型」（或在**本体建模**页手工建 Customer/SalesOrder/OrderLine，体验物化/虚拟/派生三种属性与发布校验）；
3. **同步监控**页：依次触发 Customer×CRM → Customer×ERP → SalesOrder×OMS → OrderLine×OMS，看五计数——华东精密/南通重工靠税号自动归户，「苏州光电子仪器」进待确认队列，OMS 的 status=35 变 DQ 告警；
4. **身份对齐**页：裁决苏州光电候选（证据：名称相似度 0.86、税号为空）；
5. **同步监控**页处理 DQ 告警 → 去建模工作台给 status 码表补 `35=部分发货` → 「重放」关闭告警；
6. **对象浏览**页：检索「华东精密」直达客户 360°——属性来源徽章、沿关系走到订单/订单行、刷新 WMS 实时库存；到源系统页停用 WMS 再刷新，看虚拟属性降级（最后成功值 + 时间戳）；「agent 视角」看带血缘的对象 JSON。

重复演示：顶栏「复位演示数据」一键清空。

## 功能与数据解耦：场景包

系统引擎不含任何业务场景知识。一个业务场景 = 一份**场景包 JSON**（源系统 + 集合数据 + 本体模型 + 同步任务），见 `docs/design/场景包规范.md`：

- 「客户催货」是内置场景包（`backend/src/main/resources/scenarios/customer-chasing/`）；
- 顶栏「场景包」对话框可查看/导入，或粘贴 JSON 运行时注入新场景（`POST /api/scenarios/import-json`），导入持久化在 `backend/data/scenarios/`（不入库）；
- 目标形态：把原始场景数据交给 AI → AI 按规范产出场景包 → 一次 API 调用配入系统，发布校验与建模工作台兜底复核；
- 给 AI 准备材料用 `docs/templates/AI场景材料模板.md`（**受控文档：修改须先经项目负责人确认**）。

## AI 建模（内置 AI 入口）

侧边栏「智能工具 · AI 建模」：把多系统数据样例和一段业务描述交给系统，AI 自动生成业务对象模型（含假设清单供人工复核），支持完整人工修改，改好后一键启用到「业务对象」。

- 接入 Claude：复制 `backend/config/application-local.yml.example` 为 `application-local.yml` 填入 API Key（文件已 gitignore，密钥不入库）；
- 未配置 AI 时自动降级为内置规则引擎，只做字段类型等机械推断，可先体验流程；
- 该模块独立成页，后续可针对其他用户角色单独开放。

## demo 简化说明（与生产形态的差异）

- 物化对象单表 JSONB（`ont_object`），生产应按类型物理分表 + 列索引；
- 版本语义从简：改结构回 DRAFT 重新发布，不留快照；
- 运行时身份确认无会话载体，用台账页「手工新增别名」代偿；
- mock 源内嵌在后端（`/mock/**`），虚拟属性穿透走真实 HTTP 回环。
