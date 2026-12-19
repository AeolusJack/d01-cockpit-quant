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
  assert.equal(varied.initFrom, 'r5.pt', 'reject 6 cycles restart from active (different from reject 5 previousActive)')
  assert.notEqual(varied.epochs, ex.epochs)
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
})
