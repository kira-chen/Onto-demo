<script setup>
/**
 * 场景信息（2026-10-20 从原「场景设置」拆出；进入场景包后默认落在这一页）：
 * 场景包的基本信息与操作——简介可改（存本机）、装入并同步、AI 建模、恢复出厂模型（2026-10-20 去掉「清空」）；
 * 以及它包含什么：来源系统与源表（点进「数据接入 · 源数据」看原始数据）、模型里的业务对象。
 * 直接打开某个场景包的地址时，它会成为当前场景（见 router 守卫）。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { EditPen } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { buildMeta } from './sampleData'
import { useMetaStore } from '../stores/meta'
import { useScenarioStore } from '../stores/scenario'
import { syncNowAfterImport } from '../local/scheduler'

const route = useRoute()
const router = useRouter()
const code = computed(() => String(route.params.code || ''))
const metaStore = useMetaStore()
const current = useScenarioStore()

const loading = ref(false)
const busy = ref('')
const scenario = ref(null)
const meta = ref({ systems: [], tables: {}, data: {}, marks: [] })

async function load() {
  loading.value = true
  try {
    const def = await api.getScenario(code.value)
    scenario.value = def
    meta.value = buildMeta(def)
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}
onMounted(load)
watch(code, load)

const systems = computed(() => meta.value.systems)
const tableCount = computed(() => Object.keys(meta.value.data).length)
const recordCount = computed(() => Object.values(meta.value.data).reduce((n, rows) => n + rows.length, 0))
const objectTypes = computed(() => scenario.value?.object_types || [])
const anyEdited = computed(() => Object.values(meta.value.tables).some((t) => t.edited))
const imported = computed(() => scenario.value?.imported === true)

/** 源数据页（可指定先打开哪张表） */
function openTable(id) {
  router.push({ path: `/scenarios/${code.value}/sources`, query: id ? { table: id } : {} })
}

/** 装入、清空、恢复出厂模型之后：本页、当前场景状态与跨页元数据一起刷新 */
async function refreshAll() {
  await Promise.all([load(), current.loadList().catch(() => {}), metaStore.loadAll().catch(() => {})])
  metaStore.bump()
}

async function importIt() {
  busy.value = 'import'
  try {
    const r = await api.importScenario(code.value)
    const sync = syncNowAfterImport()
    ElMessage.success(`已装入：${r.object_types.length} 类业务对象` + (sync ? `，已同步 ${sync.stats.upserted} 条数据` : ''))
    await refreshAll()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    busy.value = ''
  }
}

// ---- 简介：可在本机修改，清空保存即恢复场景包自带的简介 ----
const editingDesc = ref(false)
const descDraft = ref('')
const savingDesc = ref(false)
const descInput = ref(null)
const DESC_MAX = 500

async function startEditDesc() {
  descDraft.value = scenario.value?.description || ''
  editingDesc.value = true
  await nextTick()
  descInput.value?.focus()
}

async function saveDesc() {
  savingDesc.value = true
  try {
    const r = await api.updateScenarioInfo(code.value, { description: descDraft.value })
    scenario.value = { ...scenario.value, description: r.description, description_edited: r.description_edited }
    editingDesc.value = false
    ElMessage.success(r.description_edited ? '简介已保存' : '已恢复场景包自带的简介')
    current.loadList().catch(() => {})
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    savingDesc.value = false
  }
}

async function resetDesc() {
  descDraft.value = ''
  await saveDesc()
}

async function resetModelIt() {
  try {
    await ElMessageBox.confirm(
      '这个场景包的业务对象现在用的是 AI 建模启用的模型。恢复后回到场景包自带的模型；已装入时会先清空当前业务对象（连同同步来的数据、待确认与已确认记录），再按出厂模型重新装入并同步。',
      '恢复出厂模型',
      { type: 'warning', confirmButtonText: '恢复', cancelButtonText: '先不了' }
    )
  } catch {
    return
  }
  busy.value = 'reset-model'
  try {
    const r = await api.resetScenarioModel(code.value)
    if (r.reimported) syncNowAfterImport()
    ElMessage.success('已恢复出厂模型')
    await refreshAll()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    busy.value = ''
  }
}
</script>

<template>
  <div v-loading="loading" class="info-page">
    <!-- 头部：名称、状态、操作 -->
    <div class="head">
      <div class="title-row">
        <h2 class="name">{{ scenario?.name || code }}</h2>
        <code class="code">{{ code }}</code>
        <el-tag v-if="scenario" size="small" type="info" effect="plain">{{ scenario.origin === 'BUILTIN' ? '自带' : '导入的' }}</el-tag>
        <el-tag v-if="scenario" size="small" :type="imported ? 'success' : 'info'" effect="plain">{{ imported ? '已装入' : '未装入' }}</el-tag>
        <el-tag v-if="scenario?.model_override" size="small" type="warning" effect="plain">AI 模型</el-tag>
        <el-tag v-if="anyEdited" size="small" type="warning" effect="plain">源数据在本机改过</el-tag>
      </div>
      <div class="actions">
        <el-button size="small" @click="router.push(`/scenarios/${code}/ai-modeling`)">AI 建模</el-button>
        <el-button v-if="scenario?.model_override" size="small" :loading="busy === 'reset-model'" @click="resetModelIt">恢复出厂模型</el-button>
        <el-button v-if="scenario && !imported" size="small" type="primary" :loading="busy === 'import'" @click="importIt">装入并同步</el-button>
      </div>
    </div>
    <!-- 简介：可修改 -->
    <div v-if="scenario" class="desc-block">
      <template v-if="!editingDesc">
        <p class="desc">
          {{ scenario.description || '还没有简介。' }}
          <a href="#" class="desc-edit" @click.prevent="startEditDesc"><el-icon><EditPen /></el-icon>编辑简介</a>
        </p>
        <div v-if="scenario.description_edited" class="desc-note">
          简介在本机改过 · <a href="#" @click.prevent="resetDesc">恢复自带的简介</a>
        </div>
      </template>
      <template v-else>
        <el-input
          ref="descInput"
          v-model="descDraft"
          type="textarea"
          :autosize="{ minRows: 3, maxRows: 8 }"
          :maxlength="DESC_MAX"
          show-word-limit
          placeholder="用几句话说明这个场景：涉及哪些业务系统、要管哪些对象、想演示什么"
          @keydown.esc="editingDesc = false"
        />
        <div class="desc-actions">
          <span class="desc-hint">清空后保存，会恢复场景包自带的简介</span>
          <el-button size="small" @click="editingDesc = false">取消</el-button>
          <el-button size="small" type="primary" :loading="savingDesc" @click="saveDesc">保存</el-button>
        </div>
      </template>
    </div>

    <el-alert
      v-if="scenario && !imported"
      type="info"
      :closable="false"
      show-icon
      class="tip"
      title="还没装入：点「装入并同步」，按场景包里的模型建好业务对象，并把源数据同步一次。"
    />

    <!-- 概况 -->
    <div class="stats">
      <div class="stat"><span class="num">{{ systems.length }}</span><span class="label">来源系统</span></div>
      <div class="stat link" title="查看源数据" @click="openTable()">
        <span class="num">{{ tableCount }}</span><span class="label">源表</span><span class="go">查看源数据 →</span>
      </div>
      <div class="stat"><span class="num">{{ recordCount }}</span><span class="label">条记录</span></div>
      <div class="stat" :class="{ dim: !imported }"><span class="num">{{ objectTypes.length }}</span><span class="label">类业务对象</span></div>
    </div>

    <!-- 包含什么 -->
    <div class="panels">
      <section class="panel">
        <div class="panel-head">
          <span class="panel-title">来源系统与源表</span>
          <a href="#" class="more" @click.prevent="openTable()">看源数据 →</a>
        </div>
        <div v-for="s in systems" :key="s.code" class="sys">
          <div class="sys-name">{{ s.name }} <span v-if="s.style" class="sys-style">{{ s.style }}</span></div>
          <div class="tables">
            <a v-for="t in s.tables" :key="t" href="#" class="table-chip" @click.prevent="openTable(t)">
              {{ meta.tables[t]?.title || t }}
              <span class="cnt">{{ (meta.data[t] || []).length }}</span>
            </a>
          </div>
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <span class="panel-title">业务对象<span class="panel-sub">{{ scenario?.model_override ? '（AI 建模启用的模型）' : '（场景包自带的模型）' }}</span></span>
          <router-link v-if="imported" to="/modeling" class="more">到业务对象查看 →</router-link>
        </div>
        <div class="objects">
          <div v-for="ot in objectTypes" :key="ot.api_name" class="obj">
            <span class="obj-name">{{ ot.display_name || ot.api_name }}</span>
            <code class="obj-api">{{ ot.api_name }}</code>
            <span class="obj-meta">{{ (ot.properties || []).length }} 个字段</span>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.info-page {
  /* 不限宽：铺满工作区，宽屏右侧不留白 */
  width: 100%;
}
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}
.title-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.name {
  margin: 0;
  font-size: var(--fs-xl);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.code {
  font-family: var(--font-mono);
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.actions {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.desc-block {
  margin-top: var(--space-2);
}
.desc {
  margin: 0;
  font-size: var(--fs-sm);
  line-height: var(--lh-base);
  color: var(--c-text-muted);
}
.desc-edit {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: var(--space-2);
  font-size: var(--fs-xs);
  color: var(--c-accent);
  text-decoration: none;
  white-space: nowrap;
}
.desc-edit:hover {
  text-decoration: underline;
}
.desc-note {
  margin-top: 4px;
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.desc-note a {
  color: var(--c-accent);
  text-decoration: none;
}
.desc-actions {
  margin-top: var(--space-2);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}
.desc-hint {
  margin-right: auto;
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.tip {
  margin-top: var(--space-4);
}
.stats {
  margin-top: var(--space-4);
  display: grid;
  /* auto-fit：有几项就把整行平分几份，不预留空列 */
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: var(--space-3);
}
.stat {
  background: var(--bg-surface);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}
.stat.link {
  cursor: pointer;
}
.stat.link .num {
  color: var(--c-accent);
}
.stat.link .go {
  margin-left: auto;
  font-size: var(--fs-sm);
  color: var(--c-accent);
}
.stat.link:hover {
  border-color: var(--c-accent);
  background: var(--c-accent-fill);
}
.stat.dim {
  border-style: dashed;
}
.stat.dim .num {
  color: var(--c-text-faint);
}
.num {
  font-size: var(--fs-xl);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.label {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.panels {
  margin-top: var(--space-4);
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
  gap: var(--space-4);
}
.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-lg);
  padding: var(--space-4);
}
.panel-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}
.panel-title {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.panel-sub {
  margin-left: var(--space-1);
  font-size: var(--fs-xs);
  font-weight: var(--fw-regular);
  color: var(--c-text-faint);
}
.more {
  font-size: var(--fs-sm);
  color: var(--c-accent);
  text-decoration: none;
  white-space: nowrap;
}
.more:hover {
  text-decoration: underline;
}
.sys + .sys {
  margin-top: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-soft);
}
.sys-name {
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  color: var(--c-text-strong);
}
.sys-style {
  margin-left: var(--space-1);
  font-size: var(--fs-xs);
  font-weight: var(--fw-regular);
  color: var(--c-text-faint);
}
.tables {
  margin-top: var(--space-2);
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.table-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-pill);
  font-size: var(--fs-sm);
  color: var(--c-text);
  text-decoration: none;
}
.table-chip:hover {
  border-color: var(--c-accent);
  color: var(--c-accent);
}
.cnt {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.objects {
  display: flex;
  flex-direction: column;
}
.obj {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--border-soft);
}
.obj:last-child {
  border-bottom: none;
}
.obj-name {
  font-size: var(--fs-sm);
  color: var(--c-text-strong);
}
.obj-api {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.obj-meta {
  margin-left: auto;
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
</style>
