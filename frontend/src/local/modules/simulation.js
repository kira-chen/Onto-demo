/**
 * 情景模拟（Scenarios，对标 Palantir Scenarios）—— 2026-10-21 T5，仅本地数据层。
 *
 * 回答「如果……会怎样」：一个情景是一串有序的改动步骤，在沙箱里推演，和正式数据对比函数结果，最后可提交或丢弃。
 *   步骤 ACTION：执行一个动作（走前置规则与副作用）；提交时在正式数据上真正执行一遍（走审计）。
 *   步骤 SET：假设某个字段的值（含实时字段，如「假设某个实时读数降到 3」）；**只用于推演，不提交**——改正式数据一律经动作。
 *
 * 推演方式：每次对比都在全部表的快照上按顺序重放步骤（shared/sandbox.js），实时字段的假设值经 virtual.js 的覆盖层生效，
 * 跑完所选函数后整体还原。正式结果在沙箱外用同一批函数、同样的入参算，两边口径一致。
 * 情景本身存在 simulation 表（名称 / 步骤 / 要对比的函数 / 状态），按场景包归属。
 *
 * AI 入口（AI 贯穿主线）：「用一句话描述假设」→ 模型把它换成步骤（找对象、选动作、填参数），校验不过时把错误交回修一轮；
 * 模型不可用时按关键词兜底（对象叫法 + 码值中文）。prompt 模板在 assets/prompts/simulation-steps-prompt.md。
 */
import { BizError, db, now } from '../db'
import { route } from '../router'
import { aiConfig } from '../config'
import { complete, llmProvider, llmReady } from '../llm'
import { inScope } from '../shared/scope'
import { aggregates } from '../shared/derive'
import { display as transformDisplay } from '../shared/propertyTransforms'
import { withSandbox, withTransaction } from '../shared/sandbox'
import { resolveVirtual, setVirtualOverrides } from '../shared/virtual'
import { asList, isBlank, isMap, objectOf, objectsOfType, propByApiName, propsOfType, typeByApiName } from '../shared/repo'
import { apply as applyAction, describe as describeAction } from './action'
import { execute as executeFunction, list as listFunctions } from './functionLayer'
import promptTemplate from '../assets/prompts/simulation-steps-prompt.md?raw'

const MAX_STEPS = 30
/** 交给模型的对象清单：对象数不超过这个的类型才列出全部对象（名称 + 叫法），供它找对象 */
const INDEX_LIMIT = 120
/** 叫法只给对象数不多的类型列（太多会把提示词撑大） */
const ALIAS_LIMIT = 60

/* ---------------- 步骤 ---------------- */

function typeOrFail(apiName, where) {
  const t = isBlank(apiName) ? null : db.findOne('objectTypeDef', (x) => x.apiName === String(apiName))
  if (!t) throw new BizError(`${where}：对象类型不存在 ${apiName}`)
  return t
}

function displayOf(type, obj) {
  const v = type?.displayProp != null ? (obj?.props || {})[type.displayProp] : null
  return v != null && String(v).trim() !== '' ? String(v) : obj?.ontologyId
}

/** 校验并归一一个步骤；ENUM 字段的假设值可以写中文，归一成码 */
export function normalizeStep(sObj, index = 0) {
  const s = isMap(sObj) ? sObj : {}
  const where = `第 ${index + 1} 步`
  if (s.kind === 'ACTION') {
    const def = isBlank(s.action) ? null : db.findOne('actionTypeDef', (d) => d.apiName === String(s.action))
    if (!def) throw new BizError(`${where}：动作不存在 ${s.action}`)
    const type = db.get('objectTypeDef', def.objectTypeId)
    const targets = asList(s.targets).map(String)
    if (!targets.length) throw new BizError(`${where}：没有指定动作作用在哪个对象上`)
    for (const id of targets) if (!objectOf(type.id, id)) throw new BizError(`${where}：${type.displayName} 不存在 ${id}`)
    const params = isMap(s.params) ? { ...s.params } : {}
    // 码值参数允许写中文（模型和兜底常这么给），归一成码
    for (const p of asList(def.params)) {
      const v = params[p.name]
      if (v == null || !Array.isArray(p.options)) continue
      const hit = p.options.find((o) => String(o.value) === String(v)) || p.options.find((o) => String(o.label) === String(v))
      if (!hit) throw new BizError(`${where}：「${p.label || p.name}」只能是 ${p.options.map((o) => o.label).join(' / ')}`)
      params[p.name] = String(hit.value)
    }
    // 推演里说明类的必填文字参数（原因、备注）不影响结果：没填就记成「情景推演」；码值参数必须给
    for (const p of asList(def.params)) {
      const missing = params[p.name] == null || String(params[p.name]).trim() === ''
      if (!missing || !p.required || def.paramsFrom?.map?.[p.name]) continue
      if (Array.isArray(p.options) && p.options.length) throw new BizError(`${where}：没给「${p.label || p.name}」（可选 ${p.options.map((o) => o.label).join(' / ')}）`)
      if ((p.data_type ?? 'STRING') === 'STRING') params[p.name] = '情景推演'
    }
    return { kind: 'ACTION', action: def.apiName, targets, params }
  }
  if (s.kind === 'SET') {
    const type = typeOrFail(s.object_type, where)
    const id = isBlank(s.ontology_id) ? null : String(s.ontology_id)
    if (!id || !objectOf(type.id, id)) throw new BizError(`${where}：${type.displayName} 不存在 ${s.ontology_id}`)
    const p = isBlank(s.prop) ? null : propByApiName(type.id, String(s.prop))
    if (!p) throw new BizError(`${where}：${type.displayName} 上没有字段 ${s.prop}`)
    if (p.mode === 'FUNCTION' || (p.mode === 'DERIVED' && (aggregates(p.deriveFormula).length || p.deriveFormula))) {
      throw new BizError(`${where}：「${p.displayName}」是算出来的，不能直接假设；改它依赖的字段或执行动作`)
    }
    let value = s.value
    if (value == null || String(value).trim() === '') throw new BizError(`${where}：没给「${p.displayName}」的假设值`)
    const codes = p.transformConfig?.code_map
    if (isMap(codes)) {
      const code = Object.keys(codes).find((k) => k === String(value)) ?? Object.keys(codes).find((k) => String(codes[k]) === String(value))
      if (code == null) throw new BizError(`${where}：「${p.displayName}」只能是 ${Object.values(codes).join(' / ')}`)
      value = code
    } else if (['INT', 'DECIMAL', 'MONEY'].includes(p.dataType)) {
      const n = Number(value)
      if (!Number.isFinite(n)) throw new BizError(`${where}：「${p.displayName}」要填数字`)
      value = n
    }
    return { kind: 'SET', object_type: type.apiName, ontology_id: id, prop: p.apiName, value }
  }
  throw new BizError(`${where}：kind 只能是 ACTION（执行动作）或 SET（假设字段值）`)
}

/** 步骤的大白话说明（页面与 AI 问答都用） */
export function stepText(s) {
  if (s.kind === 'ACTION') {
    const def = db.findOne('actionTypeDef', (d) => d.apiName === s.action)
    const type = def ? db.get('objectTypeDef', def.objectTypeId) : null
    const names = s.targets.map((id) => displayOf(type, objectOf(type?.id, id)) ?? id).join('、')
    const params = asList(def?.params)
      .filter((p) => s.params?.[p.name] != null && s.params[p.name] !== '')
      .map((p) => `${p.label || p.name}=${p.options?.find((o) => String(o.value) === String(s.params[p.name]))?.label ?? s.params[p.name]}`)
    return `对「${names}」执行「${def?.displayName ?? s.action}」` + (params.length ? `：${params.join('，')}` : '')
  }
  const type = db.findOne('objectTypeDef', (t) => t.apiName === s.object_type)
  const p = type ? propByApiName(type.id, s.prop) : null
  const name = displayOf(type, objectOf(type?.id, s.ontology_id)) ?? s.ontology_id
  const shown = p ? transformDisplay(p, s.value).display : s.value
  return `假设「${name}」的「${p?.displayName ?? s.prop}」= ${shown}`
}

/* ---------------- 要对比的函数 ---------------- */

/**
 * 默认对比清单：不需要必填入参的函数（全局视角，如排序、预测）+ 以步骤里动到的对象为输入的函数（如被改对象的评分）。
 */
export function suggestCompare(steps, scope) {
  const fns = listFunctions(null, scope).filter((f) => f.status === 'ACTIVE')
  const touched = new Map() // typeApi -> Set(ids)
  for (const s of steps) {
    if (s.kind === 'ACTION') {
      const def = db.findOne('actionTypeDef', (d) => d.apiName === s.action)
      const t = def && db.get('objectTypeDef', def.objectTypeId)
      if (t) s.targets.forEach((id) => (touched.get(t.apiName) || touched.set(t.apiName, new Set()).get(t.apiName)).add(id))
    } else (touched.get(s.object_type) || touched.set(s.object_type, new Set()).get(s.object_type)).add(s.ontology_id)
  }
  const out = []
  for (const f of fns) {
    const required = f.inputs.filter((i) => i.required && i.default == null)
    if (!required.length) out.push({ function: f.api_name, input: {} })
    else if (required.length === 1 && required[0].type === 'OBJECT_ID' && touched.has(required[0].object_type)) {
      for (const id of [...touched.get(required[0].object_type)].slice(0, 4)) out.push({ function: f.api_name, input: { [required[0].name]: id } })
    }
  }
  return out
}

function compareView(c) {
  const f = db.findOne('functionDef', (x) => x.apiName === c.function)
  const objInput = asList(f?.inputs).find((i) => i.type === 'OBJECT_ID' && c.input?.[i.name] != null)
  let label = f?.displayName ?? c.function
  if (objInput) {
    const t = db.findOne('objectTypeDef', (x) => x.apiName === objInput.object_type)
    label += ` · ${displayOf(t, objectOf(t?.id, String(c.input[objInput.name]))) ?? c.input[objInput.name]}`
  }
  return { function: c.function, input: c.input || {}, label }
}

/* ---------------- 情景的增删改查 ---------------- */

function view(sim) {
  const steps = asList(sim.steps)
  return {
    id: sim.id,
    name: sim.name,
    description: sim.description ?? null,
    status: sim.status,
    scenario_code: sim.scenarioCode ?? null,
    steps: steps.map((s) => ({ ...db.clone(s), text: safeText(s) })),
    compare: asList(sim.compare).map(compareView),
    compare_auto: sim.compare == null,
    created_at: sim.createdAt,
    updated_at: sim.updatedAt,
    last_run_at: sim.lastRunAt ?? null,
    committed_at: sim.committedAt ?? null,
    commit_result: db.clone(sim.commitResult) ?? null,
  }
}

function safeText(s) {
  try {
    return stepText(s)
  } catch {
    return '（这一步引用的对象或动作已不存在）'
  }
}

const simInScope = (scope, s) => !scope || s.scenarioCode === scope.code

export function list(scope) {
  return db
    .all('simulation')
    .filter((s) => simInScope(scope, s))
    .sort((a, b) => b.id - a.id)
    .map((s) => {
      const v = view(s)
      return { id: v.id, name: v.name, status: v.status, steps: v.steps.length, updated_at: v.updated_at }
    })
}

function getRow(id) {
  return db.mustGet('simulation', id, '情景不存在: ' + id)
}

export function get(id, scope) {
  const sim = getRow(id)
  const v = view(sim)
  if (sim.compare == null) v.compare = suggestCompare(asList(sim.steps), scope).map(compareView)
  return v
}

export function create(body, scope) {
  const name = isBlank(body?.name) ? `情景 ${db.count('simulation') + 1}` : String(body.name).trim().slice(0, 60)
  const sim = db.insert('simulation', {
    name,
    description: isBlank(body?.description) ? null : String(body.description).slice(0, 500),
    scenarioCode: scope?.code ?? null,
    steps: [],
    compare: null,
    status: 'DRAFT',
  })
  return get(sim.id, scope)
}

/** 改名称 / 说明 / 步骤 / 对比清单（compare 传 null 恢复自动推荐）；已提交或丢弃的不能再改 */
export function update(id, body, scope) {
  const sim = getRow(id)
  if (sim.status !== 'DRAFT') throw new BizError('这个情景已经' + (sim.status === 'COMMITTED' ? '提交' : '丢弃') + '，不能再改')
  const patch = {}
  if (body && 'name' in body) {
    if (isBlank(body.name)) throw new BizError('情景名称不能为空')
    patch.name = String(body.name).trim().slice(0, 60)
  }
  if (body && 'description' in body) patch.description = isBlank(body.description) ? null : String(body.description).slice(0, 500)
  if (body && 'steps' in body) {
    const steps = asList(body.steps)
    if (steps.length > MAX_STEPS) throw new BizError(`一个情景最多 ${MAX_STEPS} 步`)
    patch.steps = steps.map((s, i) => normalizeStep(s, i))
  }
  if (body && 'compare' in body) {
    patch.compare =
      body.compare == null
        ? null
        : asList(body.compare).map((c) => {
            if (!db.findOne('functionDef', (f) => f.apiName === String(c?.function))) throw new BizError('要对比的函数不存在: ' + c?.function)
            return { function: String(c.function), input: isMap(c.input) ? db.clone(c.input) : {} }
          })
  }
  db.update('simulation', sim.id, patch)
  return get(sim.id, scope)
}

export function remove(id) {
  const sim = getRow(id)
  db.remove('simulation', sim.id)
  return { removed: sim.id }
}

/* ---------------- 推演与对比 ---------------- */

async function runFunction(c) {
  try {
    const r = await executeFunction(c.function, c.input, null, '情景对比', 0, null, { log: false })
    return { ok: true, output: r.output }
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }
}

/** 对比结果是否变了：看 summary 之外的结构化部分（summary 里常带时间等无关差异时也算变） */
function sameOutput(a, b) {
  if (!a?.ok || !b?.ok) return a?.ok === b?.ok && a?.error === b?.error
  const pick = (o) => JSON.stringify({ s: o.summary, r: o.result, h: o.headline, rows: o.rows })
  return pick(a.output) === pick(b.output)
}

/** 在沙箱里按顺序重放步骤，返回每步结果；实时字段的假设值放进覆盖层（调用方负责清掉） */
async function replay(steps, performedBy, overridesOut) {
  const results = []
  for (const s of steps) {
    if (s.kind === 'ACTION') {
      let r
      try {
        r = await applyAction(s.action, s.targets, null, s.params, performedBy, null)
      } catch (e) {
        // 一步失败不中断推演：记下原因，后面的步骤照常
        results.push({ ok: false, error: e?.message || String(e), created: [] })
        continue
      }
      const failed = r.results.filter((x) => !x.ok)
      results.push({
        ok: failed.length === 0,
        error: failed.length ? failed.map((x) => x.error).join('；') : null,
        created: r.results.filter((x) => x.created).map((x) => x.created),
      })
      continue
    }
    const type = typeByApiName(s.object_type)
    const p = propByApiName(type.id, s.prop)
    const obj = objectOf(type.id, s.ontology_id)
    if (p.mode === 'VIRTUAL') overridesOut.set(`${p.id}:${obj.ontologyId}`, s.value)
    else {
      db.update('ontObject', obj.id, { props: { ...(obj.props || {}), [p.apiName]: s.value } })
    }
    results.push({ ok: true })
  }
  db.touch()
  return results
}

/** 步骤动到的对象：正式值 vs 情景值（只列有变化的字段），以及情景里新建的对象 */
function snapshotTouched(steps) {
  const keys = new Map()
  for (const s of steps) {
    if (s.kind === 'ACTION') {
      const def = db.findOne('actionTypeDef', (d) => d.apiName === s.action)
      if (def) s.targets.forEach((id) => keys.set(`${def.objectTypeId}:${id}`, { typeId: def.objectTypeId, id }))
    } else {
      const t = db.findOne('objectTypeDef', (x) => x.apiName === s.object_type)
      if (t) keys.set(`${t.id}:${s.ontology_id}`, { typeId: t.id, id: s.ontology_id })
    }
  }
  const snap = new Map()
  for (const [k, { typeId, id }] of keys) snap.set(k, { typeId, id, props: db.clone(objectOf(typeId, id)?.props || {}) })
  return snap
}

/** 假设了实时字段的，先取一次正式的实时值，对比表里两边都有真实数字 */
async function officialVirtuals(steps) {
  const m = new Map()
  for (const s of steps) {
    if (s.kind !== 'SET') continue
    const type = typeByApiName(s.object_type)
    const p = propByApiName(type.id, s.prop)
    if (p?.mode !== 'VIRTUAL') continue
    const obj = objectOf(type.id, s.ontology_id)
    const r = await resolveVirtual(p, obj.ontologyId, obj.props || {}, false, { log: false }).catch(() => null)
    m.set(`${p.id}:${obj.ontologyId}`, r?.value ?? null)
  }
  return m
}

function objectChanges(before, after, overrides, steps, officialVirtual) {
  const rows = []
  for (const [k, b] of before) {
    const a = after.get(k)
    const type = db.get('objectTypeDef', b.typeId)
    const obj = objectOf(b.typeId, b.id)
    for (const p of propsOfType(b.typeId)) {
      let ov = b.props[p.apiName]
      let sv = a?.props?.[p.apiName]
      if (p.mode === 'VIRTUAL') {
        const key = `${p.id}:${b.id}`
        if (!overrides.has(key)) continue
        ov = officialVirtual.get(key) ?? null
        sv = overrides.get(key)
      }
      if (JSON.stringify(ov ?? null) === JSON.stringify(sv ?? null)) continue
      rows.push({
        object_type: type.apiName,
        object_type_display: type.displayName,
        ontology_id: b.id,
        display: displayOf(type, obj),
        prop: p.apiName,
        prop_display: p.displayName,
        official: transformDisplay(p, ov).display ?? null,
        scenario: transformDisplay(p, sv).display ?? null,
        hypothetical: steps.some((s) => s.kind === 'SET' && s.prop === p.apiName && s.ontology_id === b.id),
      })
    }
  }
  return rows
}

/**
 * 推演一组步骤并与正式数据对比（情景页「运行对比」与 AI 问答的 simulate 工具共用）。
 * @returns {{ steps:[{text, ok, error?, created?}], comparisons:[{label, function, input, official, scenario, changed}], changes:[…], created:[…] }}
 */
export async function simulate(steps, compare, performedBy = '情景推演') {
  const official = []
  for (const c of compare) official.push(await runFunction(c))
  const beforeTouched = snapshotTouched(steps)
  const officialVirtual = await officialVirtuals(steps)
  const scenario = await withSandbox(async () => {
    const overrides = new Map()
    const stepResults = await replay(steps, performedBy, overrides)
    setVirtualOverrides(overrides)
    db.touch()
    try {
      const outs = []
      for (const c of compare) outs.push(await runFunction(c))
      const afterTouched = snapshotTouched(steps)
      return { stepResults, outs, changes: objectChanges(beforeTouched, afterTouched, overrides, steps, officialVirtual) }
    } finally {
      setVirtualOverrides(null)
    }
  })
  return {
    steps: steps.map((s, i) => ({ text: safeText(s), kind: s.kind, ...scenario.stepResults[i] })),
    comparisons: compare.map((c, i) => ({
      ...compareView(c),
      official: official[i],
      scenario: scenario.outs[i],
      changed: !sameOutput(official[i], scenario.outs[i]),
    })),
    changes: scenario.changes,
    created: scenario.stepResults.flatMap((r) => r.created || []),
  }
}

export async function run(id, scope) {
  const sim = getRow(id)
  const steps = asList(sim.steps)
  if (!steps.length) throw new BizError('情景里还没有改动，先加一步')
  const compare = sim.compare == null ? suggestCompare(steps, scope) : asList(sim.compare)
  const r = await simulate(steps, compare, `情景:${sim.name}`)
  db.update('simulation', sim.id, { lastRunAt: now() })
  return r
}

/* ---------------- 提交 / 丢弃 ---------------- */

/** 提交：把情景里的动作在正式数据上真正执行一遍（走前置规则与审计），任一步失败整体回滚；假设值不提交 */
export async function commit(id, performedBy = 'FDE') {
  const sim = getRow(id)
  if (sim.status !== 'DRAFT') throw new BizError('这个情景已经' + (sim.status === 'COMMITTED' ? '提交过了' : '丢弃了'))
  const steps = asList(sim.steps)
  const actions = steps.filter((s) => s.kind === 'ACTION')
  if (!actions.length) throw new BizError('情景里没有动作可提交（假设的字段值只用于推演，不写入正式数据）')
  const result = await withTransaction(async () => {
    const done = []
    for (const s of actions) {
      const r = await applyAction(s.action, s.targets, null, s.params, `${performedBy}（情景：${sim.name}）`, null)
      const failed = r.results.filter((x) => !x.ok)
      if (failed.length) throw new BizError(`「${safeText(s)}」没有执行成功：${failed.map((x) => x.error).join('；')}，情景没有提交，正式数据未变`)
      done.push({ text: safeText(s), edits: r.results.map((x) => x.edit_id), created: r.results.filter((x) => x.created).map((x) => x.created) })
    }
    return done
  })
  const commitResult = { actions: result, skipped_sets: steps.filter((s) => s.kind === 'SET').map(safeText) }
  db.update('simulation', sim.id, { status: 'COMMITTED', committedAt: now(), commitResult })
  return { ...get(sim.id, null), commit_result: commitResult }
}

export function discard(id) {
  const sim = getRow(id)
  if (sim.status !== 'DRAFT') throw new BizError('这个情景已经' + (sim.status === 'COMMITTED' ? '提交过了' : '丢弃了'))
  db.update('simulation', sim.id, { status: 'DISCARDED' })
  return get(sim.id, null)
}

/* ---------------- AI：一句话描述假设 → 步骤 ---------------- */

function stepContext(scope) {
  const types = db.all('objectTypeDef').filter((t) => inScope.typeId(scope, t.id))
  return {
    actions: types.flatMap((t) =>
      db.find('actionTypeDef', (d) => d.objectTypeId === t.id && d.status === 'ACTIVE').map((d) => {
        const a = describeAction(d)
        return { api_name: a.api_name, display_name: a.display_name, object_type: a.object_type, description: a.description, params: (a.params || []).map((p) => ({ name: p.name, label: p.label, required: p.required, options: p.options })) }
      })
    ),
    object_types: types.map((t) => {
      const objs = objectsOfType(t.id)
      return {
        api_name: t.apiName,
        display_name: t.displayName,
        properties: propsOfType(t.id)
          .filter((p) => p.mode === 'MATERIALIZED' || p.mode === 'VIRTUAL')
          .map((p) => ({ api_name: p.apiName, display_name: p.displayName, data_type: p.dataType, realtime: p.mode === 'VIRTUAL' || undefined, codes: p.transformConfig?.code_map || undefined })),
        objects:
          objs.length <= INDEX_LIMIT
            ? objs.map((o) => ({
                id: o.ontologyId,
                name: displayOf(t, o),
                aliases: objs.length > ALIAS_LIMIT ? [] : [...new Set(db.find('entityAlias', (a) => a.objectTypeId === t.id && a.ontologyId === o.ontologyId).map((a) => String(a.aliasValue)))].filter((x) => x !== o.ontologyId).slice(0, 4),
              }))
            : `共 ${objs.length} 个，太多未列出`,
      }
    }),
  }
}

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
    console.error('[情景 AI] 模型输出不是合法 JSON：' + String(text).slice(0, 500))
    throw new BizError('AI 返回的内容无法解析，请再试一次')
  }
}

/** 逐步校验：通过的归一，不通过的记下原因 */
function checkSteps(raw) {
  const ok = []
  const errors = []
  asList(raw).forEach((s, i) => {
    try {
      ok.push(normalizeStep(s, i))
    } catch (e) {
      errors.push({ index: i, step: s, error: e?.message || String(e) })
    }
  })
  return { ok, errors }
}

/**
 * 一句话 → 步骤草稿（不保存，页面确认后追加到情景）。
 * @returns {{ understanding, steps:[{…, text}], notes, meta }}
 */
export async function aiSteps(request, scope) {
  const text = isBlank(request) ? '' : String(request).trim()
  if (!text) throw new BizError('先用一句话描述你想推演的假设')
  if (text.length > 500) throw new BizError('描述最多 500 个字')
  const context = stepContext(scope)
  const calls = []
  let out = null
  let fallbackReason = null
  if (llmReady()) {
    try {
      const prompt = promptTemplate.replace('{{CONTEXT}}', JSON.stringify(context, null, 1)).replace('{{REQUEST}}', text)
      const r = await complete(prompt)
      calls.push(r.meta)
      out = parseJson(r.text)
      let checked = checkSteps(out.steps)
      if (checked.errors.length) {
        const r2 = await complete(prompt + '\n\n## 上一版有步骤校验没通过，请修正后重新输出完整 JSON\n\n上一版：\n```json\n' + JSON.stringify(out.steps, null, 1) + '\n```\n问题：\n```json\n' + JSON.stringify(checked.errors, null, 1) + '\n```')
        calls.push(r2.meta)
        const out2 = parseJson(r2.text)
        const checked2 = checkSteps(out2.steps)
        if (checked2.errors.length < checked.errors.length) {
          out = out2
          checked = checked2
        }
      }
      out.checked = checked
    } catch (e) {
      if (!(e instanceof BizError) || !aiConfig.fallbackHeuristic) throw e
      console.warn('[情景 AI] 模型调用失败，降级为规则引擎: ' + e.message)
      fallbackReason = e.message
      out = null
    }
  } else if (!aiConfig.fallbackHeuristic) {
    throw new BizError('AI 服务未配置。请在 frontend/.env.local 配置 LLM_PROVIDER / LLM_API_KEY 后重启 npm run dev')
  }
  const degraded = out == null
  if (degraded) out = { ...heuristicSteps(text, context), checked: null }
  const checked = out.checked || checkSteps(out.steps)
  const meta = {
    provider: degraded ? (fallbackReason ? 'heuristic-fallback' : 'heuristic') : llmProvider(),
    model: degraded ? null : calls[0]?.model ?? aiConfig.model,
    degraded,
    fallback_reason: fallbackReason,
    llm_calls: calls.length,
    latency_ms: calls.reduce((n, c) => n + (c.latency_ms || 0), 0),
    input_tokens: calls.reduce((n, c) => n + (c.input_tokens || 0), 0),
    output_tokens: calls.reduce((n, c) => n + (c.output_tokens || 0), 0),
    passed: checked.ok.length,
    total: checked.ok.length + checked.errors.length,
  }
  console.info(`[情景 AI] vendor=${meta.provider} model=${meta.model ?? '-'} calls=${meta.llm_calls} latency=${meta.latency_ms}ms in=${meta.input_tokens} out=${meta.output_tokens} 步骤通过 ${meta.passed}/${meta.total}`)
  return {
    understanding: isBlank(out.understanding) ? null : String(out.understanding),
    steps: checked.ok.map((s) => ({ ...s, text: safeText(s) })),
    rejected: checked.errors.map((e) => e.error),
    notes: [...(degraded ? ['AI 暂不可用，按对象叫法和码值关键词生成了步骤，请检查是否符合你的意思。'] : []), ...asList(out.notes).map(String)],
    meta,
  }
}

/** 规则引擎兜底：按「，、；和」切句，每句里找对象叫法 + 码值中文；有动作能改这个字段就用动作，否则作为假设值 */
export function heuristicSteps(text, context) {
  const steps = []
  for (const seg of text.split(/[，,；;。、]|和|并且|同时|然后/).map((x) => x.trim()).filter(Boolean)) {
    for (const t of context.object_types) {
      if (!Array.isArray(t.objects)) continue
      const obj = t.objects
        .flatMap((o) => [o.name, ...o.aliases, o.id].filter(Boolean).map((n) => ({ o, n: String(n) })))
        .filter((x) => seg.includes(x.n))
        .sort((a, b) => b.n.length - a.n.length)[0]?.o
      if (!obj) continue
      for (const p of t.properties) {
        if (!p.codes) continue
        // 码值中文在句子里（「检修中」也认「检修」，去掉末尾的「中 / 状态」再比），取最长匹配
        const forms = (label) => [...new Set([label, label.replace(/(中|状态)$/, '')])].filter((x) => x.length >= 2)
        const code = Object.keys(p.codes)
          .flatMap((k) => forms(String(p.codes[k])).filter((f) => seg.includes(f)).map((f) => ({ k, len: f.length })))
          .sort((a, b) => b.len - a.len)[0]?.k
        if (code == null) continue
        const action = context.actions.find(
          (a) => a.object_type === t.api_name && a.params.some((x) => x.options?.some((o) => String(o.value) === code))
        )
        if (action) {
          const param = action.params.find((x) => x.options?.some((o) => String(o.value) === code))
          const params = { [param.name]: code }
          for (const x of action.params) if (x.required && params[x.name] == null) params[x.name] = '情景推演'
          steps.push({ kind: 'ACTION', action: action.api_name, targets: [obj.id], params })
        } else steps.push({ kind: 'SET', object_type: t.api_name, ontology_id: obj.id, prop: p.api_name, value: code })
        break
      }
    }
  }
  return { understanding: null, steps, notes: steps.length ? [] : ['没认出要改哪个对象、改成什么，可以写得具体些，如「把 某某 改成 某状态」'] }
}

/* ---------------- 路由 ---------------- */

route('GET', '/api/simulations', ({ scope }) => list(scope))
route('POST', '/api/simulations', ({ body, scope }) => create(body, scope))
route('POST', '/api/simulations/ai-steps', ({ body, scope }) => aiSteps(body?.request, scope))
route('GET', '/api/simulations/:id', ({ params, scope }) => get(params.id, scope))
route('PUT', '/api/simulations/:id', ({ params, body, scope }) => update(params.id, body || {}, scope))
route('DELETE', '/api/simulations/:id', ({ params }) => remove(params.id))
route('POST', '/api/simulations/:id/run', ({ params, scope }) => run(params.id, scope))
route('POST', '/api/simulations/:id/commit', ({ params, body }) => commit(params.id, body?.performed_by == null ? 'FDE' : String(body.performed_by)))
route('POST', '/api/simulations/:id/discard', ({ params }) => discard(params.id))
