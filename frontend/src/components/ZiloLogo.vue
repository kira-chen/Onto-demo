<script setup>
/**
 * Zilo本体空间 · Logo（2026-10-20）
 *
 * 标志：圆角方块（空间）里，用四个节点、三条连线画出字母 Z——
 * 上边、对角、下边三条边串起四个对象节点，既是 Zilo 的首字母，也是「对象 + 关系」的本体图。
 * 颜色走设计令牌（--c-accent / --c-text-on-accent），深浅主题自动适配。
 * 网站图标是同一图形的定色版本：public/favicon.svg。
 */
defineProps({
  /** 标志边长（px） */
  size: { type: Number, default: 30 },
  /** 是否带文字（Zilo + 本体空间） */
  wordmark: { type: Boolean, default: true },
  /** 文字下方的一句话说明，留空则不显示 */
  tagline: { type: String, default: '' },
})
</script>

<template>
  <div class="zilo-logo">
    <svg
      class="mark"
      :width="size"
      :height="size"
      viewBox="0 0 32 32"
      role="img"
      aria-label="Zilo本体空间"
    >
      <rect width="32" height="32" rx="8" class="mark-bg" />
      <path d="M9 10.5 H23 L9 21.5 H23" class="mark-edge" />
      <circle cx="9" cy="10.5" r="2.4" class="mark-node" />
      <circle cx="23" cy="10.5" r="2.4" class="mark-node" />
      <circle cx="9" cy="21.5" r="2.4" class="mark-node" />
      <circle cx="23" cy="21.5" r="2.4" class="mark-node" />
    </svg>
    <div v-if="wordmark" class="text">
      <div class="name">
        <span class="latin">Zilo</span><span class="cn">本体空间</span>
      </div>
      <div v-if="tagline" class="tagline">{{ tagline }}</div>
    </div>
  </div>
</template>

<style scoped>
.zilo-logo {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.mark {
  flex-shrink: 0;
  display: block;
}
.mark-bg {
  fill: var(--c-accent);
}
.mark-edge {
  fill: none;
  stroke: var(--c-text-on-accent);
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.mark-node {
  fill: var(--c-text-on-accent);
}
.text {
  min-width: 0;
}
.name {
  display: flex;
  align-items: baseline;
  gap: 5px;
  white-space: nowrap;
  line-height: 1.2;
  color: var(--c-text-strong);
}
.latin {
  font-size: var(--fs-md);
  font-weight: var(--fw-bold);
  letter-spacing: 0.3px;
}
.cn {
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  color: var(--c-text-muted);
  letter-spacing: 1px;
}
.tagline {
  margin-top: 3px;
  font-size: var(--fs-xs);
  line-height: 1.45;
  color: var(--c-text-faint);
}
</style>
