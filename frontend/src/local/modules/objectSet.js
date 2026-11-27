/**
 * Object Set —— 可组合的对象集合（对应 ObjectSetService + ObjectSetController）。
 *
 * 集合定义（递归 JSON）：
 *   基集：    {"type":"Customer","filter":[{"prop":"level","op":"eq","value":"A"}]}
 *   多态基集：{"interface":"Maintainable"}            —— 所有实现该接口的对象，跨类型
 *   穿越：    {"from":<集合>,"link":"orders"} 或 {"type":…,"path":["A.link","B.link"]}
 *   集合运算：{"op":"union|intersect|subtract","operands":[<集合>,<集合>]}
 *
 * demo 简化：求解在内存里做（数据量小）。
 *
 * 内部一律用**多类型集合**表示：{groups:[{type, ontologyIds}, …]}。
 * 单类型集合就是只有一组的特例；多态集合（按接口检索）天然是多组。
 * 这样接口集合可以和普通集合一样参与并/交/差与关系穿越（2026-09-23）。
 */
import { BizError, db } from '../db'
import { route } from '../router'
import { targetOf } from '../shared/linkResolver'
import { aggregates } from '../shared/derive'
import { canSee, resolveRole } from '../shared/accessPolicy'
import { renderSet } from './objectQuery'

/** 单次求解允许穿越的最大深度，防御环形关系定义 */
const MAX_DEPTH = 8
const MAX_PAGE_SIZE = 200

import { isMap, objectOf, objectsOfType, sv } from '../shared/repo'

/* ---------------- 多类型集合的内部表示 ---------------- */

/** 单类型 → 多类型集合 */
const oneGroup = (type, ontologyIds) => ({ groups: [{ type, ontologyIds }] })

/** 合并同类型分组，并去重（集合运算与穿越后都要做一次） */
function normalize(groups) {
  const byType = new Map()
  for (const g of groups) {
    if (!g || !g.type) continue
    const key = g.type.id
    if (!byType.has(key)) byType.set(key, { type: g.type, ids: new Set() })
    for (const id of g.ontologyIds) byType.get(key).ids.add(id)
  }
  return {
    groups: [...byType.values()]
      .filter((x) => x.ids.size > 0)
      .map((x) => ({ type: x.type, ontologyIds: [...x.ids] })),
  }
}

/**
 * 求解。返回单类型形态 {type, ontologyIds}（兼容既有调用方：ActionService、renderSet）；
 * 结果跨多个类型时返回 {groups:[…]}，调用方按 groups 分组渲染。
 */
export function resolveGroups(definition, role) {
  return resolveAt(definition, 0, role)
}

export function resolve(definition, role) {
  const set = resolveAt(definition, 0, role)
  if (set.groups.length === 1) return set.groups[0]
  if (set.groups.length === 0) throw new BizError('对象集求解结果为空，无法确定类型')
  return set
}

/**
 * 按接口检索（多态）：所有「实现了该接口」的对象，按具体类型分组。
 * 可带 filter，对每个实现类型分别过滤（字段不存在的类型自然过滤掉）。
 * @returns {groups:[{type, ontologyIds}]}
 */
function interfaceSet(def, role) {
  const name = sv(def.interface)
  const iface = db.findOne('interfaceType', (i) => i.apiName === name)
  if (!iface) throw new BizError('接口不存在: ' + name)
  const filters = Array.isArray(def.filter) ? def.filter : []
  const groups = []
  for (const impl of db.find('objectTypeInterface', (x) => x.interfaceId === iface.id)) {
    const type = db.get('objectTypeDef', impl.objectTypeId)
    if (!type) continue
    // 多态检索：某个实现类型上没有该字段时跳过该类型（而非报错），但不可筛选的字段仍要拦
    const names = new Set(db.find('propertyDef', (x) => x.objectTypeId === type.id).map((x) => x.apiName))
    if (!filters.every((f) => names.has(sv((f || {}).prop)))) continue
    assertFilterable(type, filters, role)
    const ids = []
    for (const o of objectsOfType(type.id)) {
      if (filters.every((f) => matches(o.props || {}, f || {}))) ids.push(o.ontologyId)
    }
    if (ids.length) groups.push({ type, ontologyIds: ids })
  }
  return { groups }
}

/** 对外保留：按接口检索并返回分组数组（控制器渲染多态结果时用） */
export function resolveByInterface(interfaceApiName) {
  return interfaceSet({ interface: interfaceApiName }).groups
}

function resolveAt(def, depth, role) {
  if (def == null || (isMap(def) && Object.keys(def).length === 0)) {
    throw new BizError('对象集定义为空')
  }
  if (!isMap(def)) throw new Error('对象集定义必须是对象')
  if (depth > MAX_DEPTH) {
    throw new BizError('对象集嵌套超过 ' + MAX_DEPTH + ' 层，请检查是否存在环形关系')
  }
  if (def.op != null) return combine(def, depth, role)
  if (def.path != null) return walkPath(def, depth, role)
  if (def.from != null) return traverse(def, depth, role)
  if (def.interface != null) return interfaceSet(def, role)
  return base(def, role)
}

/** 基集：按类型取全量，再按 filter 逐条过滤 */
/**
 * 过滤字段可用性校验：对象集的 filter 读的是落库值，所以
 *  - 字段名拼错        → 报错（否则静默返回空集）
 *  - VIRTUAL 属性      → 报错（从不落库，过滤永远不命中）
 *  - 含聚合的 DERIVED  → 报错（读取时才算，不落库）
 *  - 超出当前角色许可级 → 报错（否则 filter 成了绕过脱敏的取值预言机）
 * 把「静默的错误答案」换成「明确的报错」，这是本体查询的底线。
 */
function assertFilterable(type, filters, role) {
  for (const f of filters) {
    const name = sv((f || {}).prop)
    const p = db.findOne('propertyDef', (x) => x.objectTypeId === type.id && x.apiName === name)
    if (!p) {
      if (name.includes('.')) {
        const [linkName] = name.split('.')
        const link = db.findOne('linkDef', (l) => l.fromObjectTypeId === type.id && l.apiName === linkName)
        const toType = link ? db.get('objectTypeDef', link.toObjectTypeId) : null
        throw new BizError(
          `filter 不支持跨关系的字段「${name}」。要按关联对象筛选，请从对方类型出发再沿关系穿越回来` +
            (toType ? `：{"type":"${toType.apiName}","filter":[{"prop":"${name.slice(linkName.length + 1)}","op":"eq","value":"…"}],"path":["${type.apiName}.${linkName}"]}` : '')
        )
      }
      throw new BizError(`业务对象「${type.displayName || type.apiName}」没有字段: ${name}`)
    }
    if (p.mode === 'VIRTUAL') {
      throw new BizError(`字段「${p.displayName || name}」是实时获取的，不落库，不能用来筛选`)
    }
    if (p.mode === 'FUNCTION') {
      throw new BizError(`字段「${p.displayName || name}」是函数算出来的，不落库，不能用来筛选；要按它排序请直接调用该函数（如优先级排序）`)
    }
    if (p.mode === 'DERIVED' && aggregates(p.deriveFormula).length) {
      throw new BizError(
        `字段「${p.displayName || name}」是沿关系聚合算出来的，不落库，不能用来筛选；` +
          '可以改用关系穿越（from/link 或 path）表达'
      )
    }
    if (role != null && !canSee(role, p.sensitivity)) {
      throw new BizError(`没有权限用字段「${p.displayName || name}」筛选`)
    }
  }
}

function base(def, role) {
  const typeName = sv(def.type)
  const type = db.findOne('objectTypeDef', (t) => t.apiName === typeName)
  if (!type) throw new BizError('业务对象不存在: ' + typeName)
  const filters = Array.isArray(def.filter) ? def.filter : []
  assertFilterable(type, filters, role)
  const ids = new Set()
  for (const o of objectsOfType(type.id)) {
    if (filters.every((f) => matches(o.props || {}, f || {}))) ids.add(o.ontologyId)
  }
  return oneGroup(type, [...ids])
}

/** 关系穿越：把源集合沿一条 link 映射成目标集合（出边按 join_rule 正解，入边反向扫描） */
/**
 * 多级穿越简写（2026-09-21）：
 *   { "type": "Unit", "filter": [...], "path": ["Equipment.unit", "WorkOrder.equipment"] }
 * 等价于两层嵌套的 from/link，但不用手写嵌套 JSON。
 * path 每一段是关系名，可写成「类型.关系」限定同名关系（如 WorkOrder.equipment）。
 */
function walkPath(def, depth, role) {
  const steps = Array.isArray(def.path) ? def.path : [def.path]
  if (!steps.length) throw new BizError('path 至少要有一段关系名')
  if (steps.length > MAX_DEPTH) {
    throw new BizError('path 超过 ' + MAX_DEPTH + ' 段，请检查是否存在环形关系')
  }
  // 起点：除 path 外的其余字段构成基集定义（可以是 {type:…} 也可以是 {interface:…}）
  const { path, ...startDef } = def
  // {from:X, path:[…]} 视为「从 X 求解出的集合」作起点；若 from 同时缺 link 会在 traverse 里报错
  if (startDef.from != null && startDef.link == null) {
    let cur = resolveAt(startDef.from, depth + 1, role)
    for (const step of steps) cur = stepLink(cur, sv(step))
    return cur
  }
  let cur = resolveAt(startDef, depth + 1, role)
  for (const step of steps) {
    cur = stepLink(cur, sv(step))
  }
  return cur
}

/**
 * 走一步关系。step 形如 "orders" 或 "WorkOrder.equipment"（后者限定对方类型，消除同名歧义）。
 * 多态集合（多个类型）逐组穿越；某个类型上没有这条关系时跳过该组，
 * 全部组都没有才报错 —— 否则「所有可维护资产 → 工单」这类问题无法表达。
 */
function stepLink(from, step) {
  const dot = step.lastIndexOf('.')
  const qualifier = dot < 0 ? null : step.slice(0, dot)
  const linkName = dot < 0 ? step : step.slice(dot + 1)
  const matchType = (id) => {
    if (qualifier == null) return true
    const t = db.get('objectTypeDef', id)
    return t != null && t.apiName === qualifier
  }
  const out = []
  const misses = []
  for (const g of from.groups) {
    const outs = db.find(
      'linkDef',
      (l) => l.fromObjectTypeId === g.type.id && l.apiName === linkName && matchType(l.toObjectTypeId)
    )
    const ins = db.find(
      'linkDef',
      (l) => l.toObjectTypeId === g.type.id && l.apiName === linkName && matchType(l.fromObjectTypeId)
    )
    // 自引用关系（from === to）会同时命中 outs 与 ins，按 id 去重后只算一条
    const all = [...new Map([...outs, ...ins].map((l) => [l.id, l])).values()]
    if (!all.length) {
      misses.push(g.type.apiName)
      continue
    }
    if (all.length > 1) {
      const names = all
        .map((l) => db.get('objectTypeDef', l.toObjectTypeId === g.type.id ? l.fromObjectTypeId : l.toObjectTypeId))
        .filter(Boolean)
        .map((t) => `${t.apiName}.${linkName}`)
      throw new BizError(`关系名「${linkName}」有多个同名关系，请写成其中之一：${names.join('、')}`)
    }
    const link = all[0]
    // 自引用关系默认按出边走（如 Unit.parent：沿 parent_loc 找上级）
    if (link.fromObjectTypeId === g.type.id) {
      const toType = requireType(link.toObjectTypeId)
      const ids = new Set()
      for (const id of g.ontologyIds) {
        const o = objectOf(g.type.id, id)
        if (!o) continue
        const target = targetOf(link, toType, o.props || {})
        if (target != null) ids.add(target)
      }
      out.push({ type: toType, ontologyIds: [...ids] })
    } else {
      const fromType = requireType(link.fromObjectTypeId)
      const fromIds = new Set(g.ontologyIds)
      const ids = new Set()
      for (const candidate of objectsOfType(fromType.id)) {
        const target = targetOf(link, g.type, candidate.props || {})
        if (target != null && fromIds.has(target)) ids.add(candidate.ontologyId)
      }
      out.push({ type: fromType, ontologyIds: [...ids] })
    }
  }
  if (!out.length) {
    throw new BizError('业务对象 ' + misses.join('、') + ' 上没有名为 ' + step + ' 的关系')
  }
  return normalize(out)
}

function traverse(def, depth, role) {
  // 漏写 link 时不要让 sv(undefined) 变成字符串 "null" 再报「没有名为 null 的关系」
  if (def.link == null) throw new BizError('穿越定义缺少 link（要沿哪条关系走）')
  return stepLink(resolveAt(def.from, depth + 1, role), sv(def.link))
}

/** 集合运算：并/交/差，要求各操作数同类型 */
function combine(def, depth, role) {
  const op = sv(def.op)
  const operandDefs = Array.isArray(def.operands) ? def.operands : []
  if (operandDefs.length < 2) throw new BizError('集合运算 ' + op + ' 至少需要两个操作数')
  const operands = operandDefs.map((d) => resolveAt(d, depth + 1, role))

  // 按类型分别做运算：多态集合与普通集合可以混用。
  // union 取各类型并集；intersect / subtract 以第一个操作数的类型为准，
  // 其它操作数里没有该类型的分组视为空集（交集得空、差集不减）。
  if (op === 'union') {
    return normalize(operands.flatMap((s) => s.groups))
  }
  if (op !== 'intersect' && op !== 'subtract') {
    throw new BizError('不支持的集合运算: ' + op)
  }
  const out = []
  for (const g of operands[0].groups) {
    let acc = new Set(g.ontologyIds)
    for (const other of operands.slice(1)) {
      const peer = other.groups.find((x) => x.type.id === g.type.id)
      const ids = new Set(peer ? peer.ontologyIds : [])
      acc =
        op === 'intersect'
          ? new Set([...acc].filter((id) => ids.has(id)))
          : new Set([...acc].filter((id) => !ids.has(id)))
    }
    if (acc.size) out.push({ type: g.type, ontologyIds: [...acc] })
  }
  return normalize(out)
}

function requireType(id) {
  const t = db.get('objectTypeDef', id)
  if (!t) throw new BizError('关系指向的业务对象不存在: ' + id)
  return t
}

/** 单条过滤判定。数值型走数值比较，其余按字符串——demo 口径 */
function matches(props, filter) {
  const prop = sv(filter.prop)
  const op = 'op' in filter ? sv(filter.op) : 'eq'
  const actual = props[prop]
  const expected = filter.value

  switch (op) {
    case 'is_null':
      return actual == null
    case 'not_null':
      return actual != null
    case 'eq':
      return actual != null && sv(actual) === sv(expected)
    case 'ne':
      return actual == null || sv(actual) !== sv(expected)
    case 'contains':
      return actual != null && sv(actual).includes(sv(expected))
    case 'in':
      return actual != null && Array.isArray(expected) && expected.some((v) => sv(v) === sv(actual))
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const c = compare(actual, expected)
      // 不可比一律不命中：否则 null 值会被 lt/lte 误收进集合
      if (c == null) return false
      switch (op) {
        case 'gt':
          return c > 0
        case 'gte':
          return c >= 0
        case 'lt':
          return c < 0
        default:
          return c <= 0
      }
    }
    default:
      throw new BizError('未知过滤操作: ' + op)
  }
}

/** 对应 new BigDecimal(String.valueOf(v)) 能否解析 */
const DECIMAL = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/

/** @returns 比较结果；null 表示不可比（有一侧为空或非数字） */
function compare(actual, expected) {
  if (actual == null || expected == null) return null
  const a = sv(actual)
  const b = sv(expected)
  // 日期 / 时间（YYYY-MM-DD[ HH:mm:ss]）按字面先后比较：「近 30 天」这类时间范围靠它筛
  const DATE = /^\d{4}-\d{2}-\d{2}/
  if (DATE.test(a) && DATE.test(b)) return a < b ? -1 : a > b ? 1 : 0
  if (!DECIMAL.test(a) || !DECIMAL.test(b)) return null
  const na = Number(a)
  const nb = Number(b)
  return na < nb ? -1 : na > nb ? 1 : 0
}

/* ---------------- 路由（对应 ObjectSetController） ---------------- */

function intOr(v, fallback) {
  if (v == null) return fallback
  const s = String(v)
  if (!/^[+-]?\d+$/.test(s)) throw new BizError('分页参数必须是整数: ' + v)
  return parseInt(s, 10)
}

route('POST', '/api/object-sets/resolve', ({ body, role }) => {
  if (body == null || !isMap(body.definition)) throw new BizError('请提供 definition（对象集定义）')
  const page = intOr(body.page, 1)
  const size = intOr(body.size, 20)
  if (page < 1) throw new BizError('page 从 1 开始')
  if (size < 1 || size > MAX_PAGE_SIZE) throw new BizError('size 取值范围 1-' + MAX_PAGE_SIZE)
  const definition = body.definition

  const set = resolveAt(definition, 0, resolveRole(role))
  // 纯接口检索一律按分组返回（即使当前只有一个类型实现它），形态稳定不随数据变化；
  // 其它定义只有在结果确实跨多个类型时才分组。
  const isInterfaceQuery = definition.interface != null && definition.path == null
  if (isInterfaceQuery || set.groups.length !== 1) {
    const groups = set.groups.map((g) => renderSet(g.type, [...g.ontologyIds], page, size, role))
    const total = set.groups.reduce((n, g) => n + g.ontologyIds.length, 0)
    const r = { mode: 'MULTI_TYPE', total, groups }
    // 纯接口检索时回填接口名（兼容既有页面读取 interface 字段）
    if (definition.interface != null) {
      r.mode = 'INTERFACE'
      r.interface = sv(definition.interface)
    }
    return r
  }
  const g = set.groups[0]
  return renderSet(g.type, [...g.ontologyIds], page, size, role)
})
