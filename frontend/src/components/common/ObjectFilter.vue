<script setup>
/** 「全部业务对象」筛选（数据问题两个页签共用）：options = [{ value: api 名, label: 显示名 }] */
defineProps({
  modelValue: { type: String, default: '' },
  options: { type: Array, default: () => [] },
})
const emit = defineEmits(['update:modelValue'])
</script>

<template>
  <el-select
    :model-value="modelValue"
    size="small"
    clearable
    placeholder="全部业务对象"
    class="object-filter"
    @update:model-value="(v) => emit('update:modelValue', v || '')"
  >
    <el-option v-for="o in options" :key="o.value" :label="o.label" :value="o.value" />
  </el-select>
</template>
