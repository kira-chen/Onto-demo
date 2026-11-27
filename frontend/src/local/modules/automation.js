/**
 * 自动化规则（Automate，对标 Palantir Automate）—— 2026-10-21 T4，仅本地数据层。
 *
 * 数据变化时系统主动跑函数、生成待办或执行动作，而不是等人点或 AI 调。
 * 规则随场景包声明（scenario.json 的 automations[]，规范 §3.10），引擎只做机制、不含场景词：
 *   触发器 trigger：OBJECT_ADDED 新增对象 / CONDITION_MET 进入条件（含越限）/ PROPERTY_CHANGED 字段变化
 *   条件 conditions：对触发对象的字段判断（可引用实时字段、可与另一字段比）
 *   处理对象 subject：默认是触发对象本身，可沿一条关系换成关联对象（如明细 → 所属主对象）
 *   效果 effects（按顺序执行，可带 when 判断前面函数的结果）：RUN_FUNCTION 跑函数 / CREATE_TODO 生成待办 / RUN_ACTION 直接执行动作
 *
 * 触发时机（2026-10-21 用户定）：挂在每轮同步之后（scheduler.runOnce），规则页另有「立即运行」；不做独立定时。
 * 每条规则记一份状态（见过的对象 / 已在条件里的对象 / 字段上次的值），只对「这一轮新发生的变化」触发，
 * 同一规则 + 同一处理对象在待办未处理前只保留一条（再次触发累加次数、刷新说明）。
 *
 * 待办（todo）是平台内置的，不随场景包：来源规则、处理对象、说明与依据、建议动作（预填参数）、状态、负责人。
 * 「采纳建议」由页面弹出动作表单（参数已预填、可改）确认后执行，执行成功待办即完成。
 */
import { BizError, db, now } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'
import { aggregates } from '../shared/derive'
import { display as transformDisplay } from '../shared/propertyTransforms'
import { findLink, relatedObjects } from '../shared/related'
import { resolveVirtual } from '../shared/virtual'
import { sandboxBusy } from '../shared/sandbox'
import { asList, asMap, isBlank, isMap, objectsOfType, propByApiName, sv } from '../shared/repo'
import { describe as describeAction, apply as applyAction } from './action'
import { evaluateFunctionProperty, execute as executeFunction } from './functionLayer'

export const TRIGGERS = { OBJECT_ADDED: '新增对象', CONDITION_MET: '满足条件', PROPERTY_CHANGED: '字段变化' }
const EFFECTS = new Set(['RUN_FUNCTION', 'CREATE_TODO', 'RUN_ACTION'])
const OPS = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'empty', 'not_empty'])
const PRIORITIES = ['HIGH', 'MEDIUM', 'LOW']
const TODO_STATUSES = ['OPEN', 'DONE', 'DISMISSED']
/** 运行记录只保留最近 N 条（只记有触发、有报错或手动运行的轮次） */
const RUN_LOG_CAP = 200
const API_NAME = /^[A-Za-z][A-Za-z0-9_]*$/
/** 模板占位符：{trigger.pv}、{subject.$display}、{fn.health.result.score}，加 |raw 取原始码值 */
const PLACEHOLDER = /\{([A-Za-z_$][A-Za-z0-9_$.]*)(\|raw)?\}/g
const WHOLE_PLACEHOLDER = /^\{([A-Za-z_$][A-Za-z0-9_$.]*)(\|raw)?\}$/

const performerOf = (rule) => 'AUTO:' + rule.apiName

/* ---------------- 声明登记 ---------------- */

/**
 * 把一份规则声明（场景包 JSON，snake_case）校验并归一成 automationRule 行字段。
 * 引用的对象类型 / 字段 / 关系 / 函数 / 动作必须已存在（场景包导入时规则最后登记）。
 * @param typeLookup apiName → objectTypeDef 行（导入时优先本包的类型）
 */
export function normalizeRule(decl, typeLookup = defaultTypeLookup) {
  if (!isMap(decl) || isBlank(decl.api_name)) throw new BizError('自动化规则缺少 api_name')
  const apiName = String(decl.api_name).trim()
  if (!API_NAME.test(apiName)) throw new BizError('自动化规则 api_name 只能是字母开头的字母数字下划线: ' + apiName)
  const where = `自动化规则 ${apiName}`
  if (isBlank(decl.display_name)) throw new BizError(`${where} 缺少 display_name`)

  const trig = asMap(decl.trigger)
  const trigType = isBlank(trig.type) ? null : String(trig.type)
  if (!TRIGGERS[trigType]) throw new BizError(`${where} 的 trigger.type 只能是 ${Object.keys(TRIGGERS).join(' / ')}`)
  const type = isBlank(trig.object_type) ? null : typeLookup(String(trig.object_type))
  if (!type) throw new BizError(`${where} 的触发业务对象不存在: ${trig.object_type}`)
  const properties = asList(trig.properties).map(String)
  if (trigType === 'PROPERTY_CHANGED' && !properties.length) throw new BizError(`${where} 是「字段变化」触发，须在 trigger.properties 里列出盯哪些字段`)
  for (const p of properties) checkProp(type, p, where)
  const onFirstRun = trig.on_first_run == null ? (trigType === 'CONDITION_MET' ? 'include' : 'skip') : String(trig.on_first_run)
  if (onFirstRun !== 'include' && onFirstRun !== 'skip') throw new BizError(`${where} 的 trigger.on_first_run 只能是 include 或 skip`)

  const conditions = asList(decl.conditions).map((c) => normalizePropCondition(c, type, where))

  let subjectType = type
  let subject = null
  if (decl.subject != null) {
    const link = asMap(decl.subject).link
    if (isBlank(link)) throw new BizError(`${where} 的 subject 须写 link（沿哪条关系找处理对象）`)
    const found = findLink(type, String(link))
    if (!found.otherType) throw new BizError(`${where} 的 subject.link 找不到对方类型`)
    subjectType = found.otherType
    subject = { link: String(link) }
  }

  const effectsDecl = asList(decl.effects)
  if (!effectsDecl.length) throw new BizError(`${where} 没有声明 effects（触发后做什么）`)
  const scope = { trigger: type, subject: subjectType, fn: new Set() }
  const effects = effectsDecl.map((e, i) => normalizeEffect(e, scope, `${where} 第 ${i + 1} 个效果`))

  return {
    apiName,
    displayName: String(decl.display_name),
    description: isBlank(decl.description) ? null : String(decl.description),
    objectTypeId: type.id,
    subjectTypeId: subjectType.id,
    trigger: { type: trigType, object_type: type.apiName, properties, on_first_run: onFirstRun },
    conditions,
    subject,
    effects,
    enabled: decl.enabled !== false,
  }
}

function defaultTypeLookup(apiName) {
  return db.findOne('objectTypeDef', (x) => x.apiName === apiName)
}

/** 场景包导入时登记一条规则；同名已存在则跳过（与动作口径一致），返回是否新建 */
export function registerRule(decl, typeLookup, scenarioCode = null) {
  const row = normalizeRule(decl, typeLookup)
  if (db.findOne('automationRule', (x) => x.apiName === row.apiName)) return false
  db.insert('automationRule', {
    ...row,
    scenarioCode,
    state: emptyState(),
    lastEvaluatedAt: null,
    lastFiredAt: null,
    fireCount: 0,
  })
  return true
}

/** 页面 / AI 新建规则（归属当前场景包，场景包清空时一并清掉）；同名已存在报错 */
export function createRule(decl, scenarioCode = null) {
  const row = normalizeRule(decl)
  if (db.findOne('automationRule', (x) => x.apiName === row.apiName)) throw new BizError('自动化规则已存在: ' + row.apiName)
  const r = db.insert('automationRule', { ...row, scenarioCode, createdBy: 'USER', state: emptyState(), lastEvaluatedAt: null, lastFiredAt: null, fireCount: 0 })
  return ruleView(r)
}

/** 删除用户自建的规则（连同它的运行记录；已生成的待办保留）。场景包自带的不能删，只能停用 */
export function deleteRule(apiName) {
  const r = db.findOne('automationRule', (x) => x.apiName === apiName)
  if (!r) throw new BizError('自动化规则不存在: ' + apiName)
  if (declaredByAnyPackage(apiName)) throw new BizError('这是场景包自带的规则，不能删除，可以停用')
  db.remove('automationRun', (x) => x.ruleId === r.id)
  db.remove('automationRule', r.id)
  return { removed: apiName }
}

function declaredByAnyPackage(apiName) {
  return db.scenarios.list().some((item) => asList(db.scenarios.get(item.code)?.automations).some((a) => a?.api_name === apiName))
}

/**
 * 规则预览（不触发、不改状态）：现在有哪些对象满足条件。给「AI 新建」先看规则会命中谁。
 * 新增对象 / 字段变化类触发器只对以后的变化生效，这里给出的是「当前满足条件的」作参考。
 */
export async function previewRule(decl) {
  const row = normalizeRule(decl)
  const type = db.get('objectTypeDef', row.objectTypeId)
  const read = makeReader()
  const hits = []
  for (const o of objectsOfType(type.id)) if (await conditionsHold(row, type, o, read)) hits.push(o)
  return {
    trigger_type: row.trigger.type,
    trigger_text: TRIGGERS[row.trigger.type],
    object_type_display: type.displayName,
    total: objectsOfType(type.id).length,
    matched: hits.length,
    samples: hits.slice(0, 5).map((o) => ({ ontology_id: o.ontologyId, display: displayOf(type, o) })),
  }
}

/** 清掉一个场景包登记的规则、它们的运行记录与待办（场景包「清空」/ 模型替换时调用） */
export function removeRulesOfScenario(code) {
  const ids = new Set(db.find('automationRule', (r) => r.scenarioCode === code).map((r) => r.id))
  db.remove('todo', (t) => ids.has(t.ruleId) || t.scenarioCode === code)
  db.remove('automationRun', (r) => ids.has(r.ruleId))
  db.remove('automationRule', (r) => ids.has(r.id))
  return ids.size
}

/** 全部清空（演示复位） */
export function removeAll() {
  db.remove('todo', () => true)
  db.remove('automationRun', () => true)
  db.remove('automationRule', () => true)
}

function emptyState() {
  return { initialized: false, seen: [], matched: [], values: {} }
}

function checkProp(type, name, where) {
  const p = propByApiName(type.id, String(name))
  if (!p) throw new BizError(`${where} 引用了 ${type.apiName} 上不存在的字段: ${name}`)
  // 沿关系聚合的字段读时才算、且要扫关联表，不适合每轮逐个对象判断
  if (p.mode === 'DERIVED' && aggregates(p.deriveFormula).length) {
    throw new BizError(`${where} 不能用沿关系聚合的字段 ${type.apiName}.${name} 做条件；可改用函数算出的字段`)
  }
  return p
}

function checkOp(c, where) {
  const op = isBlank(c.op) ? null : String(c.op)
  if (!OPS.has(op)) throw new BizError(`${where} 的条件操作只能是 ${[...OPS].join(' / ')}，收到 ${c.op}`)
  if ((op === 'in' || op === 'not_in') && !Array.isArray(c.value)) throw new BizError(`${where} 的 ${op} 条件须给 value 数组`)
  if (op !== 'empty' && op !== 'not_empty' && !('value' in c) && !('ref' in c)) throw new BizError(`${where} 的条件缺少 value 或 ref`)
  return op
}

/** 触发对象上的字段条件：{ prop, op, value } 或 { prop, op, ref: 另一个字段 } */
function normalizePropCondition(cObj, type, where) {
  const c = asMap(cObj)
  if (isBlank(c.prop)) throw new BizError(`${where} 的条件缺少 prop`)
  checkProp(type, c.prop, where)
  const op = checkOp(c, where)
  const out = { prop: String(c.prop), op }
  if ('ref' in c) out.ref = String(checkProp(type, c.ref, where).apiName)
  else if ('value' in c) out.value = db.clone(c.value)
  return out
}

/** 效果上的 when：判断模板路径（多用来看前面函数的结果）{ path: 'fn.advice.result.advice', op, value } */
function normalizeWhen(cObj, scope, where) {
  const c = asMap(cObj)
  if (isBlank(c.path)) throw new BizError(`${where} 的 when 条件缺少 path`)
  checkPath(String(c.path), scope, where)
  const op = checkOp(c, where)
  const out = { path: String(c.path), op }
  if ('ref' in c) {
    checkPath(String(c.ref), scope, where)
    out.ref = String(c.ref)
  } else if ('value' in c) out.value = db.clone(c.value)
  // 条件在页面上的中文名（如函数结果里的「建议」），可省
  if (!isBlank(c.label)) out.label = String(c.label)
  return out
}

function normalizeEffect(eObj, scope, where) {
  const e = asMap(eObj)
  const type = isBlank(e.type) ? null : String(e.type)
  if (!EFFECTS.has(type)) throw new BizError(`${where} 的 type 只能是 ${[...EFFECTS].join(' / ')}`)
  const when = asList(e.when).map((c) => normalizeWhen(c, scope, where))
  if (type === 'RUN_FUNCTION') {
    const fn = db.findOne('functionDef', (f) => f.apiName === String(e.function))
    if (!fn) throw new BizError(`${where} 引用的函数不存在: ${e.function}`)
    if (isBlank(e.as) || !API_NAME.test(String(e.as))) throw new BizError(`${where} 须用 as 给函数结果起个名字（字母开头），后面用 {fn.名字...} 引用`)
    const input = asMap(e.input)
    checkTemplates(Object.values(input), scope, where)
    scope.fn.add(String(e.as))
    return { type, function: fn.apiName, input: db.clone(input), as: String(e.as), when }
  }
  if (type === 'CREATE_TODO') {
    if (isBlank(e.title)) throw new BizError(`${where} 的待办缺少 title`)
    const priority = e.priority == null ? 'MEDIUM' : String(e.priority)
    if (!PRIORITIES.includes(priority)) throw new BizError(`${where} 的 priority 只能是 ${PRIORITIES.join(' / ')}`)
    checkTemplates([e.title, e.detail, e.assignee], scope, where)
    let suggestion = null
    if (e.suggestion != null) {
      const s = asMap(e.suggestion)
      checkAction(s.action, scope.subject, where)
      const params = asMap(s.params)
      checkTemplates(Object.values(params), scope, where)
      suggestion = { action: String(s.action), params: db.clone(params) }
    }
    return {
      type,
      title: String(e.title),
      detail: e.detail == null ? null : String(e.detail),
      priority,
      assignee: e.assignee == null ? null : String(e.assignee),
      suggestion,
      when,
    }
  }
  // RUN_ACTION：不经人确认直接执行，作用在处理对象上
  checkAction(e.action, scope.subject, where)
  const params = asMap(e.params)
  checkTemplates(Object.values(params), scope, where)
  return { type, action: String(e.action), params: db.clone(params), when }
}

function checkAction(apiName, subjectType, where) {
  const a = isBlank(apiName) ? null : db.findOne('actionTypeDef', (d) => d.apiName === String(apiName))
  if (!a) throw new BizError(`${where} 引用的动作不存在: ${apiName}`)
  if (a.objectTypeId !== subjectType.id) {
    throw new BizError(`${where} 的动作 ${a.apiName} 不作用在处理对象（${subjectType.apiName}）上；可用 subject.link 换处理对象`)
  }
}

function checkTemplates(values, scope, where) {
  for (const v of values) {
    if (v == null) continue
    for (const m of String(v).matchAll(PLACEHOLDER)) checkPath(m[1], scope, where)
  }
}

function checkPath(path, scope, where) {
  const [head, ...rest] = path.split('.')
  if (head === 'trigger' || head === 'subject') {
    const name = rest.join('.')
    if (!name) throw new BizError(`${where} 的占位符 {${path}} 缺少字段名`)
    if (!name.startsWith('$')) checkProp(scope[head], name, where)
    else if (!['$id', '$display', '$type'].includes(name)) throw new BizError(`${where} 的占位符 {${path}} 不认识`)
    return
  }
  if (head === 'fn') {
    if (!scope.fn.has(rest[0])) throw new BizError(`${where} 的占位符 {${path}} 引用了前面没跑过的函数结果「${rest[0]}」`)
    return
  }
  if (head === 'today') return
  throw new BizError(`${where} 的占位符 {${path}} 只能以 trigger / subject / fn / today 开头`)
}

/* ---------------- 运行 ---------------- */

let running = false

/**
 * 跑一遍规则。reason：sync 每轮同步后 / manual 页面「立即运行」。
 * apiName 给定时只跑这一条（停用的也可以手动试跑）；否则跑全部启用的规则。
 * 上一轮没跑完时直接返回 { skipped }，不重入。
 */
export async function runRules({ reason = 'sync', apiName = null } = {}) {
  if (running) return { skipped: true, message: '上一轮自动化还没跑完' }
  if (sandboxBusy()) return { skipped: true, message: '正在试跑草稿，这一轮自动化跳过' }
  const rules = apiName
    ? db.find('automationRule', (r) => r.apiName === apiName)
    : db.find('automationRule', (r) => r.enabled !== false)
  if (apiName && !rules.length) throw new BizError('自动化规则不存在: ' + apiName)
  running = true
  const startedAt = now()
  try {
    const results = []
    for (const rule of rules) results.push(await evaluateRule(rule, reason))
    const sum = (k) => results.reduce((n, r) => n + (r[k] || 0), 0)
    return {
      reason,
      rules: results.length,
      fired: sum('fired'),
      todos_created: sum('todos_created'),
      todos_updated: sum('todos_updated'),
      actions: sum('actions'),
      errors: results.reduce((n, r) => n + r.errors.length, 0),
      results,
      started_at: startedAt,
      finished_at: now(),
    }
  } finally {
    running = false
  }
}

async function evaluateRule(rule, reason) {
  const res = {
    rule: rule.apiName,
    display_name: rule.displayName,
    evaluated: 0,
    fired: 0,
    todos_created: 0,
    todos_updated: 0,
    actions: 0,
    errors: [],
    fired_for: [],
  }
  const startedAt = now()
  const type = db.get('objectTypeDef', rule.objectTypeId)
  if (!type || type.status !== 'ACTIVE') {
    res.skipped = '触发对象类型不存在或还没启用'
    return res
  }
  const objs = objectsOfType(type.id)
  res.evaluated = objs.length
  const st = { ...emptyState(), ...(rule.state || {}) }
  const first = !st.initialized
  const trig = rule.trigger
  const read = makeReader()
  const next = { initialized: true, seen: st.seen, matched: st.matched, values: st.values }
  let candidates = []

  if (trig.type === 'OBJECT_ADDED') {
    const seen = new Set(st.seen)
    const added = first && trig.on_first_run !== 'include' ? [] : objs.filter((o) => !seen.has(o.ontologyId))
    for (const o of added) if (await conditionsHold(rule, type, o, read)) candidates.push(o)
    next.seen = objs.map((o) => o.ontologyId)
  } else if (trig.type === 'CONDITION_MET') {
    // 进入条件才触发：上轮已在条件里的不重复触发；离开后再进入会再次触发
    const prev = new Set(st.matched)
    const matchedNow = []
    for (const o of objs) if (await conditionsHold(rule, type, o, read)) matchedNow.push(o)
    candidates = first && trig.on_first_run === 'skip' ? [] : matchedNow.filter((o) => !prev.has(o.ontologyId))
    next.matched = matchedNow.map((o) => o.ontologyId)
  } else {
    // PROPERTY_CHANGED：与上一轮记下的值比；新出现的对象只记基线、不算变化
    const values = {}
    for (const o of objs) {
      const snap = {}
      for (const p of trig.properties) snap[p] = (await read(type, o, p)) ?? null
      values[o.ontologyId] = snap
      const before = st.values[o.ontologyId]
      const changed = !first && before != null && trig.properties.some((p) => JSON.stringify(before[p] ?? null) !== JSON.stringify(snap[p]))
      if (changed && (await conditionsHold(rule, type, o, read))) candidates.push(o)
    }
    next.values = values
  }

  for (const o of candidates) {
    try {
      await fire(rule, type, o, read, res)
    } catch (e) {
      res.errors.push({ ontology_id: o.ontologyId, error: e?.message || String(e) })
    }
  }

  db.update('automationRule', rule.id, {
    state: next,
    lastEvaluatedAt: now(),
    ...(res.fired ? { lastFiredAt: now(), fireCount: (rule.fireCount || 0) + res.fired } : {}),
  })
  if (res.fired || res.errors.length || reason === 'manual') logRun(rule, reason, startedAt, res)
  return res
}

/** 触发后对一个对象依次执行效果 */
async function fire(rule, type, obj, read, res) {
  let subjectType = type
  let subjectObj = obj
  if (rule.subject?.link) {
    const rel = relatedObjects(type, obj, rule.subject.link)
    subjectType = rel.type
    subjectObj = rel.objects[0]
    if (!subjectObj) throw new BizError(`找不到关联的处理对象（可能这条记录还没认出属于谁）`)
  }
  const ctx = { trigger: { type, obj }, subject: { type: subjectType, obj: subjectObj }, fn: {}, read }
  const evidence = []
  let todoId = null
  for (const e of rule.effects) {
    if (e.when?.length && !(await whenHolds(e.when, ctx))) continue
    if (e.type === 'RUN_FUNCTION') {
      const input = await renderMap(e.input, ctx)
      const r = await executeFunction(e.function, input, null, performerOf(rule), 0)
      ctx.fn[e.as] = r.output
      evidence.push({
        function: e.function,
        display_name: r.function?.display_name ?? e.function,
        summary: r.output?.summary ?? null,
        headline: db.clone(r.output?.headline) ?? null,
        tones: db.clone(r.output?.tones) ?? null,
        run_id: r.run_id,
      })
    } else if (e.type === 'CREATE_TODO') {
      todoId = await upsertTodo(rule, e, ctx, evidence, res)
    } else {
      const params = await renderMap(e.params, ctx)
      const r = await applyAction(e.action, [subjectObj.ontologyId], null, params, performerOf(rule), null)
      const one = r.results[0]
      res.actions++
      if (!one?.ok) throw new BizError(`动作 ${e.action} 没有执行：${one?.error || '未知原因'}`)
      evidence.push({ action: e.action, ok: true, created: one.created ?? null, edit_id: one.edit_id ?? null })
    }
  }
  res.fired++
  res.fired_for.push({
    ontology_id: obj.ontologyId,
    display: displayOf(type, obj),
    subject: subjectObj.ontologyId,
    subject_display: displayOf(subjectType, subjectObj),
    todo_id: todoId,
  })
}

/** 同一规则 + 同一处理对象的待办没处理前只保留一条：再次触发时刷新内容、累加次数 */
async function upsertTodo(rule, e, ctx, evidence, res) {
  const { type: subjectType, obj: subjectObj } = ctx.subject
  const fields = {
    title: toText(await render(e.title, ctx)),
    detail: e.detail == null ? null : toText(await render(e.detail, ctx)),
    priority: e.priority,
    assignee: e.assignee == null ? null : toText(await render(e.assignee, ctx)),
    suggestion: e.suggestion ? { action: e.suggestion.action, params: await renderMap(e.suggestion.params, ctx) } : null,
    evidence: db.clone(evidence),
    triggerTypeId: ctx.trigger.type.id,
    triggerOntologyId: ctx.trigger.obj.ontologyId,
    lastTriggeredAt: now(),
  }
  const existing = db.findOne(
    'todo',
    (t) => t.ruleId === rule.id && t.status === 'OPEN' && t.subjectTypeId === subjectType.id && t.subjectOntologyId === subjectObj.ontologyId
  )
  if (existing) {
    db.update('todo', existing.id, { ...fields, triggerCount: (existing.triggerCount || 1) + 1 })
    res.todos_updated++
    return existing.id
  }
  const t = db.insert('todo', {
    ...fields,
    ruleId: rule.id,
    ruleApiName: rule.apiName,
    scenarioCode: rule.scenarioCode ?? null,
    subjectTypeId: subjectType.id,
    subjectOntologyId: subjectObj.ontologyId,
    status: 'OPEN',
    triggerCount: 1,
    resolvedAt: null,
    resolvedBy: null,
    resolution: null,
  })
  res.todos_created++
  return t.id
}

function logRun(rule, reason, startedAt, res) {
  const rows = db.all('automationRun')
  if (rows.length >= RUN_LOG_CAP) {
    const oldest = new Set(rows.slice(0, rows.length - RUN_LOG_CAP + 1).map((r) => r.id))
    db.remove('automationRun', (r) => oldest.has(r.id))
  }
  db.insert('automationRun', {
    ruleId: rule.id,
    ruleApiName: rule.apiName,
    reason,
    startedAt,
    finishedAt: now(),
    evaluated: res.evaluated,
    fired: res.fired,
    todosCreated: res.todos_created,
    todosUpdated: res.todos_updated,
    actions: res.actions,
    errors: db.clone(res.errors),
    firedFor: db.clone(res.fired_for),
  })
}

/* ---------------- 取值、条件与模板 ---------------- */

/**
 * 本轮内的字段读取器（同一对象同一字段只读一次）。实时字段强制现取（不用页面缓存），且不记实时获取日志，
 * 免得每分钟的规则判断把「实时获取日志」刷满。
 */
function makeReader() {
  const cache = new Map()
  return async function read(type, obj, name) {
    const key = `${type.id}:${obj.ontologyId}:${name}`
    if (cache.has(key)) return cache.get(key)
    const p = propByApiName(type.id, name)
    if (!p) throw new BizError(`${type.apiName} 上没有字段 ${name}`)
    let v
    if (p.mode === 'VIRTUAL') {
      try {
        const r = await resolveVirtual(p, obj.ontologyId, obj.props || {}, true, { log: false })
        v = r.status === 'UNAVAILABLE' ? null : r.value
      } catch {
        v = null
      }
    } else if (p.mode === 'FUNCTION') {
      v = (await evaluateFunctionProperty(p, obj, type.apiName, null, false)).value ?? null
    } else {
      v = (obj.props || {})[p.apiName] ?? null
    }
    cache.set(key, v)
    return v
  }
}

/** 字段条件逐条判断：先判不用穿透的，实时字段 / 函数字段放后面，前面不满足就不再去取 */
/** 条件值里的相对日期：「$today」「$today-7」「$today+3」→ 判断当天的 yyyy-MM-dd（「超过 N 天」这类条件用） */
const REL_DATE = /^\$today([+-]\d+)?$/
function resolveValue(v) {
  if (typeof v !== 'string') return v
  const m = REL_DATE.exec(v.trim())
  if (!m) return v
  const d = new Date()
  if (m[1]) d.setDate(d.getDate() + Number(m[1]))
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

async function conditionsHold(rule, type, obj, read) {
  const cost = (c) => {
    const modes = [c.prop, c.ref].filter(Boolean).map((n) => propByApiName(type.id, n)?.mode)
    return modes.some((m) => m === 'VIRTUAL' || m === 'FUNCTION') ? 1 : 0
  }
  const ordered = [...asList(rule.conditions)].sort((a, b) => cost(a) - cost(b))
  for (const c of ordered) {
    const left = await read(type, obj, c.prop)
    const right = 'ref' in c ? await read(type, obj, c.ref) : Array.isArray(c.value) ? c.value : resolveValue(c.value)
    if (!compare(left, c.op, right)) return false
  }
  return true
}

async function whenHolds(conds, ctx) {
  for (const c of conds) {
    const left = await resolvePath(c.path, ctx, true)
    const right = 'ref' in c ? await resolvePath(c.ref, ctx, true) : c.value
    if (!compare(left, c.op, right)) return false
  }
  return true
}

const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/
const num = (v) => (v == null || typeof v === 'object' || !DECIMAL.test(String(v)) ? null : Number(v))
const blank = (v) => v == null || (typeof v === 'string' && v.trim() === '')

/** 数值可比时按数值，否则按字符串；取不到值（null）时大小比较一律不成立 */
export function compare(left, op, right) {
  switch (op) {
    case 'empty':
      return blank(left)
    case 'not_empty':
      return !blank(left)
    case 'eq':
      return !blank(left) && sv(left) === sv(right)
    case 'ne':
      return blank(left) || sv(left) !== sv(right)
    case 'in':
      return !blank(left) && asList(right).some((x) => sv(x) === sv(left))
    case 'not_in':
      return blank(left) || !asList(right).some((x) => sv(x) === sv(left))
    default: {
      if (blank(left) || blank(right)) return false
      const ln = num(left)
      const rn = num(right)
      const c = ln != null && rn != null ? Math.sign(ln - rn) : sv(left) < sv(right) ? -1 : sv(left) > sv(right) ? 1 : 0
      if (op === 'gt') return c > 0
      if (op === 'gte') return c >= 0
      if (op === 'lt') return c < 0
      if (op === 'lte') return c <= 0
      throw new BizError('未知条件操作: ' + op)
    }
  }
}

/**
 * 解析一个模板路径。trigger / subject 的字段默认给展示值（码表翻译后），raw=true 给原始码值；
 * fn.<名字>.<路径> 取前面函数输出里的值（原样）。
 */
async function resolvePath(path, ctx, raw) {
  const [head, ...rest] = path.split('.')
  if (head === 'trigger' || head === 'subject') {
    const { type, obj } = ctx[head]
    const name = rest.join('.')
    if (name === '$id') return obj.ontologyId
    if (name === '$display') return displayOf(type, obj)
    if (name === '$type') return type.displayName
    const v = await ctx.read(type, obj, name)
    if (raw) return v
    const p = propByApiName(type.id, name)
    return p ? transformDisplay(p, v).display : v
  }
  if (head === 'fn') {
    let cur = ctx.fn[rest[0]]
    for (const seg of rest.slice(1)) {
      if (cur == null || typeof cur !== 'object') return null
      cur = cur[seg]
    }
    return cur ?? null
  }
  if (head === 'today') return localToday()
  return null
}

/** 整个字符串就是一个占位符时返回原值（参数可以是数字 / 码值）；否则拼成文本，取不到的写「—」 */
async function render(tpl, ctx) {
  if (tpl == null) return null
  const s = String(tpl)
  const whole = WHOLE_PLACEHOLDER.exec(s)
  if (whole) return resolvePath(whole[1], ctx, !!whole[2])
  const parts = []
  let last = 0
  for (const m of s.matchAll(PLACEHOLDER)) {
    parts.push(s.slice(last, m.index), toText(await resolvePath(m[1], ctx, !!m[2])) ?? '—')
    last = m.index + m[0].length
  }
  parts.push(s.slice(last))
  return parts.join('')
}

async function renderMap(map, ctx) {
  const out = {}
  for (const [k, v] of Object.entries(asMap(map))) {
    const r = typeof v === 'string' ? await render(v, ctx) : db.clone(v)
    if (r != null && !(typeof r === 'string' && r.trim() === '')) out[k] = r
  }
  return out
}

function toText(v) {
  if (v == null) return null
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}

function displayOf(type, obj) {
  const v = type?.displayProp != null ? (obj.props || {})[type.displayProp] : null
  return v != null && String(v).trim() !== '' ? String(v) : obj.ontologyId
}

function localToday() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/* ---------------- 待办处理 ---------------- */

/** 采纳建议：按页面确认后的参数执行建议动作，成功即完成待办 */
export async function adoptTodo(id, params, performedBy = 'FDE') {
  const t = db.mustGet('todo', id, '待办不存在: ' + id)
  if (t.status !== 'OPEN') throw new BizError('这条待办已经处理过了')
  if (!t.suggestion?.action) throw new BizError('这条待办没有建议动作，可直接标记完成或忽略')
  const r = await applyAction(t.suggestion.action, [t.subjectOntologyId], null, isMap(params) ? params : t.suggestion.params || {}, performedBy, null)
  const one = r.results[0]
  if (one?.ok) {
    db.update('todo', t.id, {
      status: 'DONE',
      resolvedAt: now(),
      resolvedBy: performedBy,
      resolution: { kind: 'ADOPTED', action: t.suggestion.action, edit_id: one.edit_id ?? null, created: one.created ?? null },
    })
  }
  return { todo: todoView(db.get('todo', t.id)), result: one }
}

/** 不执行动作直接结束：DONE 已线下处理 / DISMISSED 忽略 */
export function closeTodo(id, status, note, performedBy = 'FDE') {
  const t = db.mustGet('todo', id, '待办不存在: ' + id)
  if (t.status !== 'OPEN') throw new BizError('这条待办已经处理过了')
  if (status !== 'DONE' && status !== 'DISMISSED') throw new BizError('status 只能是 DONE 或 DISMISSED')
  db.update('todo', t.id, {
    status,
    resolvedAt: now(),
    resolvedBy: performedBy,
    resolution: { kind: status === 'DONE' ? 'MANUAL' : 'DISMISSED', note: isBlank(note) ? null : String(note).trim().slice(0, 200) },
  })
  return todoView(db.get('todo', t.id))
}

/* ---------------- 查询视图 ---------------- */

const ruleInScope = (scope, r) => !scope || r.scenarioCode === scope.code || (r.scenarioCode == null && inScope.typeId(scope, r.objectTypeId))
const todoInScope = (scope, t) => !scope || t.scenarioCode === scope.code || (t.scenarioCode == null && inScope.typeId(scope, t.subjectTypeId))

function typeBrief(id) {
  const t = id == null ? null : db.get('objectTypeDef', id)
  return t ? { api_name: t.apiName, display_name: t.displayName } : null
}

function propLabel(typeId, name) {
  const p = typeId == null ? null : propByApiName(typeId, name)
  return p ? p.displayName : name
}

export function ruleView(r) {
  const todos = db.find('todo', (t) => t.ruleId === r.id)
  const trigType = typeBrief(r.objectTypeId)
  // 条件值按码表翻译给页面看（声明里写的是源系统原始码）
  const valueDisplay = (c) => {
    const p = propByApiName(r.objectTypeId, c.prop)
    const one = (v) => (p ? transformDisplay(p, v).display : v)
    return Array.isArray(c.value) ? c.value.map(one) : c.value === undefined ? undefined : one(c.value)
  }
  const conditionView = (c) => ({
    ...db.clone(c),
    prop_display: propLabel(r.objectTypeId, c.prop),
    ref_display: c.ref ? propLabel(r.objectTypeId, c.ref) : undefined,
    value_display: valueDisplay(c),
  })
  return {
    api_name: r.apiName,
    display_name: r.displayName,
    description: r.description ?? null,
    enabled: r.enabled !== false,
    scenario_code: r.scenarioCode ?? null,
    builtin: declaredByAnyPackage(r.apiName),
    trigger: {
      ...db.clone(r.trigger),
      type_text: TRIGGERS[r.trigger?.type] ?? r.trigger?.type,
      object_type_display: trigType?.display_name ?? r.trigger?.object_type,
      properties_display: asList(r.trigger?.properties).map((p) => propLabel(r.objectTypeId, p)),
    },
    conditions: asList(r.conditions).map(conditionView),
    subject: r.subject ? { ...db.clone(r.subject), ...(typeBrief(r.subjectTypeId) || {}) } : null,
    subject_type: typeBrief(r.subjectTypeId),
    effects: asList(r.effects).map((e) => {
      const v = db.clone(e)
      if (e.title) v.title_display = templateLabel(e.title, r)
      if (e.when?.length) v.when = e.when.map((w) => ({ ...db.clone(w), path_display: pathLabel(w.path, r, w.label) }))
      if (e.type === 'RUN_FUNCTION') v.function_display = db.findOne('functionDef', (f) => f.apiName === e.function)?.displayName ?? e.function
      const actionName = e.type === 'RUN_ACTION' ? e.action : e.suggestion?.action
      if (actionName) v.action_display = db.findOne('actionTypeDef', (a) => a.apiName === actionName)?.displayName ?? actionName
      return v
    }),
    stats: {
      last_evaluated_at: r.lastEvaluatedAt ?? null,
      last_fired_at: r.lastFiredAt ?? null,
      fire_count: r.fireCount || 0,
      open_todos: todos.filter((t) => t.status === 'OPEN').length,
      total_todos: todos.length,
    },
  }
}

/** 模板路径的中文说法（规则页展示用）：{subject.$display} → 「类型名」名称、fn.x.result.y → 「函数名」的 result.y */
function pathLabel(path, r, label = null) {
  const [head, ...rest] = String(path).split('.')
  if (head === 'trigger' || head === 'subject') {
    const typeId = head === 'trigger' ? r.objectTypeId : r.subjectTypeId
    const t = db.get('objectTypeDef', typeId)
    const name = rest.join('.')
    if (name === '$display') return `${t?.displayName ?? ''}名称`
    if (name === '$id') return `${t?.displayName ?? ''}编号`
    if (name === '$type') return '对象类型'
    return propLabel(typeId, name)
  }
  if (head === 'fn') {
    const eff = asList(r.effects).find((e) => e.type === 'RUN_FUNCTION' && e.as === rest[0])
    const fnName = eff ? db.findOne('functionDef', (f) => f.apiName === eff.function)?.displayName ?? eff.function : rest[0]
    // 函数结果里的哪一项：规则声明了 label 就用中文名，否则显示路径
    return `「${fnName}」的${label || ' ' + rest.slice(1).join('.')}`
  }
  if (head === 'today') return '今天'
  return path
}

function templateLabel(tpl, r) {
  return String(tpl).replace(PLACEHOLDER, (_, path) => `〔${pathLabel(path, r)}〕`)
}

export function listRules(scope = null) {
  return db
    .all('automationRule')
    .filter((r) => ruleInScope(scope, r))
    .sort((a, b) => a.id - b.id)
    .map(ruleView)
}

export function setEnabled(apiName, enabled) {
  const r = db.findOne('automationRule', (x) => x.apiName === apiName)
  if (!r) throw new BizError('自动化规则不存在: ' + apiName)
  db.update('automationRule', r.id, { enabled: enabled === true })
  return ruleView(db.get('automationRule', r.id))
}

function objectRef(typeId, ontologyId) {
  const t = typeId == null ? null : db.get('objectTypeDef', typeId)
  const o = t ? db.findOne('ontObject', (x) => x.objectTypeId === t.id && x.ontologyId === ontologyId) : null
  return {
    object_type: t?.apiName ?? null,
    object_type_display: t?.displayName ?? null,
    ontology_id: ontologyId,
    display: o ? displayOf(t, o) : ontologyId,
    exists: !!o,
  }
}

export function todoView(t) {
  const rule = db.get('automationRule', t.ruleId)
  let suggestion = null
  if (t.suggestion?.action) {
    const a = db.findOne('actionTypeDef', (d) => d.apiName === t.suggestion.action)
    suggestion = { action: t.suggestion.action, params: db.clone(t.suggestion.params) || {}, action_def: a ? describeAction(a) : null }
  }
  return {
    id: t.id,
    rule: t.ruleApiName,
    rule_display: rule?.displayName ?? t.ruleApiName,
    title: t.title,
    detail: t.detail ?? null,
    priority: t.priority,
    assignee: t.assignee ?? null,
    status: t.status,
    subject: objectRef(t.subjectTypeId, t.subjectOntologyId),
    trigger: t.triggerTypeId === t.subjectTypeId && t.triggerOntologyId === t.subjectOntologyId ? null : objectRef(t.triggerTypeId, t.triggerOntologyId),
    suggestion,
    evidence: db.clone(t.evidence) || [],
    trigger_count: t.triggerCount || 1,
    created_at: t.createdAt,
    last_triggered_at: t.lastTriggeredAt ?? t.createdAt,
    resolved_at: t.resolvedAt ?? null,
    resolved_by: t.resolvedBy ?? null,
    resolution: db.clone(t.resolution) ?? null,
  }
}

const PRIORITY_RANK = { HIGH: 0, MEDIUM: 1, LOW: 2 }

/** status：OPEN（默认）/ DONE / DISMISSED / ALL。未处理的按优先级、再按最近触发排；已处理的按处理时间倒序 */
export function listTodos(status = 'OPEN', scope = null) {
  const s = isBlank(status) ? 'OPEN' : String(status)
  if (s !== 'ALL' && !TODO_STATUSES.includes(s)) throw new BizError('status 只能是 OPEN / DONE / DISMISSED / ALL')
  const rows = db.all('todo').filter((t) => (s === 'ALL' || t.status === s) && todoInScope(scope, t))
  const time = (t) => (t.status === 'OPEN' ? t.lastTriggeredAt ?? t.createdAt : t.resolvedAt ?? t.updatedAt) || ''
  rows.sort(
    (a, b) =>
      (a.status === 'OPEN' ? 0 : 1) - (b.status === 'OPEN' ? 0 : 1) ||
      (a.status === 'OPEN' ? (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) : 0) ||
      (time(a) < time(b) ? 1 : time(a) > time(b) ? -1 : b.id - a.id)
  )
  return rows.map(todoView)
}

export function todoSummary(scope = null) {
  const open = db.all('todo').filter((t) => t.status === 'OPEN' && todoInScope(scope, t))
  return { open: open.length, high: open.filter((t) => t.priority === 'HIGH').length }
}

export function listRuns(apiName, limit, scope = null) {
  const ruleIds = new Set(db.all('automationRule').filter((r) => ruleInScope(scope, r)).map((r) => r.id))
  return db
    .all('automationRun')
    .filter((r) => (apiName == null || r.ruleApiName === apiName) && (!scope || ruleIds.has(r.ruleId)))
    .sort((a, b) => b.id - a.id)
    .slice(0, limit)
    .map((r) => ({
      id: r.id,
      rule: r.ruleApiName,
      rule_display: db.get('automationRule', r.ruleId)?.displayName ?? r.ruleApiName,
      reason: r.reason,
      started_at: r.startedAt,
      finished_at: r.finishedAt,
      evaluated: r.evaluated,
      fired: r.fired,
      todos_created: r.todosCreated,
      todos_updated: r.todosUpdated,
      actions: r.actions,
      errors: db.clone(r.errors) || [],
      fired_for: db.clone(r.firedFor) || [],
    }))
}

/* ---------------- 路由 ---------------- */

route('GET', '/api/automations', ({ scope }) => listRules(scope))
route('POST', '/api/automations', ({ body, scope }) => createRule(isMap(body) ? body : {}, scope?.code ?? null))
route('DELETE', '/api/automations/:apiName', ({ params }) => deleteRule(params.apiName))
route('PUT', '/api/automations/:apiName/enabled', ({ params, body }) => setEnabled(params.apiName, body?.enabled === true))
/** 立即运行：body.api_name 给定时只跑这一条（停用的也能试跑），否则跑全部启用的 */
route('POST', '/api/automations/run', ({ body }) =>
  runRules({ reason: 'manual', apiName: isBlank(body?.api_name) ? null : String(body.api_name) })
)
route('GET', '/api/automation-runs', ({ query, scope }) => {
  const limit = query.limit == null ? 50 : Math.max(1, Math.min(200, parseInt(String(query.limit), 10) || 50))
  return listRuns(isBlank(query.rule) ? null : String(query.rule), limit, scope)
})
route('GET', '/api/todos', ({ query, scope }) => listTodos(query.status == null ? 'OPEN' : String(query.status), scope))
route('GET', '/api/todos/summary', ({ scope }) => todoSummary(scope))
route('POST', '/api/todos/:id/adopt', ({ params, body }) =>
  adoptTodo(params.id, isMap(body?.params) ? body.params : null, body?.performed_by == null ? 'FDE' : String(body.performed_by))
)
route('POST', '/api/todos/:id/close', ({ params, body }) =>
  closeTodo(params.id, body?.status == null ? null : String(body.status), body?.note, body?.performed_by == null ? 'FDE' : String(body.performed_by))
)
