/**
 * 「设备智能运维」样例数据生成器。
 *
 *   node scripts/gen-equipment-ops-data.mjs
 *
 * 做的事：保留 seed/ 下手写的剧情记录（主键不变，页面上的剧情标记与文档引用都指向它们），
 * 在此基础上为每台设备补足约 10 倍的历史数据，写入 data/。随机数有固定种子，重复运行结果一致。
 * 五个系统各用各的字段命名、编码与时间格式，生成的记录沿用同一风格；并按低比例掺入脏数据
 * （带单位的工时、带货币符号的费率、码表外的枚举值、口语设备名）。
 *
 * 每张表都带一个「最后变更时间」列，供增量同步比对水位。各系统的列名与格式同样各不相同：
 *   EAM  AEDAT  yyyymmddHHMMSS（SAP 风格，日期时间连写）
 *   DCS  LastUpdate / TimeStamp  毫秒时间戳
 *   点检 updatedAt  yyyy/M/d H:mm
 *   作业票 update_time  yyyy-MM-dd HH:mm:ss
 *   备件 chg_date  yyyy-MM-dd
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../src/local/assets/scenarios/equipment-ops')
const SEED = join(ROOT, 'seed')
const OUT = join(ROOT, 'data')
mkdirSync(OUT, { recursive: true })

const seed = (name) => JSON.parse(readFileSync(join(SEED, name + '.json'), 'utf8'))
const write = (name, rows) => {
  writeFileSync(join(OUT, name + '.json'), JSON.stringify(rows, null, 2) + '\n')
  console.log(name.padEnd(22), rows.length)
}

/* ---------------- 确定性随机 ---------------- */
let state = 20260918
function rand() {
  state |= 0
  state = (state + 0x6d2b79f5) | 0
  let t = Math.imul(state ^ (state >>> 15), 1 | state)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const int = (a, b) => a + Math.floor(rand() * (b - a + 1))
const pick = (arr) => arr[Math.floor(rand() * arr.length)]
const chance = (p) => rand() < p
function weighted(pairs) {
  const total = pairs.reduce((n, [, w]) => n + w, 0)
  let r = rand() * total
  for (const [v, w] of pairs) {
    r -= w
    if (r <= 0) return v
  }
  return pairs[0][0]
}

/* ---------------- 日期工具 ---------------- */
const DAY = 86400000
const D = (y, m, d) => Date.UTC(y, m - 1, d)
const pad = (n) => String(n).padStart(2, '0')
const ymd = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` }
const isoDate = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` }
const slashDate = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}` }
const between = (a, b) => a + Math.floor(rand() * ((b - a) / DAY + 1)) * DAY

/* ---------------- 变更时间戳（各系统各自的列名与格式） ---------------- */
const NOW_TS = Date.UTC(2026, 8, 17, 22, 30, 0) // 2026-09-18 06:30 +08:00，与 DCS 快照同一时刻
/** 记录的最后变更时刻：业务时间当天的随机工作时间，保证不晚于 NOW_TS */
const chgAt = (t) => Math.min(NOW_TS - 60000, t + (8 + Math.floor(rand() * 10)) * 3600000 + Math.floor(rand() * 60) * 60000)
/** EAM：yyyymmddHHMMSS 连写 */
const eamStamp = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}` }
/** 点检 App：yyyy/M/d H:mm */
const inspStamp = (t) => { const d = new Date(t); return `${slashDate(t)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` }
/** 作业票：yyyy-MM-dd HH:mm:ss */
const ptwStamp = (t) => { const d = new Date(t); return `${isoDate(t)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}` }

const HIST_FROM = D(2024, 1, 5)
const HIST_TO = D(2026, 9, 5)

/* ---------------- 设备画像 ---------------- */
const equipments = seed('eam_equipments')
const funcLocs = seed('eam_func_locs')

/** kind 决定故障词库与测点；weight 决定历史数据量（关键设备、故障多的设备更多） */
const PROFILE = {
  '10004301': { kind: 'pump', weight: 1.5 },
  '10004302': { kind: 'pump', weight: 0.9 },
  '10004310': { kind: 'pump', weight: 1.2 },
  '10004322': { kind: 'vacuum', weight: 0.9 },
  '10004350': { kind: 'fan', weight: 0.8 },
  '10004361': { kind: 'fan', weight: 1.1 },
  '10005101': { kind: 'turbo', weight: 1.3 },
  '10005102': { kind: 'turbo', weight: 1.3 },
  '10005120': { kind: 'slurry', weight: 1.6 },
  '10005121': { kind: 'slurry', weight: 0.9 },
  '10005140': { kind: 'exchanger', weight: 0.6 },
  '10005199': { kind: 'pump', weight: 0.15, until: D(2024, 6, 30) },
}

const FAULTS = {
  pump: ['机械密封泄漏，更换机封', '驱动端轴承异响，更换轴承', '联轴器对中超差，重新找正', '出口压力波动，叶轮口环间隙超标修复', '泵体振动偏大，检查地脚螺栓及基础', '冷却水管线堵塞，疏通清洗', '轴承箱润滑油乳化，换油并检查油封', '电机轴承温度高，加注润滑脂'],
  slurry: ['油浆磨蚀，叶轮更换', '泵壳衬板磨穿，更换衬板', '机械密封冲洗液中断，机封烧损更换', '入口过滤器结焦堵塞，清理', '泵体振动上升，叶轮结焦清理并做动平衡', '轴套磨损，更换轴套', '出口单向阀内漏，研磨阀芯'],
  vacuum: ['真空度下降，工作液系统清洗', '气水分离器液位计失灵，更换', '填料密封泄漏，更换填料', '叶轮端面间隙偏大，调整垫片', '工作液补水阀内漏，更换阀门'],
  fan: ['轴承温度高，更换轴承', '叶轮积灰不平衡，清灰并校动平衡', '皮带磨损打滑，更换皮带', '入口调节挡板卡涩，检修执行机构', '轴承座振动大，紧固并找正', '电机绝缘下降，干燥处理'],
  turbo: ['润滑油站过滤器压差高，更换滤芯', '干气密封泄漏量上升，调整密封气', '轴振动探头信号漂移，更换探头', '润滑油冷却器换热效率下降，清洗', '防喘振阀动作迟缓，检修定位器', '止推轴承温度偏高，检查油路', '联锁仪表回路校验'],
  exchanger: ['管束测厚', '人孔垫片泄漏，更换垫片', '保温层破损修复', '安全阀校验', '汽包液位计冲洗'],
}
const PM_TEXT = {
  pump: ['季度预防性保养：换油、对中复查、紧固检查', '半年保养：机封冲洗系统检查、轴承加脂'],
  slurry: ['季度预防性保养：冲洗系统检查、测振测温', '备用泵盘车及季度保养'],
  vacuum: ['季度预防性保养：工作液更换、填料检查'],
  fan: ['半年保养：皮带张紧、轴承加脂、挡板润滑'],
  turbo: ['月度点检保养：油质化验、滤芯压差记录', '年度检修'],
  exchanger: ['年度检查：测厚与安全附件校验'],
}
const DEFECTS = {
  pump: ['机封处有轻微渗漏', '驱动端轴承有异响', '泵体振动较上周上升', '联轴器护罩螺栓松动', '冷却水回水不畅', '压力表指示摆动', '地脚螺栓有松动迹象', '轴承箱油位偏低'],
  slurry: ['泵体振动较上周上升约 30%', '机封冲洗液流量偏小', '入口管线保温破损', '出口法兰有轻微渗油', '泵壳外壁局部过热'],
  vacuum: ['工作液补水阀内漏', '真空度较设计值偏低', '填料处滴漏偏大', '分离器排液不畅'],
  fan: ['非驱动端轴承温度持续上升', '风机本体有周期性异响', '皮带有打滑痕迹', '入口挡板开度与指示不符', '地脚减振垫老化'],
  turbo: ['一级干气密封泄漏量接近报警值', '润滑油站油压有小幅波动', '轴振动探头信号偶发跳变', '油冷器出口油温偏高', '防喘振阀阀位反馈偏差'],
  exchanger: ['保温层局部破损', '人孔法兰有轻微汽漏', '汽包液位计显示模糊', '安全阀起跳压力待校验'],
}
const CHECK_ITEMS = {
  pump: ['振动', '轴承温度', '泄漏', '润滑油位', '异响', '盘车'],
  slurry: ['振动', '轴承温度', '泄漏', '冲洗液流量', '盘车'],
  vacuum: ['真空度', '泄漏', '工作液液位', '电机温度'],
  fan: ['振动', '轴承温度', '异响', '皮带状态'],
  turbo: ['润滑油压', '油箱液位', '轴振动', '干气密封泄漏量', '异响'],
  exchanger: ['保温', '泄漏', '液位计', '压力表'],
}
const MEASURE = { 振动: () => `${(1.5 + rand() * 4).toFixed(1)}mm/s`, 轴承温度: () => `${int(45, 78)}℃`, 电机温度: () => `${int(50, 80)}℃`, 润滑油位: () => pick(['1/2', '2/3', '1/2']), 真空度: () => `${(4.5 + rand() * 2).toFixed(1)}kPa`, 润滑油压: () => `${(0.18 + rand() * 0.06).toFixed(2)}MPa`, 干气密封泄漏量: () => `${(1.2 + rand() * 0.5).toFixed(2)}Nm3/h`, 轴振动: () => `${int(28, 45)}μm` }

/** 点检 App 里巡检工对各设备的手写叫法（与样例数据页的叫法对照保持一致） */
const HANDWRITTEN = {
  '10004301': ['常底泵A', 'P-301A', '301A泵'],
  '10004302': ['P301B', '常压塔底泵B', '常底泵B'],
  '10004310': ['原油泵', '原油泵A', 'P-101A'],
  '10004322': ['减顶真空泵', 'P-402'],
  '10004350': ['K201风机', '常压炉鼓风机'],
  '10004361': ['减压炉引风机', 'K-202'],
  '10005101': ['主风机', 'K-501'],
  '10005102': ['富气机', '气压机', 'K-601'],
  '10005120': ['油浆泵a', '油浆泵A', 'P-701A'],
  '10005121': ['油浆泵B', 'P-701B'],
  '10005140': ['外取热器', 'E-503'],
}
const ROUTES = { 'RF01-CDU-01': '常减压外操一线', 'RF01-CDU-02': '常减压外操二线', 'RF01-FCC-01': '催化外操线', 'RF01-FCC-02': '催化外操线' }
const INSPECTORS = { 'RF01-CDU-01': ['张磊', '高鹏'], 'RF01-CDU-02': ['刘洋', '高鹏'], 'RF01-FCC-01': ['马晓东', '周明'], 'RF01-FCC-02': ['马晓东', '宋佳'] }
const MECHANICS = ['王建国', '李卫东', '赵海峰', '孙立新', '陈志强', '周明', '吴刚']
const REPORTERS = ['张磊', '刘洋', '马晓东', '周明', '高鹏', '宋佳']

function alloc(total, exclude = []) {
  const list = equipments.filter((e) => !exclude.includes(e.EQUNR))
  const sum = list.reduce((n, e) => n + PROFILE[e.EQUNR].weight, 0)
  return list.map((e) => [e, Math.max(0, Math.round((total * PROFILE[e.EQUNR].weight) / sum))])
}
const dateFor = (e) => between(Math.max(HIST_FROM, 0), PROFILE[e.EQUNR].until || HIST_TO)

/* =================== EAM =================== */
// 结构类主数据：变更时间取一个较早的固定基准（它们很少改）
write('eam_func_locs', funcLocs.map((r) => ({ ...r, AEDAT: eamStamp(D(2024, 1, 3) + 9 * 3600000) })))
write('eam_models', seed('eam_models').map((r) => ({ ...r, AEDAT: eamStamp(D(2024, 1, 3) + 9 * 3600000) })))
write(
  'eam_equipments',
  equipments.map((e) => {
    // 台账的变更时间：投用日期之后的一个随机时点（个别设备近期改过状态）
    const base = /^\d{8}$/.test(e.INBDT)
      ? D(+e.INBDT.slice(0, 4), +e.INBDT.slice(4, 6), +e.INBDT.slice(6, 8))
      : D(2019, 1, 1)
    const t = e.STAT === '30' || e.STAT === '20' ? between(D(2026, 9, 1), D(2026, 9, 17)) : between(Math.max(base, HIST_FROM), D(2026, 6, 30))
    return { ...e, AEDAT: eamStamp(chgAt(t)) }
  })
)

// 工单：保留手写 20 条，再补到约 200 条
{
  const kept = seed('eam_work_orders')
  const gen = []
  for (const [e, n] of alloc(180)) {
    const kind = PROFILE[e.EQUNR].kind
    for (let i = 0; i < n; i++) {
      const type = weighted([['PM01', 40], ['PM02', 52], ['PM03', 8]])
      const start = dateFor(e)
      const dur = type === 'PM01' ? int(0, 1) : type === 'PM03' ? int(0, 2) : int(0, 4)
      let hours = type === 'PM01' ? pick([2, 3, 4, 4, 6]) : Math.round((3 + rand() * 28) * 2) / 2
      if (kind === 'turbo' && chance(0.08)) hours = int(80, 130)
      const rateNum = pick([140, 150, 150, 160, 160, 170, 180, 200])
      // 脏数据：约 4% 工时带单位，约 3% 费率带货币符号或单位
      let ISMNW = String(hours)
      if (chance(0.04)) ISMNW = pick([`${hours}h`, `${hours}小时`, `${hours} h`])
      let RATE = String(rateNum)
      if (chance(0.03)) RATE = pick([`¥${rateNum}`, `￥${rateNum}`, `${rateNum}元`])
      gen.push({
        _t: start,
        EQUNR: e.EQUNR,
        AUART: type,
        KTEXT: type === 'PM01' ? pick(PM_TEXT[kind]) : (type === 'PM03' ? '紧急抢修：' : '') + pick(FAULTS[kind]),
        ISTAT: 'TECO',
        GSTRP: ymd(start),
        GLTRP: ymd(start + dur * DAY),
        ISMNW,
        RATE,
        VERANTW: pick(MECHANICS),
        AEDAT: eamStamp(chgAt(start + dur * DAY)),
      })
    }
  }
  gen.sort((a, b) => a._t - b._t)
  let no = 400070001
  const rows = gen.map(({ _t, ...r }) => {
    no += int(3, 40)
    return { AUFNR: String(no), ...r }
  })
  const keptStamped = kept.map((w) => ({
    ...w,
    AEDAT: eamStamp(chgAt(D(+w.GSTRP.slice(0, 4), +w.GSTRP.slice(4, 6), +w.GSTRP.slice(6, 8)))),
  }))
  write('eam_work_orders', [...rows, ...keptStamped].sort((a, b) => (a.GSTRP < b.GSTRP ? -1 : a.GSTRP > b.GSTRP ? 1 : 0)))
}

// 缺陷：保留手写 9 条，再补到约 90 条
{
  const kept = seed('eam_notifications')
  const gen = []
  for (const [e, n] of alloc(81)) {
    const kind = PROFILE[e.EQUNR].kind
    for (let i = 0; i < n; i++) {
      const t = dateFor(e)
      gen.push({
        _t: t,
        EQUNR: e.EQUNR,
        // 码表外的等级：再埋 2 条 X，补一次码表即可全部核销
        PRIOK: weighted([['1', 10], ['2', 35], ['3', 55]]),
        QMTXT: pick(DEFECTS[kind]),
        QMNAM: pick(REPORTERS),
        ERDAT: ymd(t),
        QMST: 'NOCO',
        AEDAT: eamStamp(chgAt(t)),
      })
    }
  }
  gen.sort((a, b) => a._t - b._t)
  gen[Math.floor(gen.length * 0.35)].PRIOK = 'X'
  gen[Math.floor(gen.length * 0.8)].PRIOK = 'X'
  let no = 200030001
  const rows = gen.map(({ _t, ...r }) => {
    no += int(5, 60)
    return { QMNUM: String(no), ...r }
  })
  const keptN = kept.map((n) => ({
    ...n,
    AEDAT: eamStamp(chgAt(D(+n.ERDAT.slice(0, 4), +n.ERDAT.slice(4, 6), +n.ERDAT.slice(6, 8)))),
  }))
  write('eam_notifications', [...rows, ...keptN].sort((a, b) => (a.ERDAT < b.ERDAT ? -1 : a.ERDAT > b.ERDAT ? 1 : 0)))
}

/* =================== DCS =================== */
{
  const keptTags = seed('dcs_tags')
  const keptVals = Object.fromEntries(seed('dcs_tag_values').map((v) => [v.TagName, v]))
  // 每类设备的补充测点：[后缀, 描述, 类型, 单位, 高报, 低报, 取值函数]
  const EXTRA = {
    pump: [['VI02', '非驱动端振动', 'VIB', 'mm/s', 7.1, null, () => 1.5 + rand() * 2.5], ['TI02', '非驱动端轴承温度', 'TEMP', '℃', 85, null, () => 48 + rand() * 20], ['TI05', '电机定子温度', 'TEMP', '℃', 130, null, () => 70 + rand() * 25], ['PI01', '入口压力', 'PRES', 'MPa', null, 0.05, () => 0.12 + rand() * 0.1]],
    fan: [['VI02', '非驱动端振动', 'VIB', 'mm/s', 6.3, null, () => 1.2 + rand() * 2], ['TI02', '驱动端轴承温度', 'TEMP', '℃', 85, null, () => 45 + rand() * 20], ['TI05', '电机定子温度', 'TEMP', '℃', 130, null, () => 65 + rand() * 25], ['PI01', '出口风压', 'PRES', 'kPa', 9, 3, () => 5 + rand() * 2], ['ZI01', '入口挡板开度', 'POS', '%', null, null, () => 40 + rand() * 40]],
    turbo: [['VI02', '后轴振动', 'VIB', 'μm', 64, null, () => 25 + rand() * 18], ['VI03', '前轴振动 Y 向', 'VIB', 'μm', 64, null, () => 25 + rand() * 18], ['VI04', '后轴振动 Y 向', 'VIB', 'μm', 64, null, () => 25 + rand() * 18], ['ZI01', '轴位移', 'POS', 'mm', 0.5, -0.5, () => -0.15 + rand() * 0.3], ['TI01', '前径向轴承温度', 'TEMP', '℃', 95, null, () => 62 + rand() * 18], ['TI02', '后径向轴承温度', 'TEMP', '℃', 95, null, () => 62 + rand() * 18], ['TI04', '止推轴承副推力面温度', 'TEMP', '℃', 95, null, () => 60 + rand() * 18], ['TI10', '润滑油供油温度', 'TEMP', '℃', 50, 35, () => 40 + rand() * 6], ['TI11', '润滑油回油温度', 'TEMP', '℃', 70, null, () => 52 + rand() * 10], ['PI06', '润滑油过滤器压差', 'PRES', 'kPa', 150, null, () => 40 + rand() * 60], ['PI01', '入口压力', 'PRES', 'MPa', null, null, () => 0.1 + rand() * 0.05], ['PI02', '出口压力', 'PRES', 'MPa', null, null, () => 0.3 + rand() * 0.9], ['TI20', '入口温度', 'TEMP', '℃', null, null, () => 25 + rand() * 15], ['TI21', '出口温度', 'TEMP', '℃', 210, null, () => 120 + rand() * 60], ['SI01', '转速', 'SPD', 'rpm', 6200, null, () => 5600 + rand() * 300], ['II01', '电机电流', 'CUR', 'A', 620, 120, () => 430 + rand() * 90], ['FI01', '入口流量', 'FLOW', 'Nm3/h', null, null, () => 150000 + rand() * 30000]],
    exchanger: [['TI02', '入口催化剂温度', 'TEMP', '℃', 720, null, () => 660 + rand() * 30], ['LI01', '汽包液位', 'LVL', '%', 75, 35, () => 48 + rand() * 12], ['FI01', '产汽量', 'FLOW', 't/h', null, null, () => 28 + rand() * 8], ['PI02', '给水压力', 'PRES', 'MPa', null, 4.5, () => 5.2 + rand() * 0.4]],
  }
  EXTRA.slurry = EXTRA.pump
  EXTRA.vacuum = EXTRA.pump.slice(0, 4)

  const stampTag = (t) => ({ ...t, LastUpdate: chgAt(between(D(2024, 1, 5), D(2026, 8, 20))) })
  const tags = keptTags.map(stampTag)
  const byEquip = {}
  for (const t of keptTags) (byEquip[t.EquipDesc] ||= []).push(t)
  const descToEq = { 常底泵A: '10004301', 常底泵B: '10004302', 原油泵A: '10004310', 减顶真空泵: '10004322', 常炉鼓风机: '10004350', 减压炉引风机: '10004361', 主风机: '10005101', 气压机: '10005102', 油浆泵A: '10005120', 油浆泵B: '10005121', 外取热器: '10005140' }
  for (const [desc, list] of Object.entries(byEquip)) {
    const base = list[0]
    const prefix = base.TagName.slice(0, base.TagName.indexOf('_'))
    const kind = PROFILE[descToEq[desc]].kind
    const have = new Set(list.map((t) => t.TagName))
    for (const [suffix, text, type, unit, hi, lo] of EXTRA[kind]) {
      const name = `${prefix}_${suffix}`
      if (have.has(name)) continue
      tags.push(stampTag({ TagName: name, Descriptor: `${desc} ${text}`, EquipTag: base.EquipTag, EquipDesc: desc, ParamType: type, EngUnits: unit, HiLimit: hi, LoLimit: lo, AreaCode: base.AreaCode }))
    }
  }
  write('dcs_tags', tags)

  const baseTs = Date.UTC(2026, 8, 17, 22, 30, 0) // 2026-09-18 06:30 +08:00
  const stopped = new Set(['常底泵B', '油浆泵B']) // 备用停机
  const offline = new Set(['减压炉引风机']) // 检修中，信号已断
  const values = tags.map((t) => {
    // 最新值快照带上设备位号与测点类型：DCS 的实时视图通常就是位号表的联查结果
    const head = { TagName: t.TagName, EquipTag: t.EquipTag, ParamType: t.ParamType }
    const kept = keptVals[t.TagName]
    if (kept) return { ...head, PV: kept.PV, Quality: kept.Quality, TimeStamp: kept.TimeStamp, Avg1h: kept.Avg1h }
    if (offline.has(t.EquipDesc)) return { ...head, PV: 0, Quality: 0, TimeStamp: baseTs - 7200000, Avg1h: null }
    const kind = PROFILE[descToEq[t.EquipDesc]].kind
    const spec = EXTRA[kind].find(([suffix]) => t.TagName.endsWith('_' + suffix))
    let pv = spec[6]()
    if (stopped.has(t.EquipDesc)) pv = t.ParamType === 'TEMP' ? 28 + rand() * 6 : 0
    const digits = Math.abs(pv) >= 1000 ? 0 : Math.abs(pv) >= 100 ? 1 : 2
    const round = (x) => Number(x.toFixed(digits))
    return { ...head, PV: round(pv), Quality: 192, TimeStamp: baseTs - int(1, 9) * 1000, Avg1h: round(pv * (0.97 + rand() * 0.05)) }
  })
  write('dcs_tag_values', values)
}

/* =================== 点检 App =================== */
{
  const kept = seed('insp_records')
  const gen = []
  const from = D(2026, 8, 1)
  const to = D(2026, 9, 14)
  for (const [e, n] of alloc(135, ['10005199'])) {
    const kind = PROFILE[e.EQUNR].kind
    for (let i = 0; i < n; i++) {
      const t = between(from, to)
      const item = pick(CHECK_ITEMS[kind])
      const abnormal = chance(0.12)
      gen.push({
        _t: t + int(8, 16) * 3600000,
        _h: int(8, 16),
        _m: pick([0, 5, 10, 12, 20, 25, 30, 35, 40, 45, 50, 55]),
        routeName: ROUTES[e.TPLNR],
        deviceName: pick(HANDWRITTEN[e.EQUNR]),
        checkItem: item,
        checkResult: abnormal ? '异常' : '正常',
        measuredValue: MEASURE[item] ? MEASURE[item]() : '',
        remark: abnormal ? pick(['较上次偏大，持续观察', '已报缺陷', '已通知班长', '建议安排检查']) : '',
        inspectorName: pick(INSPECTORS[e.TPLNR]),
      })
    }
  }
  gen.sort((a, b) => a._t - b._t)
  // 码表外的结果：再埋 2 条
  gen[Math.floor(gen.length * 0.3)].checkResult = '待复查'
  gen[Math.floor(gen.length * 0.7)].checkResult = '待复查'
  const seq = {}
  const rows = gen.map(({ _t, _h, _m, ...r }) => {
    const day = ymd(_t)
    seq[day] = (seq[day] || 0) + 1
    // _t 已含随机小时，日历日取自它；点检时刻用 _h/_m 重新拼，避免重复叠加
    const ct = Date.UTC(new Date(_t).getUTCFullYear(), new Date(_t).getUTCMonth(), new Date(_t).getUTCDate(), _h, _m)
    return { recordId: `XJ${day}-${String(seq[day]).padStart(3, '0')}`, ...r, checkTime: `${slashDate(_t)} ${pad(_h)}:${pad(_m)}`, updatedAt: inspStamp(Math.min(NOW_TS - 60000, ct + 5 * 60000)) }
  })
  // seed 里的点检记录按它自己的 checkTime 打变更时间
  const keptI = kept.map((r) => {
    const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2})$/.exec(r.checkTime)
    const t = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : NOW_TS - DAY
    return { ...r, updatedAt: inspStamp(Math.min(NOW_TS - 60000, t + 5 * 60000)) }
  })
  write('insp_records', [...rows, ...keptI])
}

/* =================== 作业票 =================== */
{
  const kept = seed('ptw_tickets')
  const TYPES = [['检修作业', 'JX'], ['动火作业', 'DH'], ['高处作业', 'GC'], ['受限空间', 'SX'], ['临时用电', 'YD'], ['吊装作业', 'DZ']]
  const CONTENT = { 检修作业: ['解体检修', '更换轴承', '更换机械密封', '联轴器找正', '年度检修'], 动火作业: ['轴承座补焊', '管线支架加固焊接', '法兰切割更换', '平台护栏焊接'], 高处作业: ['搭设脚手架', '平台照明更换', '高处阀门检修'], 受限空间: ['人孔内部检查', '罐内清理', '塔内件检查'], 临时用电: ['检修电源接引', '焊机临时接电'], 吊装作业: ['电机吊装', '转子吊出', '管束抽芯吊装'] }
  const gen = []
  for (const [e, n] of alloc(48, ['10005199'])) {
    for (let i = 0; i < n; i++) {
      const [type, prefix] = weighted(TYPES.map((t, k) => [t, [40, 22, 14, 8, 10, 6][k]]))
      const t = dateFor(e)
      gen.push({ _t: t, _p: prefix, work_type: type, device_code: e.TECH_ID, area_code: e.TPLNR, work_content: `${e.EQKTX} ${pick(CONTENT[type])}`, ticket_status: '已关闭', applicant: pick(MECHANICS), guardian: pick(REPORTERS), _d: int(0, 2) })
    }
  }
  // 只到单元、不到设备的票
  for (let i = 0; i < 6; i++) {
    const loc = pick(funcLocs.filter((f) => f.FLTYP === 'S'))
    const [type, prefix] = pick(TYPES.slice(1, 4))
    gen.push({ _t: between(HIST_FROM, HIST_TO), _p: prefix, work_type: type, device_code: null, area_code: loc.TPLNR, work_content: `${loc.PLTXT} ${pick(['管廊支架加固', '平台格栅更换', '地沟盖板修复', '照明线路整改'])}`, ticket_status: '已关闭', applicant: pick(MECHANICS), guardian: pick(REPORTERS), _d: int(0, 1) })
  }
  gen.sort((a, b) => a._t - b._t)
  const seq = {}
  const rows = gen.map(({ _t, _p, _d, ...r }) => {
    const d = new Date(_t)
    const key = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`
    seq[key] = (seq[key] || 0) + 1
    return { ticket_no: `${_p}-${key}-${String(seq[key] + int(0, 8)).padStart(3, '0')}`, work_type: r.work_type, device_code: r.device_code, area_code: r.area_code, work_content: r.work_content, ticket_status: r.ticket_status, plan_begin: `${isoDate(_t)} 08:00`, plan_finish: `${isoDate(_t + _d * DAY)} 17:00`, applicant: r.applicant, guardian: r.guardian, update_time: ptwStamp(chgAt(_t + _d * DAY)) }
  })
  const seen = new Set(kept.map((k) => k.ticket_no))
  // seed 的票：按计划开始日打变更时间；进行中/审批中的票更近
  const keptP = kept.map((t) => {
    const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(t.plan_begin)
    const base = d ? Date.UTC(+d[1], +d[2] - 1, +d[3]) : NOW_TS - DAY
    return { ...t, update_time: ptwStamp(chgAt(base)) }
  })
  write('ptw_tickets', [...rows.filter((r) => !seen.has(r.ticket_no) && seen.add(r.ticket_no)), ...keptP])
}

/* =================== 备件 MRO =================== */
{
  const kept = seed('mro_spare_stock')
  const PARTS = { pump: [['BRG', '轴承组件'], ['SEAL', '机械密封'], ['CPL', '联轴器膜片'], ['RING', '叶轮口环'], ['SLV', '轴套']], slurry: [['IMP', '叶轮'], ['LINER', '泵壳衬板'], ['SEAL', '机械密封'], ['SLV', '轴套']], vacuum: [['PACK', '填料'], ['IMP', '叶轮'], ['BRG', '轴承组件']], fan: [['BRG', '轴承组件'], ['BELT', '三角带'], ['DAMP', '挡板执行机构']], turbo: [['DGS', '干气密封组件'], ['FLT', '润滑油滤芯'], ['PROBE', '轴振动探头'], ['TBRG', '止推轴承瓦块']], exchanger: [['GSK', '人孔垫片'], ['SV', '安全阀'], ['LG', '液位计玻璃板']] }
  const rows = kept.map((k) => {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(k.last_in_date)
    const base = d ? Date.UTC(+d[1], +d[2] - 1, +d[3]) : NOW_TS - 30 * DAY
    return { ...k, chg_date: isoDate(Math.min(NOW_TS, base + int(0, 20) * DAY)) }
  })
  const have = new Set(kept.map((k) => `${k.fit_model}|${k.mat_desc.slice(0, 2)}`))
  const models = [...new Map(equipments.map((e) => [e.TYPBZ, e])).values()]
  for (const e of models) {
    if (e.EQUNR === '10005199') continue
    for (const [code, name] of PARTS[PROFILE[e.EQUNR].kind]) {
      const mat = `M-${code}-${e.TYPBZ.replace(/[^A-Z0-9]/gi, '').slice(0, 7).toUpperCase()}`
      if (rows.some((r) => r.mat_code === mat) || have.has(`${e.TYPBZ}|${name.slice(0, 2)}`)) continue
      const safety = pick([1, 1, 2, 2, 4])
      const lastIn = between(D(2025, 3, 1), D(2026, 8, 30))
      rows.push({ mat_code: mat, mat_desc: `${name} ${e.TYPBZ}`, fit_model: e.TYPBZ, avail_qty: Math.max(0, safety + int(-1, 3)), safety_qty: safety, uom: pick(['套', '件', '只']), wh_code: pick(['WH-A01', 'WH-A02', 'WH-B03', 'WH-C01']), last_in_date: isoDate(lastIn), chg_date: isoDate(Math.min(NOW_TS, lastIn + int(0, 20) * DAY)) })
    }
  }
  write('mro_spare_stock', rows)
}
