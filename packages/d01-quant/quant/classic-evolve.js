/**
 * Classic-strategy automatic evolution loop.
 *
 * `autotrain.recordAutotrain` already calls `evolveFromJournal` on every closed
 * batch (≥5 journal trades → candidate with weights/tuning). Previously the
 * candidate then waited for a human to run independent verification and promote
 * it. This module closes the loop automatically:
 *   - candidates whose independent validation window has ended are verified;
 *   - verified candidates that passed are promoted (config.strategies weights +
 *     tuning updated, audit trace saved) — no manual approval needed;
 *   - failures / not-yet-due / data-source errors are recorded and retried on
 *     the next scheduler pass; status is persisted for the UI.
 * Safety: never promotes without `validation.passed === true`; never changes
 * risk limits, stops or the active YUANSHI model; only classic weights/tuning.
 * Enable/disable with config.training.autoEvolve !== false.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { listCandidates, verifyCandidate, promoteCandidate, backfillLegacyTuning, supersedeStaleCandidates, setCandidateRobustness, strategyArtifactHash, recordClassicAudit, seedClassicChallengers } from './world/strategy-evolve.js'
import { evaluationPolicy, evaluationWindow } from './world/candidate-evaluation.js'
import { robustnessGate } from './world/validation-robustness.js'
import { CLASSIC_POOL } from './world/challenger-ladder.js'
import { loadConfig } from './config.js'

const FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'classic-evolve.json')
const STATE_DIR = dirname(FILE)
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const AUDIT_SCRIPT = join(REPO_ROOT, 'scripts', 'audit-classic-robustness.mjs')
const execFileAsync = promisify(execFile)
const load = () => { try { return JSON.parse(readFileSync(FILE, 'utf8')) } catch { return { at: null, checked: 0, verified: 0, promoted: 0, candidates: 0, errors: [], note: '尚未运行' } } }
function save(state) { try { mkdirSync(dirname(FILE), { recursive: true }); writeFileSync(FILE, JSON.stringify(state, null, 2)) } catch { /* best effort */ } return state }

export function classicEvolutionStatus() {
  const st = load()
  let candidates = []
  try { candidates = listCandidates().map(c => ({ id: c.id, status: c.status, sample: c.sample ?? null, createdAt: c.createdAt ?? null, validationPassed: c.validation?.passed === true, promotedAt: c.promotedAt ?? null })).slice(0, 8) } catch { /* best effort */ }
  return { ...st, candidates }
}

/**
 * Run the multi-window / multi-slippage / multiple-comparison audit for one
 * candidate, in a child process (the audit is network-backed and CPU-bound).
 * It reads the candidate's frozen validation window as anchor and replays 12
 * earlier non-overlapping 4h windows; the candidate's 12h validation window
 * is NOT counted as evidence. A failed audit rejects the candidate; a network
 * failure throws and leaves it eligible for retry next pass (never promotes).
 */
export async function auditCandidateRobustness(candidate, { windows = 12, anchor = null } = {}) {
  if (!candidate?.id) throw new Error('audit: missing candidate id')
  const dir = join(STATE_DIR, 'robustness')
  mkdirSync(dir, { recursive: true })
  const out = join(dir, `${candidate.id}.json`)
  const bars = join(dir, `${candidate.id}.bars.json`)
  // The robustness audit runs in this app process. process.execPath is the
  // Electron binary (D-01 Cockpit.exe); without ELECTRON_RUN_AS_NODE the child
  // boots a SECOND GUI window (read-only, showing "接管写入") instead of running
  // the audit script as Node. That was the mysterious duplicate quant window.
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  if (!env.HTTPS_PROXY && !env.https_proxy && !env.HTTP_PROXY && !env.http_proxy) { env.HTTPS_PROXY = 'http://127.0.0.1:7890'; env.HTTP_PROXY = 'http://127.0.0.1:7890' }
  try {
    await execFileAsync(process.execPath, [AUDIT_SCRIPT, '--candidate', candidate.id, '--windows', String(windows), ...(anchor ? ['--anchor', new Date(anchor).toISOString()] : []), '--out', out, '--bars', bars, '--refresh-bars'], { cwd: REPO_ROOT, env, timeout: 180_000, maxBuffer: 16 * 1024 * 1024 })
  } catch (e) {
    throw new Error(`稳健性审计执行失败：${String(e?.stderr || e?.message || e).slice(-300)}`)
  }
  let result
  try { result = JSON.parse(readFileSync(out, 'utf8')) } catch (e) { throw new Error(`稳健性审计结果无法读取：${String(e?.message ?? e)}`) }
  const gate = robustnessGate(result)
  const artifactHash = strategyArtifactHash(candidate.weights, candidate.tuning)
  return { ...gate, candidateId: candidate.id, artifactHash, anchor: anchor ? new Date(anchor).toISOString() : null, auditFile: out, auditRel: `state/robustness/${candidate.id}.json`, auditGrid: result.windows ?? null, formula: 'pre-validation 4h windows × 5 slippage × strata; exact sign-flip permutation; BH/Bonferroni; bootstrap CI', at: new Date().toISOString(), staleWindowNote: 'audit windows end at the validation window start and are not post-promotion evidence' }
}

export async function autoEvolveClassic({ now = Date.now(), verify = verifyCandidate, promote = promoteCandidate, list = listCandidates, enabled = null, persist = true, audit = auditCandidateRobustness, recordAudit = null, setRobustness = setCandidateRobustness, seedChallengers = seedClassicChallengers } = {}) {
  const cfg = loadConfig()
  const on = enabled === null ? cfg.training?.autoEvolve !== false : enabled !== false
  const out = { at: new Date(now).toISOString(), enabled: on, checked: 0, verified: 0, promoted: 0, audits: 0, robustnessRejected: 0, watched: 0, trialPromoted: 0, challengers: 0, candidates: 0, errors: [], note: '' }
  const finish = (value) => persist ? save(value) : value
  if (!on) { out.note = '经典策略自动进化已关闭（training.autoEvolve=false）'; return finish({ ...out, ...load(), at: out.at, note: out.note }) }
  let rows = []
  try { rows = list() } catch (e) { out.errors.push(`list: ${String(e?.message ?? e).slice(0, 120)}`); finish(out); return out }
  try { out.repaired = backfillLegacyTuning() } catch (e) { out.errors.push(`backfill: ${String(e?.message ?? e).slice(0, 100)}`) }
  // 1.0.107: one-time migration of legacy near-miss rejections into the
  // challenger pool so they get rolling re-audits instead of staying dead.
  // Only seed/use the challenger ladder on the real candidate store; callers
  // injecting their own list/setRobustness (unit tests / replay) keep legacy
  // strict semantics.
  const ladder = recordAudit !== null || setRobustness === setCandidateRobustness
  const doRecord = recordAudit || (ladder ? recordClassicAudit : null)
  if (list === listCandidates) { try { out.seeded = seedChallengers({ now }) } catch (e) { out.errors.push(`seed: ${String(e?.message ?? e).slice(0, 100)}`) } }
  try { rows = list() } catch { /* keep previous rows */ }
  out.candidates = rows.length
  // Eligible first; challengers due for a rolling audit next; then oldest waiting.
  const rank = c => c.status === 'eligible' ? 0 : (c.status === 'challenger' ? 1 : 2)
  const ordered = [...rows].sort((a, b) => rank(a) - rank(b) || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
  let attempts = 0
  let auditsThisPass = 0
  // Rolling anchor: the latest completed 4h boundary. Re-audits of pooled
  // challengers therefore include fresh market windows (the 12×4h grid stays
  // identical in size; only the anchor advances).
  const rollingAnchor = Math.floor(now / (4 * 3600000)) * 4 * 3600000
  const auditThenPromote = async (c) => {
    const hash = c.weights && c.tuning ? strategyArtifactHash(c.weights, c.tuning) : null
    if (c.status === 'eligible' && c.robustness?.passed === true && hash && c.robustness.artifactHash === hash) {
      promote(c.id); out.promoted += 1; return
    }
    const isChallenger = c.status === 'challenger'
    const verdict = await audit(c, isChallenger ? { anchor: rollingAnchor } : undefined)
    out.audits += 1; auditsThisPass += 1
    let rec
    if (doRecord) rec = doRecord(c.id, verdict, { now, nextAuditAt: now + CLASSIC_POOL.reauditAfterHours * 3600000, initial: !isChallenger })
    else { setRobustness(c.id, verdict); rec = { action: verdict?.passed === true ? 'pass' : 'reject', trial: false } }
    if (rec.action === 'pass' || rec.action === 'promote') {
      const trial = rec.trial === true
      promote(c.id, trial ? { trial: true } : undefined)
      out.promoted += 1
      if (trial) { out.trialPromoted += 1; out.trial = [...(out.trial ?? []), { id: c.id, reason: rec.cumulative ? `池累积 ${rec.cumulative.attempts} 次审计：均值 ${rec.cumulative.meanNetDiff}U/窗、胜 ${rec.cumulative.wins}/${rec.cumulative.wins + rec.cumulative.losses}、通过率 ${(rec.cumulative.passRate * 100).toFixed(0)}%` : '累积证据' }].slice(-4) }
      out.promotionBasis = rec.action === 'promote' ? 'challenger-pool-cumulative' : 'audit-pass'
    } else if (rec.action === 'watch') {
      out.watched += 1
      out.watching = [...(out.watching ?? []), { id: c.id, attempts: rec.cumulative?.attempts ?? null, meanNetDiff: verdict?.meanNetDiff ?? null, passRate: verdict?.passRate ?? null, reasons: (verdict?.reasons ?? []).slice(0, 2) }].slice(-4)
    } else {
      out.robustnessRejected += 1
      out.robustnessFailures = [...(out.robustnessFailures ?? []), { id: c.id, reasons: (verdict?.reasons ?? []).slice(0, 5) }].slice(-4)
    }
  }
  for (const c of ordered) {
    if (!c?.id) continue
    out.checked += 1
    try {
      if (c.status === 'eligible' && c.validation?.passed === true) { await auditThenPromote(c); continue }
      const oldPolicy = c.status === 'insufficient' && c.validation && c.validation.policy !== evaluationPolicy.version
      if (!['candidate', 'challenger'].includes(c.status) && !oldPolicy) continue
      const cfgNow = loadConfig()
      const nowStrat = cfgNow.strategies ?? {}
      const parentStrat = c.parent ?? {}
      const parentEmpty = !parentStrat.weights || Object.keys(parentStrat.weights).length === 0
      if (c.parent && !parentEmpty && (JSON.stringify(nowStrat.weights ?? {}) !== JSON.stringify(parentStrat.weights ?? {}) || JSON.stringify(nowStrat.tuning ?? {}) !== JSON.stringify(parentStrat.tuning ?? {}))) { out.stale = (out.stale ?? 0) + 1; continue }
      if (c.status === 'challenger') {
        const due = Date.parse(c.challenger?.nextAuditAt ?? '')
        out.challengers = (out.challengers ?? 0) + 1
        if (Number.isFinite(due) && now < due) continue
        if ((c.challenger?.attempts?.length ?? 0) >= CLASSIC_POOL.maxAttempts) continue
        if (attempts >= 6 || auditsThisPass >= 8) continue
        attempts += 1
        try { await auditThenPromote(c) } catch (e) { out.errors.push(`challenger/${c.id}: ${String(e?.message ?? e).slice(0, 180)}`) }
        continue
      }
      // Not due yet: don't consume one of the limited verification attempts.
      try { if (evaluationWindow(c).end > now) continue } catch { /* verify will report */ }
      if (attempts >= 6) continue
      attempts += 1
      const result = await verify(c.id)
      out.verified += 1
      if (result?.passed === true) {
        try { await auditThenPromote(c) }
        catch (e) { out.errors.push(`robustness/promote ${c.id}: ${String(e?.message ?? e).slice(0, 180)}`) }
      }
    } catch (e) {
      const msg = String(e?.message ?? e).slice(0, 160)
      if (!/窗口尚未结束|not ended|尚未结束/i.test(msg)) out.errors.push(`verify ${c.id}: ${msg}`)
    }
  }
  out.errors = out.errors.slice(-6)
  try { out.superseded = supersedeStaleCandidates() } catch { /* best effort */ }
  try { rows = list() } catch { /* keep previous */ }
  const waiting = rows.filter(c => c.status === 'candidate').length
  const challengers = rows.filter(c => c.status === 'challenger').length
  out.waiting = waiting
  out.challengers = challengers
  const baseNote = `等待 ${waiting} · 挑战者池 ${challengers} · 可晋级 0（eligible ${rows.filter(c => c.status === 'eligible').length}）`
  out.note = out.promoted ? `已${out.trialPromoted ? '试验性' : ''}晋级 ${out.promoted} 个经典策略候选（先过 5m多标的篮子${evaluationPolicy.hours}h独立前瞻验证（≥${evaluationPolicy.minTrades} 笔），再过 12 窗口×滑点×分层稳健性审计/BH 多重比较；${out.trialPromoted ? `其中 ${out.trialPromoted} 个来自挑战者池累积证据、由回滚监控跟踪` : '单次审计通过'}）` : (out.watched ? `${out.watched} 个近失候选进入挑战者池（失败不一次否决，按新窗口滚动复核、累积证据；池内 ${challengers} 个）；${baseNote}` : (out.robustnessRejected ? `${out.robustnessRejected} 个候选未通过多窗口稳健性审计（或复核耗尽）已退休；${baseNote}` : (rows.length ? `${baseNote}；候选等待 6h 独立前瞻窗口（≥8 笔），近失进入挑战者池滚动复核` : '暂无经典策略候选（需 ≥5 笔已平仓交易才开始进化）')))
  if (out.stale) out.note = `${out.note}；另有 ${out.stale} 个候选的冻结基线已被新权重替代（不再参与晋级）`
  const prev = load()
  return finish({ ...prev, ...out, history: [...(prev.history ?? []), { at: out.at, verified: out.verified, promoted: out.promoted, watched: out.watched, trialPromoted: out.trialPromoted, errors: out.errors.length }].slice(-40) })
}
