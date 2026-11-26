<script setup>
import { useRoute } from 'vue-router'
import PipelinePanel from '../components/PipelinePanel.vue'

/** 数据管道（侧栏「语义数据」）：每类业务对象的数据从哪几张表来。打开时可带 ?object=&column= 定位到某个对象、某一列 */
const route = useRoute()
</script>

<template>
  <PipelinePanel :initial-object="Number(route.query.object) || null" :initial-column="Number(route.query.column) || null" />
</template>
