<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import * as api from '../api'
import FunctionResult from '../components/FunctionResult.vue'
import { relativeTime, cellText, MODE_TAG } from '../utils/format'

// 取数方式的通俗叫法（仅展示用）
const MODE_TEXT = { MATERIALIZED: '定时同步', VIRTUAL: '实时获取', DERIVED: '自动计算', FUNCTION: '函数算出' }


const route = useRoute()
const router = useRouter()

const detail = ref(null)
const loading = ref(false)

const agentVisible = ref(false)
const agentLoading = ref(false)
const agentJson = ref('')

const typeParam = computed(() => route.params.type)
const idParam = computed(() => route.params.id)

/** 函数层：能对「这一个对象」跑的函数（绑定本类型、且恰有一个本类型的对象输入） */
const objectFunctions = ref([])
const fnRunning = ref({})
const fnResults = ref({})

onMounted(load)
watch(() => [route.params.type, route.params.id], load)

async function load() {
  if (!typeParam.value || !idParam.value) return
  loading.value = true
  fnResults.value = {}
  try {
    detail.value = await api.getObject(typeParam.value, idParam.value)
    loadFunctions()
    loadActions()
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    loading.value = false
  }
}

async function loadFunctions() {
  try {
    const all = await api.listFunctions(typeParam.value)
    objectFunctions.value = all.filter((f) => {
      const ids = (f.inputs || []).filter((i) => i.type === 'OBJECT_ID')
      return ids.length === 1 && ids[0].object_type === typeParam.value
    })
  } catch (e) {
    objectFunctions.value = []
  }
}

function objectInputName(f) {
  return (f.inputs || []).find((i) => i.type === 'OBJECT_ID')?.name
}

async function runFunction(f) {
  const name = objectInputName(f)
  fnRunning.value[f.api_name] = true
  try {
    fnResults.value[f.api_name] = await api.executeFunction(f.api_name, { [name]: idParam.value })
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    fnRunning.value[f.api_name] = false
  }
}

function openInFunctionPage(f) {
  router.push({ path: '/functions', query: { fn: f.api_name, [objectInputName(f)]: idParam.value } })
}

/* ---------------- 动作层：对这一个对象能做什么 ---------------- */
const objectActions = ref([])
const edits = ref([])
const actionDialog = ref(false)
const actionDef = ref(null)
const actionForm = ref({})
const actionRunning = ref(false)
const actionResult = ref(null)

async function loadActions() {
  try {
    objectActions.value = (await api.listActions(typeParam.value)).filter((a) => a.status === 'ACTIVE')
  } catch (e) {
    objectActions.value = []
  }
  try {
    edits.value = await api.listObjectEdits(typeParam.value, idParam.value)
  } catch (e) {
    edits.value = []
  }
}

/** 某函数的草稿能喂给哪个动作：动作声明的 params_from.function 指向它 */
function draftActionFor(f) {
  return objectActions.value.find((a) => a.params_from?.function === f.api_name) || null
}

function openAction(a, preset = {}) {
  actionDef.value = a
  actionResult.value = null
  const form = {}
  for (const p of a.params || []) form[p.name] = preset[p.name] ?? ''
  actionForm.value = form
  actionDialog.value = true
}

/** 函数结果里的参数草稿（draft.params）→ 打开对应动作并预填参数（键与动作参数名对齐） */
function useDraft(f, params) {
  const a = draftActionFor(f)
  if (!a || !params) return
  openAction(a, params)
}

async function runAction() {
  const a = actionDef.value
  if (!a) return
  for (const p of a.params || []) {
    const v = actionForm.value[p.name]
    if (p.required && !a.params_from?.map?.[p.name] && (v == null || String(v).trim() === '')) {
      ElMessage.warning(`请填写「${p.label || p.name}」`)
      return
    }
  }
  const params = {}
  for (const [k, v] of Object.entries(actionForm.value)) if (v != null && String(v).trim() !== '') params[k] = v
  actionRunning.value = true
  try {
    const res = await api.applyAction(a.api_name, { targets: [idParam.value], params, performed_by: 'FDE' })
    actionResult.value = res.results?.[0] || null
    if (actionResult.value?.ok) {
      ElMessage.success(actionResult.value.created ? `已新建 ${actionResult.value.created.object_type_display} ${actionResult.value.created.ontology_id}` : '已执行')
      await load()
    }
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    actionRunning.value = false
  }
}

function diffText(e) {
  const keys = new Set([...Object.keys(e.before || {}), ...Object.keys(e.after || {})])
  return [...keys].map((k) => `${k}: ${e.before?.[k] ?? '—'} → ${e.after?.[k] ?? '—'}`).join('；')
}

async function refreshProp(p) {
  p._refreshing = true
  try {
    const np = await api.refreshObjectProp(typeParam.value, idParam.value, p.api_name)
    const idx = detail.value.properties.findIndex((x) => x.api_name === p.api_name)
    if (idx >= 0) detail.value.properties[idx] = np
    ElMessage.success(`「${np.display_name || p.display_name}」已重新取到最新值`)
  } catch (e) {
    p._refreshing = false
  }
}

function badgeTime(p) {
  const b = p.badge || {}
  if (b.mode === 'MATERIALIZED') return `${relativeTime(b.synced_at)}同步的`
  if (b.mode === 'VIRTUAL') return `${relativeTime(b.fetched_at)}取的`
  if (b.mode === 'DERIVED') return '查看时现算的'
  if (b.mode === 'FUNCTION') return b.cache_hit ? `${relativeTime(b.computed_at)}算的` : '刚算的'
  return ''
}

function goTarget(targetType, ontologyId) {
  router.push(`/objects/${targetType}/${encodeURIComponent(ontologyId)}`)
}

async function openAgentView() {
  agentVisible.value = true
  agentLoading.value = true
  agentJson.value = ''
  try {
    const res = await api.agentView(typeParam.value, idParam.value)
    agentJson.value = JSON.stringify(res, null, 2)
  } catch (e) {
    agentJson.value = '// 获取失败'
  } finally {
    agentLoading.value = false
  }
}
</script>

<template>
  <div v-loading="loading" class="detail-page">
    <template v-if="detail">
      <!-- 头部 -->
      <div class="head-card">
        <div>
          <el-button link @click="router.push('/objects')">← 返回列表</el-button>
          <div class="head-main">
            <span class="head-display">{{ detail.display }}</span>
            <code class="head-id">{{ detail.ontology_id }}</code>
            <el-tag size="small" type="warning">{{ detail.object_type?.display_name || typeParam }}</el-tag>
          </div>
          <div class="head-sub">数据更新于：{{ relativeTime(detail.synced_at) }}</div>
        </div>
        <el-button type="primary" plain @click="openAgentView">给 AI 看的版本</el-button>
      </div>

      <!-- 属性卡片网格 -->
      <div class="section-title">字段（每个值都标了从哪来、多新鲜）</div>
      <div class="prop-grid">
        <div v-for="p in detail.properties" :key="p.api_name" class="prop-card" :class="{ degraded: p.status === 'DEGRADED', unavailable: p.status === 'UNAVAILABLE', masked: p.masked }">
          <div class="prop-head">
            <span class="prop-name">{{ p.display_name }}</span>
            <el-button
              v-if="(p.mode === 'VIRTUAL' || p.mode === 'FUNCTION') && !p.masked"
              size="small"
              link
              type="primary"
              :loading="p._refreshing"
              @click="refreshProp(p)"
            >重新取一次</el-button>
          </div>

          <div class="prop-value-line">
            <template v-if="p.masked">
              <span class="value masked-text">{{ p.value }}</span>
              <el-tooltip :content="p.badge?.masked_reason || '当前身份看不到这个字段'">
                <el-tag size="small" type="info" effect="plain" class="masked-tag">按身份隐藏</el-tag>
              </el-tooltip>
            </template>
            <template v-else-if="p.status === 'UNAVAILABLE'">
              <span class="value unavailable-text">暂时取不到</span>
              <el-tooltip :content="p.error || '来源系统连不上'">
                <span class="warn-icon">⚠</span>
              </el-tooltip>
            </template>
            <template v-else>
              <span class="value">{{ cellText(p.value) }}</span>
              <el-tooltip v-if="p.status === 'UNKNOWN_CODE'" :content="`这个代码还没翻译（来源系统里存的是「${p.raw_value}」），已记为一条数据问题`">
                <span class="warn-icon">⚠</span>
              </el-tooltip>
              <el-tooltip v-if="p.status === 'DEGRADED'" :content="p.error || '来源系统连不上，这是最后一次取到的值'">
                <el-tag size="small" type="warning" effect="dark" class="degraded-tag">连不上，显示最后取到的值</el-tag>
              </el-tooltip>
            </template>
          </div>

          <div class="prop-badges">
            <span v-if="p.badge?.source_name" class="badge-src">{{ p.badge.source_name }}</span>
            <el-tag size="small" :type="MODE_TAG[p.badge?.mode || p.mode] || 'info'">
              {{ MODE_TEXT[p.badge?.mode || p.mode] || p.mode }}
            </el-tag>
            <span class="badge-time">{{ badgeTime(p) }}</span>
            <el-tag v-if="p.badge?.mode === 'VIRTUAL' && p.badge?.cache_hit" size="small" type="info" effect="plain">缓存</el-tag>
          </div>
          <div v-if="p.badge?.mode === 'DERIVED' && p.badge?.formula" class="prop-formula">
            <code>= {{ p.badge.formula }}</code>
          </div>
          <div v-if="p.badge?.mode === 'FUNCTION' && p.badge?.function" class="prop-formula">
            <el-tooltip :content="p.badge.summary || ''" :disabled="!p.badge.summary" placement="top">
              <code>= <router-link :to="{ path: '/functions', query: { fn: p.badge.function } }" class="fn-link">ƒ {{ p.badge.function }}</router-link>{{ p.badge.extract ? ' → ' + p.badge.extract : '' }}</code>
            </el-tooltip>
          </div>
        </div>
      </div>

      <!-- 函数区 -->
      <template v-if="objectFunctions.length">
        <div class="section-title">可以对它算什么（函数层：封装好的业务判断，AI 问答也会调用）</div>
        <div class="fn-area">
          <div v-for="f in objectFunctions" :key="f.api_name" class="fn-card">
            <div class="fn-head">
              <div>
                <div class="fn-name">{{ f.display_name }}</div>
                <div class="fn-desc">{{ f.description }}</div>
              </div>
              <div class="fn-actions">
                <el-button size="small" type="primary" plain :loading="fnRunning[f.api_name]" @click="runFunction(f)">
                  {{ fnResults[f.api_name] ? '重新算' : '算一下' }}
                </el-button>
                <el-button size="small" link @click="openInFunctionPage(f)">带参数算 →</el-button>
              </div>
            </div>
            <div v-if="fnResults[f.api_name]" class="fn-body">
              <FunctionResult :run="fnResults[f.api_name]" compact :draft-action="draftActionFor(f)" @use-draft="(d) => useDraft(f, d)" />
            </div>
          </div>
        </div>
      </template>

      <!-- 动作区 -->
      <template v-if="objectActions.length || edits.length">
        <div class="section-title">可以对它做什么（动作层：前置校验 → 改数据或新建对象 → 留痕 → 回写意图）</div>
        <div class="fn-area">
          <div v-for="a in objectActions" :key="a.api_name" class="fn-card">
            <div class="fn-head">
              <div>
                <div class="fn-name">{{ a.display_name }}</div>
                <div class="fn-desc">{{ a.description }}</div>
              </div>
              <div class="fn-actions">
                <el-button size="small" type="primary" plain @click="openAction(a)">执行</el-button>
              </div>
            </div>
          </div>
          <div v-if="edits.length" class="fn-card">
            <div class="fn-name">对它做过的处置</div>
            <ul class="edit-list">
              <li v-for="e in edits" :key="e.id">
                <span class="edit-time">{{ relativeTime(e.created_at) }}</span>
                <b>{{ e.action }}</b>
                <template v-if="e.created">
                  新建 {{ e.created.object_type }}
                  <a href="#" class="edit-link" @click.prevent="goTarget(e.created.object_type, e.created.ontology_id)">{{ e.created.ontology_id }}</a>
                </template>
                <span v-else class="edit-diff">{{ diffText(e) }}</span>
                <span class="edit-by">· {{ e.performed_by }}</span>
              </li>
            </ul>
          </div>
        </div>
      </template>

      <!-- 别名区 -->
      <div class="section-title">
        它的各种叫法（鼠标悬浮看来自哪里）
        <router-link to="/identity" class="section-link">到身份合并看叫法对照表 →</router-link>
      </div>
      <div class="alias-box">
        <el-tooltip
          v-for="a in detail.aliases || []"
          :key="a.id"
          :content="`来自 ${a.alias_system_name || a.alias_system} · 可信度 ${a.confidence} · ${a.confirmed_by}`"
        >
          <el-tag class="chip" effect="plain">{{ a.alias_value }}</el-tag>
        </el-tooltip>
        <span v-if="!(detail.aliases || []).length" class="empty-text">还没登记过别的叫法</span>
      </div>

      <!-- 关系区 -->
      <div class="section-title">关联的对象（点一下跳过去看）</div>
      <div class="links-area">
        <div v-for="l in detail.links || []" :key="l.api_name + l.direction" class="link-block">
          <div class="link-head">
            <span class="link-arrow">{{ l.direction === 'OUT' ? '→' : '←' }}</span>
            <span class="link-name">{{ l.display_name }}</span>
            <el-tag size="small" type="info" effect="plain">{{ l.cardinality }}</el-tag>
            <span class="link-target-type">{{ l.target_type }}</span>
          </div>
          <div class="link-targets">
            <div
              v-for="t in l.targets || []"
              :key="t.ontology_id"
              class="target-item"
              @click="goTarget(l.target_type, t.ontology_id)"
            >
              <span class="target-display">{{ t.display }}</span>
              <code class="target-id">{{ t.ontology_id }}</code>
            </div>
            <span v-if="!(l.targets || []).length" class="empty-text">暂无关联的对象</span>
          </div>
        </div>
        <span v-if="!(detail.links || []).length" class="empty-text">这类对象还没定义关联</span>
      </div>
    </template>

    <!-- 动作执行对话框 -->
    <el-dialog v-model="actionDialog" :title="actionDef ? `${actionDef.display_name} — ${detail?.display}` : ''" width="560px">
      <template v-if="actionDef">
        <div class="act-desc">{{ actionDef.description }}</div>
        <div v-if="actionDef.params_from" class="act-hint">
          没填的参数会按函数「{{ actionDef.params_from.function }}」的建议自动补齐。
        </div>
        <el-form label-position="top">
          <el-form-item v-for="p in actionDef.params" :key="p.name">
            <template #label>
              {{ p.label || p.name }}
              <span v-if="p.required && !actionDef.params_from?.map?.[p.name]" class="req">必填</span>
              <span v-else-if="actionDef.params_from?.map?.[p.name]" class="dim-hint">可留空，按函数建议</span>
            </template>
            <el-select v-if="p.options" v-model="actionForm[p.name]" clearable style="width: 100%">
              <el-option v-for="o in p.options" :key="o.value" :value="String(o.value)" :label="`${o.label}（${o.value}）`" />
            </el-select>
            <el-input v-else-if="p.data_type === 'DATE'" v-model="actionForm[p.name]" placeholder="yyyy-MM-dd" />
            <el-input v-else v-model="actionForm[p.name]" />
          </el-form-item>
        </el-form>
        <div v-if="actionDef.rules?.length" class="act-rules">
          执行前会检查：
          <span v-for="(r, i) in actionDef.rules" :key="i" class="rule">{{ r.message }}</span>
        </div>
        <div v-if="actionResult" class="act-result" :class="{ ok: actionResult.ok, fail: !actionResult.ok }">
          <template v-if="actionResult.ok">
            <div><b>已执行。</b>
              <template v-if="actionResult.created">
                新建了 {{ actionResult.created.object_type_display }}
                <a href="#" class="edit-link" @click.prevent="goTarget(actionResult.created.object_type, actionResult.created.ontology_id)">{{ actionResult.created.ontology_id }}</a>
              </template>
              <template v-else>{{ diffText(actionResult) }}</template>
            </div>
            <div v-if="actionResult.params_from_function" class="dim-hint">参数由函数「{{ actionResult.params_from_function.function }}」补齐：{{ Object.entries(actionResult.params_from_function.picked || {}).map(([k, v]) => `${k}=${v}`).join('，') }}</div>
            <div class="dim-hint">回写：{{ actionResult.writeback?.detail }}</div>
          </template>
          <template v-else><b>没有执行：</b>{{ actionResult.error }}</template>
        </div>
      </template>
      <template #footer>
        <el-button @click="actionDialog = false">{{ actionResult?.ok ? '关闭' : '取消' }}</el-button>
        <el-button v-if="!actionResult?.ok" type="primary" :loading="actionRunning" @click="runAction">执行</el-button>
      </template>
    </el-dialog>

    <!-- agent 视角对话框 -->
    <el-dialog v-model="agentVisible" title="给 AI 看的版本 — AI 取数时拿到的就是这份带来源说明的数据" width="720px" top="5vh">
      <div v-loading="agentLoading">
        <pre class="json-view">{{ agentJson }}</pre>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.detail-page {
  min-height: 300px;
}
.fn-area {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.fn-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
}
.fn-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--space-4);
}
.fn-name {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.fn-desc {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  margin-top: 2px;
  line-height: 1.5;
}
.fn-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-shrink: 0;
}
.fn-body {
  margin-top: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px dashed var(--border-soft);
}
.edit-list {
  margin: var(--space-2) 0 0;
  padding-left: 18px;
  font-size: var(--fs-sm);
  line-height: 1.8;
}
.edit-time {
  color: var(--c-text-faint);
  margin-right: var(--space-2);
  font-size: var(--fs-xs);
}
.edit-diff,
.edit-by {
  color: var(--c-text-muted);
  margin-left: var(--space-2);
}
.edit-link {
  color: var(--c-accent);
  font-family: var(--font-mono);
  font-size: 12px;
  text-decoration: none;
  margin-left: 4px;
}
.act-desc {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  margin-bottom: var(--space-3);
  line-height: 1.6;
}
.act-hint,
.dim-hint {
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
  margin-bottom: var(--space-2);
}
.req {
  margin-left: 6px;
  font-size: var(--fs-xs);
  color: var(--c-warning);
}
.act-rules {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.act-rules .rule {
  display: inline-block;
  margin: 2px 6px 0 0;
  padding: 0 6px;
  background: var(--bg-sunken);
  border-radius: 3px;
}
.act-result {
  margin-top: var(--space-3);
  padding: var(--space-3);
  border-radius: var(--radius-md);
  font-size: var(--fs-sm);
}
.act-result.ok {
  background: var(--c-success-soft);
}
.act-result.fail {
  background: var(--c-danger-soft);
}
.head-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-4) 18px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: var(--space-4);
}
.head-main {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin: 6px 0;
}
.head-display {
  font-size: 20px;
  font-weight: var(--fw-bold);
  color: var(--c-text-strong);
}
.head-id {
  font-family: var(--font-mono);
  color: var(--c-text-muted);
}
.head-sub {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.section-title {
  font-weight: var(--fw-semibold);
  margin: 18px 0 10px;
  color: var(--c-text-strong);
}
.fn-link {
  color: var(--c-accent);
  text-decoration: none;
}
.section-link {
  margin-left: var(--space-3);
  font-size: var(--fs-xs);
  font-weight: var(--fw-regular);
  color: var(--c-accent);
  text-decoration: none;
}
.prop-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: var(--space-3);
}
.prop-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
}
.prop-card.degraded {
  border-color: var(--c-warning);
}
.prop-card.unavailable {
  border-color: var(--c-danger);
  background: var(--c-danger-soft);
}
.prop-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.prop-name {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.prop-value-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 6px 0 8px;
  flex-wrap: wrap;
}
.value {
  font-size: 20px;
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
  word-break: break-all;
}
.unavailable-text {
  color: var(--c-danger);
}
.warn-icon {
  color: var(--c-warning);
  font-size: 16px;
  cursor: help;
}
.degraded-tag {
  cursor: help;
}
.masked-text {
  color: var(--text-tertiary);
  letter-spacing: 2px;
}
.masked-tag {
  cursor: help;
}
.prop-card.masked {
  background: var(--bg-subtle);
}
.prop-badges {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  font-size: var(--fs-xs);
}
.badge-src {
  color: var(--c-text);
}
.badge-time {
  color: var(--c-text-muted);
}
.prop-formula {
  margin-top: 6px;
}
.alias-box {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.chip {
  margin: 0;
}
.links-area {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.link-block {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
}
.link-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: var(--space-2);
}
.link-arrow {
  font-size: 16px;
  color: var(--c-accent);
  font-weight: var(--fw-bold);
}
.link-name {
  font-weight: var(--fw-semibold);
  color: var(--c-text-strong);
}
.link-target-type {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
}
.link-targets {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.target-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-md);
  padding: 6px 10px;
  cursor: pointer;
}
.target-item:hover {
  background: var(--bg-hover);
}
.target-display {
  font-weight: var(--fw-medium);
}
.target-id {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--c-text-muted);
}
.empty-text {
  color: var(--c-text-faint);
  font-size: var(--fs-xs);
}
code {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  background: var(--bg-sunken);
  padding: 1px 5px;
  border-radius: var(--radius-xs);
}
</style>
