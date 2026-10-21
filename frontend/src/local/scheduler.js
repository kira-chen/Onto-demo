/**
 * 自动同步调度（浏览器侧）。对应后端 SyncService 的 @Scheduled——后端冻结，这里在页面内实现。
 *
 * 口径：
 * - 每分钟把所有启用的任务按正确顺序跑一遍（权威源先跑，否则归户没有对象可认）；
 * - 装入场景包后立即先跑一次（首次同步），不用等满一分钟；
 * - 页面不在前台（切到别的标签页）时跳过这一轮，回到前台时补跑一次，避免后台空转；
 * - 一轮没跑完不会重入；
 * - 只在浏览器里运行；Node 自测环境（无 window）不启动。
 *
 * 每轮同步完接着跑一遍自动化规则（T4，2026-10-21）：规则只看这一轮新发生的变化，生成待办或执行动作；
 * 规则是异步的（要跑函数、取实时值），不挡同步结果返回，跑完再推一次状态（侧栏待办数读它）。
 *
 * 状态通过订阅推给页面（同步页的「自动同步」开关与倒计时读它）。
 */
import { db } from './db'
import { runAll } from './modules/sync'
import { runRules } from './modules/automation'
import { sandboxBusy } from './shared/sandbox'

export const SYNC_INTERVAL_MS = 60_000
const STORAGE_KEY = 'onto-auto-sync'

const state = {
  /** 自动同步是否开启（用户可在同步页关掉，选择记在本机） */
  enabled: readEnabled(),
  /** 本轮是否正在跑 */
  running: false,
  /** 上一轮完成时间（毫秒） */
  lastRunAt: null,
  /** 上一轮汇总结果 */
  lastResult: null,
  /** 下一轮预定时间（毫秒），用于页面倒计时 */
  nextRunAt: null,
  /** 上一轮同步后自动化规则的汇总（触发数 / 新待办数），没有规则时为 null */
  lastAutomation: null,
}

const listeners = new Set()
let timer = null

function readEnabled() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== '0'
  } catch {
    return true
  }
}

function writeEnabled(v) {
  try {
    localStorage.setItem(STORAGE_KEY, v ? '1' : '0')
  } catch {
    /* 站点存储不可用时只在本次会话内有效 */
  }
}

function emit() {
  const snapshot = { ...state }
  for (const fn of listeners) {
    try {
      fn(snapshot)
    } catch (e) {
      console.warn('[自动同步] 订阅回调出错', e)
    }
  }
}

/** 订阅状态变化，返回取消订阅函数 */
export function onSyncState(fn) {
  listeners.add(fn)
  fn({ ...state })
  return () => listeners.delete(fn)
}

export function getSyncState() {
  return { ...state }
}

/** 有没有可跑的任务——没装场景包时不必空转 */
function hasTasks() {
  return db.count('syncTask', (t) => t.enabled !== false) > 0
}

/**
 * 跑一轮。reason 仅用于日志：auto 定时 / import 装入后首次 / manual 手动全局同步 / visible 回到前台补跑。
 * 返回汇总结果；无任务或正在跑时返回 null。
 */
export function runOnce(reason = 'auto') {
  // 有草稿正在沙箱里试跑：这一轮的写入会被还原吞掉，跳过，下一轮再来
  if (state.running || !hasTasks() || sandboxBusy()) {
    if (sandboxBusy()) schedule()
    return null
  }
  state.running = true
  emit()
  try {
    const result = runAll()
    state.lastResult = result
    state.lastRunAt = Date.now()
    db.save()
    const { total, succeeded, failed, skipped } = result
    console.info(
      `[自动同步:${reason}] ${succeeded}/${total} 成功` +
        (failed ? `，${failed} 失败` : '') +
        (skipped ? `，${skipped} 跳过` : '') +
        `，写入 ${result.stats.upserted} 条`
    )
    void runAutomations()
    return result
  } catch (e) {
    console.error('[自动同步] 本轮失败', e)
    return null
  } finally {
    state.running = false
    schedule()
    emit()
  }
}

/** 同步后跑自动化规则；跑完落盘并推送状态 */
async function runAutomations() {
  if (!db.count('automationRule', (r) => r.enabled !== false)) return
  try {
    const r = await runRules({ reason: 'sync' })
    if (r.skipped) return
    state.lastAutomation = { at: Date.now(), fired: r.fired, todos_created: r.todos_created, todos_updated: r.todos_updated, errors: r.errors }
    if (r.fired) console.info(`[自动化] 触发 ${r.fired} 次，新待办 ${r.todos_created} 条` + (r.errors ? `，${r.errors} 处出错` : ''))
  } catch (e) {
    console.error('[自动化] 本轮失败', e)
  } finally {
    db.save()
    emit()
  }
}

function schedule() {
  if (timer) clearTimeout(timer)
  timer = null
  state.nextRunAt = null
  if (!state.enabled) return
  state.nextRunAt = Date.now() + SYNC_INTERVAL_MS
  timer = setTimeout(tick, SYNC_INTERVAL_MS)
}

function tick() {
  // 页面在后台时跳过，回到前台由 visibilitychange 补跑
  if (typeof document !== 'undefined' && document.hidden) {
    schedule()
    emit()
    return
  }
  runOnce('auto')
}

export function setEnabled(v) {
  state.enabled = !!v
  writeEnabled(state.enabled)
  if (state.enabled) schedule()
  else if (timer) {
    clearTimeout(timer)
    timer = null
    state.nextRunAt = null
  }
  emit()
}

/** 装入场景包后立即首次同步 */
export function syncNowAfterImport() {
  return runOnce('import')
}

export function start() {
  // 只在真实浏览器里启动：Node 自测环境没有 document
  if (typeof document === 'undefined') return
  schedule()
  document.addEventListener('visibilitychange', () => {
    // 回到前台且已经过了一个周期，立刻补跑一次
    if (!document.hidden && state.enabled && !state.running) {
      const due = state.lastRunAt == null || Date.now() - state.lastRunAt >= SYNC_INTERVAL_MS
      if (due && hasTasks()) runOnce('visible')
    }
  })
}
