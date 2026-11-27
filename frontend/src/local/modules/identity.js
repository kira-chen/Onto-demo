/**
 * 身份对齐工作台（对应 IdentityService / IdentityController）：待确认队列裁决 + 别名台账维护 + 统计。
 */
import { BizError, db, now } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'
import { applyRecordToObject, mint, reconcileObject, refreshLookups, resetWatermark, runTask } from './sync'
import { javaString } from '../shared/valueNormalizer'
import * as NameSimilarity from '../shared/nameSimilarity'
import { aliasSystemName } from '../shared/repo'
import { identityConfig } from '../config'

const sv = javaString
const isBlank = (s) => s == null || String(s).trim() === ''
const idEq = (a, b) => a != null && b != null && Number(a) === Number(b)

const findObject = (objectTypeId, ontologyId) =>
  db.findOne('ontObject', (o) => idEq(o.objectTypeId, objectTypeId) && o.ontologyId === ontologyId)

const aliasesOfType = (objectTypeId) => db.find('entityAlias', (a) => idEq(a.objectTypeId, objectTypeId))

const propsOfType = (objectTypeId) =>
  db
    .find('propertyDef', (p) => idEq(p.objectTypeId, objectTypeId))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id)

/** 人工确认的对应关系（裁决确认 FDE: / 手工登记 USER:）——只有这类可以在台账里调整归属 */
const isManualAlias = (a) => /^(FDE|USER):/.test(String(a.confirmedBy ?? ''))

/** 搜索用的写法：忽略大小写、空格和横杠等符号（搜「K201」也能找到位号「K-201」） */
function searchKey(v) {
  return sv(v ?? '').toLowerCase().replace(/[\s\-_·.,，。、()（）/\\#]+/g, '')
}
const hitKw = (kw) => (r) =>
  searchKey(r.display).includes(kw) || searchKey(r.ontology_id).includes(kw) || r.aliases.some((a) => searchKey(a.value).includes(kw))

/** 这条写法所在的源表：同一写法在表里的全部记录（逐条确认页展示用） */
function sameRecordsOf(c) {
  const sys = db.findOne('sourceSystem', (x) => x.code === c.aliasSystem)
  const task = sys && db.findOne('syncTask', (t) => idEq(t.objectTypeId, c.objectTypeId) && idEq(t.sourceSystemId, sys.id))
  const cfg = task?.config
  if (!cfg?.collection || !cfg?.record_key_field) return { total: 0, rows: [] }
  let all = []
  try {
    all = db.mock.records(sys.code, sv(cfg.collection))
  } catch {
    all = []
  }
  const keyField = sv(cfg.record_key_field)
  const rows = all.filter((r) => sv(r[keyField] ?? '').trim() === sv(c.aliasValue))
  return { total: rows.length, rows: rows.slice(0, 20).map((r) => db.clone(r)) }
}

function aliasBrief(a) {
  return {
    id: a.id,
    alias_system: a.aliasSystem,
    alias_system_name: aliasSystemName(a.aliasSystem),
    alias_value: a.aliasValue,
    confidence: a.confidence ?? null,
    confirmed_by: a.confirmedBy ?? null,
    manual: isManualAlias(a),
  }
}

/**
 * 展示名：优先对象类型配置的 display_prop（场景包声明），否则首个有值属性；
 * 都没有时（如从非权威源记录新建、尚无台账属性的对象）用它登记过的第一个叫法，最后才是统一编号。
 */
function displayOf(type, o) {
  const props = o.props || {}
  if (type != null && type.displayProp != null) {
    const v = props[type.displayProp]
    if (v != null) {
      return v
    }
  }
  // 展示字段为空时先用叫法（与对象查询同一口径），再退到其他字段
  const alias = db.findOne('entityAlias', (a) => idEq(a.objectTypeId, o.objectTypeId) && a.ontologyId === o.ontologyId)
  if (alias) return alias.aliasValue
  const first = Object.values(props).find((v) => v != null)
  return first !== undefined ? first : o.ontologyId
}

/** 待确认队列（带候选对象 360° 摘要，供并排比对）；ORDER BY score DESC —— PostgreSQL 下 NULL 排最前 */
/** @param scope 可选：只列当前场景包对象类型的待确认（见 shared/scope.js） */
export function pendingCandidates(scope = null) {
  const pending = db
    .find('aliasCandidate', (c) => c.status === 'PENDING' && inScope.typeId(scope, c.objectTypeId))
    .sort((a, b) => {
      if (a.score == null || b.score == null) {
        if (a.score == null && b.score == null) return 0
        return a.score == null ? -1 : 1
      }
      return b.score - a.score
    })
  const result = []
  for (const c of pending) {
    const item = {}
    item.id = c.id
    item.object_type_id = c.objectTypeId
    const t = db.get('objectTypeDef', c.objectTypeId)
    if (t) item.object_type = { api_name: t.apiName, display_name: t.displayName }
    item.alias_system = c.aliasSystem
    item.alias_system_name = aliasSystemName(c.aliasSystem)
    item.alias_value = c.aliasValue
    item.raw_record = db.clone(c.rawRecord ?? null)
    const same = sameRecordsOf(c)
    item.same_records = same.rows
    item.same_records_total = same.total
    item.candidate_ontology_id = c.candidateOntologyId ?? null
    item.score = c.score ?? null
    item.evidence = db.clone(c.evidence ?? null)
    item.field_labels = fieldLabelsFor(c, t)
    item.created_at = c.createdAt
    // 候选清单：这条外部记录到底跟系统里哪些对象比过、各自像到什么程度。
    // 没有它，页面只能说「没找到疑似对象」，用户无从判断该选谁。
    item.shortlist = shortlistFor(c, t)
    // 右侧区域的上下文：本系统里这类对象一共有多少个、推荐口径是什么
    item.object_pool_total = db.count('ontObject', (x) => idEq(x.objectTypeId, c.objectTypeId))
    item.recommend_min_score = RECOMMEND_CONFIG.minScore
    if (c.candidateOntologyId != null) {
      const o = findObject(c.objectTypeId, c.candidateOntologyId)
      if (o) {
        item.candidate_props = db.clone(o.props || {})
        item.candidate_aliases = db
          .find('entityAlias', (a) => idEq(a.objectTypeId, c.objectTypeId) && a.ontologyId === o.ontologyId)
          .map(aliasBrief)
      }
    }
    result.push(item)
  }
  return result
}

/**
 * 推荐区口径（可配置）：最多列几个、相似度至少多高才算「值得推荐」。
 * 叫法完全对得上的对象不受相似度门槛限制，永远进推荐区。
 */
export const RECOMMEND_CONFIG = {
  limit: identityConfig.recommendLimit,
  minScore: identityConfig.recommendMinScore,
}

/** 把一个对象渲染成可选项：展示名 + 相似度 + 它已有的叫法（标出与外部写法相同的那条） */
function choiceRow(o, type, objectTypeId, probe) {
  const display = sv(displayOf(type, o))
  const aliasRows = db.find(
    'entityAlias',
    (a) => idEq(a.objectTypeId, objectTypeId) && a.ontologyId === o.ontologyId
  )
  const normProbe = NameSimilarity.normalize(probe)
  const seen = new Set()
  const aliases = []
  for (const a of aliasRows) {
    const v = sv(a.aliasValue)
    if (seen.has(v)) continue
    seen.add(v)
    aliases.push({
      value: v,
      source: aliasSystemName(a.aliasSystem),
      same_as_probe: NameSimilarity.normalize(v) === normProbe,
    })
  }
  aliases.sort((a, b) => Number(b.same_as_probe) - Number(a.same_as_probe))
  return {
    ontology_id: o.ontologyId,
    display,
    score: Math.round(NameSimilarity.similarity(probe, display) * 100) / 100,
    aliases: aliases.slice(0, 8),
    /** 有一条叫法与外部写法完全相同 —— 最有说服力的证据 */
    exact_alias_hit: aliases.some((a) => a.same_as_probe),
    props: db.clone(o.props || {}),
  }
}

/** 这条待确认用来比对的外部名称 */
function probeOf(c) {
  const ev = c.evidence || {}
  return ev.record_value != null && !isBlank(sv(ev.record_value)) ? sv(ev.record_value) : sv(c.aliasValue)
}

function sortChoices(rows) {
  return rows.sort(
    (a, b) =>
      Number(b.exact_alias_hit) - Number(a.exact_alias_hit) ||
      b.score - a.score ||
      (a.ontology_id < b.ontology_id ? -1 : 1)
  )
}

/**
 * 推荐区：够像（或叫法完全对得上）的前几个对象。
 * 达不到门槛时返回空 —— 与其给一堆 17% 的干扰项，不如明说「没有够像的，请自己搜」。
 */
function shortlistFor(c, type) {
  const probe = probeOf(c)
  const rows = db
    .find('ontObject', (x) => idEq(x.objectTypeId, c.objectTypeId))
    .map((o) => choiceRow(o, type, c.objectTypeId, probe))
  const worthy = rows.filter((r) => r.exact_alias_hit || r.score >= RECOMMEND_CONFIG.minScore)
  return sortChoices(worthy).slice(0, RECOMMEND_CONFIG.limit)
}

/**
 * 关键词搜索该对象类型下的对象（待确认卡片的「自己找」区）。
 * 名称与任意叫法都能命中；关键词为空时返回按相似度排序的前若干个，方便直接浏览。
 */
export function searchObjectsForCandidate(candidateId, keyword, limit = 20) {
  const c = db.mustGet('aliasCandidate', candidateId, '待确认记录不存在: ' + candidateId)
  const type = db.get('objectTypeDef', c.objectTypeId)
  const probe = probeOf(c)
  const kw = searchKey(keyword)
  let rows = db
    .find('ontObject', (x) => idEq(x.objectTypeId, c.objectTypeId))
    .map((o) => choiceRow(o, type, c.objectTypeId, probe))
  if (kw !== '') rows = rows.filter(hitKw(kw))
  return {
    total_objects: db.count('ontObject', (x) => idEq(x.objectTypeId, c.objectTypeId)),
    matched: rows.length,
    rows: sortChoices(rows).slice(0, limit),
  }
}

/**
 * 裁决候选。accept=true 时写入 entity_alias（confidence=score，confirmed_by=当前用户），
 * 并立即把候选携带的原始记录合并进对象，不必等下轮同步。
 * 后端为 @Transactional：任一校验失败整体回滚，故此处先校验再落写。
 *
 * @param targetOntologyId 可选：无候选/候选不对时人工指定归属
 * @param createNew 可选：系统里确实没有这个对象 —— 以这条外部记录新建一个对象（编号自动生成），
 *                  不再只能驳回丢弃。与 targetOntologyId 互斥。
 */
/** 叫法对照变了（确认、撤销、改归属、手工登记）之后，引用它的外键字段跟着重算 */
const thenRefresh = (fn) => (...args) => {
  const out = fn(...args)
  refreshLookups()
  return out
}

export const decide = thenRefresh(decideInner)
function decideInner(candidateId, accept, targetOntologyId, decidedBy, createNew = false) {
  const c = db.mustGet('aliasCandidate', candidateId, '候选不存在: ' + candidateId)
  if (c.status !== 'PENDING') {
    throw new BizError('这条已经处理过了（' + ({ ACCEPTED: '已确认', REJECTED: '已忽略' }[c.status] || c.status) + '）')
  }
  const r = {}
  if (!accept) {
    db.update('aliasCandidate', c.id, { decidedBy, decidedAt: now(), status: 'REJECTED' })
    r.status = 'REJECTED'
    return r
  }
  if (createNew && !isBlank(targetOntologyId)) {
    throw new BizError('「新建对象」与「指定归属对象」只能二选一')
  }
  const type = db.mustGet('objectTypeDef', c.objectTypeId, '对象类型不存在')
  // entity_alias UNIQUE (object_type_id, alias_system, alias_value)：后端此处会因唯一约束报 500
  const dup = db.findOne(
    'entityAlias',
    (a) => idEq(a.objectTypeId, type.id) && a.aliasSystem === c.aliasSystem && a.aliasValue === c.aliasValue
  )
  if (dup) {
    throw new Error(
      `duplicate key value violates unique constraint "entity_alias_object_type_id_alias_system_alias_value_key"`
    )
  }
  if (createNew) {
    return createFromCandidate(c, type, decidedBy)
  }
  const ontologyId = !isBlank(targetOntologyId) ? targetOntologyId : c.candidateOntologyId
  if (ontologyId == null) {
    throw new BizError('系统没有推荐的对象，请先选一个')
  }
  if (!findObject(type.id, ontologyId)) {
    throw new BizError('要确认的对象不存在: ' + ontologyId)
  }

  db.insert('entityAlias', {
    objectTypeId: type.id,
    ontologyId,
    aliasSystem: c.aliasSystem,
    aliasValue: c.aliasValue,
    confidence: c.score == null ? 0.9 : c.score,
    confirmedBy: 'FDE:' + decidedBy,
  })

  // 裁决通过即补数：候选携带的原始记录直接合并进对象
  if (c.rawRecord != null) {
    const source = db.findOne('sourceSystem', (s) => s.code === c.aliasSystem)
    if (source) {
      applyRecordToObject(type, source, propsOfType(type.id), ontologyId, c.rawRecord)
      // 认进来的这条记录可能和该对象已有的行取值不一致：按「多行取共同值」重新核对
      reconcileObject(type, source, ontologyId)
    }
  }
  db.update('aliasCandidate', c.id, { decidedBy, decidedAt: now(), status: 'ACCEPTED' })
  r.status = 'ACCEPTED'
  r.ontology_id = ontologyId
  return r
}

/**
 * 以待确认记录新建对象：编号按对象类型的 pk_prefix 生成（未声明时用 new_），
 * 登记这条外部叫法（人工确认），并带入该源系统能提供的物化属性。
 * 注意：对象类型若以权威源主键为准（BORROW），权威源日后补录同一实体时会另建一个对象，届时需人工合并。
 */
function createFromCandidate(c, type, decidedBy) {
  let ontologyId = mint(type.pkPrefix ?? 'new_')
  while (findObject(type.id, ontologyId)) ontologyId = mint(type.pkPrefix ?? 'new_')

  const source = db.findOne('sourceSystem', (s) => s.code === c.aliasSystem)
  if (source && c.rawRecord != null) {
    applyRecordToObject(type, source, propsOfType(type.id), ontologyId, c.rawRecord)
  }
  // 源系统不提供任何本类型属性时 applyRecordToObject 仍会建出空对象；源系统已被删除时兜底建一个
  if (!findObject(type.id, ontologyId)) {
    db.insert('ontObject', { objectTypeId: type.id, ontologyId, props: {}, syncedAt: now() })
  }
  db.insert('entityAlias', {
    objectTypeId: type.id,
    ontologyId,
    aliasSystem: c.aliasSystem,
    aliasValue: c.aliasValue,
    confidence: 1,
    confirmedBy: 'FDE:' + decidedBy,
  })
  db.update('aliasCandidate', c.id, { decidedBy, decidedAt: now(), status: 'ACCEPTED' })
  return { status: 'ACCEPTED', ontology_id: ontologyId, created: true }
}

/**
 * 调整人工确认的对应关系：把这条叫法改归到同类型的另一个对象。
 * 只改对应关系本身——此前已合并进原对象的数据保持不变；经该叫法关联的记录（如点检记录 → 设备）
 * 在读取时按台账解析，因此立即跟随到新对象；该源记录下次被同步时写入新对象。
 * 系统自动识别（AUTO:）的对应关系由规则产生，不在这里改。
 */
export const reassignAlias = thenRefresh(reassignAliasInner)
function reassignAliasInner(aliasId, targetOntologyId, user) {
  const a = db.mustGet('entityAlias', aliasId, '叫法不存在: ' + aliasId)
  if (!isManualAlias(a)) {
    throw new BizError('这条对应关系是系统按规则自动识别的，不能手工改归属')
  }
  if (isBlank(targetOntologyId)) {
    throw new BizError('请指定要改归到哪个对象')
  }
  const target = sv(targetOntologyId)
  if (target === a.ontologyId) {
    throw new BizError('已经对应在这个对象上了')
  }
  if (!findObject(a.objectTypeId, target)) {
    throw new BizError('要改成的对象不存在: ' + target)
  }
  const from = a.ontologyId
  db.update('entityAlias', a.id, { ontologyId: target, confidence: 1, confirmedBy: 'FDE:' + user })
  return { ...aliasBrief(db.get('entityAlias', a.id)), from_ontology_id: from, ontology_id: target }
}

/** 调整归属时找目标对象：与待确认的「自己找」同口径，按这条叫法算相似度，并排除当前归属 */
export function searchObjectsForAlias(aliasId, keyword, limit = 20) {
  const a = db.mustGet('entityAlias', aliasId, '叫法不存在: ' + aliasId)
  const type = db.get('objectTypeDef', a.objectTypeId)
  const probe = sv(a.aliasValue)
  const kw = searchKey(keyword)
  let rows = db
    .find('ontObject', (x) => idEq(x.objectTypeId, a.objectTypeId) && x.ontologyId !== a.ontologyId)
    .map((o) => choiceRow(o, type, a.objectTypeId, probe))
  if (kw !== '') rows = rows.filter(hitKw(kw))
  return { matched: rows.length, rows: sortChoices(rows).slice(0, limit) }
}

/** 别名台账：按对象聚合（TreeMap → ontology_id 升序），一行一个对象、别名为 chips */
/**
 * @param manualOnly 只要人工确认的叫法（身份合并页「已确认」用）；系统按规则自动识别的不列，
 *                   没有人工确认叫法的对象整行不出现
 */
export function ledger(objectTypeId, manualOnly = false) {
  const type = db.get('objectTypeDef', objectTypeId) || null
  const byOntology = new Map()
  for (const a of aliasesOfType(objectTypeId)) {
    if (manualOnly && !isManualAlias(a)) continue
    if (!byOntology.has(a.ontologyId)) byOntology.set(a.ontologyId, [])
    byOntology.get(a.ontologyId).push(a)
  }
  const keys = [...byOntology.keys()].sort((x, y) => (x === y ? 0 : x < y ? -1 : 1))
  const result = []
  for (const ontologyId of keys) {
    const row = {}
    row.ontology_id = ontologyId
    const o = findObject(objectTypeId, ontologyId)
    if (o) row.display = db.clone(displayOf(type, o))
    row.aliases = byOntology.get(ontologyId).map(aliasBrief)
    result.push(row)
  }
  return result
}

export const addAlias = thenRefresh(addAliasInner)
function addAliasInner(objectTypeId, ontologyId, aliasSystem, aliasValue, user) {
  if (!findObject(objectTypeId, ontologyId)) {
    throw new BizError('对象不存在: ' + ontologyId)
  }
  const exists = db.findOne(
    'entityAlias',
    (a) => idEq(a.objectTypeId, objectTypeId) && a.aliasSystem === aliasSystem && a.aliasValue === aliasValue
  )
  if (exists) {
    throw new BizError('这个叫法已经登记给 ' + exists.ontologyId + ' 了（同一个叫法只能指向一个对象）')
  }
  const alias = db.insert('entityAlias', {
    objectTypeId,
    ontologyId,
    aliasSystem,
    aliasValue,
    confidence: 1,
    confirmedBy: 'USER:' + user,
  })
  return db.clone(alias)
}

/** deleteById：不存在时静默 */
export function removeAlias(aliasId) {
  db.remove('entityAlias', aliasId)
  refreshLookups()
}

/** 顶部统计条：已归户 / 待确认 / 多源覆盖率 */
export function stats(scope = null) {
  const result = []
  for (const t of db.all('objectTypeDef').filter((x) => inScope.typeId(scope, x.id))) {
    const objects = db.count('ontObject', (o) => idEq(o.objectTypeId, t.id))
    const aliases = aliasesOfType(t.id)
    const systemsByOntology = new Map()
    for (const a of aliases) {
      if (!systemsByOntology.has(a.ontologyId)) systemsByOntology.set(a.ontologyId, new Set())
      systemsByOntology.get(a.ontologyId).add(a.aliasSystem)
    }
    let multiSource = 0
    for (const s of systemsByOntology.values()) {
      if (s.size >= 2) multiSource++
    }
    const row = {}
    row.object_type = t.apiName
    row.display_name = t.displayName
    row.objects = objects
    row.aliases = aliases.length
    row.pending = db.count('aliasCandidate', (c) => idEq(c.objectTypeId, t.id) && c.status === 'PENDING')
    row.multi_source_rate = objects === 0 ? 0 : Math.round((multiSource * 100.0) / objects) / 100.0
    result.push(row)
  }
  return result
}

/**
 * 外部记录各字段的中文说明（给待确认卡片摊开原始记录时用）：
 *  1) 本类型里「取自该源系统」的属性：源字段名 → 属性显示名；
 *  2) 场景包 presentation.tables 里该源表的字段说明（手写增强）。
 * 全部按声明推出，引擎不认任何具体字段名。
 */
function fieldLabelsFor(c, type) {
  const labels = {}
  const sys = db.findOne('sourceSystem', (x) => x.code === c.aliasSystem)
  if (type && sys) {
    for (const p of db.find('propertyDef', (x) => x.objectTypeId === type.id && x.sourceSystemId === sys.id && x.sourceField)) {
      labels[p.sourceField] = p.displayName
    }
  }
  for (const item of db.scenarios.list()) {
    const tables = db.scenarios.get(item.code)?.presentation?.tables || {}
    for (const t of Object.values(tables)) {
      for (const f of t.fields || []) if (f.name && f.label && labels[f.name] == null) labels[f.name] = f.label
    }
  }
  return labels
}

/* ---------------- 路由登记 ---------------- */

route('GET', '/api/identity/candidates', ({ scope }) => pendingCandidates(scope))

/** 裁决：{accept: true|false, target_ontology_id?, create_new?, decided_by} */
route('POST', '/api/identity/candidates/:id/decide', ({ params, body }) => {
  const b = body || {}
  const accept = b.accept === true
  const target = b.target_ontology_id == null ? null : sv(b.target_ontology_id)
  const decidedBy = 'decided_by' in b ? sv(b.decided_by) : 'demo'
  return decide(params.id, accept, target, decidedBy, b.create_new === true)
})

/** ?objectTypeId=&manual=1（只看人工确认） */
route('GET', '/api/identity/ledger', ({ query }) =>
  // 页面经 axios params 传入的是原值（数字 1），URL 查询串传入的是字符串，两种都认
  ledger(Number(query.objectTypeId), ['1', 'true'].includes(String(query.manual)))
)

/** 手工新增别名（运行时确认链路的台账代偿） */
route('GET', '/api/identity/candidates/:id/search-objects', ({ params, query }) =>
  searchObjectsForCandidate(params.id, query.q, query.limit == null ? 20 : Number(query.limit))
)

route('POST', '/api/identity/aliases', ({ body }) => {
  const b = body || {}
  const objectTypeId = Number(sv(b.object_type_id))
  if (Number.isNaN(objectTypeId)) {
    throw new Error(`For input string: "${sv(b.object_type_id)}"`)
  }
  return addAlias(
    objectTypeId,
    sv(b.ontology_id),
    sv(b.alias_system),
    sv(b.alias_value),
    'user' in b ? sv(b.user) : 'demo'
  )
})

/** 调整人工确认的对应关系：{ontology_id, user} */
route('PUT', '/api/identity/aliases/:id', ({ params, body }) => {
  const b = body || {}
  return reassignAlias(params.id, b.ontology_id == null ? null : sv(b.ontology_id), 'user' in b ? sv(b.user) : 'demo')
})

route('GET', '/api/identity/aliases/:id/search-objects', ({ params, query }) =>
  searchObjectsForAlias(params.id, query.q, query.limit == null ? 20 : Number(query.limit))
)

/**
 * 撤销一次认定：删掉这条叫法，并把它来源的那张表整表重读一遍——
 * 这个写法认不上了，会立刻重新出现在「待确认解析结果」里，可以重新认。
 */
route('DELETE', '/api/identity/aliases/:id', ({ params }) => {
  const a = db.get('entityAlias', params.id)
  removeAlias(params.id)
  const sys = a && db.findOne('sourceSystem', (x) => x.code === a.aliasSystem)
  const task = sys && db.findOne('syncTask', (t) => idEq(t.objectTypeId, a.objectTypeId) && idEq(t.sourceSystemId, sys.id))
  if (task) {
    resetWatermark(task.id)
    try {
      runTask(task.id)
    } catch {
      /* 对象是草稿、来源停用时不重读，等下次运行管道 */
    }
  }
  return null
})

route('GET', '/api/identity/stats', ({ scope }) => stats(scope))
