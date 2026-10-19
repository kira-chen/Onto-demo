/**
 * 场景包源数据页的展示元数据。
 *
 * 通用部分从场景包自身推出来：表 = 各源系统的集合；字段 = 记录里出现过的键；
 * 字段的中文含义 / 码表 / 敏感级 = 本体模型里「取自这个源字段」的属性定义——
 * 所以任何场景包（含运行时导入的）都能看，不需要额外配置。
 * 个别场景可以再叠一层手写的增强信息（命名风格说明、剧情标记、跨系统叫法对照）。
 */
import * as equipmentOps from './equipmentOpsMeta'

const ENHANCED = { 'equipment-ops': equipmentOps }

export const MARK_KINDS = equipmentOps.MARK_KINDS

const tableId = (sys, coll) => `${sys}_${coll}`

export function buildMeta(def) {
  const extra = ENHANCED[def.code] || {}
  const extraSystems = Object.fromEntries((extra.SYSTEMS || []).map((s) => [s.code, s]))
  const extraTables = extra.TABLES || {}

  // 源字段 → 本体属性（用于给原始字段配中文含义、码表与敏感标记）
  const propBySource = {}
  for (const t of def.object_types || []) {
    for (const p of t.properties || []) {
      if (!p.source_system || !p.source_field) continue
      ;((propBySource[p.source_system] ||= {})[p.source_field] ||= []).push({ type: t, prop: p })
    }
  }
  const evidenceFields = new Set()
  for (const t of def.object_types || []) {
    for (const r of t.identity?.strong || []) evidenceFields.add(r.field)
    for (const f of String(t.identity?.fuzzy?.field || '').split(',')) if (f.trim()) evidenceFields.add(f.trim())
  }

  const data = {}
  const tables = {}
  const systems = []
  for (const ss of def.source_systems || []) {
    const ids = []
    for (const coll of ss.collections || []) {
      const id = tableId(ss.code, coll.name)
      ids.push(id)
      const records = coll.records || []
      data[id] = records
      const names = []
      for (const r of records) for (const k of Object.keys(r)) if (!names.includes(k)) names.push(k)
      const handTable = extraTables[id]
      const handFields = Object.fromEntries((handTable?.fields || []).map((f) => [f.name, f]))
      // 字段顺序：手写字典优先，其余按记录里出现的顺序补在后面
      const ordered = [...(handTable?.fields || []).map((f) => f.name).filter((n) => names.includes(n)), ...names.filter((n) => !handFields[n])]
      tables[id] = {
        id,
        sys: ss.code,
        collection: coll.name,
        edited: !!coll.edited,
        title: handTable?.title || coll.name,
        desc: handTable?.desc || '',
        key: coll.key_field,
        fields: ordered.map((name) => {
          const mapped = propBySource[ss.code]?.[name] || []
          const first = mapped[0]?.prop
          const hand = handFields[name] || {}
          return {
            name,
            label: hand.label || first?.display_name || '',
            enum: hand.enum || first?.transform_config?.code_map || null,
            sensitive: hand.sensitive ?? mapped.some((m) => m.prop.sensitivity && m.prop.sensitivity !== 'PUBLIC'),
            evidence: hand.evidence ?? evidenceFields.has(name),
            mono: hand.mono ?? false,
            wide: hand.wide ?? false,
            time: hand.time,
            // 这个源字段被本体的哪些属性取用
            mappedTo: mapped.map((m) => `${m.type.display_name || m.type.api_name}.${m.prop.api_name}`),
          }
        }),
      }
    }
    const hs = extraSystems[ss.code] || {}
    systems.push({ code: ss.code, name: hs.name || ss.name || ss.code, style: hs.style || '', idHint: hs.idHint || '', timeHint: hs.timeHint || '', tables: ids })
  }
  return {
    systems,
    tables,
    data,
    marks: extra.MARKS || [],
    // 「按设备看全貌」这类跨系统对照视角，只有手写了对照关系的场景才有
  }
}
