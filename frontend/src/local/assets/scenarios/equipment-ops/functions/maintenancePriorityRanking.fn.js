// 检修优先级排序 —— 实现源码（可在页面上编辑）
// 逐台调用 equipmentHealthScore，再按关键等级加权成优先级。
// 返回约定：{ summary, result, columns, rows, recommendations, notes }

const RULES = {
  critWeight: { A: 1.0, B: 0.7, C: 0.4 },
  urgentBonus: 10,
}
const STATUS = { SCRAPPED: '90' }

  const asOf = input.as_of || ctx.today
  const topN = input.top_n ?? 10
  let targets
  if (input.object_set) {
    const groups = ctx.resolveSet(input.object_set)
    const bad = groups.filter((g) => g.type.apiName !== 'Equipment')
    if (bad.length) ctx.fail('对象集里有不是设备的对象: ' + bad.map((g) => g.type.apiName).join('、'))
    targets = groups.flatMap((g) => g.ontologyIds.map((id) => ctx.object('Equipment', id))).filter(Boolean)
  } else {
    targets = ctx.objects('Equipment')
  }
  const rows = []
  const skipped = []
  for (const eq of targets) {
    const p = eq.props || {}
    if (String(p.status) === STATUS.SCRAPPED) {
      skipped.push(ctx.display('Equipment', eq))
      continue
    }
    const h = await ctx.call('equipmentHealthScore', { equipment_id: eq.ontologyId, as_of: asOf })
    const score = h.result.score
    if (score == null) continue
    const crit = String(p.criticality)
    const critW = RULES.critWeight[crit] ?? 0.5
    const urgent = (h.components.find((c) => c.key === 'defects')?.evidence || '').includes('紧急')
    const priority = Math.round((100 - score) * critW + (urgent ? RULES.urgentBonus : 0))
    const worst = [...h.components].filter((c) => c.score != null).sort((a, b) => a.score - b.score)
    const reasons = worst
      .filter((c) => c.score < 85)
      .slice(0, 2)
      .map((c) => `${c.name}：${c.evidence}`)
    rows.push({
      ontology_id: eq.ontologyId,
      equipment: ctx.display('Equipment', eq),
      tech_id: p.tech_id ?? null,
      criticality: ctx.label('Equipment', 'criticality', crit),
      status: ctx.label('Equipment', 'status', p.status),
      health_score: score,
      grade: h.result.grade,
      priority_score: priority,
      reason: reasons.length ? reasons.join('；') : '各项正常',
    })
  }
  rows.sort((a, b) => b.priority_score - a.priority_score || a.health_score - b.health_score)
  rows.forEach((r, i) => (r.rank = i + 1))
  const top = rows.slice(0, topN)
  const notes = []
  if (skipped.length) notes.push(`已报废不参与排序：${skipped.join('、')}`)
  notes.push('优先级 = (100 − 健康分) × 关键等级权重（关键 1.0 / 重要 0.7 / 一般 0.4），有紧急缺陷再加 10')
  return {
    summary: top.length
      ? `${rows.length} 台设备参与排序，最该先修的是 ${top[0].equipment}（优先级 ${top[0].priority_score}，健康分 ${top[0].health_score}）`
      : '没有可排序的设备',
    result: { evaluated: rows.length, as_of: asOf, top: top.map((r) => r.equipment) },
    headline: [
      { label: '参与评估', value: rows.length },
      { label: '第一位', value: top[0]?.equipment ?? '—', tone: top[0] ? (top[0].grade === '健康' ? 'good' : top[0].grade === '关注' ? 'warn' : 'bad') : 'info' },
      { label: '评估日期', value: asOf },
    ],
    tones: { 健康: 'good', 关注: 'warn', 预警: 'bad', 危险: 'bad' },
    columns: [
      { key: 'rank', label: '#' },
      { key: 'equipment', label: '设备' },
      { key: 'tech_id', label: '位号' },
      { key: 'criticality', label: '关键等级' },
      { key: 'status', label: '状态' },
      { key: 'health_score', label: '健康分' },
      { key: 'grade', label: '等级' },
      { key: 'priority_score', label: '优先级' },
      { key: 'reason', label: '主要原因' },
    ],
    rows: top,
    recommendations: top
      .filter((r) => r.grade === '危险' || r.grade === '预警')
      .slice(0, 3)
      .map((r) => `${r.equipment}（${r.grade}）：${r.reason}`),
    notes,
  }
