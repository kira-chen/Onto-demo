import { defineStore } from 'pinia'
import { ref } from 'vue'

/**
 * 全站主题（Notion 风 · 浅/暗双主题）单一管理点。
 * 机制与 AI-Assistant-Release 对齐：data-theme 写到 <html>，
 * Element Plus 挂 body 的弹层/消息一并命中；localStorage 持久化。
 */
const STORAGE_KEY = 'onto_theme'
const THEMES = ['light', 'dark']
const DEFAULT_THEME = 'light'

function readStored() {
  const v = localStorage.getItem(STORAGE_KEY)
  return THEMES.includes(v) ? v : DEFAULT_THEME
}

export const useThemeStore = defineStore('theme', () => {
  const theme = ref(readStored())

  function apply(next) {
    if (!THEMES.includes(next)) return
    theme.value = next
    document.documentElement.setAttribute('data-theme', next)
    localStorage.setItem(STORAGE_KEY, next)
  }

  function toggle() {
    apply(theme.value === 'dark' ? 'light' : 'dark')
  }

  function init() {
    apply(theme.value)
  }

  return { theme, apply, toggle, init }
})
