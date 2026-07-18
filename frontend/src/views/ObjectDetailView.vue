<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import * as api from '../api'
import { relativeTime, cellText, MODE_TAG } from '../utils/format'

// 取数方式的通俗叫法（仅展示用）
const MODE_TEXT = { MATERIALIZED: '定时同步', VIRTUAL: '实时获取', DERIVED: '自动计算' }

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
    ElMessage.success(`「${np.display_name || p.display_name}」已重新取到最新值`)
  } catch (e) {
    p._refreshing = false
  }
}

function badgeTime(p) {
  const b = p.badge || {}
  if (b.mode === 'MATERIALIZED') return `${relativeTime(b.synced_at)}同步的`
  if (b.mode === 'VIRTUAL') return `${relativeTime(b.fetched_at)}取的`
  if (b.mode === 'DERIVED') return '查看时现算的'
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
          <div class="head-sub">数据更新于：{{ relativeTime(detail.synced_at) }}</div>
        </div>
        <el-button type="primary" plain @click="openAgentView">给 AI 看的版本</el-button>
      </div>

      <!-- 属性卡片网格 -->
      <div class="section-title">字段（每个值都标了从哪来、多新鲜）</div>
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
            >重新取一次</el-button>
          </div>

          <div class="prop-value-line">
            <template v-if="p.status === 'UNAVAILABLE'">
              <span class="value unavailable-text">暂时取不到</span>
              <el-tooltip :content="p.error || '来源系统连不上'">
                <span class="warn-icon">⚠</span>
              </el-tooltip>
            </template>
            <template v-else>
              <span class="value">{{ cellText(p.value) }}</span>
              <el-tooltip v-if="p.status === 'UNKNOWN_CODE'" :content="`这个代码还没翻译（来源系统里存的是「${p.raw_value}」），已记为一条数据问题`">
                <span class="warn-icon">⚠</span>
              </el-tooltip>
              <el-tooltip v-if="p.status === 'DEGRADED'" :content="p.error || '来源系统连不上，这是最后一次取到的值'">
                <el-tag size="small" type="warning" effect="dark" class="degraded-tag">连不上，显示最后取到的值</el-tag>
              </el-tooltip>
            </template>
          </div>

          <div class="prop-badges">
            <span v-if="p.badge?.source_name" class="badge-src">{{ p.badge.source_name }}</span>
            <el-tag size="small" :type="MODE_TAG[p.badge?.mode || p.mode] || 'info'">
              {{ MODE_TEXT[p.badge?.mode || p.mode] || p.mode }}
            </el-tag>
            <span class="badge-time">{{ badgeTime(p) }}</span>
            <el-tag v-if="p.badge?.mode === 'VIRTUAL' && p.badge?.cache_hit" size="small" type="info" effect="plain">缓存</el-tag>
          </div>
          <div v-if="p.badge?.mode === 'DERIVED' && p.badge?.formula" class="prop-formula">
            <code>= {{ p.badge.formula }}</code>
          </div>
        </div>
      </div>

      <!-- 别名区 -->
      <div class="section-title">它的各种叫法（鼠标悬浮看来自哪里）</div>
      <div class="alias-box">
        <el-tooltip
          v-for="a in detail.aliases || []"
          :key="a.id"
          :content="`来自 ${a.alias_system} · 可信度 ${a.confidence} · ${a.confirmed_by}`"
        >
          <el-tag class="chip" effect="plain">{{ a.alias_value }}</el-tag>
        </el-tooltip>
        <span v-if="!(detail.aliases || []).length" class="empty-text">还没登记过别的叫法</span>
      </div>

      <!-- 关系区 -->
      <div class="section-title">关联的对象（点一下跳过去看）</div>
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
            <span v-if="!(l.targets || []).length" class="empty-text">暂无关联的对象</span>
          </div>
        </div>
        <span v-if="!(detail.links || []).length" class="empty-text">这类对象还没定义关联</span>
      </div>
    </template>

    <!-- agent 视角对话框 -->
    <el-dialog v-model="agentVisible" title="给 AI 看的版本 — AI 取数时拿到的就是这份带来源说明的数据" width="720px" top="5vh">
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
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-4) 18px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: var(--space-4);
}
.head-main {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin: 6px 0;
}
.head-display {
  font-size: 20px;
  font-weight: var(--fw-bold);
  color: var(--c-text-strong);
}
.head-id {
  font-family: var(--font-mono);
  color: var(--c-text-muted);
}
.head-sub {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.section-title {
  font-weight: var(--fw-semibold);
  margin: 18px 0 10px;
  color: var(--c-text-strong);
}
.prop-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: var(--space-3);
}
.prop-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
}
.prop-card.degraded {
  border-color: var(--c-warning);
}
.prop-card.unavailable {
  border-color: var(--c-danger);
  background: var(--c-danger-soft);
}
.prop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.prop-name {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.prop-value-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 6px 0 8px;
  flex-wrap: wrap;
}
.value {
  font-size: 20px;
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  word-break: break-all;
}
.unavailable-text {
  color: var(--c-danger);
}
.warn-icon {
  color: var(--c-warning);
  font-size: 16px;
  cursor: help;
}
.degraded-tag {
  cursor: help;
}
.prop-badges {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  font-size: var(--fs-xs);
}
.badge-src {
  color: var(--c-text);
}
.badge-time {
  color: var(--c-text-muted);
}
.prop-formula {
  margin-top: 6px;
}
.alias-box {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.chip {
  margin: 0;
}
.links-area {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.link-block {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
}
.link-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: var(--space-2);
}
.link-arrow {
  font-size: 16px;
  color: var(--c-accent);
  font-weight: var(--fw-bold);
}
.link-name {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.link-target-type {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.link-targets {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.target-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  padding: 6px 10px;
  cursor: pointer;
}
.target-item:hover {
  background: var(--bg-hover);
}
.target-display {
  font-weight: var(--fw-medium);
}
.target-id {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--c-text-muted);
}
.empty-text {
  color: var(--c-text-faint);
  font-size: var(--fs-xs);
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  background: var(--bg-sunken);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
}
</style>
