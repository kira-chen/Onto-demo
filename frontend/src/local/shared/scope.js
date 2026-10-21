/**
 * 当前场景包范围（2026-10-20）：用户进入后先选一个场景包，后续页面只显示这个场景包的内容。
 *
 * 口径（用户确认）：**只做过滤显示，不做数据隔离**——底层数据仍是全局的（对象英文名全局唯一、
 * 来源系统按编号共用、同步照常全量跑），这里只按「场景包声明了什么」决定列表里显示什么。
 * 不带场景头的请求 scope 为 null，一律不过滤（自测、旧调用方行为不变）。
 *
 * 场景包包含什么，全部从它当前生效的定义推出（模型被 AI 替换过则按替换后的）：
 * object_types / source_systems / functions / action_types / value_types / shared_property_types / interfaces。
 */
import { asList, db, str } from '../db'

export const SCOPE_HEADER = 'X-Onto-Scenario'

/** 从请求头取场景包编号并解析范围；没带就是 null（不过滤） */
export function scopeFromHeaders(headers) {
  const code = headers?.[SCOPE_HEADER] ?? headers?.[SCOPE_HEADER.toLowerCase()] ?? null
  return code == null || String(code).trim() === '' ? null : scopeOf(String(code))
}

const apiNames = (list) => new Set(asList(list).map((x) => str(x?.api_name)).filter(Boolean))

/** 解析某个场景包的范围；场景包不存在时返回空范围（什么都不显示，而不是全显示） */
export function scopeOf(code) {
  const def = db.scenarios.get(code)
  // 本包声明的业务对象 + 不属于任何场景包的（在「业务对象」页手工新建的），后者各场景都显示，免得建完就看不见
  const declaredAnywhere = new Set(db.scenarios.list().flatMap((item) => [...apiNames(db.scenarios.get(item.code)?.object_types)]))
  const typeApis = apiNames(def?.object_types)
  if (def) for (const t of db.all('objectTypeDef')) if (!declaredAnywhere.has(t.apiName)) typeApis.add(t.apiName)
  const sourceCodes = new Set(asList(def?.source_systems).map((s) => str(s?.code)).filter(Boolean))
  return {
    code,
    exists: !!def,
    typeApis,
    typeIds: new Set(db.find('objectTypeDef', (t) => typeApis.has(t.apiName)).map((t) => Number(t.id))),
    sourceCodes,
    sourceIds: new Set(db.find('sourceSystem', (s) => sourceCodes.has(s.code)).map((s) => Number(s.id))),
    functionApis: apiNames(def?.functions),
    actionApis: apiNames(def?.action_types),
    valueTypeApis: apiNames(def?.value_types),
    sharedPropApis: apiNames(def?.shared_property_types),
    interfaceApis: apiNames(def?.interfaces),
  }
}

/** 任一场景包是否声明了这个函数（用来判断用户新建的、不属于任何场景包的函数） */
function declaredByAnyPackage(functionApi) {
  return db.scenarios.list().some((item) => apiNames(db.scenarios.get(item.code)?.functions).has(functionApi))
}

/** 过滤谓词：scope 为 null 时一律放行 */
export const inScope = {
  typeId: (scope, id) => !scope || (id != null && scope.typeIds.has(Number(id))),
  typeApi: (scope, api) => !scope || scope.typeApis.has(api),
  sourceId: (scope, id) => !scope || (id != null && scope.sourceIds.has(Number(id))),
  sourceCode: (scope, code) => !scope || scope.sourceCodes.has(code),
  /** 挂在属性上的记录（数据问题、实时取数日志）按属性所属对象类型判断 */
  propertyId: (scope, propId) => {
    if (!scope) return true
    const p = propId == null ? null : db.get('propertyDef', propId)
    return !!p && scope.typeIds.has(Number(p.objectTypeId))
  },
  /** 函数：场景包声明的，或绑定在本场景对象上的；不绑对象、也不属于任何场景包的（用户新建的通用函数）各场景都显示 */
  functionDef: (scope, f) =>
    !scope ||
    scope.functionApis.has(f.apiName) ||
    (f.objectTypeId != null && scope.typeIds.has(Number(f.objectTypeId))) ||
    (f.objectTypeId == null && !declaredByAnyPackage(f.apiName)),
  /** 动作：场景包声明的，或作用于本场景对象的 */
  actionDef: (scope, a) => !scope || scope.actionApis.has(a.apiName) || (a.objectTypeId != null && scope.typeIds.has(Number(a.objectTypeId))),
}
