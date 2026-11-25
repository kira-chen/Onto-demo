<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import PipelinePanel from '../components/PipelinePanel.vue'
import IdentityView from './IdentityView.vue'
import { relativeTime } from '../utils/format'
import { getSyncState, onSyncState, runOnce, setEnabled, SYNC_INTERVAL_MS } from '../local/scheduler'

const router = useRouter()
const route = useRoute()

/**
 * 数据管道（2026-11-24 由「数据接入」改名，与本体映射拆开）：三个页签按管道的步骤排——
 *   管道（每类业务对象一条：输入表 → 取列与清洗 → 认人 → 合并结果，见 components/PipelinePanel.vue）
 *   → 错误数据（清洗与合并时发现：字段值不合规、认人用的列为空、多行取值不一致）
 *   → 不匹配数据（认人时认不出是谁的行，等人选；原「身份合并」页，2026-11-24 收进来）。
 * 顶部是全局同步（自动 / 立即全部同步 / 整表重拉）。当前页签记在地址栏 ?tab=。
 * 源数据在「场景信息 → 源数据」（/scenarios/:code/sources）。
 */
const TABS = ['sync', 'identity', 'issues']
const tab = ref(TABS.includes(route.query.tab) ? route.query.tab : 'sync')
watch(tab, (t) => {
  if (route.query.tab !== t) router.replace({ query: { tab: t } })
})
const openAlertCount = computed(() => alerts.value.filter((a) => a.status === 'OPEN').length)
/** 认人页签上的待确认数 */
const pendingCount = ref(0)
async function loadPending() {
  try {
    pendingCount.value = ((await api.identityCandidates()) || []).length
  } catch {
    /* 取不到不影响页面 */
  }
}
const meta = useMetaStore()
const panel = ref(null)

const alerts = ref([])
const alertsLoading = ref(false)
const alertFilter = ref('OPEN')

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
    if (stats.dq_alerts) parts.push(`${stats.dq_alerts} 条错误数据`)
    if (stats.unmatched_to_candidates) parts.push(`${stats.unmatched_to_candidates} 条不匹配数据`)
  }
  const msg = parts.join('，')
  if (failed) ElMessage.warning(msg)
  else ElMessage.success(msg)
  await Promise.all([panel.value?.refresh(), loadAlerts()])
  meta.bump()
}

// 展示用：问题类型的大白话
const RULE_TEXT = {
  UNKNOWN_ENUM: '出现没见过的代码',
  REQUIRED_MISSING: '必填字段是空的',
  TYPE_ERROR: '格式不对',
  CONSTRAINT_VIOLATION: '不符合值类型约束',
  MULTI_VALUE: '多行取值不一致',
  KEY_MISSING: '认人用的列为空，这一行没进认人',
}

/**
 * 类型 / 必填问题：规则在管道的列设置里——切到「管道」页签、选中这个对象并打开那一列。
 * 目标放在地址栏（?object=&column=）：换地址时页面会重新挂载，靠组件实例传不过去。
 */
function goColumnRule(row) {
  router.replace({ query: { tab: 'sync', object: row.object_type_id, column: row.property_def_id } })
}

onMounted(async () => {
  if (!meta.objectTypes.length) await meta.loadObjectTypes().catch(() => {})
  loadAlerts()
  loadPending()
  // 自动同步在后台跑，跑完刷新本页数据
  let lastSeen = syncState.value.lastRunAt
  unsubscribe = onSyncState((next) => {
    syncState.value = next
    if (next.lastRunAt && next.lastRunAt !== lastSeen) {
      lastSeen = next.lastRunAt
      panel.value?.refresh()
      loadAlerts()
      loadPending()
      meta.bump()
    }
  })
  ticker = setInterval(() => (nowTs.value = Date.now()), 1000)
})

onUnmounted(() => {
  if (unsubscribe) unsubscribe()
  if (ticker) clearInterval(ticker)
})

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
                <template v-if="lastSummary.stats.dq_alerts">，<a href="#" @click.prevent="tab = 'issues'">{{ lastSummary.stats.dq_alerts }} 条错误数据 →</a></template>
                <template v-if="lastSummary.stats.unmatched_to_candidates">，<a href="#" @click.prevent="tab = 'identity'">{{ lastSummary.stats.unmatched_to_candidates }} 条不匹配数据 →</a></template>
              </template>
            </template>
          </div>
        </div>
      </div>
      <div class="sync-tip">增量同步：每轮只拉取自上次同步以来有变化的记录，按「权威源先跑」的顺序整体执行。装入场景包后会自动全量同步一次。</div>
    </div>

    <PipelinePanel ref="panel" :initial-object="Number(route.query.object) || null" :initial-column="Number(route.query.column) || null" @changed="loadAlerts" />

      </el-tab-pane>

      <el-tab-pane :label="alertFilter === 'OPEN' && openAlertCount ? `错误数据（${openAlertCount}）` : '错误数据'" name="issues">
    <!-- DQ 告警 -->
    <el-card shadow="never" class="block">
      <template #header>
        <div class="card-head">
          <span>错误数据：字段值不合规、认人用的列为空、同一对象多行取值不一致</span>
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
        <el-table-column prop="ontology_id" label="编号" width="150">
          <template #default="{ row }">
            <code v-if="row.ontology_id">{{ row.ontology_id }}</code>
            <span v-else-if="row.source_row" class="dim">源表行 {{ row.source_row }}</span>
          </template>
        </el-table-column>
        <el-table-column label="问题值" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">
            <el-tag size="small" type="danger" effect="plain">{{ row.raw_value ?? '（空）' }}</el-tag>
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
        <el-table-column label="操作" width="240" fixed="right">
          <template #default="{ row }">
            <template v-if="row.status === 'OPEN'">
              <!-- 按规则所在的位置给去处：码表、值类型在业务对象；类型、必填在管道的列设置；多行不一致要等源系统改正 -->
              <template v-if="row.rule === 'UNKNOWN_ENUM'">
                <el-button size="small" type="warning" plain @click="goFixCodeMap(row)">去补码表</el-button>
                <el-button size="small" type="primary" plain :loading="row._replaying" @click="replay(row)">补好了，核销</el-button>
              </template>
              <el-button v-else-if="row.rule === 'CONSTRAINT_VIOLATION'" size="small" type="warning" plain @click="goFixCodeMap(row)">去看值类型</el-button>
              <el-button v-else-if="row.rule === 'TYPE_ERROR' || row.rule === 'REQUIRED_MISSING'" size="small" type="warning" plain @click="goColumnRule(row)">去看列设置</el-button>
              <span v-else class="dim">源系统改正后，运行管道自动关闭</span>
            </template>
            <span v-else class="dim">已解决 {{ relativeTime(row.resolved_at) }}</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="!alertsLoading && !alerts.length" class="empty-hint">没有错误数据</div>
    </el-card>

      </el-tab-pane>

      <el-tab-pane :label="pendingCount ? `不匹配数据（${pendingCount}）` : '不匹配数据'" name="identity">
        <IdentityView v-if="tab === 'identity'" @changed="loadPending" />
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
.block {
  margin-bottom: var(--space-4);
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.dim {
  color: var(--c-text-muted);
  font-size: var(--fs-xs);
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
