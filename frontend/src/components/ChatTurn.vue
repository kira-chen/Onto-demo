<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { Loading } from '@element-plus/icons-vue'
import { goObject } from '../utils/format'

/**
 * AI 问答里的一问一答：右侧是用户的问题，下面是回答（Markdown，对象编号可点）；
 * 回答下方「看执行链路」展开 AI 每一步查了什么（含系统提示词）。回答中显示已用时，出错显示原因。
 */
const props = defineProps({ turn: { type: Object, required: true } })
const router = useRouter()

const showTrace = ref(false)
const sec = ref(0)
let timer = null
const tick = () => (sec.value = Math.max(0, Math.round((Date.now() - new Date(props.turn.created_at).getTime()) / 1000)))
watch(
  () => props.turn.status,
  (s) => {
    clearInterval(timer)
    if (s === 'running') {
      tick()
      timer = setInterval(tick, 1000)
    }
  },
  { immediate: true }
)
onBeforeUnmount(() => clearInterval(timer))

/** 大模型输出按 Markdown 渲染（marked 转 HTML + DOMPurify 净化），回答里出现的对象编号渲染成链接 */
const html = computed(() => {
  let out = DOMPurify.sanitize(marked.parse(String(props.turn.answer || ''), { gfm: true, breaks: true }))
  const refs = props.turn.refs || {}
  for (const id of Object.keys(refs).sort((a, b) => b.length - a.length)) {
    const esc = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(`(?<![\\w/-])${esc}(?![\\w-])`, 'g'), `<a href="#" class="obj-ref" data-type="${refs[id]}" data-id="${id}">${id}</a>`)
  }
  return out
})

function onAnswerClick(e) {
  const a = e.target.closest('a.obj-ref')
  if (!a) return
  e.preventDefault()
  goObject(router, a.dataset.type, a.dataset.id)
}

const pretty = (v) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2))
const stepIcon = (kind) => (kind === 'llm' ? '🧠' : '🔧')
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
  <div class="turn">
    <div class="q"><div class="q-bubble">{{ turn.query }}</div></div>

    <div class="a">
      <div v-if="turn.status === 'running'" class="a-wait">
        <el-icon class="is-loading"><Loading /></el-icon>
        正在查询…已用 {{ sec }} 秒
      </div>
      <div v-else-if="turn.status === 'error'" class="a-err">{{ turn.error }}</div>
      <template v-else>
        <div class="md-body" @click="onAnswerClick" v-html="html"></div>
        <div class="a-foot">
          <span>查了 {{ turn.meta.tool_calls }} 次数据，用时 {{ (turn.meta.total_latency_ms / 1000).toFixed(1) }} 秒</span>
          <el-button link type="primary" size="small" @click="showTrace = !showTrace">{{ showTrace ? '收起执行链路' : '看执行链路' }}</el-button>
        </div>

        <div v-if="showTrace" class="trace">
          <div class="trace-meta">
            {{ turn.meta.model }} · 大模型 {{ turn.meta.llm_calls }} 次 · 工具 {{ turn.meta.tool_calls }} 次 · tokens 入 {{ turn.meta.total_input_tokens }} / 出 {{ turn.meta.total_output_tokens }}
          </div>
          <details class="sys-prompt">
            <summary>系统提示词（含今天日期与业务对象简表）</summary>
            <pre class="mono">{{ turn.system_prompt }}</pre>
          </details>
          <div v-for="s in turn.steps" :key="s.seq" class="step" :class="s.kind">
            <div class="step-head">
              <span>{{ stepIcon(s.kind) }}</span>
              <span class="step-seq">#{{ s.seq }}</span>
              <span class="step-title">{{ s.title }}</span>
              <span v-if="s.input && s.input.http" class="step-http">{{ s.input.http }}</span>
              <span class="step-chips"><el-tag v-for="c in metaChips(s)" :key="c" size="small" effect="plain">{{ c }}</el-tag></span>
            </div>
            <details>
              <summary>{{ s.kind === 'llm' ? '输入（本轮新增给模型的内容）' : '输入' }}</summary>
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
  </div>
</template>

<style scoped>
.turn {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-bottom: var(--space-6);
}
.q {
  display: flex;
  justify-content: flex-end;
}
.q-bubble {
  max-width: 78%;
  padding: var(--space-2) var(--space-4);
  border-radius: var(--radius-lg);
  background: var(--bg-selected);
  color: var(--c-text-strong);
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}
.a {
  color: var(--c-text);
  line-height: 1.7;
}
.a-wait {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--c-text-muted);
  font-size: var(--fs-sm);
}
.a-err {
  color: var(--c-danger);
  font-size: var(--fs-sm);
}
.a-foot {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-top: var(--space-2);
  font-size: var(--fs-xs);
  color: var(--c-text-faint);
}
.trace {
  margin-top: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-md);
  background: var(--bg-surface);
}
.trace-meta {
  font-size: var(--fs-xs);
  color: var(--c-text-muted);
  margin-bottom: var(--space-3);
}
.sys-prompt {
  margin-bottom: var(--space-3);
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
  font-family: var(--font-mono);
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

/* Markdown 渲染体（v-html 内容需用 :deep 命中） */
.md-body :deep(a.obj-ref) {
  font-family: var(--font-mono);
  font-size: 0.92em;
  color: var(--c-accent);
  text-decoration: none;
  border-bottom: 1px dashed var(--c-accent);
}
.md-body :deep(> :first-child) {
  margin-top: 0;
}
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
</style>
