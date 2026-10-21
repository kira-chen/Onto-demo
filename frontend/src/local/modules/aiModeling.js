/**
 * AI 建模工作区（对应 aimodeling/AiModelingService + controller/AiModelingController）：
 * 多系统数据样例 → AI 生成模型草稿（含假设清单）→ 人工修改 → 一键发布为业务对象。
 * 发布复用场景包导入通道（校验兜底、失败整体回滚）。
 *
 * 2026-10-20 起是「场景包」里的一个动作：场景包与一套业务对象 1:1，一个场景包只有一个 AI 建模工作区。
 * 材料自动取该包的来源系统、表结构、业务说明与每表前 SAMPLE_LIMIT 条样例（草稿记 fromScenario）；
 * 启用 = 用这个模型替换该场景包的模型（源数据不变；已装入时先清空再按新模型装入），可恢复出厂。
 * 新数据只会在现有业务对象下增加记录，不会再多出一套模型 / 一个新场景包。
 *
 * LlmClient → llm.js（complete）；app.ai.* 配置 → config.js（aiConfig）。
 */
import { db, BizError, str, asList, now } from '../db'
import { route } from '../router'
import { sv } from '../shared/repo'
import { llmReady, llmProvider, complete } from '../llm'
import { aiConfig } from '../config'
import { generate as heuristicGenerate } from '../shared/heuristicModeler'
import { list as listScenarios, replaceModel } from './scenario'
import promptTemplate from '../assets/prompts/ai-modeling-prompt.md?raw'

const TABLE = 'modelDraft'
/** 从场景包带入材料时每张表交给 AI 的样例条数（全量进提示词太大；启用时仍用全量数据） */
export const SAMPLE_LIMIT = 20

// ---------- 草稿 CRUD ----------

/** @param scenarioCode 可选：只列从该场景包建的草稿 */
export function list(scenarioCode) {
  const rows = [...db.all(TABLE)]
    .filter((d) => scenarioCode == null || d.fromScenario === scenarioCode)
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
  const result = []
  for (const d of rows) {
    const row = {}
    row.id = d.id
    row.name = d.name
    row.status = d.status
    row.object_types = d.draft == null ? 0 : asList(d.draft.object_types).length
    row.from_scenario = d.fromScenario ?? null
    row.updated_at = d.updatedAt
    result.push(row)
  }
  return result
}

export function create(name) {
  const d = db.insert(TABLE, {
    name: name == null || String(name).trim() === '' ? '未命名建模' : name,
    status: 'EDITING',
    materials: null,
    draft: null,
    assumptions: null,
    generationMeta: null,
  })
  return db.clone(d)
}

/**
 * 从场景包新建草稿：材料 = 该包的业务说明 + 来源系统 / 表结构 + 每表前 SAMPLE_LIMIT 条（本机改过的取改后的）。
 */
export function createFromScenario(code, name) {
  const def = db.scenarios.get(code)
  if (!def) throw new BizError('场景包不存在: ' + code)
  // 一个场景包只有一个 AI 建模工作区：已有就直接用最近的那个
  const existing = [...db.all(TABLE)]
    .filter((x) => x.fromScenario === code)
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))[0]
  if (existing) return get(existing.id)
  const systems = asList(def.source_systems).map((ss) => ({
    code: str(ss.code),
    name: str(ss.name) ?? str(ss.code),
    collections: asList(ss.collections).map((c) => ({
      name: str(c.name),
      key_field: str(c.key_field),
      records: db.clone(db.scenarios.recordsOf(code, ss.code, c.name).slice(0, SAMPLE_LIMIT)),
    })),
  }))
  const d = db.insert(TABLE, {
    name: name == null || String(name).trim() === '' ? `${str(def.name) ?? code} · AI 建模` : String(name),
    status: 'EDITING',
    fromScenario: code,
    materials: { business_desc: str(def.description) ?? '', systems },
    draft: null,
    assumptions: null,
    generationMeta: null,
  })
  return db.clone(d)
}

/** 来源场景包当前是否已装入（已装入时不能启用 AI 草稿） */
function scenarioImported(code) {
  return listScenarios().find((x) => x.code === code)?.imported === true
}

/** 活引用（内部用） */
function getRow(id) {
  return db.mustGet(TABLE, id, '草稿不存在: ' + id)
}

export function get(id) {
  const d = db.clone(getRow(id))
  if (d.fromScenario != null) {
    const def = db.scenarios.get(d.fromScenario)
    d.fromScenarioName = def ? str(def.name) ?? d.fromScenario : null
    d.fromScenarioImported = def ? scenarioImported(d.fromScenario) : false
    const ov = def ? db.scenarios.modelOverrideOf(d.fromScenario) : null
    d.scenarioModelReplaced = ov != null
    d.scenarioUsesThisDraft = ov != null && Number(ov.draftId) === Number(d.id)
  }
  return d
}

export function update(id, patch) {
  const d = getRow(id)
  const p = {}
  if (patch.name != null) {
    p.name = String(patch.name)
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'materials')) {
    p.materials = cast(patch.materials)
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'draft')) {
    p.draft = cast(patch.draft)
  }
  p.updatedAt = now()
  db.update(TABLE, d.id, p)
  return get(d.id)
}

export function remove(id) {
  db.remove(TABLE, id)
}

// ---------- AI 生成 ----------

/** 用草稿里保存的材料生成模型草稿；LLM 不可用时按配置降级为规则引擎 */
export async function generate(id) {
  const d = getRow(id)
  const materials = d.materials
  validateMaterials(materials)
  const scenarioCode = 'ai-' + d.id

  let output
  let meta
  if (llmReady()) {
    try {
      const r = await complete(buildPrompt(materials))
      output = parseModelJson(r.text)
      meta = { ...r.meta }
      meta.degraded = false
    } catch (e) {
      if (!(e instanceof BizError)) {
        throw e
      }
      if (!aiConfig.fallbackHeuristic) {
        throw e
      }
      console.warn('LLM 生成失败，降级为规则引擎: ' + e.message)
      output = heuristicGenerate(materials, scenarioCode)
      meta = { provider: 'heuristic-fallback', degraded: true, llm_error: e.message }
    }
  } else if (llmProvider() === 'mock' || aiConfig.fallbackHeuristic) {
    output = heuristicGenerate(materials, scenarioCode)
    meta = { provider: 'heuristic', degraded: true, note: 'AI 未配置，使用规则引擎生成初稿' }
  } else {
    throw new BizError('AI 服务未配置。请在 frontend/.env.local 配置 LLM_PROVIDER / LLM_API_KEY（参考 .env.local.example）后重启 npm run dev，或开启规则引擎模式')
  }

  const scenario = cast(output.scenario)
  if (scenario == null || asList(scenario.object_types).length === 0) {
    throw new BizError('生成结果不含业务对象，请检查材料是否完整')
  }
  scenario.code = scenarioCode
  db.update(TABLE, d.id, {
    draft: scenario,
    assumptions: asList(output.assumptions).map((a) => String(a)),
    generationMeta: meta,
    updatedAt: now(),
  })
  // 与 get 同形（带来源场景包名与是否已装入），页面刷新草稿后不丢「能否启用」的判断
  return get(d.id)
}

// ---------- 发布 ----------

/** 把草稿（注入材料里的记录后）经场景包通道配入系统并启用 */
export async function publish(id) {
  const d = getRow(id)
  if (d.draft == null) {
    throw new BizError('草稿还没有模型内容，先生成或手工编辑')
  }
  if (d.fromScenario == null) {
    throw new BizError('AI 建模要从「场景包」进入：启用会用这个模型替换该场景包的业务对象')
  }
  const src = db.scenarios.get(d.fromScenario)
  if (!src) throw new BizError('来源场景包不存在: ' + d.fromScenario)

  // 场景包的源系统与源数据不变：模型里引用到的表必须是场景包里已有的
  const have = new Set(asList(src.source_systems).flatMap((ss) => asList(ss.collections).map((c) => `${str(ss.code)}/${str(c.name)}`)))
  const missing = asList(d.draft.source_systems)
    .flatMap((ss) => asList(ss.collections).map((c) => `${str(ss.code)}/${str(c.name)}`))
    .filter((k) => !have.has(k))
  if (missing.length) {
    throw new BizError(`模型引用了场景包里没有的表：${missing.join('、')}。场景包的源数据不在 AI 建模里改，请从模型里去掉这些表`)
  }

  const result = replaceModel(d.fromScenario, d.draft, { draftId: d.id })
  db.update(TABLE, d.id, { status: 'PUBLISHED', updatedAt: now() })
  return result
}

export function status() {
  const s = {}
  s.provider = llmProvider()
  s.ai_ready = llmReady()
  s.fallback_heuristic = aiConfig.fallbackHeuristic
  return s
}

// ---------- 内部 ----------

function validateMaterials(materials) {
  if (materials == null || asList(materials.systems).length === 0) {
    throw new BizError('材料不完整：至少要有一个业务系统和它的数据样例')
  }
  for (const sysObj of asList(materials.systems)) {
    const sys = cast(sysObj)
    if (str(sys.code) == null) {
      throw new BizError('每个业务系统都要有英文代号（code）')
    }
    for (const collObj of asList(sys.collections)) {
      const coll = cast(collObj)
      if (str(coll.name) == null || str(coll.key_field) == null || asList(coll.records).length === 0) {
        throw new BizError('系统 ' + sv(sys.code) + ' 的数据表要有表名、记录编号字段和至少一条样例数据')
      }
    }
  }
}

function buildPrompt(materials) {
  if (promptTemplate == null) {
    throw new BizError('prompt 模板加载失败: prompts/ai-modeling-prompt.md')
  }
  try {
    return promptTemplate + '\n' + JSON.stringify(materials, null, 2)
  } catch (e) {
    throw new BizError('材料序列化失败: ' + e.message)
  }
}

/** 解析 LLM 输出：容忍 markdown 代码块包裹 */
function parseModelJson(text) {
  let s = text.trim()
  if (s.startsWith('```')) {
    const firstNewline = s.indexOf('\n')
    const lastFence = s.lastIndexOf('```')
    if (firstNewline > 0 && lastFence > firstNewline) {
      s = s.substring(firstNewline + 1, lastFence).trim()
    }
  }
  const brace = s.indexOf('{')
  if (brace > 0) {
    s = s.substring(brace)
  }
  try {
    const parsed = JSON.parse(s)
    if (cast(parsed) == null) {
      throw new Error('not a JSON object')
    }
    return parsed
  } catch {
    console.error('LLM 输出不是合法 JSON：' + (text.length > 500 ? text.substring(0, 500) : text))
    throw new BizError('AI 返回的内容无法解析为模型 JSON，请重试一次')
  }
}

/** 对应 Java 的 `o instanceof Map ? (Map) o : null` */
function cast(o) {
  return o != null && typeof o === 'object' && !Array.isArray(o) ? o : null
}

/** 对应 Java 字符串拼接里的 null → "null" */

// ---------- 路由（AiModelingController） ----------

route('GET', '/api/ai-modeling/status', () => status())

/** ?scenario=code：只列从该场景包建的草稿 */
route('GET', '/api/ai-modeling/drafts', ({ query }) => list(query.scenario == null || query.scenario === '' ? null : String(query.scenario)))

/** {name?, scenario?}：带 scenario 时从该场景包带入材料 */
route('POST', '/api/ai-modeling/drafts', ({ body }) => {
  const name = body == null ? null : body.name
  const scenario = body == null || body.scenario == null || body.scenario === '' ? null : String(body.scenario)
  return scenario ? createFromScenario(scenario, name) : create(name)
})

route('GET', '/api/ai-modeling/drafts/:id', ({ params }) => get(params.id))

/** 保存材料 / 人工修改后的模型草稿 */
route('PUT', '/api/ai-modeling/drafts/:id', ({ params, body }) => update(params.id, body || {}))

route('DELETE', '/api/ai-modeling/drafts/:id', ({ params }) => {
  remove(params.id)
  return null
})

/** 让 AI 根据材料生成模型草稿（含假设清单） */
route('POST', '/api/ai-modeling/drafts/:id/generate', ({ params }) => generate(params.id))

/** 一键发布：草稿+材料数据 → 场景包导入通道 → 业务对象 */
route('POST', '/api/ai-modeling/drafts/:id/publish', ({ params }) => publish(params.id))
