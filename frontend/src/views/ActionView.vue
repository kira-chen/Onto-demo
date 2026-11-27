<script setup>
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import * as api from '../api'
import AiBuilderDialog from '../components/AiBuilderDialog.vue'
import { relativeTime, OP_TEXT, diffText, goObject } from '../utils/format'

/**
 * 动作页：动力层里「做」的那一半。
 * 左栏列出场景包声明的动作（按对象类型分组）；右侧展示它的声明（作用对象、参数、前置规则、副作用、参数来源函数）
 * 与最近的执行留痕（对象、前后值、新建的对象、回写源系统的结果、发起人）。
 * 动作在对象详情页上对具体对象执行。新建走「用一句话新建」（2026-10-21 AI 试点）；自建的动作可以删除，场景包自带的不能删。
 */

const route = useRoute()
const router = useRouter()
const actions = ref([])
const loading = ref(false)
const selected = ref(null)
const edits = ref([])
const editsLoading = ref(false)

const grouped = computed(() => {
  const groups = new Map()
  for (const a of actions.value) {
    const key = a.object_type_display || a.object_type || '通用'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(a)
  }
  return [...groups.entries()].map(([title, items]) => ({ title, items }))
})

async function reload(wanted) {
  actions.value = await api.listActions()
  const a = (wanted && actions.value.find((x) => x.api_name === wanted)) || actions.value[0]
  if (a) await select(a)
  else selected.value = null
}

onMounted(async () => {
  loading.value = true
  try {
    await reload(route.query.action)
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
})

async function select(a) {
  selected.value = a
  editsLoading.value = true
  try {
    edits.value = await api.listActionEdits(a.api_name, 30)
  } catch (e) {
    edits.value = []
  } finally {
    editsLoading.value = false
  }
}

const aiDialog = ref(false)
async function onAiCreated(list) {
  const a = list.find((c) => c.kind === 'ACTION')
  await reload(a?.api_name ?? selected.value?.api_name)
}

async function removeAction(a) {
  try {
    await ElMessageBox.confirm(`删除「${a.display_name}」后不能再执行它，已有的执行留痕会保留。`, '删除动作', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
  } catch {
    return
  }
  try {
    await api.deleteAction(a.api_name)
    ElMessage.success('已删除')
    await reload()
  } catch {
    /* 拦截器已提示 */
  }
}


/** 参数、字段都用中文名显示 */
const paramLabel = (name) => selected.value?.params?.find((p) => p.name === name)?.label || name
const propLabel = (api) => selected.value?.labels?.[api] || api
function operandText(ref) {
  const s = String(ref ?? '')
  if (s.startsWith('param:')) return `参数「${paramLabel(s.slice(6))}」`
  if (s.startsWith('prop:')) return `字段「${propLabel(s.slice(5))}」`
  return `「${s}」`
}

function ruleText(r) {
  return `${operandText(r.left)} ${OP_TEXT[r.op] || r.op} ${operandText(r.right)}`
}

function assignmentText(a) {
  if ('from_param' in a) return `参数「${paramLabel(a.from_param)}」`
  if ('from_prop' in a) return a.from_prop === '$id' ? '这个对象的编号' : `这个对象的「${propLabel(a.from_prop)}」`
  if (a.value === '$today') return '今天'
  return `固定值「${a.value}」`
}


const goObj = (type, id) => goObject(router, type, id)
</script>

<template>
  <div v-loading="loading" class="act-page">
    <div v-if="!loading && !actions.length" class="empty-box">
      <el-empty description="还没有动作。装入带动作的场景包，或者用一句话新建一个。" />
      <el-button type="primary" @click="aiDialog = true">用一句话新建</el-button>
    </div>

    <div v-else class="page-grid">
      <aside class="side-list">
        <el-button type="primary" size="small" class="new-btn" @click="aiDialog = true">用一句话新建</el-button>
        <div v-for="g in grouped" :key="g.title" class="side-section">
          <div class="side-group">{{ g.title }}</div>
          <div v-for="a in g.items" :key="a.api_name" class="side-item" :class="{ active: selected?.api_name === a.api_name }" @click="select(a)">
            <div class="side-name">
              {{ a.display_name }}
              <el-tag v-if="!a.builtin" size="small" type="info" effect="plain">自建</el-tag>
            </div>
            <div class="side-meta">作用于 {{ a.object_type_display || a.object_type }}</div>
          </div>
        </div>
        <div class="side-note">
          动作在<router-link to="/objects">对象查询</router-link>里对具体对象执行：打开一个对象，在「可以对它做什么」里选动作、填参数。
          AI 问答在用户明确要求时也会调用它们。
        </div>
      </aside>

      <main v-if="selected" class="page-main">
        <div class="panel">
          <div class="panel-title">
            {{ selected.display_name }}
            <el-button v-if="!selected.builtin" size="small" type="danger" plain class="del-btn" @click="removeAction(selected)">删除</el-button>
          </div>
          <div class="panel-sub">{{ selected.description }}</div>
          <div class="decl">
            <div class="decl-row"><span class="k">作用对象</span>{{ selected.object_type_display }}</div>
            <div class="decl-row">
              <span class="k">参数</span>
              <span v-if="!(selected.params || []).length" class="dim">无</span>
              <ul v-else class="plain">
                <li v-for="p in selected.params" :key="p.name">
                  {{ p.label || p.name }}
                  <el-tag v-if="p.required" size="small" type="warning" effect="plain">必填</el-tag>
                  <span v-if="p.options" class="dim">可选：{{ p.options.map((o) => o.label).join(' / ') }}</span>
                </li>
              </ul>
            </div>
            <div v-if="selected.params_from" class="decl-row">
              <span class="k">参数来源</span>
              先跑函数「<router-link :to="{ path: '/functions', query: { fn: selected.params_from.function } }">{{ selected.params_from_display }}</router-link>」，没填的参数按它的建议补齐：{{ Object.keys(selected.params_from.map || {}).map((k) => paramLabel(k)).join('、') }}
            </div>
            <div class="decl-row">
              <span class="k">前置规则</span>
              <span v-if="!(selected.rules || []).length" class="dim">无</span>
              <ul v-else class="plain">
                <li v-for="(r, i) in selected.rules" :key="i">{{ ruleText(r) }}<span class="dim">，否则：{{ r.message }}</span></li>
              </ul>
            </div>
            <div class="decl-row">
              <span class="k">副作用</span>
              <template v-if="selected.effect?.type === 'CREATE_OBJECT'">
                新建一个<b>{{ selected.target_display }}</b>（编号前缀 {{ selected.effect.id_prefix || '自动' }}）：
                <ul class="plain">
                  <li v-for="a in selected.effect.assignments" :key="a.prop">{{ selected.labels?.[a.prop] || a.prop }} ← {{ assignmentText(a) }}</li>
                </ul>
              </template>
              <template v-else-if="selected.effect?.type === 'SET_PROPERTY'">
                改目标对象的字段：
                <ul class="plain">
                  <li v-for="a in selected.effect.assignments" :key="a.prop">{{ selected.labels?.[a.prop] || a.prop }} ← {{ assignmentText(a) }}</li>
                </ul>
              </template>
              <span v-else class="dim">{{ selected.effect?.type || '无' }}</span>
              <div class="dim wb">执行时先回写源系统，成功了才改业务对象</div>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-title">最近执行（审计留痕）</div>
          <el-table v-if="edits.length" v-loading="editsLoading" :data="edits" size="small" stripe>
            <el-table-column label="时间" width="110">
              <template #default="{ row }">{{ relativeTime(row.created_at) }}</template>
            </el-table-column>
            <el-table-column label="作用对象" width="170">
              <template #default="{ row }"><a href="#" class="obj-link" @click.prevent="goObj(row.object_type, row.ontology_id)">{{ row.ontology_id }}</a></template>
            </el-table-column>
            <el-table-column label="做了什么" min-width="320" show-overflow-tooltip>
              <template #default="{ row }">
                <template v-if="row.created">
                  新建{{ row.created.object_type_display || row.created.object_type }}
                  <a href="#" class="obj-link" @click.prevent="goObj(row.created.object_type, row.created.ontology_id)">{{ row.created.ontology_id }}</a>
                  <span class="dim">（{{ Object.entries(row.after || {}).filter(([, v]) => v != null).map(([k, v]) => `${k}=${v}`).join('，') }}）</span>
                </template>
                <span v-else>{{ diffText(row) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="回写" width="90">
              <template #default="{ row }">
                <el-tooltip :content="row.writeback?.detail || ''" placement="top">
                  <el-tag size="small" :type="row.writeback?.ok ? 'success' : 'info'" effect="plain">{{ row.writeback?.ok ? '已回写' : '未回写' }}</el-tag>
                </el-tooltip>
              </template>
            </el-table-column>
            <el-table-column label="发起" width="90">
              <template #default="{ row }">{{ row.performed_by }}</template>
            </el-table-column>
          </el-table>
          <div v-else class="empty-text">还没执行过</div>
        </div>
      </main>
    </div>
  </div>
  <AiBuilderDialog v-model="aiDialog" @done="onAiCreated" />
</template>

<style scoped>
.act-page {
  min-height: 300px;
}
.empty-box {
  text-align: center;
}

.del-btn {
  float: right;
}














.decl {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  font-size: var(--fs-sm);
}
.decl-row {
  display: flex;
  gap: var(--space-3);
  align-items: flex-start;
  line-height: 1.7;
}
.k {
  flex: 0 0 72px;
  color: var(--c-text-muted);
}
ul.plain {
  margin: 0;
  padding-left: 18px;
}

.wb {
  font-size: var(--fs-xs);
  margin-top: 2px;
}

.obj-link {
  color: var(--c-accent);
  text-decoration: none;
  font-family: var(--font-mono);
  font-size: 12px;
}
.empty-text {
  color: var(--c-text-faint);
  font-size: var(--fs-sm);
}
</style>
