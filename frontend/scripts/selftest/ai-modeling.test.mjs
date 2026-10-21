/**
 * AI 建模是场景包里的动作（2026-10-20）：场景包与一套业务对象 1:1。
 *  - 一个场景包只有一个 AI 建模工作区，材料从场景包带入（样例截断）；
 *  - 启用 = 用 AI 模型替换该场景包的模型（源数据不变，已装入时先清空再装入），不新增场景包；
 *  - 失败整体回滚；可恢复出厂模型。
 * Node 下无模型密钥，生成走规则引擎（fallbackHeuristic 默认开）。
 */
import { call, expectErr, assert } from './lib.mjs'

const CODE = 'equipment-ops'
const typeNames = async () => (await call('GET', '/api/object-types')).map((t) => t.apiName).sort()
const pkgRow = async () => (await call('GET', '/api/scenarios')).find((s) => s.code === CODE)

console.log('== AI 建模：一个场景包一个工作区，材料从场景包带入')
await call('POST', '/api/demo/reset')
for (const x of await call('GET', `/api/ai-modeling/drafts?scenario=${CODE}`)) await call('DELETE', `/api/ai-modeling/drafts/${x.id}`)
const pkg = await call('GET', `/api/scenarios/${CODE}`)
const scenarioCount = (await call('GET', '/api/scenarios')).length
const d = await call('POST', '/api/ai-modeling/drafts', { scenario: CODE })
const again = await call('POST', '/api/ai-modeling/drafts', { scenario: CODE })
assert(again.id === d.id, '同一场景包再次进入，打开的是同一个工作区')
assert((await call('GET', `/api/ai-modeling/drafts?scenario=${CODE}`)).length === 1, '该场景包下只有一个草稿')
const full = await call('GET', `/api/ai-modeling/drafts/${d.id}`)
assert(full.fromScenario === CODE && full.fromScenarioName === pkg.name, `草稿记住来源场景包「${pkg.name}」`)
assert(full.materials.business_desc === pkg.description && full.materials.systems.length === pkg.source_systems.length, '业务说明与全部来源系统带入')
const colls = full.materials.systems.flatMap((s) => s.collections)
assert(colls.every((c) => c.name && c.key_field && c.records.length > 0 && c.records.length <= 20), '每张表带表名、编号字段、最多 20 条样例')
await expectErr('不存在的场景包', 'POST', '/api/ai-modeling/drafts', { scenario: 'nope' })

const gen = await call('POST', `/api/ai-modeling/drafts/${d.id}/generate`)
const aiTypes = gen.draft.object_types.map((t) => t.api_name).sort()
assert(aiTypes.length > 0, `生成初稿：${aiTypes.length} 类对象`)

console.log('== 启用 = 替换本场景包的模型（未装入时直接按新模型装入）')
const r1 = await call('POST', `/api/ai-modeling/drafts/${d.id}/publish`)
assert(r1.replaced_existing === false, '原场景包未装入：直接按新模型装入')
assert((await call('GET', '/api/scenarios')).length === scenarioCount, '没有新增场景包')
const row1 = await pkgRow()
assert(row1.model_replaced === true && row1.imported === true && row1.object_types === aiTypes.length, `场景包「${row1.name}」改用 AI 模型（${row1.object_types} 类）并已装入`)
assert(JSON.stringify(await typeNames()) === JSON.stringify(aiTypes), '业务对象就是 AI 模型里的那一套')
await call('POST', '/api/sync-tasks/run-all')
const wo = await call('GET', '/api/objects/WorkOrder')
assert(wo.rows.length === 200, `数据用的是场景包全量源数据：WorkOrder ${wo.rows.length} 条（不是 20 条样例）`)
const g1 = await call('GET', `/api/ai-modeling/drafts/${d.id}`)
assert(g1.status === 'PUBLISHED' && g1.scenarioUsesThisDraft === true, '草稿标记为已启用，且场景包正在用它')

console.log('== 修改后再次启用：清空当前业务对象，按改后的模型重新装入')
const edited = JSON.parse(JSON.stringify(g1.draft))
edited.object_types[0].display_name = edited.object_types[0].display_name + '（改）'
await call('PUT', `/api/ai-modeling/drafts/${d.id}`, { draft: edited })
const r2 = await call('POST', `/api/ai-modeling/drafts/${d.id}/publish`)
assert(r2.replaced_existing === true, '已装入：先清空再装入')
const renamed = (await call('GET', '/api/object-types')).find((t) => t.apiName === edited.object_types[0].api_name)
assert(renamed && renamed.displayName.endsWith('（改）'), `改动生效：${renamed?.displayName}`)
assert((await call('GET', '/api/scenarios')).length === scenarioCount, '仍然没有新增场景包')

console.log('== 引用场景包里没有的表：拒绝，原模型照旧')
const bad = JSON.parse(JSON.stringify(edited))
bad.source_systems[0].collections.push({ name: 'not_in_package', key_field: 'id' })
await call('PUT', `/api/ai-modeling/drafts/${d.id}`, { draft: bad })
const before = await typeNames()
const badErr = await expectErr('模型引用了场景包里没有的表', 'POST', `/api/ai-modeling/drafts/${d.id}/publish`)
assert(badErr.message.includes('not_in_package'), '报错指出是哪张表')
assert(JSON.stringify(await typeNames()) === JSON.stringify(before), '被拒绝时业务对象不变')

console.log('== 替换中途失败（已清空旧对象后装入出错）：整体回滚')
await call('POST', '/api/sync-tasks/run-all')
const dup = JSON.parse(JSON.stringify(edited))
dup.object_types.push(JSON.parse(JSON.stringify(dup.object_types[0])))
await call('PUT', `/api/ai-modeling/drafts/${d.id}`, { draft: dup })
const objCountBefore = (await call('GET', `/api/objects/${edited.object_types[0].api_name}`)).rows.length
await expectErr('模型里有同名对象', 'POST', `/api/ai-modeling/drafts/${d.id}/publish`)
assert(JSON.stringify(await typeNames()) === JSON.stringify(before), '业务对象回到替换前')
assert(objCountBefore > 0 && (await call('GET', `/api/objects/${edited.object_types[0].api_name}`)).rows.length === objCountBefore, `已同步的对象记录也回来了（${objCountBefore} 条）`)
assert((await pkgRow()).model_replaced === true && (await pkgRow()).object_types === aiTypes.length, '场景包仍用替换前的那套模型')
await call('PUT', `/api/ai-modeling/drafts/${d.id}`, { draft: edited })

console.log('== 恢复出厂模型')
const reset = await call('POST', `/api/scenarios/${CODE}/reset-model`)
assert(reset.reimported === true, '已装入：按出厂模型重新装入')
const row2 = await pkgRow()
assert(row2.model_replaced === false && row2.object_types === pkg.object_types.length, `回到出厂模型（${row2.object_types} 类）`)
const restored = await typeNames()
assert(restored.includes('Equipment') && restored.includes('Inspection'), '出厂的业务对象回来了')
await call('POST', '/api/sync-tasks/run-all')
assert((await call('GET', '/api/objects/Equipment')).rows.length === 12, '同步后设备 12 台')
assert((await call('GET', `/api/ai-modeling/drafts/${d.id}`)).scenarioUsesThisDraft === false, '草稿保留，但场景包已不再用它')
await expectErr('没替换过不能恢复', 'POST', `/api/scenarios/${CODE}/reset-model`)

await call('DELETE', `/api/ai-modeling/drafts/${d.id}`)
await call('POST', '/api/demo/reset')
console.log('\nAI 建模（场景包内）通过')
