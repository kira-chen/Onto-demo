<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { relativeTime } from '../utils/format'

const router = useRouter()
const meta = useMetaStore()

const DATA_TYPES = ['STRING', 'INT', 'DECIMAL', 'MONEY', 'DATE', 'BOOL', 'ENUM']
const MODE_TEXT = { MATERIALIZED: '定时同步', VIRTUAL: '实时获取', DERIVED: '自动计算', FUNCTION: '函数算出' }

// ---------- AI 接入状态 ----------
const aiStatus = ref(null)

// ---------- 草稿列表 ----------
const drafts = ref([])
const listLoading = ref(false)
const selectedId = ref(null)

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
  await loadDrafts()
  if (drafts.value.length) selectDraft(drafts.value[0].id)
})

async function loadDrafts() {
  listLoading.value = true
  try {
    drafts.value = await api.listModelDrafts()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    listLoading.value = false
  }
}

async function selectDraft(id) {
  if (selectedId.value === id && current.value) return
  selectedId.value = id
  draftLoading.value = true
  try {
    initFromEntity(await api.getModelDraft(id))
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

// ---------- 草稿增删 ----------
async function newDraft() {
  let name = ''
  try {
    const r = await ElMessageBox.prompt('给这套模型起个名字，比如「电商订单建模」', '新建建模草稿', {
      confirmButtonText: '建好',
      cancelButtonText: '取消',
      inputPlaceholder: '未命名建模',
    })
    name = (r.value || '').trim()
  } catch {
    return
  }
  try {
    const d = await api.createModelDraft({ name })
    await loadDrafts()
    selectDraft(d.id)
  } catch (e) {
    /* 拦截器已提示 */
  }
}

async function removeDraft(row) {
  try {
    await ElMessageBox.confirm(`删了就找不回来了，确定删除「${row.name}」吗？`, '删除草稿', {
      type: 'warning',
      confirmButtonText: '确定删除',
      cancelButtonText: '先不了',
    })
  } catch {
    return
  }
  try {
    await api.deleteModelDraft(row.id)
    ElMessage.success('已删除')
    if (selectedId.value === row.id) {
      selectedId.value = null
      current.value = null
      model.value = null
    }
    await loadDrafts()
    if (!current.value && drafts.value.length) selectDraft(drafts.value[0].id)
  } catch (e) {
    /* 拦截器已提示 */
  }
}

// ---------- 第①步：材料 ----------
function addSystem() {
  mat.value.systems.push({ code: '', name: '', collections: [] })
}
function removeSystem(i) {
  mat.value.systems.splice(i, 1)
}
function addCollection(sys) {
  sys.collections.push({ name: '', key_field: '', records: [], _text: '[]', _err: '', _count: 0 })
}
function removeCollection(sys, i) {
  sys.collections.splice(i, 1)
}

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
    loadDrafts()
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
    loadDrafts()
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
    loadDrafts()
    return true
  } catch (e) {
    return false
  } finally {
    savingModel.value = false
  }
}

async function publish() {
  if (!model.value) return
  if (!(await saveModel(true))) return
  publishing.value = true
  try {
    const r = await api.publishModelDraft(selectedId.value)
    loadDrafts()
    api.getModelDraft(selectedId.value).then((e) => (current.value = e)).catch(() => {})
    meta.loadAll().catch(() => {})
    const names = (r.object_types || []).join('、')
    const taskCount = Array.isArray(r.sync_tasks) ? r.sync_tasks.length : r.sync_tasks || 0
    ElMessageBox.confirm(
      `已建好并启用：${names}（含 ${taskCount} 个同步任务）。接下来到「数据接入」把数据抓进来，或先到「业务对象」看看生成的模型。`,
      '启用成功',
      { type: 'success', confirmButtonText: '去数据接入', cancelButtonText: '去业务对象', distinguishCancelAndClose: true }
    )
      .then(() => router.push('/sync'))
      .catch((action) => {
        if (action === 'cancel') router.push('/modeling')
      })
  } catch (e) {
    /* 拦截器已提示（message 会说明缺什么） */
  } finally {
    publishing.value = false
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
  <div class="page">
    <!-- 左栏：草稿列表 -->
    <div class="rail">
      <el-button type="primary" class="rail-new" @click="newDraft">+ 新建</el-button>
      <div v-loading="listLoading" class="rail-list">
        <el-empty v-if="!listLoading && !drafts.length" description="还没有建模草稿" :image-size="60" />
        <div
          v-for="d in drafts"
          :key="d.id"
          class="rail-item"
          :class="{ active: d.id === selectedId }"
          @click="selectDraft(d.id)"
        >
          <div class="rail-item-top">
            <span class="rail-name">{{ d.name }}</span>
            <el-button text size="small" class="rail-del" @click.stop="removeDraft(d)">删</el-button>
          </div>
          <div class="rail-item-sub">
            <el-tag size="small" :type="d.status === 'PUBLISHED' ? 'success' : 'info'" effect="plain">
              {{ d.status === 'PUBLISHED' ? '已启用' : '编辑中' }}
            </el-tag>
            <span>{{ d.object_types }} 个对象</span>
            <span>{{ relativeTime(d.updated_at) }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- 右栏：工作区 -->
    <div
      class="workspace"
      v-loading="draftLoading || generating"
      :element-loading-text="generating ? 'AI 正在分析数据、设计模型…' : ''"
    >
      <el-empty
        v-if="!current && !draftLoading"
        description="先在左边「+ 新建」一个建模草稿，把各系统的数据样例交给 AI"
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
              title="已接入 AI（Claude）"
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

            <div class="field-label">业务描述</div>
            <el-input
              v-model="mat.business_desc"
              type="textarea"
              :rows="3"
              placeholder="用几句话讲清楚这个业务怎么运转：有哪些东西（客户、订单…）、谁挂在谁下面、平时大家怎么问问题"
            />

            <div class="field-label sys-head">
              <span>业务系统和数据样例</span>
              <el-button size="small" @click="addSystem">+ 加一个系统</el-button>
            </div>
            <el-empty
              v-if="!mat.systems.length"
              description="还没加业务系统。每个系统贴几条真实样例数据，AI 才有的分析"
              :image-size="60"
            />
            <div v-for="(sys, si) in mat.systems" :key="si" class="sys-card">
              <div class="sys-row">
                <el-input v-model="sys.code" class="sys-code" placeholder="系统代号，英文小写，如 crm" />
                <el-input v-model="sys.name" class="sys-name" placeholder="系统名称，如 销售易CRM" />
                <el-button size="small" type="danger" plain @click="removeSystem(si)">删除系统</el-button>
              </div>
              <div v-for="(coll, ci) in sys.collections" :key="ci" class="coll-block">
                <div class="coll-row">
                  <el-input v-model="coll.name" class="coll-name" placeholder="表名(英文)，如 orders" />
                  <el-input v-model="coll.key_field" class="coll-key" placeholder="记录编号字段，如 order_id" />
                  <el-tag v-if="coll._err" size="small" type="danger">{{ coll._err }}</el-tag>
                  <el-tag v-else size="small" type="info" effect="plain">共 {{ coll._count }} 条记录</el-tag>
                  <el-button size="small" text type="danger" @click="removeCollection(sys, ci)">删除表</el-button>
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
              <el-button size="small" text type="primary" @click="addCollection(sys)">+ 加数据表</el-button>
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
                v-if="current.status === 'PUBLISHED'"
                type="info"
                :closable="false"
                show-icon
                title="这个模型已经启用过。再次启用会因对象重名失败；要重来，先到「业务对象」页删掉同名对象"
                class="status-tip"
              />

              <div class="model-head">
                <div class="model-head-left">
                  <el-tag v-if="genMeta && genMeta.provider === 'anthropic'" type="success" effect="plain">
                    Claude 生成{{ genLatency ? ' · ' + genLatency : '' }}
                  </el-tag>
                  <el-tag v-else-if="genMeta" type="warning" effect="plain">
                    规则引擎初稿（未经业务判断，务必人工核对）
                  </el-tag>
                  <el-tag v-if="modelDirty" type="warning">有未保存的修改</el-tag>
                </div>
                <div class="model-head-right">
                  <el-button @click="regenerate">重新生成</el-button>
                  <el-button :loading="savingModel" @click="saveModel()">保存修改</el-button>
                  <el-button type="primary" :loading="publishing" @click="publish">启用到业务对象</el-button>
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
</template>

<style scoped>
.page {
  display: flex;
  gap: var(--space-4);
  align-items: flex-start;
}

/* ---------- 左栏 ---------- */
.rail {
  width: 220px;
  flex-shrink: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-lg);
  padding: var(--space-3);
}
.rail-new {
  width: 100%;
  margin-bottom: var(--space-3);
}
.rail-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-height: 80px;
}
.rail-item {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out);
}
.rail-item:hover {
  background: var(--bg-hover);
}
.rail-item.active {
  background: var(--bg-active);
}
.rail-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-1);
}
.rail-name {
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  color: var(--c-text-strong);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rail-del {
  visibility: hidden;
  flex-shrink: 0;
}
.rail-item:hover .rail-del {
  visibility: visible;
}
.rail-item-sub {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-1);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}

/* ---------- 右栏 ---------- */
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
