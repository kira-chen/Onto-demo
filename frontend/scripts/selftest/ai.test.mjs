/**
 * AI 问答真实链路（需要：Vite dev server 在 5175 且 .env.local 已配密钥；先 SELFTEST_LLM=1 node build.mjs）。
 * 把相对路径的 /llm 请求转发到本机 Vite 代理，由代理注入密钥。
 */
const origFetch = globalThis.fetch
globalThis.fetch = (url, init) => origFetch(String(url).startsWith('/') ? 'http://localhost:5175' + url : url, init)
const { call, assert, setup } = await import('./lib.mjs')
console.log('== ai (真实模型)')
await setup()
const st = await call('GET', '/api/playground/status')
assert(st.ai_ready === true, `AI 已配置：${st.provider} / ${st.model}`)
const q = '常压塔底泵A 现在的健康状况怎么样？最该先处理什么？'
const t0 = Date.now()
const r = await call('POST', '/api/playground/query', { query: q })
console.log(`  回答（${((Date.now() - t0) / 1000).toFixed(1)}s，LLM ${r.meta.llm_calls} 次，工具 ${r.meta.tool_calls} 次）：\n  ` + r.answer.replace(/\n/g, '\n  ').slice(0, 900))
const tools = r.steps.filter((s) => s.kind === 'tool').map((s) => s.title.replace('工具执行 · ', ''))
console.log('  工具调用序列:', tools.join(' → '))
assert(tools.some((t) => t.startsWith('fn_')), 'AI 调用了函数层工具')
assert(r.answer.length > 20, '给出了回答')
await call('POST', '/api/scenarios/equipment-ops/uninstall')
