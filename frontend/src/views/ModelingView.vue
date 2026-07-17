<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { MODE_LABEL, MODE_TAG, pascalSuggest } from '../utils/format'
import PropertyDialog from '../components/PropertyDialog.vue'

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
  // DQ 告警「去补码表」动线：带 propertyId 时自动打开对应属性编辑（码表编辑器入口）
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
  const src = p.sourceSystemId ? sourceMap.value[p.sourceSystemId]?.name || `源#${p.sourceSystemId}` : ''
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
    await ElMessageBox.confirm(`确认删除属性「${p.displayName}」？`, '删除属性', { type: 'warning' })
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
      ElMessage.success('发布成功，状态已置为 ACTIVE')
      await meta.loadObjectTypes()
    } else {
      publishProblems.value = res.problems || ['发布未通过']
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
      `确认删除对象类型「${current.value.displayName}」？其属性与关系定义将一并删除。`,
      '删除对象类型',
      { type: 'warning', confirmButtonText: '确认删除' }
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
  const via = jr.via === 'alias' ? `经别名表（${jr.alias_system || '-'}）` : '直连'
  return `${jr.from_prop || '-'} → ${via}`
}

async function saveLink() {
  if (!linkForm.apiName || !linkForm.displayName || !linkForm.toObjectTypeId || !linkForm.fromProp) {
    ElMessage.warning('请补全关系名称、目标类型与连接属性')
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
    ElMessage.success('关系已创建')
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
    await ElMessageBox.confirm(`确认删除关系「${l.displayName}」？`, '删除关系', { type: 'warning' })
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
    ElMessage.warning('借用策略需要选择权威源与源字段')
    return
  }
  if (pkForm.pkStrategy === 'MINT' && !pkForm.pkPrefix) {
    ElMessage.warning('自铸策略需要填写前缀，如 c_')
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
    ElMessage.success('主键策略已保存')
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
    ElMessage.warning('请填写显示名与 apiName')
    return
  }
  if (wizard.pkStrategy === 'BORROW' && (!wizard.pkSourceSystemId || !wizard.pkSourceField)) {
    ElMessage.warning('借用策略需要选择权威源与源字段')
    return
  }
  if (wizard.pkStrategy === 'MINT' && !wizard.pkPrefix) {
    ElMessage.warning('自铸策略需要填写前缀，如 c_')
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
    ElMessage.success('对象类型已创建（DRAFT）')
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
        <span>对象类型</span>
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
          <el-tag size="small" :type="t.status === 'ACTIVE' ? 'success' : 'info'">{{ t.status }}</el-tag>
        </li>
        <li v-if="!typesLoading && !types.length" class="type-empty">
          暂无对象类型，可点「新建」，或右上角「加载示例模型」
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
              <el-tag size="small" :type="current.status === 'ACTIVE' ? 'success' : 'info'">{{ current.status }}</el-tag>
            </div>
            <div v-if="current.description" class="detail-desc">{{ current.description }}</div>
          </div>
          <div class="detail-actions">
            <el-button type="primary" :loading="publishing" @click="publish">发布</el-button>
            <el-button type="danger" plain @click="removeType">删除</el-button>
          </div>
        </div>

        <div v-if="publishProblems.length" class="problems">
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
          <el-tab-pane label="属性" name="props">
            <div class="tab-toolbar">
              <el-button type="primary" plain size="small" @click="openPropDialog(null)">新增属性</el-button>
            </div>
            <el-table :data="properties" size="small" stripe>
              <el-table-column prop="displayName" label="显示名" min-width="110" />
              <el-table-column prop="apiName" label="apiName" min-width="120">
                <template #default="{ row }">
                  <code>{{ row.apiName }}</code>
                </template>
              </el-table-column>
              <el-table-column prop="dataType" label="类型" width="90" />
              <el-table-column label="模式" width="90">
                <template #default="{ row }">
                  <el-tag size="small" :type="MODE_TAG[row.mode] || 'info'">{{ MODE_LABEL[row.mode] || row.mode }}</el-tag>
                </template>
              </el-table-column>
              <el-table-column label="来源 / 公式" min-width="200" show-overflow-tooltip>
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
          <el-tab-pane label="关系" name="links">
            <div class="tab-toolbar">
              <el-button type="primary" plain size="small" @click="openLinkDialog">新建关系</el-button>
            </div>
            <el-table :data="links" size="small" stripe>
              <el-table-column prop="displayName" label="显示名" min-width="100" />
              <el-table-column prop="apiName" label="apiName" min-width="110">
                <template #default="{ row }">
                  <code>{{ row.apiName }}</code>
                </template>
              </el-table-column>
              <el-table-column label="From → To" min-width="180">
                <template #default="{ row }">
                  {{ typeMap[row.fromObjectTypeId]?.displayName || row.fromObjectTypeId }}
                  →
                  {{ typeMap[row.toObjectTypeId]?.displayName || row.toObjectTypeId }}
                </template>
              </el-table-column>
              <el-table-column prop="cardinality" label="基数" width="70" />
              <el-table-column label="连接规则" min-width="180" show-overflow-tooltip>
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
          <el-tab-pane label="主键策略" name="pk">
            <el-form :model="pkForm" label-width="110px" class="pk-form">
              <el-form-item label="策略">
                <el-radio-group v-model="pkForm.pkStrategy">
                  <el-radio-button value="BORROW">BORROW — 借用权威源 ID</el-radio-button>
                  <el-radio-button value="MINT">MINT — 平台自铸短 ID</el-radio-button>
                </el-radio-group>
              </el-form-item>
              <template v-if="pkForm.pkStrategy === 'BORROW'">
                <el-form-item label="权威源">
                  <el-select
                    v-model="pkForm.pkSourceSystemId"
                    placeholder="谁是该对象的出生地"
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
                <el-form-item label="借用源字段">
                  <el-select v-model="pkForm.pkSourceField" placeholder="选择源字段" filterable style="width: 320px">
                    <el-option-group v-for="c in pkFieldOptions" :key="c.name" :label="c.name">
                      <el-option v-for="f in c.fields" :key="c.name + '.' + f" :label="f" :value="f" />
                    </el-option-group>
                  </el-select>
                </el-form-item>
              </template>
              <el-form-item v-else label="自铸前缀">
                <el-input v-model="pkForm.pkPrefix" placeholder="如 c_（生成 c_a8f3x 形式短 ID）" style="width: 320px" />
              </el-form-item>
              <el-form-item>
                <el-button type="primary" :loading="pkSaving" @click="savePk">保存主键策略</el-button>
              </el-form-item>
            </el-form>
          </el-tab-pane>
        </el-tabs>
      </template>
      <el-empty v-else description="请选择左侧对象类型，或新建一个" />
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
    <el-dialog v-model="linkDialogVisible" title="新建关系" width="520px">
      <el-form :model="linkForm" label-width="110px">
        <el-form-item label="显示名" required>
          <el-input v-model="linkForm.displayName" placeholder="如 所属客户" />
        </el-form-item>
        <el-form-item label="apiName" required>
          <el-input v-model="linkForm.apiName" placeholder="如 customer" />
        </el-form-item>
        <el-form-item label="From">
          <el-input :model-value="current ? `${current.displayName}（${current.apiName}）` : ''" disabled />
        </el-form-item>
        <el-form-item label="To" required>
          <el-select v-model="linkForm.toObjectTypeId" placeholder="目标对象类型" style="width: 100%">
            <el-option
              v-for="t in types"
              :key="t.id"
              :label="`${t.displayName}（${t.apiName}）`"
              :value="t.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="基数">
          <el-radio-group v-model="linkForm.cardinality">
            <el-radio-button value="N:1">N:1</el-radio-button>
            <el-radio-button value="1:N">1:N</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="连接属性" required>
          <el-select v-model="linkForm.fromProp" placeholder="本类型上哪个属性存对方标识" style="width: 100%">
            <el-option v-for="p in properties" :key="p.id" :label="`${p.displayName}（${p.apiName}）`" :value="p.apiName" />
          </el-select>
        </el-form-item>
        <el-form-item label="连接方式">
          <el-radio-group v-model="linkForm.via">
            <el-radio value="direct">direct — 直连本体主键</el-radio>
            <el-radio value="alias">alias — 先过别名表翻译</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="linkForm.via === 'alias'" label="别名命名空间" required>
          <el-input v-model="linkForm.aliasSystem" placeholder="如 erp（订单上的 ERP 客户编码）" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="linkDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="linkSaving" @click="saveLink">创建</el-button>
      </template>
    </el-dialog>

    <!-- 新建对象类型向导 -->
    <el-dialog v-model="wizardVisible" title="新建对象类型" width="540px">
      <el-form :model="wizard" label-width="110px">
        <el-form-item label="显示名" required>
          <el-input v-model="wizard.displayName" placeholder="如 客户 / SalesOrder" />
        </el-form-item>
        <el-form-item label="apiName" required>
          <el-input
            v-model="wizard.apiName"
            placeholder="PascalCase，如 Customer"
            @input="wizardApiTouched = true"
          />
        </el-form-item>
        <el-form-item label="主键策略">
          <el-radio-group v-model="wizard.pkStrategy">
            <el-radio-button value="BORROW">借用权威源 ID</el-radio-button>
            <el-radio-button value="MINT">平台自铸</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <template v-if="wizard.pkStrategy === 'BORROW'">
          <el-form-item label="权威源" required>
            <el-select v-model="wizard.pkSourceSystemId" placeholder="选择权威源" style="width: 100%">
              <el-option
                v-for="s in meta.sourceSystems"
                :key="s.id"
                :label="`${s.name}（${s.code}）`"
                :value="s.id"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="借用源字段" required>
            <el-select v-model="wizard.pkSourceField" placeholder="选择源字段" filterable style="width: 100%">
              <el-option-group v-for="c in wizardCollections" :key="c.name" :label="c.name">
                <el-option v-for="f in c.fields" :key="c.name + '.' + f" :label="f" :value="f" />
              </el-option-group>
            </el-select>
          </el-form-item>
        </template>
        <el-form-item v-else label="自铸前缀" required>
          <el-input v-model="wizard.pkPrefix" placeholder="如 c_" />
        </el-form-item>
        <el-form-item label="业务口径说明">
          <el-input v-model="wizard.description" type="textarea" :rows="2" placeholder="给人也给 agent 看的口径说明" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="wizardVisible = false">取消</el-button>
        <el-button type="primary" :loading="wizardSaving" @click="saveWizard">创建（DRAFT）</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.modeling-page {
  display: flex;
  gap: 14px;
  align-items: flex-start;
}
.type-panel {
  width: 250px;
  flex-shrink: 0;
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
}
.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-bottom: 1px solid #ebeef5;
  font-weight: 600;
}
.type-list {
  list-style: none;
  margin: 0;
  padding: 8px;
  min-height: 120px;
}
.type-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 10px;
  border-radius: 6px;
  cursor: pointer;
}
.type-item:hover {
  background: #f5f7fa;
}
.type-item.active {
  background: #ecf5ff;
}
.type-name {
  font-size: 14px;
}
.type-api {
  display: block;
  color: #909399;
  font-size: 11px;
  font-family: monospace;
}
.type-empty {
  color: #909399;
  font-size: 12px;
  padding: 12px 10px;
  line-height: 1.6;
}
.type-detail {
  flex: 1;
  min-width: 0;
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
  padding: 16px 18px;
  min-height: 400px;
}
.detail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 8px;
}
.detail-title {
  font-size: 17px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 10px;
}
.detail-api {
  font-family: monospace;
  font-size: 13px;
  color: #909399;
  font-weight: 400;
}
.detail-desc {
  color: #606266;
  font-size: 12px;
  margin-top: 6px;
}
.problems {
  margin: 10px 0;
}
.problem-item {
  margin-bottom: 6px;
}
.tab-toolbar {
  margin-bottom: 10px;
}
.pk-form {
  max-width: 560px;
  margin-top: 8px;
}
code {
  font-family: monospace;
  font-size: 12px;
  background: #f5f7fa;
  padding: 1px 5px;
  border-radius: 3px;
}
</style>
