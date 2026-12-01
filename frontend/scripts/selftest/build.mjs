/**
 * 把 src/local（浏览器数据层）用 esbuild 打成 Node 可跑的单文件，供端到端自测在 Node 里直接调 dispatch()。
 * 处理两处 Vite 专有写法：import.meta.glob（场景包目录）与 ?raw（prompt 模板、函数源码）；import.meta.env 整体替换为 JSON。
 * 用法：node scripts/selftest/build.mjs  → 产出 scripts/selftest/.out/bundle.mjs（gitignore）
 */
import * as esbuild from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../src/local')
const OUT = path.join(HERE, '.out')
fs.mkdirSync(OUT, { recursive: true })

const vitePlugin = {
  name: 'vite-shims',
  setup(build) {
    build.onResolve({ filter: /assets\/scenarios$/ }, (args) => ({ path: path.resolve(args.resolveDir, args.path), namespace: 'scenarios' }))
    build.onLoad({ filter: /.*/, namespace: 'scenarios' }, (args) => {
      const dir = args.path
      const codes = fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'scenario.json')))
      let js = 'import fs from "node:fs";\nconst out=[];\n'
      for (const c of codes) {
        js += `{ const dir=${JSON.stringify(path.join(dir, c))}; const def=JSON.parse(fs.readFileSync(dir+'/scenario.json','utf8'));
  for (const ss of def.source_systems||[]) for (const coll of ss.collections||[]) if (coll.records==null && coll.data_file) coll.records=JSON.parse(fs.readFileSync(dir+'/'+coll.data_file.replace(/^\\.?\\//,''),'utf8'));
  for (const fn of def.functions||[]) if (fn.source==null && fn.source_file) fn.source=fs.readFileSync(dir+'/'+fn.source_file.replace(/^\\.?\\//,''),'utf8');
  if (def.presentation==null && def.presentation_file) def.presentation=JSON.parse(fs.readFileSync(dir+'/'+def.presentation_file.replace(/^\\.?\\//,''),'utf8'));
  out.push(def); }\n`
      }
      js += 'export const builtinScenarios = out;\n'
      return { contents: js, loader: 'js', resolveDir: dir }
    })
    build.onResolve({ filter: /\?raw$/ }, (args) => ({ path: path.resolve(args.resolveDir, args.path.replace(/\?raw$/, '')), namespace: 'raw' }))
    build.onLoad({ filter: /.*/, namespace: 'raw' }, (args) => ({ contents: fs.readFileSync(args.path, 'utf8'), loader: 'text' }))
  },
}

const entry = path.join(OUT, 'entry.js')
fs.writeFileSync(entry, `import '${ROOT}/index.js'\nexport { dispatch } from '${ROOT}/router.js'\nexport { db } from '${ROOT}/db.js'\nexport { buildHistory } from '${ROOT}/modules/chatSession.js'\n`)
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: path.join(OUT, 'bundle.mjs'),
  plugins: [vitePlugin],
  logLevel: 'warning',
  // SELFTEST_LLM=1 时按 .env.local 的模型配置打包（大模型请求经 fetch 发往本机 Vite 代理，见 ai.test.mjs）
  define: {
    'import.meta.env':
      process.env.SELFTEST_LLM === '1'
        ? JSON.stringify({ VITE_LOCAL_DATA: '1', VITE_LLM_PROVIDER: process.env.LLM_PROVIDER || 'iflytek', VITE_LLM_CONFIGURED: '1', VITE_LLM_MODEL: process.env.VITE_LLM_MODEL || 'xopglm52' })
        : '{"VITE_LOCAL_DATA":"1","VITE_LLM_PROVIDER":"none","VITE_LLM_CONFIGURED":"0"}',
  },
})
console.log('bundle ok →', path.join(OUT, 'bundle.mjs'))
