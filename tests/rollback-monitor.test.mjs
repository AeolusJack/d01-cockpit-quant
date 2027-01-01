import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { evaluateClassicRollback, evaluateOneRollback } from '../scripts/rollback-rules.mjs'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')
const iso = ms => new Date(ms).toISOString()

test('classic rollback decision: collects until N trades / hours; rolls back only on significant post-champion deterioration or drawdown threshold; holds when fine', () => {
  const now = Date.parse('2026-12-19T14:00:00Z')
  const promotedAt = iso(now - 3 * 3600000)
  const no = evaluateClassicRollback({ promotedAt: null, now, post: { n: 0 }, pre: { n: 0 } })
  assert.equal(no.action, 'hold'); assert.equal(no.status, 'no_champion')
  const collecting = evaluateClassicRollback({ promotedAt: iso(now - 1 * 3600000), now, post: { n: 2, winRate: 0, avgPnl: -1 }, pre: { n: 10, winRate: 0.6, avgPnl: 0.3 } })
  assert.equal(collecting.action, 'hold'); assert.equal(collecting.status, 'collecting')
  const bad = evaluateClassicRollback({ promotedAt, now, post: { n: 7, winRate: 0.2857, avgPnl: -0.12, sumPnl: -0.84 }, pre: { n: 10, winRate: 0.6, avgPnl: 0.3 }, drawdownPct: 1.5 })
  assert.equal(bad.action, 'rollback'); assert.equal(bad.status, 'rolled_back'); assert.match(bad.reason, /显著差于父代/)
  const dd = evaluateClassicRollback({ promotedAt, now, post: { n: 1, winRate: 0, avgPnl: -0.5 }, pre: { n: 10, winRate: 0.6, avgPnl: 0.3 }, drawdownPct: 6.2 })
  assert.equal(dd.action, 'rollback'); assert.match(dd.reason, /回撤 6\.20% ≥ 阈值 6%/)
  const good = evaluateClassicRollback({ promotedAt, now, post: { n: 7, winRate: 0.5714, avgPnl: 0.1, sumPnl: 0.7 }, pre: { n: 10, winRate: 0.6, avgPnl: 0.3 }, drawdownPct: 1.5 })
  assert.equal(good.action, 'hold'); assert.equal(good.status, 'holding')
})

test('ONE rollback decision: collects until enough matured outcomes; rolls back when post-activation outcomes degrade vs previousActive; holds when stable', () => {
  const now = Date.parse('2026-12-19T18:00:00Z')
  const active = { version: 'one-r5', activatedAt: iso(now - 5 * 3600000), previousActive: { version: 'one-r4', metrics: { overallAcc: 0.55, highConfAcc: 0.56, netMean: 0.0002 } } }
  const collecting = evaluateOneRollback({ active, outcomes: [], now })
  assert.equal(collecting.action, 'hold'); assert.equal(collecting.status, 'collecting')
  const make = (version, closedAt, n, correctRate, net) => Array.from({ length: n }, (_, i) => ({ version, closedAt: iso(closedAt + i * 60000), highConf: true, correct: i < Math.round(n * correctRate), net }))
  const old = make('one-r4', now - 10 * 3600000, 30, 0.9, 0.002) // should be ignored (old version)
  const bad = [...old, ...make('one-r5', now - 4 * 3600000, 35, 0.45, -0.002)]
  const rb = evaluateOneRollback({ active, outcomes: bad, now })
  assert.equal(rb.action, 'rollback'); assert.equal(rb.post.n, 35); assert.match(rb.reason, /显著差于上一版/)
  const good = [...old, ...make('one-r5', now - 4 * 3600000, 35, 0.57, 0.0003)]
  const hold = evaluateOneRollback({ active, outcomes: good, now })
  assert.equal(hold.action, 'hold'); assert.equal(hold.status, 'holding')
})

test('rollback execution: classic champion is restored to parent weights/tuning, marked rolled_back + trace + history; ONE rollback calls injected rollback API and records reason', async () => {
  const root = mkdtempSync(join(tmpdir(), 'one-rollback-'))
  const state = join(root, 'state'); mkdirSync(state, { recursive: true })
  const now = Date.parse('2026-12-19T14:00:00Z'); const promoted = now - 3 * 3600000
  const parent = { weights: { trend: 1.6, breakout: 1.6, reversion: 1.6, shock: 1.6, funding: 1.6, event: 1.6, capital: 1.6, antiQuant: 1.6, chan: 1.6 }, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 } }
  writeFileSync(join(state, 'config.json'), JSON.stringify({ strategies: { ...parent, weights: { ...parent.weights, trend: 1.58, capital: 1.55 }, tuning: { stopMultiple: 1.23, targetMultiple: 1.91 } } }))
  writeFileSync(join(state, 'strategy-candidates.json'), JSON.stringify([{ id: 'cand_champ', status: 'champion', promotedAt: iso(promoted), parent, weights: { ...parent.weights }, tuning: { stopMultiple: 1.23, targetMultiple: 1.91 } }]))
  const pre = Array.from({ length: 10 }, (_, i) => ({ at: promoted - (20 - i) * 60000, pnl: i < 6 ? 0.4 : -0.1 }))
  const post = Array.from({ length: 7 }, (_, i) => ({ at: promoted + (i + 1) * 60000, pnl: i < 2 ? 0.2 : -0.2 }))
  writeFileSync(join(state, 'autotrain.json'), JSON.stringify({ capitalUsd: 500, journal: [...pre, ...post] }))
  // no ONE active → one monitor reports no_active; classic should roll back.
  // paths.js treats D01_STATE_DIR as the project state ROOT (then appends
  // /state); strategy-evolve's older FILE constants append directly. In the
  // real app D01_STATE_DIR is unset (defaults agree). For this temp test set the
  // root so config.js/saveTrace target <root>/state as the monitor expects.
  process.env.D01_STATE_DIR = root
  try {
    const mod = await import('../scripts/rollback-monitor.mjs?rollback-test=1')
    const out = await mod.runRollbackMonitor({ stateRoot: root, now, rollbackOne: async () => ({ ok: true, rolledBackTo: 'r3' }) })
    assert.equal(out.classic.action, 'rollback')
    assert.equal(out.classic.status, 'rolled_back')
    assert.equal(out.classic.rollback.ok, true)
    const cfg = JSON.parse(readFileSync(join(state, 'config.json'), 'utf8'))
    assert.deepEqual(cfg.strategies.tuning, parent.tuning)
    assert.deepEqual(cfg.strategies.weights, parent.weights)
    const cands = JSON.parse(readFileSync(join(state, 'strategy-candidates.json'), 'utf8'))
    assert.equal(cands.find(c => c.id === 'cand_champ').status, 'rolled_back')
    assert.match(cands.find(c => c.id === 'cand_champ').rollbackReason, /自动回滚/)
    const mon = JSON.parse(readFileSync(join(state, 'rollback-monitor.json'), 'utf8'))
    assert.equal(mon.classic.status, 'rolled_back')
    assert.ok(mon.history.some(h => h.kind === 'classic' && h.action === 'rollback'))
    // ONE rollback path in the same monitor: fresh active with degraded post outcomes.
    const active = { version: 'one-r5', activatedAt: iso(now - 5 * 3600000), previousActive: { version: 'one-r4', metrics: { overallAcc: 0.55, highConfAcc: 0.56, netMean: 0.0002 } } }
    mkdirSync(join(state, 'yuanxi', 'one'), { recursive: true })
    mkdirSync(join(state, 'yuanxi', 'macro', 'live'), { recursive: true })
    writeFileSync(join(state, 'yuanxi', 'one', 'active.json'), JSON.stringify(active))
    const outcomes = Array.from({ length: 35 }, (_, i) => ({ version: 'one-r5', closedAt: iso(now - 4 * 3600000 + i * 60000), highConf: true, correct: i < 16, net: -0.002 }))
    writeFileSync(join(state, 'yuanxi', 'macro', 'live', 'outcomes.jsonl'), outcomes.map(x => JSON.stringify(x)).join('\n') + '\n')
    const calls = []
    const out2 = await mod.runRollbackMonitor({ stateRoot: root, now, rollbackOne: async ({ stateRoot }) => { calls.push(stateRoot); return { ok: true, rolledBackTo: 'one-r4' } } })
    assert.equal(out2.one.action, 'rollback'); assert.equal(out2.one.status, 'rolled_back')
    assert.equal(calls.length, 1); assert.equal(calls[0], root)
    assert.match(out2.one.reason, /已回滚到 one-r4/)
    assert.ok(out2.history.some(h => h.kind === 'one' && h.action === 'rollback'))
  } finally { delete process.env.D01_STATE_DIR; try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } }
})

test('rollback wiring: scheduler + endpoints + self-evolution events + UI card', () => {
  const index = read('../packages/d01-quant/index.js')
  assert.match(index, /import \{ runRollbackMonitor, rollbackStatus \} from '\.\.\/\.\.\/scripts\/rollback-monitor\.mjs'/)
  assert.match(index, /endpoint\('evolution\/rollback'/)
  assert.match(index, /endpoint\('evolution\/rollback\/tick'/)
  assert.match(index, /await runRollbackMonitor\(\{ stateRoot: stateRoot\(\), now: Date\.now\(\) \}\)/)
  assert.match(index, /ctx\.logger\?\.warn\?\.\(`\[d01-quant\] rollback monitor failed/)
  const se = read('../scripts/self-evolve.mjs')
  assert.match(se, /readJson\(join\(p\.stateRoot, 'state', 'rollback-monitor\.json'\), null\)/)
  assert.match(se, /kind: 'rollback'/)
  assert.match(se, /回滚监控：经典/)
  const client = read('../packages/d01-quant/client.js')
  assert.match(client, /'data-rollback-monitor': 'true'/)
  assert.match(client, /自动回滚监控/)
})
