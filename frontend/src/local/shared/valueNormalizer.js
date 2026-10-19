/**
 * 同步写入层的值校验与格式归一（对应 ValueNormalizer.java）：按字段声明的类型解析源系统的脏值，
 * 解析不了的不落库、转 TYPE_ERROR 数据问题工单（"边界上把脏数据变工单"原则）。
 *
 * 支持的归一能力：
 * - 通用：去首尾空白、全角数字/符号转半角
 * - 数字(INT/DECIMAL/MONEY)：千分位与货币符号剥离、transform_config.unit_strip 单位剥离、
 *   transform_config.unit_scale 带换算率的单位剥离、transform_config.scale 全局换算
 * - 日期(DATE)：transform_config.date_format 指定格式优先，其余自动识别
 *   yyyy-M-d / yyyy/M/d / yyyy.M.d / yyyyMMdd / yyyy年M月d日（可带时间部分），统一输出 ISO
 * - 布尔(BOOL)：true/false、1/0、Y/N、yes/no、是/否、真/假、on/off
 * - ENUM：按字符串归一存原始码值（翻译仍在读取层）
 *
 * 返回 { value, error }：error 为 null 表示成功。
 */

const ok = (value) => ({ value, error: null })
const fail = (error) => ({ value: null, error })

const TRUE_WORDS = new Set(['true', '1', 'y', 'yes', '是', '真', 'on'])
const FALSE_WORDS = new Set(['false', '0', 'n', 'no', '否', '假', 'off'])
const CURRENCY_CHARS = '¥￥$€£,， '

/** Java BigDecimal(String) 可接受的字面量：可带符号、小数点、指数 */
const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

export function normalize(prop, raw) {
  if (raw == null) return ok(null)
  const dataType = prop.dataType == null ? 'STRING' : prop.dataType
  const cfg = prop.transformConfig == null ? {} : prop.transformConfig
  try {
    switch (dataType) {
      case 'INT':
        return normalizeNumber(raw, cfg, true, false)
      case 'DECIMAL':
        return normalizeNumber(raw, cfg, false, false)
      case 'MONEY':
        return normalizeNumber(raw, cfg, false, true)
      case 'DATE':
        return normalizeDate(raw, cfg)
      case 'BOOL':
        return normalizeBool(raw)
      case 'ENUM':
        return ok(clean(javaString(raw)))
      default:
        return typeof raw === 'string' ? ok(clean(raw)) : ok(raw)
    }
  } catch (e) {
    return fail('无法按「' + dataType + '」处理: ' + (e && e.message ? e.message : String(e)))
  }
}

// ---------- 数字 ----------

function toDecimal(s) {
  const t = String(s).trim()
  if (!DECIMAL_RE.test(t)) throw new Error(`Character array is missing "e" notation exponential mark or is not a valid number: ${t}`)
  return Number(t)
}

function normalizeNumber(raw, cfg, integer, money) {
  let value
  if (typeof raw === 'boolean') {
    return fail('期望数字，拿到布尔值')
  }
  let unitFactor = 1
  if (typeof raw === 'number') {
    value = raw
  } else {
    let s = clean(javaString(raw))
    if (s === '') {
      return ok(null)
    }
    // 带换算率的单位剥离：unit_scale {"万元":10000,"元":1}——剥到哪个单位按哪个换算
    const unitScale = cfg.unit_scale
    if (unitScale && typeof unitScale === 'object' && !Array.isArray(unitScale)) {
      let best = null
      for (const k of Object.keys(unitScale)) {
        const unit = String(k)
        if (unit !== '' && s.endsWith(unit) && (best == null || unit.length > best.length)) {
          best = unit
        }
      }
      if (best != null) {
        unitFactor = toDecimal(javaString(unitScale[best]))
        s = s.slice(0, s.length - best.length).trim()
      }
    }
    // 纯剥离（不换算）的单位后缀：unit_strip ["台","件","kg"]
    if (Array.isArray(cfg.unit_strip)) {
      for (const u of cfg.unit_strip) {
        const unit = javaString(u)
        if (unit !== '' && s.endsWith(unit)) {
          s = s.slice(0, s.length - unit.length).trim()
          break
        }
      }
    }
    // 货币符号与千分位剥离
    let sb = ''
    for (const c of s) {
      if (money ? CURRENCY_CHARS.indexOf(c) < 0 : c !== ',' && c !== '，' && c !== ' ') {
        sb += c
      }
    }
    s = sb
    if (s.endsWith('%')) {
      return fail('百分比值请先在源头换算为小数')
    }
    if (!DECIMAL_RE.test(s)) {
      return fail('不是可识别的数字')
    }
    value = Number(s)
  }
  value = value * unitFactor
  // 全局换算：整字段统一单位时用（如整列都是万元 配 scale=10000）
  if (cfg.scale != null) {
    value = value * toDecimal(javaString(cfg.scale))
  }
  if (integer) {
    if (!Number.isInteger(value)) {
      return fail('期望整数，拿到小数 ' + value)
    }
    if (!Number.isSafeInteger(value)) {
      throw new Error('Overflow')
    }
    return ok(value)
  }
  return ok(value)
}

// ---------- 日期 ----------

/** 自动识别的纯日期格式（对应 DATE_FORMATS） */
const DATE_PATTERNS = [
  { re: /^(\d{4})-(\d{1,2})-(\d{1,2})$/ },
  { re: /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/ },
  { re: /^(\d{4})\.(\d{1,2})\.(\d{1,2})$/ },
  { re: /^(\d{4})(\d{2})(\d{2})$/ },
  { re: /^(\d{4})年(\d{1,2})月(\d{1,2})日$/ },
]

/** 自动识别的日期时间格式（对应 DATETIME_FORMATS：H:m[:s]） */
const DATETIME_PATTERNS = [
  /^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/,
  /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/,
  /^(\d{4})-(\d{1,2})-(\d{1,2})T(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/,
]

/** 带时区的 ISO（如 2026-07-01T08:00:00+08:00），取其本地时间部分 */
const OFFSET_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}(?::\d{2})?)$/

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** 按 Java SMART 解析器：月 1~12、日 1~31，超过当月最后一天时收敛到最后一天 */
function resolveDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  const last = daysInMonth(y, m)
  return { y, m, d: Math.min(d, last) }
}

function resolveTime(h, mi, s) {
  if (h < 0 || h > 23 || mi < 0 || mi > 59 || s < 0 || s > 59) return null
  return { h, mi, s }
}

const pad = (n, w = 2) => String(n).padStart(w, '0')
const isoDate = (dt) => `${pad(dt.y, 4)}-${pad(dt.m)}-${pad(dt.d)}`
const isoDateTime = (dt, t) => `${isoDate(dt)} ${pad(t.h)}:${pad(t.mi)}:${pad(t.s)}`

function normalizeDate(raw, cfg) {
  if (typeof raw !== 'string') {
    return fail('日期需要是文本格式')
  }
  const s = clean(raw)
  if (s === '') {
    return ok(null)
  }
  // 指定格式优先
  if (cfg.date_format != null) {
    try {
      const parsed = parseWithPattern(s, javaString(cfg.date_format))
      if (parsed) return ok(isoDate(parsed))
    } catch {
      // 落到自动识别
    }
  }
  const hasTime = s.includes(':')
  if (hasTime) {
    for (const re of DATETIME_PATTERNS) {
      const m = re.exec(s)
      if (!m) continue
      const dt = resolveDate(Number(m[1]), Number(m[2]), Number(m[3]))
      const t = resolveTime(Number(m[4]), Number(m[5]), m[6] == null ? 0 : Number(m[6]))
      if (dt && t) return ok(isoDateTime(dt, t))
    }
    const m = OFFSET_DATETIME_RE.exec(s)
    if (m) {
      const y = Number(m[1])
      const mo = Number(m[2])
      const d = Number(m[3])
      const t = resolveTime(Number(m[4]), Number(m[5]), m[6] == null ? 0 : Number(m[6]))
      // ISO 严格解析：日必须在当月范围内
      if (t && mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo)) {
        return ok(isoDateTime({ y, m: mo, d }, t))
      }
    }
  } else {
    for (const { re } of DATE_PATTERNS) {
      const m = re.exec(s)
      if (!m) continue
      const dt = resolveDate(Number(m[1]), Number(m[2]), Number(m[3]))
      if (dt) return ok(isoDate(dt))
    }
  }
  return fail('不是可识别的日期格式（支持 2026-07-01、2026/7/1、20260701、2026年7月1日 等）')
}

/**
 * 简化版 DateTimeFormatter.ofPattern 解析：支持 y / M / d / H / m / s 字母、'…' 字面量、[…] 可选段，
 * 其他字符按字面量匹配。返回 {y,m,d} 或 null（解析失败）；不支持的模式字母抛错（对应 IllegalArgumentException）。
 */
function parseWithPattern(s, pattern) {
  const fields = []
  let re = ''
  let i = 0
  const escape = (c) => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  while (i < pattern.length) {
    const c = pattern[i]
    if (c === "'") {
      let j = i + 1
      let lit = ''
      while (j < pattern.length) {
        if (pattern[j] === "'") {
          if (pattern[j + 1] === "'") {
            lit += "'"
            j += 2
            continue
          }
          break
        }
        lit += pattern[j]
        j++
      }
      if (j >= pattern.length) throw new Error('Pattern ends with an incomplete string literal: ' + pattern)
      re += escape(lit || "'")
      i = j + 1
    } else if (c === '[') {
      re += '(?:'
      i++
    } else if (c === ']') {
      re += ')?'
      i++
    } else if (/[A-Za-z]/.test(c)) {
      let j = i
      while (j < pattern.length && pattern[j] === c) j++
      const n = j - i
      if (!'yuMdHms'.includes(c)) throw new Error('Unknown pattern letter: ' + c)
      fields.push({ letter: c, n })
      if (c === 'y' || c === 'u') re += n === 2 ? '(\\d{2})' : n <= 4 ? '(\\d{4})' : `(\\d{${n}})`
      else re += n === 1 ? '(\\d{1,2})' : `(\\d{${n}})`
      i = j
    } else {
      re += escape(c)
      i++
    }
  }
  const m = new RegExp('^' + re + '$').exec(s)
  if (!m) return null
  const v = { y: null, mo: null, d: null }
  fields.forEach((f, idx) => {
    const g = m[idx + 1]
    if (g == null) return
    const num = Number(g)
    if (f.letter === 'y' || f.letter === 'u') v.y = f.n === 2 ? 2000 + num : num
    else if (f.letter === 'M') v.mo = num
    else if (f.letter === 'd') v.d = num
  })
  if (v.y == null || v.mo == null || v.d == null) return null
  return resolveDate(v.y, v.mo, v.d)
}

// ---------- 布尔 ----------

function normalizeBool(raw) {
  if (typeof raw === 'boolean') {
    return ok(raw)
  }
  if (typeof raw === 'number') {
    if (raw === 1) return ok(true)
    if (raw === 0) return ok(false)
    return fail('数字 ' + raw + ' 无法当作是/否')
  }
  const s = clean(javaString(raw)).toLowerCase()
  if (TRUE_WORDS.has(s)) return ok(true)
  if (FALSE_WORDS.has(s)) return ok(false)
  return fail('「' + javaString(raw) + '」无法当作是/否')
}

// ---------- 通用清洗：去空白 + 全角转半角 ----------

export function clean(s) {
  const trimmed = String(s).trim()
  let sb = ''
  for (const c of trimmed) {
    if (c >= '０' && c <= '９') {
      sb += String.fromCharCode(c.charCodeAt(0) - '０'.charCodeAt(0) + '0'.charCodeAt(0))
    } else if (c === '．') {
      sb += '.'
    } else if (c === '－') {
      sb += '-'
    } else if (c === '／') {
      sb += '/'
    } else if (c === '　') {
      sb += ' '
    } else {
      sb += c
    }
  }
  return sb.trim()
}

/** 对应 Java String.valueOf(Object)：null → "null"，Map/List 按 Java toString 风格 */
export function javaString(v) {
  if (v == null) return 'null'
  if (Array.isArray(v)) return '[' + v.map(javaString).join(', ') + ']'
  if (typeof v === 'object') {
    return '{' + Object.entries(v).map(([k, x]) => k + '=' + javaString(x)).join(', ') + '}'
  }
  return String(v)
}
