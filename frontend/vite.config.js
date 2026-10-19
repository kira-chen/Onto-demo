import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import { normalizeBase, providerOf } from './src/local/llmProviders.js'

// 本机装了系统级 HTTP(S)_PROXY 时，Node/undici 会把发往 127.0.0.1 的 /api·/mock 代理请求
// 也劫持到外部代理上，浏览器里表现为 network error。这里把本地地址加进 NO_PROXY，
// 让本地回环流量绕开外部代理（不改动用户全局 shell 环境）。
const LOCAL_NO_PROXY = 'localhost,127.0.0.1,::1'
process.env.NO_PROXY = process.env.NO_PROXY
  ? `${process.env.NO_PROXY},${LOCAL_NO_PROXY}`
  : LOCAL_NO_PROXY
process.env.no_proxy = process.env.NO_PROXY

/**
 * 大模型代理：浏览器把请求发到同源 /llm/**，这里转发到真实模型服务并注入密钥。
 * 密钥只存在 frontend/.env.local（已 gitignore，从 .env.local.example 复制），不进浏览器。
 * 提供方定义（默认地址 / 鉴权头 / 请求路径）与浏览器侧 llm.js 共用 src/local/llmProviders.js。
 *   LLM_PROVIDER = iflytek | openai | anthropic | none
 *   LLM_BASE_URL = 模型服务地址，填到版本段为止（…/v2、…/v1）；留空用提供方默认
 *   LLM_API_KEY  = 密钥（讯飞为 APIKey:APISecret 冒号拼接）
 */
function llmProxy(env) {
  const name = env.LLM_PROVIDER || env.VITE_LLM_PROVIDER || 'none'
  const provider = providerOf(name)
  const key = env.LLM_API_KEY || ''
  if (!provider || !key) return null
  const base = normalizeBase(name, env.LLM_BASE_URL)
  const headers = provider.headers(key)
  return {
    target: base,
    changeOrigin: true,
    rewrite: (p) => p.replace(/^\/llm/, ''),
    configure: (proxy) => {
      proxy.on('proxyReq', (proxyReq) => {
        for (const [k, v] of Object.entries(headers)) proxyReq.setHeader(k, v)
      })
      proxy.on('error', (err) => console.error('[llm proxy] 转发失败:', err.message))
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const llm = llmProxy(env)
  return {
    plugins: [vue()],
    define: {
      'import.meta.env.VITE_LLM_CONFIGURED': JSON.stringify(llm ? '1' : '0'),
      'import.meta.env.VITE_LLM_PROVIDER': JSON.stringify(env.LLM_PROVIDER || env.VITE_LLM_PROVIDER || 'none'),
    },
    server: {
      port: 5175,
      proxy: {
        '/api': { target: 'http://127.0.0.1:8890', changeOrigin: true },
        '/mock': { target: 'http://127.0.0.1:8890', changeOrigin: true },
        ...(llm ? { '/llm': llm } : {}),
      },
    },
    // npm run preview：托管打包后的 dist，同样带模型代理（纯静态托管时没有代理，AI 建模自动降级为规则引擎）
    preview: {
      port: 5185,
      proxy: llm ? { '/llm': llm } : {},
    },
  }
})
