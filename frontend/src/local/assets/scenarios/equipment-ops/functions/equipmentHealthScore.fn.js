// 设备健康评分 —— 实现源码（可在页面上编辑）
// 签名：async (ctx, input) => output；ctx 提供只读的本体访问，input 是按声明校验过的入参。
// 返回约定：{ summary, result, components, recommendations, notes }

const RULES = {
  woWindowDays: 90,
  inspWindowDays: 30,
  weights: { vibration: 0.3, temperature: 0.15, defects: 0.2, workOrders: 0.2, inspections: 0.15 },
  // 振动无高报值时的绝对阈值（mm/s，参考 ISO 10816 区间）
  vibAbs: [[4.5, 100], [7.1, 75], [11, 45], [Infinity, 10]],
  // 相对高报值的比例阈值
  vibRatio: [[0.6, 100], [0.8, 85], [1.0, 60], [1.2, 30], [Infinity, 10]],
  tempAbs: [[70, 100], [85, 70], [95, 40], [Infinity, 10]],
  defectPenalty: { 1: 40, 2: 20, 3: 10 },
  woPenalty: { PM03: 25, PM02: 10, PM01: 0 },
  inspPenalty: 30,
  grades: [[85, '健康'], [70, '关注'], [50, '预警'], [-1, '危险']],
}
const STATUS = { RUN: '10', STANDBY: '20', REPAIR: '30', SCRAPPED: '90' }
/** 等级 → 页面上色（good / warn / bad / info） */
const GRADE_TONE = { 健康: 'good', 关注: 'warn', 预警: 'bad', 危险: 'bad', 已报废: 'info', 无数据: 'info' }
const DEFECT_OPEN = 'OSNO'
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
function gradeOf(score) {
  for (const [min, g] of RULES.grades) if (score >= min) return g
  return '危险'
}
function scoreVib(r) {
  return r.hi != null && r.hi > 0 ? band(RULES.vibRatio, r.pv / r.hi) : band(RULES.vibAbs, r.pv)
}

  const asOf = input.as_of || ctx.today
  const eq = ctx.object('Equipment', input.equipment_id)
  if (!eq) ctx.fail('设备不存在: ' + input.equipment_id)
  const p = eq.props || {}
  const name = ctx.display('Equipment', eq)
  const brief = {
    ontology_id: eq.ontologyId,
    name,
    tech_id: p.tech_id ?? null,
    criticality: ctx.label('Equipment', 'criticality', p.criticality),
    status: ctx.label('Equipment', 'status', p.status),
  }
  const notes = []

  if (String(p.status) === STATUS.SCRAPPED) {
    return {
      summary: `${name} 已报废，不参与健康评估`,
      result: { score: null, grade: '已报废', equipment: brief },
      headline: [{ label: '等级', value: '已报废', tone: 'info' }],
      components: [],
      recommendations: [],
      notes,
    }
  }

  const components = []

  // ---- 1) 实时振动：优先用 DCS 测点的高报值做相对判断，没有测点时退回设备上的实时振动属性
  {
    const tags = ctx.related('Equipment', eq, 'Tag.equipment').filter((t) => String(t.props?.param_type) === 'VIB')
    const readings = []
    for (const t of tags) {
      const r = await ctx.virtual('Tag', t, 'pv')
      if (r.value == null) continue
      readings.push({ tag: t.props?.descriptor || t.ontologyId, pv: num(r.value), hi: num(t.props?.hi_limit), status: r.status })
      if (r.status === 'DEGRADED') notes.push(`测点「${t.props?.descriptor || t.ontologyId}」当前值取自最后一次成功读数（DCS 连不上）`)
    }
    let score = null
    let evidence = '没有振动测点，也没取到实时振动'
    if (readings.length) {
      const worst = readings.reduce((a, b) => (scoreVib(b) < scoreVib(a) ? b : a))
      score = scoreVib(worst)
      evidence =
        worst.hi != null
          ? `${worst.tag} 当前 ${worst.pv} mm/s，高报值 ${worst.hi}（${Math.round((worst.pv / worst.hi) * 100)}%）`
          : `${worst.tag} 当前 ${worst.pv} mm/s（无高报值，按绝对区间判断）`
      if (readings.length > 1) evidence += `；共 ${readings.length} 个振动测点，取最差`
    } else {
      const r = await ctx.virtual('Equipment', eq, 'vibration')
      const v = num(r.value)
      if (v != null) {
        score = band(RULES.vibAbs, v)
        evidence = `设备实时振动 ${v} mm/s（无测点高报值，按绝对区间判断）`
        if (r.status === 'DEGRADED') notes.push('设备实时振动取自最后一次成功读数（DCS 连不上）')
      }
    }
    components.push({ key: 'vibration', name: '实时振动', weight: RULES.weights.vibration, score, evidence })
  }

  // ---- 2) 轴承温度
  {
    const tags = ctx.related('Equipment', eq, 'Tag.equipment').filter((t) => String(t.props?.param_type) === 'TEMP')
    let score = null
    let evidence = '没有温度测点，也没取到实时温度'
    let worst = null
    for (const t of tags) {
      const r = await ctx.virtual('Tag', t, 'pv')
      const v = num(r.value)
      if (v == null) continue
      const hi = num(t.props?.hi_limit)
      const s = hi != null && hi > 0 ? band(RULES.vibRatio, v / hi) : band(RULES.tempAbs, v)
      if (worst == null || s < worst.s) worst = { s, v, hi, tag: t.props?.descriptor || t.ontologyId }
    }
    if (worst) {
      score = worst.s
      evidence = worst.hi != null ? `${worst.tag} 当前 ${worst.v} ℃，高报值 ${worst.hi}` : `${worst.tag} 当前 ${worst.v} ℃`
    } else {
      const r = await ctx.virtual('Equipment', eq, 'bearing_temp')
      const v = num(r.value)
      if (v != null) {
        score = band(RULES.tempAbs, v)
        evidence = `设备实时轴承温度 ${v} ℃`
      }
    }
    components.push({ key: 'temperature', name: '轴承温度', weight: RULES.weights.temperature, score, evidence })
  }

  // ---- 3) 未关闭缺陷
  const openDefects = ctx
    .related('Equipment', eq, 'Defect.equipment')
    .filter((d) => String(d.props?.defect_status) === DEFECT_OPEN)
  {
    let penalty = 0
    const byLevel = {}
    for (const d of openDefects) {
      const lv = String(d.props?.level)
      penalty += RULES.defectPenalty[lv] ?? 10
      byLevel[lv] = (byLevel[lv] || 0) + 1
    }
    const score = Math.max(0, 100 - penalty)
    const parts = Object.entries(byLevel).map(([lv, n]) => `${ctx.label('Defect', 'level', lv)} ${n} 条`)
    components.push({
      key: 'defects',
      name: '未关闭缺陷',
      weight: RULES.weights.defects,
      score,
      evidence: openDefects.length ? `${openDefects.length} 条未处理（${parts.join('、')}）` : '没有未处理的缺陷',
    })
  }

  // ---- 4) 近 90 天工单
  const since = ctx.addDays(asOf, -RULES.woWindowDays)
  const allWo = ctx.related('Equipment', eq, 'WorkOrder.equipment')
  const recentWo = allWo.filter((w) => {
    const d = w.props?.start_date
    return d != null && String(d) >= since && String(d) <= asOf
  })
  {
    let penalty = 0
    const byType = {}
    for (const w of recentWo) {
      const t = String(w.props?.order_type)
      penalty += RULES.woPenalty[t] ?? 10
      byType[t] = (byType[t] || 0) + 1
    }
    const score = Math.max(0, 100 - penalty)
    const parts = Object.entries(byType).map(([t, n]) => `${ctx.label('WorkOrder', 'order_type', t)} ${n} 张`)
    components.push({
      key: 'workOrders',
      name: `近 ${RULES.woWindowDays} 天工单`,
      weight: RULES.weights.workOrders,
      score,
      evidence: recentWo.length ? `${recentWo.length} 张（${parts.join('、')}）` : `近 ${RULES.woWindowDays} 天没有工单`,
    })
  }

  // ---- 5) 近 30 天点检异常
  {
    const sinceInsp = ctx.addDays(asOf, -RULES.inspWindowDays)
    const insp = ctx.related('Equipment', eq, 'Inspection.equipment').filter((r) => {
      const d = r.props?.check_time
      return d != null && String(d).slice(0, 10) >= sinceInsp && String(d).slice(0, 10) <= asOf
    })
    const abnormal = insp.filter((r) => String(r.props?.check_result) === '异常')
    let score = null
    let evidence = `近 ${RULES.inspWindowDays} 天没有点检记录`
    if (insp.length) {
      score = Math.max(0, 100 - abnormal.length * RULES.inspPenalty)
      evidence = abnormal.length
        ? `${insp.length} 次点检，${abnormal.length} 次异常（${abnormal
            .slice(0, 3)
            .map((r) => `${r.props?.check_item} ${r.props?.measured_value ?? ''}`.trim())
            .join('；')}）`
        : `${insp.length} 次点检全部正常`
    }
    components.push({ key: 'inspections', name: `近 ${RULES.inspWindowDays} 天点检`, weight: RULES.weights.inspections, score, evidence })
  }

  // ---- 加权：无数据的分项不计入，权重按比例重分配
  const scored = components.filter((c) => c.score != null)
  const wsum = scored.reduce((s, c) => s + c.weight, 0)
  const total = wsum > 0 ? Math.round(scored.reduce((s, c) => s + (c.score * c.weight) / wsum, 0)) : null
  for (const c of components) c.effective_weight = c.score == null || wsum === 0 ? 0 : round1((c.weight / wsum) * 100) / 100
  const grade = total == null ? '无数据' : gradeOf(total)

  // ---- 建议
  const recommendations = []
  const worst = [...scored].sort((a, b) => a.score - b.score)
  for (const c of worst.slice(0, 2)) {
    if (c.score >= 85) continue
    if (c.key === 'vibration') recommendations.push('振动偏高：安排振动频谱分析，核对轴承与对中状态')
    if (c.key === 'temperature') recommendations.push('轴承温度偏高：检查润滑与冷却，必要时降负荷运行')
    if (c.key === 'defects') recommendations.push(`有 ${openDefects.length} 条缺陷未处理：先用「缺陷是否开单建议」逐条判断`)
    if (c.key === 'workOrders') recommendations.push('近期维修频繁：排查重复故障的根因，而不是继续按次处理')
    if (c.key === 'inspections') recommendations.push('点检出现异常：复测确认，并与实时数据交叉核对')
  }
  if (String(p.status) === STATUS.REPAIR) notes.push('设备当前处于检修中，评分反映的是进场前的状态')
  const mtbf = num(p.mtbf_days)
  const lastRepair = allWo
    .filter((w) => WO_REPAIR.has(String(w.props?.order_type)) && w.props?.start_date)
    .map((w) => String(w.props.start_date))
    .sort()
    .pop()
  if (mtbf != null && lastRepair) {
    const days = ctx.daysBetween(lastRepair, asOf)
    if (days != null && days > mtbf * 0.8) {
      notes.push(`距上次故障维修已 ${days} 天，接近平均无故障天数 ${mtbf}，建议纳入预防性检修计划`)
    }
  }

  return {
    summary:
      total == null
        ? `${name} 没有可用于评分的数据`
        : `${name} 健康分 ${total}（${grade}）${worst.length && worst[0].score < 85 ? '，主要拉低项：' + worst[0].name : ''}`,
    result: { score: total, grade, equipment: brief, as_of: asOf },
    headline: [
      { label: '健康分', value: total == null ? '无数据' : total, big: true },
      { label: '等级', value: grade, tone: GRADE_TONE[grade] || 'info' },
      { label: '评估日期', value: asOf },
    ],
    tones: GRADE_TONE,
    components,
    recommendations,
    notes,
  }
