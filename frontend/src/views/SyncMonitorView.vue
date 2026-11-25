<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import PipelinePanel from '../components/PipelinePanel.vue'
import SyncOverview from '../components/SyncOverview.vue'
import QualityCheckPanel from '../components/QualityCheckPanel.vue'
import ResolveResultPanel from '../components/ResolveResultPanel.vue'
import { relativeTime } from '../utils/format'
import { getSyncState, onSyncState, runOnce, setEnabled } from '../local/scheduler'

const router = useRouter()
const route = useRoute()

/**
 * 数据管道（2026-11-25）四个页签：
 *   管道（每类业务对象一条：输入表 → 取列与清洗 → 认人 → 合并结果，见 components/PipelinePanel.vue）
 *   → 同步概览（每类对象有多少、各系统里的叫法认上多少、还有几条待确认，见 components/SyncOverview.vue）
 *   → 数据质量检查（只报错的信息表，源系统改好后自动关闭，见 components/QualityCheckPanel.vue）
 *   → 待确认解析结果（实体解析认不准、要人确认的，见 components/ResolveResultPanel.vue）。
 * 顶部是全局同步（自动 / 立即全部同步 / 整表重拉）。当前页签记在地址栏 ?tab=，只看某类对象记在 ?only=。
 */
const TABS = ['sync', 'overview', 'quality', 'resolve']
const LEGACY_TAB = { issues: 'quality', identity: 'resolve', pending: 'resolve' }
const tabOf = (t) => (TABS.includes(t) ? t : LEGACY_TAB[t] || 'sync')
const tab = ref(tabOf(route.query.tab))
watch(tab, (t) => {
  if (route.query.tab !== t) router.replace({ query: { tab: t } })
})

const meta = useMetaStore()
const panel = ref(null)

/* ---------------- 数据质量检查 / 待确认解析结果（页签数字、同步概览共用） ---------------- */
const candidates = ref([])
const alerts = ref([])
const stats = ref([])
const pendingLoading = ref(false)
const statsLoading = ref(false)
/** 只看某类业务对象（同步概览、管道上点数字时带过来） */
const objectFilter = ref(typeof route.query.only === 'string' ? route.query.only : '')

const pendingByType = computed(() => {
  const m = {}
  for (const x of candidates.value) {
    const k = x.object_type?.api_name
    if (k) m[k] = (m[k] || 0) + 1
  }
  return m
})

/** 只有第一次加载显示转圈；之后静默刷新，并沿用已有的记录对象，正在认的那条上选中的设备不会丢 */
let pendingLoaded = false
async function loadPending() {
  if (!pendingLoaded) pendingLoading.value = true
  try {
    const [c, a] = await Promise.all([api.identityCandidates(), api.listDqAlerts('OPEN')])
    const old = new Map(candidates.value.map((x) => [x.id, x]))
    candidates.value = (c || []).map((x) => old.get(x.id) || x)
    alerts.value = a || []
    pendingLoaded = true
  } catch {
    /* 拦截器已提示 */
  } finally {
    pendingLoading.value = false
  }
}
async function loadStats() {
  if (!stats.value.length) statsLoading.value = true
  try {
    stats.value = (await api.identityStats()) || []
  } catch {
    /* 拦截器已提示 */
  } finally {
    statsLoading.value = false
  }
}
function reloadAll() {
  loadPending()
  loadStats()
}

/** 认完一条：先从列表里拿掉（逐条认人接着看下一条），再刷新数字 */
function onDecided(id) {
  candidates.value = candidates.value.filter((c) => c.id !== id)
  loadStats()
  panel.value?.refresh()
}

/**
 * 同步概览点「待确认」数字：切到待确认解析结果，只看这类对象。
 * 筛选放在地址栏（?only=）：换地址时整页会重新挂载，存在本页变量里会丢。
 */
function openPending(typeApi) {
  router.replace({ query: { tab: 'resolve', ...(typeApi ? { only: typeApi } : {}) } })
}

/**
 * 必填设置在管道的列设置里：切到「管道」页签、选中这个对象并打开那一列。
 * 目标放在地址栏（?object=&column=）：换地址时页面会重新挂载，靠组件实例传不过去。
 */
function goColumnRule({ object, column }) {
  router.replace({ query: { tab: 'sync', object, column } })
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
  await panel.value?.refresh()
  reloadAll()
}

onMounted(async () => {
  if (!meta.objectTypes.length) await meta.loadObjectTypes().catch(() => {})
  reloadAll()
  // 自动同步在后台跑，跑完刷新本页数据
  let lastSeen = syncState.value.lastRunAt
  unsubscribe = onSyncState((next) => {
    syncState.value = next
    // 只在这一轮真有数据变化时静默刷新数字和列表；不调 meta.bump()——它会让整页重新挂载，看起来像网页自己刷新
    if (next.lastRunAt && next.lastRunAt !== lastSeen) {
      lastSeen = next.lastRunAt
      if ((next.lastResult?.stats?.fetched ?? 0) > 0) {
        panel.value?.refresh()
        reloadAll()
      }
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
    <el-tabs v-model="tab" class="ingest-tabs">
      <el-tab-pane label="管道" name="sync">
    <!-- 全局同步 -->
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
                <template v-if="lastSummary.stats.dq_alerts">，<a href="#" @click.prevent="tab = 'quality'">{{ lastSummary.stats.dq_alerts }} 条数据质量问题 →</a></template>
                <template v-if="lastSummary.stats.unmatched_to_candidates">，<a href="#" @click.prevent="tab = 'resolve'">{{ lastSummary.stats.unmatched_to_candidates }} 条待确认 →</a></template>
              </template>
            </template>
          </div>
        </div>
      </div>
      <div class="sync-tip">平时每轮只读上次以来有变化的行；装入场景包后会自动完整同步一次。</div>
    </div>

    <PipelinePanel ref="panel" :initial-object="Number(route.query.object) || null" :initial-column="Number(route.query.column) || null" @changed="reloadAll" />
      </el-tab-pane>

      <el-tab-pane label="同步概览" name="overview">
        <SyncOverview :stats="stats" :loading="statsLoading" :pending-by-type="pendingByType" @open-pending="openPending" />
      </el-tab-pane>

      <el-tab-pane :label="alerts.length ? `数据质量检查（${alerts.length}）` : '数据质量检查'" name="quality">
        <QualityCheckPanel v-if="tab === 'quality'" v-model:object-filter="objectFilter" :alerts="alerts" :loading="pendingLoading" />
      </el-tab-pane>

      <el-tab-pane :label="candidates.length ? `待确认解析结果（${candidates.length}）` : '待确认解析结果'" name="resolve">
        <ResolveResultPanel
          v-if="tab === 'resolve'"
          v-model:object-filter="objectFilter"
          :candidates="candidates"
          :loading="pendingLoading"
          @decided="onDecided"
          @reload="reloadAll"
        />
      </el-tab-pane>
    </el-tabs>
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
