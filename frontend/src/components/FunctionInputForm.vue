<script setup>
/**
 * 函数输入表单：按函数声明的 inputs 渲染（对象选择 / 对象集 JSON / 数字 / 日期 / 开关 / 文本）。
 * 「函数」页的执行与编辑两个模式共用；form 由父组件持有（直接写入）。
 */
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

/** 对象集的快捷预设：全部 + 该类型上有 ENUM 码表的首个字段的首个取值（通用，不写死场景） */
function objectSetPresets(inp) {
  const t = inp.object_type
  const presets = [{ label: '全部', def: { type: t } }]
  if (t === 'Equipment') {
    presets.push({ label: '关键设备', def: { type: t, filter: [{ prop: 'criticality', op: 'eq', value: 'A' }] } })
    presets.push({ label: '运行中', def: { type: t, filter: [{ prop: 'status', op: 'eq', value: '10' }] } })
  }
  return presets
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
        <el-input v-model="form[inp.name]" type="textarea" :rows="2" placeholder='对象集定义 JSON，如 {"type":"Equipment","filter":[{"prop":"criticality","op":"eq","value":"A"}]}；留空 = 全部' />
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
