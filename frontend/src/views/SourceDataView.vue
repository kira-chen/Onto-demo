<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import SourceTables from '../components/SourceTables.vue'

/**
 * 场景包源数据（2026-11-24 从「数据接入」页签移出）：从「场景信息」点「源表」或某张表进入，?table= 指定先打开哪张表。
 */
const route = useRoute()
const code = computed(() => String(route.params.code))
const initialTable = computed(() => (typeof route.query.table === 'string' ? route.query.table : ''))
</script>

<template>
  <div class="back-bar">
    <router-link :to="`/scenarios/${code}`" class="back">← 返回场景信息</router-link>
  </div>
  <SourceTables :key="code" :code="code" :initial-table="initialTable" />
</template>

<style scoped>
.back-bar {
  margin-bottom: var(--space-3);
}
.back {
  color: var(--c-accent);
  text-decoration: none;
  font-size: var(--fs-sm);
}
.back:hover {
  text-decoration: underline;
}
</style>
