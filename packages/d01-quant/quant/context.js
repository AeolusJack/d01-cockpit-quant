/**
 * The brief the brain reads before it decides.
 *
 * The point of this file is to answer a different question than "what do the
 * indicators say". A rule engine already owns the indicators, and everyone else
 * on the exchange owns them too. What a human desk actually trades on is:
 *
 *   who the money is (incremental or levered), who is wrong right now, what the
 *   other side of my fill would love to happen, and what event could change the
 *   weather in the next few hours.
 *
 * So the brief leans on flows, positioning, crowding, macro weather and the
 * operator's own written thesis — and it keeps price/indicator context short and
 * explicitly labelled as "what the crowd is watching", not as the reason.
 *
 * Everything here is best effort. A missing block is dropped rather than
 * blocking the call: the brain is allowed to reason with less information, and
 * it is told which blocks are missing so it can lower its conviction.
 */
import { equitySnapshot } from '../../market-radar/equity.js'
import { macroSnapshot } from '../../market-radar/macro.js'
import { cryptoSnapshot } from '../../market-radar/index.js'
import { listNotes } from './notes.js'
import { listSessions } from './archive.js'

const at = value => (value === null || value === undefined || Number.isNaN(Number(value)) ? null : Number(Number(value).toFixed(2)))
const text = (value, limit) => (typeof value === 'string' ? value.trim().slice(0, limit) : null)

function inside24h(entry) {
  const when = Date.parse(entry?.date ?? '')
  if (!Number.isFinite(when)) return entry?.when ?? null
  return new Date(when).toISOString().slice(5, 16).replace('T', ' ')
}

const WORLD_LABEL = { int_dji: '道指', int_nasdaq: '纳指', int_sp500: '标普', int_hangseng: '恒生', int_nikkei: '日经' }

/** World weather: indices, dollar-ish proxies, gold/oil, event calendar. */
function weatherOf(macro) {
  if (!macro) return null
  const pick = ['int_nasdaq', 'int_sp500', 'int_dji', 'int_hangseng', 'int_nikkei']
  const indices = (macro.indices ?? [])
    .filter(item => pick.includes(item.key))
    .map(item => ({ name: WORLD_LABEL[item.key] ?? item.name ?? item.key, pct: at(item.pct) }))
  const events = (macro.events?.upcoming ?? [])
    .filter(item => item && (item.level >= 2 || item.impact === 'High' || item.impact === 'Medium'))
    .slice(0, 6)
    .map(item => ({
      when: item.label ?? inside24h(item),
      inHours: at(item.inHours),
      impact: item.level === 3 ? 'high' : item.level === 2 ? 'medium' : 'low',
      where: item.countryLabel ?? item.country ?? null,
      what: text(item.title, 60),
    }))
  return {
    indices,
    gold: macro.macro?.gold ? { price: at(macro.macro.gold.price), pct: at(macro.macro.gold.pct) } : null,
    oil: macro.macro?.oil ? { price: at(macro.macro.oil.price), pct: at(macro.macro.oil.pct) } : null,
    tone: macro.outlook?.tone ?? null,
    toneScore: at(macro.outlook?.score),
    toneDrivers: (macro.outlook?.drivers ?? []).slice(0, 4),
    events,
  }
}

/** Money: how much new capital is standing behind the tape. */
function moneyOf(crypto) {
  if (!crypto) return null
  const stables = crypto.stables ?? null
  return {
    totalMcapB: crypto.global?.totalMarketCap ? Number((crypto.global.totalMarketCap / 1e9).toFixed(0)) : null,
    mcapPct24: at(crypto.global?.mcapChange24h),
    btcDominance: at(crypto.global?.btcDominance),
    stablesB: stables?.total ? Number((stables.total / 1e9).toFixed(0)) : null,
    stablesWeekDeltaB: stables?.weekChange ? Number((stables.weekChange / 1e9).toFixed(1)) : null,
    upRatio: at(crypto.breadth?.upRatio),
    medianPct: at(crypto.breadth?.medianPct),
    universe: crypto.breadth?.universe ?? null,
  }
}

/** Mood: what the crowd feels, and how crowded the winning side is. */
function moodOf(crypto) {
  if (!crypto) return null
  return {
    fearGreed: crypto.fear?.value ?? null,
    fearLabel: crypto.fear?.label ?? null,
    gainers: (crypto.gainers ?? []).slice(0, 5).map(row => ({ k: row.symbol, pct: at(row.pct) })),
    losers: (crypto.losers ?? []).slice(0, 5).map(row => ({ k: row.symbol, pct: at(row.pct) })),
    leaders: (crypto.top ?? []).slice(0, 6).map(row => ({ k: row.symbol, pct: at(row.pct), share: at(row.share) })),
  }
}

/** Positioning: where leverage is stacked and which shelf of the book is loaded. */
function crowdOf(equity) {
  if (!equity) return null
  return {
    fundingTop: (equity.fundingTop ?? []).slice(0, 4).map(row => ({ k: row.key, apr: at(row.fundingApr) })),
    fundingBottom: (equity.fundingBottom ?? []).slice(0, 3).map(row => ({ k: row.key, apr: at(row.fundingApr) })),
    oiRisers: (equity.oiRisers ?? []).slice(0, 4).map(row => ({ k: row.key, chg: at(row.oiChangePct) })),
    sectors: (equity.sectors ?? []).slice(0, 8).map(row => ({ name: row.sector ?? row.name, pct: at(row.pct) })),
    composite: equity.composite
      ? { level: at(equity.composite.level), pct: at(equity.composite.pct), vsSpy: at(equity.composite.relative) }
      : null,
    stockBias: equity.bias?.tone ?? null,
    alerts: (equity.alerts ?? []).slice(0, 4).map(item => text(item.title ?? item.text ?? item, 60)).filter(Boolean),
  }
}

/** What the operator already believed before this call — the cheapest sanity check. */
function notesOf(limit = 3) {
  try {
    const listed = listNotes({ limit })
    return (listed.notes ?? [])
      .slice(0, limit)
      .map(row => ({ when: new Date(row.ts).toISOString().slice(5, 16).replace('T', ' '), kind: row.kind, text: text(row.text, 140) }))
  } catch {
    return []
  }
}

/** Per-instrument view, but only the part a human would glance at. */
function tapeOf(instruments, holdingKeys, limit = 12) {
  const ranked = [...instruments]
    .filter(item => item.kind !== 'index')
    .sort((a, b) => Math.abs(b.signal?.net ?? 0) - Math.abs(a.signal?.net ?? 0))
  const keep = new Map()
  for (const key of holdingKeys) {
    const found = ranked.find(item => item.key === key)
    if (found) keep.set(found.key, found)
  }
  for (const item of ranked) {
    if (keep.size >= limit) break
    keep.set(item.key, item)
  }
  return [...keep.values()].map(item => ({
    k: item.key,
    regime: item.regime?.id ?? null,
    net: at(item.signal?.net),
    side: item.signal?.direction ?? null,
    rsi: at(item.features?.rsi),
    atrPct: at(item.features?.atrPct),
    fundApr: at(item.extras?.fundingApr),
    holding: holdingKeys.includes(item.key) || undefined,
    model: item.yuanxi?.covered
      ? {
        v: item.yuanxi.modelVersion ?? null,
        valid: Boolean(item.yuanxi.valid),
        dir: item.yuanxi.direction ?? null,
        size: at(item.yuanxi.size),
        mu: at(item.signal?.modelNet ?? item.yuanxi.net),
        late: Boolean(item.yuanxi.late) || undefined,
      }
      : undefined,
  }))
}

/**
 * YUANSHI's own output, kept separate from the majority-vote tape. The brain is
 * told explicitly when the model is the primary direction source, so it can
 * reason about regime / event risk instead of re-deriving a signal from
 * indicators the model already consumed.
 */
function modelOf(instruments) {
  const rows = (instruments ?? [])
    .filter(item => item?.yuanxi?.covered)
    .slice(0, 12)
    .map(item => ({
      k: item.key,
      v: item.yuanxi.modelVersion ?? null,
      valid: Boolean(item.yuanxi.valid),
      dir: item.yuanxi.direction ?? null,
      size: at(item.yuanxi.size),
      mu: at(item.yuanxi.net),
      up: at(item.yuanxi.up),
      down: at(item.yuanxi.down),
      entry: item.yuanxi.entryMs ?? null,
      until: item.yuanxi.validUntilMs ?? null,
      late: Boolean(item.yuanxi.late) || undefined,
      primary: Boolean(item.yuanxi.primary),
      reason: item.yuanxi.valid ? undefined : 'no_valid_forecast',
    }))
  if (!rows.length) return null
  return {
    role: rows.some(row => row.primary) ? 'primary_direction_and_size' : 'advisory',
    rule: rows.some(row => row.primary)
      ? 'The YUANSHI model owns direction and size. You may veto/freeze new entries and lean on trailing stops, but must not flip direction or resize positions.'
      : 'Classic strategies own direction; YUANSHI forecasts are context only.',
    rows,
  }
}

function bookOf(summary, session, progress, risk) {
  const positions = (summary?.openPositions ?? []).map(position => ({
    k: position.key,
    side: position.side,
    uPnl: at(position.unrealised),
    r: position.stop && position.entry && position.qty
      ? at(((position.lastPrice ?? position.entry) - position.entry) / Math.abs(position.entry - position.stop) * (position.side === 'long' ? 1 : -1))
      : null,
  }))
  return {
    equity: at(summary?.equity),
    pnlPct: at(summary?.pnlPct),
    drawdownPct: at(summary?.maxDrawdownPct),
    winRate: at(summary?.winRate),
    profitFactor: at(summary?.profitFactor),
    realised: at(summary?.pnl),
    floating: at(summary?.openPnl),
    positions,
    risk: risk ? { level: risk.level ?? null, group: risk.group ?? null, action: risk.action ?? null, triggers: (risk.triggers ?? []).map(item => item.id) } : null,
    run: {
      elapsedH: at(progress?.elapsedHours),
      plannedH: session?.goals?.hours ?? null,
      closedTrades: progress?.trades ?? 0,
      maxTrades: session?.goals?.maxTrades ?? null,
      targetPct: session?.goals?.profit ?? null,
      stopPct: session?.goals?.loss ?? null,
      extreme: Boolean(session?.extreme),
    },
  }
}

/**
 * Build the brief. Every block is optional; `missing` tells the model what it
 * does not have, which is exactly the information it needs to stay humble.
 */
export async function brainContext({ instruments = [], summary = null, session = null, progress = null, risk = null, config = null, last = null } = {}) {
  const holdingKeys = (summary?.openPositions ?? []).map(position => position.key)
  const [equity, crypto] = await Promise.all([
    equitySnapshot().catch(() => null),
    cryptoSnapshot().catch(() => null),
  ])
  // The macro tone formula wants the crypto breadth and the perps sectors; ask
  // for it after those two land so the score is computed on today's tape.
  const macro = await macroSnapshot({
    breadth: equity?.breadth ?? null,
    sectors: (equity?.sectors ?? []).slice(0, 12),
    crypto: crypto ? { upRatio: crypto.breadth?.upRatio ?? null, fear: crypto.fear?.value ?? null } : null,
  }).catch(() => null)
  const missing = []
  if (!equity) missing.push('perps')
  if (!crypto) missing.push('cryptoMoney')
  if (!macro) missing.push('macroWeather')
  const capital = capitalOf(config)
  const past = pastOf()
  const model = modelOf(instruments)
  if (!model) missing.push('modelForecast')

  return {
    at: new Date().toISOString().slice(0, 16).replace('T', ' '),
    style: config?.llm?.style ?? 'balanced',
    missing,
    world: weatherOf(macro),
    money: moneyOf(crypto),
    mood: moodOf(crypto),
    crowd: crowdOf(equity),
    tape: tapeOf(instruments, holdingKeys),
    model,
    book: bookOf(summary, session, progress, risk),
    // 钱从哪来：本金不动，仓位上限就不该跟着感觉走。
    capital,
    // 上一轮怎么收场，以及上一次判断有没有被打脸 —— 这是模型自评的唯一诚实来源。
    past,
    lastCall: last
      ? { at: new Date(last.at ?? 0).toISOString().slice(5, 16).replace('T', ' '), stance: last.stance ?? null, tape: last.tape ?? null, ifWrong: last.ifWrong ?? null, note: last.note ?? null }
      : null,
    myNotes: notesOf(3),
  }
}

/** 本金与可承受回撤：来自配置，不是模型猜的。 */
function capitalOf(config) {
  const capital = config?.capital ?? {}
  const risk = config?.risk?.negative ?? {}
  return {
    source: capital.source === 'venue' ? 'venue' : 'manual',
    venue: capital.venue ?? 'okx',
    manualUsd: at(capital.manualUsd),
    useFraction: at(capital.useFraction),
    riskPerTradePct: at((config?.paper?.riskPerTrade ?? 0.01) * 100) ?? 1,
    stopDrawdownPct: at(risk.drawdownPct),
    leverage: at(config?.margin?.leverage),
  }
}

/** 最近几轮的结果与「计划 vs 实际」的偏差，附一句可读的模式。 */
function pastOf(limit = 4) {
  let rows = []
  try {
    rows = listSessions(limit) ?? []
  } catch {
    return null
  }
  if (!rows.length) return null
  const runs = rows.map(row => ({
    ago: at((Date.now() - Number(row.stoppedAt ?? row.startedAt ?? Date.now())) / 3600000),
    stop: row.stopReason ?? null,
    pnlPct: at(row.pnlPct),
    trades: row.trades ?? null,
    plannedH: row.goals?.hours ?? null,
    // 计划 24 小时、实际 1.7 小时就停：周期设得比行情长，或风控太敏感。
    usedH: row.startedAt && row.stoppedAt ? at((Number(row.stoppedAt) - Number(row.startedAt)) / 3600000) : null,
  }))
  const early = runs.filter(run => Number.isFinite(run.usedH) && Number.isFinite(run.plannedH) && run.usedH < run.plannedH * 0.5).length
  const bleeding = runs.filter(run => Number(run.pnlPct) < 0).length
  const pattern = early >= Math.ceil(runs.length / 2)
    ? '多数轮次没跑完计划时间就停了：要么周期设太长，要么风控/信号把仓位提前拆了。'
    : bleeding >= Math.ceil(runs.length / 2)
      ? '最近几轮多数是亏损收场：先看是止损太近被扫，还是进场方向本身错。'
      : null
  return { runs, pattern, stopReasons: rows.reduce((acc, row) => { const key = String(row.stopReason ?? 'unknown'); acc[key] = (acc[key] ?? 0) + 1; return acc }, {}) }
}

/** Rough token guard: keep the brief under ~3.5k characters. */
export function trimBrief(brief, limit = 3600) {
  const clone = JSON.parse(JSON.stringify(brief))
  const order = ['tape', 'model', 'mood', 'crowd', 'world', 'myNotes', 'lastCall', 'money']
  let size = JSON.stringify(clone).length
  for (const key of order) {
    if (size <= limit) break
    const value = clone[key]
    if (Array.isArray(value)) {
      while (value.length > 0 && size > limit) {
        value.pop()
        size = JSON.stringify(clone).length
      }
    }
  }
  clone.trimmed = size > limit
  return clone
}
