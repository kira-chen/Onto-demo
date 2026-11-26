<script setup>
import { onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import QualityCheckPanel from '../components/QualityCheckPanel.vue'
import ResolveResultPanel from '../components/ResolveResultPanel.vue'
import { onSyncState } from '../local/scheduler'

/**
 * 数据问题（侧栏「语义数据」，2026-11-26 从数据管道页拆出）：
 *   待确认解析结果（认不准是哪个对象、要人确认，见 components/ResolveResultPanel.vue）
 *   数据质量检查（只报错，源系统改好后自动关闭，见 components/QualityCheckPanel.vue）。
 * 当前页签记在地址栏 ?tab=，只看某类对象记在 ?only=。
 */
const route = useRoute()
const router = useRouter()
const meta = useMetaStore()

const TABS = ['resolve', 'quality']
const tab = ref(TABS.includes(route.query.tab) ? route.query.tab : 'resolve')
watch(tab, (t) => {
  if (route.query.tab !== t) router.replace({ query: { ...route.query, tab: t } })
})
const objectFilter = ref(typeof route.query.only === 'string' ? route.query.only : '')

const candidates = ref([])
const alerts = ref([])
const loading = ref(false)

/** 只有第一次加载显示转圈；之后静默刷新，并沿用已有的记录对象，正在确认的那条上选中的对象不会丢 */
let loaded = false
async function reload() {
  if (!loaded) loading.value = true
  try {
    const [c, a] = await Promise.all([api.identityCandidates(), api.listDqAlerts('OPEN')])
    const old = new Map(candidates.value.map((x) => [x.id, x]))
    candidates.value = (c || []).map((x) => old.get(x.id) || x)
    alerts.value = a || []
    loaded = true
  } catch {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

/** 确认完一条：先从列表里拿掉（逐条确认接着看下一条） */
function onDecided(id) {
  candidates.value = candidates.value.filter((c) => c.id !== id)
}

let unsubscribe = null
onMounted(async () => {
  if (!meta.objectTypes.length) await meta.loadObjectTypes().catch(() => {})
  reload()
  let lastSeen = null
  unsubscribe = onSyncState((next) => {
    if (next.lastRunAt && next.lastRunAt !== lastSeen) {
      const first = lastSeen == null
      lastSeen = next.lastRunAt
      if (!first && (next.lastResult?.stats?.fetched ?? 0) > 0) reload()
    }
  })
})
onUnmounted(() => unsubscribe && unsubscribe())
</script>

<template>
  <el-tabs v-model="tab">
    <el-tab-pane :label="candidates.length ? `待确认解析结果（${candidates.length}）` : '待确认解析结果'" name="resolve">
      <ResolveResultPanel
        v-if="tab === 'resolve'"
        v-model:object-filter="objectFilter"
        :candidates="candidates"
        :loading="loading"
        @decided="onDecided"
        @reload="reload"
      />
    </el-tab-pane>
    <el-tab-pane :label="alerts.length ? `数据质量检查（${alerts.length}）` : '数据质量检查'" name="quality">
      <QualityCheckPanel v-if="tab === 'quality'" v-model:object-filter="objectFilter" :alerts="alerts" :loading="loading" />
    </el-tab-pane>
  </el-tabs>
</template>
