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
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { listCandidates, verifyCandidate, promoteCandidate } from './world/strategy-evolve.js'
import { loadConfig } from './config.js'

const FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'classic-evolve.json')
const load = () => { try { return JSON.parse(readFileSync(FILE, 'utf8')) } catch { return { at: null, checked: 0, verified: 0, promoted: 0, candidates: 0, errors: [], note: '尚未运行' } } }
function save(state) { try { mkdirSync(dirname(FILE), { recursive: true }); writeFileSync(FILE, JSON.stringify(state, null, 2)) } catch { /* best effort */ } return state }

export function classicEvolutionStatus() {
  const st = load()
  let candidates = []
  try { candidates = listCandidates().map(c => ({ id: c.id, status: c.status, sample: c.sample ?? null, createdAt: c.createdAt ?? null, validationPassed: c.validation?.passed === true, promotedAt: c.promotedAt ?? null })).slice(0, 8) } catch { /* best effort */ }
  return { ...st, candidates }
}

export async function autoEvolveClassic({ now = Date.now(), verify = verifyCandidate, promote = promoteCandidate, list = listCandidates, enabled = null, persist = true } = {}) {
  const cfg = loadConfig()
  const on = enabled === null ? cfg.training?.autoEvolve !== false : enabled !== false
  const out = { at: new Date(now).toISOString(), enabled: on, checked: 0, verified: 0, promoted: 0, candidates: 0, errors: [], note: '' }
  const finish = (value) => persist ? save(value) : value
  if (!on) { out.note = '经典策略自动进化已关闭（training.autoEvolve=false）'; return finish({ ...out, ...load(), at: out.at, note: out.note }) }
  let rows = []
  try { rows = list() } catch (e) { out.errors.push(`list: ${String(e?.message ?? e).slice(0, 120)}`); finish(out); return out }
  out.candidates = rows.length
  // Oldest waiting candidates first (so the 4h window actually gets checked),
  // but cap network-backed verifications per pass (scheduler every 5min).
  const ordered = [...rows].sort((a, b) => {
    if ((a.status === 'eligible') !== (b.status === 'eligible')) return a.status === 'eligible' ? -1 : 1
    return String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''))
  })
  let attempts = 0
  for (const c of ordered) {
    if (!c?.id) continue
    out.checked += 1
    try {
      // Already validated & passed (e.g. promotion failed earlier) → retry promote.
      if (c.status === 'eligible' && c.validation?.passed === true) {
        promote(c.id)
        out.promoted += 1
        continue
      }
      if (c.status !== 'candidate') continue
      if (attempts >= 6) continue
      attempts += 1
      const result = await verify(c.id)
      out.verified += 1
      if (result?.passed === true) {
        try { promote(c.id); out.promoted += 1 }
        catch (e) { out.errors.push(`promote ${c.id}: ${String(e?.message ?? e).slice(0, 120)}`) }
      }
    } catch (e) {
      const msg = String(e?.message ?? e).slice(0, 160)
      // "independent validation window not ended" is normal; don't spam errors.
      if (!/窗口尚未结束|not ended|尚未结束/i.test(msg)) out.errors.push(`verify ${c.id}: ${msg}`)
    }
  }
  out.errors = out.errors.slice(-6)
  const waiting = rows.filter(c => c.status === 'candidate').length
  out.waiting = waiting
  out.note = out.promoted ? `已自动晋级 ${out.promoted} 个经典策略候选（4h 独立前瞻验证通过；小步调整+压力/回撤门控）` : (out.errors.length ? `有 ${out.errors.length} 个验证错误，稍后重试` : (rows.length ? `${waiting} 个经典策略候选等待 4h 独立前瞻窗口/样本（自动验证，无需人工批准）` : '暂无经典策略候选（需 ≥5 笔已平仓交易才开始进化）'))
  const prev = load()
  return finish({ ...prev, ...out, history: [...(prev.history ?? []), { at: out.at, verified: out.verified, promoted: out.promoted, errors: out.errors.length }].slice(-40) })
}
