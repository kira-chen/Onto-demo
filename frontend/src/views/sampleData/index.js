/**
 * 场景包源数据页的展示元数据。
 *
 * 通用部分从场景包自身推出来：表 = 各源系统的集合；字段 = 记录里出现过的键；
 * 字段的中文含义 / 码表 / 敏感级 = 本体模型里「取自这个源字段」的属性定义——
 * 所以任何场景包（含运行时导入的）都能看，不需要额外配置。
 * 场景包可以自带一份 presentation.json 再叠一层增强信息（命名风格说明、字段说明、剧情标记）。
 */
/** 预埋剧情的种类（通用词汇表；各场景包的 presentation.marks[].kind 引用这里的键） */
export const MARK_KINDS = {
  dq: { label: '数据质量', desc: '码表外的值、缺失值 → 告警、补规则、重放核销' },
  norm: { label: '格式归一', desc: '带单位、带货币符号、日期格式混用 → 写入层自动归一' },
  identity: { label: '身份合并', desc: '同一个对象在各系统里编码和叫法不同 → 强证据自动归户，其余人工确认' },
  virtual: { label: '实时穿透', desc: '读时现取、短缓存、源不可用时降级显示最后值' },
  alert: { label: '业务异常', desc: '演示剧情的主线数据' },
}

const tableId = (sys, coll) => `${sys}_${coll}`

export function buildMeta(def) {
  // 场景包自带的展示元数据（presentation.json：命名风格、字段说明、预埋剧情），没有就全部按模型推导
  const extra = def.presentation || {}
  const extraSystems = Object.fromEntries((extra.systems || []).map((s) => [s.code, s]))
  const extraTables = extra.tables || {}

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
    marks: extra.marks || [],
  }
}
