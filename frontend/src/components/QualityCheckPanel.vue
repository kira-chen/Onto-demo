<script setup>
import { computed, onMounted, watch } from 'vue'
import { relativeTime } from '../utils/format'
import { usePipelineLabels } from './usePipelineLabels'

/**
 * 数据质量检查（数据管道页签）：只报错的信息表——清洗与合并时发现的问题（必填为空、认人用的列为空、多行取值不一致、格式不对）。
 * 平台上不处理，源系统改好后下次运行管道自动关闭；所以只列还没关闭的。
 */
const props = defineProps({
  alerts: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  /** 只看某类业务对象（api 名） */
  objectFilter: { type: String, default: '' },
})
const emit = defineEmits(['update:objectFilter'])

const L = usePipelineLabels()
const load = () => L.load(props.alerts.map((a) => a.object_type_id))
onMounted(load)
watch(() => props.alerts.length, load)

const objectSel = computed({
  get: () => props.objectFilter,
  set: (v) => emit('update:objectFilter', v || ''),
})

function toRow(a) {
  const typeId = a.object_type_id
  const what = a.object_type?.display_name || '对象'
  const [coll, rowId] = a.source_row ? a.source_row.split(' · ') : [null, null]
  const input = a.property_def_id ? L.inputOfColumn(typeId, a.property_def_id) : L.inputOfCollection(typeId, coll)
  const colName =
    a.rule === 'KEY_MISSING'
      ? (input && L.colLabel(input.system?.code, input.collection, a.property?.api_name)) || a.property?.api_name || '认人用的列'
      : a.property?.display_name || a.property?.api_name || '这一列'
  const v = a.raw_value
  const PROBLEM = {
    REQUIRED_MISSING: `「${colName}」必填但为空，这一行没进系统`,
    KEY_MISSING: `「${colName}」为空，认不出是哪个${what}，这一行没进系统`,
    MULTI_VALUE: `几行的「${colName}」不一致：${v}，先空着`,
    TYPE_ERROR: `「${colName}」格式不对：${v}，先空着`,
    CONSTRAINT_VIOLATION: `「${colName}」不符合要求：${v}，先空着`,
  }
  return {
    key: a.id,
    typeApi: a.object_type?.api_name,
    objName: what,
    table: L.titleOfInput(input, coll || '—'),
    where: rowId ? `记录编号：${rowId}` : a.ontology_id ? `${what}编号：${a.ontology_id}` : '—',
    problem: PROBLEM[a.rule] || `${colName}：${v ?? '（空）'}`,
    time: a.created_at,
  }
}

const allRows = computed(() => props.alerts.filter((a) => a.status === 'OPEN').map(toRow))
const rows = computed(() => (objectSel.value ? allRows.value.filter((r) => r.typeApi === objectSel.value) : allRows.value))
const objectOptions = computed(() => [...new Map(allRows.value.map((r) => [r.typeApi, r.objName]))].map(([value, label]) => ({ value, label })))
</script>

<template>
  <div>
    <div class="toolbar">
      <el-select v-model="objectSel" size="small" clearable placeholder="全部业务对象" style="width: 160px">
        <el-option v-for="o in objectOptions" :key="o.value" :label="o.label" :value="o.value" />
      </el-select>
    </div>
    <el-table v-loading="loading" :data="rows" size="small" stripe :row-key="(r) => r.key">
      <el-table-column label="业务对象" width="90">
        <template #default="{ row }">{{ row.objName }}</template>
      </el-table-column>
      <el-table-column label="来源表" width="130" show-overflow-tooltip>
        <template #default="{ row }">{{ row.table }}</template>
      </el-table-column>
      <el-table-column label="数据内容" width="240" show-overflow-tooltip>
        <template #default="{ row }">{{ row.where }}</template>
      </el-table-column>
      <el-table-column label="问题" min-width="300" show-overflow-tooltip>
        <template #default="{ row }">{{ row.problem }}</template>
      </el-table-column>
      <el-table-column label="发现时间" width="170">
        <template #default="{ row }">{{ relativeTime(row.time) }}</template>
      </el-table-column>
      <template #empty>
        <div class="empty-hint">没有数据质量问题</div>
      </template>
    </el-table>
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
