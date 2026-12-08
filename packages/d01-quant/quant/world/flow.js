/**
 * Big-money / opponent read from the latest tradable snapshot. This is a
 * coarse, explainable proxy, not true order-flow: turnover concentration,
 * breadth, leaders and laggards. It is displayed as a factor and folded into
 * the strategic world score; it never pretends to know a hidden order book.
 */
import { sessionInfo } from './session.js'

const num = (v, d = 0) => Number.isFinite(Number(v)) ? Number(v) : d
const pctOf = item => num(item?.pct ?? item?.pct24 ?? item?.quote?.pct ?? item?.price?.pct ?? item?.signal?.pct)

export function flowView(snapshot = null) {
  const list = (Array.isArray(snapshot?.instruments) ? snapshot.instruments : [])
    .filter(item => Number.isFinite(Number(item?.pct ?? item?.pct24 ?? item?.quote?.pct ?? item?.price?.pct ?? item?.signal?.pct)))
  if (!list.length) {
    return { score: null, side: '未知', breadth: null, bigMoney: null, leaders: [], laggards: [], sniperRisk: null, note: '没有可用行情，资金博弈因子暂不参与。' }
  }
  const rows = list.map(item => ({
    key: item.key,
    label: item.label ?? item.key,
    pct: pctOf(item),
    turnover: num(item?.quote?.turnover ?? item?.quote?.amount ?? item?.turnover, 1),
    fundingApr: Number.isFinite(Number(item?.fundingApr ?? item?.signal?.fundingApr)) ? Number(item?.fundingApr ?? item?.signal?.fundingApr) : null,
    openInterest: Number.isFinite(Number(item?.openInterest ?? item?.signal?.openInterest)) ? Number(item?.openInterest ?? item?.signal?.openInterest) : null,
  }))
  const advancers = rows.filter(row => row.pct > 0).length
  const breadth = advancers / rows.length
  const totalTurnover = rows.reduce((sum, row) => sum + Math.abs(row.turnover), 0)
  const bigMoney = totalTurnover
    ? rows.reduce((sum, row) => sum + row.pct * Math.abs(row.turnover), 0) / totalTurnover
    : rows.reduce((sum, row) => sum + row.pct, 0) / rows.length
  const leaders = [...rows].sort((a, b) => b.pct - a.pct).slice(0, 5)
  const laggards = [...rows].sort((a, b) => a.pct - b.pct).slice(0, 5)
  const side = bigMoney > 0.25 && breadth >= 0.55 ? '多头主导'
    : bigMoney < -0.25 && breadth <= 0.45 ? '空头主导'
    : breadth >= 0.62 ? '多头扩散'
    : breadth <= 0.38 ? '空头扩散'
    : '分歧/轮动'
  const session = sessionInfo('us')
  const extreme = breadth >= 0.78 || breadth <= 0.22
  const sniperRisk = session.weekend || session.phase === 'premarket' || extreme ? '高' : (session.phase === 'after' || session.phase === 'overnight' ? '中' : '低')
  const score = Math.max(-1, Math.min(1, (bigMoney / 3) * 0.6 + (breadth * 2 - 1) * 0.4))
  const fundingRows = rows.filter(row => row.fundingApr != null)
  const oiRows = rows.filter(row => row.openInterest != null)
  const turnoverRows = rows.filter(row => row.turnover > 1)
  const fundingAvg = fundingRows.length ? fundingRows.reduce((sum, row) => sum + row.fundingApr, 0) / fundingRows.length : null
  const evidence = [
    { id: 'breadth', label: '上涨占比', kind: 'observed', value: Number(breadth.toFixed(3)), unit: 'ratio', coverage: `${advancers}/${rows.length}` },
    { id: 'turnover', label: '成交额加权涨跌', kind: 'inferred', value: Number(bigMoney.toFixed(2)), unit: '%', coverage: `${turnoverRows.length}/${rows.length}`, note: '由公开成交额与涨跌幅推算，不是真实主动买卖盘' },
    { id: 'funding', label: '资金费均值', kind: 'observed', value: fundingAvg == null ? null : Number(fundingAvg.toFixed(3)), unit: '%年化', coverage: `${fundingRows.length}/${rows.length}` },
    { id: 'openInterest', label: '持仓量覆盖', kind: 'observed', value: oiRows.length ? Number((oiRows.reduce((sum, row) => sum + row.openInterest, 0) / 1000000).toFixed(1)) : null, unit: 'M', coverage: `${oiRows.length}/${rows.length}` },
  ]
  const confidence = Number(Math.min(0.95, 0.35 + 0.35 * (turnoverRows.length / rows.length) + 0.25 * Math.min(1, rows.length / 18)).toFixed(2))
  const note = side === '多头主导'
    ? '大资金集中在上涨标的，跟随强势，但注意追高。'
    : side === '空头主导'
      ? '大资金集中在下跌标的，反弹是减仓机会，不接飞刀。'
      : side === '多头扩散'
        ? '上涨面扩散但龙头不集中，适合轮动，不适合追单。'
        : side === '空头扩散'
          ? '下跌面扩散，优先保护本金，等投降信号。'
          : '多空分歧，资金在板块间轮动，降低仓位。'
  return { score: Number(score.toFixed(3)), side, breadth: Number(breadth.toFixed(3)), bigMoney: Number(bigMoney.toFixed(2)), fundingAvg: fundingAvg == null ? null : Number(fundingAvg.toFixed(3)), openInterestCoverage: oiRows.length, confidence, evidence, leaders, laggards, sniperRisk, note, caveat: '成交额加权涨跌是代理指标；真实 CVD/主动买卖盘未接入前不把大资金当作确定事实。' }
}
