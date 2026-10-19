/**
 * 大模型调用客户端（浏览器侧）。对应后端 LlmClient + OpenAiCompatClient。
 *
 * 请求发到同源 /llm/**，由 Vite dev server 代理到真实模型服务并注入密钥（见 vite.config.js），
 * 浏览器里没有密钥。canonical 格式为 OpenAI chat/completions；provider=anthropic 时在本文件内
 * 做 Messages API 的双向转换，调用方无感。
 *
 * 韧性口径：退避重试（429/5xx/网络异常，最多 3 次）+ 优雅失败抛 BizError，由上层决定降级。
 * 埋点（provider / model / latency_ms / token 用量）随结果返回并打 console.info。
 */
import { BizError } from './db'
import { aiConfig } from './config'
import { providerOf } from './llmProviders'

const MAX_ATTEMPTS = 3
const BACKOFF_MS = [0, 1000, 3000]

export function llmReady() {
  return !!providerOf(aiConfig.provider) && aiConfig.configured
}

export function llmProvider() {
  return aiConfig.provider
}

export function llmModel() {
  return aiConfig.model
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function excerpt(s) {
  if (!s) return ''
  return s.length > 300 ? s.slice(0, 300) + '…' : s
}

/**
 * 单次 chat 调用（OpenAI 格式）。
 * @param model 模型 ID
 * @param messages [{role:'system'|'user'|'assistant'|'tool', content, tool_calls?, tool_call_id?}]
 * @param tools OpenAI 格式 [{type:'function', function:{name, description, parameters}}]，空 = 不带工具
 * @returns {message, finish_reason, usage:{prompt_tokens, completion_tokens}, latency_ms}
 */
export async function chat(model, messages, tools) {
  if (!llmReady()) {
    throw new BizError('AI 服务未配置（frontend/.env.local 的 LLM_PROVIDER / LLM_API_KEY），请配置或使用规则引擎模式')
  }
  const provider = providerOf(aiConfig.provider)
  const anthropic = provider.wire === 'anthropic'
  const url = '/llm' + provider.path
  const payload = JSON.stringify(anthropic ? toAnthropic(model, messages, tools) : toOpenAi(model, messages, tools))
  const begin = Date.now()
  let last = null
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      if (BACKOFF_MS[attempt - 1] > 0) await sleep(BACKOFF_MS[attempt - 1])
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), 180000)
      let resp
      try {
        resp = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          signal: ctrl.signal,
        })
      } finally {
        clearTimeout(timer)
      }
      const text = await resp.text()
      if (resp.status === 429 || resp.status >= 500) {
        last = new BizError(`HTTP ${resp.status}: ${excerpt(text)}`)
        console.warn(`LLM 调用可重试失败 vendor=${aiConfig.provider} model=${model} attempt=${attempt} status=${resp.status}`)
        continue
      }
      if (resp.status !== 200) {
        throw new BizError(`AI 调用失败 HTTP ${resp.status}: ${excerpt(text)}`)
      }
      const result = anthropic ? parseAnthropic(text, begin) : parseOpenAi(text, begin)
      console.info(
        `LLM 调用完成 vendor=${aiConfig.provider} model=${model} latency=${result.latency_ms}ms in=${result.usage.prompt_tokens} out=${result.usage.completion_tokens}`
      )
      return result
    } catch (e) {
      if (e instanceof BizError) throw e
      last = e
      console.warn(`LLM 调用网络异常 vendor=${aiConfig.provider} model=${model} attempt=${attempt}:`, e?.message)
    }
  }
  console.error(`LLM 调用失败（重试耗尽） vendor=${aiConfig.provider} model=${model} latency=${Date.now() - begin}ms`, last)
  throw new BizError('AI 调用失败: ' + (last ? last.message : '未知错误'))
}

/** 单轮补全（对应 LlmClient.complete）：返回 {text, meta} */
export async function complete(prompt, model = aiConfig.model) {
  const r = await chat(model, [{ role: 'user', content: prompt }], null)
  const content = r.message?.content
  return {
    text: content == null ? '' : String(content),
    meta: {
      provider: aiConfig.provider,
      model,
      latency_ms: r.latency_ms,
      input_tokens: r.usage?.prompt_tokens,
      output_tokens: r.usage?.completion_tokens,
      stop_reason: String(r.finish_reason),
    },
  }
}

/* ---------------- OpenAI 兼容 ---------------- */
function toOpenAi(model, messages, tools) {
  const body = { model, messages, max_tokens: aiConfig.maxTokens, stream: false }
  if (tools && tools.length) {
    body.tools = tools
    body.tool_choice = 'auto'
  }
  return body
}

function parseOpenAi(text, begin) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new BizError('AI 响应解析失败: ' + excerpt(text))
  }
  const choices = Array.isArray(parsed.choices) ? parsed.choices : []
  if (!choices.length) throw new BizError('AI 响应缺少 choices: ' + excerpt(text))
  const usage = parsed.usage || {}
  return {
    message: choices[0].message,
    finish_reason: choices[0].finish_reason,
    usage: { prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens },
    latency_ms: Date.now() - begin,
  }
}

/* ---------------- Anthropic Messages API 转换 ---------------- */
function toAnthropic(model, messages, tools) {
  const system = messages.filter((m) => m.role === 'system').map((m) => String(m.content ?? '')).join('\n\n')
  const out = []
  for (const m of messages) {
    if (m.role === 'system') continue
    if (m.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: m.tool_call_id, content: String(m.content ?? '') }
      const prev = out[out.length - 1]
      if (prev && prev.role === 'user' && Array.isArray(prev.content) && prev.content[0]?.type === 'tool_result') {
        prev.content.push(block)
      } else {
        out.push({ role: 'user', content: [block] })
      }
      continue
    }
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const content = []
      if (m.content) content.push({ type: 'text', text: String(m.content) })
      for (const tc of m.tool_calls) {
        let input = {}
        try {
          input = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {}
        } catch {
          input = {}
        }
        content.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input })
      }
      out.push({ role: 'assistant', content })
      continue
    }
    out.push({ role: m.role, content: String(m.content ?? '') })
  }
  const body = { model, max_tokens: aiConfig.maxTokens, messages: out }
  if (system) body.system = system
  if (tools && tools.length) {
    body.tools = tools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters || { type: 'object', properties: {} },
    }))
  }
  return body
}

function parseAnthropic(text, begin) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new BizError('AI 响应解析失败: ' + excerpt(text))
  }
  const blocks = Array.isArray(parsed.content) ? parsed.content : []
  const content = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('')
  const toolCalls = blocks
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }))
  const message = { role: 'assistant', content: content || null }
  if (toolCalls.length) message.tool_calls = toolCalls
  const usage = parsed.usage || {}
  return {
    message,
    finish_reason: parsed.stop_reason === 'tool_use' ? 'tool_calls' : parsed.stop_reason === 'end_turn' ? 'stop' : parsed.stop_reason,
    usage: { prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens },
    latency_ms: Date.now() - begin,
  }
}
