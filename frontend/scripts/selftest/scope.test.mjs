/**
 * 当前场景包范围（2026-10-20）：请求头 X-Onto-Scenario 只做过滤显示，不做数据隔离。
 * 两个场景包同时装入，逐个接口验证：带头只看到本场景的内容，不带头看到全部。
 */
import { call, assert } from './lib.mjs'

const { dispatch } = await import('./.out/bundle.mjs')
const at = async (scenario, method, url, data) => {
  const r = await dispatch({ method, url, data, headers: scenario ? { 'X-Onto-Scenario': scenario } : {} })
  if (r.code !== 0) throw new Error(`${method} ${url} [${scenario}] → ${r.code} ${r.message}`)
  return r.data
}
const EQ = 'equipment-ops'
const CC = 'customer-chasing'

console.log('== 范围：两个场景包同时装入')
await call('POST', '/api/demo/reset')
await call('POST', `/api/scenarios/${EQ}/import`)
await call('POST', `/api/scenarios/${CC}/import`)
await call('POST', '/api/sync-tasks/run-all')
await call('GET', '/api/objects/Equipment/10004301') // 触发一次实时取数日志
const eqPkg = await call('GET', `/api/scenarios/${EQ}`)
const ccPkg = await call('GET', `/api/scenarios/${CC}`)
const eqTypes = new Set(eqPkg.object_types.map((t) => t.api_name))
const ccTypes = new Set(ccPkg.object_types.map((t) => t.api_name))

const allTypes = await at(null, 'GET', '/api/object-types')
const eqT = await at(EQ, 'GET', '/api/object-types')
const ccT = await at(CC, 'GET', '/api/object-types')
assert(allTypes.length === eqTypes.size + ccTypes.size, `不带场景：全部 ${allTypes.length} 类业务对象`)
assert(eqT.length === eqTypes.size && eqT.every((t) => eqTypes.has(t.apiName)), `设备运维：只有本场景 ${eqT.length} 类`)
assert(ccT.length === ccTypes.size && ccT.every((t) => ccTypes.has(t.apiName)), `客户催货：只有本场景 ${ccT.length} 类`)
assert((await at('nope', 'GET', '/api/object-types')).length === 0, '不存在的场景包：什么都不显示，而不是全显示')

console.log('== 数据接入')
const eqSrc = new Set(eqPkg.source_systems.map((s) => s.code))
const ss = await at(EQ, 'GET', '/api/source-systems')
assert(ss.length === eqSrc.size && ss.every((s) => eqSrc.has(s.code)), `来源系统只有本场景的 ${ss.length} 个`)
const tasksAll = await at(null, 'GET', '/api/sync-tasks')
const tasksEq = await at(EQ, 'GET', '/api/sync-tasks')
const tasksCc = await at(CC, 'GET', '/api/sync-tasks')
assert(tasksEq.length + tasksCc.length === tasksAll.length && tasksEq.every((t) => eqTypes.has(t.object_type.api_name)), `同步任务按场景拆开：${tasksEq.length} + ${tasksCc.length}`)
const eqTaskIds = new Set(tasksEq.map((t) => t.id))
const runsEq = await at(EQ, 'GET', '/api/sync-runs')
assert(runsEq.length > 0 && runsEq.every((r) => eqTaskIds.has(r.taskId)), `同步记录只有本场景任务的（${runsEq.length} 条）`)
const dqEq = await at(EQ, 'GET', '/api/dq-alerts')
const dqCc = await at(CC, 'GET', '/api/dq-alerts')
const dqAll = await at(null, 'GET', '/api/dq-alerts')
assert(dqEq.length + dqCc.length === dqAll.length && dqEq.every((a) => eqTypes.has(a.object_type.api_name)), `数据问题按场景拆开：${dqEq.length} + ${dqCc.length}`)
assert((await at(EQ, 'GET', '/api/virtual-fetch-logs')).length > 0 && (await at(CC, 'GET', '/api/virtual-fetch-logs')).length === 0, '实时取数日志只在设备运维下出现')

console.log('== 身份合并')
const candEq = await at(EQ, 'GET', '/api/identity/candidates')
const candCc = await at(CC, 'GET', '/api/identity/candidates')
const candAll = await at(null, 'GET', '/api/identity/candidates')
assert(candEq.length + candCc.length === candAll.length && candEq.every((c) => eqTypes.has(c.object_type.api_name)), `待确认按场景拆开：${candEq.length} + ${candCc.length}`)
const statsCc = await at(CC, 'GET', '/api/identity/stats')
assert(statsCc.length === ccTypes.size && statsCc.every((s) => ccTypes.has(s.object_type)), '统计卡片只有本场景的对象')

console.log('== 对象查询 / 函数 / 动作 / 语义件')
assert((await at(EQ, 'GET', '/api/search?q=常底泵A')).mode === 'DIRECT', '设备运维里能搜到「常底泵A」')
assert((await at(CC, 'GET', '/api/search?q=常底泵A')).mode === 'MISS', '客户催货里搜不到设备')
assert((await at(CC, 'GET', '/api/search?q=华东精密')).mode !== 'MISS' && (await at(EQ, 'GET', '/api/search?q=华东精密')).mode === 'MISS', '客户反过来也一样')
const fnEq = await at(EQ, 'GET', '/api/functions')
const fnCc = await at(CC, 'GET', '/api/functions')
assert(fnEq.length === (eqPkg.functions || []).length && fnCc.length === (ccPkg.functions || []).length, `函数按场景：${fnEq.length} / ${fnCc.length}`)
const actEq = await at(EQ, 'GET', '/api/action-types')
const actCc = await at(CC, 'GET', '/api/action-types')
assert(actEq.every((a) => eqTypes.has(a.object_type)) && actCc.every((a) => ccTypes.has(a.object_type)) && actEq.length + actCc.length === (await at(null, 'GET', '/api/action-types')).length, `动作按场景：${actEq.length} / ${actCc.length}`)
const vtEq = await at(EQ, 'GET', '/api/value-types')
assert(vtEq.length === (eqPkg.value_types || []).length && (await at(CC, 'GET', '/api/value-types')).length === (ccPkg.value_types || []).length, '值类型按场景')
assert((await at(EQ, 'GET', '/api/interfaces')).length === (eqPkg.interfaces || []).length, '接口按场景')

console.log('== 用户新建的通用函数各场景都显示')
await call('POST', '/api/functions', { api_name: 'scopeTestFn', display_name: '通用测试函数', kind: 'RULE', inputs: [], output: {}, source: 'return { summary: "ok" }' })
assert((await at(EQ, 'GET', '/api/functions')).some((f) => f.api_name === 'scopeTestFn') && (await at(CC, 'GET', '/api/functions')).some((f) => f.api_name === 'scopeTestFn'), '不绑对象、不属于任何场景包的函数在两个场景都可见')
await call('DELETE', '/api/functions/scopeTestFn')

console.log('== 手工新建的业务对象（不属于任何场景包）各场景都显示')
const manual = await call('POST', '/api/object-types', { apiName: 'ScopeManualThing', displayName: '手工对象', pkStrategy: 'MINT', pkPrefix: 'm_' })
assert((await at(EQ, 'GET', '/api/object-types')).some((t) => t.apiName === 'ScopeManualThing') && (await at(CC, 'GET', '/api/object-types')).some((t) => t.apiName === 'ScopeManualThing'), '手工建的对象在两个场景都可见，不会建完就消失')
assert((await at(EQ, 'GET', '/api/object-types')).filter((t) => t.apiName !== 'ScopeManualThing').every((t) => eqTypes.has(t.apiName)), '其余仍只有本场景的')
await call('DELETE', `/api/object-types/${manual.id}`)

console.log('== AI 问答')
const qEq = (await at(EQ, 'GET', '/api/playground/status')).sample_questions
const qCc = (await at(CC, 'GET', '/api/playground/status')).sample_questions
assert(JSON.stringify(qEq) === JSON.stringify(eqPkg.sample_questions || []) && JSON.stringify(qCc) === JSON.stringify(ccPkg.sample_questions || []), '示例问题只取当前场景包的')

console.log('== 只过滤、不隔离：数据仍是全局的')
assert((await at(CC, 'GET', '/api/objects/Equipment/10004301')).ontology_id === '10004301', '在客户催货场景下仍能直接打开设备详情（只是列表不显示）')

console.log('== 场景包简介可修改（存本机，清空即恢复出厂）')
const origDesc = ccPkg.description
const upd = await call('PUT', `/api/scenarios/${CC}/info`, { description: '  客户催货演示：华东精密催货、税号归户、未知码值告警。  ' })
assert(upd.description === '客户催货演示：华东精密催货、税号归户、未知码值告警。' && upd.description_edited === true, '保存后去掉首尾空白，标记为已修改')
assert((await call('GET', '/api/scenarios')).find((x) => x.code === CC).description === upd.description, '入口页卡片用改后的简介')
assert((await call('GET', `/api/scenarios/${CC}`)).description === upd.description, '场景信息页用改后的简介')
const draftCc = await call('POST', '/api/ai-modeling/drafts', { scenario: CC })
assert((await call('GET', `/api/ai-modeling/drafts/${draftCc.id}`)).materials.business_desc === upd.description, 'AI 建模带入的业务描述跟着变')
await call('DELETE', `/api/ai-modeling/drafts/${draftCc.id}`)
await call('PUT', `/api/scenarios/${CC}/info`, { description: 'x'.repeat(501) }).then(() => { throw new Error('超长应当报错') }, (e) => assert(/500/.test(e.message), '超过 500 字被拒绝'))
const back = await call('PUT', `/api/scenarios/${CC}/info`, { description: '' })
assert(back.description === origDesc && back.description_edited === false, '清空保存即恢复出厂简介')

await call('POST', '/api/demo/reset')
console.log('\n场景范围过滤通过')
