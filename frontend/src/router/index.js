import { createRouter, createWebHistory } from 'vue-router'

const routes = [
  { path: '/', redirect: '/scenarios' },
  { path: '/sources', redirect: '/sync' },
  {
    path: '/modeling',
    component: () => import('../views/ModelingView.vue'),
    meta: { title: '业务对象', subtitle: '定义系统里有哪些业务对象、每个对象有哪些字段、字段的数据从哪来' },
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
  {
    path: '/ai-modeling',
    component: () => import('../views/AiModelingView.vue'),
    meta: { title: 'AI 建模', subtitle: '把各系统的数据样例交给 AI，自动生成业务对象，改好后一键启用' },
  },
  {
    path: '/sync',
    component: () => import('../views/SyncMonitorView.vue'),
    meta: { title: '数据接入', subtitle: '接了哪些业务系统、把它们的数据抓过来；抓的过程中发现的问题也在这里处理' },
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
    path: '/playground',
    component: () => import('../views/QueryPlaygroundView.vue'),
    meta: { title: 'AI 问答', subtitle: '用业务语言提问，AI 通过本体取数、调函数后作答；可以展开看它每一步做了什么' },
  },
  {
    path: '/scenarios',
    component: () => import('../views/ScenarioListView.vue'),
    meta: { title: '场景包', subtitle: '一个场景包 = 源系统 + 源数据 + 业务对象模型 + 同步任务；在这里查看、编辑和装入' },
  },
  {
    path: '/scenarios/:code',
    component: () => import('../views/ScenarioDataView.vue'),
    meta: { title: '场景包源数据', subtitle: '这个场景包里各源系统的原始表：各自的字段命名、编码与脏数据，可在本机修改' },
  },
  { path: '/sample-data', redirect: '/scenarios/equipment-ops' },
]

export default createRouter({
  history: createWebHistory(),
  routes,
})
