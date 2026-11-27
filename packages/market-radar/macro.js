/**
 * Macro layer for the D-01 markets panel.
 *
 * Three questions the panel wants to answer together:
 *   1) 全球资金在往哪边跑（风险偏好有没有起来）
 *   2) 未来 72 小时有什么事件会把行情打断（事件驱动）
 *   3) 如果转弱，钱会往哪些板块躲（防守方向）
 *
 * Sources: 新浪财经全球指数与商品（公开行情，需 Referer）、
 * ForexFactory 周历 JSON（公开）、稳定币与恐慌指数由 index.js 传入，
 * 这样宏观层不重复抓已经拿到的数据。
 */
import { cached, json, request } from './net.js'

const SINA = 'https://hq.sinajs.cn/list='

/** 全球指数与商品：新浪的 int_* 是「名称,现价,涨跌额,涨跌幅」，hf_* 是期货合约。 */
const SINA_SYMBOLS = [
  ['int_dji', '道琼斯', 'index', 'US'],
  ['int_nasdaq', '纳斯达克', 'index', 'US'],
  ['int_sp500', '标普 500', 'index', 'US'],
  ['int_hangseng', '恒生指数', 'index', 'HK'],
  ['int_nikkei', '日经 225', 'index', 'JP'],
  ['hf_GC', '黄金', 'commodity', 'CMD'],
  ['hf_CL', '原油', 'commodity', 'CMD'],
]

function num(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** 新浪返回 GB18030，只取数字与本地维护的中文名，避免解码问题。 */
async function sinaRows() {
  return cached('macro.sina', 60000, async () => {
    const url = `${SINA}${SINA_SYMBOLS.map(item => item[0]).join(',')}`
    // 新浪返回的是 `var hq_str_x="..."` 这样的脚本文本，不是 JSON
    const text = await request(url, { timeout: 12000, headers: { Referer: 'https://finance.sina.com.cn/' } })
    const rows = []
    for (const [key, label, kind, region] of SINA_SYMBOLS) {
      const match = new RegExp(`hq_str_${key.replace('$', '\\$')}="([^"]*)"`).exec(String(text))
      if (!match) continue
      const parts = match[1].split(',')
      if (parts.length < 3) continue
      let price = null
      let pct = null
      if (kind === 'index') {
        price = num(parts[1])
        pct = num(parts[3])
      } else {
        price = num(parts[0])
        const prevClose = num(parts[7])
        pct = price !== null && prevClose ? ((price - prevClose) / prevClose) * 100 : null
      }
      if (price === null && pct === null) continue
      rows.push({ key, label, kind, region, price, pct: pct === null ? null : Number(pct.toFixed(2)) })
    }
    return rows
  })
}

/** 本周财经日历（高影响事件优先），时间用本地时区展示。本周剩余太少时补上下周。 */
async function calendarRaw() {
  return cached('macro.calendar', 900000, async () => {
    const load = async url => {
      try {
        const list = await json(url, { timeout: 15000 })
        return (Array.isArray(list) ? list : []).map(item => ({
          title: String(item.title ?? ''),
          country: String(item.country ?? ''),
          impact: String(item.impact ?? ''),
          date: String(item.date ?? ''),
          forecast: item.forecast ? String(item.forecast) : null,
          previous: item.previous ? String(item.previous) : null,
        }))
      } catch {
        return []
      }
    }
    const now = Date.now()
    const thisWeek = await load('https://nfs.faireconomy.media/ff_calendar_thisweek.json')
    const upcoming = thisWeek.filter(item => Date.parse(item.date) > now)
    if (upcoming.length >= 3) return thisWeek
    // 周末或节假日本周只剩零星几条时，把下周也并进来，否则事件层长期是空的
    const nextWeek = await load('https://nfs.faireconomy.media/ff_calendar_nextweek.json')
    return [...thisWeek, ...nextWeek]
  })
}

const COUNTRY_LABEL = {
  USD: '美国', EUR: '欧元区', CNY: '中国', JPY: '日本', GBP: '英国',
  AUD: '澳洲', CAD: '加拿大', CHF: '瑞士', NZD: '新西兰',
}

/** 北京时间展示，避免面板里出现一串 ISO 字符串。 */
function beijing(dateText) {
  const stamp = Date.parse(dateText)
  if (!Number.isFinite(stamp)) return { at: null, label: dateText }
  const date = new Date(stamp)
  const label = `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  return { at: stamp, label }
}

function rankImpact(impact) {
  const text = String(impact).toLowerCase()
  if (text.startsWith('high')) return 3
  if (text.startsWith('medium')) return 2
  return 1
}

/**
 * 事件层：未来窗口内的高影响事件，以及「事件前是否该减仓」的判断。
 * 事件驱动的本质是不确定性溢价，所以这里只给方向与节奏提示，不猜数据。
 */
async function eventLayer(windowHours = 120) {
  const list = await calendarRaw()
  const now = Date.now()
  const end = now + windowHours * 3600000
  const rows = list
    .map(item => {
      const when = beijing(item.date)
      return { ...item, at: when.at, label: when.label, level: rankImpact(item.impact) }
    })
    .filter(item => item.at && item.at >= now && item.at <= end)
    .sort((a, b) => a.at - b.at)
  const high = rows.filter(item => item.level === 3)
  const next = rows[0] ?? null
  const usdHeavy = high.filter(item => item.country === 'USD').length
  return {
    windowHours,
    upcoming: rows.slice(0, 8).map(item => ({
      title: item.title,
      country: item.country,
      countryLabel: COUNTRY_LABEL[item.country] ?? item.country,
      label: item.label,
      inHours: Number(((item.at - now) / 3600000).toFixed(1)),
      level: item.level,
      forecast: item.forecast,
      previous: item.previous,
    })),
    highCount: high.length,
    usdCount: usdHeavy,
    next: next
      ? { title: next.title, country: next.country, countryLabel: COUNTRY_LABEL[next.country] ?? next.country, label: next.label, inHours: Number(((next.at - now) / 3600000).toFixed(1)) }
      : null,
  }
}

/**
 * 资金层：把「风险资产 vs 避险资产」的当日表现压成一个 −100..100 的分数。
 * 美股涨、油涨 = risk-on；黄金涨、波动升 = risk-off。
 */
function flowScore(indices) {
  const pick = key => indices.find(item => item.key === key)?.pct ?? null
  const dji = pick('int_dji')
  const ndx = pick('int_nasdaq')
  const spx = pick('int_sp500')
  const gold = pick('hf_GC')
  const oil = pick('hf_CL')
  const drivers = []
  let score = 0
  const push = (label, weight, value) => {
    if (value === null) return
    const contribution = Math.max(-22, Math.min(22, value * weight))
    score += contribution
    drivers.push({ label, value, contribution: Number(contribution.toFixed(1)) })
  }
  push('纳指', 6, ndx)
  push('标普', 5, spx)
  push('道指', 4, dji)
  push('原油', 2, oil)
  if (gold !== null) {
    // 金价涨是避险，与风险偏好反向
    const contribution = Math.max(-14, Math.min(14, -gold * 3))
    score += contribution
    drivers.push({ label: '黄金（反向）', value: gold, contribution: Number(contribution.toFixed(1)) })
  }
  return { score: Math.max(-100, Math.min(100, Number(score.toFixed(0)))), drivers }
}

/**
 * 预测层：资金（当下）+ 广度（当下）+ 事件（未来）→ 偏多/偏空与防守方向。
 * 分数只是给盘感排序用的，不构成下单依据；真正的执行在 D-01 量化里。
 */
function predict({ flows, breadth, crypto, events, sectors }) {
  let score = flows.score * 0.55
  const reasons = []
  reasons.push(`全球资金 ${flows.score >= 0 ? '偏流入风险资产' : '偏流出风险资产'}（${flows.score}）`)
  if (breadth && Number.isFinite(breadth.upRatio)) {
    const part = (breadth.upRatio - 50) * 0.7
    score += part
    reasons.push(`合约池上涨占比 ${breadth.upRatio.toFixed(0)}%`)
  }
  if (crypto && Number.isFinite(crypto.upRatio)) {
    const part = (crypto.upRatio - 50) * 0.35
    score += part
    reasons.push(`币圈上涨占比 ${crypto.upRatio.toFixed(0)}%`)
  }
  if (crypto && Number.isFinite(crypto.fear)) {
    const part = (crypto.fear - 50) * 0.25
    score += part
    reasons.push(`恐慌贪婪 ${crypto.fear}`)
  }
  if (events && events.highCount) {
    const drag = Math.min(18, events.highCount * 4 + (events.usdCount >= 3 ? 6 : 0))
    score -= drag
    reasons.push(`未来 ${events.windowHours}h 有 ${events.highCount} 个高影响事件（扣 ${drag.toFixed(0)} 分）`)
  }
  score = Math.max(-100, Math.min(100, Number(score.toFixed(0))))
  const tone = score >= 22 ? 'bull' : score <= -22 ? 'bear' : 'neutral'
  const sorted = (sectors ?? []).slice().sort((a, b) => (b.medianPct ?? 0) - (a.medianPct ?? 0))
  const attack = sorted.filter(item => (item.medianPct ?? 0) > 0).slice(0, 4).map(item => ({ name: item.sector, pct: item.medianPct }))
  // 防守先看「传统避险/低 beta 板块」有没有可用的，再退回「跌幅最小的几个」——
  // 之前直接反转排序，会把最强的板块也列进防守，读起来自相矛盾。
  const DEFENSIVE = ['医疗', '医药', '消费', '电力与资源', '金融', '商品', '指数与ETF', '网络安全']
  const preferred = sorted.filter(item => DEFENSIVE.some(name => String(item.sector).includes(name)))
  const fallback = sorted.slice().reverse()
  const chosen = [...preferred, ...fallback].filter((item, index, list) => list.findIndex(other => other.sector === item.sector) === index).slice(0, 4)
  const defense = chosen.map(item => ({ name: item.sector, pct: item.medianPct }))
  const summary = tone === 'bull'
    ? '资金与广度同向，偏向进攻；事件窗口前保留一部分现金。'
    : tone === 'bear'
      ? '资金与广度同时走弱，优先收缩仓位；反弹先减，不追。'
      : '多空分歧，行情以震荡为主；用小仓位试错，等事件落地再定方向。'
  return { score, tone, reasons, attack, defense, summary }
}

/**
 * 汇总入口。equity/breadth 等上下文由调用方传入，避免这里再算一遍。
 */
export async function macroSnapshot(context = {}) {
  const [indices, events] = await Promise.all([sinaRows(), eventLayer()])
  const flows = flowScore(indices)
  const outlook = predict({
    flows,
    breadth: context.breadth ?? null,
    crypto: context.crypto ?? null,
    events,
    sectors: context.sectors ?? [],
  })
  return {
    ts: Date.now(),
    indices,
    flows,
    events,
    outlook,
    macro: {
      gold: indices.find(item => item.key === 'hf_GC') ?? null,
      oil: indices.find(item => item.key === 'hf_CL') ?? null,
    },
  }
}
