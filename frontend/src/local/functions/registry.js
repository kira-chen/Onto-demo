/**
 * 函数实现注册表与编译器。
 *
 * 实现是**源码文本**（async (ctx, input) => output 的函数体），而不是编译期绑定的 JS 模块：
 * 内置实现从 impl/*.fn.js 以文本形式打包进来，场景包导入时把源码复制到 functionDef.source，
 * 页面上可以直接改这段源码（试跑 / 保存 / 恢复内置）。运行时用 AsyncFunction 构造器编译，按源码缓存。
 *
 * 安全口径：代码只在使用者自己的浏览器里跑（demo 纯前端形态），与改 localStorage 同级，不涉及服务端执行。
 */
const builtin = new Map()
const compiled = new Map()

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

/** 登记一份内置实现源码（impl 键 → 源码文本） */
export function registerBuiltin(key, source) {
  if (builtin.has(key)) throw new Error('函数实现重复登记: ' + key)
  builtin.set(key, String(source))
}

export function builtinSource(key) {
  return builtin.get(key) ?? null
}

export function builtinKeys() {
  return [...builtin.keys()]
}

/**
 * 编译源码为 async (ctx, input) => output。语法错误抛 Error（message 带 SyntaxError 文案）。
 * 同一份源码只编译一次。
 */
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
    // 缓存有上限，避免反复试跑把内存撑大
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
