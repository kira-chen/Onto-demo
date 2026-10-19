/**
 * 值类型约束校验（语义层「值类型」的行为落地，2026-09-21）。
 *
 * 值类型 = 基础类型 + 命名约束，如「统一社会信用代码 = STRING + 18 位正则」。
 * 此前只登记结构不校验数据；现在同步写入时真正检查，不合规的值不落库、转数据质量工单，
 * 与类型错误、必填缺失、未知码值走同一条「发现问题就停下来问人」的通道。
 *
 * 约束项（constraint_config，全部可选，同时声明则须全部满足）：
 *   regex   字符串正则（完整匹配）
 *   length  字符串长度（精确）
 *   min/max 数值范围（闭区间）
 *   enum    允许值清单
 */

/** 校验一个已归一的值。返回 null 表示通过，否则返回人话说明。 */
export function checkValueType(valueType, value) {
  if (valueType == null || value == null || value === '') return null
  const cfg = valueType.constraintConfig
  if (cfg == null || typeof cfg !== 'object') return null
  const name = valueType.displayName || valueType.apiName

  if (cfg.regex != null && String(cfg.regex) !== '') {
    let re
    try {
      re = new RegExp(`^(?:${cfg.regex})$`)
    } catch {
      // 正则本身写错了：不因此拦数据，交给发布校验去报
      return null
    }
    if (!re.test(String(value))) return `不符合「${name}」的格式要求`
  }
  // length 只对字符串有业务含义：数字/日期归一后形态已变，按字符长度比毫无意义
  if (cfg.length != null && typeof value === 'string') {
    const want = Number(cfg.length)
    if (Number.isFinite(want) && value.length !== want) {
      return `「${name}」要求 ${want} 位，实际 ${value.length} 位`
    }
  }
  if (cfg.min != null || cfg.max != null) {
    const n = Number(value)
    if (!Number.isFinite(n)) return `「${name}」要求是数值`
    if (cfg.min != null && n < Number(cfg.min)) return `「${name}」要求不小于 ${cfg.min}，实际 ${n}`
    if (cfg.max != null && n > Number(cfg.max)) return `「${name}」要求不大于 ${cfg.max}，实际 ${n}`
  }
  if (Array.isArray(cfg.enum) && cfg.enum.length) {
    if (!cfg.enum.some((x) => String(x) === String(value))) {
      return `不在「${name}」的允许值里（${cfg.enum.join('、')}）`
    }
  }
  return null
}

/** 正则本身是否可编译（发布校验用） */
export function badRegex(constraintConfig) {
  const r = constraintConfig?.regex
  if (r == null || String(r) === '') return null
  try {
    new RegExp(String(r))
    return null
  } catch (e) {
    return e.message
  }
}
