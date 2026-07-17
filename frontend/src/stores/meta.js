import { defineStore } from 'pinia'
import * as api from '../api'

/** 跨页面共享的元数据：源系统清单、对象类型清单、全局刷新键 */
export const useMetaStore = defineStore('meta', {
  state: () => ({
    sourceSystems: [],
    objectTypes: [],
    refreshKey: 0,
  }),
  getters: {
    sourceMap: (s) => Object.fromEntries(s.sourceSystems.map((x) => [x.id, x])),
    typeMap: (s) => Object.fromEntries(s.objectTypes.map((x) => [x.id, x])),
  },
  actions: {
    async loadSourceSystems() {
      this.sourceSystems = await api.listSourceSystems()
    },
    async loadObjectTypes() {
      this.objectTypes = await api.listObjectTypes()
    },
    async loadAll() {
      await Promise.all([this.loadSourceSystems(), this.loadObjectTypes()])
    },
    bump() {
      this.refreshKey++
    },
  },
})
