import http from './http'

// ---------- 演示数据 / 场景包 ----------
export const loadExample = () => http.post('/api/demo/load-example')
export const resetDemo = () => http.post('/api/demo/reset')
export const listScenarios = () => http.get('/api/scenarios')
export const importScenario = (code) => http.post(`/api/scenarios/${code}/import`)
export const importScenarioJson = (def) => http.post('/api/scenarios/import-json', def)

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
export const identityLedger = (objectTypeId) => http.get('/api/identity/ledger', { params: { objectTypeId } })
export const addAlias = (data) => http.post('/api/identity/aliases', data)
export const deleteAlias = (id) => http.delete(`/api/identity/aliases/${id}`)

// ---------- 对象浏览 ----------
export const listObjects = (typeApiName) => http.get(`/api/objects/${typeApiName}`)
export const getObject = (typeApiName, ontologyId) =>
  http.get(`/api/objects/${typeApiName}/${encodeURIComponent(ontologyId)}`)
export const refreshObjectProp = (typeApiName, ontologyId, propApiName) =>
  http.post(`/api/objects/${typeApiName}/${encodeURIComponent(ontologyId)}/refresh/${propApiName}`)
export const searchObjects = (q) => http.get('/api/search', { params: { q } })
export const agentView = (typeApiName, ontologyId) =>
  http.get(`/api/ontology/objects/${typeApiName}/${encodeURIComponent(ontologyId)}`)

// ---------- AI 建模 ----------
export const aiModelingStatus = () => http.get('/api/ai-modeling/status')
export const listModelDrafts = () => http.get('/api/ai-modeling/drafts')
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
export const listSyncRuns = (taskId) => http.get('/api/sync-runs', { params: taskId ? { taskId } : {} })
export const listDqAlerts = (status) => http.get('/api/dq-alerts', { params: status ? { status } : {} })
export const replayDqAlert = (id) => http.post(`/api/dq-alerts/${id}/replay`)
export const listVirtualFetchLogs = () => http.get('/api/virtual-fetch-logs')
