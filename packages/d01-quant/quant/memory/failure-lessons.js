/**
 * Failure memory + loss guards (1.0.108).
 *
 * Falsified/expired experiences used to be deleted within 1h and learned
 * nothing. Losing clusters in the full-close ledger were not persisted either.
 * This module keeps a bounded, deduplicated list of actionable failure lessons
 * (state/failure-lessons.json), derives short-lived symbol/side-regime guards
 * from full round trips (state/loss-guards.json), and exposes them to the
 * engine / coach / UI. Only full round trips count; partial risk cuts never
 * create a "loss lesson".
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from '../paths.js'
import { fullCloseTrades, groupTrades, tradeNet, summarizeTrades } from '../trade-stats.js'

const LESSON_FILE = () => join(stateDir(), 'failure-lessons.json')
const GUARD_FILE = () => join(stateDir(), 'loss-guards.json')
const MAX_LESSONS = 120
const GUARD_TTL_HOURS = 4

function readJson(file, fallback) { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return fallback } }
function writeJson(file, value) {
  try { mkdirSync(stateDir(), { recursive: true }); const tmp = file + '.tmp'; writeFileSync(tmp, JSON.stringify(value, null, 2)); renameSync(tmp, file); return true } catch { return false }
}
export function failureLessonsPath() { return LESSON_FILE() }
export function lossGuardsPath() { return GUARD_FILE() }

export function getFailureLessons() {
  const v = readJson(LESSON_FILE(), null)
  return Array.isArray(v?.lessons) ? v : { schema: 'd01-failure-lessons/v1', updatedAt: null, lessons: [] }
}

export function recordFailureLesson({ title, lesson, scope = {}, evidence = {}, source = 'system', signature = null, now = Date.now() } = {}) {
  if (!title || !lesson) return { ok: false, error: 'title+lesson required' }
  const store = getFailureLessons()
  const sig = signature || `${source}|${scope.key ?? ''}|${scope.regime ?? ''}|${scope.side ?? ''}|${scope.symbol ?? ''}|${String(title).slice(0, 60)}`
  const at = new Date(now).toISOString()
  const existing = store.lessons.find(x => x.signature === sig)
  if (existing) {
    existing.count = Number(existing.count || 1) + 1
    existing.lastAt = at
    existing.evidence = { ...(existing.evidence || {}), ...evidence }
    existing.lesson = lesson
  } else {
    store.lessons.unshift({ id: `fail_${Math.abs(hash(sig))}`, signature: sig, title, lesson, scope, evidence, source, count: 1, firstAt: at, lastAt: at })
  }
  store.lessons = store.lessons.filter(x => now - Date.parse(x.lastAt || at) < 14 * 86400000).slice(0, MAX_LESSONS)
  store.updatedAt = at
  writeJson(LESSON_FILE(), store)
  return { ok: true, lesson: existing || store.lessons[0], total: store.lessons.length }
}

function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0; return h }

/** Turn a falsified/expired experience into a persistent failure lesson. */
export function learnExperienceFailure(experience, metrics = {}, outcome = 'falsified', { now = Date.now() } = {}) {
  if (!experience) return { ok: false }
  const spec = experience.testSpec || {}
  const scope = { key: spec.key ?? experience.scope?.key ?? null, regime: spec.regime ?? experience.scope?.regime ?? null }
  const cmp = metrics?.verdict || {}
  const delta = metrics?.verdict?.delta ?? metrics?.delta ?? null
  const sample = metrics?.sample ?? null
  const desc = [scope.key, scope.regime].filter(Boolean).join(' / ')
  const title = `${desc || '当前设置'}：${outcome === 'falsified' ? '当前方向被镜像打穿' : '当前规则没有可验证优势'}`
  const lesson = outcome === 'falsified'
    ? `在 ${desc || '该范围'}，当前规则方向的反向镜像更好（Δ期望 ${delta ?? '—'}，样本 ${sample ?? '—'}）→ 避免在该范围顺势追单/加码；同条件优先降权或观望。`
    : `在 ${desc || '该范围'}，正反镜像无差异（样本 ${sample ?? '—'}）→ 没有可验证 edge，不要重仓，等待更多样本。`
  return recordFailureLesson({ title, lesson, scope, evidence: { outcome, sample, delta, verdict: cmp.label ?? null, hypothesis: experience.hypothesis ?? null }, source: 'experience', signature: `experience|${scope.key ?? ''}|${scope.regime ?? ''}|${experience.title ?? ''}`, now })
}

export function forgetFailureLessons(ids = []) {
  const store = getFailureLessons(); const drop = new Set(ids)
  store.lessons = store.lessons.filter(x => !drop.has(x.id)); store.updatedAt = new Date().toISOString(); writeJson(LESSON_FILE(), store); return store
}

function sideRegimeKey(regime, side) { return `${regime || 'unknown'}|${side || '?'}` }

/**
 * Derive loss guards from full round trips (primary + shadow combined).
 * A symbol is blocked for GUARD_TTL_HOURS when it has >=5 full closes with
 * winRate <=25% and negative net, or >=8 with net<0 and winRate<40%.
 * A side within a regime is blocked when n>=12, winRate<=30% and net<0.
 * These are deliberately conservative and expire, so a regime change is not
 * permanently banned by old trades.
 */
export function computeLossGuards(trades = [], { now = Date.now(), ttlHours = GUARD_TTL_HOURS } = {}) {
  const full = fullCloseTrades(trades)
  const symbols = {}
  const bySymbol = groupTrades(full, t => t.key || t.symbol)
  for (const row of bySymbol) {
    if (!row.k || !row.k.endsWith('USDT')) continue
    const reason = row.n >= 5 && row.winRate <= 25 && row.net < 0
      ? `${row.n} 笔完整交易，胜率 ${row.winRate}%，净 ${row.net}U → 暂停该标的`
      : (row.n >= 8 && row.net < 0 && row.winRate < 40 ? `${row.n} 笔完整交易，胜率 ${row.winRate}%，净 ${row.net}U → 暂停该标的` : null)
    if (reason) symbols[row.k] = { reason, n: row.n, winRate: row.winRate, net: row.net, at: new Date(now).toISOString(), until: new Date(now + ttlHours * 3600000).toISOString() }
  }
  const sides = {}
  const bySide = groupTrades(full, t => sideRegimeKey(t.regime, t.side))
  for (const row of bySide) {
    if (!row.k.includes('|')) continue
    if (row.n >= 12 && row.winRate <= 30 && row.net < 0) sides[row.k] = { reason: `${row.k}：${row.n} 笔完整交易，胜率 ${row.winRate}%，净 ${row.net}U → 该 regime 的该方向暂停`, n: row.n, winRate: row.winRate, net: row.net, at: new Date(now).toISOString(), until: new Date(now + ttlHours * 3600000).toISOString() }
  }
  return { schema: 'd01-loss-guards/v1', updatedAt: new Date(now).toISOString(), ttlHours, symbols, sides }
}

/** Persist failure lessons from losing clusters + refresh loss guards. */
export function learnFromTrades(trades = [], { now = Date.now(), ttlHours = GUARD_TTL_HOURS } = {}) {
  const full = fullCloseTrades(trades)
  const summary = summarizeTrades(trades)
  let lessonCount = 0
  const bySymbol = groupTrades(full, t => t.key)
  for (const row of bySymbol.filter(r => r.n >= 4 && r.net < 0).sort((a, b) => a.net - b.net).slice(0, 6)) {
    if (!row.k) continue
    recordFailureLesson({
      title: `标的 ${row.k} 近期亏损`, lesson: `${row.k} 完整回合 ${row.n} 笔，胜率 ${row.winRate}%，净 ${row.net}U（均价 ${row.avg}U/笔）→ 暂停/降权该标的，先观察。`,
      scope: { key: row.k, symbol: row.k }, evidence: { n: row.n, winRate: row.winRate, net: row.net, avg: row.avg },
      source: 'trades', signature: `symbol|${row.k}`, now,
    }); lessonCount += 1
  }
  const byRegime = groupTrades(full, t => t.regime)
  for (const row of byRegime.filter(r => r.n >= 5 && r.net < 0).sort((a, b) => a.net - b.net).slice(0, 4)) {
    recordFailureLesson({
      title: `regime ${row.k} 亏损集中`, lesson: `「${row.k}」阶段完整回合 ${row.n} 笔，胜率 ${row.winRate}%，净 ${row.net}U → 该阶段小仓/降频，避免追单。`,
      scope: { regime: row.k }, evidence: { n: row.n, winRate: row.winRate, net: row.net, avg: row.avg },
      source: 'trades', signature: `regime|${row.k}`, now,
    }); lessonCount += 1
  }
  const bySide = groupTrades(full, t => sideRegimeKey(t.regime, t.side))
  for (const row of bySide.filter(r => r.n >= 8 && r.net < 0 && r.winRate < 45).sort((a, b) => a.net - b.net).slice(0, 4)) {
    recordFailureLesson({
      title: `${row.k} 方向亏损`, lesson: `${row.k} 完整回合 ${row.n} 笔，胜率 ${row.winRate}%，净 ${row.net}U → 该方向在对应 regime 暂缓。`,
      scope: { key: row.k.split('|')[0], regime: row.k.split('|')[0], side: row.k.split('|')[1] }, evidence: { n: row.n, winRate: row.winRate, net: row.net, avg: row.avg },
      source: 'trades', signature: `side|${row.k}`, now,
    }); lessonCount += 1
  }
  const guards = computeLossGuards(trades, { now, ttlHours })
  writeJson(GUARD_FILE(), guards)
  return { ok: true, lessonCount, guards: { symbols: Object.keys(guards.symbols), sides: Object.keys(guards.sides) }, summary }
}

export function getLossGuards() {
  const v = readJson(GUARD_FILE(), null)
  if (!v || typeof v !== 'object') return { schema: 'd01-loss-guards/v1', symbols: {}, sides: {}, updatedAt: null }
  return v
}

/** Active guard sets (expired guards are ignored). */
export function activeLossGuards(now = Date.now()) {
  const g = getLossGuards(); const symbols = new Set(); const sides = new Set()
  for (const [k, v] of Object.entries(g.symbols || {})) if (Date.parse(v.until) > now) symbols.add(k)
  for (const [k, v] of Object.entries(g.sides || {})) if (Date.parse(v.until) > now) sides.add(k)
  return { symbols, sides, raw: g }
}

/** Compact text for LLM prompts (coach/brain) — recent failure lessons + active guards. */
export function failureLessonsPromptText({ limit = 8, now = Date.now() } = {}) {
  const store = getFailureLessons()
  const active = activeLossGuards(now)
  const lines = []
  for (const key of active.symbols) lines.push(`暂停 ${key}：${active.raw.symbols[key].reason}`)
  for (const key of active.sides) lines.push(`暂停 ${key}：${active.raw.sides[key].reason}`)
  for (const l of store.lessons.slice(0, limit)) lines.push(`教训[${l.source}]：${l.lesson}`)
  return lines.slice(0, limit + active.symbols.size + active.sides.size).join('\n')
}
