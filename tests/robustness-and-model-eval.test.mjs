import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gateWindow, summarizeWindows, signPermutationPValue, bootstrapMeanCI, bhAdjust, robustnessGate } from '../packages/d01-quant/quant/world/validation-robustness.js'
import { variantSignal, netForDirection, isDirectionCorrect, selectTrades } from '../scripts/eval-model-signal-options.mjs'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('robustness: window gate, summary rates, exact permutation p, bootstrap CI, BH adjustment behave correctly', () => {
  const ch = { trades: 9, net: 120, drawdownPct: 0.3 }; const pa = { trades: 9, net: 100, drawdownPct: 0.4 }; const st = { challengerNet: 90, parentNet: 80 }
  const g = gateWindow({ challenger: ch, parent: pa, stressed: st }); assert.equal(g.passed, true)
  assert.equal(gateWindow({ challenger: { ...ch, trades: 2 }, parent: pa, stressed: st }).passed, false)
  const sum = summarizeWindows([{ challenger: ch, parent: pa, stressed: st }, { challenger: { trades: 9, net: 80, drawdownPct: 0.5 }, parent: pa, stressed: st }])
  assert.equal(sum.n, 2); assert.equal(sum.passCount, 1); assert.equal(sum.passRate, 0.5); assert.equal(sum.wins, 1); assert.equal(sum.losses, 1); assert.equal(sum.meanNetDiff, 0)
  const p = signPermutationPValue([1, 2, 3, 4, 5, 6], { alternative: 'greater' })
  assert.ok(p.p > 0 && p.p < 0.05, `all-positive diffs should be significant, got ${p.p}`)
  const ci = bootstrapMeanCI([1, 2, 3, 4, 5, 6], { iterations: 500, seed: 1 })
  assert.ok(ci.lo <= ci.mean && ci.mean <= ci.hi)
  const adj = bhAdjust([0.01, 0.04, 0.2])
  assert.equal(adj.length, 3); assert.ok(adj.every(x => x >= 0 && x <= 1)); assert.ok(adj[2] >= adj[0])
})

test('model-signal options: A raw highConf, B calibrated top/bottom, C combined; net is direction-adjusted and after fee; old warmup sample has highConf long-heavy', () => {
  const longHigh = { direction: 'long', highConf: true, confidence: 0.3, prob: 0.7, ret: 0.02, traded: true }
  const shortHigh = { direction: 'short', highConf: true, confidence: 0.3, prob: 0.3, ret: 0.02, traded: true }
  const low = { direction: 'long', highConf: false, confidence: 0.05, prob: 0.52, ret: 0.01 }
  assert.deepEqual(variantSignal('A_rawHC', longHigh), { direction: 'long', weight: 1 })
  assert.equal(variantSignal('A_rawHC', low), null)
  assert.equal(variantSignal('B_calibrated', { ...longHigh, rel: { direction: 'long', high: true, strength: 1 } }).direction, 'long')
  assert.equal(variantSignal('B_calibrated', { ...longHigh, rel: { direction: 'short', high: true, strength: 1 } }).direction, 'short')
  assert.equal(variantSignal('C_combined', longHigh).weight, 0.15) // no rel -> strength defaults 0.5 → conf*0.5
  assert.equal(variantSignal('alwaysDown', low).direction, 'short')
  assert.equal(netForDirection({ ret: 0.02 }, 'long'), 0.02 - 0.0016)
  assert.equal(netForDirection({ ret: 0.02 }, 'short'), -0.02 - 0.0016)
  assert.equal(isDirectionCorrect({ ret: 0.02 }, 'short'), false)
  const tr = selectTrades([longHigh], 'A_rawHC'); assert.equal(tr.length, 1); assert.ok(tr[0].pnl > 0); assert.equal(tr[0].alwaysDown < 0, true)
  const report = read('../docs/reports/model-signal-options-2026-12-19.md')
  assert.match(report, /暂不切换执行口径/)
  assert.match(report, /A raw highConf/)
  assert.match(report, /0 long \/ 252 short/)
  assert.match(report, /B calibrated/)
})

test('classic robustness audit artifact: reproduction exact, 12 pre-validation windows, 4/12 gate, negative mean diff, BH survivors 0; report + verdict maintain weak-evidence stance (no stable-edge claim)', () => {
  const a = JSON.parse(read('../docs/reports/classic-robustness-2026-12-19.json'))
  assert.equal(a.reproduction.stored.net, -1189.68); assert.equal(a.reproduction.computed.net, -1189.68); assert.equal(a.reproduction.stored.parentNet, -1258.42)
  const s = a.analysis.primary.summary
  assert.equal(s.n, 12); assert.equal(s.passCount, 4); assert.equal(s.passRate, 0.3333); assert.equal(s.meanNetDiff, -211.44); assert.equal(s.totalNetDiff, -2537.3)
  assert.ok(s.wins < s.losses)
  const master = a.analysis.multipleComparisons.master
  assert.equal(master.m, 73); assert.equal(master.bh05, 0); assert.equal(master.bonferroni05, 0); assert.equal(master.nominal05, 8)
  assert.equal(a.analysis.multipleComparisons.grid60.bh05, 0)
  const report = read('../docs/reports/classic-robustness-2026-12-19.md')
  assert.match(report, /不把 9 笔\/4h 的改善当稳定 edge/)
  assert.match(report, /门控通过 4\/12/)
  assert.match(report, /p = 0\.9680/)
  const verdict = JSON.parse(read('../docs/reports/classic-robustness-verdict-2026-12-19.json'))
  assert.equal(verdict.stable, false); assert.equal(verdict.championId, 'cand_b38290e68a579193d6c5d013')
  assert.equal(verdict.verdict, 'weak_evidence_fail_robustness')
})

test('robustnessGate: first champion audit fails the promotion gate; only positive multi-window mean, >=50% gate pass, p<.05 and a BH survivor pass', () => {
  const a = JSON.parse(read('../docs/reports/classic-robustness-2026-12-19.json'))
  const g = robustnessGate(a)
  assert.equal(g.passed, false)
  assert.equal(g.windows, 12); assert.equal(g.meanNetDiff, -211.44); assert.equal(g.passCount, 4); assert.equal(g.permutationP, a.analysis.primary.permutation.p); assert.equal(g.bh05, 0)
  assert.ok(g.reasons.some(x => /均值差/.test(x)) && g.reasons.some(x => /门控通过率/.test(x)) && g.reasons.some(x => /置换/.test(x)) && g.reasons.some(x => /BH/.test(x)))
  assert.equal(robustnessGate({}).passed, false)
  const good = { analysis: { primary: { summary: { n: 12, meanNetDiff: 12.3, totalNetDiff: 147.6, wins: 9, losses: 3, passCount: 8, passRate: 0.6667 }, permutation: { p: 0.01 }, bootstrapCI: { lo: 1, hi: 20 } }, multipleComparisons: { master: { m: 73, bh05: 1 } } } }
  const ok = robustnessGate(good); assert.equal(ok.passed, true, ok.reasons.join('; ')); assert.equal(ok.bh05, 1)
  assert.equal(robustnessGate({ analysis: { primary: good.analysis.primary, multipleComparisons: { master: { m: 73, bh05: 0 } } } }).passed, false, 'no BH survivor must fail')
})

test('future classic promotion is hard-gated on robustness: promoteCandidate refuses no-audit; classic-evolve audits before promote; runtime ships the audit script', () => {
  const se = read('../packages/d01-quant/quant/world/strategy-evolve.js')
  const ce = read('../packages/d01-quant/quant/classic-evolve.js')
  const build = read('../apps/desktop/build.mjs')
  const cons = read('../scripts/consistency-check.mjs')
  assert.match(se, /candidate\.robustness\?\.passed !== true/)
  assert.match(se, /候选缺少多窗口稳健性审计通过标记/)
  assert.match(se, /稳健性审计对象与落地对象不一致/)
  assert.match(se, /export function setCandidateRobustness/)
  // 1.0.100: candidate history cap must pin champion/eligible, otherwise a
  // burst of contribution candidates evicts the classic champion record.
  assert.match(se, /const pinned = list\.filter\(row => row\.status === 'champion' \|\| row\.status === 'eligible'\)/)
  assert.match(se, /const merged = \[\.\.\.pinned, \.\.\.rest\]\.slice\(0, Math\.max\(60, pinned\.length\)\)/)
  assert.match(se, /saveCandidates\(\[candidate, \.\.\.loadCandidates\(\)\]\)/)
  assert.doesNotMatch(se, /saveCandidates\(\[candidate, \.\.\.loadCandidates\(\)\]\.slice/)
  assert.match(ce, /auditCandidateRobustness/)
  assert.match(ce, /auditThenPromote/)
  assert.match(ce, /if \(c\.status === 'eligible' && c\.validation\?\.passed === true\) \{\s*\n\s*\/\/ 1\.0\.97:[\s\S]{0,160}await auditThenPromote\(c\)/)
  assert.match(ce, /setRobustness\(c\.id, verdict\)/)
  assert.match(build, /audit-classic-robustness\.mjs/)
  // 1.0.103: the robustness audit is spawned from the Electron app process;
  // without ELECTRON_RUN_AS_NODE=1 it booted a second read-only quant window.
  assert.match(ce, /ELECTRON_RUN_AS_NODE: '1'/)
  const mainCjs = read('../apps/desktop/electron/main.cjs')
  assert.match(mainCjs, /requestSingleInstanceLock\(\)/)
  assert.match(mainCjs, /D01_ALLOW_MULTI_INSTANCE/)
  const shell = read('../apps/desktop/shell/main.jsx')
  assert.match(shell, /另一个 D-01 实例/)
  assert.doesNotMatch(shell, /请求 DSH 内的 D-01/)
  assert.match(cons, /audit-classic-robustness\.mjs/)
})
