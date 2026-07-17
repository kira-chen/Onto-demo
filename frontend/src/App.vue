<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from './api'
import { useMetaStore } from './stores/meta'

const route = useRoute()
const meta = useMetaStore()

const navs = [
  { path: '/sources', label: '源系统', idx: '1' },
  { path: '/modeling', label: '本体建模', idx: '2' },
  { path: '/identity', label: '身份对齐', idx: '3' },
  { path: '/objects', label: '对象浏览', idx: '4' },
  { path: '/sync', label: '同步监控', idx: '5' },
]

const pageTitle = computed(() => route.meta.title || '')
const loadingExample = ref(false)
const resetting = ref(false)

onMounted(() => {
  meta.loadAll().catch(() => {})
})

async function loadExample() {
  loadingExample.value = true
  try {
    await api.loadExample()
    ElMessage.success('示例模型已加载')
    await meta.loadAll()
    meta.bump()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loadingExample.value = false
  }
}

async function resetDemo() {
  try {
    await ElMessageBox.confirm(
      '复位将清空当前所有演示数据（对象类型、属性、别名、同步历史、告警等）并恢复到初始状态，该操作不可撤销。确认复位？',
      '复位演示数据',
      { type: 'warning', confirmButtonText: '确认复位', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  resetting.value = true
  try {
    await api.resetDemo()
    ElMessage.success('演示数据已复位')
    await meta.loadAll()
    meta.bump()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    resetting.value = false
  }
}
</script>

<template>
  <el-container class="app-shell">
    <el-aside width="208px" class="sidebar">
      <div class="logo">
        <div class="logo-title">本体数据层</div>
        <div class="logo-sub">Ontology Data Layer Demo</div>
      </div>
      <nav class="nav">
        <router-link
          v-for="n in navs"
          :key="n.path"
          :to="n.path"
          class="nav-item"
          :class="{ active: route.path === n.path || route.path.startsWith(n.path + '/') }"
        >
          <span class="nav-idx">{{ n.idx }}</span>
          <span>{{ n.label }}</span>
        </router-link>
      </nav>
      <div class="nav-hint">导航即数据层建设顺序</div>
    </el-aside>
    <el-container>
      <el-header class="topbar" height="56px">
        <div class="page-title">{{ pageTitle }}</div>
        <div class="topbar-actions">
          <el-button :loading="loadingExample" @click="loadExample">加载示例模型</el-button>
          <el-button type="danger" plain :loading="resetting" @click="resetDemo">复位演示数据</el-button>
        </div>
      </el-header>
      <el-main class="main-area">
        <router-view :key="route.fullPath + '#' + meta.refreshKey" />
      </el-main>
    </el-container>
  </el-container>
</template>

<style scoped>
.app-shell {
  height: 100%;
}
.sidebar {
  background: #1d2433;
  color: #cbd2e0;
  display: flex;
  flex-direction: column;
}
.logo {
  padding: 20px 18px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.logo-title {
  font-size: 17px;
  font-weight: 600;
  color: #fff;
  letter-spacing: 1px;
}
.logo-sub {
  font-size: 11px;
  color: #7d879c;
  margin-top: 4px;
}
.nav {
  padding: 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 6px;
  color: #cbd2e0;
  text-decoration: none;
  font-size: 14px;
  transition: background 0.15s;
}
.nav-item:hover {
  background: rgba(255, 255, 255, 0.06);
}
.nav-item.active {
  background: #409eff;
  color: #fff;
}
.nav-idx {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.12);
  font-size: 12px;
  flex-shrink: 0;
}
.nav-item.active .nav-idx {
  background: rgba(255, 255, 255, 0.25);
}
.nav-hint {
  padding: 12px 18px;
  font-size: 11px;
  color: #5b6478;
}
.topbar {
  background: #fff;
  border-bottom: 1px solid #e4e7ed;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.page-title {
  font-size: 16px;
  font-weight: 600;
}
.main-area {
  padding: 16px;
  overflow: auto;
}
</style>
