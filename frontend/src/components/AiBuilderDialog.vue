<script setup>
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import * as api from '../api'

/**
 * 场景函数 · 用一句话新建（2026-10-21 AI 试点）。
 * 使用者不用先选「函数 / 动作 / 规则」：说想要什么 → AI 拆成 计算判断 / 数据操作 / 自动提醒 的草稿，
 * 每项都已在沙箱里拿真实数据试过（不留痕）→ 勾选后一起启用。看不懂代码也能用；进阶可以改声明再试一次。
 * 函数页、动作页、规则页共用。
 */
const props = defineProps({
  modelValue: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'done'])

const router = useRouter()
const visible = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
})

const KIND_STYLE = { FUNCTION: 'k-fn', ACTION: 'k-act', AUTOMATION: 'k-rule' }

const step = ref('input') // input → review → done
const request = ref('')
const status = ref(null)
const planning = ref(false)
const result = ref(null)
const items = ref([])
const picked = ref({})
const editing = ref({})
const editText = ref({})
const dirty = ref(false)
const retrying = ref(false)
const applying = ref(false)
const created = ref([])

watch(
  () => props.modelValue,
  async (open) => {
    if (!open) return
    if (step.value === 'done') reset()
    try {
      status.value = await api.aiBuilderStatus()
    } catch {
      status.value = null
    }
  }
)

function reset() {
  step.value = 'input'
  result.value = null
  items.value = []
  picked.value = {}
  editing.value = {}
  dirty.value = false
  created.value = []
}

async function generate() {
  if (!request.value.trim()) {
    ElMessage.warning('先用一句话说说想让系统做什么')
    return
  }
  planning.value = true
  try {
    const r = await api.aiBuilderPlan(request.value.trim())
    result.value = r
    setItems(r.items)
    step.value = 'review'
  } catch {
    /* 拦截器已提示 */
  } finally {
    planning.value = false
  }
}

function setItems(list) {
  items.value = list
  picked.value = Object.fromEntries(list.map((it, i) => [i, it.check?.ok === true]))
  editing.value = {}
  editText.value = Object.fromEntries(list.map((it, i) => [i, JSON.stringify(it.decl, null, 2)]))
  dirty.value = false
}

function toggleEdit(i) {
  editing.value = { ...editing.value, [i]: !editing.value[i] }
}

/** 进阶：改了声明后重新试一遍 */
async function retry() {
  const next = []
  for (let i = 0; i < items.value.length; i++) {
    try {
      next.push({ ...items.value[i], decl: JSON.parse(editText.value[i]) })
    } catch (e) {
      ElMessage.error(`第 ${i + 1} 项的声明不是合法 JSON：${e.message}`)
      return
    }
  }
  retrying.value = true
  try {
    setItems(await api.aiBuilderTrial(next))
  } catch {
    /* 拦截器已提示 */
  } finally {
    retrying.value = false
  }
}

const chosen = computed(() => items.value.filter((_, i) => picked.value[i]))
const canApply = computed(() => chosen.value.length > 0 && chosen.value.every((it) => it.check?.ok) && !dirty.value)

async function applyAll() {
  applying.value = true
  try {
    created.value = await api.aiBuilderApply(chosen.value)
    step.value = 'done'
    ElMessage.success(`已启用 ${created.value.length} 项`)
    emit('done', created.value)
  } catch {
    /* 拦截器已提示 */
  } finally {
    applying.value = false
  }
}

function goCreated(c) {
  visible.value = false
  if (c.kind === 'FUNCTION') router.push({ path: '/functions', query: { fn: c.api_name } })
  else if (c.kind === 'ACTION') router.push({ path: '/actions', query: { action: c.api_name } })
  else router.push({ path: '/automations', query: { rule: c.api_name } })
}

const TONE_TYPE = { good: 'success', warn: 'warning', bad: 'danger', info: 'info' }
function tagOf(h, trial) {
  if (h.tone) return TONE_TYPE[h.tone] || 'info'
  const t = trial.tones?.[String(h.value)]
  return t ? TONE_TYPE[t] || 'info' : null
}

function diffText(t) {
  const keys = Object.keys({ ...(t.before || {}), ...(t.after || {}) })
  return keys.map((k) => `${k}：${t.before?.[k] ?? '—'} → ${t.after?.[k] ?? '—'}`).join('；')
}

const metaText = computed(() => {
  const m = result.value?.meta
  if (!m) return ''
  if (m.degraded) return m.fallback_reason ? `AI 调用失败（${m.fallback_reason}），已用规则引擎生成骨架` : 'AI 未配置，已用规则引擎生成骨架'
  return `由 ${m.model || m.provider} 生成 · ${(m.latency_ms / 1000).toFixed(1)} 秒 · 试跑通过 ${m.passed}/${m.total}${m.repaired ? '（已自动修正一次）' : ''}`
})
</script>

<template>
  <el-dialog v-model="visible" title="用一句话新建" width="760px" top="6vh" :close-on-click-modal="false">
    <!-- 第一步：说需求 -->
    <template v-if="step === 'input'">
      <p class="lead">
        说说想让系统帮你做什么，不用管它算「函数」「动作」还是「规则」——AI 会帮你拆好，先拿真实数据试一遍，你确认后再启用。
      </p>
      <el-input
        v-model="request"
        type="textarea"
        :autosize="{ minRows: 3, maxRows: 6 }"
        maxlength="500"
        show-word-limit
        placeholder="例如：某个指标超过多少时提醒负责人，并建议怎么处理"
        @keydown.ctrl.enter="generate"
        @keydown.meta.enter="generate"
      />
      <div v-if="status?.examples?.length" class="examples">
        <span class="dim">试试：</span>
        <a v-for="ex in status.examples" :key="ex" href="#" class="example" @click.prevent="request = ex">{{ ex }}</a>
      </div>
      <div class="kinds">
        <div class="kind-hint"><span class="kind k-fn">计算判断</span>算出结论或建议，不改数据（函数）</div>
        <div class="kind-hint"><span class="kind k-act">数据操作</span>改字段或新建记录，执行前校验并留痕（动作）</div>
        <div class="kind-hint"><span class="kind k-rule">自动提醒</span>数据变化时自动判断、生成待办（规则）</div>
      </div>
      <div v-if="status && !status.ai_ready" class="warn-line">AI 未配置，将用规则引擎按关键词生成骨架，逻辑需要自己补全。</div>
    </template>

    <!-- 第二步：看草稿 -->
    <template v-else-if="step === 'review'">
      <div class="understand">
        <span class="dim">AI 的理解：</span>{{ result.understanding || result.request }}
        <a href="#" class="link" @click.prevent="step = 'input'">改需求</a>
      </div>
      <el-empty v-if="!items.length" description="AI 没有拆出可以新建的内容，换个说法试试" :image-size="60" />
      <div v-for="(it, i) in items" :key="i" class="item" :class="{ bad: !it.check?.ok }">
        <div class="item-head">
          <el-checkbox v-model="picked[i]" :disabled="!it.check?.ok" />
          <span class="kind" :class="KIND_STYLE[it.kind]">{{ it.kind_text }}</span>
          <span class="item-name">{{ it.decl.display_name }}</span>
          <code class="api">{{ it.kind_tech }} · {{ it.decl.api_name }}</code>
        </div>
        <div class="item-summary">{{ it.summary }}</div>
        <div v-if="it.why" class="dim small">为什么归这一类：{{ it.why }}</div>

        <div v-if="!it.check?.ok" class="check fail">{{ it.check?.stage || '校验' }}没通过：{{ it.check?.error }}</div>
        <div v-else class="check ok">
          <template v-if="it.check.trial?.skipped">已通过校验；{{ it.check.trial.note }}</template>
          <template v-else-if="it.kind === 'FUNCTION'">
            <div>拿真实数据试跑：{{ it.check.trial.summary }}</div>
            <div v-if="it.check.trial.headline?.length" class="chips">
              <span v-for="h in it.check.trial.headline" :key="h.label" class="chip">
                <span class="dim">{{ h.label }}</span>
                <el-tag v-if="tagOf(h, it.check.trial)" size="small" :type="tagOf(h, it.check.trial)" effect="plain">{{ h.value }}</el-tag>
                <b v-else>{{ h.value }}</b>
              </span>
            </div>
          </template>
          <template v-else-if="it.kind === 'ACTION'">
            在「{{ it.check.trial.target }}」上试执行：
            <template v-if="it.check.trial.ok">
              <template v-if="it.check.trial.created">会新建 {{ it.check.trial.created.object_type_display }}</template>
              <template v-else>{{ diffText(it.check.trial) }}</template>
            </template>
            <template v-else>被前置规则拦下（{{ it.check.trial.error }}），声明本身没问题</template>
            <span class="dim">（试执行不会真的改数据）</span>
          </template>
          <template v-else>
            现在 {{ it.check.trial.total }} 个{{ it.check.trial.object_type_display }}里有 <b>{{ it.check.trial.matched }}</b> 个满足条件<template v-if="it.check.trial.samples?.length">，如 {{ it.check.trial.samples.map((s) => s.display).join('、') }}</template>
            <span class="dim">（触发方式：{{ it.check.trial.trigger_text }}<template v-if="it.check.trial.trigger_type === 'OBJECT_ADDED'">，只对以后新出现的生效</template><template v-else-if="it.check.trial.trigger_type === 'PROPERTY_CHANGED'">，只在字段以后发生变化时生效</template>）</span>
          </template>
        </div>

        <a href="#" class="link small" @click.prevent="toggleEdit(i)">{{ editing[i] ? '收起' : '进阶：查看 / 修改声明' }}</a>
        <el-input
          v-if="editing[i]"
          v-model="editText[i]"
          type="textarea"
          class="code"
          :autosize="{ minRows: 6, maxRows: 18 }"
          @input="dirty = true"
        />
      </div>

      <div v-if="result.notes?.length" class="notes">
        <div class="dim small">需要你确认的地方</div>
        <ul>
          <li v-for="(n, i) in result.notes" :key="i">{{ n }}</li>
        </ul>
      </div>
      <div class="meta dim small">{{ metaText }}</div>
    </template>

    <!-- 第三步：完成 -->
    <template v-else>
      <el-result icon="success" title="已启用" sub-title="点下面的名字去看看">
        <template #extra>
          <div v-for="c in created" :key="c.api_name" class="done-row">
            <span class="kind" :class="KIND_STYLE[c.kind]">{{ c.kind_text }}</span>
            <a href="#" class="link" @click.prevent="goCreated(c)">{{ c.display_name }}</a>
          </div>
        </template>
      </el-result>
    </template>

    <template #footer>
      <template v-if="step === 'input'">
        <span v-if="planning" class="dim small wait">AI 正在理解需求、生成草稿并拿真实数据试跑，通常 10~40 秒…</span>
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="planning" @click="generate">交给 AI</el-button>
      </template>
      <template v-else-if="step === 'review'">
        <el-button @click="step = 'input'">改需求</el-button>
        <el-button v-if="dirty" :loading="retrying" @click="retry">按修改重新试一遍</el-button>
        <el-button type="primary" :disabled="!canApply" :loading="applying" @click="applyAll">启用选中的 {{ chosen.length }} 项</el-button>
      </template>
      <el-button v-else type="primary" @click="visible = false">完成</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.lead {
  margin: 0 0 var(--space-3);
  color: var(--c-text-muted);
  font-size: var(--fs-sm);
  line-height: 1.7;
}
.examples {
  margin-top: var(--space-3);
  display: flex;
  flex-wrap: wrap;
  gap: 6px var(--space-2);
  font-size: var(--fs-xs);
}
.example {
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--bg-sunken);
  color: var(--c-text);
  text-decoration: none;
}
.example:hover {
  background: var(--bg-hover);
  color: var(--c-accent);
}
.kinds {
  margin-top: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.kind {
  display: inline-block;
  margin-right: 8px;
  padding: 0 6px;
  border-radius: 3px;
  font-size: 11px;
  line-height: 18px;
  font-weight: var(--fw-medium);
}
.k-fn {
  background: var(--c-accent-soft);
  color: var(--c-success);
}
.k-act {
  background: var(--c-warning-soft);
  color: var(--c-warning);
}
.k-rule {
  background: var(--c-danger-soft);
  color: var(--c-danger);
}
.warn-line {
  margin-top: var(--space-3);
  font-size: var(--fs-xs);
  color: var(--c-warning);
}
.understand {
  margin-bottom: var(--space-3);
  font-size: var(--fs-sm);
  line-height: 1.7;
}
.item {
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
  margin-bottom: var(--space-3);
}
.item.bad {
  border-color: var(--c-danger);
}
.item-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.item-name {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.api {
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--c-text-faint);
}
.item-summary {
  margin: 6px 0 2px;
  font-size: var(--fs-sm);
  color: var(--c-text);
}
.check {
  margin: var(--space-2) 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
  line-height: 1.6;
}
.check.ok {
  background: var(--c-success-soft);
}
.check.fail {
  background: var(--c-danger-soft);
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px var(--space-4);
  margin-top: 4px;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.code :deep(textarea) {
  margin-top: var(--space-2);
  font-family: var(--font-mono);
  font-size: 12px;
}
.notes {
  font-size: var(--fs-sm);
}
.notes ul {
  margin: 4px 0 0;
  padding-left: 18px;
  line-height: 1.7;
}
.meta {
  margin-top: var(--space-3);
}
.done-row {
  margin: 4px 0;
}
.link {
  color: var(--c-accent);
  text-decoration: none;
  margin-left: 6px;
}
.small {
  font-size: var(--fs-xs);
}
.dim {
  color: var(--c-text-faint);
}
.wait {
  margin-right: var(--space-3);
}
</style>
