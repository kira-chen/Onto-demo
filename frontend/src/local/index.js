/**
 * 本地数据层入口：登记内置场景包并加载全部路由模块。
 * 在 http.js 里被 import 一次即生效（VITE_LOCAL_DATA !== '0'，开发与打包后都生效）。
 */
import { db } from './db'
import { builtinScenarios } from './assets/scenarios'

for (const def of builtinScenarios) {
  try {
    db.scenarios.register(def, 'BUILTIN')
  } catch (e) {
    console.error('内置场景包加载失败:', def?.code, e)
  }
}
// 恢复的导入场景包在此之后登记：优先级与后端一致（内置 → 导入）
db.scenarios.rebuildMock()

// 路由模块：每个文件顶层调用 route(...) 登记自己负责的端点
import './modules/sourceSystem'
import './modules/modeling'
import './modules/semantic'
import './modules/scenario'
import './modules/sync'
import './modules/pipeline'
import './modules/identity'
import './modules/objectQuery'
import './modules/objectSet'
import './modules/aggregate'
import './modules/action'
import './modules/functionLayer'
import './modules/aiModeling'
import './modules/playground'
import './modules/chatSession'
import './modules/automation'
import './modules/aiBuilder'
import './modules/simulation'

// 自动同步：每分钟跑一遍启用的任务（浏览器里才启动，Node 自测环境不启动）
import { start as startScheduler } from './scheduler'
startScheduler()

export { localAdapter } from './router'
