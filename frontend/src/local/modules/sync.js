/**
 * 同步引擎 + 数据质量告警（对应 SyncService / DqService / SyncController / DqController）：
 * 拉取 mock 源 → 身份归户 → 物化落库 → 未归户转候选 → DQ 告警。run.stats 五计数与设计文档 D9 对应。
 *
 * 浏览器形态无后台 cron：cron_expr 字段照常存取，但不做定时触发（后端 @Scheduled schedule() 省略）。
 */
import { BizError, db, now } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'
import { aggregates, dependencies, evaluate } from '../shared/derive'
import { checkValueType } from '../shared/valueType'
import { normalize as normalizeValue, javaString } from '../shared/valueNormalizer'
import { display as displayEnum } from '../shared/propertyTransforms'
import * as NameSimilarity from '../shared/nameSimilarity'

const MINT_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'

const sv = javaString
const isMap = (v) => v != null && typeof v === 'object' && !Array.isArray(v)
const isBlank = (s) => s == null || String(s).trim() === ''
const numOrNull = (v) => (v == null ? null : Number(v))
/** Double.parseDouble：非法字面量抛 NumberFormatException（→ 本次运行 FAILED） */
function parseDouble(s) {
  const t = String(s).trim()
  if (t === '' || Number.isNaN(Number(t))) throw new Error(`For input string: "${s}"`)
  return Number(t)
}
/** Long.equals 语义：两边都非空且数值相等 */
const idEq = (a, b) => a != null && b != null && Number(a) === Number(b)

/** 按 ISO 时间字段倒序（并列时 id 倒序，保证稳定） */
function sortDesc(rows, field) {
  return [...rows].sort((a, b) => {
    const x = a[field] == null ? '' : String(a[field])
    const y = b[field] == null ? '' : String(b[field])
    if (x !== y) return x < y ? 1 : -1
    return b.id - a.id
  })
}

/* ---------------- 仓储查询（对应 Repository 方法） ---------------- */

const propsOfType = (objectTypeId) =>
  db
    .find('propertyDef', (p) => idEq(p.objectTypeId, objectTypeId))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id)

const objectsOfType = (objectTypeId) =>
  db
    .find('ontObject', (o) => idEq(o.objectTypeId, objectTypeId))
    .sort((a, b) => (a.ontologyId === b.ontologyId ? 0 : a.ontologyId < b.ontologyId ? -1 : 1))

const findObject = (objectTypeId, ontologyId) =>
  db.findOne('ontObject', (o) => idEq(o.objectTypeId, objectTypeId) && o.ontologyId === ontologyId)

const findAlias = (objectTypeId, aliasSystem, aliasValue) =>
  db.findOne(
    'entityAlias',
    (a) => idEq(a.objectTypeId, objectTypeId) && a.aliasSystem === aliasSystem && a.aliasValue === aliasValue
  )

const openAlertsOf = (propId, ontologyId) =>
  db.find(
    'dqAlert',
    (a) => idEq(a.propertyDefId, propId) && a.ontologyId === ontologyId && a.status === 'OPEN'
  )

const runsOfTask = (taskId) =>
  sortDesc(
    db.find('syncRun', (r) => idEq(r.taskId, taskId)),
    'startedAt'
  ).slice(0, 20)

/* ---------------- 同步执行 ---------------- */

function newCounters() {
  return { scanned: 0, fetched: 0, matched: 0, upserted: 0, unmatchedToCandidates: 0, dqAlerts: 0 }
}

function countersToMap(c) {
  return {
    // scanned = 源表总行数；fetched = 其中本轮真正拉取的（增量过滤后）
    scanned: c.scanned,
    fetched: c.fetched,
    matched: c.matched,
    upserted: c.upserted,
    unmatched_to_candidates: c.unmatchedToCandidates,
    dq_alerts: c.dqAlerts,
  }
}

/* ---------------- 增量水位 ---------------- */

/**
 * 把各系统五花八门的变更时间解析成毫秒时间戳，用于和水位比较。
 * 支持：毫秒时间戳（数字或纯数字串）、SAP 连写 yyyymmdd[HHMMSS]、ISO、yyyy/M/d H:mm、yyyy-MM-dd HH:mm:ss。
 * 解析不了返回 null —— 调用方按「无法判断新旧」处理，保守地拉取这条。
 */
export function parseChangeTime(v) {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const str = String(v).trim()
  // 纯数字：13 位以上当毫秒时间戳；8 或 14 位当 SAP 连写日期
  if (/^\d+$/.test(str)) {
    // 8 位 yyyymmdd / 14 位 yyyymmddHHMMSS（SAP 连写）优先按日期解析：
    // 14 位数字同时也落在毫秒时间戳的位数范围内，必须先判形态再判位数
    if (str.length === 8 || str.length === 14) {
      const y = +str.slice(0, 4)
      const mo = +str.slice(4, 6)
      const da = +str.slice(6, 8)
      if (y >= 1970 && y <= 2999 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        const t = Date.UTC(y, mo - 1, da, +(str.slice(8, 10) || 0), +(str.slice(10, 12) || 0), +(str.slice(12, 14) || 0))
        return Number.isNaN(t) ? null : t
      }
    }
    if (str.length >= 12) return Number(str)
    return null
  }
  // yyyy/M/d 或 yyyy-M-d，可带 H:mm[:ss]
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(str)
  if (m) {
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0))
    return Number.isNaN(t) ? null : t
  }
  const t = Date.parse(str)
  return Number.isNaN(t) ? null : t
}

/** 这张表声明的增量字段（场景包 collections[].change_field；任务 config.change_field 可覆盖） */
function changeFieldOf(source, collection, cfg) {
  if (cfg && cfg.change_field != null) return sv(cfg.change_field)
  return db.mock.changeField(source.code, collection)
}

/** 立即执行一次同步任务，返回 SyncRun 行 */
export function runTask(taskId) {
  const task = db.mustGet('syncTask', taskId, '同步任务不存在: ' + taskId)
  const type = db.mustGet('objectTypeDef', task.objectTypeId, '对象类型不存在')
  const source = db.mustGet('sourceSystem', task.sourceSystemId, '源系统不存在')
  if (type.status !== 'ACTIVE') {
    throw new BizError('业务对象「' + type.displayName + '」还是草稿，先到「业务对象」页启用它再同步')
  }
  if (source.status === 'DISABLED') {
    throw new BizError('数据来源「' + source.name + '」已停用，恢复后才能同步')
  }

  const run = db.insert('syncRun', {
    taskId: task.id,
    startedAt: now(),
    finishedAt: null,
    status: 'RUNNING',
    stats: null,
    errorMsg: null,
  })
  const c = newCounters()
  try {
    doRun(task, type, source, c)
    // 这一轮可能新认上了叫法（自动认定），引用它的外键跟着重算
    refreshLookups()
    run.status = 'SUCCESS'
    // 水位推进到「本轮见到的最大变更时间」；本轮没有新记录时保持原水位不动
    const advanced = c.watermarkTo == null ? null : new Date(c.watermarkTo).toISOString()
    if (advanced != null && (task.lastWatermark == null || advanced > task.lastWatermark)) {
      db.update('syncTask', task.id, { lastWatermark: advanced })
    }
  } catch (e) {
    console.error(`同步任务 ${taskId} 失败`, e)
    run.status = 'FAILED'
    run.errorMsg = e && e.message != null ? e.message : String(e)
  }
  run.stats = countersToMap(c)
  run.finishedAt = now()
  return db.clone(run)
}

function doRun(task, type, source, c) {
  const cfg = task.config
  if (cfg == null || cfg.collection == null || cfg.record_key_field == null) {
    throw new BizError('同步任务缺少 config.collection / config.record_key_field')
  }
  const collection = sv(cfg.collection)
  const recordKeyField = sv(cfg.record_key_field)
  const authority = type.pkStrategy === 'BORROW' && idEq(source.id, type.pkSourceSystemId)
  const identity = identityConfigOf(type, cfg)

  const allProps = propsOfType(type.id)
  const allRecords = db.mock.records(source.code, collection)
  c.scanned = allRecords.length

  // 增量：源表声明了变更字段时，只拉水位之后变过的记录；没声明则退回全量
  const changeField = changeFieldOf(source, collection, cfg)
  const watermark = changeField == null ? null : parseChangeTime(task.lastWatermark)
  const records =
    changeField == null || watermark == null
      ? allRecords
      : allRecords.filter((r) => {
          const t = parseChangeTime(r[changeField])
          // 解析不出变更时间的记录一律拉取，宁可多做不可漏
          return t == null || t > watermark
        })
  // 本轮见到的最大变更时间，作为下一轮的水位（不用当前时钟，避免源系统与本机时钟不一致时漏数据）
  let maxSeen = null
  if (changeField != null) {
    for (const r of records) {
      const t = parseChangeTime(r[changeField])
      if (t != null && (maxSeen == null || t > maxSeen)) maxSeen = t
    }
  }
  c.watermarkTo = maxSeen
  /** 本轮写入过的对象（非主表多行取值要对它们重新核对） */
  const touched = new Set()
  const rowKeyField = db.mock.keyField(source.code, collection)
  /** 这张表负责的必填列（定时同步、来源是这个系统） */
  const requiredFields = allProps.filter((p) => p.mode === 'MATERIALIZED' && p.isRequired === true && idEq(source.id, p.sourceSystemId) && p.sourceField != null)

  for (const record of records) {
    c.fetched++
    // 0. 清洗在认人之前：认人用的列先去掉首尾空白；为空就认不了，整行停在这一步、记数据问题，不进待确认
    const rawKey = record[recordKeyField]
    const recordKey = rawKey == null ? '' : String(rawKey).trim()
    const rowId = sv(rowKeyField == null ? null : record[rowKeyField])
    if (recordKey === '') {
      if (openKeyMissing(type, collection, recordKeyField, rowId)) c.dqAlerts++
      continue
    }
    closeKeyMissing(type, collection, rowId)
    // 必填：这张表负责的必填列为空，整行不写入（不认人），每个空列记一条错误数据；补上后下次拉到这一行自动关闭
    const missing = requiredFields.filter((p) => record[p.sourceField] == null || String(record[p.sourceField]).trim() === '')
    const addedMissing = syncRequiredMissing(type, requiredFields, missing, collection, rowId)
    if (missing.length) {
      c.dqAlerts += addedMissing
      continue
    }

    // 1. 身份归户
    const hit = findAlias(type.id, source.code, recordKey)
    let ontologyId = hit ? hit.ontologyId : null
    if (ontologyId != null) {
      c.matched++
    } else if (authority) {
      ontologyId = sv(record[type.pkSourceField])
      upsertAlias(type.id, ontologyId, source.code, recordKey, 1, 'AUTO:pk')
      c.matched++
    } else if (type.pkStrategy === 'MINT' && cfg.is_creator === true) {
      ontologyId = mint(type.pkPrefix)
      upsertAlias(type.id, ontologyId, source.code, recordKey, 1, 'AUTO:mint')
      c.matched++
    } else {
      ontologyId = tryStrongMatch(type, source, identity, record, recordKey)
      if (ontologyId != null) {
        c.matched++
      } else {
        // 只数新进队列的写法：同一写法多行只算一条，和「待确认解析结果」页签上的数一致
        if (enqueueCandidate(type, source, identity, record, recordKey)) c.unmatchedToCandidates++
        continue
      }
    }

    // 2. 物化落库 + DQ
    c.dqAlerts += applyRecordToObject(type, source, allProps, ontologyId, record)
    c.upserted++
    touched.add(ontologyId)

    // 3. 附加别名（如 CRM 简称/全名也进户口本）
    if (Array.isArray(cfg.alias_fields)) {
      for (const af of cfg.alias_fields) {
        const v = record[sv(af.field)]
        if (v != null && !isBlank(sv(v))) {
          upsertAlias(type.id, ontologyId, sv(af.alias_system), sv(v), 1, 'AUTO:' + af.field)
        }
      }
    }
  }

  // 4. 非主表多行取共同值
  if (!authority && !(type.pkStrategy === 'MINT' && cfg.is_creator === true)) {
    c.dqAlerts += reconcileMultiRows(type, source, allProps, allRecords, recordKeyField, touched)
  }
}

/**
 * 非主表一个对象常对应多行（如一台设备的多个测点、多条点检记录）：字段取「这张表里属于该对象的所有行的共同值」。
 * 各行一致就保留；不一致就不写（字段留空）并记一条「多行取值不一致」，等源系统改正后下次运行自动写入并关闭。
 * 每次都按整张表核对，结果不受增量拉取顺序影响；主表每个编号只有一行，不走这里。
 * @returns {number} 本次新增的数据问题数
 */
function reconcileMultiRows(type, source, allProps, allRecords, recordKeyField, touched) {
  const props = allProps.filter((p) => p.mode === 'MATERIALIZED' && idEq(source.id, p.sourceSystemId) && p.sourceField != null)
  if (!props.length || !touched.size) return 0
  const rowsByObject = new Map()
  for (const r of allRecords) {
    const a = findAlias(type.id, source.code, sv(r[recordKeyField]))
    if (!a || !touched.has(a.ontologyId)) continue
    if (!rowsByObject.has(a.ontologyId)) rowsByObject.set(a.ontologyId, [])
    rowsByObject.get(a.ontologyId).push(r)
  }
  let added = 0
  for (const [ontologyId, rows] of rowsByObject) {
    const obj = findObject(type.id, ontologyId)
    if (!obj) continue
    let props2 = null
    for (const p of props) {
      const values = [...new Set(rows.map((r) => r[p.sourceField]).filter((v) => v != null && String(v).trim() !== '').map(String))]
      const conflict = values.length > 1 ? values.join(' / ') : null
      for (const a of openAlertsOf(p.id, ontologyId)) {
        if (a.rule === 'MULTI_VALUE' && a.rawValue !== conflict) db.update('dqAlert', a.id, { status: 'RESOLVED', resolvedAt: now() })
      }
      if (conflict == null) continue
      if (openAlert(p.id, ontologyId, conflict, 'MULTI_VALUE')) added++
      if (obj.props && Object.prototype.hasOwnProperty.call(obj.props, p.apiName)) {
        props2 ||= { ...obj.props }
        delete props2[p.apiName]
      }
    }
    if (props2) db.update('ontObject', obj.id, { props: props2 })
  }
  return added
}

/** 人工认定某条记录属于某对象后，按同一口径重新核对这个对象在该来源表里的多行取值（身份合并裁决时调用） */
export function reconcileObject(type, source, ontologyId) {
  if (type.pkStrategy === 'BORROW' && idEq(source.id, type.pkSourceSystemId)) return 0
  const task = db.findOne('syncTask', (t) => idEq(t.objectTypeId, type.id) && idEq(t.sourceSystemId, source.id))
  const cfg = task?.config
  if (!cfg?.collection || !cfg?.record_key_field) return 0
  return reconcileMultiRows(type, source, propsOfType(type.id), db.mock.records(source.code, sv(cfg.collection)), sv(cfg.record_key_field), new Set([ontologyId]))
}

/**
 * 归户策略取数：语义层（object_type_def.identity_config）优先，
 * 回落 sync_task.config.match 兼容 V5 之前的存量场景包。
 */
function identityConfigOf(type, cfg) {
  if (isMap(type.identityConfig) && Object.keys(type.identityConfig).length > 0) {
    return type.identityConfig
  }
  if (isMap(cfg.match)) {
    console.warn(
      `对象类型 ${type.apiName} 的归户策略仍声明在同步任务 config.match 上（语义层旧位置）。` +
        '请迁移到 object_type_def.identity_config —— 同一类型接多个源时任务级声明可能互相矛盾。'
    )
    return cfg.match
  }
  return {}
}

/** 强证据匹配（如税号相等且唯一命中）→ 自动归户 */
function tryStrongMatch(type, source, match, record, recordKey) {
  if (!Array.isArray(match.strong)) {
    return null
  }
  const objects = objectsOfType(type.id)
  for (const rule of match.strong) {
    const prop = sv(rule.prop)
    const recordVal = record[sv(rule.field)]
    if (recordVal == null || isBlank(sv(recordVal))) {
      continue
    }
    const hits = objects.filter((o) => sv(recordVal) === sv((o.props || {})[prop]))
    if (hits.length === 1) {
      const ontologyId = hits[0].ontologyId
      upsertAlias(type.id, ontologyId, source.code, recordKey, 1, 'AUTO:' + rule.field)
      return ontologyId
    }
  }
  return null
}

/** fuzzy.field 的多候选解析：'a, b' → 记录里第一个非空的字段名；都没有则回落第一个 */
function pickFuzzyField(spec, record) {
  const names = spec.split(',').map((x) => x.trim()).filter(Boolean)
  if (names.length <= 1) return spec
  return names.find((n) => record[n] != null && !isBlank(sv(record[n]))) || names[0]
}

/** 模糊匹配出候选（或无候选）进待确认队列；返回是否新进队列（同一写法已在队列里则不重复进） */
function enqueueCandidate(type, source, match, record, recordKey) {
  // 同一外部叫法已有 PENDING 候选则不重复入队
  const dup = db.findOne(
    'aliasCandidate',
    (x) =>
      idEq(x.objectTypeId, type.id) &&
      x.aliasSystem === source.code &&
      x.aliasValue === recordKey &&
      x.status === 'PENDING'
  )
  if (dup) {
    return false
  }
  const fuzzy = isMap(match.fuzzy) ? match.fuzzy : null

  const cand = {
    objectTypeId: type.id,
    aliasSystem: source.code,
    aliasValue: recordKey,
    candidateOntologyId: null,
    score: null,
    evidence: null,
    rawRecord: db.clone(record),
    status: 'PENDING',
    decidedBy: null,
    decidedAt: null,
  }
  const evidence = {}

  if (fuzzy != null) {
    const prop = sv(fuzzy.prop)
    // 同一对象类型接多个源时，各源的名称字段叫法不同（DCS 叫 EquipDesc、点检叫 deviceName）：
    // field 允许逗号分隔多个候选字段名，取本条记录里第一个有值的（单个字段名时行为与后端一致）
    const field = pickFuzzyField(sv(fuzzy.field), record)
    const threshold = fuzzy.threshold == null ? 0.6 : parseDouble(sv(fuzzy.threshold))
    // Map.getOrDefault：键存在（即使值为 null）时取原值
    const recordVal = Object.prototype.hasOwnProperty.call(record, field) ? sv(record[field]) : ''
    let best = null
    let bestSim = 0
    for (const o of objectsOfType(type.id)) {
      const sim = NameSimilarity.similarity(recordVal, sv((o.props || {})[prop]))
      if (sim > bestSim) {
        bestSim = sim
        best = o
      }
    }
    evidence.match_field = field
    evidence.record_value = recordVal
    evidence.normalized = NameSimilarity.normalize(recordVal)
    if (best != null && bestSim >= threshold) {
      cand.candidateOntologyId = best.ontologyId
      cand.score = Math.round(bestSim * 100) / 100.0
      evidence.name_sim = Math.round(bestSim * 100) / 100.0
      evidence.candidate_value = (best.props || {})[prop] ?? null
    } else {
      evidence.name_sim = Math.round(bestSim * 100) / 100.0
      evidence.note = '无达到阈值的候选，需人工指定归属或新建对象'
    }
    // 强证据未命中的原因也写进证据，工作台好解释"为什么没自动归户"
    if (Array.isArray(match.strong)) {
      const missed = []
      for (const rule of match.strong) {
        const v = record[sv(rule.field)]
        missed.push(rule.field + (v == null || isBlank(sv(v)) ? '为空' : '未命中'))
      }
      evidence.strong_missed = missed
    }
  }
  cand.evidence = evidence
  db.insert('aliasCandidate', cand)
  return true
}

/**
 * 把一条源记录的物化属性合并进对象（含派生落库属性计算与 DQ 检查）。
 * 身份对齐裁决通过后也复用此方法立即补数。
 *
 * @returns {number} 本次新增 DQ 告警数
 */
export function applyRecordToObject(type, source, allProps, ontologyId, record) {
  let dqCount = 0
  let obj = findObject(type.id, ontologyId)
  const props = { ...((obj && obj.props) || {}) }

  for (const p of allProps) {
    if (p.mode !== 'MATERIALIZED' || !idEq(source.id, p.sourceSystemId) || p.lookupConfig != null) {
      continue
    }
    const raw = p.sourceField == null ? undefined : record[p.sourceField]
    if (raw == null) {
      if (p.isRequired === true && openAlert(p.id, ontologyId, null, 'REQUIRED_MISSING')) {
        dqCount++
      }
      continue
    }
    // 按声明类型校验与格式归一：解析不了的不落库、转 TYPE_ERROR 工单
    const nr = normalizeValue(p, raw)
    if (nr.error != null) {
      if (openAlert(p.id, ontologyId, sv(raw), 'TYPE_ERROR')) {
        dqCount++
      }
      continue
    }
    // 值类型约束（如统一社会信用代码 18 位正则）：不合规不落库，转工单
    // 值类型可以直接声明在属性上，也可以由它引用的共享属性带来——
    // 「定义一次处处一致」要求后者同样生效，否则共享属性退化成纯标注
    const vtId =
      p.valueTypeId ?? (p.sharedPropertyTypeId == null ? null : db.get('sharedPropertyType', p.sharedPropertyTypeId)?.valueTypeId)
    const vt = vtId == null ? null : db.get('valueType', vtId)
    const vtErr = checkValueType(vt, nr.value)
    if (vtErr != null) {
      if (openAlert(p.id, ontologyId, sv(raw), 'CONSTRAINT_VIOLATION')) {
        dqCount++
      }
      continue
    }
    props[p.apiName] = nr.value
    // 值已合格：此前同字段同对象的错误数据自动关闭
    autoResolve(p.id, ontologyId)
  }

  // 依赖全为已落库数值的派生属性，同步时算好落库
  for (const p of allProps) {
    if (p.mode !== 'DERIVED' || p.deriveFormula == null) {
      continue
    }
    // 含沿关系聚合的公式不落库：关联对象可能还没同步进来，只能读取时算
    if (aggregates(p.deriveFormula).length) {
      continue
    }
    const depsReady = dependencies(p.deriveFormula).every((k) => Object.prototype.hasOwnProperty.call(props, k))
    if (depsReady) {
      try {
        props[p.apiName] = evaluate(p.deriveFormula, props)
      } catch (e) {
        console.warn(`派生属性 ${p.apiName} 计算失败: ${e.message}`)
      }
    }
  }

  // 外键：按叫法对照把本对象的某一列换成对方的编号（如点检记录的设备名 → 设备编号）
  for (const p of allProps) {
    if (p.lookupConfig != null) props[p.apiName] = lookupValue(p, props)
  }

  if (obj) {
    db.update('ontObject', obj.id, { props, syncedAt: now() })
  } else {
    db.insert('ontObject', { objectTypeId: type.id, ontologyId, props, syncedAt: now() })
  }
  return dqCount
}

/**
 * 外键字段（2026-11-26，对齐官方「外键 = 对方主键」）：lookup_config = { from_prop, to, alias_system }。
 * 取本对象 from_prop 的值，到对方类型的叫法对照里查 alias_system 下的这个写法，查到就是对方编号，查不到为空。
 * 叫法对照会变（自动认上、人工确认、撤销、改归属），所以除了同步时算，对照变了也要重算（refreshLookups）。
 */
function lookupValue(p, props) {
  const cfg = p.lookupConfig || {}
  const v = props[sv(cfg.from_prop)]
  if (v == null || String(v).trim() === '') return null
  const to = db.findOne('objectTypeDef', (t) => t.apiName === sv(cfg.to))
  if (!to) return null
  return findAlias(to.id, sv(cfg.alias_system), String(v).trim())?.ontologyId ?? null
}

/** 叫法对照变了之后，重算全部外键字段；返回改动的对象数 */
export function refreshLookups() {
  let changed = 0
  for (const p of db.find('propertyDef', (x) => x.lookupConfig != null)) {
    for (const o of objectsOfType(p.objectTypeId)) {
      const next = lookupValue(p, o.props || {})
      if ((o.props || {})[p.apiName] !== next) {
        db.update('ontObject', o.id, { props: { ...(o.props || {}), [p.apiName]: next } })
        changed++
      }
    }
  }
  return changed
}

/** @returns true=新开告警；同一属性+对象+规则+原始值已有 OPEN 告警则不重复 */
function openAlert(propId, ontologyId, rawValue, rule) {
  const exists = openAlertsOf(propId, ontologyId).some(
    (a) => rule === a.rule && (a.rawValue == null ? rawValue == null : a.rawValue === rawValue)
  )
  if (exists) {
    return false
  }
  db.insert('dqAlert', {
    propertyDefId: propId,
    ontologyId,
    rawValue,
    rule,
    status: 'OPEN',
    resolvedAt: null,
  })
  return true
}

/**
 * 「认人用的列为空」：这一行认不出是谁、也不知道属于哪个字段，挂在对象类型上（propertyDefId 为空），
 * rawValue 记源表行号，sourceCollection / sourceField 记是哪张表的哪一列。同一行不重复记；源系统补上后下次拉到这一行自动关闭。
 */
function openKeyMissing(type, collection, field, rowId) {
  const exists = db.findOne(
    'dqAlert',
    (a) => a.rule === 'KEY_MISSING' && a.status === 'OPEN' && idEq(a.objectTypeId, type.id) && a.sourceCollection === collection && a.rawValue === rowId
  )
  if (exists) return false
  db.insert('dqAlert', { propertyDefId: null, objectTypeId: type.id, sourceCollection: collection, sourceField: field, ontologyId: null, rawValue: rowId, rule: 'KEY_MISSING', status: 'OPEN', resolvedAt: null })
  return true
}

/**
 * 必填为空的错误数据：按「列 + 源表行」记（这一行没写入，没有对象编号），已有的不重复记；这一行补上后关闭。
 * @returns {number} 本次新增条数
 */
function syncRequiredMissing(type, requiredFields, missing, collection, rowId) {
  const missingIds = new Set(missing.map((p) => p.id))
  // 这一行已有的「必填为空」：列补上了、或这一列已不再必填，都关闭
  for (const a of db.find('dqAlert', (x) => x.rule === 'REQUIRED_MISSING' && x.status === 'OPEN' && x.sourceCollection === collection && x.rawValue === rowId)) {
    const p = db.get('propertyDef', a.propertyDefId)
    if (p && idEq(p.objectTypeId, type.id) && !missingIds.has(p.id)) db.update('dqAlert', a.id, { status: 'RESOLVED', resolvedAt: now() })
  }
  let added = 0
  for (const p of requiredFields) {
    if (!missingIds.has(p.id)) continue
    const exists = db.findOne('dqAlert', (a) => a.rule === 'REQUIRED_MISSING' && a.status === 'OPEN' && idEq(a.propertyDefId, p.id) && a.sourceCollection === collection && a.rawValue === rowId)
    if (!exists) {
      db.insert('dqAlert', { propertyDefId: p.id, ontologyId: null, sourceCollection: collection, sourceField: p.sourceField, rawValue: rowId, rule: 'REQUIRED_MISSING', status: 'OPEN', resolvedAt: null })
      added++
    }
  }
  return added
}

function closeKeyMissing(type, collection, rowId) {
  for (const a of db.find('dqAlert', (x) => x.rule === 'KEY_MISSING' && x.status === 'OPEN' && idEq(x.objectTypeId, type.id) && x.sourceCollection === collection && x.rawValue === rowId)) {
    db.update('dqAlert', a.id, { status: 'RESOLVED', resolvedAt: now() })
  }
}

/** 同步拿到合格值后，自动核销该字段该对象此前的类型/必填工单（未知码值仍走人工核销通道） */
function autoResolve(propId, ontologyId) {
  for (const a of openAlertsOf(propId, ontologyId)) {
    if (a.rule === 'TYPE_ERROR' || a.rule === 'REQUIRED_MISSING' || a.rule === 'CONSTRAINT_VIOLATION') {
      db.update('dqAlert', a.id, { status: 'RESOLVED', resolvedAt: now() })
    }
  }
}

function upsertAlias(objectTypeId, ontologyId, aliasSystem, aliasValue, confidence, confirmedBy) {
  if (findAlias(objectTypeId, aliasSystem, aliasValue)) {
    return
  }
  db.insert('entityAlias', {
    objectTypeId,
    ontologyId,
    aliasSystem,
    aliasValue,
    confidence,
    confirmedBy,
  })
}

function randomInt(n) {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const buf = new Uint32Array(1)
    crypto.getRandomValues(buf)
    return buf[0] % n
  }
  return Math.floor(Math.random() * n)
}

export function mint(prefix) {
  let sb = prefix == null ? 'x_' : prefix
  for (let i = 0; i < 5; i++) {
    sb += MINT_CHARS.charAt(randomInt(MINT_CHARS.length))
  }
  return sb
}

/* ---------------- 任务管理 ---------------- */

/**
 * 任务执行顺序：权威源任务必须先跑，否则后面的归户没有对象可认。
 * 排序口径（小的先跑）：
 *   0 = 权威源（对象类型 pk_strategy=BORROW 且本任务的源就是它的主键源）或 MINT 的建对象任务；
 *   1 = 其余任务。
 * 同档内按对象类型 id、再按任务 id，保证顺序稳定可复现。
 */
function taskOrder(t) {
  const type = db.get('objectTypeDef', t.objectTypeId)
  if (!type) return 1
  const authority = type.pkStrategy === 'BORROW' && idEq(t.sourceSystemId, type.pkSourceSystemId)
  const creator = type.pkStrategy === 'MINT' && t.config?.is_creator === true
  return authority || creator ? 0 : 1
}

/** 按正确顺序排好的启用任务（全局同步与自动同步共用） */
export function orderedTasks() {
  return db
    .all('syncTask')
    .filter((t) => t.enabled !== false)
    .slice()
    .sort((a, b) => taskOrder(a) - taskOrder(b) || a.objectTypeId - b.objectTypeId || a.id - b.id)
}

/**
 * 全局同步：把所有启用的任务按正确顺序跑一遍。
 * 单个任务失败不中断整体（失败原因记在它自己的运行记录里），最后汇总返回。
 */
export function runAll() {
  const tasks = orderedTasks()
  const results = []
  const totals = newCounters()
  let succeeded = 0
  let failed = 0
  let skipped = 0
  for (const t of tasks) {
    const type = db.get('objectTypeDef', t.objectTypeId)
    const source = db.get('sourceSystem', t.sourceSystemId)
    // 业务对象还是草稿、数据来源已停用：跳过而不是报错，避免一条挡住整批
    if (!type || type.status !== 'ACTIVE' || !source || source.status === 'DISABLED') {
      skipped++
      results.push({
        task_id: t.id,
        object_type: type?.apiName ?? null,
        source_system: source?.code ?? null,
        status: 'SKIPPED',
        reason: !type
          ? '业务对象不存在'
          : type.status !== 'ACTIVE'
            ? `业务对象「${type.displayName}」还是草稿，启用后才会同步`
            : !source
              ? '数据来源不存在'
              : `数据来源「${source.name}」已停用`,
      })
      continue
    }
    const run = runTask(t.id)
    if (run.status === 'SUCCESS') {
      succeeded++
      // run.stats 是对外的 snake_case 形态，累加时映射回内部计数器字段
      totals.scanned += run.stats?.scanned ?? 0
      totals.fetched += run.stats?.fetched ?? 0
      totals.matched += run.stats?.matched ?? 0
      totals.upserted += run.stats?.upserted ?? 0
      totals.unmatchedToCandidates += run.stats?.unmatched_to_candidates ?? 0
      totals.dqAlerts += run.stats?.dq_alerts ?? 0
    } else {
      failed++
    }
    results.push({
      task_id: t.id,
      object_type: type.apiName,
      source_system: source.code,
      status: run.status,
      stats: run.stats,
      error_msg: run.errorMsg ?? null,
    })
  }
  return {
    total: tasks.length,
    succeeded,
    failed,
    skipped,
    stats: countersToMap(totals),
    results,
    finished_at: now(),
  }
}

/** 任务列表（带对象类型/源系统显示名与最近一次运行摘要） */
export function listTasks() {
  const result = []
  for (const t of db.all('syncTask')) {
    const row = {}
    row.id = t.id
    row.object_type_id = t.objectTypeId
    const ot = db.get('objectTypeDef', t.objectTypeId)
    if (ot) row.object_type = { api_name: ot.apiName, display_name: ot.displayName, status: ot.status }
    row.source_system_id = t.sourceSystemId
    const s = db.get('sourceSystem', t.sourceSystemId)
    if (s) row.source_system = { code: s.code, name: s.name, status: s.status }
    row.cron_expr = t.cronExpr ?? null
    row.config = db.clone(t.config ?? null)
    row.last_watermark = t.lastWatermark ?? null
    row.enabled = t.enabled ?? null
    const runs = runsOfTask(t.id)
    if (runs.length > 0) {
      const last = runs[0]
      row.last_run = {
        id: last.id,
        status: last.status,
        started_at: last.startedAt,
        stats: last.stats == null ? {} : db.clone(last.stats),
      }
    }
    result.push(row)
  }
  return result
}

export function createTask(body) {
  const t = body || {}
  const objectTypeId = numOrNull(t.objectTypeId)
  const sourceSystemId = numOrNull(t.sourceSystemId)
  const dup = db.findOne(
    'syncTask',
    (x) => idEq(x.objectTypeId, objectTypeId) && idEq(x.sourceSystemId, sourceSystemId)
  )
  if (dup) {
    throw new BizError('该对象类型 × 源系统的同步任务已存在')
  }
  const saved = db.insert('syncTask', {
    objectTypeId,
    sourceSystemId,
    cronExpr: t.cronExpr ?? null,
    config: t.config == null ? null : db.clone(t.config),
    lastWatermark: t.lastWatermark ?? null,
    // 实体默认 true；请求显式给 null 时 Jackson 会覆盖为 null
    enabled: 'enabled' in t ? t.enabled : true,
  })
  return db.clone(saved)
}

export function updateTask(id, patch) {
  const t = db.mustGet('syncTask', id, '同步任务不存在: ' + id)
  const p = patch || {}
  const upd = {}
  if (p.cronExpr != null) {
    upd.cronExpr = isBlank(p.cronExpr) ? null : p.cronExpr
  }
  if (p.config != null) {
    upd.config = db.clone(p.config)
  }
  if (p.enabled != null) {
    upd.enabled = p.enabled
  }
  return db.clone(db.update('syncTask', t.id, upd))
}

/**
 * 清空水位 → 下一轮变成整表重拉。taskId 为空表示所有任务。
 * 用于「源数据结构或映射改了，需要把历史记录重新过一遍」的场景。
 */
export function resetWatermark(taskId) {
  const tasks = taskId == null ? db.all('syncTask').slice() : [db.mustGet('syncTask', taskId, '同步任务不存在: ' + taskId)]
  for (const t of tasks) db.update('syncTask', t.id, { lastWatermark: null })
  return { reset: tasks.length }
}

export function listRuns(taskId) {
  const rows = taskId == null ? sortDesc(db.all('syncRun'), 'startedAt').slice(0, 50) : runsOfTask(taskId)
  return rows.map((r) => db.clone(r))
}

/** 穿透日志（对象浏览器「x秒前实时」徽章的数据来源） */
export function listFetchLogs() {
  return sortDesc(db.all('virtualFetchLog'), 'fetchedAt')
    .slice(0, 50)
    .map((r) => db.clone(r))
}

/* ---------------- 数据质量告警（对应 DqService） ---------------- */

export function listDqAlerts(status) {
  const alerts = sortDesc(
    isBlank(status) ? db.all('dqAlert') : db.find('dqAlert', (a) => a.status === status),
    'createdAt'
  )
  const result = []
  for (const a of alerts) {
    const row = {}
    row.id = a.id
    row.property_def_id = a.propertyDefId
    const p = a.propertyDefId == null ? null : db.get('propertyDef', a.propertyDefId)
    if (p) {
      row.property = { api_name: p.apiName, display_name: p.displayName }
      row.object_type_id = p.objectTypeId
    } else if (a.rule === 'KEY_MISSING') {
      // 认人用的列为空：没有对应字段，显示源表的哪一列、哪一行
      row.property = { api_name: a.sourceField, display_name: '认人用的列' }
      row.object_type_id = a.objectTypeId
      row.source_row = `${a.sourceCollection} · ${a.rawValue}`
    }
    // 没进系统的行（必填为空）：编号一栏显示源表的哪一行
    if (a.sourceCollection && a.ontologyId == null && !row.source_row) row.source_row = `${a.sourceCollection} · ${a.rawValue}`
    const t = row.object_type_id == null ? null : db.get('objectTypeDef', row.object_type_id)
    if (t) row.object_type = { api_name: t.apiName, display_name: t.displayName }
    row.ontology_id = a.ontologyId
    // 必填为空 / 认人用的列为空：问题值就是「空」，rawValue 里存的是源表行号
    row.raw_value = a.rule === 'REQUIRED_MISSING' || a.rule === 'KEY_MISSING' ? null : a.rawValue ?? null
    row.rule = a.rule
    row.status = a.status
    row.created_at = a.createdAt
    row.resolved_at = a.resolvedAt ?? null
    result.push(row)
  }
  return result
}

/**
 * 重放：用当前码表重新校验告警涉及的原始值。补完码表后码值可识别 → 告警关闭。
 * 同属性同原始值的其他 OPEN 告警一并处理。
 */
export function replayDqAlert(alertId) {
  const alert = db.mustGet('dqAlert', alertId, '告警不存在: ' + alertId)
  const r = {}
  if (alert.rule === 'KEY_MISSING') {
    r.resolved = false
    r.message = '这类问题不用手动核销：源系统给这一行补上认人用的列后，下次运行管道自动关闭。'
    return r
  }
  const prop = db.mustGet('propertyDef', alert.propertyDefId, '告警关联属性已删除')
  if (alert.rule === 'TYPE_ERROR' || alert.rule === 'REQUIRED_MISSING' || alert.rule === 'CONSTRAINT_VIOLATION') {
    r.resolved = false
    r.message =
      '这类问题不用手动核销：修好源数据、或在字段上配好归一规则（剥单位/换算/日期格式）后，' +
      '重新同步一次，值合格了会自动核销。'
    return r
  }
  if (alert.rule === 'MULTI_VALUE' || alert.rule === 'KEY_MISSING') {
    r.resolved = false
    r.message = '这类问题不用手动核销：源系统里这些行改成一致后，下次运行管道会自动写入并关闭。'
    return r
  }
  throw new BizError('未知的问题类型: ' + alert.rule)
}

/**
 * 清掉和当前规则不符的旧错误数据（2026-11-25）：第一版不再检查码表外的值，浏览器里早先记下的「不在码表里」一律删除。
 */
function dropStaleAlerts() {
  const n = db.remove('dqAlert', (a) => a.rule === 'UNKNOWN_ENUM')
  if (n) {
    db.save()
    console.info(`[sync] 清掉 ${n} 条不再适用的「不在码表里」错误数据`)
  }
}
dropStaleAlerts()

/* ---------------- 路由登记 ---------------- */

route('GET', '/api/sync-tasks', ({ scope }) => listTasks().filter((t) => inScope.typeId(scope, t.object_type_id)))
route('POST', '/api/sync-tasks', ({ body }) => createTask(body))
route('PUT', '/api/sync-tasks/:id', ({ params, body }) => updateTask(params.id, body))
// 注意：run-all 必须登记在 :id/run 之前，否则会被当成 id=run-all 命中
route('POST', '/api/sync-tasks/run-all', () => runAll())
route('POST', '/api/sync-tasks/reset-watermark', ({ body }) => resetWatermark(body?.taskId ?? null))
route('POST', '/api/sync-tasks/:id/run', ({ params }) => runTask(params.id))
route('GET', '/api/sync-runs', ({ query, scope }) => {
  if (!scope || !isBlank(query.taskId)) return listRuns(isBlank(query.taskId) ? null : Number(query.taskId))
  // 按场景过滤要在截取最近 50 条之前做，否则本场景的记录会被别的场景挤掉
  const taskIds = new Set(db.find('syncTask', (t) => inScope.typeId(scope, t.objectTypeId)).map((t) => t.id))
  return sortDesc(db.find('syncRun', (r) => taskIds.has(r.taskId)), 'startedAt').slice(0, 50).map((r) => db.clone(r))
})
route('GET', '/api/virtual-fetch-logs', ({ scope }) =>
  !scope
    ? listFetchLogs()
    : sortDesc(db.find('virtualFetchLog', (l) => inScope.propertyId(scope, l.propertyDefId)), 'fetchedAt')
        .slice(0, 50)
        .map((r) => db.clone(r))
)
route('GET', '/api/dq-alerts', ({ query, scope }) =>
  listDqAlerts(query.status == null ? null : String(query.status)).filter((a) =>
    a.property_def_id == null ? inScope.typeId(scope, a.object_type_id) : inScope.propertyId(scope, a.property_def_id)
  )
)
route('POST', '/api/dq-alerts/:id/replay', ({ params }) => replayDqAlert(params.id))
