/**
 * 对齐官方本体定义的三处改造（2026-11-26）：
 *  ① 动作先回写源系统、成功了才改业务对象；回写失败什么都不改；新建对象在主表插一行；沙箱 / 情景模拟连源数据一起还原；
 *  ② 关联走外键：管道把「设备名 / 位号」等按叫法对照换成对方编号存成字段，关联 = 外键等于主键，叫法对照变了外键跟着变；
 *  ③ 字段归类：只用存下来字段的同一行公式在管道里算好存下（归数据管道）；沿关联汇总、用到实时 / 函数字段的查看时现算，只读。
 */
import { call, expectErr, assert } from './lib.mjs'

const EQ = 'equipment-ops'
const eamRow = async (coll, key, keyField) =>
  (await call('GET', `/api/scenarios/${EQ}`)).source_systems.find((x) => x.code === 'eam').collections.find((x) => x.name === coll).records.find((r) => String(r[keyField]) === key)
const status = async (id) => (await call('GET', `/api/objects/Equipment/${id}`)).properties.find((p) => p.api_name === 'status').raw_value

console.log('== ① 动作先回写源系统')
await call('POST', '/api/demo/reset')
await call('POST', `/api/scenarios/${EQ}/import`)
await call('POST', '/api/sync-tasks/run-all')
let r = (await call('POST', '/api/actions/changeEquipmentStatus/apply', { targets: ['10004301'], params: { new_status: '30', reason: '测试' } })).results[0]
assert(r.ok && r.writeback.ok && (await eamRow('equipments', '10004301', 'EQUNR')).STAT === '30', `回写到 EAM 设备台账：${r.writeback.detail}`)
await call('POST', '/api/sync-tasks/reset-watermark', {})
await call('POST', '/api/sync-tasks/run-all')
assert((await status('10004301')) === '30', '整表重读后仍是检修中（源表已经改了，不会被覆盖回去）')

const eam = (await call('GET', '/api/source-systems')).find((s) => s.code === 'eam')
await call('PUT', `/api/source-systems/${eam.id}`, { status: 'DISABLED' })
r = (await call('POST', '/api/actions/changeEquipmentStatus/apply', { targets: ['10004301'], params: { new_status: '20', reason: '测试' } })).results[0]
assert(!r.ok && r.error.includes('回写源系统失败') && (await status('10004301')) === '30', `源系统停用时回写失败，业务对象不变：${r.error}`)
await call('PUT', `/api/source-systems/${eam.id}`, { status: 'ACTIVE' })

r = (await call('POST', '/api/actions/createWorkOrderForEquipment/apply', { targets: ['10004302'], params: { order_type: 'PM02', fault_desc: '测试开单' } })).results[0]
const woId = r.created?.ontology_id
assert(r.ok && !!(await eamRow('work_orders', woId, 'AUFNR')), `新建工单 ${woId}：先在 EAM 工单表插入一行`)
await call('POST', '/api/sync-tasks/reset-watermark', {})
await call('POST', '/api/sync-tasks/run-all')
const wo = await call('GET', `/api/objects/WorkOrder/${woId}`)
assert(wo.properties.find((p) => p.api_name === 'fault_desc').value === '测试开单' && (await call('GET', '/api/dq-alerts?status=OPEN')).length === 0, '整表重读后这张工单还在、内容不变，没有数据质量问题')

await expectErr('动作不能改沿关联汇总的字段', 'POST', '/api/action-types', {
  api_name: 'badSetWoCount', display_name: '改工单数', object_type: 'Equipment',
  params: [{ name: 'n', data_type: 'INT', required: true }],
  effect: { type: 'SET_PROPERTY', assignments: [{ prop: 'wo_count', from_param: 'n' }] },
})
await expectErr('动作不能改实时字段', 'POST', '/api/action-types', {
  api_name: 'badSetVib', display_name: '改振动', object_type: 'Equipment',
  params: [{ name: 'v', data_type: 'DECIMAL', required: true }],
  effect: { type: 'SET_PROPERTY', assignments: [{ prop: 'vibration', from_param: 'v' }] },
})

console.log('== ① 情景模拟连源数据一起还原')
const sim = await call('POST', '/api/simulations', { name: '回写还原测试', scenario_code: EQ })
await call('PUT', `/api/simulations/${sim.id}`, { steps: [{ kind: 'ACTION', action: 'changeEquipmentStatus', targets: ['10004310'], params: { new_status: '30', reason: '推演' } }] })
const run = await call('POST', `/api/simulations/${sim.id}/run`)
assert(run.steps.every((s) => s.ok) && (await eamRow('equipments', '10004310', 'EQUNR')).STAT !== '30' && (await status('10004310')) !== '30', '推演里动作回写了源表，推演结束后源表和对象都还原')

console.log('== ② 关联走外键')
const insp = async () => (await call('GET', '/api/objects/Inspection')).rows
const k201 = async () => (await insp()).filter((x) => x.props.device_name === 'K201风机')
assert((await k201()).length === 5 && (await k201()).every((x) => x.props.equipment_id == null), '点检记录「K201风机」还没认，所属设备编号为空')
assert((await insp()).some((x) => x.props.device_name === 'P-301A' && x.props.equipment_id === '10004301'), '写成位号 P-301A 的点检记录，所属设备编号 = 10004301')
const cand = (await call('GET', '/api/identity/candidates')).find((c) => c.alias_value === 'K201风机')
await call('POST', `/api/identity/candidates/${cand.id}/decide`, { accept: true, target_ontology_id: '10004350', decided_by: '测试' })
assert((await k201()).every((x) => x.props.equipment_id === '10004350'), '确认后，5 条记录的所属设备编号都变成 10004350')
const eqLinks = (await call('GET', '/api/objects/Equipment/10004350')).links.find((l) => l.target_type === 'Inspection').targets
assert(eqLinks.filter((x) => x.props.device_name === 'K201风机').length === 5, '设备详情里经「所属设备」外键连上这 5 条点检记录')
const led = await call('GET', `/api/identity/ledger?objectTypeId=${cand.object_type_id}&manual=1`)
await call('DELETE', `/api/identity/aliases/${led.flatMap((o) => o.aliases).find((a) => a.alias_value === 'K201风机').id}`)
assert((await k201()).every((x) => x.props.equipment_id == null), '撤销确认后，所属设备编号回到空')
const tag = (await call('GET', '/api/objects/Tag')).rows.find((x) => x.props.equip_desc === '常底泵A')
assert(tag && tag.props.equipment_id === '10004301', '位号的所属设备编号由 DCS 设备简称按叫法对照换来')

console.log('== ② 备件经「机型」连到设备（备件系统没有设备号，2026-11-27）')
const parts = await call('POST', '/api/object-sets/resolve', { definition: { type: 'Equipment', filter: [{ prop: 'model', op: 'eq', value: 'ZE100-400' }], path: ['model_type', 'SparePart.model_type'] }, size: 50 })
const eqModel = (await call('GET', '/api/objects/EquipModel/ZE100-400')).links
assert(
  parts.count === 6 && eqModel.find((l) => l.target_type === 'Equipment').targets.length === 2,
  `型号 ZE100-400：设备 → 机型 → 备件 走两跳找到 ${parts.count} 种适配备件；机型详情里连着 2 台设备`
)

console.log('== ② 内操场景：A/B 泵互为备用、提缺陷（2026-11-27）')
const eqA = await call('GET', '/api/objects/Equipment/10004301')
const standby = eqA.links.filter((l) => l.api_name === 'standby')
assert(standby.length === 1 && standby[0].targets[0]?.ontology_id === '10004302', '常压塔底泵A 的备用设备是常压塔底泵B（互指的自关联只列一次）')
await call('POST', '/api/automations/run', {})
const qm = (await call('POST', '/api/actions/reportDefect/apply', { targets: ['10004302'], params: { level: '紧急', defect_desc: '测试：备用泵振动待复查', found_by: '内操' } })).results[0]
const qmId = qm.created?.ontology_id
assert(qm.ok && !!(await eamRow('notifications', qmId, 'QMNUM')), `提缺陷 ${qmId}：先在 EAM 缺陷通知单里插入一行`)
await call('POST', '/api/sync-tasks/run-all')
await call('POST', '/api/automations/run', {})
assert((await call('GET', '/api/todos')).some((t) => JSON.stringify(t).includes('测试：备用泵振动待复查')), '紧急缺陷由「新增紧急缺陷」规则接着评估，给设备员生成待办')

console.log('== ② 认对了人，业务判断跟着变（点检记录 → 健康评分）')
const health = async (id) => (await call('POST', '/api/functions/equipmentHealthScore/execute', { input: { equipment_id: id } })).output
const h0 = await health('10004301')
const insp0 = h0.components.find((c) => c.key === 'inspections').evidence
const cdA = (await call('GET', '/api/identity/candidates')).find((c) => c.alias_value === '常底泵A')
await call('POST', `/api/identity/candidates/${cdA.id}/decide`, { accept: true, target_ontology_id: '10004301', decided_by: '测试' })
const h1 = await health('10004301')
const insp1 = h1.components.find((c) => c.key === 'inspections').evidence
assert(
  h1.result.score < h0.result.score && insp1.includes('异常') && h1.recommendations.some((x) => x.includes('点检')),
  `确认「常底泵A」是常压塔底泵A 后：近 30 天点检「${insp0}」→「${insp1}」，健康分 ${h0.result.score}（${h0.result.grade}）→ ${h1.result.score}（${h1.result.grade}）`
)

console.log('== ③ 字段归类')
const pls = await call('GET', '/api/pipelines')
const woP = await call('GET', `/api/pipelines/${pls.find((x) => x.display_name === '维修工单').id}`)
assert(woP.formulas.some((f) => f.api_name === 'cost' && f.formula_text.includes('×')), `维修工单的「维修成本」是管道里按同一行算出的列：${woP.formulas.map((f) => f.display_name + ' = ' + f.formula_text).join('；')}`)
const eqP = await call('GET', `/api/pipelines/${pls.find((x) => x.display_name === '设备').id}`)
assert(eqP.formulas.length === 0, '设备的累计工单数等沿关联汇总的字段不在管道里（查看时现算）')
const inspP = await call('GET', `/api/pipelines/${pls.find((x) => x.display_name === '点检记录').id}`)
assert(inspP.inputs[0].columns.some((c) => c.lookup && c.lookup.from_field === 'deviceName' && c.lookup.to_name === '设备'), '点检记录管道里，所属设备编号标明「deviceName 按叫法对照换成设备编号」')

console.log('== AI 取数口径（2026-11-27 AI 问答测试发现的问题）')
r = (await call('POST', '/api/actions/changeEquipmentStatus/apply', { targets: ['10004322'], params: { new_status: '检修中', reason: '测试' } })).results[0]
assert(r.ok && r.after.status === '30', '动作参数传中文含义「检修中」，自动换成代码 30')
await expectErr('传了不在可选值里的状态', 'POST', '/api/actions/changeEquipmentStatus/apply', { targets: ['10004322'], params: { new_status: '20x', reason: '测试' } })
const agg = await call('POST', '/api/object-sets/aggregate', { definition: { type: 'Defect', filter: [{ prop: 'defect_status', op: 'eq', value: 'OSNO' }] }, group_by: ['equipment.unit.name'], metrics: [{ func: 'count' }] })
assert(agg.rows.length > 1 && agg.rows.every((x) => x.group && x.group !== '（无关联）'), `未处理缺陷按「设备 → 所在单元」两跳分组：${agg.rows.map((x) => x.group + ' ' + x.count).join('、')}`)
const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
const recent = await call('POST', '/api/object-sets/aggregate', { definition: { type: 'Inspection', filter: [{ prop: 'check_time', op: 'gte', value: since }, { prop: 'check_result', op: 'eq', value: '异常' }] }, metrics: [{ func: 'count' }] })
const allAbn = await call('POST', '/api/object-sets/aggregate', { definition: { type: 'Inspection', filter: [{ prop: 'check_result', op: 'eq', value: '异常' }] }, metrics: [{ func: 'count' }] })
assert(recent.rows[0].count > 0 && recent.rows[0].count < allAbn.rows[0].count, `点检时间可以按日期范围筛：近 30 天异常 ${recent.rows[0].count} 条（全部 ${allAbn.rows[0].count} 条）`)
const sr = await call('GET', `/api/search?q=${encodeURIComponent('K201风机')}`)
assert(sr.mode !== 'DIRECT' && sr.pending?.length && sr.hint.includes('还没确认'), `搜还没确认的写法：不算直接命中，提示「${sr.hint.slice(0, 40)}…」`)

console.log('== 卸载场景包，回写过的源数据回到出厂')
await call('POST', `/api/scenarios/${EQ}/uninstall`)
await call('POST', `/api/scenarios/${EQ}/import`)
await call('POST', '/api/sync-tasks/run-all')
assert((await status('10004301')) === '10' && !(await eamRow('work_orders', woId, 'AUFNR')), '重新装入后，设备状态和工单表都是出厂数据')

await call('POST', '/api/demo/reset')
console.log('\n对齐官方本体定义通过')
