import axios from 'axios'
import { ElMessage } from 'element-plus'

/**
 * 统一 axios 实例：后端所有 /api 响应为 ResultVO {code, message, data}，
 * 在拦截器里做一次性解包——code===0 时 resolve data，否则提示并 reject。
 */
const http = axios.create({
  baseURL: '',
  timeout: 30000,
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
