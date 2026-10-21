import { defineStore } from 'pinia'
import * as api from '../api'

/**
 * 当前场景包（2026-10-20）：用户进入后先选一个场景包，后续页面只显示这个场景包的内容。
 * 选择记在本机（localStorage），http 拦截器把它作为 X-Onto-Scenario 请求头带给数据层过滤。
 * 口径：只做过滤显示，不做数据隔离（见 local/shared/scope.js）。
 */
export const SCENARIO_KEY = 'onto-scenario'

export function readCurrentScenario() {
  try {
    return localStorage.getItem(SCENARIO_KEY) || null
  } catch {
    return null
  }
}

export const useScenarioStore = defineStore('scenario', {
  state: () => ({
    current: readCurrentScenario(),
    list: [],
  }),
  getters: {
    currentRow: (s) => s.list.find((x) => x.code === s.current) || null,
  },
  actions: {
    async loadList() {
      this.list = (await api.listScenarios()) || []
      // 选过的场景包已不存在（如导入的场景包被移除）：清掉选择，回到选择页
      if (this.current && !this.list.some((x) => x.code === this.current)) this.setCurrent(null)
    },
    setCurrent(code) {
      this.current = code || null
      try {
        if (code) localStorage.setItem(SCENARIO_KEY, code)
        else localStorage.removeItem(SCENARIO_KEY)
      } catch {
        /* 浏览器禁用站点存储时只在本次会话内有效 */
      }
    },
  },
})
