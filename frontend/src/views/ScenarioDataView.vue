<script setup>
/**
 * 场景包源数据页：把一个场景包里各源系统的原始表摊开看，并可在浏览器里改数据。
 * 从「场景包」列表页点「查看 / 编辑」进入。表与字段从场景包定义里推出来，对任意场景包通用；
 * 个别场景另有手写的增强信息（命名风格、剧情标记、跨系统叫法对照），见 ./sampleData。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { buildMeta, MARK_KINDS } from './sampleData'

const route = useRoute()
const router = useRouter()
const code = computed(() => String(route.params.code || ''))

const loading = ref(false)
const scenario = ref(null)
const meta = ref({ systems: [], tables: {}, data: {}, marks: [] })
const SYSTEMS = computed(() => meta.value.systems)
const TABLES = computed(() => meta.value.tables)
const DATA = computed(() => meta.value.data)
const MARKS = computed(() => meta.value.marks)

const activeTable = ref('')
const showLabels = ref(true)
/** 保存源数据后显示「去重新同步」引导 */
const savedHint = ref(false)
const showMarks = ref(false)
const onlyMarked = ref(false)

async function load(keepTable) {
  loading.value = true
  try {
    const def = await api.getScenario(code.value)
    scenario.value = def
    meta.value = buildMeta(def)
    const ids = Object.keys(meta.value.tables)
    if (!keepTable || !ids.includes(activeTable.value)) {
      activeTable.value = ids.includes('eam_equipments') ? 'eam_equipments' : ids[0] || ''
    }
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}
onMounted(() => load(false))
watch(code, () => load(false))

const totalRows = computed(() => Object.values(DATA.value).reduce((n, rows) => n + rows.length, 0))
const tableDef = computed(() => TABLES.value[activeTable.value] || { fields: [], key: '', title: '', desc: '' })
const activeSystem = computed(() => SYSTEMS.value.find((s) => s.tables.includes(activeTable.value)) || {})

const markIndex = computed(() => {
  const idx = {}
  for (const m of MARKS.value) idx[`${m.table}|${m.key}|${m.field}`] = m
  return idx
})
function markOf(table, row, field) {
  return markIndex.value[`${table}|${row[TABLES.value[table]?.key]}|${field}`]
}
function markCount(table) {
  return MARKS.value.filter((m) => m.table === table).length
}

const PAGE_SIZE = 50
const page = ref(1)
watch([activeTable, onlyMarked], () => (page.value = 1))

const allRows = computed(() => {
  const all = DATA.value[activeTable.value] || []
  if (!showMarks.value || !onlyMarked.value) return all
  const keys = new Set(MARKS.value.filter((m) => m.table === activeTable.value).map((m) => String(m.key)))
  return all.filter((r) => keys.has(String(r[tableDef.value.key])))
})
const rows = computed(() => allRows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE))

const activeKinds = computed(() => {
  const kinds = new Set(MARKS.value.filter((m) => m.table === activeTable.value).map((m) => m.kind))
  return Object.entries(MARK_KINDS).filter(([k]) => kinds.has(k))
})

function isEmpty(v) {
  return v === null || v === undefined || v === ''
}
function cellText(v) {
  return v !== null && typeof v === 'object' ? JSON.stringify(v) : v
}
function enumText(f, v) {
  if (!f.enum || isEmpty(v)) return ''
  const t = f.enum[String(v)]
  return t === undefined || String(t) === String(v) ? '' : t
}
function isUnknownEnum(f, v) {
  return !!f.enum && !isEmpty(v) && f.enum[String(v)] === undefined
}
function epochText(v) {
  const d = new Date(Number(v))
  if (Number.isNaN(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/* ---------------- 编辑源数据（保存在本机浏览器） ---------------- */
const editVisible = ref(false)
const editText = ref('')
const editError = ref('')
const saving = ref(false)
const anyEdited = computed(() => Object.values(TABLES.value).some((t) => t.edited))

function openEdit() {
  editText.value = JSON.stringify(DATA.value[activeTable.value] || [], null, 2)
  editError.value = ''
  editVisible.value = true
}
async function saveEdit() {
  let records
  try {
    records = JSON.parse(editText.value)
  } catch (e) {
    editError.value = 'JSON 格式有误：' + e.message
    return
  }
  saving.value = true
  try {
    const t = tableDef.value
    await api.saveScenarioCollection(code.value, t.sys, t.collection, records)
    editVisible.value = false
    if (scenario.value?.imported) {
      ElMessage({ type: 'success', dangerouslyUseHTMLString: false, message: '已保存。场景已装入过，到「数据接入」重新同步后对象才会更新', duration: 5000 })
      savedHint.value = true
    } else {
      ElMessage.success('已保存')
    }
    await load(true)
  } catch (e) {
    /* 拦截器已提示（主键缺失 / 重复等） */
  } finally {
    saving.value = false
  }
}
async function resetData() {
  try {
    await ElMessageBox.confirm('会丢弃你在本机对这个场景包源数据做的全部修改，恢复成出厂数据。', '恢复出厂数据', {
      type: 'warning',
      confirmButtonText: '恢复',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }
  await api.resetScenarioData(code.value)
  ElMessage.success('已恢复出厂数据')
  await load(true)
}

</script>

<template>
  <div v-loading="loading" class="sample-page">
    <!-- 场景包头部 -->
    <div class="pack-head">
      <a href="#" class="back" @click.prevent="router.push('/scenarios')">← 场景包</a>
      <div class="pack-title">
        {{ scenario?.name || code }}
        <code>{{ code }}</code>
        <el-tag v-if="scenario" size="small" :type="scenario.origin === 'BUILTIN' ? 'info' : 'success'">{{ scenario.origin === 'BUILTIN' ? '自带' : '导入的' }}</el-tag>
        <el-tag v-if="scenario?.imported" size="small">已装入</el-tag>
        <el-tag v-if="anyEdited" size="small" type="warning">源数据在本机改过</el-tag>
      </div>
      <div class="pack-actions">
        <router-link v-if="savedHint" to="/sync" class="sync-hint">源数据改了，去数据接入重新同步 →</router-link>
        <el-button v-if="anyEdited" size="small" @click="resetData">恢复出厂数据</el-button>
      </div>
    </div>

    <!-- 概览 -->
    <div class="overview">
      <div class="stat"><span class="stat-num">{{ SYSTEMS.length }}</span><span class="stat-label">个源系统</span></div>
      <div class="stat"><span class="stat-num">{{ Object.keys(DATA).length }}</span><span class="stat-label">张表</span></div>
      <div class="stat"><span class="stat-num">{{ totalRows }}</span><span class="stat-label">条记录</span></div>
      <div class="stat"><span class="stat-num">{{ (scenario?.object_types || []).length }}</span><span class="stat-label">类业务对象</span></div>
      <div v-if="MARKS.length" class="stat"><span class="stat-num">{{ MARKS.length }}</span><span class="stat-label">处预埋剧情</span></div>
      <div class="overview-note">{{ scenario?.description }}</div>
    </div>

    <!-- 按系统看表：每张源表的原始字段，以及它被本体哪个属性取用 -->
    <div class="tables-layout">
      <aside class="table-nav">
        <div v-for="s in SYSTEMS" :key="s.code" class="sys-group">
          <div class="sys-name">{{ s.name }}</div>
          <div class="sys-style">{{ s.style }}</div>
          <a
            v-for="t in s.tables"
            :key="t"
            href="#"
            class="table-link"
            :class="{ active: activeTable === t }"
            @click.prevent="activeTable = t"
          >
            <span class="table-link-title">{{ TABLES[t].title }}</span>
            <span class="table-link-meta">
              <span v-if="markCount(t)" class="dot" :title="`${markCount(t)} 处预埋剧情`"></span>
              {{ (DATA[t] || []).length }}
            </span>
          </a>
        </div>
      </aside>

      <section class="table-main">
        <div class="table-head">
          <div>
            <div class="table-title">
              {{ tableDef.title }}
              <code class="file-name">{{ tableDef.sys }} / {{ tableDef.collection }}</code>
              <el-tag v-if="tableDef.edited" size="small" type="warning">本机改过</el-tag>
            </div>
            <div class="table-desc">{{ tableDef.desc }}</div>
          </div>
          <div class="table-tools">
            <el-checkbox v-model="showLabels">显示中文含义</el-checkbox>
            <el-checkbox v-if="MARKS.length" v-model="showMarks">标出预埋剧情</el-checkbox>
            <el-checkbox v-if="MARKS.length && showMarks" v-model="onlyMarked" :disabled="!markCount(activeTable)">只看预埋剧情的行</el-checkbox>
            <el-button size="small" @click="openEdit">编辑这张表</el-button>
          </div>
        </div>

        <div class="sys-facts">
          <span class="fact"><b>来源系统</b>{{ activeSystem.name }}</span>
          <span v-if="activeSystem.style" class="fact"><b>命名风格</b>{{ activeSystem.style }}</span>
          <span v-if="activeSystem.idHint" class="fact"><b>设备标识</b>{{ activeSystem.idHint }}</span>
          <span v-if="activeSystem.timeHint" class="fact"><b>时间格式</b>{{ activeSystem.timeHint }}</span>
          <span class="fact"><b>主键</b><code>{{ tableDef.key }}</code></span>
          <span class="fact"><b>记录数</b>{{ allRows.length }}</span>
        </div>

        <div class="grid-wrap">
          <table class="grid">
            <thead>
              <tr>
                <th v-for="f in tableDef.fields" :key="f.name" :class="{ wide: f.wide }">
                  <div class="th-name">
                    {{ f.name }}
                    <span v-if="f.name === tableDef.key" class="th-tag key">主键</span>
                    <span v-if="f.evidence" class="th-tag ev" title="跨系统认出同一台设备的线索">归户线索</span>
                    <span v-if="f.sensitive" class="th-tag sens" title="对低许可级角色脱敏">敏感</span>
                  </div>
                  <div v-if="showLabels" class="th-label">{{ f.label || '—' }}</div>
                  <div v-if="showLabels && f.mappedTo.length" class="th-map" :title="'本体里取用这个字段的属性：' + f.mappedTo.join('、')">→ {{ f.mappedTo[0] }}<template v-if="f.mappedTo.length > 1"> 等 {{ f.mappedTo.length }} 处</template></div>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(r, i) in rows" :key="i">
                <td
                  v-for="f in tableDef.fields"
                  :key="f.name"
                  :class="[{ mono: f.mono, wide: f.wide }, showMarks && markOf(activeTable, r, f.name) ? 'marked kind-' + markOf(activeTable, r, f.name).kind : '']"
                >
                  <el-tooltip
                    :disabled="!showMarks || !markOf(activeTable, r, f.name)"
                    placement="top"
                    :show-after="120"
                    popper-class="mark-tip"
                  >
                    <template #content>
                      <div class="tip-kind">{{ MARK_KINDS[markOf(activeTable, r, f.name)?.kind]?.label }}</div>
                      <div>{{ markOf(activeTable, r, f.name)?.note }}</div>
                    </template>
                    <span class="cell">
                      <span v-if="isEmpty(r[f.name])" class="empty">{{ r[f.name] === '' ? '（空串）' : 'null' }}</span>
                      <template v-else>{{ cellText(r[f.name]) }}</template>
                      <span v-if="enumText(f, r[f.name])" class="enum">{{ enumText(f, r[f.name]) }}</span>
                      <span v-else-if="isUnknownEnum(f, r[f.name])" class="enum unknown">码表外</span>
                      <span v-if="f.time === 'epoch' && !isEmpty(r[f.name])" class="enum">{{ epochText(r[f.name]) }}</span>
                    </span>
                  </el-tooltip>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <el-pagination
          v-if="allRows.length > PAGE_SIZE"
          v-model:current-page="page"
          class="pager"
          small
          background
          layout="prev, pager, next, total"
          :page-size="PAGE_SIZE"
          :total="allRows.length"
        />

        <div v-if="showMarks && activeKinds.length" class="legend">
          <span class="legend-title">高亮单元格（悬停看说明）：</span>
          <span v-for="[k, def] in activeKinds" :key="k" class="legend-item">
            <span class="swatch" :class="'kind-' + k"></span><b>{{ def.label }}</b>{{ def.desc }}
          </span>
        </div>
      </section>
    </div>

    <el-dialog v-model="editVisible" :title="`编辑源数据 — ${tableDef.title}`" width="780px" top="6vh">
      <p class="edit-tip">
        直接改下面的 JSON（对象数组）。保存后只存在这台电脑的浏览器里，不会改动项目文件；主键 <code>{{ tableDef.key }}</code> 不能缺、不能重复。
        改完后重新跑相关同步任务，本体里的对象才会跟着变。
      </p>
      <el-input v-model="editText" type="textarea" :rows="22" class="edit-area" spellcheck="false" />
      <div v-if="editError" class="edit-error">{{ editError }}</div>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.pack-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
}
.back {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  text-decoration: none;
}
.back:hover {
  color: var(--c-accent);
}
.pack-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.pack-actions {
  margin-left: auto;
}
.th-map {
  margin-top: 1px;
  font-family: var(--font-sans);
  font-size: 11px;
  color: var(--c-success);
  white-space: nowrap;
}
.pager {
  margin-top: var(--space-3);
  justify-content: flex-end;
}
.edit-tip {
  margin: 0 0 var(--space-3);
  font-size: var(--fs-sm);
  line-height: var(--lh-base);
  color: var(--c-text-muted);
}
.edit-area :deep(textarea) {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  line-height: 1.5;
}
.edit-error {
  margin-top: var(--space-2);
  font-size: var(--fs-sm);
  color: var(--c-danger);
}
.sample-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.empty {
  color: var(--c-text-faint);
  font-style: italic;
}

/* 概览 */
.overview {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-5);
  padding: var(--space-4) var(--space-5);
  background: var(--bg-sunken);
  border-radius: var(--radius-lg);
}
.stat {
  display: flex;
  align-items: baseline;
  gap: var(--space-1);
}
.stat-num {
  font-size: var(--fs-xl);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  font-variant-numeric: tabular-nums;
}
.stat-label {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.overview-note {
  flex: 1 1 320px;
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  line-height: var(--lh-base);
}
.view-tabs :deep(.el-tabs__header) {
  margin-bottom: 0;
}

/* 视角一 */
.tables-layout {
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr);
  gap: var(--space-5);
  align-items: start;
}
.table-nav {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  position: sticky;
  top: 0;
}
.sys-name {
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.sys-style {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  margin-bottom: var(--space-1);
}
.table-link {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-2);
  padding: 6px var(--space-2);
  border-radius: var(--radius-sm);
  font-size: var(--fs-sm);
  color: var(--c-text);
  text-decoration: none;
}
.table-link:hover {
  background: var(--bg-hover);
}
.table-link.active {
  background: var(--bg-selected);
  color: var(--c-text-strong);
  font-weight: var(--fw-medium);
}
.table-link-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  font-variant-numeric: tabular-nums;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--c-warning);
}
.table-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--space-4);
  flex-wrap: wrap;
}
.table-title {
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.file-name {
  margin-left: var(--space-2);
  font-weight: var(--fw-regular);
}
.table-desc {
  margin-top: var(--space-1);
  max-width: 68ch;
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  line-height: var(--lh-base);
}
.table-tools {
  display: flex;
  align-items: center;
  gap: var(--space-4);
}
.sys-facts {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-5);
  margin: var(--space-3) 0;
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.fact b {
  margin-right: 6px;
  font-weight: var(--fw-medium);
  color: var(--c-text-faint);
}
.grid-wrap {
  overflow-x: auto;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
}
.grid {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-sm);
}
.grid th,
.grid td {
  padding: 7px 10px;
  text-align: left;
  white-space: nowrap;
  border-bottom: 1px solid var(--border-soft);
}
.grid th {
  position: sticky;
  top: 0;
  background: var(--bg-sunken);
  vertical-align: top;
  font-weight: var(--fw-regular);
}
.grid tbody tr:last-child td {
  border-bottom: none;
}
.grid tbody tr:hover td {
  background: var(--bg-hover);
}
.grid .wide {
  white-space: normal;
  min-width: 240px;
}
.th-name {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.th-label {
  margin-top: 2px;
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.th-tag {
  margin-left: 4px;
  padding: 0 5px;
  border-radius: var(--radius-xs);
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: var(--fw-regular);
}
.th-tag.key {
  background: var(--bg-active);
  color: var(--c-text-muted);
}
.th-tag.ev {
  background: var(--c-accent-soft);
  color: var(--c-success);
}
.th-tag.sens {
  background: var(--c-danger-soft);
  color: var(--c-danger);
}
.enum {
  margin-left: 6px;
  font-family: var(--font-sans);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.enum.unknown {
  color: var(--c-danger);
}
td.marked {
  cursor: help;
  box-shadow: inset 2px 0 0 var(--mark-color);
  background: var(--mark-bg);
}
.kind-dq {
  --mark-color: var(--c-danger);
  --mark-bg: var(--c-danger-soft);
}
.kind-norm {
  --mark-color: var(--c-warning);
  --mark-bg: var(--c-warning-soft);
}
.kind-identity {
  --mark-color: var(--c-accent);
  --mark-bg: var(--c-accent-soft);
}
.kind-virtual {
  --mark-color: #6b7fd7;
  --mark-bg: rgba(107, 127, 215, 0.14);
}
.kind-alert {
  --mark-color: #b4579a;
  --mark-bg: rgba(180, 87, 154, 0.12);
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-5);
  margin-top: var(--space-3);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.legend-title {
  color: var(--c-text-faint);
}
.legend-item b {
  margin: 0 6px 0 0;
  font-weight: var(--fw-medium);
  color: var(--c-text);
}
.swatch {
  display: inline-block;
  width: 10px;
  height: 10px;
  margin-right: 6px;
  border-radius: 2px;
  background: var(--mark-bg);
  box-shadow: inset 2px 0 0 var(--mark-color);
  vertical-align: -1px;
}

/* 视角二 */
.sync-hint {
  font-size: var(--fs-xs);
  color: var(--c-accent);
  margin-right: var(--space-3);
}
</style>

<style>
.mark-tip {
  max-width: 320px;
  line-height: 1.6;
}
.mark-tip .tip-kind {
  margin-bottom: 2px;
  font-weight: 600;
}
</style>
