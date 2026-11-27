<script setup>
import { TYPE_STATUS_TAG, TYPE_STATUS_TEXT } from '../../utils/format'

/** 业务对象的状态标签（已启用 / 草稿），全站只用这一个 */
defineProps({ status: { type: String, default: 'DRAFT' } })
</script>

<template>
  <el-tag size="small" :type="TYPE_STATUS_TAG[status] || 'info'">{{ TYPE_STATUS_TEXT[status] || status }}</el-tag>
</template>
