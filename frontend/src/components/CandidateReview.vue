<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import * as api from '../api'
import { cellText } from '../utils/format'

/**
 * 待确认解析结果 · 逐条确认（2026-11-25 重做）：一页从上到下读完一条——
 *   这条写法 + 自动规则逐条结果 → ① 源表里这样写的全部记录 → ② 选对象（推荐与搜索合在一张表）+ ③ 选中对象的信息 → 底部确认。
 * 信息直接摊开，不用悬浮框和弹窗；只有指认、忽略、跳过三个决定。对象只来自主表，这里不新建。
 *
 * candidates：要确认的全部记录（父组件维护，确认完一条会移除）；startId：从哪一条开始
 * ctx：表名 / 列名 / 字段名的中文叫法与认人规则（父组件按管道配置推出）
 *   tableTitle(c) · mainTitle(c) · fieldLabel(c, 源列名) · propLabel(c, 字段名) · propLabels(c) → [{api, label}] · identity(c) → {strong, fuzzy}
 */
const props = defineProps({
  candidates: { type: Array, default: () => [] },
  startId: { type: Number, default: null },
  ctx: { type: Object, required: true },
})
const emit = defineEmits(['back', 'decided'])

// 跳过的排到队尾
const skipped = ref(new Set())
const queue = computed(() => [
  ...props.candidates.filter((c) => !skipped.value.has(c.id)),
  ...props.candidates.filter((c) => skipped.value.has(c.id)),
])
const cursor = ref(Math.max(0, props.candidates.findIndex((c) => c.id === props.startId)))
const c = computed(() => queue.value[cursor.value] || null)
watch(queue, (q) => {
  if (cursor.value >= q.length) cursor.value = Math.max(0, q.length - 1)
})

const objName = computed(() => c.value?.object_type?.display_name || '对象')
const probeField = computed(() => c.value?.evidence?.match_field || null)
const probeValue = computed(() => c.value?.evidence?.record_value ?? c.value?.alias_value)
const probeLabel = computed(() => (probeField.value ? props.ctx.fieldLabel(c.value, probeField.value) || probeField.value : '名称'))
const pct = (s) => (s == null ? null : Math.round(Number(s) * 100))

/* ---------------- 自动规则逐条结果 ---------------- */
const ruleResults = computed(() => {
  const cand = c.value
  if (!cand) return []
  const rec = cand.raw_record || {}
  const idc = props.ctx.identity(cand) || {}
  const out = []
  // 只列这张表里有的列：别的系统才有的列（如另一张表的位号列）对这条记录无意义
  for (const r of idc.strong || []) {
    if (!Object.prototype.hasOwnProperty.call(rec, r.field)) continue
    const col = props.ctx.fieldLabel(cand, r.field) || r.field
    const prop = props.ctx.propLabel(cand, r.prop) || r.prop
    const v = rec[r.field]
    out.push({
      rule: `${col} = ${prop}`,
      result: v == null || String(v).trim() === '' ? `${col}为空` : `「${cellText(v)}」和所有${objName.value}的${prop}都不相同`,
    })
  }
  if (idc.fuzzy) {
    const prop = props.ctx.propLabel(cand, idc.fuzzy.prop) || idc.fuzzy.prop
    const need = pct(idc.fuzzy.threshold ?? cand.recommend_min_score ?? 0.6)
    out.push({ rule: `${probeLabel.value}和${prop}相似`, result: `最高 ${pct(cand.evidence?.name_sim) ?? 0}%，${need}% 以上才推荐` })
  }
  return out
})

/* ---------------- ① 源表里这样写的记录 ---------------- */
const recordRows = computed(() => (c.value?.same_records?.length ? c.value.same_records : [c.value?.raw_record || {}]))
const recordCols = computed(() => {
  const keys = [...new Set(recordRows.value.flatMap((r) => Object.keys(r)))]
  return keys.map((k) => ({ key: k, label: props.ctx.fieldLabel(c.value, k) || k }))
})

/* ---------------- ② 选对象：推荐与搜索合在一张表 ---------------- */
const kw = ref('')
const pool = ref({ rows: [], matched: 0 })
const poolLoading = ref(false)
let timer = null
async function loadPool() {
  const cand = c.value
  if (!cand) return
  poolLoading.value = true
  try {
    pool.value = (await api.searchCandidateObjects(cand.id, kw.value || '')) || { rows: [], matched: 0 }
  } catch {
    pool.value = { rows: [], matched: 0 }
  } finally {
    poolLoading.value = false
  }
}
function onKw() {
  clearTimeout(timer)
  timer = setTimeout(loadPool, 250)
}
const minScore = computed(() => c.value?.recommend_min_score ?? 0.6)
const isRecommended = (row) => row.exact_alias_hit || row.score >= minScore.value
/** 别的叫法：去掉和编号、名称重复的 */
const otherAliases = (row) => (row.aliases || []).filter((a) => a.value !== row.ontology_id && a.value !== row.display)

/** 选中的对象（默认选系统推荐的那个） */
const selectedId = ref(null)
const selectedRow = computed(() => pool.value.rows.find((r) => r.ontology_id === selectedId.value) || null)
function pick(row) {
  selectedId.value = row.ontology_id
}

/** 选中对象的信息：只列管道里取的字段 */
const selectedProps = computed(() => {
  const row = selectedRow.value
  if (!row) return []
  return props.ctx
    .propLabels(c.value)
    .map((p) => ({ label: p.label, value: row.props?.[p.api] }))
    .filter((x) => x.value != null && String(x.value) !== '')
})

watch(
  c,
  (cand, old) => {
    if (!cand || cand.id === old?.id) return
    kw.value = ''
    selectedId.value = cand.candidate_ontology_id ?? (cand.shortlist || []).find((r) => r.exact_alias_hit)?.ontology_id ?? null
    loadPool()
    window.scrollTo({ top: 0 })
  },
  { immediate: true }
)

/* ---------------- 决定 ---------------- */
const deciding = ref(false)
async function decide(accept) {
  const cand = c.value
  if (!cand || (accept && !selectedId.value)) return
  deciding.value = true
  try {
    await api.decideCandidate(cand.id, { accept, target_ontology_id: accept ? selectedId.value : undefined, decided_by: '演示用户' })
    ElMessage.success(accept ? `已确认：「${probeValue.value}」是 ${selectedRow.value?.display ?? selectedId.value}` : '已忽略')
    if (skipped.value.has(cand.id)) {
      const next = new Set(skipped.value)
      next.delete(cand.id)
      skipped.value = next
    }
    emit('decided', cand.id)
  } catch {
    /* 拦截器已提示 */
  } finally {
    deciding.value = false
  }
}
function skip() {
  const cand = c.value
  if (!cand) return
  skipped.value = new Set([...skipped.value, cand.id])
  if (cursor.value >= queue.value.length - 1) cursor.value = 0
}
const goPrev = () => cursor.value > 0 && cursor.value--
const goNext = () => cursor.value < queue.value.length - 1 && cursor.value++
</script>

<template>
  <div class="review">
    <div class="topbar">
      <el-button size="small" text @click="emit('back')">← 返回列表</el-button>
      <span v-if="c" class="pos">第 {{ cursor + 1 }} / {{ queue.length }} 条</span>
      <span class="grow"></span>
      <template v-if="c">
        <el-button size="small" :disabled="cursor === 0" @click="goPrev">上一条</el-button>
        <el-button size="small" :disabled="cursor >= queue.length - 1" @click="goNext">下一条</el-button>
      </template>
    </div>

    <el-empty v-if="!c" description="都确认完了">
      <el-button @click="emit('back')">返回列表</el-button>
    </el-empty>

    <template v-else>
      <!-- 这条写法 -->
      <div class="title">「{{ probeValue }}」是{{ ctx.mainTitle(c) }}里的哪个{{ objName }}？</div>
      <div class="meta">
        <span>{{ ctx.tableTitle(c) }}</span><span class="sep">·</span>
        <span>{{ probeLabel }}</span><span class="sep">·</span>
        <span>{{ c.same_records_total || 1 }} 条记录这样写</span>
      </div>
      <table v-if="ruleResults.length" class="rules">
        <tbody>
          <tr v-for="r in ruleResults" :key="r.rule">
            <td class="rule-name">{{ r.rule }}</td>
            <td class="rule-res"><span class="miss">没对上</span>{{ r.result }}</td>
          </tr>
        </tbody>
      </table>

      <!-- ① 源表里这样写的记录 -->
      <div class="sec-title">{{ ctx.tableTitle(c) }}里写「{{ probeValue }}」的记录</div>
      <el-table :data="recordRows" size="small" border class="rec-table" max-height="260">
        <el-table-column
          v-for="col in recordCols"
          :key="col.key"
          :label="col.label"
          min-width="120"
          show-overflow-tooltip
          :class-name="col.key === probeField ? 'probe-col' : ''"
          :label-class-name="col.key === probeField ? 'probe-col' : ''"
        >
          <template #default="{ row }">{{ cellText(row[col.key]) }}</template>
        </el-table-column>
      </el-table>

      <!-- ② 选对象 + ③ 选中对象的信息 -->
      <div class="pick">
        <div class="pick-list">
          <div class="sec-head">
            <span class="sec-title inline">{{ ctx.mainTitle(c) }}里的{{ objName }}</span>
            <el-input v-model="kw" size="small" clearable placeholder="按名称、编号或别的叫法搜" class="kw" @input="onKw" @clear="loadPool" />
          </div>
          <el-table
            v-loading="poolLoading"
            :data="pool.rows"
            size="small"
            :row-class-name="({ row }) => (row.ontology_id === selectedId ? 'is-picked' : '')"
            max-height="420"
            @row-click="pick"
          >
            <el-table-column width="44">
              <template #default="{ row }"><input type="radio" :checked="row.ontology_id === selectedId" @change="pick(row)" /></template>
            </el-table-column>
            <el-table-column :label="`${objName}名称`" min-width="130">
              <template #default="{ row }">{{ row.display }}</template>
            </el-table-column>
            <el-table-column label="编号" width="110">
              <template #default="{ row }">{{ row.ontology_id }}</template>
            </el-table-column>
            <el-table-column label="别的叫法" min-width="200" show-overflow-tooltip>
              <template #default="{ row }">
                <span v-for="a in otherAliases(row)" :key="a.value" class="alias" :class="{ same: a.same_as_probe }">{{ a.value }}</span>
              </template>
            </el-table-column>
            <el-table-column label="名称相似" width="84">
              <template #default="{ row }">{{ pct(row.score) }}%</template>
            </el-table-column>
            <el-table-column width="70">
              <template #default="{ row }"><el-tag v-if="isRecommended(row)" size="small" type="success" effect="plain">推荐</el-tag></template>
            </el-table-column>
            <template #empty>没找到，换个词试试</template>
          </el-table>
        </div>

        <div class="pick-detail">
          <div class="sec-title">选中的{{ objName }}</div>
          <template v-if="selectedRow">
            <div class="d-name">{{ selectedRow.display }}<span class="d-id">{{ selectedRow.ontology_id }}</span></div>
            <table class="kv">
              <tbody>
                <tr v-for="p in selectedProps" :key="p.label">
                  <td class="k">{{ p.label }}</td>
                  <td class="v">{{ cellText(p.value) }}</td>
                </tr>
                <tr v-if="otherAliases(selectedRow).length">
                  <td class="k">别的叫法</td>
                  <td class="v"><span v-for="a in otherAliases(selectedRow)" :key="a.value" class="alias" :class="{ same: a.same_as_probe }">{{ a.value }}</span></td>
                </tr>
              </tbody>
            </table>
          </template>
          <div v-else class="d-empty">在左边点一个{{ objName }}</div>
        </div>
      </div>

      <!-- 决定 -->
      <div class="actions">
        <span class="act-note">
          <template v-if="selectedRow">确认后，{{ ctx.tableTitle(c) }}里写「{{ probeValue }}」的记录都归到 <b>{{ selectedRow.display }}</b></template>
        </span>
        <el-button type="primary" :loading="deciding" :disabled="!selectedRow" @click="decide(true)">
          {{ selectedRow ? `确认是「${selectedRow.display}」` : `先选一个${objName}` }}
        </el-button>
        <el-button :loading="deciding" @click="decide(false)">忽略这条</el-button>
        <el-button @click="skip">跳过</el-button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.review {
  padding-bottom: var(--space-2);
}
.topbar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}
.pos {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.grow {
  flex: 1;
}
.title {
  font-size: 18px;
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.meta {
  margin-top: 4px;
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.sep {
  margin: 0 6px;
  color: var(--c-text-faint);
}
.rules {
  margin-top: var(--space-3);
  border-collapse: collapse;
  font-size: var(--fs-sm);
}
.rules td {
  padding: 3px 0;
}
.rule-name {
  color: var(--c-text-muted);
  padding-right: var(--space-4) !important;
  white-space: nowrap;
}
.rule-res {
  color: var(--c-text);
}
.miss {
  display: inline-block;
  margin-right: 8px;
  padding: 0 6px;
  font-size: var(--fs-xs);
  color: var(--c-danger);
  border: 1px solid var(--c-danger);
  border-radius: var(--radius-xs);
}
.sec-title {
  margin: var(--space-5) 0 var(--space-2);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.sec-title.inline {
  margin: 0;
}
.sec-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin: var(--space-5) 0 var(--space-2);
}
.kw {
  width: 240px;
}
.rec-table :deep(.probe-col) {
  background: var(--c-warning-soft) !important;
  font-weight: var(--fw-semibold);
}
.pick {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  gap: var(--space-5);
}
.pick-list :deep(.el-table__row) {
  cursor: pointer;
}
.pick-list :deep(.is-picked td) {
  background: var(--c-accent-soft) !important;
}
.alias {
  display: inline-block;
  margin-right: 6px;
  color: var(--c-text-muted);
}
.alias.same {
  color: var(--c-accent);
  font-weight: var(--fw-semibold);
}
.d-name {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  margin-bottom: var(--space-2);
}
.d-id {
  margin-left: 8px;
  font-weight: var(--fw-regular);
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.kv {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-sm);
}
.kv td {
  padding: 6px 0;
  border-bottom: 1px solid var(--border-soft);
  vertical-align: top;
}
.kv .k {
  width: 120px;
  color: var(--c-text-muted);
}
.kv .v {
  color: var(--c-text);
}
.d-empty {
  color: var(--c-text-muted);
  font-size: var(--fs-sm);
  padding: var(--space-4) 0;
}
.actions {
  position: sticky;
  bottom: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-5);
  padding: var(--space-3) 0;
  background: var(--bg-page, var(--bg-surface));
  border-top: 1px solid var(--border-soft);
}
.act-note {
  flex: 1;
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.act-note b {
  color: var(--c-text-strong);
}
</style>
