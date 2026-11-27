/**
 * 演示数据的日期平移（2026-11-27）：场景包声明「数据截止日」data_as_of，和每张源表里哪些列是业务日期
 * （collections[].date_fields）。装入 / 读取源数据时，这些列整体往后挪「今天 − 截止日」天，
 * 让数据看起来总是刚采集的——函数里「近 30 天点检」「近 90 天工单」这类窗口才有意义。
 * 只挪声明过的列；投用日期这类历史事实不声明就不动。写法保持原样（yyyymmdd / yyyy/M/d H:mm / 毫秒时间戳 …）。
 */

const DAY_MS = 86400000

/** 今天（本地日期）减截止日的天数；没声明截止日或写错时为 0 */
export function shiftDaysOf(def) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(def?.data_as_of ?? ''))
  if (!m) return 0
  const now = new Date()
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.round((today - Date.UTC(+m[1], +m[2] - 1, +m[3])) / DAY_MS)
}

const p2 = (n) => String(n).padStart(2, '0')

/** 把一个日期值挪 days 天，写法不变；认不出的原样返回 */
export function shiftValue(v, days) {
  if (!days || v == null || v === '') return v
  if (typeof v === 'number') return Number.isFinite(v) && v > 1e11 ? v + days * DAY_MS : v
  const s = String(v)
  // 毫秒时间戳（字符串形式）
  if (/^\d{12,13}$/.test(s)) return String(Number(s) + days * DAY_MS)
  // yyyymmdd / yyyymmddHHMMSS（SAP 连写）
  let m = /^(\d{4})(\d{2})(\d{2})(\d{6})?$/.exec(s)
  if (m) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]) + days * DAY_MS)
    return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}${m[4] ?? ''}`
  }
  // yyyy-MM-dd / yyyy/M/d，后面可带时间（原样保留）
  m = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})(.*)$/.exec(s)
  if (m) {
    const d = new Date(Date.UTC(+m[1], +m[3] - 1, +m[4]) + days * DAY_MS)
    const pad = m[3].length === 2 ? p2 : String
    return `${d.getUTCFullYear()}${m[2]}${pad(d.getUTCMonth() + 1)}${m[2]}${pad(d.getUTCDate())}${m[5]}`
  }
  return v
}

/** 一张表的记录按声明的日期列整体平移（返回新数组，不改入参） */
export function shiftRecords(records, dateFields, days) {
  if (!days || !Array.isArray(dateFields) || !dateFields.length) return records
  return records.map((r) => {
    const out = { ...r }
    for (const f of dateFields) if (f in out) out[f] = shiftValue(out[f], days)
    return out
  })
}
