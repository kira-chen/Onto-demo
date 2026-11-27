/**
 * 对象集聚合查询（T3，2026-10-19，仅本地数据层）—— 对标 Palantir 对象集上的 group by + 指标。
 *
 *   POST /api/object-sets/aggregate
 *   { definition: <对象集定义>, group_by: "criticality" | "unit.name" | null, metrics: [ {func:"count"} , {func:"avg", prop:"hours"} ] }
 *
 * - group_by：本类型属性名，或沿出边关系走到对方的属性，最多三跳（如设备按所在单元的名称分组 unit.name，缺陷按设备所在单元 equipment.unit.name）；不填 = 全部一组
 * - metrics：count，或 sum / avg / max / min 作用在数值属性上
 * - 可用字段口径与对象集 filter 一致：VIRTUAL 与含聚合的 DERIVED 不可用（不落库），拼错报错；
 *   FUNCTION（函数支撑属性）**可用**：读时现算、走缓存，于是「按健康等级统计设备数」「各关键等级平均健康分」成立
 * - ENUM 分组值用码表翻译展示（原始码一并返回）；超出角色许可级的字段报错，聚合不能成为绕过脱敏的探针
 */
import { BizError, db } from '../db'
import { route } from '../router'
import { canSee, resolveRole } from '../shared/accessPolicy'
import { aggregates, dependencies, evaluate } from '../shared/derive'
import { targetOf } from '../shared/linkResolver'
import { display as transformDisplay } from '../shared/propertyTransforms'
import { asList, isMap, objectOf, propByApiName, sv } from '../shared/repo'
import { evaluateFunctionProperty } from './functionLayer'
import { resolveGroups } from './objectSet'

const FUNCS = new Set(['count', 'sum', 'avg', 'max', 'min'])

/** 校验一个用于分组或指标的属性：存在、可读、可用 */
function usableProp(type, name, role, purpose) {
  const p = propByApiName(type.id, name)
  if (!p) throw new BizError(`业务对象「${type.displayName || type.apiName}」没有字段: ${name}`)
  if (p.mode === 'VIRTUAL') throw new BizError(`字段「${p.displayName}」是实时获取的，不落库，不能用来${purpose}`)
  if (p.mode === 'DERIVED' && aggregates(p.deriveFormula).length) {
    throw new BizError(`字段「${p.displayName}」是沿关系聚合算出来的，不落库，不能用来${purpose}`)
  }
  if (p.mode === 'DERIVED') {
    for (const dep of dependencies(p.deriveFormula)) {
      const d = propByApiName(type.id, dep)
      if (d && d.mode === 'VIRTUAL') throw new BizError(`字段「${p.displayName}」的公式用到了实时字段「${d.displayName}」，不落库，不能用来${purpose}`)
    }
  }
  if (role != null && !canSee(role, p.sensitivity)) throw new BizError(`没有权限用字段「${p.displayName}」${purpose}`)
  return p
}

/** 取一个对象上某属性的「分组用值」与「展示值」（FUNCTION 现算） */
async function valueOf(type, obj, p, role) {
  if (p.mode === 'FUNCTION') {
    const r = await evaluateFunctionProperty(p, obj, type.apiName, role.code, false)
    return { raw: r.value ?? null, display: r.value ?? null }
  }
  let raw = (obj.props || {})[p.apiName] ?? null
  // 依赖函数字段的派生属性不落库：与详情页同口径，读时按公式现算
  if (raw == null && p.mode === 'DERIVED' && p.deriveFormula) {
    try {
      const vars = { ...(obj.props || {}) }
      for (const dep of dependencies(p.deriveFormula)) {
        if (!(dep in vars)) {
          const d = propByApiName(type.id, dep)
          if (d && d.mode === 'FUNCTION') vars[dep] = (await evaluateFunctionProperty(d, obj, type.apiName, role.code, false)).value
        }
      }
      const v = evaluate(p.deriveFormula, vars)
      raw = Number.isFinite(v) ? v : null
    } catch {
      raw = null
    }
  }
  return { raw, display: transformDisplay(p, raw).display ?? null }
}

export async function aggregate(body, roleCode) {
  const role = resolveRole(roleCode)
  if (!isMap(body)) throw new BizError('请提供 definition（对象集定义）')
  let definition = body.definition
  if (typeof definition === 'string') {
    try {
      definition = JSON.parse(definition)
    } catch {
      throw new BizError('definition 不是合法的 JSON 对象')
    }
  }
  if (!isMap(definition)) throw new BizError('请提供 definition（对象集定义）')
  const set = resolveGroups(definition, role)
  if (set.groups.length > 1) {
    throw new BizError('对象集跨多个类型（' + set.groups.map((g) => g.type.apiName).join('、') + '），请先收窄到一个类型再统计')
  }
  if (!set.groups.length) {
    return { object_type: null, total: 0, group_by: null, metrics: [], rows: [] }
  }
  const { type, ontologyIds } = set.groups[0]

  // ---- 分组字段：一个或两个（两级分组，如「所在单元 × 健康等级」）
  const groupKeys = (Array.isArray(body.group_by) ? body.group_by : [body.group_by])
    .map((g) => (g == null ? '' : sv(g).trim()))
    .filter(Boolean)
  if (groupKeys.length > 2) throw new BizError('最多按两个字段分组')
  const groupSpecs = groupKeys.map((groupBy) => {
    const dot = groupBy.indexOf('.')
    if (dot < 0) {
      const p = usableProp(type, groupBy, role, '分组')
      return { key: groupBy, kind: 'prop', prop: p, label: p.displayName }
    }
    // 沿出边关系走，最多三跳（如 缺陷 → 设备 → 装置单元：equipment.unit.name），最后一段是对方字段
    const parts = groupBy.split('.')
    const propName = parts.pop()
    if (parts.length > 3) throw new BizError('分组最多沿关系走三跳')
    const chain = []
    let cur = type
    for (const linkName of parts) {
      const link = db.findOne('linkDef', (l) => l.fromObjectTypeId === cur.id && l.apiName === linkName)
      if (!link) throw new BizError(`业务对象「${cur.displayName || cur.apiName}」没有名为 ${linkName} 的出边关系`)
      const toType = db.get('objectTypeDef', link.toObjectTypeId)
      if (!toType) throw new BizError('关系指向的业务对象不存在')
      chain.push({ link, toType })
      cur = toType
    }
    const p = usableProp(cur, propName, role, '分组')
    return { key: groupBy, kind: 'link', chain, toType: cur, prop: p, label: `${chain.map((c) => c.link.displayName).join(' · ')} · ${p.displayName}` }
  })

  // ---- 指标
  const metricDefs = asList(body.metrics).length ? asList(body.metrics) : [{ func: 'count' }]
  const metrics = metricDefs.map((m, i) => {
    const mm = isMap(m) ? m : {}
    const func = sv(mm.func || 'count').toLowerCase()
    if (!FUNCS.has(func)) throw new BizError('不支持的指标: ' + func)
    if (func === 'count') return { key: 'count', func, prop: null, label: '数量' }
    if (mm.prop == null) throw new BizError(`指标 ${func} 需要指定 prop`)
    const p = usableProp(type, sv(mm.prop), role, '统计')
    if (!['INT', 'DECIMAL', 'MONEY'].includes(p.dataType)) throw new BizError(`字段「${p.displayName}」不是数值，不能做 ${func}`)
    const FUNC_TEXT = { sum: '合计', avg: '平均', max: '最大', min: '最小' }
    return { key: `${func}_${p.apiName}`, func, prop: p, label: `${p.displayName}（${FUNC_TEXT[func]}）` }
  })

  /** 某对象在一个分组维度上的取值 */
  async function groupValue(obj, spec) {
    if (spec.kind === 'prop') {
      const v = await valueOf(type, obj, spec.prop, role)
      return { raw: v.raw, display: v.display == null ? '（空）' : String(v.display) }
    }
    let target = obj
    for (const c of spec.chain) {
      const targetId = targetOf(c.link, c.toType, target.props || {})
      target = targetId == null ? null : objectOf(c.toType.id, targetId)
      if (!target) return { raw: null, display: '（无关联）' }
    }
    const v = await valueOf(spec.toType, target, spec.prop, role)
    return { raw: v.raw, display: v.display == null ? '（空）' : String(v.display) }
  }

  // ---- 逐对象分组
  const buckets = new Map()
  for (const id of ontologyIds) {
    const obj = objectOf(type.id, id)
    if (!obj) continue
    const values = []
    for (const spec of groupSpecs) values.push(await groupValue(obj, spec))
    const groupKey = values.length ? values.map((v) => (v.raw == null ? '__null__' : String(v.raw))).join('\u0001') : '__all__'
    if (!buckets.has(groupKey)) {
      buckets.set(groupKey, {
        group: values.length ? values.map((v) => v.display).join(' / ') : '全部',
        group_raw: values.length === 1 ? values[0].raw : values.length ? values.map((v) => v.raw) : null,
        groups: values.map((v) => v.display),
        count: 0,
        nums: metrics.map(() => []),
      })
    }
    const b = buckets.get(groupKey)
    b.count++
    for (let i = 0; i < metrics.length; i++) {
      const m = metrics[i]
      if (m.func === 'count') continue
      const v = await valueOf(type, obj, m.prop, role)
      const n = Number(v.raw)
      if (v.raw != null && v.raw !== '' && Number.isFinite(n)) b.nums[i].push(n)
    }
  }

  const rows = [...buckets.values()].map((b) => {
    const row = { group: b.group, group_raw: b.group_raw, count: b.count }
    groupSpecs.forEach((spec, i) => (row[`group_${i + 1}`] = b.groups[i]))
    metrics.forEach((m, i) => {
      if (m.func === 'count') return
      const nums = b.nums[i]
      let v = null
      if (nums.length) {
        if (m.func === 'sum') v = nums.reduce((a, c) => a + c, 0)
        else if (m.func === 'avg') v = nums.reduce((a, c) => a + c, 0) / nums.length
        else if (m.func === 'max') v = Math.max(...nums)
        else if (m.func === 'min') v = Math.min(...nums)
        if (v != null) v = Math.round(v * 100) / 100
      }
      row[m.key] = v
      row[m.key + '_n'] = nums.length
    })
    return row
  })
  // 两级分组按第一级名称聚在一起，再按数量；一级分组按数量
  rows.sort((a, b) =>
    groupSpecs.length === 2
      ? String(a.group_1).localeCompare(String(b.group_1), 'zh') || b.count - a.count
      : b.count - a.count || String(a.group).localeCompare(String(b.group), 'zh')
  )

  return {
    object_type: { api_name: type.apiName, display_name: type.displayName },
    total: ontologyIds.length,
    group_by: groupSpecs.length ? { key: groupSpecs.length === 1 ? groupSpecs[0].key : groupSpecs.map((g) => g.key), label: groupSpecs.map((g) => g.label).join(' × '), levels: groupSpecs.map((g) => ({ key: g.key, label: g.label })) } : null,
    metrics: metrics.map((m) => ({ key: m.key, func: m.func, prop: m.prop ? m.prop.apiName : null, label: m.label })),
    rows,
  }
}

/** 某类型可用于分组 / 统计的字段清单（页面下拉用） */
export function aggregateOptions(typeApiName) {
  const type = db.findOne('objectTypeDef', (t) => t.apiName === typeApiName)
  if (!type) throw new BizError('业务对象不存在: ' + typeApiName)
  const props = db.find('propertyDef', (p) => p.objectTypeId === type.id).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id)
  const usable = props.filter((p) => p.mode !== 'VIRTUAL' && !(p.mode === 'DERIVED' && aggregates(p.deriveFormula).length))
  const groupable = usable.filter((p) => ['STRING', 'ENUM', 'BOOL', 'DATE', 'INT'].includes(p.dataType) || p.mode === 'FUNCTION').map((p) => ({ key: p.apiName, label: p.displayName, mode: p.mode }))
  for (const l of db.find('linkDef', (x) => x.fromObjectTypeId === type.id)) {
    const toType = db.get('objectTypeDef', l.toObjectTypeId)
    if (!toType) continue
    const dp = toType.displayProp && propByApiName(toType.id, toType.displayProp)
    if (dp) groupable.push({ key: `${l.apiName}.${dp.apiName}`, label: `${l.displayName} · ${dp.displayName}`, mode: 'LINK' })
  }
  const numeric = usable.filter((p) => ['INT', 'DECIMAL', 'MONEY'].includes(p.dataType)).map((p) => ({ key: p.apiName, label: p.displayName, mode: p.mode }))
  return { object_type: { api_name: type.apiName, display_name: type.displayName }, groupable, numeric }
}

route('POST', '/api/object-sets/aggregate', ({ body, role }) => aggregate(body, role))
route('GET', '/api/object-sets/aggregate-options', ({ query }) => aggregateOptions(String(query.type || '')))
