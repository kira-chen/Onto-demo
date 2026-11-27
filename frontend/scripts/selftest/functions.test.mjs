/**
 * 函数层回归：四个内置函数的基线 + 编辑链路。
 * 演示数据按场景包的数据截止日（2026-09-20）整体挪到今天附近（2026-11-27 起），所以基线的评估日期也跟着挪：
 * 相当于数据截止后第 23 天（原 2026-10-13），各条记录与评估日期的相对位置不变，基线不随运行日期漂移。
 */
import { call, expectErr, assert, setup } from './lib.mjs'
import { shiftDaysOf, shiftValue } from '../../src/local/shared/dateShift.js'
const AS_OF = shiftValue('2026-10-13', shiftDaysOf({ data_as_of: '2026-09-20' }))
console.log('== functions')
await setup()
const h = await call('POST', '/api/functions/equipmentHealthScore/execute', { input: { equipment_id: '10004301', as_of: AS_OF } })
assert(h.output.result.score === 52 && h.output.result.grade === '预警', `常压塔底泵A 健康分 52 预警（实际 ${h.output.result.score}）`)
const rk = await call('POST', '/api/functions/maintenancePriorityRanking/execute', { input: { top_n: 12, as_of: AS_OF } })
assert(rk.output.rows[0].equipment === '常压塔底泵A' && rk.output.result.evaluated === 11, `11 台参与排序，首位常压塔底泵A`)
const sp = await call('POST', '/api/functions/sparePartGapForecast/execute', { input: { horizon_days: 90, as_of: AS_OF } })
assert(sp.output.result.evaluated === 36 && sp.output.result.at_risk === 24, `36 种备件 24 种有风险（实际 ${sp.output.result.at_risk}）`)
const d = await call('POST', '/api/functions/defectWorkOrderAdvice/execute', { input: { defect_id: '200034093', as_of: AS_OF } })
assert(d.output.result.advice === '建议开单' && d.output.draft?.params?.order_type === 'PM02', `油浆泵A 缺陷建议开单 PM02`)
await expectErr('缺必填', 'POST', '/api/functions/equipmentHealthScore/execute', { input: {} })
await expectErr('对象集类型不符', 'POST', '/api/functions/maintenancePriorityRanking/execute', { input: { object_set: { type: 'Defect' } } })
// 编辑链路
const f = await call('GET', '/api/functions/equipmentHealthScore')
const edited = f.source.replace('vibration: 0.3', 'vibration: 0.6')
const t = await call('POST', '/api/functions/equipmentHealthScore/test', { source: edited, input: { equipment_id: '10004301', as_of: AS_OF } })
assert(t.output.result.score === 42, `试跑改权重后 42 分`)
await expectErr('语法错误', 'POST', '/api/functions/equipmentHealthScore/test', { source: 'const x = ;', input: { equipment_id: '10004301' } })
await call('PUT', '/api/functions/equipmentHealthScore', { ...f, source: edited })
assert((await call('GET', '/api/functions/equipmentHealthScore')).modified === true, '保存后标记已改')
const r = await call('POST', '/api/functions/equipmentHealthScore/reset')
assert(r.modified === false && r.scenario_code === 'equipment-ops', '恢复场景包版本')
const runs = await call('GET', '/api/function-runs?apiName=equipmentHealthScore&limit=3')
assert(runs.some((x) => x.output != null), '顶层执行留痕带完整结果')
await call('POST', '/api/scenarios/equipment-ops/uninstall')
assert((await call('GET', '/api/functions')).length === 0, '卸载后函数清零')
