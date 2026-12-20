/** 1.0.106: classic candidate-quality fixes — evidence thresholds, top 1+1, 6h cooldown, 12h validation, decoupled 4h robustness grid. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'd01-quality106-'))
const state = join(root, 'state')
mkdirSync(state, { recursive: true })
// strategy-evolve.js (like other legacy classic modules) treats D01_STATE_DIR as the state dir itself.
process.env.D01_STATE_DIR = state
process.on('exit', () => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
const weights = { trend: 1.6, breakout: 1.6, reversion: 1.6, shock: 1.6, funding: 1.6, event: 1.6, capital: 1.6, antiQuant: 1.6, chan: 1.6 }
writeFileSync(join(state, 'strategy-profiles.json'), JSON.stringify({ weights: {}, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 }, library: [] }))
writeFileSync(join(state, 'config.json'), JSON.stringify({ strategies: { weights, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 } }, fees: { takerBps: 4, slippageBps: 2 }, training: {}, risk: {}, sizing: {}, margin: { leverage: 10 } }))
writeFileSync(join(state, 'strategy-candidates.json'), JSON.stringify([{ id: 'cand_recent_other', status: 'candidate', createdAt: new Date().toISOString(), sample: 100, weights: { ...weights, trend: 0.8, reversion: 1.8 }, tuning: { stopMultiple: 1.0, targetMultiple: 3.0 }, parent: { weights, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 } }, validation: null }]))
const mod = await import('../packages/d01-quant/quant/world/strategy-evolve.js?quality106=1')

test('candidate cooldown: one live candidate per 6h; a changed proposal inside the window returns the existing candidate', () => {
  const journal = Array.from({ length: 60 }, (_, i) => ({ pnl: 25, strategyIds: ['trend'], regime: 'trendUp', at: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() }))
  const res = mod.evolveFromJournal({ journal })
  assert.equal(res.skipped, 'candidate-cooldown-6h')
  assert.equal(res.candidate.id, 'cand_recent_other')
})

test('wiring: MIN_CONTRIB_SAMPLE=10, aligned>=50% for up, at most 1 up + 1 down, 12h/12 validation, robustness grid stays 4h', () => {
  const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')
  const se = read('../packages/d01-quant/quant/world/strategy-evolve.js')
  assert.match(se, /const MIN_CONTRIB_SAMPLE = 10/)
  assert.match(se, /rel > 0 && alignedRate >= 0\.5\) dir = 1/)
  assert.match(se, /rel < 0 \|\| alignedRate < 0\.45\) dir = -1/)
  assert.match(se, /filter\(a => a\.dir > 0\)\.sort\(\(a, b\) => b\.strength - a\.strength\)\.slice\(0, 1\)/)
  assert.match(se, /filter\(a => a\.dir < 0\)\.sort\(\(a, b\) => b\.strength - a\.strength\)\.slice\(0, 1\)/)
  assert.match(se, /const CANDIDATE_MIN_GAP_MS = 6 \* 3600000/)
  const ce = read('../packages/d01-quant/quant/world/candidate-evaluation.js')
  assert.match(ce, /version: 'forward-5m-basket-12h-v4'/)
  assert.match(ce, /forwardBars: 144,[\s\S]*?hours: 12,[\s\S]*?minTrades: 12/)
  assert.match(ce, /Validation is now 144 bars \//)
  assert.match(ce, /12h with minTrades 12/)
  const audit = read('../scripts/audit-classic-robustness.mjs')
  assert.match(audit, /const forwardBars = ROBUSTNESS_DEFAULTS\.forwardBars/)
  assert.match(audit, /const validationBars = evaluationPolicy\.warmup \+ evaluationPolicy\.forwardBars/)
  assert.match(audit, /const windowBars = meta\.isSelection \? validationBars : expectedBars/)
  assert.match(audit, /validateWindowRows\(rowsByKey\[key\], \{ from: meta\.from, expectedBars: windowBars, barMs \}\)/)
  assert.match(audit, /fetchAll\(validation\.end - 1, validationBars\)/)
  assert.match(audit, /minTrades: ROBUSTNESS_DEFAULTS\.minTrades/)
  assert.match(audit, /validationForwardBars: evaluationPolicy\.forwardBars, validationHours: evaluationPolicy\.hours, validationMinTrades: evaluationPolicy\.minTrades/)
})
