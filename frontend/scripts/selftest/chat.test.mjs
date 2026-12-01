/**
 * AI 问答会话（2026-12-01）：新建 / 列表 / 读取 / 删除、按场景隔离、追问带的历史、被中断的提问。
 * 不需要大模型（真实多轮问答见 ai-chat.test.mjs）。
 */
import { call, expectErr, assert, setup } from './lib.mjs'
const { buildHistory } = await import('./.out/bundle.mjs')

console.log('== chat（会话）')
await setup()
const s1 = await call('POST', '/api/chat/sessions')
assert(s1.title === '新会话' && s1.turns === 0 && s1.running === false, '新建会话：标题「新会话」，没有问答')
const s2 = await call('POST', '/api/chat/sessions')
const list = await call('GET', '/api/chat/sessions')
assert(list.length === 2 && list[0].id === s2.id, '会话列表按最近活动倒序，新建的在最上面')

await expectErr('AI 没配置时不能提问，也不留半截记录', 'POST', `/api/chat/sessions/${s1.id}/ask`, { query: '常压塔底泵A 怎么样' })
assert((await call('GET', `/api/chat/sessions/${s1.id}`)).turns.length === 0, '提问被挡住后会话里仍然没有问答')
await expectErr('空问题', 'POST', `/api/chat/sessions/${s1.id}/ask`, { query: '  ' })

// 按场景隔离：带着场景头只看到本场景的会话，别的场景看不到；也不能越过场景去读、去删
const { dispatch } = await import('./.out/bundle.mjs')
const H = (code) => ({ 'X-Onto-Scenario': code })
const inEq = (await dispatch({ method: 'POST', url: '/api/chat/sessions', headers: H('equipment-ops') })).data
const seeEq = (await dispatch({ method: 'GET', url: '/api/chat/sessions', headers: H('equipment-ops') })).data
const seeCc = (await dispatch({ method: 'GET', url: '/api/chat/sessions', headers: H('customer-chasing') })).data
assert(seeEq.length === 1 && seeEq[0].id === inEq.id && seeCc.length === 0, '会话按场景隔离：设备场景里新建的，客户催货场景里看不到')
assert((await dispatch({ method: 'GET', url: `/api/chat/sessions/${inEq.id}`, headers: H('customer-chasing') })).code !== 0, '别的场景读不到这个会话')
assert((await dispatch({ method: 'DELETE', url: `/api/chat/sessions/${inEq.id}`, headers: H('customer-chasing') })).code !== 0, '别的场景也删不掉它')
await dispatch({ method: 'DELETE', url: `/api/chat/sessions/${inEq.id}`, headers: H('equipment-ops') })
await expectErr('读不存在的会话', 'GET', '/api/chat/sessions/99999')

// 追问带的历史
{
  const mk = (i, status = 'done') => ({ id: 't' + i, query: '问题' + i, answer: '回答' + i, status })
  const h = buildHistory([mk(1), mk(2, 'error'), mk(3), { id: 'x', query: '还在答', status: 'running' }])
  assert(
    h.length === 4 && h[0].content === '问题1' && h[1].content === '回答1' && h[2].content === '问题3' && h[3].content === '回答3',
    '追问只带已答完的问答，出错的、还在回答的不带，按时间正序'
  )
  const many = Array.from({ length: 12 }, (_, i) => mk(i + 1))
  const h2 = buildHistory(many)
  assert(h2.length === 16 && h2[0].content === '问题5' && h2[15].content === '回答12', '最多带最近 8 轮')
  const big = Array.from({ length: 6 }, (_, i) => ({ id: 'b' + i, query: '问' + i, answer: '字'.repeat(3500), status: 'done' }))
  const h3 = buildHistory(big)
  assert(h3.length < 12 && h3.length >= 2 && h3.every((m) => m.role === 'user' || m.content.length < 3100), '字数太多时从最旧的开始舍弃，单条回答最多带 3000 字')
}

// 系统提示词：同会话里相同的只存一份，读出来每条都有
const { db } = await import('./.out/bundle.mjs')
const row = db.get('chatSession', s1.id)
const P = '提示词'.repeat(50)
row.turns = [
  { id: 'a', query: 'q1', answer: 'a1', status: 'done', system_prompt: P, steps: [], refs: {}, meta: {} },
  { id: 'b', query: 'q2', answer: 'a2', status: 'done', steps: [], refs: {}, meta: {} },
  { id: 'c', query: 'q3', answer: '', status: 'error', error: 'x' },
]
const got = await call('GET', `/api/chat/sessions/${s1.id}`)
assert(got.turns[0].system_prompt === P && got.turns[1].system_prompt === P && got.turns[2].system_prompt == null, '读会话时给答完的每条补回系统提示词，出错的不补')

// 页面刷新时还在回答的提问：下次读取标成被中断，不会一直转圈
row.turns = [{ id: 'r', query: '还在答', status: 'running', created_at: new Date().toISOString() }]
const healed = await call('GET', `/api/chat/sessions/${s1.id}`)
assert(healed.turns[0].status === 'error' && healed.turns[0].error.includes('中断'), '重启后还显示「回答中」的提问，标成被中断')
assert((await call('GET', '/api/chat/sessions'))[0].running === false, '列表里也不再显示回答中')

await call('DELETE', `/api/chat/sessions/${s1.id}`)
assert((await call('GET', '/api/chat/sessions')).length === 1, '删除会话')
await expectErr('删除后再读', 'GET', `/api/chat/sessions/${s1.id}`)
await call('DELETE', `/api/chat/sessions/${s2.id}`)
await call('POST', '/api/demo/reset')
console.log('\n会话通过')
