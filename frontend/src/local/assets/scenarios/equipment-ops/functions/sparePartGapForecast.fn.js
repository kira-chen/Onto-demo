// 备件缺口预测 —— 实现源码（可在页面上编辑）
// 沿关联把备件对到设备（备件 → 机型 ← 设备），用近一年纠正性 / 抢修工单频次估算消耗率。
// 返回约定：{ summary, result, columns, rows, evidence, recommendations, notes }

const RULES = {
  repairHistoryDays: 365,
  urgentCoverDays: 30,
}
const STATUS = { SCRAPPED: '90' }
const WO_REPAIR = new Set(['PM02', 'PM03'])

function band(table, v) {
  for (const [limit, score] of table) if (v <= limit) return score
  return table[table.length - 1][1]
}
function round1(n) {
  return Math.round(n * 10) / 10
}
function num(v) {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

  const asOf = input.as_of || ctx.today
  const horizon = input.horizon_days ?? 90
  let scope = null
  if (input.object_set) {
    const groups = ctx.resolveSet(input.object_set)
    const bad = groups.filter((g) => g.type.apiName !== 'Equipment')
    if (bad.length) ctx.fail('对象集里有不是设备的对象: ' + bad.map((g) => g.type.apiName).join('、'))
    scope = new Set(groups.flatMap((g) => g.ontologyIds))
  }
  const since = ctx.addDays(asOf, -RULES.repairHistoryDays)
  const rows = []
  for (const part of ctx.objects('SparePart')) {
    const pp = part.props || {}
    const fit = pp.fit_model == null ? null : String(pp.fit_model)
    const model = ctx.related('SparePart', part, 'model_type')[0]
    const eqs = (model ? ctx.related('EquipModel', model, 'Equipment.model_type') : []).filter(
      (e) => (scope ? scope.has(e.ontologyId) : true) && String(e.props?.status) !== STATUS.SCRAPPED
    )
    if (scope && !eqs.length) continue
    let repairs = 0
    const repairEq = []
    for (const eq of eqs) {
      const n = ctx
        .related('Equipment', eq, 'WorkOrder.equipment')
        .filter((w) => WO_REPAIR.has(String(w.props?.order_type)) && w.props?.start_date && String(w.props.start_date) >= since && String(w.props.start_date) <= asOf).length
      if (n) repairEq.push(`${ctx.display('Equipment', eq)} ${n} 次`)
      repairs += n
    }
    const avail = num(pp.avail_qty) ?? 0
    const safety = num(pp.safety_qty) ?? 0
    const rate = repairs / RULES.repairHistoryDays
    const expected = round1(rate * horizon)
    const spare = avail - safety
    const gap = round1(Math.max(0, expected - spare))
    // 可支撑天数：高于安全库存的部分能撑多久；已低于安全库存记 0；没有消耗记录则不可估（—）
    const coverDays = rate > 0 ? Math.max(0, Math.floor(spare / rate)) : null
    let risk
    if (avail < safety) risk = '已低于安全库存'
    else if (coverDays != null && coverDays < RULES.urgentCoverDays) risk = '紧急'
    else if (coverDays != null && coverDays < horizon) risk = '关注'
    else risk = '正常'
    rows.push({
      ontology_id: part.ontologyId,
      part: ctx.display('SparePart', part),
      fit_model: fit,
      equipments: eqs.length,
      avail_qty: avail,
      safety_qty: safety,
      repairs_in_history: repairs,
      expected_demand: expected,
      gap,
      cover_days: coverDays == null ? '—' : coverDays,
      risk,
      evidence: repairEq.length ? `近 ${RULES.repairHistoryDays} 天维修：${repairEq.join('、')}` : `近 ${RULES.repairHistoryDays} 天无维修记录`,
    })
  }
  const order = { 已低于安全库存: 0, 紧急: 1, 关注: 2, 正常: 3 }
  rows.sort((a, b) => order[a.risk] - order[b.risk] || b.gap - a.gap || b.expected_demand - a.expected_demand)
  const risky = rows.filter((r) => r.risk !== '正常')
  return {
    summary: risky.length
      ? `${rows.length} 种备件里有 ${risky.length} 种在未来 ${horizon} 天内有缺口风险：${risky
          .slice(0, 3)
          .map((r) => `${r.part}（${r.risk}）`)
          .join('、')}${risky.length > 3 ? ' 等' : ''}`
      : `${rows.length} 种备件在未来 ${horizon} 天内库存都够用`,
    result: { evaluated: rows.length, at_risk: risky.length, horizon_days: horizon, as_of: asOf },
    headline: [
      { label: '评估备件', value: rows.length },
      { label: '有风险', value: risky.length, tone: risky.length ? 'bad' : 'good' },
      { label: '预测天数', value: horizon },
    ],
    tones: { 已低于安全库存: 'bad', 紧急: 'bad', 关注: 'warn', 正常: 'good' },
    columns: [
      { key: 'part', label: '备件' },
      { key: 'fit_model', label: '适配机型' },
      { key: 'equipments', label: '在用设备' },
      { key: 'avail_qty', label: '可用' },
      { key: 'safety_qty', label: '安全库存' },
      { key: 'repairs_in_history', label: `近 ${RULES.repairHistoryDays} 天维修次数` },
      { key: 'expected_demand', label: `${horizon} 天预计需求` },
      { key: 'gap', label: '预计缺口' },
      { key: 'cover_days', label: '可支撑天数' },
      { key: 'risk', label: '风险' },
    ],
    rows,
    evidence: risky.slice(0, 5).map((r) => ({ label: r.part, value: r.evidence })),
    recommendations: risky.slice(0, 3).map((r) =>
      r.risk === '已低于安全库存'
        ? `${r.part}：可用 ${r.avail_qty} 已低于安全库存 ${r.safety_qty}，立即补货`
        : `${r.part}：按近期维修频次 ${r.cover_days} 天后将跌破安全库存，提前 ${Math.max(0, horizon - Number(r.cover_days))} 天下采购单`
    ),
    notes: [
      `估算口径：每次纠正性 / 紧急抢修工单消耗 1 套适配备件；消耗率 = 近 ${RULES.repairHistoryDays} 天维修次数 ÷ ${RULES.repairHistoryDays}`,
      '预防性保养（PM01）不计入消耗；工单与备件之间没有直接关联，按适配机型匹配',
    ],
  }
