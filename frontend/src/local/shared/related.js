/**
 * 沿关系取关联对象（函数层与派生聚合共用的口径）。
 *
 * step 写法与对象集 path / 派生聚合一致："equipment" 或 "WorkOrder.equipment"（限定对方类型，消除同名歧义）。
 * 出边（N:1）最多一个目标；入边（1:N）反向扫描对方全表（demo 数据量小，直接遍历）。
 * 读的是原始值，不走脱敏——脱敏在输出层按敏感级判定。
 */
import { BizError, db } from '../db'
import { targetOf } from './linkResolver'
import { objectOf, objectsOfType } from './repo'

/**
 * 找到 type 上名为 step 的那条关系。
 * @returns {{ link, direction: 'OUT'|'IN', otherType }}
 */
export function findLink(type, step) {
  const s = String(step)
  const dot = s.lastIndexOf('.')
  const qualifier = dot < 0 ? null : s.slice(0, dot)
  const linkName = dot < 0 ? s : s.slice(dot + 1)
  const matchType = (id) => {
    if (qualifier == null) return true
    const t = db.get('objectTypeDef', id)
    return t != null && t.apiName === qualifier
  }
  const outs = db.find('linkDef', (l) => l.fromObjectTypeId === type.id && l.apiName === linkName && matchType(l.toObjectTypeId))
  const ins = db.find('linkDef', (l) => l.toObjectTypeId === type.id && l.apiName === linkName && matchType(l.fromObjectTypeId))
  const all = [...new Map([...outs, ...ins].map((l) => [l.id, l])).values()]
  if (!all.length) throw new BizError(`对象类型 ${type.apiName} 上没有名为 ${s} 的关系`)
  if (all.length > 1) {
    const names = all
      .map((l) => db.get('objectTypeDef', l.toObjectTypeId === type.id ? l.fromObjectTypeId : l.toObjectTypeId))
      .filter(Boolean)
      .map((t) => `${t.apiName}.${linkName}`)
    throw new BizError(`关系名「${linkName}」有多个同名关系，请写成其中之一：${names.join('、')}`)
  }
  const link = all[0]
  // 自引用关系默认按出边走
  if (link.fromObjectTypeId === type.id) {
    return { link, direction: 'OUT', otherType: db.get('objectTypeDef', link.toObjectTypeId) }
  }
  return { link, direction: 'IN', otherType: db.get('objectTypeDef', link.fromObjectTypeId) }
}

/**
 * 某对象沿 step 关系的全部关联对象（ontObject 活引用，调用方只读）。
 * @returns {{ type: otherType, objects: ontObject[] }}
 */
export function relatedObjects(type, obj, step) {
  const { link, direction, otherType } = findLink(type, step)
  if (!otherType) return { type: null, objects: [] }
  if (direction === 'OUT') {
    const targetId = targetOf(link, otherType, obj.props || {})
    const t = targetId == null ? null : objectOf(otherType.id, targetId)
    return { type: otherType, objects: t ? [t] : [] }
  }
  const objects = objectsOfType(otherType.id).filter((o) => obj.ontologyId === targetOf(link, type, o.props || {}))
  return { type: otherType, objects }
}
