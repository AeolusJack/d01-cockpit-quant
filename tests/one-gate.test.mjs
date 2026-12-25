import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gateCandidate, explorationPlan, DEFAULT_ONE_GATE } from '../scripts/one-gate.mjs'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')
const active = { metrics: { overallAcc: 0.526971, netMean: -0.00088502, highConfAcc: 0.532124 } }
const cfg = { gate: { ...DEFAULT_ONE_GATE } }
function res(over = {}) {
  return {
    ok: true, testSamples: 99256, overallAcc: 0.525691, netMean: -0.00092832,
    highConfAcc: 0.532794, highConfSamples: 28679,
    baselines: { alwaysDown: { acc: 0.522679, netMean: -0.00084529 } },
    overallEdgeVsAlwaysDown: { delta: { acc: 0.003012, netMean: -0.00008303 }, ci95: { acc: [0.000019, 0.005824], netMean: [-0.00017733, 0.00000647] } },
    highConfEdgeVsAlwaysDown: { delta: { acc: 0, netMean: 0 }, ci95: { acc: [0, 0], netMean: [0, 0] } },
    bias: { predLongShare: 0.48, highConf: { longCount: 14000, shortCount: 14000, longShare: 0.5, shortShare: 0.5 } },
    testFolds: [
      { fold: 'F1', highConfSamples: 1200, highConfDeltaAcc: 0.02 },
      { fold: 'F2', highConfSamples: 1100, highConfDeltaAcc: 0.015 },
    ],
    regimeBias: [
      { family: 'trend4h', regime: 'trendUp', highConfSamples: 1300, highConfDeltaAcc: 0.02 },
      { family: 'trend4h', regime: 'trendDown', highConfSamples: 1250, highConfDeltaAcc: 0.01 },
    ],
    ...over,
  }
}
const goodHc = { delta: { acc: 0.02, netMean: 0.0005 }, ci95: { acc: [0.01, 0.03], netMean: [0.0002, 0.0008] } }
const goodOverall = { delta: { acc: 0.01, netMean: 0.0001 }, ci95: { acc: [0.005, 0.015], netMean: [0.00001, 0.0002] } }

test('gate: old absolute-only candidates (highConf edge 0, all-short selection effect) are rejected; reasons name the missing edge', () => {
  const r = gateCandidate(res(), cfg, active)
  assert.equal(r.passed, false)
  assert.ok(r.reasons.some(x => /高置信相对同批 alwaysDown/.test(x)), r.reasons.join('; '))
  assert.equal(r.edge.highConfDeltaAcc, 0)
  // cw025 / r4 / r5 all have highConf delta 0 CI [0,0]; they must not be promoted.
  for (const [hcAcc, ovAcc, net] of [[0.532767, 0.527404, -0.00086805], [0.532124, 0.526971, -0.00088502], [0.532748, 0.527374, -0.00086933]]) {
    const x = gateCandidate(res({ overallAcc: ovAcc, highConfAcc: hcAcc, netMean: net, overallEdgeVsAlwaysDown: { delta: { acc: ovAcc - 0.522679, netMean: net + 0.00084529 }, ci95: { acc: [0.002, 0.007], netMean: [-0.00008, 0.00004] } }, highConfEdgeVsAlwaysDown: { delta: { acc: 0, netMean: 0 }, ci95: { acc: [0, 0], netMean: [0, 0] } } }), cfg, active)
    assert.equal(x.passed, false, `hcAcc ${hcAcc} must be rejected for zero edge`)
    assert.ok(x.reasons.some(s => /高置信/.test(s)))
  }
})

test('gate: requires CI lower bound > 0 for highConf and overall edge; cwf100g2-like partial hc30 edge or e3b300-like local edge cannot pass', () => {
  // hc20 edge positive point estimate but CI lower 0 is not enough
  const r = gateCandidate(res({ highConfEdgeVsAlwaysDown: { delta: { acc: 0.002548, netMean: 0.00002 }, ci95: { acc: [0, 0.005409], netMean: [0, 0.0001] } }, overallEdgeVsAlwaysDown: goodOverall }), cfg, active)
  assert.equal(r.passed, false)
  assert.ok(r.reasons.some(x => /CI 下界/.test(x)))
  // e3b300-like: great highConf edge but collapsed overall/net
  const e = gateCandidate(res({ overallAcc: 0.503254, netMean: -0.00180877, highConfAcc: 0.526737, highConfSamples: 15372, baselines: { alwaysDown: { acc: 0.522679, netMean: -0.00084529 } }, overallEdgeVsAlwaysDown: { delta: { acc: -0.019425, netMean: -0.00096348 }, ci95: { acc: [-0.024312, -0.014659], netMean: [-0.00122577, -0.00071226] } }, highConfEdgeVsAlwaysDown: { delta: { acc: 0.026216, netMean: 0.00015603 }, ci95: { acc: [0.015288, 0.03669], netMean: [0.00004, 0.0003] } } }), cfg, active)
  assert.equal(e.passed, false)
  assert.ok(e.reasons.some(x => /净收益/.test(x)) && e.reasons.some(x => /overall/.test(x)))
})

test('gate: a candidate with real same-row highConf edge, positive overall edge, non-worse net and no active regression passes; missing edge data and active regressions fail', () => {
  const good = res({ overallAcc: 0.535, netMean: -0.00075, highConfAcc: 0.552, highConfSamples: 28000, baselines: { alwaysDown: { acc: 0.522679, netMean: -0.00084529 } }, overallEdgeVsAlwaysDown: goodOverall, highConfEdgeVsAlwaysDown: goodHc })
  const g = gateCandidate(good, cfg, active); assert.equal(g.passed, true, g.reasons.join('; '))
  const missing = gateCandidate(res({ highConfEdgeVsAlwaysDown: null, overallEdgeVsAlwaysDown: null }), cfg, active)
  assert.equal(missing.passed, false); assert.ok(missing.reasons.some(x => /缺少同批 alwaysDown/))
  const regOverall = gateCandidate({ ...good, overallAcc: 0.515 }, cfg, active); assert.equal(regOverall.passed, false); assert.ok(regOverall.reasons.some(x => /比当前 active/.test(x)))
  const regNet = gateCandidate({ ...good, netMean: -0.0014 }, cfg, active); assert.equal(regNet.passed, false); assert.ok(regNet.reasons.some(x => /扣费净收益比当前 active/.test(x)))
  const regHc = gateCandidate({ ...good, highConfAcc: 0.52 }, cfg, active); assert.equal(regHc.passed, false); assert.ok(regHc.reasons.some(x => /高置信准确率比当前 active/.test(x)))
})

test('anti-bias gate: a highConf set that is 100% short (or 100% long) is rejected even with good absolute metrics/edges; missing directionBias is rejected', () => {
  const allShort = res({
    overallAcc: 0.535, netMean: -0.00075, highConfAcc: 0.552, highConfSamples: 28000,
    baselines: { alwaysDown: { acc: 0.522679, netMean: -0.00084529 } }, overallEdgeVsAlwaysDown: goodOverall, highConfEdgeVsAlwaysDown: goodHc,
    bias: { predLongShare: 0.05, highConf: { longCount: 0, shortCount: 28000, longShare: 0, shortShare: 1 } },
  })
  const r = gateCandidate(allShort, cfg, active)
  assert.equal(r.passed, false, 'all-short highConf must never pass')
  assert.ok(r.reasons.some(x => /高置信做多占比/.test(x)), r.reasons.join('; '))
  assert.ok(r.reasons.some(x => /整体预测做多占比/.test(x)))
  const allLong = res({ overallAcc: 0.535, netMean: -0.00075, highConfAcc: 0.552, highConfSamples: 28000, baselines: { alwaysDown: { acc: 0.522679, netMean: -0.00084529 } }, overallEdgeVsAlwaysDown: goodOverall, highConfEdgeVsAlwaysDown: goodHc, bias: { predLongShare: 0.95, highConf: { longCount: 28000, shortCount: 0, longShare: 1, shortShare: 0 } } })
  assert.equal(gateCandidate(allLong, cfg, active).passed, false)
  const missing = gateCandidate(res({ bias: null }), cfg, active)
  assert.equal(missing.passed, false); assert.ok(missing.reasons.some(x => /缺少方向偏置指标/.test(x)))
})

test('multi-window / regime stability: one negative half-week or one negative regime bucket rejects; missing folds/regimes rejected', () => {
  const good = res({ overallAcc: 0.535, netMean: -0.00075, highConfAcc: 0.552, highConfSamples: 28000, baselines: { alwaysDown: { acc: 0.522679, netMean: -0.00084529 } }, overallEdgeVsAlwaysDown: goodOverall, highConfEdgeVsAlwaysDown: goodHc })
  assert.equal(gateCandidate(good, cfg, active).passed, true)
  const badFold = { ...good, testFolds: [{ fold: 'F1', highConfSamples: 1200, highConfDeltaAcc: 0.03 }, { fold: 'F2', highConfSamples: 1100, highConfDeltaAcc: -0.002 }] }
  const r = gateCandidate(badFold, cfg, active); assert.equal(r.passed, false); assert.ok(r.reasons.some(x => /时间折 F2/.test(x)))
  const badRegime = { ...good, regimeBias: [{ family: 'trend4h', regime: 'trendUp', highConfSamples: 1300, highConfDeltaAcc: 0.03 }, { family: 'trend4h', regime: 'trendDown', highConfSamples: 1250, highConfDeltaAcc: -0.001 }] }
  const rr = gateCandidate(badRegime, cfg, active); assert.equal(rr.passed, false); assert.ok(rr.reasons.some(x => /regime trend4h\/trendDown/.test(x)))
  const missing = { ...good, testFolds: null, regimeBias: [] }
  const rm = gateCandidate(missing, cfg, active); assert.equal(rm.passed, false); assert.ok(rm.reasons.some(x => /缺少测试期时间折/.test(x)) && rm.reasons.some(x => /缺少 regime/.test(x)))
})

test('same-window active baseline is preferred over cross-window active.metrics; unavailable same-window does not silently fall back to old window', () => {
  const good = res({ overallAcc: 0.535, netMean: -0.00075, highConfAcc: 0.552, highConfSamples: 28000, baselines: { alwaysDown: { acc: 0.522679, netMean: -0.00084529 } }, overallEdgeVsAlwaysDown: goodOverall, highConfEdgeVsAlwaysDown: goodHc })
  // same-window active is weaker than candidate → passes active checks even though old fixed-window metrics look stronger
  const same = gateCandidate({ ...good, activeBaseline: { overallAcc: 0.50, highConfAcc: 0.51, netMean: -0.0012 } }, cfg, { metrics: { overallAcc: 0.60, highConfAcc: 0.63, netMean: 0.001 } })
  assert.equal(same.passed, true, same.reasons.join('; ')); assert.equal(same.activeChecks.basis, 'same_test_window')
  // same-window active is stronger than candidate → reject
  const worse = gateCandidate({ ...good, activeBaseline: { overallAcc: 0.56, highConfAcc: 0.57, netMean: -0.0007 } }, cfg, active)
  assert.equal(worse.passed, false); assert.ok(worse.reasons.some(x => /比当前 active/.test(x))); assert.equal(worse.activeChecks.basis, 'same_test_window')
  // compare error → must not fall back to prior window; active checks skipped
  const err = gateCandidate({ ...good, activeBaseline: { error: 'boom' } }, cfg, { metrics: { overallAcc: 0.60, highConfAcc: 0.63, netMean: 0.001 } })
  assert.equal(err.activeChecks.basis, 'same_window_unavailable'); assert.equal(err.passed, true)
})

test('explorationPlan: two consecutive rejects restart from previousActive with larger epochs/blocks/lr; otherwise warm-start stays', () => {
  const active = { version: 'one-r5', checkpoint: 'r5.pt', previousActive: { version: 'one-r4', checkpoint: 'r4.pt' } }
  const cfg = { epochs: 1, maxTrainBlocks: 80, lr: 0.0002 }
  const base = explorationPlan({ consecutiveRejects: 1, config: cfg, active })
  assert.equal(base.explore, false); assert.equal(base.initFrom, null); assert.equal(base.epochs, 1)
  const ex = explorationPlan({ consecutiveRejects: 2, config: cfg, active })
  assert.equal(ex.explore, true); assert.equal(ex.initFrom, 'r4.pt'); assert.equal(ex.epochs, 2); assert.equal(ex.maxTrainBlocks, 160); assert.equal(ex.lr, 0.0004)
  const capped = explorationPlan({ consecutiveRejects: 9, config: { epochs: 3, maxTrainBlocks: 300, lr: 0.0002 }, active })
  assert.equal(capped.maxTrainBlocks, 400); assert.equal(capped.epochs, 4)
  const noPrev = explorationPlan({ consecutiveRejects: 3, config: cfg, active: { version: 'one-r5', checkpoint: 'r5.pt' } })
  assert.equal(noPrev.explore, true, 'no previous checkpoint → still explore from active with larger update')
  assert.equal(noPrev.initFrom, 'r5.pt')
  const varied = explorationPlan({ consecutiveRejects: 6, config: cfg, active })
  assert.equal(varied.initFrom, 'r4.pt', 'reject 6 (stage 4, cycle 0) restarts from previousActive; 4-cycle diversity')
  assert.notEqual(varied.epochs, ex.epochs)
  assert.equal(ex.classBalance, 'class_weight', 'exploration cycles class-balanced losses')
  assert.equal(explorationPlan({ consecutiveRejects: 3, config: cfg, active }).classBalance, 'focal')
  assert.equal(explorationPlan({ consecutiveRejects: 4, config: cfg, active }).classBalance, 'class_weight_focal')
  assert.notEqual(ex.seedBase, explorationPlan({ consecutiveRejects: 3, config: cfg, active }).seedBase, 'seed base varies across cycles')
  assert.equal(base.classBalance, 'none'); assert.equal(base.seedBase, 41)
  const replay = explorationPlan({ consecutiveRejects: 8, config: cfg, active })
  assert.equal(replay.initFrom, 'r5.pt'); assert.equal(replay.maxTrainBlocks, 360); assert.equal(replay.lr, 0.0008); assert.equal(replay.epochs, 4)
})

test('gate wiring: pure module imported by one-evolve/core, active is passed, summary carries overall + highConf edge and split; runtime manifest includes one-gate', () => {
  const worker = read('../scripts/one-evolve.mjs'); const core = read('../scripts/one-core.mjs'); const py = readFileSync('C:/deepseek-harness/repos/Project-YUANSHI/tools/yuanshi_macro/fullmarket/one_train.py', 'utf8')
  assert.match(worker, /import \{ gateCandidate, explorationPlan \} from '\.\/one-gate\.mjs'/); assert.match(worker, /gateCandidate\(res, config, active\)/)
  assert.match(core, /DEFAULT_ONE_GATE/); assert.match(core, /gate: \{ \.\.\.DEFAULT_ONE_GATE \}/)
  assert.match(py, /overallEdgeVsAlwaysDown/); assert.match(py, /highConfEdgeVsAlwaysDown/)
  const build = read('../apps/desktop/build.mjs'); assert.match(build, /one-gate\.mjs/)
  assert.match(worker, /explorationPlan\(/); assert.match(worker, /consecutiveRejects/)
  assert.match(worker, /bias: res\.bias \|\| null, calibration: res\.calibration/)
  assert.match(py, /"bias": r\.get\("directionBias"\)/); assert.match(py, /"calibration": r\.get\("calibration"\)/)
  assert.match(worker, /--compare-from', active\.checkpoint/); assert.match(py, /--compare-from/); assert.match(py, /activeBaseline/)
  assert.match(py, /testFolds/); assert.match(py, /regimeBias/)
  assert.match(read('../scripts/self-evolve.mjs'), /oneBias/); assert.match(read('../packages/d01-quant/client.js'), /'data-bias-monitor': 'true'/); assert.match(read('../packages/d01-quant/client.js'), /多空偏置与概率校准/)
  // 1.0.102: read-only SPA views stay readable during single-writer handoff.
  assert.match(read('../packages/d01-quant/index.js'), /'evolution\/self', 'yuanxi\/one\/status'/)
})
