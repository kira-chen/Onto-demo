/**
 * 沙箱试跑（2026-10-21，AI 场景函数试点）：在全部表的快照上执行一段操作，结束后无论成败都还原，不留任何痕迹。
 * 用于「AI 草稿先试一遍」：临时登记函数 / 动作 / 规则，拿真实对象试跑函数、试执行动作、看规则会命中谁。
 *
 * 试跑期间会 await（函数执行、实时取数），调度器每分钟的同步与自动化规则看到 sandboxBusy() 就跳过这一轮，
 * 免得它们的写入被还原吞掉；还原后推进数据版本并标记待落盘，保证读时缓存作废、localStorage 拿到的是还原后的状态。
 */
import { TABLES, db } from '../db'

let busy = 0

export function sandboxBusy() {
  return busy > 0
}

/**
 * 真正写入的多步操作（如情景提交：把一串动作在正式数据上执行一遍）：成功保留，任一步失败整体还原。
 * 期间同样让调度器跳过，免得失败还原时吞掉同步的写入。
 */
export async function withTransaction(fn) {
  const snapshot = TABLES.map((t) => [t, db.clone(db.all(t))])
  // 动作会回写源表（2026-11-26）：源数据的本机修改一起快照，失败时一起还原
  const sources = db.scenarios.snapshotOverrides()
  busy++
  try {
    return await fn()
  } catch (e) {
    for (const [t, rows] of snapshot) {
      const live = db.all(t)
      live.splice(0, live.length, ...rows)
    }
    db.scenarios.restoreOverrides(sources)
    db.touch()
    throw e
  } finally {
    busy--
  }
}

export async function withSandbox(fn) {
  const snapshot = TABLES.map((t) => [t, db.clone(db.all(t))])
  const sources = db.scenarios.snapshotOverrides()
  busy++
  try {
    return await fn()
  } finally {
    for (const [t, rows] of snapshot) {
      const live = db.all(t)
      live.splice(0, live.length, ...rows)
    }
    db.scenarios.restoreOverrides(sources)
    busy--
    db.touch()
  }
}
