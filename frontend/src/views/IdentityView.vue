<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { cellText } from '../utils/format'

const meta = useMetaStore()

const stats = ref([])
const statsLoading = ref(false)

const activeTab = ref('queue')

// ---- 待确认队列 ----
const candidates = ref([])
const candidatesLoading = ref(false)
const skippedIds = ref(new Set())
const visibleCandidates = computed(() => candidates.value.filter((c) => !skippedIds.value.has(c.id)))

// ---- 别名台账 ----
const ledgerTypeId = ref(null)
const ledger = ref([])
const ledgerLoading = ref(false)

// 手工新增别名
const aliasDialogVisible = ref(false)
const aliasSaving = ref(false)
const aliasForm = reactive({ ontology_id: '', alias_system: '', alias_value: '' })

onMounted(async () => {
  if (!meta.objectTypes.length) await meta.loadObjectTypes().catch(() => {})
  ledgerTypeId.value = meta.objectTypes[0]?.id ?? null
  loadStats()
  loadCandidates()
})

watch(ledgerTypeId, () => loadLedger())
watch(activeTab, (t) => {
  if (t === 'ledger' && ledgerTypeId.value && !ledger.value.length) loadLedger()
})

async function loadStats() {
  statsLoading.value = true
  try {
    stats.value = (await api.identityStats()) || []
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    statsLoading.value = false
  }
}

async function loadCandidates() {
  candidatesLoading.value = true
  try {
    candidates.value = (await api.identityCandidates()) || []
    skippedIds.value = new Set()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    candidatesLoading.value = false
  }
}

async function loadLedger() {
  if (!ledgerTypeId.value) {
    ledger.value = []
    return
  }
  ledgerLoading.value = true
  try {
    ledger.value = (await api.identityLedger(ledgerTypeId.value)) || []
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    ledgerLoading.value = false
  }
}

function scorePercent(c) {
  const s = c.score ?? c.evidence?.name_sim
  return s == null ? null : Math.round(Number(s) * 100)
}

function scoreColor(pct) {
  if (pct >= 90) return '#67c23a'
  if (pct >= 70) return '#e6a23c'
  return '#f56c6c'
}

async function decide(cand, accept) {
  const target = cand.candidate_ontology_id || cand._target || null
  if (accept && !target) {
    ElMessage.warning('无算法候选，请先填写目标 ontology_id 再确认')
    return
  }
  cand._deciding = true
  try {
    const res = await api.decideCandidate(cand.id, {
      accept,
      target_ontology_id: accept ? target : undefined,
      decided_by: '演示用户',
    })
    ElMessage.success(
      accept ? `已确认归户${res?.ontology_id ? ' → ' + res.ontology_id : ''}` : '已标记为「不是同一个」'
    )
    candidates.value = candidates.value.filter((c) => c.id !== cand.id)
    loadStats()
    if (activeTab.value === 'ledger') loadLedger()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    cand._deciding = false
  }
}

function skip(cand) {
  const next = new Set(skippedIds.value)
  next.add(cand.id)
  skippedIds.value = next
}

async function removeAlias(alias) {
  try {
    await ElMessageBox.confirm(
      `确认失效别名「${alias.alias_value}」（${alias.alias_system}）？`,
      '删除别名',
      { type: 'warning' }
    )
  } catch {
    return
  }
  try {
    await api.deleteAlias(alias.id)
    ElMessage.success('别名已删除')
    await loadLedger()
    loadStats()
  } catch (e) {
    /* 拦截器已提示 */
  }
}

function openAliasDialog(row) {
  aliasForm.ontology_id = row?.ontology_id || ''
  aliasForm.alias_system = ''
  aliasForm.alias_value = ''
  aliasDialogVisible.value = true
}

async function saveAlias() {
  if (!aliasForm.ontology_id || !aliasForm.alias_system || !aliasForm.alias_value) {
    ElMessage.warning('请补全 ontology_id、命名空间与别名值')
    return
  }
  aliasSaving.value = true
  try {
    await api.addAlias({
      object_type_id: ledgerTypeId.value,
      ontology_id: aliasForm.ontology_id,
      alias_system: aliasForm.alias_system,
      alias_value: aliasForm.alias_value,
      user: '演示用户',
    })
    ElMessage.success('别名已登记')
    aliasDialogVisible.value = false
    await loadLedger()
    loadStats()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    aliasSaving.value = false
  }
}
</script>

<template>
  <div>
    <!-- 顶部统计条 -->
    <div v-loading="statsLoading" class="stats-bar">
      <div v-for="s in stats" :key="s.object_type" class="stat-group">
        <div class="stat-title">{{ s.display_name }}<span class="stat-api">{{ s.object_type }}</span></div>
        <div class="stat-nums">
          <div class="stat-item">
            <div class="stat-value">{{ s.objects }}</div>
            <div class="stat-label">对象</div>
          </div>
          <div class="stat-item">
            <div class="stat-value">{{ s.aliases }}</div>
            <div class="stat-label">别名</div>
          </div>
          <div class="stat-item">
            <div class="stat-value" :class="{ pending: s.pending > 0 }">{{ s.pending }}</div>
            <div class="stat-label">待确认</div>
          </div>
          <div class="stat-item">
            <div class="stat-value">{{ Math.round((s.multi_source_rate || 0) * 100) }}%</div>
            <div class="stat-label">多源覆盖</div>
          </div>
        </div>
      </div>
      <el-empty v-if="!statsLoading && !stats.length" description="暂无统计数据" :image-size="48" />
    </div>

    <el-tabs v-model="activeTab">
      <!-- 待确认队列 -->
      <el-tab-pane :label="`待确认队列（${visibleCandidates.length}）`" name="queue">
        <div v-loading="candidatesLoading" class="queue">
          <el-empty
            v-if="!candidatesLoading && !visibleCandidates.length"
            description="队列已清空——所有外部叫法都已归户"
          />
          <el-card v-for="c in visibleCandidates" :key="c.id" shadow="hover" class="cand-card">
            <div class="cand-head">
              <el-tag size="small" type="warning">{{ c.object_type?.display_name || c.object_type?.api_name }}</el-tag>
              <span class="cand-id">候选 #{{ c.id }}</span>
            </div>
            <div class="cand-body">
              <!-- 左：外部叫法 -->
              <div class="cand-side">
                <div class="side-title">外部叫法</div>
                <div class="alias-line">
                  <el-tag size="small" type="info">{{ c.alias_system }}</el-tag>
                  <span class="alias-value">{{ c.alias_value }}</span>
                </div>
                <el-descriptions :column="1" size="small" border class="kv">
                  <el-descriptions-item
                    v-for="(v, k) in c.raw_record || {}"
                    :key="k"
                    :label="k"
                  >{{ cellText(v) }}</el-descriptions-item>
                </el-descriptions>
              </div>

              <!-- 中：证据 -->
              <div class="cand-evidence">
                <template v-if="scorePercent(c) !== null">
                  <el-progress
                    type="dashboard"
                    :percentage="scorePercent(c)"
                    :width="110"
                    :color="scoreColor(scorePercent(c))"
                  >
                    <template #default="{ percentage }">
                      <div class="score-num">{{ percentage }}</div>
                      <div class="score-label">相似度</div>
                    </template>
                  </el-progress>
                </template>
                <div v-else class="no-score">无相似度评分</div>
                <div v-if="c.evidence?.normalized" class="ev-line">
                  归一化：<code>{{ c.evidence.normalized }}</code>
                </div>
                <div v-if="c.evidence?.record_value || c.evidence?.candidate_value" class="ev-line">
                  <template v-if="c.evidence?.record_value">记录值：{{ c.evidence.record_value }}<br /></template>
                  <template v-if="c.evidence?.candidate_value">候选值：{{ c.evidence.candidate_value }}</template>
                </div>
                <div v-if="c.evidence?.strong_missed?.length" class="ev-line">
                  <el-tag
                    v-for="m in c.evidence.strong_missed"
                    :key="m"
                    size="small"
                    type="danger"
                    effect="plain"
                    class="missed-tag"
                  >强证据未命中：{{ m }}</el-tag>
                </div>
                <div v-if="c.evidence?.note" class="ev-note">{{ c.evidence.note }}</div>
              </div>

              <!-- 右：候选归属 -->
              <div class="cand-side">
                <div class="side-title">候选归属</div>
                <template v-if="c.candidate_ontology_id">
                  <div class="alias-line">
                    <el-tag size="small" type="success">{{ c.candidate_ontology_id }}</el-tag>
                  </div>
                  <el-descriptions :column="1" size="small" border class="kv">
                    <el-descriptions-item
                      v-for="(v, k) in c.candidate_props || {}"
                      :key="k"
                      :label="k"
                    >{{ cellText(v) }}</el-descriptions-item>
                  </el-descriptions>
                  <div v-if="c.candidate_aliases?.length" class="chips">
                    <el-tooltip
                      v-for="a in c.candidate_aliases"
                      :key="a.alias_system + a.alias_value"
                      :content="`${a.alias_system} · 置信度 ${a.confidence} · ${a.confirmed_by}`"
                    >
                      <el-tag size="small" effect="plain" class="chip">{{ a.alias_value }}</el-tag>
                    </el-tooltip>
                  </div>
                </template>
                <template v-else>
                  <el-alert type="info" :closable="false" title="算法未给出候选" class="no-cand" />
                  <el-input
                    v-model="c._target"
                    size="small"
                    placeholder="可手工填写目标 ontology_id 后接受"
                    class="target-input"
                  />
                </template>
              </div>
            </div>
            <div class="cand-actions">
              <el-button type="success" :loading="c._deciding" @click="decide(c, true)">✓ 是同一个</el-button>
              <el-button type="danger" plain :loading="c._deciding" @click="decide(c, false)">✗ 不是</el-button>
              <el-button @click="skip(c)">跳过</el-button>
            </div>
          </el-card>
        </div>
      </el-tab-pane>

      <!-- 别名台账 -->
      <el-tab-pane label="别名台账" name="ledger">
        <div class="ledger-toolbar">
          <el-select v-model="ledgerTypeId" placeholder="选择对象类型" style="width: 260px">
            <el-option
              v-for="t in meta.objectTypes"
              :key="t.id"
              :label="`${t.displayName}（${t.apiName}）`"
              :value="t.id"
            />
          </el-select>
          <el-button type="primary" plain @click="openAliasDialog(null)">手工新增别名</el-button>
        </div>
        <el-table v-loading="ledgerLoading" :data="ledger" stripe>
          <el-table-column prop="display" label="对象" min-width="140" />
          <el-table-column prop="ontology_id" label="ontology_id" width="150">
            <template #default="{ row }">
              <code>{{ row.ontology_id }}</code>
            </template>
          </el-table-column>
          <el-table-column label="别名（悬浮看来源与置信度）" min-width="320">
            <template #default="{ row }">
              <el-tooltip
                v-for="a in row.aliases || []"
                :key="a.id"
                :content="`${a.alias_system} · 置信度 ${a.confidence} · ${a.confirmed_by}`"
              >
                <el-tag size="small" closable class="chip" @close="removeAlias(a)">
                  {{ a.alias_value }}
                </el-tag>
              </el-tooltip>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="100" fixed="right">
            <template #default="{ row }">
              <el-button size="small" link type="primary" @click="openAliasDialog(row)">+ 别名</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <!-- 手工新增别名对话框 -->
    <el-dialog v-model="aliasDialogVisible" title="手工新增别名" width="440px">
      <el-form :model="aliasForm" label-width="110px">
        <el-form-item label="ontology_id" required>
          <el-input v-model="aliasForm.ontology_id" placeholder="如 AC-3301 / c_a8f3x" />
        </el-form-item>
        <el-form-item label="命名空间" required>
          <el-input v-model="aliasForm.alias_system" placeholder="如 wechat_note / shortname" />
        </el-form-item>
        <el-form-item label="别名值" required>
          <el-input v-model="aliasForm.alias_value" placeholder="如 华东精密-王工" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="aliasDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="aliasSaving" @click="saveAlias">登记</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.stats-bar {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  margin-bottom: 14px;
  min-height: 60px;
}
.stat-group {
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
  padding: 12px 16px;
  min-width: 260px;
}
.stat-title {
  font-weight: 600;
  margin-bottom: 8px;
}
.stat-api {
  margin-left: 8px;
  font-family: monospace;
  font-size: 11px;
  color: #909399;
  font-weight: 400;
}
.stat-nums {
  display: flex;
  gap: 22px;
}
.stat-value {
  font-size: 20px;
  font-weight: 600;
  color: #303133;
}
.stat-value.pending {
  color: #e6a23c;
}
.stat-label {
  font-size: 12px;
  color: #909399;
}
.queue {
  min-height: 160px;
}
.cand-card {
  margin-bottom: 14px;
}
.cand-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.cand-id {
  color: #909399;
  font-size: 12px;
}
.cand-body {
  display: flex;
  gap: 16px;
  align-items: flex-start;
}
.cand-side {
  flex: 1;
  min-width: 0;
}
.cand-evidence {
  width: 220px;
  flex-shrink: 0;
  text-align: center;
  border-left: 1px dashed #e4e7ed;
  border-right: 1px dashed #e4e7ed;
  padding: 0 12px;
}
.side-title {
  font-size: 12px;
  color: #909399;
  margin-bottom: 8px;
}
.alias-line {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.alias-value {
  font-size: 16px;
  font-weight: 600;
}
.kv {
  margin-bottom: 8px;
}
.score-num {
  font-size: 24px;
  font-weight: 700;
}
.score-label {
  font-size: 11px;
  color: #909399;
}
.no-score {
  color: #909399;
  padding: 20px 0;
}
.ev-line {
  margin-top: 8px;
  font-size: 12px;
  color: #606266;
  text-align: left;
}
.ev-note {
  margin-top: 8px;
  font-size: 12px;
  color: #e6a23c;
  text-align: left;
}
.missed-tag {
  margin: 2px 4px 2px 0;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  margin: 2px 4px 2px 0;
}
.no-cand {
  margin-bottom: 8px;
}
.target-input {
  margin-top: 4px;
}
.cand-actions {
  margin-top: 12px;
  display: flex;
  justify-content: center;
  gap: 10px;
}
.ledger-toolbar {
  display: flex;
  gap: 12px;
  margin-bottom: 12px;
}
code {
  font-family: monospace;
  font-size: 12px;
  background: #f5f7fa;
  padding: 1px 5px;
  border-radius: 3px;
}
</style>
