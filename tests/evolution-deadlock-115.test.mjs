/** 1.0.115: classic journaling/backfill + small-journal bootstrap + trial lane; ONE live-profile/pool deadlock fix. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-115-'))
process.env.D01_STATE_DIR = ROOT
const autotrain = await import('../packages/d01-quant/quant/autotrain.js')
const se = await import('../packages/d01-quant/quant/world/strategy-evolve.js')
const ladder = await import('../packages/d01-quant/quant/world/challenger-ladder.js')
const { gateCandidate, DEFAULT_ONE_GATE } = await import('../scripts/one-gate.mjs')
const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

const weights = { trend: 1.6, breakout: 1.6, reversion: 1.6, shock: 1.6, funding: 1.6, event: 1.6, capital: 1.6, antiQuant: 1.6, chan: 1.6 }
const tuning = { stopMultiple: 1.35, targetMultiple: 2.1 }

test('1.0.115 classic backfill: lost journal recovers from paper ledger trades; pre-run rows offset; small-journal candidate can be generated', () => {
  const now = Date.now()
  writeFileSync(join(ROOT, 'config.json'), JSON.stringify({ strategies: { weights, tuning }, fees: { takerBps: 4, slippageBps: 2 }, training: {}, risk: { maxPositions: 20, maxHeatPct: 25 }, sizing: {}, margin: { leverage: 5 } }))
  writeFileSync(join(ROOT, 'strategy-profiles.json'), JSON.stringify({ weights: {}, tuning, library: [] }))
  writeFileSync(join(ROOT, 'strategy-candidates.json'), '[]')
  writeFileSync(join(ROOT, 'autotrain.json'), JSON.stringify({ enabled: true, status: 'running', startEquity: 500, targetDays: 30, targetProfitPct: 8, minTrades: 30, maxDrawdownPct: 12, journal: [], journalOffset: 0, lastDecision: { at: new Date(now - 100000).toISOString(), action: 'start' } }))
  const contrib = [{ id: 'trend', direction: 1 }, { id: 'reversion', direction: -1 }, { id: 'capital', direction: 1 }]
  const trades = Array.from({ length: 6 }, (_, i) => ({ key: `T${i}USDT`, side: 'long', entry: 10, exit: i === 5 ? 9.5 : 10.5, qty: 1, pnl: i === 5 ? -0.5 : 0.5, closedAt: new Date(now - 300000 + i * 1000).toISOString(), contributions: contrib, strategyIds: ['trend'] }))
  const chk = autotrain.recordAutotrain({ equity: 500, closed: [], trades, openPositions: [], source: 'paper', adjustRisk: true })
  assert.equal(chk.journal?.length, 6, 'journal recovered from ledger')
  assert.equal(chk.journalOffset, 6, 'pre-run trades are offset (current run starts at 0)')
  assert.ok(chk.journalBackfilledAt, 'backfill timestamp')
  assert.ok(autotrain.autotrainStatus().strategyEvolution?.candidate || read(join(ROOT, 'strategy-candidates.json')) !== '[]', 'backfill triggered classic candidate generation')
  // 6 rows < old n>=10 floor; small-journal bootstrap still needs >=5 and scales the step down.
  const rows = Array.from({ length: 6 }, (_, i) => ({ pnl: i === 5 ? -1 : 1, side: 'long', notional: 10, regime: 'trendUp', at: new Date(now - 60000 + i).toISOString(), strategyIds: ['trend'], contributions: contrib }))
  writeFileSync(join(ROOT, 'strategy-candidates.json'), '[]')
  const res = se.evolveFromJournal({ journal: rows })
  assert.ok(res.candidate, 'candidate generated from a 6-trade journal (was no-op under fixed n>=10)')
  assert.ok(res.candidate.changes.some(c => c.id === 'trend' && c.after > c.before), 'aligned trend raised')
  assert.ok(res.candidate.changes.some(c => c.id === 'reversion' && c.after < c.before), 'opposed reversion cut')
  assert.equal(res.candidate.meta.attribution.minSamplePerStrategy, 5, 'small-journal floor scales to 5')
})

test('1.0.115 classic trial lane: two bounded near-miss audits (wins>losses, passRate>=40%, mean > -40U) can trial-promote; negative pooled still cannot', () => {
  const first = { passed: false, windows: 12, wins: 7, losses: 5, passCount: 5, passRate: 5 / 12, meanNetDiff: -20, totalNetDiff: -240 }
  const c = ladder.classicCumulative([first, first])
  assert.equal(c.promote, true)
  assert.equal(c.trial, true, 'near-miss pooled evidence is probationary trial, not full champion')
  assert.equal(c.trialPromising, true)
  const neg = { passed: false, windows: 12, wins: 4, losses: 8, passCount: 3, passRate: 0.25, meanNetDiff: -30, totalNetDiff: -360 }
  const n = ladder.classicCumulative([neg, neg])
  assert.equal(n.promote, false)
  assert.equal(n.trial, false)
  assert.equal(ladder.classicCumulative([first, { ...first, meanNetDiff: -60, totalNetDiff: -720 }]).promote, false, 'mean below -40U/window is not a trial near-miss')
  assert.equal(ladder.CLASSIC_POOL.trialMaxMeanLoss, -40)
})

test('1.0.115 ONE gate: live-profile floor accepts r206-like 49.65%/58.6%/+0.029%/+46.45% as non-blocking, rejects a real live-profile collapse', () => {
  const active = { metrics: { overallAcc: 0.526971, netMean: -0.00088502, highConfAcc: 0.532124 } }
  const cfg = { gate: { ...DEFAULT_ONE_GATE } }
  const base = {
    ok: true, testSamples: 10836, overallAcc: 0.501292, netMean: -0.00052141, highConfAcc: 0.528551, highConfSamples: 2049,
    baselines: { alwaysDown: { acc: 0.508121, netMean: -0.00116056 }, alwaysUp: { acc: 0.491879, netMean: -0.00203944 } },
    overallEdgeVsAlwaysDown: { delta: { acc: -0.006829 }, ci95: { acc: [-0.0233, 0.009] } },
    highConfEdgeVsAlwaysDown: { delta: { acc: 0.02 }, ci95: { acc: [0.005, 0.04] } },
    bias: { predLongShare: 0.897656, highConf: { longCount: 1957, shortCount: 92, longShare: 1957 / 2049, shortShare: 92 / 2049 } },
    testFolds: [{ fold: 'F1', highConfSamples: 900, highConfDeltaAcc: 0.02 }, { fold: 'F2', highConfSamples: 900, highConfDeltaAcc: 0.02 }],
    regimeBias: [{ family: 'trend4h', regime: 'trendUp', highConfSamples: 900, highConfDeltaAcc: 0.02 }, { family: 'trend4h', regime: 'trendDown', highConfSamples: 900, highConfDeltaAcc: 0.02 }],
    activeBaseline: { overallAcc: 0.50706, highConfAcc: 0.518946, netMean: -0.00333763, samples: 14448 },
  }
  const r206Live = { acc: 0.496512, highConfAcc: 0.58642, highConfSamples: 162, netMean: 0.00029143, hitRateAfterCost: 0.464535, samples: 1720 }
  const g = gateCandidate({ ...base, profiles: { '12h|1': r206Live } }, cfg, active)
  assert.equal(g.passed, false, 'full gate stays strict (overall CI / bias / fold still fail)')
  assert.equal(g.reasons.some(x => x.includes('实盘周期')), false, 'r206-like live profile is no longer a reason it is excluded from trial')
  const bad = gateCandidate({ ...base, profiles: { '12h|1': { ...r206Live, acc: 0.47, netMean: -0.004, hitRateAfterCost: 0.42 } } }, cfg, active)
  assert.ok(bad.reasons.some(x => x.includes('实盘周期')), 'real live-profile collapse still reported')
})

test('1.0.115 ONE pool: non-degenerate near-misses with liveProfileOk=false remain trial-eligible once watched; live-ok is preferred, not a hard deadlock', () => {
  const r206 = { version: 'one-r206', score: 0.55058, watchedRounds: 6, trialed: false, hardBlocked: false, liveProfileOk: false }
  const liveOk = { version: 'one-rX', score: 0.45, watchedRounds: 3, trialed: false, hardBlocked: false, liveProfileOk: true }
  assert.equal(ladder.onePickChallenger([r206]).version, 'one-r206', 'false liveProfileOk no longer blocks')
  assert.equal(ladder.onePickChallenger([r206, liveOk]).version, 'one-rX', 'a live-ok challenger is preferred')
  const trial = ladder.oneShouldTrial({ consecutiveRejects: 10, challengers: [r206] })
  assert.equal(trial.trial, true, 'watched non-degenerate near-miss can go on trial')
  assert.match(trial.reason, /试验性上线|回滚监控/)
  assert.equal(ladder.oneShouldTrial({ consecutiveRejects: 10, challengers: [{ ...r206, watchedRounds: 1 }] }).trial, false)
  assert.equal(ladder.oneShouldTrial({ consecutiveRejects: 10, challengers: [{ ...r206, trialed: true }] }).trial, false)
})

test('1.0.115 wiring: stop/manual closes journaled before autotrain disables; backfill/status label/ONE thresholds present', () => {
  const idx = read('packages/d01-quant/index.js')
  const at = read('packages/d01-quant/quant/autotrain.js')
  const seSrc = read('packages/d01-quant/quant/world/strategy-evolve.js')
  assert.match(at, /journalBackfilledAt/)
  assert.match(at, /backfilledJournal/)
  assert.match(idx, /function journalTrainingClosed\(closed = \[\]\)/)
  assert.match(idx, /if \(closedByStop\.length\) journalTrainingClosed\(closedByStop\)/)
  assert.match(idx, /journalTrainingClosed\(paperTrades\)/)
  // stopAutotrain must come after the close+journal block, not before
  assert.ok(idx.indexOf('if (closedByStop.length) journalTrainingClosed(closedByStop)') < idx.indexOf('const state = stopAutotrain(\'manual\')'))
  assert.match(seSrc, /minContribSample = Math\.min\(MIN_CONTRIB_SAMPLE, Math\.max\(5, Math\.ceil\(rows\.length \* 0\.6\)\)\)/)
  assert.match(seSrc, /result\.sample\) < Number\(evaluationPolicy\.minTrades\)\) \{\s*\n\s*candidate\.status = 'insufficient'/)
  const gate = read('scripts/one-gate.mjs')
  assert.match(gate, /minLiveProfileAcc: 0\.49/)
  assert.match(gate, /maxLiveProfileNetNeg: 0\.0015/)
})
