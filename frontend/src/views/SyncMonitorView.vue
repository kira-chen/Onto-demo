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
  return `拉取 ${stats.fetched ?? 0} · 命中 ${stats.matched ?? 0} · 落库 ${stats.upserted ?? 0} · 转候选 ${stats.unmatched_to_candidates ?? 0} · 告警 ${stats.dq_alerts ?? 0}`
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
        `拉取 ${s.fetched ?? 0} 条，归户命中 ${s.matched ?? 0}，落库 ${s.upserted ?? 0}，` +
          `未归户转候选 ${s.unmatched_to_candidates ?? 0}，DQ 告警 ${s.dq_alerts ?? 0}。`,
        `同步完成（${run?.status || 'SUCCESS'}）`,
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
        `重放成功，「${row.raw_value}」已映射为「${res.mapped_value}」` +
          (res.closed_alerts ? `，关闭 ${res.closed_alerts} 条告警` : '')
      )
      await loadAlerts()
    } else {
      ElMessage.warning(res.message || '仍无法映射，请先补码表')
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
    ElMessage.warning('请选择对象类型、源系统并填写数据集名')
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
              <div class="runs-title">运行历史</div>
              <el-table :data="runsMap[row.id] || []" size="small" border>
                <el-table-column label="开始时间" width="170">
                  <template #default="{ row: r }">{{ fmtTime(r.startedAt) }}</template>
                </el-table-column>
                <el-table-column label="状态" width="100">
                  <template #default="{ row: r }">
                    <el-tag size="small" :type="RUN_STATUS_TAG[r.status] || 'info'">{{ r.status }}</el-tag>
                  </template>
                </el-table-column>
                <el-table-column label="拉取" width="70">
                  <template #default="{ row: r }">{{ r.stats?.fetched ?? '—' }}</template>
                </el-table-column>
                <el-table-column label="归户命中" width="90">
                  <template #default="{ row: r }">{{ r.stats?.matched ?? '—' }}</template>
                </el-table-column>
                <el-table-column label="落库" width="70">
                  <template #default="{ row: r }">{{ r.stats?.upserted ?? '—' }}</template>
                </el-table-column>
                <el-table-column label="转候选" width="80">
                  <template #default="{ row: r }">{{ r.stats?.unmatched_to_candidates ?? '—' }}</template>
                </el-table-column>
                <el-table-column label="DQ告警" width="80">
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
        <el-table-column label="对象类型 × 源系统" min-width="180">
          <template #default="{ row }">
            <b>{{ row.object_type?.display_name }}</b>
            <span class="dim"> × {{ row.source_system?.name }}</span>
            <el-tag v-if="row.source_system?.status !== 'ACTIVE'" size="small" type="danger" class="src-off">源已停用</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="cron_expr" label="调度" width="130">
          <template #default="{ row }">
            <code>{{ row.cron_expr || '—' }}</code>
          </template>
        </el-table-column>
        <el-table-column label="水位线" width="160" show-overflow-tooltip>
          <template #default="{ row }">{{ row.last_watermark || '—' }}</template>
        </el-table-column>
        <el-table-column label="上次运行" min-width="260">
          <template #default="{ row }">
            <template v-if="row.last_run">
              <el-tag size="small" :type="RUN_STATUS_TAG[row.last_run.status] || 'info'">{{ row.last_run.status }}</el-tag>
              <span class="dim run-stats">{{ statsSummary(row.last_run.stats) }}</span>
            </template>
            <span v-else class="dim">从未运行</span>
          </template>
        </el-table-column>
        <el-table-column label="启用" width="80">
          <template #default="{ row }">
            <el-switch :model-value="!!row.enabled" @change="(v) => toggleTask(row, v)" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <el-button size="small" type="primary" :loading="row._running" @click="runNow(row)">立即同步</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <!-- DQ 告警 -->
    <el-card shadow="never" class="block">
      <template #header>
        <div class="card-head">
          <span>数据质量告警（未知码值不静默塞给 LLM，在边界上变工单）</span>
          <el-radio-group v-model="alertFilter" size="small" @change="loadAlerts">
            <el-radio-button value="OPEN">仅 OPEN</el-radio-button>
            <el-radio-button value="ALL">全部</el-radio-button>
          </el-radio-group>
        </div>
      </template>
      <el-table v-loading="alertsLoading" :data="alerts" stripe>
        <el-table-column label="对象类型" width="110">
          <template #default="{ row }">{{ row.object_type?.display_name || '—' }}</template>
        </el-table-column>
        <el-table-column label="属性" width="130">
          <template #default="{ row }">
            {{ row.property?.display_name }}
            <code class="dim">{{ row.property?.api_name }}</code>
          </template>
        </el-table-column>
        <el-table-column prop="ontology_id" label="ontology_id" width="130">
          <template #default="{ row }">
            <code>{{ row.ontology_id }}</code>
          </template>
        </el-table-column>
        <el-table-column label="原始值" width="100">
          <template #default="{ row }">
            <el-tag size="small" type="danger" effect="plain">{{ row.raw_value }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="rule" label="规则" width="140" />
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'OPEN' ? 'danger' : 'success'">{{ row.status }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="时间" width="120">
          <template #default="{ row }">{{ relativeTime(row.created_at) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="170" fixed="right">
          <template #default="{ row }">
            <template v-if="row.status === 'OPEN'">
              <el-button size="small" type="warning" plain @click="goFixCodeMap(row)">去补码表</el-button>
              <el-button size="small" type="primary" plain :loading="row._replaying" @click="replay(row)">重放</el-button>
            </template>
            <span v-else class="dim">已解决 {{ relativeTime(row.resolved_at) }}</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="!alertsLoading && !alerts.length" class="empty-hint">暂无告警</div>
    </el-card>

    <!-- 穿透日志 -->
    <el-collapse v-model="logsOpen" class="block" @change="onLogsToggle">
      <el-collapse-item title="虚拟属性穿透日志（对象 360° 「x秒前实时」徽章的数据来源）" name="logs">
        <el-table v-loading="logsLoading" :data="logs" size="small" stripe max-height="360">
          <el-table-column prop="propertyDefId" label="属性定义 ID" width="110" />
          <el-table-column prop="ontologyId" label="ontology_id" width="150">
            <template #default="{ row }">
              <code>{{ row.ontologyId }}</code>
            </template>
          </el-table-column>
          <el-table-column prop="latencyMs" label="延迟(ms)" width="100" />
          <el-table-column label="缓存" width="90">
            <template #default="{ row }">
              <el-tag size="small" :type="row.cacheHit ? 'info' : 'success'" effect="plain">
                {{ row.cacheHit ? '缓存命中' : '现场穿透' }}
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
        <div v-if="!logsLoading && logsLoaded && !logs.length" class="empty-hint">暂无穿透记录</div>
      </el-collapse-item>
    </el-collapse>

    <!-- 新建任务对话框 -->
    <el-dialog v-model="taskDialogVisible" title="新建同步任务" width="480px">
      <el-form :model="taskForm" label-width="110px">
        <el-form-item label="对象类型" required>
          <el-select v-model="taskForm.objectTypeId" style="width: 100%">
            <el-option
              v-for="t in meta.objectTypes"
              :key="t.id"
              :label="`${t.displayName}（${t.apiName}）`"
              :value="t.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="源系统" required>
          <el-select v-model="taskForm.sourceSystemId" style="width: 100%">
            <el-option
              v-for="s in meta.sourceSystems"
              :key="s.id"
              :label="`${s.name}（${s.code}）`"
              :value="s.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="cron 表达式">
          <el-input v-model="taskForm.cronExpr" placeholder="如 0 0/10 * * * ?" />
        </el-form-item>
        <el-form-item label="数据集" required>
          <el-input v-model="taskForm.collection" placeholder="源系统 collection 名，如 customers" />
        </el-form-item>
        <el-form-item label="记录主键字段">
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
  margin-bottom: 16px;
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.runs-box {
  padding: 8px 16px 12px;
}
.runs-title {
  font-size: 12px;
  color: #909399;
  margin-bottom: 8px;
}
.dim {
  color: #909399;
  font-size: 12px;
}
.run-stats {
  margin-left: 8px;
}
.src-off {
  margin-left: 6px;
}
.empty-hint {
  text-align: center;
  color: #909399;
  font-size: 13px;
  padding: 18px 0;
}
code {
  font-family: monospace;
  font-size: 12px;
  background: #f5f7fa;
  padding: 1px 5px;
  border-radius: 3px;
}
</style>
