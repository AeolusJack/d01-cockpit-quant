/**
 * Market-session clock. It is intentionally rule based: no API, no clock drift,
 * and it works for both US equities/perps and A-shares.
 */
const clamp = (v, min, max) => Math.max(min, Math.min(max, Number(v) || 0))

function local(now, zone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now)
  const get = type => parts.find(part => part.type === type)?.value ?? ''
  return { weekday: get('weekday'), minutes: (Number(get('hour')) % 24) * 60 + Number(get('minute')) }
}

function labelFor(minutes) {
  if (minutes < 240) return '隔夜'
  if (minutes < 570) return '盘前'
  if (minutes < 630) return '开盘半小时'
  if (minutes < 840) return '午盘'
  if (minutes < 960) return '尾盘'
  if (minutes < 1200) return '盘后'
  return '隔夜'
}

/**
 * @param {'us'|'cn'} market
 * @param {Date} now
 */
export function sessionInfo(market = 'us', now = new Date()) {
  const cn = market === 'cn'
  const zone = cn ? 'Asia/Shanghai' : 'America/New_York'
  const { weekday, minutes } = local(now, zone)
  const weekend = weekday === 'Sat' || weekday === 'Sun'
  const openAt = cn ? 570 : 570 // both 09:30 local
  const closeAt = cn ? 900 : 960 // A股 15:00, 美股 16:00
  const inSession = !weekend && minutes >= openAt && minutes < closeAt
  const phase = weekend ? 'weekend'
    : minutes < 240 ? 'overnight'
    : minutes < openAt ? 'premarket'
    : minutes < openAt + 60 ? 'open'
    : minutes < closeAt - 120 ? 'midday'
    : minutes < closeAt ? 'power'
    : minutes < 1200 ? 'after' : 'overnight'

  const table = {
    weekend: { thresholdMult: 1.4, riskMult: 0.5, netMult: 0.75, bias: '区间', note: '周末流动性薄，假突破多，只做区间，不追突破。' },
    premarket: { thresholdMult: 1.1, riskMult: 0.8, netMult: 0.85, bias: '震荡', note: '盘前薄，拉高易砸、砸低易拉；等开盘确认。' },
    open: { thresholdMult: 0.9, riskMult: 1.0, netMult: 1.05, bias: '趋势', note: '开盘方向确认期，跟随强的一方。' },
    midday: { thresholdMult: 1.0, riskMult: 0.9, netMult: 1.0, bias: '轮动', note: '午盘轮动，避免追单，等回踩。' },
    power: { thresholdMult: 0.95, riskMult: 1.0, netMult: 1.05, bias: '趋势', note: '尾盘资金定方向，突破更容易延续。' },
    after: { thresholdMult: 1.15, riskMult: 0.7, netMult: 0.9, bias: '区间', note: '盘后流动性下降，控制仓位。' },
    overnight: { thresholdMult: 1.25, riskMult: 0.6, netMult: 0.8, bias: '震荡', note: '隔夜跳空风险高，降低风险预算。' },
  }
  const picked = table[phase]
  const minutesToOpen = weekend ? null : (minutes < openAt ? openAt - minutes : null)
  const minutesToClose = inSession ? closeAt - minutes : null
  return {
    market: cn ? 'cn' : 'us',
    zone,
    weekday,
    localTime: `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`,
    weekend,
    inSession,
    phase,
    label: weekend ? '周末休市' : `${labelFor(minutes)} · ${inSession ? '开市' : '休市'}`,
    minutesToOpen,
    minutesToClose,
    thresholdMult: picked.thresholdMult,
    riskMult: picked.riskMult,
    netMult: picked.netMult,
    bias: picked.bias,
    note: picked.note,
    score: clamp((picked.netMult - 1) * 2, -0.5, 0.5),
  }
}
