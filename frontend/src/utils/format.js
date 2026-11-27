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

/* ---------- 全站共用的展示口径（2026-11-27 统一：各页不再各写一份） ---------- */

/** 字段类别：数据怎么来 */
export const MODE_TEXT = { MATERIALIZED: '数据管道', VIRTUAL: '实时获取', DERIVED: '自动计算', FUNCTION: '函数算出' }
export const MODE_TAG = { MATERIALIZED: 'primary', VIRTUAL: 'success', DERIVED: 'warning', FUNCTION: 'danger' }

/** 业务对象的状态 */
export const TYPE_STATUS_TEXT = { ACTIVE: '已启用', DRAFT: '草稿' }
export const TYPE_STATUS_TAG = { ACTIVE: 'success', DRAFT: 'info' }

/** 函数结果里的语气 → 标签颜色 */
export const TONE_TYPE = { good: 'success', warn: 'warning', bad: 'danger', info: 'info' }
/** 函数结果头部一项的标签颜色：项自带语气优先，其次按函数声明的「值 → 语气」表；都没有时不上色 */
export function toneTag(item, output) {
  if (item?.tone) return TONE_TYPE[item.tone] || 'info'
  const t = output?.tones?.[String(item?.value)]
  return t ? TONE_TYPE[t] || 'info' : null
}

/** 条件里的比较方式（动作前置规则、自动化规则共用） */
export const OP_TEXT = { eq: '等于', ne: '不等于', gt: '大于', gte: '不小于', lt: '小于', lte: '不大于', in: '是其中之一', not_in: '不是其中之一', empty: '为空', not_empty: '有值' }

/** 待办 / 规则的优先级 */
export const PRIORITY = { HIGH: { text: '高', type: 'danger' }, MEDIUM: { text: '中', type: 'warning' }, LOW: { text: '低', type: 'info' } }

/** 字段的数据类型 */
export const DATA_TYPES = ['STRING', 'INT', 'DECIMAL', 'MONEY', 'DATE', 'BOOL', 'ENUM']
export const TYPE_TEXT = { STRING: '文本', ENUM: '文本', INT: '整数', DECIMAL: '小数', MONEY: '小数', DATE: '日期', BOOL: '是 / 否' }

/** 改前 → 改后（动作留痕）：labels 为「字段名 → 中文名」，没给时显示字段名 */
export function diffText(e, labels = e?.labels || {}) {
  const keys = new Set([...Object.keys(e?.before || {}), ...Object.keys(e?.after || {})])
  return [...keys].map((k) => `${labels[k] || k}：${cellText(e.before?.[k])} → ${cellText(e.after?.[k])}`).join('；')
}

/** 谁做的：AUTO:xx → 系统自动；USER:/FDE:张三 → 张三 */
export function whoText(v) {
  const s = String(v ?? '')
  if (!s) return '—'
  if (s.startsWith('AUTO')) return '系统自动'
  const i = s.indexOf(':')
  return i >= 0 ? s.slice(i + 1) : s
}

/** 函数执行是谁发起的 */
export function performerText(v) {
  const s = String(v ?? '')
  if (s.startsWith('AUTO:')) return '自动化规则'
  return { ACTION: '动作', AI: 'AI 问答', PROPERTY: '字段计算', 试跑: '试跑', 情景对比: '情景模拟', USER: '手动执行', FDE: '手动执行' }[s] || whoText(s)
}

/** 0~1 的相似度 → 百分数 */
export const pct = (s) => (s == null ? null : Math.round(Number(s) * 100))

/** 打开一个对象的详情页 */
export function goObject(router, type, id) {
  if (type && id != null && id !== '') router.push(`/objects/${type}/${encodeURIComponent(id)}`)
}

/** 公式是否沿关联汇总（count / sum / avg / max / min） */
export const isLinkAggregate = (formula) => /\b(count|sum|avg|max|min)\s*\(/.test(String(formula || ''))
