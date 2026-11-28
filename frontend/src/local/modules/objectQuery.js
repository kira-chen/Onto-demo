/**
 * 对象浏览器（对应 ObjectQueryService + ObjectController + AgentApiController）：
 * 实例列表、对象 360°（来源徽章 + 别名 + 关系导航）、检索、agent 只读视图、对象集渲染。
 *
 * 查看角色由请求头 X-Onto-Role 传入（demo 无登录），缺省回落配置的 default-role；
 * 属性级脱敏统一由 accessPolicy 判定，各入口不自行放行。
 */
import { BizError, db } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'
import { canSee, describeAccess, MASK, resolveRole } from '../shared/accessPolicy'
import { aggregates, dependencies, evaluate } from '../shared/derive'
import { targetOf } from '../shared/linkResolver'
import { resolveVirtual } from '../shared/virtual'
import { evaluateFunctionProperty } from './functionLayer'
import { isStoredProp } from './modeling'

import { display as transformDisplay } from '../shared/propertyTransforms'
import { similarity as nameSimilarity } from '../shared/nameSimilarity'
import { aliasSystemName, asType, isMap, objectOf, objectsOfType, propByApiName, propsOfType, sensitivityMap, typeByApiName } from '../shared/repo'

function viewerOf(role) {
  return { role: role.code, role_name: role.name, clearance: role.clearance }
}

/* ---------------- 公共方法 ---------------- */

/**
 * 公式的中文说法（页面展示用）：count(WorkOrder.equipment) → 关联的维修工单个数；
 * sum(WorkOrder.equipment.cost) → 关联的维修工单的维修成本(元)合计；本对象字段换成中文名，* 换成 ×。
 */
function formulaText(type, formula) {
  let out = String(formula ?? '')
  let aggs = []
  try {
    aggs = aggregates(out)
  } catch {
    return out
  }
  const FN = { count: '个数', sum: '合计', avg: '平均值', max: '最大值', min: '最小值' }
  for (let i = aggs.length - 1; i >= 0; i--) {
    const a = aggs[i]
    const other = a.fromType ? db.findOne('objectTypeDef', (t) => t.apiName === a.fromType) : null
    const otherName = other?.displayName ?? a.fromType ?? a.link
    const pn = (api) => (other && propByApiName(other.id, api)?.displayName) || api
    let where = ''
    if (a.filter) {
      const fp = other && propByApiName(other.id, a.filter.prop)
      const v = fp ? transformDisplay(fp, a.filter.value).display ?? a.filter.value : a.filter.value
      where = `（${pn(a.filter.prop)}${a.filter.op === '=' ? '为' : a.filter.op}${v}）`
    }
    const text = a.func === 'count' ? `关联的${otherName}${where}个数` : `关联的${otherName}${where}的${pn(a.prop)}${FN[a.func] || a.func}`
    out = out.slice(0, a.start) + text + out.slice(a.end)
  }
  return out.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (w) => propByApiName(type.id, w)?.displayName || w).replace(/\*/g, '×')
}

/** 算出来的数保留两位小数（平均值、比率这类，避免 10.038461538461538） */
const tidy = (n) => (typeof n === 'number' && Number.isFinite(n) && !Number.isInteger(n) ? Math.round(n * 100) / 100 : n)

/**
 * 自动计算字段的值（详情、列表同一口径）：管道里已算好存下的直接用；
 * 沿关联汇总的、用到实时 / 函数字段的，读取时按公式现算，不存。
 * @returns {{ value, status, stored, error? }}
 */
async function derivedValue(p, obj, role, forceRefresh = false) {
  const objProps = obj.props || {}
  const stored = objProps[p.apiName]
  if (stored != null) return { value: db.clone(stored), status: 'OK', stored: true }
  try {
    const vars = { ...objProps }
    for (const dep of dependencies(p.deriveFormula)) {
      if (!(dep in vars)) {
        const d = propByApiName(p.objectTypeId, dep)
        if (d && d.mode === 'VIRTUAL') {
          vars[dep] = (await resolveVirtual(d, obj.ontologyId, objProps, forceRefresh)).value
        } else if (d && d.mode === 'FUNCTION') {
          const t = db.get('objectTypeDef', p.objectTypeId)
          vars[dep] = (await evaluateFunctionProperty(d, obj, t?.apiName, role.code, forceRefresh)).value
        }
      }
    }
    const computed = evaluate(p.deriveFormula, vars, makeAggregateResolver(db.get('objectTypeDef', p.objectTypeId), obj))
    if (!Number.isFinite(computed)) {
      throw new Error('公式算出的不是有效数值（检查是否除以 0，或聚合范围内没有数据）')
    }
    return { value: tidy(computed), status: 'OK', stored: false }
  } catch (e) {
    return { value: null, status: 'UNAVAILABLE', stored: false, error: e.message }
  }
}

/**
 * 实例列表：物化 / 落库派生属性 + 行级新鲜度（按角色许可级脱敏）。
 * 函数支撑属性（FUNCTION）读时现算（带缓存），逐行并行；实时属性不进列表（要穿透源系统，详情页看）。
 */
export async function list(typeApiName, roleCode) {
  const role = resolveRole(roleCode)
  const type = typeByApiName(typeApiName)
  const props = propsOfType(type.id)
  const fnProps = props.filter((p) => p.mode === 'FUNCTION')
  const rows = await Promise.all(
    objectsOfType(type.id).map(async (o) => {
      const row = { ontology_id: o.ontologyId, synced_at: o.syncedAt ?? null }
      const display = {}
      for (const p of props) {
        if (p.mode === 'VIRTUAL' || p.mode === 'FUNCTION') continue
        if (!canSee(role, p.sensitivity)) {
          display[p.apiName] = MASK
          continue
        }
        // 自动计算：存下的直接用，沿关联汇总等读时现算（与详情同口径，列表里不再是空列）
        const raw = p.mode === 'DERIVED' ? (await derivedValue(p, o, role)).value : (o.props || {})[p.apiName]
        display[p.apiName] = db.clone(transformDisplay(p, raw).display) ?? null
      }
      for (const p of fnProps) {
        if (!canSee(role, p.sensitivity)) {
          display[p.apiName] = MASK
          continue
        }
        const r = await evaluateFunctionProperty(p, o, type.apiName, role.code, false)
        display[p.apiName] = r.value ?? null
      }
      row.props = display
      return row
    })
  )
  return {
    object_type: typeBrief(type),
    columns: props
      .filter((p) => p.mode !== 'VIRTUAL')
      .map((p) => ({
        api_name: p.apiName,
        display_name: p.displayName,
        mode: p.mode,
        stored: p.mode === 'DERIVED' && isStoredProp(p),
        data_type: p.dataType,
        sensitivity: p.sensitivity,
        masked: !canSee(role, p.sensitivity),
      })),
    rows,
    viewer: viewerOf(role),
  }
}

/** 对象 360° 详情（按角色许可级脱敏） */
export async function detail(typeApiName, ontologyId, roleCode) {
  const role = resolveRole(roleCode)
  const type = typeByApiName(typeApiName)
  const obj = objectOf(type.id, ontologyId)
  if (!obj) throw new BizError('对象不存在: ' + ontologyId)
  const props = propsOfType(type.id)

  // 各属性的取值互不依赖（虚拟属性缓存按 prop:ontologyId 分键），并行解析
  const properties = await Promise.all(props.map((p) => propertyView(p, obj, false, role)))

  return {
    object_type: typeBrief(type),
    ontology_id: ontologyId,
    synced_at: obj.syncedAt ?? null,
    display: displayOf(type, obj, maskProps(type, obj, role)),
    properties,
    viewer: viewerOf(role),
    aliases: db
      .find('entityAlias', (a) => a.objectTypeId === type.id && a.ontologyId === ontologyId)
      .map((a) => ({
        id: a.id,
        alias_system: a.aliasSystem,
        alias_system_name: aliasSystemName(a.aliasSystem),
        alias_value: a.aliasValue,
        confidence: a.confidence,
        confirmed_by: a.confirmedBy,
      })),
    links: resolveLinks(type, obj, role),
  }
}

/** 单属性强制刷新（虚拟属性「刷新」按钮） */
export async function refreshProperty(typeApiName, ontologyId, propApiName, roleCode) {
  const role = resolveRole(roleCode)
  const type = typeByApiName(typeApiName)
  const obj = objectOf(type.id, ontologyId)
  if (!obj) throw new BizError('对象不存在: ' + ontologyId)
  const prop = propByApiName(type.id, propApiName)
  if (!prop) throw new BizError('字段不存在: ' + propApiName)
  return propertyView(prop, obj, true, role)
}

/** 属性卡片视图：值 + 来源徽章（血缘元数据）；超出角色许可级则脱敏 */
async function propertyView(p, obj, forceRefresh, role) {
  const v = {
    api_name: p.apiName,
    display_name: p.displayName,
    mode: p.mode,
    data_type: p.dataType,
    sensitivity: p.sensitivity,
  }
  const badge = { mode: p.mode, sensitivity: p.sensitivity }
  const objProps = obj.props || {}

  // 脱敏在取值之前：虚拟属性不发起穿透，派生属性不参与计算，避免敏感值经日志/缓存外泄
  if (!canSee(role, p.sensitivity)) {
    v.value = MASK
    v.status = 'MASKED'
    v.masked = true
    badge.masked_reason =
      '属性敏感级 ' + p.sensitivity + ' 高于当前角色「' + role.name + '」的许可级 ' + role.clearance
    v.badge = badge
    return v
  }

  if (p.sourceSystemId != null) {
    const s = db.get('sourceSystem', p.sourceSystemId)
    if (s) {
      badge.source_code = s.code
      badge.source_name = s.name
    }
  }
  if (p.freshnessSlaS != null) badge.freshness_sla_s = p.freshnessSlaS

  switch (p.mode) {
    case 'MATERIALIZED': {
      const raw = objProps[p.apiName]
      const tr = transformDisplay(p, raw)
      v.value = db.clone(tr.display) ?? null
      v.raw_value = db.clone(raw) ?? null
      v.status = tr.unknownCode ? 'UNKNOWN_CODE' : 'OK'
      badge.synced_at = obj.syncedAt ?? null
      break
    }
    case 'VIRTUAL': {
      const res = await resolveVirtual(p, obj.ontologyId, objProps, forceRefresh)
      v.value = res.value ?? null
      v.status = res.status
      badge.fetched_at = res.fetched_at ?? null
      badge.cache_hit = res.cache_hit ?? null
      if (res.error != null) v.error = res.error
      break
    }
    case 'DERIVED': {
      badge.formula = p.deriveFormula
      badge.formula_text = formulaText(db.get('objectTypeDef', p.objectTypeId), p.deriveFormula)
      const r = await derivedValue(p, obj, role, forceRefresh)
      v.value = r.value
      v.status = r.status
      if (r.error != null) v.error = r.error
      if (r.stored) {
        badge.synced_at = obj.syncedAt ?? null
        // 管道里按同一行算好存下的列（页面上归「数据管道」）
        badge.stored = true
      } else {
        badge.computed_at_read = true
      }
      break
    }
    case 'FUNCTION': {
      const t = db.get('objectTypeDef', p.objectTypeId)
      const res = await evaluateFunctionProperty(p, obj, t?.apiName, role.code, forceRefresh)
      v.value = res.value ?? null
      v.status = res.status
      badge.function = res.function ?? p.functionConfig?.function ?? null
      badge.extract = p.functionConfig?.extract ?? null
      badge.computed_at = res.computed_at ?? null
      badge.cache_hit = res.cache_hit ?? null
      badge.computed_at_read = true
      if (res.summary != null) badge.summary = res.summary
      if (res.error != null) v.error = res.error
      break
    }
    default:
      v.status = 'UNKNOWN_MODE'
  }
  v.badge = badge
  return v
}

/** 关系区：出边按 join_rule 解析目标；入边反向扫描（demo 数据量小，直接遍历） */
/**
 * 沿关系聚合求值器（派生属性的 count/sum/avg/max/min）。
 *
 * link 既可以是本对象的出边（N:1，最多一个目标），也可以是别的对象指向本对象的入边
 * （1:N，如设备下挂的全部工单）—— 后者才是聚合的主要用法。
 * 注意：聚合读的是**原始值**，不走脱敏；脱敏在属性层面按敏感级单独判定，
 * 否则低许可角色会看到 NaN 而不是一个数。计数也不受关系卡片 50 条展示上限影响。
 */
function makeAggregateResolver(type, obj) {
  return (agg) => {
    if (!type) throw new Error('聚合求值缺少对象类型')
    const byName = (x) => x.apiName === agg.link
    const matchType = (id) => {
      if (agg.fromType == null) return true
      const t = db.get('objectTypeDef', id)
      return t != null && t.apiName === agg.fromType
    }
    const outs = db.find('linkDef', (x) => x.fromObjectTypeId === type.id && byName(x) && matchType(x.toObjectTypeId))
    const ins = db.find('linkDef', (x) => x.toObjectTypeId === type.id && byName(x) && matchType(x.fromObjectTypeId))
    // 自引用关系（from === to）会同时命中 outs 与 ins，按 id 去重后只算一条
    const all = [...new Map([...outs, ...ins].map((l) => [l.id, l])).values()]
    if (!all.length) throw new Error(`聚合引用了不存在的关系: ${agg.fromType ? agg.fromType + '.' : ''}${agg.link}`)
    if (all.length > 1) {
      const names = all
        .map((l) => db.get('objectTypeDef', l.toObjectTypeId === type.id ? l.fromObjectTypeId : l.toObjectTypeId))
        .filter(Boolean)
        .map((t) => `${t.apiName}.${agg.link}`)
      throw new Error(`关系名「${agg.link}」有多个同名关系，请写成其中之一：${names.join('、')}`)
    }
    const link = all[0]
    // 自引用关系默认按出边走
    const outLink = link.fromObjectTypeId === type.id ? link : null

    let related = []
    if (outLink) {
      const toType = db.get('objectTypeDef', link.toObjectTypeId)
      const targetId = toType ? targetOf(link, toType, obj.props || {}) : null
      const t = targetId == null ? null : objectOf(toType.id, targetId)
      if (t) related = [t]
    } else {
      const fromType = db.get('objectTypeDef', link.fromObjectTypeId)
      if (fromType) {
        related = objectsOfType(fromType.id).filter(
          (o) => obj.ontologyId === targetOf(link, type, o.props || {})
        )
      }
    }

    if (agg.filter) {
      const { prop, op, value } = agg.filter
      related = related.filter((o) => compareValue((o.props || {})[prop], op, value))
    }
    if (agg.func === 'count') return related.length

    const nums = []
    for (const o of related) {
      const raw = (o.props || {})[agg.prop]
      if (raw == null || raw === '') continue
      const n = Number(raw)
      if (Number.isFinite(n)) nums.push(n)
    }
    // 没有可算的值时：sum 返 0 语义自然；avg/max/min 返 null（"从没有过"不等于"值是 0"），
    // 由 evaluate 的有限性检查转成 UNAVAILABLE
    if (!nums.length) return agg.func === 'sum' ? 0 : null
    switch (agg.func) {
      case 'sum':
        return nums.reduce((a, b) => a + b, 0)
      case 'avg':
        return nums.reduce((a, b) => a + b, 0) / nums.length
      case 'max':
        return Math.max(...nums)
      case 'min':
        return Math.min(...nums)
      default:
        throw new Error('不支持的聚合函数: ' + agg.func)
    }
  }
}

/** where 条件比较：数字按数值比，其余按字符串比 */
function compareValue(left, op, right) {
  const ln = Number(left)
  const rn = Number(right)
  const bothNum = left != null && left !== '' && Number.isFinite(ln) && Number.isFinite(rn)
  const a = bothNum ? ln : left == null ? '' : String(left)
  const b = bothNum ? rn : String(right)
  switch (op) {
    case '=':
      return a === b
    case '!=':
      return a !== b
    case '>':
      return a > b
    case '>=':
      return a >= b
    case '<':
      return a < b
    case '<=':
      return a <= b
    default:
      throw new Error('不支持的比较符: ' + op)
  }
}

function resolveLinks(type, obj, role) {
  const links = []
  for (const l of db.find('linkDef', (x) => x.fromObjectTypeId === type.id)) {
    const toType = db.get('objectTypeDef', l.toObjectTypeId)
    if (!toType) continue
    const targetId = targetOf(l, toType, obj.props || {})
    let targets = []
    if (targetId != null) {
      const t = objectOf(toType.id, targetId)
      if (t) targets = [objectBrief(toType, t, role)]
    }
    links.push({
      api_name: l.apiName,
      display_name: l.displayName,
      direction: 'OUT',
      cardinality: l.cardinality,
      target_type: toType.apiName,
      targets,
    })
  }
  for (const l of db.find('linkDef', (x) => x.toObjectTypeId === type.id)) {
    const fromType = db.get('objectTypeDef', l.fromObjectTypeId)
    if (!fromType) continue
    const targets = []
    // 自关联两边互指（如 A、B 泵互为备用）：出边已列出的对象，入边不再重复列
    const outIds = l.fromObjectTypeId === type.id ? new Set((links.find((x) => x.direction === 'OUT' && x.api_name === l.apiName)?.targets || []).map((t) => t.ontology_id)) : new Set()
    let dup = 0
    for (const candidate of objectsOfType(fromType.id)) {
      if (obj.ontologyId === targetOf(l, type, candidate.props || {})) {
        if (outIds.has(candidate.ontologyId)) {
          dup++
          continue
        }
        targets.push(objectBrief(fromType, candidate, role))
        if (targets.length >= 50) break
      }
    }
    if (dup && !targets.length) continue
    links.push({
      api_name: l.apiName,
      display_name: l.displayName,
      direction: 'IN',
      cardinality: l.cardinality,
      target_type: fromType.apiName,
      targets,
    })
  }
  return links
}

/** 检索框：任意叫法 → 别名精确命中直达，其次模糊，未命中提示 */
/** @param scope 可选：只在当前场景包的对象里找（见 shared/scope.js） */
export function search(q, roleCode, scope = null) {
  const role = resolveRole(roleCode)
  const r = { query: q }
  const hits = []
  const seen = new Set()
  const trimmed = String(q).trim()
  const inS = (a) => inScope.typeId(scope, a.objectTypeId)
  for (const a of db.find('entityAlias', (x) => x.aliasValue === trimmed && inS(x))) {
    addHit(hits, seen, a, 1.0, role)
  }
  if (hits.length) {
    r.mode = hits.length === 1 ? 'DIRECT' : 'CANDIDATES'
    r.hits = hits
    // 同一个写法：在别的系统里已确认，在这个系统里还等着确认（如 DCS 里的「常底泵A」已确认，点检记录里的还没有）
    const pend = pendingOf(trimmed, inS)
    if (pend.length) {
      r.pending = pend
      r.hint =
        `「${trimmed}」在${[...new Set(hits.map((h) => h.matched_alias_system_name))].join('、')}里已确认是上面的对象；` +
        `但${pend.map((x) => x.system_name).join('、')}里写作「${trimmed}」的记录还没确认归属，没有连到这个对象上，在「数据问题 · 待确认解析结果」里等人确认。`
    }
    return r
  }
  // 模糊：包含 或 归一化相似度
  for (const a of db.find('entityAlias', (x) => x.aliasValue != null && String(x.aliasValue).includes(trimmed) && inS(x))) {
    addHit(hits, seen, a, 0.9, role)
  }
  if (!hits.length) {
    for (const a of db.find('entityAlias', inS)) {
      const sim = nameSimilarity(q, a.aliasValue)
      if (sim >= 0.6) addHit(hits, seen, a, sim, role)
    }
  }
  hits.sort((x, y) => y.match_score - x.match_score)
  // 只有叫法完全相同才算直接命中；包含、相似的都只是候选，不能当成已确认是同一个对象
  r.mode = !hits.length ? 'MISS' : 'CANDIDATES'
  r.hits = hits
  // 这个写法在某个系统里还等着人确认属于谁：明说出来，别让人（或 AI）把相似的对象当成它
  const pending = pendingOf(trimmed, inS)
  if (pending.length) {
    r.pending = pending
    r.hint =
      `「${trimmed}」是${pending.map((x) => x.system_name).join('、')}里的写法，还没确认是哪个${pending[0].object_type_display ?? '对象'}，` +
      '在「数据问题 · 待确认解析结果」里等人确认；这些记录本身在系统里，但没有连到任何对象上。下面的结果只是名字相似的候选，不能当成它本身。'
  } else if (!hits.length) {
    r.hint = '没找到叫「' + q + '」的对象。如果它确实存在，可能是这个叫法还没被认过，可以到「数据问题 · 待确认解析结果」里看看有没有它。'
  }
  return r
}

/** 某个写法在哪些系统里还等着人确认属于谁 */
function pendingOf(value, inS) {
  return db
    .find('aliasCandidate', (c) => c.status === 'PENDING' && c.aliasValue === value && inS(c))
    .map((c) => ({ object_type_display: db.get('objectTypeDef', c.objectTypeId)?.displayName ?? null, system_name: aliasSystemName(c.aliasSystem) }))
}

function addHit(hits, seen, a, score, role) {
  const key = a.objectTypeId + ':' + a.ontologyId
  if (seen.has(key)) return
  seen.add(key)
  const type = db.get('objectTypeDef', a.objectTypeId)
  if (!type) return
  const hit = {
    object_type: type.apiName,
    object_type_display: type.displayName,
    ontology_id: a.ontologyId,
  }
  const o = objectOf(a.objectTypeId, a.ontologyId)
  if (o) hit.display = displayOf(type, o, maskProps(type, o, role))
  hit.matched_alias = a.aliasValue
  hit.matched_alias_system = a.aliasSystem
  hit.matched_alias_system_name = aliasSystemName(a.aliasSystem)
  hit.match_score = Math.round(score * 100) / 100.0
  hits.push(hit)
}

/** agent 只读视图：对象 JSON + 每个属性的血缘元数据（本体是 agent 的取数面） */
export async function agentView(typeApiName, ontologyId, roleCode) {
  const d = await detail(typeApiName, ontologyId, roleCode)
  const values = {}
  const lineage = {}
  for (const p of d.properties) {
    values[String(p.api_name)] = p.value ?? null
    const meta = { ...(p.badge || {}) }
    meta.status = p.status
    lineage[String(p.api_name)] = meta
  }
  return {
    object_type: d.object_type,
    ontology_id: ontologyId,
    properties: values,
    lineage,
    aliases: d.aliases,
    links: d.links,
  }
}

function objectBrief(type, o, role, sensByProp) {
  const props = maskProps(type, o, role, sensByProp)
  return {
    ontology_id: o.ontologyId,
    display: displayOf(type, o, props),
    props,
  }
}

/**
 * 渲染一个已求解的对象集为分页列表。集合代数在 objectSet 模块里做，
 * 取值与脱敏在这里做——集合结果和对象浏览走同一条脱敏路径。
 * @param type ObjectTypeDef 行（或 api_name）
 */
export function renderSet(type, ontologyIds, page, size, roleCode) {
  const role = resolveRole(roleCode)
  const t = asType(type)
  const ids = Array.isArray(ontologyIds) ? ontologyIds : [...ontologyIds]
  const from = Math.max(0, (page - 1) * size)
  const pageIds = from >= ids.length ? [] : ids.slice(from, Math.min(from + size, ids.length))

  const sensByProp = sensitivityMap(t.id)
  const rows = []
  for (const id of pageIds) {
    const o = objectOf(t.id, id)
    if (o) rows.push(objectBrief(t, o, role, sensByProp))
  }
  return {
    object_type: typeBrief(t),
    count: ids.length,
    page,
    size,
    ontology_ids: [...ids],
    rows,
    viewer: viewerOf(role),
  }
}

/**
 * 对象属性的脱敏投影。关系卡片、检索结果摘要都走这里——脱敏链路上任何一处漏掉，
 * 整个属性级权限就等于没做。
 */
function maskProps(type, o, role, sensByProp = sensitivityMap(type.id)) {
  const visible = {}
  for (const [k, v] of Object.entries(o.props || {})) {
    visible[k] = canSee(role, sensByProp[k]) ? (typeof v === 'object' ? db.clone(v) : v) ?? null : MASK
  }
  return visible
}

/**
 * 展示名：优先对象类型配置的 display_prop（场景包声明），否则首个有值属性；
 * 都没有时（如从非权威源记录新建的对象）用它登记过的第一个叫法，最后才是 ontology_id。props 为已脱敏投影
 */
function displayOf(type, o, props) {
  if (type && type.displayProp != null) {
    const v = props[type.displayProp]
    if (v != null) return v
  }
  // 展示字段为空（如从非主表新建、还没有台账名称的对象）：先用它的叫法，别拿巡检路线这类其他字段充当名字
  const alias = db.findOne('entityAlias', (a) => a.objectTypeId === o.objectTypeId && a.ontologyId === o.ontologyId)
  if (alias) return alias.aliasValue
  const first = Object.values(props).find((v) => v != null)
  return first !== undefined ? first : o.ontologyId
}

function typeBrief(t) {
  return { id: t.id, api_name: t.apiName, display_name: t.displayName, status: t.status }
}

/* ---------------- 路由（对应 ObjectController / AgentApiController） ---------------- */

route('GET', '/api/access/roles', () => describeAccess())

route('GET', '/api/objects/:type', ({ params, role }) => list(params.type, role))

route('GET', '/api/objects/:type/:ontologyId', ({ params, role }) => detail(params.type, params.ontologyId, role))

route('POST', '/api/objects/:type/:ontologyId/refresh/:prop', ({ params, role }) =>
  refreshProperty(params.type, params.ontologyId, params.prop, role)
)

route('GET', '/api/search', ({ query, role, scope }) => {
  if (query.q == null) {
    // Spring 缺少必填 @RequestParam 走通用异常处理 → 500
    throw new BizError("服务内部错误: Required request parameter 'q' for method parameter type String is not present", 500)
  }
  return search(String(query.q), role, scope)
})

route('GET', '/api/ontology/objects/:type/:ontologyId', ({ params, role }) =>
  agentView(params.type, params.ontologyId, role)
)
