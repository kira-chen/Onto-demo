/**
 * 浏览器内的「数据库」：一张表一个数组，字段名与后端 JPA 实体的 JSON 序列化一致（camelCase），
 * id 自增，时间戳为 ISO 字符串。所有写操作后调用 db.save() 落到 localStorage。
 *
 * 表名 = 后端表名的 camelCase：sourceSystem / objectTypeDef / propertyDef / linkDef / entityAlias /
 * aliasCandidate / ontObject / syncTask / syncRun / dqAlert / virtualFetchLog / modelDraft /
 * actionTypeDef / ontologyEdit / valueType / sharedPropertyType / interfaceType / interfaceProperty /
 * objectTypeInterface / functionDef / functionRun（函数层，2026-10-13 起仅本地数据层）/
 * automationRule / automationRun / todo（自动化规则与待办，2026-10-21 T4，仅本地数据层）/ simulation（情景模拟，T5）。
 *
 * 另有两块非表数据：
 * - scenarios：场景包定义（code -> {def, origin}），内置场景每次启动从打包资源重新登记，导入的持久化；
 * - mock：源系统集合数据注册表（sys -> collection -> {keyField, records}），由场景包登记，
 *   等价于后端的 MockDataService，重启（刷新）时由 scenarios 重建。
 */
import { attachPersist } from './persist'
import { shiftDaysOf, shiftRecords } from './shared/dateShift'

export const TABLES = [
  'sourceSystem',
  'objectTypeDef',
  'propertyDef',
  'linkDef',
  'entityAlias',
  'aliasCandidate',
  'ontObject',
  'syncTask',
  'syncRun',
  'dqAlert',
  'virtualFetchLog',
  'modelDraft',
  'actionTypeDef',
  'ontologyEdit',
  'valueType',
  'sharedPropertyType',
  'interfaceType',
  'interfaceProperty',
  'objectTypeInterface',
  'functionDef',
  'functionRun',
  'automationRule',
  'automationRun',
  'todo',
  'simulation',
  'chatSession',
]

/** 没有 updatedAt 列的表（与后端 schema 一致，避免多出字段） */
const NO_UPDATED_AT = new Set([
  'linkDef',
  'entityAlias',
  'aliasCandidate',
  'ontObject',
  'syncTask',
  'syncRun',
  'dqAlert',
  'virtualFetchLog',
  'ontologyEdit',
  'interfaceProperty',
  'objectTypeInterface',
  'functionRun',
  'automationRun',
])
/** 没有 createdAt 列的表 */
const NO_CREATED_AT = new Set(['syncRun', 'virtualFetchLog', 'interfaceProperty', 'objectTypeInterface'])

const state = {
  seq: 1,
  tables: Object.fromEntries(TABLES.map((t) => [t, []])),
  /** code -> { def, origin } */
  scenarios: {},
  /** 对场景包源数据的本机修改：code -> { 'sys/collection': records }，登记场景包时覆盖其 records */
  overrides: {},
  /**
   * 对场景包模型的本机替换（AI 建模启用，2026-10-20）：code -> { model: {MODEL_KEYS...}, draftId, replacedAt }。
   * 场景包与一套业务对象 1:1：替换后 get(code) 返回「源数据不变 + 新模型」，可恢复出厂。
   */
  modelOverrides: {},
  /** 对场景包基本信息的本机修改（2026-10-20，目前只有简介）：code -> { description }，清空即恢复出厂 */
  infoOverrides: {},
}

/** 场景包里属于「模型」的部分（源系统与源数据不在内）：AI 模型替换时整体换掉，缺的按空处理 */
// automations 引用模型里的对象与动作，随模型一起换：AI 生成的模型不带规则，替换后该场景包就没有自动化规则
export const MODEL_KEYS = ['value_types', 'shared_property_types', 'interfaces', 'object_types', 'sync_tasks', 'action_types', 'functions', 'automations']

/** 运行时派生：sys -> collection -> { keyField, records } */
let mockData = {}
/** 自上次落盘后是否有改动（只读请求不触发序列化） */
let dirty = false
/** 数据版本：这些表任一写入就 +1，读时缓存（函数支撑属性）按它判断是否作废 */
const VERSIONED = new Set(['ontObject', 'propertyDef', 'functionDef', 'linkDef', 'objectTypeDef'])
let version = 1
function bump(table) {
  if (VERSIONED.has(table)) version++
}

export const now = () => new Date().toISOString()

function clone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v))
}

function normId(id) {
  return id == null ? id : Number(id)
}

export class BizError extends Error {
  constructor(message, code = 400) {
    super(message)
    this.name = 'BizError'
    this.code = code
  }
}

export const db = {
  /** 全表（活引用，只读使用；要改请走 update/remove） */
  all(table) {
    return tbl(table)
  },
  get(table, id) {
    const n = normId(id)
    return tbl(table).find((r) => r.id === n)
  },
  /** 取不到抛业务错误（对应后端 orElseThrow） */
  mustGet(table, id, message) {
    const r = db.get(table, id)
    if (!r) throw new BizError(message || `${table} 不存在: ${id}`)
    return r
  },
  find(table, pred) {
    return tbl(table).filter(pred)
  },
  findOne(table, pred) {
    return tbl(table).find(pred)
  },
  count(table, pred) {
    return pred ? tbl(table).filter(pred).length : tbl(table).length
  },
  nextId() {
    return state.seq++
  },
  /** 插入：分配 id 与时间戳，返回存入的对象（活引用） */
  insert(table, row) {
    const t = tbl(table)
    const r = { ...row }
    if (r.id == null) r.id = state.seq++
    else {
      r.id = normId(r.id)
      if (r.id >= state.seq) state.seq = r.id + 1
    }
    const ts = now()
    if (!NO_CREATED_AT.has(table) && !r.createdAt) r.createdAt = ts
    if (!NO_UPDATED_AT.has(table) && !r.updatedAt) r.updatedAt = ts
    t.push(r)
    dirty = true
    bump(table)
    return r
  },
  /** 部分更新（undefined 字段忽略），返回更新后的对象 */
  update(table, id, patch) {
    const r = db.get(table, id)
    if (!r) throw new BizError(`${table} 不存在: ${id}`)
    for (const [k, v] of Object.entries(patch || {})) {
      if (v !== undefined && k !== 'id') r[k] = v
    }
    if (!NO_UPDATED_AT.has(table)) r.updatedAt = now()
    dirty = true
    bump(table)
    return r
  },
  /** 整体替换（保留 id / createdAt） */
  replace(table, id, row) {
    const t = tbl(table)
    const idx = t.findIndex((r) => r.id === normId(id))
    if (idx < 0) throw new BizError(`${table} 不存在: ${id}`)
    const old = t[idx]
    const r = { ...row, id: old.id, createdAt: old.createdAt }
    if (!NO_UPDATED_AT.has(table)) r.updatedAt = now()
    t[idx] = r
    dirty = true
    bump(table)
    return r
  },
  /** 删除：参数为 id 或谓词，返回删除条数 */
  remove(table, idOrPred) {
    const t = tbl(table)
    const pred = typeof idOrPred === 'function' ? idOrPred : (r) => r.id === normId(idOrPred)
    let n = 0
    for (let i = t.length - 1; i >= 0; i--) {
      if (pred(t[i])) {
        t.splice(i, 1)
        n++
      }
    }
    if (n) {
      dirty = true
      bump(table)
    }
    return n
  },
  /** 深拷贝（返回给调用方前解耦活引用时用） */
  clone,
  /** 当前数据版本（见 VERSIONED） */
  version() {
    return version
  },
  /** 外部直接改了活引用（如动作就地改 props）时手动推进版本 */
  touch() {
    version++
    dirty = true
  },

  /* ---------------- 场景包仓库（对应 ScenarioStore） ---------------- */
  scenarios: {
    /** 登记场景包并把集合数据推进 mock 注册表；校验规则与后端一致 */
    register(def, origin) {
      const code = str(def?.code)
      if (!code || !str(def?.name)) throw new BizError('场景包缺少 code 或 name')
      const sources = asList(def.source_systems)
      if (!sources.length || !asList(def.object_types).length) {
        throw new BizError('场景包必须包含 source_systems 与 object_types')
      }
      for (const ss of sources) {
        const sysCode = str(ss.code)
        if (!sysCode) throw new BizError('场景包 source_systems 缺少 code')
        for (const coll of asList(ss.collections)) {
          const name = str(coll.name)
          const keyField = str(coll.key_field)
          if (!name || !keyField) throw new BizError(`场景包集合缺少 name 或 key_field（源 ${sysCode}）`)
          if (coll.records == null) throw new BizError(`场景包集合缺少 records（源 ${sysCode} 集合 ${name}）`)
          const edited = state.overrides[code]?.[`${sysCode}/${name}`]
          // 没被改过的表按「数据截止日」把业务日期挪到今天附近；改过的表（动作回写）存的已是挪过的值
          const records = edited ?? shiftRecords(asList(coll.records), asList(coll.date_fields), shiftDaysOf(def))
          db.mock.register(sysCode, name, keyField, asList(records), str(coll.change_field))
        }
      }
      state.scenarios[code] = { def, origin }
      dirty = true
    },
    /** 撤销登记（导入失败回滚用），并按「内置 → 导入」顺序重建 mock 注册表 */
    unregister(code) {
      delete state.scenarios[code]
      dirty = true
      db.scenarios.rebuildMock()
    },
    /**
     * 按与后端 ScenarioStore 一致的优先级重建 mock 注册表：先内置、后导入（同源同名集合后者覆盖）。
     * 刷新恢复与回滚后都要走这里，保证优先级不随会话变化。
     */
    rebuildMock() {
      mockData = {}
      const entries = Object.entries(state.scenarios)
      for (const origin of ['BUILTIN', 'IMPORTED']) {
        for (const [code, v] of entries) {
          if (v.origin !== origin) continue
          try {
            db.scenarios.register(v.def, v.origin)
          } catch (e) {
            console.warn(`[db] 场景包 ${code} 重新登记失败，已移除`, e)
            delete state.scenarios[code]
          }
        }
      }
    },
    /** 当前生效的定义：模型被替换过则「源数据不变 + 替换后的模型」 */
    get(code) {
      const def = state.scenarios[code]?.def
      if (!def) return def
      const o = state.modelOverrides[code]
      const info = state.infoOverrides[code]
      return o || info ? { ...def, ...(o ? o.model : {}), ...(info || {}) } : def
    },
    /** 修改场景包简介（存本机）；传空即恢复出厂简介 */
    setDescription(code, description) {
      if (!state.scenarios[code]) throw new BizError('场景包不存在: ' + code)
      const d = description == null ? '' : String(description).trim()
      if (d === '') delete state.infoOverrides[code]
      else state.infoOverrides[code] = { description: d }
      dirty = true
    },
    descriptionEdited(code) {
      return state.infoOverrides[code]?.description != null
    },
    /** 用新模型替换场景包的模型（只存替换件，出厂定义保留） */
    setModel(code, model, meta = {}) {
      if (!state.scenarios[code]) throw new BizError('场景包不存在: ' + code)
      const m = {}
      for (const k of MODEL_KEYS) m[k] = clone(asList(model?.[k]))
      state.modelOverrides[code] = { model: m, ...meta, replacedAt: new Date().toISOString() }
      dirty = true
    },
    /** 恢复出厂模型 */
    resetModel(code) {
      if (state.modelOverrides[code]) {
        delete state.modelOverrides[code]
        dirty = true
      }
    },
    /** 模型是否被替换过：{draftId, replacedAt} 或 null */
    modelOverrideOf(code) {
      const o = state.modelOverrides[code]
      return o ? { draftId: o.draftId ?? null, replacedAt: o.replacedAt } : null
    },
    originOf(code) {
      return state.scenarios[code]?.origin ?? null
    },
    /** 某源系统的某张表是哪个场景包声明的（多个场景包声明同一张表时，取当前生效的那个：导入的优先于内置的） */
    codeOfCollection(sys, collection) {
      let found = null
      for (const origin of ['BUILTIN', 'IMPORTED']) {
        for (const [code, v] of Object.entries(state.scenarios)) {
          if (v.origin !== origin) continue
          const hit = asList(v.def?.source_systems).some(
            (s) => s.code === sys && asList(s.collections).some((c) => c.name === collection)
          )
          if (hit) found = code
        }
      }
      return found
    },
    /** 某集合当前生效的记录（本机改过则返回改后的） */
    recordsOf(code, sys, collection) {
      const edited = state.overrides[code]?.[`${sys}/${collection}`]
      if (edited) return edited
      const def = state.scenarios[code]?.def
      const coll = asList(def?.source_systems)
        .find((s) => s.code === sys)
        ?.collections?.find((c) => c.name === collection)
      return shiftRecords(asList(coll?.records), asList(coll?.date_fields), shiftDaysOf(def))
    },
    editedCollections(code) {
      return Object.keys(state.overrides[code] || {})
    },
    /** 保存对某集合的本机修改，并立即让 mock 注册表生效（已同步的对象要重新同步才会变） */
    setRecords(code, sys, collection, records) {
      if (!state.scenarios[code]) throw new BizError('场景包不存在: ' + code)
      ;(state.overrides[code] ||= {})[`${sys}/${collection}`] = clone(records)
      dirty = true
      db.scenarios.rebuildMock()
    },
    /** 源数据本机修改的快照 / 还原（沙箱试跑与情景模拟用：动作会回写源表，试完要连源数据一起还原） */
    snapshotOverrides() {
      return clone(state.overrides)
    },
    restoreOverrides(snap) {
      state.overrides = clone(snap) || {}
      dirty = true
      db.scenarios.rebuildMock()
    },
    /** 丢弃对该场景包的全部本机修改，回到出厂数据 */
    resetRecords(code) {
      if (state.overrides[code]) {
        delete state.overrides[code]
        dirty = true
        db.scenarios.rebuildMock()
      }
    },
    list() {
      return Object.entries(state.scenarios).map(([code, { def, origin }]) => ({
        code,
        name: def.name,
        description: db.scenarios.get(code)?.description ?? def.description,
        origin,
        source_systems: asList(def.source_systems).length,
        object_types: asList(db.scenarios.get(code)?.object_types).length,
      }))
    },
  },

  /* ---------------- mock 源数据注册表（对应 MockDataService） ---------------- */
  mock: {
    register(sys, collection, keyField, records, changeField = null) {
      if (!mockData[sys]) mockData[sys] = {}
      mockData[sys][collection] = { keyField, changeField, records: clone(records) }
    },
    hasSystem(sys) {
      return !!mockData[sys]
    },
    collections(sys) {
      return Object.keys(mockData[sys] || {})
    },
    records(sys, collection) {
      const c = mockData[sys]?.[collection]
      if (!c) throw new BizError(`mock 源 ${sys} 无集合 ${collection}`)
      return c.records
    },
    keyField(sys, collection) {
      return mockData[sys]?.[collection]?.keyField ?? null
    },
    /** 该集合声明的增量字段（场景包 collections[].change_field），没声明则 null = 全量 */
    changeField(sys, collection) {
      return mockData[sys]?.[collection]?.changeField ?? null
    },
    byId(sys, collection, id) {
      const keyField = db.mock.keyField(sys, collection)
      if (!keyField) return undefined
      return db.mock.records(sys, collection).find((r) => String(r[keyField]) === String(id))
    },
    /**
     * 改写某张源表（动作回写用）：mutate 拿到这张表当前记录的副本，就地改；改完作为本机修改保存并立即生效。
     * 表归属哪个场景包按 codeOfCollection 判定（导入的优先于内置的）。
     */
    writeRecords(sys, collection, mutate) {
      const code = db.scenarios.codeOfCollection(sys, collection)
      if (!code) throw new BizError(`源表 ${sys}/${collection} 不属于任何场景包，无法写入`)
      const records = clone(db.scenarios.recordsOf(code, sys, collection))
      const out = mutate(records)
      db.scenarios.setRecords(code, sys, collection, records)
      return out
    },
    /** 全部记录的字段并集 */
    fields(sys, collection) {
      const s = new Set()
      db.mock.records(sys, collection).forEach((r) => Object.keys(r).forEach((k) => s.add(k)))
      return [...s]
    },
    /** 某字段实际出现过的去重值 */
    observedValues(sys, collection, field) {
      const s = new Set()
      for (const r of db.mock.records(sys, collection)) {
        if (r[field] != null) s.add(String(r[field]))
      }
      return [...s]
    },
  },

  save() {
    if (!dirty) return
    persist()
    dirty = false
  },
}

function tbl(table) {
  const t = state.tables[table]
  if (!t) throw new Error(`未知表: ${table}`)
  return t
}

export function str(o) {
  return o == null || String(o).trim() === '' ? null : String(o)
}

export function asList(o) {
  return Array.isArray(o) ? o : []
}

/* ---------------- 持久化 ---------------- */
const persist = attachPersist('db', {
  version: 1,
  snapshot: () => ({
    seq: state.seq,
    tables: state.tables,
    // 只持久化运行时导入的场景包；内置的每次启动从打包资源重新登记
    scenarios: Object.fromEntries(
      Object.entries(state.scenarios).filter(([, v]) => v.origin === 'IMPORTED')
    ),
    overrides: state.overrides,
    modelOverrides: state.modelOverrides,
    infoOverrides: state.infoOverrides,
  }),
  restore: (data) => {
    if (!data || typeof data !== 'object') return
    state.seq = Number(data.seq) || 1
    for (const t of TABLES) state.tables[t] = Array.isArray(data.tables?.[t]) ? data.tables[t] : []
    state.overrides = data.overrides && typeof data.overrides === 'object' ? data.overrides : {}
    state.modelOverrides = data.modelOverrides && typeof data.modelOverrides === 'object' ? data.modelOverrides : {}
    state.infoOverrides = data.infoOverrides && typeof data.infoOverrides === 'object' ? data.infoOverrides : {}
    // 导入过的场景包先记下，等内置场景登记完再由 index.js 统一 rebuildMock（保证内置在前、导入在后）
    state.scenarios = {}
    for (const [code, v] of Object.entries(data.scenarios || {})) {
      if (v && v.def) state.scenarios[code] = { def: v.def, origin: 'IMPORTED' }
    }
  },
})
