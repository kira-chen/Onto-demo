/** 相对时间：「刚刚」「x秒前」「x分钟前」…，超过 7 天回落到完整时间 */
export function relativeTime(ts) {
  if (!ts) return '—'
  const t = new Date(ts).getTime()
  if (Number.isNaN(t)) return String(ts)
  const diff = Math.floor((Date.now() - t) / 1000)
  if (diff < 0) return fmtTime(ts)
  if (diff < 5) return '刚刚'
  if (diff < 60) return `${diff}秒前`
  if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`
  if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`
  if (diff < 7 * 86400) return `${Math.floor(diff / 86400)}天前`
  return fmtTime(ts)
}

/** 完整时间：YYYY-MM-DD HH:mm:ss（本地时区） */
export function fmtTime(ts) {
  if (!ts) return '—'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return String(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 起止时间 → 耗时展示 */
export function durationMs(start, end) {
  if (!start || !end) return '—'
  const ms = new Date(end).getTime() - new Date(start).getTime()
  if (Number.isNaN(ms) || ms < 0) return '—'
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}

/** displayName 中的拉丁词 → PascalCase apiName 建议（纯中文时返回空串，由用户手填） */
export function pascalSuggest(name) {
  if (!name) return ''
  const words = name.match(/[A-Za-z0-9]+/g)
  if (!words || !words.length) return ''
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('')
}

/** 单元格通用展示：null → '—'，对象 → JSON */
export function cellText(v) {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

export const MODE_LABEL = { MATERIALIZED: '物化', VIRTUAL: '虚拟', DERIVED: '派生', FUNCTION: '函数' }
export const MODE_LABEL_LIVE = { MATERIALIZED: '物化', VIRTUAL: '实时', DERIVED: '派生', FUNCTION: '函数' }
export const MODE_TAG = { MATERIALIZED: 'primary', VIRTUAL: 'success', DERIVED: 'warning', FUNCTION: 'danger' }

/** 公式是否沿关联汇总（count / sum / avg / max / min） */
export const isLinkAggregate = (formula) => /\b(count|sum|avg|max|min)\s*\(/.test(String(formula || ''))
