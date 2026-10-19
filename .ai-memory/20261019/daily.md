## [11:40] - 功能测试: dev-expert 功能测试轮（纯前端本地数据层形态）

- **文件**: frontend/scripts/selftest/fullflow.test.mjs（新增，全流程 8 段 100+ 断言）、frontend/src/local/modules/modeling.js（发布校验补「至少一个字段」）、/tmp 临时脚本（持久化刷新 / 损坏快照 / 模板绑定静态检查 / 源数据页元数据）
- **决策**: 无浏览器驱动工具，页面层用 Vue 编译器做模板绑定静态检查 + vite build + api 引用一致性替代点击测试
- **验证**: run-all 六套全绿；fullflow 全流程通过；持久化刷新后对象 / 审计 / 函数源码回填正常，损坏快照回退出厂；模板无未声明引用；api 引用全部存在；vite build 通过
- **发现的 bug**: 1 个——空对象类型可被启用（已修）。其余失败均为测试预期错误（接口返回形状 / 候选字段名 / 测试自身遗留属性），非产品缺陷

## [12:30] - 重构: 功能与数据完整拆分

- **文件**: assets/scenarios/equipment-ops/{functions/*.fn.js, presentation.json, scenario.json}、local/functions/{registry,index}.js、local/modules/{functionLayer,scenario,playground}.js、components/{FunctionResult,FunctionInputForm}.vue、views/{FunctionView,ActionView,ScenarioDataView,ObjectBrowserView,ObjectDetailView}.vue、views/sampleData/index.js、规范 §2/§3.7/§3.8、接口清单
- **决策**: 函数源码随场景包（source_file）、展示元数据随场景包（presentation_file）、页面只认函数输出声明的 headline/tones/draft；MARK_KINDS 作为通用词汇表留引擎
- **验证**: vite build 通过；六套自测 + 全流程通过；模板绑定静态检查通过；引擎与页面目录场景词残留扫描为零
