/**
 * 内置场景包（对应后端 classpath:scenarios/*\/scenario.json 扫描）。
 * 按目录自动发现：新增一个场景只需新建 <code>/scenario.json（+ data/*.json），不用改代码。
 * data_file 相对 scenario.json 所在目录解析，打包期内联为 records。
 */
const scenarioFiles = import.meta.glob('./*/scenario.json', { eager: true, import: 'default' })
const dataFiles = import.meta.glob('./*/data/*.json', { eager: true, import: 'default' })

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
  return copy
}

export const builtinScenarios = Object.entries(scenarioFiles)
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  .map(([path, def]) => resolve(path.slice(0, path.lastIndexOf('/')), def))
