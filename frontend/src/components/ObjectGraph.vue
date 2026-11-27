<script setup>
import { computed, ref } from 'vue'

/**
 * 业务对象关系图（2026-11-27）：节点 = 业务对象，连线 = 关联（从存外键的一方指向被指向的一方）。
 * 按关联方向分层：被指向的放右边，指向别人的放左边；互不相连的几组上下分开排。
 * 悬停节点高亮它的关联并显示关联名；点节点打开这个业务对象。
 */
const props = defineProps({
  types: { type: Array, default: () => [] }, // meta.objectTypes
  links: { type: Array, default: () => [] }, // linkDef
})
const emit = defineEmits(['select'])

const NODE_W = 128
const NODE_H = 36
const COL_GAP = 150
const ROW_GAP = 22
const GROUP_GAP = 40
const PAD = 24

const layout = computed(() => {
  const ids = props.types.map((t) => t.id)
  const idSet = new Set(ids)
  const edges = props.links.filter((l) => idSet.has(l.fromObjectTypeId) && idSet.has(l.toObjectTypeId))
  const out = new Map(ids.map((id) => [id, []]))
  const nb = new Map(ids.map((id) => [id, new Set()]))
  for (const e of edges) {
    if (e.fromObjectTypeId === e.toObjectTypeId) continue
    out.get(e.fromObjectTypeId).push(e.toObjectTypeId)
    nb.get(e.fromObjectTypeId).add(e.toObjectTypeId)
    nb.get(e.toObjectTypeId).add(e.fromObjectTypeId)
  }

  // 层级 = 沿关联方向能走的最长步数（被指向的终点为 0）
  const rank = new Map()
  const rankOf = (id, stack = new Set()) => {
    if (rank.has(id)) return rank.get(id)
    if (stack.has(id)) return 0
    stack.add(id)
    const r = Math.max(-1, ...out.get(id).map((t) => rankOf(t, stack))) + 1
    stack.delete(id)
    rank.set(id, r)
    return r
  }
  ids.forEach((id) => rankOf(id))

  // 连通的一组算一块，块之间上下排
  const seen = new Set()
  const groups = []
  for (const id of ids) {
    if (seen.has(id)) continue
    const g = []
    const q = [id]
    seen.add(id)
    while (q.length) {
      const x = q.shift()
      g.push(x)
      for (const y of nb.get(x)) if (!seen.has(y)) (seen.add(y), q.push(y))
    }
    groups.push(g)
  }
  // 有关联的组在前、大的在前；没有任何关联的对象合成最后一组排成一列
  const lone = groups.filter((g) => g.length === 1 && !edges.some((e) => e.fromObjectTypeId === g[0] || e.toObjectTypeId === g[0])).flat()
  const linked = groups.filter((g) => !(g.length === 1 && lone.includes(g[0]))).sort((a, b) => b.length - a.length)

  const pos = new Map()
  let top = PAD
  let width = 0
  const place = (members) => {
    const maxRank = Math.max(...members.map((id) => rank.get(id)))
    const cols = Array.from({ length: maxRank + 1 }, () => [])
    for (const id of members) cols[maxRank - rank.get(id)].push(id)
    // 从右往左按邻居的平均位置排序，减少交叉
    const order = new Map()
    cols[cols.length - 1].forEach((id, i) => order.set(id, i))
    for (let c = cols.length - 2; c >= 0; c--) {
      const avg = (id) => {
        const ys = [...nb.get(id)].filter((x) => order.has(x)).map((x) => order.get(x))
        return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0
      }
      cols[c].sort((a, b) => avg(a) - avg(b))
      cols[c].forEach((id, i) => order.set(id, i))
    }
    const tallest = Math.max(...cols.map((c) => c.length))
    const h = tallest * NODE_H + (tallest - 1) * ROW_GAP
    cols.forEach((col, c) => {
      const colH = col.length * NODE_H + (col.length - 1) * ROW_GAP
      col.forEach((id, i) => pos.set(id, { x: PAD + c * (NODE_W + COL_GAP), y: top + (h - colH) / 2 + i * (NODE_H + ROW_GAP) }))
    })
    width = Math.max(width, PAD * 2 + cols.length * NODE_W + (cols.length - 1) * COL_GAP)
    top += h + GROUP_GAP
  }
  linked.forEach(place)
  if (lone.length) {
    lone.forEach((id, i) => pos.set(id, { x: PAD + (i % 4) * (NODE_W + 24), y: top + Math.floor(i / 4) * (NODE_H + ROW_GAP) }))
    width = Math.max(width, PAD * 2 + Math.min(lone.length, 4) * (NODE_W + 24))
    top += Math.ceil(lone.length / 4) * (NODE_H + ROW_GAP) + GROUP_GAP - ROW_GAP
  }

  const nodes = props.types.filter((t) => pos.has(t.id)).map((t) => ({ ...pos.get(t.id), id: t.id, name: t.displayName, draft: t.status !== 'ACTIVE' }))
  const lines = edges.map((e) => {
    const a = pos.get(e.fromObjectTypeId)
    const b = pos.get(e.toObjectTypeId)
    const label = e.displayName || ''
    if (e.fromObjectTypeId === e.toObjectTypeId) {
      const x = a.x + NODE_W / 2
      return { id: e.id, from: e.fromObjectTypeId, to: e.toObjectTypeId, label, d: `M ${x - 18} ${a.y} C ${x - 30} ${a.y - 40}, ${x + 30} ${a.y - 40}, ${x + 18} ${a.y}`, lx: x, ly: a.y - 34 }
    }
    const x1 = a.x + NODE_W
    const y1 = a.y + NODE_H / 2
    const x2 = b.x
    const y2 = b.y + NODE_H / 2
    const dx = Math.max(40, (x2 - x1) / 2)
    // 关联名放在曲线 30% 处：汇到同一个对象的几条线在起点一侧是分开的，名字不会叠在一起
    const t = 0.3
    const bz = (p0, p1, p2, p3) => (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3
    return { id: e.id, from: e.fromObjectTypeId, to: e.toObjectTypeId, label, d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`, lx: bz(x1, x1 + dx, x2 - dx, x2), ly: bz(y1, y1, y2, y2) - 6 }
  })
  return { nodes, lines, width, height: top - GROUP_GAP + PAD }
})

const hover = ref(null)
const touches = (l) => hover.value != null && (l.from === hover.value || l.to === hover.value)
const near = computed(() => {
  if (hover.value == null) return null
  const s = new Set([hover.value])
  for (const l of layout.value.lines) if (touches(l)) (s.add(l.from), s.add(l.to))
  return s
})
</script>

<template>
  <div class="graph-wrap">
    <svg :width="layout.width" :height="layout.height" class="graph">
      <defs>
        <marker id="og-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" class="arrow" />
        </marker>
        <marker id="og-arrow-on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" class="arrow on" />
        </marker>
      </defs>
      <g v-for="l in layout.lines" :key="l.id">
        <path :d="l.d" class="edge" :class="{ on: touches(l), off: hover != null && !touches(l) }" :marker-end="touches(l) ? 'url(#og-arrow-on)' : 'url(#og-arrow)'" />
      </g>
      <g
        v-for="n in layout.nodes"
        :key="n.id"
        class="node"
        :class="{ off: near && !near.has(n.id), draft: n.draft }"
        :transform="`translate(${n.x}, ${n.y})`"
        @mouseenter="hover = n.id"
        @mouseleave="hover = null"
        @click="emit('select', n.id)"
      >
        <rect :width="NODE_W" :height="NODE_H" rx="6" />
        <text :x="NODE_W / 2" :y="NODE_H / 2" dominant-baseline="central" text-anchor="middle">{{ n.name }}</text>
      </g>
      <g v-for="l in layout.lines.filter(touches)" :key="'t' + l.id">
        <text :x="l.lx" :y="l.ly" text-anchor="middle" class="edge-label">{{ l.label }}</text>
      </g>
    </svg>
  </div>
</template>

<style scoped>
.graph-wrap {
  overflow-x: auto;
}
.graph {
  display: block;
  margin: 0 auto;
}
.edge {
  fill: none;
  stroke: var(--border-strong);
  stroke-width: 1.4;
  transition: opacity 0.15s;
}
.edge.on {
  stroke: var(--c-accent);
  stroke-width: 2;
}
.edge.off {
  opacity: 0.25;
}
.arrow {
  fill: var(--border-strong);
}
.arrow.on {
  fill: var(--c-accent);
}
.node {
  cursor: pointer;
  transition: opacity 0.15s;
}
.node rect {
  fill: var(--bg-surface);
  stroke: var(--c-accent);
  stroke-width: 1.4;
}
.node.draft rect {
  stroke: var(--border-strong);
  stroke-dasharray: 4 3;
}
.node:hover rect {
  fill: var(--c-accent-soft);
}
.node.off {
  opacity: 0.35;
}
.node text {
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  fill: var(--c-text-strong);
}
.edge-label {
  font-size: var(--fs-xs);
  fill: var(--c-accent);
  paint-order: stroke;
  stroke: var(--bg-surface);
  stroke-width: 4px;
}
</style>
