/**
 * 场景函数 · AI 新建（2026-10-21 试点）：一句话 → 函数 / 动作 / 规则草稿 → 沙箱试跑（不留痕）→ 确认后一起登记。
 * 自测环境没有大模型：plan 走规则引擎兜底；「模型输出」用手写的草稿模拟，验证试跑、校验、启用与删除。
 */
import { call, expectErr, assert } from './lib.mjs'

const { dispatch } = await import('./.out/bundle.mjs')
const EQ = 'equipment-ops'
const at = async (method, url, data) => {
  const r = await dispatch({ method, url, data, headers: { 'X-Onto-Scenario': EQ } })
  if (r.code !== 0) throw new Error(`${method} ${url} → ${r.code} ${r.message}`)
  return r.data
}
const atErr = async (label, method, url, data) => {
  const r = await dispatch({ method, url, data, headers: { 'X-Onto-Scenario': EQ } })
  if (r.code === 0) throw new Error(`${label}: 应当报错但成功了`)
  console.log(`  ✓ 预期报错 ${label} → ${r.message}`)
  return r
}

console.log('== ai-builder（场景函数 AI 新建试点）')
await call('POST', '/api/demo/reset')
await call('POST', `/api/scenarios/${EQ}/import`)
await call('POST', '/api/sync-tasks/run-all')

const st = await at('GET', '/api/ai-builder/status')
assert(st.examples.length === 4 && st.kinds.FUNCTION.text === '计算判断', '示例需求来自场景包，类别用大白话')
await atErr('空描述', 'POST', '/api/ai-builder/plan', { request: '  ' })

console.log('== 没有模型：规则引擎按关键词判断类别、生成骨架，并试跑')
const p1 = await at('POST', '/api/ai-builder/plan', { request: '判断一张维修工单是否超期' })
assert(p1.meta.degraded && p1.items.length === 1 && p1.items[0].kind === 'FUNCTION' && p1.items[0].decl.object_type === 'WorkOrder', '「判断」→ 计算判断，对象认出是维修工单')
assert(p1.items[0].check.ok && p1.items[0].check.trial.summary, '骨架试跑通过：' + p1.items[0].check.trial.summary)
assert(p1.notes[0].includes('骨架'), '提示使用者骨架需要补全')
const p2 = await at('POST', '/api/ai-builder/plan', { request: '把一条缺陷直接标记为已关闭，要写明关闭原因' })
const a2 = p2.items[0]
assert(a2.kind === 'ACTION' && a2.decl.effect.assignments[0].prop === 'defect_status' && a2.decl.params.some((x) => x.name === 'reason'), '「标记为已关闭」→ 数据操作，认出改的是处理状态，并带上原因参数')
assert(a2.check.ok && a2.check.trial.after?.defect_status != null, '动作试执行给出改前改后')
const p3 = await at('POST', '/api/ai-builder/plan', { request: '备件可用量低于 5 时提醒仓库补货' })
assert(p3.items[0].kind === 'AUTOMATION' && p3.items[0].decl.conditions[0]?.op === 'lt' && p3.items[0].check.trial.matched >= 0, `「低于……时提醒」→ 自动提醒，当前命中 ${p3.items[0].check.trial.matched} 个`)

console.log('== 沙箱试跑不留痕')
const fnCount = (await call('GET', '/api/functions')).length
const editCount = (await call('GET', '/api/ontology-edits?limit=200')).length
const woCount = (await call('GET', '/api/objects/WorkOrder')).rows.length

// 模拟模型输出：判断工单超期（函数）+ 关闭缺陷（动作）+ 工单超期提醒（规则，跑新函数、建议新动作不合适——处理对象是工单，所以只提醒）
const overdueFn = {
  kind: 'FUNCTION',
  summary: '判断工单是否超期',
  why: '只算结论',
  decl: {
    api_name: 'workOrderOverdue',
    display_name: '工单是否超期',
    object_type: 'WorkOrder',
    inputs: [
      { name: 'work_order_id', label: '工单', type: 'OBJECT_ID', object_type: 'WorkOrder', required: true },
      { name: 'limit_days', label: '超期天数', type: 'INT', required: false, default: 7 },
    ],
    output: { description: '是否超期' },
    source: `const wo = ctx.object('WorkOrder', input.work_order_id)
if (!wo) ctx.fail('工单不存在')
const p = wo.props || {}
const days = p.start_date ? ctx.daysBetween(p.start_date, ctx.today) : null
const overdue = String(p.order_status) !== 'TECO' && days != null && days > input.limit_days
return {
  summary: ctx.display('WorkOrder', wo) + (overdue ? ' 已超期 ' + days + ' 天' : ' 未超期'),
  result: { overdue, days },
  headline: [{ label: '是否超期', value: overdue ? '超期' : '正常', tone: overdue ? 'bad' : 'good' }],
}`,
  },
}
const closeAction = {
  kind: 'ACTION',
  summary: '关闭缺陷',
  why: '要改数据',
  decl: {
    api_name: 'closeDefect',
    display_name: '关闭缺陷',
    object_type: 'Defect',
    params: [
      { name: 'reason', label: '关闭原因', data_type: 'STRING', required: true },
      { name: 'status', label: '状态', data_type: 'STRING', required: true, options: [{ value: 'NOCO', label: '已关闭' }] },
    ],
    rules: [{ left: 'prop:defect_status', op: 'eq', right: 'OSNO', message: '缺陷已经关闭了' }],
    effect: { type: 'SET_PROPERTY', assignments: [{ prop: 'defect_status', from_param: 'status' }], writeback: true },
  },
}
const overdueRule = {
  kind: 'AUTOMATION',
  summary: '工单超期提醒',
  why: '数据变化时自动做',
  decl: {
    api_name: 'workOrderOverdueAlert',
    display_name: '工单超期提醒',
    trigger: { type: 'CONDITION_MET', object_type: 'WorkOrder' },
    conditions: [{ prop: 'order_status', op: 'in', value: ['REL', 'WIP'] }],
    effects: [
      { type: 'RUN_FUNCTION', function: 'workOrderOverdue', input: { work_order_id: '{trigger.$id}' }, as: 'od' },
      { type: 'CREATE_TODO', when: [{ path: 'fn.od.result.overdue', op: 'eq', value: true }], title: '{trigger.$display} 超期', detail: '{fn.od.summary}', priority: 'MEDIUM' },
    ],
  },
}
const good = [overdueRule, closeAction, overdueFn]
const tr = await at('POST', '/api/ai-builder/trial', { items: good })
assert(tr.map((x) => x.kind).join() === 'FUNCTION,ACTION,AUTOMATION', '按「函数 → 动作 → 规则」排序，规则能引用同批新建的函数')
assert(tr.every((x) => x.check.ok), '三项都通过校验与试跑')
assert(tr[0].check.trial.headline[0].label === '是否超期', '函数试跑结果：' + tr[0].check.trial.summary)
assert(tr[1].check.trial.ok === true || tr[1].check.trial.error === '缺陷已经关闭了', '动作在真实对象上试执行：' + (tr[1].check.trial.ok ? '通过' : tr[1].check.trial.error))
assert(tr[2].check.trial.matched > 0, `规则当前会命中 ${tr[2].check.trial.matched} 张在途工单`)
assert((await call('GET', '/api/functions')).length === fnCount, '试跑后函数没有多出来')
assert((await call('GET', '/api/ontology-edits?limit=200')).length === editCount && (await call('GET', '/api/objects/WorkOrder')).rows.length === woCount, '试执行的动作没有留下审计和数据')

console.log('== 试跑能发现错误')
const bad = await at('POST', '/api/ai-builder/trial', {
  items: [
    { kind: 'FUNCTION', decl: { ...overdueFn.decl, api_name: 'brokenFn', source: 'return {' } },
    { kind: 'ACTION', decl: { ...closeAction.decl, api_name: 'badAction', effect: { type: 'SET_PROPERTY', assignments: [{ prop: 'no_such', from_param: 'status' }] } } },
    { kind: 'AUTOMATION', decl: { ...overdueRule.decl, api_name: 'badRule', effects: [{ type: 'RUN_FUNCTION', function: 'notExists', input: {}, as: 'x' }] } },
    { kind: 'FUNCTION', decl: { ...overdueFn.decl, api_name: 'throwsFn', source: "ctx.fail('数据不够')" } },
  ],
})
const byApi = Object.fromEntries(bad.map((x) => [x.decl.api_name, x.check]))
assert(byApi.brokenFn.stage === '校验' && byApi.brokenFn.error.includes('编译'), '语法错误：' + byApi.brokenFn.error)
assert(byApi.badAction.error.includes('no_such'), '字段不存在：' + byApi.badAction.error)
assert(byApi.badRule.error.includes('notExists'), '引用不存在的函数：' + byApi.badRule.error)
assert(byApi.throwsFn.stage === '试跑' && byApi.throwsFn.error.includes('数据不够'), '能编译但试跑出错：' + byApi.throwsFn.error)

console.log('== 启用：一起登记，任一项失败整体回滚')
await atErr('含错误项时整体不登记', 'POST', '/api/ai-builder/apply', { items: [overdueFn, { ...closeAction, decl: { ...closeAction.decl, object_type: 'Nope' } }] })
assert(!(await call('GET', '/api/functions')).some((f) => f.api_name === 'workOrderOverdue'), '回滚后函数也没登记')
const created = await at('POST', '/api/ai-builder/apply', { items: good })
assert(created.length === 3 && created[2].display_name === '工单超期提醒', '三项都登记了')
const act = (await at('GET', '/api/action-types')).find((a) => a.api_name === 'closeDefect')
assert(act && act.builtin === false && (await at('GET', '/api/action-types')).find((a) => a.api_name === 'createWorkOrderFromDefect').builtin === true, '新动作标为自建，场景包自带的标为内置')
const rule = (await at('GET', '/api/automations')).find((r) => r.api_name === 'workOrderOverdueAlert')
assert(rule && rule.builtin === false && rule.scenario_code === EQ, '新规则归属当前场景包')
const run = await call('POST', '/api/automations/run', { api_name: 'workOrderOverdueAlert' })
assert(run.errors === 0, `新规则能跑：触发 ${run.fired} 次、新待办 ${run.todos_created} 条`)

console.log('== 删除自建的：有引用时先挡住')
await expectErr('场景包自带的动作不能删', 'DELETE', '/api/action-types/createWorkOrderFromDefect')
await expectErr('场景包自带的规则不能删', 'DELETE', '/api/automations/vibrationHighAlarm')
await expectErr('函数被规则引用时不能删', 'DELETE', '/api/functions/workOrderOverdue')
await call('DELETE', '/api/automations/workOrderOverdueAlert')
await call('DELETE', '/api/functions/workOrderOverdue')
await call('DELETE', '/api/action-types/closeDefect')
assert(!(await call('GET', '/api/action-types')).some((a) => a.api_name === 'closeDefect'), '删除后动作列表里没有了')

await call('POST', '/api/demo/reset')
console.log('\n场景函数 AI 新建通过')
