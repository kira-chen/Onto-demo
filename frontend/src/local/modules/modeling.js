/**
 * 本体建模工作台（对应 ModelingService + ModelingController）：对象类型 / 属性 / 关系的编辑与发布完整性校验。
 * 删除对象类型 / 属性时按 schema 的 ON DELETE CASCADE / SET NULL 手工级联。
 */
import { BizError, db, now } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'
import { aggregates, dependencies, evaluate } from '../shared/derive'
import { badRegex } from '../shared/valueType'
import { testRunVirtual } from '../shared/virtual'
import { fromBody, isBlank, isMap, jstr } from '../shared/entity'
import { LEVELS as ACCESS_LEVELS } from '../shared/accessPolicy'

const OBJECT_TYPE_FIELDS = {
  apiName: 'str',
  displayName: 'str',
  pkStrategy: 'str',
  pkSourceSystemId: 'long',
  pkSourceField: 'str',
  pkPrefix: 'str',
  displayProp: 'str',
  description: 'str',
  identityConfig: 'json',
  status: 'str',
}
const OBJECT_TYPE_DEFAULTS = { status: 'DRAFT' }

const PROPERTY_FIELDS = {
  objectTypeId: 'long',
  apiName: 'str',
  displayName: 'str',
  dataType: 'str',
  mode: 'str',
  sourceSystemId: 'long',
  sourceField: 'str',
  resolverConfig: 'json',
  deriveFormula: 'str',
  functionConfig: 'json',
  transformConfig: 'json',
  lookupConfig: 'json',
  freshnessSlaS: 'int',
  forceRefreshOnAction: 'bool',
  writeClass: 'str',
  sensitivity: 'str',
  sharedPropertyTypeId: 'long',
  valueTypeId: 'long',
  isRequired: 'bool',
  sortOrder: 'int',
}
const PROPERTY_DEFAULTS = { forceRefreshOnAction: false, sensitivity: 'PUBLIC', isRequired: false, sortOrder: 0 }

const LINK_FIELDS = {
  apiName: 'str',
  displayName: 'str',
  fromObjectTypeId: 'long',
  toObjectTypeId: 'long',
  cardinality: 'str',
  joinRule: 'json',
}

/** 属性敏感级合法取值，与 AccessPolicy 的许可级同一套梯度 */

// ---------- 对象类型 ----------

export function listTypes() {
  return db.clone(db.all('objectTypeDef'))
}

/** 活引用（内部用）；取不到抛业务错误 */
export function getType(id) {
  return db.mustGet('objectTypeDef', id, `对象类型不存在: ${id}`)
}


export function createType(body) {
  const t = fromBody(OBJECT_TYPE_FIELDS, body, OBJECT_TYPE_DEFAULTS)
  if (db.findOne('objectTypeDef', (x) => x.apiName === t.apiName)) {
    throw new BizError(`api_name 已存在: ${t.apiName}`)
  }
  t.status = 'DRAFT'
  return db.clone(db.insert('objectTypeDef', t))
}

export function updateType(id, body) {
  const t = getType(id)
  const patch = fromBody(OBJECT_TYPE_FIELDS, body)
  const changes = {}
  if (patch.displayName != null) changes.displayName = patch.displayName
  if (patch.description != null) changes.description = patch.description
  if (patch.displayProp != null) changes.displayProp = patch.displayProp
  if (patch.identityConfig != null) {
    // 归户策略变了，等于「谁和谁是同一个实体」的判定变了，属契约级改动，需重新发布
    changes.identityConfig = patch.identityConfig
    changes.status = 'DRAFT'
    // 认人规则变了，之前没认出来的行要按新规则重新认：清掉这个对象各输入表的增量水位，下次整表重读
    for (const k of db.find('syncTask', (x) => x.objectTypeId === t.id)) db.update('syncTask', k.id, { lastWatermark: null })
  }
  if (patch.pkStrategy != null) {
    changes.pkStrategy = patch.pkStrategy
    changes.pkSourceSystemId = patch.pkSourceSystemId
    changes.pkSourceField = patch.pkSourceField
    changes.pkPrefix = patch.pkPrefix
    // 主键策略属于契约级改动，改后回到草稿态需重新发布
    changes.status = 'DRAFT'
  }
  changes.updatedAt = now()
  return db.clone(db.update('objectTypeDef', t.id, changes))
}

/** 删除对象类型（不存在时静默），并按 schema 级联 */
export function deleteType(id) {
  const t = db.get('objectTypeDef', id)
  if (!t) return
  const tid = t.id
  for (const p of db.find('propertyDef', (x) => x.objectTypeId === tid)) cascadeProp(p.id)
  db.remove('propertyDef', (x) => x.objectTypeId === tid)
  db.remove('linkDef', (l) => l.fromObjectTypeId === tid || l.toObjectTypeId === tid)
  db.remove('entityAlias', (x) => x.objectTypeId === tid)
  db.remove('aliasCandidate', (x) => x.objectTypeId === tid)
  db.remove('ontObject', (x) => x.objectTypeId === tid)
  // 挂在对象类型上的数据问题（认人用的列为空）不随属性级联，单独清
  db.remove('dqAlert', (a) => a.propertyDefId == null && a.objectTypeId === tid)
  const taskIds = new Set(db.find('syncTask', (x) => x.objectTypeId === tid).map((x) => x.id))
  db.remove('syncRun', (r) => taskIds.has(r.taskId))
  db.remove('syncTask', (x) => x.objectTypeId === tid)
  db.remove('objectTypeInterface', (x) => x.objectTypeId === tid)
  const actionIds = new Set(db.find('actionTypeDef', (x) => x.objectTypeId === tid).map((x) => x.id))
  for (const e of db.find('ontologyEdit', (x) => actionIds.has(x.actionTypeId))) e.actionTypeId = null
  db.remove('actionTypeDef', (x) => x.objectTypeId === tid)
  // 函数层：绑定到该类型的函数一并移除，执行留痕保留但解除引用
  const fnIds = new Set(db.find('functionDef', (x) => x.objectTypeId === tid).map((x) => x.id))
  for (const r of db.find('functionRun', (x) => fnIds.has(x.functionId))) r.functionId = null
  db.remove('functionDef', (x) => x.objectTypeId === tid)
  db.remove('objectTypeDef', tid)
}

// ---------- 属性 ----------

/** findByObjectTypeIdOrderBySortOrderAscIdAsc（活引用） */
export function listProps(objectTypeId) {
  const tid = Number(objectTypeId)
  return db
    .find('propertyDef', (p) => p.objectTypeId === tid)
    .sort((a, b) => {
      // sort_order ASC（NULL 排最后，同 PostgreSQL），再 id ASC
      const ao = a.sortOrder == null ? Infinity : a.sortOrder
      const bo = b.sortOrder == null ? Infinity : b.sortOrder
      return ao - bo || a.id - b.id
    })
}

export function createProperty(objectTypeId, body) {
  const t = getType(objectTypeId)
  const p = fromBody(PROPERTY_FIELDS, body, PROPERTY_DEFAULTS)
  if (db.findOne('propertyDef', (x) => x.objectTypeId === t.id && x.apiName === p.apiName)) {
    throw new BizError(`字段标识已存在: ${p.apiName}`)
  }
  p.objectTypeId = t.id
  checkSensitivity(p.sensitivity)
  markDraftOnStructuralChange(t.id)
  return db.clone(db.insert('propertyDef', p))
}
export const createProp = createProperty

export function updateProperty(propId, body) {
  const p = db.mustGet('propertyDef', propId, `字段不存在: ${propId}`)
  const patch = fromBody(PROPERTY_FIELDS, body)
  const changes = {}
  for (const f of [
    'displayName',
    'dataType',
    'mode',
    'sourceSystemId',
    'sourceField',
    'resolverConfig',
    'deriveFormula',
    'functionConfig',
    'transformConfig',
    'freshnessSlaS',
    'isRequired',
    'sensitivity',
    'sharedPropertyTypeId',
    'valueTypeId',
    'sortOrder',
  ]) {
    // 区分「没传」与「显式传 null」：后者用于清空共享属性/值类型引用。
    // 注意要看原始 body —— fromBody 会把未传字段一律补成 null，不能据它判断
    if (patch[f] != null) changes[f] = patch[f]
    else if (body != null && f in body && body[f] === null) changes[f] = null
  }
  if (changes.sensitivity != null) checkSensitivity(changes.sensitivity)
  // 契约级字段变了就回草稿重新发布——否则「已发布」只能证明它曾经自洽过，
  // 之后改坏 data_type / 共享属性引用 / 公式，类型仍挂着 ACTIVE 且无人察觉
  const CONTRACT_FIELDS = [
    'dataType',
    'mode',
    'sourceSystemId',
    'sourceField',
    'deriveFormula',
    'functionConfig',
    'sharedPropertyTypeId',
    'valueTypeId',
    'sensitivity',
    'isRequired',
  ]
  // 只有契约级字段**真的变了**才回草稿：改显示名、改排序这类纯展示调整不该触发重新发布
  const changedContract = CONTRACT_FIELDS.filter((f) => f in changes && changes[f] !== p[f])
  if (changedContract.length) {
    markDraftOnStructuralChange(p.objectTypeId)
  }
  changes.updatedAt = now()
  return db.clone(db.update('propertyDef', p.id, changes))
}
export const updateProp = updateProperty

export function deleteProperty(propId) {
  const p = db.get('propertyDef', propId)
  if (!p) return
  markDraftOnStructuralChange(p.objectTypeId)
  cascadeProp(p.id)
  db.remove('propertyDef', p.id)
  // 同步清掉已落库对象里这个字段的残留值：没有属性定义的值查不到敏感级，留着会绕过脱敏
  for (const o of db.find('ontObject', (x) => x.objectTypeId === p.objectTypeId)) {
    if (o.props && Object.prototype.hasOwnProperty.call(o.props, p.apiName)) {
      const props = { ...o.props }
      delete props[p.apiName]
      db.update('ontObject', o.id, { props })
    }
  }
}

/**
 * 敏感级写入即校验：脱敏判定（accessPolicy.rank）遇到未知级别会抛错，
 * 若放到发布时才查，一条错值就会让该类型所有读取路径都失败。
 */
function checkSensitivity(level) {
  if (!ACCESS_LEVELS.includes(level)) {
    throw new BizError(`敏感级取值非法: ${jstr(level)}，可选 ${jstr(ACCESS_LEVELS)}`)
  }
}
export const deleteProp = deleteProperty

/** property_def 的子表级联（dq_alert / virtual_fetch_log ON DELETE CASCADE） */
function cascadeProp(propId) {
  db.remove('dqAlert', (a) => a.propertyDefId === propId)
  db.remove('virtualFetchLog', (l) => l.propertyDefId === propId)
}

function markDraftOnStructuralChange(objectTypeId) {
  const t = getType(objectTypeId)
  if (t.status === 'ACTIVE') db.update('objectTypeDef', t.id, { status: 'DRAFT' })
}

/** 码表映射编辑器左列：该属性在源系统实际出现过的码值 */
export function observedValues(propId) {
  const p = db.mustGet('propertyDef', propId, `字段不存在: ${propId}`)
  if (p.sourceSystemId == null || p.sourceField == null) return []
  const s = db.get('sourceSystem', p.sourceSystemId)
  if (!s) throw new BizError('源系统不存在')
  // 优先取同步任务配置里的集合，否则扫该源全部集合找包含该字段的
  const task = db.findOne('syncTask', (t) => t.objectTypeId === p.objectTypeId && t.sourceSystemId === s.id)
  const collection = task ? (task.config == null ? null : task.config.collection ?? null) : null
  const values = []
  for (const coll of db.mock.collections(s.code)) {
    if (collection != null && collection !== coll) continue
    if (db.mock.fields(s.code, coll).includes(p.sourceField)) {
      for (const v of db.mock.observedValues(s.code, coll, p.sourceField)) {
        if (!values.includes(v)) values.push(v)
      }
    }
  }
  return values
}

// ---------- 关系 ----------

export function listLinks(objectTypeId) {
  const tid = Number(objectTypeId)
  const all = db.find('linkDef', (l) => l.fromObjectTypeId === tid)
  all.push(...db.find('linkDef', (l) => l.toObjectTypeId === tid).filter((l) => l.fromObjectTypeId !== tid))
  return db.clone(all)
}

export function createLink(body) {
  // 关系是对象类型对外契约的一部分，增删都要回草稿重新发布
  const l = fromBody(LINK_FIELDS, body)
  getType(l.fromObjectTypeId)
  getType(l.toObjectTypeId)
  const saved = db.insert('linkDef', l)
  markDraftOnStructuralChange(l.fromObjectTypeId)
  return db.clone(saved)
}

export function deleteLink(id) {
  const l = db.get('linkDef', id)
  db.remove('linkDef', id)
  if (l) markDraftOnStructuralChange(l.fromObjectTypeId)
}

// ---------- 发布（DRAFT → ACTIVE）完整性校验 ----------

export function publishType(objectTypeId) {
  const t = getType(objectTypeId)
  const problems = validate(t)
  const r = { ok: problems.length === 0, problems }
  if (!problems.length) db.update('objectTypeDef', t.id, { status: 'ACTIVE', updatedAt: now() })
  r.status = t.status
  return r
}
export const publish = publishType

/** 按 id 校验（控制器 GET /validate 用） */
export function validateType(id) {
  return validate(getType(id))
}

/** 传入对象类型行，返回问题清单 */
export function validate(t) {
  const problems = []
  // 1. 编号规则完整
  if (t.pkStrategy === 'BORROW') {
    if (t.pkSourceSystemId == null || isBlank(t.pkSourceField)) {
      problems.push('编号规则选了「沿用源系统的编号」，但还没选定是哪个系统的哪个字段')
    }
  } else if (t.pkStrategy === 'MINT') {
    if (isBlank(t.pkPrefix)) {
      problems.push('编号规则选了「平台自动生成」，但还没填编号前缀（如 c_）')
    }
  } else {
    problems.push('还没选编号规则（沿用源系统编号 / 平台自动生成）')
  }
  // 2. 属性逐条校验
  const props = listProps(t.id)
  const propNames = new Set(props.map((p) => p.apiName))
  if (!props.length) problems.push('还没有任何字段：至少加一个字段才能启用')
  for (const p of props) {
    const label = `字段「${jstr(p.displayName)}」`
    switch (p.mode == null ? '' : p.mode) {
      case 'MATERIALIZED':
        if (p.lookupConfig != null) {
          // 外键字段：由本对象另一列按对方的叫法对照换成对方编号
          const lc = p.lookupConfig
          if (!propNames.has(jstr(lc.from_prop))) problems.push(label + '按哪一列换编号没配好：' + jstr(lc.from_prop) + ' 不是本对象的字段')
          if (!db.findOne('objectTypeDef', (x) => x.apiName === jstr(lc.to))) problems.push(label + '要换成编号的对方对象不存在：' + jstr(lc.to))
          if (isBlank(lc.alias_system)) problems.push(label + '没写按哪个系统的叫法对照来换')
        } else if (p.sourceSystemId == null || isBlank(p.sourceField)) {
          problems.push(label + '是数据管道的字段，但还没配数据来自哪个系统的哪个字段')
        }
        break
      case 'VIRTUAL':
        if (p.sourceSystemId == null || p.resolverConfig == null || p.resolverConfig.call == null) {
          problems.push(label + '选了实时获取，但还没配源系统或取数地址')
        }
        break
      case 'FUNCTION': {
        // 函数支撑属性（T2）：函数存在、有能接本类型对象的输入、取值路径非空
        const fc = p.functionConfig || {}
        const fn = isBlank(fc.function) ? null : db.findOne('functionDef', (f) => f.apiName === String(fc.function))
        if (!fn) {
          problems.push(label + '选了函数算出，但还没选函数（或函数已不存在）')
        } else {
          const objInput = (fn.inputs || []).find((i) => i.type === 'OBJECT_ID' && i.object_type === t.apiName)
          if (!objInput && !(fc.inputs && Object.keys(fc.inputs).length)) {
            problems.push(label + `选的函数「${fn.displayName}」没有接收 ${t.apiName} 的对象输入`)
          }
          if (isBlank(fc.extract)) problems.push(label + '还没写从函数结果里取哪个值（如 result.score）')
        }
        break
      }
      case 'DERIVED':
        if (isBlank(p.deriveFormula)) {
          problems.push(label + '选了自动计算，但还没写计算公式')
        } else {
          // 沿关系聚合：关系名必须存在（出边或入边都行），被聚合/过滤的属性必须是目标类型的属性
          let aggs = []
          try {
            aggs = aggregates(p.deriveFormula)
          } catch (e) {
            problems.push(label + '的计算公式写法有误: ' + e.message)
          }
          for (const a of aggs) {
            const matchType = (id) => {
              if (a.fromType == null) return true
              const ot = db.get('objectTypeDef', id)
              return ot != null && ot.apiName === a.fromType
            }
            const outs = db.find(
              'linkDef',
              (x) => x.fromObjectTypeId === t.id && x.apiName === a.link && matchType(x.toObjectTypeId)
            )
            const ins = db.find(
              'linkDef',
              (x) => x.toObjectTypeId === t.id && x.apiName === a.link && matchType(x.fromObjectTypeId)
            )
            const all = [...outs, ...ins]
            if (!all.length) {
              problems.push(label + '的计算公式用到了不存在的关系: ' + (a.fromType ? a.fromType + '.' : '') + a.link)
              continue
            }
            if (all.length > 1) {
              problems.push(`${label}的计算公式里「${a.link}」指向多个类型，要写成「类型.关系」`)
              continue
            }
            const link = all[0]
            const otherId = outs.length ? link.toObjectTypeId : link.fromObjectTypeId
            const otherProps = new Set(
              db.find('propertyDef', (x) => x.objectTypeId === otherId).map((x) => x.apiName)
            )
            for (const need of [a.prop, a.filter?.prop]) {
              if (need != null && !otherProps.has(need)) {
                problems.push(`${label}的计算公式里「${a.link}」没有字段: ${need}`)
              }
            }
            // 沿关联汇总只能汇总对方存下来的字段（数据管道的列）：对方也是汇总、实时或函数算出的字段不存，汇总不了
            const target = a.prop == null ? null : db.findOne('propertyDef', (x) => x.objectTypeId === otherId && x.apiName === a.prop)
            if (target && !isStoredProp(target)) {
              problems.push(`${label}的计算公式汇总了「${target.displayName || a.prop}」，它不是数据管道存下来的字段，汇总不了`)
            }
          }
          for (const dep of dependencies(p.deriveFormula)) {
            if (!propNames.has(dep)) {
              problems.push(label + '的计算公式用到了不存在的字段: ' + dep)
            } else if (dep === p.apiName) {
              problems.push(label + '的计算公式不能引用它自己')
            }
          }
        }
        break
      default:
        problems.push(label + '还没选数据怎么来（数据管道 / 实时获取 / 自动计算 / 函数算出）')
    }
    if (p.dataType === 'ENUM') {
      const cfg = p.transformConfig
      if (cfg == null || !isMap(cfg.code_map) || Object.keys(cfg.code_map).length === 0) {
        problems.push(label + '是代码型字段，还没配代码翻译表')
      }
    }
    if (!ACCESS_LEVELS.includes(p.sensitivity == null ? 'PUBLIC' : p.sensitivity)) {
      problems.push(label + '的敏感级取值非法: ' + jstr(p.sensitivity) + '，可选 ' + jstr(ACCESS_LEVELS))
    }
    // 属性基于共享属性类型时，基础类型须与共享定义一致（口径一致性）
    if (p.sharedPropertyTypeId != null) {
      const spt = db.get('sharedPropertyType', p.sharedPropertyTypeId)
      if (spt && p.dataType != null && p.dataType !== spt.dataType) {
        problems.push(
          `${label}基于共享属性「${jstr(spt.displayName)}」，但类型不一致（本地 ${p.dataType} ≠ 共享 ${jstr(spt.dataType)}）`
        )
      }
    }
  }
  // 2.35 值类型的正则必须可编译：编译不了时写入层会放行全部值（约束静默失效）
  for (const p of props) {
    const vtId =
      p.valueTypeId ?? (p.sharedPropertyTypeId == null ? null : db.get('sharedPropertyType', p.sharedPropertyTypeId)?.valueTypeId)
    const vt = vtId == null ? null : db.get('valueType', vtId)
    const err = vt == null ? null : badRegex(vt.constraintConfig)
    if (err != null) {
      problems.push(`值类型「${jstr(vt.displayName || vt.apiName)}」的正则写法有误，约束不会生效: ${err}`)
    }
    // 属性自己的值类型与共享属性带的值类型冲突时，写入层取属性自己的 —— 冲突要明确报出来
    if (p.valueTypeId != null && p.sharedPropertyTypeId != null) {
      const shared = db.get('sharedPropertyType', p.sharedPropertyTypeId)
      if (shared?.valueTypeId != null && shared.valueTypeId !== p.valueTypeId) {
        problems.push(`字段「${jstr(p.displayName)}」自己的值类型与共享属性带的值类型不一致，请去掉其中一个`)
      }
    }
  }
  // 2.4 展示名指向的字段必须存在（它决定检索结果、关系卡片、AI 取数面显示什么）
  if (t.displayProp != null && !isBlank(t.displayProp) && !propNames.has(jstr(t.displayProp))) {
    problems.push('展示名字段不存在: ' + jstr(t.displayProp))
  }
  // 2.45 派生属性之间不能循环依赖（否则读取时无限递归）
  for (const cyc of findDeriveCycles(props)) {
    problems.push('计算公式存在循环依赖: ' + cyc.join(' → '))
  }
  // 2.5 归户策略（语义层事实：靠什么把多个源的记录认成同一个实体）
  problems.push(...validateIdentity(t, props, propNames))
  // 2.6 接口一致性：实现某接口，就必须提供覆盖其必填共享属性的属性
  problems.push(...validateInterfaces(t, props))
  // 3. 出边关系 join_rule 可解析
  for (const l of db.find('linkDef', (x) => x.fromObjectTypeId === t.id)) {
    const label = `关联「${jstr(l.displayName)}」`
    const rule = l.joinRule
    if (rule == null || rule.from_prop == null) {
      problems.push(label + '还没配用哪个字段去关联')
    } else {
      if (!propNames.has(jstr(rule.from_prop))) {
        problems.push(label + '配的关联字段不是本对象的字段: ' + jstr(rule.from_prop))
      }
      const via = 'via' in rule ? jstr(rule.via) : 'direct'
      if (via === 'alias' && rule.alias_system == null) {
        problems.push(label + '选了「经叫法对照转换」，但还没写对方编号来自哪个系统')
      }
    }
  }
  return problems
}

/**
 * 存下来的字段：数据管道的列（含外键），以及只用这些字段、按同一行算出的公式（管道里算好存下）。
 * 沿关联汇总的、用到实时获取或函数算出字段的公式，查看时现算，不存；实时获取、函数算出本身也不存。
 */
export function isStoredProp(p, seen = new Set()) {
  if (p.mode === 'MATERIALIZED') return true
  if (p.mode !== 'DERIVED' || p.deriveFormula == null || seen.has(p.id)) return false
  seen.add(p.id)
  try {
    if (aggregates(p.deriveFormula).length) return false
  } catch {
    return false
  }
  return dependencies(p.deriveFormula).every((dep) => {
    const d = db.findOne('propertyDef', (x) => x.objectTypeId === p.objectTypeId && x.apiName === dep)
    return d != null && isStoredProp(d, seen)
  })
}

/**
 * 接口一致性校验：对象类型实现某接口，就必须为该接口的必填共享属性各提供一个属性
 * （通过 property.shared_property_type_id 指向）。
 */
function validateInterfaces(t, props) {
  const problems = []
  const covered = new Set()
  for (const p of props) if (p.sharedPropertyTypeId != null) covered.add(p.sharedPropertyTypeId)
  for (const impl of db.find('objectTypeInterface', (x) => x.objectTypeId === t.id)) {
    const iface = db.get('interfaceType', impl.interfaceId)
    if (!iface) continue
    for (const ip of db.find('interfaceProperty', (x) => x.interfaceId === iface.id)) {
      if (ip.required === true && !covered.has(ip.sharedPropertyTypeId)) {
        const spt = db.get('sharedPropertyType', ip.sharedPropertyTypeId)
        const sptName = spt ? jstr(spt.displayName) : '#' + ip.sharedPropertyTypeId
        problems.push(
          `实现了接口「${jstr(iface.displayName)}」，但缺少覆盖其必填共享属性「${sptName}」的字段（需某个属性基于该共享属性类型）`
        )
      }
    }
  }
  return problems
}

/**
 * 归户策略校验。缺失只在「确实要跨源归户」时才算问题：只看物化属性，
 * 虚拟/派生属性不会带来需要认领的外部记录。
 */
/** 派生属性依赖成环检测（只看同对象内的依赖，聚合不参与） */
function findDeriveCycles(props) {
  const formula = {}
  for (const p of props) {
    if (p.mode === 'DERIVED' && p.deriveFormula != null) formula[p.apiName] = p.deriveFormula
  }
  const cycles = []
  const state = {}
  const walk = (name, trail) => {
    if (state[name] === 'done') return
    if (state[name] === 'visiting') {
      cycles.push([...trail.slice(trail.indexOf(name)), name])
      return
    }
    state[name] = 'visiting'
    for (const dep of dependencies(formula[name])) {
      if (formula[dep] != null) walk(dep, [...trail, name])
    }
    state[name] = 'done'
  }
  for (const name of Object.keys(formula)) walk(name, [])
  return cycles
}

function validateIdentity(t, props, propNames) {
  const problems = []
  const identity = t.identityConfig

  // 物化属性来自哪些源。BORROW：主键源即权威源，其余都要归户；
  // MINT：没有权威源，第一个源的记录直接铸号，第二个源起才需要归户（后端把单源 MINT 也误拦，属既有缺陷）
  const allSources = new Set()
  const nonAuthoritySources = new Set()
  for (const p of props) {
    if (p.mode !== 'MATERIALIZED' || p.sourceSystemId == null) continue
    allSources.add(p.sourceSystemId)
    if (p.sourceSystemId !== t.pkSourceSystemId) nonAuthoritySources.add(p.sourceSystemId)
  }
  const mint = t.pkStrategy === 'MINT'
  const needsIdentity = mint ? allSources.size >= 2 : nonAuthoritySources.size > 0
  const sourceCount = mint ? allSources.size : nonAuthoritySources.size + 1

  if (identity == null || Object.keys(identity).length === 0) {
    if (needsIdentity) {
      problems.push(
        `这个对象要从 ${sourceCount} 个系统取数，但还没配认人规则（靠哪个字段认出是同一个对象）` +
          '——不配的话，主表以外的记录会全部进「待确认解析结果」等人确认'
      )
    }
    return problems
  }

  if (Array.isArray(identity.strong)) {
    for (const rule of identity.strong) {
      if (!isMap(rule)) {
        problems.push('认人规则里「相同即认定」的一项没写全：要写对哪个字段、比源表哪一列')
        continue
      }
      const prop = rule.prop
      if (prop == null || !propNames.has(jstr(prop))) {
        problems.push('认人规则「相同即认定」用到了不存在的字段: ' + jstr(prop))
      }
      if (rule.field == null) {
        problems.push(`认人规则「相同即认定」的「${jstr(prop)}」还没写比源表哪一列`)
      }
      // 强证据比的是落库值：虚拟/派生属性从不落库，配上去会让该源记录全量进待确认队列
      const sp = props.find((x) => x.apiName === jstr(prop))
      if (sp && sp.mode !== 'MATERIALIZED') {
        problems.push(`认人规则「相同即认定」的「${jstr(prop)}」必须是数据管道的字段：实时获取、自动计算的字段不存，永远比不上`)
      }
    }
  }

  if (isMap(identity.fuzzy)) {
    const fuzzy = identity.fuzzy
    const prop = fuzzy.prop
    if (prop == null || !propNames.has(jstr(prop))) {
      problems.push('认人规则「相似交人确认」用到了不存在的字段: ' + jstr(prop))
    }
    if (fuzzy.field == null) {
      problems.push('认人规则「相似交人确认」还没写比源表哪一列')
    }
    const fp = props.find((x) => x.apiName === jstr(prop))
    if (fp && fp.mode !== 'MATERIALIZED') {
      problems.push(`认人规则「相似交人确认」的「${jstr(prop)}」必须是数据管道的字段`)
    }
    const threshold = fuzzy.threshold
    if (threshold != null) {
      // Double.parseDouble(String.valueOf(threshold))
      const s = jstr(threshold).trim()
      const v = s === '' ? NaN : Number(s)
      if (Number.isNaN(v) && !/^[+-]?NaN$/.test(s)) {
        problems.push('认人规则「相似交人确认」的相似度不是数字: ' + jstr(threshold))
      } else if (v <= 0 || v > 1) {
        problems.push('认人规则「相似交人确认」的相似度应在 0~1 之间，当前: ' + jstr(threshold))
      }
    }
  }
  return problems
}

// ---------- 路由 ----------

route('GET', '/api/object-types', ({ scope }) => listTypes().filter((t) => inScope.typeId(scope, t.id)))
route('POST', '/api/object-types', ({ body }) => createType(body))
route('GET', '/api/object-types/:id', ({ params }) => db.clone(getType(params.id)))
route('PUT', '/api/object-types/:id', ({ params, body }) => updateType(params.id, body))
route('DELETE', '/api/object-types/:id', ({ params }) => {
  deleteType(params.id)
  return null
})
/** 发布：完整性校验通过才 DRAFT→ACTIVE，否则逐条返回问题 */
route('POST', '/api/object-types/:id/publish', ({ params }) => publishType(params.id))
route('GET', '/api/object-types/:id/validate', ({ params }) => validateType(params.id))

route('GET', '/api/object-types/:id/properties', ({ params }) => db.clone(listProps(params.id)))
route('POST', '/api/object-types/:id/properties', ({ params, body }) => createProperty(params.id, body))
route('PUT', '/api/properties/:propId', ({ params, body }) => updateProperty(params.propId, body))
route('DELETE', '/api/properties/:propId', ({ params }) => {
  deleteProperty(params.propId)
  return null
})
route('GET', '/api/properties/:propId/observed-values', ({ params }) => observedValues(params.propId))

route('GET', '/api/object-types/:id/links', ({ params }) => listLinks(params.id))
route('POST', '/api/links', ({ body }) => createLink(body))
route('DELETE', '/api/links/:id', ({ params }) => {
  deleteLink(params.id)
  return null
})

/** 虚拟属性「试跑一次」：现场穿透并返回原始返回与提取结果 */
route('POST', '/api/resolver/test', async ({ body }) => {
  const b = isMap(body) ? body : {}
  // Long.valueOf(String.valueOf(...))：非数字 → NumberFormatException（500）
  const raw = jstr(b.source_system_id)
  const sourceSystemId = Number(raw.trim())
  if (raw.trim() === '' || !Number.isInteger(sourceSystemId)) throw new Error(`For input string: "${raw}"`)
  const resolverConfig = b.resolver_config
  const sampleParams = isMap(b.sample_params) ? b.sample_params : {}
  return testRunVirtual(sourceSystemId, resolverConfig, sampleParams)
})

/** 派生公式用样例数据试算 */
route('POST', '/api/derive/test', ({ body }) => {
  const b = isMap(body) ? body : {}
  const formula = jstr(b.formula)
  const vars = isMap(b.vars) ? b.vars : {}
  try {
    return { ok: true, value: evaluate(formula, vars), dependencies: dependencies(formula) }
  } catch (e) {
    return { ok: false, error: e.message, dependencies: dependencies(formula) }
  }
})
