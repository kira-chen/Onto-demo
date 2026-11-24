/**
 * 数据管道（2026-11-24，与本体映射拆开）：每类业务对象一条管道——输入表（主表主键 = 对象编号）→ 认人 → 取哪些列 → 合并结果。
 * 覆盖：现有管道的合并结果（客户 = CRM + ERP 两张表合成一行）；从零建一条管道（本体里只建对象，管道里定主表、取列）。
 */
import { call, expectErr, assert } from './lib.mjs'

console.log('== pipeline（数据管道）')
await call('POST', '/api/demo/reset')
await call('POST', '/api/scenarios/customer-chasing/import')
await call('POST', '/api/sync-tasks/run-all')

const list = await call('GET', '/api/pipelines')
const cust = list.find((p) => p.display_name === '客户')
assert(cust.inputs === 2, '客户这条管道有 2 张输入表')
const d = await call('GET', `/api/pipelines/${cust.id}`)
assert(d.inputs[0].main && d.inputs[0].system.code === 'crm' && d.key.field === 'crm_id', '主表是 CRM，crm_id 是对象编号')
assert(d.inputs[1].record_key_field === 'erp_id' && d.inputs[1].columns.some((c) => c.source_field === 'credit_limit'), 'ERP 表按 erp_id 认人，贡献信用额度等列')
const row = d.preview.rows.find((r) => r.values.name && r.values.credit_limit != null)
assert(!!row, `合并结果里同一行同时有 CRM 的名称（${row?.values.name}）和 ERP 的信用额度（${row?.values.credit_limit}）`)
await expectErr('主表不能去掉', 'DELETE', `/api/pipelines/${cust.id}/inputs/${d.inputs[0].task_id}`)
await expectErr('还有列取自 ERP 表时不能去掉', 'DELETE', `/api/pipelines/${cust.id}/inputs/${d.inputs[1].task_id}`)

console.log('== 从零建一条管道')
const t = await call('POST', '/api/object-types', { apiName: 'CustomerCopy', displayName: '客户副本' })
const crm = (await call('GET', '/api/source-systems')).find((s) => s.code === 'crm')
const erp = (await call('GET', '/api/source-systems')).find((s) => s.code === 'erp')
let p = await call('POST', `/api/pipelines/${t.id}/inputs`, { sourceSystemId: crm.id, collection: 'customers', keyField: 'crm_id' })
assert(p.inputs[0].main && p.key.field === 'crm_id', '第一张表成为主表，它的 crm_id 是编号')
p = await call('POST', `/api/pipelines/${t.id}/inputs`, { sourceSystemId: erp.id, collection: 'customers', keyField: 'erp_id' })
assert(p.inputs.length === 2 && !p.inputs[1].main, '第二张表用来认人')
await expectErr('一个系统只能接一张表', 'POST', `/api/pipelines/${t.id}/inputs`, { sourceSystemId: erp.id, collection: 'customers', keyField: 'erp_id' })
p = await call('POST', `/api/pipelines/${t.id}/columns`, { taskId: p.inputs[0].task_id, sourceField: 'name', displayName: '名称' })
p = await call('POST', `/api/pipelines/${t.id}/columns`, { taskId: p.inputs[0].task_id, sourceField: 'tax_no', displayName: '税号' })
p = await call('POST', `/api/pipelines/${t.id}/columns`, { taskId: p.inputs[1].task_id, sourceField: 'balance', displayName: '应收余额' })
await expectErr('同一列不能取两次', 'POST', `/api/pipelines/${t.id}/columns`, { taskId: p.inputs[1].task_id, sourceField: 'balance' })
assert(p.inputs[0].columns.length === 2 && p.inputs[1].columns.length === 1, 'CRM 出 2 列、ERP 出 1 列')
await call('PUT', `/api/object-types/${t.id}`, { identityConfig: { strong: [{ prop: 'tax_no', field: 'tax_no' }] } })
await expectErr('草稿不能运行', 'POST', `/api/pipelines/${t.id}/run`)
const pub = await call('POST', `/api/object-types/${t.id}/publish`)
assert(pub.ok === true, '在业务对象页启用')
const r = await call('POST', `/api/pipelines/${t.id}/run`)
assert(r.failed.length === 0 && r.upserted > 0, `运行管道：写入 ${r.upserted} 条`)
p = await call('GET', `/api/pipelines/${t.id}`)
assert(p.preview.rows.some((x) => x.values.name && x.values.balance != null), 'ERP 的应收余额按税号认人后合到 CRM 的同一行')

await call('POST', '/api/demo/reset')
console.log('\n数据管道通过')
