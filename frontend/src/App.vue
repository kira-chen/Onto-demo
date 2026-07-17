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

// 场景包管理
const scenarioDialog = ref(false)
const scenarios = ref([])
const scenariosLoading = ref(false)
const importJsonText = ref('')
const importingJson = ref(false)
const importingCode = ref('')

onMounted(() => {
  meta.loadAll().catch(() => {})
})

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
    ElMessage.success(`场景「${row.name}」已导入：${(r.object_types || []).join('、')}`)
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
    ElMessage.error('不是合法的 JSON')
    return
  }
  importingJson.value = true
  try {
    const r = await api.importScenarioJson(def)
    ElMessage.success(`场景包已导入：${(r.object_types || []).join('、')}`)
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
          <el-button type="primary" plain @click="openScenarios">场景包</el-button>
          <el-button :loading="loadingExample" @click="loadExample">加载示例模型</el-button>
          <el-button type="danger" plain :loading="resetting" @click="resetDemo">复位演示数据</el-button>
        </div>
      </el-header>
      <el-main class="main-area">
        <router-view :key="route.fullPath + '#' + meta.refreshKey" />
      </el-main>
    </el-container>

    <el-dialog v-model="scenarioDialog" title="场景包管理" width="720px">
      <p class="scenario-tip">
        系统功能与业务场景解耦：源系统、集合数据、本体模型、同步任务全部由「场景包」JSON 声明式描述，导入即配入系统。
        AI 可从原始场景数据自动生成场景包（规范见 docs/design/场景包规范.md）。
      </p>
      <el-table :data="scenarios" v-loading="scenariosLoading" size="small">
        <el-table-column prop="name" label="场景" min-width="140">
          <template #default="{ row }">
            <div>{{ row.name }}</div>
            <div class="scenario-code">{{ row.code }}</div>
          </template>
        </el-table-column>
        <el-table-column prop="description" label="说明" min-width="220" show-overflow-tooltip />
        <el-table-column label="来源" width="80">
          <template #default="{ row }">
            <el-tag size="small" :type="row.origin === 'BUILTIN' ? 'info' : 'success'">
              {{ row.origin === 'BUILTIN' ? '内置' : '导入' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="规模" width="110">
          <template #default="{ row }">{{ row.source_systems }} 源 / {{ row.object_types }} 对象</template>
        </el-table-column>
        <el-table-column label="操作" width="100">
          <template #default="{ row }">
            <el-tag v-if="row.imported" size="small">已导入</el-tag>
            <el-button v-else size="small" type="primary" :loading="importingCode === row.code"
                       @click="doImportScenario(row)">导入</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-divider content-position="left">粘贴场景包 JSON 导入（集合记录需内联 records）</el-divider>
      <el-input v-model="importJsonText" type="textarea" :rows="6"
                placeholder='{"code":"...","name":"...","source_systems":[...],"object_types":[...],"sync_tasks":[...]}' />
      <template #footer>
        <el-button @click="scenarioDialog = false">关闭</el-button>
        <el-button type="primary" :disabled="!importJsonText.trim()" :loading="importingJson"
                   @click="doImportJson">导入 JSON</el-button>
      </template>
    </el-dialog>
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
.scenario-tip {
  margin: 0 0 12px;
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
.scenario-code {
  font-size: 11px;
  color: #909399;
  font-family: monospace;
}
</style>
