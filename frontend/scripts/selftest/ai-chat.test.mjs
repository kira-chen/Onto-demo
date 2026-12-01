/**
 * AI 问答多轮会话真实链路（需要：Vite dev server 在 5175 且 .env.local 已配密钥；先 SELFTEST_LLM=1 node build.mjs）。
 * 验证：追问能接上文（代词）、新会话没有上文、说「好」才执行建议的动作、说「先不用」不执行、存下来的会话多大。
 */
const origFetch = globalThis.fetch
globalThis.fetch = (url, init) => origFetch(String(url).startsWith('/') ? 'http://localhost:5175' + url : url, init)
const { call, assert, setup } = await import('./lib.mjs')
console.log('== ai-chat（真实模型，多轮）')
await setup()
assert((await call('GET', '/api/playground/status')).ai_ready === true, 'AI 已配置')

const ask = async (sid, query) => {
  const t0 = Date.now()
  await call('POST', `/api/chat/sessions/${sid}/ask`, { query })
  for (;;) {
    await new Promise((r) => setTimeout(r, 1500))
    const s = await call('GET', `/api/chat/sessions/${sid}`)
    const t = s.turns[s.turns.length - 1]
    if (t.status !== 'running') {
      const tools = (t.steps || []).filter((x) => x.kind === 'tool').map((x) => x.title.replace('工具执行 · ', ''))
      console.log(`\n  Q: ${query}\n  (${Math.round((Date.now() - t0) / 1000)}s，${t.status}) 工具：${tools.join(' → ') || '无'}\n  A: ${(t.answer || t.error || '').replace(/\n/g, '\n     ').slice(0, 700)}`)
      return { ...t, tools, session: s }
    }
    if (Date.now() - t0 > 300000) throw new Error('回答超时')
  }
}
const eqStatus = async (id) => (await call('GET', `/api/objects/Equipment/${id}`)).properties.find((p) => p.api_name === 'status').raw_value

// 1. 追问接得上文
const a = (await call('POST', '/api/chat/sessions')).id
const t1 = await ask(a, '常压塔底泵A 现在的健康状况怎么样？')
assert(t1.status === 'done' && t1.answer.length > 20, '第一问答完')
const t2 = await ask(a, '它的备用泵是哪台？')
assert(t2.status === 'done' && t2.answer.includes('常压塔底泵B'), '追问「它的备用泵」：接上文，答出常压塔底泵B')
const sa = t2.session
assert(sa.title.startsWith('常压塔底泵A') && sa.turns.length === 2, '会话标题取第一个问题，两轮问答都在')
console.log(`  会话存下来的大小：${JSON.stringify(sa).length} 字符（两轮）`)

// 2. 新会话没有上文
const b = (await call('POST', '/api/chat/sessions')).id
const t3 = await ask(b, '它的备用泵是哪台？')
assert(!/已(查到|确认)[^。]*常压塔底泵B/.test(t3.answer) || /哪台|哪一台|指的是|请问|没有说明|不清楚/.test(t3.answer), '新会话里问「它」：没有上文，不会凭空猜出设备')

// 3. 追问时说「好」才执行
const before = await eqStatus('10004302')
const c = (await call('POST', '/api/chat/sessions')).id
const t4 = await ask(c, '常压塔底泵B 要不要转检修？先别执行，只告诉我建议。')
assert(!t4.tools.some((x) => x.startsWith('act_')) && (await eqStatus('10004302')) === before, '只是询问：没有执行动作')
const t5 = await ask(c, '好，改成检修中，原因：连续追问测试')
assert(t5.tools.some((x) => x === 'act_changeEquipmentStatus') && (await eqStatus('10004302')) === '30', '追问里明确说「改成检修中」：执行了动作，状态变成 30')

// 4. 说「先不用」不执行
const d = (await call('POST', '/api/chat/sessions')).id
await ask(d, '常压塔底泵A 要不要转检修？先别执行，只告诉我建议。')
const t7 = await ask(d, '先不用，再观察一下')
assert(!t7.tools.some((x) => x.startsWith('act_')) && (await eqStatus('10004301')) === '10', '说「先不用」：不执行，设备状态不变')

for (const id of [a, b, c, d]) await call('DELETE', `/api/chat/sessions/${id}`)
await call('POST', '/api/scenarios/equipment-ops/uninstall')
console.log('\n多轮会话真实链路通过')
