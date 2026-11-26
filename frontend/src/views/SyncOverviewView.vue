<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import SyncOverview from '../components/SyncOverview.vue'
import { relativeTime } from '../utils/format'
import { getSyncState, onSyncState, runOnce, setEnabled } from '../local/scheduler'

/**
 * 同步概览（侧栏「语义数据」，2026-11-26 从数据管道页拆出）：全局同步（立即同步 / 自动同步）+ 每类业务对象的数字。
 * 点「待确认」数字跳到「数据问题 · 待确认解析结果」，只看这类对象。
 */
const router = useRouter()

const stats = ref([])
const statsLoading = ref(false)
const candidates = ref([])
const pendingByType = computed(() => {
  const m = {}
  for (const x of candidates.value) {
    const k = x.object_type?.api_name
    if (k) m[k] = (m[k] || 0) + 1
  }
  return m
})

async function reloadAll() {
  if (!stats.value.length) statsLoading.value = true
  try {
    const [s, c] = await Promise.all([api.identityStats(), api.identityCandidates()])
    stats.value = s || []
    candidates.value = c || []
  } catch {
    /* 拦截器已提示 */
  } finally {
    statsLoading.value = false
  }
}

function openPending(typeApi) {
  router.push({ path: '/data-issues', query: { tab: 'resolve', ...(typeApi ? { only: typeApi } : {}) } })
}

/* ---------------- 自动同步 / 全局同步 ---------------- */
const syncState = ref(getSyncState())
const nowTs = ref(Date.now())
let unsubscribe = null
let ticker = null

const autoEnabled = computed({
  get: () => syncState.value.enabled,
  set: (v) => setEnabled(v),
})
// 距下一轮还有多少秒（自动同步开启且不在跑的时候显示）
const countdown = computed(() => {
  const next = syncState.value.nextRunAt
  if (!next || syncState.value.running) return null
  return Math.max(0, Math.ceil((next - nowTs.value) / 1000))
})
const lastRunText = computed(() =>
  syncState.value.lastRunAt ? relativeTime(new Date(syncState.value.lastRunAt).toISOString()) : '还没跑过'
)
const lastSummary = computed(() => syncState.value.lastResult)


/** 清空全部水位后整表重拉一次 */
async function fullResync() {
  try {
    await ElMessageBox.confirm(
      '会把每张源表从头完整读一遍（平时只读有变化的行）。数据按编号覆盖，不会重复；表大时会慢一些。',
      '整表重拉',
      { confirmButtonText: '重拉', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  await api.resetSyncWatermark()
  await runAllNow()
}

/** 手动触发一次全局同步 */
async function runAllNow() {
  const result = runOnce('manual')
  if (!result) {
    ElMessage.info(syncState.value.running ? '正在同步中，请稍候' : '没有可运行的同步任务，先到「场景包」装入一个场景')
    return
  }
  const { succeeded, total, failed, skipped, stats: st } = result
  const parts = [`${succeeded}/${total} 个任务成功`]
  if (failed) parts.push(`${failed} 个失败`)
  if (skipped) parts.push(`${skipped} 个跳过`)
  if ((st.fetched ?? 0) === 0) {
    parts.push(`扫描 ${st.scanned ?? 0} 条，没有新增或变化`)
  } else {
    parts.push(`${st.fetched} 条有变化，写入 ${st.upserted} 条`)
    if (st.dq_alerts) parts.push(`${st.dq_alerts} 条数据质量问题`)
    if (st.unmatched_to_candidates) parts.push(`${st.unmatched_to_candidates} 条待确认`)
  }
  const msg = parts.join('，')
  if (failed) ElMessage.warning(msg)
  else ElMessage.success(msg)
  reloadAll()
}

onMounted(() => {
  reloadAll()
  // 自动同步在后台跑：这一轮真有数据变化时静默刷新数字（不让整页重新挂载）
  let lastSeen = syncState.value.lastRunAt
  unsubscribe = onSyncState((next) => {
    syncState.value = next
    if (next.lastRunAt && next.lastRunAt !== lastSeen) {
      lastSeen = next.lastRunAt
      if ((next.lastResult?.stats?.fetched ?? 0) > 0) reloadAll()
    }
  })
  ticker = setInterval(() => (nowTs.value = Date.now()), 1000)
})

onUnmounted(() => {
  if (unsubscribe) unsubscribe()
  if (ticker) clearInterval(ticker)
})
</script>

<template>
  <div>
    <div class="sync-bar">
      <div class="sync-main">
        <el-button type="primary" :loading="syncState.running" @click="runAllNow">
          {{ syncState.running ? '同步中…' : '立即全部同步' }}
        </el-button>
        <el-button :disabled="syncState.running" @click="fullResync">整表重拉</el-button>
        <div class="sync-meta">
          <div class="sync-line">
            <el-switch v-model="autoEnabled" size="small" />
            <span>每分钟自动同步一次</span>
            <span v-if="autoEnabled && countdown !== null" class="sync-countdown">{{ countdown }} 秒后</span>
            <span v-else-if="!autoEnabled" class="sync-off">已关闭</span>
          </div>
          <div class="sync-line sub">
            上次同步：{{ lastRunText }}
            <template v-if="lastSummary">
              · {{ lastSummary.succeeded }}/{{ lastSummary.total }} 个任务成功
              <template v-if="(lastSummary.stats.fetched ?? 0) === 0">，扫描 {{ lastSummary.stats.scanned ?? 0 }} 条，没有新增或变化</template>
              <template v-else>
                ，{{ lastSummary.stats.fetched }} 条有变化，写入 {{ lastSummary.stats.upserted }} 条
                <template v-if="lastSummary.stats.dq_alerts">，<router-link :to="{ path: '/data-issues', query: { tab: 'quality' } }">{{ lastSummary.stats.dq_alerts }} 条数据质量问题 →</router-link></template>
                <template v-if="lastSummary.stats.unmatched_to_candidates">，<router-link :to="{ path: '/data-issues', query: { tab: 'resolve' } }">{{ lastSummary.stats.unmatched_to_candidates }} 条待确认 →</router-link></template>
              </template>
            </template>
          </div>
        </div>
      </div>
      <div class="sync-tip">平时每轮只读上次以来有变化的行；装入场景包后会自动完整同步一次。</div>
    </div>

    <SyncOverview :stats="stats" :loading="statsLoading" :pending-by-type="pendingByType" @open-pending="openPending" />
  </div>
</template>

<style scoped>
.sync-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3) var(--space-5);
  margin-bottom: var(--space-4);
  padding: var(--space-3) var(--space-4);
  background: var(--bg-sunken);
  border-radius: var(--radius-lg);
}
.sync-main {
  display: flex;
  align-items: center;
  gap: var(--space-4);
}
.sync-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sync-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--fs-sm);
  color: var(--c-text);
}
.sync-line.sub {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.sync-countdown {
  font-variant-numeric: tabular-nums;
  color: var(--c-text-faint);
}
.sync-off {
  color: var(--c-text-faint);
}
.sync-tip {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  max-width: 44ch;
  line-height: var(--lh-base);
}
</style>
