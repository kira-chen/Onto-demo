import axios from 'axios'
import { ElMessage } from 'element-plus'
import { localAdapter } from '../local'

/**
 * 本地数据模式（默认开启，开发与打包后都生效）：所有 /api 请求由浏览器内的数据层（src/local）处理
 * 并持久化到 localStorage，不需要后端与数据库。
 * 改走 Spring Boot 后端：frontend/.env.local 写 VITE_LOCAL_DATA=0（打包前设置则对 dist 生效）。
 */
export const USE_LOCAL = import.meta.env.VITE_LOCAL_DATA !== '0'

/**
 * 统一 axios 实例：后端所有 /api 响应为 ResultVO {code, message, data}，
 * 在拦截器里做一次性解包——code===0 时 resolve data，否则提示并 reject。
 */
const http = axios.create({
  baseURL: '',
  timeout: 30000,
})

if (USE_LOCAL) {
  http.defaults.adapter = localAdapter
  console.info('[onto] 本地数据模式：数据存在本机浏览器 localStorage（?resetLocal=1 复位，?exportLocal=1 导出）')
}

/**
 * 查看角色随每个请求下传。这里直接读 localStorage 而不是引 viewer store，
 * 因为 store 依赖 api、api 依赖本文件——绕开循环依赖。
 */
http.interceptors.request.use((config) => {
  let role = null
  try {
    role = localStorage.getItem('onto-role')
  } catch {
    /* 浏览器禁用站点存储时按未选角色处理 */
  }
  if (role) {
    config.headers['X-Onto-Role'] = role
  }
  // 当前场景包（stores/scenario.js 写入）：数据层按它过滤列表，只做过滤显示、不做数据隔离
  let scenario = null
  try {
    scenario = localStorage.getItem('onto-scenario')
  } catch {
    /* 同上 */
  }
  if (scenario) {
    config.headers['X-Onto-Scenario'] = scenario
  }
  return config
})

http.interceptors.response.use(
  (resp) => {
    const body = resp.data
    if (body && typeof body === 'object' && !Array.isArray(body) && 'code' in body && 'message' in body) {
      if (body.code === 0) return body.data
      const msg = body.message || '请求失败'
      ElMessage.error(msg)
      return Promise.reject(new Error(msg))
    }
    return body
  },
  (err) => {
    const msg = err.response?.data?.message || err.message || '网络错误'
    ElMessage.error(msg)
    return Promise.reject(err)
  }
)

export default http
