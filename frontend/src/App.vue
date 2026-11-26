<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useMetaStore } from './stores/meta'
import { useScenarioStore } from './stores/scenario'
import { useTodoStore } from './stores/todo'
import * as api from './api'
import { onSyncState, syncNowAfterImport } from './local/scheduler'
import ThemeToggle from './components/ThemeToggle.vue'
import ZiloLogo from './components/ZiloLogo.vue'
import { USE_LOCAL } from './api/http'
import { clearAllLocalState, exportAllLocalState } from './local/persist'

const route = useRoute()
const router = useRouter()
const meta = useMetaStore()
const scenarios = useScenarioStore()
const todoStore = useTodoStore()

/**
 * 侧边栏分组（2026-10-21 用户定）：语义数据 → 场景函数 → AI 工作流 → 自动化 → 对话。
 *   访问先到入口页（场景包卡片，不带侧栏）→ 进入一个场景包后才有本侧栏，最上面是「场景信息」（不属于分组）。
 *   - 语义数据（2026-11-26 按业务用户视角）：对象查询 / 业务对象 / 数据管道 / 同步概览 / 数据问题
 *   - 场景函数：函数（算）/ 动作（做）/ 情景模拟（先在沙箱里试，T5，2026-10-21）
 *   - AI 工作流：参照天机 AIP 工作流（可视化编排数据、大模型、函数、动作），尚无页面，暂不显示
 *   - 自动化：T4 自动化规则（2026-10-21 上线）：待办（带未处理数角标）/ 规则
 *   - 对话：AI 问答
 * 只显示有页面的分组；分组标题与菜单项都不带序号（2026-10-21 去掉菜单项左侧的数字标号）。
 * item.path 走路由；item.action 触发本页动作（本地数据对话框）。
 */
const navSections = computed(() => [
  {
    // 不写分组标题：上方已标着「当前场景」
    title: '',
    items: [{ path: scenarios.current ? `/scenarios/${scenarios.current}` : '/', label: '场景信息' }],
  },
  {
    title: '语义数据',
    items: [
      { path: '/objects', label: '对象查询' },
      { path: '/business-objects', label: '业务对象' },
      { path: '/pipelines', label: '数据管道' },
      { path: '/sync-overview', label: '同步概览' },
      { path: '/data-issues', label: '数据问题' },
    ],
  },
  {
    title: '场景函数',
    items: [
      { path: '/functions', label: '函数' },
      { path: '/actions', label: '动作' },
      { path: '/simulations', label: '情景模拟' },
    ],
  },
  {
    title: '自动化',
    items: [
      { path: '/todos', label: '待办', badge: todoStore.open },
      { path: '/automations', label: '规则' },
    ],
  },
  {
    title: '对话',
    items: [{ path: '/playground', label: 'AI 问答' }],
  },
  {
    title: '其他',
    items: [{ action: 'localData', label: '本地数据' }],
  },
])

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

// ---- 当前场景包（2026-10-20：先选场景包，后续页面只显示它的内容；只过滤显示，不隔离数据） ----
const loadingScenario = ref(false)

/** 入口页（场景包卡片）不带侧栏 */
const isPortal = computed(() => route.meta.portal === true)

// 当前场景变了（入口页进入、或直接打开别的场景包地址）：跨页元数据按新场景重新加载
watch(
  () => scenarios.current,
  () => {
    meta.loadAll().catch(() => {})
    scenarios.loadList().catch(() => {})
    todoStore.refresh()
  }
)

// 待办角标：切页面时、同步后自动化规则跑完时刷新（入口页没有侧栏，不取）
watch(
  () => route.path,
  () => {
    if (!isPortal.value && scenarios.current) todoStore.refresh()
  }
)
let lastAutomationAt = null
onSyncState((s) => {
  const at = s.lastAutomation?.at ?? null
  if (at && at !== lastAutomationAt) {
    lastAutomationAt = at
    if (scenarios.current) todoStore.refresh()
  }
})

/** 当前场景包还没装入：一键装入并首次同步 */
async function importCurrent() {
  const row = scenarios.currentRow
  if (!row) return
  loadingScenario.value = true
  try {
    await api.importScenario(row.code)
    const sync = syncNowAfterImport()
    await Promise.all([scenarios.loadList(), meta.loadAll()])
    meta.bump()
    ElMessage.success(`已装入「${row.name}」` + (sync ? `，已同步 ${sync.stats.upserted} 条数据` : ''))
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loadingScenario.value = false
  }
}

const pageTitle = computed(() => route.meta.title || '')
const pageSubtitle = computed(() => route.meta.subtitle || '')
onMounted(() => {
  meta.loadAll().catch(() => {})
  scenarios.loadList().catch(() => {})
})
</script>

<template>
  <router-view v-if="isPortal" />
  <el-container v-else class="app-shell">
    <el-aside width="216px" class="sidebar">
      <router-link to="/" class="logo" title="返回场景包">
        <ZiloLogo :size="30" tagline="把各系统的数据，组织成可信的业务对象" />
      </router-link>
      <!-- 当前场景包：进入后所有配置都在它里面完成；换场景回入口页 -->
      <div class="scenario-cur">
        <div class="sc-label">当前场景</div>
        <div class="sc-name" :title="scenarios.currentRow?.name">{{ scenarios.currentRow?.name || scenarios.current }}</div>
        <div class="sc-meta">
          <el-tag size="small" :type="scenarios.currentRow?.imported ? 'success' : 'info'" effect="plain">
            {{ scenarios.currentRow?.imported ? '已装入' : '未装入' }}
          </el-tag>
          <router-link to="/" class="sc-back">← 返回场景包</router-link>
        </div>
      </div>
      <nav class="nav">
        <template v-for="(sec, si) in navSections" :key="sec.title || 'scenario'">
          <div v-if="si > 0" class="nav-divider"></div>
          <div v-if="sec.title" class="nav-section-title">{{ sec.title }}</div>
          <template v-for="n in sec.items" :key="n.path || n.action">
            <router-link
              v-if="n.path"
              :to="n.path"
              class="nav-item"
              :class="{ active: route.path === n.path || route.path.startsWith(n.path + '/') }"
            >
              <span>{{ n.label }}</span>
              <span v-if="n.badge" class="nav-badge">{{ n.badge > 99 ? '99+' : n.badge }}</span>
            </router-link>
            <a v-else class="nav-item" href="#" @click.prevent="onNavAction(n.action)">
              <span>{{ n.label }}</span>
            </a>
          </template>
        </template>
      </nav>
      <div class="nav-hint">装入（或 AI 建模）→ 数据自动接入 → 处理待确认 → 查对象、算函数、做动作，或直接问 AI</div>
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
        <el-alert
          v-if="scenarios.currentRow && !scenarios.currentRow.imported && !route.path.startsWith('/scenarios')"
          type="warning"
          :closable="false"
          show-icon
          class="not-imported"
        >
          <template #title>
            当前场景「{{ scenarios.currentRow.name }}」还没装入，页面里暂时没有内容。
            <el-button size="small" type="primary" :loading="loadingScenario" class="ni-btn" @click="importCurrent">装入并同步</el-button>
          </template>
        </el-alert>
        <router-view :key="route.fullPath + '#' + meta.refreshKey + '#' + scenarios.current" />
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
  display: block;
  padding: var(--space-5) var(--space-4) var(--space-4);
  text-decoration: none;
}
.scenario-cur {
  margin: 0 var(--space-3) var(--space-3);
  padding: var(--space-3);
  background: var(--bg-surface);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
}
.sc-label {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.sc-name {
  margin-top: 2px;
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sc-meta {
  margin-top: var(--space-2);
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.sc-back {
  font-size: var(--fs-xs);
  color: var(--c-accent);
  text-decoration: none;
}
.sc-back:hover {
  text-decoration: underline;
}
.not-imported {
  margin-bottom: var(--space-3);
}
.ni-btn {
  margin-left: var(--space-3);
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
.nav-badge {
  margin-left: auto;
  min-width: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--c-danger);
  color: #fff;
  font-size: 11px;
  font-weight: var(--fw-semibold);
  line-height: 18px;
  text-align: center;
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
