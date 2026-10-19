/** T1 动作闭环：新建对象副作用、参数来自函数、审计、规则、AI 工具面 */
import { call, expectErr, assert, setup } from './lib.mjs'
console.log('== actions (T1)')
await setup()
const acts = await call('GET', '/api/action-types')
assert(acts.some((a) => a.api_name === 'createWorkOrderFromDefect' && a.params_from?.function === 'defectWorkOrderAdvice'), '按缺陷生成工单动作已装入并声明 params_from')
assert(acts.find((a) => a.api_name === 'changeEquipmentStatus').params[0].options?.length === 3, '变更设备状态参数带 options')
const before = (await call('GET', '/api/objects/Equipment/10005120')).properties.find((p) => p.api_name === 'wo_count').value
const r1 = await call('POST', '/api/actions/createWorkOrderFromDefect/apply', { targets: ['200034093'], params: { responsible: '赵海峰' }, performed_by: 'TEST' })
const res = r1.results[0]
assert(res.ok === true, `开单成功 ${res.created?.ontology_id}`)
assert(res.params_from_function?.picked?.order_type === 'PM02' && String(res.params_from_function.picked.fault_desc).includes('200034093'), '工单类型与描述由函数草稿补齐')
assert(/^WO-\d{8}-001$/.test(res.created.ontology_id), '平台自铸主键 WO-日期-001')
const wo = await call('GET', `/api/objects/WorkOrder/${res.created.ontology_id}`)
const props = Object.fromEntries(wo.properties.map((p) => [p.api_name, p.value]))
assert(props.eq_no === '10005120' && props.order_status === '已下达' && props.responsible === '赵海峰' && /^\d{4}-\d{2}-\d{2}$/.test(props.start_date), '新工单字段：设备号 / 已下达 / 负责人 / 今天')
assert(wo.links.find((l) => l.api_name === 'equipment').targets[0].ontology_id === '10005120', '新工单沿关系挂到油浆泵A')
const after = (await call('GET', '/api/objects/Equipment/10005120')).properties.find((p) => p.api_name === 'wo_count').value
assert(after === before + 1, `设备累计工单数 ${before} → ${after}`)
const edits = await call('GET', '/api/objects/Defect/200034093/edits')
assert(edits[0].created?.ontology_id === res.created.ontology_id && edits[0].performed_by === 'TEST', '缺陷上留了审计，记录新建对象')
assert((await call('GET', '/api/ontology-edits?action=createWorkOrderFromDefect')).length === 1, '按动作查审计')
const r2 = await call('POST', '/api/actions/createWorkOrderFromDefect/apply', { targets: ['200034093'], params: { order_type: 'PM03', fault_desc: '手工描述' } })
assert(r2.results[0].created.ontology_id.endsWith('-002') && r2.results[0].params.order_type === 'PM03', '第二张序号递增，显式参数优先于函数')
const defects = await call('GET', '/api/objects/Defect')
const closed = defects.rows.find((d) => d.props.defect_status === '已关闭')
const r3 = await call('POST', '/api/actions/createWorkOrderFromDefect/apply', { targets: [closed.ontology_id], params: {} })
assert(r3.results[0].ok === false && r3.results[0].error.includes('已关闭'), '已关闭缺陷被前置规则拦下')
// 找一条函数今天判定为「继续观察」的缺陷（随日期漂移，找不到就跳过这条断言）
let observe = null
for (const d of defects.rows.filter((x) => x.props.defect_status === '未处理')) {
  const adv = await call('POST', '/api/functions/defectWorkOrderAdvice/execute', { input: { defect_id: d.ontology_id } })
  if (adv.output.result.advice === '继续观察') {
    observe = d
    break
  }
}
if (observe) {
  const r4 = await call('POST', '/api/actions/createWorkOrderFromDefect/apply', { targets: [observe.ontology_id], params: {} })
  assert(r4.results[0].ok === false && r4.results[0].error.includes('缺少必填'), '函数建议「继续观察」时无草稿，必填缺失明确报错')
} else {
  console.log('  - 今天没有「继续观察」的缺陷，跳过该断言')
}
const r5 = await call('POST', '/api/actions/changeEquipmentStatus/apply', { targets: ['10005120'], params: { new_status: '30', reason: '检修' } })
assert(r5.results[0].ok && r5.results[0].after.status === '30', '旧动作 SET_PROPERTY 仍可用')
const st = await call('GET', '/api/playground/status')
assert(st.sample_questions.length === 4, 'AI 问答示例问题来自场景包')
await expectErr('无目标', 'POST', '/api/actions/createWorkOrderFromDefect/apply', { targets: [], params: {} })
await call('POST', '/api/scenarios/equipment-ops/uninstall')
assert((await call('GET', '/api/ontology-edits')).length === 0 && (await call('GET', '/api/action-types')).length === 0, '卸载后审计与动作清零')
