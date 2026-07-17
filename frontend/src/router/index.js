import { createRouter, createWebHistory } from 'vue-router'

const routes = [
  { path: '/', redirect: '/sources' },
  { path: '/sources', component: () => import('../views/SourceSystemView.vue'), meta: { title: '源系统' } },
  { path: '/modeling', component: () => import('../views/ModelingView.vue'), meta: { title: '本体建模' } },
  { path: '/identity', component: () => import('../views/IdentityView.vue'), meta: { title: '身份对齐' } },
  { path: '/objects', component: () => import('../views/ObjectBrowserView.vue'), meta: { title: '对象浏览' } },
  {
    path: '/objects/:type/:id',
    component: () => import('../views/ObjectDetailView.vue'),
    meta: { title: '对象 360° 详情' },
  },
  { path: '/sync', component: () => import('../views/SyncMonitorView.vue'), meta: { title: '同步监控' } },
]

export default createRouter({
  history: createWebHistory(),
  routes,
})
