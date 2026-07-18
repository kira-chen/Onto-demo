<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { MODE_TAG, pascalSuggest } from '../utils/format'
import PropertyDialog from '../components/PropertyDialog.vue'

// 取数方式 / 状态的通俗叫法（仅展示用）
const MODE_TEXT = { MATERIALIZED: '定时同步', VIRTUAL: '实时获取', DERIVED: '自动计算' }
const STATUS_TEXT = { ACTIVE: '已启用', DRAFT: '草稿' }

const route = useRoute()
const meta = useMetaStore()

const typesLoading = ref(false)
const selectedId = ref(null)
const activeTab = ref('props')
const detailLoading = ref(false)

const properties = ref([])
const links = ref([])
const publishProblems = ref([])
const publishing = ref(false)

const types = computed(() => meta.objectTypes)
const current = computed(() => types.value.find((t) => t.id === selectedId.value) || null)
const sourceMap = computed(() => meta.sourceMap)
const typeMap = computed(() => meta.typeMap)

// ---- 属性对话框 ----
const propDialogVisible = ref(false)
const editingProperty = ref(null)

// ---- 关系对话框 ----
const linkDialogVisible = ref(false)
const linkSaving = ref(false)
const linkForm = reactive({
  apiName: '',
  displayName: '',
  toObjectTypeId: null,
  cardinality: 'N:1',
  fromProp: '',
  via: 'direct',
  aliasSystem: '',
})

// ---- 主键策略 ----
const pkForm = reactive({ pkStrategy: 'MINT', pkSourceSystemId: null, pkSourceField: '', pkPrefix: '' })
const pkCollections = ref([])
const pkSaving = ref(false)

// ---- 新建向导 ----
const wizardVisible = ref(false)
const wizardSaving = ref(false)
const wizardApiTouched = ref(false)
const wizardCollections = ref([])
const wizard = reactive({
  displayName: '',
  apiName: '',
  pkStrategy: 'BORROW',
  pkSourceSystemId: null,
  pkSourceField: '',
  pkPrefix: '',
  description: '',
})
watch(
  () => wizard.displayName,
  (v) => {
    if (!wizardApiTouched.value) wizard.apiName = pascalSuggest(v)
  }
)
watch(
  () => wizard.pkSourceSystemId,
  async (id) => {
    wizardCollections.value = id ? await api.listCollections(id).catch(() => []) : []
  }
)

onMounted(async () => {
  typesLoading.value = true
  try {
    await meta.loadAll()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    typesLoading.value = false
  }
  const qid = Number(route.query.objectTypeId)
  if (qid && types.value.some((t) => t.id === qid)) {
    selectType(qid)
  } else if (types.value.length) {
    selectType(types.value[0].id)
  }
})

async function selectType(id) {
  selectedId.value = id
  publishProblems.value = []
  await loadDetail()
  // DQ 告警「去翻译这个代码」动线：带 propertyId 时自动打开对应属性编辑（代码翻译表入口）
  const pid = Number(route.query.propertyId)
  if (pid) {
    const p = properties.value.find((x) => x.id === pid)
    if (p) openPropDialog(p)
  }
}

async function loadDetail() {
  if (!selectedId.value) return
  detailLoading.value = true
  try {
    const [props, lks] = await Promise.all([
      api.listProperties(selectedId.value),
      api.listLinks(selectedId.value),
    ])
    properties.value = props || []
    links.value = lks || []
    syncPkForm()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    detailLoading.value = false
  }
}

function syncPkForm() {
  const t = current.value
  if (!t) return
  pkForm.pkStrategy = t.pkStrategy || 'MINT'
  pkForm.pkSourceSystemId = t.pkSourceSystemId ?? null
  pkForm.pkSourceField = t.pkSourceField || ''
  pkForm.pkPrefix = t.pkPrefix || ''
  loadPkCollections()
}

async function loadPkCollections() {
  pkCollections.value = pkForm.pkSourceSystemId
    ? await api.listCollections(pkForm.pkSourceSystemId).catch(() => [])
    : []
}

function sourceSummary(p) {
  const src = p.sourceSystemId ? sourceMap.value[p.sourceSystemId]?.name || `来源#${p.sourceSystemId}` : ''
  if (p.mode === 'MATERIALIZED') return src ? `${src} · ${p.sourceField || '-'}` : p.sourceField || '—'
  if (p.mode === 'VIRTUAL') return `${src}${src ? ' · ' : ''}${p.resolverConfig?.call || ''}`
  if (p.mode === 'DERIVED') return p.deriveFormula || '—'
  return '—'
}

function openPropDialog(p) {
  editingProperty.value = p || null
  propDialogVisible.value = true
}

async function removeProperty(p) {
  try {
    await ElMessageBox.confirm(`确定删除字段「${p.displayName}」吗？`, '删除字段', { type: 'warning' })
  } catch {
    return
  }
  try {
    await api.deleteProperty(p.id)
    ElMessage.success('已删除')
    await loadDetail()
  } catch (e) {
    /* 拦截器已提示 */
  }
}

async function publish() {
  publishing.value = true
  publishProblems.value = []
  try {
    const res = await api.publishObjectType(selectedId.value)
    if (res.ok) {
      ElMessage.success('已启用，这个业务对象正式生效了')
      await meta.loadObjectTypes()
    } else {
      publishProblems.value = res.problems || ['还没配好，暂时不能启用']
    }
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    publishing.value = false
  }
}

async function removeType() {
  try {
    await ElMessageBox.confirm(
      `确定删除业务对象「${current.value.displayName}」吗？它的字段和关联定义会一并删除。`,
      '删除业务对象',
      { type: 'warning', confirmButtonText: '确定删除' }
    )
  } catch {
    return
  }
  try {
    await api.deleteObjectType(selectedId.value)
    ElMessage.success('已删除')
    await meta.loadObjectTypes()
    selectedId.value = null
    if (types.value.length) selectType(types.value[0].id)
  } catch (e) {
    /* 拦截器已提示 */
  }
}

// ---- 关系 ----
function openLinkDialog() {
  Object.assign(linkForm, {
    apiName: '',
    displayName: '',
    toObjectTypeId: null,
    cardinality: 'N:1',
    fromProp: '',
    via: 'direct',
    aliasSystem: '',
  })
  linkDialogVisible.value = true
}

function joinSummary(l) {
  const jr = l.joinRule || {}
  const via = jr.via === 'alias' ? `先查叫法对照表（${jr.alias_system || '-'}）` : '直接用统一编号对上'
  return `${jr.from_prop || '-'} → ${via}`
}

async function saveLink() {
  if (!linkForm.apiName || !linkForm.displayName || !linkForm.toObjectTypeId || !linkForm.fromProp) {
    ElMessage.warning('请补全关联名称、目标对象与关联字段')
    return
  }
  linkSaving.value = true
  try {
    const joinRule = { from_prop: linkForm.fromProp, via: linkForm.via }
    if (linkForm.via === 'alias') joinRule.alias_system = linkForm.aliasSystem
    await api.createLink({
      apiName: linkForm.apiName,
      displayName: linkForm.displayName,
      fromObjectTypeId: selectedId.value,
      toObjectTypeId: linkForm.toObjectTypeId,
      cardinality: linkForm.cardinality,
      joinRule,
    })
    ElMessage.success('关联已创建')
    linkDialogVisible.value = false
    await loadDetail()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    linkSaving.value = false
  }
}

async function removeLink(l) {
  try {
    await ElMessageBox.confirm(`确定删除关联「${l.displayName}」吗？`, '删除关联', { type: 'warning' })
  } catch {
    return
  }
  try {
    await api.deleteLink(l.id)
    ElMessage.success('已删除')
    await loadDetail()
  } catch (e) {
    /* 拦截器已提示 */
  }
}

// ---- 主键策略 ----
const pkFieldOptions = computed(() => pkCollections.value)

async function savePk() {
  if (pkForm.pkStrategy === 'BORROW' && (!pkForm.pkSourceSystemId || !pkForm.pkSourceField)) {
    ElMessage.warning('沿用来源系统编号时，需要选择是哪个系统、用它的哪个字段')
    return
  }
  if (pkForm.pkStrategy === 'MINT' && !pkForm.pkPrefix) {
    ElMessage.warning('平台自动生成编号时，需要填一个前缀，如 c_')
    return
  }
  pkSaving.value = true
  try {
    await api.updateObjectType(selectedId.value, {
      pkStrategy: pkForm.pkStrategy,
      pkSourceSystemId: pkForm.pkStrategy === 'BORROW' ? pkForm.pkSourceSystemId : null,
      pkSourceField: pkForm.pkStrategy === 'BORROW' ? pkForm.pkSourceField : null,
      pkPrefix: pkForm.pkStrategy === 'MINT' ? pkForm.pkPrefix : null,
    })
    ElMessage.success('编号规则已保存')
    await meta.loadObjectTypes()
    syncPkForm()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    pkSaving.value = false
  }
}

// ---- 新建向导 ----
function openWizard() {
  Object.assign(wizard, {
    displayName: '',
    apiName: '',
    pkStrategy: 'BORROW',
    pkSourceSystemId: null,
    pkSourceField: '',
    pkPrefix: '',
    description: '',
  })
  wizardApiTouched.value = false
  wizardVisible.value = true
}

async function saveWizard() {
  if (!wizard.displayName || !wizard.apiName) {
    ElMessage.warning('请填写对象名称与英文标识')
    return
  }
  if (wizard.pkStrategy === 'BORROW' && (!wizard.pkSourceSystemId || !wizard.pkSourceField)) {
    ElMessage.warning('沿用来源系统编号时，需要选择是哪个系统、用它的哪个字段')
    return
  }
  if (wizard.pkStrategy === 'MINT' && !wizard.pkPrefix) {
    ElMessage.warning('平台自动生成编号时，需要填一个前缀，如 c_')
    return
  }
  wizardSaving.value = true
  try {
    const created = await api.createObjectType({
      apiName: wizard.apiName,
      displayName: wizard.displayName,
      pkStrategy: wizard.pkStrategy,
      pkSourceSystemId: wizard.pkStrategy === 'BORROW' ? wizard.pkSourceSystemId : null,
      pkSourceField: wizard.pkStrategy === 'BORROW' ? wizard.pkSourceField : null,
      pkPrefix: wizard.pkStrategy === 'MINT' ? wizard.pkPrefix : null,
      description: wizard.description || null,
    })
    ElMessage.success('已创建，先存为草稿，配好字段后再启用')
    wizardVisible.value = false
    await meta.loadObjectTypes()
    if (created?.id) selectType(created.id)
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    wizardSaving.value = false
  }
}
</script>

<template>
  <div class="modeling-page">
    <!-- 左侧对象类型列表 -->
    <div class="type-panel">
      <div class="panel-head">
        <span>业务对象</span>
        <el-button size="small" type="primary" @click="openWizard">新建</el-button>
      </div>
      <ul v-loading="typesLoading" class="type-list">
        <li
          v-for="t in types"
          :key="t.id"
          class="type-item"
          :class="{ active: t.id === selectedId }"
          @click="selectType(t.id)"
        >
          <div class="type-name">
            {{ t.displayName }}
            <span class="type-api">{{ t.apiName }}</span>
          </div>
          <el-tag size="small" :type="t.status === 'ACTIVE' ? 'success' : 'info'">{{ STATUS_TEXT[t.status] || t.status }}</el-tag>
        </li>
        <li v-if="!typesLoading && !types.length" class="type-empty">
          还没有业务对象，点「新建」创建一个，或右上角「加载示例模型」
        </li>
      </ul>
    </div>

    <!-- 右侧详情 -->
    <div class="type-detail" v-loading="detailLoading">
      <template v-if="current">
        <div class="detail-head">
          <div>
            <div class="detail-title">
              {{ current.displayName }}
              <span class="detail-api">{{ current.apiName }}</span>
              <el-tag size="small" :type="current.status === 'ACTIVE' ? 'success' : 'info'">{{ STATUS_TEXT[current.status] || current.status }}</el-tag>
            </div>
            <div v-if="current.description" class="detail-desc">{{ current.description }}</div>
          </div>
          <div class="detail-actions">
            <el-button type="primary" :loading="publishing" @click="publish">启用</el-button>
            <el-button type="danger" plain @click="removeType">删除</el-button>
          </div>
        </div>

        <div v-if="publishProblems.length" class="problems">
          <div class="problems-title">还差这些没配好，补完才能启用：</div>
          <el-alert
            v-for="(p, i) in publishProblems"
            :key="i"
            :title="p"
            type="error"
            :closable="false"
            show-icon
            class="problem-item"
          />
        </div>

        <el-tabs v-model="activeTab">
          <!-- 属性 -->
          <el-tab-pane label="字段" name="props">
            <div class="tab-toolbar">
              <el-button type="primary" plain size="small" @click="openPropDialog(null)">新增字段</el-button>
            </div>
            <el-table :data="properties" size="small" stripe>
              <el-table-column prop="displayName" label="字段名" min-width="110" />
              <el-table-column prop="apiName" label="英文标识" min-width="120">
                <template #default="{ row }">
                  <code>{{ row.apiName }}</code>
                </template>
              </el-table-column>
              <el-table-column prop="dataType" label="类型" width="90" />
              <el-table-column label="取数方式" width="100">
                <template #default="{ row }">
                  <el-tag size="small" :type="MODE_TAG[row.mode] || 'info'">{{ MODE_TEXT[row.mode] || row.mode }}</el-tag>
                </template>
              </el-table-column>
              <el-table-column label="来源" min-width="200" show-overflow-tooltip>
                <template #default="{ row }">{{ sourceSummary(row) }}</template>
              </el-table-column>
              <el-table-column label="必填" width="60">
                <template #default="{ row }">{{ row.isRequired ? '是' : '否' }}</template>
              </el-table-column>
              <el-table-column label="操作" width="130" fixed="right">
                <template #default="{ row }">
                  <el-button size="small" link type="primary" @click="openPropDialog(row)">编辑</el-button>
                  <el-button size="small" link type="danger" @click="removeProperty(row)">删除</el-button>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>

          <!-- 关系 -->
          <el-tab-pane label="关联" name="links">
            <div class="tab-toolbar">
              <el-button type="primary" plain size="small" @click="openLinkDialog">新建关联</el-button>
            </div>
            <el-table :data="links" size="small" stripe>
              <el-table-column prop="displayName" label="名称" min-width="100" />
              <el-table-column prop="apiName" label="英文标识" min-width="110">
                <template #default="{ row }">
                  <code>{{ row.apiName }}</code>
                </template>
              </el-table-column>
              <el-table-column label="从 → 到" min-width="180">
                <template #default="{ row }">
                  {{ typeMap[row.fromObjectTypeId]?.displayName || row.fromObjectTypeId }}
                  →
                  {{ typeMap[row.toObjectTypeId]?.displayName || row.toObjectTypeId }}
                </template>
              </el-table-column>
              <el-table-column prop="cardinality" label="对应关系" width="90" />
              <el-table-column label="怎么关联" min-width="180" show-overflow-tooltip>
                <template #default="{ row }">{{ joinSummary(row) }}</template>
              </el-table-column>
              <el-table-column label="操作" width="80" fixed="right">
                <template #default="{ row }">
                  <el-button size="small" link type="danger" @click="removeLink(row)">删除</el-button>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>

          <!-- 主键策略 -->
          <el-tab-pane label="编号规则" name="pk">
            <el-form :model="pkForm" label-width="130px" class="pk-form">
              <el-form-item label="规则">
                <el-radio-group v-model="pkForm.pkStrategy">
                  <el-radio-button value="BORROW">沿用来源系统的编号</el-radio-button>
                  <el-radio-button value="MINT">平台自动生成编号</el-radio-button>
                </el-radio-group>
              </el-form-item>
              <div class="pk-hint">
                {{
                  pkForm.pkStrategy === 'BORROW'
                    ? '这类对象在哪个系统里「出生」，就用它的编号当统一编号。'
                    : '填一个前缀，如 c_，平台生成 c_a8f3x 这样的编号。'
                }}
              </div>
              <template v-if="pkForm.pkStrategy === 'BORROW'">
                <el-form-item label="编号来自哪个系统">
                  <el-select
                    v-model="pkForm.pkSourceSystemId"
                    placeholder="这类对象在哪个系统里「出生」"
                    style="width: 320px"
                    @change="loadPkCollections"
                  >
                    <el-option
                      v-for="s in meta.sourceSystems"
                      :key="s.id"
                      :label="`${s.name}（${s.code}）`"
                      :value="s.id"
                    />
                  </el-select>
                </el-form-item>
                <el-form-item label="用它的哪个字段">
                  <el-select v-model="pkForm.pkSourceField" placeholder="选择字段" filterable style="width: 320px">
                    <el-option-group v-for="c in pkFieldOptions" :key="c.name" :label="c.name">
                      <el-option v-for="f in c.fields" :key="c.name + '.' + f" :label="f" :value="f" />
                    </el-option-group>
                  </el-select>
                </el-form-item>
              </template>
              <el-form-item v-else label="编号前缀">
                <el-input v-model="pkForm.pkPrefix" placeholder="如 c_（生成 c_a8f3x 这样的编号）" style="width: 320px" />
              </el-form-item>
              <el-form-item>
                <el-button type="primary" :loading="pkSaving" @click="savePk">保存编号规则</el-button>
              </el-form-item>
            </el-form>
          </el-tab-pane>
        </el-tabs>
      </template>
      <el-empty v-else description="从左边选一个业务对象，或新建一个" />
    </div>

    <!-- 属性对话框 -->
    <PropertyDialog
      v-model="propDialogVisible"
      :object-type-id="selectedId"
      :property="editingProperty"
      :source-systems="meta.sourceSystems"
      @saved="loadDetail"
    />

    <!-- 关系对话框 -->
    <el-dialog v-model="linkDialogVisible" title="新建关联" width="520px">
      <el-form :model="linkForm" label-width="130px">
        <el-form-item label="名称" required>
          <el-input v-model="linkForm.displayName" placeholder="如 所属客户" />
        </el-form-item>
        <el-form-item label="英文标识" required>
          <el-input v-model="linkForm.apiName" placeholder="系统内部用，如 customer" />
        </el-form-item>
        <el-form-item label="从">
          <el-input :model-value="current ? `${current.displayName}（${current.apiName}）` : ''" disabled />
        </el-form-item>
        <el-form-item label="到" required>
          <el-select v-model="linkForm.toObjectTypeId" placeholder="关联到哪个业务对象" style="width: 100%">
            <el-option
              v-for="t in types"
              :key="t.id"
              :label="`${t.displayName}（${t.apiName}）`"
              :value="t.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="对应关系">
          <el-radio-group v-model="linkForm.cardinality">
            <el-radio-button value="N:1">多对一（N:1）</el-radio-button>
            <el-radio-button value="1:N">一对多（1:N）</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="用哪个字段关联" required>
          <el-select v-model="linkForm.fromProp" placeholder="本对象哪个字段存着对方的编号" style="width: 100%">
            <el-option v-for="p in properties" :key="p.id" :label="`${p.displayName}（${p.apiName}）`" :value="p.apiName" />
          </el-select>
        </el-form-item>
        <el-form-item label="怎么对上">
          <el-radio-group v-model="linkForm.via">
            <el-radio value="direct">字段里存的就是统一编号，直接对上</el-radio>
            <el-radio value="alias">字段里存的是对方系统的编号，先查叫法对照表翻译</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="linkForm.via === 'alias'" label="编号来自哪里" required>
          <el-input v-model="linkForm.aliasSystem" placeholder="如 erp（订单上存的是 ERP 客户编码）" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="linkDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="linkSaving" @click="saveLink">创建</el-button>
      </template>
    </el-dialog>

    <!-- 新建对象类型向导 -->
    <el-dialog v-model="wizardVisible" title="新建业务对象" width="540px">
      <el-form :model="wizard" label-width="130px">
        <el-form-item label="对象叫什么" required>
          <el-input v-model="wizard.displayName" placeholder="如：客户" />
        </el-form-item>
        <el-form-item label="英文标识" required>
          <el-input
            v-model="wizard.apiName"
            placeholder="系统内部用，如 Customer"
            @input="wizardApiTouched = true"
          />
        </el-form-item>
        <el-form-item label="编号规则">
          <el-radio-group v-model="wizard.pkStrategy">
            <el-radio-button value="BORROW">沿用来源系统的编号</el-radio-button>
            <el-radio-button value="MINT">平台自动生成编号</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <template v-if="wizard.pkStrategy === 'BORROW'">
          <el-form-item label="编号来自哪个系统" required>
            <el-select v-model="wizard.pkSourceSystemId" placeholder="这类对象在哪个系统里「出生」" style="width: 100%">
              <el-option
                v-for="s in meta.sourceSystems"
                :key="s.id"
                :label="`${s.name}（${s.code}）`"
                :value="s.id"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="用它的哪个字段" required>
            <el-select v-model="wizard.pkSourceField" placeholder="选择字段" filterable style="width: 100%">
              <el-option-group v-for="c in wizardCollections" :key="c.name" :label="c.name">
                <el-option v-for="f in c.fields" :key="c.name + '.' + f" :label="f" :value="f" />
              </el-option-group>
            </el-select>
          </el-form-item>
        </template>
        <el-form-item v-else label="编号前缀" required>
          <el-input v-model="wizard.pkPrefix" placeholder="如 c_（生成 c_a8f3x 这样的编号）" />
        </el-form-item>
        <el-form-item label="这个对象是什么">
          <el-input v-model="wizard.description" type="textarea" :rows="2" placeholder="一句话说明，给人看，也给 AI 看" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="wizardVisible = false">取消</el-button>
        <el-button type="primary" :loading="wizardSaving" @click="saveWizard">创建（先存为草稿）</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.modeling-page {
  display: flex;
  gap: var(--space-4);
  align-items: flex-start;
}
.type-panel {
  width: 250px;
  flex-shrink: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
}
.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--border-soft);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.type-list {
  list-style: none;
  margin: 0;
  padding: var(--space-2);
  min-height: 120px;
}
.type-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 10px 10px;
  border-radius: var(--radius-md);
  cursor: pointer;
}
.type-item:hover {
  background: var(--bg-hover);
}
.type-item.active {
  background: var(--bg-selected);
}
.type-name {
  font-size: var(--fs-base);
  color: var(--c-text);
}
.type-api {
  display: block;
  color: var(--c-text-muted);
  font-size: 11px;
  font-family: var(--font-mono);
}
.type-empty {
  color: var(--c-text-muted);
  font-size: var(--fs-xs);
  padding: var(--space-3) 10px;
  line-height: var(--lh-base);
}
.type-detail {
  flex: 1;
  min-width: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-4) 18px;
  min-height: 400px;
}
.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: var(--space-2);
}
.detail-title {
  font-size: 17px;
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  display: flex;
  align-items: center;
  gap: 10px;
}
.detail-api {
  font-family: var(--font-mono);
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  font-weight: var(--fw-regular);
}
.detail-desc {
  color: var(--c-text-muted);
  font-size: var(--fs-xs);
  margin-top: 6px;
}
.problems {
  margin: 10px 0;
}
.problems-title {
  font-size: var(--fs-sm);
  font-weight: var(--fw-semibold);
  color: var(--c-danger);
  margin-bottom: 6px;
}
.problem-item {
  margin-bottom: 6px;
}
.tab-toolbar {
  margin-bottom: 10px;
}
.pk-form {
  max-width: 620px;
  margin-top: var(--space-2);
}
.pk-hint {
  margin: -4px 0 var(--space-3) 130px;
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  background: var(--bg-sunken);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
}
</style>
