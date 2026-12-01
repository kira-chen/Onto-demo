/**
 * 查询体验（playground，对应 playground/QueryAgentService + QueryPlaygroundController）：
 * 模拟「用户端」收到业务语言 query 后的执行环节——大模型 tool-use 循环调用本体检索/取数接口，
 * 多跳取数后作答，并记录链路上每一步的输入/输出。仅做体验演示，不属于产品主流程模块。
 *
 * OpenAiCompatClient / Anthropic SDK → llm.js（chat，统一 OpenAI 格式，provider 差异在 llm.js 内部转换）。
 */
import { db, BizError } from '../db'
import { route } from '../router'
import { inScope } from '../shared/scope'
import { sv } from '../shared/repo'
import { llmReady, llmProvider, llmModel, chat } from '../llm'
import { aiConfig } from '../config'
import { search, agentView } from './objectQuery'
import { toolDefinitions as functionTools, isToolName as isFunctionTool, executeByToolName as executeFunctionTool, functionSummary } from './functionLayer'
import { list as listActions, apply as applyAction } from './action'
import { aggregate as aggregateObjects } from './aggregate'
import { normalizeStep, simulate, suggestCompare } from './simulation'
import promptTemplate from '../assets/prompts/query-agent-prompt.md?raw'

export function ready() {
  return llmReady()
}

/** @param scope 可选：示例问题只取当前场景包的（见 shared/scope.js） */
export function status(scope = null) {
  const s = {}
  s.provider = llmProvider()
  s.model = llmModel()
  s.ai_ready = ready()
  s.max_rounds = aiConfig.queryMaxRounds
  // 与后端 status().models 同形（local-config.json 已按 yml 键名保存，含 supports-tools）
  s.models = aiConfig.models.map((m) => ({ ...m }))
  // 示例问题随已装入的场景包（scenario.json 的 sample_questions）
  s.sample_questions = db.scenarios
    .list()
    .filter((item) => !scope || item.code === scope.code)
    .filter((item) => {
      const def = db.scenarios.get(item.code)
      return (def?.object_types || []).some((ot) => db.findOne('objectTypeDef', (x) => x.apiName === ot?.api_name))
    })
    .flatMap((item) => (Array.isArray(db.scenarios.get(item.code)?.sample_questions) ? db.scenarios.get(item.code).sample_questions : []))
  return s
}

/** AI 没配置时直接报错（提问前先挡住，不留半截记录） */
export function ensureReady() {
  if (!ready()) {
    throw new BizError(
      'AI 服务未配置：请在 frontend/.env.local 配置 LLM_PROVIDER / LLM_API_KEY' +
        '（参考同目录 .env.local.example），配置后重启 npm run dev 即可体验真实执行链路'
    )
  }
}

/**
 * 跑完整执行链路，返回最终答案 + 每个环节的输入/输出
 * @param scope 可选：AI 只看到、只调用当前场景包的对象 / 函数 / 动作
 * @param history 可选：这次提问之前的对话 [{role:'user'|'assistant', content}]，追问时带上
 */
export async function run(query, roleCode, scope = null, history = []) {
  if (query == null || String(query).trim() === '') {
    throw new BizError('请输入要体验的业务问题')
  }
  ensureReady()
  const systemPrompt = buildSystemPrompt(scope)
  return runLoop(query, systemPrompt, roleCode, scope, history)
}

/**
 * tool-use 循环（OpenAI 格式，llm.js 内部按 provider 转换 wire 格式）。
 * 链路步骤的 input 形态按 provider 与后端保持一致：
 * 每轮只记本轮新增给模型的内容 {request, history_messages, tools, messages_appended}。
 */
async function runLoop(query, systemPrompt, roleCode, scope = null, history = []) {
  const provider = llmProvider()
  const model = llmModel()
  const maxRounds = aiConfig.queryMaxRounds
  const anthropic = provider === 'anthropic'
  const steps = []
  const begin = Date.now()
  let totalIn = 0
  let totalOut = 0
  let llmCalls = 0
  let toolCalls = 0
  let answer = null

  const messages = []
  messages.push({ role: 'system', content: systemPrompt })
  for (const h of history) messages.push({ role: h.role, content: h.content })
  messages.push({ role: 'user', content: query })
  const tools = openAiTools(scope)
  let nextLlmInput = [{ role: 'user', content: query }]

  for (let round = 1; round <= maxRounds; round++) {
    // 链路里只记本轮新增给模型的内容（之前的消息、工具定义每轮重复，存下来太大）：
    // 系统提示词在结果里单独给；history_messages = 追问时带上的之前对话条数
    const llmInput = {
      request: { model, max_tokens: aiConfig.maxTokens, tool_choice: 'auto' },
      history_messages: history.length,
      tools: tools.length,
      messages_appended: nextLlmInput,
    }

    const t0 = Date.now()
    const r = await chat(model, messages, tools)
    const message = r.message
    if (message == null) {
      throw new BizError('AI 响应缺少 message')
    }
    const usage = r.usage || {}
    llmCalls++
    totalIn += longOf(usage.prompt_tokens)
    totalOut += longOf(usage.completion_tokens)

    const text = message.content == null ? '' : String(message.content)
    const modelToolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []

    const llmOut = {}
    if (message.reasoning_content != null && String(message.reasoning_content).trim() !== '') {
      llmOut.thinking_excerpt = excerpt(String(message.reasoning_content))
    }
    if (text.trim() !== '') {
      llmOut.text = text
    }
    const parsedCalls = []
    for (const tc of modelToolCalls) {
      const fn = tc.function
      parsedCalls.push({
        id: sv(tc.id),
        tool: sv(fn.name),
        input: parseArgs(fn.arguments),
      })
    }
    if (parsedCalls.length > 0) {
      llmOut.tool_calls = parsedCalls
    }
    const llmMeta = {}
    llmMeta.model = model
    llmMeta.latency_ms = anthropic ? Date.now() - t0 : r.latency_ms
    llmMeta.input_tokens = usage.prompt_tokens
    llmMeta.output_tokens = usage.completion_tokens
    llmMeta.stop_reason = sv(r.finish_reason)
    steps.push(step(steps.length + 1, 'llm', '大模型决策 · 第 ' + round + ' 轮', llmInput, llmOut, llmMeta))

    messages.push(message)

    if (parsedCalls.length === 0) {
      answer = text
      break
    }

    // 执行工具，tool 结果回填为下一轮输入
    const appended = []
    for (const call of parsedCalls) {
      toolCalls++
      const t1 = Date.now()
      const toolName = sv(call.tool)
      const args = call.input
      const out = await execTool(toolName, args, roleCode, scope)
      steps.push(
        step(steps.length + 1, 'tool', '工具执行 · ' + toolName, { http: httpEquiv(toolName, args), args }, out, {
          latency_ms: Date.now() - t1,
        })
      )
      messages.push({ role: 'tool', tool_call_id: sv(call.id), content: toJson(out) })
      appended.push({
        role: 'user',
        tool_result_for: toolName,
        content: '见上一步「工具执行 · ' + toolName + '」的输出',
      })
    }
    nextLlmInput = appended
  }
  return assembleResult(query, answer, systemPrompt, steps, provider, llmCalls, toolCalls, totalIn, totalOut, begin)
}

function assembleResult(query, answer, systemPrompt, steps, vendor, llmCalls, toolCalls, totalIn, totalOut, begin) {
  if (answer == null) {
    answer = '（已达到最大执行轮数 ' + aiConfig.queryMaxRounds + '，未能收敛出最终回答；链路细节见下方步骤）'
  }
  const result = {}
  result.query = query
  result.answer = answer
  result.system_prompt = systemPrompt
  result.steps = steps
  const meta = {}
  meta.provider = vendor
  meta.model = llmModel()
  meta.llm_calls = llmCalls
  meta.tool_calls = toolCalls
  meta.total_input_tokens = totalIn
  meta.total_output_tokens = totalOut
  meta.total_latency_ms = Date.now() - begin
  result.meta = meta
  console.info(
    `查询体验完成 vendor=${vendor} llm_calls=${llmCalls} tool_calls=${toolCalls} in=${totalIn} out=${totalOut} latency=${meta.total_latency_ms}ms`
  )
  return result
}

/** OpenAI 格式工具定义：两个取数工具 + 函数层自动暴露的函数（fn_ 前缀） */
function openAiTools(scope = null) {
  return [...baseTools(), ...functionTools(scope), ...actionTools(scope)]
}

const ACTION_PREFIX = 'act_'

/** 动作暴露为工具：参数 schema 由动作声明生成；只有用户明确要求处置时才调用（见 prompt） */
function actionTools(scope = null) {
  return listActions(null, scope)
    .filter((a) => a.status === 'ACTIVE')
    .map((a) => {
      const properties = {
        targets: { type: 'array', items: { type: 'string' }, description: `要处置的 ${a.object_type} 的 ontology_id 列表` },
      }
      const required = ['targets']
      for (const p of a.params || []) {
        const prop = { type: 'string', description: p.label || p.name }
        // 可选值带上中文含义，否则模型只看到 10 / 20 / 30 这类代码只能靠猜
        if (Array.isArray(p.options) && p.options.length) {
          prop.enum = p.options.map((o) => String(o.value))
          prop.description = `${p.label || p.name}，传代码：${p.options.map((o) => `${o.value}=${o.label}`).join('，')}`
        }
        properties[p.name] = prop
        if (p.required && !a.params_from?.map?.[p.name]) required.push(p.name)
      }
      return {
        type: 'function',
        function: {
          name: ACTION_PREFIX + a.api_name,
          description:
            `【动作·会改数据】${a.display_name}（作用于 ${a.object_type}）` +
            (a.description ? '：' + a.description : '') +
            (a.params_from ? ` 不传的参数会按函数 ${a.params_from.function} 的建议自动补齐。` : '') +
            ' 只在用户明确要求执行处置时调用，先确认对象再调用。',
          parameters: { type: 'object', properties, required },
        },
      }
    })
}

function actionSummary(scope = null) {
  const defs = listActions(null, scope).filter((a) => a.status === 'ACTIVE')
  if (!defs.length) return ''
  const paramText = (a) =>
    (a.params || []).length
      ? `。参数：${a.params.map((p) => (p.options?.length ? `${p.label || p.name}（${p.name}，传代码：${p.options.map((o) => `${o.value}=${o.label}`).join('，')}）` : `${p.label || p.name}（${p.name}）`)).join('；')}`
      : ''
  return defs.map((a) => `- ${ACTION_PREFIX}${a.api_name}（${a.display_name}，作用于 ${a.object_type}）${a.description ? '：' + a.description : ''}${paramText(a)}`).join('\n') + '\n'
}

function baseTools() {
  return [
    {
      type: 'function',
      function: {
        name: 'simulate',
        description:
          '情景推演（不改正式数据）：回答「如果……会怎样」。在沙箱里按顺序执行一串假设的改动，再和正式数据对比函数结果。' +
          '步骤 kind=ACTION 执行一个已有动作（targets 为对象编号，params 为动作参数，码值写原始码）；kind=SET 假设某字段的值（含实时字段，如振动）。' +
          'functions 不传时自动挑选：不需入参的全局函数 + 以被改对象为输入的函数。用户只是问「如果」时用它，不要用 act_ 工具真的去改。',
        parameters: {
          type: 'object',
          properties: {
            steps: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: ['ACTION', 'SET'] },
                  action: { type: 'string', description: 'kind=ACTION：动作 api 名（不带 act_ 前缀）' },
                  targets: { type: 'array', items: { type: 'string' } },
                  params: { type: 'object', description: '动作参数（参数名见动作声明，码值写原始码）；说明类参数可省略' },
                  object_type: { type: 'string', description: 'kind=SET：对象类型' },
                  ontology_id: { type: 'string' },
                  prop: { type: 'string' },
                  value: { description: '假设值' },
                },
                required: ['kind'],
              },
            },
            functions: {
              type: 'array',
              description: '可选：要对比的函数 [{function, input}]',
              items: { type: 'object', properties: { function: { type: 'string' }, input: { type: 'object' } } },
            },
          },
          required: ['steps'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aggregate_objects',
        description:
          '对一批对象做分组统计（数量 / 合计 / 平均 / 最大 / 最小），回答「各……有多少」「按……分布」「各……的平均」这类问题。' +
          '不能用实时字段分组或统计；函数算出的字段可以。' +
          'filter 只能用本类型字段；日期 / 时间字段可以用 gte / lte 按时间范围筛（值写 YYYY-MM-DD，如近 30 天：{"prop":"<日期字段>","op":"gte","value":"<今天往前 30 天>"}）。' +
          '要按关联对象筛选，用 path 从对方类型穿越：{"type":"<对方类型>","filter":[…],"path":["<本类型>.<关系名>"]}，或者干脆用 group_by 沿关系分组一次看全（"关系名.对方字段"，可连走多跳，如 "equipment.unit.name"）。',
        parameters: {
          type: 'object',
          properties: {
            definition: {
              type: 'object',
              description: '对象集定义，如 {"type":"<对象类型>","filter":[{"prop":"<字段>","op":"eq","value":"<原始码>"}]}；可用 from/link 或 path 沿关系穿越',
            },
            group_by: {
              type: 'array',
              items: { type: 'string' },
              description:
                '分组字段，1 个或 2 个（两级分组一次算完，如 ["<关系名>.<对方字段>","<本类型字段>"]）。每个是本类型字段名，或沿出边关系走到对方的字段，最多三跳（如 "equipment.unit.name"）；不传 = 不分组',
            },
            metrics: {
              type: 'array',
              description: '指标列表，如 [{"func":"count"},{"func":"avg","prop":"<数值字段>"}]；不传 = 数量',
              items: { type: 'object', properties: { func: { type: 'string', enum: ['count', 'sum', 'avg', 'max', 'min'] }, prop: { type: 'string' } } },
            },
          },
          required: ['definition'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_object',
        description:
          '按业务叫法检索本体对象。任何简称、全名、行话都可以；返回 mode=' +
          'DIRECT(唯一命中)/CANDIDATES(多候选)/MISS(未命中) 和命中列表。',
        parameters: {
          type: 'object',
          properties: {
            q: {
              type: 'string',
              description: '对象的名称或叫法，只传名称本身，不要带人名或修饰词',
            },
          },
          required: ['q'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_object',
        description:
          '按对象类型和编号取对象详情：properties(治理后的字段值)、lineage(每个字段的' +
          '来源与时效)、aliases(业务叫法)、links(关联对象编号，可用于继续取数)。',
        parameters: {
          type: 'object',
          properties: {
            object_type: { type: 'string', description: '对象类型 api_name，如 Customer' },
            ontology_id: { type: 'string', description: '对象编号（ontology_id）' },
          },
          required: ['object_type', 'ontology_id'],
        },
      },
    },
  ]
}

/** OpenAI 工具入参是 JSON 字符串，解析失败时保底空 map（让模型下一轮看到错误重试） */
function parseArgs(args) {
  if (args != null && typeof args === 'object' && !Array.isArray(args)) {
    return args
  }
  try {
    const parsed = JSON.parse(sv(args))
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('not a JSON object')
    }
    return parsed
  } catch {
    console.warn('工具入参解析失败: ' + sv(args))
    return {}
  }
}

function longOf(o) {
  return typeof o === 'number' && Number.isFinite(o) ? Math.trunc(o) : 0
}

// ---------- 工具执行 ----------

async function execTool(name, args, roleCode, scope = null) {
  try {
    switch (name) {
      case 'search_object':
        return await search(sv(args.q), roleCode, scope)
      case 'get_object':
        return await agentView(sv(args.object_type), sv(args.ontology_id), roleCode)
      case 'aggregate_objects':
        return await aggregateObjects({ definition: args.definition, group_by: args.group_by, metrics: args.metrics }, roleCode)
      case 'simulate': {
        const steps = (Array.isArray(args.steps) ? args.steps : []).map((s, i) => normalizeStep(s, i))
        if (!steps.length) return { error: '没有给出任何假设步骤' }
        // 模型常把工具名（fn_ 前缀）当函数名传进来，两种写法都认
        const compare = Array.isArray(args.functions) && args.functions.length ? args.functions.map((f) => ({ function: sv(f.function).replace(/^fn_/, ''), input: f.input || {} })) : suggestCompare(steps, scope)
        const r = await simulate(steps, compare, 'AI 推演')
        // 给模型的精简版：每个函数只回结论和主结果，表格只留前 10 行
        const brief = (x) => (x.ok ? { summary: x.output.summary, result: x.output.result ?? null, rows: Array.isArray(x.output.rows) ? x.output.rows.slice(0, 10) : undefined } : { error: x.error })
        return {
          note: '以下是沙箱推演结果，正式数据没有改动',
          steps: r.steps.map((s) => ({ text: s.text, ok: s.ok, error: s.error ?? undefined })),
          comparisons: r.comparisons.map((c) => ({ function: c.label, changed: c.changed, official: brief(c.official), scenario: brief(c.scenario) })),
          changes: r.changes.map((c) => `${c.display} · ${c.prop_display}：${c.official ?? '—'} → ${c.scenario ?? '—'}`),
        }
      }
      default:
        if (isFunctionTool(name)) return await executeFunctionTool(name, args, roleCode)
        if (name.startsWith(ACTION_PREFIX)) {
          const { targets, ...params } = args || {}
          return await applyAction(name.slice(ACTION_PREFIX.length), Array.isArray(targets) ? targets.map(sv) : null, null, params, 'AI', roleCode)
        }
        return { error: '未知工具: ' + name }
    }
  } catch (e) {
    console.warn(`查询体验工具执行失败 tool=${name} args=${toJson(args)}: ${e?.message}`)
    return { error: e?.message == null ? (e?.constructor?.name || 'Error') : e.message }
  }
}

function httpEquiv(name, args) {
  if (name === 'search_object') {
    return 'GET /api/search?q=' + urlEncode(sv(args.q))
  }
  if (name === 'get_object') {
    return 'GET /api/ontology/objects/' + sv(args.object_type) + '/' + sv(args.ontology_id)
  }
  if (name === 'aggregate_objects') {
    return 'POST /api/object-sets/aggregate'
  }
  if (name === 'simulate') {
    return 'POST /api/simulations（临时情景，不保存）'
  }
  if (isFunctionTool(name)) {
    return 'POST /api/functions/' + name.slice(3) + '/execute'
  }
  if (name.startsWith(ACTION_PREFIX)) {
    return 'POST /api/actions/' + name.slice(ACTION_PREFIX.length) + '/apply'
  }
  return ''
}

/** 近似 java.net.URLEncoder（空格编码为 +） */
function urlEncode(s) {
  return encodeURIComponent(s).replace(/%20/g, '+')
}

// ---------- prompt 拼装 ----------

function buildSystemPrompt(scope = null) {
  if (promptTemplate == null) {
    throw new BizError('prompt 模板加载失败: prompts/query-agent-prompt.md')
  }
  return promptTemplate.split('{{today}}').join(today()).split('{{ontology}}').join(ontologySummary(scope))
}

/** 对应 LocalDate.now().toString()：本地日期 yyyy-MM-dd */
function today() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 把已启用的本体模型压成给模型看的简表：对象、字段、可跳转的关联 */
function ontologySummary(scope = null) {
  const types = db.all('objectTypeDef').filter((t) => t.status === 'ACTIVE' && inScope.typeId(scope, t.id))
  if (types.length === 0) {
    return '（当前没有已启用的业务对象——先在「场景」或「AI 建模」里装入模型和数据）'
  }
  const typeName = new Map()
  types.forEach((t) => typeName.set(t.id, t.apiName))
  let sb = ''
  for (const t of types) {
    sb += '- ' + t.apiName + '（' + t.displayName + '）'
    if (t.description != null && String(t.description).trim() !== '') {
      sb += '：' + t.description
    }
    sb += '\n  字段: '
    const props = db
      .find('propertyDef', (p) => p.objectTypeId === t.id)
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id)
    sb += props.map((p) => p.apiName + '(' + p.displayName + ')').join('、')
    const links = db.find('linkDef', (l) => l.fromObjectTypeId === t.id)
    if (links.length > 0) {
      sb +=
        '\n  关联: ' +
        links
          .map((l) => l.apiName + '(' + l.displayName + ') → ' + (typeName.has(l.toObjectTypeId) ? typeName.get(l.toObjectTypeId) : '?'))
          .join('、')
    }
    sb += '\n'
  }
  const fns = functionSummary(scope)
  if (fns) {
    sb +=
      '\n## 可调用的函数（已封装好的业务判断，优先用它们回答「该怎么办 / 先修哪台 / 够不够」这类问题，不要自己拼凑算法）\n' +
      fns
  }
  sb += '\n## 情景推演\n用户问「如果……会怎样 / 假设……」时，用 simulate 工具在沙箱里推演并对比，不要用 act_ 工具真的去改数据。\n'
  const acts = actionSummary(scope)
  if (acts) {
    sb +=
      '\n## 可执行的动作（会真的改数据：只在用户明确要求「去做」时调用，调用前先用函数或取数确认对象；只是询问时不要执行）\n' +
      acts
  }
  return sb
}

// ---------- 小工具 ----------

function step(seq, kind, title, input, output, meta) {
  const s = {}
  s.seq = seq
  s.kind = kind
  s.title = title
  s.input = input
  s.output = output
  s.meta = meta
  return s
}

function toJson(o) {
  try {
    return JSON.stringify(o)
  } catch {
    return String(o)
  }
}

function excerpt(s) {
  return s.length > 600 ? s.substring(0, 600) + '…（截断）' : s
}

/** 对应 Java String.valueOf(Object)：null → "null" */

// ---------- 路由（QueryPlaygroundController） ----------

route('GET', '/api/playground/status', ({ scope }) => status(scope))

route('POST', '/api/playground/query', ({ body, role, scope }) => {
  const query = body == null ? null : body.query
  if (query == null || String(query).trim() === '') {
    throw new BizError('请输入要体验的业务问题')
  }
  return run(String(query).trim(), role, scope)
})
