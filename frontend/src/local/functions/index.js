/**
 * 函数层实现入口：只导出编译器。
 *
 * 场景包的函数声明（scenario.json functions[]）用 source_file 指向包内源码文件，加载器把它内联成 source；
 * 导入时复制到 functionDef.source，之后页面可编辑，「恢复场景包版本」再从场景包定义里取原文。
 * 实现只能通过 ctx 取数（对象 / 关系 / 实时值 / 码表 / 对象集 / 其它函数），不直接碰 db。
 * 输出约定（页面与大模型都按这个读）：
 *   { summary, result, headline, tones, rows, columns, components, evidence, draft, recommendations, triggers, notes }
 *   summary 必填一句话结论；headline [{label,value,tone?,big?}] 给页面做头部；tones {文案: good|warn|bad|info} 给页面上色；
 *   draft {title, fields:[{label,value}], params:{…}} 是可直接喂给动作的参数草稿。
 */
export { compile, check } from './registry'
