<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import FunctionResult from '../components/FunctionResult.vue'
import FunctionInputForm from '../components/FunctionInputForm.vue'
import AiBuilderDialog from '../components/AiBuilderDialog.vue'
import { useMetaStore } from '../stores/meta'
import { relativeTime } from '../utils/format'

/**
 * 函数计算：函数层的手动执行 + 在线编辑入口。
 * - 执行：按声明的输入自动生成表单（对象选择 / 对象集 JSON / 数字 / 日期），结果用 FunctionResult 渲染；
 * - 编辑：改声明（名称、说明、绑定类型、输入项、输出说明）和实现源码，可试跑（不保存）、保存、恢复场景包版本、新建、删除。
 * 查询体验页的 AI 用的是同一批函数（工具名 fn_<apiName>），这里改了它那边立刻生效。
 */

const INPUT_TYPES = [
  { value: 'OBJECT_ID', label: '对象（选一个）' },
  { value: 'OBJECT_SET', label: '对象集（JSON）' },
  { value: 'STRING', label: '文本' },
  { value: 'INT', label: '整数' },
  { value: 'DECIMAL', label: '数字' },
  { value: 'DATE', label: '日期' },
  { value: 'BOOL', label: '是/否' },
]

/** 新建函数的最小模板：按所选对象类型生成，读一个对象并返回它的字段 */
function newSourceFor(typeApiName, inputName) {
  const t = typeApiName || 'ObjectType'
  const n = inputName || 'object_id'
  return `// 新函数 —— 实现源码。签名：async (ctx, input) => output
// ctx 提供只读的本体访问（见「ctx 能做什么」），input 是按声明校验过的入参。
// 返回约定：{ summary（必填，一句话结论）, result, rows, columns, components, evidence, recommendations, triggers, notes }

const obj = ctx.object('${t}', input.${n})
if (!obj) ctx.fail('对象不存在: ' + input.${n})
return {
  summary: ctx.display('${t}', obj) + ' 共有 ' + Object.keys(obj.props || {}).length + ' 个字段',
  result: { ontology_id: obj.ontologyId, props: obj.props },
}
`
}

const route = useRoute()
const meta = useMetaStore()

const functions = ref([])
const loading = ref(false)
const selected = ref(null)
const mode = ref('run')
const form = ref({})
const objectOptions = ref({})
const objectLoading = ref({})
const running = ref(false)
const result = ref(null)
const runs = ref([])

/** 编辑态草稿（与 selected 解耦，保存后才回写） */
const draft = ref(null)
const creating = ref(false)
const saving = ref(false)
const testing = ref(false)
const testResult = ref(null)
const syntax = ref(null)
const showCtxHelp = ref(false)

const grouped = computed(() => {
  const groups = new Map()
  for (const f of functions.value) {
    const key = f.object_type_display || '通用'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(f)
  }
  return [...groups.entries()].map(([title, items]) => ({ title, items }))
})

const dirty = computed(() => {
  if (!draft.value) return false
  if (creating.value) return true
  // 两边都过一遍 cloneDraft 再比：缺省值在表单里是文本（'10'），声明里是数字（10），直接比会误判为未保存
  return JSON.stringify(toDecl(draft.value)) !== JSON.stringify(toDecl(cloneDraft(selected.value)))
})

const sourceLines = computed(() => (draft.value?.source || '').split('\n').length)

onMounted(async () => {
  loading.value = true
  try {
    if (!meta.objectTypes.length) await meta.loadObjectTypes().catch(() => {})
    await reloadList()
    const wanted = route.query.fn
    const first = (wanted && functions.value.find((f) => f.api_name === wanted)) || functions.value[0]
    if (first) await select(first, route.query)
  } finally {
    loading.value = false
  }
})

watch(
  () => route.query,
  async (q) => {
    if (q.fn && selected.value && q.fn !== selected.value.api_name) {
      const f = functions.value.find((x) => x.api_name === q.fn)
      if (f) await select(f, q)
    }
  }
)

/* 用一句话新建（AI 试点）：启用后刷新清单，选中新建的第一个函数 */
const aiDialog = ref(false)
async function onAiCreated(list) {
  await reloadList()
  const fn = list.find((c) => c.kind === 'FUNCTION')
  const f = fn && functions.value.find((x) => x.api_name === fn.api_name)
  if (f) await select(f)
}

async function reloadList() {
  try {
    functions.value = await api.listFunctions()
  } catch (e) {
    functions.value = []
  }
}

async function select(f, preset = {}) {
  if (dirty.value && !(await confirmDiscard())) return
  creating.value = false
  selected.value = f
  draft.value = cloneDraft(f)
  result.value = null
  testResult.value = null
  syntax.value = null
  const init = {}
  for (const inp of f.inputs || []) {
    if (preset[inp.name] != null) init[inp.name] = String(preset[inp.name])
    else if (inp.type === 'OBJECT_SET') init[inp.name] = ''
    else init[inp.name] = inp.default ?? null
  }
  form.value = init
  await Promise.all([loadObjectOptions(f), loadRuns(f.api_name)])
}

async function confirmDiscard() {
  try {
    await ElMessageBox.confirm('当前函数有未保存的修改，离开会丢掉这些修改。', '未保存', { confirmButtonText: '丢弃修改', cancelButtonText: '留在这里', type: 'warning' })
    return true
  } catch {
    return false
  }
}

function cloneDraft(f) {
  return {
    api_name: f.api_name,
    display_name: f.display_name,
    description: f.description || '',
    kind: f.kind || 'RULE',
    object_type: f.object_type || '',
    status: f.status || 'ACTIVE',
    output: f.output?.description || '',
    inputs: (f.inputs || []).map((i) => ({
      name: i.name,
      label: i.label || '',
      type: i.type,
      object_type: i.object_type || '',
      required: !!i.required,
      default: i.default == null ? '' : String(i.default),
      description: i.description || '',
    })),
    source: f.source || '',
    impl: f.impl,
  }
}

/** 草稿 → 后端声明（snake_case） */
function toDecl(d) {
  if (!d) return null
  return {
    api_name: d.api_name,
    display_name: d.display_name,
    description: d.description || null,
    kind: d.kind,
    object_type: d.object_type || null,
    status: d.status,
    output: d.output ? { description: d.output } : null,
    inputs: (d.inputs || []).map((i) => ({
      name: i.name,
      label: i.label || null,
      type: i.type,
      object_type: i.type === 'OBJECT_ID' || i.type === 'OBJECT_SET' ? i.object_type || null : null,
      required: !!i.required,
      default: i.default === '' ? null : i.default,
      description: i.description || null,
    })),
    source: d.source,
    impl: d.impl,
  }
}

async function loadObjectOptions(f) {
  for (const inp of f.inputs || []) {
    if (inp.type !== 'OBJECT_ID') continue
    objectLoading.value[inp.name] = true
    try {
      const res = await api.listObjects(inp.object_type)
      const dp = inp.display_prop
      objectOptions.value[inp.name] = (res.rows || []).map((r) => {
        const name = dp && r.props?.[dp] != null ? r.props[dp] : Object.values(r.props || {}).find((v) => v != null)
        return { value: r.ontology_id, label: `${name ?? r.ontology_id}`, id: r.ontology_id }
      })
    } catch (e) {
      objectOptions.value[inp.name] = []
    } finally {
      objectLoading.value[inp.name] = false
    }
  }
}

async function loadRuns(apiName) {
  try {
    runs.value = await api.listFunctionRuns(apiName, 20)
  } catch (e) {
    runs.value = []
  }
}

function collectInput() {
  const input = {}
  for (const inp of selected.value?.inputs || []) {
    const v = form.value[inp.name]
    if (v === '' || v === null || v === undefined) continue
    input[inp.name] = v
  }
  return input
}

async function run() {
  if (!selected.value || running.value) return
  running.value = true
  result.value = null
  try {
    result.value = await api.executeFunction(selected.value.api_name, collectInput())
    ElMessage.success(`「${selected.value.display_name}」已算完`)
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    running.value = false
    await loadRuns(selected.value.api_name)
  }
}

function inputHint(inp) {
  const parts = []
  if (inp.required) parts.push('必填')
  if (inp.description) parts.push(inp.description)
  if (inp.default != null && inp.type !== 'OBJECT_SET') parts.push(`缺省 ${inp.default}`)
  return parts.join(' · ')
}

function runInputText(r) {
  return Object.entries(r.input || {})
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : v}`)
    .join('  ')
}

/* ---------------- 编辑 ---------------- */

async function startCreate() {
  if (dirty.value && !(await confirmDiscard())) return
  creating.value = true
  selected.value = null
  result.value = null
  testResult.value = null
  syntax.value = null
  runs.value = []
  mode.value = 'edit'
  const t = meta.objectTypes[0]
  const typeApi = t?.apiName || ''
  const inputName = typeApi ? typeApi.charAt(0).toLowerCase() + typeApi.slice(1) + '_id' : 'object_id'
  draft.value = {
    api_name: '',
    display_name: '',
    description: '',
    kind: 'RULE',
    object_type: typeApi,
    status: 'ACTIVE',
    output: '',
    inputs: typeApi ? [{ name: inputName, label: t.displayName, type: 'OBJECT_ID', object_type: typeApi, required: true, default: '', description: '' }] : [],
    source: newSourceFor(typeApi, inputName),
    impl: 'custom',
  }
}

function addInput() {
  draft.value.inputs.push({ name: '', label: '', type: 'STRING', object_type: '', required: false, default: '', description: '' })
}

function removeInput(i) {
  draft.value.inputs.splice(i, 1)
}

function onSourceKeydown(e) {
  // Tab 缩进两个空格，不跳出编辑框
  if (e.key === 'Tab') {
    e.preventDefault()
    const ta = e.target
    const start = ta.selectionStart
    const end = ta.selectionEnd
    const v = draft.value.source
    draft.value.source = v.slice(0, start) + '  ' + v.slice(end)
    requestAnimationFrame(() => ta.setSelectionRange(start + 2, start + 2))
  }
}

async function checkSyntax() {
  const apiName = selected.value?.api_name || draft.value.api_name || '_'
  try {
    const r = await api.checkFunctionSource(apiName, draft.value.source)
    syntax.value = r
    if (r.ok) ElMessage.success('语法没问题')
  } catch (e) {
    /* 拦截器已提示 */
  }
}

/** 试跑：用草稿源码 + 执行面板里当前填的参数，不保存 */
async function testRun() {
  if (creating.value) {
    ElMessage.warning('新函数先保存一次，再试跑')
    return
  }
  testing.value = true
  testResult.value = null
  try {
    testResult.value = await api.testFunction(selected.value.api_name, draft.value.source, collectInput())
    ElMessage.success('试跑完成（未保存）')
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    testing.value = false
    await loadRuns(selected.value.api_name)
  }
}

async function save() {
  saving.value = true
  try {
    const decl = toDecl(draft.value)
    let saved
    if (creating.value) {
      saved = await api.createFunction(decl)
      ElMessage.success(`函数「${saved.display_name}」已创建`)
    } else {
      saved = await api.updateFunction(selected.value.api_name, decl)
      ElMessage.success(`函数「${saved.display_name}」已保存，AI 与详情页立即生效`)
    }
    await reloadList()
    creating.value = false
    const f = functions.value.find((x) => x.api_name === saved.api_name) || saved
    selected.value = f
    draft.value = cloneDraft(f)
    testResult.value = null
    // 输入项可能改了：重建执行表单
    const init = {}
    for (const inp of f.inputs || []) init[inp.name] = inp.type === 'OBJECT_SET' ? '' : inp.default ?? null
    form.value = init
    await Promise.all([loadObjectOptions(f), loadRuns(f.api_name)])
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}

async function resetBuiltin() {
  try {
    await ElMessageBox.confirm('会把声明和源码都恢复成场景包里的原版，当前修改丢弃。', '恢复场景包版本', { confirmButtonText: '恢复', cancelButtonText: '取消', type: 'warning' })
  } catch {
    return
  }
  try {
    const f = await api.resetFunction(selected.value.api_name)
    await reloadList()
    selected.value = functions.value.find((x) => x.api_name === f.api_name) || f
    draft.value = cloneDraft(selected.value)
    testResult.value = null
    ElMessage.success('已恢复场景包版本')
  } catch (e) {
    /* 拦截器已提示 */
  }
}

async function removeFunction() {
  try {
    await ElMessageBox.confirm(`删除函数「${selected.value.display_name}」？执行留痕会保留，AI 将不再能调用它。${selected.value.builtin ? '内置函数删除后，重新装入场景包可找回。' : ''}`, '删除函数', { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' })
  } catch {
    return
  }
  try {
    await api.deleteFunction(selected.value.api_name)
    ElMessage.success('已删除')
    draft.value = null
    selected.value = null
    await reloadList()
    if (functions.value[0]) await select(functions.value[0])
  } catch (e) {
    /* 拦截器已提示 */
  }
}

function cancelEdit() {
  if (creating.value) {
    creating.value = false
    draft.value = null
    if (functions.value[0]) select(functions.value[0])
    mode.value = 'run'
  } else {
    draft.value = cloneDraft(selected.value)
    testResult.value = null
    syntax.value = null
  }
}
</script>

<template>
  <div v-loading="loading" class="fn-page">
    <div class="layout">
      <!-- 左：函数清单 -->
      <aside class="side">
        <el-button type="primary" size="small" class="new-btn" @click="aiDialog = true">用一句话新建</el-button>
        <el-button size="small" text class="new-btn manual-btn" @click="startCreate">手写代码新建（进阶）</el-button>
        <el-empty v-if="!functions.length && !creating" :image-size="60" description="还没有函数。装入一个带函数声明的场景包，或者直接新建一个。" />
        <div v-for="g in grouped" :key="g.title" class="group">
          <div class="group-title">{{ g.title }}</div>
          <div
            v-for="f in g.items"
            :key="f.api_name"
            class="fn-item"
            :class="{ active: selected?.api_name === f.api_name }"
            @click="select(f)"
          >
            <div class="fn-name">
              {{ f.display_name }}
              <el-tag v-if="f.modified" size="small" type="warning" effect="plain" class="mini-tag">已改</el-tag>
              <el-tag v-else-if="!f.builtin" size="small" type="info" effect="plain" class="mini-tag">自定义</el-tag>
              <el-tag v-if="f.status === 'DISABLED'" size="small" type="danger" effect="plain" class="mini-tag">停用</el-tag>
            </div>
            <div class="fn-api">ƒ {{ f.api_name }}</div>
          </div>
        </div>
        <div v-if="creating" class="fn-item active">
          <div class="fn-name">（新函数）</div>
          <div class="fn-api">ƒ {{ draft?.api_name || '…' }}</div>
        </div>
        <div class="side-note">
          这些函数也会自动暴露给「查询体验」里的 AI（工具名 fn_函数名）。在这里改了声明或源码，AI 和对象详情页立即用新版本。
        </div>
      </aside>

      <!-- 右：执行 / 编辑 -->
      <main v-if="draft" class="main">
        <div class="panel">
          <div class="panel-head">
            <div>
              <div class="panel-title">
                {{ creating ? '新建函数' : selected.display_name }}
                <el-tag v-if="!creating && selected.modified" size="small" type="warning" effect="plain">源码或声明已改，与内置版本不同</el-tag>
              </div>
              <div v-if="!creating" class="panel-sub">{{ selected.description }}</div>
            </div>
            <div class="panel-tags">
              <el-radio-group v-model="mode" size="small">
                <el-radio-button value="run" :disabled="creating">执行</el-radio-button>
                <el-radio-button value="edit">编辑</el-radio-button>
              </el-radio-group>
            </div>
          </div>

          <!-- 执行面板 -->
          <template v-if="mode === 'run' && selected">
            <div class="tag-row">
              <el-tag v-if="selected.object_type" size="small" type="warning" effect="plain">作用于 {{ selected.object_type_display }}</el-tag>
              <el-tag size="small" type="info" effect="plain">{{ selected.builtin ? '来自场景包 ' + selected.scenario_code : '自定义函数' }}</el-tag>
            </div>
            <FunctionInputForm :inputs="selected.inputs" :form="form" :object-options="objectOptions" :object-loading="objectLoading" />
            <div class="run-row">
              <el-button type="primary" :loading="running" :disabled="selected.status === 'DISABLED'" @click="run">{{ running ? '计算中…' : '执行' }}</el-button>
              <span v-if="selected.status === 'DISABLED'" class="out-desc">已停用，到「编辑」里启用后才能执行</span>
              <span v-else-if="selected.output?.description" class="out-desc">返回：{{ selected.output.description }}</span>
            </div>
            <details class="source-view">
              <summary>查看实现源码（{{ (selected.source || '').split('\n').length }} 行，只读；要改请切到「编辑」）</summary>
              <pre class="code-view">{{ selected.source || '（没有源码：请到「编辑」里填写，或恢复场景包版本）' }}</pre>
            </details>
          </template>

          <!-- 编辑面板 -->
          <template v-else>
            <el-form label-position="top" class="form edit-form">
              <div class="grid-2">
                <el-form-item label="api_name（标识，AI 工具名 fn_ 后面的部分；创建后不可改）">
                  <el-input v-model="draft.api_name" :disabled="!creating" placeholder="如 equipmentHealthScore" />
                </el-form-item>
                <el-form-item label="显示名">
                  <el-input v-model="draft.display_name" placeholder="给人看的名字" />
                </el-form-item>
              </div>
              <el-form-item label="说明（给人也给 AI 看：AI 按它决定什么时候调用这个函数）">
                <el-input v-model="draft.description" type="textarea" :rows="2" />
              </el-form-item>
              <div class="grid-3">
                <el-form-item label="绑定对象类型（可空 = 通用）">
                  <el-select v-model="draft.object_type" clearable placeholder="通用">
                    <el-option v-for="t in meta.objectTypes" :key="t.apiName" :value="t.apiName" :label="`${t.displayName}（${t.apiName}）`" />
                  </el-select>
                </el-form-item>
                <el-form-item label="状态">
                  <el-switch v-model="draft.status" active-value="ACTIVE" inactive-value="DISABLED" active-text="启用" inactive-text="停用" />
                </el-form-item>
              </div>
              <el-form-item label="输出说明（告诉 AI 返回里有什么）">
                <el-input v-model="draft.output" placeholder="如 result.score 健康分、components 分项与依据" />
              </el-form-item>

              <el-form-item>
                <template #label>
                  <span class="lbl">输入项</span>
                  <span class="lbl-hint">执行页表单与 AI 工具参数都按这里生成；源码里用 input.名字 取值</span>
                </template>
                <el-table :data="draft.inputs" size="small" class="inputs-table">
                  <el-table-column label="名字" width="150">
                    <template #default="{ row }"><el-input v-model="row.name" size="small" placeholder="equipment_id" /></template>
                  </el-table-column>
                  <el-table-column label="显示" width="120">
                    <template #default="{ row }"><el-input v-model="row.label" size="small" /></template>
                  </el-table-column>
                  <el-table-column label="类型" width="150">
                    <template #default="{ row }">
                      <el-select v-model="row.type" size="small">
                        <el-option v-for="t in INPUT_TYPES" :key="t.value" :value="t.value" :label="t.label" />
                      </el-select>
                    </template>
                  </el-table-column>
                  <el-table-column label="对象类型" width="140">
                    <template #default="{ row }">
                      <el-select v-if="row.type === 'OBJECT_ID' || row.type === 'OBJECT_SET'" v-model="row.object_type" size="small">
                        <el-option v-for="t in meta.objectTypes" :key="t.apiName" :value="t.apiName" :label="t.displayName" />
                      </el-select>
                      <span v-else class="na">—</span>
                    </template>
                  </el-table-column>
                  <el-table-column label="必填" width="60" align="center">
                    <template #default="{ row }"><el-checkbox v-model="row.required" /></template>
                  </el-table-column>
                  <el-table-column label="缺省值" width="100">
                    <template #default="{ row }"><el-input v-model="row.default" size="small" :disabled="row.type === 'OBJECT_ID' || row.type === 'OBJECT_SET'" /></template>
                  </el-table-column>
                  <el-table-column label="说明" min-width="160">
                    <template #default="{ row }"><el-input v-model="row.description" size="small" /></template>
                  </el-table-column>
                  <el-table-column width="60" align="center">
                    <template #default="{ $index }"><el-button link type="danger" size="small" @click="removeInput($index)">删</el-button></template>
                  </el-table-column>
                </el-table>
                <el-button link type="primary" size="small" class="add-input" @click="addInput">+ 加一个输入</el-button>
              </el-form-item>

              <el-form-item v-if="!creating">
                <template #label>
                  <span class="lbl">试跑参数</span>
                  <span class="lbl-hint">与执行页共用，试跑按这里填的值跑未保存的源码</span>
                </template>
                <div class="test-params">
                  <FunctionInputForm :inputs="selected.inputs" :form="form" :object-options="objectOptions" :object-loading="objectLoading" />
                </div>
              </el-form-item>

              <el-form-item>
                <template #label>
                  <span class="lbl">实现源码</span>
                  <span class="lbl-hint">async (ctx, input) =&gt; output 的函数体 · {{ sourceLines }} 行 · Tab 缩进</span>
                  <el-button link type="primary" size="small" class="help-btn" @click="showCtxHelp = !showCtxHelp">{{ showCtxHelp ? '收起' : 'ctx 能做什么' }}</el-button>
                </template>
                <div v-if="showCtxHelp" class="ctx-help">
                  <div><code>ctx.today</code> 今天（yyyy-MM-dd）· <code>ctx.role</code> 当前查看角色 · <code>ctx.fail(msg)</code> 按业务错误中断</div>
                  <div><code>ctx.objects(type)</code> 某类型全部对象 · <code>ctx.object(type, id)</code> 单个对象（<code>.ontologyId</code> / <code>.props.字段</code>）</div>
                  <div><code>ctx.related(type, obj, '关系')</code> 沿关系取关联对象，入边写 <code>'WorkOrder.equipment'</code> 限定对方类型</div>
                  <div><code>await ctx.virtual(type, obj, prop)</code> 实时属性 → <code>{ value, status }</code> · <code>ctx.label(type, prop, 原始码)</code> 码表翻译 · <code>ctx.display(type, obj)</code> 展示名</div>
                  <div><code>ctx.resolveSet(定义)</code> 求解对象集 → <code>[{ type, ontologyIds }]</code> · <code>await ctx.call('别的函数', input)</code> 调用其它函数拿 output</div>
                  <div><code>ctx.canSee(type, prop)</code> 当前角色能否看该字段 · <code>ctx.daysBetween(a, b)</code> / <code>ctx.addDays(d, n)</code> / <code>ctx.parseDate(s)</code></div>
                  <div class="muted">返回对象必须带 summary；rows 配 columns [{key,label}] 会渲染成表格；components 渲染成分项得分；evidence [{label,value}] / recommendations / triggers / notes 渲染成列表。</div>
                </div>
                <textarea v-model="draft.source" class="code" spellcheck="false" @keydown="onSourceKeydown"></textarea>
                <div v-if="syntax && !syntax.ok" class="syntax-err">{{ syntax.error }}</div>
              </el-form-item>
            </el-form>

            <div class="run-row edit-actions">
              <el-button type="primary" :loading="saving" :disabled="!dirty && !creating" @click="save">{{ creating ? '创建' : '保存' }}</el-button>
              <el-button :loading="testing" :disabled="creating" @click="testRun">试跑（不保存，用执行页当前参数）</el-button>
              <el-button @click="checkSyntax">检查语法</el-button>
              <el-button v-if="!creating && selected?.builtin" @click="resetBuiltin">恢复场景包版本</el-button>
              <el-button v-if="dirty" link @click="cancelEdit">放弃修改</el-button>
              <span class="spacer"></span>
              <el-button v-if="!creating" type="danger" plain @click="removeFunction">删除函数</el-button>
            </div>
          </template>
        </div>

        <div v-if="mode === 'edit' && testResult" class="panel test-panel">
          <div class="panel-title">试跑结果 <el-tag size="small" type="warning" effect="plain">用的是未保存的源码</el-tag></div>
          <FunctionResult :run="testResult" />
        </div>

        <div v-if="mode === 'run' && result" class="panel">
          <div class="panel-title">结果</div>
          <FunctionResult :run="result" />
        </div>

        <div v-if="!creating" class="panel">
          <div class="panel-title">最近执行（留痕）</div>
          <el-table v-if="runs.length" :data="runs" size="small" stripe row-key="id">
            <el-table-column type="expand" width="40">
              <template #default="{ row }">
                <div class="run-detail">
                  <FunctionResult v-if="row.output" :run="{ function: selected, input: row.input, output: row.output, meta: { latency_ms: row.latency_ms } }" compact />
                  <span v-else class="empty-text">{{ row.ok ? '函数内部调用，只留了结论' : row.error }}</span>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="时间" width="110">
              <template #default="{ row }">{{ relativeTime(row.created_at) }}</template>
            </el-table-column>
            <el-table-column label="结果" width="80">
              <template #default="{ row }">
                <el-tag size="small" :type="row.ok ? 'success' : 'danger'" effect="plain">{{ row.ok ? '成功' : '失败' }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="输入" min-width="200" show-overflow-tooltip>
              <template #default="{ row }"><code class="mono-inline">{{ runInputText(row) || '（无）' }}</code></template>
            </el-table-column>
            <el-table-column label="结论 / 错误" min-width="300" show-overflow-tooltip>
              <template #default="{ row }">{{ row.ok ? row.summary : row.error }}</template>
            </el-table-column>
            <el-table-column label="耗时" width="80">
              <template #default="{ row }">{{ row.latency_ms }} ms</template>
            </el-table-column>
            <el-table-column label="发起" width="90">
              <template #default="{ row }">{{ row.nested ? '函数内部' : row.performed_by }}</template>
            </el-table-column>
          </el-table>
          <div v-else class="empty-text">还没执行过</div>
        </div>
      </main>
    </div>
  </div>
  <AiBuilderDialog v-model="aiDialog" @done="onAiCreated" />
</template>

<style scoped>
.fn-page {
  min-height: 300px;
}
.layout {
  display: grid;
  grid-template-columns: 260px 1fr;
  gap: var(--space-4);
  align-items: start;
}
.side {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-3);
  position: sticky;
  top: var(--space-4);
}
.new-btn {
  width: 100%;
  margin-bottom: var(--space-3);
}
.manual-btn {
  margin: calc(-1 * var(--space-2)) 0 var(--space-3);
  font-size: var(--fs-xs);
}
.group + .group {
  margin-top: var(--space-3);
}
.group-title {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 0 var(--space-2) var(--space-1);
}
.fn-item {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  cursor: pointer;
}
.fn-item:hover {
  background: var(--bg-hover);
}
.fn-item.active {
  background: var(--bg-selected);
}
.fn-name {
  font-weight: var(--fw-medium);
  color: var(--c-text-strong);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.mini-tag {
  transform: scale(0.85);
  transform-origin: left center;
}
.fn-api {
  font-family: var(--font-mono);
  font-size: 11px;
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
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-5);
}
.test-panel {
  border-color: var(--c-warning);
}
.panel-head {
  display: flex;
  justify-content: space-between;
  gap: var(--space-4);
  align-items: flex-start;
  margin-bottom: var(--space-4);
}
.panel-title {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  margin-bottom: var(--space-2);
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.panel-sub {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  line-height: 1.6;
}
.panel-tags {
  flex-shrink: 0;
}
.tag-row {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}
.lbl {
  font-weight: var(--fw-medium);
}
.lbl-hint {
  margin-left: var(--space-2);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.help-btn {
  margin-left: var(--space-2);
}
.opt-id {
  float: right;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--c-text-faint);
}
.set-input {
  width: 100%;
  max-width: 640px;
}
.presets {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}
.preset {
  cursor: pointer;
}
.run-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.edit-actions .spacer {
  flex: 1;
}
.out-desc {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 var(--space-4);
}
.grid-3 {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 0 var(--space-4);
}
.inputs-table {
  width: 100%;
}
.add-input {
  margin-top: var(--space-2);
}
.na {
  color: var(--c-text-faint);
}
.code {
  width: 100%;
  min-height: 420px;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.55;
  tab-size: 2;
  padding: var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-sunken);
  color: var(--c-text);
  resize: vertical;
  white-space: pre;
  overflow: auto;
}
.code:focus {
  outline: none;
  border-color: var(--c-accent);
}
.ctx-help {
  width: 100%;
  margin-bottom: var(--space-2);
  padding: var(--space-3);
  background: var(--c-accent-soft);
  border-radius: var(--radius-md);
  font-size: var(--fs-xs);
  line-height: 1.8;
  color: var(--c-text);
}
.ctx-help code {
  font-family: var(--font-mono);
  background: var(--bg-surface);
  padding: 0 4px;
  border-radius: 3px;
}
.ctx-help .muted {
  color: var(--c-text-muted);
}
.syntax-err {
  margin-top: var(--space-2);
  color: var(--c-danger);
  font-size: var(--fs-sm);
  font-family: var(--font-mono);
}
.source-view {
  margin-top: var(--space-4);
}
.source-view summary {
  cursor: pointer;
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.code-view {
  margin-top: var(--space-2);
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.55;
  padding: var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  background: var(--bg-sunken);
  color: var(--c-text);
  max-height: 520px;
  overflow: auto;
  white-space: pre;
}
.mono-inline {
  font-family: var(--font-mono);
  font-size: 12px;
}
.empty-text {
  color: var(--c-text-faint);
  font-size: var(--fs-sm);
}
.test-params {
  width: 100%;
  padding: var(--space-3);
  background: var(--bg-sunken);
  border-radius: var(--radius-md);
}
.run-detail {
  padding: var(--space-3) var(--space-4);
}
</style>
