<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { MODE_TAG, isLinkAggregate, pascalSuggest } from '../utils/format'
import PropertyDialog from '../components/PropertyDialog.vue'

// 取数方式 / 状态的通俗叫法（仅展示用）
const MODE_TEXT = { MATERIALIZED: '数据管道', VIRTUAL: '实时获取', DERIVED: '自动计算', FUNCTION: '函数算出' }
const STATUS_TEXT = { ACTIVE: '已启用', DRAFT: '草稿' }

const route = useRoute()
const meta = useMetaStore()

/**
 * 业务对象页 = 本体映射（2026-11-24 与数据管道拆开）：只管对象有哪些字段、怎么取值、指向谁。
 *   ① 字段：管道提供的字段只标「数据管道提供」，来源表、列、编号、认人规则都在「数据管道」里配；
 *     本页可新增的是实时获取 / 自动计算 / 函数算出这类不经管道的字段；指向别的对象的字段标「→ 对方」；
 *   ② 被哪些对象指向（入边关联，一行列出）。
 */

const typesLoading = ref(false)
const selectedId = ref(null)
const detailLoading = ref(false)

const properties = ref([])
const links = ref([])
/** 函数 apiName → 中文名（「函数算出」的字段显示用） */
const fnNames = ref({})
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
const linkForm = reactive({ toObjectTypeId: null, fromProp: '', via: 'direct', aliasSystem: '' })


// ---- 新建向导 ----
const wizardVisible = ref(false)
const wizardSaving = ref(false)
const wizardApiTouched = ref(false)
const wizard = reactive({ displayName: '', apiName: '', description: '' })
watch(
  () => wizard.displayName,
  (v) => {
    if (!wizardApiTouched.value) wizard.apiName = pascalSuggest(v)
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
    const [props, lks, fns] = await Promise.all([
      api.listProperties(selectedId.value),
      api.listLinks(selectedId.value),
      api.listFunctions().catch(() => []),
    ])
    fnNames.value = Object.fromEntries((fns || []).map((f) => [f.api_name, f.display_name]))
    properties.value = props || []
    links.value = lks || []
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    detailLoading.value = false
  }
}

/** 「数据从哪来」的大白话 */
function sourceSummary(p) {
  const src = p.sourceSystemId ? sourceMap.value[p.sourceSystemId]?.name || '来源系统' : ''
  if (p.mode === 'MATERIALIZED' && p.lookupConfig) {
    const to = types.value.find((t) => t.apiName === p.lookupConfig.to)?.displayName || p.lookupConfig.to
    return `由「${propName(p.lookupConfig.from_prop)}」按叫法对照换成${to}编号`
  }
  if (p.mode === 'MATERIALIZED') return ''
  if (p.mode === 'VIRTUAL') return `${src || '来源系统'} · 查看时实时取`
  if (p.mode === 'DERIVED' && isLinkAggregate(p.deriveFormula)) return '沿关联汇总，查看时现算'
  if (p.mode === 'DERIVED') return '= ' + String(p.deriveFormula || '').replace(/[A-Za-z_][A-Za-z0-9_]*/g, (w) => propName(w)).replace(/\*/g, '×') + (isStored(p) ? '' : '（查看时现算）')
  if (p.mode === 'FUNCTION') return `函数「${fnNames.value[p.functionConfig?.function] || p.functionConfig?.function || ''}」算出`
  return '—'
}

/** 字段表第一行固定是编号（主键）：值由数据管道的主表决定，本页只展示 */
const tableRows = computed(() => {
  const t = current.value
  if (!t) return properties.value
  const sys = t.pkSourceSystemId != null ? sourceMap.value[t.pkSourceSystemId]?.name : null
  const pkText =
    t.pkStrategy === 'BORROW' && t.pkSourceField
      ? `主表 ${sys || '来源系统'} 的 ${t.pkSourceField}`
      : t.pkStrategy === 'MINT'
        ? `平台生成（前缀 ${t.pkPrefix || ''}）`
        : '还没定：到数据管道加一张主表'
  return [{ __pk: true, id: '__pk', displayName: '编号', pkText }, ...properties.value]
})

/** 本对象指出去的关联：字段 → 对方对象 */
const outLinks = computed(() => links.value.filter((l) => l.fromObjectTypeId === selectedId.value))
const linkByProp = computed(() => Object.fromEntries(outLinks.value.map((l) => [l.joinRule?.from_prop, l])))
/** 别的对象指向本对象的关联 */
const inNames = computed(() => [
  ...new Set(links.value.filter((l) => l.toObjectTypeId === selectedId.value && l.fromObjectTypeId !== selectedId.value).map((l) => typeMap.value[l.fromObjectTypeId]?.displayName).filter(Boolean)),
])

const propName = (api) => properties.value.find((p) => p.apiName === api)?.displayName || api
/** 存下来的字段：管道的列，或只用这些字段按同一行算出的公式（与数据层 isStoredProp 同口径） */
function isStored(p, seen = new Set()) {
  if (p.mode === 'MATERIALIZED') return true
  if (p.mode !== 'DERIVED' || !p.deriveFormula || isLinkAggregate(p.deriveFormula) || seen.has(p.apiName)) return false
  seen.add(p.apiName)
  const deps = String(p.deriveFormula).match(/[A-Za-z_][A-Za-z0-9_]*/g) || []
  return deps.every((d) => {
    const q = properties.value.find((x) => x.apiName === d)
    return q != null && isStored(q, seen)
  })
}
/** 页面上字段归哪一类：存下来的公式归「数据管道」 */
const modeKind = (p) => (p.mode === 'DERIVED' && isStored(p) ? 'MATERIALIZED' : p.mode)

function openPropDialog(p) {
  editingProperty.value = p || null
  propDialogVisible.value = true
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

// ---- 关系 ----
/** 从某个字段出发建关联（「这个字段指向哪个对象」） */
function openLinkDialog(p) {
  Object.assign(linkForm, { toObjectTypeId: null, fromProp: p?.apiName || '', via: 'direct', aliasSystem: '' })
  linkDialogVisible.value = true
}

async function saveLink() {
  if (!linkForm.toObjectTypeId || !linkForm.fromProp) {
    ElMessage.warning('选好用哪个字段、指向哪个对象')
    return
  }
  if (linkForm.via === 'alias' && !linkForm.aliasSystem) {
    ElMessage.warning('填上字段里的编号来自哪个系统')
    return
  }
  const to = typeMap.value[linkForm.toObjectTypeId]
  // 名称与英文标识按对方对象自动起：所属 X / x（重名时加序号）
  const base = to.apiName.charAt(0).toLowerCase() + to.apiName.slice(1)
  let apiName = base
  for (let i = 2; links.value.some((l) => l.fromObjectTypeId === selectedId.value && l.apiName === apiName); i++) apiName = base + i
  linkSaving.value = true
  try {
    const joinRule = { from_prop: linkForm.fromProp, via: linkForm.via }
    if (linkForm.via === 'alias') joinRule.alias_system = linkForm.aliasSystem
    await api.createLink({
      apiName,
      displayName: '所属' + to.displayName,
      fromObjectTypeId: selectedId.value,
      toObjectTypeId: linkForm.toObjectTypeId,
      cardinality: 'N:1',
      joinRule,
    })
    ElMessage.success('已关联，对象回到草稿，启用后生效')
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
    await ElMessageBox.confirm(`取消「${propName(l.joinRule?.from_prop)}」指向${typeMap.value[l.toObjectTypeId]?.displayName || '对方'}的关联？`, '取消关联', { type: 'warning' })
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

// ---- 新建向导 ----
function openWizard() {
  Object.assign(wizard, { displayName: '', apiName: '', description: '' })
  wizardApiTouched.value = false
  wizardVisible.value = true
}

async function saveWizard() {
  if (!wizard.displayName || !wizard.apiName) {
    ElMessage.warning('请填写对象名称与英文标识')
    return
  }
  wizardSaving.value = true
  try {
    const created = await api.createObjectType({
      apiName: wizard.apiName,
      displayName: wizard.displayName,
      description: wizard.description || null,
    })
    ElMessage.success('已创建（草稿）。下一步到「数据管道」给它加输入表、取列，再回来启用')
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
          <div class="type-name">{{ t.displayName }}</div>
          <el-tag size="small" :type="t.status === 'ACTIVE' ? 'success' : 'info'">{{ STATUS_TEXT[t.status] || t.status }}</el-tag>
        </li>
        <li v-if="!typesLoading && !types.length" class="type-empty">
          这个场景还没有业务对象。到「场景信息」装入场景包，或用那里的「AI 建模」自动生成；也可以点「新建」手工建一个（手工建的不属于任何场景包，各场景都会显示）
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
              <el-tag size="small" :type="current.status === 'ACTIVE' ? 'success' : 'info'">{{ STATUS_TEXT[current.status] || current.status }}</el-tag>
            </div>
            <div v-if="current.description" class="detail-desc">{{ current.description }}</div>
          </div>
          <el-button v-if="current.status !== 'ACTIVE'" type="primary" :loading="publishing" @click="publish">启用</el-button>
        </div>

        <div v-if="publishProblems.length" class="problems">
          <div class="problems-title">还差这些没配好，补完才能启用：</div>
          <el-alert v-for="(p, i) in publishProblems" :key="i" :title="p" type="error" :closable="false" show-icon class="problem-item" />
        </div>

        <!-- ① 字段：数据从哪来；指向别的对象的字段直接标出 -->
        <div class="sec-head">
          <span class="sec-title">字段</span>
          <span class="sec-sub">每个字段的值怎么来；来源表与列在<router-link :to="{ path: '/pipelines', query: { object: selectedId } }" class="sec-link">数据管道</router-link>里配</span>
          <el-button size="small" class="sec-btn" @click="openPropDialog(null)">新增字段</el-button>
        </div>
        <el-table :data="tableRows" size="small" class="prop-table" @row-click="(row) => !row.__pk && openPropDialog(row)">
          <el-table-column label="字段" min-width="160">
            <template #default="{ row }">
              {{ row.displayName }}
              <el-tag v-if="row.__pk" size="small" type="success" effect="dark" class="pk-tag">主键</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="数据从哪来" min-width="240" show-overflow-tooltip>
            <template #default="{ row }">
              <template v-if="row.__pk">
                <el-tag size="small" :type="MODE_TAG.MATERIALIZED" class="mode-tag">数据管道</el-tag>
                {{ row.pkText }}
              </template>
              <template v-else>
                <el-tag size="small" :type="MODE_TAG[modeKind(row)] || 'info'" class="mode-tag">{{ MODE_TEXT[modeKind(row)] || row.mode }}</el-tag>
                {{ sourceSummary(row) }}
              </template>
            </template>
          </el-table-column>
          <el-table-column label="指向" min-width="150">
            <template #default="{ row }">
              <span v-if="row.__pk" class="dim-text">—</span>
              <span v-else-if="linkByProp[row.apiName]" class="link-to" @click.stop>
                → {{ typeMap[linkByProp[row.apiName].toObjectTypeId]?.displayName }}
                <a href="#" class="link-x" title="取消关联" @click.prevent="removeLink(linkByProp[row.apiName])">×</a>
              </span>
              <a v-else-if="row.mode === 'MATERIALIZED'" href="#" class="link-add" @click.prevent.stop="openLinkDialog(row)">设为关联</a>
            </template>
          </el-table-column>
        </el-table>

        <!-- ② 被哪些对象指向 -->
        <div v-if="inNames.length" class="in-line"><span class="k">被这些对象指向</span>{{ inNames.join('、') }}</div>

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
    <el-dialog v-model="linkDialogVisible" title="设为关联" width="480px">
      <el-form :model="linkForm" label-width="110px">
        <el-form-item label="用哪个字段">
          <el-select v-model="linkForm.fromProp" placeholder="本对象哪个字段存着对方的编号" style="width: 100%">
            <el-option v-for="p in properties" :key="p.id" :label="p.displayName" :value="p.apiName" />
          </el-select>
        </el-form-item>
        <el-form-item label="指向哪个对象" required>
          <el-select v-model="linkForm.toObjectTypeId" placeholder="选一个业务对象" style="width: 100%">
            <el-option v-for="t in types.filter((x) => x.id !== selectedId)" :key="t.id" :label="t.displayName" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="怎么对上">
          <el-radio-group v-model="linkForm.via" class="via">
            <el-radio value="direct">字段里就是对方的编号</el-radio>
            <el-radio value="alias">字段里是别的系统的叫法，先查叫法对照再对上</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="linkForm.via === 'alias'" label="叫法来自" required>
          <el-input v-model="linkForm.aliasSystem" placeholder="来源系统代号，如 dcs" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="linkDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="linkSaving" @click="saveLink">确定</el-button>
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
.sec-head {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  margin: var(--space-5) 0 var(--space-2);
}
.sec-title {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.sec-sub {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.sec-link {
  color: var(--c-accent);
  text-decoration: none;
}
.sec-btn {
  margin-left: auto;
}
.prop-table :deep(tr) {
  cursor: pointer;
}
.pk-tag {
  margin-left: 6px;
}
.dim-text {
  color: var(--c-text-faint);
}
.mode-tag {
  margin-right: 6px;
}
.link-to {
  color: var(--c-accent);
  font-weight: var(--fw-medium);
}
.link-x {
  margin-left: 4px;
  color: var(--c-text-faint);
  text-decoration: none;
}
.link-add {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  text-decoration: none;
  visibility: hidden;
}
.prop-table :deep(tr:hover) .link-add {
  visibility: visible;
}
.link-add:hover {
  color: var(--c-accent);
}
.in-line {
  margin-top: var(--space-3);
  font-size: var(--fs-sm);
  color: var(--c-text);
}
.in-line .k {
  color: var(--c-text-faint);
  margin-right: var(--space-2);
}
.dim {
  font-size: var(--fs-sm);
  color: var(--c-text-faint);
}
.via {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  background: var(--bg-sunken);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
}
</style>
