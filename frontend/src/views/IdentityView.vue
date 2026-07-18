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

/** 判断依据里的技术短语 → 大白话（仅展示用） */
function missedText(m) {
  if (m === 'tax_no为空') return '税号是空的，没法自动判断'
  if (m === 'tax_no未命中') return '税号对不上'
  return m
}

/** confirmed_by 展示优化：AUTO:xxx → 系统自动（依据 xxx）；FDE:/USER:xxx → xxx 确认 */
function confirmedText(v) {
  if (!v) return ''
  const s = String(v)
  if (s.startsWith('AUTO:')) return `系统自动（依据 ${s.slice(5)}）`
  if (s.startsWith('FDE:')) return `${s.slice(4)} 确认`
  if (s.startsWith('USER:')) return `${s.slice(5)} 确认`
  return s
}

function aliasTip(a) {
  return `来自 ${a.alias_system} · 可信度 ${a.confidence} · ${confirmedText(a.confirmed_by)}`
}

async function decide(cand, accept) {
  const target = cand.candidate_ontology_id || cand._target || null
  if (accept && !target) {
    ElMessage.warning('系统没找到疑似对象，请先填写它的统一编号再确认')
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
      accept ? `已确认是同一个${res?.ontology_id ? ' → ' + res.ontology_id : ''}` : '已标记为「不是同一个」'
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
      `确定删除叫法「${alias.alias_value}」（来自 ${alias.alias_system}）吗？删了以后用它就搜不到了。`,
      '删除叫法',
      { type: 'warning' }
    )
  } catch {
    return
  }
  try {
    await api.deleteAlias(alias.id)
    ElMessage.success('已删除这个叫法')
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
    ElMessage.warning('请补全统一编号、这个叫法来自哪里、以及叫法本身')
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
    ElMessage.success('叫法已登记，以后可以用它来搜')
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
            <div class="stat-label">对象数</div>
          </div>
          <div class="stat-item">
            <div class="stat-value">{{ s.aliases }}</div>
            <div class="stat-label">登记的叫法</div>
          </div>
          <div class="stat-item">
            <div class="stat-value" :class="{ pending: s.pending > 0 }">{{ s.pending }}</div>
            <div class="stat-label">待确认</div>
          </div>
          <div class="stat-item">
            <div class="stat-value">{{ Math.round((s.multi_source_rate || 0) * 100) }}%</div>
            <el-tooltip content="有两个以上系统数据的对象占比">
              <div class="stat-label">多系统打通率</div>
            </el-tooltip>
          </div>
        </div>
      </div>
      <el-empty v-if="!statsLoading && !stats.length" description="暂无统计数据" :image-size="48" />
    </div>

    <el-tabs v-model="activeTab">
      <!-- 待确认队列 -->
      <el-tab-pane :label="`待确认（${visibleCandidates.length}）`" name="queue">
        <div v-loading="candidatesLoading" class="queue">
          <el-empty
            v-if="!candidatesLoading && !visibleCandidates.length"
            description="都处理完了——没有待确认的记录"
          />
          <el-card v-for="c in visibleCandidates" :key="c.id" shadow="hover" class="cand-card">
            <div class="cand-head">
              <el-tag size="small" type="warning">{{ c.object_type?.display_name || c.object_type?.api_name }}</el-tag>
              <span class="cand-id">待确认 #{{ c.id }}</span>
            </div>
            <div class="cand-body">
              <!-- 左：外部叫法 -->
              <div class="cand-side">
                <div class="side-title">外部系统里的这条记录</div>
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
                <div class="side-title">判断依据</div>
                <template v-if="scorePercent(c) !== null">
                  <el-progress
                    type="dashboard"
                    :percentage="scorePercent(c)"
                    :width="110"
                    :color="scoreColor(scorePercent(c))"
                  >
                    <template #default="{ percentage }">
                      <div class="score-num">{{ percentage }}</div>
                      <div class="score-label">名称相似度</div>
                    </template>
                  </el-progress>
                </template>
                <div v-else class="no-score">没有名称相似度评分</div>
                <div v-if="c.evidence?.normalized" class="ev-line">
                  去掉公司/有限等字样后：<code>{{ c.evidence.normalized }}</code>
                </div>
                <div v-if="c.evidence?.record_value || c.evidence?.candidate_value" class="ev-line">
                  <template v-if="c.evidence?.record_value">这条记录里是：{{ c.evidence.record_value }}<br /></template>
                  <template v-if="c.evidence?.candidate_value">疑似对象里是：{{ c.evidence.candidate_value }}</template>
                </div>
                <div v-if="c.evidence?.strong_missed?.length" class="ev-line">
                  <el-tag
                    v-for="m in c.evidence.strong_missed"
                    :key="m"
                    size="small"
                    type="danger"
                    effect="plain"
                    class="missed-tag"
                  >{{ missedText(m) }}</el-tag>
                </div>
                <div v-if="c.evidence?.note" class="ev-note">{{ c.evidence.note }}</div>
              </div>

              <!-- 右：候选归属 -->
              <div class="cand-side">
                <div class="side-title">疑似是同一个：</div>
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
                      :content="aliasTip(a)"
                    >
                      <el-tag size="small" effect="plain" class="chip">{{ a.alias_value }}</el-tag>
                    </el-tooltip>
                  </div>
                </template>
                <template v-else>
                  <el-alert type="info" :closable="false" title="系统没找到疑似对象" class="no-cand" />
                  <el-input
                    v-model="c._target"
                    size="small"
                    placeholder="如果你知道它是哪个对象，填统一编号"
                    class="target-input"
                  />
                </template>
              </div>
            </div>
            <div class="cand-actions">
              <el-button type="success" :loading="c._deciding" @click="decide(c, true)">是同一个</el-button>
              <el-button type="danger" plain :loading="c._deciding" @click="decide(c, false)">不是</el-button>
              <el-button @click="skip(c)">先跳过</el-button>
            </div>
          </el-card>
        </div>
      </el-tab-pane>

      <!-- 别名台账 -->
      <el-tab-pane label="叫法对照表" name="ledger">
        <div class="ledger-hint">一个对象在各系统的编号、简称、别名都登记在这里，登记过的叫法都能用来搜索。</div>
        <div class="ledger-toolbar">
          <el-select v-model="ledgerTypeId" placeholder="选择业务对象" style="width: 260px">
            <el-option
              v-for="t in meta.objectTypes"
              :key="t.id"
              :label="`${t.displayName}（${t.apiName}）`"
              :value="t.id"
            />
          </el-select>
          <el-button type="primary" plain @click="openAliasDialog(null)">登记一个叫法</el-button>
        </div>
        <el-table v-loading="ledgerLoading" :data="ledger" stripe>
          <el-table-column prop="display" label="对象" min-width="140" />
          <el-table-column prop="ontology_id" label="统一编号" width="150">
            <template #default="{ row }">
              <code>{{ row.ontology_id }}</code>
            </template>
          </el-table-column>
          <el-table-column label="登记过的叫法（鼠标悬浮看来自哪里）" min-width="320">
            <template #default="{ row }">
              <el-tooltip
                v-for="a in row.aliases || []"
                :key="a.id"
                :content="aliasTip(a)"
              >
                <el-tag size="small" closable class="chip" @close="removeAlias(a)">
                  {{ a.alias_value }}
                </el-tag>
              </el-tooltip>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="110" fixed="right">
            <template #default="{ row }">
              <el-button size="small" link type="primary" @click="openAliasDialog(row)">+ 登记叫法</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <!-- 手工新增别名对话框 -->
    <el-dialog v-model="aliasDialogVisible" title="登记一个叫法" width="440px">
      <el-form :model="aliasForm" label-width="110px">
        <el-form-item label="统一编号" required>
          <el-input v-model="aliasForm.ontology_id" placeholder="如 AC-3301 / c_a8f3x" />
        </el-form-item>
        <el-form-item label="叫法来自哪里" required>
          <el-input v-model="aliasForm.alias_system" placeholder="如 wechat_note / shortname" />
        </el-form-item>
        <el-form-item label="叫法" required>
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
  gap: var(--space-4);
  flex-wrap: wrap;
  margin-bottom: var(--space-4);
  min-height: 60px;
}
.stat-group {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
  min-width: 260px;
}
.stat-title {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  margin-bottom: var(--space-2);
}
.stat-api {
  margin-left: var(--space-2);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--c-text-muted);
  font-weight: var(--fw-regular);
}
.stat-nums {
  display: flex;
  gap: 22px;
}
.stat-value {
  font-size: 20px;
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.stat-value.pending {
  color: var(--c-warning);
}
.stat-label {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.queue {
  min-height: 160px;
}
.cand-card {
  margin-bottom: var(--space-4);
}
.cand-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.cand-id {
  color: var(--c-text-muted);
  font-size: var(--fs-xs);
}
.cand-body {
  display: flex;
  gap: var(--space-4);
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
  border-left: 1px dashed var(--border-base);
  border-right: 1px dashed var(--border-base);
  padding: 0 var(--space-3);
}
.side-title {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  margin-bottom: var(--space-2);
}
.alias-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: 10px;
}
.alias-value {
  font-size: 16px;
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.kv {
  margin-bottom: var(--space-2);
}
.score-num {
  font-size: 24px;
  font-weight: var(--fw-bold);
}
.score-label {
  font-size: 11px;
  color: var(--c-text-muted);
}
.no-score {
  color: var(--c-text-muted);
  padding: var(--space-5) 0;
}
.ev-line {
  margin-top: var(--space-2);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  text-align: left;
}
.ev-note {
  margin-top: var(--space-2);
  font-size: var(--fs-xs);
  color: var(--c-warning);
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
  margin-bottom: var(--space-2);
}
.target-input {
  margin-top: var(--space-1);
}
.cand-actions {
  margin-top: var(--space-3);
  display: flex;
  justify-content: center;
  gap: 10px;
}
.ledger-hint {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  margin-bottom: 10px;
}
.ledger-toolbar {
  display: flex;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  background: var(--bg-sunken);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
}
</style>
