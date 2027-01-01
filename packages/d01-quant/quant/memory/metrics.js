import { tradeNet, tradeFees, isPartialClose } from '../trade-stats.js'
/**
 * Evolution Memory — metrics.
 *
 * Four coverage families from the plan, plus honest system/trading readings:
 *   - evidence completeness (trace with the evidence it needs / expected traces)
 *   - review coverage (runs with a review / runs that should have one)
 *   - experience validation coverage (validated due candidates / due candidates)
 *   - cognitive coverage (contexts with enough samples / defined contexts)
 *
 * Everything carries its sample size and time range; no ranking across
 * non-comparable data, and statistical association is never labelled as cause.
 */

function pct(part, total) {
  if (!total) return null
  return Number(((part / total) * 100).toFixed(1))
}

function parsePayload(row) {
  try { return JSON.parse(row.payload ?? '{}') } catch { return {} }
}

function closesIn(db, from, to, env = 'all') {
  const extra = env && env !== 'all' ? ' AND environment = ?' : ''
  const args = env && env !== 'all' ? [from, to, env] : [from, to]
  return db.prepare(`
    SELECT occurred_at, run_id, instrument, strategy_id, regime, payload FROM memory_events
    WHERE type = 'execution.order' AND occurred_at >= ? AND occurred_at <= ?${extra} ORDER BY occurred_at ASC
  `).all(...args).map(row => ({ ...row, p: parsePayload(row) }))
    // 1.0.108: full round trips only; partial risk cuts are not trades and
    // must not poison win rate / expectancy / strategy groups.
    .filter(row => row.p?.action === 'close' && !isPartialClose(row.p))
}

function decisionsIn(db, from, to, env = 'all') {
  const extra = env && env !== 'all' ? ' AND environment = ?' : ''
  const args = env && env !== 'all' ? [from, to, env] : [from, to]
  return db.prepare(`
    SELECT occurred_at, run_id, instrument, strategy_id, regime, availability, payload FROM memory_events
    WHERE type = 'decision' AND occurred_at >= ? AND occurred_at <= ?${extra} ORDER BY occurred_at ASC
  `).all(...args).map(row => ({ ...row, p: parsePayload(row) }))
}

function ticksIn(db, from, to, limit = 4000, env = 'all') {
  const extra = env && env !== 'all' ? ' AND environment = ?' : ''
  const args = env && env !== 'all' ? [from, to, env, limit] : [from, to, limit]
  return db.prepare(`
    SELECT occurred_at, run_id, availability, payload FROM memory_events
    WHERE type = 'market.snapshot' AND occurred_at >= ? AND occurred_at <= ?${extra}
    ORDER BY occurred_at ASC LIMIT ?
  `).all(...args).map(row => ({ ...row, p: parsePayload(row) }))
}

function grouping(rows, keyFn, valueFn) {
  const map = new Map()
  for (const row of rows) {
    const key = keyFn(row)
    if (key == null || key === '') continue
    const bucket = map.get(key) ?? { key, n: 0, wins: 0, pnl: 0, cost: 0 }
    bucket.n += 1
    if (valueFn(row).pnl > 0) bucket.wins += 1
    bucket.pnl += valueFn(row).pnl
    bucket.cost += valueFn(row).cost
    map.set(key, bucket)
  }
  return [...map.values()].map(bucket => ({
    key: bucket.key,
    n: bucket.n,
    winRate: pct(bucket.wins, bucket.n),
    avgPnl: bucket.n ? Number((bucket.pnl / bucket.n).toFixed(3)) : null,
    totalPnl: Number(bucket.pnl.toFixed(2)),
    cost: Number(bucket.cost.toFixed(3)),
  })).sort((a, b) => b.n - a.n)
}

function holdingBucket(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null
  const min = ms / 60000
  if (min < 30) return '<30m'
  if (min < 120) return '30m-2h'
  if (min < 480) return '2h-8h'
  return '8h+'
}

export function computeMetrics(db, options = {}) {
  const to = Number(options.to ?? Date.now())
  const from = Number(options.from ?? to - 30 * 86400000)
  const minSamples = Math.max(3, Number(options.minSamples ?? 5))
  const dueDays = Math.max(1, Number(options.dueDays ?? 7))
  const env = options.environment ?? 'all'
  const decisions = decisionsIn(db, from, to, env)
  const closes = closesIn(db, from, to, env)
  const ticks = ticksIn(db, from, to, 4000, env)

  // ---- evidence completeness ----------------------------------------------
  const complete = decisions.filter(row => row.availability === 'complete').length
  const partial = decisions.filter(row => row.availability === 'partial').length
  const unavailable = decisions.filter(row => row.availability === 'unavailable').length
  const tickComplete = ticks.filter(row => row.availability === 'complete').length

  // ---- review coverage ----------------------------------------------------
  const runRows = db.prepare(`
    SELECT run_id, MIN(occurred_at) AS started, MAX(occurred_at) AS ended,
      MAX(CASE WHEN type = 'review' THEN 1 ELSE 0 END) AS reviewed
    FROM memory_events WHERE type IN ('session.start','session.stop','review','execution.order')
      AND occurred_at >= ? AND occurred_at <= ? AND run_id IS NOT NULL
    GROUP BY run_id
  `).all(from, to)
  const expectedRuns = runRows.filter(row => row.started && row.ended - row.started > 60000)
  const reviewedRuns = expectedRuns.filter(row => row.reviewed)

  // ---- validation coverage ------------------------------------------------
  const experiences = db.prepare('SELECT * FROM memory_experiences ORDER BY created_at DESC').all()
  // 1.0.108: due = candidates created > 24h ago (not 7d, which outlived the
  // 12h retention); resolved = those with a verdict; passed = validated.
  // validated/terminal are independent lists (the old code intersected due
  // [candidate] with validated -> structurally always 0).
  const cohortMs = Math.min(Math.max(1, Number(dueDays) || 7), 1) * 86400000
  const due = experiences.filter(row => (Date.now() - Number(row.created_at || 0)) > cohortMs)
  const resolved = due.filter(row => ['validated', 'disputed', 'falsified', 'expired', 'archived'].includes(row.status))
  const terminal = experiences.filter(row => ['validated', 'disputed', 'falsified', 'expired', 'archived'].includes(row.status))
  const passed = experiences.filter(row => row.status === 'validated')
  const validated = passed

  // ---- cognitive coverage: instrument × regime ---------------------------
  const contexts = new Map()
  for (const tick of ticks) {
    for (const row of tick.p.instruments ?? []) {
      if (!row.key || !row.regime) continue
      const key = `${row.key}|${row.regime}`
      if (!contexts.has(key)) contexts.set(key, { instrument: row.key, regime: row.regime, cases: 0 })
    }
  }
  const cases = new Map()
  const lastSeen = new Map()
  for (const decision of decisions) {
    const key = `${decision.instrument}|${decision.regime}`
    cases.set(key, (cases.get(key) ?? 0) + 1)
    const at = Number(decision.occurred_at ?? 0) || 0
    if (at > (lastSeen.get(key) ?? 0)) lastSeen.set(key, at)
  }
  for (const [key, count] of cases) {
    if (!contexts.has(key)) {
      const [instrument, regime] = key.split('|')
      contexts.set(key, { instrument, regime, cases: 0 })
    }
    contexts.get(key).cases = count
  }
  // 1.0.110: "认知盲区" used to list zero-decision tick contexts (cases=0)
  // first, forever: 0/5 samples never changed and the UI looked frozen. Define
  // coverage over contexts that actually have decisions; show only low-sample
  // ACTIVE contexts (1..minSamples-1) sorted by progress, and report unseen
  // (0-decision) contexts separately. Add explicit key/minSamples for the UI.
  const contextList = [...contexts.values()].map(ctx => ({ ...ctx, key: ctx.instrument, minSamples, lastAt: lastSeen.get(`${ctx.instrument}|${ctx.regime}`) ?? null }))
  const activeContexts = contextList.filter(ctx => ctx.cases > 0)
  const covered = activeContexts.filter(ctx => ctx.cases >= minSamples)
  // 1.0.114: order blind spots by RECENCY first, then progress. Sorting only by
  // cases kept old dead contexts at 4/5 pinned to the top forever while fresh
  // training decisions progressed below; the list looked frozen ("all 4/5").
  const unknown = activeContexts.filter(ctx => ctx.cases < minSamples).sort((a, b) => ((b.lastAt ?? 0) - (a.lastAt ?? 0)) || (b.cases - a.cases) || String(a.key).localeCompare(String(b.key)))
  const unseen = contextList.filter(ctx => ctx.cases <= 0)

  // ---- trading / system ---------------------------------------------------
  const totalPnl = closes.reduce((sum, row) => sum + tradeNet(row.p), 0)
  const fees = closes.reduce((sum, row) => sum + tradeFees(row.p), 0)
  const funding = closes.reduce((sum, row) => sum + Number(row.p.funding ?? 0), 0)
  const wins = closes.filter(row => tradeNet(row.p) > 0)
  const grossWin = wins.reduce((sum, row) => sum + tradeNet(row.p), 0)
  const grossLoss = Math.abs(closes.filter(row => tradeNet(row.p) < 0).reduce((sum, row) => sum + tradeNet(row.p), 0))
  const equity = ticks.map(row => Number(row.p.equity)).filter(value => Number.isFinite(value))
  let peak = equity[0] ?? 0
  let maxDrawdown = 0
  for (const value of equity) {
    peak = Math.max(peak, value)
    if (peak > 0) maxDrawdown = Math.max(maxDrawdown, (peak - value) / peak)
  }
  const riskCount = db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE type = 'risk.action' AND occurred_at >= ? AND occurred_at <= ?").get(from, to).n
  const rejectCount = db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE type = 'execution.order' AND status = 'rejected' AND occurred_at >= ? AND occurred_at <= ?").get(from, to).n

  const latencyValues = []
  const failureCounts = new Map()
  for (const tick of ticks) {
    for (const row of tick.p.instruments ?? []) {
      if (Number.isFinite(Number(row.latencyMs))) latencyValues.push(Number(row.latencyMs))
    }
    for (const failure of tick.p.failures ?? []) {
      const key = failure.key ?? 'unknown'
      failureCounts.set(key, (failureCounts.get(key) ?? 0) + 1)
    }
  }
  const recurrence = [...failureCounts.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count).slice(0, 8)

  // fixed-benchmark degradation: first half vs second half expectancy
  const midpoint = from + (to - from) / 2
  const halves = {
    first: closes.filter(row => row.occurred_at < midpoint),
    second: closes.filter(row => row.occurred_at >= midpoint),
  }
  const avgPnl = rows => rows.length ? Number((rows.reduce((sum, row) => sum + Number(row.p.pnl ?? 0), 0) / rows.length).toFixed(3)) : null
  const firstHalf = avgPnl(halves.first)
  const secondHalf = avgPnl(halves.second)

  // decision → next close join, for strategy/regime outcome groups
  const byRunInstrument = new Map()
  for (const close of closes) {
    const key = `${close.run_id}|${close.instrument}`
    const list = byRunInstrument.get(key) ?? []
    list.push(close)
    byRunInstrument.set(key, list)
  }
  const joined = []
  for (const decision of decisions) {
    if (!['long', 'short'].includes(decision.p.direction)) continue
    const list = byRunInstrument.get(`${decision.run_id}|${decision.instrument}`) ?? []
    const match = list.find(close => close.occurred_at >= decision.occurred_at)
    if (!match) continue
    joined.push({
      decision, close: match,
      pnl: tradeNet(match.p),
      cost: tradeFees(match.p) + Number(match.p.funding ?? 0),
      strategy: decision.strategy_id ?? match.strategy_id ?? 'auto',
      regime: decision.regime ?? match.regime ?? 'unknown',
      market: decision.p.market ?? match.p.market ?? 'unknown',
      direction: decision.p.direction ?? match.p.direction ?? 'unknown',
      holdingMs: Number(match.p.holdingMs ?? 0),
    })
  }

  const openRiskRuns = new Set(db.prepare(`
    SELECT DISTINCT run_id FROM memory_events WHERE type = 'risk.action' AND occurred_at >= ? AND occurred_at <= ? AND run_id IS NOT NULL
  `).all(from, to).map(row => row.run_id))
  const runPnl = new Map()
  for (const close of closes) runPnl.set(close.run_id, (runPnl.get(close.run_id) ?? 0) + tradeNet(close.p))
  const intervened = [...openRiskRuns].map(runId => runPnl.get(runId) ?? 0)
  const nonIntervened = [...runPnl.entries()].filter(([runId]) => !openRiskRuns.has(runId)).map(([, value]) => value)

  return {
    ok: true,
    range: { from, to },
    evidence: {
      decisions: decisions.length,
      complete, partial, unavailable,
      completenessPct: pct(complete + partial, decisions.length),
      partialPct: pct(partial, decisions.length),
      unavailablePct: pct(unavailable, decisions.length),
      ticks: ticks.length,
      tickCompletenessPct: pct(tickComplete, ticks.length),
    },
    review: {
      expectedRuns: expectedRuns.length,
      reviewedRuns: reviewedRuns.length,
      coveragePct: expectedRuns.length ? pct(reviewedRuns.length, expectedRuns.length) : null,
      note: expectedRuns.length ? null : '还没有结束的会话，暂时无法计算复盘覆盖率',
    },
    validation: {
      due: due.length,
      validated: validated.length,
      resolved: resolved.length,
      coveragePct: due.length ? pct(resolved.length, due.length) : null,
      passRate: terminal.length ? pct(passed.length, terminal.length) : null,
      candidates: experiences.filter(row => row.status === 'candidate' || row.status === 'validating').length,
      falsified: experiences.filter(row => row.status === 'falsified').length,
      expired: experiences.filter(row => row.status === 'expired').length,
      total: experiences.length,
    },
    cognitive: {
      definedContexts: contextList.length,
      activeContexts: activeContexts.length,
      coveredContexts: covered.length,
      coveragePct: pct(covered.length, activeContexts.length),
      minSamples,
      unknown: unknown.slice(0, 40),
      unknownTotal: unknown.length,
      unseenContexts: unseen.length,
      note: activeContexts.length ? null : '还没有任何带决策的场景；认知覆盖率显示未知',
    },
    system: {
      trades: closes.length,
      winRate: pct(wins.length, closes.length),
      netPnl: Number(totalPnl.toFixed(2)),
      fees: Number(fees.toFixed(2)),
      funding: Number(funding.toFixed(2)),
      expectancy: closes.length ? Number((totalPnl / closes.length).toFixed(3)) : null,
      profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : null,
      maxDrawdownPct: Number((maxDrawdown * 100).toFixed(2)),
      avgHoldMin: (() => {
        const values = closes.map(row => Number(row.p.holdingMs ?? 0)).filter(value => value > 0)
        return values.length ? Number((values.reduce((sum, value) => sum + value, 0) / values.length / 60000).toFixed(1)) : null
      })(),
      riskActions: riskCount,
      rejections: rejectCount,
      dataGapPct: pct(ticks.filter(row => row.availability !== 'complete').length, ticks.length),
      avgLatencyMs: latencyValues.length ? Number((latencyValues.reduce((sum, value) => sum + value, 0) / latencyValues.length).toFixed(0)) : null,
      recurrence,
      benchmark: {
        firstHalfExpectancy: firstHalf,
        secondHalfExpectancy: secondHalf,
        deltaPct: firstHalf != null && secondHalf != null && firstHalf !== 0 ? Number((((secondHalf - firstHalf) / Math.abs(firstHalf)) * 100).toFixed(1)) : null,
      },
    },
    groups: {
      byMarket: grouping(joined, row => row.market, row => ({ pnl: row.pnl, cost: row.cost })),
      byStrategy: grouping(joined, row => row.strategy, row => ({ pnl: row.pnl, cost: row.cost })),
      byRegime: grouping(joined, row => row.regime, row => ({ pnl: row.pnl, cost: row.cost })),
      byDirection: grouping(joined, row => row.direction, row => ({ pnl: row.pnl, cost: row.cost })),
      byHolding: grouping(joined, row => holdingBucket(row.holdingMs), row => ({ pnl: row.pnl, cost: row.cost })),
      intervention: {
        n: intervened.length,
        avgPnl: intervened.length ? Number((intervened.reduce((sum, value) => sum + value, 0) / intervened.length).toFixed(2)) : null,
        baselineN: nonIntervened.length,
        baselineAvgPnl: nonIntervened.length ? Number((nonIntervened.reduce((sum, value) => sum + value, 0) / nonIntervened.length).toFixed(2)) : null,
      },
      experiences: (() => {
        const map = new Map()
        for (const exp of experiences) {
          const bucket = map.get(exp.status) ?? { status: exp.status, n: 0 }
          bucket.n += 1
          map.set(exp.status, bucket)
        }
        return [...map.values()]
      })(),
    },
    uncertainty: {
      note: '统计相关不等于因果；样本不足的上下文显示为未知，不按 0% 处理。分组结果仅在相同数据口径与时间范围内可比。',
      joinedSamples: joined.length,
    },
  }
}

export function cognitiveMatrix(db, options = {}) {
  const to = Number(options.to ?? Date.now())
  const from = Number(options.from ?? to - 30 * 86400000)
  const minSamples = Math.max(3, Number(options.minSamples ?? 5))
  const ticks = ticksIn(db, from, to)
  const cells = new Map()
  for (const tick of ticks) {
    for (const row of tick.p.instruments ?? []) {
      if (!row.key || !row.regime) continue
      const key = `${row.key}|${row.regime}`
      const cell = cells.get(key) ?? { instrument: row.key, regime: row.regime, cases: 0, lastAt: 0 }
      cell.cases += 1
      cell.lastAt = Math.max(cell.lastAt, tick.occurred_at)
      cells.set(key, cell)
    }
  }
  const decisions = decisionsIn(db, from, to)
  for (const decision of decisions) {
    const key = `${decision.instrument}|${decision.regime}`
    if (!cells.has(key)) cells.set(key, { instrument: decision.instrument, regime: decision.regime, cases: 0, lastAt: 0 })
    const cell = cells.get(key)
    cell.decisionCases = (cell.decisionCases ?? 0) + 1
  }
  const list = [...cells.values()].map(cell => ({
    ...cell,
    status: (cell.decisionCases ?? 0) >= minSamples ? 'covered' : 'unknown',
    note: (cell.decisionCases ?? 0) >= minSamples ? null : `样本 ${cell.decisionCases ?? 0} < ${minSamples}，结论未知`,
  }))
  return { minSamples, cells: list.sort((a, b) => (a.decisionCases ?? 0) - (b.decisionCases ?? 0)) }
}
