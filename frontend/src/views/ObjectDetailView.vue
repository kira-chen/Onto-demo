<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import * as api from '../api'
import { relativeTime, cellText, MODE_LABEL_LIVE, MODE_TAG } from '../utils/format'

const route = useRoute()
const router = useRouter()

const detail = ref(null)
const loading = ref(false)

const agentVisible = ref(false)
const agentLoading = ref(false)
const agentJson = ref('')

const typeParam = computed(() => route.params.type)
const idParam = computed(() => route.params.id)

onMounted(load)
watch(() => [route.params.type, route.params.id], load)

async function load() {
  if (!typeParam.value || !idParam.value) return
  loading.value = true
  try {
    detail.value = await api.getObject(typeParam.value, idParam.value)
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

async function refreshProp(p) {
  p._refreshing = true
  try {
    const np = await api.refreshObjectProp(typeParam.value, idParam.value, p.api_name)
    const idx = detail.value.properties.findIndex((x) => x.api_name === p.api_name)
    if (idx >= 0) detail.value.properties[idx] = np
    ElMessage.success(`「${np.display_name || p.display_name}」已重新穿透`)
  } catch (e) {
    p._refreshing = false
  }
}

function badgeTime(p) {
  const b = p.badge || {}
  if (b.mode === 'MATERIALIZED') return `同步于 ${relativeTime(b.synced_at)}`
  if (b.mode === 'VIRTUAL') return `取数 ${relativeTime(b.fetched_at)}`
  if (b.mode === 'DERIVED') return '读取时计算'
  return ''
}

function goTarget(targetType, ontologyId) {
  router.push(`/objects/${targetType}/${encodeURIComponent(ontologyId)}`)
}

async function openAgentView() {
  agentVisible.value = true
  agentLoading.value = true
  agentJson.value = ''
  try {
    const res = await api.agentView(typeParam.value, idParam.value)
    agentJson.value = JSON.stringify(res, null, 2)
  } catch (e) {
    agentJson.value = '// 获取失败'
  } finally {
    agentLoading.value = false
  }
}
</script>

<template>
  <div v-loading="loading" class="detail-page">
    <template v-if="detail">
      <!-- 头部 -->
      <div class="head-card">
        <div>
          <el-button link @click="router.push('/objects')">← 返回列表</el-button>
          <div class="head-main">
            <span class="head-display">{{ detail.display }}</span>
            <code class="head-id">{{ detail.ontology_id }}</code>
            <el-tag size="small" type="warning">{{ detail.object_type?.display_name || typeParam }}</el-tag>
          </div>
          <div class="head-sub">行级同步时间：{{ relativeTime(detail.synced_at) }}</div>
        </div>
        <el-button type="primary" plain @click="openAgentView">agent 视角</el-button>
      </div>

      <!-- 属性卡片网格 -->
      <div class="section-title">属性（带来源徽章）</div>
      <div class="prop-grid">
        <div v-for="p in detail.properties" :key="p.api_name" class="prop-card" :class="{ degraded: p.status === 'DEGRADED', unavailable: p.status === 'UNAVAILABLE' }">
          <div class="prop-head">
            <span class="prop-name">{{ p.display_name }}</span>
            <el-button
              v-if="p.mode === 'VIRTUAL'"
              size="small"
              link
              type="primary"
              :loading="p._refreshing"
              @click="refreshProp(p)"
            >刷新</el-button>
          </div>

          <div class="prop-value-line">
            <template v-if="p.status === 'UNAVAILABLE'">
              <span class="value unavailable-text">值不可用</span>
              <el-tooltip :content="p.error || '穿透失败'">
                <span class="warn-icon">⚠</span>
              </el-tooltip>
            </template>
            <template v-else>
              <span class="value">{{ cellText(p.value) }}</span>
              <el-tooltip v-if="p.status === 'UNKNOWN_CODE'" :content="`未知码值，原始值「${p.raw_value}」，已生成 DQ 告警`">
                <span class="warn-icon">⚠</span>
              </el-tooltip>
              <el-tooltip v-if="p.status === 'DEGRADED'" :content="p.error || '源不可用，已降级'">
                <el-tag size="small" type="warning" effect="dark" class="degraded-tag">降级：最后成功值</el-tag>
              </el-tooltip>
            </template>
          </div>

          <div class="prop-badges">
            <el-tag size="small" :type="MODE_TAG[p.badge?.mode || p.mode] || 'info'">
              {{ MODE_LABEL_LIVE[p.badge?.mode || p.mode] || p.mode }}
            </el-tag>
            <span v-if="p.badge?.source_name" class="badge-src">{{ p.badge.source_name }}</span>
            <span class="badge-time">{{ badgeTime(p) }}</span>
            <el-tag v-if="p.badge?.mode === 'VIRTUAL' && p.badge?.cache_hit" size="small" type="info" effect="plain">缓存</el-tag>
          </div>
          <div v-if="p.badge?.mode === 'DERIVED' && p.badge?.formula" class="prop-formula">
            <code>{{ p.badge.formula }}</code>
          </div>
        </div>
      </div>

      <!-- 别名区 -->
      <div class="section-title">别名（这张表越用越厚）</div>
      <div class="alias-box">
        <el-tooltip
          v-for="a in detail.aliases || []"
          :key="a.id"
          :content="`${a.alias_system} · 置信度 ${a.confidence} · ${a.confirmed_by}`"
        >
          <el-tag class="chip" effect="plain">{{ a.alias_value }}</el-tag>
        </el-tooltip>
        <span v-if="!(detail.aliases || []).length" class="empty-text">暂无别名</span>
      </div>

      <!-- 关系区 -->
      <div class="section-title">关系（对象图导航）</div>
      <div class="links-area">
        <div v-for="l in detail.links || []" :key="l.api_name + l.direction" class="link-block">
          <div class="link-head">
            <span class="link-arrow">{{ l.direction === 'OUT' ? '→' : '←' }}</span>
            <span class="link-name">{{ l.display_name }}</span>
            <el-tag size="small" type="info" effect="plain">{{ l.cardinality }}</el-tag>
            <span class="link-target-type">{{ l.target_type }}</span>
          </div>
          <div class="link-targets">
            <div
              v-for="t in l.targets || []"
              :key="t.ontology_id"
              class="target-item"
              @click="goTarget(l.target_type, t.ontology_id)"
            >
              <span class="target-display">{{ t.display }}</span>
              <code class="target-id">{{ t.ontology_id }}</code>
            </div>
            <span v-if="!(l.targets || []).length" class="empty-text">暂无关联对象</span>
          </div>
        </div>
        <span v-if="!(detail.links || []).length" class="empty-text">该类型未定义关系</span>
      </div>
    </template>

    <!-- agent 视角对话框 -->
    <el-dialog v-model="agentVisible" title="agent 视角 — 带血缘元数据的对象 JSON" width="720px" top="5vh">
      <div v-loading="agentLoading">
        <pre class="json-view">{{ agentJson }}</pre>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.detail-page {
  min-height: 300px;
}
.head-card {
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
  padding: 14px 18px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 16px;
}
.head-main {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 6px 0;
}
.head-display {
  font-size: 20px;
  font-weight: 700;
}
.head-id {
  font-family: monospace;
  color: #909399;
}
.head-sub {
  font-size: 12px;
  color: #909399;
}
.section-title {
  font-weight: 600;
  margin: 18px 0 10px;
  color: #303133;
}
.prop-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 12px;
}
.prop-card {
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
  padding: 12px 14px;
}
.prop-card.degraded {
  border-color: #e6a23c;
}
.prop-card.unavailable {
  border-color: #f56c6c;
  background: #fef0f0;
}
.prop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.prop-name {
  font-size: 12px;
  color: #909399;
}
.prop-value-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 6px 0 8px;
  flex-wrap: wrap;
}
.value {
  font-size: 20px;
  font-weight: 600;
  word-break: break-all;
}
.unavailable-text {
  color: #f56c6c;
}
.warn-icon {
  color: #e6a23c;
  font-size: 16px;
  cursor: help;
}
.degraded-tag {
  cursor: help;
}
.prop-badges {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12px;
}
.badge-src {
  color: #606266;
}
.badge-time {
  color: #909399;
}
.prop-formula {
  margin-top: 6px;
}
.alias-box {
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
  padding: 12px 14px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.chip {
  margin: 0;
}
.links-area {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.link-block {
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
  padding: 12px 14px;
}
.link-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.link-arrow {
  font-size: 16px;
  color: #409eff;
  font-weight: 700;
}
.link-name {
  font-weight: 600;
}
.link-target-type {
  font-family: monospace;
  font-size: 12px;
  color: #909399;
}
.link-targets {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.target-item {
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px solid #dcdfe6;
  border-radius: 6px;
  padding: 6px 10px;
  cursor: pointer;
}
.target-item:hover {
  border-color: #409eff;
  background: #ecf5ff;
}
.target-display {
  font-weight: 500;
}
.target-id {
  font-family: monospace;
  font-size: 11px;
  color: #909399;
}
.empty-text {
  color: #c0c4cc;
  font-size: 12px;
}
code {
  font-family: monospace;
  font-size: 12px;
  background: #f5f7fa;
  padding: 1px 5px;
  border-radius: 3px;
}
</style>
