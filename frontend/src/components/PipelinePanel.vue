<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { useScenarioStore } from '../stores/scenario'
import { buildMeta } from '../views/sampleData'
import { relativeTime } from '../utils/format'

/**
 * 数据管道（2026-11-24，与本体映射拆开）：每类业务对象一条管道，讲清「多张源表怎么合成一行」——
 *   ① 输入表（主表的主键列 = 对象编号）→ ② 取列与清洗（每列的写入规则）→ ③ 认人（其他表的行属于哪个对象）→ ④ 合并结果。
 * 顺序与引擎一致：先清洗（认人用的列为空的行就此停下），再认人，认不出的进「认人」页签等人选，最后按编号合成一行。
 * 写入时起作用的规则在这里：类型、格式统一（剥单位 / 日期格式）、必填；非主表多行取共同值（不一致记数据问题）。
 * 值的含义在「业务对象」页（本体映射）：字段名、码表、值类型、关联——这里只读带出。
 */
const emit = defineEmits(['changed'])
const props0 = defineProps({
  /** 打开时先选中的业务对象（从「数据问题」跳过来） */
  initialObject: { type: Number, default: null },
  /** 打开时直接打开设置的列（属性 id） */
  initialColumn: { type: Number, default: null },
})
const meta = useMetaStore()
const scenarios = useScenarioStore()

const list = ref([])
const selectedId = ref(null)
const pl = ref(null)
const loading = ref(false)
const running = ref(false)
const props = ref([])
const tableMeta = ref({})

const RUN_TEXT = { SUCCESS: '成功', FAILED: '失败', RUNNING: '进行中' }
/** 按数据表结构的类型（码值 = 文本 + 限定取值；金额按小数看） */
const TYPE_TEXT = { STRING: '文本', INT: '整数', DECIMAL: '小数', DATE: '日期', BOOL: '是 / 否' }
const NUMERIC = ['INT', 'DECIMAL', 'MONEY']

async function loadList() {
  list.value = (await api.listPipelines()) || []
  if (!list.value.some((x) => x.id === selectedId.value)) selectedId.value = list.value[0]?.id ?? null
}

async function loadDetail() {
  if (!selectedId.value) {
    pl.value = null
    return
  }
  loading.value = true
  try {
    const [d, ps] = await Promise.all([api.getPipeline(selectedId.value), api.listProperties(selectedId.value)])
    pl.value = d
    props.value = ps || []
    syncIdentityForm()
  } finally {
    loading.value = false
  }
}

async function select(id) {
  selectedId.value = id
  identityEditing.value = false
  await loadDetail()
}

/** 刷新本页并通知外层（数据问题数等可能变了） */
async function refresh() {
  await Promise.all([loadList(), loadDetail()])
  emit('changed')
}
defineExpose({ refresh })

onMounted(async () => {
  try {
    if (scenarios.current) tableMeta.value = buildMeta(await api.getScenario(scenarios.current)).tables
  } catch {
    tableMeta.value = {}
  }
  await loadList()
  if (props0.initialObject && list.value.some((x) => x.id === props0.initialObject)) selectedId.value = props0.initialObject
  await loadDetail()
  if (props0.initialColumn) {
    const c = pl.value?.inputs.flatMap((i) => i.columns.map((x) => ({ ...x, input: i }))).find((x) => x.prop_id === props0.initialColumn)
    if (c) openRule(c.input, c)
  }
})

const tableOf = (sys, coll) => tableMeta.value[`${sys}_${coll}`]
/** 表的叫法：场景包给了中文表名就用它，没有就带上系统名（不同系统常有同名表，如两个 customers） */
const tableTitle = (sys, coll) => {
  const t = tableOf(sys, coll)?.title
  if (t && t !== coll) return t
  const name = meta.sourceSystems.find((s) => s.code === sys)?.name
  return name ? `${name} · ${coll}` : coll
}
const colLabel = (sys, coll, field) => tableOf(sys, coll)?.fields?.find((f) => f.name === field)?.label || ''
const main = computed(() => pl.value?.inputs.find((i) => i.main) || null)
const others = computed(() => pl.value?.inputs.filter((i) => !i.main) || [])

/* ---------------- 运行 ---------------- */
async function runIt() {
  running.value = true
  try {
    const r = await api.runPipeline(selectedId.value)
    if (r.failed.length) ElMessage.error('有表同步失败：' + r.failed.join('；'))
    else
      ElMessage.success(
        r.fetched ? `${r.fetched} 条有变化，写入 ${r.upserted} 条` + (r.issues ? `，${r.issues} 条错误数据` : '') + (r.pending ? `，${r.pending} 条不匹配数据` : '') : '没有新增或变化'
      )
    await refresh()
    meta.bump()
  } catch {
    /* 拦截器已提示 */
  } finally {
    running.value = false
  }
}

/* ---------------- ① 输入表 ---------------- */
const inputDialog = ref(false)
const inputForm = reactive({ sourceSystemId: null, collection: '', keyField: '' })
const collections = ref([])
const inputFields = computed(() => collections.value.find((c) => c.name === inputForm.collection)?.fields || [])

function openInput() {
  Object.assign(inputForm, { sourceSystemId: null, collection: '', keyField: '' })
  collections.value = []
  inputDialog.value = true
}
async function onInputSystem() {
  inputForm.collection = ''
  inputForm.keyField = ''
  collections.value = inputForm.sourceSystemId ? (await api.listCollections(inputForm.sourceSystemId)) || [] : []
}
async function saveInput() {
  try {
    await api.addPipelineInput(selectedId.value, { ...inputForm })
    inputDialog.value = false
    ElMessage.success(main.value ? '已加入，对象回到草稿，启用后生效' : '已设为主表，它的这一列就是对象编号')
    await refresh()
  } catch {
    /* 拦截器已提示 */
  }
}
async function removeInput(i) {
  try {
    await ElMessageBox.confirm(`不再从「${tableTitle(i.system.code, i.collection)}」取数？`, '去掉输入表', { type: 'warning' })
  } catch {
    return
  }
  try {
    await api.removePipelineInput(selectedId.value, i.task_id)
    await refresh()
  } catch {
    /* 拦截器已提示 */
  }
}

/* ---------------- ② 认人 ---------------- */
const identityEditing = ref(false)
const identitySaving = ref(false)
const identityForm = reactive({ strong: [], fuzzy: { prop: '', field: '', threshold: 0.6 } })
const propName = (apiName) => props.value.find((p) => p.apiName === apiName)?.displayName || apiName
function syncIdentityForm() {
  const cfg = pl.value?.identity || {}
  identityForm.strong = (cfg.strong || []).map((r) => ({ prop: r.prop || '', field: r.field || '' }))
  identityForm.fuzzy = { prop: cfg.fuzzy?.prop || '', field: cfg.fuzzy?.field || '', threshold: cfg.fuzzy?.threshold ?? 0.6 }
}
const identityText = computed(() => {
  const cfg = pl.value?.identity || {}
  const lines = (cfg.strong || []).map((r) => `对方的 ${r.field} 和${propName(r.prop)}相同 → 自动认定`)
  if (cfg.fuzzy?.prop) lines.push(`对方的 ${cfg.fuzzy.field} 和${propName(cfg.fuzzy.prop)}相似（≥ ${cfg.fuzzy.threshold ?? 0.6}）→ 交人确认`)
  return lines
})
async function saveIdentity() {
  const strong = identityForm.strong.filter((r) => r.prop && r.field)
  const f = identityForm.fuzzy
  const identityConfig = {}
  if (strong.length) identityConfig.strong = strong
  if (f.prop && f.field) identityConfig.fuzzy = { prop: f.prop, field: f.field, threshold: Number(f.threshold) || 0.6 }
  identitySaving.value = true
  try {
    await api.updateObjectType(selectedId.value, { identityConfig })
    ElMessage.success('已保存，对象回到草稿，启用后重新运行管道生效')
    identityEditing.value = false
    await refresh()
    await meta.loadObjectTypes()
  } catch {
    /* 拦截器已提示 */
  } finally {
    identitySaving.value = false
  }
}

/* ---------------- ③ 取哪些列 ---------------- */
/** 列标签上的规则摘要：类型 + 剥单位 + 必填（文本且无规则时不显示） */
function ruleSummary(c) {
  const parts = []
  if (c.type !== 'STRING') parts.push(TYPE_TEXT[c.type] || c.type)
  if (c.only_known_codes) parts.push('限定取值')
  if (c.unit_strip.length) parts.push('剥 ' + c.unit_strip.join(' '))
  if (c.required) parts.push('必填')
  return parts.join(' · ')
}

const ruleDialog = ref(false)
const ruleSaving = ref(false)
const ruleForm = reactive({ input: null, col: null, dataType: 'STRING', units: '', dateFormat: '', required: false, onlyKnown: false })
function openRule(i, c) {
  Object.assign(ruleForm, { input: i, col: c, dataType: c.type, units: c.unit_strip.join(', '), dateFormat: c.date_format || '', required: c.required, onlyKnown: c.only_known_codes })
  ruleDialog.value = true
}
async function saveRule() {
  ruleSaving.value = true
  try {
    await api.updatePipelineColumn(selectedId.value, ruleForm.col.prop_id, {
      dataType: ruleForm.dataType,
      unitStrip: ruleForm.units.split(/[,，\s]+/).filter(Boolean),
      dateFormat: ruleForm.dateFormat,
      required: ruleForm.required,
      onlyKnownCodes: ruleForm.onlyKnown,
    })
    ruleDialog.value = false
    ElMessage.success('已保存，对象回到草稿，启用后运行管道生效')
    await refresh()
    await meta.loadObjectTypes()
  } catch {
    /* 拦截器已提示 */
  } finally {
    ruleSaving.value = false
  }
}
const ontologyLink = computed(() =>
  ruleForm.col ? { path: `/scenarios/${scenarios.current}/objects`, query: { objectTypeId: selectedId.value, propertyId: ruleForm.col.prop_id } } : '/'
)

const colDialog = ref(false)
const colForm = reactive({ input: null, sourceField: '', displayName: '', dataType: 'STRING' })
const colFields = ref([])
async function openColumn(i) {
  Object.assign(colForm, { input: i, sourceField: '', displayName: '', dataType: 'STRING' })
  const cols = (await api.listCollections(i.system.id)) || []
  const taken = new Set(i.columns.map((c) => c.source_field))
  colFields.value = (cols.find((c) => c.name === i.collection)?.fields || []).filter((f) => !taken.has(f))
  colDialog.value = true
}
function onColField() {
  colForm.displayName = colLabel(colForm.input.system.code, colForm.input.collection, colForm.sourceField) || colForm.sourceField
}
async function saveColumn() {
  if (!colForm.sourceField) return ElMessage.warning('选一列')
  try {
    await api.addPipelineColumn(selectedId.value, { taskId: colForm.input.task_id, sourceField: colForm.sourceField, displayName: colForm.displayName, dataType: colForm.dataType })
    colDialog.value = false
    ElMessage.success('已加入，对象回到草稿，启用后运行管道就有值了')
    await refresh()
    meta.bump()
  } catch {
    /* 拦截器已提示 */
  }
}
async function removeColumn(c) {
  try {
    await ElMessageBox.confirm(`不再取 ${c.source_field} 这一列？业务对象上的「${c.display_name}」字段和它已有的值会一起去掉。`, '去掉这一列', { type: 'warning' })
  } catch {
    return
  }
  try {
    await api.deleteProperty(c.prop_id)
    await refresh()
    meta.bump()
  } catch {
    /* 拦截器已提示 */
  }
}

function cell(v) {
  if (v === null || v === undefined || v === '') return '—'
  return typeof v === 'object' ? JSON.stringify(v) : v
}
</script>

<template>
  <div class="pl-page">
    <aside class="pl-list">
      <div class="pl-list-title">业务对象</div>
      <div v-for="p in list" :key="p.id" class="pl-item" :class="{ active: p.id === selectedId }" @click="select(p.id)">
        <div class="pl-name">{{ p.display_name }}</div>
        <div class="pl-meta">{{ p.inputs }} 张表 · {{ p.objects }} 个对象<span v-if="p.pending" class="warn"> · {{ p.pending }} 不匹配</span></div>
      </div>
      <el-empty v-if="!list.length" :image-size="60" description="还没有业务对象" />
    </aside>

    <main v-if="pl" v-loading="loading" class="pl-main">
      <div class="pl-head">
        <div class="pl-title">{{ pl.object_type.display_name }}</div>
        <el-tag size="small" :type="pl.object_type.status === 'ACTIVE' ? 'success' : 'info'" effect="plain">{{ pl.object_type.status === 'ACTIVE' ? '已启用' : '草稿' }}</el-tag>
        <span class="pl-counts">
          {{ pl.counts.objects }} 个对象
          <router-link v-if="pl.counts.issues" :to="{ path: '/sync', query: { tab: 'issues' } }"> · {{ pl.counts.issues }} 条错误数据</router-link>
          <router-link v-if="pl.counts.pending" :to="{ path: '/sync', query: { tab: 'identity' } }"> · {{ pl.counts.pending }} 条不匹配数据</router-link>
        </span>
        <el-button type="primary" size="small" class="run-btn" :loading="running" :disabled="!pl.inputs.length" @click="runIt">运行这条管道</el-button>
      </div>

      <!-- ① 输入表 -->
      <section class="step">
        <div class="step-head"><span class="no">1</span><span class="step-title">输入表</span><span class="step-sub">从哪几张源表取数；主表的主键列就是对象编号</span></div>
        <div class="inputs">
          <div v-for="i in pl.inputs" :key="i.task_id" class="input-card" :class="{ main: i.main }">
            <div class="ic-top">
              <el-tag v-if="i.main" size="small" type="success" effect="dark">主表</el-tag>
              <b>{{ tableTitle(i.system.code, i.collection) }}</b>
              <a v-if="!i.main" href="#" class="x" title="去掉" @click.prevent="removeInput(i)">×</a>
            </div>
            <div class="ic-sub">{{ i.system.name }} · {{ i.collection }} · {{ i.total ?? '—' }} 行</div>
            <div class="ic-run">
              <template v-if="i.last_run">上次运行 {{ relativeTime(i.last_run.started_at) }} · <span :class="{ err: i.last_run.status === 'FAILED' }">{{ RUN_TEXT[i.last_run.status] || i.last_run.status }}</span></template>
              <template v-else>还没运行过</template>
            </div>
          </div>
          <a href="#" class="add-card" @click.prevent="openInput">+ 加一张表</a>
        </div>
      </section>

      <!-- ② 取列与清洗（清洗在认人之前） -->
      <section class="step">
        <div class="step-head"><span class="no">2</span><span class="step-title">取列与清洗</span><span class="step-sub">每张表取哪几列；点一列设置类型、格式、必填，不合规的值不写入、记为错误数据</span></div>
        <div v-for="i in pl.inputs" :key="i.task_id" class="cols-row">
          <div class="cols-table">{{ tableTitle(i.system.code, i.collection) }}</div>
          <div class="cols">
            <span v-if="i.main" class="col-chip pk-chip" title="主表的这一列是对象编号"><code>{{ pl.key.field }}</code> → 编号 <span class="pk-tag">主键</span></span>
            <span v-for="c in i.columns" :key="c.prop_id" class="col-chip clickable" title="点开设置写入规则" @click="openRule(i, c)">
              <code>{{ c.source_field }}</code> → {{ c.display_name }}
              <span v-if="ruleSummary(c)" class="rule-sum">{{ ruleSummary(c) }}</span>
              <a href="#" class="x" title="不取这一列" @click.prevent.stop="removeColumn(c)">×</a>
            </span>
            <span v-if="!i.columns.length" class="dim">不取列，只用来认人</span>
            <a href="#" class="link small" @click.prevent="openColumn(i)">+ 取一列</a>
          </div>
        </div>
        <div v-if="pl.orphan_columns.length" class="dim small">另有 {{ pl.orphan_columns.length }} 个字段的来源系统没有接入管道：{{ pl.orphan_columns.map((c) => c.display_name).join('、') }}</div>
      </section>

      <!-- ③ 认人 -->
      <section class="step">
        <div class="step-head"><span class="no">3</span><span class="step-title">认人</span><span class="step-sub">每张表的每一行属于哪个{{ pl.object_type.display_name }}；认人用的列为空的行停在清洗，记为错误数据；认不出的进「不匹配数据」</span></div>
        <div v-if="!main" class="dim">先加一张主表，它的主键列会成为对象编号。</div>
        <template v-else>
          <div class="rule-line">
            <el-tag size="small" type="success" effect="plain">主表</el-tag>
            {{ tableTitle(main.system.code, main.collection) }} 的 <code>{{ pl.key.field }}</code> 就是编号：每一行就是一个{{ pl.object_type.display_name }}，没有就新建
          </div>
          <div v-for="i in others" :key="i.task_id" class="rule-line">
            <el-tag size="small" effect="plain">{{ i.system.name }}</el-tag>
            {{ tableTitle(i.system.code, i.collection) }} 按 <code>{{ i.record_key_field }}</code> 认：先查叫法对照，查不到再按下面的规则
            <span v-if="i.columns.length" class="dim">；同一个{{ pl.object_type.display_name }}有多行时，各行取值一致才写入，不一致记为错误数据</span>
          </div>
          <div v-if="others.length" class="rules">
            <template v-if="!identityEditing">
              <ul v-if="identityText.length">
                <li v-for="(t, k) in identityText" :key="k">{{ t }}</li>
              </ul>
              <div v-else class="dim">还没设规则：认不出的行都会进「不匹配数据」，由人来认。</div>
              <a href="#" class="link" @click.prevent="identityEditing = true">修改规则</a>
            </template>
            <el-form v-else label-width="96px" class="rule-form">
              <el-form-item label="相同即认定">
                <div class="rf-col">
                  <div v-for="(r, k) in identityForm.strong" :key="k" class="rf-row">
                    <el-input v-model="r.field" placeholder="对方表里的列名" style="width: 180px" />
                    <span class="dim">＝</span>
                    <el-select v-model="r.prop" placeholder="本对象的字段" filterable style="width: 180px">
                      <el-option v-for="p in props" :key="p.id" :label="p.displayName" :value="p.apiName" />
                    </el-select>
                    <el-button link type="danger" @click="identityForm.strong.splice(k, 1)">删除</el-button>
                  </div>
                  <el-button size="small" @click="identityForm.strong.push({ prop: '', field: '' })">加一条</el-button>
                </div>
              </el-form-item>
              <el-form-item label="相似交人认">
                <div class="rf-row">
                  <el-input v-model="identityForm.fuzzy.field" placeholder="对方表里的列名" style="width: 180px" />
                  <span class="dim">≈</span>
                  <el-select v-model="identityForm.fuzzy.prop" placeholder="本对象的字段" filterable clearable style="width: 180px">
                    <el-option v-for="p in props" :key="p.id" :label="p.displayName" :value="p.apiName" />
                  </el-select>
                  <span class="dim nowrap">相似度 ≥</span>
                  <el-input-number v-model="identityForm.fuzzy.threshold" :min="0.1" :max="1" :step="0.05" size="small" />
                </div>
              </el-form-item>
              <el-form-item>
                <el-button type="primary" size="small" :loading="identitySaving" @click="saveIdentity">保存</el-button>
                <el-button size="small" @click="identityEditing = false; syncIdentityForm()">取消</el-button>
              </el-form-item>
            </el-form>
          </div>
        </template>
      </section>

      <!-- ④ 合并结果 -->
      <section class="step">
        <div class="step-head"><span class="no">4</span><span class="step-title">合并结果</span><span class="step-sub">一行一个{{ pl.object_type.display_name }}（前 10 行）</span></div>
        <div v-if="!pl.preview.rows.length" class="dim">还没有数据：启用业务对象后点「运行这条管道」。</div>
        <div v-else class="grid-wrap">
          <table class="grid">
            <thead>
              <tr>
                <th>
                  <div>编号 <span class="pk-tag">主键</span></div>
                  <div v-if="main" class="th-src">{{ tableTitle(main.system.code, main.collection) }} · {{ pl.key.field }}</div>
                </th>
                <th v-for="c in pl.preview.columns" :key="c.api_name">
                  <div>{{ c.display_name }}</div>
                  <div class="th-src">{{ tableTitle(c.sys_code, c.collection) }} · {{ c.source_field }}</div>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in pl.preview.rows" :key="r.ontology_id">
                <td class="mono">{{ r.ontology_id }}</td>
                <td v-for="c in pl.preview.columns" :key="c.api_name">{{ cell(r.values[c.api_name]) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </main>

    <!-- 加一张表 -->
    <el-dialog v-model="inputDialog" :title="main ? '加一张输入表' : '加主表'" width="480px">
      <el-form label-width="110px">
        <el-form-item label="来源系统">
          <el-select v-model="inputForm.sourceSystemId" style="width: 100%" @change="onInputSystem">
            <el-option v-for="s in meta.sourceSystems" :key="s.id" :label="s.name" :value="s.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="哪张表">
          <el-select v-model="inputForm.collection" style="width: 100%" @change="inputForm.keyField = ''">
            <el-option v-for="c in collections" :key="c.name" :label="`${tableTitle(meta.sourceSystems.find((s) => s.id === inputForm.sourceSystemId)?.code, c.name)}（${c.total} 行）`" :value="c.name" />
          </el-select>
        </el-form-item>
        <el-form-item :label="main ? '用哪一列认人' : '哪一列是编号'">
          <el-select v-model="inputForm.keyField" filterable style="width: 100%">
            <el-option v-for="f in inputFields" :key="f" :label="f" :value="f" />
          </el-select>
          <div class="dim small">{{ main ? '这一列的值用来认出这一行是哪个对象（先查叫法对照，再按认人规则）' : '这张表会成为主表，这一列的值就是对象编号' }}</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="inputDialog = false">取消</el-button>
        <el-button type="primary" :disabled="!inputForm.keyField" @click="saveInput">加入</el-button>
      </template>
    </el-dialog>

    <!-- 一列的写入规则 -->
    <el-dialog v-model="ruleDialog" :title="ruleForm.col ? `${ruleForm.col.source_field} → ${ruleForm.col.display_name}` : ''" width="480px">
      <el-form v-if="ruleForm.col" label-width="90px">
        <el-form-item label="来自">{{ tableTitle(ruleForm.input.system.code, ruleForm.input.collection) }} · {{ ruleForm.col.source_field }}</el-form-item>
        <el-form-item label="类型">
          <el-select v-model="ruleForm.dataType" style="width: 100%">
            <el-option v-for="(t, k) in TYPE_TEXT" :key="k" :label="t" :value="k" />
          </el-select>
          <div class="dim small">定好这一列在合并结果里的类型；源数据转不成这个类型时记为错误数据</div>
        </el-form-item>
        <el-form-item v-if="NUMERIC.includes(ruleForm.dataType)" label="剥掉单位">
          <el-input v-model="ruleForm.units" placeholder="如 h, 元（多个用逗号分隔）" />
        </el-form-item>
        <el-form-item v-if="ruleForm.dataType === 'DATE'" label="日期格式">
          <el-input v-model="ruleForm.dateFormat" placeholder="不填自动识别常见写法；特殊写法填如 dd-MM-yyyy" />
        </el-form-item>
        <el-form-item label="必填">
          <el-switch v-model="ruleForm.required" />
          <span class="dim small sw-hint">为空时记为错误数据</span>
        </el-form-item>
        <el-form-item v-if="ruleForm.dataType === 'STRING'" label="限定取值">
          <el-switch v-model="ruleForm.onlyKnown" />
          <span class="dim small sw-hint">打开后只接受码表里的值，码表外的不写入、记为错误数据</span>
          <div v-if="ruleForm.onlyKnown" class="dim small">
            <template v-if="ruleForm.col.codes">码表现有 {{ ruleForm.col.codes }} 个码，每个码代表什么在<router-link :to="ontologyLink" class="link">业务对象</router-link>里维护</template>
            <span v-else class="warn">码表还是空的，打开后所有值都会被拦下；先在<router-link :to="ontologyLink" class="link">业务对象</router-link>里配好码表</span>
          </div>
        </el-form-item>
        <el-form-item v-if="ruleForm.col.value_type" label="值类型">
          <span class="dim">按「{{ ruleForm.col.value_type }}」校验，不符合的记为错误数据；在业务对象里维护</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="ruleDialog = false">取消</el-button>
        <el-button type="primary" :loading="ruleSaving" @click="saveRule">保存</el-button>
      </template>
    </el-dialog>

    <!-- 取一列 -->
    <el-dialog v-model="colDialog" title="取一列" width="440px">
      <el-form v-if="colForm.input" label-width="90px">
        <el-form-item label="从哪张表">{{ tableTitle(colForm.input.system.code, colForm.input.collection) }}</el-form-item>
        <el-form-item label="哪一列">
          <el-select v-model="colForm.sourceField" filterable style="width: 100%" @change="onColField">
            <el-option v-for="f in colFields" :key="f" :label="colLabel(colForm.input.system.code, colForm.input.collection, f) ? `${f}（${colLabel(colForm.input.system.code, colForm.input.collection, f)}）` : f" :value="f" />
          </el-select>
        </el-form-item>
        <el-form-item label="叫什么">
          <el-input v-model="colForm.displayName" placeholder="在业务对象上的字段名" />
        </el-form-item>
        <el-form-item label="类型">
          <el-select v-model="colForm.dataType" style="width: 100%">
            <el-option v-for="(t, k) in TYPE_TEXT" :key="k" :label="t" :value="k" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="colDialog = false">取消</el-button>
        <el-button type="primary" @click="saveColumn">加入</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.pl-page {
  display: grid;
  grid-template-columns: 220px 1fr;
  gap: var(--space-4);
  align-items: start;
}
.pl-list,
.pl-main {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
}
.pl-list {
  padding: var(--space-3);
}
.pl-list-title {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  padding: 0 var(--space-2) var(--space-2);
}
.pl-item {
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  cursor: pointer;
}
.pl-item:hover {
  background: var(--bg-hover);
}
.pl-item.active {
  background: var(--bg-selected);
}
.pl-name {
  font-weight: var(--fw-medium);
  color: var(--c-text-strong);
}
.pl-meta {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.warn {
  color: var(--c-warning);
}
.pl-main {
  padding: var(--space-4) var(--space-5);
  min-width: 0;
}
.pl-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.pl-title {
  font-size: 17px;
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.pl-counts {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.pl-counts a {
  color: var(--c-warning);
  text-decoration: none;
}
.run-btn {
  margin-left: auto;
}
.step {
  margin-top: var(--space-5);
}
.step-head {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}
.no {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--c-accent);
  color: var(--c-text-on-accent);
  font-size: 12px;
  font-weight: var(--fw-semibold);
}
.step-title {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.step-sub {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.inputs {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}
.input-card {
  min-width: 220px;
  padding: var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
}
.input-card.main {
  border-color: var(--c-accent);
}
.ic-top {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ic-sub,
.ic-run {
  margin-top: 4px;
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.add-card {
  display: flex;
  align-items: center;
  padding: var(--space-3) var(--space-4);
  border: 1px dashed var(--border-base);
  border-radius: var(--radius-md);
  color: var(--c-text-muted);
  text-decoration: none;
  font-size: var(--fs-sm);
}
.add-card:hover {
  border-color: var(--c-accent);
  color: var(--c-accent);
}
.x {
  margin-left: auto;
  color: var(--c-text-faint);
  text-decoration: none;
}
.rule-line {
  font-size: var(--fs-sm);
  line-height: 2;
}
.rule-line .el-tag {
  margin-right: 6px;
}
.rules {
  margin-top: var(--space-2);
  padding: var(--space-3) var(--space-4);
  background: var(--bg-sunken);
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
}
.rules ul {
  margin: 0 0 4px;
  padding-left: 18px;
  line-height: 1.9;
}
.rule-form {
  margin-top: var(--space-2);
}
.rf-col {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  align-items: flex-start;
}
.rf-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.cols-row {
  display: flex;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--border-soft);
}
.cols-table {
  flex: 0 0 150px;
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
}
.cols {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-sm);
}
.col-chip {
  padding: 0 8px;
  border-radius: 10px;
  background: var(--bg-sunken);
  line-height: 24px;
}
.pk-chip {
  background: var(--c-accent-fill);
}
.pk-tag {
  display: inline-block;
  margin-left: 4px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--c-accent);
  color: var(--c-text-on-accent);
  font-size: 11px;
  line-height: 16px;
  font-weight: var(--fw-medium);
}
.col-chip.clickable {
  cursor: pointer;
}
.col-chip.clickable:hover {
  background: var(--bg-hover);
}
.rule-sum {
  margin-left: 4px;
  font-size: 11px;
  color: var(--c-text-faint);
}
.sw-hint {
  margin-left: var(--space-2);
}
.col-chip .x {
  margin-left: 4px;
}
.grid-wrap {
  overflow-x: auto;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
}
.grid {
  border-collapse: collapse;
  font-size: var(--fs-sm);
  white-space: nowrap;
}
.grid th,
.grid td {
  padding: 6px 12px;
  border-bottom: 1px solid var(--border-soft);
  text-align: left;
}
.grid th {
  background: var(--bg-sunken);
  font-weight: var(--fw-medium);
}
.th-src {
  font-size: 11px;
  font-weight: normal;
  color: var(--c-text-faint);
}
.mono,
code {
  font-family: var(--font-mono);
  font-size: 12px;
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
  font-size: var(--fs-sm);
}
.nowrap {
  white-space: nowrap;
}
.err {
  color: var(--c-danger);
}
</style>
