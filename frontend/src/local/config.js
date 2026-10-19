/**
 * 本地模式的运行配置，对应后端 application.yml 的 app.* 段。
 * 角色与模型清单在 local-config.json（配置文件，不写死在代码里）；
 * 模型提供方 / 模型 ID 等由 Vite 从 frontend/.env.local 注入（密钥不进浏览器，见 vite.config.js 的 /llm 代理）。
 */
import localConfig from './local-config.json'

const env = import.meta.env

export const accessConfig = {
  defaultRole: localConfig.access.default_role,
  roles: localConfig.access.roles,
}

/** 身份合并：待确认卡片推荐区口径（见 local-config.json） */
export const identityConfig = {
  recommendLimit: localConfig.identity?.recommend_limit ?? 3,
  recommendMinScore: localConfig.identity?.recommend_min_score ?? 0.6,
}

export const aiConfig = {
  /** none / iflytek / openai / anthropic / mock（mock = 直接用规则引擎） */
  provider: env.VITE_LLM_PROVIDER || 'none',
  model: env.VITE_LLM_MODEL || 'xopdeepseekv4flash',
  maxTokens: Number(env.VITE_LLM_MAX_TOKENS || 16000),
  /** 由 vite.config.js define 注入：.env.local 里是否配置了密钥 */
  configured: env.VITE_LLM_CONFIGURED === '1' || env.VITE_LLM_CONFIGURED === true,
  fallbackHeuristic: env.VITE_LLM_FALLBACK_HEURISTIC !== '0',
  queryMaxRounds: Number(env.VITE_LLM_QUERY_MAX_ROUNDS || 8),
  /** 与后端 app.ai.models 同形（含 supports-tools 键） */
  models: localConfig.ai.models,
}
