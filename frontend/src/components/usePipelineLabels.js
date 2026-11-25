import { ref } from 'vue'
import * as api from '../api'
import { useMetaStore } from '../stores/meta'
import { useScenarioStore } from '../stores/scenario'
import { buildMeta } from '../views/sampleData'

/**
 * 表名、列名的中文叫法（数据质量检查、待确认解析结果共用）：按管道配置与场景包说明推出，引擎不认具体表名。
 * load(typeIds) 按需加载这些对象类型的管道详情。
 */
export function usePipelineLabels() {
  const meta = useMetaStore()
  const scenarios = useScenarioStore()
  const tableMeta = ref({})
  /** 对象类型 id → 管道详情（输入表、各表贡献的列） */
  const pipelines = ref({})

  async function load(typeIds) {
    if (!meta.sourceSystems.length) await meta.loadSourceSystems().catch(() => {})
    if (!Object.keys(tableMeta.value).length) {
      try {
        if (scenarios.current) tableMeta.value = buildMeta(await api.getScenario(scenarios.current)).tables
      } catch {
        tableMeta.value = {}
      }
    }
    const next = { ...pipelines.value }
    await Promise.all(
      [...new Set(typeIds)].filter((id) => id != null && !next[id]).map(async (id) => {
        try {
          next[id] = await api.getPipeline(id)
        } catch {
          /* 没有管道的对象类型：退回到系统名 + 表名 */
        }
      })
    )
    pipelines.value = next
  }

  const tableOf = (sys, coll) => tableMeta.value[`${sys}_${coll}`]
  /** 表的叫法：场景包给了中文表名就用它，没有就用「系统名 · 表名」 */
  function tableTitle(sys, coll) {
    const t = tableOf(sys, coll)?.title
    if (t && t !== coll) return t
    const name = meta.sourceSystems.find((s) => s.code === sys)?.name
    return name ? `${name} · ${coll}` : coll || sys
  }
  const colLabel = (sys, coll, field) => tableOf(sys, coll)?.fields?.find((f) => f.name === field)?.label || ''
  const inputs = (typeId) => pipelines.value[typeId]?.inputs || []
  const inputOfSystem = (typeId, sys) => inputs(typeId).find((i) => i.system?.code === sys) || null
  const mainInput = (typeId) => inputs(typeId).find((i) => i.main) || null
  const inputOfColumn = (typeId, propId) => inputs(typeId).find((i) => i.columns.some((c) => c.prop_id === propId)) || null
  const inputOfCollection = (typeId, coll) => inputs(typeId).find((i) => i.collection === coll) || null
  const titleOfInput = (i, fallback) => (i ? tableTitle(i.system?.code, i.collection) : fallback)
  /** 这条管道取的全部字段：[{api, label}] */
  const columnsOf = (typeId) => inputs(typeId).flatMap((i) => i.columns.map((c) => ({ api: c.api_name, label: c.display_name })))
  /** 认人规则（管道第 ③ 步）：{strong, fuzzy} */
  const identityOf = (typeId) => pipelines.value[typeId]?.identity || {}

  return { load, tableTitle, colLabel, inputOfSystem, mainInput, inputOfColumn, inputOfCollection, titleOfInput, columnsOf, identityOf }
}
