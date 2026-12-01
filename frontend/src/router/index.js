import { createRouter, createWebHistory } from 'vue-router'
import { readCurrentScenario, useScenarioStore } from '../stores/scenario'

const routes = [
  // 访问系统先看到场景包卡片（入口页，不带侧栏）；点一个进入后才有左侧导航（2026-10-20）
  {
    path: '/',
    component: () => import('../views/ScenarioListView.vue'),
    meta: { portal: true, title: '选择场景包' },
  },
  { path: '/sources', redirect: '/sync-overview' },
  // 2026-11-26 语义数据改为：对象查询 / 业务对象 / 数据管道 / 同步概览 / 数据问题；旧地址转到新页面（保留查询参数）
  { path: '/modeling', redirect: (to) => ({ path: '/business-objects', query: to.query }) },
  { path: '/scenarios/:code/objects', redirect: (to) => ({ path: '/business-objects', query: to.query }) },
  { path: '/identity', redirect: { path: '/data-issues', query: { tab: 'resolve' } } },
  {
    path: '/sync',
    redirect: (to) => {
      const { tab, ...rest } = to.query
      if (tab === 'overview') return { path: '/sync-overview' }
      if (tab === 'quality' || tab === 'issues') return { path: '/data-issues', query: { ...rest, tab: 'quality' } }
      if (tab === 'resolve' || tab === 'identity' || tab === 'pending') return { path: '/data-issues', query: { ...rest, tab: 'resolve' } }
      return { path: '/pipelines', query: rest }
    },
  },
  {
    path: '/business-objects',
    component: () => import('../views/ModelingView.vue'),
    meta: { title: '业务对象', subtitle: '每类业务对象有哪些字段、指向哪些对象' },
  },
  {
    path: '/pipelines',
    component: () => import('../views/PipelineView.vue'),
    meta: { title: '数据管道', subtitle: '每类业务对象的数据从哪几张表来：输入表 → 取列与清洗 → 认人 → 合并结果' },
  },
  {
    path: '/sync-overview',
    component: () => import('../views/SyncOverviewView.vue'),
    meta: { title: '同步概览', subtitle: '各业务对象的数据同步情况' },
  },
  {
    path: '/data-issues',
    component: () => import('../views/DataIssuesView.vue'),
    meta: { title: '数据问题', subtitle: '需要确认的解析结果和数据质量问题' },
  },
  {
    path: '/objects',
    component: () => import('../views/ObjectBrowserView.vue'),
    meta: { title: '对象查询', subtitle: '用平时的叫法查对象，看各类业务对象的列表和统计' },
  },
  {
    path: '/objects/:type/:id',
    component: () => import('../views/ObjectDetailView.vue'),
    meta: { title: '对象详情', subtitle: '这个对象的全部信息，每个字段都标了来源和新旧程度' },
  },
  // AI 建模是场景包的一个功能（2026-10-20），不再单独占一级菜单；旧地址回到场景包列表
  { path: '/ai-modeling', redirect: '/scenarios' },
  {
    path: '/functions',
    component: () => import('../views/FunctionView.vue'),
    meta: { title: '函数', subtitle: '把业务判断封装成可复用的函数：选对象、填参数、看结论和依据；AI 问答也会自动调用它们' },
  },
  {
    path: '/actions',
    component: () => import('../views/ActionView.vue'),
    meta: { title: '动作', subtitle: '对业务对象做一件事：改字段或新建对象；先校验，再回写源系统，然后改数据并留痕' },
  },
  {
    path: '/simulations',
    component: () => import('../views/SimulationView.vue'),
    meta: { title: '情景模拟', subtitle: '试「如果……会怎样」：在沙箱里执行动作、假设数值，和正式数据对比结果；满意了再把动作提交' },
  },
  // 自动化（T4，2026-10-21）：待办 + 规则
  {
    path: '/todos',
    component: () => import('../views/TodoView.vue'),
    meta: { title: '待办', subtitle: '规则在同步后发现需要处理的情况：写明处理谁、为什么、建议怎么做，采纳即执行动作' },
  },
  {
    path: '/automations',
    component: () => import('../views/AutomationView.vue'),
    meta: { title: '规则', subtitle: '数据有新变化时自动跑函数、生成待办：每条规则写明什么时候触发、处理谁、做什么' },
  },
  {
    path: '/playground',
    component: () => import('../views/QueryPlaygroundView.vue'),
    meta: { title: 'AI 问答', subtitle: '用业务语言提问，可以在同一个会话里连续追问；每次回答都能展开看 AI 查了什么' },
  },
  { path: '/scenarios', redirect: '/' },
  {
    path: '/scenarios/:code',
    component: () => import('../views/ScenarioInfoView.vue'),
    meta: { title: '场景信息', subtitle: '这个场景包的基本信息：简介、包含哪些源系统、源表和业务对象；装入与 AI 建模都在这里' },
  },
  {
    path: '/scenarios/:code/sources',
    component: () => import('../views/SourceDataView.vue'),
    meta: { title: '源数据', subtitle: '这个场景包里各源系统的原始表，以及每个字段被哪个业务对象字段取用' },
  },
  {
    path: '/scenarios/:code/ai-modeling',
    component: () => import('../views/AiModelingView.vue'),
    meta: { title: 'AI 建模', subtitle: '用这个场景包的源数据让 AI 生成业务对象模型，改好后启用即替换这个场景包的业务对象' },
  },
  { path: '/sample-data', redirect: '/scenarios/equipment-ops' },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
})

/**
 * 入口页随时可去；直接打开某个场景包的地址（场景信息 / AI 建模）就以它为当前场景；
 * 其余工作区页面要先进入一个场景包，没进入过回入口页。
 */
router.beforeEach((to) => {
  if (to.meta.portal) return true
  if (to.params.code && to.path.startsWith('/scenarios/')) {
    const store = useScenarioStore()
    if (store.current !== to.params.code) store.setCurrent(String(to.params.code))
    return true
  }
  if (!readCurrentScenario()) return '/'
  return true
})

/** 浏览器标签页标题：「页面名 · Zilo本体空间」 */
router.afterEach((to) => {
  document.title = to.meta.title && !to.meta.portal ? `${to.meta.title} · Zilo本体空间` : 'Zilo本体空间'
})

export default router
