/**
 * AI 问答的会话（2026-12-01）：像豆包 / WorkBuddy 那样有历史会话，可以新建、切换、在当前会话里连续追问。
 *
 * 一个会话 = 一串「问 + 答」。追问时把之前已答完的问答（问题和最终回答的文字）带给模型，
 * 工具调用的中间结果不带——模型需要最新数据时自己重新查。
 * 提问立即返回「回答中」的一条，回答在后台跑；页面轮询会话取结果，所以切走再切回来、回答也不会丢。
 * 页面刷新时还在回答的那条没法接着跑，下次读取时标成「被中断」。
 *
 * 存在本地数据层的 chatSession 表（随浏览器本地存储）。为了不撑爆存储，链路只留精简版：
 * 工具输出超过 4000 字的只留前段；同一会话里相同的系统提示词只存一份；
 * 最多 40 个会话、总量约 1.5MB，超了从最久没动的会话删起。
 */
import { BizError, db } from '../db'
import { route } from '../router'
import { run as runQuery, ensureReady } from './playground'

const HISTORY_TURNS = 8 // 追问最多带最近几轮
const HISTORY_CHARS = 12000 // 带上的文字总量上限
const ANSWER_CHARS = 3000 // 单条回答带上的上限
const OUTPUT_CHARS = 4000 // 工具输出存多少
const MAX_REFS = 300
const MAX_SESSIONS = 40
const MAX_BYTES = 1500000

/** 正在后台回答的提问（turn id） */
const inflight = new Set()

const codeOf = (scope) => scope?.code ?? null
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

/** 追问时带给模型的对话：已答完的问答，从新往旧取，受轮数与字数限制，返回按时间正序 */
export function buildHistory(turns) {
  const cut = (a) => (a.length > ANSWER_CHARS ? a.slice(0, ANSWER_CHARS) + '…（后面略）' : a)
  const picked = []
  let chars = 0
  for (const t of (turns || []).filter((x) => x.status === 'done' && x.answer).slice(-HISTORY_TURNS).reverse()) {
    chars += t.query.length + cut(t.answer).length
    if (picked.length && chars > HISTORY_CHARS) break
    picked.push(t)
  }
  return picked.reverse().flatMap((t) => [
    { role: 'user', content: t.query },
    { role: 'assistant', content: cut(t.answer) },
  ])
}

/** 链路里出现过的「对象编号 → 对象类型」，回答里出现这些编号时页面渲染成可点的链接 */
function collectRefs(steps) {
  const refs = {}
  let n = 0
  const walk = (node, typeHint) => {
    if (node == null || typeof node !== 'object' || n >= MAX_REFS) return
    if (Array.isArray(node)) {
      node.forEach((x) => walk(x, typeHint))
      return
    }
    const type = typeof node.object_type === 'string' ? node.object_type : node.object_type?.api_name || typeHint
    if (typeof node.ontology_id === 'string' && type && !(node.ontology_id in refs)) {
      refs[node.ontology_id] = type
      n++
    }
    for (const v of Object.values(node)) walk(v, type)
  }
  for (const s of steps || []) if (s.kind === 'tool') walk(s.output, null)
  return refs
}

function clip(output) {
  const text = JSON.stringify(output)
  if (text == null || text.length <= OUTPUT_CHARS) return output
  return { 已截断: `输出较长，只保留前 ${OUTPUT_CHARS} 字`, 前段: text.slice(0, OUTPUT_CHARS) }
}

function slim(result) {
  return {
    answer: result.answer,
    meta: result.meta,
    system_prompt: result.system_prompt,
    refs: collectRefs(result.steps),
    steps: result.steps.map((s) => ({ ...s, output: s.kind === 'tool' ? clip(s.output) : s.output })),
  }
}

const INTERRUPTED = '这次提问被中断了（页面刷新或关闭时还没回答完），请重新提问'

/** 上次还在回答、这次启动后已经没人在跑的提问，标成被中断 */
function heal(session) {
  let changed = false
  for (const t of session.turns) {
    if (t.status === 'running' && !inflight.has(t.id)) {
      t.status = 'error'
      t.error = INTERRUPTED
      changed = true
    }
  }
  if (changed) db.update('chatSession', session.id, { turns: session.turns })
  return session
}

function own(id, scope) {
  const s = db.get('chatSession', id)
  if (!s || s.scenario !== codeOf(scope)) throw new BizError('这个会话不存在，可能已经删除')
  return heal(s)
}

const brief = (s) => ({
  id: s.id,
  title: s.title,
  updated_at: s.updatedAt,
  turns: s.turns.length,
  running: s.turns.some((t) => t.status === 'running'),
})

export function list(scope) {
  return db
    .find('chatSession', (s) => s.scenario === codeOf(scope))
    .map(heal)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || b.id - a.id)
    .map(brief)
}

export function create(scope) {
  // 会话太多或占的地方太大时，删掉最久没动的（正在回答的不删）
  const idle = () => db.all('chatSession').filter((s) => !s.turns.some((t) => inflight.has(t.id))).sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)))
  while (db.count('chatSession', () => true) >= MAX_SESSIONS || (db.count('chatSession', () => true) > 1 && JSON.stringify(db.all('chatSession')).length > MAX_BYTES)) {
    const oldest = idle()[0]
    if (!oldest) break
    db.remove('chatSession', oldest.id)
  }
  const s = db.insert('chatSession', { scenario: codeOf(scope), title: '新会话', turns: [] })
  return brief(s)
}

export function get(id, scope) {
  const s = db.clone(own(id, scope))
  // 存的时候相同的系统提示词只留了一份，读出来补回每一条
  let prompt = null
  for (const t of s.turns) {
    if (t.system_prompt != null) prompt = t.system_prompt
    else if (t.status === 'done') t.system_prompt = prompt
  }
  return s
}

export function remove(id, scope) {
  own(id, scope)
  db.remove('chatSession', id)
  return { deleted: true }
}

/** 提一个问题：立刻返回「回答中」，回答在后台跑完后写回会话 */
export function ask(id, query, role, scope) {
  const q = query == null ? '' : String(query).trim()
  if (!q) throw new BizError('请输入要问的问题')
  ensureReady()
  const s = own(id, scope)
  if (s.turns.some((t) => t.status === 'running')) throw new BizError('上一个问题还在回答，等它答完再追问')

  const history = buildHistory(s.turns)
  const turn = { id: uid(), query: q, status: 'running', created_at: new Date().toISOString() }
  s.turns.push(turn)
  db.update('chatSession', s.id, { turns: s.turns, title: s.turns.length === 1 ? (q.length > 24 ? q.slice(0, 24) + '…' : q) : undefined })
  inflight.add(turn.id)

  const finish = (patch) => {
    inflight.delete(turn.id)
    const cur = db.get('chatSession', s.id)
    const t = cur?.turns.find((x) => x.id === turn.id)
    if (!t) return // 回答期间会话被删了
    Object.assign(t, patch)
    // 和上一条答完的提示词一样就不再存第二份
    if (t.system_prompt != null) {
      const prev = [...cur.turns.slice(0, cur.turns.indexOf(t))].reverse().find((x) => x.system_prompt != null)
      if (prev && prev.system_prompt === t.system_prompt) delete t.system_prompt
    }
    db.update('chatSession', cur.id, { turns: cur.turns })
    db.save()
  }
  runQuery(q, role, scope, history).then(
    (r) => finish({ status: 'done', ...slim(r) }),
    (e) => finish({ status: 'error', error: e instanceof BizError ? e.message : '回答失败：' + (e?.message || e) })
  )
  return db.clone(turn)
}

route('GET', '/api/chat/sessions', ({ scope }) => list(scope))
route('POST', '/api/chat/sessions', ({ scope }) => create(scope))
route('GET', '/api/chat/sessions/:id', ({ params, scope }) => get(params.id, scope))
route('DELETE', '/api/chat/sessions/:id', ({ params, scope }) => remove(params.id, scope))
route('POST', '/api/chat/sessions/:id/ask', ({ params, body, role, scope }) => ask(params.id, body?.query, role, scope))
