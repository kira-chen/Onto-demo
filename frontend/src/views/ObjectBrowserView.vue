<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { relativeTime, cellText } from '../utils/format'

// 取数方式的通俗叫法（列头小字，仅展示用）
const MODE_TEXT = { MATERIALIZED: '定时同步', VIRTUAL: '实时获取', DERIVED: '自动计算', FUNCTION: '函数算出' }

const router = useRouter()
const meta = useMetaStore()

const q = ref('')
const searching = ref(false)
const searchResult = ref(null)

const activeType = ref('')
const tableLoading = ref(false)
const columns = ref([])
const rows = ref([])
const typeStatus = ref('')

onMounted(async () => {
  if (!meta.objectTypes.length) await meta.loadObjectTypes().catch(() => {})
  activeType.value = meta.objectTypes[0]?.apiName || ''
})

watch(activeType, (t) => {
  if (t) {
    loadTable()
    loadAggOptions()
  }
})

async function loadTable() {
  tableLoading.value = true
  columns.value = []
  rows.value = []
  typeStatus.value = ''
  try {
    const res = await api.listObjects(activeType.value)
    columns.value = res.columns || []
    rows.value = res.rows || []
    typeStatus.value = res.object_type?.status || ''
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    tableLoading.value = false
  }
}

async function doSearch() {
  const query = q.value.trim()
  if (!query) return
  searching.value = true
  searchResult.value = null
  try {
    const res = await api.searchObjects(query)
    if (res.mode === 'DIRECT' && res.hits?.length) {
      const h = res.hits[0]
      ElMessage.success(`「${query}」找到了，就是 ${h.display}`)
      goDetail(h.object_type, h.ontology_id)
    } else {
      searchResult.value = res
    }
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    searching.value = false
  }
}

/* ---------------- 统计（T3 对象集聚合） ---------------- */
const aggOpts = ref({ groupable: [], numeric: [] })
const aggGroupBy = ref('')
const aggGroupBy2 = ref('')
/** 指标：'count' 或 'func:prop' */
const aggMetrics = ref(['count'])
const aggLoading = ref(false)
const aggResult = ref(null)
const aggChartMetric = ref('count')

const metricOptions = computed(() => {
  const out = [{ value: 'count', label: '数量' }]
  for (const n of aggOpts.value.numeric) {
    for (const [f, t] of [['avg', '平均'], ['sum', '合计'], ['max', '最大'], ['min', '最小']]) out.push({ value: `${f}:${n.key}`, label: `${n.label}（${t}）` })
  }
  return out
})

async function loadAggOptions() {
  aggResult.value = null
  aggGroupBy.value = ''
  aggGroupBy2.value = ''
  aggMetrics.value = ['count']
  try {
    aggOpts.value = await api.aggregateOptions(activeType.value)
    // 缺省分组：首个 ENUM / 函数等级类字段
    const first = aggOpts.value.groupable.find((g) => g.mode === 'FUNCTION' && /grade|level|等级/.test(g.key + g.label)) || aggOpts.value.groupable[0]
    if (first) aggGroupBy.value = first.key
  } catch (e) {
    aggOpts.value = { groupable: [], numeric: [] }
  }
}

async function runAggregate() {
  if (!activeType.value) return
  aggLoading.value = true
  try {
    const metrics = aggMetrics.value.map((m) => (m === 'count' ? { func: 'count' } : { func: m.split(':')[0], prop: m.split(':')[1] }))
    const groupBy = [aggGroupBy.value, aggGroupBy2.value].filter(Boolean)
    aggResult.value = await api.aggregateObjectSet({ type: activeType.value }, groupBy.length ? groupBy : null, metrics)
    const keys = aggResult.value.metrics.map((m) => m.key)
    if (!keys.includes(aggChartMetric.value)) aggChartMetric.value = keys[0]
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    aggLoading.value = false
  }
}

/** 条形图：单序列，条长按所选指标的最大值归一 */
const chartRows = computed(() => {
  const r = aggResult.value
  if (!r) return []
  const key = aggChartMetric.value
  const max = Math.max(0, ...r.rows.map((x) => Number(x[key]) || 0))
  return r.rows.map((x) => ({ group: x.group, value: x[key], pct: max > 0 ? Math.max(2, (Math.max(0, Number(x[key]) || 0) / max) * 100) : 0 }))
})
const chartMetricLabel = computed(() => aggResult.value?.metrics.find((m) => m.key === aggChartMetric.value)?.label || '')

/** 搜索框提示随当前对象类型，不写死某个场景的例子 */
const searchPlaceholder = computed(() => {
  const t = meta.objectTypes.find((x) => x.apiName === activeType.value)
  return t ? `输入你平时的叫法，比如某个${t.displayName}的名字、简称或编号` : '输入你平时的叫法'
})

function goDetail(type, ontologyId) {
  router.push(`/objects/${type}/${encodeURIComponent(ontologyId)}`)
}

function onRowClick(row) {
  goDetail(activeType.value, row.ontology_id)
}

/** 数值类字段（含函数算出的健康分）可按列排序；空值排最后 */
function isNumeric(c) {
  return ['INT', 'DECIMAL', 'MONEY'].includes(c.data_type)
}
function onSortChange({ prop, order }) {
  if (!prop || !order) {
    loadTable()
    return
  }
  const dir = order === 'ascending' ? 1 : -1
  rows.value = [...rows.value].sort((a, b) => {
    const x = Number(a.props?.[prop])
    const y = Number(b.props?.[prop])
    const xn = Number.isFinite(x)
    const yn = Number.isFinite(y)
    if (!xn && !yn) return 0
    if (!xn) return 1
    if (!yn) return -1
    return (x - y) * dir
  })
}
</script>

<template>
  <div>
    <!-- 检索框 -->
    <div class="search-box">
      <el-input
        v-model="q"
        size="large"
        :placeholder="searchPlaceholder"
        clearable
        @keyup.enter="doSearch"
      >
        <template #append>
          <el-button :loading="searching" @click="doSearch">搜索</el-button>
        </template>
      </el-input>
      <div class="search-hint">登记过的编号、简称、别名都能搜到</div>

      <div v-if="searchResult" class="search-result">
        <template v-if="searchResult.mode === 'CANDIDATES'">
          <div class="result-title">「{{ searchResult.query }}」有几个都沾边，点一个看看：</div>
          <div
            v-for="h in searchResult.hits"
            :key="h.object_type + h.ontology_id"
            class="hit-card"
            @click="goDetail(h.object_type, h.ontology_id)"
          >
            <el-tag size="small" type="warning">{{ h.object_type_display || h.object_type }}</el-tag>
            <span class="hit-display">{{ h.display }}</span>
            <span class="hit-meta">
              按叫法「{{ h.matched_alias }}」（来自 {{ h.matched_alias_system_name || h.matched_alias_system }}）对上的，相似度
              {{ Math.round((h.match_score || 0) * 100) }}%
            </span>
            <code class="hit-id">{{ h.ontology_id }}</code>
          </div>
        </template>
        <el-alert
          v-else-if="searchResult.mode === 'MISS'"
          type="info"
          :closable="true"
          :title="`没找到「${searchResult.query}」`"
          show-icon
          @close="searchResult = null"
        >
          <template #default>
            {{ searchResult.hint || '登记过的编号、简称、别名才搜得到。' }}
            系统认不准的叫法会进<router-link :to="{ path: '/data-issues', query: { tab: 'resolve' } }">数据问题 · 待确认解析结果</router-link>，认过一次以后就能直接搜到。
          </template>
        </el-alert>
      </div>
    </div>

    <!-- 类型 tab + 实例表格 -->
    <el-card shadow="never">
      <el-tabs v-model="activeType">
        <el-tab-pane
          v-for="t in meta.objectTypes"
          :key="t.apiName"
          :name="t.apiName"
        >
          <template #label>
            {{ t.displayName }}
            <el-tag v-if="t.status !== 'ACTIVE'" size="small" type="info" class="tab-tag">草稿</el-tag>
          </template>
        </el-tab-pane>
      </el-tabs>
      <el-table
        v-loading="tableLoading"
        :data="rows"
        stripe
        class="obj-table"
        @row-click="onRowClick"
        @sort-change="onSortChange"
      >
        <el-table-column label="统一编号" width="150" fixed="left">
          <template #default="{ row }">
            <code>{{ row.ontology_id }}</code>
          </template>
        </el-table-column>
        <el-table-column
          v-for="c in columns"
          :key="c.api_name"
          min-width="120"
          show-overflow-tooltip
          :sortable="isNumeric(c) ? 'custom' : false"
          :prop="c.api_name"
        >
          <template #header>
            {{ c.display_name }}
            <span class="col-mode">{{ MODE_TEXT[c.mode] || '' }}</span>
          </template>
          <template #default="{ row }">{{ cellText(row.props?.[c.api_name]) }}</template>
        </el-table-column>
        <el-table-column label="数据更新于" width="120">
          <template #default="{ row }">{{ relativeTime(row.synced_at) }}</template>
        </el-table-column>
      </el-table>
      <div v-if="!tableLoading && !rows.length" class="empty-hint">
        还没有数据——到<router-link to="/sync-overview">同步概览</router-link>点「立即全部同步」抓一批过来
      </div>
    </el-card>

    <!-- 统计：对象集上的分组与指标（T3） -->
    <el-card v-if="activeType" shadow="never" class="agg-card">
      <template #header>
        <div class="agg-head">
          <span>统计（按某个字段把这类对象分组，看数量或数值指标）</span>
        </div>
      </template>
      <div class="agg-toolbar">
        <span class="agg-label">按</span>
        <el-select v-model="aggGroupBy" clearable placeholder="不分组" style="width: 240px">
          <el-option v-for="g in aggOpts.groupable" :key="g.key" :value="g.key" :label="g.label + (g.mode === 'FUNCTION' ? '（函数算出）' : g.mode === 'LINK' ? '（沿关系）' : '')" />
        </el-select>
        <span class="agg-label">再按</span>
        <el-select v-model="aggGroupBy2" clearable placeholder="（可选）第二级" style="width: 200px">
          <el-option v-for="g in aggOpts.groupable.filter((x) => x.key !== aggGroupBy)" :key="g.key" :value="g.key" :label="g.label" />
        </el-select>
        <span class="agg-label">分组，看</span>
        <el-select v-model="aggMetrics" multiple collapse-tags collapse-tags-tooltip style="width: 360px">
          <el-option v-for="m in metricOptions" :key="m.value" :value="m.value" :label="m.label" />
        </el-select>
        <el-button type="primary" :loading="aggLoading" :disabled="!aggMetrics.length" @click="runAggregate">统计</el-button>
      </div>

      <div v-if="aggResult" class="agg-result">
        <div class="agg-summary">
          共 {{ aggResult.total }} 个{{ aggResult.object_type?.display_name }}
          <template v-if="aggResult.group_by">，按「{{ aggResult.group_by.label }}」分成 {{ aggResult.rows.length }} 组</template>
        </div>
        <div class="agg-body">
          <el-table :data="aggResult.rows" size="small" stripe class="agg-table">
            <template v-if="aggResult.group_by?.levels?.length === 2">
              <el-table-column :label="aggResult.group_by.levels[0].label" min-width="140">
                <template #default="{ row }">{{ row.group_1 }}</template>
              </el-table-column>
              <el-table-column :label="aggResult.group_by.levels[1].label" min-width="120">
                <template #default="{ row }">{{ row.group_2 }}</template>
              </el-table-column>
            </template>
            <el-table-column v-else :label="aggResult.group_by?.label || '分组'" min-width="160">
              <template #default="{ row }">{{ row.group }}</template>
            </el-table-column>
            <el-table-column v-for="m in aggResult.metrics" :key="m.key" :label="m.label" width="130" align="right">
              <template #default="{ row }">{{ cellText(row[m.key]) }}</template>
            </el-table-column>
          </el-table>
          <div class="agg-chart">
            <div class="chart-head">
              <span class="chart-title">{{ chartMetricLabel }}</span>
              <el-select v-if="aggResult.metrics.length > 1" v-model="aggChartMetric" size="small" style="width: 160px">
                <el-option v-for="m in aggResult.metrics" :key="m.key" :value="m.key" :label="m.label" />
              </el-select>
            </div>
            <div v-for="r in chartRows" :key="r.group" class="bar-row" :title="`${r.group}：${cellText(r.value)}`">
              <span class="bar-label">{{ r.group }}</span>
              <span class="bar-track"><span class="bar-fill" :style="{ width: r.pct + '%' }"></span></span>
              <span class="bar-value">{{ cellText(r.value) }}</span>
            </div>
          </div>
        </div>
      </div>
      <div v-else class="agg-hint">按一个字段分组看数量，或再选一个数值字段看平均 / 合计；可以沿关系按关联对象分组。AI 问答里的「有多少 / 分布」问题走的也是这个统计。</div>
    </el-card>
  </div>
</template>

<style scoped>
.agg-card {
  margin-top: var(--space-4);
}
.agg-head {
  font-weight: var(--fw-semibold);
}
.agg-toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.agg-label {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.agg-result {
  margin-top: var(--space-4);
}
.agg-summary {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  margin-bottom: var(--space-3);
}
.agg-body {
  display: grid;
  grid-template-columns: minmax(320px, 1fr) minmax(320px, 1fr);
  gap: var(--space-5);
  align-items: start;
}
.chart-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: var(--space-3);
}
.chart-title {
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  color: var(--c-text-strong);
}
.bar-row {
  display: grid;
  grid-template-columns: 120px 1fr 64px;
  align-items: center;
  gap: var(--space-2);
  padding: 3px 0;
}
.bar-label {
  font-size: var(--fs-sm);
  color: var(--c-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bar-track {
  display: block;
  height: 12px;
  background: var(--bg-sunken);
  border-radius: 4px;
  overflow: hidden;
}
.bar-fill {
  display: block;
  height: 100%;
  background: var(--c-accent);
  border-radius: 0 4px 4px 0;
  transition: width 0.3s;
}
.bar-value {
  font-size: var(--fs-sm);
  color: var(--c-text-strong);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.agg-hint {
  margin-top: var(--space-3);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.search-box {
  max-width: 720px;
  margin: 0 auto 18px;
}
.search-hint {
  text-align: center;
  color: var(--c-text-muted);
  font-size: var(--fs-xs);
  margin-top: 6px;
}
.search-result {
  margin-top: var(--space-3);
}
.result-title {
  font-size: var(--fs-sm);
  color: var(--c-text);
  margin-bottom: var(--space-2);
}
.hit-card {
  display: flex;
  align-items: center;
  gap: 10px;
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: 10px var(--space-4);
  margin-bottom: var(--space-2);
  cursor: pointer;
}
.hit-card:hover {
  background: var(--bg-hover);
}
.hit-display {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.hit-meta {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  flex: 1;
}
.hit-id {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.tab-tag {
  margin-left: 4px;
}
.obj-table {
  cursor: pointer;
}
.col-mode {
  font-size: 11px;
  color: var(--c-text-faint);
}
.empty-hint {
  text-align: center;
  color: var(--c-text-muted);
  font-size: var(--fs-sm);
  padding: var(--space-6) 0;
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
}
</style>
