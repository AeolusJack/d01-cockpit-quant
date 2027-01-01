/** 1.0.107: challenger ladder — accumulation across windows, no one-shot death, trial promotion, anti-collapse floors. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLASSIC_POOL, classicAuditPromising, classicCumulative, ONE_POOL, oneChallengerAssessment, oneShouldTrial, onePickChallenger } from '../packages/d01-quant/quant/world/challenger-ladder.js'

const audit = (o = {}) => ({ passed: false, windows: 12, wins: 4, losses: 8, passCount: 4, passRate: 0.3333, meanNetDiff: -30, totalNetDiff: -360, ...o })

test('classic ladder: near-miss promised, blow-up not; pooled evidence promotes only when positive + wins>losses + passRate>=50%', () => {
  assert.equal(classicAuditPromising(audit()).promising, true)
  assert.equal(classicAuditPromising(audit({ wins: 5, passRate: 0.0833, passCount: 1 })).promising, false)
  assert.equal(classicAuditPromising(audit({ meanNetDiff: -250 })).promising, false)
  const first = audit({ wins: 5, losses: 7, passCount: 4, passRate: 0.3333, meanNetDiff: -40, totalNetDiff: -480 })
  const secondGood = audit({ wins: 8, losses: 4, passCount: 8, passRate: 0.6667, meanNetDiff: 140, totalNetDiff: 1680 })
  const c2 = classicCumulative([first, secondGood])
  assert.equal(c2.promote, true); assert.equal(c2.trial, true, 'pooled evidence is a trial, not a single-audit pass')
  assert.equal(c2.attempts, 2); assert.equal(c2.windows, 24); assert.ok(c2.meanNetDiff > 0); assert.ok(c2.wins > c2.losses); assert.ok(c2.passRate >= 0.5)
  const cNeg = classicCumulative([first, audit({ wins: 5, losses: 7, passCount: 3, passRate: 0.25, meanNetDiff: -20, totalNetDiff: -240 })])
  assert.equal(cNeg.promote, false); assert.equal(cNeg.exhausted, false)
  const cMax = classicCumulative([first, audit({ wins: 5, losses: 7, passCount: 3, passRate: 0.25, meanNetDiff: -20, totalNetDiff: -240 }), first, first])
  assert.equal(cMax.exhausted, true, 'maxAttempts → retire, never observe forever')
  const cPass = classicCumulative([audit({ passed: true, wins: 8, losses: 4, passCount: 7, passRate: 0.5833, meanNetDiff: 50, totalNetDiff: 600 })])
  assert.equal(cPass.promote, true); assert.equal(cPass.trial, false, 'single passing audit promotes normally')
})

test('ONE ladder: all-short candidate is hard-blocked; balanced near-miss enters pool; watched ≥2 rounds can go on trial', () => {
  const base = {
    ok: true, testSamples: 6000, overallAcc: 0.527, highConfAcc: 0.496, highConfSamples: 2100, netMean: -0.001,
    baselines: { alwaysUp: { acc: 0.54 }, alwaysDown: { acc: 0.522 } },
    overallEdgeVsAlwaysDown: { delta: { acc: 0.005 }, ci95: { acc: [0.001, 0.009] } },
    highConfEdgeVsAlwaysDown: { delta: { acc: 0.0 }, ci95: { acc: [0, 0] } },
    bias: { highConf: { longShare: 0.45, shortShare: 0.55, longCount: 900, shortCount: 1100, predLongShare: 0.48 }, predLongShare: 0.48 },
    activeBaseline: { overallAcc: 0.507, highConfAcc: 0.519 },
  }
  const gate = { passed: false, reasons: ['高置信准确率 49.60% < 50.0%', '高置信相对同批 alwaysDown 准确率增量 0.00pp < 0.10pp'] }
  const good = oneChallengerAssessment(gate, base)
  assert.equal(good.poolEligible, true); assert.equal(good.hardBlocked, false); assert.ok(good.score > 0)
  const hcCollapse = oneChallengerAssessment(gate, { ...base, bias: { highConf: { longShare: 0, shortShare: 1, predLongShare: 0.48 }, predLongShare: 0.48 } })
  assert.equal(hcCollapse.poolEligible, true, 'highConf-only collapse with strong overall/active edge is pool-eligible for a capped trial')
  assert.ok(hcCollapse.softFlags.includes('highConf-direction-collapse'))
  const allShort = oneChallengerAssessment(gate, { ...base, bias: { highConf: { longShare: 0, shortShare: 1, predLongShare: 0.0 }, predLongShare: 0.0 } })
  assert.equal(allShort.poolEligible, false); assert.equal(allShort.hardBlocked, true); assert.ok(allShort.hard.includes('overall-direction-collapse'))
  const terrible = oneChallengerAssessment(gate, { ...base, overallAcc: 0.46, highConfAcc: 0.43 })
  assert.equal(terrible.poolEligible, false); assert.equal(terrible.hardBlocked, true)
  const ch = [{ version: 'one-r99', score: 0.9, watchedRounds: 1, trialed: false, checkpoint: 'x.pt' }]
  assert.equal(oneShouldTrial({ consecutiveRejects: 4, challengers: ch }).trial, false, 'first sighting only watches')
  ch[0].watchedRounds = 2
  assert.equal(oneShouldTrial({ consecutiveRejects: 4, challengers: ch }).trial, true, 'watched two rounds → trial eligible')
  ch[0].trialed = true
  assert.equal(oneShouldTrial({ consecutiveRejects: 9, challengers: ch }).trial, false, 'trialed candidate is not retried forever')
  assert.equal(onePickChallenger([{ version: 'a', score: 0.1, watchedRounds: 1 }, { version: 'b', score: 0.9, watchedRounds: 2 }]).version, 'b')
  assert.equal(ONE_POOL.minHighConfAcc, 0.47)
})

test('fallback wiring: one-evolve passes classBalance/seedBase, keeps pool/trial; one_train accepts seed-base', () => {
  const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')
  const w = read('../scripts/one-evolve.mjs')
  assert.match(w, /oneChallengerAssessment/)
  assert.match(w, /oneShouldTrial/)
  assert.match(w, /challengers\.json/)
  assert.match(w, /--class-balance/)
  assert.match(w, /--seed-base/)
  assert.match(w, /TRIAL PROMOTED/)
  const g = read('../scripts/one-gate.mjs')
  assert.match(g, /classBalance, classWeightPower: cycle % 2 === 0 \? 0\.5 : 1\.0/)
  assert.match(g, /seedBase: 41 \+ \(\(stage \* 13 \+ 7\) % 89\)/)
  const py = readFileSync('C:/deepseek-harness/repos/Project-YUANSHI/tools/yuanshi_macro/fullmarket/one_train.py', 'utf8')
  assert.match(py, /--seed-base/); assert.match(py, /str\(args\.seed_base\)/)
})

test('classic pool integration: failed near-miss → challenger (not rejected); rolling audits accumulate → trial promotion; rollback-safe probation recorded', async () => {
  const root = mkdtempSync(join(tmpdir(), 'd01-ladder107-'))
  const state = join(root, 'state')
  mkdirSync(state, { recursive: true })
  process.env.D01_STATE_DIR = root
  process.on('exit', () => { try { rmSync(root, { recursive: true, force: true }) } catch {} })
  const weights = { trend: 1.6, breakout: 1.6, reversion: 1.6, shock: 1.6, funding: 1.6, event: 1.6, capital: 1.6, antiQuant: 1.6, chan: 1.6 }
  const tuning = { stopMultiple: 1.35, targetMultiple: 2.1 }
  writeFileSync(join(state, 'config.json'), JSON.stringify({ strategies: { weights, tuning }, fees: { takerBps: 4, slippageBps: 2 }, training: {}, risk: {}, sizing: {}, margin: { leverage: 10 } }))
  writeFileSync(join(root, 'strategy-profiles.json'), JSON.stringify({ weights: {}, tuning, library: [] }))
  writeFileSync(join(root, 'strategy-candidates.json'), JSON.stringify([]))
  writeFileSync(join(root, 'classic-evolve.json'), JSON.stringify({ at: null, checked: 0 }))
  const createdAt = new Date(Date.now() - 7 * 3600000).toISOString()
  const cand = { id: 'cand_pool107', status: 'candidate', createdAt, sample: 200, weights: { ...weights, shock: 1.65, capital: 1.55 }, tuning: { stopMultiple: 1.25, targetMultiple: 1.95 }, parent: { weights, tuning }, fees: { takerBps: 4, slippageBps: 2 }, changes: [], tuningChanges: [], validation: null }
  writeFileSync(join(root, 'strategy-candidates.json'), JSON.stringify([cand]))
  const { autoEvolveClassic } = await import('../packages/d01-quant/quant/classic-evolve.js?pool107=1')
  let auditN = 0
  const audits = [
    { passed: false, windows: 12, wins: 5, losses: 7, passCount: 4, passRate: 0.3333, meanNetDiff: -40, totalNetDiff: -480, reasons: ['均值差 -40U/窗 不 > 0'] },
    { passed: false, windows: 12, wins: 8, losses: 4, passCount: 8, passRate: 0.6667, meanNetDiff: 120, totalNetDiff: 1440, reasons: ['单次 p 未过'] },
  ]
  const read = () => JSON.parse(readFileSync(join(root, 'strategy-candidates.json'), 'utf8'))
  const verify = async id => { const rows = read(); const c = rows.find(x => x.id === id); c.validation = { independent: true, passed: true, artifactHash: undefined }; c.status = 'eligible'; writeFileSync(join(root, 'strategy-candidates.json'), JSON.stringify(rows)); return c.validation }
  const audit = async () => audits[Math.min(auditN++, audits.length - 1)]
  const out1 = await autoEvolveClassic({ now: Date.now(), verify, audit, persist: false })
  assert.equal(out1.watched, 1); assert.equal(out1.promoted, 0)
  const c1 = read().find(x => x.id === 'cand_pool107')
  assert.equal(c1.status, 'challenger'); assert.equal(c1.challenger.attempts.length, 1)
  assert.equal(c1.challenger.cumulative.promote, false)
  // second audit: fresh rolling anchor after nextAuditAt; pooled evidence positive → trial promotion
  const later = Date.now() + 5 * 3600000
  const out2 = await autoEvolveClassic({ now: later, verify, audit, persist: false })
  assert.equal(auditN, 2)
  assert.equal(out2.trialPromoted, 1, 'pooled evidence triggers trial promotion')
  const c2 = read().find(x => x.id === 'cand_pool107')
  assert.equal(c2.status, 'champion'); assert.equal(c2.probation?.trial, true)
  assert.equal(c2.challenger.cumulative.attempts, 2); assert.ok(c2.challenger.cumulative.meanNetDiff > 0)
  const cfg = JSON.parse(readFileSync(join(state, 'config.json'), 'utf8'))
  assert.equal(cfg.strategies.weights.shock, 1.65, 'trial champion applies weights')
  assert.equal(cfg.strategies.tuning.stopMultiple, 1.25)
})
