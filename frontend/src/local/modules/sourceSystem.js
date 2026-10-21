/**
 * 源系统（对应 SourceSystemService + SourceSystemController）。
 * 探测在浏览器形态下不走 HTTP：直接调内嵌 mock 源的 __ping，失败（停用 503 / 未知 404 / 非 mock 地址 502）
 * 与后端 RestClient 抛异常的处理一致：ok=false，detail=异常消息。
 */
import { BizError, db, now } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'
import { callMockSource } from '../shared/mockSource'
import { fromBody } from '../shared/entity'

const FIELDS = {
  code: 'str',
  name: 'str',
  baseUrl: 'str',
  status: 'str',
  lastProbeAt: 'ts',
  probeOk: 'bool',
}
const DEFAULTS = { status: 'ACTIVE' }

export function list() {
  return db.clone(db.all('sourceSystem'))
}

/** 取不到抛业务错误（对应 SourceSystemService.get） */
export function get(id) {
  return db.mustGet('sourceSystem', id, `源系统不存在: ${id}`)
}

export function create(body) {
  const s = fromBody(FIELDS, body, DEFAULTS)
  if (db.findOne('sourceSystem', (x) => x.code === s.code)) {
    throw new BizError(`源系统 code 已存在: ${s.code}`)
  }
  return db.clone(db.insert('sourceSystem', s))
}

export function update(id, body) {
  const s = get(id)
  const patch = fromBody(FIELDS, body)
  const changes = {}
  if (patch.name != null) changes.name = patch.name
  if (patch.baseUrl != null) changes.baseUrl = patch.baseUrl
  if (patch.status != null) changes.status = patch.status
  changes.updatedAt = now()
  return db.clone(db.update('sourceSystem', s.id, changes))
}

/** 移除数据来源。仍被字段/编号规则/同步任务引用时拒绝，并说明去处 */
export function remove(id) {
  const s = get(id)
  const usedBy = []
  const props = db.count('propertyDef', (p) => p.sourceSystemId === s.id)
  if (props > 0) usedBy.push(`${props} 个字段的数据来自它`)
  const pks = db.count('objectTypeDef', (t) => t.pkSourceSystemId === s.id)
  if (pks > 0) usedBy.push(`${pks} 个业务对象的编号沿用它`)
  const tasks = db.count('syncTask', (t) => t.sourceSystemId === s.id)
  if (tasks > 0) usedBy.push(`${tasks} 个同步任务在从它抓数`)
  if (usedBy.length) {
    throw new BizError(
      `「${s.name}」还在被使用（${usedBy.join('、')}）。先删掉相关的业务对象/字段/任务，或用「清空重来」整体复位。`
    )
  }
  db.remove('sourceSystem', s.id)
}

/** 连通性探测：调 mock 源 __ping，回写探测结果 */
export async function probe(id) {
  const s = get(id)
  const begin = Date.now()
  let ok
  let detail
  try {
    const body = await callMockSource(s.baseUrl + '/__ping')
    ok = true
    detail = JSON.stringify(body)
  } catch (e) {
    ok = false
    detail = e?.message ?? null
  }
  db.update('sourceSystem', s.id, { probeOk: ok, lastProbeAt: now() })
  return { ok, latency_ms: Date.now() - begin, detail }
}

/** 源系统的集合清单 + 字段 + 样例记录，供建模工作台源字段下拉与预览 */
export function collections(id) {
  const s = get(id)
  const result = []
  for (const coll of db.mock.collections(s.code)) {
    const records = db.mock.records(s.code, coll)
    result.push({
      name: coll,
      key_field: db.mock.keyField(s.code, coll),
      change_field: db.mock.changeField(s.code, coll),
      fields: db.mock.fields(s.code, coll),
      sample: db.clone(records.slice(0, Math.min(3, records.length))),
      total: records.length,
      // 本地数据层扩展：这张表来自哪个场景包，页面据此取字段中文含义（与场景包详情页同一套）
      scenario_code: db.scenarios.codeOfCollection(s.code, coll),
    })
  }
  return result
}

route('GET', '/api/source-systems', ({ scope }) => list().filter((s) => inScope.sourceId(scope, s.id)))
route('POST', '/api/source-systems', ({ body }) => create(body))
route('PUT', '/api/source-systems/:id', ({ params, body }) => update(params.id, body))
route('POST', '/api/source-systems/:id/probe', ({ params }) => probe(params.id))
route('DELETE', '/api/source-systems/:id', ({ params }) => {
  remove(params.id)
  return null
})
route('GET', '/api/source-systems/:id/collections', ({ params }) => collections(params.id))
