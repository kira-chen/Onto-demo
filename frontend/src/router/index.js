import { createRouter, createWebHistory } from 'vue-router'

const routes = [
  { path: '/', redirect: '/sources' },
  {
    path: '/sources',
    component: () => import('../views/SourceSystemView.vue'),
    meta: { title: '数据来源', subtitle: '接了哪些业务系统，数据从这些地方来' },
  },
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
    meta: { title: '数据同步', subtitle: '把各系统的数据抓过来；抓的过程发现的问题也在这里处理' },
  },
]

export default createRouter({
  history: createWebHistory(),
  routes,
})
