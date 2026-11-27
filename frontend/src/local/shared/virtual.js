/**
 * 虚拟属性穿透（对应 VirtualResolverService）：按 resolver_config 现场「调」源系统，短缓存，零落库。
 * 失败按 on_error 策略降级（LAST_KNOWN 返回最后成功值）。
 *
 * 浏览器形态下没有真实 HTTP 回环：源系统的 base_url（如 /mock/wms）由 mockSource 在本地解析，
 * 停用的源系统返回 503，行为与后端内嵌 mock 源一致；耗时按记录数模拟毫秒级延迟。
 */
import { BizError, db, now } from '../db'
import { callMockSource } from './mockSource'

const PLACEHOLDER = /\{([A-Za-z0-9_]+)\}/g

/** key -> {value, raw, fetchedAt, ttlSeconds, expireAt} */
const cache = new Map()
/** 最后成功值（LAST_KNOWN 降级用），页面内保留 */
const lastKnown = new Map()
/**
 * 情景模拟里的假设值（T5）：key = propId:ontologyId → value。只在沙箱推演期间设置，推演结束清空；
 * 有假设值时直接返回它，不穿透源系统、不进缓存。
 */
let overrides = null

export function setVirtualOverrides(map) {
  overrides = map && map.size ? map : null
}

/**
 * 解析一个对象实例的虚拟属性值。
 * @param opts.log 是否记实时获取日志（默认记；自动化规则每轮判断时不记，免得把日志刷满）
 * @returns {status: OK|DEGRADED|UNAVAILABLE, value, fetched_at, cache_hit, error?}
 */
export async function resolveVirtual(prop, ontologyId, objectProps, forceRefresh, opts = {}) {
  const log = opts.log !== false
  if (overrides && overrides.has(`${prop.id}:${ontologyId}`)) {
    return { status: 'OK', value: overrides.get(`${prop.id}:${ontologyId}`), fetched_at: now(), cache_hit: false, simulated: true }
  }
  const cfg = prop.resolverConfig
  if (!cfg) throw new BizError(`虚拟属性 ${prop.apiName} 缺少 resolver_config`)
  const key = `${prop.id}:${ontologyId}`
  const ttl = cfg.cache_ttl_s == null ? 30 : Number(cfg.cache_ttl_s)
  if (!forceRefresh) {
    const hit = cache.get(key)
    if (hit && hit.expireAt > Date.now()) {
      if (log) logFetch(prop.id, ontologyId, 0, true, true)
      return result('OK', hit, true, null)
    }
  }
  const source = db.get('sourceSystem', prop.sourceSystemId)
  if (!source) throw new BizError('虚拟属性来源系统不存在')
  // 对象缺取数参数（如人工新建、尚无设备位号的设备）时只让这个字段不可用，不拖垮整个对象详情
  let path
  try {
    path = renderPath(String(cfg.call), ontologyId, objectProps || {})
  } catch (e) {
    return { status: 'UNAVAILABLE', value: null, error: e.message }
  }
  const begin = Date.now()
  try {
    const raw = await callMockSource(source.baseUrl + path)
    // 源系统正常返回但没有这项数据（如这台设备没有电流测点，返回空列表）：值为空，不算取数失败
    const empty = raw == null || (Array.isArray(raw) && raw.length === 0)
    const value = cfg.extract == null || cfg.extract === '' ? raw : empty ? null : jsonPath(raw, String(cfg.extract))
    const entry = { value, raw, fetchedAt: now(), ttlSeconds: ttl, expireAt: Date.now() + ttl * 1000 }
    cache.set(key, entry)
    lastKnown.set(key, entry)
    if (log) logFetch(prop.id, ontologyId, Date.now() - begin, false, true)
    return result('OK', entry, false, null)
  } catch (e) {
    if (log) logFetch(prop.id, ontologyId, Date.now() - begin, false, false)
    console.warn(`虚拟属性穿透失败 prop=${prop.apiName} ontologyId=${ontologyId}: ${e.message}`)
    const onError = String(cfg.on_error ?? 'LAST_KNOWN')
    const last = lastKnown.get(key)
    if (onError === 'LAST_KNOWN' && last) return result('DEGRADED', last, false, e.message)
    return { status: 'UNAVAILABLE', value: null, error: e.message }
  }
}

/** 建模工作台「试跑一次」：临时 resolver 配置 + 样例参数，返回原始返回与提取结果 */
export async function testRunVirtual(sourceSystemId, resolverConfig, sampleParams) {
  const source = db.get('sourceSystem', sourceSystemId)
  if (!source) throw new BizError('来源系统不存在')
  const params = sampleParams || {}
  const path = renderPath(String(resolverConfig.call), String(params.ontology_id ?? ''), params)
  const begin = Date.now()
  const raw = await callMockSource(source.baseUrl + path)
  const r = { url: source.baseUrl + path, latency_ms: Date.now() - begin, raw }
  if (resolverConfig.extract != null && resolverConfig.extract !== '') {
    r.extracted = jsonPath(raw, String(resolverConfig.extract))
  }
  return r
}

/** 路径模板渲染：{sku} 取对象属性，{ontology_id} 取本体主键 */
export function renderPath(template, ontologyId, props) {
  return String(template).replace(PLACEHOLDER, (_, name) => {
    const v = name === 'ontology_id' ? ontologyId : props[name]
    if (v == null) throw new BizError('resolver 路径参数无值: ' + name)
    return String(v)
  })
}

/**
 * 极简 JSONPath：支持 $ . 点路径 与 [n] 下标，如 $.available / $[0].qty / $.data.items[1].id。
 * 取不到抛错（与 JsonPath.read 找不到路径抛异常的行为一致）。
 */
export function jsonPath(root, path) {
  let p = String(path).trim()
  if (p === '$' || p === '') return root
  if (p.startsWith('$')) p = p.slice(1)
  const tokens = []
  const re = /\.([A-Za-z0-9_\-]+)|\[(\d+)\]|\['([^']+)'\]|\["([^"]+)"\]/g
  let m
  let consumed = 0
  while ((m = re.exec(p))) {
    if (m.index !== consumed) throw new BizError('无法解析 JSONPath: ' + path)
    consumed = re.lastIndex
    tokens.push(m[1] ?? m[3] ?? m[4] ?? Number(m[2]))
  }
  if (consumed !== p.length) throw new BizError('无法解析 JSONPath: ' + path)
  let cur = root
  for (const t of tokens) {
    if (cur == null || typeof cur !== 'object' || !(t in cur)) throw new BizError(`JSONPath 无匹配: ${path}`)
    cur = cur[t]
  }
  return cur
}

function result(status, entry, cacheHit, error) {
  const r = { status, value: entry.value, fetched_at: entry.fetchedAt, cache_hit: cacheHit }
  if (error != null) r.error = error
  return r
}

/** 穿透日志只保留最近 N 条（页面只展示最近 50 条；不封顶会让 localStorage 快照无限增长） */
const FETCH_LOG_CAP = 200

function logFetch(propId, ontologyId, latencyMs, cacheHit, success) {
  const rows = db.all('virtualFetchLog')
  if (rows.length >= FETCH_LOG_CAP) {
    const cutoff = rows.length - FETCH_LOG_CAP + 1
    const oldest = rows.slice(0, cutoff).map((r) => r.id)
    db.remove('virtualFetchLog', (r) => oldest.includes(r.id))
  }
  db.insert('virtualFetchLog', {
    propertyDefId: propId,
    ontologyId,
    latencyMs,
    cacheHit,
    success,
    fetchedAt: now(),
  })
}
