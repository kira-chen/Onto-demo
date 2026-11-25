<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { useScenarioStore } from '../stores/scenario'
import { buildMeta } from '../views/sampleData'
import { relativeTime } from '../utils/format'
import CandidateReview from './CandidateReview.vue'

/**
 * 待处理数据（数据管道第三个页签，2026-11-25 由「错误数据」「不匹配数据」合并）：
 * 没能顺利进系统的数据放在一张表里，按「怎么处理」分两类——
 *   要你认：数据没问题，但认不出属于哪个对象（原不匹配数据），点「去认」在本页逐条认；
 *   等源系统改：数据本身有问题（必填为空、认人用的列为空、多行写得不一样、格式不对），平台上不用操作，源系统改好后下次运行管道自动处理。
 * 「已处理」里是人工认定过的叫法（可改归属 / 撤销）和已关闭的问题。
 *
 * candidates / alerts 由父页面加载（页签上的数字共用）；表名、列名的中文叫法按管道配置与场景包说明推出。
 */
const props = defineProps({
  candidates: { type: Array, default: () => [] },
  alerts: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  /** 只看某类对象（api 名），同步概览点数字时带过来 */
  objectFilter: { type: String, default: '' },
})
const emit = defineEmits(['decided', 'reload', 'go-column', 'update:objectFilter'])

const router = useRouter()
const meta = useMetaStore()
const scenarios = useScenarioStore()

/* ---------------- 表名、列名的中文叫法 ---------------- */
const tableMeta = ref({})
/** 对象类型 id → 管道详情（输入表、各表贡献的列） */
const pipelines = ref({})

async function loadContext() {
  if (!meta.sourceSystems.length) await meta.loadSourceSystems().catch(() => {})
  try {
    if (scenarios.current) tableMeta.value = buildMeta(await api.getScenario(scenarios.current)).tables
  } catch {
    tableMeta.value = {}
  }
  const ids = new Set([...props.candidates.map((c) => c.object_type_id), ...props.alerts.map((a) => a.object_type_id), ...meta.objectTypes.map((t) => t.id)])
  const next = { ...pipelines.value }
  await Promise.all(
    [...ids].filter((id) => id != null && !next[id]).map(async (id) => {
      try {
        next[id] = await api.getPipeline(id)
      } catch {
        /* 没有管道的对象类型：退回到系统名 + 表名 */
      }
    })
  )
  pipelines.value = next
}

const tableOf = (sys, coll) => tableMeta.value[`${sys}_${coll}`]
/** 表的叫法：场景包给了中文表名就用它，没有就用「系统名 · 表名」 */
function tableTitle(sys, coll) {
  const t = tableOf(sys, coll)?.title
  if (t && t !== coll) return t
  const name = meta.sourceSystems.find((s) => s.code === sys)?.name
  return name ? `${name} · ${coll}` : coll || sys
}
const colLabel = (sys, coll, field) => tableOf(sys, coll)?.fields?.find((f) => f.name === field)?.label || ''
const inputOfSystem = (typeId, sys) => pipelines.value[typeId]?.inputs.find((i) => i.system?.code === sys) || null
const mainInput = (typeId) => pipelines.value[typeId]?.inputs.find((i) => i.main) || null
const inputOfColumn = (typeId, propId) => pipelines.value[typeId]?.inputs.find((i) => i.columns.some((c) => c.prop_id === propId)) || null
const inputOfCollection = (typeId, coll) => pipelines.value[typeId]?.inputs.find((i) => i.collection === coll) || null
const titleOfInput = (i, fallback) => (i ? tableTitle(i.system?.code, i.collection) : fallback)

/** 给逐条认人用的叫法 */
const ctx = {
  tableTitle: (c) => {
    const i = inputOfSystem(c.object_type_id, c.alias_system)
    return titleOfInput(i, c.alias_system_name || c.alias_system)
  },
  mainTitle: (c) => {
    const m = mainInput(c.object_type_id)
    return m ? tableTitle(m.system?.code, m.collection) : '本系统'
  },
  fieldLabel: (c, field) => {
    if (c.field_labels?.[field]) return c.field_labels[field]
    const i = inputOfSystem(c.object_type_id, c.alias_system)
    return i ? colLabel(i.system?.code, i.collection, field) : ''
  },
}

/* ---------------- 列表 ---------------- */
const kind = ref('all') // all | match | wait | done
const objectSel = computed({
  get: () => props.objectFilter,
  set: (v) => emit('update:objectFilter', v || ''),
})

function probeValue(c) {
  return c.evidence?.record_value ?? c.alias_value
}
function scorePct(c) {
  const s = c.score ?? c.evidence?.name_sim
  return s == null ? null : Math.round(Number(s) * 100)
}

/** 要你认的一条 → 表格行 */
function matchRow(c) {
  const what = c.object_type?.display_name || '对象'
  const field = c.evidence?.match_field
  const label = (field && ctx.fieldLabel(c, field)) || field || '名称'
  const pct = scorePct(c)
  const top = (c.shortlist || [])[0]
  let problem
  if ((c.shortlist || []).some((r) => r.exact_alias_hit)) {
    const hit = c.shortlist.find((r) => r.exact_alias_hit)
    problem = `可能是「${hit.display}」（别的系统里也这么叫）`
  } else if (c.candidate_ontology_id && pct >= 100) {
    problem = `可能是「${top?.display ?? c.candidate_ontology_id}」（名称一样）`
  } else if (c.candidate_ontology_id) {
    problem = `可能是「${top?.display ?? c.candidate_ontology_id}」（名称 ${pct}% 像）`
  } else {
    problem = `认不出是哪个${what}（最像的只有 ${pct ?? 0}%）`
  }
  return {
    key: 'c' + c.id,
    kind: 'match',
    typeApi: c.object_type?.api_name,
    objName: what,
    table: ctx.tableTitle(c),
    where: `${label}：${probeValue(c)}`,
    problem,
    time: c.created_at,
    cand: c,
  }
}

/** 错误数据的一条 → 表格行 */
function alertRow(a) {
  const typeId = a.object_type_id
  const what = a.object_type?.display_name || '对象'
  const [coll, rowId] = a.source_row ? a.source_row.split(' · ') : [null, null]
  const input = a.property_def_id ? inputOfColumn(typeId, a.property_def_id) : inputOfCollection(typeId, coll)
  const table = titleOfInput(input, coll || '—')
  const colName =
    a.rule === 'KEY_MISSING'
      ? (input && colLabel(input.system?.code, input.collection, a.property?.api_name)) || a.property?.api_name || '认人用的列'
      : a.property?.display_name || a.property?.api_name || '这一列'
  const where = rowId ? `记录编号：${rowId}` : a.ontology_id ? `${what} ${a.ontology_id}` : '—'
  const v = a.raw_value
  const PROBLEM = {
    REQUIRED_MISSING: `「${colName}」必填但为空，这一行没进系统`,
    KEY_MISSING: `「${colName}」为空，认不出是哪个${what}，这一行没进系统`,
    MULTI_VALUE: `几行的「${colName}」不一致：${v}，先空着`,
    TYPE_ERROR: `「${colName}」格式不对：${v}，先空着`,
    CONSTRAINT_VIOLATION: `「${colName}」不符合要求：${v}，先空着`,
  }
  return {
    key: 'a' + a.id,
    kind: a.status === 'OPEN' ? 'wait' : 'done',
    typeApi: a.object_type?.api_name,
    objName: what,
    table,
    where,
    problem: PROBLEM[a.rule] || `${colName}：${v ?? '（空）'}`,
    time: a.created_at,
    alert: a,
  }
}

/* 已处理：人工认定过的叫法 + 已关闭的问题（切到「已处理」时才加载） */
const ledgerRows = ref([])
const closedAlerts = ref([])
const doneLoading = ref(false)
async function loadDone() {
  doneLoading.value = true
  try {
    const all = (await api.listDqAlerts()) || []
    closedAlerts.value = all.filter((a) => a.status !== 'OPEN')
    const rows = []
    for (const t of meta.objectTypes) {
      const list = (await api.identityLedger(t.id, true)) || []
      for (const o of list) {
        for (const al of o.aliases || []) {
          const i = inputOfSystem(t.id, al.alias_system)
          rows.push({
            key: 'l' + al.id,
            kind: 'done',
            typeApi: t.apiName,
            objName: t.displayName,
            table: titleOfInput(i, al.alias_system_name || al.alias_system),
            where: `${(i && colLabel(i.system?.code, i.collection, i.record_key_field)) || i?.record_key_field || '写的是'}：${al.alias_value}`,
            problem: `已认定是「${o.display ?? o.ontology_id}」`,
            time: null,
            alias: al,
            owner: o,
          })
        }
      }
    }
    ledgerRows.value = rows
  } catch {
    /* 拦截器已提示 */
  } finally {
    doneLoading.value = false
  }
}

const matchRows = computed(() => props.candidates.map(matchRow))
const waitRows = computed(() => props.alerts.filter((a) => a.status === 'OPEN').map(alertRow))
const doneRows = computed(() => [...ledgerRows.value, ...closedAlerts.value.map(alertRow)])

const byObject = (rows) => (objectSel.value ? rows.filter((r) => r.typeApi === objectSel.value) : rows)
const counts = computed(() => ({
  match: byObject(matchRows.value).length,
  wait: byObject(waitRows.value).length,
}))
const rows = computed(() => {
  if (kind.value === 'match') return byObject(matchRows.value)
  if (kind.value === 'wait') return byObject(waitRows.value)
  if (kind.value === 'done') return byObject(doneRows.value)
  return byObject([...matchRows.value, ...waitRows.value])
})
/** 有待处理数据的对象，给筛选下拉用 */
const objectOptions = computed(() => {
  const seen = new Map()
  for (const r of [...matchRows.value, ...waitRows.value, ...doneRows.value]) if (r.typeApi && !seen.has(r.typeApi)) seen.set(r.typeApi, r.objName)
  return [...seen].map(([value, label]) => ({ value, label }))
})

watch(kind, (k) => {
  if (k === 'done') loadDone()
})
watch(
  () => [props.candidates.length, props.alerts.length],
  () => loadContext()
)
onMounted(loadContext)

/* ---------------- 去认 ---------------- */
const reviewingId = ref(null)
const reviewList = computed(() => byObject(matchRows.value).map((r) => r.cand))
function startReview(c) {
  reviewingId.value = c.id
}
function onDecided(id) {
  emit('decided', id)
}
function backToList() {
  reviewingId.value = null
  if (kind.value === 'done') loadDone()
}

/* ---------------- 等源系统改：相关设置 ---------------- */
function goColumn(a) {
  emit('go-column', { object: a.object_type_id, column: a.property_def_id })
}
/** 值的要求（值类型）定义在业务对象的字段上 */
function goValueRule(a) {
  router.push({ path: '/modeling', query: { objectTypeId: a.object_type_id, propertyId: a.property_def_id } })
}

/* ---------------- 已认定的叫法：改归属 / 撤销 ---------------- */
function confirmedText(v) {
  if (!v) return ''
  const s = String(v)
  if (s.startsWith('AUTO:')) return '系统自动认定'
  if (s.startsWith('FDE:')) return `${s.slice(4)} 认定`
  if (s.startsWith('USER:')) return `${s.slice(5)} 认定`
  return s
}

async function removeAlias(row) {
  const a = row.alias
  try {
    await ElMessageBox.confirm(
      `撤销后，「${a.alias_value}」不再算作「${row.owner.display ?? row.owner.ontology_id}」，靠它认上的数据会断开；下次整表重拉时，它会重新出现在「要你认」里。`,
      '撤销这次认定',
      { type: 'warning', confirmButtonText: '撤销', cancelButtonText: '不撤销' }
    )
  } catch {
    return
  }
  try {
    await api.deleteAlias(a.id)
    ElMessage.success('已撤销')
    loadDone()
    emit('reload')
  } catch {
    /* 拦截器已提示 */
  }
}

const reassign = ref({ visible: false, alias: null, owner: null, kw: '', results: null, loading: false, target: null, saving: false })
let reassignTimer = null
function openReassign(row) {
  reassign.value = { visible: true, alias: row.alias, owner: row.owner, objName: row.objName, kw: '', results: null, loading: false, target: null, saving: false }
  searchReassign()
}
function searchReassign() {
  clearTimeout(reassignTimer)
  reassignTimer = setTimeout(async () => {
    const r = reassign.value
    if (!r.alias) return
    r.loading = true
    try {
      r.results = await api.searchAliasObjects(r.alias.id, r.kw || '')
    } catch {
      r.results = null
    } finally {
      r.loading = false
    }
  }, 300)
}
const reassignTargetRow = computed(() => (reassign.value.results?.rows || []).find((x) => x.ontology_id === reassign.value.target) || null)
function simText(score) {
  const pct = Math.round(Number(score ?? 0) * 100)
  return pct >= 100 ? '名称一样' : `名称 ${pct}% 像`
}
async function submitReassign() {
  const r = reassign.value
  if (!r.target) return
  r.saving = true
  try {
    await api.reassignAlias(r.alias.id, { ontology_id: r.target, user: '演示用户' })
    ElMessage.success(`「${r.alias.alias_value}」已改为「${reassignTargetRow.value?.display ?? r.target}」`)
    r.visible = false
    loadDone()
    emit('reload')
  } catch {
    /* 拦截器已提示 */
  } finally {
    r.saving = false
  }
}
</script>

<template>
  <div>
    <CandidateReview
      v-if="reviewingId != null"
      :candidates="reviewList"
      :start-id="reviewingId"
      :ctx="ctx"
      @decided="onDecided"
      @back="backToList"
    />

    <template v-else>
      <div class="intro">
        这里是没能顺利进系统的数据，分两种：
        <div><b>要你认</b>：数据本身没问题，但系统认不出它属于哪个对象，需要你指认一下，指认过的以后自动认上。</div>
        <div><b>等源系统改</b>：数据本身有问题，比如该填的没填、同一个对象的几行写得不一样。平台上不用操作，源系统改好后，下次运行管道自动处理。</div>
      </div>

      <div class="toolbar">
        <el-radio-group v-model="kind" size="small">
          <el-radio-button value="all">全部（{{ counts.match + counts.wait }}）</el-radio-button>
          <el-radio-button value="match">要你认（{{ counts.match }}）</el-radio-button>
          <el-radio-button value="wait">等源系统改（{{ counts.wait }}）</el-radio-button>
          <el-radio-button value="done">已处理</el-radio-button>
        </el-radio-group>
        <el-select v-model="objectSel" size="small" clearable placeholder="全部业务对象" style="width: 160px">
          <el-option v-for="o in objectOptions" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
      </div>

      <el-table v-loading="loading || (kind === 'done' && doneLoading)" :data="rows" :row-key="(r) => r.key">
        <el-table-column label="业务对象" width="90">
          <template #default="{ row }">{{ row.objName }}</template>
        </el-table-column>
        <el-table-column label="来源表" width="120" show-overflow-tooltip>
          <template #default="{ row }">{{ row.table }}</template>
        </el-table-column>
        <el-table-column label="数据内容" width="220" show-overflow-tooltip>
          <template #default="{ row }">{{ row.where }}</template>
        </el-table-column>
        <el-table-column label="类型" width="100">
          <template #default="{ row }">
            <el-tag v-if="row.kind === 'match'" size="small" type="warning" effect="plain">要你认</el-tag>
            <el-tag v-else-if="row.kind === 'wait'" size="small" type="info" effect="plain">等源系统改</el-tag>
            <el-tag v-else size="small" type="success" effect="plain">已处理</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="问题" min-width="260" show-overflow-tooltip>
          <template #default="{ row }">{{ row.problem }}</template>
        </el-table-column>
        <el-table-column label="怎么处理" width="290">
          <template #default="{ row }">
            <el-button v-if="row.kind === 'match'" size="small" type="primary" @click="startReview(row.cand)">去认</el-button>

            <template v-else-if="row.kind === 'wait'">
              <span class="dim">源系统改好后自动处理</span>
              <el-button v-if="row.alert.rule === 'REQUIRED_MISSING'" size="small" link type="primary" @click="goColumn(row.alert)">
                这一列不该必填？去改
              </el-button>
              <el-button v-else-if="row.alert.rule === 'CONSTRAINT_VIOLATION'" size="small" link type="primary" @click="goValueRule(row.alert)">
                看看要求是什么
              </el-button>
            </template>

            <template v-else-if="row.alias">
              <span class="dim">{{ confirmedText(row.alias.confirmed_by) }}</span>
              <el-button size="small" link type="primary" @click="openReassign(row)">改成别的</el-button>
              <el-button size="small" link type="danger" @click="removeAlias(row)">撤销</el-button>
            </template>
            <span v-else class="dim">源系统已改好，{{ relativeTime(row.alert.resolved_at) }}自动关闭</span>
          </template>
        </el-table-column>
        <el-table-column label="发现时间" width="90">
          <template #default="{ row }">{{ row.time ? relativeTime(row.time) : '—' }}</template>
        </el-table-column>
        <template #empty>
          <div class="empty-hint">{{ kind === 'done' ? '还没有处理过的数据' : '没有待处理的数据' }}</div>
        </template>
      </el-table>
    </template>

    <!-- 已认定的叫法：改成别的对象 -->
    <el-dialog v-model="reassign.visible" title="改成别的对象" width="620px" destroy-on-close>
      <template v-if="reassign.alias">
        <div class="ra-now">
          {{ reassign.alias.alias_system_name || reassign.alias.alias_system }}里的「<b>{{ reassign.alias.alias_value }}</b>」，
          现在认定为 <b>{{ reassign.owner?.display }}</b>（编号 <code>{{ reassign.owner?.ontology_id }}</code>）。它其实是哪一个？
        </div>
        <el-input
          v-model="reassign.kw"
          placeholder="按名称、编号或别的叫法搜，不填就列出全部"
          clearable
          class="ra-search"
          @input="searchReassign"
        />
        <div v-loading="reassign.loading" class="ra-list">
          <template v-if="reassign.results?.rows?.length">
            <label
              v-for="row in reassign.results.rows"
              :key="row.ontology_id"
              class="ra-opt"
              :class="{ on: reassign.target === row.ontology_id }"
            >
              <input v-model="reassign.target" type="radio" :value="row.ontology_id" />
              <span class="ra-name">{{ row.display }}</span>
              <code class="ra-id">{{ row.ontology_id }}</code>
              <span class="ra-sim">{{ simText(row.score) }}</span>
            </label>
          </template>
          <div v-else-if="!reassign.loading" class="empty-hint">没找到，换个词试试</div>
        </div>
        <div class="ra-note">
          改了之后，靠「{{ reassign.alias.alias_value }}」认上的数据立即改到新的{{ reassign.objName }}上；
          已经写进「{{ reassign.owner?.display }}」的内容不会自动删掉。
        </div>
      </template>
      <template #footer>
        <el-button @click="reassign.visible = false">取消</el-button>
        <el-button type="primary" :disabled="!reassign.target" :loading="reassign.saving" @click="submitReassign">
          {{ reassignTargetRow ? `改成「${reassignTargetRow.display}」` : '请先选一个' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.intro {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  line-height: 1.8;
  margin-bottom: var(--space-3);
}
.intro b {
  color: var(--c-text);
  font-weight: var(--fw-semibold);
}
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}
.dim {
  color: var(--c-text-muted);
  font-size: var(--fs-xs);
  margin-right: 6px;
}
.empty-hint {
  text-align: center;
  color: var(--c-text-muted);
  font-size: var(--fs-sm);
  padding: 18px 0;
}
.ra-now {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  line-height: var(--lh-base);
  margin-bottom: var(--space-3);
}
.ra-now b {
  color: var(--c-text-strong);
}
.ra-search {
  margin-bottom: var(--space-2);
}
.ra-list {
  max-height: 300px;
  min-height: 80px;
  overflow-y: auto;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
}
.ra-opt {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  cursor: pointer;
  border-bottom: 1px solid var(--border-soft);
}
.ra-opt:last-child {
  border-bottom: none;
}
.ra-opt:hover {
  background: var(--bg-hover);
}
.ra-opt.on {
  background: var(--c-accent-soft);
}
.ra-name {
  flex: 1;
  color: var(--c-text-strong);
}
.ra-sim {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.ra-note {
  margin-top: var(--space-3);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  line-height: var(--lh-base);
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  background: var(--bg-sunken);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
}
</style>
