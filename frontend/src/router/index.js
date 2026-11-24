import { createRouter, createWebHistory } from 'vue-router'
import { readCurrentScenario, useScenarioStore } from '../stores/scenario'

const routes = [
  // 访问系统先看到场景包卡片（入口页，不带侧栏）；点一个进入后才有左侧导航（2026-10-20）
  {
    path: '/',
    component: () => import('../views/ScenarioListView.vue'),
    meta: { portal: true, title: '选择场景包' },
  },
  { path: '/sources', redirect: '/sync' },
  // 业务对象 2026-11-24 起收进「场景信息」，旧地址转到当前场景包下（保留查询参数，如定位到某个字段）
  {
    path: '/modeling',
    redirect: (to) => {
      const code = readCurrentScenario()
      return code ? { path: `/scenarios/${code}/objects`, query: to.query } : '/'
    },
  },
  {
    path: '/identity',
    component: () => import('../views/IdentityView.vue'),
    meta: { title: '身份合并', subtitle: '同一个客户在不同系统里编号和叫法不同，这里把它们认成同一个' },
  },
  {
    path: '/objects',
    component: () => import('../views/ObjectBrowserView.vue'),
    meta: { title: '对象查询', subtitle: '用平时的叫法查一个对象的全部信息' },
  },
  {
    path: '/objects/:type/:id',
    component: () => import('../views/ObjectDetailView.vue'),
    meta: { title: '对象详情', subtitle: '这个对象的全部信息，每个字段都标了来源和新旧程度' },
  },
  // AI 建模是场景包的一个功能（2026-10-20），不再单独占一级菜单；旧地址回到场景包列表
  { path: '/ai-modeling', redirect: '/scenarios' },
  {
    path: '/sync',
    component: () => import('../views/SyncMonitorView.vue'),
    meta: { title: '数据管道', subtitle: '各业务系统的源表怎么合成一行一个业务对象：输入表 → 认人 → 取哪些列 → 合并结果' },
  },
  {
    path: '/functions',
    component: () => import('../views/FunctionView.vue'),
    meta: { title: '函数', subtitle: '把业务判断封装成可复用的函数：选对象、填参数、看结论和依据；AI 问答也会自动调用它们' },
  },
  {
    path: '/actions',
    component: () => import('../views/ActionView.vue'),
    meta: { title: '动作', subtitle: '对本体对象做一件事：改字段或新建关联对象；每次执行都有前置校验与留痕' },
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
    meta: { title: 'AI 问答', subtitle: '用业务语言提问，AI 通过本体取数、调函数后作答；可以展开看它每一步做了什么' },
  },
  { path: '/scenarios', redirect: '/' },
  {
    path: '/scenarios/:code',
    component: () => import('../views/ScenarioInfoView.vue'),
    meta: { title: '场景信息', subtitle: '这个场景包的基本信息：简介、包含哪些来源系统、源表和业务对象；装入与 AI 建模都在这里' },
  },
  {
    path: '/scenarios/:code/objects',
    component: () => import('../views/ObjectTypesView.vue'),
    props: true,
    meta: { title: '业务对象', subtitle: '定义系统里有哪些业务对象、每个对象有哪些字段、字段的数据从哪来' },
  },
  {
    path: '/scenarios/:code/sources',
    component: () => import('../views/SourceDataView.vue'),
    meta: { title: '源数据', subtitle: '这个场景包里各来源系统的原始表，以及每个字段被哪个业务对象字段取用' },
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
