/**
 * 仓库式查询与 Java 语义小助手，供各模块共用（对应 repository 方法与 String.valueOf 等）。
 * 单一实现：排序口径、找不到时的报错文案只在这里维护。
 */
import { BizError, db } from '../db'

/** 对应 Java String.valueOf：null/undefined → "null" */
export const sv = (v) => (v == null ? 'null' : String(v))

export const isMap = (v) => v != null && typeof v === 'object' && !Array.isArray(v)
export const asList = (v) => (Array.isArray(v) ? v : [])
export const asMap = (v) => (isMap(v) ? v : {})
/** 对应 Java isBlank（null 视为空） */
export const isBlank = (s) => s == null || String(s).trim() === ''

/** findByApiName().orElseThrow */
export function typeByApiName(apiName) {
  const t = db.findOne('objectTypeDef', (x) => x.apiName === apiName)
  if (!t) throw new BizError('对象类型不存在: ' + apiName)
  return t
}

/** 允许传 api_name 或 ObjectTypeDef 行（Java 侧部分方法直接收实体） */
export function asType(typeOrName) {
  return isMap(typeOrName) ? typeOrName : typeByApiName(typeOrName)
}

/** findByObjectTypeIdOrderBySortOrderAscIdAsc */
export function propsOfType(typeId) {
  return db
    .find('propertyDef', (p) => p.objectTypeId === typeId)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id)
}

/** findByObjectTypeIdAndApiName */
export function propByApiName(typeId, apiName) {
  return db.findOne('propertyDef', (p) => p.objectTypeId === typeId && p.apiName === apiName)
}

/** findByObjectTypeIdOrderByOntologyId */
export function objectsOfType(typeId) {
  return db
    .find('ontObject', (o) => o.objectTypeId === typeId)
    .sort((a, b) => (a.ontologyId < b.ontologyId ? -1 : a.ontologyId > b.ontologyId ? 1 : 0))
}

/** findByObjectTypeIdAndOntologyId */
export function objectOf(typeId, ontologyId) {
  return db.findOne('ontObject', (o) => o.objectTypeId === typeId && o.ontologyId === ontologyId)
}

/** 一个类型的 api_name → 敏感级 映射（脱敏投影按对象逐个算时避免反复扫表） */
export function sensitivityMap(typeId) {
  const m = {}
  for (const p of propsOfType(typeId)) m[p.apiName] = p.sensitivity
  return m
}

/**
 * 叫法来源的显示名。alias_system 有两类取值：
 *  1) 源系统编码（insp / dcs / eam …）→ 取该数据来源的名称；
 *  2) 同步任务 alias_fields 自造的命名空间（tagno / eqname …）→ 取场景包声明的 alias_system_name。
 * 页面一律显示这个名字，不把内部编码直接摆给用户看；都取不到时回退编码本身。
 */
export function aliasSystemName(code) {
  if (code == null) return null
  const key = String(code)
  const s = db.findOne('sourceSystem', (x) => x.code === key)
  if (s) return s.name
  for (const t of db.all('syncTask')) {
    const fields = Array.isArray(t.config?.alias_fields) ? t.config.alias_fields : []
    for (const af of fields) {
      if (af && String(af.alias_system) === key && af.alias_system_name) return String(af.alias_system_name)
    }
  }
  return key
}
