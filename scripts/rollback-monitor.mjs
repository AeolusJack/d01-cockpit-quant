/**
 * Auto-downgrade / rollback monitor (1.0.96).
 *
 * A champion/challenger validation is a forward-looking promise: once a new
 * classic tuning/weights or a new ONE model is live, its subsequent realised
 * trades / matured outcomes must be watched. This module:
 *   - finds the current classic champion (status=champion in strategy-candidates)
 *     and measures journal trades closed after promotedAt against the journal
 *     before it (win rate, average PnL, realised drawdown on the training book);
 *   - finds the current ONE active and measures outcomes closed after
 *     activatedAt against previousActive.metrics (overall/high-confidence
 *     accuracy, netMean);
 *   - rolls back only after a minimum sample/time and a concrete, recorded
 *     threshold breach; writes the reason + before/after to rollback-monitor.json
 *     and logs a trace/event; otherwise reports "collecting"/"holding".
 * It never rolls back on a single trade or on the validation metrics themselves.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { saveConfig } from '../packages/d01-quant/quant/config.js'
import { loadConfig } from '../packages/d01-quant/quant/config.js'
import { saveTrace } from '../packages/d01-quant/quant/world/strategy-evolve.js'
import { rollbackOneActive } from './yuanshi-one.mjs'
import { ROLLBACK_DEFAULTS, evaluateClassicRollback, evaluateOneRollback } from './rollback-rules.mjs'

const readJson = (f, fb = null) => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch { return fb } }
const writeJson = (f, v) => { try { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(v, null, 2)) } catch { /* best effort */ } return v }
const num = (v, d = 0) => Number.isFinite(Number(v)) ? Number(v) : d
const ms = v => { if (Number.isFinite(Number(v))) return Number(v); const t = Date.parse(v); return Number.isFinite(t) ? t : NaN }
const round = (v, d = 4) => Number(Number(v).toFixed(d))

export function rollbackPaths(stateRoot = process.env.D01_STATE_DIR || join(homedir(), '.dsh', 'd01-quant')) {
  const s = join(stateRoot, 'state')
  return { stateRoot, file: join(s, 'rollback-monitor.json'), candidates: join(s, 'strategy-candidates.json'), autotrain: join(s, 'autotrain.json'), oneActive: join(s, 'yuanxi', 'one', 'active.json'), outcomes: join(s, 'yuanxi', 'macro', 'live', 'outcomes.jsonl'), oneStatus: join(s, 'yuanxi', 'one', 'status.json') }
}

function tradeStats(rows = []) {
  const n = rows.length
  if (!n) return { n: 0, wins: 0, winRate: null, avgPnl: null, sumPnl: 0, drawdownUsd: 0 }
  const pnls = rows.map(r => num(r.pnl))
  const sum = pnls.reduce((a, b) => a + b, 0)
  let cum = 0, peak = 0, dd = 0
  for (const p of pnls) { cum += p; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum) }
  return { n, wins: pnls.filter(x => x > 0).length, winRate: round(pnls.filter(x => x > 0).length / n, 4), avgPnl: round(sum / n, 4), sumPnl: round(sum, 4), drawdownUsd: round(dd, 4) }
}



export function rollbackStatus(stateRoot) {
  const p = rollbackPaths(stateRoot)
  const st = readJson(p.file, null)
  if (!st) return { status: 'not_run', classic: null, one: null, history: [], note: '回滚监控尚未运行；将在下一个 5 分钟调度或 /evolution/rollback/tick 后开始跟踪。' }
  return st
}

export async function runRollbackMonitor({ stateRoot = process.env.D01_STATE_DIR || join(homedir(), '.dsh', 'd01-quant'), now = Date.now(), rollbackOne = rollbackOneActive, persist = true } = {}) {
  const p = rollbackPaths(stateRoot)
  const prev = readJson(p.file, {}) || {}
  const history = Array.isArray(prev.history) ? prev.history : []
  const cfg = loadConfig()
  const candidates = Array.isArray(readJson(p.candidates, [])) ? readJson(p.candidates, []) : []
  const autotrain = readJson(p.autotrain, {}) || {}
  const journal = Array.isArray(autotrain.journal) ? autotrain.journal : []
  const robustness = readJson(join(p.stateRoot, 'state', 'classic-robustness.json'), null)
  const champion = candidates.find(c => c && c.status === 'champion') ?? null
  const newHistory = []
  let classicView = prev.classic ?? null
  if (champion) {
    const promotedAt = champion.promotedAt ?? null
    const pms = ms(promotedAt)
    const preRows = journal.filter(r => Number.isFinite(ms(r.at)) && ms(r.at) < pms).slice(-20)
    const postRows = journal.filter(r => Number.isFinite(ms(r.at)) && ms(r.at) >= pms)
    const pre = tradeStats(preRows); const post = tradeStats(postRows)
    // Realised training-book drawdown from the post-promotion trades: peak-to-
    // trough of cumulative net PnL, as a % of the training capital.
    let cum = 0, peak = 0, dd = 0
    for (const r of postRows) { cum += num(r.pnl); peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum) }
    const capital = num(autotrain.capitalUsd ?? autotrain.startEquity ?? 500, 500) || 500
    const drawdownPct = round(dd / Math.max(1, capital) * 100, 2)
    let decision = evaluateClassicRollback({ promotedAt, now, post, pre, drawdownPct, thresholds: cfg.training?.rollback?.classic ?? {} })
    const robustnessTrigger = Boolean(robustness && robustness.championId && robustness.championId === champion.id && robustness.stable === false)
    // Robustness audit is a WARNING/evidence label, not an automatic demotion:
    // post-promotion trades are what the rollback thresholds act on. If the
    // multi-window audit is weak but the live post-promotion trades are fine
    // (here: 7 trades, win rate 71%), keep the champion on probation and say
    // so; if post trades/drawdown subsequently breach thresholds, roll back.
    // A decision to demote purely on retrospective windows would also fire
    // before any new evidence arrived and would ignore the live trades.
    const robustnessNote = robustnessTrigger
      ? ` 稳健性审计为弱证据（${robustness.windows ?? '?'} 个验证前窗口门控 ${robustness.primary?.passCount ?? '?'}/${robustness.windows ?? '?'}，均值差 ${robustness.primary?.meanNetDiff ?? '?'}U/窗口，单侧置换 p=${robustness.primary?.permutationOneSidedP ?? '?'}，BH 幸存 ${robustness.multipleComparisons?.bh05 ?? 0}）：不把验证窗口的 9 笔改善当作稳定 edge；继续按后续成交/回撤监控，未来候选需通过多窗口与多重比较门槛。`
      : ''
    classicView = { ...decision, championId: champion.id, promotedAt, parent: { weights: champion.parent?.weights ?? null, tuning: champion.parent?.tuning ?? null }, checkedAt: new Date(now).toISOString(), pre, post, reason: `${decision.reason}${robustnessNote}`, robustness: robustness && robustness.championId === champion.id ? { stable: robustness.stable, verdict: robustness.verdict, primary: robustness.primary, multipleComparisons: robustness.multipleComparisons, auditPath: robustness.auditPath ?? null, note: robustnessNote.trim() || null } : null, evidence: robustnessTrigger ? 'weak_robustness_keep_on_probation' : 'normal' }
    if (decision.action === 'rollback') {
      try {
        const parent = champion.parent ?? {}
        saveConfig({ strategies: { weights: { ...(parent.weights ?? {}) }, tuning: { ...(parent.tuning ?? {}) } } })
        const all = readJson(p.candidates, []) || []
        const cur = all.find(c => c.id === champion.id)
        if (cur) { cur.status = 'rolled_back'; cur.rolledBackAt = new Date(now).toISOString(); cur.rollbackReason = decision.reason; cur.rollbackTo = { weights: parent.weights ?? {}, tuning: parent.tuning ?? {} } }
        writeJson(p.candidates, all)
        try { saveTrace({ reason: `自动回滚经典 champion ${champion.id}：${decision.reason}`, source: 'auto_rollback', context: { championId: champion.id, post: decision.post, pre: decision.pre, drawdownPct }, plans: [] }) } catch { /* best effort */ }
        classicView.rollback = { ok: true, at: new Date(now).toISOString(), restored: { weights: parent.weights ?? {}, tuning: parent.tuning ?? {} } }
        newHistory.push({ at: new Date(now).toISOString(), kind: 'classic', action: 'rollback', reason: decision.reason, championId: champion.id })
      } catch (error) {
        classicView.rollback = { ok: false, error: String(error?.message ?? error).slice(0, 200) }
        newHistory.push({ at: new Date(now).toISOString(), kind: 'classic', action: 'rollback_failed', reason: `${decision.reason}；回滚执行失败：${classicView.rollback.error}`, championId: champion.id })
      }
    } else if (prev.classic?.status !== decision.status) {
      newHistory.push({ at: new Date(now).toISOString(), kind: 'classic', action: decision.status, reason: decision.reason, championId: champion.id })
    }
  } else {
    classicView = { ...(prev.classic ?? {}), status: 'no_champion', action: 'hold', reason: '当前没有已落地的经典 champion（可能刚回滚或尚未晋级）；无需回滚监控。', checkedAt: new Date(now).toISOString() }
  }

  let oneView = prev.one ?? null
  const active = readJson(p.oneActive, null)
  let outcomes = []
  try { outcomes = readFileSync(p.outcomes, 'utf8').trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean) } catch { outcomes = [] }
  if (active?.version) {
    const decision = evaluateOneRollback({ active, outcomes, now, thresholds: cfg.training?.rollback?.one ?? {} })
    oneView = { ...decision, checkedAt: new Date(now).toISOString() }
    if (decision.action === 'rollback') {
      try {
        const rb = await rollbackOne({ stateRoot })
        oneView.rollback = rb
        oneView.status = rb?.ok ? 'rolled_back' : 'rollback_failed'
        oneView.reason = `${decision.reason}${rb?.ok ? ` 已回滚到 ${rb.rolledBackTo ?? active?.previousActive?.version ?? '旧版'}（v3 loop 已重启）` : ` 回滚失败：${rb?.error ?? rb?.note ?? '未知'}`}`
        newHistory.push({ at: new Date(now).toISOString(), kind: 'one', action: rb?.ok ? 'rollback' : 'rollback_failed', reason: oneView.reason, from: active.version, to: rb?.rolledBackTo ?? active?.previousActive?.version ?? null })
      } catch (error) {
        oneView.rollback = { ok: false, error: String(error?.message ?? error).slice(0, 200) }; oneView.status = 'rollback_failed'
        oneView.reason = `${decision.reason} 回滚执行异常：${oneView.rollback.error}`
        newHistory.push({ at: new Date(now).toISOString(), kind: 'one', action: 'rollback_failed', reason: oneView.reason, from: active.version })
      }
    } else if (prev.one?.status !== decision.status) {
      newHistory.push({ at: new Date(now).toISOString(), kind: 'one', action: decision.status, reason: decision.reason, activeVersion: active.version })
    }
  } else {
    oneView = { ...(prev.one ?? {}), status: 'no_active', action: 'hold', reason: '没有 active ONE 模型；无需回滚监控。', checkedAt: new Date(now).toISOString() }
  }

  const next = { at: new Date(now).toISOString(), classic: classicView, one: oneView, history: [...history, ...newHistory].slice(-60) }
  if (persist) writeJson(p.file, next)
  return next
}

export { evaluateClassicRollback, evaluateOneRollback, ROLLBACK_DEFAULTS }
export default { runRollbackMonitor, rollbackStatus, evaluateClassicRollback, evaluateOneRollback, ROLLBACK_DEFAULTS, rollbackPaths }
