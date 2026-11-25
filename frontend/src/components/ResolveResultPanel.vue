<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { relativeTime } from '../utils/format'
import CandidateReview from './CandidateReview.vue'
import { usePipelineLabels } from './usePipelineLabels'

/**
 * 待确认解析结果（数据管道页签）：实体解析时规则认不准的记录——属于哪个业务对象要人确认。
 * 点「去认」在本页逐条认（CandidateReview），认完自动到下一条。
 */
const props = defineProps({
  candidates: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  /** 只看某类业务对象（api 名） */
  objectFilter: { type: String, default: '' },
})
const emit = defineEmits(['decided', 'update:objectFilter'])

const L = usePipelineLabels()
const load = () => L.load(props.candidates.map((c) => c.object_type_id))
onMounted(load)
watch(() => props.candidates.length, load)

/** 给逐条认人用的叫法 */
const ctx = {
  tableTitle: (c) => L.titleOfInput(L.inputOfSystem(c.object_type_id, c.alias_system), c.alias_system_name || c.alias_system),
  mainTitle: (c) => L.titleOfInput(L.mainInput(c.object_type_id), '本系统'),
  fieldLabel: (c, field) => {
    if (c.field_labels?.[field]) return c.field_labels[field]
    const i = L.inputOfSystem(c.object_type_id, c.alias_system)
    return i ? L.colLabel(i.system?.code, i.collection, field) : ''
  },
}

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

const allRows = computed(() => props.candidates.map(toRow))
const rows = computed(() => (objectSel.value ? allRows.value.filter((r) => r.typeApi === objectSel.value) : allRows.value))
const objectOptions = computed(() => [...new Map(allRows.value.map((r) => [r.typeApi, r.objName]))].map(([value, label]) => ({ value, label })))

/* ---------------- 去认 ---------------- */
const reviewingId = ref(null)
const reviewList = computed(() => rows.value.map((r) => r.cand))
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
        <el-select v-model="objectSel" size="small" clearable placeholder="全部业务对象" style="width: 160px">
          <el-option v-for="o in objectOptions" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
      </div>
      <el-table v-loading="loading" :data="rows" :row-key="(r) => r.key">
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
    </template>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: var(--space-3);
}
.empty-hint {
  text-align: center;
  color: var(--c-text-muted);
  font-size: var(--fs-sm);
  padding: 18px 0;
}
</style>
