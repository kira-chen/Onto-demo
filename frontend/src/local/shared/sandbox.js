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

export async function withSandbox(fn) {
  const snapshot = TABLES.map((t) => [t, db.clone(db.all(t))])
  busy++
  try {
    return await fn()
  } finally {
    for (const [t, rows] of snapshot) {
      const live = db.all(t)
      live.splice(0, live.length, ...rows)
    }
    busy--
    db.touch()
  }
}
