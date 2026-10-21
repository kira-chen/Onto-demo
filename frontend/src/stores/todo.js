import { defineStore } from 'pinia'
import * as api from '../api'

/**
 * 待办数（T4，2026-10-21）：侧栏「待办」角标读它。
 * 同步后自动化规则跑完、待办页处理完一条、切换场景时刷新；接口失败不打扰用户（角标保持原值）。
 */
export const useTodoStore = defineStore('todo', {
  state: () => ({
    open: 0,
    high: 0,
  }),
  actions: {
    async refresh() {
      try {
        const s = await api.todoSummary()
        this.open = s?.open ?? 0
        this.high = s?.high ?? 0
      } catch {
        /* 角标不是关键信息，取不到就保持原值 */
      }
    },
  },
})
