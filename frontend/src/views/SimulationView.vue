<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import FunctionResult from '../components/FunctionResult.vue'
import { relativeTime } from '../utils/format'

/**
 * 情景模拟（T5，2026-10-21）：回答「如果……会怎样」。
 * 一个情景 = 一串改动步骤（执行动作 / 假设字段值），在沙箱里推演，和正式数据并排对比函数结果；
 * 提交时只把动作在正式数据上真正执行一遍（走校验与审计），假设值只用于推演、不提交。
 * 加步骤优先「用一句话描述假设」交给 AI，也可以手动加。
 */
const router = useRouter()

const sims = ref([])
const current = ref(null)
const loading = ref(false)
const result = ref(null)
const running = ref(false)

const STATUS = { DRAFT: { text: '草稿', type: 'info' }, COMMITTED: { text: '已提交', type: 'success' }, DISCARDED: { text: '已丢弃', type: 'info' } }
const editable = computed(() => current.value?.status === 'DRAFT')

async function loadList(selectId) {
  sims.value = (await api.listSimulations()) || []
  const id = selectId ?? current.value?.id ?? sims.value[0]?.id
  if (id != null && sims.value.some((s) => s.id === id)) await select(id)
  else current.value = null
}

async function select(id) {
  current.value = await api.getSimulation(id)
  result.value = null
}

onMounted(async () => {
  loading.value = true
  try {
    await loadList()
  } catch {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
})

async function createSim() {
  let name
  try {
    const r = await ElMessageBox.prompt('给这个情景起个名字', '新建情景', {
      inputPlaceholder: '如：某个对象停用，由备用的顶上',
      inputValidator: (v) => (v && v.trim() ? true : '名字不能为空'),
      confirmButtonText: '新建',
      cancelButtonText: '取消',
    })
    name = r.value
  } catch {
    return
  }
  const s = await api.createSimulation({ name })
  await loadList(s.id)
}

async function saveSteps(steps) {
  current.value = await api.updateSimulation(current.value.id, { steps: steps.map(({ text, ...s }) => s) })
  result.value = null
  syncListRow()
}

function syncListRow() {
  const row = sims.value.find((s) => s.id === current.value.id)
  if (row) Object.assign(row, { name: current.value.name, status: current.value.status, steps: current.value.steps.length })
}

async function removeStep(i) {
  const steps = [...current.value.steps]
  steps.splice(i, 1)
  await saveSteps(steps)
}

async function rename() {
  try {
    const r = await ElMessageBox.prompt('情景名称', '改名', { inputValue: current.value.name, confirmButtonText: '保存', cancelButtonText: '取消' })
    current.value = await api.updateSimulation(current.value.id, { name: r.value })
    syncListRow()
  } catch {
    /* 取消 */
  }
}

/* ---------------- AI：一句话描述假设 ---------------- */
const aiText = ref('')
const aiLoading = ref(false)
const aiDraft = ref(null)
const aiPicked = ref({})

async function askAi() {
  if (!aiText.value.trim()) {
    ElMessage.warning('先用一句话描述你想推演的假设')
    return
  }
  aiLoading.value = true
  try {
    aiDraft.value = await api.simulationAiSteps(aiText.value.trim())
    aiPicked.value = Object.fromEntries(aiDraft.value.steps.map((_, i) => [i, true]))
  } catch {
    /* 拦截器已提示 */
  } finally {
    aiLoading.value = false
  }
}

async function acceptAi() {
  const add = aiDraft.value.steps.filter((_, i) => aiPicked.value[i])
  if (!add.length) return
  await saveSteps([...current.value.steps, ...add])
  aiDraft.value = null
  aiText.value = ''
  ElMessage.success(`已加入 ${add.length} 步`)
}

/* ---------------- 手动加一步 ---------------- */
const stepDialog = ref(false)
const stepKind = ref('ACTION')
const actions = ref([])
const types = ref([])
const objectOptions = ref([])
const props = ref([])
const form = ref({})

async function openStep(kind) {
  stepKind.value = kind
  form.value = { action: '', target: '', params: {}, object_type: '', ontology_id: '', prop: '', value: '' }
  objectOptions.value = []
  props.value = []
  stepDialog.value = true
  if (!actions.value.length) actions.value = ((await api.listActions()) || []).filter((a) => a.status === 'ACTIVE')
  if (!types.value.length) types.value = (await api.listObjectTypes()) || []
}

const actionDef = computed(() => actions.value.find((a) => a.api_name === form.value.action) || null)

async function loadObjects(typeApi) {
  objectOptions.value = []
  if (!typeApi) return
  const t = types.value.find((x) => x.apiName === typeApi)
  const r = await api.listObjects(typeApi)
  objectOptions.value = (r.rows || []).map((o) => ({ value: o.ontology_id, label: t?.displayProp && o.props?.[t.displayProp] ? `${o.props[t.displayProp]}（${o.ontology_id}）` : o.ontology_id }))
}

async function onActionChange() {
  form.value.target = ''
  form.value.params = {}
  await loadObjects(actionDef.value?.object_type)
}

async function onTypeChange() {
  form.value.ontology_id = ''
  form.value.prop = ''
  form.value.value = ''
  const t = types.value.find((x) => x.apiName === form.value.object_type)
  props.value = t ? ((await api.listProperties(t.id)) || []).filter((p) => p.mode === 'MATERIALIZED' || p.mode === 'VIRTUAL') : []
  await loadObjects(form.value.object_type)
}

const propDef = computed(() => props.value.find((p) => p.apiName === form.value.prop) || null)
const propCodes = computed(() => Object.entries(propDef.value?.transformConfig?.code_map || {}))

async function addStep() {
  const f = form.value
  let step
  if (stepKind.value === 'ACTION') {
    if (!f.action || !f.target) return ElMessage.warning('选好动作和对象')
    step = { kind: 'ACTION', action: f.action, targets: [f.target], params: { ...f.params } }
  } else {
    if (!f.object_type || !f.ontology_id || !f.prop || String(f.value).trim() === '') return ElMessage.warning('选好对象、字段，填上假设值')
    step = { kind: 'SET', object_type: f.object_type, ontology_id: f.ontology_id, prop: f.prop, value: f.value }
  }
  try {
    await saveSteps([...current.value.steps, step])
    stepDialog.value = false
  } catch {
    /* 拦截器已提示（如码值不在码表里） */
  }
}

/* ---------------- 对比清单 ---------------- */
async function removeCompare(i) {
  const compare = current.value.compare.filter((_, j) => j !== i).map(({ function: fn, input }) => ({ function: fn, input }))
  current.value = await api.updateSimulation(current.value.id, { compare })
}
async function resetCompare() {
  current.value = await api.updateSimulation(current.value.id, { compare: null })
}

/* ---------------- 推演 / 提交 / 丢弃 ---------------- */
async function runSim() {
  running.value = true
  try {
    result.value = await api.runSimulation(current.value.id)
    const n = result.value.comparisons.filter((c) => c.changed).length
    ElMessage.success(n ? `推演完成：${n} 项结果和正式数据不同` : '推演完成：函数结果和正式数据一样')
  } catch {
    /* 拦截器已提示 */
  } finally {
    running.value = false
  }
}

async function commitSim() {
  const acts = current.value.steps.filter((s) => s.kind === 'ACTION')
  const sets = current.value.steps.filter((s) => s.kind === 'SET')
  const lines = [
    `会在正式数据上真正执行 ${acts.length} 个动作（走前置校验，留审计）：`,
    ...acts.map((s) => '· ' + s.text),
    ...(sets.length ? ['', `${sets.length} 个假设值只用于推演，不会写入正式数据。`] : []),
    '',
    '任一步执行失败，全部不生效。',
  ]
  try {
    await ElMessageBox.confirm(lines.join('\n'), '提交到正式数据', { confirmButtonText: '提交', cancelButtonText: '取消', type: 'warning', customStyle: { whiteSpace: 'pre-line', maxWidth: '560px' } })
  } catch {
    return
  }
  try {
    current.value = await api.commitSimulation(current.value.id)
    syncListRow()
    ElMessage.success('已提交，正式数据已更新')
  } catch {
    /* 拦截器已提示 */
  }
}

async function discardSim() {
  try {
    await ElMessageBox.confirm('丢弃后这个情景不能再改或提交，正式数据不受影响。', '丢弃情景', { type: 'warning', confirmButtonText: '丢弃', cancelButtonText: '取消' })
  } catch {
    return
  }
  current.value = await api.discardSimulation(current.value.id)
  syncListRow()
}

async function deleteSim() {
  try {
    await ElMessageBox.confirm(`删除情景「${current.value.name}」？正式数据不受影响。`, '删除情景', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
  } catch {
    return
  }
  await api.deleteSimulation(current.value.id)
  current.value = null
  await loadList()
}

function asRun(x) {
  return { output: x.output, meta: {} }
}

function goObject(type, id) {
  router.push(`/objects/${type}/${encodeURIComponent(id)}`)
}
</script>

<template>
  <div v-loading="loading" class="sim-page">
    <div class="layout">
      <aside class="side">
        <el-button type="primary" size="small" class="new-btn" @click="createSim">新建情景</el-button>
        <el-empty v-if="!sims.length" :image-size="60" description="还没有情景" />
        <div v-for="s in sims" :key="s.id" class="sim-item" :class="{ active: current?.id === s.id }" @click="select(s.id)">
          <div class="sim-name">{{ s.name }}</div>
          <div class="sim-meta">
            <el-tag size="small" :type="STATUS[s.status].type" effect="plain">{{ STATUS[s.status].text }}</el-tag>
            <span>{{ s.steps }} 步 · {{ relativeTime(s.updated_at) }}</span>
          </div>
        </div>
        <div class="side-note">
          在沙箱里试「如果……会怎样」：执行动作、假设字段值，再和正式数据对比函数结果。推演不改正式数据；提交时只执行其中的动作。
        </div>
      </aside>

      <main v-if="current" class="main">
        <section class="panel">
          <div class="head">
            <div class="title">{{ current.name }}</div>
            <el-tag size="small" :type="STATUS[current.status].type" effect="plain">{{ STATUS[current.status].text }}</el-tag>
            <a v-if="editable" href="#" class="link small" @click.prevent="rename">改名</a>
            <div class="head-actions">
              <el-button type="primary" :loading="running" :disabled="!current.steps.length" @click="runSim">推演对比</el-button>
              <template v-if="editable">
                <el-button :disabled="!current.steps.some((s) => s.kind === 'ACTION')" @click="commitSim">提交到正式数据</el-button>
                <el-button text @click="discardSim">丢弃</el-button>
              </template>
              <el-button v-else text type="danger" @click="deleteSim">删除</el-button>
            </div>
          </div>
          <div v-if="current.status === 'COMMITTED'" class="committed">
            已于 {{ relativeTime(current.committed_at) }} 提交：执行了 {{ current.commit_result?.actions?.length || 0 }} 个动作<template v-if="current.commit_result?.skipped_sets?.length">，{{ current.commit_result.skipped_sets.length }} 个假设值未提交</template>。
          </div>

          <!-- AI 一句话 -->
          <div v-if="editable" class="ai-box">
            <el-input v-model="aiText" placeholder="用一句话描述假设，如：如果某个对象停用、由备用的顶上，会怎样" clearable @keyup.enter="askAi" />
            <el-button type="primary" plain :loading="aiLoading" @click="askAi">交给 AI</el-button>
          </div>
          <div v-if="aiDraft" class="ai-draft">
            <div><span class="dim">AI 的理解：</span>{{ aiDraft.understanding || aiText }}</div>
            <div v-for="(s, i) in aiDraft.steps" :key="i" class="ai-step">
              <el-checkbox v-model="aiPicked[i]" />
              <span class="kind" :class="s.kind === 'ACTION' ? 'k-act' : 'k-set'">{{ s.kind === 'ACTION' ? '执行动作' : '假设数值' }}</span>
              {{ s.text }}
            </div>
            <div v-if="!aiDraft.steps.length" class="dim">没有拆出步骤，换个说法试试</div>
            <ul v-if="aiDraft.notes.length || aiDraft.rejected.length" class="notes">
              <li v-for="(n, i) in aiDraft.notes" :key="'n' + i">{{ n }}</li>
              <li v-for="(n, i) in aiDraft.rejected" :key="'r' + i" class="err">没采用：{{ n }}</li>
            </ul>
            <div class="ai-foot">
              <span class="dim small">{{ aiDraft.meta.degraded ? 'AI 未配置，按关键词生成' : `由 ${aiDraft.meta.model} 生成 · ${(aiDraft.meta.latency_ms / 1000).toFixed(1)} 秒` }}</span>
              <el-button size="small" @click="aiDraft = null">不要了</el-button>
              <el-button size="small" type="primary" :disabled="!aiDraft.steps.length" @click="acceptAi">加入情景</el-button>
            </div>
          </div>

          <div class="block-title">改动步骤（按顺序推演）</div>
          <div v-if="!current.steps.length" class="dim">还没有步骤。用一句话交给 AI，或者手动加。</div>
          <ol class="steps">
            <li v-for="(s, i) in current.steps" :key="i" class="step">
              <span class="kind" :class="s.kind === 'ACTION' ? 'k-act' : 'k-set'">{{ s.kind === 'ACTION' ? '执行动作' : '假设数值' }}</span>
              <span>{{ s.text }}</span>
              <span v-if="s.kind === 'SET'" class="dim small">只推演，不提交</span>
              <template v-if="result?.steps?.[i]">
                <el-tag v-if="result.steps[i].ok" size="small" type="success" effect="plain">推演成功</el-tag>
                <el-tooltip v-else :content="result.steps[i].error" placement="top">
                  <el-tag size="small" type="danger" effect="plain">没执行</el-tag>
                </el-tooltip>
              </template>
              <a v-if="editable" href="#" class="link small del" @click.prevent="removeStep(i)">删除</a>
            </li>
          </ol>
          <div v-if="editable" class="add-row">
            <el-button size="small" @click="openStep('ACTION')">+ 执行动作</el-button>
            <el-button size="small" @click="openStep('SET')">+ 假设字段值</el-button>
          </div>

          <div class="block-title">对比哪些结果</div>
          <div class="compare">
            <span v-for="(c, i) in current.compare" :key="c.label" class="cmp">
              {{ c.label }}
              <a v-if="editable" href="#" class="x" title="不对比这一项" @click.prevent="removeCompare(i)">×</a>
            </span>
            <span v-if="!current.compare.length" class="dim">（没有要对比的函数）</span>
            <span class="dim small">{{ current.compare_auto ? '自动挑选：全局函数 + 以被改对象为输入的函数' : '' }}</span>
            <a v-if="editable && !current.compare_auto" href="#" class="link small" @click.prevent="resetCompare">恢复自动挑选</a>
          </div>
        </section>

        <!-- 推演结果 -->
        <template v-if="result">
          <section v-if="result.changes.length || result.created.length" class="panel">
            <div class="block-title">对象变化（正式 → 情景）</div>
            <el-table :data="result.changes" size="small" stripe>
              <el-table-column label="对象" min-width="180">
                <template #default="{ row }"><a href="#" class="link" @click.prevent="goObject(row.object_type, row.ontology_id)">{{ row.object_type_display }} · {{ row.display }}</a></template>
              </el-table-column>
              <el-table-column label="字段" prop="prop_display" width="160" />
              <el-table-column label="正式" width="140"><template #default="{ row }">{{ row.official ?? '—' }}</template></el-table-column>
              <el-table-column label="情景" width="160">
                <template #default="{ row }"><b>{{ row.scenario ?? '—' }}</b><span v-if="row.hypothetical" class="dim small">（假设）</span></template>
              </el-table-column>
            </el-table>
            <div v-if="result.created.length" class="dim small created">情景里新建了：{{ result.created.map((c) => `${c.object_type_display} ${c.ontology_id}`).join('、') }}（提交时会真正新建，编号以提交时为准）</div>
          </section>

          <section v-for="c in result.comparisons" :key="c.label" class="panel cmp-panel">
            <div class="cmp-head">
              <span class="title">{{ c.label }}</span>
              <el-tag size="small" :type="c.changed ? 'warning' : 'info'" effect="plain">{{ c.changed ? '结果变了' : '没变化' }}</el-tag>
            </div>
            <div v-if="c.changed" class="two">
              <div>
                <div class="side-label">正式数据</div>
                <FunctionResult v-if="c.official.ok" :run="asRun(c.official)" compact />
                <div v-else class="err">{{ c.official.error }}</div>
              </div>
              <div>
                <div class="side-label scen">情景推演</div>
                <FunctionResult v-if="c.scenario.ok" :run="asRun(c.scenario)" compact />
                <div v-else class="err">{{ c.scenario.error }}</div>
              </div>
            </div>
            <div v-else class="dim small">{{ c.official.ok ? c.official.output.summary : c.official.error }}</div>
          </section>
        </template>
      </main>
      <main v-else class="main">
        <el-empty description="新建一个情景，试试「如果……会怎样」" />
      </main>
    </div>

    <!-- 手动加一步 -->
    <el-dialog v-model="stepDialog" :title="stepKind === 'ACTION' ? '加一步：执行动作' : '加一步：假设字段值'" width="520px">
      <el-form label-position="top">
        <template v-if="stepKind === 'ACTION'">
          <el-form-item label="动作">
            <el-select v-model="form.action" filterable style="width: 100%" @change="onActionChange">
              <el-option v-for="a in actions" :key="a.api_name" :value="a.api_name" :label="`${a.display_name}（${a.object_type_display}）`" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="actionDef" :label="'作用在哪个' + actionDef.object_type_display">
            <el-select v-model="form.target" filterable style="width: 100%">
              <el-option v-for="o in objectOptions" :key="o.value" :value="o.value" :label="o.label" />
            </el-select>
          </el-form-item>
          <el-form-item v-for="p in actionDef?.params || []" :key="p.name" :label="p.label || p.name">
            <el-select v-if="p.options" v-model="form.params[p.name]" clearable style="width: 100%">
              <el-option v-for="o in p.options" :key="o.value" :value="String(o.value)" :label="o.label" />
            </el-select>
            <el-input v-else v-model="form.params[p.name]" :placeholder="p.required ? '不填记为「情景推演」' : ''" />
          </el-form-item>
        </template>
        <template v-else>
          <el-form-item label="对象类型">
            <el-select v-model="form.object_type" filterable style="width: 100%" @change="onTypeChange">
              <el-option v-for="t in types" :key="t.apiName" :value="t.apiName" :label="t.displayName" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="form.object_type" label="对象">
            <el-select v-model="form.ontology_id" filterable style="width: 100%">
              <el-option v-for="o in objectOptions" :key="o.value" :value="o.value" :label="o.label" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="form.object_type" label="字段">
            <el-select v-model="form.prop" filterable style="width: 100%" @change="form.value = ''">
              <el-option v-for="p in props" :key="p.apiName" :value="p.apiName" :label="p.displayName + (p.mode === 'VIRTUAL' ? '（实时）' : '')" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="propDef" label="假设值">
            <el-select v-if="propCodes.length" v-model="form.value" style="width: 100%">
              <el-option v-for="[k, l] in propCodes" :key="k" :value="k" :label="l" />
            </el-select>
            <el-input v-else v-model="form.value" />
          </el-form-item>
          <div class="dim small">假设值只用于推演，提交时不会写入正式数据。要真正改数据，请用「执行动作」。</div>
        </template>
      </el-form>
      <template #footer>
        <el-button @click="stepDialog = false">取消</el-button>
        <el-button type="primary" @click="addStep">加入</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.sim-page {
  min-height: 300px;
}
.layout {
  display: grid;
  grid-template-columns: 240px 1fr;
  gap: var(--space-4);
  align-items: start;
}
.side,
.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
}
.side {
  padding: var(--space-3);
  position: sticky;
  top: var(--space-4);
}
.new-btn {
  width: 100%;
  margin-bottom: var(--space-3);
}
.sim-item {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  cursor: pointer;
}
.sim-item:hover {
  background: var(--bg-hover);
}
.sim-item.active {
  background: var(--bg-selected);
}
.sim-name {
  font-weight: var(--fw-medium);
  color: var(--c-text-strong);
}
.sim-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 2px;
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.side-note {
  margin-top: var(--space-4);
  padding: var(--space-3);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  background: var(--bg-sunken);
  border-radius: var(--radius-md);
  line-height: 1.6;
}
.main {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}
.panel {
  padding: var(--space-4) var(--space-5);
}
.head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.title {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.head-actions {
  margin-left: auto;
  display: flex;
  gap: var(--space-2);
}
.head-actions .el-button + .el-button {
  margin-left: 0;
}
.committed {
  margin-top: var(--space-2);
  font-size: var(--fs-sm);
  color: var(--c-success);
}
.ai-box {
  display: flex;
  gap: var(--space-2);
  margin-top: var(--space-4);
}
.ai-draft {
  margin-top: var(--space-2);
  padding: var(--space-3);
  border: 1px dashed var(--c-accent);
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
  line-height: 1.7;
}
.ai-step {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.ai-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
.ai-foot .dim {
  margin-right: auto;
}
.notes {
  margin: 4px 0 0;
  padding-left: 18px;
  color: var(--c-text-muted);
}
.block-title {
  margin: var(--space-4) 0 var(--space-2);
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.steps {
  margin: 0;
  padding-left: 20px;
  font-size: var(--fs-sm);
  line-height: 2;
}
.step {
  display: list-item;
}
.step > * {
  margin-right: 6px;
}
.kind {
  display: inline-block;
  padding: 0 6px;
  border-radius: 3px;
  font-size: 11px;
  line-height: 18px;
  font-weight: var(--fw-medium);
}
.k-act {
  background: var(--c-warning-soft);
  color: var(--c-warning);
}
.k-set {
  background: var(--bg-sunken);
  color: var(--c-text-muted);
}
.del {
  color: var(--c-danger);
}
.add-row {
  margin-top: var(--space-2);
}
.compare {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px var(--space-2);
  font-size: var(--fs-sm);
}
.cmp {
  padding: 0 8px;
  border-radius: 10px;
  background: var(--bg-sunken);
  line-height: 24px;
}
.x {
  margin-left: 4px;
  color: var(--c-text-faint);
  text-decoration: none;
}
.cmp-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}
.two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-4);
}
.two > div {
  min-width: 0;
}
.side-label {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  margin-bottom: var(--space-1);
}
.side-label.scen {
  color: var(--c-warning);
}
.created {
  margin-top: var(--space-2);
}
.link {
  color: var(--c-accent);
  text-decoration: none;
}
.small {
  font-size: var(--fs-xs);
}
.dim {
  color: var(--c-text-faint);
}
.err {
  color: var(--c-danger);
}
</style>
