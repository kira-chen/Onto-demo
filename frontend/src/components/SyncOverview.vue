<script setup>
/**
 * 同步概览（数据管道第二个页签）：每类业务对象一张卡——有多少个、各系统里的叫法认上了多少、还有几条待确认。
 * 2026-11-25 从原「不匹配数据」页顶部的统计条挪过来；「待确认」点开是「待确认解析结果」。
 */
defineProps({
  stats: { type: Array, default: () => [] },
  loading: { type: Boolean, default: false },
  /** 按对象类型 api 名统计的待确认条数 */
  pendingByType: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['open-pending'])
</script>

<template>
  <div v-loading="loading">
    <div class="stats-bar">
      <div v-for="s in stats" :key="s.object_type" class="stat-group">
        <div class="stat-title">{{ s.display_name }}</div>
        <div class="stat-nums">
          <div class="stat-item">
            <div class="stat-value">{{ s.objects }}</div>
            <div class="stat-label">个对象</div>
          </div>
          <div class="stat-item">
            <div class="stat-value">{{ s.aliases }}</div>
            <div class="stat-label">各系统里的叫法</div>
          </div>
          <div class="stat-item">
            <a
              v-if="pendingByType[s.object_type]"
              href="#"
              class="stat-value pending"
              @click.prevent="emit('open-pending', s.object_type)"
            >{{ pendingByType[s.object_type] }}</a>
            <div v-else class="stat-value">0</div>
            <div class="stat-label">条待确认</div>
          </div>
        </div>
      </div>
      <el-empty v-if="!loading && !stats.length" description="还没有业务对象" :image-size="48" />
    </div>
  </div>
</template>

<style scoped>
.stats-bar {
  display: flex;
  gap: var(--space-4);
  flex-wrap: wrap;
  min-height: 60px;
}
.stat-group {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
  min-width: 260px;
}
.stat-title {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  margin-bottom: var(--space-2);
}
.stat-nums {
  display: flex;
  gap: 22px;
}
.stat-value {
  display: block;
  font-size: 20px;
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  text-decoration: none;
}
a.stat-value.pending {
  color: var(--c-warning);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.stat-label {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
</style>
