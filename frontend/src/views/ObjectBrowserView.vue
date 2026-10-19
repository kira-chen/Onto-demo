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
  if (t) loadTable()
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
            系统拿不准的叫法会进<router-link to="/identity">身份合并</router-link>的待确认队列，确认一次以后就能直达。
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
        还没有数据——到<router-link to="/sync">数据接入</router-link>点「立即全部同步」抓一批过来
      </div>
    </el-card>
  </div>
</template>

<style scoped>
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
