<script setup>
/**
 * 函数输入表单：按函数声明的 inputs 渲染（对象选择 / 对象集 JSON / 数字 / 日期 / 开关 / 文本）。
 * 「函数」页的执行与编辑两个模式共用；form 由父组件持有（直接写入）。
 */
import { ref } from 'vue'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'

const meta = useMetaStore()
const props = defineProps({
  inputs: { type: Array, default: () => [] },
  form: { type: Object, required: true },
  objectOptions: { type: Object, default: () => ({}) },
  objectLoading: { type: Object, default: () => ({}) },
})

function inputHint(inp) {
  const parts = []
  if (inp.required) parts.push('必填')
  if (inp.description) parts.push(inp.description)
  if (inp.default != null && inp.type !== 'OBJECT_SET') parts.push(`缺省 ${inp.default}`)
  return parts.join(' · ')
}

function setPreset(inp, preset) {
  props.form[inp.name] = JSON.stringify(preset)
}

/**
 * 对象集的快捷预设：全部 + 该类型第一个带码表的 ENUM 字段的各取值（按对象模型推出，不写死场景）。
 * 码表来自属性定义，按类型缓存一次。
 */
const presetCache = ref({})
async function loadPresets(typeApi) {
  if (presetCache.value[typeApi]) return
  presetCache.value[typeApi] = [{ label: '全部', def: { type: typeApi } }]
  const t = meta.objectTypes.find((x) => x.apiName === typeApi)
  if (!t) return
  try {
    const props = await api.listProperties(t.id)
    const enumProp = props.find((p) => p.dataType === 'ENUM' && p.mode === 'MATERIALIZED' && p.transformConfig?.code_map)
    if (!enumProp) return
    const extra = Object.entries(enumProp.transformConfig.code_map)
      .slice(0, 4)
      .map(([code, label]) => ({ label: `${enumProp.displayName}=${label}`, def: { type: typeApi, filter: [{ prop: enumProp.apiName, op: 'eq', value: code }] } }))
    presetCache.value = { ...presetCache.value, [typeApi]: [...presetCache.value[typeApi], ...extra] }
  } catch {
    /* 没有就只剩「全部」 */
  }
}
function objectSetPresets(inp) {
  if (!presetCache.value[inp.object_type]) loadPresets(inp.object_type)
  return presetCache.value[inp.object_type] || [{ label: '全部', def: { type: inp.object_type } }]
}
</script>

<template>
  <el-form label-position="top" class="form">
    <el-form-item v-for="inp in inputs" :key="inp.name">
      <template #label>
        <span class="lbl">{{ inp.label }}</span>
        <span class="lbl-hint">{{ inputHint(inp) }}</span>
      </template>
      <el-select
        v-if="inp.type === 'OBJECT_ID'"
        v-model="form[inp.name]"
        filterable
        clearable
        :loading="objectLoading[inp.name]"
        :placeholder="`选一个${inp.object_type_display || inp.object_type}`"
        style="width: 420px"
      >
        <el-option v-for="o in objectOptions[inp.name] || []" :key="o.value" :value="o.value" :label="o.label">
          <span>{{ o.label }}</span>
          <code class="opt-id">{{ o.id }}</code>
        </el-option>
      </el-select>
      <div v-else-if="inp.type === 'OBJECT_SET'" class="set-input">
        <div class="presets">
          <el-tag v-for="p in objectSetPresets(inp)" :key="p.label" class="preset" effect="plain" @click="setPreset(inp, p.def)">{{ p.label }}</el-tag>
        </div>
        <el-input v-model="form[inp.name]" type="textarea" :rows="2" :placeholder="`对象集定义 JSON，如 {&quot;type&quot;:&quot;${inp.object_type}&quot;,&quot;filter&quot;:[{&quot;prop&quot;:&quot;字段&quot;,&quot;op&quot;:&quot;eq&quot;,&quot;value&quot;:&quot;原始码&quot;}]}；留空 = 全部`" />
      </div>
      <el-input-number v-else-if="inp.type === 'INT'" v-model="form[inp.name]" :step="1" :precision="0" controls-position="right" />
      <el-input-number v-else-if="inp.type === 'DECIMAL'" v-model="form[inp.name]" controls-position="right" />
      <el-date-picker v-else-if="inp.type === 'DATE'" v-model="form[inp.name]" type="date" value-format="YYYY-MM-DD" placeholder="缺省今天" clearable />
      <el-switch v-else-if="inp.type === 'BOOL'" v-model="form[inp.name]" />
      <el-input v-else v-model="form[inp.name]" style="width: 420px" />
    </el-form-item>
    <div v-if="!inputs.length" class="no-input">这个函数不需要输入</div>
  </el-form>
</template>

<style scoped>
.lbl {
  font-weight: var(--fw-medium);
}
.lbl-hint {
  margin-left: var(--space-2);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.opt-id {
  float: right;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--c-text-faint);
}
.set-input {
  width: 100%;
  max-width: 640px;
}
.presets {
  display: flex;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}
.preset {
  cursor: pointer;
}
.no-input {
  font-size: var(--fs-sm);
  color: var(--c-text-faint);
}
</style>
