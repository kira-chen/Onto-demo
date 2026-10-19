/**
 * 读取层的值转换（对应 PropertyTransforms.java）：ENUM 码表映射。props 落库存源系统原始值，展示时才翻译，
 * 这样"补码表"后无需回刷数据即可生效（重放仅用于关闭告警）。
 */

/** @returns {{display: any, unknownCode: boolean}} */
export function display(prop, raw) {
  if (raw == null || prop.dataType !== 'ENUM') {
    return { display: raw, unknownCode: false }
  }
  const cfg = prop.transformConfig
  const codeMap = cfg == null ? null : cfg.code_map
  if (codeMap == null || typeof codeMap !== 'object' || Array.isArray(codeMap)) {
    return { display: raw, unknownCode: false }
  }
  const key = raw == null ? 'null' : String(raw)
  const mapped = Object.prototype.hasOwnProperty.call(codeMap, key) ? codeMap[key] : null
  if (mapped != null) {
    return { display: mapped, unknownCode: false }
  }
  return { display: raw, unknownCode: true }
}

/** 未知码值策略：ALERT（默认）/ PASS */
export function alertOnUnknown(prop) {
  const cfg = prop.transformConfig
  if (cfg == null) {
    return true
  }
  const policy = cfg.unknown_policy === undefined ? 'ALERT' : cfg.unknown_policy
  return String(policy) !== 'PASS'
}
