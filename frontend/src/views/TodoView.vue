<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import ActionApplyDialog from '../components/ActionApplyDialog.vue'
import { useTodoStore } from '../stores/todo'
import { onSyncState } from '../local/scheduler'
import { relativeTime, fmtTime } from '../utils/format'

/**
 * 待办（T4，2026-10-21）：自动化规则在同步后发现情况时生成的处理事项。
 * 每条写明处理对象、为什么提醒（触发对象与函数依据）、建议怎么做（预填参数的动作）。
 * 「采纳建议」弹出动作表单，参数已按规则预填、可改，确认后执行，成功即完成；
 * 也可以「已线下处理」或「忽略」（可留一句说明）。同步后规则跑完，本页自动刷新。
 */
const router = useRouter()
const todoStore = useTodoStore()

const STATUS_TABS = [
  { value: 'OPEN', label: '未处理' },
  { value: 'DONE', label: '已完成' },
  { value: 'DISMISSED', label: '已忽略' },
]
const PRIORITY = { HIGH: { text: '高', type: 'danger' }, MEDIUM: { text: '中', type: 'warning' }, LOW: { text: '低', type: 'info' } }
const TONE_TYPE = { good: 'success', warn: 'warning', bad: 'danger', info: 'info' }

const status = ref('OPEN')
const todos = ref([])
const loading = ref(false)

async function load() {
  loading.value = true
  try {
    todos.value = (await api.listTodos(status.value)) || []
  } catch (e) {
    todos.value = []
  } finally {
    loading.value = false
  }
  todoStore.refresh()
}

function switchStatus(v) {
  status.value = v
  load()
}

// 同步后规则跑完会推一次状态：有新触发就刷新列表
let unsubscribe = null
let lastAutomationAt = null
onMounted(() => {
  load()
  unsubscribe = onSyncState((s) => {
    const at = s.lastAutomation?.at ?? null
    if (at && at !== lastAutomationAt) {
      const first = lastAutomationAt == null
      lastAutomationAt = at
      if (!first && (s.lastAutomation.fired || s.lastAutomation.errors)) load()
    }
  })
})
onUnmounted(() => unsubscribe && unsubscribe())

/* ---------------- 处理 ---------------- */

const dialog = ref(false)
const current = ref(null)
const action = computed(() => current.value?.suggestion?.action_def || null)

function adopt(t) {
  if (!t.suggestion?.action_def) {
    ElMessage.warning('建议的动作已不存在，可以「已线下处理」或「忽略」')
    return
  }
  current.value = t
  dialog.value = true
}

async function runAdopt(params) {
  const r = await api.adoptTodo(current.value.id, params)
  return r?.result || null
}

function onAdopted() {
  load()
}

async function close(t, st) {
  const title = st === 'DONE' ? '标记为已线下处理' : '忽略这条待办'
  let note = ''
  try {
    const r = await ElMessageBox.prompt('可以留一句说明（选填）', title, {
      confirmButtonText: st === 'DONE' ? '标记完成' : '忽略',
      cancelButtonText: '取消',
      inputPlaceholder: st === 'DONE' ? '如：已通知相关人员处理' : '如：已核实，无需处理',
      inputValidator: (v) => (v && v.length > 200 ? '最多 200 个字' : true),
    })
    note = r.value || ''
  } catch {
    return
  }
  try {
    await api.closeTodo(t.id, st, note)
    ElMessage.success(st === 'DONE' ? '已标记完成' : '已忽略')
    load()
  } catch (e) {
    /* 拦截器已提示 */
  }
}

/* ---------------- 展示 ---------------- */

function goObject(ref) {
  if (ref?.object_type && ref.exists !== false) router.push(`/objects/${ref.object_type}/${encodeURIComponent(ref.ontology_id)}`)
}

function goRule(t) {
  router.push({ path: '/automations', query: { rule: t.rule } })
}

function tagOf(h, ev) {
  if (h.tone) return TONE_TYPE[h.tone] || 'info'
  const t = ev.tones?.[String(h.value)]
  return t ? TONE_TYPE[t] || 'info' : null
}

function resolutionText(t) {
  const r = t.resolution || {}
  if (r.kind === 'ADOPTED') return '采纳建议执行了动作'
  if (r.kind === 'MANUAL') return '已线下处理'
  return '已忽略'
}
</script>

<template>
  <div class="todo-page">
    <div class="toolbar">
      <el-radio-group :model-value="status" size="small" @change="switchStatus">
        <el-radio-button v-for="s in STATUS_TABS" :key="s.value" :value="s.value">
          {{ s.label }}<template v-if="s.value === 'OPEN' && todoStore.open">（{{ todoStore.open }}）</template>
        </el-radio-button>
      </el-radio-group>
      <div class="toolbar-hint">
        每轮同步后，<router-link to="/automations">规则</router-link>自动判断有没有新情况，有就在这里生成待办
      </div>
    </div>

    <div v-loading="loading" class="list">
      <el-empty
        v-if="!loading && !todos.length"
        :description="status === 'OPEN' ? '暂时没有待处理的事项。数据有新变化、规则判断需要处理时，会出现在这里。' : '还没有记录'"
      />

      <article v-for="t in todos" :key="t.id" class="todo" :class="['p-' + t.priority.toLowerCase(), { closed: t.status !== 'OPEN' }]">
        <header class="todo-head">
          <el-tag size="small" :type="PRIORITY[t.priority]?.type" effect="dark" class="prio">{{ PRIORITY[t.priority]?.text }}</el-tag>
          <div class="todo-title">{{ t.title }}</div>
          <div class="todo-time" :title="fmtTime(t.last_triggered_at)">
            {{ relativeTime(t.last_triggered_at) }}<template v-if="t.trigger_count > 1"> · 已提醒 {{ t.trigger_count }} 次</template>
          </div>
        </header>

        <div class="todo-meta">
          <span>
            <span class="k">处理对象</span>
            <a href="#" class="obj" @click.prevent="goObject(t.subject)">{{ t.subject.object_type_display }} · {{ t.subject.display }}</a>
          </span>
          <span v-if="t.trigger">
            <span class="k">触发</span>
            <a href="#" class="obj" @click.prevent="goObject(t.trigger)">{{ t.trigger.object_type_display }} · {{ t.trigger.display }}</a>
          </span>
          <span><span class="k">规则</span><a href="#" class="obj" @click.prevent="goRule(t)">{{ t.rule_display }}</a></span>
          <span v-if="t.assignee"><span class="k">负责人</span>{{ t.assignee }}</span>
        </div>

        <p v-if="t.detail" class="todo-detail">{{ t.detail }}</p>

        <div v-for="(ev, i) in t.evidence.filter((e) => e.function)" :key="i" class="evidence">
          <router-link :to="{ path: '/functions', query: { fn: ev.function } }" class="ev-fn">ƒ {{ ev.display_name }}</router-link>
          <span v-for="h in ev.headline || []" :key="h.label" class="ev-item">
            <span class="ev-label">{{ h.label }}</span>
            <el-tag v-if="tagOf(h, ev)" size="small" :type="tagOf(h, ev)" effect="plain">{{ h.value }}</el-tag>
            <b v-else>{{ h.value }}</b>
          </span>
        </div>

        <footer v-if="t.status === 'OPEN'" class="todo-actions">
          <el-button v-if="t.suggestion" type="primary" size="small" @click="adopt(t)">
            采纳建议：{{ t.suggestion.action_def?.display_name || t.suggestion.action }}
          </el-button>
          <el-button size="small" @click="close(t, 'DONE')">已线下处理</el-button>
          <el-button size="small" text @click="close(t, 'DISMISSED')">忽略</el-button>
        </footer>
        <footer v-else class="todo-resolved">
          <el-tag size="small" :type="t.status === 'DONE' ? 'success' : 'info'" effect="plain">{{ t.status === 'DONE' ? '已完成' : '已忽略' }}</el-tag>
          <span>{{ resolutionText(t) }}</span>
          <template v-if="t.resolution?.created">
            ，新建了 <a href="#" class="obj mono" @click.prevent="goObject(t.resolution.created)">{{ t.resolution.created.ontology_id }}</a>
          </template>
          <span v-if="t.resolution?.note" class="note">「{{ t.resolution.note }}」</span>
          <span class="dim">· {{ t.resolved_by }} · {{ relativeTime(t.resolved_at) }}</span>
        </footer>
      </article>
    </div>

    <ActionApplyDialog
      v-model="dialog"
      :action="action"
      :target-label="current?.subject.display"
      :preset="current?.suggestion?.params || {}"
      preset-note="参数已按规则预填，可以修改后再执行；执行成功这条待办即完成。"
      submit-text="执行并完成待办"
      :run="runAdopt"
      @done="onAdopted"
    />
  </div>
</template>

<style scoped>
.todo-page {
  min-height: 300px;
}
.toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  flex-wrap: wrap;
  margin-bottom: var(--space-4);
}
.toolbar-hint {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.toolbar-hint a {
  color: var(--c-accent);
  text-decoration: none;
}
.list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-height: 120px;
}
.todo {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-left: 3px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-4) var(--space-5);
}
.todo.p-high {
  border-left-color: var(--c-danger);
}
.todo.p-medium {
  border-left-color: var(--c-warning);
}
.todo.closed {
  border-left-color: var(--border-base);
}
.todo-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.prio {
  flex: none;
}
.todo-title {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  font-size: var(--fs-md);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.todo.closed .todo-title {
  color: var(--c-text-muted);
}
.todo-time {
  margin-left: auto;
  flex: none;
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.todo-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1) var(--space-5);
  margin-top: var(--space-2);
  font-size: var(--fs-sm);
  color: var(--c-text);
}
.k {
  color: var(--c-text-faint);
  margin-right: 6px;
}
.obj {
  color: var(--c-accent);
  text-decoration: none;
}
.mono {
  font-family: var(--font-mono);
  font-size: 12px;
}
.todo-detail {
  margin: var(--space-3) 0 0;
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  line-height: 1.7;
}
.evidence {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-4);
  margin-top: var(--space-3);
  padding: var(--space-2) var(--space-3);
  background: var(--bg-sunken);
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
}
.ev-fn {
  color: var(--c-accent);
  text-decoration: none;
  font-weight: var(--fw-medium);
}
.ev-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ev-label {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.todo-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-4);
}
.todo-actions .el-button + .el-button {
  margin-left: 0;
}
.todo-resolved {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: var(--space-3);
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.note {
  color: var(--c-text);
}
.dim {
  color: var(--c-text-faint);
}
</style>
