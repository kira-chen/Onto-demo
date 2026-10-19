/**
 * 函数实现入口：把 impl/*.fn.js 的源码文本登记为内置实现（impl 键 → 源码）。
 *
 * 场景包里的函数声明（scenario.json functions[].impl）引用这里登记的键；导入时源码被复制到
 * functionDef.source，之后页面上可编辑，「恢复内置」再从这里取原版。
 *
 * 实现只能通过 ctx 取数（对象 / 关系 / 实时值 / 码表 / 对象集 / 其它函数），不直接碰 db。
 * 输出约定（页面与大模型都按这个读）：
 *   { summary, result, rows, columns, components, evidence, recommendations, triggers, notes }
 *   summary 必填一句话结论；其余按需。
 */
export { registerBuiltin, builtinSource, builtinKeys, compile, check } from './registry'
import { registerBuiltin } from './registry'

import equipmentHealthScore from './impl/equipmentHealthScore.fn.js?raw'
import maintenancePriorityRanking from './impl/maintenancePriorityRanking.fn.js?raw'
import sparePartGapForecast from './impl/sparePartGapForecast.fn.js?raw'
import defectWorkOrderAdvice from './impl/defectWorkOrderAdvice.fn.js?raw'

registerBuiltin('equipmentOps.healthScore', equipmentHealthScore)
registerBuiltin('equipmentOps.priorityRanking', maintenancePriorityRanking)
registerBuiltin('equipmentOps.sparePartGap', sparePartGapForecast)
registerBuiltin('equipmentOps.defectAdvice', defectWorkOrderAdvice)
