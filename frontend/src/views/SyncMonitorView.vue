<script setup>
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { fmtTime, relativeTime, durationMs } from '../utils/format'

const router = useRouter()
const meta = useMetaStore()

const tasks = ref([])
const tasksLoading = ref(false)
const runsMap = reactive({}) // taskId -> runs[]
const runsLoading = reactive({})

const alerts = ref([])
const alertsLoading = ref(false)
const alertFilter = ref('OPEN')

const logsOpen = ref([])
const logs = ref([])
const logsLoading = ref(false)
const logsLoaded = ref(false)

// 新建任务
const taskDialogVisible = ref(false)
const taskSaving = ref(false)
const taskForm = reactive({
  objectTypeId: null,
  sourceSystemId: null,
  cronExpr: '0 0/10 * * * ?',
  collection: '',
  recordKeyField: '',
})

const RUN_STATUS_TAG = { SUCCESS: 'success', FAILED: 'danger', RUNNING: 'warning' }
// 展示用：运行状态 / 问题类型的大白话
const RUN_STATUS_TEXT = { SUCCESS: '成功', FAILED: '失败', RUNNING: '进行中' }
const RULE_TEXT = {
  UNKNOWN_ENUM: '出现没见过的代码',
  REQUIRED_MISSING: '必填字段是空的',
  TYPE_ERROR: '格式不对',
}

onMounted(async () => {
  if (!meta.objectTypes.length || !meta.sourceSystems.length) await meta.loadAll().catch(() => {})
  loadTasks()
  loadAlerts()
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

function statsSummary(stats) {
  if (!stats) return '—'
  return `拉取 ${stats.fetched ?? 0} · 认出 ${stats.matched ?? 0} · 入库 ${stats.upserted ?? 0} · 待确认 ${stats.unmatched_to_candidates ?? 0} · 数据问题 ${stats.dq_alerts ?? 0}`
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
      ElMessageBox.alert(
        `拉取 ${s.fetched ?? 0} 条，认出 ${s.matched ?? 0} 条，入库 ${s.upserted ?? 0} 条，` +
          `${s.unmatched_to_candidates ?? 0} 条待人工确认，发现 ${s.dq_alerts ?? 0} 个数据问题。`,
        '同步完成',
        { confirmButtonText: '知道了' }
      ).catch(() => {})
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

async function onLogsToggle(names) {
  if (names.length && !logsLoaded.value) {
    logsLoading.value = true
    try {
      logs.value = (await api.listVirtualFetchLogs()) || []
      logsLoaded.value = true
    } catch (e) {
      /* 拦截器已提示 */
    } finally {
      logsLoading.value = false
    }
  }
}

function openTaskDialog() {
  Object.assign(taskForm, {
    objectTypeId: null,
    sourceSystemId: null,
    cronExpr: '0 0/10 * * * ?',
    collection: '',
    recordKeyField: '',
  })
  taskDialogVisible.value = true
}

async function saveTask() {
  if (!taskForm.objectTypeId || !taskForm.sourceSystemId || !taskForm.collection) {
    ElMessage.warning('请选择业务对象、数据来源，并填写数据表名')
    return
  }
  taskSaving.value = true
  try {
    const config = { collection: taskForm.collection }
    if (taskForm.recordKeyField) config.record_key_field = taskForm.recordKeyField
    await api.createSyncTask({
      objectTypeId: taskForm.objectTypeId,
      sourceSystemId: taskForm.sourceSystemId,
      cronExpr: taskForm.cronExpr || null,
      config,
    })
    ElMessage.success('同步任务已创建')
    taskDialogVisible.value = false
    await loadTasks()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    taskSaving.value = false
  }
}
</script>

<template>
  <div>
    <!-- 同步任务 -->
    <el-card shadow="never" class="block">
      <template #header>
        <div class="card-head">
          <span>同步任务</span>
          <el-button size="small" type="primary" plain @click="openTaskDialog">新建任务</el-button>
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
                    <el-tag size="small" :type="RUN_STATUS_TAG[r.status] || 'info'">{{ RUN_STATUS_TEXT[r.status] || r.status }}</el-tag>
                  </template>
                </el-table-column>
                <el-table-column label="拉取" width="70">
                  <template #default="{ row: r }">{{ r.stats?.fetched ?? '—' }}</template>
                </el-table-column>
                <el-table-column label="认出" width="90">
                  <template #default="{ row: r }">{{ r.stats?.matched ?? '—' }}</template>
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
                <el-table-column label="错误" min-width="140" show-overflow-tooltip>
                  <template #default="{ row: r }">{{ r.errorMsg || '—' }}</template>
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
        <el-table-column prop="cron_expr" label="同步周期" width="130">
          <template #default="{ row }">
            <code>{{ row.cron_expr || '—' }}</code>
          </template>
        </el-table-column>
        <el-table-column label="上次同步" width="160" show-overflow-tooltip>
          <template #default="{ row }">{{ row.last_watermark || '—' }}</template>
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
              <el-button size="small" type="warning" plain @click="goFixCodeMap(row)">去翻译这个代码</el-button>
              <el-button size="small" type="primary" plain :loading="row._replaying" @click="replay(row)">补好了，核销</el-button>
            </template>
            <span v-else class="dim">已解决 {{ relativeTime(row.resolved_at) }}</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="!alertsLoading && !alerts.length" class="empty-hint">没有数据问题</div>
    </el-card>

    <!-- 穿透日志 -->
    <el-collapse v-model="logsOpen" class="block" @change="onLogsToggle">
      <el-collapse-item title="实时取数记录（对象详情页「x秒前取的」就来自这里）" name="logs">
        <el-table v-loading="logsLoading" :data="logs" size="small" stripe max-height="360">
          <el-table-column prop="propertyDefId" label="字段 ID" width="110" />
          <el-table-column prop="ontologyId" label="统一编号" width="150">
            <template #default="{ row }">
              <code>{{ row.ontologyId }}</code>
            </template>
          </el-table-column>
          <el-table-column prop="latencyMs" label="耗时(ms)" width="100" />
          <el-table-column label="怎么取的" width="100">
            <template #default="{ row }">
              <el-tag size="small" :type="row.cacheHit ? 'info' : 'success'" effect="plain">
                {{ row.cacheHit ? '走缓存' : '现取的' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="结果" width="80">
            <template #default="{ row }">
              <el-tag size="small" :type="row.success ? 'success' : 'danger'">{{ row.success ? '成功' : '失败' }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="时间" min-width="150">
            <template #default="{ row }">{{ relativeTime(row.fetchedAt) }}</template>
          </el-table-column>
        </el-table>
        <div v-if="!logsLoading && logsLoaded && !logs.length" class="empty-hint">还没有实时取数记录</div>
      </el-collapse-item>
    </el-collapse>

    <!-- 新建任务对话框 -->
    <el-dialog v-model="taskDialogVisible" title="新建同步任务" width="480px">
      <el-form :model="taskForm" label-width="110px">
        <el-form-item label="业务对象" required>
          <el-select v-model="taskForm.objectTypeId" style="width: 100%">
            <el-option
              v-for="t in meta.objectTypes"
              :key="t.id"
              :label="`${t.displayName}（${t.apiName}）`"
              :value="t.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="数据来源" required>
          <el-select v-model="taskForm.sourceSystemId" style="width: 100%">
            <el-option
              v-for="s in meta.sourceSystems"
              :key="s.id"
              :label="`${s.name}（${s.code}）`"
              :value="s.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="同步周期">
          <el-input v-model="taskForm.cronExpr" placeholder="cron 表达式，如 0 0/10 * * * ?（每 10 分钟）" />
        </el-form-item>
        <el-form-item label="数据表" required>
          <el-input v-model="taskForm.collection" placeholder="来源系统里的数据表名，如 customers" />
        </el-form-item>
        <el-form-item label="记录编号字段">
          <el-input v-model="taskForm.recordKeyField" placeholder="如 crm_id（可留空用默认）" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="taskDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="taskSaving" @click="saveTask">创建</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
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
