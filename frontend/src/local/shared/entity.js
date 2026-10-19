/**
 * 请求体 → 实体行的映射（对应 Spring 的 @RequestBody Jackson 反序列化）：
 * - 只取实体声明过的字段，未知键忽略（FAIL_ON_UNKNOWN_PROPERTIES=false）；
 * - 缺省键取实体字段初始值（如 status="ACTIVE"），显式 null 就是 null；
 * - 标量做与 Jackson 一致的宽松强转（"3" → 3，"true" → true，数字 → 字符串）。
 * 另附几个 Java 字符串拼接语义的小工具（null → "null"、Map/List.toString）。
 */

/** 字段类型：str / long / int / bool / json(Map) / list / ts */
export function fromBody(spec, body, defaults = {}) {
  const src = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const row = {}
  for (const [field, type] of Object.entries(spec)) {
    if (field in src) row[field] = coerce(type, src[field], field)
    else row[field] = field in defaults ? defaults[field] : null
  }
  return row
}

export function coerce(type, v, field) {
  if (v === undefined || v === null) return null
  switch (type) {
    case 'str':
      if (typeof v === 'object') throw new Error(`JSON parse error: Cannot deserialize value of type String from object (field ${field})`)
      return String(v)
    case 'long':
    case 'int': {
      if (typeof v === 'object') throw new Error(`JSON parse error: Cannot deserialize value of type Long from object (field ${field})`)
      const s = String(v).trim()
      const n = Number(s)
      if (s === '' || !Number.isInteger(n)) {
        throw new Error(`JSON parse error: Cannot deserialize value of type long from String "${v}" (field ${field})`)
      }
      return n
    }
    case 'dec': {
      const n = Number(String(v).trim())
      if (Number.isNaN(n)) throw new Error(`JSON parse error: Cannot deserialize value of type BigDecimal from "${v}" (field ${field})`)
      return n
    }
    case 'bool':
      if (typeof v === 'boolean') return v
      if (v === 'true') return true
      if (v === 'false') return false
      throw new Error(`JSON parse error: Cannot deserialize value of type Boolean from "${v}" (field ${field})`)
    case 'json':
      if (typeof v !== 'object' || Array.isArray(v)) {
        throw new Error(`JSON parse error: Cannot deserialize value of type Map from "${v}" (field ${field})`)
      }
      return JSON.parse(JSON.stringify(v))
    case 'list':
      if (!Array.isArray(v)) throw new Error(`JSON parse error: Cannot deserialize value of type List from "${v}" (field ${field})`)
      return JSON.parse(JSON.stringify(v))
    case 'ts':
      return String(v)
    default:
      return v
  }
}

/** Java 的 Map 判定（Jackson 反序列化出的 LinkedHashMap） */
export function isMap(v) {
  return v != null && typeof v === 'object' && !Array.isArray(v)
}

/** Java 字符串拼接语义：null → "null"，Map/List 按 Java 的 toString 格式 */
export function jstr(v) {
  if (v === null || v === undefined) return 'null'
  if (Array.isArray(v)) return '[' + v.map(jstr).join(', ') + ']'
  if (typeof v === 'object') {
    return '{' + Object.entries(v).map(([k, x]) => k + '=' + jstr(x)).join(', ') + '}'
  }
  return String(v)
}

/** Java String.isBlank */
export function isBlank(s) {
  return s == null || String(s).trim() === ''
}

/** Integer.valueOf(String.valueOf(v))：非整数抛 NumberFormatException（→ 500） */
export function javaInt(v) {
  const s = String(v)
  const n = Number(s.trim() === '' ? NaN : s)
  if (!Number.isInteger(n) || !/^[+-]?\d+$/.test(s.trim())) throw new Error(`For input string: "${s}"`)
  return n
}
