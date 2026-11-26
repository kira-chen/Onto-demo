<script setup>
import { ref } from 'vue'
import { useRoute } from 'vue-router'
import ModelingView from './ModelingView.vue'
import PipelinePanel from '../components/PipelinePanel.vue'

/**
 * 业务对象（侧栏「语义数据」，2026-11-26）：
 *   字段与关联（本体映射：字段、指向、启用，见 ModelingView）
 *   数据管道（这类对象的数据从哪几张表来：输入表 → 取列与清洗 → 认人 → 合并结果，见 components/PipelinePanel.vue）。
 * 两个页签共用同一个选中对象；打开时可带 ?tab=pipeline&object=&column=。
 */
const route = useRoute()
const tab = ref(route.query.tab === 'pipeline' ? 'pipeline' : 'fields')
const objectId = ref(Number(route.query.object) || Number(route.query.objectTypeId) || null)
const column = Number(route.query.column) || null
</script>

<template>
  <el-tabs v-model="tab">
    <el-tab-pane label="字段与关联" name="fields">
      <ModelingView v-if="tab === 'fields'" :object-id="objectId" @select="(id) => (objectId = id)" />
    </el-tab-pane>
    <el-tab-pane label="数据管道" name="pipeline">
      <PipelinePanel v-if="tab === 'pipeline'" :initial-object="objectId" :initial-column="column" @select="(id) => (objectId = id)" />
    </el-tab-pane>
  </el-tabs>
</template>
