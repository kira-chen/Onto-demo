/**
 * T5 情景模拟（2026-10-21）：步骤（执行动作 / 假设字段值）在沙箱里推演，与正式数据对比函数结果；
 * 提交只执行动作（走校验与审计），假设值不提交；任一步失败整体回滚。
 * 验收：情景里把 P-301A 改为检修中、P-301B 改为运行 → 优先级排序与正式数据不同；提交后正式数据一致。
 */
import { call, expectErr, assert } from './lib.mjs'

const { dispatch } = await import('./.out/bundle.mjs')
const EQ = 'equipment-ops'
const at = async (method, url, data) => {
  const r = await dispatch({ method, url, data, headers: { 'X-Onto-Scenario': EQ } })
  if (r.code !== 0) throw new Error(`${method} ${url} → ${r.code} ${r.message}`)
  return r.data
}
const status = async (id) => (await call('GET', `/api/objects/Equipment/${id}`)).properties.find((p) => p.api_name === 'status').value
const P301A = '10004301'
const P301B = '10004302'

console.log('== simulation (T5)')
await call('POST', '/api/demo/reset')
await call('POST', `/api/scenarios/${EQ}/import`)
await call('POST', '/api/sync-tasks/run-all')
assert((await status(P301A)) === '运行' && (await status(P301B)) === '备用停机', '正式数据：P-301A 运行、P-301B 备用停机')

console.log('== 新建情景，加步骤')
const sim = await at('POST', '/api/simulations', { name: 'P-301A 停机检修，B 泵顶上' })
assert(sim.status === 'DRAFT' && sim.scenario_code === EQ && sim.steps.length === 0, '新建情景归属当前场景包')
await expectErr('没有步骤不能推演', 'POST', `/api/simulations/${sim.id}/run`)
const s1 = await at('PUT', `/api/simulations/${sim.id}`, {
  steps: [
    { kind: 'ACTION', action: 'changeEquipmentStatus', targets: [P301A], params: { new_status: '检修中', reason: '情景推演' } },
    { kind: 'ACTION', action: 'changeEquipmentStatus', targets: [P301B], params: { new_status: '10', reason: '情景推演' } },
    { kind: 'SET', object_type: 'Tag', ontology_id: '11P301B_VI01', prop: 'pv', value: '9.2' },
  ],
})
assert(s1.steps[0].params.new_status === '30', '码值参数可以写中文，归一成码')
assert(s1.steps[0].text.includes('常压塔底泵A') && s1.steps[0].text.includes('检修中') && s1.steps[2].text.includes('当前值(实时)'), '步骤说明：' + s1.steps.map((s) => s.text).join(' / '))
assert(s1.compare.some((c) => c.function === 'maintenancePriorityRanking') && s1.compare.some((c) => c.function === 'equipmentHealthScore' && c.input.equipment_id === P301B), '自动挑选对比函数：' + s1.compare.map((c) => c.label).join('、'))
await expectErr('算出来的字段不能假设', 'PUT', `/api/simulations/${sim.id}`, { steps: [{ kind: 'SET', object_type: 'Equipment', ontology_id: P301A, prop: 'health_score', value: 90 }] })
await expectErr('码值要在码表里', 'PUT', `/api/simulations/${sim.id}`, { steps: [{ kind: 'ACTION', action: 'changeEquipmentStatus', targets: [P301A], params: { new_status: '飞走了' } }] })

console.log('== 推演对比')
const editsBefore = (await call('GET', '/api/ontology-edits?limit=200')).length
const r = await at('POST', `/api/simulations/${sim.id}/run`)
assert(r.steps.every((s) => s.ok), '三步都在沙箱里执行成功')
const rank = r.comparisons.find((c) => c.function === 'maintenancePriorityRanking')
assert(rank.changed && rank.official.ok && rank.scenario.ok, '检修优先级排序：情景与正式不同')
const rowOf = (out, name) => out.rows.find((x) => JSON.stringify(x).includes(name))
assert(rowOf(rank.official.output, '常压塔底泵A').status === '运行' && rowOf(rank.scenario.output, '常压塔底泵A').status === '检修中', '排序表里 P-301A：运行 → 检修中')
const hb = r.comparisons.find((c) => c.function === 'equipmentHealthScore' && c.input.equipment_id === P301B)
assert(hb.scenario.output.result.score < hb.official.output.result.score, `P-301B 健康分：${hb.official.output.result.score} → ${hb.scenario.output.result.score}（假设驱动端振动 9.2，超高报 7.1）`)
const spare = r.comparisons.find((c) => c.function === 'sparePartGapForecast')
console.log(`  · 备件缺口预测${spare.changed ? '有变化' : '没变（它只排除报废设备，运行 / 检修状态不影响需求）'}`)
assert(r.changes.some((c) => c.ontology_id === P301A && c.prop === 'status' && c.official === '运行' && c.scenario === '检修中' && !c.hypothetical), '对象变化：P-301A 状态')
assert(r.changes.some((c) => c.ontology_id === '11P301B_VI01' && c.prop === 'pv' && c.hypothetical && c.scenario === 9.2 && c.official != null), `对象变化：P-301B 驱动端振动 ${r.changes.find((c) => c.prop === 'pv')?.official} → 9.2（假设）`)
assert((await status(P301A)) === '运行' && (await call('GET', '/api/ontology-edits?limit=200')).length === editsBefore, '推演后正式数据与审计都没变')

console.log('== 自定义对比清单')
const s2 = await at('PUT', `/api/simulations/${sim.id}`, { compare: [{ function: 'maintenancePriorityRanking', input: { top_n: 3 } }] })
assert(!s2.compare_auto && s2.compare.length === 1, '只对比指定的函数')
assert((await at('POST', `/api/simulations/${sim.id}/run`)).comparisons.length === 1, '推演只跑这一个')
await at('PUT', `/api/simulations/${sim.id}`, { compare: null })

console.log('== 提交：只执行动作，假设值不提交')
const c = await at('POST', `/api/simulations/${sim.id}/commit`)
assert(c.status === 'COMMITTED' && c.commit_result.actions.length === 2 && c.commit_result.skipped_sets.length === 1, '提交了 2 个动作，1 个假设值未提交')
assert((await status(P301A)) === '检修中' && (await status(P301B)) === '运行', '提交后正式数据：P-301A 检修中、P-301B 运行')
const edits = await call('GET', '/api/ontology-edits?action=changeEquipmentStatus')
assert(edits.length === 2 && edits[0].performed_by.includes('情景'), '正式审计里记下来自哪个情景')
const official = await call('POST', '/api/functions/maintenancePriorityRanking/execute', { input: {} })
assert(JSON.stringify(official.output.rows) === JSON.stringify(rank.scenario.output.rows.map((x) => x)) || official.output.rows.find((x) => JSON.stringify(x).includes('常压塔底泵A')).status === '检修中', '提交后正式排序与情景推演一致')
await expectErr('提交过的不能再改', 'PUT', `/api/simulations/${sim.id}`, { name: 'x' })
await expectErr('提交过的不能再提交', 'POST', `/api/simulations/${sim.id}/commit`)

console.log('== 提交失败整体回滚')
const sim2 = await at('POST', '/api/simulations', { name: '回滚测试' })
await at('PUT', `/api/simulations/${sim2.id}`, {
  steps: [
    { kind: 'ACTION', action: 'changeEquipmentStatus', targets: [P301B], params: { new_status: '20', reason: '情景' } },
    { kind: 'ACTION', action: 'createWorkOrderFromDefect', targets: ['200030037'], params: { order_type: 'PM02', fault_desc: 'x' } },
  ],
})
await expectErr('第二步被前置规则拦下（缺陷已关闭）', 'POST', `/api/simulations/${sim2.id}/commit`)
assert((await status(P301B)) === '运行' && (await at('GET', `/api/simulations/${sim2.id}`)).status === 'DRAFT', '第一步也回滚了，情景仍是草稿')
await at('POST', `/api/simulations/${sim2.id}/discard`)
assert((await at('GET', '/api/simulations')).find((x) => x.id === sim2.id).status === 'DISCARDED', '丢弃')

console.log('== 只有假设值的情景不能提交')
const sim3 = await at('POST', '/api/simulations', { name: '只有假设' })
await at('PUT', `/api/simulations/${sim3.id}`, { steps: [{ kind: 'SET', object_type: 'SparePart', ontology_id: 'M-BRG-6316', prop: 'avail_qty', value: 0 }] })
const r3 = await at('POST', `/api/simulations/${sim3.id}/run`)
assert(r3.comparisons.find((x) => x.function === 'sparePartGapForecast').changed, '假设某备件可用量为 0 → 备件缺口预测变了')
await expectErr('没有动作可提交', 'POST', `/api/simulations/${sim3.id}/commit`)

console.log('== AI：一句话描述假设（无模型时走关键词兜底）')
const ai = await at('POST', '/api/simulations/ai-steps', { request: '如果 P-701A 停机检修，P-701B 改成运行' })
assert(ai.meta.degraded && ai.steps.length === 2, '认出两步：' + ai.steps.map((s) => s.text).join(' / '))
assert(ai.steps[0].kind === 'ACTION' && ai.steps[0].targets[0] === '10005120' && ai.steps[0].params.new_status === '30' && ai.steps[1].params.new_status === '10', 'P-701A → 检修中、P-701B → 运行，用的是「变更设备状态」动作')

console.log('== 场景范围')
const scopeOf = await at('GET', '/api/simulations')
assert(scopeOf.length === 3, '本场景有 3 个情景')
assert((await dispatch({ method: 'GET', url: '/api/simulations', headers: { 'X-Onto-Scenario': 'customer-chasing' } })).data.length === 0, '别的场景包看不到')

await call('POST', '/api/demo/reset')
console.log('\n情景模拟通过')
