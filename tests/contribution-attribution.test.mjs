import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildDecisionContributions, contributorIds, computeTradeAttribution, summarizeContributionAttribution } from '../packages/d01-quant/quant/attribution.js'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('decision contributions: real nonzero classic contributors only, model leg added when valid, zero-direction strategies not attributed; trendAlign fallback leg', () => {
  const raw = [
    { id: 'trend', direction: 1, strength: 0.8, weight: 1.6, score: 1.28 },
    { id: 'breakout', direction: 0, strength: 0.15, weight: 1.2, score: 0 },
    { id: 'capital', direction: 1, strength: 0.69, weight: 1.36, score: 0.94 },
    { id: 'shock', direction: -1, strength: 0.5, weight: 0.48, score: -0.24 },
    { id: 'yuanshi', direction: -1, strength: 0.65, weight: 1, score: -0.65 },
  ]
  const c = buildDecisionContributions({ rawContributions: raw, classicLeg: { direction: 'long', conviction: 0.69 }, modelLeg: { direction: 'short', conviction: 0.65 }, ensemble: { weights: { classicWeight: 0.4, modelWeight: 0.6 } }, finalDirection: 'long' })
  assert.deepEqual(contributorIds(c), ['trend', 'capital', 'shock', 'yuanshi'])
  const trend = c.find(x => x.id === 'trend'); assert.equal(trend.direction, 1); assert.equal(trend.alignedWithFinal, 1)
  const shock = c.find(x => x.id === 'shock'); assert.equal(shock.direction, -1); assert.equal(shock.alignedWithFinal, -1)
  const yx = c.find(x => x.id === 'yuanshi'); assert.equal(yx.direction, -1, 'model leg is short while final is long'); assert.equal(yx.weight, 0.6); assert.equal(yx.primary, true)
  assert.equal(c.find(x => x.id === 'breakout').direction, 0, 'zero-direction strategy is kept for audit but contributes nothing')
  assert.ok(!contributorIds(c).includes('breakout'), 'direction=0 strategy is not a contributor')
  const trendOnly = buildDecisionContributions({ rawContributions: raw.map(x => ({ ...x, direction: 0 })), classicLeg: { direction: 'long', conviction: 0.55 }, modelLeg: null, ensemble: { weights: { classicWeight: 0.6, modelWeight: 0.4 } }, finalDirection: 'long' })
  assert.ok(trendOnly.some(x => x.id === 'trendAlign' && x.direction === 1), 'trend-align-only trade still names its real decision leg')
  assert.deepEqual(contributorIds(trendOnly), [])
})

test('trade attribution: contribution direction × trade side × realized return; aligned/opposed and pnl sign are scored correctly', () => {
  const contribs = [
    { id: 'trend', direction: 1, strength: 0.8, weight: 1.6, score: 1.28 },
    { id: 'shock', direction: -1, strength: 0.5, weight: 0.48, score: -0.24 },
    { id: 'breakout', direction: 0, strength: 0.15, weight: 1.2, score: 0 },
  ]
  const win = computeTradeAttribution({ contributions: contribs, side: 'long', pnl: 1.0, notional: 10 })
  assert.equal(win.basis, 'contribution_direction_vs_realized_pnl')
  assert.equal(win.baseReturn, 0.1)
  const tw = win.items.find(x => x.id === 'trend'); assert.equal(tw.aligned, 1); assert.equal(tw.alignedReturn, 0.1); assert.equal(tw.alignedWithTrade, 1)
  const sw = win.items.find(x => x.id === 'shock'); assert.equal(sw.aligned, -1); assert.equal(sw.alignedReturn, -0.1); assert.equal(sw.alignedWithTrade, -1)
  assert.equal(win.items.find(x => x.id === 'breakout'), undefined)
  // A short trade that loses: a strategy that was short (same as trade) is penalised; a long-contributed strategy (opposite) was actually right.
  const loss = computeTradeAttribution({ contributions: [{ id: 'trend', direction: 1 }, { id: 'shock', direction: -1 }], side: 'short', pnl: -0.5, notional: 10 })
  assert.equal(loss.items.find(x => x.id === 'trend').aligned, 1)
  assert.ok(loss.items.find(x => x.id === 'trend').alignedReturn > 0)
  assert.equal(loss.items.find(x => x.id === 'shock').aligned, -1)
  assert.ok(loss.items.find(x => x.id === 'shock').alignedReturn < 0)
  const flat = computeTradeAttribution({ contributions: contribs, side: 'long', pnl: 0, notional: 10 })
  assert.equal(flat.items[0].aligned, 0)
})

test('summary + evolution: relative contribution performance produces differentiated weight moves (winners up, opposite-direction losers down), not a common scaling', async () => {
  const rows = []
  for (let i = 0; i < 20; i++) {
    rows.push({ side: 'long', pnl: i === 19 ? -1 : 1, notional: 10, contributions: [{ id: 'trend', direction: 1 }, { id: 'reversion', direction: -1 }, { id: 'capital', direction: 1 }] })
  }
  const sum = summarizeContributionAttribution(rows)
  assert.equal(sum.basis, 'contribution_direction_vs_realized_pnl')
  assert.equal(sum.rowsWithContrib, 20)
  assert.ok(sum.strategies.trend.relativeReturn > 0)
  assert.ok(sum.strategies.reversion.relativeReturn < 0)
  assert.ok(sum.strategies.trend.alignedRate > sum.strategies.reversion.alignedRate)

  const root = mkdtempSync(join(tmpdir(), 'one-attrib-'))
  const state = join(root, 'state')
  mkdirSync(state, { recursive: true })
  writeFileSync(join(state, 'config.json'), JSON.stringify({ strategies: { weights: { trend: 1.6, breakout: 1.6, reversion: 1.6, shock: 1.6, funding: 1.6, event: 1.6, capital: 1.6, antiQuant: 1.6, chan: 1.6 }, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 } } }))
  writeFileSync(join(state, 'strategy-candidates.json'), '[]')
  writeFileSync(join(state, 'strategy-profiles.json'), JSON.stringify({ weights: {}, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 }, library: [] }))
  process.env.D01_STATE_DIR = state
  try {
    const mod = await import('../packages/d01-quant/quant/world/strategy-evolve.js?attrib-test=1')
    const res = mod.evolveFromJournal({ journal: rows })
    assert.ok(res.candidate, 'candidate created')
    const c = res.candidate
    assert.equal(c.meta.attribution.basis, 'contribution_direction_vs_realized_pnl')
    assert.equal(c.meta.attribution.rowsWithContributions, 20)
    const trend = c.changes.find(x => x.id === 'trend')
    const rev = c.changes.find(x => x.id === 'reversion')
    assert.ok(trend && rev, 'differentiated changes exist for trend and reversion')
    assert.ok(c.changes.length <= 2, 'at most one strongest up + one strongest down per candidate')
    assert.match(c.reason, /最多 1 上调 \+ 1 下调/) 
    assert.ok(trend.after > trend.before, 'aligned winner trend gets a higher weight')
    assert.ok(rev.after < rev.before, 'opposed loser reversion gets a lower weight')
    assert.equal(trend.basis, 'contribution_direction_vs_realized_pnl')
    assert.notEqual(trend.after / trend.before, rev.after / rev.before, 'not a common scaling factor')
    assert.ok(c.changes.every(x => x.before >= 0.65 && x.after <= 1.8))
    assert.ok(Array.isArray(c.tuningChanges) && c.tuningChanges.length >= 1, 'tuning deltas are recorded separately (not hidden as changes=[])')
    assert.ok(c.tuningChanges.every(x => x.kind === 'tuning' && x.before !== x.after && ['stopMultiple', 'targetMultiple'].includes(x.id)))
    assert.match(c.reason, /个 tuning 参数/)
  } finally { delete process.env.D01_STATE_DIR; try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } }
})

test('plumbing: engine → position/trade → journal → validation all carry real contributions; validation gate reports attribution coverage', () => {
  const engine = read('../packages/d01-quant/quant/engine.js')
  assert.match(engine, /import \{ buildDecisionContributions, contributorIds \} from '\.\/attribution\.js'/)
  assert.match(engine, /update\.contributions = builtContribs/)
  assert.match(engine, /update\.strategyIds = contributorIds\(builtContribs/)
  assert.match(engine, /contributions: builtContribs, classicDirection/)
  const paper = read('../packages/d01-quant/quant/paper.js')
  assert.match(paper, /computeTradeAttribution\(/)
  assert.match(paper, /contributions: Array\.isArray\(position\.contributions\) \? position\.contributions : \[\]/)
  assert.match(paper, /attribution: computeTradeAttribution\(/)
  assert.match(paper, /contributions: Array\.isArray\(update\.contributions\) \? update\.contributions : \[\]/)
  const autotrain = read('../packages/d01-quant/quant/autotrain.js')
  assert.match(autotrain, /attribution: trade\.attribution \?\? computeTradeAttribution\(/)
  const run = read('../packages/d01-quant/quant/paper-run.js')
  assert.match(run, /contributions: Array\.isArray\(combined\.contributions\)/)
  assert.match(run, /strategyIds: contributorIds\(combined\.contributions/)
  const se = read('../packages/d01-quant/quant/world/strategy-evolve.js')
  assert.match(se, /summarizeContributionAttribution\(rows\)/)
  assert.match(se, /contribution_direction_vs_realized_pnl/)
  assert.match(se, /MIN_CONTRIB_SAMPLE = 10/)
  assert.match(se, /not a common scaling|差异化|legacy_strategyIds_fallback/)
  const ce = read('../packages/d01-quant/quant/world/candidate-evaluation.js')
  assert.match(ce, /summarizeContributionAttribution\(normalTrades\)/)
  assert.match(ce, /attributionCoverage/)
  assert.match(ce, /attributionOk/)
  assert.match(ce, /coverage: attributionCoverage, tradesWithContributions/)
})
