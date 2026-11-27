<script setup>
/**
 * 返回链接（← 返回 xxx），全站只用这一个。
 * 给了 to 就是路由链接；没给就是按钮，点了 emit click（如逐条确认页回到列表）。
 */
defineProps({
  to: { type: [String, Object], default: null },
  label: { type: String, required: true },
})
const emit = defineEmits(['click'])
</script>

<template>
  <router-link v-if="to" :to="to" class="back-link">← {{ label }}</router-link>
  <a v-else href="#" class="back-link" @click.prevent="emit('click')">← {{ label }}</a>
</template>
