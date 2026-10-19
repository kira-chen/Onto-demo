/**
 * 关系解析（对应 LinkResolver）：按 link_def.join_rule 从源对象属性算出目标对象的 ontology_id。
 * 对象 360° 的关系区与 Object Set 的关系穿越共用这一处判定。
 */
import { db } from '../db'

/**
 * via=alias 时「源编码先过别名表翻译再连」，via=direct 直接当目标本体主键。
 * @returns 目标对象 ontology_id；源属性无值或别名翻译不到则 null
 */
export function targetOf(link, toType, fromProps) {
  const rule = link.joinRule
  if (!rule) return null
  const fromVal = fromProps?.[String(rule.from_prop)]
  if (fromVal == null) return null
  const via = String(rule.via ?? 'direct')
  if (via === 'alias') {
    const alias = db.findOne(
      'entityAlias',
      (a) =>
        a.objectTypeId === toType.id && a.aliasSystem === String(rule.alias_system) && a.aliasValue === String(fromVal)
    )
    return alias ? alias.ontologyId : null
  }
  return String(fromVal)
}
