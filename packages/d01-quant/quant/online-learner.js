/**
 * Online adaptive learner (1.0.109).
 *
 * The classic robustness ladder only promoted a new weight vector after a
 * complete 12-window audit; in practice it stayed at 1.6/1.6/... for 7h+ with
 * zero promotions. That made the strategy ability to learn disappear. This
 * controller learns directly from EVERY full paper-shadow round trip:
 *
 *  1. Strategy weights: attribution-weighted policy gradient (win → increase
 *     the strategies that sided with the trade; loss → decrease them), with a
 *     small pull to 1.0, per-trade decayed learning rate, and hard bounds
 *     0.65–1.80. It never waits for a candidate audit.
 *  2. Stop/target multiples: on every full close the recorded post-entry path
 *     is replayed under 25 stop×target combinations (paper.counterfactualGrid);
 *     cumulative net PnL per cell drives gentle movement of
 *     trendAlign.stopAtrMult / target1R / target2R. This is the explicit
 *     "what would different values have done at that time?" calculation.
 *  3. Only the 500U paper-shadow ledger is used for learning (never the 5U live
 *     debug account). The resulting config is shared by live and shadow, so
 *     when the operator later starts real money (~500U) the same learned
 *     weights / stop-target policy applies. Loss guards are also shared.
 *
 * Bounded, logged, reproducible: state/adaptive-policy.json keeps processed
 * trade ids, per-strategy evidence, the counterfactual grid and recent history.
 */
import { readFileSync, writeFileSync, renameSync, copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from './paths.js'
import { fullCloseTrades, tradeNet } from './trade-stats.js'

const POLICY_FILE = () => join(stateDir(), 'adaptive-policy.json')
const CONFIG_FILE = () => join(stateDir(), 'config.json')
const WEIGHT_MIN = 0.65
const WEIGHT_MAX = 1.8
const STOP_MULT = [0.75, 1, 1.25, 1.5, 2]
const TARGET_R = [1, 1.5, 2, 2.5, 3]
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const round = (v, d = 4) => Number(Number(v).toFixed(d))

function readJson(file, fallback) { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback } }
function writeJson(file, value) {
  try {
    const tmp = file + '.tmp'
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n')
    renameSync(tmp, file)
    return true
  } catch { return false }
}
function tradeId(t) { return String(t?.id ?? `${t?.key ?? '?'}|${t?.closedAt ?? t?.at ?? 0}`) }
function emptyPolicy() {
  return {
    schema: 'd01-adaptive-policy/v1', updatedAt: null, steps: 0, source: 'paper-shadow-500U',
    processed: [], weights: {}, tuning: null, counterfactual: { agg: {}, grid: [], best: null },
    history: [], stats: { trades: 0, wins: 0, losses: 0, net: 0 }, bounds: { weightMin: WEIGHT_MIN, weightMax: WEIGHT_MAX, stopMult: STOP_MULT, targetR: TARGET_R },
  }
}

export function adaptivePolicyPath() { return POLICY_FILE() }

/** Pure-ish core used by tests: applies pending trades to config + policy objects. */
export function learnFromTradesInMemory({ fullTrades = [], config, policy, now = Date.now(), source = 'paper-shadow-500U', maxTrades = 0 } = {}) {
  const out = { processed: 0, weightsChanged: [], history: [], tuningChanged: false, errors: [] }
  if (!config || typeof config !== 'object') return out
  const p = policy || emptyPolicy()
  p.processed = Array.isArray(p.processed) ? p.processed : []
  p.weights = p.weights && typeof p.weights === 'object' ? p.weights : {}
  p.history = Array.isArray(p.history) ? p.history : []
  p.counterfactual = p.counterfactual && typeof p.counterfactual === 'object' ? p.counterfactual : { agg: {}, grid: [], best: null }
  p.counterfactual.agg = p.counterfactual.agg && typeof p.counterfactual.agg === 'object' ? p.counterfactual.agg : {}
  p.stats = p.stats && typeof p.stats === 'object' ? p.stats : { trades: 0, wins: 0, losses: 0, net: 0 }
  const seen = new Set(p.processed)
  let pending = fullCloseTrades(fullTrades).filter(t => t && !seen.has(tradeId(t))).sort((a, b) => Number(a.closedAt ?? a.at ?? 0) - Number(b.closedAt ?? b.at ?? 0))
  if (maxTrades > 0) pending = pending.slice(0, maxTrades)
  if (!pending.length) return out
  config.strategies = config.strategies && typeof config.strategies === 'object' ? config.strategies : {}
  config.strategies.weights = config.strategies.weights && typeof config.strategies.weights === 'object' ? config.strategies.weights : {}
  const weights = config.strategies.weights
  const knownIds = Object.keys(weights)
  let steps = Number(p.steps || 0)
  let tuning = p.tuning && typeof p.tuning === 'object' ? { ...p.tuning } : null
  if (!tuning) tuning = { stopAtrMult: Number(config.trendAlign?.stopAtrMult ?? 1.5), target1R: Number(config.trendAlign?.target1R ?? 2.0), target2R: Number(config.trendAlign?.target2R ?? 3.0) }

  for (const t of pending) {
    const id = tradeId(t)
    const net = tradeNet(t)
    steps += 1
    const stepLr = 0.13 / Math.sqrt(1 + steps / 30)
    // ---- 1) attribution-weighted strategy-weight gradient -------------------
    let items = (t.attribution?.items ?? []).filter(it => it && it.id && it.classic !== false)
    if (!items.length) {
      items = (t.contributions ?? []).filter(c => c && c.id && Number(c.direction) !== 0 && Number(c.alignedWithFinal) !== 0)
        .map(c => ({ id: c.id, alignedWithTrade: Number(c.alignedWithFinal), strength: Math.abs(Number(c.strength ?? 0.3)) || 0.3, classic: true }))
    }
    // fallback: strategyIds with no attribution -> neutral tiny update on first
    if (!items.length && Array.isArray(t.strategyIds)) items = t.strategyIds.filter(x => weights[x] != null).map(x => ({ id: x, alignedWithTrade: 1, strength: 0.3, classic: true }))
    const sumAbs = items.reduce((s, it) => s + Math.max(0.05, Math.abs(Number(it.strength ?? 0.3))), 0) || 1
    const norm = clamp(net / Math.max(0.25, Math.abs(Number(t.notional ?? 0)) * 0.002), -2, 2)
    // gentle pull toward 1.0 for every known strategy, then evidence update
    for (const wid of knownIds) weights[wid] = round(clamp(Number(weights[wid]) + (1 - Number(weights[wid])) * 0.012, WEIGHT_MIN, WEIGHT_MAX))
    const updates = []
    for (const item of items) {
      const wid = String(item.id)
      if (!knownIds.includes(wid)) continue
      const aligned = Number(item.alignedWithTrade ?? item.aligned ?? 1) || 1
      const share = Math.max(0.05, Math.abs(Number(item.strength ?? 0.3))) / sumAbs
      // cap a single trade's contribution to the weight; sign follows realized PnL,
      // so a loss decreases the strategies that backed it and a win increases them.
      const delta = clamp(norm * aligned, -2, 2) * share * stepLr
      const before = Number(weights[wid])
      const after = round(clamp(before + delta, WEIGHT_MIN, WEIGHT_MAX))
      weights[wid] = after
      const ws = p.weights[wid] || { samples: 0, wins: 0, losses: 0, net: 0, delta: 0 }
      ws.samples = Number(ws.samples || 0) + 1
      if (net > 0) ws.wins = Number(ws.wins || 0) + 1
      else if (net < 0) ws.losses = Number(ws.losses || 0) + 1
      ws.net = round(Number(ws.net || 0) + net, 4)
      ws.delta = round(Number(ws.delta || 0) + (after - before), 5)
      ws.value = after
      ws.at = new Date(now).toISOString()
      p.weights[wid] = ws
      updates.push({ id: wid, before: round(before), after, delta: round(after - before, 5), aligned, share: round(share, 3), norm: round(norm, 3) })
    }
    if (updates.length) out.weightsChanged.push(...updates.map(u => u.id))
    // ---- 2) counterfactual stop/target evidence -----------------------------
    let cfBest = null
    const cells = t.counterfactual?.cells
    if (Array.isArray(cells) && cells.length) {
      for (const cell of cells) {
        const sm = Number(cell.stopMult), tr = Number(cell.targetR), cnet = Number(cell.net)
        if (!Number.isFinite(sm) || !Number.isFinite(tr) || !Number.isFinite(cnet)) continue
        const key = `${sm}|${tr}`
        const a = p.counterfactual.agg[key] || { stopMult: sm, targetR: tr, n: 0, netSum: 0 }
        a.n = Number(a.n || 0) + 1
        a.netSum = round(Number(a.netSum || 0) + cnet, 4)
        p.counterfactual.agg[key] = a
      }
      cfBest = t.counterfactual.best || null
    }
    // ---- 3) bookkeeping -----------------------------------------------------
    p.stats.trades = Number(p.stats.trades || 0) + 1
    if (net > 0) p.stats.wins = Number(p.stats.wins || 0) + 1
    else if (net < 0) p.stats.losses = Number(p.stats.losses || 0) + 1
    p.stats.net = round(Number(p.stats.net || 0) + net, 4)
    const entry = {
      at: new Date(now).toISOString(), step: steps, tradeId: id, source,
      key: t.key ?? null, side: t.side ?? null, pnl: round(net), reason: t.reason ?? null, regime: t.regime ?? null,
      updates, cfBest: cfBest ? { stopMult: cfBest.stopMult, targetR: cfBest.targetR, net: cfBest.net, hit: cfBest.hit ?? null } : null,
      weightsSnapshot: Object.fromEntries(Object.entries(weights).map(([k, v]) => [k, round(v)])),
    }
    p.history.push(entry)
    out.history.push(entry)
    seen.add(id); out.processed += 1
  }

  // ---- 4) infer stop/target multiples from the cumulative counterfactual grid
  const grid = Object.values(p.counterfactual.agg).map(a => ({ stopMult: a.stopMult, targetR: a.targetR, n: a.n, avgNet: a.n ? round(a.netSum / a.n) : null, netSum: round(a.netSum, 4) }))
    .filter(g => g.n >= 1 && g.avgNet != null)
  p.counterfactual.grid = grid
  const eligible = grid.filter(g => g.n >= 5).sort((a, b) => b.avgNet - a.avgNet)
  const best = eligible[0] || null
  p.counterfactual.best = best
  let tuningChanged = false
  if (best && best.n >= 5) {
    const curStop = Number(tuning.stopAtrMult ?? config.trendAlign?.stopAtrMult ?? 1.5)
    const curT1 = Number(tuning.target1R ?? config.trendAlign?.target1R ?? 2.0)
    const curT2 = Number(tuning.target2R ?? config.trendAlign?.target2R ?? 3.0)
    // closest evaluated cell to the currently applied parameters
    const curCells = grid.filter(g => g.n >= 3).sort((a, b) => Math.abs(a.stopMult - curStop) + Math.abs(a.targetR - curT1) - (Math.abs(b.stopMult - curStop) + Math.abs(b.targetR - curT1)))
    const cur = curCells[0] || null
    if (cur && best.avgNet > cur.avgNet + 0.02) {
      const alpha = 0.25
      const nextStop = round(clamp(curStop + (best.stopMult - curStop) * alpha, 0.75, 2.5), 2)
      const nextT1 = round(clamp(curT1 + (best.targetR - curT1) * alpha, 1.0, 3.5), 2)
      const nextT2 = round(clamp(Math.max(nextT1, curT2 + (nextT1 - curT1) * 1.5), nextT1, 5.0), 2)
      if (Math.abs(nextStop - curStop) >= 0.01 || Math.abs(nextT1 - curT1) >= 0.01 || Math.abs(nextT2 - curT2) >= 0.01) {
        tuning = { stopAtrMult: nextStop, target1R: nextT1, target2R: nextT2, basedOn: { stopMult: best.stopMult, targetR: best.targetR, avgNet: best.avgNet, n: best.n, currentAvgNet: cur.avgNet }, at: new Date(now).toISOString() }
        tuningChanged = true
        out.tuningChanged = true
      }
    }
  }
  if (tuning) {
    p.tuning = tuning
    config.trendAlign = config.trendAlign && typeof config.trendAlign === 'object' ? config.trendAlign : {}
    if (tuningChanged || config.trendAlign.stopAtrMult == null) {
      config.trendAlign.stopAtrMult = Number(tuning.stopAtrMult)
      config.trendAlign.target1R = Number(tuning.target1R)
      config.trendAlign.target2R = Number(tuning.target2R)
      config.trendAlign.adaptiveAt = new Date(now).toISOString()
    }
  }
  // latest successful snapshot for the view
  p.steps = steps
  p.updatedAt = new Date(now).toISOString()
  p.source = source
  p.processed = [...seen].slice(-2000)
  p.history = p.history.slice(-80)
  return out
}

/** Apply learning for the 500U paper shadow ledger; persists config + policy. */
export function applyAdaptiveLearning({ trades = [], source = 'paper-shadow-500U', now = Date.now(), maxTrades = 0 } = {}) {
  const config = readJson(CONFIG_FILE(), null)
  if (!config) return { ok: false, error: 'config.json not readable' }
  const before = JSON.stringify({ weights: config.strategies?.weights ?? {}, trendAlign: config.trendAlign ?? {} })
  const policy = readJson(POLICY_FILE(), null) || emptyPolicy()
  const out = learnFromTradesInMemory({ fullTrades: trades, config, policy, now, source, maxTrades })
  if (!out.processed) return { ok: true, processed: 0, steps: policy.steps || 0, tuning: policy.tuning || null, best: policy.counterfactual?.best || null }
  try { if (existsSync(CONFIG_FILE())) copyFileSync(CONFIG_FILE(), join(stateDir(), 'config.adaptive-prev.json')) } catch { /* best effort */ }
  const configSaved = writeJson(CONFIG_FILE(), config)
  const policySaved = writeJson(POLICY_FILE(), policy)
  const after = JSON.stringify({ weights: config.strategies?.weights ?? {}, trendAlign: config.trendAlign ?? {} })
  return {
    ok: configSaved && policySaved, processed: out.processed, steps: policy.steps,
    weightsChanged: [...new Set(out.weightsChanged)], changed: before !== after,
    tuning: policy.tuning || null, tuningChanged: out.tuningChanged, best: policy.counterfactual?.best || null,
    last: out.history[out.history.length - 1] || null, errors: out.errors,
  }
}

/** For /learning/adaptive + self-evolution UI. */
export function adaptivePolicyView() {
  const p = readJson(POLICY_FILE(), null) || emptyPolicy()
  const config = readJson(CONFIG_FILE(), {}) || {}
  const grid = Array.isArray(p.counterfactual?.grid) ? p.counterfactual.grid : []
  return {
    ok: true, updatedAt: p.updatedAt ?? null, steps: Number(p.steps || 0), source: p.source || 'paper-shadow-500U',
    bounds: p.bounds || { weightMin: WEIGHT_MIN, weightMax: WEIGHT_MAX },
    weights: p.weights || {}, activeWeights: config.strategies?.weights ?? {},
    tuning: p.tuning || null, activeTrendAlign: { stopAtrMult: config.trendAlign?.stopAtrMult ?? null, target1R: config.trendAlign?.target1R ?? null, target2R: config.trendAlign?.target2R ?? null },
    counterfactual: {
      best: p.counterfactual?.best ?? null,
      grid: grid.slice().sort((a, b) => (b.avgNet ?? -Infinity) - (a.avgNet ?? -Infinity)).slice(0, 25),
      totalCells: grid.length,
    },
    stats: p.stats || { trades: 0, wins: 0, losses: 0, net: 0 },
    history: (Array.isArray(p.history) ? p.history : []).slice(-10).reverse(),
    note: '仅用 500U paper shadow 的完整回合学习；权重与止损/止盈参数写入共享 config，未来实盘（约500U）直接生效；不使用 5U 实盘调试单学习。',
  }
}

export default { applyAdaptiveLearning, adaptivePolicyView, learnFromTradesInMemory, adaptivePolicyPath }
