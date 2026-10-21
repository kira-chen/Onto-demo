/**
 * 函数层（Functions，对标 Palantir Ontology 的 Functions on Objects）—— 2026-10-13 起，仅本地数据层。
 *
 * 查询回答「是什么」，函数回答「该怎么办」：把一段可复用的业务逻辑（规则 + 统计，或模型调用）封装成
 *   apiName + 输入（对象 / 对象集 / 参数）+ 输出 + 实现
 * 随场景包声明（scenario.json 的 functions[]），与对象类型一样登记成元数据（functionDef 表）。
 *
 * 三个调用入口共用这一套注册表：
 *  1) 页面「函数计算」手动跑（POST /api/functions/:apiName/execute）；
 *  2) 查询体验页把函数自动暴露成大模型工具（playground 读 toolDefinitions / executeByName）；
 *  3) 对象详情页对单个对象一键跑（同 1）。
 *
 * 实现是源码文本（async (ctx, input) => output 的函数体）：随场景包打包（functions/*.fn.js），声明用 source_file 引用，
 * 导入时源码复制到 functionDef.source；页面上可改声明与源码（试跑 / 保存 / 恢复场景包版本 / 新建 / 删除）。
 * 引擎目录不含任何场景的实现。
 * 声明与实现分离，后端解冻后同名 impl 可换成 Java 实现而声明不变。
 * 每次执行留痕 functionRun（输入 / 结论 / 耗时 / 成败），作为可观测埋点。
 */
import { BizError, db, now } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'
import { canSee, resolveRole } from '../shared/accessPolicy'
import { relatedObjects } from '../shared/related'
import { asList, asMap, isBlank, isMap, objectOf, objectsOfType, propByApiName, propsOfType, sv, typeByApiName } from '../shared/repo'
import { resolveVirtual } from '../shared/virtual'
import { compile } from '../functions'
import { resolveGroups } from './objectSet'

const INPUT_TYPES = new Set(['OBJECT_ID', 'OBJECT_SET', 'STRING', 'INT', 'DECIMAL', 'DATE', 'BOOL'])
const RUN_LOG_CAP = 200
/** 函数互相调用的最大嵌套深度（防环） */
const MAX_CALL_DEPTH = 4

/* ---------------- 元数据 ---------------- */

/** 已登记场景包里同名函数的原版声明（含内联源码）；没有 = 自定义函数 */
export function scenarioDecl(apiName) {
  for (const item of db.scenarios.list()) {
    const def = db.scenarios.get(item.code)
    const hit = asList(def?.functions).find((x) => sv(x?.api_name) === apiName)
    if (hit && !isBlank(hit.source)) return { code: item.code, decl: hit }
  }
  return null
}

/**
 * 把一份声明（场景包 JSON 或页面表单，snake_case）校验并归一成 functionDef 行字段。
 * @param objectTypeByApiName 可选：场景包导入时用本包的类型表优先解析
 */
export function normalizeDecl(decl, objectTypeByApiName) {
  if (decl == null || isBlank(decl.api_name)) throw new BizError('函数声明缺少 api_name')
  const apiName = sv(decl.api_name).trim()
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(apiName)) throw new BizError('函数 api_name 只能是字母开头的字母数字下划线: ' + apiName)
  if (isBlank(decl.display_name)) throw new BizError(`函数 ${apiName} 缺少 display_name`)
  const kind = decl.kind == null ? 'RULE' : sv(decl.kind)
  if (kind !== 'RULE' && kind !== 'MODEL') throw new BizError(`函数 ${apiName} 的 kind 只能是 RULE 或 MODEL`)

  // 实现：声明自带的 source（场景包加载器已把 source_file 内联）
  const impl = isBlank(decl.impl) ? 'custom' : sv(decl.impl)
  const source = decl.source == null ? null : String(decl.source)
  if (source == null || source.trim() === '') throw new BizError(`函数 ${apiName} 缺少实现源码（source）`)
  try {
    compile(source)
  } catch (e) {
    throw new BizError(`函数 ${apiName} 的实现${e?.message || e}`)
  }

  let objectTypeId = null
  if (!isBlank(decl.object_type)) {
    const t = objectTypeByApiName
      ? objectTypeByApiName(sv(decl.object_type))
      : db.findOne('objectTypeDef', (x) => x.apiName === sv(decl.object_type))
    if (!t) throw new BizError(`函数 ${apiName} 绑定了不存在的对象类型: ${decl.object_type}`)
    objectTypeId = t.id
  }
  const seen = new Set()
  const inputs = asList(decl.inputs).map((i) => {
    const inp = asMap(i)
    if (isBlank(inp.name)) throw new BizError(`函数 ${apiName} 有输入缺少 name`)
    const name = sv(inp.name).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new BizError(`函数 ${apiName} 的输入名不合法: ${name}`)
    if (seen.has(name)) throw new BizError(`函数 ${apiName} 的输入名重复: ${name}`)
    seen.add(name)
    const type = inp.type == null ? 'STRING' : sv(inp.type)
    if (!INPUT_TYPES.has(type)) throw new BizError(`函数 ${apiName} 输入 ${name} 的类型不支持: ${type}`)
    if ((type === 'OBJECT_ID' || type === 'OBJECT_SET') && isBlank(inp.object_type)) {
      throw new BizError(`函数 ${apiName} 输入 ${name} 是 ${type}，必须声明 object_type`)
    }
    let dflt = inp.default === undefined || inp.default === '' ? null : inp.default
    if (dflt != null && (type === 'INT' || type === 'DECIMAL')) {
      const n = Number(dflt)
      if (!Number.isFinite(n) || (type === 'INT' && !Number.isInteger(n))) throw new BizError(`函数 ${apiName} 输入 ${name} 的缺省值不是${type === 'INT' ? '整数' : '数字'}`)
      dflt = n
    }
    return db.clone({
      name,
      label: isBlank(inp.label) ? name : sv(inp.label),
      type,
      object_type: isBlank(inp.object_type) ? null : sv(inp.object_type),
      required: inp.required === true,
      default: dflt,
      description: isBlank(inp.description) ? null : sv(inp.description),
    })
  })
  const output = isMap(decl.output) ? db.clone(decl.output) : isBlank(decl.output) ? null : { description: sv(decl.output) }
  return {
    apiName,
    displayName: sv(decl.display_name),
    description: isBlank(decl.description) ? null : sv(decl.description),
    objectTypeId,
    kind,
    impl,
    source,
    inputs,
    output,
  }
}

/** 场景包导入：登记一条函数声明。重名时跳过，返回 null */
export function registerFunction(decl, objectTypeByApiName, scenarioCode = null) {
  const row = normalizeDecl({ ...decl, impl: scenarioCode ? `scenario:${scenarioCode}` : decl?.impl }, objectTypeByApiName)
  if (db.findOne('functionDef', (f) => f.apiName === row.apiName)) return null
  return db.insert('functionDef', { ...row, scenarioCode, status: 'ACTIVE' })
}

/** 页面新建 */
export function create(decl) {
  const row = normalizeDecl(decl)
  if (db.findOne('functionDef', (f) => f.apiName === row.apiName)) throw new BizError('函数已存在: ' + row.apiName)
  return describe(db.insert('functionDef', { ...row, status: 'ACTIVE' }))
}

/** 页面保存：api_name 不可改，其余（含源码）整体替换 */
export function update(apiName, decl) {
  const f = get(apiName)
  const row = normalizeDecl({ ...decl, api_name: apiName, impl: decl?.impl ?? f.impl })
  const status = decl?.status === 'DISABLED' ? 'DISABLED' : 'ACTIVE'
  db.update('functionDef', f.id, { ...row, status })
  invalidatePropertyCache()
  return describe(db.get('functionDef', f.id))
}

export function remove(apiName) {
  const f = get(apiName)
  // 被动作（参数来源）或自动化规则引用时不能删，免得它们执行时才报「函数不存在」
  const actions = db.find('actionTypeDef', (a) => a.paramsFrom?.function === apiName)
  const rules = db.find('automationRule', (r) => asList(r.effects).some((e) => e.function === apiName))
  const users = [...actions.map((a) => `动作「${a.displayName}」`), ...rules.map((r) => `规则「${r.displayName}」`)]
  if (users.length) throw new BizError(`${users.join('、')}在用这个函数，先删掉它们`)
  for (const r of db.find('functionRun', (x) => x.functionId === f.id)) r.functionId = null
  db.remove('functionDef', f.id)
  invalidatePropertyCache()
  return { removed: apiName }
}

/**
 * 恢复场景包版本：声明与源码都回到已登记场景包里的原版。自定义函数没有原版可恢复。
 */
export function reset(apiName) {
  const f = get(apiName)
  const hit = scenarioDecl(apiName)
  if (!hit) throw new BizError('这个函数不来自场景包，没有可恢复的原版')
  const row = normalizeDecl({ ...hit.decl, impl: `scenario:${hit.code}` })
  db.update('functionDef', f.id, { ...row, scenarioCode: hit.code, status: 'ACTIVE' })
  invalidatePropertyCache()
  return describe(db.get('functionDef', f.id))
}

export function describe(f) {
  const m = {
    api_name: f.apiName,
    display_name: f.displayName,
    description: f.description ?? null,
    kind: f.kind,
    impl: f.impl,
    status: f.status,
    object_type: null,
    object_type_display: null,
    inputs: asList(f.inputs).map((i) => {
      const inp = { ...i }
      if (i.object_type) {
        const t = db.findOne('objectTypeDef', (x) => x.apiName === i.object_type)
        inp.object_type_display = t ? t.displayName : i.object_type
        inp.display_prop = t ? t.displayProp ?? null : null
      }
      return inp
    }),
    output: db.clone(f.output) ?? null,
    source: f.source ?? null,
    scenario_code: f.scenarioCode ?? scenarioDecl(f.apiName)?.code ?? null,
    builtin: scenarioDecl(f.apiName) != null,
    modified: scenarioDecl(f.apiName) != null && scenarioDecl(f.apiName).decl.source !== f.source,
  }
  if (f.objectTypeId != null) {
    const t = db.get('objectTypeDef', f.objectTypeId)
    if (t) {
      m.object_type = t.apiName
      m.object_type_display = t.displayName
    }
  }
  return m
}

/** @param scope 可选：只列当前场景包的函数（见 shared/scope.js） */
export function list(objectTypeApiName, scope = null) {
  let defs = db.all('functionDef').filter((f) => inScope.functionDef(scope, f))
  if (objectTypeApiName != null && !isBlank(objectTypeApiName)) {
    const t = typeByApiName(objectTypeApiName)
    defs = defs.filter((f) => f.objectTypeId === t.id)
  }
  return [...defs].sort((a, b) => a.id - b.id).map(describe)
}

export function get(apiName) {
  const f = db.findOne('functionDef', (x) => x.apiName === apiName)
  if (!f) throw new BizError('函数不存在: ' + apiName)
  return f
}

/* ---------------- 执行 ---------------- */

/**
 * 执行函数。返回 { function, input, output, meta, run_id }。
 * output 由实现返回，约定形态（页面与大模型都按它读）：
 *   summary 一句话结论 / result 主结果 / rows+columns 表格 / evidence 依据 / recommendations 建议 / notes 数据说明
 */
export async function execute(apiName, rawInput, roleCode, performedBy, depth = 0, overrideSource = null, opts = {}) {
  const f = get(apiName)
  if (f.status !== 'ACTIVE' && overrideSource == null) throw new BizError('函数已停用: ' + apiName)
  if (depth > MAX_CALL_DEPTH) throw new BizError('函数嵌套调用超过 ' + MAX_CALL_DEPTH + ' 层，请检查是否互相调用')
  let impl
  try {
    impl = compile(overrideSource ?? f.source)
  } catch (e) {
    throw new BizError(`函数 ${f.displayName} 的实现${e?.message || e}`)
  }
  const role = resolveRole(roleCode)
  const input = coerceInput(f, rawInput)
  const ctx = makeContext(role, performedBy, depth, opts)
  const begin = Date.now()
  try {
    const output = await impl(ctx, input)
    const meta = { kind: f.kind, impl: f.impl, latency_ms: Date.now() - begin, nested_calls: ctx._calls, viewer: role.code }
    if (!isMap(output) || isBlank(output.summary)) {
      throw new Error('实现返回的 output 必须是对象且带 summary（一句话结论）')
    }
    // 函数支撑属性每次渲染列表都会算，不进留痕（opts.log === false）
    const run = opts.log === false ? null : logRun(f, input, true, output.summary, meta.latency_ms, null, performedBy, depth, output)
    return { function: describe(f), input, output, meta, run_id: run ? run.id : null }
  } catch (e) {
    if (opts.log !== false) logRun(f, input, false, null, Date.now() - begin, e?.message || String(e), performedBy, depth)
    if (e instanceof BizError) throw e
    console.warn(`函数执行失败 ${apiName}: ${e?.message || e}`)
    throw new BizError(`函数 ${f.displayName} 执行失败: ${e?.message || e}`)
  }
}

/** 入参校验与强转：必填、类型、对象存在性 */
function coerceInput(f, rawInput) {
  const src = isMap(rawInput) ? rawInput : {}
  const out = {}
  for (const inp of asList(f.inputs)) {
    let v = src[inp.name]
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) v = inp.default ?? null
    if (v == null) {
      if (inp.required) throw new BizError(`缺少必填输入「${inp.label}」`)
      out[inp.name] = null
      continue
    }
    switch (inp.type) {
      case 'OBJECT_ID': {
        const t = typeByApiName(inp.object_type)
        const id = sv(v)
        if (!objectOf(t.id, id)) throw new BizError(`「${inp.label}」指向的${t.displayName}不存在: ${id}`)
        out[inp.name] = id
        break
      }
      case 'OBJECT_SET': {
        let def = v
        if (typeof def === 'string') {
          try {
            def = JSON.parse(def)
          } catch {
            throw new BizError(`「${inp.label}」不是合法的对象集 JSON`)
          }
        }
        if (!isMap(def)) throw new BizError(`「${inp.label}」必须是对象集定义（JSON 对象）`)
        out[inp.name] = def
        break
      }
      case 'INT': {
        const n = Number(v)
        if (!Number.isInteger(n)) throw new BizError(`「${inp.label}」必须是整数`)
        out[inp.name] = n
        break
      }
      case 'DECIMAL': {
        const n = Number(v)
        if (!Number.isFinite(n)) throw new BizError(`「${inp.label}」必须是数字`)
        out[inp.name] = n
        break
      }
      case 'DATE': {
        const s = sv(v).trim()
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(new Date(s + 'T00:00:00').getTime())) {
          throw new BizError(`「${inp.label}」须为 yyyy-MM-dd 格式的日期`)
        }
        out[inp.name] = s
        break
      }
      case 'BOOL':
        out[inp.name] = v === true || sv(v).toLowerCase() === 'true' || sv(v) === '1'
        break
      default:
        out[inp.name] = sv(v)
    }
  }
  return out
}

/**
 * 函数实现拿到的上下文：只读访问本体（对象 / 关系 / 实时值 / 码表翻译 / 对象集 / 其它函数）。
 * 实现代码不直接碰 db，所有取数都经这里——这是将来换成后端实现时的接口面。
 */
function makeContext(role, performedBy, depth, opts = {}) {
  const ctx = {
    role: role.code,
    _calls: 0,
    /** 实现层的业务性报错（入参不合理、数据缺失等）：按业务异常返回，不当成程序错误 */
    fail(message) {
      throw new BizError(message)
    },
    today: localDate(new Date()),
    type(apiName) {
      return typeByApiName(apiName)
    },
    /** 某类型全部对象（活引用，只读） */
    objects(typeApiName) {
      return objectsOfType(typeByApiName(typeApiName).id)
    },
    object(typeApiName, ontologyId) {
      return objectOf(typeByApiName(typeApiName).id, sv(ontologyId)) || null
    },
    /** 沿关系取关联对象：step 同对象集 path 写法 */
    related(typeApiName, obj, step) {
      return relatedObjects(typeByApiName(typeApiName), obj, step).objects
    },
    /** 展示名（display_prop） */
    display(typeApiName, obj) {
      const t = typeByApiName(typeApiName)
      const v = t.displayProp != null ? (obj.props || {})[t.displayProp] : null
      return v != null ? String(v) : obj.ontologyId
    },
    /** 码表翻译：ENUM 原始码 → 中文；有码表但码不在表内时标注「码表外」，无码表原样返回 */
    label(typeApiName, propApiName, raw) {
      if (raw == null) return null
      const p = propByApiName(typeByApiName(typeApiName).id, propApiName)
      const map = p?.transformConfig?.code_map
      if (!map) return String(raw)
      return map[String(raw)] != null ? String(map[String(raw)]) : `${raw}（码表外）`
    },
    /** 当前角色能否看到该字段（输出里涉及敏感字段时由实现自行遮蔽） */
    canSee(typeApiName, propApiName) {
      const p = propByApiName(typeByApiName(typeApiName).id, propApiName)
      return p ? canSee(role, p.sensitivity) : true
    },
    /** 实时属性取值（走虚拟穿透，含缓存与降级） */
    async virtual(typeApiName, obj, propApiName) {
      const t = typeByApiName(typeApiName)
      const p = propByApiName(t.id, propApiName)
      if (!p || p.mode !== 'VIRTUAL') throw new BizError(`${typeApiName}.${propApiName} 不是实时获取的属性`)
      try {
        return await resolveVirtual(p, obj.ontologyId, obj.props || {}, false)
      } catch (e) {
        return { status: 'UNAVAILABLE', value: null, error: e?.message || String(e) }
      }
    },
    /** 求解对象集，返回 [{type, ontologyIds}] */
    resolveSet(definition) {
      return resolveGroups(definition, role).groups
    },
    /** 调用另一个函数（同一查看角色），返回其 output */
    async call(apiName, input) {
      ctx._calls++
      // 透传 opts：属性求值（log:false）内部调用的函数同样不留痕
      const r = await execute(apiName, input, role.code, performedBy, depth + 1, null, opts)
      return r.output
    },
    /** 属性清单（给实现做字段存在性判断） */
    props(typeApiName) {
      return propsOfType(typeByApiName(typeApiName).id)
    },
    /* 日期小工具 */
    parseDate,
    daysBetween(a, b) {
      const da = parseDate(a)
      const dbb = parseDate(b)
      if (!da || !dbb) return null
      return Math.round((dbb.getTime() - da.getTime()) / 86400000)
    },
    addDays(dateStr, days) {
      const d = parseDate(dateStr)
      if (!d) return null
      d.setDate(d.getDate() + days)
      return localDate(d)
    },
  }
  return ctx
}

export function parseDate(v) {
  if (v == null || v === '') return null
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v
  const s = String(v).trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
    return Number.isNaN(d.getTime()) ? null : d
  }
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

function localDate(d) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/* ---------------- 执行留痕 ---------------- */

function logRun(f, input, ok, summary, latencyMs, error, performedBy, depth, output = null) {
  const rows = db.all('functionRun')
  if (rows.length >= RUN_LOG_CAP) {
    const cutoff = rows.length - RUN_LOG_CAP + 1
    const oldest = new Set(rows.slice(0, cutoff).map((r) => r.id))
    db.remove('functionRun', (r) => oldest.has(r.id))
  }
  return db.insert('functionRun', {
    functionId: f.id,
    apiName: f.apiName,
    input: db.clone(input),
    ok,
    summary: summary == null ? null : String(summary).slice(0, 300),
    latencyMs,
    error,
    nested: depth > 0,
    performedBy: performedBy ?? null,
    // 顶层调用保留完整结果，页面上可回看；函数内部调用只留结论，避免留痕膨胀
    output: depth === 0 && output != null ? db.clone(output) : null,
    createdAt: now(),
  })
}

export function runs(apiName, limit, scope = null) {
  let rows = db.all('functionRun')
  if (apiName != null && !isBlank(apiName)) rows = rows.filter((r) => r.apiName === apiName)
  if (scope) {
    const apis = new Set(db.all('functionDef').filter((f) => inScope.functionDef(scope, f)).map((f) => f.apiName))
    rows = rows.filter((r) => apis.has(r.apiName))
  }
  return [...rows]
    .sort((a, b) => b.id - a.id)
    .slice(0, limit)
    .map((r) => ({
      id: r.id,
      api_name: r.apiName,
      input: db.clone(r.input),
      ok: r.ok,
      summary: r.summary,
      latency_ms: r.latencyMs,
      error: r.error,
      nested: r.nested === true,
      output: r.output == null ? null : db.clone(r.output),
      performed_by: r.performedBy,
      created_at: r.createdAt,
    }))
}

/* ---------------- 给大模型的工具面 ---------------- */

export const TOOL_PREFIX = 'fn_'

/** 把全部启用的函数转成 OpenAI 格式工具定义 */
export function toolDefinitions(scope = null) {
  return db
    .all('functionDef')
    .filter((f) => f.status === 'ACTIVE' && inScope.functionDef(scope, f))
    .map((f) => {
      const properties = {}
      const required = []
      for (const inp of asList(f.inputs)) {
        properties[inp.name] = toolParam(inp)
        if (inp.required) required.push(inp.name)
      }
      const t = f.objectTypeId == null ? null : db.get('objectTypeDef', f.objectTypeId)
      return {
        type: 'function',
        function: {
          name: TOOL_PREFIX + f.apiName,
          description:
            `【函数】${f.displayName}` +
            (t ? `（作用于 ${t.apiName}）` : '') +
            (f.description ? '：' + f.description : '') +
            (f.output?.description ? ' 返回：' + f.output.description : ''),
          parameters: { type: 'object', properties, required },
        },
      }
    })
}

function toolParam(inp) {
  const desc = [inp.label, inp.description].filter(Boolean).join('，')
  switch (inp.type) {
    case 'OBJECT_ID':
      return { type: 'string', description: `${desc}；传 ${inp.object_type} 的 ontology_id（先用 search_object 定位）` }
    case 'OBJECT_SET':
      return {
        type: 'object',
        description: `${desc}；对象集定义，如 {"type":"${inp.object_type}"} 或带 filter 的 {"type":"${inp.object_type}","filter":[{"prop":"criticality","op":"eq","value":"A"}]}，不传表示全部`,
      }
    case 'INT':
      return { type: 'integer', description: desc }
    case 'DECIMAL':
      return { type: 'number', description: desc }
    case 'BOOL':
      return { type: 'boolean', description: desc }
    case 'DATE':
      return { type: 'string', description: `${desc}，格式 yyyy-MM-dd` }
    default:
      return { type: 'string', description: desc }
  }
}

export function isToolName(name) {
  return typeof name === 'string' && name.startsWith(TOOL_PREFIX)
}

/** 大模型工具调用入口：去掉前缀后执行，返回精简结果（不带 function 描述，省 token） */
export async function executeByToolName(toolName, args, roleCode) {
  const apiName = String(toolName).slice(TOOL_PREFIX.length)
  const r = await execute(apiName, args, roleCode, 'AI')
  return { function: r.function.display_name, object_type: r.function.object_type, input: r.input, output: r.output, latency_ms: r.meta.latency_ms }
}

/** 给 system prompt 用的函数简表 */
export function functionSummary(scope = null) {
  const defs = db.all('functionDef').filter((f) => f.status === 'ACTIVE' && inScope.functionDef(scope, f))
  if (!defs.length) return ''
  let sb = ''
  for (const f of defs) {
    const t = f.objectTypeId == null ? null : db.get('objectTypeDef', f.objectTypeId)
    sb += `- ${TOOL_PREFIX}${f.apiName}（${f.displayName}${t ? '，作用于 ' + t.apiName : ''}）`
    if (f.description) sb += '：' + f.description
    sb += '\n'
  }
  return sb
}

/* ---------------- 函数支撑属性（T2，2026-10-19） ---------------- */

/** key = propId:ontologyId → { value, output_summary, computedAt, expireAt } */
const propCache = new Map()

/**
 * 按 property_def.functionConfig 现算一个对象的属性值：
 *   { function: 'equipmentHealthScore', inputs: { equipment_id: '$ontology_id' }, extract: 'result.score', cache_ttl_s: 60 }
 * inputs 省略时把函数的第一个本类型 OBJECT_ID 输入映射为 ontology_id；值可写 '$ontology_id'、'$prop:xxx' 或字面量。
 * 读时算、不落库、不留痕；短缓存避免列表页逐行重算。
 * @returns {status:'OK'|'UNAVAILABLE', value, computed_at, cache_hit, function, summary?, error?}
 */
const MAX_TTL_S = 600

export async function evaluateFunctionProperty(prop, obj, typeApiName, roleCode, forceRefresh = false) {
  const fc = prop.functionConfig || {}
  const role = resolveRole(roleCode)
  // 键含角色（函数可按角色遮蔽输出）；版本号变了（对象 / 定义有写入）即作废，不等 TTL
  const key = `${prop.id}:${obj.ontologyId}:${role.code}`
  const ttlRaw = fc.cache_ttl_s == null ? 60 : Number(fc.cache_ttl_s)
  const ttl = Number.isFinite(ttlRaw) ? Math.min(Math.max(0, ttlRaw), MAX_TTL_S) : 60
  const ver = db.version()
  if (!forceRefresh && ttl > 0) {
    const hit = propCache.get(key)
    if (hit && hit.version === ver && hit.expireAt > Date.now()) {
      return { status: 'OK', value: hit.value, computed_at: hit.computedAt, cache_hit: true, function: fc.function, summary: hit.summary }
    }
  }
  const fnName = fc.function == null ? '' : String(fc.function)
  const fnDef = db.findOne('functionDef', (f) => f.apiName === fnName)
  if (!fnDef) return { status: 'UNAVAILABLE', value: null, function: fnName, error: '函数不存在: ' + fnName }
  // 输入映射
  const input = {}
  const mapping = isMap(fc.inputs) && Object.keys(fc.inputs).length ? fc.inputs : null
  if (mapping) {
    for (const [k, v] of Object.entries(mapping)) {
      const sv_ = v == null ? null : String(v)
      if (sv_ === '$ontology_id') input[k] = obj.ontologyId
      else if (sv_ != null && sv_.startsWith('$prop:')) input[k] = (obj.props || {})[sv_.slice(6)] ?? null
      else input[k] = v
    }
  } else {
    const objInput = asList(fnDef.inputs).find((i) => i.type === 'OBJECT_ID' && i.object_type === typeApiName) || asList(fnDef.inputs).find((i) => i.type === 'OBJECT_ID')
    if (!objInput) return { status: 'UNAVAILABLE', value: null, function: fnName, error: `函数 ${fnName} 没有对象输入` }
    input[objInput.name] = obj.ontologyId
  }
  try {
    const r = await execute(fnName, input, roleCode, 'PROPERTY', 1, null, { log: false })
    let value = r.output
    for (const seg of String(fc.extract || '').split('.').filter(Boolean)) {
      value = value == null || typeof value !== 'object' ? undefined : value[seg]
    }
    if (value === undefined) {
      return { status: 'UNAVAILABLE', value: null, function: fnName, summary: r.output?.summary ?? null, error: `函数结果里没有 ${fc.extract}` }
    }
    const entry = { value: value == null ? null : db.clone(value), summary: r.output?.summary ?? null, computedAt: now(), expireAt: Date.now() + ttl * 1000, version: ver }
    if (ttl > 0) propCache.set(key, entry)
    if (propCache.size > 5000) propCache.clear()
    return { status: 'OK', value: entry.value, computed_at: entry.computedAt, cache_hit: false, function: fnName, summary: entry.summary }
  } catch (e) {
    return { status: 'UNAVAILABLE', value: null, function: fnName, error: e?.message || String(e) }
  }
}

/** 函数源码或声明改动后清缓存（保存 / 恢复内置 / 删除时调用） */
export function invalidatePropertyCache() {
  propCache.clear()
}

/* ---------------- 存量数据迁移 ---------------- */

/**
 * 2026-10-13 之前装入的函数定义没有 source 字段（实现当时是编译期绑定的模块）。
 * 启动时按 impl 键把内置源码补进去，页面才能显示和编辑；没有对应内置源码的保持原样（执行时会明确报错）。
 */
function backfillSources() {
  let n = 0
  for (const f of db.all('functionDef')) {
    if (f.source != null && String(f.source).trim() !== '') continue
    const hit = scenarioDecl(f.apiName)
    if (hit) {
      db.update('functionDef', f.id, { source: hit.decl.source, scenarioCode: hit.code })
      n++
    }
  }
  if (n) {
    db.save()
    console.info(`[functions] 已为 ${n} 个存量函数从场景包补上源码`)
  }
}
backfillSources()

/* ---------------- 路由（仅本地数据层，后端无对应接口） ---------------- */

route('GET', '/api/functions', ({ query, scope }) => list(query.objectType == null ? null : String(query.objectType), scope))

route('POST', '/api/functions', ({ body }) => create(isMap(body) ? body : {}))

route('GET', '/api/functions/:apiName', ({ params }) => describe(get(params.apiName)))

route('PUT', '/api/functions/:apiName', ({ params, body }) => update(params.apiName, isMap(body) ? body : {}))

route('DELETE', '/api/functions/:apiName', ({ params }) => remove(params.apiName))

route('POST', '/api/functions/:apiName/reset', ({ params }) => reset(params.apiName))

/** 试跑：用请求里的临时源码执行，不保存（留痕标记发起人「试跑」） */
route('POST', '/api/functions/:apiName/test', ({ params, body, role }) => {
  const b = isMap(body) ? body : {}
  if (isBlank(b.source)) throw new BizError('试跑需要提供 source')
  return execute(params.apiName, isMap(b.input) ? b.input : {}, role, '试跑', 0, String(b.source))
})

/** 只检查源码能否编译 */
route('POST', '/api/functions/:apiName/check', ({ body }) => {
  try {
    compile(isMap(body) ? body.source : null)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: e?.message || String(e) }
  }
})

route('POST', '/api/functions/:apiName/execute', ({ params, body, role }) => {
  const b = isMap(body) ? body : {}
  const performedBy = b.performed_by == null ? 'FDE' : String(b.performed_by)
  return execute(params.apiName, isMap(b.input) ? b.input : {}, role, performedBy)
})

route('GET', '/api/function-runs', ({ query, scope }) => {
  const limit = query.limit == null ? 50 : Math.max(1, Math.min(200, parseInt(String(query.limit), 10) || 50))
  return runs(query.apiName == null ? null : String(query.apiName), limit, scope)
})
