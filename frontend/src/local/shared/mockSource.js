/**
 * 内嵌 mock 源系统「接口」（对应 MockSourceController）：浏览器形态下不走 HTTP，
 * 直接按 URL 路径解析 /mock/{sys}/__ping、/mock/{sys}/{collection}?k=v、/mock/{sys}/{collection}/{id}。
 * 源系统在后台被停用（status=DISABLED）时整体抛 503，用于演示虚拟属性降级。
 * 模拟少量网络延迟，使耗时埋点有意义。
 */
import { db } from '../db'

export class MockHttpError extends Error {
  constructor(status, message) {
    super(`HTTP ${status}: ${message}`)
    this.status = status
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function gate(sys) {
  if (!db.mock.hasSystem(sys)) throw new MockHttpError(404, 'unknown mock system: ' + sys)
  const s = db.findOne('sourceSystem', (x) => x.code === sys)
  if (s && s.status === 'DISABLED') throw new MockHttpError(503, sys + ' is disabled')
}

/**
 * 调用一个 mock 源 URL（如 /mock/wms/stock/SKU-1?x=1），返回解析后的 JSON（深拷贝）。
 * 非 /mock/ 前缀的 base_url 视为外部系统：浏览器形态无法回环，抛 502。
 */
export async function callMockSource(url) {
  const [pathPart, qs = ''] = String(url).split('?')
  const m = /^\/mock\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?\/?$/.exec(pathPart)
  if (!m) throw new MockHttpError(502, '浏览器形态只能访问内嵌 mock 源（/mock/...），无法回环: ' + url)
  const [, sys, collection, id] = m
  await sleep(5 + Math.floor(Math.random() * 20))
  gate(sys)
  if (!collection) throw new MockHttpError(404, 'not found: ' + url)
  if (collection === '__ping') {
    return { system: sys, ok: true, collections: db.mock.collections(sys) }
  }
  if (id != null) {
    const rec = db.mock.byId(sys, collection, decodeURIComponent(id))
    if (!rec) throw new MockHttpError(404, 'not found: ' + id)
    return db.clone(rec)
  }
  let records
  try {
    records = db.mock.records(sys, collection)
  } catch (e) {
    throw new MockHttpError(500, e.message)
  }
  const query = Object.fromEntries(new URLSearchParams(qs))
  if (Object.keys(query).length) {
    records = records.filter((r) => Object.entries(query).every(([k, v]) => String(r[k]) === v))
  }
  return db.clone(records)
}
