/**
 * 浏览器内请求路由：把 axios 发出的 /api/** 请求分发到本地 handler，不经网络。
 *
 * 用法（各 module 文件顶层登记）：
 *   route('GET', '/api/objects/:type/:ontologyId', (ctx) => data)
 *   ctx = { params, query, body, headers, role, scope }
 *   scope：当前场景包范围（请求头 X-Onto-Scenario，见 shared/scope.js），没带为 null = 不过滤
 * handler 返回值即 ResultVO.data；抛 BizError → {code, message}；其他异常 → 500。
 * 路径参数已 decodeURIComponent。
 */
import { BizError, db } from './db'
import { scopeFromHeaders } from './shared/scope'

const routes = []

export function route(method, pattern, handler) {
  const keys = []
  const re = new RegExp(
    '^' +
      pattern.replace(/\/:([A-Za-z_]+)/g, (_, k) => {
        keys.push(k)
        return '/([^/]+)'
      }) +
      '/?$'
  )
  routes.push({ method: method.toUpperCase(), re, keys, handler, pattern })
}

/** 主流程各路由登记后再挂接调用 —— 返回 ResultVO 结构 */
export async function dispatch({ method, url, data, params, headers }) {
  const m = (method || 'get').toUpperCase()
  const [pathPart, qs = ''] = String(url).split('?')
  const query = { ...(params || {}) }
  for (const [k, v] of new URLSearchParams(qs)) query[k] = v
  let body = data
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      /* 保留原文 */
    }
  }
  const role = headers?.['X-Onto-Role'] || headers?.['x-onto-role'] || null
  const scope = scopeFromHeaders(headers)

  for (const r of routes) {
    if (r.method !== m) continue
    const match = r.re.exec(pathPart)
    if (!match) continue
    const paramsOut = {}
    r.keys.forEach((k, i) => (paramsOut[k] = decodeURIComponent(match[i + 1])))
    try {
      const result = await r.handler({ params: paramsOut, query, body, headers: headers || {}, role, scope })
      db.save()
      return { code: 0, message: 'success', data: result === undefined ? null : result }
    } catch (e) {
      db.save()
      if (e instanceof BizError) {
        console.warn('业务异常:', e.message)
        return { code: e.code, message: e.message, data: null }
      }
      console.error('未处理异常', e)
      return { code: 500, message: '服务内部错误: ' + (e?.message || e), data: null }
    }
  }
  console.warn('[local] 未登记的本地路由:', m, pathPart)
  return { code: 404, message: `本地数据层未实现: ${m} ${pathPart}`, data: null }
}

/** axios adapter：让 http 实例在本地模式下不发网络请求 */
export async function localAdapter(config) {
  const url = config.url.startsWith('http') ? new URL(config.url).pathname : config.url
  const headers = {}
  const h = config.headers || {}
  const keys = typeof h.toJSON === 'function' ? Object.keys(h.toJSON()) : Object.keys(h)
  for (const k of keys) headers[k] = h[k]
  const body = await dispatch({ method: config.method, url, data: config.data, params: config.params, headers })
  return { data: body, status: 200, statusText: 'OK', headers: {}, config, request: {} }
}

export { BizError }
