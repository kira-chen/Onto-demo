<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from './api'
import { useMetaStore } from './stores/meta'
import ThemeToggle from './components/ThemeToggle.vue'

const route = useRoute()
const meta = useMetaStore()

const navs = [
  { path: '/sources', label: '数据来源', idx: '1' },
  { path: '/modeling', label: '业务对象', idx: '2' },
  { path: '/identity', label: '身份合并', idx: '3' },
  { path: '/objects', label: '对象查询', idx: '4' },
  { path: '/sync', label: '数据同步', idx: '5' },
]

const pageTitle = computed(() => route.meta.title || '')
const pageSubtitle = computed(() => route.meta.subtitle || '')
const loadingExample = ref(false)
const resetting = ref(false)

// 演示场景（场景包）
const scenarioDialog = ref(false)
const scenarios = ref([])
const scenariosLoading = ref(false)
const importJsonText = ref('')
const importingJson = ref(false)
const importingCode = ref('')

onMounted(() => {
  meta.loadAll().catch(() => {})
})

async function loadExample() {
  loadingExample.value = true
  try {
    await api.loadExample()
    ElMessage.success('演示场景已装入，可以开始体验了')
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
      '清空后，所有业务对象、数据和处理记录都会被删掉，回到刚安装完的状态。这一步没法撤销，确定要清空吗？',
      '清空所有数据',
      { type: 'warning', confirmButtonText: '确定清空', cancelButtonText: '先不了' }
    )
  } catch {
    return
  }
  resetting.value = true
  try {
    await api.resetDemo()
    ElMessage.success('已清空，回到初始状态')
    await meta.loadAll()
    meta.bump()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    resetting.value = false
  }
}

async function openScenarios() {
  scenarioDialog.value = true
  scenariosLoading.value = true
  try {
    scenarios.value = await api.listScenarios()
  } finally {
    scenariosLoading.value = false
  }
}

async function doImportScenario(row) {
  importingCode.value = row.code
  try {
    const r = await api.importScenario(row.code)
    ElMessage.success(`场景「${row.name}」已装入：${(r.object_types || []).join('、')}`)
    scenarios.value = await api.listScenarios()
    await meta.loadAll()
    meta.bump()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    importingCode.value = ''
  }
}

async function doImportJson() {
  let def
  try {
    def = JSON.parse(importJsonText.value)
  } catch {
    ElMessage.error('内容不是合法的 JSON，检查一下复制是否完整')
    return
  }
  importingJson.value = true
  try {
    const r = await api.importScenarioJson(def)
    ElMessage.success(`场景已装入：${(r.object_types || []).join('、')}`)
    importJsonText.value = ''
    scenarios.value = await api.listScenarios()
    await meta.loadAll()
    meta.bump()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    importingJson.value = false
  }
}
</script>

<template>
  <el-container class="app-shell">
    <el-aside width="216px" class="sidebar">
      <div class="logo">
        <div class="logo-title">本体数据层</div>
        <div class="logo-sub">把散在各系统的数据管起来</div>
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
        <div class="nav-divider"></div>
        <div class="nav-section-title">智能工具</div>
        <router-link
          to="/ai-modeling"
          class="nav-item"
          :class="{ active: route.path === '/ai-modeling' || route.path.startsWith('/ai-modeling/') }"
        >
          <span class="nav-idx">✨</span>
          <span>AI 建模</span>
        </router-link>
      </nav>
      <div class="nav-hint">按 1→5 的顺序用，就是一条完整的建设路径</div>
    </el-aside>
    <el-container>
      <el-header class="topbar" height="60px">
        <div class="page-head">
          <div class="page-title">{{ pageTitle }}</div>
          <div v-if="pageSubtitle" class="page-subtitle">{{ pageSubtitle }}</div>
        </div>
        <div class="topbar-actions">
          <el-button text @click="openScenarios">演示场景</el-button>
          <el-button :loading="loadingExample" @click="loadExample">装入示例场景</el-button>
          <el-button type="danger" plain :loading="resetting" @click="resetDemo">清空重来</el-button>
          <ThemeToggle />
        </div>
      </el-header>
      <el-main class="main-area">
        <router-view :key="route.fullPath + '#' + meta.refreshKey" />
      </el-main>
    </el-container>

    <el-dialog v-model="scenarioDialog" title="演示场景" width="720px">
      <p class="scenario-tip">
        一个「场景」就是一整套打包好的演示数据：有哪些业务系统、里面有什么数据、要建哪些业务对象，全都写在一个 JSON 文件里。
        装入即用，不用改任何代码。也可以把 AI 生成的场景 JSON 粘贴到下面直接装入。
      </p>
      <el-table :data="scenarios" v-loading="scenariosLoading" size="small">
        <el-table-column prop="name" label="场景" min-width="140">
          <template #default="{ row }">
            <div>{{ row.name }}</div>
            <div class="scenario-code">{{ row.code }}</div>
          </template>
        </el-table-column>
        <el-table-column prop="description" label="里面有什么" min-width="220" show-overflow-tooltip />
        <el-table-column label="来源" width="80">
          <template #default="{ row }">
            <el-tag size="small" :type="row.origin === 'BUILTIN' ? 'info' : 'success'">
              {{ row.origin === 'BUILTIN' ? '自带' : '导入的' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="规模" width="110">
          <template #default="{ row }">{{ row.source_systems }} 个系统 / {{ row.object_types }} 类对象</template>
        </el-table-column>
        <el-table-column label="操作" width="100">
          <template #default="{ row }">
            <el-tag v-if="row.imported" size="small">已装入</el-tag>
            <el-button v-else size="small" type="primary" :loading="importingCode === row.code"
                       @click="doImportScenario(row)">装入</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-divider content-position="left">粘贴场景 JSON 直接装入</el-divider>
      <el-input v-model="importJsonText" type="textarea" :rows="6"
                placeholder="把 AI 生成的场景 JSON 整段粘贴到这里" />
      <template #footer>
        <el-button @click="scenarioDialog = false">关闭</el-button>
        <el-button type="primary" :disabled="!importJsonText.trim()" :loading="importingJson"
                   @click="doImportJson">装入</el-button>
      </template>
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
.scenario-tip {
  margin: 0 0 var(--space-3);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  line-height: var(--lh-base);
}
.scenario-code {
  font-size: 11px;
  color: var(--c-text-faint);
  font-family: var(--font-mono);
}
</style>
