/**
 * AI 建模工作区（对应 aimodeling/AiModelingService + controller/AiModelingController）：
 * 上传多系统数据样例 → AI 生成模型草稿（含假设清单）→ 人工修改 → 一键发布为业务对象。
 * 发布复用场景包导入通道（校验兜底、失败整体回滚）。
 *
 * LlmClient → llm.js（complete）；app.ai.* 配置 → config.js（aiConfig）。
 */
import { db, BizError, str, asList, now } from '../db'
import { route } from '../router'
import { sv } from '../shared/repo'
import { llmReady, llmProvider, complete } from '../llm'
import { aiConfig } from '../config'
import { generate as heuristicGenerate } from '../shared/heuristicModeler'
import { importJson } from './scenario'
import promptTemplate from '../assets/prompts/ai-modeling-prompt.md?raw'

const TABLE = 'modelDraft'

// ---------- 草稿 CRUD ----------

export function list() {
  const rows = [...db.all(TABLE)].sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
  const result = []
  for (const d of rows) {
    const row = {}
    row.id = d.id
    row.name = d.name
    row.status = d.status
    row.object_types = d.draft == null ? 0 : asList(d.draft.object_types).length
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

/** 活引用（内部用） */
function getRow(id) {
  return db.mustGet(TABLE, id, '草稿不存在: ' + id)
}

export function get(id) {
  return db.clone(getRow(id))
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
  return db.clone(db.update(TABLE, d.id, p))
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
  const saved = db.update(TABLE, d.id, {
    draft: scenario,
    assumptions: asList(output.assumptions).map((a) => String(a)),
    generationMeta: meta,
    updatedAt: now(),
  })
  return db.clone(saved)
}

// ---------- 发布 ----------

/** 把草稿（注入材料里的记录后）经场景包通道配入系统并启用 */
export async function publish(id) {
  const d = getRow(id)
  if (d.draft == null) {
    throw new BizError('草稿还没有模型内容，先生成或手工编辑')
  }
  validateMaterials(d.materials)

  // 深拷贝草稿并注入 records（材料是数据的唯一来源，草稿只描述结构）
  let scenario
  try {
    scenario = JSON.parse(JSON.stringify(d.draft))
  } catch (e) {
    throw new BizError('草稿序列化失败: ' + e.message)
  }
  const recordIndex = indexRecords(d.materials)
  for (const ss of asList(scenario.source_systems)) {
    const sysCode = str(ss.code)
    for (const coll of asList(ss.collections)) {
      const records = (recordIndex[sysCode] || {})[str(coll.name)]
      if (records == null) {
        throw new BizError('材料里找不到 ' + sysCode + '/' + sv(coll.name) + ' 的数据记录，无法发布')
      }
      coll.records = records
    }
  }

  const result = await importJson(scenario)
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

function indexRecords(materials) {
  const index = {}
  for (const sysObj of asList(materials.systems)) {
    const sys = cast(sysObj)
    const colls = {}
    for (const collObj of asList(sys.collections)) {
      const coll = cast(collObj)
      colls[str(coll.name)] = asList(coll.records)
    }
    index[str(sys.code)] = colls
  }
  return index
}

/** 对应 Java 的 `o instanceof Map ? (Map) o : null` */
function cast(o) {
  return o != null && typeof o === 'object' && !Array.isArray(o) ? o : null
}

/** 对应 Java 字符串拼接里的 null → "null" */

// ---------- 路由（AiModelingController） ----------

route('GET', '/api/ai-modeling/status', () => status())

route('GET', '/api/ai-modeling/drafts', () => list())

route('POST', '/api/ai-modeling/drafts', ({ body }) => {
  const name = body == null ? null : body.name
  return create(name)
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
