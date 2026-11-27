/**
 * T4 自动化规则（2026-10-21）：规则随场景包声明，每轮同步后判断「这一轮新发生的变化」，跑函数、生成待办；
 * 待办「采纳建议」= 按预填参数执行建议动作，成功即完成。
 * 验收：改一条 DCS 测点值使其超限 → 下一轮同步后出现一条带健康分的待办 → 采纳后生成工单。
 */
import { call, expectErr, assert } from './lib.mjs'
import { shiftDaysOf, shiftValue } from '../../src/local/shared/dateShift.js'

const { dispatch } = await import('./.out/bundle.mjs')
const at = async (scenario, method, url, data) => {
  const r = await dispatch({ method, url, data, headers: scenario ? { 'X-Onto-Scenario': scenario } : {} })
  if (r.code !== 0) throw new Error(`${method} ${url} [${scenario}] → ${r.code} ${r.message}`)
  return r.data
}
const EQ = 'equipment-ops'
const runRules = (api_name) => call('POST', '/api/automations/run', api_name ? { api_name } : {})
const openTodos = () => call('GET', '/api/todos')
const collection = async (sys, name) => {
  const pkg = await call('GET', `/api/scenarios/${EQ}`)
  return pkg.source_systems.find((s) => s.code === sys).collections.find((c) => c.name === name).records
}

console.log('== automation (T4)')
await call('POST', '/api/demo/reset')
await call('POST', `/api/scenarios/${EQ}/import`)
await call('POST', '/api/sync-tasks/run-all')

const rules = await call('GET', '/api/automations')
assert(rules.length === 2 && rules.every((r) => r.enabled), '装入后有 2 条启用的规则')
const vib = rules.find((r) => r.api_name === 'vibrationHighAlarm')
assert(vib.trigger.type_text === '满足条件' && vib.subject.api_name === 'Equipment' && vib.conditions.find((c) => c.prop === 'pv').ref_display === '高报值', '规则视图带中文：触发方式 / 处理对象 / 条件字段名')

console.log('== 首轮：已在条件里的超限测点、已有的未处理紧急缺陷各过一遍')
const logsBefore = (await call('GET', '/api/virtual-fetch-logs')).length
const r1 = await runRules()
assert(r1.errors === 0, '首轮没有报错')
const vibTags = (await call('GET', '/api/objects/Tag')).rows.filter((t) => t.props.param_type === '振动').length
const logged = (await call('GET', '/api/virtual-fetch-logs')).length - logsBefore
assert(logged < vibTags, `规则逐个判断 ${vibTags} 个振动测点不记日志（新增 ${logged} 条来自触发后跑的函数）`)
let todos = await openTodos()
const vibTodos = todos.filter((t) => t.rule === 'vibrationHighAlarm')
assert(vibTodos.length === 1 && vibTodos[0].subject.ontology_id === '10004301' && vibTodos[0].title.includes('振动超高报'), `P-301A 振动 8.6 超高报 7.1 → 设备待办「${vibTodos[0]?.title}」`)
const t0 = vibTodos[0]
assert(t0.trigger.object_type === 'Tag' && t0.trigger.ontology_id === '11P301A_VI01', '待办记下触发的测点')
assert(t0.evidence[0].function === 'equipmentHealthScore' && t0.detail.includes('健康分'), '待办带健康分依据：' + t0.detail)
assert(t0.priority === 'HIGH' && t0.assignee === '设备专工', '优先级与负责人来自规则声明')
assert(t0.suggestion.action === 'createWorkOrderForEquipment' && t0.suggestion.params.order_type === 'PM02' && t0.suggestion.params.fault_desc.includes('8.6'), '建议动作带预填参数：' + t0.suggestion.params.fault_desc)
assert(t0.suggestion.action_def?.params?.length === 3, '建议动作附动作声明，页面据此出表单')
const defTodos = todos.filter((t) => t.rule === 'urgentDefectReview')
assert(defTodos.length === 2 && defTodos.every((t) => t.subject.object_type === 'Defect'), '2 条已有的未处理紧急缺陷各生成一条待办')
for (const t of defTodos) {
  const adv = t.evidence[0].summary
  if (t.title.startsWith('紧急缺陷待开单')) assert(t.suggestion?.action === 'createWorkOrderFromDefect' && t.suggestion.params.fault_desc, `开单类待办带工单草稿：${adv}`)
  else assert(t.suggestion == null && t.priority === 'MEDIUM', `非开单类只请人确认：${adv}`)
}

console.log('== 再跑一轮：没有新变化就不再触发')
const r2 = await runRules()
assert(r2.fired === 0 && (await openTodos()).length === 3, '不重复触发、不重复生成待办')

console.log('== 验收：改一条 DCS 测点值使其超限 → 下一轮同步后出现带健康分的待办')
const values = await collection('dcs', 'tag_values')
const tags = await collection('dcs', 'tags')
const limitOf = Object.fromEntries(tags.map((t) => [t.TagName, t.HiLimit]))
const target = values.find((v) => v.ParamType === 'VIB' && limitOf[v.TagName] != null && v.PV <= limitOf[v.TagName] && v.EquipTag !== 'P-301A')
assert(!!target, `选一个未超限的振动测点 ${target.TagName}（${target.EquipTag}，${target.PV} / 高报 ${limitOf[target.TagName]}）`)
const raised = values.map((v) => (v.TagName === target.TagName ? { ...v, PV: limitOf[v.TagName] + 2.4, TimeStamp: v.TimeStamp + 60000 } : v))
await call('PUT', `/api/scenarios/${EQ}/collections/dcs/tag_values`, { records: raised })
await call('POST', '/api/sync-tasks/run-all')
const r3 = await runRules()
assert(r3.fired === 1 && r3.todos_created === 1, '只触发这一条')
todos = await openTodos()
const t1 = todos.find((t) => t.trigger?.ontology_id === target.TagName)
assert(!!t1 && t1.evidence[0].headline.some((h) => h.label === '健康分'), `新待办「${t1.title}」带健康分`)
assert(todos[0].priority === 'HIGH', '待办按优先级排')

console.log('== 采纳建议：按预填参数执行动作 → 生成工单，待办完成')
const eqId = t1.subject.ontology_id
const woBefore = (await call('GET', `/api/objects/Equipment/${eqId}`)).properties.find((p) => p.api_name === 'wo_count').value
const ad = await call('POST', `/api/todos/${t1.id}/adopt`, { params: { ...t1.suggestion.params, responsible: '赵海峰' }, performed_by: 'TEST' })
assert(ad.result.ok && ad.result.created.object_type === 'WorkOrder', `生成工单 ${ad.result.created.ontology_id}`)
assert(ad.todo.status === 'DONE' && ad.todo.resolution.kind === 'ADOPTED' && ad.todo.resolution.created.ontology_id === ad.result.created.ontology_id, '待办完成并记下生成的工单')
const wo = await call('GET', `/api/objects/WorkOrder/${ad.result.created.ontology_id}`)
const woProps = Object.fromEntries(wo.properties.map((p) => [p.api_name, p.value]))
assert(woProps.eq_no === eqId && woProps.responsible === '赵海峰' && String(woProps.fault_desc).includes('超高报'), '工单设备号取设备主键、描述来自待办预填')
const woAfter = (await call('GET', `/api/objects/Equipment/${eqId}`)).properties.find((p) => p.api_name === 'wo_count').value
assert(woAfter === woBefore + 1, `设备累计工单数 ${woBefore} → ${woAfter}`)
await expectErr('已处理的待办不能再采纳', 'POST', `/api/todos/${t1.id}/adopt`, {})
assert((await call('GET', '/api/todos?status=DONE')).length === 1, '已完成列表里有它')

console.log('== 采纳失败不改待办状态')
// 报废不是「变更设备状态」的可选值：在源系统（EAM）里把 P-301A 改成报废，同步进来
const eqs = await collection('eam', 'equipments')
const setStat = async (stat) => {
  const now = new Date()
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}235959`
  await call('PUT', `/api/scenarios/${EQ}/collections/eam/equipments`, { records: eqs.map((r) => (r.EQUNR === '10004301' ? { ...r, STAT: stat, AEDAT: stamp } : r)) })
  await call('POST', '/api/sync-tasks/run-all')
}
await setStat('90')
assert((await call('GET', '/api/objects/Equipment/10004301')).properties.find((p) => p.api_name === 'status').raw_value === '90', '先在 EAM 把 P-301A 设成报废并同步')
const fail = await call('POST', `/api/todos/${t0.id}/adopt`, { params: t0.suggestion.params })
assert(fail.result.ok === false && fail.result.error.includes('报废') && fail.todo.status === 'OPEN', '动作规则拦下，待办仍未处理')
await setStat('10')

console.log('== 忽略 / 已线下处理')
const ig = await call('POST', `/api/todos/${t0.id}/close`, { status: 'DISMISSED', note: '已现场复核，传感器松动' })
assert(ig.status === 'DISMISSED' && ig.resolution.note === '已现场复核，传感器松动', '忽略并留下说明')
await expectErr('状态只能是完成或忽略', 'POST', `/api/todos/${defTodos[0].id}/close`, { status: 'OPEN' })

console.log('== 新增紧急缺陷 → 跑开单建议 → 生成待办')
const notes = await collection('eam', 'notifications')
const sample = notes.find((n) => n.EQUNR === eqId) || notes[0]
// 演示数据按数据截止日挪到今天附近，新缺陷的日期也同样挪（截止日后第 31 天）
const SHIFT = shiftDaysOf({ data_as_of: '2026-09-20' })
const newDefect = { ...sample, QMNUM: '209999001', PRIOK: '1', QMST: 'OSNO', QMTXT: '机封泄漏量突然增大', ERDAT: shiftValue('20261021', SHIFT), AEDAT: shiftValue('20261021080000', SHIFT) }
await call('PUT', `/api/scenarios/${EQ}/collections/eam/notifications`, { records: [...notes, newDefect] })
await call('POST', '/api/sync-tasks/run-all')
const r4 = await runRules()
const dt = (await openTodos()).find((t) => t.subject.ontology_id === '209999001')
assert(r4.fired === 1 && !!dt && dt.title.includes('机封泄漏量突然增大') && dt.evidence[0].function === 'defectWorkOrderAdvice', `新缺陷生成待办「${dt?.title}」`)

console.log('== 停用的规则不在同步后跑，但可以手动试跑')
await call('PUT', '/api/automations/vibrationHighAlarm/enabled', { enabled: false })
const r5 = await runRules()
assert(r5.rules === 1, '停用后全量运行只跑 1 条')
const r6 = await runRules('vibrationHighAlarm')
assert(r6.rules === 1 && r6.results[0].rule === 'vibrationHighAlarm', '指定规则可试跑')
await call('PUT', '/api/automations/vibrationHighAlarm/enabled', { enabled: true })
const runs = await call('GET', '/api/automation-runs?rule=vibrationHighAlarm')
assert(runs.length >= 2 && runs.some((r) => r.fired_for.some((f) => f.ontology_id === target.TagName)), '运行记录里有触发明细')

console.log('== 场景范围')
await call('POST', '/api/scenarios/customer-chasing/import')
assert((await at('customer-chasing', 'GET', '/api/todos?status=ALL')).length === 0 && (await at('customer-chasing', 'GET', '/api/automations')).length === 0, '别的场景包里看不到这些规则和待办')
const sum = await at(EQ, 'GET', '/api/todos/summary')
assert(sum.open === (await openTodos()).length && sum.high >= 1, `本场景待办数 ${sum.open}（高优先级 ${sum.high}）`)

console.log('== 声明校验：引用不存在的字段时整包装入失败')
await expectErr('规则引用不存在的字段', 'POST', '/api/scenarios/import-json', {
  code: 'auto-bad',
  name: '坏规则',
  source_systems: [{ code: 'zz', name: 'ZZ', collections: [{ name: 'rows', key_field: 'id', records: [{ id: '1', v: 1 }] }] }],
  object_types: [{ api_name: 'ZzRow', display_name: '行', pk_strategy: 'BORROW', pk_source_system: 'zz', pk_source_field: 'id', properties: [{ api_name: 'v', display_name: '值', data_type: 'INT', mode: 'MATERIALIZED', source_system: 'zz', source_field: 'v' }] }],
  automations: [{ api_name: 'bad', display_name: '坏', trigger: { type: 'OBJECT_ADDED', object_type: 'ZzRow' }, conditions: [{ prop: 'nope', op: 'eq', value: 1 }], effects: [{ type: 'CREATE_TODO', title: 'x' }] }],
})
assert(!(await call('GET', '/api/object-types')).some((t) => t.api_name === 'ZzRow'), '失败整体回滚')

console.log('== 清空场景包：规则与待办一并清掉')
await call('POST', `/api/scenarios/${EQ}/uninstall`)
assert((await call('GET', '/api/automations')).length === 0 && (await call('GET', '/api/todos?status=ALL')).length === 0, '规则与待办清零')
await call('POST', '/api/demo/reset')
await call('POST', `/api/scenarios/${EQ}/reset-data`)
console.log('\n自动化规则通过')
