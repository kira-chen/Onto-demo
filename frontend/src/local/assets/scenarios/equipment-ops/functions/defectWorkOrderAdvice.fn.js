// 缺陷是否开单建议 —— 实现源码（可在页面上编辑）
// 缺陷等级 × 挂起天数 × 设备关键等级 × 健康分，同设备在途工单 / 作业票查重。
// 返回约定：{ summary, result, evidence, triggers, recommendations, notes }

const RULES = {
  observeDaysLevel2: 14,
  observeDaysLevel3: 30,
}
const STATUS = { REPAIR: '30' }
const DEFECT_OPEN = 'OSNO'
const WO_OPEN = new Set(['REL', 'WIP'])
/** 建议 → 页面上色 */
const ADVICE_TONE = { 立即开单: 'bad', 建议开单: 'warn', 合并到在途工单: 'info', 继续观察: 'info', 无需处理: 'good', 待归户: 'warn' }

  const asOf = input.as_of || ctx.today
  const defect = ctx.object('Defect', input.defect_id)
  if (!defect) ctx.fail('缺陷不存在: ' + input.defect_id)
  const dp = defect.props || {}
  const level = String(dp.level)
  const levelLabel = ctx.label('Defect', 'level', level)
  const desc = ctx.display('Defect', defect)
  const brief = {
    ontology_id: defect.ontologyId,
    description: desc,
    level: levelLabel,
    status: ctx.label('Defect', 'defect_status', dp.defect_status),
    found_date: dp.found_date ?? null,
  }
  const [eq] = ctx.related('Defect', defect, 'equipment')
  const evidence = []
  const notes = []

  if (String(dp.defect_status) !== DEFECT_OPEN) {
    return {
      summary: `缺陷「${desc}」已关闭，无需开单`,
      result: { advice: '无需处理', defect: brief, equipment: null },
      headline: [{ label: '建议', value: '无需处理', tone: 'good' }],
      evidence,
      triggers: [],
      recommendations: [],
      notes,
    }
  }
  if (!eq) {
    return {
      summary: `缺陷「${desc}」关联不到设备（设备号 ${dp.eq_no ?? '空'}），先到「数据管道 · 待确认解析结果」里把它认到设备上`,
      result: { advice: '待归户', defect: brief, equipment: null },
      headline: [{ label: '建议', value: '待归户', tone: 'warn' }],
      evidence,
      triggers: [],
      recommendations: ['到「数据管道 · 待确认解析结果」确认该缺陷的设备归属后再评估'],
      notes,
    }
  }
  const ep = eq.props || {}
  const eqName = ctx.display('Equipment', eq)
  const crit = String(ep.criticality)
  const eqBrief = {
    ontology_id: eq.ontologyId,
    name: eqName,
    tech_id: ep.tech_id ?? null,
    criticality: ctx.label('Equipment', 'criticality', crit),
    status: ctx.label('Equipment', 'status', ep.status),
  }
  const daysOpen = dp.found_date ? ctx.daysBetween(dp.found_date, asOf) : null
  evidence.push({ label: '缺陷等级', value: levelLabel })
  evidence.push({ label: '已挂起天数', value: daysOpen == null ? '未知' : `${daysOpen} 天（发现于 ${dp.found_date}）` })
  evidence.push({ label: '设备关键等级', value: eqBrief.criticality })

  // 在途工单查重：同设备已有已下达 / 执行中的工单
  const openWo = ctx
    .related('Equipment', eq, 'WorkOrder.equipment')
    .filter((w) => WO_OPEN.has(String(w.props?.order_status)))
  if (openWo.length) {
    evidence.push({
      label: '同设备在途工单',
      value: openWo.map((w) => `${w.ontologyId}（${ctx.label('WorkOrder', 'order_status', w.props?.order_status)}）${w.props?.fault_desc ?? ''}`).join('；'),
    })
  }
  // 作业票：同设备未关闭的票
  const openPermit = ctx
    .related('Equipment', eq, 'Permit.equipment')
    .filter((t) => String(t.props?.ticket_status) !== '已关闭')
  if (openPermit.length) {
    evidence.push({ label: '同设备未关闭作业票', value: openPermit.map((t) => `${t.ontologyId} ${t.props?.work_content ?? ''}`).join('；') })
  }

  const health = await ctx.call('equipmentHealthScore', { equipment_id: eq.ontologyId, as_of: asOf })
  evidence.push({ label: '设备健康分', value: health.result.score == null ? '无数据' : `${health.result.score}（${health.result.grade}）` })

  // 决策
  let advice
  let orderType = null
  let priority = null
  const triggers = []
  const reasons = []
  const bad = health.result.grade === '预警' || health.result.grade === '危险'

  if (openWo.length && String(ep.status) === STATUS.REPAIR) {
    advice = '合并到在途工单'
    reasons.push(`设备正在检修（${openWo[0].ontologyId}），把本缺陷并入该工单一并处理，避免重复开单`)
  } else if (level === '1') {
    advice = '立即开单'
    orderType = 'PM03'
    priority = '高'
    reasons.push('紧急缺陷，不论设备状态都应立即处置')
  } else if (level === '2') {
    if (crit === 'A' || bad || (daysOpen != null && daysOpen > RULES.observeDaysLevel2)) {
      advice = '建议开单'
      orderType = 'PM02'
      priority = crit === 'A' ? '高' : '中'
      if (crit === 'A') reasons.push('关键设备上的重要缺陷')
      if (bad) reasons.push(`设备健康分 ${health.result.score}（${health.result.grade}），缺陷叠加风险`)
      if (daysOpen != null && daysOpen > RULES.observeDaysLevel2) reasons.push(`已挂起 ${daysOpen} 天，超过 ${RULES.observeDaysLevel2} 天观察期`)
    } else {
      advice = '继续观察'
      reasons.push(`非关键设备、健康状况尚可、挂起未超 ${RULES.observeDaysLevel2} 天`)
      triggers.push(`挂起超过 ${RULES.observeDaysLevel2} 天`, '设备健康分跌到 70 以下', '同设备出现点检异常或振动超限')
    }
  } else {
    if (health.result.grade === '危险' || (daysOpen != null && daysOpen > RULES.observeDaysLevel3)) {
      advice = '建议开单'
      orderType = 'PM02'
      priority = '低'
      if (health.result.grade === '危险') reasons.push('设备已处于危险等级，一般缺陷也应一并处理')
      if (daysOpen != null && daysOpen > RULES.observeDaysLevel3) reasons.push(`已挂起 ${daysOpen} 天，超过 ${RULES.observeDaysLevel3} 天观察期`)
    } else {
      advice = '继续观察'
      reasons.push('一般缺陷，可纳入下次预防性保养一并处理')
      triggers.push(`挂起超过 ${RULES.observeDaysLevel3} 天`, '设备健康分跌到 50 以下')
    }
  }
  if (openWo.length && advice !== '合并到在途工单') {
    notes.push(`同设备已有 ${openWo.length} 张在途工单，开单前先确认是否可以并入`)
  }
  if (openPermit.length) notes.push('同设备有未关闭作业票，若开单可沿用其作业窗口')

  // 可直接喂给动作的参数草稿：params 的键与动作参数名对齐，fields 给人看
  const faultDesc = `[缺陷 ${defect.ontologyId}] ${desc}`
  const draft =
    orderType == null
      ? null
      : {
          title: '工单草稿',
          fields: [
            { label: '设备', value: `${eqName}（${eq.ontologyId}）` },
            { label: '工单类型', value: `${ctx.label('WorkOrder', 'order_type', orderType)}（${orderType}）` },
            { label: '优先级', value: priority },
            { label: '描述', value: faultDesc },
          ],
          params: { order_type: orderType, fault_desc: faultDesc },
        }
  const recommendations = []
  if (draft) recommendations.push(`按「${ctx.label('WorkOrder', 'order_type', orderType)}」开单：${faultDesc}`)
  if (advice === '合并到在途工单') recommendations.push(`联系 ${openWo[0].props?.responsible ? '负责人 ' + openWo[0].props.responsible : '工单负责人'}，把缺陷纳入检修范围`)
  if (advice === '继续观察') recommendations.push('加入下次点检关注项，触发条件满足时再评估')

  return {
    summary: `缺陷「${desc}」（${levelLabel}，${eqName}）：${advice}${orderType ? '，' + ctx.label('WorkOrder', 'order_type', orderType) : ''}。${reasons[0] || ''}`,
    result: { advice, reasons, defect: brief, equipment: eqBrief, health_score: health.result.score },
    headline: [
      { label: '建议', value: advice, tone: ADVICE_TONE[advice] || 'info' },
      { label: '设备健康分', value: health.result.score == null ? '无数据' : `${health.result.score}（${health.result.grade}）` },
    ],
    draft,
    evidence,
    triggers,
    recommendations,
    notes,
  }
