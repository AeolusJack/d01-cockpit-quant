#!/usr/bin/env node
/**
 * Turn the multi-window robustness audit JSON into a state verdict consumed by
 * the rollback monitor. The audit (scripts/audit-classic-robustness.mjs) runs
 * 12 pre-validation 4h windows × 5 slippage assumptions × strata, with exact
 * permutation p-values, BH/Bonferroni correction and bootstrap CIs. A champion
 * is "stable" only if ALL of these hold:
 *   - mean paired net diff > 0 across pre-validation windows;
 *   - v3 gate pass rate >= 50%;
 *   - one-sided sign-flip permutation p < 0.05;
 *   - at least one BH q < 0.05 survivor in the master family.
 * Otherwise the verdict is stable:false and the rollback monitor restores the
 * parent weights/tuning (the validation-window improvement is not treated as a
 * stable edge).
 *
 * Usage: node scripts/finalize-robustness-verdict.mjs [--audit <json>] [--state-root <root>]
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'

const argv = process.argv.slice(2)
let auditPath = 'docs/reports/classic-robustness-2026-12-19.json'
let stateRoot = process.env.D01_STATE_DIR || join(homedir(), '.dsh', 'd01-quant')
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--audit') auditPath = argv[++i]
  else if (argv[i] === '--state-root') stateRoot = argv[++i]
}
if (!existsSync(auditPath)) { console.error(`audit file not found: ${auditPath}`); process.exit(1) }
const a = JSON.parse(readFileSync(auditPath, 'utf8'))
const p = a.analysis?.primary ?? {}
const s = p.summary ?? {}
const master = a.analysis?.multipleComparisons?.master ?? {}
const snap = a.snapshot ?? {}
const championId = snap.candidateId ?? snap.candidate?.id ?? snap.champion?.id ?? null
const gen = a.generatedAt ?? new Date().toISOString()
const verdict = {
  schema: 'd01.classic-robustness-verdict.v1', at: new Date().toISOString(), generatedAt: gen, auditPath,
  championId, promotedAt: snap.promotedAt ?? snap.candidate?.promotedAt ?? null,
  windows: s.n ?? 0,
  primary: {
    meanNetDiff: s.meanNetDiff ?? null, totalNetDiff: s.totalNetDiff ?? null, wins: s.wins ?? null, losses: s.losses ?? null,
    passCount: s.passCount ?? null, passRate: s.passRate ?? null,
    permutationOneSidedP: p.permutation?.p ?? null, permutationTwoSidedP: p.permutationTwoSided?.p ?? null,
    signTestP: p.signTest?.p ?? null, bootstrapCI: p.bootstrapCI ?? null,
  },
  validationWindow: a.reproduction?.stored ? { net: a.reproduction.stored.net, parentNet: a.reproduction.stored.parentNet, diff: Number((a.reproduction.stored.net - a.reproduction.stored.parentNet).toFixed(2)), passed: a.reproduction.stored.passed } : null,
  multipleComparisons: { masterFamily: master.family ?? null, m: master.m ?? null, nominal05: master.nominal05 ?? null, bh05: master.bh05 ?? null, bonferroni05: master.bonferroni05 ?? null, min: master.min ?? null },
  strata: a.analysis?.strata ?? null,
  stable: Boolean(s.meanNetDiff > 0 && s.passRate >= 0.5 && p.permutation?.p < 0.05 && (master.bh05 ?? 0) > 0),
}
verdict.verdict = verdict.stable ? 'robust_enough_to_keep' : 'weak_evidence_fail_robustness'
verdict.reason = verdict.stable
  ? `稳健性审计通过：${s.n} 个窗口均值差 +${s.meanNetDiff}U、门控通过 ${s.passCount}/${s.n}、置换 p=${p.permutation?.p}、BH 幸存 ${master.bh05}。`
  : `稳健性审计未通过：${s.n} 个验证前窗口 challenger 均值差 ${s.meanNetDiff}U/窗口（总 ${s.totalNetDiff}U）、门控通过 ${s.passCount}/${s.n}（${(Number(s.passRate) * 100).toFixed(0)}%）、单侧置换 p=${p.permutation?.p}、bootstrap 95%CI [${p.bootstrapCI?.lo}, ${p.bootstrapCI?.hi}]、BH 校正后幸存 ${master.bh05 ?? 0} 个；验证窗口的 +${verdict.validationWindow?.diff ?? '?'}U/9 笔改善不能推广为稳定 edge → 标记弱证据、继续按后续成交/回撤监控；未来候选需通过多窗口与多重比较门槛（不因回溯窗口单独自动回滚当前 champion）。`
const state = join(stateRoot, 'state'); mkdirSync(state, { recursive: true })
writeFileSync(join(state, 'classic-robustness.json'), JSON.stringify(verdict, null, 2))
console.log(JSON.stringify({ ok: true, stable: verdict.stable, championId, verdict: verdict.verdict, reason: verdict.reason, stateFile: join(state, 'classic-robustness.json') }, null, 2))
