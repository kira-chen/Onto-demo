/**
 * 规则引擎建模器（对应 aimodeling/HeuristicModeler）：AI 的 fallback 路径（也支撑未配置 API Key 的演示）。
 * 只做机械推断（字段类型/主键/展示字段），不做业务判断——产出可用但保守的初稿，
 * 假设清单明确标注局限，供人工在工作区补齐。
 */
import { str, asList } from '../db'

/**
 * @param materials {business_desc, systems:[{code,name,collections:[{name,key_field,records}]}]}
 * @param scenarioCode 场景包 code
 * @returns {{scenario: object, assumptions: string[]}}
 */
export function generate(materials, scenarioCode) {
  const objectTypes = []
  const sourceSystems = []
  const syncTasks = []
  const assumptions = []
  assumptions.push('本草稿由规则引擎生成（未接入 AI），只做了字段类型等机械推断，没有做业务判断。')
  assumptions.push('对象划分 = 每张数据表一个对象，未识别主子表关系与跨表关联，需人工补建关联。')
  assumptions.push('未设计跨系统身份合并规则（强证据/相似度匹配），多系统数据不会自动合并，需人工配置。')

  for (const sys of asList(materials.systems)) {
    const sysCode = str(sys.code)
    const ss = {}
    ss.code = sysCode
    ss.name = sys.name == null ? sysCode : sys.name
    const colls = []

    for (const coll of asList(sys.collections)) {
      const collName = str(coll.name)
      const keyField = str(coll.key_field)
      const records = asList(coll.records)
      colls.push({ name: collName, key_field: keyField })

      const apiName = toPascal(singular(collName))
      const ot = {}
      ot.api_name = apiName
      ot.display_name = apiName
      ot.pk_strategy = 'BORROW'
      ot.pk_source_system = sysCode
      ot.pk_source_field = keyField
      ot.description = '规则引擎按数据表 ' + sysCode + '/' + collName + ' 生成'

      const props = []
      const fields = new Set()
      records.forEach((r) => Object.keys(r).forEach((k) => fields.add(k)))
      let displayProp = null
      let order = 0
      for (const field of fields) {
        const p = {}
        p.api_name = field
        p.display_name = field
        p.data_type = inferType(field, records)
        p.mode = 'MATERIALIZED'
        p.source_system = sysCode
        p.source_field = field
        p.is_required = field === keyField
        p.sort_order = ++order
        props.push(p)
        if (displayProp == null && field.toLowerCase().includes('name')) {
          displayProp = field
        }
      }
      ot.display_prop = displayProp != null ? displayProp : keyField
      ot.properties = props
      ot.links = []
      objectTypes.push(ot)

      syncTasks.push({
        object_type: apiName,
        source_system: sysCode,
        config: { collection: collName, record_key_field: keyField },
      })
    }
    ss.collections = colls
    sourceSystems.push(ss)
  }

  const scenario = {}
  scenario.code = scenarioCode
  scenario.name = str(materials.business_desc) != null ? firstLine(str(materials.business_desc)) : scenarioCode
  scenario.description = '规则引擎生成的初稿'
  scenario.auto_publish = true
  scenario.source_systems = sourceSystems
  scenario.object_types = objectTypes
  scenario.sync_tasks = syncTasks

  return { scenario, assumptions }
}

const DATE_LIKE = /^\d{4}-\d{2}-\d{2}([T ].*)?$/

function inferType(field, records) {
  let allBool = true
  let allNumber = true
  let allInt = true
  let anyValue = false
  let dateLike = true
  for (const r of records) {
    const v = r[field]
    if (v == null) {
      continue
    }
    anyValue = true
    if (typeof v !== 'boolean') {
      allBool = false
    }
    if (typeof v === 'number') {
      if (v !== Math.floor(v)) {
        allInt = false
      }
    } else {
      allNumber = false
      allInt = false
    }
    if (typeof v !== 'string' || !DATE_LIKE.test(v)) {
      dateLike = false
    }
  }
  if (!anyValue) {
    return 'STRING'
  }
  if (allBool) {
    return 'BOOL'
  }
  if (allNumber) {
    return allInt ? 'INT' : 'DECIMAL'
  }
  if (dateLike) {
    return 'DATE'
  }
  return 'STRING'
}

function toPascal(s) {
  let sb = ''
  for (const part of s.split(/[_\-\s]+/)) {
    if (part.length > 0) {
      sb += part.charAt(0).toUpperCase() + part.substring(1)
    }
  }
  return sb.length === 0 ? 'Object' : sb
}

function singular(s) {
  if (s.endsWith('ies')) {
    return s.substring(0, s.length - 3) + 'y'
  }
  if (s.endsWith('s') && !s.endsWith('ss')) {
    return s.substring(0, s.length - 1)
  }
  return s
}

function firstLine(s) {
  const line = s.trim().split('\n')[0]
  return line.length > 40 ? line.substring(0, 40) : line
}
