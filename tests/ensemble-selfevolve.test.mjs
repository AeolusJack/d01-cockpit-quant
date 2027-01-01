import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveEnsemble, normalizeWeights } from '../packages/d01-quant/quant/ensemble.js'
import { runSelfEvolution, selfEvolutionView } from '../scripts/self-evolve.mjs'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('ensemble: classic/model weighted coordination — one-leg follows, agree weighted avg+boost, opposite follows weighted winner with reduced size (not flat), near-tie strong leg probe, both weak flat, weights bounded 0.35–0.65', () => {
  const w = { classicWeight: 0.6, modelWeight: 0.4 }
  const onlyClassic = resolveEnsemble({ classic: { direction: 'long', conviction: 0.69 }, model: null, weights: w })
  assert.equal(onlyClassic.direction, 'long'); assert.equal(onlyClassic.sizeMult, 1)
  const onlyModel = resolveEnsemble({ classic: null, model: { direction: 'short', conviction: 0.65 }, weights: w })
  assert.equal(onlyModel.direction, 'short'); assert.ok(onlyModel.sizeMult > 0.5 && onlyModel.sizeMult < 1)
  const agree = resolveEnsemble({ classic: { direction: 'long', conviction: 0.69 }, model: { direction: 'long', conviction: 0.65 }, weights: w })
  assert.equal(agree.direction, 'long'); assert.equal(agree.agree, true); assert.ok(Math.abs(agree.avgWeighted - (0.6 * 0.69 + 0.4 * 0.65)) < 1e-9); assert.ok(agree.sizeMult >= 1)
  const opp = resolveEnsemble({ classic: { direction: 'long', conviction: 0.69 }, model: { direction: 'short', conviction: 0.65 }, weights: w })
  assert.equal(opp.direction, 'long', 'classic weighted 0.414 vs model 0.26 → classic wins'); assert.equal(opp.conflict, true); assert.ok(opp.sizeMult > 0 && opp.sizeMult < 1, 'reduced size but non-zero, not flat'); assert.ok(Math.abs(opp.avgWeighted - (0.6 * 0.69 - 0.4 * 0.65)) < 1e-9)
  const modelWins = resolveEnsemble({ classic: { direction: 'long', conviction: 0.3 }, model: { direction: 'short', conviction: 0.65 }, weights: w })
  assert.equal(modelWins.direction, 'short'); assert.equal(modelWins.conflict, true); assert.ok(modelWins.sizeMult < 1)
  const tieStrong = resolveEnsemble({ classic: { direction: 'long', conviction: 0.69 }, model: { direction: 'short', conviction: 0.65 }, weights: { classicWeight: 0.5, modelWeight: 0.5 }, config: { conflictSizeMult: 0.55 } })
  assert.equal(tieStrong.direction, 'long', 'near tie but classic clearly stronger → long probe, not flat'); assert.equal(tieStrong.conflict, true); assert.ok(tieStrong.sizeMult < 0.55)
  const weak = resolveEnsemble({ classic: { direction: 'long', conviction: 0.3 }, model: { direction: 'short', conviction: 0.3 }, weights: w })
  assert.equal(weak.direction, null, 'both weak + tie → only then flat')
  const clamped = normalizeWeights({ classicWeight: 0.95, modelWeight: 0.05 })
  assert.ok(clamped.classicWeight <= 0.65 && clamped.modelWeight >= 0.35)
})

test('self-evolution meta-controller: bounded/smoothed weights, natural-language trace, recent-only + aggregated view, classic candidate NL & model rounds', () => {
  const root = mkdtempSync(join(tmpdir(), 'one-selfevo-'))
  try {
    const state = join(root, 'state'); mkdirSync(join(state, 'yuanxi', 'one'), { recursive: true })
    writeFileSync(join(state, 'autotrain.json'), JSON.stringify({ status: 'running', journal: Array.from({ length: 30 }, (_, i) => ({ pnl: i % 3 === 0 ? -0.1 : 0.2, at: new Date(Date.now() - i * 3600000).toISOString() })) }))
    writeFileSync(join(state, 'yuanxi', 'one', 'active.json'), JSON.stringify({ version: 'one-r2', parent: 'one-r1', metrics: { overallAcc: 0.5276, highConfAcc: 0.5327, netMean: -0.00087 }, previousActive: { version: 'one-r1', checkpoint: 'x' } }))
    writeFileSync(join(state, 'yuanxi', 'one', 'status.json'), JSON.stringify({ state: 'running', training: 'idle', rounds: 2, nextTrainAt: new Date(Date.now() + 600000).toISOString() }))
    writeFileSync(join(state, 'yuanxi', 'one', 'evolution.jsonl'), [
      { round: 1, at: new Date(Date.now() - 7200000).toISOString(), accepted: true, candidateVersion: 'one-r1', versionBefore: 'v3_all', versionAfter: 'one-r1', metrics: { overallAcc: 0.5275, highConfAcc: 0.5336, netMean: -0.00085, samples: 98912 }, gate: { passed: true, baselineBest: 0.5225, baselineBestName: 'alwaysDown', reasons: [] }, deploy: { deployed: true, pid: 123 } },
      { round: 2, at: new Date(Date.now() - 3600000).toISOString(), accepted: true, candidateVersion: 'one-r2', versionBefore: 'one-r1', versionAfter: 'one-r2', metrics: { overallAcc: 0.5276, highConfAcc: 0.5327, netMean: -0.00087, samples: 99256 }, gate: { passed: true, baselineBest: 0.5225, baselineBestName: 'alwaysDown', reasons: [] }, deploy: { deployed: true, pid: 456 } },
    ].map(x => JSON.stringify(x)).join('\n') + '\n')
    writeFileSync(join(state, 'yuanxi', 'one', 'collector.json'), JSON.stringify({ observations: 40, factorCount: 175, lastCollectAt: new Date().toISOString() }))
    const cands = Array.from({ length: 9 }, (_, i) => ({ id: 'cand_' + String(i).padStart(8, '0'), status: i === 0 ? 'champion' : (i === 1 ? 'insufficient' : 'candidate'), sample: 40 - i, createdAt: new Date(Date.now() - (i + 1) * 1800000).toISOString(), changes: [{ id: 'trend', before: 1.6, after: 1.52 }], weights: { trend: 1.52 }, tuning: { stopMultiple: 1.35, targetMultiple: 2.1 }, meta: { stepScale: 0.8 }, validation: i === 0 ? { passed: true, sample: 4, net: 0.5, parentNet: 0.2, stressedNet: 0.1, drawdownPct: 1 } : (i === 1 ? { passed: false, sample: 1 } : null) }))
    writeFileSync(join(state, 'strategy-candidates.json'), JSON.stringify(cands))
    writeFileSync(join(state, 'classic-evolve.json'), JSON.stringify({ at: new Date().toISOString(), note: '测试', waiting: 7, errors: [] }))
    const meta = runSelfEvolution({ stateRoot: root })
    assert.ok(meta.weights.classicWeight >= 0.35 && meta.weights.classicWeight <= 0.65)
    assert.ok(meta.weights.modelWeight >= 0.35 && meta.weights.modelWeight <= 0.65)
    assert.ok(Math.abs(meta.weights.classicWeight + meta.weights.modelWeight - 1) < 1e-9)
    assert.ok(meta.meta.reason.includes('经典') && meta.meta.reason.includes('ONE'))
    assert.ok(existsSync(join(state, 'self-evolve.json')))
    const view = selfEvolutionView({ stateRoot: root })
    assert.equal(view.ok, true)
    assert.match(view.summary, /经典策略候选累计 9 个/)
    assert.match(view.summary, /ONE 自动进化 2 轮/)
    assert.match(view.summary, /协调权重 classic/)
    assert.ok(view.recent.length <= 12 && view.recent.some(e => e.kind === 'classic') && view.recent.some(e => e.kind === 'model') && view.recent.some(e => e.kind === 'weights'))
    assert.ok(view.recent.find(e => e.kind === 'model').text.includes('自动落地'))
    assert.match(view.classic.recent[0].title, /已自动晋级/)
    assert.match(view.classic.recent[1].title, /验证未通过/)
    assert.ok(view.olderCount > 0, 'older entries aggregated')
    assert.ok(view.coordination.opposite.includes('不直接观望') || view.coordination.opposite.includes('不摆烂') || view.coordination.opposite.includes('缩仓'))
  } finally { try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } }
})

test('wiring: classic 6h validation accepts OKX feed, bounded verifies, meta step; engine ensemble + shadow + sizing; self-evolve page/tab/endpoints/scheduler', () => {
  const ce = read('../packages/d01-quant/quant/world/candidate-evaluation.js')
  assert.match(ce, /keys: \['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT'\]/)
  assert.match(ce, /forwardBars: 72,[\s\S]*?hours: 6,[\s\S]*?minTrades: 8/)
  assert.match(ce, /s === 'binance-perp' \|\| s === 'okx-swap'/)
  assert.match(ce, /forward-5m-basket-6h-v5/)
  const classic = read('../packages/d01-quant/quant/classic-evolve.js')
  assert.match(classic, /attempts >= 6/)
  assert.match(classic, /5m多标的篮子6h独立前瞻|5m多标的篮子\$\{evaluationPolicy\.hours\}h独立前瞻|等待 6h 独立前瞻窗口/)
  assert.match(classic, /backfillLegacyTuning/)
  assert.match(classic, /supersedeStaleCandidates/)
  const se = read('../packages/d01-quant/quant/world/strategy-evolve.js')
  assert.match(se, /const stepScale = Number\(clamp\(\(0\.45 \+ 0\.55 \* sampleConfidence\)/)
  assert.match(se, /learning step|学习步幅|meta,/)
  assert.match(se, /after = Number\(clamp\(before \* \(1 \+ raw\), 0\.65, 1\.58\)/)
  assert.match(se, /tuningRule: 'edge-scaled-risk-v2'/)
  assert.match(se, /export function backfillLegacyTuning/)
  assert.match(se, /export function supersedeStaleCandidates/)
  assert.match(se, /Object\.keys\(candidate\.weights\)\.length === 0/)
  const engine = read('../packages/d01-quant/quant/engine.js')
  assert.match(engine, /import \{ loadEnsembleWeights, resolveEnsemble \} from '\.\/ensemble\.js'/)
  assert.match(engine, /resolveEnsemble\(\{ classic: classicLeg, model: modelLeg/)
  assert.match(engine, /ensembleMult\[update\.key\]/)
  assert.match(engine, /item\.signal = \{ \.\.\.prevSig, direction: ens\.direction \?\? 'flat'/)
  assert.match(engine, /update\.modelVersion = 'ensemble'/)
  assert.match(engine, /Shadow uses the SAME ensemble decision/)
  const index = read('../packages/d01-quant/index.js')
  for (const ep of ["'evolution/self'", "'evolution/self/tick'"]) assert.ok(index.includes(ep), ep)
  assert.match(index, /runSelfEvolution\(\{ stateRoot: stateRoot\(\), now: Date\.now\(\) \}\)/)
  const client = read('../packages/d01-quant/client.js')
  assert.match(client, /function SelfEvolutionView/)
  assert.match(client, /'data-selfevo-summary': 'true'/)
  assert.match(client, /'data-selfevo-coordination': 'true'/)
  assert.match(client, /'data-selfevo-recent': 'true'/)
  assert.match(client, /'data-selfevo-classic': 'true'/)
  assert.match(client, /'data-selfevo-model': 'true'/)
  assert.match(client, /经典 × 模型：加权协调/)
  assert.match(client, /setTab\('selfevo'\)/)
})
