/**
 * 内置场景包（对应后端 classpath:scenarios/*\/scenario.json 扫描）。
 * 按目录自动发现：新增一个场景只需新建 <code>/scenario.json（+ data/*.json），不用改代码。
 * data_file 相对 scenario.json 所在目录解析，打包期内联为 records。
 */
const scenarioFiles = import.meta.glob('./*/scenario.json', { eager: true, import: 'default' })
const dataFiles = import.meta.glob('./*/data/*.json', { eager: true, import: 'default' })
/** 函数实现源码（场景包自带，文本形式打包；装入时复制到函数定义里，页面可改、可恢复） */
const functionFiles = import.meta.glob('./*/functions/*.fn.js', { eager: true, query: '?raw', import: 'default' })
/** 源数据页的展示元数据（命名风格、字段说明、预埋剧情标记），可选 */
const presentationFiles = import.meta.glob('./*/presentation.json', { eager: true, import: 'default' })

function resolve(dir, def) {
  const copy = JSON.parse(JSON.stringify(def))
  for (const ss of copy.source_systems || []) {
    for (const coll of ss.collections || []) {
      if (coll.records == null && coll.data_file) {
        const key = `${dir}/${String(coll.data_file).replace(/^\.?\//, '')}`
        const data = dataFiles[key]
        if (!data) throw new Error(`内置场景 ${copy.code} 缺少数据文件 ${coll.data_file}`)
        coll.records = JSON.parse(JSON.stringify(data))
      }
    }
  }
  for (const fn of copy.functions || []) {
    if (fn.source == null && fn.source_file) {
      const key = `${dir}/${String(fn.source_file).replace(/^\.?\//, '')}`
      const src = functionFiles[key]
      if (src == null) throw new Error(`内置场景 ${copy.code} 缺少函数源码文件 ${fn.source_file}`)
      fn.source = String(src)
    }
  }
  if (copy.presentation == null && copy.presentation_file) {
    const key = `${dir}/${String(copy.presentation_file).replace(/^\.?\//, '')}`
    const pres = presentationFiles[key]
    if (pres) copy.presentation = JSON.parse(JSON.stringify(pres))
  }
  return copy
}

export const builtinScenarios = Object.entries(scenarioFiles)
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  .map(([path, def]) => resolve(path.slice(0, path.lastIndexOf('/')), def))
