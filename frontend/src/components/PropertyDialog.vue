<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { cellText } from '../utils/format'

const props = defineProps({
  modelValue: Boolean,
  objectTypeId: Number,
  /** 编辑时传入属性实体（camelCase），新建传 null */
  property: { type: Object, default: null },
  sourceSystems: { type: Array, default: () => [] },
})
const emit = defineEmits(['update:modelValue', 'saved'])

const visible = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
})

const DATA_TYPES = ['STRING', 'INT', 'DECIMAL', 'MONEY', 'DATE', 'BOOL', 'ENUM']

// 三种取数方式的通俗说明（仅展示用）
const MODE_HINT = {
  MATERIALIZED: '把来源系统的值存下来，按周期更新',
  VIRTUAL: '不存副本，每次查看时现从来源系统取',
  DERIVED: '由本对象的其他字段算出来',
  FUNCTION: '把一个函数的结果当字段：查看时现算，不落库；列表可排序、AI 取数可见，但不能用来筛选',
}

function emptyForm() {
  return {
    apiName: '',
    displayName: '',
    dataType: 'STRING',
    mode: 'MATERIALIZED',
    sourceSystemId: null,
    sourceField: '',
    resolverConfig: { call: '', extract: '', cache_ttl_s: 60, on_error: 'LAST_KNOWN' },
    deriveFormula: '',
    functionConfig: { function: '', extract: 'result.score', cache_ttl_s: 60 },
    freshnessSlaS: null,
    isRequired: false,
    sensitivity: 'PUBLIC',
    sortOrder: 0,
  }
}
const form = reactive(emptyForm())

// ---- 物化：collection / 字段 / 样例 ----
const collections = ref([])
const collectionName = ref('')
const collectionsLoading = ref(false)
const currentCollection = computed(
  () => collections.value.find((c) => c.name === collectionName.value) || null
)
const fieldOptions = computed(() => currentCollection.value?.fields || [])
const sampleRows = computed(() => (currentCollection.value?.sample || []).slice(0, 5))

// ---- ENUM 码表编辑器 ----
const codeRows = ref([]) // {code, value, observed}
const unknownPolicy = ref('ALERT')
const observedApi = ref([]) // 编辑已有属性时来自 observed-values 接口

// ---- 虚拟：试跑一次 ----
const sampleParamsText = ref('{}')
const sampleParamsTouched = ref(false)
const resolverResult = ref(null)
const resolverTesting = ref(false)

// ---- 派生：试算 ----
const deriveVarsText = ref('{}')
const deriveVarsTouched = ref(false)
const deriveResult = ref(null)
const deriveTesting = ref(false)

const saving = ref(false)
const isEdit = computed(() => !!props.property?.id)

// ---- 函数算出：可选函数 = 有本类型对象输入的函数 ----
const meta = useMetaStore()
const functionOptions = ref([])
async function loadFunctionOptions() {
  const typeApi = meta.typeMap[props.objectTypeId]?.apiName
  try {
    const all = await api.listFunctions()
    functionOptions.value = all.filter((f) => (f.inputs || []).some((i) => i.type === 'OBJECT_ID' && i.object_type === typeApi))
  } catch {
    functionOptions.value = []
  }
}
watch(
  () => form.mode,
  (m) => {
    if (m === 'FUNCTION' && !functionOptions.value.length) loadFunctionOptions()
  }
)
const selectedFunction = computed(() => functionOptions.value.find((f) => f.api_name === form.functionConfig.function) || null)

/** 试取参数：按取数地址里的 {占位符} 生成，用户改过就不再覆盖 */
watch(
  () => form.resolverConfig.call,
  (call) => {
    if (sampleParamsTouched.value) return
    const names = [...String(call || '').matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((m) => m[1]).filter((n) => n !== 'ontology_id')
    sampleParamsText.value = JSON.stringify(Object.fromEntries(names.map((n) => [n, ''])))
  }
)
/** 试算变量：按公式里出现的字段名生成（聚合函数名除外），默认值 1 */
const FORMULA_KEYWORDS = new Set(['count', 'sum', 'avg', 'max', 'min', 'where'])
watch(
  () => form.deriveFormula,
  (f) => {
    if (deriveVarsTouched.value) return
    const names = [...new Set([...String(f || '').matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)].map((m) => m[0]).filter((n) => !FORMULA_KEYWORDS.has(n)))]
    deriveVarsText.value = JSON.stringify(Object.fromEntries(names.map((n) => [n, 1])))
  }
)

watch(
  () => props.modelValue,
  (v) => {
    if (v) init()
  }
)

async function init() {
  Object.assign(form, emptyForm())
  collections.value = []
  collectionName.value = ''
  codeRows.value = []
  observedApi.value = []
  unknownPolicy.value = 'ALERT'
  resolverResult.value = null
  deriveResult.value = null
  sampleParamsText.value = '{}'
  deriveVarsText.value = '{}'
  sampleParamsTouched.value = false
  deriveVarsTouched.value = false

  const p = props.property
  functionOptions.value = []
  if (p?.mode === 'FUNCTION') loadFunctionOptions()
  if (p) {
    Object.assign(form, {
      apiName: p.apiName || '',
      displayName: p.displayName || '',
      dataType: p.dataType || 'STRING',
      mode: p.mode || 'MATERIALIZED',
      sourceSystemId: p.sourceSystemId ?? null,
      sourceField: p.sourceField || '',
      resolverConfig: {
        call: '',
        extract: '',
        cache_ttl_s: 60,
        on_error: 'LAST_KNOWN',
        ...(p.resolverConfig || {}),
      },
      deriveFormula: p.deriveFormula || '',
      functionConfig: { function: '', extract: 'result.score', cache_ttl_s: 60, ...(p.functionConfig || {}) },
      freshnessSlaS: p.freshnessSlaS ?? null,
      isRequired: !!p.isRequired,
      sensitivity: p.sensitivity || 'PUBLIC',
      sortOrder: p.sortOrder ?? 0,
    })
    unknownPolicy.value = p.transformConfig?.unknown_policy || 'ALERT'
    if (p.id && form.dataType === 'ENUM') {
      try {
        observedApi.value = (await api.observedValues(p.id)) || []
      } catch (e) {
        observedApi.value = []
      }
    }
  }
  if (form.sourceSystemId) await loadCollections(true)
  rebuildCodeRows()
}

async function loadCollections(keepFieldSelection = false) {
  if (!form.sourceSystemId) {
    collections.value = []
    collectionName.value = ''
    return
  }
  collectionsLoading.value = true
  try {
    collections.value = (await api.listCollections(form.sourceSystemId)) || []
    if (keepFieldSelection && form.sourceField) {
      const hit = collections.value.find((c) => (c.fields || []).includes(form.sourceField))
      collectionName.value = hit ? hit.name : collections.value[0]?.name || ''
    } else {
      collectionName.value = collections.value[0]?.name || ''
      if (!keepFieldSelection) form.sourceField = ''
    }
  } catch (e) {
    collections.value = []
  } finally {
    collectionsLoading.value = false
  }
}

function onSourceSystemChange() {
  loadCollections(false)
  resolverResult.value = null
}

/** 从当前 collection 样例里汇总选中源字段实际出现过的码值 */
function observedFromSample() {
  if (!form.sourceField || !currentCollection.value) return []
  const set = new Set()
  for (const rec of currentCollection.value.sample || []) {
    const v = rec?.[form.sourceField]
    if (v !== null && v !== undefined && v !== '') set.add(String(v))
  }
  return [...set]
}

function rebuildCodeRows() {
  if (form.dataType !== 'ENUM') return
  const existingMap = props.property?.transformConfig?.code_map || {}
  const filled = Object.fromEntries(
    codeRows.value.filter((r) => r.code !== '').map((r) => [r.code, r.value])
  )
  const observed = new Set([...observedApi.value.map(String), ...observedFromSample()])
  const codes = [...new Set([...observed, ...Object.keys(existingMap)])]
  codeRows.value = codes.map((code) => ({
    code,
    value: filled[code] ?? existingMap[code] ?? '',
    observed: observed.has(code),
  }))
}

watch([() => form.dataType, () => form.sourceField, collectionName], () => {
  if (props.modelValue) rebuildCodeRows()
})

function addCodeRow() {
  codeRows.value.push({ code: '', value: '', observed: false })
}
function removeCodeRow(idx) {
  codeRows.value.splice(idx, 1)
}

async function runResolverTest() {
  if (!form.sourceSystemId) {
    ElMessage.warning('请先选择来源系统')
    return
  }
  let params
  try {
    params = JSON.parse(sampleParamsText.value || '{}')
  } catch {
    ElMessage.error('样例参数不是合法 JSON')
    return
  }
  resolverTesting.value = true
  resolverResult.value = null
  try {
    resolverResult.value = await api.testResolver({
      source_system_id: form.sourceSystemId,
      resolver_config: {
        ...form.resolverConfig,
        cache_ttl_s: Number(form.resolverConfig.cache_ttl_s) || 0,
      },
      sample_params: params,
    })
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    resolverTesting.value = false
  }
}

async function runDeriveTest() {
  if (!form.deriveFormula) {
    ElMessage.warning('请先填写计算公式')
    return
  }
  let vars
  try {
    vars = JSON.parse(deriveVarsText.value || '{}')
  } catch {
    ElMessage.error('样例数字不是合法 JSON')
    return
  }
  deriveTesting.value = true
  deriveResult.value = null
  try {
    deriveResult.value = await api.testDerive({ formula: form.deriveFormula, vars })
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    deriveTesting.value = false
  }
}

async function save() {
  if (!form.displayName || !form.apiName) {
    ElMessage.warning('请填写字段名与英文标识')
    return
  }
  if (form.mode === 'MATERIALIZED' && (!form.sourceSystemId || !form.sourceField)) {
    ElMessage.warning('定时同步的字段，需要选好来源系统和对应字段')
    return
  }
  if (form.mode === 'VIRTUAL' && (!form.sourceSystemId || !form.resolverConfig.call)) {
    ElMessage.warning('实时获取的字段，需要选好来源系统并填写取数地址')
    return
  }
  if (form.mode === 'DERIVED' && !form.deriveFormula) {
    ElMessage.warning('自动计算的字段，需要填写计算公式')
    return
  }
  if (form.mode === 'FUNCTION' && (!form.functionConfig.function || !form.functionConfig.extract)) {
    ElMessage.warning('函数算出的字段，需要选函数并填写从结果里取哪个值')
    return
  }
  const body = {
    apiName: form.apiName,
    displayName: form.displayName,
    dataType: form.dataType,
    mode: form.mode,
    isRequired: form.isRequired,
    sensitivity: form.sensitivity,
    sortOrder: form.sortOrder,
    freshnessSlaS: form.freshnessSlaS,
    sourceSystemId: null,
    sourceField: null,
    resolverConfig: null,
    deriveFormula: null,
    functionConfig: null,
    transformConfig: null,
  }
  if (form.mode === 'MATERIALIZED') {
    body.sourceSystemId = form.sourceSystemId
    body.sourceField = form.sourceField
  } else if (form.mode === 'VIRTUAL') {
    body.sourceSystemId = form.sourceSystemId
    body.resolverConfig = {
      ...form.resolverConfig,
      cache_ttl_s: Number(form.resolverConfig.cache_ttl_s) || 0,
    }
  } else if (form.mode === 'DERIVED') {
    body.deriveFormula = form.deriveFormula
  } else if (form.mode === 'FUNCTION') {
    body.functionConfig = {
      function: form.functionConfig.function,
      extract: form.functionConfig.extract,
      cache_ttl_s: Number.isFinite(Number(form.functionConfig.cache_ttl_s)) ? Number(form.functionConfig.cache_ttl_s) : 60,
    }
  }
  if (form.dataType === 'ENUM') {
    const codeMap = {}
    for (const r of codeRows.value) {
      if (r.code !== '' && r.value !== '') codeMap[r.code] = r.value
    }
    body.transformConfig = { code_map: codeMap, unknown_policy: unknownPolicy.value }
  }
  saving.value = true
  try {
    if (isEdit.value) {
      await api.updateProperty(props.property.id, body)
    } else {
      await api.createProperty(props.objectTypeId, body)
    }
    ElMessage.success('字段已保存')
    visible.value = false
    emit('saved')
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="isEdit ? `编辑字段 — ${property?.displayName || ''}` : '新增字段'"
    width="780px"
    top="4vh"
    :close-on-click-modal="false"
  >
    <el-form :model="form" label-width="110px">
      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item label="字段名" required>
            <el-input v-model="form.displayName" placeholder="如 信用冻结" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="英文标识" required>
            <el-input v-model="form.apiName" placeholder="系统内部用，如 credit_hold" />
          </el-form-item>
        </el-col>
      </el-row>
      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item label="类型">
            <el-select v-model="form.dataType" style="width: 100%">
              <el-option v-for="t in DATA_TYPES" :key="t" :label="t" :value="t" />
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="必填">
            <el-switch v-model="form.isRequired" />
            <div class="field-hint">必填字段同步时为空会记一条数据问题。</div>
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item label="取数方式">
        <div class="mode-wrap">
          <el-radio-group v-model="form.mode">
            <el-radio-button value="MATERIALIZED">定时同步</el-radio-button>
            <el-radio-button value="VIRTUAL">实时获取</el-radio-button>
            <el-radio-button value="DERIVED">自动计算</el-radio-button>
            <el-radio-button value="FUNCTION">函数算出</el-radio-button>
          </el-radio-group>
          <div class="mode-hint">{{ MODE_HINT[form.mode] }}</div>
        </div>
      </el-form-item>

      <!-- ============ 物化 ============ -->
      <template v-if="form.mode === 'MATERIALIZED'">
        <el-row :gutter="12">
          <el-col :span="12">
            <el-form-item label="选哪个系统" required>
              <el-select
                v-model="form.sourceSystemId"
                placeholder="值从哪个系统来"
                style="width: 100%"
                @change="onSourceSystemChange"
              >
                <el-option v-for="s in sourceSystems" :key="s.id" :label="`${s.name}（${s.code}）`" :value="s.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="哪张数据表">
              <el-select
                v-model="collectionName"
                :loading="collectionsLoading"
                placeholder="选一张数据表"
                style="width: 100%"
              >
                <el-option
                  v-for="c in collections"
                  :key="c.name"
                  :label="`${c.name}（${c.total} 条）`"
                  :value="c.name"
                />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="12">
          <el-col :span="12">
            <el-form-item label="对应哪个字段" required>
              <el-select v-model="form.sourceField" placeholder="选择表里的字段" filterable style="width: 100%">
                <el-option v-for="f in fieldOptions" :key="f" :label="f" :value="f" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item v-if="sampleRows.length" label="样例数据">
          <div class="sample-box">
            <div class="sample-title">来源系统里的真实数据长这样：</div>
            <el-table :data="sampleRows" size="small" border max-height="180">
              <el-table-column
                v-for="f in fieldOptions"
                :key="f"
                :label="f"
                min-width="100"
                show-overflow-tooltip
              >
                <template #default="{ row }">
                  <span :class="{ 'field-hit': f === form.sourceField }">{{ cellText(row[f]) }}</span>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </el-form-item>
      </template>

      <!-- ============ 虚拟 ============ -->
      <template v-if="form.mode === 'VIRTUAL'">
        <el-row :gutter="12">
          <el-col :span="12">
            <el-form-item label="选哪个系统" required>
              <el-select
                v-model="form.sourceSystemId"
                placeholder="每次去哪个系统取"
                style="width: 100%"
                @change="onSourceSystemChange"
              >
                <el-option v-for="s in sourceSystems" :key="s.id" :label="`${s.name}（${s.code}）`" :value="s.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="缓存几秒">
              <el-input-number v-model="form.resolverConfig.cache_ttl_s" :min="0" style="width: 100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="取数地址" required>
          <el-input v-model="form.resolverConfig.call" placeholder="如 /stock/{sku}，{sku} 会自动换成本对象的字段值" />
        </el-form-item>
        <el-row :gutter="12">
          <el-col :span="12">
            <el-form-item label="取哪个值">
              <el-input v-model="form.resolverConfig.extract" placeholder="从返回结果里取哪个值，如 $.available" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="取不到时怎么办">
              <el-select v-model="form.resolverConfig.on_error" style="width: 100%">
                <el-option label="显示最后一次取到的值" value="LAST_KNOWN" />
                <el-option label="直接显示「取不到」" value="FAIL" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="试取一次">
          <div class="test-line">
            <el-input v-model="sampleParamsText" placeholder="样例参数（JSON），按取数地址里的占位符自动生成" class="test-input" @input="sampleParamsTouched = true" />
            <el-button type="primary" plain :loading="resolverTesting" @click="runResolverTest">试取一次</el-button>
          </div>
          <div v-if="resolverResult" class="test-result">
            <div class="test-meta">
              <el-tag size="small" type="info">{{ resolverResult.url }}</el-tag>
              <el-tag size="small" type="warning">{{ resolverResult.latency_ms }}ms</el-tag>
            </div>
            <div class="test-cols">
              <div class="test-col">
                <div class="test-col-title">来源系统返回的原文</div>
                <pre class="json-view">{{ JSON.stringify(resolverResult.raw, null, 2) }}</pre>
              </div>
              <div class="test-col">
                <div class="test-col-title">取出来的值</div>
                <pre class="json-view">{{ JSON.stringify(resolverResult.extracted, null, 2) }}</pre>
              </div>
            </div>
          </div>
        </el-form-item>
      </template>

      <!-- ============ 函数算出（T2） ============ -->
      <template v-if="form.mode === 'FUNCTION'">
        <el-row :gutter="12">
          <el-col :span="12">
            <el-form-item label="用哪个函数" required>
              <el-select v-model="form.functionConfig.function" placeholder="选一个以本对象为输入的函数" style="width: 100%">
                <el-option v-for="f in functionOptions" :key="f.api_name" :value="f.api_name" :label="`${f.display_name}（${f.api_name}）`" />
              </el-select>
              <div v-if="!functionOptions.length" class="field-hint">还没有以本对象为输入的函数，先到「函数」页建一个</div>
              <div v-else-if="selectedFunction?.output?.description" class="field-hint">返回：{{ selectedFunction.output.description }}</div>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="取结果里的哪个值" required>
              <el-input v-model="form.functionConfig.extract" placeholder="如 result.score" />
            </el-form-item>
          </el-col>
          <el-col :span="4">
            <el-form-item label="缓存几秒">
              <el-input-number v-model="form.functionConfig.cache_ttl_s" :min="0" controls-position="right" style="width: 100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <div class="field-hint">函数以本对象为输入现算，值不落库：列表可排序、详情与 AI 取数可见，但不能当对象集的筛选条件。</div>
      </template>

      <!-- ============ 派生 ============ -->
      <template v-if="form.mode === 'DERIVED'">
        <el-form-item label="计算公式" required>
          <el-input v-model="form.deriveFormula" placeholder="可用本对象的其他字段，如 qty * unit_price" />
        </el-form-item>
        <el-form-item label="试算">
          <div class="test-line">
            <el-input v-model="deriveVarsText" placeholder="样例数字（JSON），按公式里的字段自动生成" class="test-input" @input="deriveVarsTouched = true" />
            <el-button type="primary" plain :loading="deriveTesting" @click="runDeriveTest">用样例数字算一下</el-button>
          </div>
          <div v-if="deriveResult" class="test-result">
            <el-alert
              v-if="deriveResult.ok"
              type="success"
              :closable="false"
              :title="`算出来是：${deriveResult.value}`"
            />
            <el-alert v-else type="error" :closable="false" :title="`算不出来：${deriveResult.error || '未知错误'}`" />
            <div v-if="deriveResult.dependencies?.length" class="dep-line">
              用到的字段：
              <el-tag v-for="d in deriveResult.dependencies" :key="d" size="small" class="dep-tag">{{ d }}</el-tag>
            </div>
          </div>
        </el-form-item>
      </template>

      <!-- ============ ENUM 码表映射编辑器 ============ -->
      <template v-if="form.dataType === 'ENUM'">
        <el-divider content-position="left">代码翻译表</el-divider>
        <el-form-item label-width="0">
          <div class="codemap-box">
            <div class="codemap-hint">
              来源系统里存的是代码（如 30），这里把它翻译成人能看懂的话（如 拣货中）。左列是来源系统里实际出现过的代码（自动汇总），右列填翻译；没翻译过的代码按下面的策略处理。
            </div>
            <div v-for="(row, idx) in codeRows" :key="idx" class="codemap-row">
              <el-input v-model="row.code" placeholder="代码" class="codemap-code" :disabled="row.observed" />
              <el-tag v-if="row.observed" size="small" type="info" effect="plain" class="codemap-observed">来源里实际出现过</el-tag>
              <span class="codemap-arrow">→</span>
              <el-input v-model="row.value" placeholder="翻译成什么，如 拣货中" class="codemap-value" />
              <el-button size="small" type="danger" link @click="removeCodeRow(idx)">删除</el-button>
            </div>
            <el-button size="small" plain @click="addCodeRow">+ 添加一行</el-button>
            <div class="codemap-policy">
              遇到没见过的代码怎么办：
              <el-radio-group v-model="unknownPolicy">
                <el-radio value="ALERT">记一条数据问题，等人处理（推荐）</el-radio>
                <el-radio value="PASS">原样显示</el-radio>
              </el-radio-group>
            </div>
          </div>
        </el-form-item>
      </template>
    </el-form>

    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.inline-gap {
  display: inline-block;
  width: 24px;
}
.inline-num {
  margin-left: var(--space-2);
}
.mode-wrap {
  width: 100%;
}
.mode-hint {
  margin-top: var(--space-1);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.field-hint {
  margin-top: var(--space-1);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  line-height: 1.5;
}
.sample-box {
  width: 100%;
}
.sample-title {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  margin-bottom: var(--space-1);
}
.field-hit {
  color: var(--c-accent);
  font-weight: var(--fw-semibold);
}
.test-line {
  display: flex;
  gap: var(--space-2);
  width: 100%;
}
.test-input {
  flex: 1;
}
.test-result {
  margin-top: 10px;
  width: 100%;
}
.test-meta {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}
.test-cols {
  display: flex;
  gap: 10px;
}
.test-col {
  flex: 1;
  min-width: 0;
}
.test-col-title {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  margin-bottom: var(--space-1);
}
.test-col .json-view {
  max-height: 180px;
}
.dep-line {
  margin-top: var(--space-2);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.dep-tag {
  margin-right: 6px;
  font-family: var(--font-mono);
}
.codemap-box {
  width: 100%;
  background: var(--bg-sunken);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  padding: var(--space-3);
}
.codemap-hint {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  margin-bottom: 10px;
  line-height: var(--lh-base);
}
.codemap-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}
.codemap-code {
  width: 140px;
}
.codemap-code :deep(input) {
  font-family: var(--font-mono);
}
.codemap-observed {
  flex-shrink: 0;
}
.codemap-arrow {
  color: var(--c-text-muted);
}
.codemap-value {
  width: 200px;
}
.codemap-policy {
  margin-top: var(--space-3);
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
</style>
