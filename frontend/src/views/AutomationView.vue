<script setup>
import { nextTick, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import AiBuilderDialog from '../components/AiBuilderDialog.vue'
import { useTodoStore } from '../stores/todo'
import { relativeTime, fmtTime } from '../utils/format'

/**
 * 自动化规则（T4，2026-10-21）：数据变化时系统主动跑函数、生成待办或执行动作。
 * 规则随场景包声明，这里看每条规则「什么时候触发 → 处理谁 → 做什么」，可以启停、立即运行，
 * 下方是最近的触发记录。规则在每轮同步后自动运行，不需要手动点。
 */
const route = useRoute()
const router = useRouter()
const todoStore = useTodoStore()

const rules = ref([])
const runs = ref([])
const loading = ref(false)
const running = ref('')
const focus = ref(route.query.rule ? String(route.query.rule) : '')

const OP_TEXT = { eq: '等于', ne: '不等于', gt: '大于', gte: '不小于', lt: '小于', lte: '不大于', in: '是其中之一', not_in: '不是其中之一', empty: '为空', not_empty: '有值' }
const REASON_TEXT = { sync: '同步后', manual: '手动运行' }
const PRIORITY_TEXT = { HIGH: '高', MEDIUM: '中', LOW: '低' }

async function load() {
  loading.value = true
  try {
    const [r, rs] = await Promise.all([api.listAutomations(), api.listAutomationRuns(null, 30)])
    rules.value = r || []
    runs.value = rs || []
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  await load()
  if (focus.value) {
    await nextTick()
    document.getElementById('rule-' + focus.value)?.scrollIntoView({ block: 'center' })
  }
})

async function toggle(r, enabled) {
  try {
    const v = await api.setAutomationEnabled(r.api_name, enabled)
    Object.assign(r, v)
    ElMessage.success(enabled ? `已启用「${r.display_name}」` : `已停用「${r.display_name}」，同步后不再自动运行`)
  } catch (e) {
    /* 拦截器已提示 */
  }
}

/** 立即运行：不传规则 = 全部启用的；传了只跑这一条（停用的也能试跑） */
async function runNow(r = null) {
  running.value = r ? r.api_name : '*'
  try {
    const res = await api.runAutomations(r?.api_name)
    if (res?.skipped) ElMessage.info(res.message)
    else if (!res.fired) ElMessage.info('判断完了，没有新情况需要处理')
    else ElMessage.success(`触发 ${res.fired} 次：新待办 ${res.todos_created} 条` + (res.todos_updated ? `，更新 ${res.todos_updated} 条` : '') + (res.errors ? `，${res.errors} 处出错（见下方记录）` : ''))
    await load()
    todoStore.refresh()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    running.value = ''
  }
}

function triggerText(r) {
  const t = r.trigger
  if (t.type === 'OBJECT_ADDED') return `新出现的「${t.object_type_display}」满足下列条件时`
  if (t.type === 'PROPERTY_CHANGED') return `「${t.object_type_display}」的${t.properties_display.join('、')}发生变化、且满足下列条件时`
  return `「${t.object_type_display}」进入下列条件时（回落后再次进入会再提醒）`
}

function valueText(v) {
  return Array.isArray(v) ? v.join(' / ') : v
}

function conditionText(c) {
  if (c.op === 'empty' || c.op === 'not_empty') return `${c.prop_display} ${OP_TEXT[c.op]}`
  return `${c.prop_display} ${OP_TEXT[c.op] || c.op} ${c.ref ? '「' + c.ref_display + '」' : valueText(c.value_display)}`
}

function whenText(w) {
  return `${w.path_display || w.path} ${OP_TEXT[w.op] || w.op} ${valueText(w.value) ?? ''}`
}

const aiDialog = ref(false)
async function onAiCreated(list) {
  const r = list.find((c) => c.kind === 'AUTOMATION')
  if (r) focus.value = r.api_name
  await load()
}

async function removeRule(r) {
  try {
    await ElMessageBox.confirm(`删除「${r.display_name}」后不再自动运行，它已经生成的待办会保留。`, '删除规则', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
  } catch {
    return
  }
  try {
    await api.deleteAutomation(r.api_name)
    ElMessage.success('已删除')
    await load()
  } catch {
    /* 拦截器已提示 */
  }
}

function goTodos() {
  router.push('/todos')
}
</script>

<template>
  <div v-loading="loading" class="auto-page">
    <div class="toolbar">
      <div class="toolbar-hint">规则在每轮同步后自动运行，只看这一轮新发生的变化；同一对象的待办没处理前不会重复生成。</div>
      <div class="toolbar-actions">
        <el-button size="small" type="primary" @click="aiDialog = true">用一句话新建</el-button>
        <el-button size="small" type="primary" plain :loading="running === '*'" :disabled="!rules.length" @click="runNow()">立即运行全部规则</el-button>
      </div>
    </div>

    <el-empty v-if="!loading && !rules.length" description="还没有规则。装入带规则的场景包，或者点右上角「用一句话新建」。" />

    <section v-for="r in rules" :id="'rule-' + r.api_name" :key="r.api_name" class="rule" :class="{ off: !r.enabled, focus: focus === r.api_name }">
      <header class="rule-head">
        <div class="rule-name">{{ r.display_name }}</div>
        <code class="rule-api">{{ r.api_name }}</code>
        <el-tag v-if="!r.builtin" size="small" type="info" effect="plain">自建</el-tag>
        <div class="rule-switch">
          <span class="dim">{{ r.enabled ? '启用中' : '已停用' }}</span>
          <el-switch :model-value="r.enabled" size="small" @change="(v) => toggle(r, v)" />
        </div>
      </header>
      <p v-if="r.description" class="rule-desc">{{ r.description }}</p>

      <ol class="flow">
        <li>
          <span class="step">何时</span>
          <div>
            {{ triggerText(r) }}
            <div class="conds">
              <span v-for="(c, i) in r.conditions" :key="i" class="cond">{{ conditionText(c) }}</span>
              <span v-if="!r.conditions.length" class="dim">（无附加条件）</span>
            </div>
            <div v-if="r.trigger.on_first_run === 'include'" class="dim small">装入后的第一轮也会把已经满足条件的过一遍</div>
          </div>
        </li>
        <li>
          <span class="step">处理谁</span>
          <div>
            <template v-if="r.subject">沿关系「{{ r.subject.link }}」找到的{{ r.subject.display_name }}</template>
            <template v-else>触发的{{ r.trigger.object_type_display }}本身</template>
          </div>
        </li>
        <li>
          <span class="step">做什么</span>
          <ol class="effects">
            <li v-for="(e, i) in r.effects" :key="i">
              <template v-if="e.type === 'RUN_FUNCTION'">
                跑函数「<router-link :to="{ path: '/functions', query: { fn: e.function } }">{{ e.function_display }}</router-link>」
                <span class="dim">（结果记为 {{ e.as }}）</span>
              </template>
              <template v-else-if="e.type === 'CREATE_TODO'">
                生成待办「{{ e.title_display || e.title }}」<span class="dim">· 优先级{{ PRIORITY_TEXT[e.priority] }}<template v-if="e.assignee"> · 交给{{ e.assignee }}</template></span>
                <div v-if="e.suggestion" class="small">建议动作：<router-link to="/actions">{{ e.action_display }}</router-link>（参数预填，人确认后执行）</div>
              </template>
              <template v-else>
                直接执行动作「<router-link to="/actions">{{ e.action_display }}</router-link>」<span class="dim">（不经人确认）</span>
              </template>
              <div v-for="(w, j) in e.when || []" :key="j" class="when">仅当 {{ whenText(w) }}</div>
            </li>
          </ol>
        </li>
      </ol>

      <footer class="rule-foot">
        <span>累计触发 <b>{{ r.stats.fire_count }}</b> 次</span>
        <span>
          未处理待办
          <a v-if="r.stats.open_todos" href="#" class="link" @click.prevent="goTodos">{{ r.stats.open_todos }} 条</a>
          <b v-else>0</b>
        </span>
        <span :title="fmtTime(r.stats.last_fired_at)">最近触发 {{ relativeTime(r.stats.last_fired_at) }}</span>
        <span :title="fmtTime(r.stats.last_evaluated_at)" class="dim">最近判断 {{ relativeTime(r.stats.last_evaluated_at) }}</span>
        <el-button size="small" class="run-one" :loading="running === r.api_name" @click="runNow(r)">{{ r.enabled ? '立即运行' : '试跑一次' }}</el-button>
        <el-button v-if="!r.builtin" size="small" type="danger" plain @click="removeRule(r)">删除</el-button>
      </footer>
    </section>

    <section v-if="rules.length" class="panel">
      <div class="panel-title">最近触发记录</div>
      <el-table v-if="runs.length" :data="runs" size="small" stripe>
        <el-table-column label="时间" width="110">
          <template #default="{ row }"><span :title="fmtTime(row.started_at)">{{ relativeTime(row.started_at) }}</span></template>
        </el-table-column>
        <el-table-column label="规则" width="140" prop="rule_display" />
        <el-table-column label="时机" width="90">
          <template #default="{ row }">{{ REASON_TEXT[row.reason] || row.reason }}</template>
        </el-table-column>
        <el-table-column label="触发对象" min-width="260">
          <template #default="{ row }">
            <span v-if="!row.fired_for.length" class="dim">没有新情况（判断了 {{ row.evaluated }} 个）</span>
            <span v-for="f in row.fired_for" :key="f.ontology_id" class="fired">
              {{ f.display }}<template v-if="f.subject_display !== f.display"> → {{ f.subject_display }}</template>
            </span>
          </template>
        </el-table-column>
        <el-table-column label="待办" width="110">
          <template #default="{ row }">
            <span v-if="row.todos_created">新 {{ row.todos_created }}</span>
            <span v-if="row.todos_updated" class="dim"> 更新 {{ row.todos_updated }}</span>
            <span v-if="!row.todos_created && !row.todos_updated" class="dim">—</span>
          </template>
        </el-table-column>
        <el-table-column label="出错" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.errors.length" class="err">{{ row.errors.map((e) => `${e.ontology_id}：${e.error}`).join('；') }}</span>
            <span v-else class="dim">—</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-else class="dim">还没有触发过。规则会在下一轮同步后运行，也可以点上方「立即运行」。</div>
    </section>
    <AiBuilderDialog v-model="aiDialog" @done="onAiCreated" />
  </div>
</template>

<style scoped>
.auto-page {
  min-height: 300px;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
}
.toolbar-hint {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.toolbar-actions {
  display: flex;
  gap: var(--space-2);
}
.toolbar-actions .el-button + .el-button {
  margin-left: 0;
}
.rule,
.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-4) var(--space-5);
}
.rule.focus {
  border-color: var(--c-accent);
  box-shadow: 0 0 0 3px var(--c-accent-soft);
}
.rule.off .flow {
  opacity: 0.6;
}
.rule-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.rule-name {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.rule-api {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--c-text-faint);
}
.rule-switch {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--fs-xs);
}
.rule-desc {
  margin: var(--space-2) 0 0;
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  line-height: 1.6;
}
.flow {
  list-style: none;
  margin: var(--space-4) 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  font-size: var(--fs-sm);
  color: var(--c-text);
  line-height: 1.7;
}
.flow > li {
  display: flex;
  gap: var(--space-3);
  align-items: flex-start;
}
.step {
  flex: 0 0 56px;
  color: var(--c-text-faint);
  font-size: var(--fs-xs);
  padding-top: 2px;
}
.conds {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}
.cond {
  padding: 0 8px;
  background: var(--bg-sunken);
  border-radius: 3px;
  font-size: var(--fs-xs);
  line-height: 22px;
}
.effects {
  margin: 0;
  padding-left: 18px;
}
.effects a,
.flow a {
  color: var(--c-accent);
  text-decoration: none;
}
.when {
  font-size: var(--fs-xs);
  color: var(--c-warning);
}
.small {
  font-size: var(--fs-xs);
}
.rule-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-5);
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px solid var(--border-soft);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.run-one {
  margin-left: auto;
}
.link {
  color: var(--c-accent);
  text-decoration: none;
  font-weight: var(--fw-semibold);
}
.panel-title {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  margin-bottom: var(--space-3);
}
.fired {
  display: inline-block;
  margin-right: var(--space-3);
}
.err {
  color: var(--c-danger);
}
.dim {
  color: var(--c-text-faint);
}
</style>
