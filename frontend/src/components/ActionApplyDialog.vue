<script setup>
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'

/**
 * 动作执行对话框：按动作声明出参数表单（可预填）、提示前置规则、执行后就地显示结果。
 * 对象详情页「执行动作」与待办页「采纳建议」共用；真正怎么执行由调用方的 run(params) 决定
 * （直接执行动作 / 经待办采纳），它返回单个对象的执行结果 { ok, error, created, before, after, ... }。
 */
const props = defineProps({
  modelValue: { type: Boolean, default: false },
  /** 动作声明（GET /api/action-types 的一项） */
  action: { type: Object, default: null },
  /** 作用对象的展示名，拼在标题里 */
  targetLabel: { type: String, default: '' },
  /** 预填参数（函数草稿 / 待办建议） */
  preset: { type: Object, default: () => ({}) },
  /** 有预填参数时在表单上方说明来源 */
  presetNote: { type: String, default: '' },
  /** async (params) => 单个对象的执行结果 */
  run: { type: Function, required: true },
  submitText: { type: String, default: '执行' },
})
const emit = defineEmits(['update:modelValue', 'done'])

const router = useRouter()
const form = ref({})
const running = ref(false)
const result = ref(null)

const visible = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
})

// 每次打开按声明与预填重建表单，清掉上次的结果
watch(
  () => props.modelValue,
  (open) => {
    if (!open || !props.action) return
    result.value = null
    const f = {}
    for (const p of props.action.params || []) f[p.name] = props.preset?.[p.name] == null ? '' : String(props.preset[p.name])
    form.value = f
  },
  { immediate: true }
)

/** 声明了 params_from 的参数可留空，执行时按函数建议补齐 */
const fromFunction = (name) => !!props.action?.params_from?.map?.[name]

async function submit() {
  const a = props.action
  if (!a) return
  for (const p of a.params || []) {
    const v = form.value[p.name]
    if (p.required && !fromFunction(p.name) && (v == null || String(v).trim() === '')) {
      ElMessage.warning(`请填写「${p.label || p.name}」`)
      return
    }
  }
  const params = {}
  for (const [k, v] of Object.entries(form.value)) if (v != null && String(v).trim() !== '') params[k] = v
  running.value = true
  try {
    result.value = (await props.run(params)) || null
    if (result.value?.ok) {
      ElMessage.success(result.value.created ? `已新建 ${result.value.created.object_type_display} ${result.value.created.ontology_id}` : '已执行')
      emit('done', result.value)
    }
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    running.value = false
  }
}

function diffText(e) {
  const keys = new Set([...Object.keys(e.before || {}), ...Object.keys(e.after || {})])
  return [...keys].map((k) => `${k}: ${e.before?.[k] ?? '—'} → ${e.after?.[k] ?? '—'}`).join('；')
}

function goObject(type, id) {
  visible.value = false
  router.push(`/objects/${type}/${encodeURIComponent(id)}`)
}
</script>

<template>
  <el-dialog v-model="visible" :title="action ? `${action.display_name}${targetLabel ? ' — ' + targetLabel : ''}` : ''" width="560px">
    <template v-if="action">
      <div class="act-desc">{{ action.description }}</div>
      <div v-if="presetNote" class="act-hint">{{ presetNote }}</div>
      <div v-if="action.params_from" class="act-hint">没填的参数会按函数「{{ action.params_from.function }}」的建议自动补齐。</div>
      <el-form label-position="top">
        <el-form-item v-for="p in action.params" :key="p.name">
          <template #label>
            {{ p.label || p.name }}
            <span v-if="p.required && !fromFunction(p.name)" class="req">必填</span>
            <span v-else-if="fromFunction(p.name)" class="dim-hint">可留空，按函数建议</span>
          </template>
          <el-select v-if="p.options" v-model="form[p.name]" clearable style="width: 100%">
            <el-option v-for="o in p.options" :key="o.value" :value="String(o.value)" :label="`${o.label}（${o.value}）`" />
          </el-select>
          <el-input v-else-if="p.data_type === 'DATE'" v-model="form[p.name]" placeholder="yyyy-MM-dd" />
          <el-input v-else v-model="form[p.name]" type="textarea" :autosize="{ minRows: 1, maxRows: 4 }" />
        </el-form-item>
      </el-form>
      <div v-if="action.rules?.length" class="act-rules">
        执行前会检查：
        <span v-for="(r, i) in action.rules" :key="i" class="rule">{{ r.message }}</span>
      </div>
      <div v-if="result" class="act-result" :class="{ ok: result.ok, fail: !result.ok }">
        <template v-if="result.ok">
          <div>
            <b>已执行。</b>
            <template v-if="result.created">
              新建了 {{ result.created.object_type_display }}
              <a href="#" class="obj-link" @click.prevent="goObject(result.created.object_type, result.created.ontology_id)">{{ result.created.ontology_id }}</a>
            </template>
            <template v-else>{{ diffText(result) }}</template>
          </div>
          <div v-if="result.params_from_function" class="dim-hint">
            参数由函数「{{ result.params_from_function.function }}」补齐：{{ Object.entries(result.params_from_function.picked || {}).map(([k, v]) => `${k}=${v}`).join('，') }}
          </div>
          <div class="dim-hint">回写：{{ result.writeback?.detail }}</div>
        </template>
        <template v-else><b>没有执行：</b>{{ result.error }}</template>
      </div>
    </template>
    <template #footer>
      <el-button @click="visible = false">{{ result?.ok ? '关闭' : '取消' }}</el-button>
      <el-button v-if="!result?.ok" type="primary" :loading="running" @click="submit">{{ submitText }}</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.act-desc {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  margin-bottom: var(--space-3);
  line-height: 1.6;
}
.act-hint,
.dim-hint {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  margin-bottom: var(--space-2);
}
.req {
  margin-left: 6px;
  font-size: var(--fs-xs);
  color: var(--c-warning);
}
.act-rules {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.act-rules .rule {
  display: inline-block;
  margin: 2px 6px 0 0;
  padding: 0 6px;
  background: var(--bg-sunken);
  border-radius: 3px;
}
.act-result {
  margin-top: var(--space-3);
  padding: var(--space-3);
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
}
.act-result.ok {
  background: var(--c-success-soft);
}
.act-result.fail {
  background: var(--c-danger-soft);
}
.obj-link {
  color: var(--c-accent);
  text-decoration: none;
  font-family: var(--font-mono);
  font-size: 12px;
  margin-left: 4px;
}
</style>
