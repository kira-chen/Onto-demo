<script setup>
import { onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { relativeTime, cellText, MODE_LABEL_LIVE } from '../utils/format'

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
      ElMessage.success(`「${query}」直达 ${h.display}`)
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

function goDetail(type, ontologyId) {
  router.push(`/objects/${type}/${encodeURIComponent(ontologyId)}`)
}

function onRowClick(row) {
  goDetail(activeType.value, row.ontology_id)
}
</script>

<template>
  <div>
    <!-- 检索框 -->
    <div class="search-box">
      <el-input
        v-model="q"
        size="large"
        placeholder="输入任意叫法，如：华东精密"
        clearable
        @keyup.enter="doSearch"
      >
        <template #append>
          <el-button :loading="searching" @click="doSearch">检索</el-button>
        </template>
      </el-input>
      <div class="search-hint">走别名台账精确/模糊匹配——「客户催货」的第一跳</div>

      <div v-if="searchResult" class="search-result">
        <template v-if="searchResult.mode === 'CANDIDATES'">
          <div class="result-title">「{{ searchResult.query }}」命中多个候选：</div>
          <div
            v-for="h in searchResult.hits"
            :key="h.object_type + h.ontology_id"
            class="hit-card"
            @click="goDetail(h.object_type, h.ontology_id)"
          >
            <el-tag size="small" type="warning">{{ h.object_type_display || h.object_type }}</el-tag>
            <span class="hit-display">{{ h.display }}</span>
            <span class="hit-meta">
              经别名「{{ h.matched_alias }}」（{{ h.matched_alias_system }}）匹配，相似度
              {{ Math.round((h.match_score || 0) * 100) }}%
            </span>
            <code class="hit-id">{{ h.ontology_id }}</code>
          </div>
        </template>
        <el-alert
          v-else-if="searchResult.mode === 'MISS'"
          type="info"
          :closable="true"
          :title="`未找到「${searchResult.query}」`"
          :description="searchResult.hint || '可到身份对齐工作台登记该叫法'"
          show-icon
          @close="searchResult = null"
        />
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
            <el-tag v-if="t.status !== 'ACTIVE'" size="small" type="info" class="tab-tag">DRAFT</el-tag>
          </template>
        </el-tab-pane>
      </el-tabs>
      <el-table
        v-loading="tableLoading"
        :data="rows"
        stripe
        class="obj-table"
        @row-click="onRowClick"
      >
        <el-table-column label="ontology_id" width="150" fixed="left">
          <template #default="{ row }">
            <code>{{ row.ontology_id }}</code>
          </template>
        </el-table-column>
        <el-table-column
          v-for="c in columns"
          :key="c.api_name"
          min-width="120"
          show-overflow-tooltip
        >
          <template #header>
            {{ c.display_name }}
            <span class="col-mode">{{ MODE_LABEL_LIVE[c.mode] || '' }}</span>
          </template>
          <template #default="{ row }">{{ cellText(row.props?.[c.api_name]) }}</template>
        </el-table-column>
        <el-table-column label="同步时间" width="120">
          <template #default="{ row }">{{ relativeTime(row.synced_at) }}</template>
        </el-table-column>
      </el-table>
      <div v-if="!tableLoading && !rows.length" class="empty-hint">
        暂无实例数据——可到「同步监控」页对该类型执行「立即同步」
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
  color: #909399;
  font-size: 12px;
  margin-top: 6px;
}
.search-result {
  margin-top: 12px;
}
.result-title {
  font-size: 13px;
  color: #606266;
  margin-bottom: 8px;
}
.hit-card {
  display: flex;
  align-items: center;
  gap: 10px;
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
  padding: 10px 14px;
  margin-bottom: 8px;
  cursor: pointer;
}
.hit-card:hover {
  border-color: #409eff;
  box-shadow: 0 2px 8px rgba(64, 158, 255, 0.15);
}
.hit-display {
  font-weight: 600;
}
.hit-meta {
  font-size: 12px;
  color: #909399;
  flex: 1;
}
.hit-id {
  font-family: monospace;
  font-size: 12px;
  color: #909399;
}
.tab-tag {
  margin-left: 4px;
}
.obj-table {
  cursor: pointer;
}
.col-mode {
  font-size: 11px;
  color: #a8abb2;
}
.empty-hint {
  text-align: center;
  color: #909399;
  font-size: 13px;
  padding: 24px 0;
}
code {
  font-family: monospace;
  font-size: 12px;
}
</style>
