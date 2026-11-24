<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Edit } from '@element-plus/icons-vue'
import { useRouter } from 'vue-router'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { cellText } from '../utils/format'

/** changed：待确认数变了（数据管道页「认人」页签上的数字跟着刷新） */
const emit = defineEmits(['changed'])

const meta = useMetaStore()

const stats = ref([])
const statsLoading = ref(false)

const activeTab = ref('queue')

// ---- 待确认队列 ----
const candidates = ref([])
const candidatesLoading = ref(false)
// 逐条处理：一次只聚焦一条，处理完自动跳到下一条（待定的排到队尾，不丢）
const cursor = ref(0)
const deferredIds = ref(new Set())
/** 队列顺序：未待定的在前，待定过的排到队尾 */
const queue = computed(() => {
  const list = candidates.value
  const fresh = list.filter((c) => !deferredIds.value.has(c.id))
  const deferred = list.filter((c) => deferredIds.value.has(c.id))
  return [...fresh, ...deferred]
})
const current = computed(() => queue.value[cursor.value] || null)
const doneCount = computed(() => totalAtStart.value - candidates.value.length)
const totalAtStart = ref(0)
/** 光标越界时回到最后一条 */
watch(queue, (q) => {
  if (cursor.value >= q.length) cursor.value = Math.max(0, q.length - 1)
})

// ---- 别名台账 ----
const ledgerTypeId = ref(null)
const router = useRouter()
const ledger = ref([])
const ledgerLoading = ref(false)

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
    totalAtStart.value = candidates.value.length
    deferredIds.value = new Set()
    cursor.value = 0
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
    ledger.value = (await api.identityLedger(ledgerTypeId.value, true)) || []
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    ledgerLoading.value = false
  }
}

/** 用户在短名单里选中的对象（默认选系统推荐的那个） */
function selectedId(c) {
  return c._target ?? c.candidate_ontology_id ?? null
}
function selectTarget(c, ontologyId) {
  c._target = c._target === ontologyId ? null : ontologyId
}
function selectedRow(c) {
  const id = selectedId(c)
  if (id == null) return null
  const pool = [...(c.shortlist || []), ...((c._results && c._results.rows) || [])]
  return pool.find((r) => r.ontology_id === id) || null
}

/**
 * 外部记录里用来做判断的那个名称字段（证据里的 match_field），
 * 以及它旁边最值得一并看的几个字段——整条原始 JSON 太长，默认只摊开这些。
 */
function probeField(c) {
  return c.evidence?.match_field || null
}
/** 用来比对的那个字段，用人话说：源字段名 → 「xx」那一栏（标签由数据层按模型与场景包说明推出） */
function probeFieldLabel(c) {
  const f = probeField(c)
  if (!f) return '名称'
  const label = c.field_labels?.[f]
  return label ? `${label}那一栏` : `${f} 字段`
}

function probeValue(c) {
  return c.evidence?.record_value ?? c.alias_value
}
function recordEntries(c) {
  return Object.entries(c.raw_record || {})
}

/** 「自己找」区的搜索（防抖 300ms，结果挂在候选对象上） */
const searchTimers = new Map()
function doSearch(c) {
  clearTimeout(searchTimers.get(c.id))
  searchTimers.set(
    c.id,
    setTimeout(async () => {
      c._searching = true
      try {
        c._results = await api.searchCandidateObjects(c.id, c._kw || '')
      } catch (e) {
        c._results = null
      } finally {
        c._searching = false
      }
    }, 300)
  )
}

/** 这条待确认属于哪种情况，决定顶部怎么说 */
function caseOf(c) {
  const list = c.shortlist || []
  if (list.some((r) => r.exact_alias_hit)) return 'exact'
  if (c.candidate_ontology_id) return 'similar'
  return 'unknown'
}

/** 顶部大白话说明：这是什么情况、要你做什么 */
function briefText(c) {
  const sys = c.alias_system_name || c.alias_system
  const what = c.object_type?.display_name || '对象'
  const hit = (c.shortlist || []).find((r) => r.exact_alias_hit)
  if (hit) {
    const a = (hit.aliases || []).find((x) => x.same_as_probe)
    return `「${hit.display}」在${a ? a.source : '别的系统'}里也叫「${probeValue(c)}」，很可能就是它。请你确认。`
  }
  if (c.candidate_ontology_id) {
    const top = (c.shortlist || [])[0]
    return `名字和「${top ? top.display : ''}」有点像，但不敢确定是不是同一台。请你判断。`
  }
  return `系统里没有叫这个名字的${what}，也没找到足够像的。请你指认它是哪一台；确实是系统里还没有的，可以新建一个。`
}

/** 短名单里某个对象与外部名称的差异提示 */
function simText(score) {
  const pct = Math.round(Number(score ?? 0) * 100)
  if (pct >= 90) return `很像（${pct}%）`
  if (pct >= 60) return `比较像（${pct}%）`
  if (pct >= 30) return `有点像（${pct}%）`
  return `不太像（${pct}%）`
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
  const base = `来自 ${a.alias_system_name || a.alias_system} · 可信度 ${a.confidence} · ${confirmedText(a.confirmed_by)}`
  return `${base} · 点击可调整归属`
}

async function decide(cand, accept) {
  const target = selectedId(cand)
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
    if (accept) {
      ElMessage.success(`已确认是同一个${res?.ontology_id ? ' → ' + res.ontology_id : ''}`)
    } else {
      ElMessage({ type: 'info', duration: 6000, message: '已忽略这条。它不会生成对象；下次同步若仍对不上，会再次进入待确认。' })
    }
    afterDecided(cand)
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    cand._deciding = false
  }
}

/** 系统里确实没有这个对象：以这条外部记录新建一个（编号自动生成） */
async function decideNew(cand) {
  const what = cand.object_type?.display_name || '对象'
  const sys = cand.alias_system_name || cand.alias_system
  try {
    await ElMessageBox.confirm(
      `将新建一个${what}，暂以「${probeValue(cand)}」称呼，编号自动生成，并带入${sys}能提供的信息。` +
        `如果它其实已经在台账里、只是叫法不同，请改用「就是它」指认。` +
        `若台账以后补录了同一个${what}，会出现两条，届时需要人工处理。`,
      `新建${what}`,
      { type: 'warning', confirmButtonText: '新建', cancelButtonText: '再想想' }
    )
  } catch {
    return
  }
  cand._deciding = true
  try {
    const res = await api.decideCandidate(cand.id, { accept: true, create_new: true, decided_by: '演示用户' })
    ElMessage.success(`已新建「${probeValue(cand)}」→ ${res?.ontology_id}`)
    afterDecided(cand)
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    cand._deciding = false
  }
}

/** 一条裁决完：移出队列、刷新统计与台账 */
function afterDecided(cand) {
  candidates.value = candidates.value.filter((c) => c.id !== cand.id)
  emit('changed')
  // 删掉当前这条后，光标原地即指向下一条；越界由 watch 兜底
  if (deferredIds.value.has(cand.id)) {
    const next = new Set(deferredIds.value)
    next.delete(cand.id)
    deferredIds.value = next
  }
  loadStats()
  if (activeTab.value === 'ledger') loadLedger()
}

/** 待定：留在队列里但排到队尾，先看别的 */
function defer(cand) {
  const next = new Set(deferredIds.value)
  next.add(cand.id)
  deferredIds.value = next
  // 队列重排后当前位置会自动指向下一条；若已在队尾则回到队首
  if (cursor.value >= queue.value.length - 1) cursor.value = 0
}

function goPrev() {
  if (cursor.value > 0) cursor.value--
}
function goNext() {
  if (cursor.value < queue.value.length - 1) cursor.value++
}
function goTo(i) {
  cursor.value = i
}

async function removeAlias(alias) {
  try {
    await ElMessageBox.confirm(
      `确定撤销对「${alias.alias_value}」（来自 ${alias.alias_system_name || alias.alias_system}）的确认吗？撤销后用它搜不到这个对象，经它关联的记录也会断开；下次全量同步时它会重新进入待确认。`,
      '撤销确认',
      { type: 'warning' }
    )
  } catch {
    return
  }
  try {
    await api.deleteAlias(alias.id)
    ElMessage.success('已撤销这条确认')
    await loadLedger()
    loadStats()
  } catch (e) {
    /* 拦截器已提示 */
  }
}


// ---- 调整人工确认的归属 ----
const reassign = ref({ visible: false, alias: null, owner: null, kw: '', results: null, loading: false, target: null, saving: false })
let reassignTimer = null

function openReassign(alias, row) {
  reassign.value = { visible: true, alias, owner: row, kw: '', results: null, loading: false, target: null, saving: false }
  searchReassign()
}

function searchReassign() {
  clearTimeout(reassignTimer)
  reassignTimer = setTimeout(async () => {
    const r = reassign.value
    if (!r.alias) return
    r.loading = true
    try {
      r.results = await api.searchAliasObjects(r.alias.id, r.kw || '')
    } catch (e) {
      r.results = null
    } finally {
      r.loading = false
    }
  }, 300)
}

const reassignTargetRow = computed(() => {
  const r = reassign.value
  return (r.results?.rows || []).find((x) => x.ontology_id === r.target) || null
})

async function submitReassign() {
  const r = reassign.value
  if (!r.target) return
  r.saving = true
  try {
    await api.reassignAlias(r.alias.id, { ontology_id: r.target, user: '演示用户' })
    ElMessage.success(`「${r.alias.alias_value}」已改归到「${reassignTargetRow.value?.display ?? r.target}」`)
    r.visible = false
    await loadLedger()
    loadStats()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    r.saving = false
  }
}

/** 「已确认」里的对象可点：跳到对象详情（下游） */
function goObject(ontologyId) {
  const t = meta.objectTypes.find((x) => x.id === ledgerTypeId.value)
  if (!t) return
  router.push(`/objects/${t.apiName}/${encodeURIComponent(ontologyId)}`)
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
        </div>
      </div>
      <el-empty v-if="!statsLoading && !stats.length" description="暂无统计数据" :image-size="48" />
    </div>

    <el-tabs v-model="activeTab">
      <!-- 待确认队列 -->
      <el-tab-pane :label="`待确认（${candidates.length}）`" name="queue">
        <div v-loading="candidatesLoading" class="queue">
          <el-empty
            v-if="!candidatesLoading && !candidates.length"
            description="都处理完了——没有待确认的记录"
          />
          <template v-else-if="current">
            <!-- 进度条：第几条 / 共几条，可前后翻 -->
            <div class="nav-bar">
              <div class="nav-progress">
                <span class="nav-pos">第 {{ cursor + 1 }} / {{ queue.length }} 条</span>
                <el-progress
                  :percentage="totalAtStart ? Math.round((doneCount / totalAtStart) * 100) : 0"
                  :stroke-width="6"
                  class="nav-bar-progress"
                />
                <span class="nav-done">已处理 {{ doneCount }} / {{ totalAtStart }}</span>
              </div>
              <div class="nav-btns">
                <el-button size="small" :disabled="cursor === 0" @click="goPrev">← 上一条</el-button>
                <el-button size="small" :disabled="cursor >= queue.length - 1" @click="goNext">下一条 →</el-button>
              </div>
            </div>
            <div class="nav-dots">
              <span
                v-for="(q, i) in queue"
                :key="q.id"
                class="dot"
                :class="{ active: i === cursor, deferred: deferredIds.has(q.id) }"
                :title="`${q.alias_value}${deferredIds.has(q.id) ? '（待定）' : ''}`"
                @click="goTo(i)"
              ></span>
            </div>

          <el-card v-for="c in [current]" :key="c.id" shadow="never" class="cand-card">
            <!-- 1. 结论行：一句话问清楚，外加判断依据 -->
            <div class="head" :class="'case-' + caseOf(c)">
              <div class="head-q">
                <span class="head-sys">{{ c.alias_system_name || c.alias_system }}</span>
                里的「<b>{{ probeValue(c) }}</b>」，是本系统的哪个{{ c.object_type?.display_name || '对象' }}？
              </div>
              <div class="head-why">{{ briefText(c) }}</div>
            </div>

            <!-- 2. 核心：两个值并排对比；折叠入口分别归到各自那一侧 -->
            <div class="compare">
              <div class="side">
                <div class="side-cap">
                  <span>{{ c.alias_system_name || c.alias_system }} 的记录</span>
                  <span class="hover-more">
                    <span class="hover-trigger">全部字段（{{ recordEntries(c).length }}）</span>
                    <span class="hover-pop">
                      <table class="rec">
                        <tbody>
                          <tr v-for="[k, v] in recordEntries(c)" :key="k" :class="{ probe: k === probeField(c) }">
                            <td class="rec-k">{{ k }}</td>
                            <td class="rec-v">{{ cellText(v) }}</td>
                          </tr>
                        </tbody>
                      </table>
                    </span>
                  </span>
                </div>
                <div class="side-value">{{ probeValue(c) }}</div>
                <div class="side-meta">{{ probeFieldLabel(c) }}</div>
              </div>

              <div class="eq">≟</div>

              <div class="side" :class="{ empty: !selectedRow(c) }">
                <div class="side-cap">
                  <span>本系统的{{ c.object_type?.display_name || '对象' }}</span>
                  <span class="hover-more">
                    <span class="hover-trigger">怎么判断的</span>
                    <span class="hover-pop">
                      <span class="ev-box">
                      <span v-if="c.evidence?.normalized" class="ev-line">
                        比对时先去掉公司、有限等字样：<code>{{ c.evidence.normalized }}</code>
                      </span>
                      <span v-if="scorePercent(c) !== null" class="ev-line">
                        与最像的那个相比，名称相似度 {{ scorePercent(c) }}%
                      </span>
                      <span v-if="c.evidence?.strong_missed?.length" class="ev-line">
                        没能自动认出来的原因：{{ [...new Set(c.evidence.strong_missed)].map(missedText).join('；') }}
                      </span>
                      </span>
                    </span>
                  </span>
                </div>
                <template v-if="selectedRow(c)">
                  <div class="side-value">{{ selectedRow(c).display }}</div>
                  <div class="side-meta"><code>{{ selectedRow(c).ontology_id }}</code></div>
                </template>
                <template v-else>
                  <div class="side-value placeholder">未选择</div>
                  <div class="side-meta">在下方选一个</div>
                </template>
              </div>
            </div>

            <!-- 3. 选择区：左推荐 / 右搜索，左右并排 -->
            <div class="pick">
              <div class="pick-col">
                <div class="col-head">
                  <span class="col-title">系统推荐</span>
                  <span class="col-rule">叫法对得上，或相似度 ≥ {{ Math.round((c.recommend_min_score ?? 0.6) * 100) }}%</span>
                </div>
                <div v-if="(c.shortlist || []).length" class="opts">
                  <label
                    v-for="row in c.shortlist"
                    :key="row.ontology_id"
                    class="opt"
                    :class="{ active: selectedId(c) === row.ontology_id }"
                  >
                    <input
                      type="radio"
                      class="opt-radio"
                      :checked="selectedId(c) === row.ontology_id"
                      @change="selectTarget(c, row.ontology_id)"
                    />
                    <span class="opt-body">
                      <span class="opt-line1">
                        <span class="opt-name">{{ row.display }}</span>
                        <code class="opt-oid">{{ row.ontology_id }}</code>
                        <span v-if="row.exact_alias_hit" class="opt-badge hit">叫法对得上</span>
                        <span v-else class="opt-badge">{{ simText(row.score) }}</span>
                      </span>
                      <span class="opt-line2">
                        <span
                          v-for="a in row.aliases"
                          :key="a.value"
                          class="opt-alias"
                          :class="{ same: a.same_as_probe }"
                          :title="`来自 ${a.source}`"
                        >{{ a.value }}</span>
                      </span>
                    </span>
                  </label>
                </div>
                <div v-else class="opts-empty">没有够像的，系统不敢推荐 —— 请在右边自己找。</div>
              </div>

              <div class="pick-col">
                <div class="col-head">
                  <span class="col-title">自己找</span>
                  <span class="col-rule">共 {{ c.object_pool_total ?? 0 }} 个{{ c.object_type?.display_name || '对象' }}</span>
                </div>
                <el-input
                  v-model="c._kw"
                  size="small"
                  clearable
                  placeholder="按名称 / 叫法 / 统一编号搜，留空浏览全部"
                  @update:model-value="() => doSearch(c)"
                  @clear="() => doSearch(c)"
                />
                <div v-if="c._searching" class="opts-empty">搜索中…</div>
                <template v-else-if="c._results">
                  <div class="search-meta">匹配 {{ c._results.matched }} 个</div>
                  <div class="opts">
                    <label
                      v-for="row in c._results.rows"
                      :key="row.ontology_id"
                      class="opt"
                      :class="{ active: selectedId(c) === row.ontology_id }"
                    >
                      <input
                        type="radio"
                        class="opt-radio"
                        :checked="selectedId(c) === row.ontology_id"
                        @change="selectTarget(c, row.ontology_id)"
                      />
                      <span class="opt-body">
                        <span class="opt-line1">
                          <span class="opt-name">{{ row.display }}</span>
                          <code class="opt-oid">{{ row.ontology_id }}</code>
                          <span v-if="row.exact_alias_hit" class="opt-badge hit">叫法对得上</span>
                        </span>
                        <span class="opt-line2">
                          <span
                            v-for="a in row.aliases"
                            :key="a.value"
                            class="opt-alias"
                            :class="{ same: a.same_as_probe }"
                          >{{ a.value }}</span>
                        </span>
                      </span>
                    </label>
                  </div>
                  <div v-if="!c._results.rows.length" class="opts-empty">没搜到，换个词试试</div>
                </template>
                <div v-else class="opts-empty">输入关键词，或留空浏览全部</div>
              </div>
            </div>

            <!-- 5. 操作 -->
            <div class="acts">
              <div class="acts-note">
                <template v-if="selectedRow(c)">
                  确认后，「{{ probeValue(c) }}」成为 <b>{{ selectedRow(c).display }}</b> 的叫法，以后自动识别。
                </template>
                <template v-else>
                  都不是？系统里确实没有的可以新建一个；无效记录可以忽略。
                </template>
              </div>
              <el-button type="success" :loading="c._deciding" :disabled="!selectedId(c)" @click="decide(c, true)">
                {{ selectedId(c) ? '就是它，确认' : '请先选一个' }}
              </el-button>
              <el-button type="primary" plain :loading="c._deciding" @click="decideNew(c)">都不是，新建一个</el-button>
              <el-button type="danger" plain :loading="c._deciding" @click="decide(c, false)">忽略这条</el-button>
              <el-button @click="defer(c)">{{ deferredIds.has(c.id) ? '仍然待定' : '待定，看下一条' }}</el-button>
            </div>
          </el-card>
          </template>
        </div>
      </el-tab-pane>

      <!-- 已确认：只列人工确认的叫法；系统按规则自动识别的不在这里展示 -->
      <el-tab-pane label="已确认" name="ledger">
        <div class="ledger-hint">
          这里是人工确认过的叫法（在待确认里指认或新建的）。点击叫法可调整它归属的对象。
          系统按规则自动识别的不在这里列出。
        </div>
        <div class="ledger-toolbar">
          <el-select v-model="ledgerTypeId" placeholder="选择业务对象" style="width: 260px">
            <el-option
              v-for="t in meta.objectTypes"
              :key="t.id"
              :label="`${t.displayName}（${t.apiName}）`"
              :value="t.id"
            />
          </el-select>
        </div>
        <el-table v-loading="ledgerLoading" :data="ledger" stripe empty-text="这类对象还没有人工确认过的叫法">
          <el-table-column label="对象" min-width="140">
            <template #default="{ row }">
              <a href="#" class="obj-link" @click.prevent="goObject(row.ontology_id)">{{ row.display }}</a>
            </template>
          </el-table-column>
          <el-table-column prop="ontology_id" label="统一编号" width="150">
            <template #default="{ row }">
              <code>{{ row.ontology_id }}</code>
            </template>
          </el-table-column>
          <el-table-column label="人工确认的叫法（鼠标悬浮看来自哪里）" min-width="320">
            <template #default="{ row }">
              <el-tooltip
                v-for="a in row.aliases || []"
                :key="a.id"
                :content="aliasTip(a)"
              >
                <el-tag
                  size="small"
                  closable
                  class="chip chip-manual"
                  @click="openReassign(a, row)"
                  @close="removeAlias(a)"
                >
                  <el-icon class="chip-ico"><Edit /></el-icon>{{ a.alias_value }}
                </el-tag>
              </el-tooltip>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <!-- 调整人工确认的归属 -->
    <el-dialog v-model="reassign.visible" title="调整归属" width="620px" destroy-on-close>
      <template v-if="reassign.alias">
        <div class="ra-now">
          来自 <b>{{ reassign.alias.alias_system_name || reassign.alias.alias_system }}</b> 的叫法
          「<b>{{ reassign.alias.alias_value }}</b>」现在对应
          <b>{{ reassign.owner?.display }}</b>（<code>{{ reassign.owner?.ontology_id }}</code>），
          {{ confirmedText(reassign.alias.confirmed_by) }}。
        </div>
        <el-input
          v-model="reassign.kw"
          placeholder="搜对象名称、编号或叫法；留空按相似度浏览"
          clearable
          class="ra-search"
          @input="searchReassign"
        />
        <div v-loading="reassign.loading" class="ra-list">
          <template v-if="reassign.results?.rows?.length">
            <label
              v-for="row in reassign.results.rows"
              :key="row.ontology_id"
              class="ra-opt"
              :class="{ on: reassign.target === row.ontology_id }"
            >
              <input v-model="reassign.target" type="radio" :value="row.ontology_id" />
              <span class="ra-name">{{ row.display }}</span>
              <code class="ra-id">{{ row.ontology_id }}</code>
              <span class="ra-sim">{{ simText(row.score) }}</span>
            </label>
          </template>
          <div v-else-if="!reassign.loading" class="opts-empty">没搜到，换个词试试</div>
        </div>
        <div class="ra-note">
          只改对应关系：之前已经合并进「{{ reassign.owner?.display }}」的数据保持不变；
          经这个叫法关联的记录（如点检记录）会立即改挂到新对象，该源记录下次同步时写入新对象。
        </div>
      </template>
      <template #footer>
        <el-button @click="reassign.visible = false">取消</el-button>
        <el-button type="primary" :disabled="!reassign.target" :loading="reassign.saving" @click="submitReassign">
          {{ reassignTargetRow ? `改归到「${reassignTargetRow.display}」` : '请先选一个对象' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.obj-link {
  color: var(--c-accent);
  text-decoration: none;
}
.obj-link:hover {
  text-decoration: underline;
}

/* ===== 待确认卡片（2026-09-20 重排：结论 → 对比 → 选择 → 细节 → 操作） =====
   所有区块共用同一左右内边距，保证竖直方向边缘严格对齐。 */
.cand-card {
  --pad: var(--space-4);
}
.cand-card :deep(.el-card__body) {
  padding: 0;
}

/* 1. 结论 */
.head {
  padding: var(--space-3) var(--pad);
  border-left: 3px solid var(--c-text-faint);
  background: var(--bg-sunken);
}
.head.case-exact {
  border-left-color: var(--c-success);
}
.head.case-similar {
  border-left-color: var(--c-warning);
}
.head.case-unknown {
  border-left-color: var(--c-danger);
}
.head-q {
  font-size: var(--fs-md);
  line-height: 1.6;
  color: var(--c-text-strong);
}
.head-sys {
  font-weight: var(--fw-semibold);
}
.head-why {
  margin-top: 3px;
  font-size: var(--fs-sm);
  line-height: 1.6;
  color: var(--c-text-muted);
}

/* 2. 两值对比：三列定宽中间等号，左右完全对称 */
.compare {
  display: grid;
  grid-template-columns: 1fr 36px 1fr;
  align-items: stretch;
  gap: var(--space-2);
  padding: var(--space-3) var(--pad);
  border-bottom: 1px solid var(--border-soft);
}
.side {
  position: relative;
  padding: var(--space-2) var(--space-3) var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  text-align: center;
}
.side.empty {
  border-style: dashed;
}
.side-cap {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  text-align: left;
}
/* 折叠入口贴在各自框的标题行右侧，不再单独占一行 */
.hover-more {
  position: relative;
  display: inline-block;
}
.hover-trigger {
  cursor: help;
  color: var(--c-accent);
  white-space: nowrap;
}
.hover-trigger::after {
  content: ' ▸';
}
/* 鼠标移上展示、移出隐藏；浮层贴在触发文字下方右对齐 */
.hover-pop {
  display: none;
  position: absolute;
  top: 100%;
  right: 0;
  z-index: var(--z-overlay);
  min-width: 260px;
  max-width: 420px;
  margin-top: 4px;
  padding: var(--space-2) var(--space-3);
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-md);
  text-align: left;
  white-space: normal;
}
.hover-more:hover .hover-pop {
  display: block;
}
.hover-more:hover .hover-trigger::after {
  content: ' ▾';
}
.side-value {
  margin: 2px 0;
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  word-break: break-all;
}
.side-value.placeholder {
  color: var(--c-text-faint);
  font-weight: var(--fw-regular);
}
.side-meta {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.eq {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-xl);
  color: var(--c-text-faint);
}

/* 3. 选择区 */
.pick {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-4);
  padding: var(--space-3) var(--pad);
}
.pick-col {
  min-width: 0;
}
.col-head {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  margin-bottom: 6px;
}
.col-title {
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.col-rule {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.opts {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
/* 选项：单选框与文本基线对齐，两行内容左缘一致 */
.opt {
  display: grid;
  grid-template-columns: 18px 1fr;
  align-items: start;
  gap: var(--space-2);
  padding: 7px 10px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  cursor: pointer;
}
.opt:hover {
  background: var(--bg-hover);
}
.opt.active {
  border-color: var(--c-accent);
  background: var(--bg-selected);
}
.opt-radio {
  margin: 3px 0 0;
  accent-color: var(--c-accent);
}
.opt-body {
  min-width: 0;
}
.opt-line1 {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.opt-name {
  font-weight: var(--fw-medium);
  color: var(--c-text-strong);
}
.opt-oid {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.opt-badge {
  margin-left: auto;
  padding: 0 6px;
  border-radius: var(--radius-xs);
  background: var(--bg-active);
  font-size: 11px;
  line-height: 17px;
  color: var(--c-text-muted);
}
.opt-badge.hit {
  background: var(--c-success-soft);
  color: var(--c-success);
}
.opt-line2 {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 3px;
}
.opt-alias {
  padding: 0 6px;
  border: 1px solid var(--border-base);
  border-radius: var(--radius-xs);
  font-size: 11px;
  line-height: 17px;
  color: var(--c-text-muted);
}
.opt-alias.same {
  border-color: var(--c-success);
  background: var(--c-success-soft);
  color: var(--c-success);
}
.opts-empty {
  padding: var(--space-2) 0;
  font-size: var(--fs-sm);
  color: var(--c-text-faint);
}
.ev-box {
  display: block;
  font-size: var(--fs-xs);
  line-height: 1.7;
  color: var(--c-text-muted);
}
.ev-line {
  display: block;
}
.search-meta {
  margin: 6px 0 4px;
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}

/* 4. 细节 */
.rec {
  border-collapse: collapse;
  font-size: var(--fs-xs);
}
.rec td {
  padding: 3px 10px 3px 0;
  vertical-align: top;
}
.rec-k {
  font-family: var(--font-mono);
  color: var(--c-text-faint);
}
.rec-v {
  color: var(--c-text);
}
.rec tr.probe .rec-v {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}

/* 5. 操作 */
.acts {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-3) var(--pad);
  border-top: 1px solid var(--border-soft);
  background: var(--bg-sunken);
}
.acts-note {
  flex: 1;
  min-width: 0;
  font-size: var(--fs-xs);
  line-height: 1.5;
  color: var(--c-text-muted);
}
@media (max-width: 1100px) {
  .pick {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 900px) {
  .compare {
    grid-template-columns: 1fr;
  }
  .eq {
    transform: rotate(90deg);
  }
}

/* ---- 待确认卡片（2026-09-20 重做：突出「在比什么」与「可选哪些」） ---- */
.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  background: var(--bg-sunken);
  border-radius: var(--radius-md);
}
.nav-progress {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex: 1;
  min-width: 260px;
}
.nav-pos {
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  white-space: nowrap;
}
.nav-bar-progress {
  flex: 1;
  max-width: 260px;
}
.nav-done {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  white-space: nowrap;
}
.nav-btns {
  display: flex;
  gap: var(--space-2);
}
.nav-dots {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin: var(--space-2) 0 var(--space-3);
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--bg-active);
  cursor: pointer;
}
.dot:hover {
  background: var(--c-text-faint);
}
.dot.deferred {
  background: var(--c-warning);
}
.dot.active {
  background: var(--c-accent);
  transform: scale(1.35);
}
.rec {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-sm);
}
.rec td {
  padding: 5px 8px;
  border-bottom: 1px solid var(--border-soft);
  vertical-align: top;
}
.rec tr:last-child td {
  border-bottom: none;
}
.rec-k {
  width: 40%;
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.rec-v {
  color: var(--c-text);
}
.rec tr.probe {
  background: var(--c-warning-soft);
}
.rec tr.probe .rec-v {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.choice:hover {
  background: var(--bg-hover);
}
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
.ev-line {
  margin-top: var(--space-2);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  text-align: left;
}
.target-input {
  margin-top: var(--space-1);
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
/* 人工确认的叫法：可点击调整归属 */
.chip-manual {
  cursor: pointer;
}
.chip-ico {
  margin-right: 3px;
  vertical-align: -2px;
}
/* ---- 调整归属对话框 ---- */
.ra-now {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  line-height: var(--lh-base);
  margin-bottom: var(--space-3);
}
.ra-now b {
  color: var(--c-text-strong);
}
.ra-search {
  margin-bottom: var(--space-2);
}
.ra-list {
  max-height: 300px;
  min-height: 80px;
  overflow-y: auto;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
}
.ra-opt {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  cursor: pointer;
  border-bottom: 1px solid var(--border-soft);
}
.ra-opt:last-child {
  border-bottom: none;
}
.ra-opt:hover {
  background: var(--bg-hover);
}
.ra-opt.on {
  background: var(--c-accent-soft);
}
.ra-name {
  flex: 1;
  color: var(--c-text-strong);
}
.ra-sim {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.ra-note {
  margin-top: var(--space-3);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  line-height: var(--lh-base);
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  background: var(--bg-sunken);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
}
</style>
