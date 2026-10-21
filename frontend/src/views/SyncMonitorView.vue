<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { useScenarioStore } from '../stores/scenario'
import SourceTables from '../components/SourceTables.vue'
import { fmtTime, relativeTime, durationMs } from '../utils/format'
import { getSyncState, onSyncState, runOnce, setEnabled, SYNC_INTERVAL_MS } from '../local/scheduler'

const router = useRouter()
const route = useRoute()

/**
 * 三个页签（2026-10-20）：源数据（原「场景设置」里的原始表）→ 同步（来源系统 + 同步任务）→ 数据问题。
 * 当前页签记在地址栏 ?tab=，「场景信息」里点某张源表会带 ?tab=source&table=… 直接打开它。
 */
const TABS = ['source', 'sync', 'issues']
const tab = ref(TABS.includes(route.query.tab) ? route.query.tab : 'source')
watch(tab, (t) => {
  if (route.query.tab !== t) router.replace({ query: { ...route.query, tab: t, table: t === 'source' ? route.query.table : undefined } })
})
const initialTable = computed(() => (typeof route.query.table === 'string' ? route.query.table : ''))
const openAlertCount = computed(() => alerts.value.filter((a) => a.status === 'OPEN').length)
const meta = useMetaStore()
const scenarioCode = computed(() => useScenarioStore().current)

const tasks = ref([])
const tasksLoading = ref(false)
const runsMap = reactive({}) // taskId -> runs[]
const runsLoading = reactive({})

const alerts = ref([])
const alertsLoading = ref(false)
const alertFilter = ref('OPEN')

/* ---------------- 来源系统（原「数据来源」页并入，2026-10-19） ---------------- */
const sources = ref([])
const sourcesLoading = ref(false)
/** 来源 code -> 场景包 code（「看源数据」链接用） */
const sourceScenario = ref({})

async function loadSources() {
  sourcesLoading.value = true
  try {
    sources.value = (await api.listSourceSystems()) || []
    meta.sourceSystems = sources.value
    const map = {}
    await Promise.all(
      sources.value.map(async (s) => {
        try {
          const cols = (await api.listCollections(s.id)) || []
          const hit = cols.find((c) => c.scenario_code)
          if (hit) map[s.code] = hit.scenario_code
        } catch {
          /* 没有可预览的表就没有链接 */
        }
      })
    )
    sourceScenario.value = map
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    sourcesLoading.value = false
  }
}

/** el-switch before-change：停用前确认（下游：对象详情页里来自该系统的实时字段会降级显示最后一次取到的值） */
function beforeToggleSource(row) {
  return async () => {
    if (row.status === 'ACTIVE') {
      try {
        await ElMessageBox.confirm(
          `停用「${row.name}」后，同步任务会跳过它，对象详情里来自这个系统的实时字段会取不到新值（显示最后一次取到的值）。确定停用吗？`,
          '停用业务系统',
          { type: 'warning', confirmButtonText: '确定停用', cancelButtonText: '取消' }
        )
      } catch {
        return false
      }
    }
    const next = row.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'
    try {
      await api.updateSourceSystem(row.id, { status: next })
      ElMessage.success(next === 'ACTIVE' ? '已启用' : '已停用')
      await Promise.all([loadSources(), loadTasks()])
      return true
    } catch (e) {
      return false
    }
  }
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
      '会清空所有任务的增量水位，把每张源表从头完整拉一遍。数据按主键覆盖，不会产生重复；源表大时耗时更久。',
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
  const { succeeded, total, failed, skipped, stats } = result
  const parts = [`${succeeded}/${total} 个任务成功`]
  if (failed) parts.push(`${failed} 个失败`)
  if (skipped) parts.push(`${skipped} 个跳过`)
  if ((stats.fetched ?? 0) === 0) {
    parts.push(`扫描 ${stats.scanned ?? 0} 条，没有新增或变化`)
  } else {
    parts.push(`${stats.fetched} 条有变化，写入 ${stats.upserted} 条`)
    if (stats.unmatched_to_candidates) parts.push(`${stats.unmatched_to_candidates} 条待确认`)
    if (stats.dq_alerts) parts.push(`${stats.dq_alerts} 条数据问题`)
  }
  const msg = parts.join('，')
  if (failed) ElMessage.warning(msg)
  else ElMessage.success(msg)
  await Promise.all([loadTasks(), loadAlerts()])
  meta.bump()
}

const RUN_STATUS_TAG = { SUCCESS: 'success', FAILED: 'danger', RUNNING: 'warning' }
// 展示用：运行状态 / 问题类型的大白话
const RUN_STATUS_TEXT = { SUCCESS: '成功', FAILED: '失败', RUNNING: '进行中' }
const RULE_TEXT = {
  UNKNOWN_ENUM: '出现没见过的代码',
  REQUIRED_MISSING: '必填字段是空的',
  TYPE_ERROR: '格式不对',
  CONSTRAINT_VIOLATION: '不符合值类型约束',
}

onMounted(async () => {
  if (!meta.objectTypes.length) await meta.loadObjectTypes().catch(() => {})
  loadSources()
  loadTasks()
  loadAlerts()
  // 自动同步在后台跑，跑完刷新本页数据
  let lastSeen = syncState.value.lastRunAt
  unsubscribe = onSyncState((next) => {
    syncState.value = next
    if (next.lastRunAt && next.lastRunAt !== lastSeen) {
      lastSeen = next.lastRunAt
      loadTasks()
      loadAlerts()
      meta.bump()
    }
  })
  ticker = setInterval(() => (nowTs.value = Date.now()), 1000)
})

onUnmounted(() => {
  if (unsubscribe) unsubscribe()
  if (ticker) clearInterval(ticker)
})

async function loadTasks() {
  tasksLoading.value = true
  try {
    tasks.value = (await api.listSyncTasks()) || []
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    tasksLoading.value = false
  }
}

/** 一次运行的摘要。增量口径：扫描 = 源表总行数，新增/变化 = 本轮真正拉取的 */
function statsSummary(stats) {
  if (!stats) return '—'
  const scanned = stats.scanned ?? stats.fetched ?? 0
  const fetched = stats.fetched ?? 0
  if (fetched === 0) return `扫描 ${scanned} 条，没有新增或变化`
  const parts = [`扫描 ${scanned} 条，其中 ${fetched} 条有变化`, `入库 ${stats.upserted ?? 0}`]
  if (stats.unmatched_to_candidates) parts.push(`待确认 ${stats.unmatched_to_candidates}`)
  if (stats.dq_alerts) parts.push(`数据问题 ${stats.dq_alerts}`)
  return parts.join(' · ')
}

async function onExpand(row, expandedRows) {
  if (expandedRows.some((r) => r.id === row.id)) await loadRuns(row.id)
}

async function loadRuns(taskId) {
  runsLoading[taskId] = true
  try {
    runsMap[taskId] = (await api.listSyncRuns(taskId)) || []
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    runsLoading[taskId] = false
  }
}

async function toggleTask(row, enabled) {
  try {
    await api.updateSyncTask(row.id, { enabled })
    ElMessage.success(enabled ? '任务已启用' : '任务已停用')
    await loadTasks()
  } catch (e) {
    await loadTasks()
  }
}

async function runNow(row) {
  row._running = true
  try {
    const run = await api.runSyncTask(row.id)
    const s = run?.stats || {}
    if (run?.status === 'FAILED') {
      ElMessage.error(`同步失败：${run.errorMsg || '未知错误'}`)
    } else {
      const scanned = s.scanned ?? s.fetched ?? 0
      const msg =
        (s.fetched ?? 0) === 0
          ? `扫描 ${scanned} 条，自上次同步以来没有新增或变化，本轮无需入库。`
          : `扫描 ${scanned} 条，其中 ${s.fetched} 条有变化：认出 ${s.matched ?? 0} 条，入库 ${s.upserted ?? 0} 条，` +
            `${s.unmatched_to_candidates ?? 0} 条待人工确认，发现 ${s.dq_alerts ?? 0} 个数据问题。`
      ElMessageBox.alert(msg, '同步完成', { confirmButtonText: '知道了' }).catch(() => {})
    }
    await loadTasks()
    if (runsMap[row.id]) await loadRuns(row.id)
    await loadAlerts()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    row._running = false
  }
}

async function loadAlerts() {
  alertsLoading.value = true
  try {
    alerts.value = (await api.listDqAlerts(alertFilter.value === 'OPEN' ? 'OPEN' : undefined)) || []
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    alertsLoading.value = false
  }
}

function goFixCodeMap(row) {
  router.push({
    path: '/modeling',
    query: { objectTypeId: row.object_type_id, propertyId: row.property_def_id },
  })
}

async function replay(row) {
  row._replaying = true
  try {
    const res = await api.replayDqAlert(row.id)
    if (res.resolved) {
      ElMessage.success(
        `已核销：代码「${row.raw_value}」现在翻译为「${res.mapped_value}」` +
          (res.closed_alerts ? `，顺带解决了 ${res.closed_alerts} 条同类问题` : '')
      )
      await loadAlerts()
    } else {
      ElMessage.warning(res.message || '还是翻译不了，请先去把这个代码补进翻译表')
    }
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    row._replaying = false
  }
}

</script>

<template>
  <div>
    <el-tabs v-model="tab" class="ingest-tabs">
      <el-tab-pane label="源数据" name="source">
        <SourceTables v-if="scenarioCode && tab === 'source'" :code="scenarioCode" :initial-table="initialTable" @go-sync="tab = 'sync'" />
      </el-tab-pane>

      <el-tab-pane label="同步" name="sync">
    <!-- 来源系统 -->
    <el-card shadow="never" class="block">
      <template #header>
        <div class="card-head">
          <span>来源系统（随场景包登记；停用后同步任务跳过它、实时字段降级）</span>
        </div>
      </template>
      <el-table v-loading="sourcesLoading" :data="sources" size="small" stripe>
        <el-table-column label="系统" min-width="200">
          <template #default="{ row }">
            <b>{{ row.name }}</b>
            <code class="dim src-code">{{ row.code }}</code>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="110">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'ACTIVE' ? 'success' : 'danger'">{{ row.status === 'ACTIVE' ? '启用中' : '已停用' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="启停" width="90">
          <template #default="{ row }">
            <el-switch :model-value="row.status === 'ACTIVE'" :before-change="beforeToggleSource(row)" />
          </template>
        </el-table-column>
        <el-table-column label="源数据" min-width="160">
          <template #default="{ row }">
            <router-link v-if="sourceScenario[row.code]" :to="`/scenarios/${sourceScenario[row.code]}`">到场景包里看它的表 →</router-link>
            <span v-else class="dim">—</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="!sourcesLoading && !sources.length" class="empty-hint">还没有来源系统，先到<router-link :to="`/scenarios/${scenarioCode}`">场景信息</router-link>装入这个场景包</div>
    </el-card>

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
                <template v-if="lastSummary.stats.unmatched_to_candidates">，<router-link to="/identity">{{ lastSummary.stats.unmatched_to_candidates }} 条待确认 →</router-link></template>
                <template v-if="lastSummary.stats.dq_alerts">，{{ lastSummary.stats.dq_alerts }} 条数据问题</template>
              </template>
            </template>
          </div>
        </div>
      </div>
      <div class="sync-tip">增量同步：每轮只拉取自上次同步以来有变化的记录，按「权威源先跑」的顺序整体执行。装入场景包后会自动全量同步一次。</div>
    </div>

    <!-- 同步任务 -->
    <el-card shadow="never" class="block">
      <template #header>
        <div class="card-head">
          <span>同步任务（随场景包或 AI 建模生成：一个业务对象 × 一个来源系统）</span>
        </div>
      </template>
      <el-table v-loading="tasksLoading" :data="tasks" stripe row-key="id" @expand-change="onExpand">
        <el-table-column type="expand">
          <template #default="{ row }">
            <div class="runs-box" v-loading="runsLoading[row.id]">
              <div class="runs-title">历史同步记录</div>
              <el-table :data="runsMap[row.id] || []" size="small" border>
                <el-table-column label="开始时间" width="170">
                  <template #default="{ row: r }">{{ fmtTime(r.startedAt) }}</template>
                </el-table-column>
                <el-table-column label="状态" width="100">
                  <template #default="{ row: r }">
                    <el-tooltip :content="r.errorMsg || ''" :disabled="!r.errorMsg" placement="top">
                      <el-tag size="small" :type="RUN_STATUS_TAG[r.status] || 'info'">{{ RUN_STATUS_TEXT[r.status] || r.status }}</el-tag>
                    </el-tooltip>
                  </template>
                </el-table-column>
                <el-table-column label="有变化" width="80">
                  <template #default="{ row: r }">
                    <span :class="{ 'zero-change': (r.stats?.fetched ?? 0) === 0 }">{{ r.stats?.fetched ?? '—' }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="入库" width="70">
                  <template #default="{ row: r }">{{ r.stats?.upserted ?? '—' }}</template>
                </el-table-column>
                <el-table-column label="待确认" width="80">
                  <template #default="{ row: r }">{{ r.stats?.unmatched_to_candidates ?? '—' }}</template>
                </el-table-column>
                <el-table-column label="数据问题" width="90">
                  <template #default="{ row: r }">{{ r.stats?.dq_alerts ?? '—' }}</template>
                </el-table-column>
                <el-table-column label="耗时" width="80">
                  <template #default="{ row: r }">{{ durationMs(r.startedAt, r.finishedAt) }}</template>
                </el-table-column>
              </el-table>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="业务对象 × 数据来源" min-width="180">
          <template #default="{ row }">
            <b>{{ row.object_type?.display_name }}</b>
            <span class="dim"> × {{ row.source_system?.name }}</span>
            <el-tag v-if="row.source_system?.status !== 'ACTIVE'" size="small" type="danger" class="src-off">来源系统已停用</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="增量水位" width="150">
          <template #header>
            <el-tooltip content="只拉取源记录变更时间晚于这个时刻的数据。清空水位即可整表重拉。" placement="top">
              <span>增量水位</span>
            </el-tooltip>
          </template>
          <template #default="{ row }">
            <template v-if="row.last_watermark">
              <div>{{ fmtTime(row.last_watermark) }}</div>
              <div class="dim wm-sub">之后变的才拉</div>
            </template>
            <span v-else class="dim">未同步（下轮全量）</span>
          </template>
        </el-table-column>
        <el-table-column label="上次同步结果" min-width="260">
          <template #default="{ row }">
            <template v-if="row.last_run">
              <el-tag size="small" :type="RUN_STATUS_TAG[row.last_run.status] || 'info'">{{ RUN_STATUS_TEXT[row.last_run.status] || row.last_run.status }}</el-tag>
              <span class="dim run-stats">{{ statsSummary(row.last_run.stats) }}</span>
            </template>
            <span v-else class="dim">还没同步过</span>
          </template>
        </el-table-column>
        <el-table-column label="启用" width="80">
          <template #default="{ row }">
            <el-switch :model-value="!!row.enabled" @change="(v) => toggleTask(row, v)" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="140" fixed="right">
          <template #default="{ row }">
            <el-button size="small" type="primary" :loading="row._running" @click="runNow(row)">现在同步一次</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

      </el-tab-pane>

      <el-tab-pane :label="alertFilter === 'OPEN' && openAlertCount ? `数据问题（${openAlertCount}）` : '数据问题'" name="issues">
    <!-- DQ 告警 -->
    <el-card shadow="never" class="block">
      <template #header>
        <div class="card-head">
          <span>数据问题（同步时发现的异常，不悄悄放过，都记在这里等人处理）</span>
          <el-radio-group v-model="alertFilter" size="small" @change="loadAlerts">
            <el-radio-button value="OPEN">只看待处理</el-radio-button>
            <el-radio-button value="ALL">全部</el-radio-button>
          </el-radio-group>
        </div>
      </template>
      <el-table v-loading="alertsLoading" :data="alerts" stripe>
        <el-table-column label="业务对象" width="110">
          <template #default="{ row }">{{ row.object_type?.display_name || '—' }}</template>
        </el-table-column>
        <el-table-column label="字段" width="130">
          <template #default="{ row }">
            {{ row.property?.display_name }}
            <code class="dim">{{ row.property?.api_name }}</code>
          </template>
        </el-table-column>
        <el-table-column prop="ontology_id" label="统一编号" width="130">
          <template #default="{ row }">
            <code>{{ row.ontology_id }}</code>
          </template>
        </el-table-column>
        <el-table-column label="问题值" width="100">
          <template #default="{ row }">
            <el-tag size="small" type="danger" effect="plain">{{ row.raw_value }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="是什么问题" width="160">
          <template #default="{ row }">{{ RULE_TEXT[row.rule] || row.rule }}</template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'OPEN' ? 'danger' : 'success'">{{ row.status === 'OPEN' ? '待处理' : '已解决' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="时间" width="120">
          <template #default="{ row }">{{ relativeTime(row.created_at) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="230" fixed="right">
          <template #default="{ row }">
            <template v-if="row.status === 'OPEN'">
              <el-button size="small" type="warning" plain @click="goFixCodeMap(row)">{{ row.rule === 'UNKNOWN_ENUM' ? '去翻译这个代码' : '去看字段定义' }}</el-button>
              <el-button size="small" type="primary" plain :loading="row._replaying" @click="replay(row)">补好了，核销</el-button>
            </template>
            <span v-else class="dim">已解决 {{ relativeTime(row.resolved_at) }}</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="!alertsLoading && !alerts.length" class="empty-hint">没有数据问题</div>
    </el-card>

      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.src-code {
  margin-left: var(--space-2);
  font-size: var(--fs-xs);
}
.wm-sub {
  font-size: var(--fs-xs);
}
.zero-change {
  color: var(--c-text-faint);
}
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
.block {
  margin-bottom: var(--space-4);
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.runs-box {
  padding: var(--space-2) var(--space-4) var(--space-3);
}
.runs-title {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  margin-bottom: var(--space-2);
}
.dim {
  color: var(--c-text-muted);
  font-size: var(--fs-xs);
}
.run-stats {
  margin-left: var(--space-2);
}
.src-off {
  margin-left: 6px;
}
.empty-hint {
  text-align: center;
  color: var(--c-text-muted);
  font-size: var(--fs-sm);
  padding: 18px 0;
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  background: var(--bg-sunken);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
}
</style>
