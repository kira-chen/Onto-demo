/**
 * 动作层执行引擎（对应 ActionService + ActionController）。
 *
 * 把「对本体对象做一件事」收敛成统一流程：取目标对象 → 前置校验 → 施加副作用 → 落审计 →
 * （可配置的）回写源系统。目标可以是单个 ontology_id、一批 id，或一个对象集求解结果。
 *
 * 回写口径与后端一致：effect.writeback=true 且目标属性带 writeClass 时启用；demo 的 mock 源只读，
 * 后端不做真实写回、仅记录意图，这里 1:1 镜像。
 *
 * 2026-10-19（T1，仅本地数据层）：
 *  - 副作用新增 CREATE_OBJECT：在另一个对象类型上新建对象（平台自铸主键），赋值可取参数 / 目标对象属性 / 字面量 / today；
 *  - 动作可声明 params_from：执行前先跑一个函数（以目标对象为输入），把函数输出映射成缺省参数——函数的「判断」直接喂给动作的「处置」；
 *  - 参数可带 options 供页面做下拉；审计可按动作查询（GET /api/ontology-edits）。
 */
import { BizError, db } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'
import { resolveGroups } from './objectSet'
import { execute as executeFunction } from './functionLayer'

/** 对应 Java String.valueOf：null/undefined → "null" */
import { asList, asMap, isBlank, isMap, objectOf, propByApiName, sv, typeByApiName } from '../shared/repo'

// ---------- 查询 ----------

/** @param scope 可选：只列当前场景包的动作（见 shared/scope.js） */
export function list(objectTypeApiName, scope = null) {
  let defs
  if (objectTypeApiName == null || isBlank(objectTypeApiName)) {
    defs = db.all('actionTypeDef')
  } else {
    const type = typeByApiName(objectTypeApiName)
    defs = db.find('actionTypeDef', (d) => d.objectTypeId === type.id).sort((a, b) => a.id - b.id)
  }
  return defs.filter((d) => inScope.actionDef(scope, d)).map(describe)
}

export function describe(d) {
  const m = { api_name: d.apiName, display_name: d.displayName }
  const t = db.get('objectTypeDef', d.objectTypeId)
  if (t) {
    m.object_type = t.apiName
    m.object_type_display = t.displayName
  }
  m.description = d.description ?? null
  m.params = db.clone(d.params) ?? null
  m.rules = db.clone(d.rules) ?? null
  m.effect = db.clone(d.effect) ?? null
  m.params_from = db.clone(d.paramsFrom) ?? null
  // 页面上用中文名展示：要改 / 新建的对象、字段，参数来源函数
  const target = d.effect?.type === 'CREATE_OBJECT' ? db.findOne('objectTypeDef', (x) => x.apiName === d.effect.target_type) : t
  m.target_display = target?.displayName ?? null
  m.labels = Object.fromEntries(
    [...db.find('propertyDef', (x) => x.objectTypeId === t?.id), ...(target && target !== t ? db.find('propertyDef', (x) => x.objectTypeId === target.id) : [])].map((p) => [p.apiName, p.displayName])
  )
  if (d.paramsFrom?.function) m.params_from_display = db.findOne('functionDef', (f) => f.apiName === d.paramsFrom.function)?.displayName ?? d.paramsFrom.function
  m.status = d.status
  // 场景包自带的不能在页面上删；用户自建的（AI 新建 / 页面新建）可以
  m.builtin = declaredByAnyPackage(d.apiName)
  return m
}

function declaredByAnyPackage(apiName) {
  return db.scenarios.list().some((item) => asList(db.scenarios.get(item.code)?.action_types).some((a) => a?.api_name === apiName))
}

// ---------- 声明校验与新建（2026-10-21，AI 场景函数试点：动作可在页面上新建） ----------

const API_NAME = /^[A-Za-z][A-Za-z0-9_]*$/
const PARAM_TYPES = new Set(['STRING', 'INT', 'DECIMAL', 'DATE', 'BOOL'])
const RULE_OPS = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte'])

/**
 * 校验一份动作声明（场景包 action_types[] 同结构）并归一成 actionTypeDef 行字段。
 * 引用的对象类型、字段、参数、函数都必须存在；副作用只支持 SET_PROPERTY / CREATE_OBJECT。
 */
export function normalizeActionDecl(decl, typeLookup = (n) => db.findOne('objectTypeDef', (x) => x.apiName === n)) {
  if (!isMap(decl) || isBlank(decl.api_name)) throw new BizError('动作声明缺少 api_name')
  const apiName = String(decl.api_name).trim()
  if (!API_NAME.test(apiName)) throw new BizError('动作 api_name 只能是字母开头的字母数字下划线: ' + apiName)
  const where = `动作 ${apiName}`
  if (isBlank(decl.display_name)) throw new BizError(`${where} 缺少 display_name`)
  const type = isBlank(decl.object_type) ? null : typeLookup(String(decl.object_type))
  if (!type) throw new BizError(`${where} 的作用业务对象不存在: ${decl.object_type}`)
  const propOf = (t, name) => propByApiName(t.id, String(name))

  const names = new Set()
  const params = asList(decl.params).map((pObj) => {
    const p = asMap(pObj)
    const name = isBlank(p.name) ? '' : String(p.name).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new BizError(`${where} 的参数名不合法: ${p.name}`)
    if (names.has(name)) throw new BizError(`${where} 的参数名重复: ${name}`)
    names.add(name)
    const dataType = p.data_type == null ? 'STRING' : String(p.data_type)
    if (!PARAM_TYPES.has(dataType)) throw new BizError(`${where} 参数 ${name} 的类型不支持: ${dataType}`)
    const out = { name, label: isBlank(p.label) ? name : String(p.label), data_type: dataType, required: p.required === true }
    if (p.options != null) {
      out.options = asList(p.options).map((o) => {
        const m = asMap(o)
        if (m.value == null) throw new BizError(`${where} 参数 ${name} 的可选项缺少 value`)
        return { value: String(m.value), label: isBlank(m.label) ? String(m.value) : String(m.label) }
      })
      if (!out.options.length) delete out.options
    }
    return out
  })

  const operandOk = (ref) => {
    const s = String(ref ?? '')
    if (s.startsWith('param:')) return names.has(s.slice(6))
    if (s.startsWith('prop:')) return !!propOf(type, s.slice(5))
    return true
  }
  const rules = asList(decl.rules).map((rObj) => {
    const r = asMap(rObj)
    if (!RULE_OPS.has(String(r.op))) throw new BizError(`${where} 的前置规则操作只能是 ${[...RULE_OPS].join(' / ')}`)
    if (!operandOk(r.left) || !operandOk(r.right)) throw new BizError(`${where} 的前置规则引用了不存在的参数或字段: ${r.left} ${r.op} ${r.right}`)
    if (isBlank(r.message)) throw new BizError(`${where} 的前置规则要写 message（不通过时给用户看的提示）`)
    return { left: String(r.left), op: String(r.op), right: r.right == null ? null : String(r.right), message: String(r.message) }
  })

  let paramsFrom = null
  if (decl.params_from != null) {
    const pf = asMap(decl.params_from)
    if (!db.findOne('functionDef', (f) => f.apiName === String(pf.function))) throw new BizError(`${where} 的 params_from 引用的函数不存在: ${pf.function}`)
    for (const k of Object.keys(asMap(pf.map))) if (!names.has(k)) throw new BizError(`${where} 的 params_from 映射了不存在的参数: ${k}`)
    paramsFrom = db.clone({ function: String(pf.function), ...(isBlank(pf.input) ? {} : { input: String(pf.input) }), map: asMap(pf.map) })
  }

  const effect = asMap(decl.effect)
  const effType = isBlank(effect.type) ? null : String(effect.type)
  if (effType !== 'SET_PROPERTY' && effType !== 'CREATE_OBJECT') throw new BizError(`${where} 的副作用只能是 SET_PROPERTY（改字段）或 CREATE_OBJECT（新建对象）`)
  const assignments = asList(effect.assignments)
  if (!assignments.length) throw new BizError(`${where} 的副作用没有写要改哪些字段（assignments）`)
  let target = type
  if (effType === 'CREATE_OBJECT') {
    target = isBlank(effect.target_type) ? null : typeLookup(String(effect.target_type))
    if (!target) throw new BizError(`${where} 要新建的业务对象不存在: ${effect.target_type}`)
  }
  for (const aObj of assignments) {
    const a = asMap(aObj)
    if (!propOf(target, a.prop)) throw new BizError(`${where} 要写的字段在 ${target.apiName} 上不存在: ${a.prop}`)
    const notWritable = writableProblem(propOf(target, a.prop))
    if (notWritable) throw new BizError(`${where}：${notWritable}`)
    const sources = ['from_param', 'from_prop', 'value'].filter((k) => k in a)
    if (effType === 'SET_PROPERTY' && 'from_prop' in a) throw new BizError(`${where} 改字段的取值只能是 from_param（取参数）或 value（固定值）`)
    if (sources.length !== 1) throw new BizError(`${where} 字段 ${a.prop} 的取值来源只能写 from_param / from_prop / value 其中一个`)
    if ('from_param' in a && !names.has(String(a.from_param))) throw new BizError(`${where} 字段 ${a.prop} 取的参数不存在: ${a.from_param}`)
    if ('from_prop' in a && String(a.from_prop) !== '$id' && !propOf(type, a.from_prop)) throw new BizError(`${where} 字段 ${a.prop} 取的 ${type.apiName} 字段不存在: ${a.from_prop}`)
    // 码值字段只能写码表里的码：固定值要在码表里，取参数时参数须给出 options 且都在码表里（防止把说明文字写进状态字段）
    const codeMap = propOf(target, a.prop).transformConfig?.code_map
    if (isMap(codeMap) && Object.keys(codeMap).length) {
      const codes = Object.keys(codeMap)
      const label = `${where} 字段 ${a.prop} 是码值字段（可选：${codes.map((c) => `${c}=${codeMap[c]}`).join('、')}）`
      if ('value' in a && !codes.includes(String(a.value))) throw new BizError(`${label}，不能写 ${a.value}`)
      if ('from_param' in a) {
        const p = params.find((x) => x.name === String(a.from_param))
        if (!p.options || p.options.some((o) => !codes.includes(o.value))) throw new BizError(`${label}，参数 ${p.name} 要给 options 且只能取码表里的码`)
      }
    }
  }
  return {
    apiName,
    displayName: String(decl.display_name),
    objectTypeId: type.id,
    description: isBlank(decl.description) ? null : String(decl.description),
    params,
    rules,
    effect: db.clone({ ...effect, type: effType }),
    paramsFrom,
  }
}

/** 页面 / AI 新建动作 */
export function createAction(decl) {
  const row = normalizeActionDecl(decl)
  if (db.findOne('actionTypeDef', (x) => x.apiName === row.apiName)) throw new BizError('动作已存在: ' + row.apiName)
  return describe(db.insert('actionTypeDef', { ...row, status: 'ACTIVE', createdBy: 'USER' }))
}

/** 删除用户自建的动作；执行留痕保留但解除引用。场景包自带的不能删 */
export function removeAction(apiName) {
  const d = db.findOne('actionTypeDef', (x) => x.apiName === apiName)
  if (!d) throw new BizError('动作不存在: ' + apiName)
  if (declaredByAnyPackage(apiName)) throw new BizError('这是场景包自带的动作，不能删除')
  const usedBy = db.find('automationRule', (r) => asList(r.effects).some((e) => e.action === apiName || e.suggestion?.action === apiName))
  if (usedBy.length) throw new BizError(`自动化规则「${usedBy.map((r) => r.displayName).join('、')}」在用这个动作，先删掉规则`)
  for (const e of db.find('ontologyEdit', (x) => x.actionTypeId === d.id)) e.actionTypeId = null
  db.remove('actionTypeDef', d.id)
  return { removed: apiName }
}

/** findByObjectTypeIdAndOntologyIdOrderByCreatedAtDesc */
export function editsOf(typeApiName, ontologyId) {
  const type = typeByApiName(typeApiName)
  return db
    .find('ontologyEdit', (e) => e.objectTypeId === type.id && e.ontologyId === ontologyId)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id - a.id))
    .map(editView)
}

// ---------- 执行 ----------

/**
 * 执行动作。
 * @param targets   目标对象 ontology_id 列表（与 objectSet 二选一，都给则合并）
 * @param objectSet 对象集定义（可选），求解出的对象须与动作绑定的类型一致
 */
export async function apply(actionApiName, targets, objectSet, params, performedBy, roleCode) {
  const def = db.findOne('actionTypeDef', (d) => d.apiName === actionApiName)
  if (!def) throw new BizError('动作不存在: ' + actionApiName)
  if (def.status !== 'ACTIVE') throw new BizError('动作已停用: ' + actionApiName)
  params = normalizeOptionParams(def, params)
  const type = db.get('objectTypeDef', def.objectTypeId)
  if (!type) throw new BizError('动作绑定的业务对象不存在')

  const ids = []
  if (targets != null) ids.push(...targets)
  if (objectSet != null && Object.keys(objectSet).length) {
    // 动作只能作用在单一类型上：跨类型（多态）集合先明确拒绝，而不是悄悄取第一组
    const resolved = resolveGroups(objectSet)
    if (resolved.groups.length > 1) {
      const names = resolved.groups.map((g) => g.type.apiName).join('、')
      throw new BizError(`对象集跨多个类型（${names}），动作只能作用在 ${type.apiName} 上，请先收窄类型`)
    }
    const set = resolved.groups[0]
    if (!set) throw new BizError('对象集求解结果为空')
    if (set.type.id !== type.id) {
      throw new BizError('对象集类型 ' + set.type.apiName + ' 与动作绑定的 ' + type.apiName + ' 不一致')
    }
    ids.push(...set.ontologyIds)
  }
  if (!ids.length) throw new BizError('没有指定动作作用的对象（targets 或 object_set 至少给一个）')

  // 声明了 params_from 时，必填校验推迟到逐对象补齐参数之后
  if (def.paramsFrom == null) validateParamsPresent(def, params)

  const results = []
  let ok = 0
  for (const id of [...new Set(ids)]) {
    const r = await applyToOne(def, type, id, params, performedBy, roleCode)
    if (r.ok === true) ok++
    results.push(r)
  }
  return {
    action: actionApiName,
    total: results.length,
    succeeded: ok,
    failed: results.length - ok,
    results,
  }
}

async function applyToOne(def, type, ontologyId, inputParams, performedBy, roleCode) {
  const r = { ontology_id: ontologyId }
  const obj = objectOf(type.id, ontologyId)
  if (!obj) {
    r.ok = false
    r.error = '对象不存在: ' + ontologyId
    return r
  }
  if (!obj.props) obj.props = {}

  // 0. 参数来自函数：先跑函数，把输出映射成缺省参数（调用方显式传的参数优先）。
  //    跑函数之前先过一遍只看对象字段的前置规则——缺陷已关闭这类情况应直接按规则拒绝，而不是报「缺参数」
  let params = inputParams || {}
  if (def.paramsFrom != null) {
    const early = firstViolation(def, obj.props, params, true)
    if (early != null) {
      r.ok = false
      r.error = early
      return r
    }
    try {
      const filled = await fillParamsFromFunction(def, ontologyId, params, roleCode)
      params = filled.params
      if (filled.used) r.params_from_function = filled.used
    } catch (e) {
      r.ok = false
      r.error = '按函数补参数失败: ' + (e?.message || e)
      return r
    }
    try {
      validateParamsPresent(def, params)
    } catch (e) {
      r.ok = false
      r.error = e?.message || String(e)
      return r
    }
  }
  r.params = db.clone(params)

  // 1. 前置校验：规则不通过则整条动作对该对象失败（不产生编辑、不留痕）
  const violation = firstViolation(def, obj.props, params)
  if (violation != null) {
    r.ok = false
    r.error = violation
    return r
  }

  // 2. 施加副作用 + 计算前后快照
  const effect = def.effect
  const effType = effect == null ? null : sv(effect.type)
  if (effType === 'CREATE_OBJECT') return createObjectEffect(def, type, obj, effect, params, performedBy, r)
  if (effType !== 'SET_PROPERTY') {
    r.ok = false
    r.error = '暂不支持的副作用类型: ' + sv(effType)
    return r
  }
  const before = {}
  const after = {}
  const touched = []
  for (const aObj of asList(effect.assignments)) {
    const a = asMap(aObj)
    const prop = sv(a.prop)
    const pd = db.findOne('propertyDef', (p) => p.objectTypeId === type.id && p.apiName === prop)
    if (!pd) throw new BizError('动作要改的字段不存在: ' + prop)
    const notWritable = writableProblem(pd)
    if (notWritable) {
      r.ok = false
      r.error = notWritable
      return r
    }
    // 取参数，或写固定值（2026-10-21：如「关闭」= 状态写死为已关闭码，只让人填原因）
    const newVal = 'value' in a && !('from_param' in a) ? (a.value === '$today' ? today() : db.clone(a.value)) : db.clone((params || {})[sv(a.from_param)]) ?? null
    before[prop] = db.clone(obj.props[prop]) ?? null
    after[prop] = newVal
    touched.push(pd)
  }

  // 3. 先回写源系统，成功了才改业务对象（对齐官方 Action 的 writeback：外部失败则本体不变）
  let writeback
  try {
    writeback = writeBackUpdate(type, ontologyId, touched, after)
  } catch (e) {
    r.ok = false
    r.error = '回写源系统失败，业务对象没有改动：' + (e?.message || e)
    return r
  }
  for (const [k, v] of Object.entries(after)) obj.props[k] = v
  // ontObject 无 updatedAt 列；props 已就地修改，推进数据版本让读时缓存作废
  db.touch()

  // 4. 审计留痕
  const edit = db.insert('ontologyEdit', {
    actionTypeId: def.id,
    actionApiName: def.apiName,
    objectTypeId: type.id,
    ontologyId,
    params: db.clone(params) ?? null,
    before: db.clone(before),
    after: db.clone(after),
    writeback: db.clone(writeback),
    performedBy,
  })

  r.ok = true
  r.before = before
  r.after = after
  r.labels = labelsOf(type.id, before, after)
  r.writeback = writeback
  r.edit_id = edit.id
  return r
}

/**
 * params_from：{ function: 'defectWorkOrderAdvice', input: 'defect_id', map: { order_type: 'result.suggested_order.order_type', … } }
 * input 省略时取该函数第一个 OBJECT_ID 输入。只补调用方没传的参数。
 */
async function fillParamsFromFunction(def, ontologyId, params, roleCode) {
  const pf = asMap(def.paramsFrom)
  const fnName = sv(pf.function)
  const fnDef = db.findOne('functionDef', (f) => f.apiName === fnName)
  if (!fnDef) throw new BizError('params_from 引用的函数不存在: ' + fnName)
  const inputName = !isBlank(pf.input) ? sv(pf.input) : asList(fnDef.inputs).find((i) => i.type === 'OBJECT_ID')?.name
  if (!inputName) throw new BizError(`函数 ${fnName} 没有对象输入，不能按目标对象补参数`)
  const map = asMap(pf.map)
  const missing = Object.keys(map).filter((k) => params[k] == null || isBlank(sv(params[k])))
  if (!missing.length) return { params, used: null }
  const run = await executeFunction(fnName, { [inputName]: ontologyId }, roleCode, 'ACTION', 1)
  const out = { ...params }
  const picked = {}
  for (const k of missing) {
    const v = pathGet(run.output, sv(map[k]))
    if (v != null) {
      out[k] = db.clone(v)
      picked[k] = out[k]
    }
  }
  return { params: out, used: { function: fnName, summary: run.output?.summary ?? null, picked } }
}

function pathGet(root, path) {
  let cur = root
  for (const seg of String(path).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[seg]
  }
  return cur
}

/**
 * CREATE_OBJECT：{ type:'CREATE_OBJECT', target_type:'WorkOrder', id_prefix:'WO-', assignments:[{prop, from_param|from_prop|value}], writeback }
 * 赋值来源：from_param 取入参、from_prop 取目标对象属性（"$id" = 目标对象的主键）、value 字面量（"$today" = 今天）。
 * 新对象主键由平台自铸（前缀 + 序号），落审计时 before 为空、after 为新对象全部属性，并记 created_ontology_id。
 */
function createObjectEffect(def, type, obj, effect, params, performedBy, r) {
  const targetName = sv(effect.target_type)
  const target = db.findOne('objectTypeDef', (t) => t.apiName === targetName)
  if (!target) throw new BizError('动作要新建的业务对象不存在: ' + targetName)
  const props = {}
  for (const aObj of asList(effect.assignments)) {
    const a = asMap(aObj)
    const prop = sv(a.prop)
    const pd = db.findOne('propertyDef', (p) => p.objectTypeId === target.id && p.apiName === prop)
    if (!pd) throw new BizError(`动作要写的字段在 ${targetName} 上不存在: ${prop}`)
    let v
    if ('from_param' in a) v = params[sv(a.from_param)]
    else if ('from_prop' in a) v = sv(a.from_prop) === '$id' ? obj.ontologyId : obj.props[sv(a.from_prop)]
    else if ('value' in a) v = a.value === '$today' ? today() : a.value
    props[prop] = v == null ? null : db.clone(v)
  }
  const prefix = isBlank(effect.id_prefix) ? (isBlank(target.pkPrefix) ? 'NEW-' : sv(target.pkPrefix)) : sv(effect.id_prefix)
  const ontologyId = mintId(target, prefix)
  // 先在目标对象的主表里插入一行，成功了才新建业务对象；之后同步读到这一行，按主键对上同一个对象
  let writeback
  try {
    writeback = writeBackInsert(target, ontologyId, props)
  } catch (e) {
    r.ok = false
    r.error = '回写源系统失败，没有新建：' + (e?.message || e)
    return r
  }
  db.insert('ontObject', { objectTypeId: target.id, ontologyId, props, syncedAt: null, createdBy: performedBy })
  const edit = db.insert('ontologyEdit', {
    actionTypeId: def.id,
    actionApiName: def.apiName,
    objectTypeId: type.id,
    ontologyId: obj.ontologyId,
    params: db.clone(params) ?? null,
    before: {},
    after: db.clone(props),
    createdObjectTypeId: target.id,
    createdOntologyId: ontologyId,
    writeback: db.clone(writeback),
    performedBy,
  })
  r.ok = true
  r.before = {}
  r.after = props
  r.labels = labelsOf(target.id, props)
  r.created = { object_type: target.apiName, object_type_display: target.displayName, ontology_id: ontologyId }
  r.writeback = writeback
  r.edit_id = edit.id
  return r
}

/** 自铸主键：前缀 + 当天日期 + 当天内序号（如 WO-20261019-001） */
function mintId(target, prefix) {
  const d = today().replace(/-/g, '')
  const base = `${prefix}${d}-`
  let n = db.count('ontObject', (o) => o.objectTypeId === target.id && String(o.ontologyId).startsWith(base)) + 1
  let id = base + String(n).padStart(3, '0')
  while (objectOf(target.id, id)) id = base + String(++n).padStart(3, '0')
  return id
}

function today() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/* ---------- 回写源系统（2026-11-26）：动作改数据，先写回第三方系统，成功了才改业务对象 ---------- */

const idEq = (x, y) => x != null && y != null && Number(x) === Number(y)

/**
 * 动作能改的只有「数据管道」字段（来自源表某一列）：实时获取、自动计算、函数算出都是只读的；
 * 按叫法对照算出的外键也不能直接改（它跟着源列和对照走）。
 * @returns 不能改时的提示；能改返回 null
 */
export function writableProblem(pd) {
  const name = `「${pd.displayName || pd.apiName}」`
  if (pd.mode === 'VIRTUAL') return `${name}是实时获取的，只读，不能用动作改`
  if (pd.mode === 'DERIVED' || pd.mode === 'FUNCTION') return `${name}是算出来的，只读，不能用动作改`
  if (pd.lookupConfig != null) return `${name}是按叫法对照算出的编号，不能直接改；要改请改它依据的那一列`
  if (pd.sourceSystemId == null || isBlank(pd.sourceField)) return `${name}没有对应的源表列，改了无法回写源系统`
  return null
}

/** 某类对象从某个源系统取数的那张表：{ source, collection, keyField(认人列), task } */
function tableOf(type, sourceSystemId) {
  const source = db.get('sourceSystem', sourceSystemId)
  const task = db.findOne('syncTask', (t) => idEq(t.objectTypeId, type.id) && idEq(t.sourceSystemId, sourceSystemId))
  const cfg = task?.config || {}
  if (!source || !cfg.collection) throw new BizError(`「${type.displayName}」在 ${source?.name ?? '该系统'} 没有接入的源表`)
  if (source.status === 'DISABLED') throw new BizError(`源系统「${source.name}」已停用`)
  return { source, collection: sv(cfg.collection), keyField: cfg.record_key_field == null ? null : sv(cfg.record_key_field) }
}

const isMainOf = (type, sourceSystemId) => type.pkStrategy === 'BORROW' && idEq(type.pkSourceSystemId, sourceSystemId)

/** 源表变更时间列按原有写法写入当前时间（保证增量同步读得到这一行） */
function stampChange(records, changeField) {
  if (!changeField) return null
  const sample = records.map((r) => r[changeField]).find((v) => v != null && String(v) !== '')
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  const ymd = [d.getFullYear(), p(d.getMonth() + 1), p(d.getDate())]
  const hms = [p(d.getHours()), p(d.getMinutes()), p(d.getSeconds())]
  if (sample != null && /^\d{14}$/.test(String(sample))) return ymd.join('') + hms.join('')
  if (sample != null && /^\d{8}$/.test(String(sample))) return ymd.join('')
  if (sample != null && String(sample).includes('/')) return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${p(d.getMinutes())}`
  return `${ymd.join('-')} ${hms.join(':')}`
}

/** 改字段：按字段来源分到各自的源表，找到这个对象对应的行改掉 */
function writeBackUpdate(type, ontologyId, touched, after) {
  const bySystem = new Map()
  for (const pd of touched) {
    if (!bySystem.has(pd.sourceSystemId)) bySystem.set(pd.sourceSystemId, [])
    bySystem.get(pd.sourceSystemId).push(pd)
  }
  const done = []
  for (const [sysId, pds] of bySystem) {
    const t = tableOf(type, sysId)
    const changeField = db.mock.changeField(t.source.code, t.collection)
    // 这个对象在这张表里是哪几行：主表按主键列；其他表按认人列的值（已认定的叫法）
    let match
    if (isMainOf(type, sysId)) {
      const pk = sv(type.pkSourceField)
      match = (r) => sv(r[pk] ?? '') === ontologyId
    } else {
      const keys = new Set(
        db.find('entityAlias', (a) => idEq(a.objectTypeId, type.id) && a.ontologyId === ontologyId && a.aliasSystem === t.source.code).map((a) => sv(a.aliasValue))
      )
      match = (r) => t.keyField != null && keys.has(sv(r[t.keyField] ?? '').trim())
    }
    const rowKey = db.mock.keyField(t.source.code, t.collection)
    const rows = db.mock.writeRecords(t.source.code, t.collection, (records) => {
      const hit = records.filter(match)
      if (!hit.length) throw new BizError(`${t.source.name} 的 ${t.collection} 表里找不到这条数据`)
      const stamp = stampChange(records, changeField)
      for (const r of hit) {
        for (const pd of pds) r[pd.sourceField] = db.clone(after[pd.apiName]) ?? null
        if (stamp) r[changeField] = stamp
      }
      return hit.map((r) => sv(r[rowKey] ?? ''))
    })
    done.push({ system: t.source.name, collection: t.collection, rows, fields: pds.map((pd) => pd.sourceField), names: pds.map((pd) => pd.displayName) })
  }
  return { attempted: true, ok: true, targets: done, detail: done.map((x) => `已回写 ${x.system}（${x.rows.join('、')}）：${x.names.join('、')}`).join('；') }
}

/** 新建对象：在目标对象的主表里插入一行（主键列 = 新编号，其余按字段对应的列填） */
function writeBackInsert(target, ontologyId, props) {
  if (target.pkStrategy !== 'BORROW' || target.pkSourceSystemId == null) throw new BizError(`「${target.displayName}」没有主表，无法写入源系统`)
  const t = tableOf(target, target.pkSourceSystemId)
  const row = { [sv(target.pkSourceField)]: ontologyId }
  const pds = db.find('propertyDef', (p) => idEq(p.objectTypeId, target.id))
  for (const pd of pds) {
    if (!(pd.apiName in props)) continue
    const problem = writableProblem(pd)
    if (problem) throw new BizError(problem)
    if (!idEq(pd.sourceSystemId, target.pkSourceSystemId)) throw new BizError(`「${pd.displayName}」来自另一个源系统，新建时写不进主表`)
    row[pd.sourceField] = db.clone(props[pd.apiName]) ?? null
  }
  // 主表上的必填列没填，同步时这一行会被拦下：新建前就挡住
  for (const pd of pds) {
    if (pd.isRequired === true && idEq(pd.sourceSystemId, target.pkSourceSystemId) && !isBlank(pd.sourceField)) {
      const v = row[pd.sourceField]
      if (v == null || String(v).trim() === '') throw new BizError(`「${pd.displayName}」是必填，没有填`)
    }
  }
  const changeField = db.mock.changeField(t.source.code, t.collection)
  db.mock.writeRecords(t.source.code, t.collection, (records) => {
    const stamp = stampChange(records, changeField)
    if (stamp) row[changeField] = stamp
    records.push(row)
  })
  return { attempted: true, ok: true, targets: [{ system: t.source.name, collection: t.collection, rows: [ontologyId], fields: Object.keys(row) }], detail: `已回写 ${t.source.name}：新增一行（${ontologyId}）` }
}

/**
 * 有可选值的参数：传的是中文含义（如「检修中」）就换成对应代码（30）；
 * 传的既不是代码也不是含义，直接报错列出可选值，不让一个猜错的值落到数据上。
 */
function normalizeOptionParams(def, params) {
  const out = { ...(params || {}) }
  for (const pObj of asList(def.params)) {
    const p = asMap(pObj)
    const opts = asList(p.options)
    const name = sv(p.name)
    if (!opts.length || out[name] == null || isBlank(sv(out[name]))) continue
    const v = sv(out[name])
    if (opts.some((o) => sv(o.value) === v)) continue
    const hit = opts.find((o) => sv(o.label) === v)
    if (!hit) throw new BizError(`参数「${p.label || name}」只能是：${opts.map((o) => `${o.value}（${o.label}）`).join('、')}`)
    out[name] = sv(hit.value)
  }
  return out
}

// ---------- 校验 ----------

function validateParamsPresent(def, params) {
  for (const pObj of asList(def.params)) {
    const p = asMap(pObj)
    const required = p.required === true
    const name = sv(p.name)
    const v = params == null ? null : params[name]
    if (required && (v == null || isBlank(sv(v)))) {
      throw new BizError('缺少必填参数「' + ('label' in p ? p.label : name) + '」')
    }
  }
}

/**
 * 逐条评估前置规则，返回第一条不通过的提示；全通过返回 null。
 * skipParamRules=true 时跳过引用了尚未提供的参数的规则（参数稍后由函数补齐再复查）。
 */
function firstViolation(def, props, params, skipParamRules = false) {
  for (const rObj of asList(def.rules)) {
    const rule = asMap(rObj)
    if (skipParamRules) {
      const refs = [sv(rule.left), sv(rule.right)].filter((x) => x.startsWith('param:')).map((x) => x.slice(6))
      if (refs.some((name) => params == null || params[name] == null)) continue
    }
    const left = operand(sv(rule.left), props, params)
    const right = operand(sv(rule.right), props, params)
    const op = sv(rule.op)
    if (!compare(left, op, right)) {
      return sv('message' in rule ? rule.message : '未通过校验规则: ' + op)
    }
  }
  return null
}

/** 操作数取值：param:xxx 取入参、prop:xxx 取对象属性，其余按字面量 */
function operand(ref, props, params) {
  if (ref == null) return null
  if (ref.startsWith('param:')) return params == null ? null : params[ref.slice(6)] ?? null
  if (ref.startsWith('prop:')) return props[ref.slice(5)] ?? null
  return ref
}

/** 数值可比时按数值，否则按字符串（ISO 日期字典序即时间序） */
function compare(left, op, right) {
  const ln = num(left)
  const rn = num(right)
  let c
  if (ln != null && rn != null) {
    c = ln < rn ? -1 : ln > rn ? 1 : 0
  } else {
    const ls = sv(left)
    const rs = sv(right)
    c = ls < rs ? -1 : ls > rs ? 1 : 0
  }
  switch (op) {
    case 'eq':
      return sv(left) === sv(right)
    case 'ne':
      return sv(left) !== sv(right)
    case 'gt':
      return c > 0
    case 'gte':
      return c >= 0
    case 'lt':
      return c < 0
    case 'lte':
      return c <= 0
    default:
      throw new BizError('未知规则操作: ' + op)
  }
}

/** 对应 new BigDecimal(String.valueOf(v)) 能否解析 */
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/

function num(v) {
  if (v == null) return null
  const s = sv(v)
  return DECIMAL.test(s) ? Number(s) : null
}

/** 改前改后里的字段名 → 中文名（页面上显示「设备状态：运行 → 检修中」） */
function labelsOf(typeId, ...maps) {
  const out = {}
  for (const k of new Set(maps.flatMap((m) => Object.keys(m || {})))) {
    const p = db.findOne('propertyDef', (x) => x.objectTypeId === typeId && x.apiName === k)
    if (p) out[k] = p.displayName
  }
  return out
}

function editView(e) {
  const changedTypeId = e.createdObjectTypeId ?? e.objectTypeId
  const createdType = e.createdObjectTypeId ? db.get('objectTypeDef', e.createdObjectTypeId) : null
  return {
    labels: labelsOf(changedTypeId, e.before, e.after),
    id: e.id,
    action: e.actionApiName,
    ontology_id: e.ontologyId,
    params: db.clone(e.params) ?? null,
    before: db.clone(e.before) ?? null,
    after: db.clone(e.after) ?? null,
    writeback: db.clone(e.writeback) ?? null,
    created: e.createdOntologyId
      ? { object_type: createdType?.apiName ?? null, object_type_display: createdType?.displayName ?? null, ontology_id: e.createdOntologyId }
      : null,
    object_type: db.get('objectTypeDef', e.objectTypeId)?.apiName ?? null,
    object_type_display: db.get('objectTypeDef', e.objectTypeId)?.displayName ?? null,
    performed_by: e.performedBy ?? null,
    created_at: e.createdAt ?? null,
  }
}

/** 审计查询：按动作 / 对象类型过滤，倒序 */
export function listEdits(actionApiName, limit, scope = null) {
  let rows = db.all('ontologyEdit')
  if (actionApiName != null && !isBlank(actionApiName)) rows = rows.filter((e) => e.actionApiName === actionApiName)
  if (scope) rows = rows.filter((e) => inScope.typeId(scope, e.objectTypeId))
  return [...rows]
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id - a.id))
    .slice(0, limit)
    .map(editView)
}

/* ---------------- 路由（对应 ActionController） ---------------- */

route('POST', '/api/action-types', ({ body }) => createAction(isMap(body) ? body : {}))
route('DELETE', '/api/action-types/:apiName', ({ params }) => removeAction(params.apiName))

/** 可用动作清单，可按对象类型过滤 */
route('GET', '/api/action-types', ({ query, scope }) => list(query.objectType == null ? null : String(query.objectType), scope))

/**
 * 执行动作。入参 {targets:[ontology_id...], object_set:{...}, params:{...}, performed_by}。
 * targets 与 object_set 至少给一个。
 */
route('POST', '/api/actions/:apiName/apply', ({ params, body, role }) => {
  if (body == null) throw new BizError('请求体为空')
  const targets = Array.isArray(body.targets) ? body.targets.map(sv) : null
  const objectSet = asMapOrNull(body.object_set)
  const actionParams = asMapOrNull(body.params) || {}
  const performedBy = body.performed_by == null ? 'FDE' : String(body.performed_by)
  return apply(params.apiName, targets, objectSet, actionParams, performedBy, role)
})

/** 审计查询（仅本地数据层）：?action=&limit= */
route('GET', '/api/ontology-edits', ({ query, scope }) => {
  const limit = query.limit == null ? 50 : Math.max(1, Math.min(200, parseInt(String(query.limit), 10) || 50))
  return listEdits(query.action == null ? null : String(query.action), limit, scope)
})

/** 某对象的本体编辑历史（审计） */
route('GET', '/api/objects/:type/:ontologyId/edits', ({ params }) => editsOf(params.type, params.ontologyId))

function asMapOrNull(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v) ? v : null
}
