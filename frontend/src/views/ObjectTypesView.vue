<script setup>
import ModelingView from './ModelingView.vue'

/**
 * 场景包的业务对象（2026-11-24 起不单列侧栏菜单，从「场景信息 → 查看业务对象」进入）。
 */
defineProps({ code: { type: String, required: true } })
</script>

<template>
  <div class="back-bar">
    <router-link :to="`/scenarios/${code}`" class="back">← 返回场景信息</router-link>
  </div>
  <ModelingView />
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
