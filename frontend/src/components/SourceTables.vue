<script setup>
/**
 * 场景包源数据浏览（2026-11-24 起在「场景信息 → 源数据」页）：
 * 把各源系统的原始表摊开看，字段旁标出中文含义与被本体哪个属性取用；可只看预埋剧情所在的行。
 * 2026-11-24 简化：中文含义固定显示，去掉「标出预埋剧情」与「编辑这张表」（本机已改过的数据仍可恢复出厂）。
 * 表与字段从场景包定义里推出来，对任意场景包通用；个别场景另有手写的增强信息（命名风格、剧情标记、
 * 跨系统叫法对照），见 views/sampleData。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { buildMeta } from '../views/sampleData'

const props = defineProps({
  /** 场景包编号 */
  code: { type: String, required: true },
  /** 打开时先选中的表（sys/collection 或表 id），可空 */
  initialTable: { type: String, default: '' },
})
const code = computed(() => props.code)

const loading = ref(false)
const scenario = ref(null)
const meta = ref({ systems: [], tables: {}, data: {}, marks: [] })
const SYSTEMS = computed(() => meta.value.systems)
const TABLES = computed(() => meta.value.tables)
const DATA = computed(() => meta.value.data)
const MARKS = computed(() => meta.value.marks)

const activeTable = ref('')
const onlyMarked = ref(false)

async function load(keepTable) {
  loading.value = true
  try {
    const def = await api.getScenario(code.value)
    scenario.value = def
    meta.value = buildMeta(def)
    const ids = Object.keys(meta.value.tables)
    if (!keepTable || !ids.includes(activeTable.value)) {
      const wanted = props.initialTable
        ? ids.find((id) => id === props.initialTable || `${meta.value.tables[id].sys}/${meta.value.tables[id].collection}` === props.initialTable)
        : null
      activeTable.value = wanted || ids[0] || ''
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

function markCount(table) {
  return MARKS.value.filter((m) => m.table === table).length
}

const PAGE_SIZE = 50
const page = ref(1)
watch([activeTable, onlyMarked], () => (page.value = 1))

const allRows = computed(() => {
  const all = DATA.value[activeTable.value] || []
  if (!onlyMarked.value) return all
  const keys = new Set(MARKS.value.filter((m) => m.table === activeTable.value).map((m) => String(m.key)))
  return all.filter((r) => keys.has(String(r[tableDef.value.key])))
})
const rows = computed(() => allRows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE))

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

/* ---------------- 本机改过的源数据：恢复出厂 ---------------- */
const anyEdited = computed(() => Object.values(TABLES.value).some((t) => t.edited))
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
    <!-- 源数据概况与本机修改 -->
    <div class="src-bar">
      <div class="src-facts">
        <span><b>{{ SYSTEMS.length }}</b> 个源系统</span>
        <span><b>{{ Object.keys(DATA).length }}</b> 张表</span>
        <span><b>{{ totalRows }}</b> 条记录</span>
        <span v-if="MARKS.length"><b>{{ MARKS.length }}</b> 处预埋剧情</span>
        <el-tag v-if="anyEdited" size="small" type="warning">源数据在本机改过</el-tag>
      </div>
      <div class="src-actions">
        <el-button v-if="anyEdited" size="small" @click="resetData">恢复出厂数据</el-button>
      </div>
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
            <el-checkbox v-if="MARKS.length" v-model="onlyMarked" :disabled="!markCount(activeTable)">只看预埋剧情的行</el-checkbox>
          </div>
        </div>

        <div class="sys-facts">
          <span class="fact"><b>来源系统</b>{{ activeSystem.name }}</span>
          <span v-if="activeSystem.style" class="fact"><b>命名风格</b>{{ activeSystem.style }}</span>
          <span v-if="activeSystem.idHint" class="fact"><b>对象标识</b>{{ activeSystem.idHint }}</span>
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
                    <span v-if="f.evidence" class="th-tag ev" title="跨系统认出同一个对象的线索">归户线索</span>
                    <span v-if="f.sensitive" class="th-tag sens" title="对低许可级角色脱敏">敏感</span>
                  </div>
                  <div class="th-label">{{ f.label || '—' }}</div>
                  <div v-if="f.mappedTo.length" class="th-map" :title="'本体里取用这个字段的属性：' + f.mappedTo.join('、')">→ {{ f.mappedTo[0] }}<template v-if="f.mappedTo.length > 1"> 等 {{ f.mappedTo.length }} 处</template></div>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(r, i) in rows" :key="i">
                <td v-for="f in tableDef.fields" :key="f.name" :class="{ mono: f.mono, wide: f.wide }">
                  <span class="cell">
                      <span v-if="isEmpty(r[f.name])" class="empty">{{ r[f.name] === '' ? '（空串）' : 'null' }}</span>
                      <template v-else>{{ cellText(r[f.name]) }}</template>
                      <span v-if="enumText(f, r[f.name])" class="enum">{{ enumText(f, r[f.name]) }}</span>
                      <span v-else-if="isUnknownEnum(f, r[f.name])" class="enum unknown">码表外</span>
                      <span v-if="f.time === 'epoch' && !isEmpty(r[f.name])" class="enum">{{ epochText(r[f.name]) }}</span>
                  </span>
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

      </section>
    </div>

  </div>
</template>

<style scoped>
.src-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
  margin-bottom: var(--space-3);
}
.src-facts {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.src-facts b {
  color: var(--c-text-strong);
  font-weight: var(--fw-semibold);
}
.src-actions {
  display: flex;
  align-items: center;
  gap: var(--space-3);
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
</style>

