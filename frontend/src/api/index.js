import http from './http'

// ---------- 场景包 ----------
export const listScenarios = () => http.get('/api/scenarios')
export const importScenario = (code) => http.post(`/api/scenarios/${code}/import`)
// 以下仅本地数据模式提供（后端冻结，无对应接口）
export const getScenario = (code) => http.get(`/api/scenarios/${code}`)
export const saveScenarioCollection = (code, sys, collection, records) =>
  http.put(`/api/scenarios/${code}/collections/${sys}/${collection}`, { records })
export const resetScenarioData = (code) => http.post(`/api/scenarios/${code}/reset-data`)
export const uninstallScenario = (code) => http.post(`/api/scenarios/${code}/uninstall`)
/** 恢复出厂模型（AI 建模替换过模型后） */
export const resetScenarioModel = (code) => http.post(`/api/scenarios/${code}/reset-model`)
/** 修改场景包基本信息（目前只有简介；传空恢复出厂简介） */
export const updateScenarioInfo = (code, data) => http.put(`/api/scenarios/${code}/info`, data)

// ---------- 源系统 ----------
export const listSourceSystems = () => http.get('/api/source-systems')
export const createSourceSystem = (data) => http.post('/api/source-systems', data)
export const updateSourceSystem = (id, data) => http.put(`/api/source-systems/${id}`, data)
export const probeSourceSystem = (id) => http.post(`/api/source-systems/${id}/probe`)
export const deleteSourceSystem = (id) => http.delete(`/api/source-systems/${id}`)
export const listCollections = (id) => http.get(`/api/source-systems/${id}/collections`)

// ---------- 建模 ----------
export const listObjectTypes = () => http.get('/api/object-types')
export const createObjectType = (data) => http.post('/api/object-types', data)
export const updateObjectType = (id, data) => http.put(`/api/object-types/${id}`, data)
export const deleteObjectType = (id) => http.delete(`/api/object-types/${id}`)
export const publishObjectType = (id) => http.post(`/api/object-types/${id}/publish`)

export const listProperties = (objectTypeId) => http.get(`/api/object-types/${objectTypeId}/properties`)
export const createProperty = (objectTypeId, data) => http.post(`/api/object-types/${objectTypeId}/properties`, data)
export const updateProperty = (propId, data) => http.put(`/api/properties/${propId}`, data)
export const deleteProperty = (propId) => http.delete(`/api/properties/${propId}`)
export const observedValues = (propId) => http.get(`/api/properties/${propId}/observed-values`)

export const listLinks = (objectTypeId) => http.get(`/api/object-types/${objectTypeId}/links`)
export const createLink = (data) => http.post('/api/links', data)
export const deleteLink = (id) => http.delete(`/api/links/${id}`)

export const testResolver = (data) => http.post('/api/resolver/test', data)
export const testDerive = (data) => http.post('/api/derive/test', data)

// ---------- 身份对齐 ----------
export const identityStats = () => http.get('/api/identity/stats')
export const identityCandidates = () => http.get('/api/identity/candidates')
export const decideCandidate = (id, data) => http.post(`/api/identity/candidates/${id}/decide`, data)
// 待确认卡片里按关键词找对象（仅本地数据模式）
export const searchCandidateObjects = (id, q) =>
  http.get(`/api/identity/candidates/${id}/search-objects`, { params: { q } })
export const identityLedger = (objectTypeId, manual = false) =>
  http.get('/api/identity/ledger', { params: manual ? { objectTypeId, manual: 1 } : { objectTypeId } })
export const addAlias = (data) => http.post('/api/identity/aliases', data)
export const deleteAlias = (id) => http.delete(`/api/identity/aliases/${id}`)
/** 调整人工确认的对应关系：改归到另一个对象 */
export const reassignAlias = (id, data) => http.put(`/api/identity/aliases/${id}`, data)
export const searchAliasObjects = (id, q) =>
  http.get(`/api/identity/aliases/${id}/search-objects`, { params: { q } })

// ---------- 对象浏览 ----------
export const listObjects = (typeApiName) => http.get(`/api/objects/${typeApiName}`)
export const getObject = (typeApiName, ontologyId) =>
  http.get(`/api/objects/${typeApiName}/${encodeURIComponent(ontologyId)}`)
export const refreshObjectProp = (typeApiName, ontologyId, propApiName) =>
  http.post(`/api/objects/${typeApiName}/${encodeURIComponent(ontologyId)}/refresh/${propApiName}`)
export const searchObjects = (q) => http.get('/api/search', { params: { q } })

// ---------- 对象集（Object Set）----------
export const resolveObjectSet = (definition, page = 1, size = 20) =>
  http.post('/api/object-sets/resolve', { definition, page, size })
// 聚合统计（T3，仅本地数据模式）
export const aggregateObjectSet = (definition, groupBy, metrics) =>
  http.post('/api/object-sets/aggregate', { definition, group_by: groupBy, metrics }, { timeout: 120000 })
export const aggregateOptions = (type) => http.get('/api/object-sets/aggregate-options', { params: { type } })

// ---------- AI 取数视图 ----------
export const agentView = (typeApiName, ontologyId) =>
  http.get(`/api/ontology/objects/${typeApiName}/${encodeURIComponent(ontologyId)}`)

// ---------- AI 建模 ----------
export const aiModelingStatus = () => http.get('/api/ai-modeling/status')
/** scenario：只列从该场景包建的草稿 */
export const listModelDrafts = (scenario) =>
  http.get('/api/ai-modeling/drafts', { params: scenario ? { scenario } : {} })
export const createModelDraft = (data) => http.post('/api/ai-modeling/drafts', data)
export const getModelDraft = (id) => http.get(`/api/ai-modeling/drafts/${id}`)
export const updateModelDraft = (id, data) => http.put(`/api/ai-modeling/drafts/${id}`, data)
export const deleteModelDraft = (id) => http.delete(`/api/ai-modeling/drafts/${id}`)
export const generateModelDraft = (id) => http.post(`/api/ai-modeling/drafts/${id}/generate`)
export const publishModelDraft = (id) => http.post(`/api/ai-modeling/drafts/${id}/publish`)

// ---------- 同步监控 ----------
export const listSyncTasks = () => http.get('/api/sync-tasks')
export const createSyncTask = (data) => http.post('/api/sync-tasks', data)
export const updateSyncTask = (id, data) => http.put(`/api/sync-tasks/${id}`, data)
export const runSyncTask = (id) => http.post(`/api/sync-tasks/${id}/run`)
// 清空增量水位：下一轮整表重拉（taskId 省略 = 所有任务）
export const resetSyncWatermark = (taskId) => http.post('/api/sync-tasks/reset-watermark', { taskId })
export const listSyncRuns = (taskId) => http.get('/api/sync-runs', { params: taskId ? { taskId } : {} })
export const listDqAlerts = (status) => http.get('/api/dq-alerts', { params: status ? { status } : {} })
export const replayDqAlert = (id) => http.post(`/api/dq-alerts/${id}/replay`)
export const listVirtualFetchLogs = () => http.get('/api/virtual-fetch-logs')

// ---------- AI 问答（playground） ----------
export const playgroundStatus = () => http.get('/api/playground/status')
export const playgroundQuery = (query) =>
  http.post('/api/playground/query', { query }, { timeout: 300000 })
// 会话：新建 / 列表 / 读取 / 删除 / 在会话里提问（提问立即返回，回答在后台跑，页面轮询会话取结果）
export const chatSessions = () => http.get('/api/chat/sessions')
export const createChatSession = () => http.post('/api/chat/sessions')
export const chatSession = (id) => http.get(`/api/chat/sessions/${id}`)
export const deleteChatSession = (id) => http.delete(`/api/chat/sessions/${id}`)
export const askInChat = (id, query) => http.post(`/api/chat/sessions/${id}/ask`, { query })

// ---------- 函数层（仅本地数据模式提供，后端冻结无对应接口） ----------
export const listFunctions = (objectType) => http.get('/api/functions', { params: objectType ? { objectType } : {} })
export const getFunction = (apiName) => http.get(`/api/functions/${apiName}`)
export const executeFunction = (apiName, input, performedBy = 'FDE') =>
  http.post(`/api/functions/${apiName}/execute`, { input, performed_by: performedBy }, { timeout: 120000 })
export const createFunction = (decl) => http.post('/api/functions', decl)
export const updateFunction = (apiName, decl) => http.put(`/api/functions/${apiName}`, decl)
export const deleteFunction = (apiName) => http.delete(`/api/functions/${apiName}`)
export const resetFunction = (apiName) => http.post(`/api/functions/${apiName}/reset`)
export const testFunction = (apiName, source, input) =>
  http.post(`/api/functions/${apiName}/test`, { source, input }, { timeout: 120000 })
export const checkFunctionSource = (apiName, source) => http.post(`/api/functions/${apiName}/check`, { source })
export const listFunctionRuns = (apiName, limit = 30) =>
  http.get('/api/function-runs', { params: { ...(apiName ? { apiName } : {}), limit } })

// ---------- 动作层 ----------
export const listActions = (objectType) => http.get('/api/action-types', { params: objectType ? { objectType } : {} })
export const applyAction = (apiName, body) => http.post(`/api/actions/${apiName}/apply`, body, { timeout: 120000 })
export const listObjectEdits = (typeApiName, ontologyId) =>
  http.get(`/api/objects/${typeApiName}/${encodeURIComponent(ontologyId)}/edits`)
// 仅本地数据模式：按动作查审计
export const listActionEdits = (action, limit = 50) =>
  http.get('/api/ontology-edits', { params: { ...(action ? { action } : {}), limit } })

// ---------- 自动化规则与待办（T4，仅本地数据模式提供） ----------
export const listAutomations = () => http.get('/api/automations')
export const setAutomationEnabled = (apiName, enabled) => http.put(`/api/automations/${apiName}/enabled`, { enabled })
/** 立即运行：传 apiName 只跑这一条（停用的也能试跑），不传跑全部启用的 */
export const runAutomations = (apiName) =>
  http.post('/api/automations/run', apiName ? { api_name: apiName } : {}, { timeout: 120000 })
export const listAutomationRuns = (rule, limit = 30) =>
  http.get('/api/automation-runs', { params: { ...(rule ? { rule } : {}), limit } })
/** status：OPEN（默认）/ DONE / DISMISSED / ALL */
export const listTodos = (status = 'OPEN') => http.get('/api/todos', { params: { status } })
export const todoSummary = () => http.get('/api/todos/summary')
/** 采纳建议：按确认后的参数执行建议动作，成功即完成 */
export const adoptTodo = (id, params) => http.post(`/api/todos/${id}/adopt`, { params, performed_by: 'FDE' }, { timeout: 120000 })
/** 不执行动作直接结束：DONE 已线下处理 / DISMISSED 忽略 */
export const closeTodo = (id, status, note) => http.post(`/api/todos/${id}/close`, { status, note, performed_by: 'FDE' })

// ---------- 场景函数 · 用一句话新建（AI 试点，仅本地数据模式） ----------
export const aiBuilderStatus = () => http.get('/api/ai-builder/status')
/** 一句话 → 草稿（已在沙箱里试过）；模型调用可能要几十秒 */
export const aiBuilderPlan = (request) => http.post('/api/ai-builder/plan', { request }, { timeout: 240000 })
/** 进阶里改过声明后重新试一遍 */
export const aiBuilderTrial = (items) => http.post('/api/ai-builder/trial', { items }, { timeout: 120000 })
export const aiBuilderApply = (items) => http.post('/api/ai-builder/apply', { items })
export const deleteAction = (apiName) => http.delete(`/api/action-types/${apiName}`)
export const deleteAutomation = (apiName) => http.delete(`/api/automations/${apiName}`)

// ---------- 情景模拟（T5，仅本地数据模式） ----------
export const listSimulations = () => http.get('/api/simulations')
export const createSimulation = (data) => http.post('/api/simulations', data)
export const getSimulation = (id) => http.get(`/api/simulations/${id}`)
/** 改名称 / 说明 / 步骤 / 对比清单（compare 传 null = 恢复自动挑选） */
export const updateSimulation = (id, data) => http.put(`/api/simulations/${id}`, data)
export const deleteSimulation = (id) => http.delete(`/api/simulations/${id}`)
export const runSimulation = (id) => http.post(`/api/simulations/${id}/run`, {}, { timeout: 120000 })
export const commitSimulation = (id) => http.post(`/api/simulations/${id}/commit`, { performed_by: 'FDE' }, { timeout: 120000 })
export const discardSimulation = (id) => http.post(`/api/simulations/${id}/discard`)
/** 一句话描述假设 → 步骤草稿（不保存） */
export const simulationAiSteps = (request) => http.post('/api/simulations/ai-steps', { request }, { timeout: 180000 })

// ---------- 数据管道（2026-11-24，与本体映射拆开；仅本地数据模式） ----------
export const listPipelines = () => http.get('/api/pipelines')
export const getPipeline = (objectTypeId) => http.get(`/api/pipelines/${objectTypeId}`)
/** 加一张输入表：{sourceSystemId, collection, keyField}；没有主表时它就是主表 */
export const addPipelineInput = (objectTypeId, data) => http.post(`/api/pipelines/${objectTypeId}/inputs`, data)
export const removePipelineInput = (objectTypeId, taskId) => http.delete(`/api/pipelines/${objectTypeId}/inputs/${taskId}`)
/** 从某张输入表取一列：{taskId, sourceField, displayName?} */
export const addPipelineColumn = (objectTypeId, data) => http.post(`/api/pipelines/${objectTypeId}/columns`, data)
/** 设一列是否必填：{required} */
export const updatePipelineColumn = (objectTypeId, propId, data) => http.put(`/api/pipelines/${objectTypeId}/columns/${propId}`, data)
export const runPipeline = (objectTypeId) => http.post(`/api/pipelines/${objectTypeId}/run`, {}, { timeout: 120000 })
