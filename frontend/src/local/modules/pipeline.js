/**
 * 数据管道（2026-11-24，与本体映射拆开）—— 仅本地数据层。
 *
 * 对标 Palantir「数据接入 → 管道 → 支撑数据集」：每类业务对象一条管道，回答「多张源表怎么合成一行」：
 *   ① 输入表：参与合并的源表；第一张是主表，它的主键列就是对象编号（= 主键）；
 *   ② 认人：主表之外的表，每行先认出属于哪个对象（先查叫法对照，再按规则：相同即认定 / 相似交人认）；
 *   ③ 取哪些列：每张表各贡献哪几列，按对象编号合到同一行；
 *   ④ 合并结果：一行一个对象（即支撑数据集）。
 * 本体映射（业务对象页）只管字段叫什么、什么类型、码表、关联、计算字段，不再配置来源。
 *
 * 存储沿用现有结构：输入表 = syncTask，主键 = objectTypeDef.pk*，认人规则 = objectTypeDef.identityConfig，
 * 取哪些列 = 定时同步字段的 sourceSystemId / sourceField（一个对象 × 一个系统只有一张表，系统即可定位到表）。
 * 这里只做聚合视图与管道级写操作，同步引擎不变。
 */
import { BizError, db } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'
import { isBlank, objectsOfType, propsOfType } from '../shared/repo'
import { createProperty, isStoredProp, updateProperty, updateType } from './modeling'
import { createTask, orderedTasks, runTask } from './sync'

function typeOf(id) {
  return db.mustGet('objectTypeDef', id, '业务对象不存在: ' + id)
}

function sysBrief(id) {
  const s = db.get('sourceSystem', id)
  return s ? { id: s.id, code: s.code, name: s.name } : { id, code: null, name: '来源系统' }
}

const isMain = (t, task) => t.pkStrategy === 'BORROW' && Number(task.sourceSystemId) === Number(t.pkSourceSystemId)

function lastRun(taskId) {
  const r = db
    .find('syncRun', (x) => x.taskId === taskId)
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))[0]
  return r ? { status: r.status, started_at: r.startedAt, error: r.errorMsg ?? null, stats: db.clone(r.stats) || {} } : null
}

/**
 * 规则变了，已经拉过的行也要按新规则重新过一遍：清掉相关输入表的增量水位，下次运行整表重读。
 * 不清的话增量只拉变化过的行——新取的列补不上值、新设的必填 / 类型检查碰不到老数据。
 */
function rereadTables(typeId, sourceSystemId = null) {
  for (const k of db.find('syncTask', (x) => x.objectTypeId === typeId && (sourceSystemId == null || Number(x.sourceSystemId) === Number(sourceSystemId)))) {
    db.update('syncTask', k.id, { lastWatermark: null })
  }
}

/** 一列：来自哪一列、类型（沿用源表结构，不在平台上改）、是否必填（第一版管道唯一可配的写入规则） */
function columnView(p) {
  const lc = p.lookupConfig
  let lookup = null
  if (lc != null) {
    // 外键列：由本对象另一列按对方的叫法对照换成对方编号
    const from = db.findOne('propertyDef', (x) => x.objectTypeId === p.objectTypeId && x.apiName === String(lc.from_prop))
    const to = db.findOne('objectTypeDef', (x) => x.apiName === String(lc.to))
    lookup = { from_field: from?.sourceField ?? String(lc.from_prop), from_name: from?.displayName ?? String(lc.from_prop), to_name: to?.displayName ?? String(lc.to) }
  }
  return {
    prop_id: p.id,
    api_name: p.apiName,
    display_name: p.displayName,
    source_field: p.sourceField,
    data_type: p.dataType,
    required: p.isRequired === true,
    lookup,
  }
}

/** 按同一行算出、存下来的列（只用数据管道字段的公式）：管道里算好存下来 */
function formulaColumns(props) {
  const name = (api) => props.find((x) => x.apiName === api)?.displayName || api
  return props
    .filter((p) => p.mode === 'DERIVED' && isStoredProp(p))
    .map((p) => ({
      prop_id: p.id,
      api_name: p.apiName,
      display_name: p.displayName,
      formula_text: String(p.deriveFormula).replace(/[A-Za-z_][A-Za-z0-9_]*/g, (w) => name(w)).replace(/\*/g, '×'),
    }))
}

function counts(t) {
  const propIds = new Set(propsOfType(t.id).map((p) => p.id))
  return {
    objects: db.count('ontObject', (o) => o.objectTypeId === t.id),
    pending: db.count('aliasCandidate', (c) => c.objectTypeId === t.id && c.status === 'PENDING'),
    issues: db.count('dqAlert', (a) => a.status === 'OPEN' && (propIds.has(a.propertyDefId) || (a.propertyDefId == null && a.objectTypeId === t.id))),
  }
}

/** 左侧清单：每类业务对象一条管道 */
export function list(scope) {
  return db
    .all('objectTypeDef')
    .filter((t) => inScope.typeId(scope, t.id))
    .map((t) => ({
      id: t.id,
      display_name: t.displayName,
      status: t.status,
      inputs: db.count('syncTask', (k) => k.objectTypeId === t.id),
      ...counts(t),
    }))
}

/** 一条管道的全貌 */
export function detail(id) {
  const t = typeOf(id)
  const props = propsOfType(t.id)
  const tasks = db
    .find('syncTask', (k) => k.objectTypeId === t.id)
    .sort((a, b) => (isMain(t, b) ? 1 : 0) - (isMain(t, a) ? 1 : 0) || a.id - b.id)
  const inputs = tasks.map((k) => {
    const cfg = k.config || {}
    const collection = cfg.collection ?? null
    const sys = sysBrief(k.sourceSystemId)
    let total = null
    try {
      total = sys.code && collection ? db.mock.records(sys.code, collection).length : null
    } catch {
      total = null
    }
    return {
      task_id: k.id,
      system: sys,
      collection,
      total,
      main: isMain(t, k),
      record_key_field: cfg.record_key_field ?? null,
      alias_fields: (cfg.alias_fields || []).map((a) => a.field),
      columns: props
        .filter((p) => p.mode === 'MATERIALIZED' && Number(p.sourceSystemId) === Number(k.sourceSystemId))
        .map(columnView),
      last_run: lastRun(k.id),
    }
  })
  // 合并结果预览：前 10 个对象，列 = 各表贡献的列 + 按同一行算出的列
  const formulas = formulaColumns(props)
  const cols = [...inputs.flatMap((i) => i.columns.map((c) => ({ ...c, collection: i.collection, sys_code: i.system.code }))), ...formulas]
  const rows = objectsOfType(t.id)
    .slice(0, 10)
    .map((o) => ({ ontology_id: o.ontologyId, values: Object.fromEntries(cols.map((c) => [c.api_name, (o.props || {})[c.api_name] ?? null])) }))
  return {
    object_type: { id: t.id, api_name: t.apiName, display_name: t.displayName, status: t.status },
    key: { strategy: t.pkStrategy ?? null, system: t.pkSourceSystemId != null ? sysBrief(t.pkSourceSystemId) : null, field: t.pkSourceField ?? null, prefix: t.pkPrefix ?? null },
    identity: db.clone(t.identityConfig) || {},
    inputs,
    formulas,
    // 有列来自没接入管道的系统（脏配置）时照实列出，免得页面上「消失」
    orphan_columns: props
      .filter((p) => p.mode === 'MATERIALIZED' && !tasks.some((k) => Number(k.sourceSystemId) === Number(p.sourceSystemId)))
      .map((p) => ({ prop_id: p.id, display_name: p.displayName, source_field: p.sourceField })),
    counts: counts(t),
    preview: { columns: cols, rows },
  }
}

/**
 * 加一张输入表。没有主表时它就是主表：它的主键列成为对象编号；否则 keyField 是「这张表里拿来认人的那一列」。
 * 一个对象 × 一个系统只能接一张表（同步引擎的约束）。
 */
export function addInput(id, body) {
  const t = typeOf(id)
  const sysId = Number(body?.sourceSystemId)
  const collection = isBlank(body?.collection) ? null : String(body.collection)
  const keyField = isBlank(body?.keyField) ? null : String(body.keyField)
  if (!sysId || !collection || !keyField) throw new BizError('选好表和用哪一列')
  const sys = db.mustGet('sourceSystem', sysId, '来源系统不存在')
  if (!db.mock.collections(sys.code).includes(collection)) throw new BizError(`${sys.name} 里没有这张表: ${collection}`)
  if (db.findOne('syncTask', (k) => k.objectTypeId === t.id && Number(k.sourceSystemId) === sysId)) {
    throw new BizError(`${sys.name} 已经有一张表接入这条管道了（一个系统只能接一张表）`)
  }
  const hasMain = t.pkStrategy === 'BORROW' && t.pkSourceSystemId != null
  createTask({ objectTypeId: t.id, sourceSystemId: sysId, config: { collection, record_key_field: keyField } })
  if (!hasMain && t.pkStrategy !== 'MINT') {
    updateType(t.id, { pkStrategy: 'BORROW', pkSourceSystemId: sysId, pkSourceField: keyField, pkPrefix: null })
  } else if (t.status === 'ACTIVE') {
    db.update('objectTypeDef', t.id, { status: 'DRAFT' })
  }
  return detail(t.id)
}

/** 去掉一张输入表：主表不能去；还有列取自它时先去掉列 */
export function removeInput(id, taskId) {
  const t = typeOf(id)
  const k = db.mustGet('syncTask', taskId, '输入表不存在')
  if (k.objectTypeId !== t.id) throw new BizError('这张表不在这条管道里')
  if (isMain(t, k)) throw new BizError('主表提供对象编号，不能去掉')
  if (propsOfType(t.id).some((p) => p.mode === 'MATERIALIZED' && Number(p.sourceSystemId) === Number(k.sourceSystemId))) {
    throw new BizError('还有列取自这张表，先把这些列去掉')
  }
  db.remove('syncRun', (r) => r.taskId === k.id)
  db.remove('syncTask', k.id)
  return detail(t.id)
}

/** 从某张输入表取一列：在对象上新增一个定时同步字段（字段名默认用列名，类型等到业务对象页再细化） */
export function addColumn(id, body) {
  const t = typeOf(id)
  const k = db.mustGet('syncTask', body?.taskId, '输入表不存在')
  if (k.objectTypeId !== t.id) throw new BizError('这张表不在这条管道里')
  const field = isBlank(body?.sourceField) ? null : String(body.sourceField)
  if (!field) throw new BizError('选一列')
  const props = propsOfType(t.id)
  if (props.some((p) => p.mode === 'MATERIALIZED' && Number(p.sourceSystemId) === Number(k.sourceSystemId) && p.sourceField === field)) {
    throw new BizError(`已经取过 ${field} 这一列了`)
  }
  const base = field.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'col'
  let apiName = /^[a-z]/.test(base) ? base : 'f_' + base
  for (let i = 2; props.some((p) => p.apiName === apiName); i++) apiName = base + '_' + i
  createProperty(t.id, {
    apiName,
    displayName: isBlank(body?.displayName) ? field : String(body.displayName),
    dataType: inferType(db.mock.records(db.get('sourceSystem', k.sourceSystemId).code, k.config.collection), field),
    mode: 'MATERIALIZED',
    sourceSystemId: k.sourceSystemId,
    sourceField: field,
    sortOrder: props.length + 1,
  })
  rereadTables(t.id, k.sourceSystemId)
  return detail(t.id)
}

/**
 * 新取一列时的类型：沿用源表的数据结构——按这一列实际的值推断（全是整数 → 整数，全是数字 → 小数，全是真假 → 是否，否则文本）。
 * 平台上不改类型。
 */
function inferType(records, field) {
  const vals = records.map((r) => r[field]).filter((v) => v != null && v !== '')
  if (!vals.length) return 'STRING'
  if (vals.every((v) => typeof v === 'boolean')) return 'BOOL'
  if (vals.every((v) => typeof v === 'number')) return vals.every((v) => Number.isInteger(v)) ? 'INT' : 'DECIMAL'
  return 'STRING'
}

/** 设一列是否必填：必填列为空的行不写入（不认人），记为错误数据 */
export function updateColumn(id, propId, body) {
  const t = typeOf(id)
  const p = db.mustGet('propertyDef', propId, '列不存在')
  if (p.objectTypeId !== t.id || p.mode !== 'MATERIALIZED') throw new BizError('这一列不在这条管道里')
  updateProperty(p.id, { isRequired: body?.required === true })
  rereadTables(t.id, p.sourceSystemId)
  return detail(t.id)
}

/** 只跑这一条管道：主表先跑，保证其他表来认人时对象已经在了 */
export function run(id) {
  const t = typeOf(id)
  const tasks = orderedTasks().filter((k) => k.objectTypeId === t.id)
  if (!tasks.length) throw new BizError('这条管道还没有输入表')
  if (t.status !== 'ACTIVE') throw new BizError(`「${t.displayName}」还是草稿，先到业务对象页启用`)
  const runs = tasks.map((k) => runTask(k.id))
  const sum = (f) => runs.reduce((n, r) => n + (r.stats?.[f] ?? 0), 0)
  return {
    failed: runs.filter((r) => r.status === 'FAILED').map((r) => r.errorMsg),
    fetched: sum('fetched'),
    upserted: sum('upserted'),
    pending: sum('unmatched_to_candidates'),
    issues: sum('dq_alerts'),
  }
}

route('GET', '/api/pipelines', ({ scope }) => list(scope))
route('GET', '/api/pipelines/:id', ({ params }) => detail(params.id))
route('POST', '/api/pipelines/:id/inputs', ({ params, body }) => addInput(params.id, body))
route('DELETE', '/api/pipelines/:id/inputs/:taskId', ({ params }) => removeInput(params.id, params.taskId))
route('POST', '/api/pipelines/:id/columns', ({ params, body }) => addColumn(params.id, body))
route('PUT', '/api/pipelines/:id/columns/:propId', ({ params, body }) => updateColumn(params.id, params.propId, body))
route('POST', '/api/pipelines/:id/run', ({ params }) => run(params.id))
