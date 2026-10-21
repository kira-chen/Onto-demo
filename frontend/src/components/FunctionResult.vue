<script setup>
/**
 * 函数执行结果的通用渲染：按函数层的输出约定读
 *   summary 一句话结论 / result 主结果 / components 分项得分 / rows+columns 表格 /
 *   evidence 依据 / recommendations 建议 / triggers 再评估条件 / notes 数据说明
 * 「函数计算」页与对象详情页共用。
 */
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { cellText } from '../utils/format'

const props = defineProps({
  /** POST /api/functions/:apiName/execute 的返回 */
  run: { type: Object, required: true },
  /** 紧凑模式（对象详情页内嵌） */
  compact: { type: Boolean, default: false },
  /** 能承接 draft.params 的动作（父组件按动作声明的 params_from 匹配出来），有则显示「按这个草稿…」按钮 */
  draftAction: { type: Object, default: null },
})
const emit = defineEmits(['use-draft'])

const router = useRouter()
const out = computed(() => props.run?.output || {})
const meta = computed(() => props.run?.meta || {})

/** 函数声明的语气 → Element 标签类型；函数不给语气时不上色 */
const TONE_TYPE = { good: 'success', warn: 'warning', bad: 'danger', info: 'info' }
const tones = computed(() => out.value.tones || {})
function toneOf(value) {
  const t = tones.value[String(value)]
  return t ? TONE_TYPE[t] || 'info' : null
}

/** 头部：由函数的 headline 声明 */
const headline = computed(() =>
  (out.value.headline || []).map((h) => ({ label: h.label, value: h.value, big: !!h.big, tag: h.tone ? TONE_TYPE[h.tone] || 'info' : null }))
)

/** 可喂给动作的参数草稿（函数输出 draft） */
const draft = computed(() => out.value.draft || null)

function scoreType(s) {
  if (s == null) return 'info'
  if (s >= 85) return 'success'
  if (s >= 60) return 'warning'
  return 'danger'
}

function rowTagType(col, v) {
  return typeof v === 'string' ? toneOf(v) : null
}

function goObject(type, id) {
  if (type && id) router.push(`/objects/${type}/${encodeURIComponent(id)}`)
}

/** 表格行里带 ontology_id 时可点击跳详情：按函数绑定的对象类型推断 */
const rowType = computed(() => {
  const f = props.run?.function
  if (!f) return null
  // 排序/预测类的 rows 都是该函数绑定类型的对象
  return f.object_type || null
})
</script>

<template>
  <div class="fn-result" :class="{ compact }">
    <div class="summary">{{ out.summary || '（没有结论）' }}</div>

    <div v-if="headline.length" class="headline">
      <div v-for="h in headline" :key="h.label" class="hl-item">
        <span class="hl-label">{{ h.label }}</span>
        <el-tag v-if="h.tag" :type="h.tag" effect="dark" size="small">{{ h.value }}</el-tag>
        <span v-else class="hl-value" :class="{ big: h.big }">{{ h.value }}</span>
      </div>
      <span v-if="meta.latency_ms != null" class="hl-meta">{{ meta.latency_ms }} ms</span>
    </div>

    <!-- 分项得分 -->
    <div v-if="out.components?.length" class="block">
      <div class="block-title">分项得分（权重按有数据的项重新分配）</div>
      <div v-for="c in out.components" :key="c.key" class="comp">
        <div class="comp-head">
          <span class="comp-name">{{ c.name }}</span>
          <span class="comp-weight">权重 {{ Math.round((c.effective_weight ?? c.weight) * 100) }}%</span>
          <el-tag size="small" :type="scoreType(c.score)" effect="plain">{{ c.score == null ? '无数据' : c.score + ' 分' }}</el-tag>
        </div>
        <el-progress :percentage="c.score ?? 0" :stroke-width="6" :show-text="false" :color="c.score == null ? '#ccc' : c.score >= 85 ? 'var(--c-success)' : c.score >= 60 ? 'var(--c-warning)' : 'var(--c-danger)'" />
        <div class="comp-evidence">{{ c.evidence }}</div>
      </div>
    </div>

    <!-- 表格 -->
    <div v-if="out.rows?.length" class="block">
      <div class="block-title">明细（{{ out.rows.length }} 行）</div>
      <el-table :data="out.rows" size="small" stripe :max-height="compact ? 320 : 520" @row-click="(r) => goObject(rowType, r.ontology_id)">
        <el-table-column
          v-for="col in out.columns || Object.keys(out.rows[0]).map((k) => ({ key: k, label: k }))"
          :key="col.key"
          :prop="col.key"
          :label="col.label"
          :min-width="col.key === 'reason' || col.key === 'evidence' ? 260 : col.key === 'equipment' || col.key === 'part' ? 150 : 80"
          show-overflow-tooltip
        >
          <template #default="{ row }">
            <el-tag v-if="rowTagType(col.key, row[col.key])" size="small" :type="rowTagType(col.key, row[col.key])" effect="plain">{{ row[col.key] }}</el-tag>
            <span v-else>{{ cellText(row[col.key]) }}</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="rowType" class="hint">点一行可跳到该对象的详情</div>
    </div>

    <!-- 参数草稿（可直接喂给动作） -->
    <div v-if="draft" class="block">
      <div class="block-title">
        {{ draft.title || '建议的处置参数' }}
        <el-button v-if="draftAction" size="small" type="primary" class="draft-btn" @click="emit('use-draft', draft.params)">按这个草稿{{ draftAction.display_name }} →</el-button>
      </div>
      <div class="kv">
        <div v-for="f in draft.fields || []" :key="f.label"><span class="k">{{ f.label }}</span>{{ f.value }}</div>
      </div>
    </div>

    <!-- 依据 -->
    <div v-if="out.evidence?.length || out.result?.reasons?.length" class="block">
      <div class="block-title">依据</div>
      <ul class="plain">
        <li v-for="(r, i) in out.result?.reasons || []" :key="'r' + i">{{ r }}</li>
        <li v-for="(e, i) in out.evidence || []" :key="'e' + i"><span class="k">{{ e.label }}</span>{{ e.value }}</li>
      </ul>
    </div>

    <div v-if="out.recommendations?.length" class="block rec">
      <div class="block-title">建议</div>
      <ul class="plain">
        <li v-for="(r, i) in out.recommendations" :key="i">{{ r }}</li>
      </ul>
    </div>

    <div v-if="out.triggers?.length" class="block">
      <div class="block-title">再评估的触发条件</div>
      <ul class="plain">
        <li v-for="(t, i) in out.triggers" :key="i">{{ t }}</li>
      </ul>
    </div>

    <div v-if="out.notes?.length" class="notes">
      <div v-for="(n, i) in out.notes" :key="i">· {{ n }}</div>
    </div>

    <details v-if="!compact" class="raw">
      <summary>原始返回（JSON）</summary>
      <pre class="mono">{{ JSON.stringify(run, null, 2) }}</pre>
    </details>
  </div>
</template>

<style scoped>
.fn-result {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.fn-result.compact {
  gap: var(--space-3);
}
.summary {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  line-height: 1.6;
}
.headline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-5);
  padding: var(--space-3) var(--space-4);
  background: var(--bg-sunken);
  border-radius: var(--radius-md);
}
.hl-item {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
}
.hl-label {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.hl-value {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.hl-value.big {
  font-size: var(--fs-2xl);
  font-weight: var(--fw-bold);
}
.hl-meta {
  margin-left: auto;
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.block-title {
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  margin-bottom: var(--space-2);
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.draft-btn {
  margin-left: auto;
}
.comp {
  padding: var(--space-2) 0;
  border-bottom: 1px dashed var(--border-soft);
}
.comp:last-child {
  border-bottom: none;
}
.comp-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-bottom: 4px;
}
.comp-name {
  font-weight: var(--fw-medium);
  color: var(--c-text-strong);
}
.comp-weight {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  margin-right: auto;
}
.comp-evidence {
  margin-top: 4px;
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.kv {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--fs-sm);
}
.k {
  display: inline-block;
  min-width: 96px;
  color: var(--c-text-muted);
}
ul.plain {
  margin: 0;
  padding-left: 18px;
  font-size: var(--fs-sm);
  line-height: 1.7;
  color: var(--c-text);
}
.rec {
  background: var(--c-accent-soft);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
}
.notes {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  line-height: 1.7;
}
.hint {
  margin-top: 4px;
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.raw summary {
  cursor: pointer;
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.mono {
  font-family: var(--font-mono);
  font-size: 12px;
  background: var(--bg-sunken);
  padding: var(--space-3);
  border-radius: var(--radius-md);
  max-height: 420px;
  overflow: auto;
  white-space: pre-wrap;
}
</style>
