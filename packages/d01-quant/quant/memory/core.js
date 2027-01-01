/**
 * D-01 Evolution Memory — structured core (private enhancement).
 *
 * Raw events are evidence, not decisions. This layer folds audited evidence into
 * a small per-instrument/regime asset: sample counts, win rate, expectancy,
 * quality flags, constraints and references back to audits/experiences. The
 * engine reads it on every tick: pending critical audits can block new entries,
 * and caution states halve the risk budget. Every influence is logged as a
 * `core.guard` event, so the correction itself is auditable.
 */
import { memoryDb } from './store.js'

function dbOf(db) { return db ?? memoryDb() }
function parse(text, fallback = null) {
  if (text === null || text === undefined || text === '') return fallback
  if (typeof text === 'object') return text
  try { return JSON.parse(text) } catch { return fallback }
}
function startOfDays(days) { return Date.now() - Math.max(1, days) * 86400000 }

/** Fold events + audits + validated experiences into `memory_core`. */
export function structuredCore(db, { from = startOfDays(30), to = Date.now(), minSamples = 3 } = {}) {
  db = dbOf(db)
  const decisions = db.prepare(`SELECT instrument, regime, payload, occurred_at FROM memory_events
    WHERE type = 'decision' AND occurred_at BETWEEN ? AND ? ORDER BY occurred_at DESC LIMIT 6000`).all(from, to)
  const trades = db.prepare(`SELECT instrument, regime, payload, occurred_at FROM memory_events
    WHERE type = 'execution.order' AND occurred_at BETWEEN ? AND ? ORDER BY occurred_at DESC LIMIT 6000`).all(from, to)
  const audits = db.prepare("SELECT id, instrument, severity, rule FROM memory_audit WHERE status = 'pending'").all()
  const experiences = db.prepare("SELECT id, scope, status, metrics, test_spec FROM memory_experiences WHERE status IN ('validated','validating','candidate')").all()

  const cells = new Map()
  const cell = (key, regime) => {
    const id = `${key}|${regime ?? '*'}`
    if (!cells.has(id)) cells.set(id, { instrument: key, regime: regime ?? '*', decisions: 0, trades: 0, wins: 0, pnl: 0, auditCritical: 0, auditWarning: 0, constraints: [], experienceIds: [], auditIds: [], riskAvoid: false })
    return cells.get(id)
  }
  const perInstrument = new Map()
  for (const row of decisions) {
    if (!row.instrument) continue
    const item = cell(row.instrument, row.regime)
    item.decisions += 1
    if (!perInstrument.has(row.instrument)) perInstrument.set(row.instrument, { critical: 0, warning: 0, ids: [] })
  }
  for (const row of trades) {
    const payload = parse(row.payload, {}) ?? {}
    if (String(payload.action ?? '').toLowerCase() !== 'close' || !row.instrument) continue
    const item = cell(row.instrument, row.regime)
    item.trades += 1
    if (Number(payload.pnl) > 0) item.wins += 1
    item.pnl += Number(payload.pnl) || 0
  }
  for (const row of audits) {
    if (!row.instrument) continue
    const agg = perInstrument.get(row.instrument) ?? { critical: 0, warning: 0, ids: [] }
    if (row.severity === 'critical') agg.critical += 1
    else if (row.severity === 'warning') agg.warning += 1
    agg.ids.push(row.id)
    perInstrument.set(row.instrument, agg)
  }
  for (const item of cells.values()) {
    const agg = perInstrument.get(item.instrument)
    if (agg) {
      item.auditCritical = agg.critical
      item.auditWarning = agg.warning
      item.auditIds = agg.ids.slice(0, 20)
    }
    if (item.auditCritical > 0) item.constraints.push('存在未处理的关键审计，禁止新开仓')
    if (item.auditWarning > 0) item.constraints.push('存在待人工修正的数据，风险预算减半')
  }
  for (const exp of experiences) {
    const scope = parse(exp.scope, {}) ?? {}
    const metrics = parse(exp.metrics, {}) ?? {}
    const spec = parse(exp.test_spec, {}) ?? {}
    const riskAvoid = spec.intent === 'risk-avoid' || spec.claim === 'risk_avoid'
    if (riskAvoid) {
      // Validated risk-avoidance lessons are survival rules: pause NEW entries
      // for that instrument / regime (existing positions are managed normally).
      // Only validated ones block; validating/candidate only warn via caution.
      if (exp.status !== 'validated') continue
      const target = scope.key ?? scope.instrument ?? spec.key ?? null
      if (!target) continue
      for (const item of cells.values()) {
        if (item.instrument !== target) continue
        if (scope.regime && item.regime !== '*' && scope.regime !== item.regime) continue
        item.constraints.push(`已验证风险规避经验「${exp.id}」：暂停该标的/状态新开仓（生存优先）`)
        item.experienceIds.push(exp.id)
        item.riskAvoid = true
      }
      continue
    }
    const expectancy = Number(metrics.expectancy ?? metrics.normal?.expectancy)
    const negative = expectancy < 0 || Number(metrics.netPnl) < 0 || Number(metrics.pnl) < 0
    if (!negative || exp.status === 'candidate') continue
    const target = scope.key ?? scope.instrument ?? null
    if (!target) continue
    for (const item of cells.values()) {
      if (item.instrument !== target) continue
      if (scope.regime && item.regime !== '*' && scope.regime !== item.regime) continue
      item.constraints.push(`已验证经验「${exp.id}」证据偏负，风险预算减半`)
      item.experienceIds.push(exp.id)
    }
  }
  const upsert = db.prepare(`INSERT INTO memory_core
    (id, instrument, regime, quality, samples, win_rate, expectancy, constraints, experience_ids, audit_ids, version, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(id) DO UPDATE SET quality = excluded.quality, samples = excluded.samples, win_rate = excluded.win_rate,
      expectancy = excluded.expectancy, constraints = excluded.constraints, experience_ids = excluded.experience_ids,
      audit_ids = excluded.audit_ids, version = memory_core.version + 1, updated_at = excluded.updated_at`)
  const now = Date.now()
  const rows = []
  for (const item of cells.values()) {
    const winRate = item.trades ? Number(((item.wins / item.trades) * 100).toFixed(1)) : null
    const expectancy = item.trades ? Number((item.pnl / item.trades).toFixed(2)) : null
    let quality = 'ok'
    if (item.auditCritical > 0) quality = 'blocked'
    else if (item.auditWarning > 0 || item.constraints.length) quality = 'caution'
    else if (item.trades + item.decisions < minSamples) quality = 'thin'
    upsert.run(`core:${item.instrument}:${item.regime}`, item.instrument, item.regime, quality, item.trades + item.decisions,
      winRate, expectancy, JSON.stringify(item.constraints), JSON.stringify(item.experienceIds), JSON.stringify(item.auditIds), now)
    rows.push({ id: `core:${item.instrument}:${item.regime}`, ...item, quality, winRate, expectancy })
  }
  db.prepare("INSERT OR REPLACE INTO memory_meta (key, value) VALUES ('core.built_at', ?)").run(String(now))
  return { built: rows.length, minSamples, cells: rows }
}

export function coreStatus(db) {
  db = dbOf(db)
  const rows = db.prepare('SELECT * FROM memory_core ORDER BY quality, updated_at DESC LIMIT 200').all()
  const counts = { ok: 0, caution: 0, blocked: 0, thin: 0 }
  for (const row of rows) counts[row.quality] = (counts[row.quality] ?? 0) + 1
  const builtAt = Number(db.prepare("SELECT value FROM memory_meta WHERE key = 'core.built_at'").get()?.value ?? 0)
  return {
    counts,
    builtAt,
    cells: rows.map(row => ({
      ...row,
      constraints: parse(row.constraints, []) ?? [],
      experienceIds: parse(row.experience_ids, []) ?? [],
      auditIds: parse(row.audit_ids, []) ?? [],
    })),
  }
}

/**
 * Read the core for the next tick. Kept synchronous and small: one indexed read,
 * no writes, and it never throws into the trading path (caller wraps anyway).
 */
export function gateFor(instruments, { db, config } = {}) {
  db = dbOf(db)
  const core = config?.memory?.core ?? {}
  const enabled = core.enabled !== false
  const blockOnCritical = core.blockOnCritical !== false
  const cautionBias = Number(core.cautionBias ?? 0.5) || 0.5
  const result = { enabled, blockOpen: new Set(), bias: {}, gates: [], notes: [] }
  if (!enabled) return result
  const rows = db.prepare('SELECT * FROM memory_core').all()
  const byKey = new Map(rows.map(row => [row.id, row]))
  // 1.0.121: validated risk-avoidance experiences are survival rules; read them
  // directly so the block works even when the symbol/regime has no memory_core
  // cell yet (e.g. a symbol with failure lessons but no recent paper decisions).
  const riskAvoidRules = []
  try {
    for (const row of db.prepare("SELECT id, scope, test_spec FROM memory_experiences WHERE status = 'validated'").all()) {
      const spec = parse(row.test_spec, {}) ?? {}
      if (!(spec.intent === 'risk-avoid' || spec.claim === 'risk_avoid')) continue
      const scope = parse(row.scope, {}) ?? {}
      const key = scope.key ?? scope.instrument ?? spec.key ?? null
      if (key) riskAvoidRules.push({ id: row.id, key: String(key), regime: scope.regime ?? spec.regime ?? null })
    }
  } catch { /* experience read optional */ }
  // 核心表是批处理产物，可能落后于最新审计；闸门直接读未处理审计兜底，
  // 保证“关键数据有问题就禁止新开仓”不会被旧缓存绕过。
  const live = db.prepare(`SELECT instrument, severity, COUNT(*) AS n FROM memory_audit
    WHERE status = 'pending' AND severity IN ('critical', 'warning') AND instrument IS NOT NULL
    GROUP BY instrument, severity`).all()
  const critical = new Map()
  const warning = new Map()
  for (const row of live) {
    if (row.severity === 'critical') critical.set(row.instrument, Number(row.n) || 1)
    else warning.set(row.instrument, Number(row.n) || 1)
  }
  for (const item of instruments ?? []) {
    const key = item.key
    const regime = item.regime?.id ?? '*'
    const avoidRule = riskAvoidRules.find(r => r.key === key && (!r.regime || r.regime === regime))
    if (avoidRule && core.riskAvoidBlock !== false) {
      result.blockOpen.add(key)
      result.gates.push({ key, label: item.label, action: 'block_open', quality: 'risk_avoid', reason: `已验证风险规避经验「${avoidRule.id}」：暂停该标的/状态新开仓（生存优先）` })
      continue
    }
    const exact = byKey.get(`core:${key}:${regime}`)
    const wildcard = byKey.get(`core:${key}:*`)
    const cell = exact ?? wildcard
    const constraints = parse(cell?.constraints, []) ?? []
    const criticalCount = critical.get(key) ?? 0
    const warningCount = warning.get(key) ?? 0
    if ((criticalCount > 0 || cell?.quality === 'blocked') && blockOnCritical) {
      result.blockOpen.add(key)
      result.gates.push({ key, label: item.label, action: 'block_open', quality: 'blocked', reason: criticalCount > 0 ? `有 ${criticalCount} 条关键数据审计未处理` : '关键数据审计未通过' })
      continue
    }
    // 1.0.121: validated risk-avoidance experience → pause new entries for this
    // instrument/regime. Existing positions are untouched (gate only blocks opens).
    const riskAvoid = constraints.find(text => /风险规避经验/.test(String(text)))
    if (riskAvoid && core.riskAvoidBlock !== false) {
      result.blockOpen.add(key)
      result.gates.push({ key, label: item.label, action: 'block_open', quality: 'risk_avoid', reason: riskAvoid })
      continue
    }
    if (warningCount > 0 || cell?.quality === 'caution') {
      result.bias[key] = cautionBias
      result.gates.push({ key, label: item.label, action: 'reduce_risk', quality: 'caution', reason: warningCount > 0 ? `有 ${warningCount} 条待修正数据` : (constraints[0] ?? '核心标注需谨慎') })
    }
  }
  if (result.gates.length) result.notes.push(`${result.gates.length} 个标的受核心修正层影响`)
  return result
}
