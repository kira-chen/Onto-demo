<script setup>
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import * as api from '../api'
import { cellText } from '../utils/format'

/**
 * 逐条认人（数据管道 → 待处理数据 → 「去认」）。2026-11-25 由原「身份合并」页改来：
 * 统计卡片挪到「同步概览」，已确认的认定挪到待处理数据的「已处理」，去掉「新建」——
 * 对象只来自管道主表，别的表对不上时只能指认、忽略或待定。
 *
 * candidates：要你认的全部记录（父组件维护，认完一条父组件会移除它）
 * startId：从哪一条开始
 * ctx：表名 / 字段名的中文叫法（父组件按管道配置与场景包说明推出）
 *   tableTitle(c) → 这条记录来自哪张表；mainTitle(c) → 对象来自哪张主表；fieldLabel(c, field) → 列的中文名
 */
const props = defineProps({
  candidates: { type: Array, default: () => [] },
  startId: { type: Number, default: null },
  ctx: { type: Object, required: true },
})
const emit = defineEmits(['back', 'decided'])

// 待定的排到队尾，不丢
const deferredIds = ref(new Set())
const queue = computed(() => {
  const list = props.candidates
  return [...list.filter((c) => !deferredIds.value.has(c.id)), ...list.filter((c) => deferredIds.value.has(c.id))]
})
const cursor = ref(Math.max(0, props.candidates.findIndex((c) => c.id === props.startId)))
const current = computed(() => queue.value[cursor.value] || null)
watch(queue, (q) => {
  if (cursor.value >= q.length) cursor.value = Math.max(0, q.length - 1)
})

const objName = (c) => c.object_type?.display_name || '对象'
const sysName = (c) => c.alias_system_name || c.alias_system

/** 用户选中的对象（默认选系统推荐的那个） */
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

/** 拿来比对的那一列 */
function probeField(c) {
  return c.evidence?.match_field || null
}
function probeFieldLabel(c) {
  const f = probeField(c)
  if (!f) return '名称'
  return props.ctx.fieldLabel(c, f) || f
}
function probeValue(c) {
  return c.evidence?.record_value ?? c.alias_value
}
function recordEntries(c) {
  return Object.entries(c.raw_record || {})
}

/** 「自己找」区的搜索（防抖 300ms，结果挂在这条记录上） */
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

function scorePercent(c) {
  const s = c.score ?? c.evidence?.name_sim
  return s == null ? null : Math.round(Number(s) * 100)
}
const minPct = (c) => Math.round((c.recommend_min_score ?? 0.6) * 100)

/** 这条属于哪种情况：别的系统里也这么叫 / 名称有点像 / 认不出 */
function caseOf(c) {
  if ((c.shortlist || []).some((r) => r.exact_alias_hit)) return 'exact'
  if (c.candidate_ontology_id) return 'similar'
  return 'unknown'
}

/** 标题：这条数据是什么、要你回答什么 */
function questionText(c) {
  return `${props.ctx.tableTitle(c)}里有一条记录，「${probeFieldLabel(c)}」写的是「${probeValue(c)}」，它是${props.ctx.mainTitle(c)}里的哪个${objName(c)}？`
}

/** 说明：为什么没自动认上、要你怎么做 */
function briefText(c) {
  const what = objName(c)
  const main = props.ctx.mainTitle(c)
  const hit = (c.shortlist || []).find((r) => r.exact_alias_hit)
  if (hit) {
    const a = (hit.aliases || []).find((x) => x.same_as_probe)
    return `${a ? a.source : '别的系统'}里也把「${hit.display}」叫作「${probeValue(c)}」，很可能就是它，请你确认。`
  }
  const pct = scorePercent(c)
  if (c.candidate_ontology_id) {
    const top = (c.shortlist || [])[0]
    const name = top ? top.display : ''
    if (pct >= 100) return `名称和「${name}」一模一样，但按现在的规则还不能自动认定，请你确认是不是它。`
    return `名称和「${name}」有 ${pct}% 像，不能确定是不是同一个${what}，请你判断。`
  }
  return `按规则没认出来：名称最像的也只有 ${pct ?? 0}%（${minPct(c)}% 以上才推荐）。请在右边找到它；找不到说明${main}里还没有这个${what}，先忽略，等${main}补上后，下次运行管道会自动认上。`
}

/** 推荐里每个对象和这条记录有多像 */
function simText(score) {
  const pct = Math.round(Number(score ?? 0) * 100)
  if (pct >= 100) return '名称一样'
  if (pct >= 90) return `很像（${pct}%）`
  if (pct >= 60) return `比较像（${pct}%）`
  if (pct >= 30) return `有点像（${pct}%）`
  return `不太像（${pct}%）`
}

/** 没自动认上的原因：「EquipTag为空」→「EquipTag（位号）是空的」 */
function missedText(c, m) {
  const mt = /^(.+?)(为空|未命中)$/.exec(m)
  if (!mt) return m
  const label = props.ctx.fieldLabel(c, mt[1])
  const name = label && label !== mt[1] ? `${mt[1]}（${label}）` : mt[1]
  return mt[2] === '为空' ? `${name}是空的` : `${name}没对上`
}

async function decide(cand, accept) {
  const target = selectedId(cand)
  if (accept && !target) {
    ElMessage.warning(`请先选一个${objName(cand)}`)
    return
  }
  cand._deciding = true
  try {
    await api.decideCandidate(cand.id, {
      accept,
      target_ontology_id: accept ? target : undefined,
      decided_by: '演示用户',
    })
    if (accept) {
      ElMessage.success(`已认定：「${probeValue(cand)}」就是 ${selectedRow(cand)?.display ?? target}`)
    } else {
      ElMessage({ type: 'info', duration: 6000, message: '已忽略，这条数据不进系统。以后重新读到它还是对不上，会再出现在待处理里。' })
    }
    if (deferredIds.value.has(cand.id)) {
      const next = new Set(deferredIds.value)
      next.delete(cand.id)
      deferredIds.value = next
    }
    emit('decided', cand.id)
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    cand._deciding = false
  }
}

/** 待定：先看别的，这条排到队尾 */
function defer(cand) {
  const next = new Set(deferredIds.value)
  next.add(cand.id)
  deferredIds.value = next
  if (cursor.value >= queue.value.length - 1) cursor.value = 0
}

function goPrev() {
  if (cursor.value > 0) cursor.value--
}
function goNext() {
  if (cursor.value < queue.value.length - 1) cursor.value++
}
</script>

<template>
  <div class="queue">
    <div class="nav-bar">
      <div class="nav-progress">
        <el-button size="small" text @click="emit('back')">← 回到待处理列表</el-button>
        <span v-if="current" class="nav-pos">要你认的第 {{ cursor + 1 }} / {{ queue.length }} 条</span>
      </div>
      <div v-if="current" class="nav-btns">
        <el-button size="small" :disabled="cursor === 0" @click="goPrev">← 上一条</el-button>
        <el-button size="small" :disabled="cursor >= queue.length - 1" @click="goNext">下一条 →</el-button>
      </div>
    </div>

    <el-empty v-if="!current" description="要你认的都处理完了">
      <el-button @click="emit('back')">回到待处理列表</el-button>
    </el-empty>

    <el-card v-for="c in current ? [current] : []" :key="c.id" shadow="never" class="cand-card">
      <!-- 1. 一句话问清楚，外加为什么没自动认上 -->
      <div class="head" :class="'case-' + caseOf(c)">
        <div class="head-q">{{ questionText(c) }}</div>
        <div class="head-why">{{ briefText(c) }}</div>
      </div>

      <!-- 2. 两边并排对比 -->
      <div class="compare">
        <div class="side">
          <div class="side-cap">
            <span>{{ ctx.tableTitle(c) }}的这条记录</span>
            <span class="hover-more">
              <span class="hover-trigger">看整条记录（{{ recordEntries(c).length }} 列）</span>
              <span class="hover-pop">
                <table class="rec">
                  <tbody>
                    <tr v-for="[k, v] in recordEntries(c)" :key="k" :class="{ probe: k === probeField(c) }">
                      <td class="rec-k">{{ ctx.fieldLabel(c, k) || k }}</td>
                      <td class="rec-v">{{ cellText(v) }}</td>
                    </tr>
                  </tbody>
                </table>
              </span>
            </span>
          </div>
          <div class="side-value">{{ probeValue(c) }}</div>
          <div class="side-meta">「{{ probeFieldLabel(c) }}」这一列</div>
        </div>

        <div class="eq">≟</div>

        <div class="side" :class="{ empty: !selectedRow(c) }">
          <div class="side-cap">
            <span>{{ ctx.mainTitle(c) }}里的{{ objName(c) }}</span>
            <span v-if="c.evidence?.strong_missed?.length || scorePercent(c) !== null" class="hover-more">
              <span class="hover-trigger">为什么没自动认上</span>
              <span class="hover-pop">
                <span class="ev-box">
                  <span v-if="c.evidence?.strong_missed?.length" class="ev-line">
                    自动认定的规则都没对上：{{ [...new Set(c.evidence.strong_missed)].map((m) => missedText(c, m)).join('；') }}
                  </span>
                  <span v-if="scorePercent(c) !== null" class="ev-line">
                    和最像的{{ objName(c) }}比，名称有 {{ scorePercent(c) }}% 像
                  </span>
                </span>
              </span>
            </span>
          </div>
          <template v-if="selectedRow(c)">
            <div class="side-value">{{ selectedRow(c).display }}</div>
            <div class="side-meta">编号 <code>{{ selectedRow(c).ontology_id }}</code></div>
          </template>
          <template v-else>
            <div class="side-value placeholder">还没选</div>
            <div class="side-meta">在下面选一个</div>
          </template>
        </div>
      </div>

      <!-- 3. 左边系统推荐，右边自己找 -->
      <div class="pick">
        <div class="pick-col">
          <div class="col-head">
            <span class="col-title">系统推荐</span>
            <span class="col-rule">别的系统里也这么叫，或名称 {{ minPct(c) }}% 以上像</span>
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
                  <span v-if="row.exact_alias_hit" class="opt-badge hit">别的系统里也这么叫</span>
                  <span v-else class="opt-badge">{{ simText(row.score) }}</span>
                </span>
                <span v-if="row.aliases?.length" class="opt-line2">
                  <span class="opt-alias-cap">各系统里的叫法：</span>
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
          <div v-else class="opts-empty">没有够像的，请在右边自己找。</div>
        </div>

        <div class="pick-col">
          <div class="col-head">
            <span class="col-title">自己找</span>
            <span class="col-rule">{{ ctx.mainTitle(c) }}里共 {{ c.object_pool_total ?? 0 }} 个{{ objName(c) }}</span>
          </div>
          <el-input
            v-model="c._kw"
            size="small"
            clearable
            placeholder="按名称、编号或别的叫法搜，不填就列出全部"
            @update:model-value="() => doSearch(c)"
            @clear="() => doSearch(c)"
            @focus="() => !c._results && doSearch(c)"
          />
          <div v-if="c._searching" class="opts-empty">搜索中…</div>
          <template v-else-if="c._results">
            <div class="search-meta">找到 {{ c._results.matched }} 个</div>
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
                    <span v-if="row.exact_alias_hit" class="opt-badge hit">别的系统里也这么叫</span>
                  </span>
                  <span v-if="row.aliases?.length" class="opt-line2">
                    <span class="opt-alias-cap">各系统里的叫法：</span>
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
            <div v-if="!c._results.rows.length" class="opts-empty">没找到，换个词试试</div>
          </template>
          <div v-else class="opts-empty">点一下搜索框，列出全部{{ objName(c) }}</div>
        </div>
      </div>

      <!-- 4. 操作：只有指认、忽略、待定；对象只来自主表，这里不新建 -->
      <div class="acts">
        <div class="acts-note">
          <template v-if="selectedRow(c)">
            确认后，以后{{ sysName(c) }}里再出现「{{ probeValue(c) }}」，都认作 <b>{{ selectedRow(c).display }}</b>。
          </template>
          <template v-else>
            都不是？说明{{ ctx.mainTitle(c) }}里还没有它，或者这条记录写错了：先忽略，等源系统改好后会自动认上。
          </template>
        </div>
        <el-button type="success" :loading="c._deciding" :disabled="!selectedId(c)" @click="decide(c, true)">
          {{ selectedId(c) ? '就是它' : '请先选一个' }}
        </el-button>
        <el-button type="danger" plain :loading="c._deciding" @click="decide(c, false)">忽略这条</el-button>
        <el-button @click="defer(c)">{{ deferredIds.has(c.id) ? '仍然待定' : '先跳过，看下一条' }}</el-button>
      </div>
    </el-card>
  </div>
</template>

<style scoped>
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
.opt-alias-cap {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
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
  margin-bottom: var(--space-3);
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
.nav-btns {
  display: flex;
  gap: var(--space-2);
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
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  background: var(--bg-sunken);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
}
</style>
