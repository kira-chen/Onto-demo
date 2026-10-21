<script setup>
/**
 * 场景包入口页（2026-10-20）：访问系统先看到这里——卡片列出全部场景包，点一个进入。
 * 进入后才出现左侧导航，后续所有配置都在这个场景包里完成（只做过滤显示，不做数据隔离）。
 * 本页不带侧栏；进入后默认落在「场景信息」（装入 / 清空 / AI 建模），源数据在「数据接入 · 源数据」。暂不支持新建场景包。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { useScenarioStore } from '../stores/scenario'
import ThemeToggle from '../components/ThemeToggle.vue'
import ZiloLogo from '../components/ZiloLogo.vue'
import { ArrowLeft, ArrowRight } from '@element-plus/icons-vue'

const router = useRouter()
const meta = useMetaStore()
const current = useScenarioStore()

const scenarios = ref([])
const loading = ref(false)

async function load() {
  loading.value = true
  try {
    const list = (await api.listScenarios()) || []
    // 自带的在前，后加的按加入顺序往后平铺
    scenarios.value = [...list.filter((x) => x.origin === 'BUILTIN'), ...list.filter((x) => x.origin !== 'BUILTIN')]
    anchorToLastEntered()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

const total = computed(() => scenarios.value.length)

// ---- 单行平铺 + 超出一页时左右切换 ----
/** 卡片宽度与间距要和样式里一致；一页最多放 3 张，窗口窄时按实际可放下的张数，至少 1 张 */
const CARD_W = 340
const GAP = 16
const MAX_PER_PAGE = 3
const viewport = ref(null)
const perPage = ref(MAX_PER_PAGE)
const page = ref(0)
const dir = ref('next')
const pages = computed(() => Math.max(1, Math.ceil(total.value / perPage.value)))
const paged = computed(() => pages.value > 1)
const visible = computed(() => scenarios.value.slice(page.value * perPage.value, (page.value + 1) * perPage.value))

/**
 * 打开时停在「上次进入」的场景包所在那一页。每页张数要等量出宽度才确定，
 * 所以张数变化时重新定位一次；用户自己翻过页之后就不再自动跳。
 */
let userPaged = false
function anchorToLastEntered() {
  if (userPaged) return
  const i = scenarios.value.findIndex((x) => x.code === current.current)
  page.value = i < 0 ? 0 : Math.floor(i / perPage.value)
}
watch(perPage, anchorToLastEntered)

function go(p) {
  if (p < 0 || p >= pages.value || p === page.value) return
  userPaged = true
  dir.value = p > page.value ? 'next' : 'prev'
  page.value = p
}
// 窗口变宽变窄、场景包增减后，页码不越界
watch([perPage, total], () => {
  if (page.value > pages.value - 1) page.value = pages.value - 1
})

function onKey(e) {
  if (!paged.value || e.target?.closest?.('input, textarea, [contenteditable]')) return
  if (e.key === 'ArrowLeft') go(page.value - 1)
  if (e.key === 'ArrowRight') go(page.value + 1)
}

let resizeObs = null
onMounted(async () => {
  await nextTick()
  if (viewport.value && typeof ResizeObserver !== 'undefined') {
    resizeObs = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width
      perPage.value = Math.max(1, Math.min(MAX_PER_PAGE, Math.floor((w + GAP) / (CARD_W + GAP))))
    })
    resizeObs.observe(viewport.value)
  }
  window.addEventListener('keydown', onKey)
  load()
})
onUnmounted(() => {
  resizeObs?.disconnect()
  window.removeEventListener('keydown', onKey)
})

/** 进入：设为当前场景包，默认落在它的「场景信息」 */
async function enter(row) {
  current.setCurrent(row.code)
  await Promise.all([meta.loadAll().catch(() => {}), current.loadList().catch(() => {})])
  meta.bump()
  router.push(`/scenarios/${row.code}`)
}

/** 卡片左上角的字标：取名称第一个字 */
const glyph = (row) => String(row.name || row.code || '?').trim().charAt(0)
</script>

<template>
  <div class="portal">
    <!-- 入口页只有「选场景包」这一个操作：不分标题栏，整页一个居中的构图 -->
    <div class="theme"><ThemeToggle /></div>

    <main class="stage">
      <section class="hero">
        <ZiloLogo :size="56" :wordmark="false" />
        <h1 class="product"><span class="latin">Zilo</span><span class="cn">本体空间</span></h1>
        <p class="tagline">把各系统的数据，组织成可信的业务对象</p>
      </section>

      <section class="pick">
        <div class="pick-head">
          <span class="pick-title">选择一个场景包进入</span>
          <span v-if="total" class="pick-count">共 {{ total }} 个</span>
        </div>

        <div class="carousel" :class="{ paged }">
          <button
            class="arrow"
            type="button"
            aria-label="上一页"
            :disabled="page === 0"
            @click="go(page - 1)"
          >
            <el-icon><ArrowLeft /></el-icon>
          </button>

          <div ref="viewport" v-loading="loading" class="viewport">
            <transition :name="`slide-${dir}`" mode="out-in">
              <div :key="page" class="track">
              <div
                v-for="row in visible"
                :key="row.code"
                class="card"
                :class="{ last: row.code === current.current }"
                role="button"
                tabindex="0"
                @click="enter(row)"
                @keydown.enter="enter(row)"
              >
                <div class="card-top">
                  <div class="glyph">{{ glyph(row) }}</div>
                  <div class="title-block">
                    <div class="name">{{ row.name }}</div>
                    <div class="sub">
                      <code>{{ row.code }}</code>
                      <span>· {{ row.origin === 'BUILTIN' ? '自带' : '导入的' }}</span>
                      <span>· {{ row.records ?? 0 }} 条记录</span>
                    </div>
                  </div>
                </div>

                <div class="desc" :title="row.description">{{ row.description }}</div>

                <div class="stats">
                  <div class="stat">
                    <div class="num">{{ row.source_systems ?? 0 }}</div>
                    <div class="label">来源系统</div>
                  </div>
                  <div class="stat">
                    <div class="num">{{ row.collections ?? 0 }}</div>
                    <div class="label">数据表</div>
                  </div>
                  <div class="stat" :class="{ empty: !row.imported }">
                    <div class="num">{{ row.object_types ?? 0 }}</div>
                    <div class="label">业务对象</div>
                  </div>
                </div>

                <div class="card-foot">
                  <div class="tags">
                    <el-tag size="small" :type="row.imported ? 'success' : 'info'" effect="plain">{{ row.imported ? '已装入' : '未装入' }}</el-tag>
                    <el-tag v-if="row.model_replaced" size="small" type="warning" effect="plain">AI 模型</el-tag>
                    <el-tag v-if="row.edited" size="small" type="warning" effect="plain">数据改过</el-tag>
                    <span v-if="row.code === current.current" class="last-hint">上次进入</span>
                  </div>
                  <span class="enter">进入 →</span>
                </div>
              </div>
              </div>
            </transition>
            <el-empty v-if="!loading && !total" description="还没有场景包" />
          </div>

          <button
            class="arrow"
            type="button"
            aria-label="下一页"
            :disabled="page >= pages - 1"
            @click="go(page + 1)"
          >
            <el-icon><ArrowRight /></el-icon>
          </button>
        </div>

        <div v-if="paged" class="dots" role="tablist" aria-label="场景包分页">
          <button
            v-for="p in pages"
            :key="p"
            type="button"
            class="dot"
            :class="{ on: p - 1 === page }"
            :aria-label="`第 ${p} 页`"
            :aria-selected="p - 1 === page"
            @click="go(p - 1)"
          />
        </div>

        <p class="note">一个场景包 = 各业务系统的源数据 + 一套业务对象。进入后，业务对象、数据接入、身份合并、查询与 AI 问答都只针对这个场景包。</p>
      </section>
    </main>
  </div>
</template>

<style scoped>
.portal {
  position: relative;
  min-height: 100vh;
  background: var(--bg-sunken);
  display: flex;
  flex-direction: column;
}
.theme {
  position: absolute;
  top: var(--space-4);
  right: var(--space-5);
}
.stage {
  flex: 1;
  width: 100%;
  /* 宽屏一页放得下 3 张卡片 + 两侧切换按钮 */
  max-width: 1240px;
  margin: 0 auto;
  padding: 12vh var(--space-6) var(--space-10);
  display: flex;
  flex-direction: column;
  align-items: center;
}
.hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}
.product {
  margin: var(--space-4) 0 0;
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  color: var(--c-text-strong);
  line-height: 1.2;
}
.product .latin {
  font-size: var(--fs-3xl);
  font-weight: var(--fw-bold);
  letter-spacing: 0.5px;
}
.product .cn {
  font-size: var(--fs-xl);
  font-weight: var(--fw-medium);
  color: var(--c-text-muted);
  letter-spacing: 2px;
}
.tagline {
  margin: var(--space-2) 0 0;
  font-size: var(--fs-base);
  color: var(--c-text-muted);
}
.pick {
  width: 100%;
  margin-top: var(--space-10);
  display: flex;
  flex-direction: column;
  align-items: center;
}
.pick-head {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}
.pick-title {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.pick-count {
  font-size: var(--fs-sm);
  color: var(--c-text-faint);
}
.carousel {
  width: 100%;
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.viewport {
  flex: 1;
  min-width: 0;
  min-height: 120px;
}
/* 单行平铺：不换行，居中；张数由脚本按宽度算好（CARD_W / GAP 与这里一致） */
.track {
  display: flex;
  justify-content: center;
  gap: 16px;
}
.track > .card {
  flex: 0 1 340px;
  min-width: 0;
}
/* 左右切换：只有超出一页时出现；不超出时仍占位，避免宽度来回跳 */
.arrow {
  flex-shrink: 0;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border-base);
  background: var(--bg-surface);
  color: var(--c-text);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  cursor: pointer;
  visibility: hidden;
  transition: border-color 0.12s, color 0.12s, box-shadow 0.12s;
}
.carousel.paged .arrow {
  visibility: visible;
}
.arrow:hover:not(:disabled) {
  border-color: var(--c-accent);
  color: var(--c-accent);
  box-shadow: var(--shadow-sm);
}
.arrow:disabled {
  opacity: 0.35;
  cursor: default;
}
.arrow:focus-visible,
.dot:focus-visible {
  outline: 2px solid var(--c-accent);
  outline-offset: 2px;
}
.dots {
  margin-top: var(--space-4);
  display: flex;
  gap: 8px;
}
.dot {
  width: 8px;
  height: 8px;
  padding: 0;
  border: none;
  border-radius: var(--radius-pill);
  background: var(--border-strong);
  cursor: pointer;
  transition: width 0.2s, background 0.2s;
}
.dot.on {
  width: 20px;
  background: var(--c-accent);
}
/* 翻页动效：向后翻从右进、向前翻从左进 */
.slide-next-enter-active,
.slide-next-leave-active,
.slide-prev-enter-active,
.slide-prev-leave-active {
  transition: transform 0.2s ease, opacity 0.2s ease;
}
.slide-next-enter-from,
.slide-prev-leave-to {
  transform: translateX(24px);
  opacity: 0;
}
.slide-next-leave-to,
.slide-prev-enter-from {
  transform: translateX(-24px);
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .slide-next-enter-active,
  .slide-next-leave-active,
  .slide-prev-enter-active,
  .slide-prev-leave-active {
    transition: none;
  }
}
.note {
  max-width: 640px;
  margin: var(--space-6) 0 0;
  text-align: center;
  font-size: var(--fs-sm);
  line-height: var(--lh-base);
  color: var(--c-text-faint);
}
.card {
  background: var(--bg-surface);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-lg);
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  cursor: pointer;
  transition: border-color 0.12s, box-shadow 0.12s;
}
.card:hover,
.card:focus-visible {
  border-color: var(--c-accent);
  box-shadow: var(--shadow-md);
  outline: none;
}
.card.last {
  border-color: var(--border-strong);
}
.card-top {
  display: flex;
  gap: var(--space-3);
  align-items: center;
}
.glyph {
  width: 44px;
  height: 44px;
  flex-shrink: 0;
  border-radius: var(--radius-md);
  /* 浅底绿字：与实心的 Zilo 品牌标志区分开 */
  background: var(--c-accent-soft);
  color: var(--c-accent);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
}
.title-block {
  min-width: 0;
}
.name {
  font-size: var(--fs-md);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sub {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  margin-top: 2px;
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.sub code {
  font-family: var(--font-mono);
}
.desc {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  line-height: 1.6;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  min-height: 3.2em;
}
.stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: var(--space-2);
}
.stat {
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
  padding: var(--space-2) 0;
  text-align: center;
}
.stat.empty {
  border-style: dashed;
}
.stat.empty .num {
  color: var(--c-text-faint);
}
.num {
  font-size: var(--fs-lg);
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  line-height: var(--lh-tight);
}
.label {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  margin-top: 2px;
}
.card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-top: 1px solid var(--border-soft);
  padding-top: var(--space-3);
}
.tags {
  display: flex;
  gap: var(--space-1);
  align-items: center;
  flex-wrap: wrap;
}
.last-hint {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  margin-left: var(--space-1);
}
.enter {
  font-size: var(--fs-sm);
  font-weight: var(--fw-medium);
  color: var(--c-accent);
  white-space: nowrap;
}
@media (max-width: 640px) {
  .stage {
    padding: var(--space-12) var(--space-4) var(--space-8);
  }
  .carousel {
    gap: var(--space-2);
  }
  .arrow {
    width: 32px;
    height: 32px;
  }
}
</style>
