/**
 * 模型提供方表：vite.config.js（代理与鉴权头）与 llm.js（请求路径与报文格式）共用同一份定义，
 * 增加提供方只改这里。纯 ESM、无 import.meta.env 依赖，Node 侧的 Vite 配置也能直接 import。
 *
 * wire：openai = chat/completions 报文；anthropic = Messages API 报文（llm.js 内做双向转换）。
 * LLM_BASE_URL 统一填「到版本段为止」的地址：讯飞 …/v2、OpenAI 兼容 …/v1、Anthropic https://api.anthropic.com/v1。
 */
export const LLM_PROVIDERS = {
  iflytek: {
    wire: 'openai',
    defaultBase: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
    path: '/chat/completions',
    headers: (key) => ({ Authorization: 'Bearer ' + key }),
  },
  openai: {
    wire: 'openai',
    defaultBase: 'https://api.openai.com/v1',
    path: '/chat/completions',
    headers: (key) => ({ Authorization: 'Bearer ' + key }),
  },
  anthropic: {
    wire: 'anthropic',
    defaultBase: 'https://api.anthropic.com/v1',
    path: '/messages',
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
  },
}

export function providerOf(name) {
  return LLM_PROVIDERS[name] || null
}

/** 去掉尾部斜杠；Anthropic 兼容用户误填不带 /v1 的主机地址 */
export function normalizeBase(name, base) {
  const p = providerOf(name)
  let b = String(base || (p ? p.defaultBase : '')).replace(/\/+$/, '')
  if (name === 'anthropic' && b && !/\/v1$/.test(b)) b += '/v1'
  return b
}
