/**
 * Seasonal windows and recurring calendar events for US and A-share tapes.
 *
 * These are *priors*, not promises: they tilt the world score a little and are
 * always shown with their window and rationale so the operator can veto them.
 * A later version can replace each prior with the user's own realized samples.
 */

const WINDOWS = [
  // US: well-known but modest effects. Scores are intentionally small.
  { market: 'us', from: [12, 20], to: [1, 3], score: 0.45, name: '圣诞老人行情', note: '年末流动性偏松、税损收割结束，历史上最后一周到年初偏强。' },
  { market: 'us', from: [1, 2], to: [1, 31], score: 0.2, name: '一月效应', note: '小盘与上年落后资产年初再平衡，1 月上半月偏强。' },
  { market: 'us', from: [5, 1], to: [10, 31], score: -0.28, name: 'Sell in May', note: '5–10 月历史收益弱于 11–4 月，并非每年下跌。' },
  { market: 'us', from: [9, 1], to: [9, 30], score: -0.42, name: '九月魔咒', note: '9 月是标普历史胜率最低的月份之一，波动率常抬升。' },
  { market: 'us', from: [10, 1], to: [12, 20], score: 0.28, name: 'Q4 强季', note: '10–12 月历史胜率较高，但大选年 10 月波动更大。' },
  // A-share: policy/seasonality driven.
  { market: 'cn', from: [1, 20], to: [2, 10], score: -0.18, name: '春节缩量', note: '长假前成交萎缩、兑现意愿上升，指数多震荡。' },
  { market: 'cn', from: [2, 10], to: [3, 15], score: 0.35, name: '春季躁动', note: '信贷开门红 + 两会预期，2 月至 3 月上旬风险偏好常回升。' },
  { market: 'cn', from: [4, 15], to: [5, 31], score: -0.22, name: '五穷', note: '年报/一季报落地后业绩空窗，4 月下旬至 5 月偏弱。' },
  { market: 'cn', from: [6, 1], to: [6, 30], score: -0.3, name: '六绝', note: '半年末资金面紧张、机构考核，6 月历史偏弱。' },
  { market: 'cn', from: [7, 1], to: [7, 31], score: 0.25, name: '七翻身', note: '年中政策预期与流动性边际改善，7 月常出现修复。' },
  { market: 'cn', from: [9, 1], to: [10, 15], score: 0.2, name: '金九银十', note: '地产/消费旺季与政策窗口，9 月胜率相对高。' },
  { market: 'cn', from: [12, 20], to: [12, 31], score: -0.2, name: '年末结账', note: '机构兑现、排名战，成交与风险偏好下降。' },
]

/** Recurring events, month/day are approximate for display only. */
const EVENTS = [
  { date: [1, 1], name: '新年流动性', note: '全球市场重新开仓，关注美元与美债。' },
  { date: [1, 15], name: '美股 Q4 财报季', note: '银行先披露，科技巨头 1 月下旬。' },
  { date: [3, 5], name: '中国两会', note: 'GDP/赤字/产业政策目标，A 股政策交易窗口。' },
  { date: [4, 15], name: '美国税期 + A 股一季报', note: '缴税抽流动性；A 股业绩雷高发。' },
  { date: [4, 30], name: 'A 股年报/一季报截止', note: '业绩落地，5 月进入空窗。' },
  { date: [6, 18], name: '618 消费大促', note: '电商/消费/物流脉冲，兑现后常回落。' },
  { date: [7, 15], name: '美股 Q2 财报季', note: '科技权重业绩，决定夏季方向。' },
  { date: [9, 1], name: '美股九月效应', note: '历史弱月，波动率抬升。' },
  { date: [10, 15], name: '美股 Q3 财报季', note: 'AI/半导体订单与指引。' },
  { date: [11, 11], name: '双十一', note: '中国消费脉冲，兑现后回落概率高。' },
  { date: [12, 25], name: '圣诞假期', note: '流动性稀薄，波动放大。' },
  { date: [12, 31], name: '年末结账', note: '机构再平衡、税损收割。' },
]

const pad = value => String(value).padStart(2, '0')
const md = date => [date.getMonth() + 1, date.getDate()]
const key = ([m, d]) => m * 100 + d
const inWindow = (today, from, to) => {
  const t = key(today), f = key(from), e = key(to)
  return f <= e ? (t >= f && t <= e) : (t >= f || t <= e)
}

export function seasonalView(now = new Date()) {
  const today = md(now)
  const active = WINDOWS.filter(row => inWindow(today, row.from, row.to))
  const byMarket = {}
  for (const market of ['us', 'cn']) {
    const rows = active.filter(row => row.market === market)
    byMarket[market] = {
      score: rows.length ? Number((rows.reduce((sum, row) => sum + row.score, 0) / rows.length).toFixed(2)) : 0,
      rows,
    }
  }
  return {
    date: now.toISOString().slice(0, 10),
    byMarket,
    score: Number(((byMarket.us.score + byMarket.cn.score) / 2).toFixed(2)),
    explanation: active.length
      ? active.map(row => `${row.name}（${row.score > 0 ? '+' : ''}${row.score}）`).join('；')
      : '当前不在任何主要季节窗口内，季节分按 0 处理。',
  }
}

export function eventCalendar(now = new Date(), days = 60) {
  const out = []
  for (const event of EVENTS) {
    for (let year = now.getFullYear(); year <= now.getFullYear() + 1; year++) {
      const at = new Date(year, event.date[0] - 1, event.date[1])
      const diff = (at - now) / 86400000
      if (diff >= 0 && diff <= days) out.push({ ...event, at: `${year}-${pad(event.date[0])}-${pad(event.date[1])}`, inDays: Math.round(diff) })
    }
  }
  return out.sort((a, b) => a.inDays - b.inDays).slice(0, 8)
}

export function calendarView(now = new Date()) {
  const season = seasonalView(now)
  return { ...season, events: eventCalendar(now), confidence: 0.35 }
}
