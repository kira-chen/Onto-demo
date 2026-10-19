/**
 * 派生属性的受限表达式求值（对应 DeriveService）。
 *
 * 支持两类写法：
 *  1) 本对象内的四则运算：`hours * rate`；
 *  2) 沿关系聚合（2026-09-21 新增）：`count(工单关系)`、`sum(工单关系.cost)`、
 *     `count(defects where defect_status = "OSNO")`、`avg(orders.hours)`、`max/min(...)`。
 *
 * 聚合函数的第一个标识符是**关系名**；多个类型用同名关系指向本对象时（如工单/缺陷的关系都叫
 * equipment），要写成 `类型.关系` 限定，如 `count(WorkOrder.equipment)`。
 * 可选 `.属性名` 指定被聚合的属性，可选 `where 属性 op 值` 过滤（op: = != > >= < <=，值可为数字或引号字符串）。
 * 聚合只在读取时计算，不落库 —— 关联对象可能晚于本对象同步进来。
 *
 * 不走 eval，无注入面。
 */
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/g
const AGG_FUNCS = ['count', 'sum', 'avg', 'max', 'min']

/**
 * 解析公式里的聚合调用。返回 [{func, link, prop, filter:{prop,op,value}, raw}]。
 * 手写小解析器而不是正则一把梭：where 里的字符串可能含括号。
 */
export function aggregates(formula) {
  const src = formula == null ? '' : String(formula)
  const out = []
  const re = new RegExp(`\\b(${AGG_FUNCS.join('|')})\\s*\\(`, 'g')
  let m
  while ((m = re.exec(src))) {
    const func = m[1]
    let depth = 1
    let i = re.lastIndex
    let inStr = null
    while (i < src.length && depth > 0) {
      const ch = src[i]
      if (inStr) {
        if (ch === inStr) inStr = null
      } else if (ch === '"' || ch === "'") inStr = ch
      else if (ch === '(') depth++
      else if (ch === ')') depth--
      i++
    }
    if (depth !== 0) throw new Error('聚合函数缺少右括号: ' + func)
    const inner = src.slice(re.lastIndex, i - 1).trim()
    // 带上原文偏移量：替换时按位置切片，不做文本匹配
    // （文本匹配会误伤 where 字符串字面量里恰好相同的片段）
    out.push({ ...parseAggArgs(func, inner), raw: src.slice(m.index, i), start: m.index, end: i })
    re.lastIndex = i
  }
  return out
}

function parseAggArgs(func, inner) {
  if (inner === '') throw new Error(`${func}() 里要写关系名`)
  const wi = inner.search(/\swhere\s/i)
  const head = (wi < 0 ? inner : inner.slice(0, wi)).trim()
  const tail = wi < 0 ? '' : inner.slice(wi + 7).trim()
  // head 形态：link | link.prop | Type.link | Type.link.prop
  // 多个对象类型可能用同名关系指向本对象（如工单/缺陷/位号的关系都叫 equipment），
  // 这时必须写成「类型.关系」限定，否则无法判断要聚合谁。
  const parts = head.split('.').map((x) => x.trim())
  if (parts.some((x) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(x))) {
    throw new Error(`聚合里的名字不合法: ${head}`)
  }
  let fromType = null
  let link
  let prop = null
  if (parts.length === 1) {
    link = parts[0]
  } else if (parts.length === 2) {
    // 歧义：可能是 link.prop，也可能是 Type.link。约定首字母大写为类型限定（对象类型是 PascalCase）
    if (/^[A-Z]/.test(parts[0])) {
      fromType = parts[0]
      link = parts[1]
    } else {
      link = parts[0]
      prop = parts[1]
    }
  } else if (parts.length === 3) {
    fromType = parts[0]
    link = parts[1]
    prop = parts[2]
  } else {
    throw new Error(`聚合里的名字层级太多: ${head}`)
  }
  if (func !== 'count' && prop == null) throw new Error(`${func}() 要写成 ${func}(关系名.属性名)`)
  let filter = null
  if (tail !== '') {
    const fm = /^([A-Za-z_][A-Za-z0-9_]*)\s*(!=|>=|<=|=|>|<)\s*(.+)$/.exec(tail)
    if (!fm) throw new Error(`where 条件写法不对：${tail}，应为「属性 op 值」`)
    let raw = fm[3].trim()
    let value
    if (/^".*"$/.test(raw) || /^'.*'$/.test(raw)) value = raw.slice(1, -1)
    // 前导零是码值（如工单状态 007），不能当数字，否则 "007" !== 7 永远过滤不中
    else if (/^-?\d+(\.\d+)?$/.test(raw) && !/^-?0\d/.test(raw)) value = Number(raw)
    else value = raw
    filter = { prop: fm[1], op: fm[2], value }
  }
  return { func, fromType, link, prop, filter }
}

/** 公式引用到的本对象属性 api_name 集合（聚合调用内部的标识符不算本对象属性） */
export function dependencies(formula) {
  const deps = []
  if (formula == null) return deps
  let src = String(formula)
  // 先把聚合调用整段挖掉，剩下的标识符才是本对象属性。
  // 按偏移量从后往前切，避免前面的替换影响后面的位置，也避免误伤字符串字面量。
  const aggs = aggregates(src)
  for (let i = aggs.length - 1; i >= 0; i--) {
    src = src.slice(0, aggs[i].start) + ' 0 ' + src.slice(aggs[i].end)
  }
  for (const m of src.matchAll(IDENT)) {
    if (!deps.includes(m[0])) deps.push(m[0])
  }
  return deps
}

/**
 * 求值。
 * @param formula 公式
 * @param vars    本对象的属性值
 * @param resolveAggregate 可选：(agg) => number，由调用方按关系取关联对象后算出聚合值。
 *        不传时公式里出现聚合会抛错（同步落库场景不支持聚合）。
 */
export function evaluate(formula, vars, resolveAggregate) {
  let src = formula == null ? '' : String(formula)
  const aggs = aggregates(src)
  if (aggs.length) {
    if (typeof resolveAggregate !== 'function') {
      throw new Error('这个公式用到了沿关系聚合，只能在读取时计算')
    }
    // 先全部求值，再按偏移量从后往前替换：
    // 不用文本匹配，否则 where 里的字符串字面量若与另一个聚合原文相同会被误替换
    const values = aggs.map((a) => {
      const raw = resolveAggregate(a)
      if (raw == null) throw new Error(`${a.raw} 范围内没有数据，算不出结果`)
      const num = Number(raw)
      if (!Number.isFinite(num)) throw new Error(`聚合 ${a.raw} 算不出数值`)
      return num
    })
    for (let i = aggs.length - 1; i >= 0; i--) {
      // 负数要加括号，避免 a - -1 这类拼接歧义
      const num = values[i]
      const text = num < 0 ? `(${num})` : String(num)
      src = src.slice(0, aggs[i].start) + text + src.slice(aggs[i].end)
    }
  }
  return new Parser(src, vars || {}).parse()
}

class Parser {
  constructor(src, vars) {
    this.src = src == null ? '' : String(src)
    this.vars = vars
    this.pos = 0
  }
  parse() {
    const v = this.expr()
    this.skipWs()
    if (this.pos < this.src.length) throw new Error(`公式在位置 ${this.pos} 存在无法解析的内容`)
    return v
  }
  expr() {
    let v = this.term()
    for (;;) {
      this.skipWs()
      if (this.eat('+')) v += this.term()
      else if (this.eat('-')) v -= this.term()
      else return v
    }
  }
  term() {
    let v = this.factor()
    for (;;) {
      this.skipWs()
      if (this.eat('*')) v *= this.factor()
      else if (this.eat('/')) v /= this.factor()
      else return v
    }
  }
  factor() {
    this.skipWs()
    if (this.eat('(')) {
      const v = this.expr()
      this.skipWs()
      if (!this.eat(')')) throw new Error('缺少右括号')
      return v
    }
    if (this.eat('-')) return -this.factor()
    const start = this.pos
    const isNum = (c) => (c >= '0' && c <= '9') || c === '.'
    if (this.pos < this.src.length && isNum(this.src[this.pos])) {
      while (this.pos < this.src.length && isNum(this.src[this.pos])) this.pos++
      return parseFloat(this.src.slice(start, this.pos))
    }
    const re = /[A-Za-z_][A-Za-z0-9_]*/y
    re.lastIndex = this.pos
    const m = re.exec(this.src)
    if (m) {
      const name = m[0]
      this.pos = re.lastIndex
      const v = this.vars[name]
      if (v == null) throw new Error('依赖属性无值: ' + name)
      const n = Number(String(v))
      if (String(v).trim() === '' || Number.isNaN(n)) throw new Error(`依赖属性非数值: ${name}=${v}`)
      return n
    }
    throw new Error(`公式在位置 ${this.pos} 无法解析`)
  }
  eat(c) {
    this.skipWs()
    if (this.pos < this.src.length && this.src[this.pos] === c) {
      this.pos++
      return true
    }
    return false
  }
  skipWs() {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) this.pos++
  }
}
