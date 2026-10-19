/**
 * 函数源码编译器。实现是**源码文本**（async (ctx, input) => output 的函数体）：
 * 随场景包打包（assets/scenarios/<code>/functions/*.fn.js），装入时复制到 functionDef.source，
 * 页面上可改（试跑 / 保存 / 恢复场景包原版）。运行时用 AsyncFunction 构造器编译，按源码缓存。
 *
 * 引擎目录里不含任何场景的实现——这里只有编译器。
 * 安全口径：代码只在使用者自己的浏览器里跑（demo 纯前端形态），与改 localStorage 同级，不涉及服务端执行。
 */
const compiled = new Map()

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

/** 编译源码为 async (ctx, input) => output。语法错误抛 Error。同一份源码只编译一次。 */
export function compile(source) {
  const src = String(source ?? '')
  if (src.trim() === '') throw new Error('实现源码为空')
  let fn = compiled.get(src)
  if (!fn) {
    try {
      fn = new AsyncFunction('ctx', 'input', src)
    } catch (e) {
      throw new Error(`源码无法编译：${e?.message || e}`)
    }
    if (compiled.size > 64) compiled.delete(compiled.keys().next().value)
    compiled.set(src, fn)
  }
  return fn
}

/** 只检查能否编译（页面「检查语法」用） */
export function check(source) {
  compile(source)
  return true
}
