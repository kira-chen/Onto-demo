<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import * as api from '../api'
import { relativeTime } from '../utils/format'
import ChatTurn from '../components/ChatTurn.vue'

/**
 * AI 问答：带历史会话的对话框。左边是会话列表（新建、切换、删除），右边是当前会话里的一问一答，
 * 底部输入框在当前会话里连续追问（追问时带上之前的对话）。
 * 提问立即返回，回答在后台跑；还有会话在回答时每 1.5 秒取一次结果，所以切走再切回来回答也在。
 * 点「新建会话」只是清空右侧；第一次发问时才真正建出这个会话，不留空会话。
 */

const status = ref(null)
const sessions = ref([])
const currentId = ref(null)
const turns = ref([])
const draft = ref('')
const sending = ref(false)
const scroller = ref(null)
let poll = null

const examples = computed(() => status.value?.sample_questions || [])
const running = computed(() => turns.value.some((t) => t.status === 'running'))

async function loadList() {
  sessions.value = (await api.chatSessions()) || []
}
async function loadCurrent() {
  if (currentId.value == null) {
    turns.value = []
    return
  }
  try {
    turns.value = (await api.chatSession(currentId.value)).turns
  } catch {
    // 会话已不在（被删了）：回到新会话
    currentId.value = null
    turns.value = []
  }
}

/** 有会话在回答时轮询，全部答完就停 */
function syncPolling() {
  const need = running.value || sessions.value.some((s) => s.running)
  if (need && !poll) {
    poll = setInterval(async () => {
      try {
        await Promise.all([loadList(), loadCurrent()])
      } catch {
        /* 拦截器已提示 */
      }
      syncPolling()
    }, 1500)
  } else if (!need && poll) {
    clearInterval(poll)
    poll = null
  }
}
onBeforeUnmount(() => clearInterval(poll))

onMounted(async () => {
  try {
    status.value = await api.playgroundStatus()
    await loadList()
    if (sessions.value.length) await open(sessions.value[0].id)
  } catch {
    /* 拦截器已提示 */
  }
  syncPolling()
})

async function open(id) {
  currentId.value = id
  await loadCurrent()
  syncPolling()
}
function newChat() {
  currentId.value = null
  turns.value = []
}

async function removeSession(s) {
  try {
    await ElMessageBox.confirm(`删除会话「${s.title}」后不能恢复。`, '删除会话', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' })
  } catch {
    return
  }
  try {
    await api.deleteChatSession(s.id)
    await loadList()
    if (currentId.value === s.id) {
      if (sessions.value.length) await open(sessions.value[0].id)
      else newChat()
    }
  } catch {
    /* 拦截器已提示 */
  }
}

async function send(text) {
  const q = String(text ?? draft.value).trim()
  if (!q || sending.value || running.value) return
  sending.value = true
  try {
    if (currentId.value == null) currentId.value = (await api.createChatSession()).id
    await api.askInChat(currentId.value, q)
    draft.value = ''
    await Promise.all([loadList(), loadCurrent()])
    syncPolling()
  } catch {
    /* 拦截器已提示；问题留在输入框里 */
    if (currentId.value != null && !turns.value.length) await loadCurrent()
  } finally {
    sending.value = false
  }
}

/** Enter 发送，Shift+Enter 换行；输入法选字时的 Enter 不算发送 */
function onKey(e) {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return
  e.preventDefault()
  send()
}

/** 新增一问或回答出来后，把最后一问的开头滚到可见位置（回答再长也从头读起） */
watch(
  () => turns.value.map((t) => t.id + t.status).join('|') + '#' + currentId.value,
  async () => {
    await nextTick()
    const box = scroller.value
    const last = box?.querySelector('.turn:last-child')
    if (!box || !last) return
    box.scrollTop += last.getBoundingClientRect().top - box.getBoundingClientRect().top - 8
  }
)
</script>

<template>
  <div class="page-grid chat-grid">
    <aside class="side-list chat-side">
      <el-button type="primary" size="small" class="new-btn" @click="newChat">新建会话</el-button>
      <div class="side-scroll">
        <div v-for="s in sessions" :key="s.id" class="side-item" :class="{ active: s.id === currentId }" @click="open(s.id)">
          <div class="side-name">
            <span class="s-title">{{ s.title }}</span>
            <a href="#" class="s-del" title="删除会话" @click.prevent.stop="removeSession(s)">×</a>
          </div>
          <div class="side-meta">{{ relativeTime(s.updated_at) }}<template v-if="s.running"> · 回答中</template></div>
        </div>
        <div v-if="!sessions.length" class="empty-hint">还没有会话</div>
      </div>
    </aside>

    <main class="chat-main">
      <el-alert
        v-if="status && !status.ai_ready"
        type="warning"
        :closable="false"
        class="cfg-alert"
        title="AI 服务未配置，暂时问不了"
        description="本地模式：把 frontend/.env.local.example 复制为 .env.local 填入密钥，重启 npm run dev。"
      />

      <div ref="scroller" class="chat-scroll">
        <div v-if="!turns.length" class="chat-empty">
          <template v-if="examples.length">
            <span class="examples-label">试试问：</span>
            <el-tag v-for="ex in examples" :key="ex" class="example-tag" effect="plain" @click="send(ex)">{{ ex }}</el-tag>
          </template>
        </div>
        <ChatTurn v-for="t in turns" :key="t.id" :turn="t" />
      </div>

      <div class="chat-input">
        <el-input v-model="draft" type="textarea" :autosize="{ minRows: 1, maxRows: 6 }" placeholder="输入问题，Enter 发送，Shift + Enter 换行" @keydown="onKey" />
        <el-button type="primary" :loading="sending || running" :disabled="!draft.trim()" @click="send()">{{ running ? '回答中' : '发送' }}</el-button>
      </div>
    </main>
  </div>
</template>

<style scoped>
/* 整页撑满：顶栏 60px、主区上下内边距各 space-4 之外都归对话 */
.chat-grid {
  height: calc(100vh - 60px - 2 * var(--space-4));
  min-height: 420px;
  align-items: stretch;
}
.chat-side {
  position: static;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.side-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.s-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.s-del {
  visibility: hidden;
  color: var(--c-text-faint);
  text-decoration: none;
}
.side-item:hover .s-del {
  visibility: visible;
}
.s-del:hover {
  color: var(--c-danger);
}

.chat-main {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
  min-height: 0;
  background: var(--bg-surface);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  padding: var(--space-4) var(--space-5);
}
.cfg-alert {
  flex-shrink: 0;
  border-radius: var(--radius-md);
}
.chat-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-right: var(--space-2);
}
.chat-empty {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding-top: var(--space-4);
}
.examples-label {
  font-size: var(--fs-sm);
  color: var(--c-text-muted);
}
.example-tag {
  cursor: pointer;
  height: auto;
  white-space: normal;
  line-height: 1.6;
  padding: 2px var(--space-3);
}
.chat-input {
  flex-shrink: 0;
  display: flex;
  align-items: flex-end;
  gap: var(--space-3);
}
.chat-input :deep(.el-textarea) {
  flex: 1;
}
</style>
