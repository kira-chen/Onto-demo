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

/**
 * 是否「只接受码表里的值」（2026-11-25 起为管道里按列配置的写入规则）：
 * 配了（unknown_policy = ALERT，场景包里的历史写法；或 REJECT）→ 码表外的值不写入、记为错误数据；
 * 没配（或 PASS）→ 什么值都写入，不记问题，读取时码表外的值原样显示。
 */
export function onlyKnownCodes(prop) {
  const policy = prop.transformConfig?.unknown_policy
  return policy === 'ALERT' || policy === 'REJECT'
}
