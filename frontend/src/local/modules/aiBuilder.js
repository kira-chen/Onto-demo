/**
 * 场景函数 · AI 新建（2026-10-21，「AI 贯穿 + 小白上手」试点）—— 仅本地数据层。
 *
 * 使用者不用先分清「函数 / 动作 / 规则」，只用一句话说想要什么：
 *   一句话 → AI 拆成 计算判断（函数）/ 数据操作（动作）/ 自动提醒（规则）的声明草稿
 *          → 沙箱里先试一遍（函数拿真实对象试跑、动作试执行、规则看当前命中谁，跑完整体还原）
 *          → 有错时把错误交回 AI 自动修正一轮 → 使用者确认后一起登记（失败整体回滚）。
 *
 * AI 调用规范：prompt 模板在 assets/prompts/scene-function-builder-prompt.md（不写死在代码里），模型取 aiConfig；
 * 兜底路径：模型未配置或调用失败时按关键词判断类别、生成可修改的骨架（aiConfig.fallbackHeuristic 控制，默认开）；
 * 埋点：provider / model / 耗时 / token / 是否降级 / 是否修正 / 草稿校验通过率，随结果返回并打日志。
 */
import { BizError, db } from '../db'
import { route } from '../router'
import { aiConfig } from '../config'
import { complete, llmProvider, llmReady } from '../llm'
import { inScope } from '../shared/scope'
import { aggregates } from '../shared/derive'
import { withSandbox } from '../shared/sandbox'
import { asList, isBlank, isMap, objectsOfType, propsOfType } from '../shared/repo'
import { create as createFunction, execute as executeFunction, list as listFunctions } from './functionLayer'
import { apply as applyAction, createAction, list as listActions } from './action'
import { createRule, listRules, previewRule } from './automation'
import promptTemplate from '../assets/prompts/scene-function-builder-prompt.md?raw'

export const KINDS = {
  FUNCTION: { order: 0, text: '计算判断', tech: '函数' },
  ACTION: { order: 1, text: '数据操作', tech: '动作' },
  AUTOMATION: { order: 2, text: '自动提醒', tech: '规则' },
}
const MAX_REQUEST = 500
const TRIAL_BY = 'AI试跑'

/* ---------------- 交给 AI 的本体上下文 ---------------- */

const MODE_TEXT = { MATERIALIZED: '同步', VIRTUAL: '实时（用 ctx.virtual 取）', DERIVED: '自动计算', FUNCTION: '函数算出（读 props 取不到）' }

/** 当前场景的本体摘要：对象类型（字段 / 码表 / 关系 / 一条样例）+ 现有函数、动作、规则 */
export function ontologyContext(scope) {
  const types = db.all('objectTypeDef').filter((t) => inScope.typeId(scope, t.id))
  const nameOf = (id) => db.get('objectTypeDef', id)?.apiName
  return {
    object_types: types.map((t) => {
      const sample = objectsOfType(t.id)[0]
      return {
        api_name: t.apiName,
        display_name: t.displayName,
        display_prop: t.displayProp ?? null,
        properties: propsOfType(t.id).map((p) => {
          const agg = p.mode === 'DERIVED' && aggregates(p.deriveFormula).length > 0
          const out = { api_name: p.apiName, display_name: p.displayName, data_type: p.dataType, mode: agg ? '沿关系聚合（读 props 取不到）' : MODE_TEXT[p.mode] ?? p.mode }
          const codes = p.transformConfig?.code_map
          if (isMap(codes)) out.codes = codes
          return out
        }),
        links: [
          ...db.find('linkDef', (l) => l.fromObjectTypeId === t.id).map((l) => ({ write: l.apiName, to: nameOf(l.toObjectTypeId), display_name: l.displayName, cardinality: l.cardinality })),
          ...db.find('linkDef', (l) => l.toObjectTypeId === t.id && l.fromObjectTypeId !== t.id).map((l) => ({ write: `${nameOf(l.fromObjectTypeId)}.${l.apiName}`, from: nameOf(l.fromObjectTypeId), display_name: l.displayName, note: '入边：对方指向本类型' })),
        ],
        sample: sample ? { ontologyId: sample.ontologyId, props: sample.props } : null,
      }
    }),
    functions: listFunctions(null, scope).map((f) => ({ api_name: f.api_name, display_name: f.display_name, description: f.description, object_type: f.object_type, inputs: f.inputs.map((i) => ({ name: i.name, type: i.type, object_type: i.object_type ?? undefined, required: i.required })) })),
    actions: listActions(null, scope).map((a) => ({ api_name: a.api_name, display_name: a.display_name, object_type: a.object_type, params: (a.params || []).map((p) => ({ name: p.name, label: p.label, options: p.options })), effect: a.effect?.type })),
    automations: listRules(scope).map((r) => ({ api_name: r.api_name, display_name: r.display_name })),
  }
}

/* ---------------- 规划 ---------------- */

/**
 * 一句话 → 草稿清单（已在沙箱里试过）。
 * @returns {{ request, understanding, items:[{kind, kind_text, summary, why, decl, check}], notes, meta }}
 */
export async function plan(request, scope) {
  const text = isBlank(request) ? '' : String(request).trim()
  if (!text) throw new BizError('先用一句话说说想让系统做什么')
  if (text.length > MAX_REQUEST) throw new BizError(`描述最多 ${MAX_REQUEST} 个字`)
  const context = ontologyContext(scope)
  if (!context.object_types.length) throw new BizError('当前场景还没有业务对象，先装入场景包')

  const calls = []
  let out
  let degraded = false
  let fallbackReason = null
  if (llmReady()) {
    try {
      const r = await complete(buildPrompt(text, context))
      calls.push(r.meta)
      out = parseJson(r.text)
    } catch (e) {
      if (!(e instanceof BizError) || !aiConfig.fallbackHeuristic) throw e
      console.warn('[AI 新建] 模型调用失败，降级为规则引擎: ' + e.message)
      fallbackReason = e.message
    }
  } else if (!aiConfig.fallbackHeuristic) {
    throw new BizError('AI 服务未配置。请在 frontend/.env.local 配置 LLM_PROVIDER / LLM_API_KEY 后重启 npm run dev')
  }
  if (!out) {
    out = heuristicPlan(text, context)
    degraded = true
  }

  let items = sanitize(out.items)
  let checks = await trial(items, scope)
  let repaired = false
  // 有草稿没通过且走的是模型：把错误交回模型修正一轮，修正后错误更少才采用
  if (!degraded && checks.some((c) => !c.ok)) {
    try {
      const r = await complete(buildRepairPrompt(text, context, items, checks))
      calls.push(r.meta)
      const fixed = parseJson(r.text)
      const items2 = sanitize(fixed.items)
      const checks2 = await trial(items2, scope)
      if (items2.length && checks2.filter((c) => !c.ok).length < checks.filter((c) => !c.ok).length) {
        items = items2
        checks = checks2
        out = { ...out, understanding: fixed.understanding ?? out.understanding, notes: fixed.notes ?? out.notes }
        repaired = true
      }
    } catch (e) {
      console.warn('[AI 新建] 自动修正失败，保留第一版: ' + (e?.message || e))
    }
  }

  const passed = checks.filter((c) => c.ok).length
  const meta = {
    provider: degraded ? (fallbackReason ? 'heuristic-fallback' : 'heuristic') : llmProvider(),
    model: degraded ? null : calls[0]?.model ?? aiConfig.model,
    degraded,
    fallback_reason: fallbackReason,
    repaired,
    llm_calls: calls.length,
    latency_ms: calls.reduce((n, c) => n + (c.latency_ms || 0), 0),
    input_tokens: calls.reduce((n, c) => n + (c.input_tokens || 0), 0),
    output_tokens: calls.reduce((n, c) => n + (c.output_tokens || 0), 0),
    passed,
    total: items.length,
  }
  console.info(
    `[AI 新建] vendor=${meta.provider} model=${meta.model ?? '-'} calls=${meta.llm_calls} latency=${meta.latency_ms}ms in=${meta.input_tokens} out=${meta.output_tokens} 草稿通过 ${passed}/${items.length}` +
      (repaired ? '（已自动修正）' : '') +
      (degraded ? '（规则引擎）' : '')
  )
  return {
    request: text,
    understanding: isBlank(out.understanding) ? null : String(out.understanding),
    items: items.map((it, i) => ({ ...it, check: checks[i] })),
    notes: [
      ...(degraded ? ['AI 暂不可用，按关键词生成了一个骨架：类别和对象是猜的，逻辑需要在「进阶」里补全。'] : []),
      ...asList(out.notes).map(String),
    ],
    meta,
  }
}

function buildPrompt(request, context) {
  if (!promptTemplate) throw new BizError('prompt 模板加载失败: prompts/scene-function-builder-prompt.md')
  return promptTemplate.replace('{{CONTEXT}}', JSON.stringify(context, null, 1)).replace('{{REQUEST}}', request)
}

function buildRepairPrompt(request, context, items, checks) {
  const problems = items
    .map((it, i) => (checks[i].ok ? null : { index: i, kind: it.kind, api_name: it.decl?.api_name, stage: checks[i].stage, error: checks[i].error }))
    .filter(Boolean)
  return (
    buildPrompt(request, context) +
    '\n\n## 上一版草稿试跑没通过，请修正后重新输出完整 JSON（结构同上，所有项都要给出）\n\n上一版：\n```json\n' +
    JSON.stringify({ items }, null, 1) +
    '\n```\n\n问题：\n```json\n' +
    JSON.stringify(problems, null, 1) +
    '\n```'
  )
}

/** 解析模型输出：容忍 markdown 代码块包裹与前后多余文字 */
function parseJson(text) {
  let s = String(text || '').trim()
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(s)
  if (fence) s = fence[1].trim()
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a >= 0 && b > a) s = s.slice(a, b + 1)
  try {
    const v = JSON.parse(s)
    if (!isMap(v)) throw new Error('不是对象')
    return v
  } catch {
    console.error('[AI 新建] 模型输出不是合法 JSON：' + String(text).slice(0, 500))
    throw new BizError('AI 返回的内容无法解析，请再试一次')
  }
}

/**
 * 动作的作用对象在执行时选定，模型常把它也写成参数（如 xxx_id: OBJECT_ID）：
 * 没被前置规则和副作用引用的对象型参数直接去掉，免得卡在「参数类型不支持」上。
 */
function stripTargetParams(decl) {
  const used = JSON.stringify([decl.rules ?? null, decl.effect ?? null, decl.params_from ?? null])
  decl.params = asList(decl.params).filter((p) => {
    const objectLike = ['OBJECT_ID', 'OBJECT_SET'].includes(String(p?.data_type ?? p?.type ?? ''))
    return !(objectLike && !used.includes(`"${p.name}"`) && !used.includes(`param:${p.name}`))
  })
  return decl
}

/** 模型偶尔照抄提示词里的「大白话：」等标签，去掉 */
const plain = (s) => String(s).replace(/^\s*(大白话|说明|原因)\s*[:：]\s*/, '')

/** 只留认得的类别，按「函数 → 动作 → 规则」排（登记顺序也是这个，后者可以引用前者） */
function sanitize(items) {
  return asList(items)
    .filter((it) => isMap(it) && KINDS[it.kind] && isMap(it.decl))
    .map((it) => ({
      kind: it.kind,
      kind_text: KINDS[it.kind].text,
      kind_tech: KINDS[it.kind].tech,
      summary: isBlank(it.summary) ? String(it.decl.display_name ?? '') : plain(it.summary),
      why: isBlank(it.why) ? null : plain(it.why),
      decl: it.kind === 'ACTION' ? stripTargetParams(db.clone(it.decl)) : db.clone(it.decl),
    }))
    .sort((a, b) => KINDS[a.kind].order - KINDS[b.kind].order)
}

/* ---------------- 沙箱试跑 ---------------- */

/** 逐项登记 + 试跑，返回每项的 { ok, stage?, error?, trial? }；结束后整体还原 */
export async function trial(items, scope) {
  if (!items.length) return []
  return withSandbox(async () => {
    const checks = items.map(() => ({ ok: true }))
    items.forEach((it, i) => {
      try {
        register(it, scope)
      } catch (e) {
        checks[i] = { ok: false, stage: '校验', error: e?.message || String(e) }
      }
    })
    for (let i = 0; i < items.length; i++) {
      if (!checks[i].ok) continue
      try {
        checks[i].trial = await tryOne(items[i])
      } catch (e) {
        checks[i] = { ok: false, stage: '试跑', error: e?.message || String(e) }
      }
    }
    return checks
  })
}

function register(it, scope) {
  if (it.kind === 'FUNCTION') return createFunction(it.decl)
  if (it.kind === 'ACTION') return createAction(it.decl)
  return createRule(it.decl, scope?.code ?? null)
}

function typeOf(apiName) {
  return isBlank(apiName) ? null : db.findOne('objectTypeDef', (t) => t.apiName === String(apiName))
}

async function tryOne(it) {
  const d = it.decl
  if (it.kind === 'FUNCTION') {
    const input = {}
    for (const inp of asList(d.inputs)) {
      if (inp.type === 'OBJECT_ID') {
        const o = objectsOfType(typeOf(inp.object_type)?.id)[0]
        if (!o) return { skipped: true, note: `没有${inp.label || inp.name}可以拿来试跑` }
        input[inp.name] = o.ontologyId
      } else if (inp.required && inp.default == null) {
        if (inp.type === 'OBJECT_SET') input[inp.name] = { type: inp.object_type }
        else return { skipped: true, note: `「${inp.label || inp.name}」要填了才能试跑` }
      }
    }
    const r = await executeFunction(d.api_name, input, null, TRIAL_BY)
    return { input, summary: r.output.summary, headline: r.output.headline ?? null, tones: r.output.tones ?? null }
  }
  if (it.kind === 'ACTION') {
    const type = typeOf(d.object_type)
    const target = objectsOfType(type.id)[0]
    if (!target) return { skipped: true, note: `还没有${type.displayName}可以拿来试执行` }
    const params = {}
    for (const p of asList(d.params)) {
      if (p.options?.length) params[p.name] = String(p.options[0].value)
      else if (p.data_type === 'INT' || p.data_type === 'DECIMAL') params[p.name] = 1
      else if (p.data_type === 'DATE') params[p.name] = new Date().toISOString().slice(0, 10)
      else if (p.data_type === 'BOOL') params[p.name] = false
      else if (p.required && !d.params_from?.map?.[p.name]) params[p.name] = '（试执行）'
    }
    const r = await applyAction(d.api_name, [target.ontologyId], null, params, TRIAL_BY, null)
    const one = r.results[0]
    const display = type.displayProp ? target.props?.[type.displayProp] ?? target.ontologyId : target.ontologyId
    // 试执行对象没过前置规则是正常情况（声明本身没错），只如实告诉使用者
    return { target: String(display), params: one.params ?? params, ok: one.ok, error: one.error ?? null, before: one.before ?? null, after: one.after ?? null, created: one.created ?? null }
  }
  return previewRule(d)
}

/* ---------------- 启用 ---------------- */

/** 使用者确认后一起登记；任一项失败整体回滚 */
export function applyItems(items, scope) {
  const list = sanitize(items)
  if (!list.length) throw new BizError('没有要启用的草稿')
  const snapshot = snapshotTables()
  try {
    return list.map((it) => {
      const r = register(it, scope)
      return { kind: it.kind, kind_text: it.kind_text, api_name: r.api_name, display_name: r.display_name }
    })
  } catch (e) {
    restoreTables(snapshot)
    throw e
  }
}

const TOUCHED = ['functionDef', 'actionTypeDef', 'automationRule']
function snapshotTables() {
  return TOUCHED.map((t) => [t, db.clone(db.all(t))])
}
function restoreTables(snapshot) {
  for (const [t, rows] of snapshot) {
    const live = db.all(t)
    live.splice(0, live.length, ...rows)
  }
  db.touch()
}

/* ---------------- 规则引擎兜底（模型不可用时） ---------------- */

const AUTO_WORDS = /当|一旦|每当|如果|超过|低于|高于|大于|小于|自动|提醒|通知|预警|告警/
const ACTION_WORDS = /改成|改为|设为|设置为|标记|新建|创建|生成|开一?[张个条]|关闭|派发|派单|下达|登记|录入/
const NUM = /(-?\d+(?:\.\d+)?)/

/** 在文本里找提到的对象类型 / 字段（按中文名最长匹配） */
function longestMatch(text, list, nameOf) {
  return [...list].filter((x) => nameOf(x) && text.includes(nameOf(x))).sort((a, b) => nameOf(b).length - nameOf(a).length)[0] || null
}

function uniqueApi(base) {
  const taken = (n) =>
    db.findOne('functionDef', (f) => f.apiName === n) || db.findOne('actionTypeDef', (a) => a.apiName === n) || db.findOne('automationRule', (r) => r.apiName === n)
  let n = base
  for (let i = 2; taken(n); i++) n = base + i
  return n
}

const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1)

export function heuristicPlan(text, context) {
  const t = longestMatch(text, context.object_types, (x) => x.display_name) || context.object_types[0]
  const props = t.properties
  const prop = longestMatch(text, props, (x) => x.display_name)
  const base = lowerFirst(t.api_name)
  const short = text.length > 24 ? text.slice(0, 24) + '…' : text
  const items = []

  if (AUTO_WORDS.test(text)) {
    const num = NUM.exec(text)
    const numeric = prop && ['INT', 'DECIMAL', 'MONEY'].includes(prop.data_type) && num
    const op = /低于|小于|少于/.test(text) ? 'lt' : 'gt'
    items.push({
      kind: 'AUTOMATION',
      summary: numeric ? `${t.display_name}的${prop.display_name}${op === 'gt' ? '超过' : '低于'} ${num[1]} 时生成待办` : `出现新的${t.display_name}时生成待办`,
      why: '需求里有「当……时 / 超过 / 提醒」，是数据变化时自动做的事',
      decl: {
        api_name: uniqueApi(base + 'Alert'),
        display_name: short,
        description: text,
        trigger: numeric ? { type: 'CONDITION_MET', object_type: t.api_name } : { type: 'OBJECT_ADDED', object_type: t.api_name },
        conditions: numeric ? [{ prop: prop.api_name, op, value: Number(num[1]) }] : [],
        effects: [{ type: 'CREATE_TODO', title: `{trigger.$display}：${short}`, priority: 'MEDIUM' }],
      },
    })
  } else if (ACTION_WORDS.test(text)) {
    // 文本里提到了某个码值的中文（如「已关闭」）：就是改那个字段
    const byCode = props.find((p) => p.codes && Object.values(p.codes).some((l) => text.includes(String(l))))
    const target = byCode || prop || props.find((p) => p.codes) || props.find((p) => p.mode === '同步' && p.data_type === 'STRING')
    const param = { name: 'new_value', label: `新的${target.display_name}`, data_type: 'STRING', required: true }
    if (target.codes) param.options = Object.entries(target.codes).map(([value, label]) => ({ value, label: String(label) }))
    const params = [param]
    if (/原因|说明|备注/.test(text)) params.push({ name: 'reason', label: '原因', data_type: 'STRING', required: true })
    items.push({
      kind: 'ACTION',
      summary: `修改${t.display_name}的${target.display_name}`,
      why: '需求里要改数据，属于数据操作，执行前会校验并留痕',
      decl: {
        api_name: uniqueApi('update' + t.api_name),
        display_name: short,
        object_type: t.api_name,
        description: text,
        params,
        rules: [],
        effect: { type: 'SET_PROPERTY', assignments: [{ prop: target.api_name, from_param: 'new_value' }], writeback: true },
      },
    })
  } else {
    const shown = Object.fromEntries((prop ? [prop] : props.filter((p) => p.mode === '同步').slice(0, 3)).map((p) => [p.api_name, p.display_name]))
    const inputName = base.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase()) + '_id'
    items.push({
      kind: 'FUNCTION',
      summary: `查看一个${t.display_name}的关键字段（骨架，判断逻辑待补）`,
      why: '需求是算出结论或给出判断，不改数据',
      decl: {
        api_name: uniqueApi(base + 'Check'),
        display_name: short,
        description: text,
        object_type: t.api_name,
        inputs: [{ name: inputName, label: t.display_name, type: 'OBJECT_ID', object_type: t.api_name, required: true }],
        output: { description: '待补充' },
        source: [
          `// 规则引擎生成的骨架：读取对象并列出关键字段，判断逻辑请在这里补全`,
          `const obj = ctx.object('${t.api_name}', input.${inputName})`,
          `if (!obj) ctx.fail('对象不存在: ' + input.${inputName})`,
          `const fields = ${JSON.stringify(shown)}`,
          `const evidence = Object.entries(fields).map(([f, label]) => ({ label, value: ctx.label('${t.api_name}', f, obj.props?.[f]) ?? '—' }))`,
          `return {`,
          `  summary: ctx.display('${t.api_name}', obj) + '：' + evidence.map((e) => e.label + ' ' + e.value).join('，'),`,
          `  result: { ontology_id: obj.ontologyId },`,
          `  evidence,`,
          `}`,
        ].join('\n'),
      },
    })
  }
  return { understanding: null, items, notes: [] }
}

/* ---------------- 路由 ---------------- */

route('GET', '/api/ai-builder/status', ({ scope }) => {
  const def = scope ? db.scenarios.get(scope.code) : null
  return {
    ai_ready: llmReady(),
    provider: llmProvider(),
    fallback_heuristic: aiConfig.fallbackHeuristic,
    // 示例需求随场景包（builder_examples），引擎不写场景词
    examples: asList(def?.builder_examples).map(String),
    kinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, { text: v.text, tech: v.tech }])),
  }
})
route('POST', '/api/ai-builder/plan', ({ body, scope }) => plan(body?.request, scope))
/** 使用者在「进阶」里改过声明后重新试一遍 */
route('POST', '/api/ai-builder/trial', async ({ body, scope }) => {
  const items = sanitize(asList(body?.items))
  const checks = await trial(items, scope)
  return items.map((it, i) => ({ ...it, check: checks[i] }))
})
route('POST', '/api/ai-builder/apply', ({ body, scope }) => applyItems(asList(body?.items), scope))
