/** 1.0.105: classic evolution transparency — active weights vs pending proposals + rejection. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'd01-classic-view-'))
process.on('exit', () => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
mkdirSync(join(root, 'state'), { recursive: true })
const weights = { trend: 1.6, breakout: 1.6, reversion: 1.6, shock: 1.6, funding: 1.6, event: 1.6, capital: 1.6, antiQuant: 1.6, chan: 1.6 }
writeFileSync(join(root, 'state', 'config.json'), JSON.stringify({ strategies: { weights, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 } } }))
writeFileSync(join(root, 'state', 'classic-evolve.json'), JSON.stringify({ at: '2026-12-20T08:19:52Z', checked: 60, verified: 0, promoted: 0, waiting: 2, note: 'waiting' }))
const older = '2026-12-19T20:00:00Z'; const newer = '2026-12-20T08:11:38Z'
const cands = [
  { id: 'cand_rejected_old', status: 'rejected', createdAt: older, sample: 200, weights, tuning: { stopMultiple: 1.22, targetMultiple: 1.89 }, validation: { passed: true }, robustness: { passed: false, auditedAt: '2026-12-20T00:20:00Z', meanNetDiff: -62.28, wins: 5, losses: 7, passRate: 0.25, permutationP: 0.705, bh05: 0, masterM: 73, reasons: ['均值差 -62.28U 不 > 0', '通过率 25% < 50%'] } },
  { id: 'cand_pending_new', status: 'candidate', createdAt: newer, sample: 200, weights: { ...weights, trend: 1.662, capital: 1.538 }, tuning: { stopMultiple: 1.22, targetMultiple: 1.89 }, parent: { tuning: { stopMultiple: 1.35, targetMultiple: 2.1 } }, changes: [{ id: 'trend', before: 1.6, after: 1.662, samples: 147 }, { id: 'capital', before: 1.6, after: 1.538, samples: 109 }], tuningChanges: [{ id: 'stopMultiple', before: 1.35, after: 1.22 }] },
  { id: 'cand_rolled', status: 'rolled_back', createdAt: '2026-12-19T12:00:00Z', sample: 9, weights, tuning: { stopMultiple: 1.23, targetMultiple: 1.91 } },
  { id: 'cand_insufficient', status: 'insufficient', createdAt: older, sample: 3, weights, tuning: { stopMultiple: 1.22, targetMultiple: 1.89 } },
]
writeFileSync(join(root, 'state', 'strategy-candidates.json'), JSON.stringify(cands))
writeFileSync(join(root, 'state', 'self-evolve.json'), JSON.stringify({ weights: { classicWeight: 0.42, modelWeight: 0.58 }, meta: { stepScale: 0.65 }, history: [] }))
const { selfEvolutionView } = await import('../scripts/self-evolve.mjs')

test('classic view exposes active weights, latest pending weight changes, last robustness rejection and honest counts', () => {
  const v = selfEvolutionView({ stateRoot: root, now: Date.parse('2026-12-20T08:30:00Z') })
  const c = v.classic
  assert.deepEqual(c.activeWeights, weights)
  assert.deepEqual(c.activeTuning, { stopMultiple: 1.35, targetMultiple: 2.1 })
  assert.equal(c.latestPending.id, 'cand_pending_new')
  assert.equal(c.latestPending.changes[0].after, 1.662)
  assert.equal(c.latestPending.changes[1].after, 1.538)
  assert.equal(c.latestPending.tuningChanges[0].after, 1.22)
  assert.equal(c.lastRejected.id, 'cand_rejected_old')
  assert.equal(c.lastRejected.meanNetDiff, -62.28)
  assert.equal(c.lastRejected.passRate, 0.25)
  assert.equal(c.lastRejected.permutationP, 0.705)
  assert.equal(c.lastRejected.bh05, 0)
  assert.equal(c.rolledBackCount, 1)
  assert.equal(c.counts.promoted, 0)
  assert.equal(c.counts.robustnessRejected, 1)
  assert.equal(c.counts.insufficient, 1)
  assert.equal(c.counts.rolledBack, 1)
  assert.equal(c.counts.rejected, 2)
  assert.match(c.note, /waiting/)
})

test('classic card UI explains active vs proposed weights and last rejection', () => {
  const ui = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
  assert.match(ui, /data-classic-active-weights/)
  assert.match(ui, /data-classic-latest-pending/)
  assert.match(ui, /data-classic-last-rejected/)
  assert.match(ui, /生效权重（Settings 所见）/)
  assert.match(ui, /候选权重只是提案；须先过 6h 前瞻窗口（≥8笔）\+ 12 窗口×滑点×稳健性审计；失败近失进挑战者池滚动复核/)
  assert.match(ui, /范围0\.65–1\.8；样本<10不调；最多1上调\+1下调/)
  assert.match(ui, /挑战者池 \$\{cls\.counts\?\.challengers \?\? 0\}/)
  const se = readFileSync(new URL('../scripts/self-evolve.mjs', import.meta.url), 'utf8')
  assert.match(se, /activeWeights, activeTuning, latestPending, lastRejected, rolledBackCount/)
})
