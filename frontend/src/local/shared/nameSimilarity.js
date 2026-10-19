/**
 * 公司名归一化 + 相似度（对应 NameSimilarity.java）：身份归户的模糊匹配证据。
 * 算法为归一化后的 Levenshtein 相似度，与后端逐字符一致（按 UTF-16 码元比较）。
 */

const SUFFIXES = ['股份有限公司', '有限责任公司', '有限公司', '股份公司', '集团', '股份', '公司']

/** Java 默认 \s 只含 ASCII 空白：[ \t\n\x0B\f\r] */
const STRIP_RE = /[ \t\n\x0B\f\r()（）\-·.,，。]/g

/** 去空白/标点/常见公司后缀 */
export function normalize(name) {
  if (name == null) {
    return ''
  }
  let s = String(name).replace(STRIP_RE, '')
  for (const suffix of SUFFIXES) {
    if (s.endsWith(suffix)) {
      s = s.slice(0, s.length - suffix.length)
      break
    }
  }
  return s
}

/** 归一化后 Levenshtein 相似度，0~1 */
export function similarity(a, b) {
  const na = normalize(a)
  const nb = normalize(b)
  if (na === '' || nb === '') {
    return 0
  }
  if (na === nb) {
    return 1
  }
  const max = Math.max(na.length, nb.length)
  return 1.0 - levenshtein(na, nb) / max
}

function levenshtein(a, b) {
  let prev = new Array(b.length + 1)
  let curr = new Array(b.length + 1)
  for (let j = 0; j <= b.length; j++) {
    prev[j] = j
  }
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      curr[j] = Math.min(Math.min(curr[j - 1] + 1, prev[j] + 1), prev[j - 1] + cost)
    }
    const tmp = prev
    prev = curr
    curr = tmp
  }
  return prev[b.length]
}
