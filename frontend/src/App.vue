<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useMetaStore } from './stores/meta'
import ThemeToggle from './components/ThemeToggle.vue'
import { USE_LOCAL } from './api/http'
import { clearAllLocalState, exportAllLocalState } from './local/persist'

const route = useRoute()
const meta = useMetaStore()

/**
 * 侧边栏按本体分层组织（2026-10-19 重排）：
 *   ① 数据接入（场景包 → 数据接入 → 身份合并）→ ② 本体模型（语义层）→ ③ 本体使用（动力层与消费）→ ④ 其他。
 * item.path 走路由；item.action 触发本页动作（本地数据对话框）。
 */
const navSections = [
  {
    title: '① 数据接入',
    items: [
      { path: '/scenarios', label: '场景包', idx: '1' },
      { path: '/sync', label: '数据接入', idx: '2' },
      { path: '/identity', label: '身份合并', idx: '3' },
    ],
  },
  {
    title: '② 本体模型',
    items: [
      { path: '/modeling', label: '业务对象', idx: '4' },
      { path: '/ai-modeling', label: 'AI 建模', idx: '✨' },
    ],
  },
  {
    title: '③ 本体使用',
    items: [
      { path: '/objects', label: '对象查询', idx: '5' },
      { path: '/functions', label: '函数', idx: '6' },
      { path: '/actions', label: '动作', idx: '7' },
      { path: '/playground', label: 'AI 问答', idx: '💬' },
    ],
  },
  {
    title: '④ 其他',
    items: [{ action: 'localData', label: '本地数据', idx: '⚙' }],
  },
]

const localDataDialog = ref(false)

function onNavAction(action) {
  if (action === 'localData') localDataDialog.value = true
}

function exportLocalData() {
  exportAllLocalState()
  ElMessage.success('已导出当前浏览器里的全部数据')
}

async function resetLocalData() {
  try {
    await ElMessageBox.confirm(
      '会清空本机浏览器里保存的全部数据（业务对象、同步数据、导入的场景包等），回到出厂状态并刷新页面。',
      '复位本地数据',
      { type: 'warning', confirmButtonText: '清空并刷新', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  clearAllLocalState()
  window.location.reload()
}

const pageTitle = computed(() => route.meta.title || '')
const pageSubtitle = computed(() => route.meta.subtitle || '')
onMounted(() => {
  meta.loadAll().catch(() => {})
})
</script>

<template>
  <el-container class="app-shell">
    <el-aside width="216px" class="sidebar">
      <div class="logo">
        <div class="logo-title">本体数据层</div>
        <div class="logo-sub">把散在各系统的数据管起来</div>
      </div>
      <nav class="nav">
        <template v-for="(sec, si) in navSections" :key="sec.title">
          <div v-if="si > 0" class="nav-divider"></div>
          <div class="nav-section-title">{{ sec.title }}</div>
          <template v-for="n in sec.items" :key="n.path || n.action">
            <router-link
              v-if="n.path"
              :to="n.path"
              class="nav-item"
              :class="{ active: route.path === n.path || route.path.startsWith(n.path + '/') }"
            >
              <span class="nav-idx">{{ n.idx }}</span>
              <span>{{ n.label }}</span>
            </router-link>
            <a v-else class="nav-item" href="#" @click.prevent="onNavAction(n.action)">
              <span class="nav-idx">{{ n.idx }}</span>
              <span>{{ n.label }}</span>
            </a>
          </template>
        </template>
      </nav>
      <div class="nav-hint">装入场景包 → 数据自动接入 → 处理待确认 → 查对象、算函数、做动作，或直接问 AI</div>
    </el-aside>
    <el-container>
      <el-header class="topbar" height="60px">
        <div class="page-head">
          <div class="page-title">{{ pageTitle }}</div>
          <div v-if="pageSubtitle" class="page-subtitle">{{ pageSubtitle }}</div>
        </div>
        <div class="topbar-actions">
          <ThemeToggle />
        </div>
      </el-header>
      <el-main class="main-area">
        <router-view :key="route.fullPath + '#' + meta.refreshKey" />
      </el-main>
    </el-container>

    <el-dialog v-model="localDataDialog" title="本地数据" width="520px">
      <template v-if="USE_LOCAL">
        <p class="local-data-desc">
          当前为本地数据模式：全部数据只保存在这台电脑的浏览器里（按域名 + 端口隔离），不经过任何服务器。
        </p>
        <div class="local-data-actions">
          <el-button @click="exportLocalData">导出为 JSON</el-button>
          <el-button type="danger" plain @click="resetLocalData">复位到出厂状态</el-button>
        </div>
      </template>
      <p v-else class="local-data-desc">当前连接的是后端服务，数据保存在数据库里；本页功能仅本地数据模式可用。</p>
    </el-dialog>

  </el-container>
</template>

<style scoped>
.app-shell {
  height: 100%;
  background: var(--bg-app);
}
.sidebar {
  background: var(--bg-sunken);
  border-right: 1px solid var(--border-soft);
  display: flex;
  flex-direction: column;
}
.logo {
  padding: var(--space-5) var(--space-4) var(--space-4);
}
.logo-title {
  font-size: var(--fs-md);
  font-weight: var(--fw-bold);
  color: var(--c-text-strong);
  letter-spacing: 0.5px;
}
.logo-sub {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  margin-top: var(--space-1);
}
.nav {
  padding: var(--space-2) var(--space-2);
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 7px var(--space-3);
  border-radius: var(--radius-md);
  color: var(--c-text-muted);
  text-decoration: none;
  font-size: var(--fs-base);
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}
.nav-item:hover {
  background: var(--bg-hover);
  color: var(--c-text-strong);
}
.nav-item.active {
  background: var(--bg-active);
  color: var(--c-text-strong);
  font-weight: var(--fw-medium);
}
.nav-idx {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: var(--radius-sm);
  background: var(--bg-active);
  color: var(--c-text-muted);
  font-size: var(--fs-xs);
  flex-shrink: 0;
}
.nav-item.active .nav-idx {
  background: var(--c-accent);
  color: var(--c-text-on-accent);
}
.nav-divider {
  border-top: 1px solid var(--border-soft);
  margin: var(--space-3) var(--space-2) var(--space-2);
}
.nav-section-title {
  padding: 0 var(--space-3) var(--space-1);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.local-data-desc {
  margin: 0 0 var(--space-4);
  color: var(--c-text-muted);
  line-height: 1.6;
}
.local-data-actions {
  display: flex;
  gap: var(--space-2);
}
.nav-hint {
  padding: var(--space-3) var(--space-4);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  border-top: 1px solid var(--border-soft);
}
.topbar {
  background: var(--bg-app);
  border-bottom: 1px solid var(--border-soft);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.page-head {
  min-width: 0;
}
.page-title {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  line-height: var(--lh-tight);
}
.page-subtitle {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.topbar-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}



.main-area {
  padding: var(--space-4) var(--space-5);
  overflow: auto;
}
</style>
