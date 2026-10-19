/**
 * 浏览器本地持久化工具（参照 iWorker-Frontend 的 mockPersist 模式）。
 *
 * 把内存状态镜像到 localStorage，刷新 / 重开浏览器后仍在；数据只落在使用者自己浏览器的
 * 站点存储里（按域名 + 端口隔离），不写磁盘文件、不发网络请求。
 *
 * 不可用兜底铁律：任何一步失败都不能让页面挂掉——
 * - 没有 localStorage（隐私模式禁用等）→ 静默退化为纯内存模式；
 * - 存量数据版本不符 → 丢弃旧数据、用种子重新播种；
 * - 存量 JSON 损坏 / restore 抛异常 → 清掉该 key、用种子兜底；
 * - 写入失败（配额满等）→ 本次放弃并告警一次，不影响内存数据与页面交互。
 *
 * 重置：URL 带 ?resetLocal=1 打开 → 本次加载先清空全部本地数据，回到出厂态。
 * 导出：URL 带 ?exportLocal=1 打开 → 下载当前浏览器里的全部本地数据 JSON。
 */
const PREFIX = 'onto-local:'

function detectStorage() {
  try {
    const s = globalThis.localStorage
    if (!s) return null
    const probe = `${PREFIX}__probe__`
    s.setItem(probe, '1')
    s.removeItem(probe)
    return s
  } catch {
    return null
  }
}

const storage = detectStorage()

export function clearAllLocalState() {
  if (!storage) return
  try {
    const keys = []
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i)
      if (k && k.startsWith(PREFIX)) keys.push(k)
    }
    keys.forEach((k) => storage.removeItem(k))
  } catch {
    /* 清理失败不阻塞页面 */
  }
}

export function exportAllLocalState() {
  if (!storage) return
  const entries = {}
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i)
    if (!k || !k.startsWith(PREFIX)) continue
    try {
      entries[k.slice(PREFIX.length)] = JSON.parse(storage.getItem(k))
    } catch {
      /* 单条损坏跳过 */
    }
  }
  const pad = (n) => String(n).padStart(2, '0')
  const d = new Date()
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
  const blob = new Blob([JSON.stringify({ exportedAt: d.toISOString(), entries }, null, 2)], {
    type: 'application/json',
  })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `onto-local-data-${stamp}.json`
  a.click()
  URL.revokeObjectURL(a.href)
  console.info(`[persist] exportLocal=1：已导出 ${Object.keys(entries).length} 个模块的本地数据`)
}

try {
  if (typeof window !== 'undefined' && window.location && window.location.search) {
    const qs = new URLSearchParams(window.location.search)
    if (qs.get('exportLocal') === '1') exportAllLocalState()
    if (qs.get('resetLocal') === '1') {
      clearAllLocalState()
      console.info('[persist] resetLocal=1：已清空本机数据，本次以出厂种子启动')
    }
    // 处理完即从地址栏去掉参数，避免之后每次刷新都再清一次
    if (qs.has('resetLocal') || qs.has('exportLocal')) {
      qs.delete('resetLocal')
      qs.delete('exportLocal')
      const rest = qs.toString()
      window.history.replaceState(null, '', window.location.pathname + (rest ? '?' + rest : '') + window.location.hash)
    }
  }
} catch {
  /* URL 解析失败视同未带参数 */
}

/**
 * 挂接一个模块的持久化。返回 persist()：把 snapshot() 结果写入 localStorage。
 * 调用时若存在同版本的历史快照，会立即通过 restore(data) 写回模块状态。
 */
export function attachPersist(moduleKey, { version = 1, snapshot, restore }) {
  const key = PREFIX + moduleKey
  if (!storage) return () => {}

  try {
    const raw = storage.getItem(key)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && parsed.v === version) {
        restore(parsed.data)
      } else {
        storage.removeItem(key)
      }
    }
  } catch (e) {
    try {
      storage.removeItem(key)
    } catch {
      /* ignore */
    }
    console.warn(`[persist] ${moduleKey} 存量数据不可用，已回退到种子`, e)
  }

  let writeWarned = false
  return function persist() {
    try {
      storage.setItem(key, JSON.stringify({ v: version, data: snapshot() }))
    } catch (e) {
      if (!writeWarned) {
        writeWarned = true
        console.warn(`[persist] ${moduleKey} 写入本地存储失败（本次改动仅存内存）`, e)
      }
    }
  }
}
