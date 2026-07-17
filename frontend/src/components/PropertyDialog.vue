<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import * as api from '../api'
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
    freshnessSlaS: null,
    isRequired: false,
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
const sampleParamsText = ref('{"sku": "P-8801"}')
const resolverResult = ref(null)
const resolverTesting = ref(false)

// ---- 派生：试算 ----
const deriveVarsText = ref('{"qty": 20}')
const deriveResult = ref(null)
const deriveTesting = ref(false)

const saving = ref(false)
const isEdit = computed(() => !!props.property?.id)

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
  sampleParamsText.value = '{"sku": "P-8801"}'
  deriveVarsText.value = '{"qty": 20}'

  const p = props.property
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
      freshnessSlaS: p.freshnessSlaS ?? null,
      isRequired: !!p.isRequired,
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
    ElMessage.warning('请先填写公式')
    return
  }
  let vars
  try {
    vars = JSON.parse(deriveVarsText.value || '{}')
  } catch {
    ElMessage.error('样例变量不是合法 JSON')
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
    ElMessage.warning('请填写显示名与 apiName')
    return
  }
  if (form.mode === 'MATERIALIZED' && (!form.sourceSystemId || !form.sourceField)) {
    ElMessage.warning('物化属性需要选择来源系统与源字段')
    return
  }
  if (form.mode === 'VIRTUAL' && (!form.sourceSystemId || !form.resolverConfig.call)) {
    ElMessage.warning('虚拟属性需要选择来源系统并填写调用路径')
    return
  }
  if (form.mode === 'DERIVED' && !form.deriveFormula) {
    ElMessage.warning('派生属性需要填写公式')
    return
  }
  const body = {
    apiName: form.apiName,
    displayName: form.displayName,
    dataType: form.dataType,
    mode: form.mode,
    isRequired: form.isRequired,
    sortOrder: form.sortOrder,
    freshnessSlaS: form.freshnessSlaS,
    sourceSystemId: null,
    sourceField: null,
    resolverConfig: null,
    deriveFormula: null,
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
    ElMessage.success('属性已保存')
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
    :title="isEdit ? `编辑属性 — ${property?.displayName || ''}` : '新增属性'"
    width="780px"
    top="4vh"
    :close-on-click-modal="false"
  >
    <el-form :model="form" label-width="110px">
      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item label="显示名" required>
            <el-input v-model="form.displayName" placeholder="如 信用冻结" />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="apiName" required>
            <el-input v-model="form.apiName" placeholder="如 credit_hold" />
          </el-form-item>
        </el-col>
      </el-row>
      <el-row :gutter="12">
        <el-col :span="12">
          <el-form-item label="数据类型">
            <el-select v-model="form.dataType" style="width: 100%">
              <el-option v-for="t in DATA_TYPES" :key="t" :label="t" :value="t" />
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="必填">
            <el-switch v-model="form.isRequired" />
            <span class="inline-gap" />
            排序
            <el-input-number v-model="form.sortOrder" :min="0" size="small" class="inline-num" />
          </el-form-item>
        </el-col>
      </el-row>
      <el-form-item label="属性模式">
        <el-radio-group v-model="form.mode">
          <el-radio-button value="MATERIALIZED">物化（同步落库）</el-radio-button>
          <el-radio-button value="VIRTUAL">虚拟（实时穿透）</el-radio-button>
          <el-radio-button value="DERIVED">派生（公式计算）</el-radio-button>
        </el-radio-group>
      </el-form-item>

      <!-- ============ 物化 ============ -->
      <template v-if="form.mode === 'MATERIALIZED'">
        <el-row :gutter="12">
          <el-col :span="12">
            <el-form-item label="来源系统" required>
              <el-select
                v-model="form.sourceSystemId"
                placeholder="选择源系统"
                style="width: 100%"
                @change="onSourceSystemChange"
              >
                <el-option v-for="s in sourceSystems" :key="s.id" :label="`${s.name}（${s.code}）`" :value="s.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="数据集">
              <el-select
                v-model="collectionName"
                :loading="collectionsLoading"
                placeholder="选择 collection"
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
            <el-form-item label="源字段" required>
              <el-select v-model="form.sourceField" placeholder="选择源记录字段" filterable style="width: 100%">
                <el-option v-for="f in fieldOptions" :key="f" :label="f" :value="f" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="同步周期(秒)">
              <el-input-number v-model="form.freshnessSlaS" :min="0" placeholder="freshness SLA" style="width: 100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item v-if="sampleRows.length" label="样例预览">
          <div class="sample-box">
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
            <el-form-item label="来源系统" required>
              <el-select
                v-model="form.sourceSystemId"
                placeholder="选择源系统"
                style="width: 100%"
                @change="onSourceSystemChange"
              >
                <el-option v-for="s in sourceSystems" :key="s.id" :label="`${s.name}（${s.code}）`" :value="s.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="缓存TTL(秒)">
              <el-input-number v-model="form.resolverConfig.cache_ttl_s" :min="0" style="width: 100%" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="调用路径" required>
          <el-input v-model="form.resolverConfig.call" placeholder="如 /inventory/{sku}" />
        </el-form-item>
        <el-row :gutter="12">
          <el-col :span="12">
            <el-form-item label="提取 JSONPath">
              <el-input v-model="form.resolverConfig.extract" placeholder="如 $.available" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="失败降级">
              <el-select v-model="form.resolverConfig.on_error" style="width: 100%">
                <el-option label="LAST_KNOWN — 返回最后成功值" value="LAST_KNOWN" />
                <el-option label="FAIL — 直接标记不可用" value="FAIL" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="试跑一次">
          <div class="test-line">
            <el-input v-model="sampleParamsText" placeholder='样例参数 JSON，如 {"sku": "P-8801"}' class="test-input" />
            <el-button type="primary" plain :loading="resolverTesting" @click="runResolverTest">试跑一次</el-button>
          </div>
          <div v-if="resolverResult" class="test-result">
            <div class="test-meta">
              <el-tag size="small" type="info">{{ resolverResult.url }}</el-tag>
              <el-tag size="small" type="warning">{{ resolverResult.latency_ms }}ms</el-tag>
            </div>
            <div class="test-cols">
              <div class="test-col">
                <div class="test-col-title">原始返回 raw</div>
                <pre class="json-view">{{ JSON.stringify(resolverResult.raw, null, 2) }}</pre>
              </div>
              <div class="test-col">
                <div class="test-col-title">提取结果 extracted</div>
                <pre class="json-view">{{ JSON.stringify(resolverResult.extracted, null, 2) }}</pre>
              </div>
            </div>
          </div>
        </el-form-item>
      </template>

      <!-- ============ 派生 ============ -->
      <template v-if="form.mode === 'DERIVED'">
        <el-form-item label="公式" required>
          <el-input v-model="form.deriveFormula" placeholder="如 qty * unit_price" />
        </el-form-item>
        <el-form-item label="试算">
          <div class="test-line">
            <el-input v-model="deriveVarsText" placeholder='样例变量 JSON，如 {"qty": 20}' class="test-input" />
            <el-button type="primary" plain :loading="deriveTesting" @click="runDeriveTest">试算</el-button>
          </div>
          <div v-if="deriveResult" class="test-result">
            <el-alert
              v-if="deriveResult.ok"
              type="success"
              :closable="false"
              :title="`试算结果：${deriveResult.value}`"
            />
            <el-alert v-else type="error" :closable="false" :title="`试算失败：${deriveResult.error || '未知错误'}`" />
            <div v-if="deriveResult.dependencies?.length" class="dep-line">
              依赖变量：
              <el-tag v-for="d in deriveResult.dependencies" :key="d" size="small" class="dep-tag">{{ d }}</el-tag>
            </div>
          </div>
        </el-form-item>
      </template>

      <!-- ============ ENUM 码表映射编辑器 ============ -->
      <template v-if="form.dataType === 'ENUM'">
        <el-divider content-position="left">码表映射编辑器</el-divider>
        <el-form-item label-width="0">
          <div class="codemap-box">
            <div class="codemap-hint">
              左列为源系统实际出现过的码值（自动汇总），右列填写业务值；未映射的码值按「未知值策略」处理。
            </div>
            <div v-for="(row, idx) in codeRows" :key="idx" class="codemap-row">
              <el-input v-model="row.code" placeholder="源码值" class="codemap-code" :disabled="row.observed" />
              <el-tag v-if="row.observed" size="small" type="info" effect="plain" class="codemap-observed">源中出现</el-tag>
              <span class="codemap-arrow">→</span>
              <el-input v-model="row.value" placeholder="业务值，如 拣货中" class="codemap-value" />
              <el-button size="small" type="danger" link @click="removeCodeRow(idx)">删除</el-button>
            </div>
            <el-button size="small" plain @click="addCodeRow">+ 添加码值</el-button>
            <div class="codemap-policy">
              未知值策略：
              <el-radio-group v-model="unknownPolicy">
                <el-radio value="ALERT">告警（进 DQ 工单，推荐）</el-radio>
                <el-radio value="PASS">放行原值</el-radio>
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
  margin-left: 8px;
}
.sample-box {
  width: 100%;
}
.field-hit {
  color: #409eff;
  font-weight: 600;
}
.test-line {
  display: flex;
  gap: 8px;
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
  gap: 8px;
  margin-bottom: 8px;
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
  font-size: 12px;
  color: #909399;
  margin-bottom: 4px;
}
.test-col .json-view {
  max-height: 180px;
}
.dep-line {
  margin-top: 8px;
  font-size: 12px;
  color: #606266;
}
.dep-tag {
  margin-right: 6px;
  font-family: monospace;
}
.codemap-box {
  width: 100%;
  background: #f8f9fb;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
  padding: 12px;
}
.codemap-hint {
  font-size: 12px;
  color: #909399;
  margin-bottom: 10px;
}
.codemap-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.codemap-code {
  width: 140px;
}
.codemap-code :deep(input) {
  font-family: monospace;
}
.codemap-observed {
  flex-shrink: 0;
}
.codemap-arrow {
  color: #909399;
}
.codemap-value {
  width: 200px;
}
.codemap-policy {
  margin-top: 12px;
  font-size: 13px;
  color: #606266;
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
