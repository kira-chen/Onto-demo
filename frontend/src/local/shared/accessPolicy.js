/**
 * 属性级访问控制策略（对应 AccessPolicy）。判定集中在这一处，对象浏览、检索、对象集、agent 视图共用。
 */
import { BizError } from '../db'
import { accessConfig } from '../config'

export const LEVELS = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL']
export const MASK = '***'

/** 未知/空角色回落默认角色；默认角色也没配则按最低许可处理 */
export function resolveRole(roleCode) {
  const code = roleCode == null || String(roleCode).trim() === '' ? accessConfig.defaultRole : roleCode
  return (
    accessConfig.roles.find((r) => r.code === code) ||
    accessConfig.roles.find((r) => r.code === accessConfig.defaultRole) || { code, name: code, clearance: 'PUBLIC' }
  )
}

function rank(level) {
  const i = LEVELS.indexOf(level == null || String(level).trim() === '' ? 'PUBLIC' : level)
  if (i < 0) throw new BizError(`未知敏感级/许可级: ${level}，可选 ${LEVELS.join(', ')}`)
  return i
}

/** 角色的许可级是否覆盖该敏感级 */
export function canSee(role, sensitivity) {
  return rank(role.clearance) >= rank(sensitivity)
}

/** 供前端角色切换器与建模工作台下拉使用 */
export function describeAccess() {
  return {
    default_role: accessConfig.defaultRole,
    levels: LEVELS,
    roles: accessConfig.roles.map((r) => ({ code: r.code, name: r.name, clearance: r.clearance })),
  }
}
