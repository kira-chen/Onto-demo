<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { relativeTime } from '../utils/format'
import CandidateReview from './CandidateReview.vue'
import { usePipelineLabels } from './usePipelineLabels'

/**
 * 待确认解析结果（数据管道页签）：实体解析时规则认不准的记录，属于哪个业务对象要人确认。
 *   待确认：点「去认」在本页逐条确认（CandidateReview），确认完自动到下一条；
 *   已确认：人工确认过的写法，认错了可以撤销——撤销后这个写法立刻回到待确认，重新认。
 */
const props = defineProps({
  candidates: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  /** 只看某类业务对象（api 名） */
  objectFilter: { type: String, default: '' },
})
const emit = defineEmits(['decided', 'reload', 'update:objectFilter'])

const meta = useMetaStore()
const L = usePipelineLabels()
const load = () => L.load([...props.candidates.map((c) => c.object_type_id), ...meta.objectTypes.map((t) => t.id)])
onMounted(load)
watch(() => props.candidates.length, load)

const fieldLabelOf = (typeId, sys, field) => {
  const i = L.inputOfSystem(typeId, sys)
  return i ? L.colLabel(i.system?.code, i.collection, field) : ''
}

/** 给逐条确认用的叫法与规则 */
const ctx = {
  tableTitle: (c) => L.titleOfInput(L.inputOfSystem(c.object_type_id, c.alias_system), c.alias_system_name || c.alias_system),
  mainTitle: (c) => L.titleOfInput(L.mainInput(c.object_type_id), '本系统'),
  fieldLabel: (c, field) => c.field_labels?.[field] || fieldLabelOf(c.object_type_id, c.alias_system, field),
  propLabel: (c, api) => L.columnsOf(c.object_type_id).find((x) => x.api === api)?.label || '',
  propLabels: (c) => L.columnsOf(c.object_type_id),
  identity: (c) => L.identityOf(c.object_type_id),
}

const view = ref('pending') // pending | confirmed
const objectSel = computed({
  get: () => props.objectFilter,
  set: (v) => emit('update:objectFilter', v || ''),
})

const probeValue = (c) => c.evidence?.record_value ?? c.alias_value
function scorePct(c) {
  const s = c.score ?? c.evidence?.name_sim
  return s == null ? null : Math.round(Number(s) * 100)
}

function toRow(c) {
  const what = c.object_type?.display_name || '对象'
  const field = c.evidence?.match_field
  const label = (field && ctx.fieldLabel(c, field)) || field || '名称'
  const pct = scorePct(c)
  const top = (c.shortlist || [])[0]
  const hit = (c.shortlist || []).find((r) => r.exact_alias_hit)
  let problem
  if (hit) problem = `可能是「${hit.display}」（别的系统里也这么叫）`
  else if (c.candidate_ontology_id && pct >= 100) problem = `可能是「${top?.display ?? c.candidate_ontology_id}」（名称一样）`
  else if (c.candidate_ontology_id) problem = `可能是「${top?.display ?? c.candidate_ontology_id}」（名称 ${pct}% 像）`
  else problem = `认不出是哪个${what}（最像的只有 ${pct ?? 0}%）`
  return {
    key: c.id,
    typeApi: c.object_type?.api_name,
    objName: what,
    table: ctx.tableTitle(c),
    where: `${label}：${probeValue(c)}`,
    problem,
    time: c.created_at,
    cand: c,
  }
}

/* ---------------- 已确认：人工确认过的写法 ---------------- */
const confirmed = ref([])
const confirmedLoading = ref(false)
function whoText(v) {
  const s = String(v || '')
  const i = s.indexOf(':')
  return i >= 0 ? s.slice(i + 1) : s
}
async function loadConfirmed() {
  confirmedLoading.value = true
  try {
    const rows = []
    for (const t of meta.objectTypes) {
      const list = (await api.identityLedger(t.id, true)) || []
      for (const o of list) {
        for (const al of o.aliases || []) {
          const i = L.inputOfSystem(t.id, al.alias_system)
          const label = (i && L.colLabel(i.system?.code, i.collection, i.record_key_field)) || i?.record_key_field || '写法'
          rows.push({
            key: al.id,
            typeApi: t.apiName,
            objName: t.displayName,
            table: L.titleOfInput(i, al.alias_system_name || al.alias_system),
            where: `${label}：${al.alias_value}`,
            target: `${o.display ?? o.ontology_id}（${o.ontology_id}）`,
            who: whoText(al.confirmed_by),
            alias: al,
          })
        }
      }
    }
    confirmed.value = rows
  } catch {
    /* 拦截器已提示 */
  } finally {
    confirmedLoading.value = false
  }
}
watch(view, (v) => v === 'confirmed' && loadConfirmed())

async function undo(row) {
  try {
    await ElMessageBox.confirm(`撤销后，「${row.alias.alias_value}」回到待确认，可以重新确认。`, '撤销这次确认', {
      type: 'warning',
      confirmButtonText: '撤销',
      cancelButtonText: '不撤销',
    })
  } catch {
    return
  }
  try {
    await api.deleteAlias(row.alias.id)
    ElMessage.success('已撤销，已回到待确认')
    loadConfirmed()
    emit('reload')
  } catch {
    /* 拦截器已提示 */
  }
}

/* ---------------- 列表 ---------------- */
const byObject = (rows) => (objectSel.value ? rows.filter((r) => r.typeApi === objectSel.value) : rows)
const pendingRows = computed(() => byObject(props.candidates.map(toRow)))
const confirmedRows = computed(() => byObject(confirmed.value))
const objectOptions = computed(() =>
  [...new Map([...props.candidates.map(toRow), ...confirmed.value].map((r) => [r.typeApi, r.objName]))].map(([value, label]) => ({ value, label }))
)

/* ---------------- 去认 ---------------- */
const reviewingId = ref(null)
const reviewList = computed(() => pendingRows.value.map((r) => r.cand))
</script>

<template>
  <div>
    <CandidateReview
      v-if="reviewingId != null"
      :candidates="reviewList"
      :start-id="reviewingId"
      :ctx="ctx"
      @decided="(id) => emit('decided', id)"
      @back="reviewingId = null"
    />

    <template v-else>
      <div class="toolbar">
        <el-radio-group v-model="view" size="small">
          <el-radio-button value="pending">待确认（{{ pendingRows.length }}）</el-radio-button>
          <el-radio-button value="confirmed">已确认</el-radio-button>
        </el-radio-group>
        <el-select v-model="objectSel" size="small" clearable placeholder="全部业务对象" style="width: 160px">
          <el-option v-for="o in objectOptions" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
      </div>

      <el-table v-if="view === 'pending'" v-loading="loading" :data="pendingRows" size="small" stripe :row-key="(r) => r.key">
        <el-table-column label="业务对象" width="90">
          <template #default="{ row }">{{ row.objName }}</template>
        </el-table-column>
        <el-table-column label="来源表" width="130" show-overflow-tooltip>
          <template #default="{ row }">{{ row.table }}</template>
        </el-table-column>
        <el-table-column label="数据内容" width="260" show-overflow-tooltip>
          <template #default="{ row }">{{ row.where }}</template>
        </el-table-column>
        <el-table-column label="问题" min-width="280" show-overflow-tooltip>
          <template #default="{ row }">{{ row.problem }}</template>
        </el-table-column>
        <el-table-column label="怎么处理" width="100">
          <template #default="{ row }">
            <el-button size="small" type="primary" @click="reviewingId = row.cand.id">去认</el-button>
          </template>
        </el-table-column>
        <el-table-column label="发现时间" width="170">
          <template #default="{ row }">{{ relativeTime(row.time) }}</template>
        </el-table-column>
        <template #empty>
          <div class="empty-hint">没有待确认的解析结果</div>
        </template>
      </el-table>

      <el-table v-else v-loading="confirmedLoading" :data="confirmedRows" size="small" stripe :row-key="(r) => r.key">
        <el-table-column label="业务对象" width="90">
          <template #default="{ row }">{{ row.objName }}</template>
        </el-table-column>
        <el-table-column label="来源表" width="130" show-overflow-tooltip>
          <template #default="{ row }">{{ row.table }}</template>
        </el-table-column>
        <el-table-column label="数据内容" width="260" show-overflow-tooltip>
          <template #default="{ row }">{{ row.where }}</template>
        </el-table-column>
        <el-table-column label="确认为" min-width="240" show-overflow-tooltip>
          <template #default="{ row }">{{ row.target }}</template>
        </el-table-column>
        <el-table-column label="确认人" width="120">
          <template #default="{ row }">{{ row.who }}</template>
        </el-table-column>
        <el-table-column label="操作" width="100">
          <template #default="{ row }">
            <el-button size="small" link type="danger" @click="undo(row)">撤销</el-button>
          </template>
        </el-table-column>
        <template #empty>
          <div class="empty-hint">还没有人工确认过的</div>
        </template>
      </el-table>
    </template>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: var(--space-3);
}
.empty-hint {
  text-align: center;
  color: var(--c-text-muted);
  font-size: var(--fs-sm);
  padding: 18px 0;
}
</style>
