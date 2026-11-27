<script setup>
import { computed } from 'vue'
import { MODE_TAG, MODE_TEXT } from '../../utils/format'

/**
 * 字段类别标签（数据管道 / 实时获取 / 自动计算 / 函数算出），全站只用这一个。
 * stored：管道里按同一行算好存下的公式，归「数据管道」。
 */
const props = defineProps({
  mode: { type: String, required: true },
  stored: { type: Boolean, default: false },
})
const kind = computed(() => (props.mode === 'DERIVED' && props.stored ? 'MATERIALIZED' : props.mode))
</script>

<template>
  <el-tag size="small" :type="MODE_TAG[kind] || 'info'" class="field-kind-tag">{{ MODE_TEXT[kind] || kind }}</el-tag>
</template>
