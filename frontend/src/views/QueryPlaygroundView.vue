<script setup>
import { goObject } from '../utils/format'
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import * as api from '../api'

/**
 * AI 问答：用业务语言提问，AI 通过本体的检索 / 取数工具与函数层多跳取数后作答。
 * 默认只展示最终回答；「看执行链路」展开每一步的输入 / 输出（含完整 prompt），用于讲解与排查。
 * 示例问题来自已装入场景包的 sample_questions。回答里出现的对象编号可点，跳到对象详情。
 */

const router = useRouter()
const status = ref(null)
const query = ref('')
const running = ref(false)
const result = ref(null)
const elapsed = ref(0)
const showTrace = ref(false)
let timer = null

const examples = computed(() => status.value?.sample_questions || [])

/**
 * 从执行链路的工具输出里收集「对象编号 → 对象类型」，回答里出现这些编号时渲染成链接。
 * 覆盖：search_object 的 hits、get_object 的对象、函数输出里带 ontology_id 的 rows / result。
 */
const objectIndex = computed(() => {
  const idx = new Map()
  const walk = (node, typeHint) => {
    if (node == null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach((n) => walk(n, typeHint))
      return
    }
    const type = typeof node.object_type === 'string' ? node.object_type : node.object_type?.api_name || typeHint
    if (typeof node.ontology_id === 'string' && type) idx.set(node.ontology_id, type)
    for (const v of Object.values(node)) walk(v, type)
  }
  for (const s of result.value?.steps || []) if (s.kind === 'tool') walk(s.output, null)
  return idx
})

onMounted(async () => {
  try {
    status.value = await api.playgroundStatus()
  } catch (e) {
    /* 拦截器已提示 */
  }
})

async function run() {
  if (!query.value.trim() || running.value) return
  running.value = true
  result.value = null
  elapsed.value = 0
  timer = setInterval(() => (elapsed.value += 1), 1000)
  try {
    result.value = await api.playgroundQuery(query.value.trim())
  } catch (e) {
    /* 拦截器已提示 */
  } finally {
    clearInterval(timer)
    running.value = false
  }
}

function pretty(v) {
  if (v === undefined || v === null) return ''
  if (typeof v === 'string') return v
  return JSON.stringify(v, null, 2)
}

/** 大模型输出按 Markdown 渲染（marked 转 HTML + DOMPurify 净化，防 LLM 输出夹带标签），已知对象编号渲染成链接 */
function renderMd(text) {
  let html = DOMPurify.sanitize(marked.parse(String(text || ''), { gfm: true, breaks: true }))
  const ids = [...objectIndex.value.keys()].sort((a, b) => b.length - a.length)
  for (const id of ids) {
    const type = objectIndex.value.get(id)
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    html = html.replace(new RegExp(`(?<![\\w/-])${esc}(?![\\w-])`, 'g'), `<a href="#" class="obj-ref" data-type="${type}" data-id="${id}">${id}</a>`)
  }
  return html
}

/** 回答里的对象链接：事件代理，跳对象详情 */
function onAnswerClick(e) {
  const a = e.target.closest('a.obj-ref')
  if (!a) return
  e.preventDefault()
  goObject(router, a.dataset.type, a.dataset.id)
}

function stepIcon(kind) {
  return kind === 'llm' ? '🧠' : '🔧'
}

function metaChips(step) {
  const m = step.meta || {}
  const chips = []
  if (m.latency_ms != null) chips.push(`${m.latency_ms} ms`)
  if (m.input_tokens != null) chips.push(`入 ${m.input_tokens} tok`)
  if (m.output_tokens != null) chips.push(`出 ${m.output_tokens} tok`)
  if (m.stop_reason) chips.push(m.stop_reason)
  return chips
}
</script>

<template>
  <div class="page">
    <el-alert
      v-if="status && !status.ai_ready"
      type="warning"
      :closable="false"
      class="cfg-alert"
      title="AI 服务未配置，暂时跑不了真实链路"
      description="本地模式：把 frontend/.env.local.example 复制为 .env.local 填入密钥，重启 npm run dev；后端模式：配置 backend/config/application-local.yml 并重启后端。"
    />

    <!-- 输入区 -->
    <div class="panel">
      <div class="panel-title">用户端 query</div>
      <div class="panel-sub">
        假设你是业务同事，在应用端用平时说话的方式提一个问题；系统会跑完整的执行链路并把每一步摊开给你看。
      </div>
      <el-input
        v-model="query"
        type="textarea"
        :rows="3"
        :disabled="running"
        :placeholder="examples[0] ? '例如：' + examples[0] : '用平时说话的方式提一个业务问题'"
        @keydown.enter.meta.prevent="run"
      />
      <div v-if="examples.length" class="examples">
        <span class="examples-label">试试：</span>
        <el-tag
          v-for="ex in examples"
          :key="ex"
          class="example-tag"
          effect="plain"
          @click="!running && (query = ex)"
        >{{ ex.length > 22 ? ex.slice(0, 22) + '…' : ex }}</el-tag>
      </div>
      <div class="run-row">
        <el-button type="primary" :loading="running" :disabled="!query.trim()" @click="run">
          {{ running ? `执行中… ${elapsed}s` : '提问' }}
        </el-button>
        <span v-if="running" class="run-hint">大模型要经过多轮决策和取数，一般 20~60 秒</span>
      </div>
    </div>

    <template v-if="result">
      <!-- 最终答案 -->
      <div class="panel answer-panel">
        <div class="panel-title">最终回答</div>
        <div class="answer-text md-body" v-html="renderMd(result.answer)" @click="onAnswerClick"></div>
        <div class="meta-row">
          <el-tag size="small" effect="plain">{{ result.meta.model }}</el-tag>
          <el-tag size="small" effect="plain">大模型调用 {{ result.meta.llm_calls }} 次</el-tag>
          <el-tag size="small" effect="plain">工具调用 {{ result.meta.tool_calls }} 次</el-tag>
          <el-tag size="small" effect="plain">
            tokens 入 {{ result.meta.total_input_tokens }} / 出 {{ result.meta.total_output_tokens }}
          </el-tag>
          <el-tag size="small" effect="plain">总耗时 {{ (result.meta.total_latency_ms / 1000).toFixed(1) }}s</el-tag>
          <el-button link type="primary" size="small" @click="showTrace = !showTrace">{{ showTrace ? '收起执行链路' : '看执行链路' }}</el-button>
        </div>
      </div>

      <!-- 链路步骤（默认收起） -->
      <div v-if="showTrace" class="panel">
        <div class="panel-title">执行链路（每一步的输入 / 输出）</div>
        <details class="sys-prompt">
          <summary>System Prompt（本次拼装结果，含今天日期与本体模型简表）</summary>
          <pre class="mono">{{ result.system_prompt }}</pre>
        </details>

        <div
          v-for="s in result.steps"
          :key="s.seq"
          class="step"
          :class="s.kind"
        >
          <div class="step-head">
            <span class="step-icon">{{ stepIcon(s.kind) }}</span>
            <span class="step-seq">#{{ s.seq }}</span>
            <span class="step-title">{{ s.title }}</span>
            <span v-if="s.input && s.input.http" class="step-http mono-inline">{{ s.input.http }}</span>
            <span class="step-chips">
              <el-tag v-for="c in metaChips(s)" :key="c" size="small" effect="plain">{{ c }}</el-tag>
            </span>
          </div>
          <details>
            <summary>{{ s.kind === 'llm' ? '输入（本轮发送给模型的完整 prompt：全部消息 + 工具定义）' : '输入' }}</summary>
            <pre class="mono">{{ pretty(s.input) }}</pre>
          </details>
          <details open>
            <summary>输出</summary>
            <pre class="mono">{{ pretty(s.output) }}</pre>
          </details>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.answer-text :deep(a.obj-ref) {
  font-family: var(--font-mono);
  font-size: 0.92em;
  color: var(--c-accent);
  text-decoration: none;
  border-bottom: 1px dashed var(--c-accent);
}
.page {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.cfg-alert {
  border-radius: var(--radius-md);
}
.panel {
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-5);
}
.panel-title {
  font-size: var(--fs-md);
  font-weight: 600;
  color: var(--c-text-strong);
  margin-bottom: var(--space-2);
}
.panel-sub {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  margin-bottom: var(--space-3);
}
.examples {
  margin-top: var(--space-3);
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.examples-label {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.example-tag {
  cursor: pointer;
}
.run-row {
  margin-top: var(--space-4);
  display: flex;
  align-items: center;
  gap: var(--space-3);
}
.run-hint {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.answer-panel {
  border-left: 3px solid var(--c-accent);
}
.answer-text {
  line-height: 1.7;
  color: var(--c-text);
}
/* Markdown 渲染体（v-html 内容需用 :deep 命中） */
.md-body :deep(h1),
.md-body :deep(h2),
.md-body :deep(h3),
.md-body :deep(h4) {
  color: var(--c-text-strong);
  margin: var(--space-4) 0 var(--space-2);
  font-size: var(--fs-md);
  font-weight: 600;
}
.md-body :deep(p) {
  margin: var(--space-2) 0;
}
.md-body :deep(ul),
.md-body :deep(ol) {
  margin: var(--space-2) 0;
  padding-left: var(--space-6);
}
.md-body :deep(li) {
  margin: var(--space-1) 0;
}
.md-body :deep(table) {
  border-collapse: collapse;
  margin: var(--space-3) 0;
  font-size: var(--fs-sm);
  display: block;
  max-width: 100%;
  overflow-x: auto;
}
.md-body :deep(th),
.md-body :deep(td) {
  border: 1px solid var(--border-base);
  padding: var(--space-1) var(--space-3);
  text-align: left;
}
.md-body :deep(th) {
  background: var(--bg-hover);
  color: var(--c-text-strong);
  font-weight: 600;
}
.md-body :deep(code) {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  background: var(--bg-hover);
  border-radius: var(--radius-xs);
  padding: 1px var(--space-1);
}
.md-body :deep(pre) {
  background: var(--bg-hover);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  padding: var(--space-3);
  overflow-x: auto;
}
.md-body :deep(pre code) {
  background: none;
  padding: 0;
}
.md-body :deep(blockquote) {
  border-left: 3px solid var(--border-base);
  margin: var(--space-2) 0;
  padding-left: var(--space-3);
  color: var(--c-text-muted);
}
.md-body :deep(hr) {
  border: none;
  border-top: 1px solid var(--border-soft);
  margin: var(--space-4) 0;
}
.meta-row {
  margin-top: var(--space-3);
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}
.sys-prompt {
  margin-bottom: var(--space-4);
}
.step {
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
  margin-bottom: var(--space-3);
}
.step.llm {
  border-left: 3px solid var(--c-accent);
}
.step.tool {
  border-left: 3px solid var(--c-success);
}
.step-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  margin-bottom: var(--space-2);
}
.step-seq {
  color: var(--c-text-faint);
  font-size: var(--fs-xs);
}
.step-title {
  font-weight: 600;
  color: var(--c-text-strong);
}
.step-http {
  color: var(--c-text-muted);
  font-size: var(--fs-xs);
}
.step-chips {
  margin-left: auto;
  display: flex;
  gap: var(--space-1);
}
details summary {
  cursor: pointer;
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
  user-select: none;
  padding: var(--space-1) 0;
}
pre.mono {
  font-family: var(--font-mono);
  font-size: var(--fs-xs);
  line-height: 1.6;
  background: var(--bg-hover);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-sm);
  padding: var(--space-3);
  margin: var(--space-1) 0 var(--space-2);
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 420px;
  overflow: auto;
}
.mono-inline {
  font-family: var(--font-mono);
}
</style>
