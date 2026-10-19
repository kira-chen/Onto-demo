/** 自测公共件：调本地数据层、断言、静音噪声日志 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const { dispatch } = await import(path.join(HERE, '.out/bundle.mjs'))

// 静掉数据层的预期噪声（虚拟穿透失败、导入日志），保留真正的错误
const NOISE = /穿透失败|场景包导入完成|场景包已清空|的回写意图|业务异常:|函数执行失败/
for (const k of ['warn', 'info']) {
  const orig = console[k]
  console[k] = (...a) => (NOISE.test(String(a[0])) ? null : orig(...a))
}

export const call = async (method, url, data) => {
  const r = await dispatch({ method, url, data })
  if (r.code !== 0) throw new Error(`${method} ${url} → ${r.code} ${r.message}`)
  return r.data
}
export const expectErr = async (label, method, url, data) => {
  const r = await dispatch({ method, url, data })
  if (r.code === 0) throw new Error(`${label}: 应当报错但成功了`)
  console.log(`  ✓ 预期报错 ${label} → ${r.message}`)
  return r
}
export const assert = (cond, msg) => {
  if (!cond) throw new Error('断言失败: ' + msg)
  console.log('  ✓ ' + msg)
}
export const setup = async (code = 'equipment-ops') => {
  await call('POST', `/api/scenarios/${code}/import`)
  await call('POST', '/api/sync-tasks/run-all')
}
