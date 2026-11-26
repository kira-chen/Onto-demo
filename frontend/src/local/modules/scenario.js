/**
 * 场景包声明式导入（对应 ScenarioService + ScenarioController + DemoController）：
 * 把「源系统 + 本体模型 + 同步任务 + 动作」从 JSON 配入系统。
 * ScenarioStore 由 db.scenarios / db.mock 承担（内置场景在 local/index.js 登记，导入的自动持久化）。
 * 后端 importScenario 是 @Transactional：这里在导入前快照全部表，任一步失败整体回滚。
 */
import { BizError, TABLES, asList, db, str } from '../db'
import { route } from '../router'
import { isMap, javaInt, jstr } from '../shared/entity'
import * as modeling from './modeling'
import { registerFunction } from './functionLayer'
import { registerRule, removeAll as removeAllRules, removeRulesOfScenario } from './automation'

const BUILTIN_SCENARIO = 'customer-chasing'

/** 事务模拟：快照全部表，失败时整体恢复（seq 不回退，无副作用） */
function transactional(fn) {
  const snapshot = TABLES.map((t) => [t, db.clone(db.all(t))])
  try {
    return fn()
  } catch (e) {
    for (const [t, rows] of snapshot) {
      const live = db.all(t)
      live.splice(0, live.length, ...rows)
    }
    throw e
  }
}

/** 导入已注册的场景包（内置或已上传） */
export function importScenario(code) {
  const def = db.scenarios.get(code)
  if (!def) throw new BizError(`场景包不存在: ${code}`)
  return transactional(() => doImport(code, def))
}

function doImport(code, def) {
  // 冲突检查：对象类型 api_name 全局唯一
  for (const ot of asList(def.object_types)) {
    const apiName = str(ot?.api_name)
    if (db.findOne('objectTypeDef', (x) => x.apiName === apiName)) {
      throw new BizError(`业务对象 ${apiName} 已存在（这个场景可能已经装过了）。想重新装，请先「清空重来」。`)
    }
  }

  // 1. 源系统 upsert（base_url 固定指向内嵌 mock）
  const sysByCode = new Map()
  for (const ss of asList(def.source_systems)) {
    const sysCode = str(ss.code)
    const fields = {
      code: sysCode,
      name: str(ss.name) == null ? sysCode : str(ss.name),
      baseUrl: '/mock/' + sysCode,
      status: 'ACTIVE',
    }
    const existing = db.findOne('sourceSystem', (x) => x.code === sysCode)
    const sys = existing
      ? db.update('sourceSystem', existing.id, fields)
      : db.insert('sourceSystem', { ...fields, lastProbeAt: null, probeOk: null })
    sysByCode.set(sysCode, sys)
  }

  // 1.5 可复用语义件（值类型 → 共享属性类型 → 接口），供属性/对象类型引用
  const valueTypeIdByApiName = new Map()
  for (const vt of asList(def.value_types)) {
    const fields = {
      apiName: str(vt.api_name),
      displayName: str(vt.display_name),
      baseType: str(vt.base_type),
      constraintConfig: vt.constraint == null ? null : db.clone(vt.constraint),
      description: str(vt.description),
    }
    const existing = db.findOne('valueType', (x) => x.apiName === fields.apiName)
    const v = existing ? db.update('valueType', existing.id, fields) : db.insert('valueType', fields)
    valueTypeIdByApiName.set(v.apiName, v.id)
  }

  const sharedPropIdByApiName = new Map()
  for (const sp of asList(def.shared_property_types)) {
    const fields = {
      apiName: str(sp.api_name),
      displayName: str(sp.display_name),
      dataType: str(sp.data_type),
      valueTypeId: valueTypeIdByApiName.get(str(sp.value_type)) ?? null,
      description: str(sp.description),
    }
    const existing = db.findOne('sharedPropertyType', (x) => x.apiName === fields.apiName)
    const s = existing
      ? db.update('sharedPropertyType', existing.id, fields)
      : db.insert('sharedPropertyType', fields)
    sharedPropIdByApiName.set(s.apiName, s.id)
  }

  const interfaceIdByApiName = new Map()
  for (const ifc of asList(def.interfaces)) {
    const fields = {
      apiName: str(ifc.api_name),
      displayName: str(ifc.display_name),
      description: str(ifc.description),
    }
    const existing = db.findOne('interfaceType', (x) => x.apiName === fields.apiName)
    const it = existing ? db.update('interfaceType', existing.id, fields) : db.insert('interfaceType', fields)
    interfaceIdByApiName.set(it.apiName, it.id)
    for (const ip of asList(ifc.properties)) {
      const sptId = sharedPropIdByApiName.get(str(ip.shared_property_type))
      if (sptId == null) {
        throw new BizError(`接口 ${it.apiName} 引用了未声明的共享属性类型: ${jstr(ip.shared_property_type)}`)
      }
      // UNIQUE (interface_id, shared_property_type_id)：接口已存在时按 upsert 处理（后端此处会撞唯一约束，属既有缺陷，本地层不复现）
      const existingIp = db.findOne('interfaceProperty', (x) => x.interfaceId === it.id && x.sharedPropertyTypeId === sptId)
      if (existingIp) db.update('interfaceProperty', existingIp.id, { required: ip.required !== false })
      else db.insert('interfaceProperty', { interfaceId: it.id, sharedPropertyTypeId: sptId, required: ip.required !== false })
    }
  }

  // 2. 第一遍：对象类型 + 属性
  const typeByApiName = new Map()
  for (const ot of asList(def.object_types)) {
    const row = {
      apiName: str(ot.api_name),
      displayName: str(ot.display_name),
      pkStrategy: str(ot.pk_strategy),
      pkSourceField: str(ot.pk_source_field),
      pkPrefix: str(ot.pk_prefix),
      displayProp: str(ot.display_prop),
      description: str(ot.description),
      identityConfig: ot.identity == null ? null : db.clone(ot.identity),
      pkSourceSystemId: null,
    }
    const pkSys = str(ot.pk_source_system)
    if (pkSys != null) row.pkSourceSystemId = requireSys(sysByCode, pkSys, row.apiName).id
    const t = modeling.createType(row)
    typeByApiName.set(t.apiName, t)

    // 实现的接口（对象类型 × 接口）
    for (const impl of asList(ot.implements)) {
      const ifaceId = interfaceIdByApiName.get(str(impl))
      if (ifaceId == null) {
        throw new BizError(`对象类型 ${t.apiName} 声明实现了未声明的接口: ${jstr(impl)}`)
      }
      db.insert('objectTypeInterface', { objectTypeId: t.id, interfaceId: ifaceId })
    }

    let order = 0
    for (const p of asList(ot.properties)) {
      const prop = {
        apiName: str(p.api_name),
        displayName: str(p.display_name),
        dataType: str(p.data_type),
        mode: str(p.mode),
        sourceField: str(p.source_field),
        deriveFormula: str(p.derive_formula),
        functionConfig: p.function_config == null ? null : db.clone(p.function_config),
        resolverConfig: p.resolver_config == null ? null : db.clone(p.resolver_config),
        transformConfig: p.transform_config == null ? null : db.clone(p.transform_config),
        lookupConfig: p.lookup_config == null ? null : db.clone(p.lookup_config),
        isRequired: p.is_required === true,
        sensitivity: p.sensitivity == null ? 'PUBLIC' : str(p.sensitivity),
        writeClass: str(p.write_class),
        sharedPropertyTypeId: sharedPropIdByApiName.get(str(p.shared_property_type)) ?? null,
        valueTypeId: valueTypeIdByApiName.get(str(p.value_type)) ?? null,
        freshnessSlaS: p.freshness_sla_s == null ? null : javaInt(p.freshness_sla_s),
        sortOrder: p.sort_order == null ? ++order : javaInt(p.sort_order),
        forceRefreshOnAction: false,
        sourceSystemId: null,
      }
      const pSys = str(p.source_system)
      if (pSys != null) prop.sourceSystemId = requireSys(sysByCode, pSys, prop.apiName).id
      modeling.createProperty(t.id, prop)
    }
  }

  // 3. 第二遍：关系（to 可能引用后声明的类型）
  let linkCount = 0
  for (const ot of asList(def.object_types)) {
    const from = typeByApiName.get(str(ot.api_name))
    for (const l of asList(ot.links)) {
      const toName = str(l.to)
      let to = typeByApiName.get(toName)
      if (!typeByApiName.has(toName)) {
        to = db.findOne('objectTypeDef', (x) => x.apiName === toName)
        if (!to) throw new BizError(`关系目标类型不存在: ${toName}`)
      }
      modeling.createLink({
        apiName: str(l.api_name),
        displayName: str(l.display_name),
        fromObjectTypeId: from.id,
        toObjectTypeId: to.id,
        cardinality: str(l.cardinality),
        joinRule: l.join_rule == null ? null : db.clone(l.join_rule),
      })
      linkCount++
    }
  }

  // 4. 同步任务
  let taskCount = 0
  for (const tm of asList(def.sync_tasks)) {
    const type = typeByApiName.get(str(tm.object_type))
    const sys = sysByCode.get(str(tm.source_system))
    if (!type || !sys) throw new BizError('同步任务引用了未声明的对象类型或源系统: ' + jstr(tm))
    if (!db.findOne('syncTask', (x) => x.objectTypeId === type.id && x.sourceSystemId === sys.id)) {
      db.insert('syncTask', {
        objectTypeId: type.id,
        sourceSystemId: sys.id,
        cronExpr: str(tm.cron_expr),
        config: tm.config == null ? null : db.clone(tm.config),
        lastWatermark: null,
        enabled: true,
      })
      taskCount++
    }
  }

  // 4.5 动作类型（动力层）：绑定到本包对象类型
  let actionCount = 0
  for (const am of asList(def.action_types)) {
    const type = typeByApiName.get(str(am.object_type))
    if (!type) throw new BizError('动作类型引用了未声明的对象类型: ' + jstr(am.object_type))
    const apiName = str(am.api_name)
    if (db.findOne('actionTypeDef', (x) => x.apiName === apiName)) continue
    db.insert('actionTypeDef', {
      apiName,
      displayName: str(am.display_name),
      objectTypeId: type.id,
      description: str(am.description),
      params: am.params == null ? null : db.clone(am.params),
      rules: am.rules == null ? null : db.clone(am.rules),
      effect: am.effect == null ? null : db.clone(am.effect),
      paramsFrom: am.params_from == null ? null : db.clone(am.params_from),
      status: 'ACTIVE',
    })
    actionCount++
  }

  // 4.6 函数层：随场景包声明的函数（绑定到本包对象类型，或全局）
  let functionCount = 0
  for (const fm of asList(def.functions)) {
    const created = registerFunction(fm, (apiName) => typeByApiName.get(apiName) || db.findOne('objectTypeDef', (x) => x.apiName === apiName), code)
    if (created) functionCount++
  }

  // 4.7 自动化规则（T4）：引用本包的对象 / 字段 / 关系 / 函数 / 动作，所以最后登记
  let automationCount = 0
  for (const am of asList(def.automations)) {
    if (registerRule(am, (apiName) => typeByApiName.get(apiName) || db.findOne('objectTypeDef', (x) => x.apiName === apiName), code)) automationCount++
  }

  // 5. 自动发布
  const published = []
  if (def.auto_publish !== false) {
    for (const t of typeByApiName.values()) {
      const pub = modeling.publishType(t.id)
      if (pub.ok !== true) {
        throw new BizError(`场景包发布校验未通过 [${t.apiName}]: ${jstr(pub.problems)}`)
      }
      published.push(t.apiName)
    }
  }

  console.info(`场景包导入完成: ${code} types=${jstr([...typeByApiName.keys()])} tasks=${taskCount}`)
  return {
    scenario: code,
    source_systems: [...sysByCode.keys()],
    object_types: [...typeByApiName.keys()],
    links: linkCount,
    sync_tasks: taskCount,
    action_types: actionCount,
    functions: functionCount,
    automations: automationCount,
    value_types: valueTypeIdByApiName.size,
    shared_property_types: sharedPropIdByApiName.size,
    interfaces: interfaceIdByApiName.size,
    published,
  }
}

/** 运行时导入一份完整场景包 JSON（记录必须内联），登记（自动持久化）后立即配入系统 */
export function importJson(def) {
  const code = str(def?.code)
  const previous = code ? db.scenarios.get(code) : undefined
  db.scenarios.register(def, 'IMPORTED')
  try {
    return importScenario(code)
  } catch (e) {
    // 配入失败：登记与 mock 注册表一并回滚，不留下「已登记但未配入」的半成品
    if (previous) db.scenarios.register(previous, 'IMPORTED')
    else db.scenarios.unregister(code)
    db.scenarios.rebuildMock()
    throw e
  }
}
export const importScenarioDef = importJson

/** 复位演示数据：删除全部对象类型（属性/关系/对象/别名/候选/任务/告警级联）与全部源系统登记 */
export function reset() {
  // 编辑审计不随对象类型级联删除（object_type_id 无 FK），显式清空，避免复位后残留旧留痕
  db.remove('ontologyEdit', () => true)
  // 自动化规则、运行记录与待办
  removeAllRules()
  // 函数层：不绑定对象类型的全局函数不随类型级联，显式清空；执行留痕一并清
  db.remove('functionRun', () => true)
  db.remove('functionDef', () => true)
  // 级联：属性/关系/别名/候选/任务/告警/实现关系/动作
  for (const t of [...db.all('objectTypeDef')]) modeling.deleteType(t.id)
  // 可复用语义件不挂在对象类型下，显式按 FK 安全序清空
  db.remove('interfaceProperty', () => true)
  db.remove('interfaceType', () => true)
  db.remove('sharedPropertyType', () => true)
  db.remove('valueType', () => true)
  db.remove('sourceSystem', () => true)
  // 动作回写过的源数据（2026-11-26）一并回到出厂数据
  for (const s of db.scenarios.list()) db.scenarios.resetRecords(s.code)
  return {
    message:
      '已清空全部数据（业务对象、数据来源、同步来的数据、叫法登记、处理记录），回到初始状态。装入场景后数据来源会重新登记。',
  }
}

/**
 * 场景包详情：完整定义 + 各集合当前生效的记录（本机改过的返回改后的）。
 * 后端没有对应接口（后端冻结），仅本地数据层提供。
 */
export function detail(code) {
  const def = db.scenarios.get(code)
  if (!def) throw new BizError('场景包不存在: ' + code)
  const copy = db.clone(def)
  const edited = new Set(db.scenarios.editedCollections(code))
  for (const ss of asList(copy.source_systems)) {
    for (const coll of asList(ss.collections)) {
      coll.records = db.clone(db.scenarios.recordsOf(code, ss.code, coll.name))
      coll.edited = edited.has(`${ss.code}/${coll.name}`)
    }
  }
  copy.origin = db.scenarios.originOf(code)
  copy.model_override = db.scenarios.modelOverrideOf(code)
  copy.description_edited = db.scenarios.descriptionEdited(code)
  copy.imported = list().find((x) => x.code === code)?.imported ?? false
  return copy
}

/** 保存对某张源表的修改：必须是对象数组，主键字段不能缺、不能重复 */
export function saveCollection(code, sys, collection, records) {
  const def = db.scenarios.get(code)
  if (!def) throw new BizError('场景包不存在: ' + code)
  const coll = asList(def.source_systems)
    .find((s) => s.code === sys)
    ?.collections?.find((c) => c.name === collection)
  if (!coll) throw new BizError(`场景包 ${code} 没有这张表: ${sys}/${collection}`)
  if (!Array.isArray(records) || records.some((r) => !isMap(r))) {
    throw new BizError('数据必须是「对象数组」：[ { ... }, { ... } ]')
  }
  const keyField = str(coll.key_field)
  const seen = new Set()
  records.forEach((r, i) => {
    const k = r[keyField]
    if (k == null || String(k).trim() === '') throw new BizError(`第 ${i + 1} 条记录缺少主键字段 ${keyField}`)
    if (seen.has(String(k))) throw new BizError(`主键 ${keyField} 重复: ${k}`)
    seen.add(String(k))
  })
  db.scenarios.setRecords(code, sys, collection, records)
  return { saved: records.length }
}

export function resetCollections(code) {
  if (!db.scenarios.get(code)) throw new BizError('场景包不存在: ' + code)
  db.scenarios.resetRecords(code)
  return { reset: true }
}

/**
 * 清空一个场景包装进来的东西（列表页每行的「清空」）：它的业务对象（属性 / 关系 / 同步来的对象 /
 * 叫法 / 待确认 / 同步任务 / 告警 / 动作逐级带走）、编辑留痕，以及不再被任何人使用的数据来源与可复用语义件。
 * 别的场景包装进来的内容不动；场景包本身（定义与源数据）保留，可再次装入。
 * 后端没有对应接口（后端冻结），仅本地数据层提供。
 */
export function uninstall(code) {
  const def = db.scenarios.get(code)
  if (!def) throw new BizError('场景包不存在: ' + code)
  const removed = { object_types: [], source_systems: [] }

  // 自动化规则（连同它们生成的待办与运行记录）先清：规则引用本包的对象与动作
  removed.automations = removeRulesOfScenario(code)
  // 动作回写过的源数据（2026-11-26）回到出厂数据，再装入时从干净的源表开始
  db.scenarios.resetRecords(code)

  for (const ot of asList(def.object_types)) {
    const t = db.findOne('objectTypeDef', (x) => x.apiName === str(ot?.api_name))
    if (!t) continue
    db.remove('ontologyEdit', (e) => e.objectTypeId === t.id)
    modeling.deleteType(t.id)
    removed.object_types.push(t.apiName)
  }

  // 函数层：本包声明的全局函数（绑定类型的已随 deleteType 级联）
  for (const fm of asList(def.functions)) {
    const f = db.findOne('functionDef', (x) => x.apiName === str(fm?.api_name))
    if (f) {
      for (const r of db.find('functionRun', (x) => x.functionId === f.id)) r.functionId = null
      db.remove('functionDef', f.id)
    }
  }

  // 数据来源：只移除本场景声明过、且已无人引用的
  for (const ss of asList(def.source_systems)) {
    const s = db.findOne('sourceSystem', (x) => x.code === str(ss?.code))
    if (!s) continue
    const used =
      db.count('propertyDef', (p) => p.sourceSystemId === s.id) > 0 ||
      db.count('objectTypeDef', (t) => t.pkSourceSystemId === s.id) > 0 ||
      db.count('syncTask', (k) => k.sourceSystemId === s.id) > 0
    if (!used) {
      db.remove('sourceSystem', s.id)
      removed.source_systems.push(s.code)
    }
  }

  // 可复用语义件：接口无人实现、共享属性与值类型无人引用时才移除
  for (const ifc of asList(def.interfaces)) {
    const it = db.findOne('interfaceType', (x) => x.apiName === str(ifc?.api_name))
    if (it && db.count('objectTypeInterface', (x) => x.interfaceId === it.id) === 0) {
      db.remove('interfaceProperty', (x) => x.interfaceId === it.id)
      db.remove('interfaceType', it.id)
    }
  }
  for (const sp of asList(def.shared_property_types)) {
    const spt = db.findOne('sharedPropertyType', (x) => x.apiName === str(sp?.api_name))
    if (
      spt &&
      db.count('propertyDef', (p) => p.sharedPropertyTypeId === spt.id) === 0 &&
      db.count('interfaceProperty', (x) => x.sharedPropertyTypeId === spt.id) === 0
    ) {
      db.remove('sharedPropertyType', spt.id)
    }
  }
  for (const vt of asList(def.value_types)) {
    const v = db.findOne('valueType', (x) => x.apiName === str(vt?.api_name))
    if (
      v &&
      db.count('propertyDef', (p) => p.valueTypeId === v.id) === 0 &&
      db.count('sharedPropertyType', (x) => x.valueTypeId === v.id) === 0
    ) {
      db.remove('valueType', v.id)
    }
  }
  console.info(`场景包已清空: ${code} types=${jstr(removed.object_types)} sources=${jstr(removed.source_systems)}`)
  return removed
}

/**
 * 用新模型替换场景包的模型（AI 建模启用，2026-10-20）。场景包与一套业务对象 1:1：
 * 已装入时先清空它当前的业务对象（连同同步来的数据、叫法与待确认），再按新模型重新装入；
 * 源系统与源数据不变。任一步失败：表数据整体回滚，模型替换撤销，原来已装入的照旧。
 * 装入后的首次同步由调用方触发（与场景包列表「装入」一致）。
 */
export function replaceModel(code, model, meta = {}) {
  if (!db.scenarios.get(code)) throw new BizError('场景包不存在: ' + code)
  if (!asList(model?.object_types).length) throw new BizError('新模型里没有业务对象')
  const wasImported = list().find((x) => x.code === code)?.imported === true
  const prevOverride = db.scenarios.modelOverrideOf(code)
  const prevModel = prevOverride ? db.clone(db.scenarios.get(code)) : null
  return transactional(() => {
    try {
      if (wasImported) uninstall(code)
      db.scenarios.setModel(code, model, meta)
      const r = importScenario(code)
      return { ...r, replaced_existing: wasImported }
    } catch (e) {
      if (prevModel) db.scenarios.setModel(code, prevModel, { draftId: prevOverride.draftId })
      else db.scenarios.resetModel(code)
      throw e
    }
  })
}

/** 恢复出厂模型；已装入时同样先清空再按出厂模型重新装入 */
export function resetModel(code) {
  if (!db.scenarios.get(code)) throw new BizError('场景包不存在: ' + code)
  if (!db.scenarios.modelOverrideOf(code)) throw new BizError('这个场景包的模型没有被替换过')
  const wasImported = list().find((x) => x.code === code)?.imported === true
  const prevModel = db.clone(db.scenarios.get(code))
  const prevOverride = db.scenarios.modelOverrideOf(code)
  return transactional(() => {
    try {
      if (wasImported) uninstall(code)
      db.scenarios.resetModel(code)
      const r = wasImported ? importScenario(code) : null
      return { reimported: wasImported, object_types: r ? r.object_types : [] }
    } catch (e) {
      db.scenarios.setModel(code, prevModel, { draftId: prevOverride.draftId })
      throw e
    }
  })
}

/** 修改场景包基本信息（目前只有简介，存本机；传空恢复出厂简介） */
export function updateInfo(code, body) {
  if (!db.scenarios.get(code)) throw new BizError('场景包不存在: ' + code)
  if (body == null || !('description' in body)) throw new BizError('请提供 description')
  const d = body.description == null ? '' : String(body.description)
  if (d.trim().length > 500) throw new BizError('简介最多 500 个字')
  db.scenarios.setDescription(code, d)
  return { description: db.scenarios.get(code).description ?? null, description_edited: db.scenarios.descriptionEdited(code) }
}

/** 场景包清单（附是否已导入：以首个对象类型是否存在判断） */
export function list() {
  const result = db.scenarios.list()
  for (const item of result) {
    const def = db.scenarios.get(String(item.code))
    // 列表页用的规模信息（后端清单没有这两项，属本地数据层扩展）
    item.collections = asList(def?.source_systems).reduce((n, ss) => n + asList(ss.collections).length, 0)
    item.records = asList(def?.source_systems).reduce(
      (n, ss) => n + asList(ss.collections).reduce((m, c) => m + db.scenarios.recordsOf(item.code, ss.code, c.name).length, 0),
      0
    )
    item.edited = db.scenarios.editedCollections(String(item.code)).length > 0
    item.model_replaced = db.scenarios.modelOverrideOf(String(item.code)) != null
    item.imported = def
      ? asList(def.object_types).some((ot) => {
          const apiName = str(ot?.api_name)
          return !!db.findOne('objectTypeDef', (x) => x.apiName === apiName)
        })
      : false
  }
  return result
}

function requireSys(sysByCode, code, where) {
  const s = sysByCode.get(code)
  if (!s) throw new BizError(`引用了场景包未声明的源系统 ${code}（位置: ${where}）`)
  return s
}

route('GET', '/api/scenarios', () => list())
route('GET', '/api/scenarios/:code', ({ params }) => detail(params.code))
route('PUT', '/api/scenarios/:code/collections/:sys/:collection', ({ params, body }) =>
  saveCollection(params.code, params.sys, params.collection, body?.records)
)
route('POST', '/api/scenarios/:code/reset-data', ({ params }) => resetCollections(params.code))
route('POST', '/api/scenarios/:code/uninstall', ({ params }) => uninstall(params.code))
route('POST', '/api/scenarios/:code/reset-model', ({ params }) => resetModel(params.code))
route('PUT', '/api/scenarios/:code/info', ({ params, body }) => updateInfo(params.code, body))
route('POST', '/api/scenarios/:code/import', ({ params }) => importScenario(params.code))
route('POST', '/api/scenarios/import-json', ({ body }) => importJson(isMap(body) ? body : {}))
route('POST', '/api/demo/load-example', () => importScenario(BUILTIN_SCENARIO))
route('POST', '/api/demo/reset', () => reset())
