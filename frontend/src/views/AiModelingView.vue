<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { syncNowAfterImport } from '../local/scheduler'
import { useScenarioStore } from '../stores/scenario'

const router = useRouter()
const route = useRoute()
const meta = useMetaStore()
const scenarioStore = useScenarioStore()

// ---------- 所属场景包（AI 建模是场景包里的功能：材料取自这个包的源数据） ----------
const scenarioCode = computed(() => route.params.code || null)
const scenario = ref(null) // {name, imported, ...}
async function loadScenario() {
  if (!scenarioCode.value) return
  try {
    scenario.value = await api.getScenario(scenarioCode.value)
  } catch (e) {
    /* 拦截器已提示 */
  }
}
/** 场景包当前用的是不是这个草稿的模型 / 是否被 AI 模型替换过（可恢复出厂） */
const usesThisDraft = computed(() => current.value?.scenarioUsesThisDraft === true)
const modelReplaced = computed(() => current.value?.scenarioModelReplaced === true)
const scenarioName = computed(() => scenario.value?.name || current.value?.fromScenarioName || scenarioCode.value)

const DATA_TYPES = ['STRING', 'INT', 'DECIMAL', 'MONEY', 'DATE', 'BOOL', 'ENUM']
const MODE_TEXT = { MATERIALIZED: '定时同步', VIRTUAL: '实时获取', DERIVED: '自动计算', FUNCTION: '函数算出' }
const PROVIDER_TEXT = { iflytek: '讯飞', openai: 'OpenAI', anthropic: 'Claude' }

// ---------- AI 接入状态 ----------
const aiStatus = ref(null)

// ---------- 工作区：一个场景包只有一个（场景包与一套业务对象 1:1） ----------
const selectedId = ref(null)
const resetting = ref(false)

// ---------- 当前草稿工作区 ----------
const current = ref(null) // 后端实体（camelCase）
const draftLoading = ref(false)
const activeTab = ref('materials')

// 材料（本地可编辑副本；collection 上的 _text/_err/_count 是纯前端字段，保存时剥掉）
const mat = ref({ business_desc: '', systems: [] })

// 模型（本地可编辑副本 = draft 场景包结构，snake_case）
const model = ref(null)
const savedModelJson = ref('null')
const activeObjs = ref([]) // 展开的对象卡片
const modelDirty = computed(() => JSON.stringify(model.value) !== savedModelJson.value)

const savingMat = ref(false)
const generating = ref(false)
const savingModel = ref(false)
const publishing = ref(false)

// ENUM 代码翻译表编辑行缓存：按属性对象引用存放，不污染 draft JSON
const enumRowsCache = new WeakMap()

onMounted(async () => {
  api.aiModelingStatus().then((s) => (aiStatus.value = s)).catch(() => {})
  loadScenario()
  await openWorkspace()
})

/** 打开这个场景包的 AI 建模工作区：已有就用，没有就从场景包带入材料新建 */
async function openWorkspace() {
  draftLoading.value = true
  try {
    const d = await api.createModelDraft({ scenario: scenarioCode.value })
    selectedId.value = d.id
    initFromEntity(await api.getModelDraft(d.id))
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    draftLoading.value = false
  }
}

function initFromEntity(e) {
  current.value = e
  const m = e.materials || {}
  mat.value = {
    business_desc: m.business_desc || '',
    systems: (m.systems || []).map((s) => ({
      code: s.code || '',
      name: s.name || '',
      collections: (s.collections || []).map((c) => ({
        name: c.name || '',
        key_field: c.key_field || '',
        records: c.records || [],
        _text: JSON.stringify(c.records || [], null, 2),
        _err: '',
        _count: (c.records || []).length,
      })),
    })),
  }
  model.value = e.draft ? JSON.parse(JSON.stringify(e.draft)) : null
  savedModelJson.value = JSON.stringify(model.value)
  rawText.value = ''
  rawOpen.value = []
  expandAllObjects()
  activeTab.value = model.value ? 'model' : 'materials'
}

function expandAllObjects() {
  activeObjs.value = (model.value?.object_types || []).map((ot, i) => ot.api_name || 'ot-' + i)
}

// ---------- 第①步：材料 ----------
function parseRecords(coll) {
  const text = (coll._text || '').trim()
  if (!text) {
    coll.records = []
    coll._count = 0
    coll._err = ''
    return
  }
  try {
    const arr = JSON.parse(text)
    if (!Array.isArray(arr)) throw new Error('not array')
    coll.records = arr
    coll._count = arr.length
    coll._err = ''
  } catch {
    coll._err = '不是合法的 JSON 数组'
  }
}

function buildMaterials() {
  return {
    business_desc: mat.value.business_desc,
    systems: mat.value.systems.map((s) => ({
      code: s.code,
      name: s.name,
      collections: s.collections.map((c) => ({
        name: c.name,
        key_field: c.key_field,
        records: c.records,
      })),
    })),
  }
}

function materialsHasJsonError() {
  return mat.value.systems.some((s) => s.collections.some((c) => c._err))
}

async function saveMaterials(silent = false) {
  if (materialsHasJsonError()) {
    ElMessage.warning('有数据表的样例不是合法的 JSON 数组，先改好再保存')
    return false
  }
  savingMat.value = true
  try {
    current.value = await api.updateModelDraft(selectedId.value, { materials: buildMaterials() })
    if (!silent) ElMessage.success('材料已保存')
    return true
  } catch (e) {
    return false
  } finally {
    savingMat.value = false
  }
}

async function generate() {
  if (!(await saveMaterials(true))) return
  generating.value = true
  try {
    initFromEntity(await api.generateModelDraft(selectedId.value))
    activeTab.value = 'model'
    ElMessage.success('模型初稿已生成，改好后就能启用')
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    generating.value = false
  }
}

async function regenerate() {
  try {
    await ElMessageBox.confirm('重新生成会覆盖你当前在第②步做的所有修改，确定要重新生成吗？', '重新生成', {
      type: 'warning',
      confirmButtonText: '确定重新生成',
      cancelButtonText: '先不了',
    })
  } catch {
    return
  }
  await generate()
}

// ---------- 第②步：模型 ----------
const genMeta = computed(() => current.value?.generationMeta || null)
const assumptions = computed(() => current.value?.assumptions || [])
/** 服务商报错常是整段 JSON：取出其中的 message、去掉转义的换行制表，截短 */
function llmErrorText(raw) {
  const s = String(raw || '')
  const m = s.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/)
  const msg = (m ? m[1] : s).replace(/\\[ntr]/g, ' ').replace(/\s+/g, ' ').trim()
  const code = s.match(/"code"\s*:\s*"?(\w+)"?/)
  const head = s.match(/HTTP \d+/)
  return `${head ? head[0] + ' ' : ''}${code ? '错误码 ' + code[1] + '：' : ''}${msg.length > 90 ? msg.slice(0, 90) + '…' : msg}`
}
const genLatency = computed(() => {
  const ms = genMeta.value?.latency_ms
  return ms ? (ms / 1000).toFixed(1) + 's' : ''
})

function createEmptyModel() {
  model.value = {
    code: '',
    name: '',
    source_systems: mat.value.systems.map((s) => ({
      code: s.code,
      name: s.name,
      collections: s.collections.map((c) => ({ name: c.name, key_field: c.key_field })),
    })),
    object_types: [],
    sync_tasks: [],
  }
  expandAllObjects()
}

function pkSummary(ot) {
  if (ot.pk_strategy === 'MINT') {
    return '平台自编号' + (ot.pk_prefix ? '（前缀 ' + ot.pk_prefix + '）' : '')
  }
  return `沿用 ${ot.pk_source_system || '?'} 系统 ${ot.pk_source_field || '?'}`
}

const allObjectNames = computed(() => (model.value?.object_types || []).map((ot) => ot.api_name))

function removeObject(oi) {
  ElMessageBox.confirm(`确定删除对象「${model.value.object_types[oi].display_name}」吗？`, '删除业务对象', {
    type: 'warning',
    confirmButtonText: '确定删除',
    cancelButtonText: '先不了',
  })
    .then(() => model.value.object_types.splice(oi, 1))
    .catch(() => {})
}

function addProperty(ot) {
  const order = ot.properties.reduce((m, p) => Math.max(m, p.sort_order || 0), 0)
  ot.properties.push({
    api_name: '',
    display_name: '',
    data_type: 'STRING',
    mode: 'MATERIALIZED',
    source_system: ot.pk_source_system || '',
    source_field: '',
    is_required: false,
    sort_order: order + 1,
  })
}
function removeProperty(ot, pi) {
  ot.properties.splice(pi, 1)
}

// ENUM 代码翻译表
function ensureTransform(p) {
  if (!p.transform_config) p.transform_config = { code_map: {}, unknown_policy: 'ALERT' }
  if (!p.transform_config.code_map) p.transform_config.code_map = {}
  if (!p.transform_config.unknown_policy) p.transform_config.unknown_policy = 'ALERT'
  return p.transform_config
}
function getEnumRows(p) {
  ensureTransform(p)
  if (!enumRowsCache.has(p)) {
    const rows = Object.entries(p.transform_config.code_map).map(([code, value]) => ({ code, value }))
    enumRowsCache.set(p, ref(rows))
  }
  return enumRowsCache.get(p).value
}
function syncEnum(p) {
  const rows = getEnumRows(p)
  ensureTransform(p).code_map = Object.fromEntries(
    rows.filter((r) => r.code !== '').map((r) => [r.code, r.value])
  )
}
function addEnumRow(p) {
  getEnumRows(p).push({ code: '', value: '' })
}
function removeEnumRow(p, i) {
  getEnumRows(p).splice(i, 1)
  syncEnum(p)
}

// 关联
function linkRule(l) {
  if (!l.join_rule) l.join_rule = { from_prop: '', via: 'direct', alias_system: '' }
  return l.join_rule
}
function addLink(ot) {
  ot.links = ot.links || []
  ot.links.push({
    api_name: '',
    display_name: '',
    to: '',
    cardinality: 'N:1',
    join_rule: { from_prop: '', via: 'direct', alias_system: '' },
  })
}
function removeLink(ot, li) {
  ot.links.splice(li, 1)
}

// 新建对象
const objDialog = ref(false)
const objForm = ref({ display_name: '', api_name: '', pk_source_system: '', pk_source_field: '' })
const systemCodes = computed(() => {
  const codes = new Set()
  ;(model.value?.source_systems || []).forEach((s) => s.code && codes.add(s.code))
  mat.value.systems.forEach((s) => s.code && codes.add(s.code))
  return [...codes]
})
function openObjDialog() {
  objForm.value = { display_name: '', api_name: '', pk_source_system: '', pk_source_field: '' }
  objDialog.value = true
}
function submitObj() {
  const f = objForm.value
  if (!f.display_name || !f.api_name) {
    ElMessage.warning('中文名和英文标识都要填')
    return
  }
  model.value.object_types.push({
    api_name: f.api_name,
    display_name: f.display_name,
    pk_strategy: 'BORROW',
    pk_source_system: f.pk_source_system,
    pk_source_field: f.pk_source_field,
    display_prop: '',
    description: '',
    properties: [],
    links: [],
  })
  activeObjs.value.push(f.api_name)
  objDialog.value = false
}

// 保存 / 启用
async function saveModel(silent = false) {
  savingModel.value = true
  try {
    current.value = await api.updateModelDraft(selectedId.value, {
      materials: buildMaterials(),
      draft: model.value,
    })
    savedModelJson.value = JSON.stringify(model.value)
    if (!silent) ElMessage.success('修改已保存')
    return true
  } catch (e) {
    return false
  } finally {
    savingModel.value = false
  }
}

async function publish() {
  if (!model.value) return
  const n = scenarioName.value
  const imported = current.value?.fromScenarioImported === true
  try {
    await ElMessageBox.confirm(
      imported
        ? `会用这个模型替换「${n}」的业务对象：先清空它当前装入的业务对象，连同同步来的数据、待确认与已确认记录；` +
            `这个模型里没有的动作与函数也会一并去掉；然后按新模型重新装入并同步一次。源数据不变，原来的模型可以随时「恢复出厂模型」。`
        : `会用这个模型作为「${n}」的业务对象，按它装入并同步一次。源数据不变，原来的模型可以随时「恢复出厂模型」。`,
      '启用这个模型',
      { type: 'warning', confirmButtonText: '替换并启用', cancelButtonText: '再看看' }
    )
  } catch {
    return
  }
  if (!(await saveModel(true))) return
  publishing.value = true
  try {
    const r = await api.publishModelDraft(selectedId.value)
    const sync = syncNowAfterImport()
    current.value = await api.getModelDraft(selectedId.value)
    loadScenario()
    scenarioStore.loadList().catch(() => {})
    meta.loadAll().catch(() => {})
    meta.bump?.()
    const names = (r.object_types || []).join('、')
    ElMessageBox.confirm(
      `「${n}」已改用这个模型：${names}。` + (sync ? `已自动同步一次，写入 ${sync.stats.upserted} 条数据。` : '') + '接下来可以到「业务对象」看模型，或到「数据接入」看同步情况。',
      '启用成功',
      { type: 'success', confirmButtonText: '去业务对象', cancelButtonText: '去数据接入', distinguishCancelAndClose: true }
    )
      .then(() => router.push('/modeling'))
      .catch((action) => {
        if (action === 'cancel') router.push('/sync')
      })
  } catch (e) {
    /* 拦截器已提示（message 会说明缺什么） */
  } finally {
    publishing.value = false
  }
}

/** 恢复出厂模型：场景包回到人工写好的那套业务对象（已装入则重新装入并同步） */
async function resetModel() {
  const n = scenarioName.value
  try {
    await ElMessageBox.confirm(
      `「${n}」会回到场景包自带的模型。已装入时会先清空当前业务对象（连同同步来的数据、待确认与已确认记录），再按出厂模型重新装入并同步。这个 AI 草稿会保留，之后还可以再启用。`,
      '恢复出厂模型',
      { type: 'warning', confirmButtonText: '恢复', cancelButtonText: '先不了' }
    )
  } catch {
    return
  }
  resetting.value = true
  try {
    const r = await api.resetScenarioModel(scenarioCode.value)
    const sync = r.reimported ? syncNowAfterImport() : null
    current.value = await api.getModelDraft(selectedId.value)
    loadScenario()
    scenarioStore.loadList().catch(() => {})
    meta.loadAll().catch(() => {})
    meta.bump?.()
    ElMessage.success(`「${n}」已恢复出厂模型` + (sync ? `，已重新同步 ${sync.stats.upserted} 条数据` : ''))
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    resetting.value = false
  }
}

// 原始 JSON 编辑
const rawOpen = ref([])
const rawText = ref('')
function onRawToggle(names) {
  if ((Array.isArray(names) ? names : [names]).includes('raw')) {
    rawText.value = JSON.stringify(model.value, null, 2)
  }
}
function applyRaw() {
  const text = rawText.value.trim()
  if (!text) return
  try {
    const obj = JSON.parse(text)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('not object')
    model.value = obj
    expandAllObjects()
  } catch {
    ElMessage.error('不是合法的 JSON 对象，没有回写到模型')
  }
}
</script>

<template>
  <div>
  <div class="scope-bar">
    <router-link :to="`/scenarios/${scenarioCode}`" class="back">← 场景信息</router-link>
    <span class="scope-name">{{ scenario?.name || scenarioCode }}</span>
    <el-tag v-if="scenario?.imported" size="small">已装入</el-tag>
    <el-tag v-if="scenario?.model_override" size="small" type="warning">正在用 AI 模型</el-tag>
    <el-button v-if="modelReplaced" size="small" :loading="resetting" class="scope-reset" @click="resetModel">恢复出厂模型</el-button>
    <span class="scope-hint">一个场景包对应一套业务对象。这里用它的源数据让 AI 生成模型，可以和场景包自带的模型对比；启用即替换这个场景包的业务对象，随时可以恢复出厂模型。</span>
  </div>
  <div class="page">
    <!-- 工作区（一个场景包只有一个） -->
    <div
      class="workspace"
      v-loading="draftLoading || generating"
      :element-loading-text="generating ? 'AI 正在分析数据、设计模型…' : ''"
    >
      <el-empty
        v-if="!current && !draftLoading"
        description="没能打开这个场景包的 AI 建模工作区，请返回场景包列表重试"
      />

      <template v-if="current">
        <el-tabs v-model="activeTab">
          <!-- ============ Tab1 材料 ============ -->
          <el-tab-pane label="第①步：给材料" name="materials">
            <el-alert
              v-if="aiStatus && aiStatus.ai_ready"
              type="success"
              :closable="false"
              show-icon
              :title="`已接入 AI（${PROVIDER_TEXT[aiStatus.provider] || aiStatus.provider}）`"
              class="status-tip"
            />
            <el-alert
              v-else-if="aiStatus"
              type="warning"
              :closable="false"
              show-icon
              title="还没配置 AI，将用内置规则引擎生成初稿（只做机械推断）。配置方法：本地模式见 frontend/.env.local.example，后端模式见 backend/config/application-local.yml.example"
              class="status-tip"
            />

            <el-alert
              v-if="current.fromScenario"
              type="info"
              :closable="false"
              show-icon
              class="status-tip"
              :title="`材料已从场景包「${current.fromScenarioName || current.fromScenario}」带入：业务说明、来源系统和表结构，每张表取前 20 条作为给 AI 看的样例。启用时使用场景包里的全部数据。可以在下面补充或修改。`"
            />
            <div class="field-label">业务描述</div>
            <el-input
              v-model="mat.business_desc"
              type="textarea"
              :rows="3"
              placeholder="用几句话讲清楚这个业务怎么运转：有哪些东西（客户、订单…）、谁挂在谁下面、平时大家怎么问问题"
            />

            <div class="field-label sys-head">
              <span>业务系统和数据样例（系统与表来自场景包，这里只能改给 AI 看的样例）</span>
            </div>
            <div v-for="(sys, si) in mat.systems" :key="si" class="sys-card">
              <div class="sys-row">
                <el-input v-model="sys.code" class="sys-code" disabled />
                <el-input v-model="sys.name" class="sys-name" disabled />
              </div>
              <div v-for="(coll, ci) in sys.collections" :key="ci" class="coll-block">
                <div class="coll-row">
                  <el-input v-model="coll.name" class="coll-name" disabled />
                  <el-input v-model="coll.key_field" class="coll-key" disabled />
                  <el-tag v-if="coll._err" size="small" type="danger">{{ coll._err }}</el-tag>
                  <el-tag v-else size="small" type="info" effect="plain">样例 {{ coll._count }} 条</el-tag>
                </div>
                <el-input
                  v-model="coll._text"
                  type="textarea"
                  :rows="5"
                  class="mono-area"
                  placeholder='样例数据：粘贴 JSON 数组，如 [{"order_id":"SO-1","amount":100}]'
                  @blur="parseRecords(coll)"
                />
              </div>
            </div>

            <div class="mat-actions">
              <el-button :loading="savingMat" @click="saveMaterials()">保存材料</el-button>
              <el-button type="primary" :loading="generating" @click="generate">让 AI 生成模型</el-button>
            </div>
          </el-tab-pane>

          <!-- ============ Tab2 模型 ============ -->
          <el-tab-pane label="第②步：改模型、启用" name="model">
            <template v-if="!model">
              <el-empty description="先在第①步给材料并生成，或直接点下面按钮手工从零建">
                <el-button @click="createEmptyModel">手工建一个空模型</el-button>
              </el-empty>
            </template>

            <template v-else>
              <el-alert
                v-if="usesThisDraft"
                type="success"
                :closable="false"
                show-icon
                :title="`「${scenarioName}」现在用的就是这个模型。修改后可以再次启用；要回到场景包自带的模型，点上方「恢复出厂模型」。`"
                class="status-tip"
              />

              <el-alert
                v-if="genMeta && genMeta.llm_error"
                type="warning"
                :closable="false"
                show-icon
                class="status-tip"
                :title="`AI 调用失败，已用规则引擎兜底生成初稿。失败原因：${llmErrorText(genMeta.llm_error)}`"
              />
              <div class="model-head">
                <div class="model-head-left">
                  <el-tag v-if="genMeta && !genMeta.degraded" type="success" effect="plain">
                    {{ PROVIDER_TEXT[genMeta.provider] || genMeta.provider || 'AI' }} 生成{{ genLatency ? ' · ' + genLatency : '' }}
                  </el-tag>
                  <el-tag v-else-if="genMeta" type="warning" effect="plain">
                    规则引擎初稿（未经业务判断，务必人工核对）
                  </el-tag>
                  <el-tag v-if="modelDirty" type="warning">有未保存的修改</el-tag>
                </div>
                <div class="model-head-right">
                  <el-button @click="regenerate">重新生成</el-button>
                  <el-button :loading="savingModel" @click="saveModel()">保存修改</el-button>
                  <el-button type="primary" :loading="publishing" @click="publish">
                    {{ usesThisDraft ? '再次启用' : '启用：替换场景包的业务对象' }}
                  </el-button>
                </div>
              </div>

              <!-- 假设清单 -->
              <el-collapse v-if="assumptions.length" :model-value="['assumptions']" class="assume-collapse">
                <el-collapse-item name="assumptions" title="AI 的假设（请人工核对，有出入的直接在下面的模型里改）">
                  <ul class="assume-list">
                    <li v-for="(a, i) in assumptions" :key="i">{{ a }}</li>
                  </ul>
                </el-collapse-item>
              </el-collapse>

              <!-- 业务对象编辑区 -->
              <el-collapse v-model="activeObjs" class="obj-collapse">
                <el-collapse-item
                  v-for="(ot, oi) in model.object_types"
                  :key="ot.api_name || 'ot-' + oi"
                  :name="ot.api_name || 'ot-' + oi"
                >
                  <template #title>
                    <span class="obj-title" @click.stop>
                      <el-input v-model="ot.display_name" class="obj-name-input" size="small" placeholder="中文名" />
                      <span class="obj-api">{{ ot.api_name }}</span>
                      <span class="obj-pk">{{ pkSummary(ot) }}</span>
                    </span>
                    <el-button
                      text
                      type="danger"
                      size="small"
                      class="obj-del"
                      @click.stop="removeObject(oi)"
                    >删除对象</el-button>
                  </template>

                  <!-- 字段表格 -->
                  <el-table :data="ot.properties" size="small" class="prop-table">
                    <el-table-column label="中文名" min-width="120">
                      <template #default="{ row }">
                        <el-input v-model="row.display_name" size="small" placeholder="中文名" />
                      </template>
                    </el-table-column>
                    <el-table-column label="英文标识" min-width="130">
                      <template #default="{ row }">
                        <el-input v-model="row.api_name" size="small" class="mono-input" placeholder="snake_case" />
                      </template>
                    </el-table-column>
                    <el-table-column label="类型" width="110">
                      <template #default="{ row }">
                        <el-select v-model="row.data_type" size="small">
                          <el-option v-for="t in DATA_TYPES" :key="t" :label="t" :value="t" />
                        </el-select>
                      </template>
                    </el-table-column>
                    <el-table-column label="取数方式" width="120">
                      <template #default="{ row }">
                        <el-select v-model="row.mode" size="small">
                          <el-option v-for="(label, m) in MODE_TEXT" :key="m" :label="label" :value="m" />
                        </el-select>
                      </template>
                    </el-table-column>
                    <el-table-column label="来源（系统 · 字段）" min-width="190">
                      <template #default="{ row }">
                        <div v-if="row.mode === 'MATERIALIZED'" class="src-pair">
                          <el-input v-model="row.source_system" size="small" placeholder="系统" class="src-sys" />
                          <span class="src-dot">·</span>
                          <el-input v-model="row.source_field" size="small" placeholder="字段" class="src-field" />
                        </div>
                        <span v-else-if="row.mode === 'VIRTUAL'" class="src-text">
                          {{ row.source_system || '—' }}（实时取数细节在原始 JSON 里改）
                        </span>
                        <span v-else class="src-text">按下方公式算出来</span>
                      </template>
                    </el-table-column>
                    <el-table-column label="必填" width="60" align="center">
                      <template #default="{ row }">
                        <el-checkbox v-model="row.is_required" />
                      </template>
                    </el-table-column>
                    <el-table-column label="" width="60" align="center">
                      <template #default="{ $index }">
                        <el-button text type="danger" size="small" @click="removeProperty(ot, $index)">删</el-button>
                      </template>
                    </el-table-column>
                  </el-table>
                  <el-button text type="primary" size="small" class="add-btn" @click="addProperty(ot)">+ 加字段</el-button>

                  <!-- ENUM 代码翻译表 / DERIVED 计算公式 -->
                  <template v-for="(p, pi) in ot.properties" :key="'extra-' + pi">
                    <div v-if="p.data_type === 'ENUM'" class="prop-extra">
                      <div class="prop-extra-title">代码翻译表 — {{ p.display_name || p.api_name }}</div>
                      <div v-for="(r, ri) in getEnumRows(p)" :key="ri" class="enum-row">
                        <el-input v-model="r.code" size="small" class="enum-code" placeholder="原始代码，如 01"
                                  @input="syncEnum(p)" />
                        <span class="src-dot">→</span>
                        <el-input v-model="r.value" size="small" class="enum-value" placeholder="业务含义，如 已付款"
                                  @input="syncEnum(p)" />
                        <el-button text type="danger" size="small" @click="removeEnumRow(p, ri)">删</el-button>
                      </div>
                      <el-button text type="primary" size="small" @click="addEnumRow(p)">+ 加一对</el-button>
                      <div class="enum-policy">
                        <span class="enum-policy-label">碰到表里没有的代码：</span>
                        <el-radio-group v-model="p.transform_config.unknown_policy" size="small">
                          <el-radio value="ALERT">记数据问题</el-radio>
                          <el-radio value="PASS">原样显示</el-radio>
                        </el-radio-group>
                      </div>
                    </div>
                    <div v-if="p.mode === 'DERIVED'" class="prop-extra">
                      <div class="prop-extra-title">计算公式 — {{ p.display_name || p.api_name }}</div>
                      <el-input v-model="p.derive_formula" size="small" class="mono-input"
                                placeholder="用本对象的其他字段做四则运算，如 qty * unit_price" />
                    </div>
                  </template>

                  <!-- 关联 -->
                  <div class="sub-title">关联到别的对象</div>
                  <el-table :data="ot.links || []" size="small">
                    <el-table-column label="名称" min-width="110">
                      <template #default="{ row }">
                        <el-input v-model="row.display_name" size="small" placeholder="中文名" />
                      </template>
                    </el-table-column>
                    <el-table-column label="英文标识" min-width="120">
                      <template #default="{ row }">
                        <el-input v-model="row.api_name" size="small" class="mono-input" placeholder="snake_case" />
                      </template>
                    </el-table-column>
                    <el-table-column label="指向对象" min-width="130">
                      <template #default="{ row }">
                        <el-select v-model="row.to" size="small" placeholder="选对象">
                          <el-option v-for="n in allObjectNames" :key="n" :label="n" :value="n" />
                        </el-select>
                      </template>
                    </el-table-column>
                    <el-table-column label="用哪个字段连" min-width="140">
                      <template #default="{ row }">
                        <el-select :model-value="linkRule(row).from_prop" size="small" filterable allow-create
                                   placeholder="本对象字段"
                                   @update:model-value="(v) => (linkRule(row).from_prop = v)">
                          <el-option v-for="p in ot.properties" :key="p.api_name" :label="p.api_name" :value="p.api_name" />
                        </el-select>
                      </template>
                    </el-table-column>
                    <el-table-column label="方式" min-width="180">
                      <template #default="{ row }">
                        <div class="src-pair">
                          <el-select :model-value="linkRule(row).via" size="small" class="via-select"
                                     @update:model-value="(v) => (linkRule(row).via = v)">
                            <el-option label="直接用统一编号" value="direct" />
                            <el-option label="先查叫法对照表" value="alias" />
                          </el-select>
                          <el-input v-if="linkRule(row).via === 'alias'" :model-value="linkRule(row).alias_system"
                                    size="small" class="alias-input" placeholder="对方系统"
                                    @update:model-value="(v) => (linkRule(row).alias_system = v)" />
                        </div>
                      </template>
                    </el-table-column>
                    <el-table-column label="" width="60" align="center">
                      <template #default="{ $index }">
                        <el-button text type="danger" size="small" @click="removeLink(ot, $index)">删</el-button>
                      </template>
                    </el-table-column>
                  </el-table>
                  <el-button text type="primary" size="small" class="add-btn" @click="addLink(ot)">+ 加关联</el-button>

                  <!-- 展示字段 -->
                  <div class="display-prop">
                    <span class="enum-policy-label">列表里代表这个对象的展示字段：</span>
                    <el-select v-model="ot.display_prop" size="small" class="display-prop-select" placeholder="选一个字段">
                      <el-option v-for="p in ot.properties" :key="p.api_name"
                                 :label="(p.display_name || p.api_name) + '（' + p.api_name + '）'" :value="p.api_name" />
                    </el-select>
                  </div>
                </el-collapse-item>
              </el-collapse>

              <el-button class="add-obj-btn" @click="openObjDialog">+ 新建业务对象</el-button>

              <!-- 原始 JSON -->
              <el-collapse v-model="rawOpen" class="raw-collapse" @change="onRawToggle">
                <el-collapse-item name="raw" title="查看/编辑原始 JSON（高级）">
                  <el-input v-model="rawText" type="textarea" :rows="16" class="mono-area" @blur="applyRaw" />
                  <div class="raw-hint">直接改整个模型 JSON；点到别处（失焦）时校验并回写到上面的结构化编辑区</div>
                </el-collapse-item>
              </el-collapse>
            </template>
          </el-tab-pane>
        </el-tabs>
      </template>
    </div>

    <!-- 新建对象对话框 -->
    <el-dialog v-model="objDialog" title="新建业务对象" width="440px">
      <el-form label-width="150px">
        <el-form-item label="中文名">
          <el-input v-model="objForm.display_name" placeholder="如 客户" />
        </el-form-item>
        <el-form-item label="英文标识">
          <el-input v-model="objForm.api_name" class="mono-input" placeholder="PascalCase，如 Customer" />
        </el-form-item>
        <el-form-item label="编号来自哪个系统">
          <el-select v-model="objForm.pk_source_system" filterable allow-create placeholder="选或填系统代号">
            <el-option v-for="c in systemCodes" :key="c" :label="c" :value="c" />
          </el-select>
        </el-form-item>
        <el-form-item label="编号来自哪个字段">
          <el-input v-model="objForm.pk_source_field" class="mono-input" placeholder="如 customer_id" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="objDialog = false">取消</el-button>
        <el-button type="primary" @click="submitObj">建好</el-button>
      </template>
    </el-dialog>
  </div>
</div>
</template>

<style scoped>
.page {
  display: flex;
  gap: var(--space-4);
  align-items: flex-start;
}

/* ---------- 所属场景包 ---------- */
.scope-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}
.back {
  color: var(--c-accent);
  text-decoration: none;
  font-size: var(--fs-sm);
}
.back:hover {
  text-decoration: underline;
}
.scope-name {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.scope-reset {
  margin-left: var(--space-2);
}
.scope-hint {
  width: 100%;
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}

/* ---------- 工作区（无左栏） ---------- */
.workspace {
  flex: 1;
  min-width: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-5) var(--space-5);
  min-height: 320px;
}
.status-tip {
  margin-bottom: var(--space-4);
}
.field-label {
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  margin: var(--space-4) 0 var(--space-2);
}
.sys-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: var(--space-5);
}
.sys-card {
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  padding: var(--space-3);
  margin-bottom: var(--space-3);
  background: var(--bg-surface);
}
.sys-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}
.sys-code {
  width: 180px;
}
.sys-name {
  width: 220px;
}
.coll-block {
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3) var(--space-3);
  margin-bottom: var(--space-2);
  background: var(--bg-sunken);
}
.coll-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
  flex-wrap: wrap;
}
.coll-name {
  width: 180px;
}
.coll-key {
  width: 180px;
}
.mono-area :deep(textarea) {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
}
.mono-input :deep(input) {
  font-family: var(--font-mono);
}
.mat-actions {
  margin-top: var(--space-4);
  display: flex;
  gap: var(--space-2);
}

/* ---------- Tab2 ---------- */
.model-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-3);
  flex-wrap: wrap;
}
.model-head-left {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.model-head-right {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.assume-collapse {
  margin-bottom: var(--space-3);
  border-radius: var(--radius-md);
  background: var(--c-warning-soft);
  padding: 0 var(--space-3);
  border: none;
}
.assume-list {
  margin: 0;
  padding-left: var(--space-5);
  color: var(--c-text);
  font-size: var(--fs-sm);
  line-height: var(--lh-base);
}
.obj-collapse {
  margin-bottom: var(--space-3);
}
.obj-title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  flex: 1;
}
.obj-name-input {
  width: 140px;
}
.obj-api {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.obj-pk {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  background: var(--bg-sunken);
  border-radius: var(--radius-sm);
  padding: 2px var(--space-2);
}
.obj-del {
  flex-shrink: 0;
  margin-right: var(--space-2);
}
.prop-table {
  margin-top: var(--space-1);
}
.add-btn {
  margin: var(--space-1) 0 var(--space-2);
}
.src-pair {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}
.src-dot {
  color: var(--c-text-faint);
}
.src-sys {
  width: 70px;
}
.src-field {
  flex: 1;
  min-width: 70px;
}
.src-text {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.prop-extra {
  border-left: 2px solid var(--border-base);
  margin: var(--space-2) 0 var(--space-3);
  padding: var(--space-2) var(--space-3);
  background: var(--bg-sunken);
  border-radius: var(--radius-sm);
}
.prop-extra-title {
  font-size: var(--fs-xs);
  font-weight: var(--fw-semibold);
  color: var(--c-text-muted);
  margin-bottom: var(--space-2);
}
.enum-row {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-bottom: var(--space-1);
}
.enum-code {
  width: 140px;
}
.enum-value {
  width: 200px;
}
.enum-policy {
  margin-top: var(--space-2);
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.enum-policy-label {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.sub-title {
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  margin: var(--space-3) 0 var(--space-1);
}
.via-select {
  width: 140px;
}
.alias-input {
  width: 90px;
}
.display-prop {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
.display-prop-select {
  width: 240px;
}
.add-obj-btn {
  margin-bottom: var(--space-4);
}
.raw-collapse {
  margin-top: var(--space-2);
}
.raw-hint {
  margin-top: var(--space-2);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
</style>
