/**
 * 1.0.122 asset priority & allocation: when many symbols qualify at once, open
 * the most "reliable" first and give high-risk altcoins a much smaller budget.
 *
 * Score (0-100) = liquidity 32% (24h USD volume, market-cap proxy)
 *               + maturity 13% (listed days)
 *               + stability 20% (inverse ATR% / realized volatility)
 *               + major 20% (explicit mainstream crypto / US mega-cap / ETF)
 *               + history 15% (memory_core win rate + expectancy, sample>=3)
 * Tiers: core (1.0x) / liquid (0.8x) / mid (0.5x) / high-risk (0.22x)
 *        extreme (block new entries: volume<3M, listed<45d, ATR>=10% or meme<10M)
 * The budget multiplier is applied to sizing.bias (both classic & YuanShi model
 * share it); ordering is combined with the existing balance score so high-priority
 * symbols fill limited position/market slots first.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { memoryDb } from './memory/store.js'

const UNIVERSE_FILE = () => process.env.D01_UNIVERSE_FILE || 'C:/deepseek-harness/fullmarket-live-data/universe.json'
const CORE = new Set([
  'BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'LTC', 'BCH', 'SUI', 'NEAR', 'APT', 'ARB', 'OP', 'UNI', 'ATOM', 'FIL', 'ETC', 'XLM', 'HBAR', 'TRX', 'AAVE', 'TAO',
  'NVDA', 'AAPL', 'MSFT', 'TSLA', 'AMZN', 'GOOGL', 'META', 'AMD', 'AVGO', 'TSM', 'COIN', 'MSTR', 'PLTR', 'INTC', 'SPY', 'QQQ', 'XAU', 'XAG',
])
const MEME = new Set(['PEPE', 'WIF', 'FLOKI', 'SHIB', 'BONK', 'TRUMP', 'FARTCOIN', 'PENGU', 'ORDI', 'USELESS', 'BASED', 'JELLYJELLY', 'PI', 'MEME', 'BOT', 'POPMART', 'BEAT', 'BOT', 'FLOKI', 'ZHIPU', 'MINIMAX'])
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v))
const baseOf = key => String(key ?? '').toUpperCase().replace(/USDT$/, '').replace(/[^A-Z0-9]/g, '')

let universeCache = { at: 0, map: null }
function loadUniverse() {
  if (universeCache.map && Date.now() - universeCache.at < 60_000) return universeCache.map
  try {
    const file = UNIVERSE_FILE()
    if (existsSync(file)) {
      const j = JSON.parse(readFileSync(file, 'utf8'))
      const rows = Array.isArray(j) ? j : (j.universe ?? [])
      const map = new Map(rows.map(r => [String(r.key), r]))
      universeCache = { at: Date.now(), map }
      return map
    }
  } catch { /* fallback below */ }
  universeCache = { at: Date.now(), map: new Map() }
  return universeCache.map
}
function loadHistory() {
  const map = new Map()
  try {
    for (const row of memoryDb().prepare('SELECT instrument, AVG(win_rate) winRate, AVG(expectancy) expectancy, SUM(samples) samples FROM memory_core WHERE regime = \'*\' GROUP BY instrument').all()) {
      if (!row?.instrument) continue
      map.set(String(row.instrument), { winRate: Number(row.winRate), expectancy: Number(row.expectancy), samples: Number(row.samples) || 0 })
    }
  } catch { /* memory optional */ }
  return map
}

export function buildAssetPriority(instruments = [], { now = Date.now(), universe = null, history = null } = {}) {
  const uni = universe ?? loadUniverse()
  const hist = history ?? loadHistory()
  const byKey = {}
  const top = []
  const counts = { core: 0, liquid: 0, mid: 0, high: 0, extreme: 0 }
  for (const item of instruments ?? []) {
    const key = String(item?.key ?? '')
    if (!key) continue
    const base = baseOf(key)
    const u = uni.get(key) ?? {}
    const vol = Number(u.volume24hUsd ?? 0)
    const days = Number(u.listedDays ?? 0)
    const atr = Number(item?.features?.atrPct ?? 0)
    const isMeme = MEME.has(base)
    const isCore = CORE.has(base)
    const liq = clamp(Math.log10(Math.max(1, vol) / 1e6) / 3)
    const maturity = clamp(days / 365)
    const stability = clamp(1 - atr / 10)
    const major = isCore ? 1 : 0
    const h = hist.get(key)
    const histScore = h && h.samples >= 3
      ? 0.5 * clamp(((Number(h.winRate) || 0) - 40) / 30) + 0.5 * clamp(((Number(h.expectancy) || 0) + 0.2) / 0.5)
      : 0.4
    // meme / high-vol alts are risk-undesirable even when volume is high
    const riskPenalty = isMeme ? 1 : 0
    // meme / high-risk alt priority is pushed down so a reliable mid-cap fills
    // the limited slot first even if the meme has high 24h volume.
    const score = Math.round(clamp(0.32 * liq + 0.13 * maturity + 0.20 * stability + 0.20 * major + 0.15 * histScore - riskPenalty * 0.35, 0, 1) * 100)
    let tier = 'high'
    if (isCore) tier = 'core'
    else if (isMeme) tier = 'high'
    else if (vol >= 500e6 && days >= 180) tier = 'liquid'
    else if (vol >= 50e6 && days >= 150) tier = 'liquid'
    else if (vol >= 10e6 && days >= 90) tier = 'mid'
    else tier = 'high'
    const extreme = isMeme && vol < 10e6 || vol < 3e6 || days < 45 || atr >= 10
    if (extreme) tier = 'extreme'
    const allocation = { core: 1, liquid: 0.8, mid: 0.5, high: 0.22, extreme: 0 }[tier]
    counts[tier] += 1
    const row = {
      key, base, tier, score, allocation, blockOpen: tier === 'extreme',
      volume24hUsd: vol, listedDays: days, atrPct: atr, isMeme, isCore,
      winRate: h?.samples >= 3 ? h.winRate : null, expectancy: h?.samples >= 3 ? h.expectancy : null,
      reason: `tier=${tier} score=${score} liq=$${(vol / 1e6).toFixed(1)}M days=${Math.round(days)} atr=${atr}%${isMeme ? ' meme' : ''}${h?.samples >= 3 ? ` win=${h.winRate}% exp=${h.expectancy}` : ''}`,
    }
    byKey[key] = row
    top.push({ key, tier, score, allocation, reason: row.reason })
  }
  top.sort((a, b) => b.score - a.score)
  return {
    at: now,
    byKey,
    top: top.slice(0, 12),
    counts,
    note: '开仓优先级：流动性(24h成交额，市值代理)32% + 上市天数13% + 波动稳定性20% + 主流币/美股大盘/ETF 20% + 历史胜率/期望15%；tier=core 1.0x / liquid 0.8x / mid 0.5x / high 0.22x（高风险山寨/ meme 更小）/ extreme 禁止新开仓（量<3M、上市<45天、ATR≥10% 或低量 meme）。高优先级先占有限仓位/市场配额；仍受原有风控、敞口与亏损保护约束。',
  }
}
