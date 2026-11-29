/**
 * Evolution Memory — read-side queries: decision trace, time river, graph
 * neighbourhoods, evidence gaps and the research export preview.
 */
import { graphQuery, listEvents, getEvent, listScenarios, getScenario, listExperiences, listExperiments, memoryStats, diskGuard, metaGet } from './store.js'

const MAX_TRACE = 400

function byTime(a, b) { return a.occurredAt - b.occurredAt }

export function decisionTrace(db, runId) {
  if (!runId) return null
  const events = listEvents(db, { runId, limit: MAX_TRACE, order: 'asc' }).events
  if (!events.length) return null
  const sessionStart = events.find(event => event.type === 'session.start') ?? null
  const sessionStop = events.find(event => event.type === 'session.stop') ?? null
  const tick = events.filter(event => event.type === 'market.snapshot')
  const decisions = events.filter(event => event.type === 'decision')
  const orders = events.filter(event => event.type === 'execution.order')
  const brains = events.filter(event => event.type === 'brain.report')
  const risks = events.filter(event => event.type === 'risk.action')
  const reviews = events.filter(event => event.type === 'review')
  const scenario = listScenarios(db, { runId, limit: 1 })[0] ?? null
  const chain = events.filter(event => event.type !== 'market.snapshot').sort(byTime).map(event => ({
    id: event.eventId,
    type: event.type,
    at: event.occurredAt,
    parentIds: event.parentIds,
    instrument: event.instrument,
    status: event.status,
    availability: event.availability,
    summary: summarize(event),
  }))
  return {
    runId,
    startedAt: sessionStart?.occurredAt ?? tick[0]?.occurredAt ?? null,
    stoppedAt: sessionStop?.occurredAt ?? reviews[0]?.occurredAt ?? null,
    counts: {
      ticks: tick.length,
      decisions: decisions.length,
      orders: orders.length,
      brain: brains.length,
      risk: risks.length,
      reviews: reviews.length,
    },
    scenario,
    session: { start: sessionStart, stop: sessionStop },
    firstTick: tick[0] ?? null,
    lastTick: tick[tick.length - 1] ?? null,
    events,
    chain,
    review: reviews[0]?.payload ?? null,
  }
}

export function summarize(event) {
  const p = event.payload ?? {}
  switch (event.type) {
    case 'decision':
      return [p.action ?? 'decision', p.key, p.direction, p.reason].filter(Boolean).join(' · ')
    case 'execution.order':
      return [p.action, p.key, p.side, p.price, p.pnl != null ? `PnL ${p.pnl}` : null].filter(Boolean).join(' · ')
    case 'brain.report':
      return [p.stance, p.conviction != null ? `${Math.round(Number(p.conviction) * 100)}%` : null, p.note].filter(Boolean).join(' · ')
    case 'risk.action':
      return [p.action, p.status, p.note].filter(Boolean).join(' · ')
    case 'review':
      return [p.trades != null ? `${p.trades} 笔` : null, p.winRate != null ? `胜率 ${p.winRate}%` : null, p.reasonText].filter(Boolean).join(' · ')
    case 'market.snapshot':
      return [p.equity != null ? `权益 ${Math.round(p.equity)} U` : null, p.instruments?.length ? `${p.instruments.length} 标的` : null, p.failures?.length ? `${p.failures.length} 失败` : null].filter(Boolean).join(' · ')
    case 'session.start':
      return [p.goals ? `目标 ${p.goals.profitPct ?? '—'}/${p.goals.lossPct ?? '—'}%` : null, p.transform].filter(Boolean).join(' · ')
    case 'session.stop':
      return [p.reason, p.equity != null ? `权益 ${Math.round(p.equity)} U` : null].filter(Boolean).join(' · ')
    case 'external.decision':
      return [p.instrument, p.action, '仅模拟'].filter(Boolean).join(' · ')
    default:
      return event.type
  }
}

export function river(db, { from, to } = {}) {
  const end = Number(to ?? Date.now())
  const start = Number(from ?? end - 30 * 86400000)
  const events = listEvents(db, { from: start, to: end, limit: 2000, order: 'asc' }).events
  const days = new Map()
  const runs = new Map()
  for (const event of events) {
    const day = new Date(event.occurredAt).toISOString().slice(0, 10)
    const bucket = days.get(day) ?? { day, decisions: 0, trades: 0, events: 0, equity: null, runs: new Set() }
    bucket.events += 1
    if (event.runId) bucket.runs.add(event.runId)
    if (event.type === 'decision') bucket.decisions += 1
    if (event.type === 'execution.order' && event.payload?.action === 'close') bucket.trades += 1
    if (event.type === 'market.snapshot' && event.payload?.equity != null) bucket.equity = event.payload.equity
    days.set(day, bucket)

    if (!event.runId) continue
    const run = runs.get(event.runId) ?? { runId: event.runId, start: event.occurredAt, end: event.occurredAt, status: 'running', decisions: 0, trades: 0, pnl: null, equityEnd: null }
    run.start = Math.min(run.start, event.occurredAt)
    run.end = Math.max(run.end, event.occurredAt)
    if (event.type === 'decision') run.decisions += 1
    if (event.type === 'execution.order' && event.payload?.action === 'close') run.trades += 1
    if (event.type === 'session.stop') { run.status = 'stopped'; run.pnl = event.payload?.pnl ?? run.pnl }
    if (event.type === 'market.snapshot') run.equityEnd = event.payload?.equity ?? run.equityEnd
    if (event.type === 'review') run.status = 'reviewed'
    runs.set(event.runId, run)
  }
  return {
    from: start,
    to: end,
    days: [...days.values()].sort((a, b) => a.day.localeCompare(b.day)).map(day => ({ ...day, runs: [...day.runs] })),
    runs: [...runs.values()].sort((a, b) => a.start - b.start),
  }
}

export function graph(db, options = {}) {
  const result = graphQuery(db, options)
  return { ...result, projectionVersion: 1 }
}

export function neighbours(db, nodeId, options = {}) {
  const asOf = options.asOf ? Number(options.asOf) : Date.now() + 1
  const limit = Math.min(400, Number(options.limit ?? 120))
  const rows = db.prepare(`
    SELECT * FROM memory_graph_edges WHERE (from_id = ? OR to_id = ?) AND first_seen <= ?
    ORDER BY weight DESC LIMIT ?
  `).all(nodeId, nodeId, asOf, limit)
  const ids = new Set([nodeId])
  for (const row of rows) { ids.add(row.from_id); ids.add(row.to_id) }
  const nodes = [...ids].map(id => db.prepare('SELECT * FROM memory_graph_nodes WHERE node_id = ?').get(id)).filter(Boolean)
  return {
    nodes: nodes.map(node => ({
      id: node.node_id, kind: node.kind, label: node.label, meta: JSON.parse(node.meta || '{}'),
      instrument: node.instrument, status: node.status, count: node.count, firstSeen: node.first_seen, lastSeen: node.last_seen,
    })),
    edges: rows.map(row => ({
      id: row.edge_id, from: row.from_id, to: row.to_id, relation: row.relation,
      evidence: JSON.parse(row.evidence || '[]'), weight: row.weight,
    })),
  }
}

export function path(db, from, to) {
  if (!from || !to) return null
  const visited = new Set([from])
  const queue = [[from]]
  let steps = 0
  while (queue.length && steps < 6000) {
    const current = queue.shift()
    steps += 1
    const tail = current[current.length - 1]
    if (tail === to) return current
    const rows = db.prepare('SELECT from_id, to_id FROM memory_graph_edges WHERE from_id = ? OR to_id = ? LIMIT 40').all(tail, tail)
    for (const row of rows) {
      const next = row.from_id === tail ? row.to_id : row.from_id
      if (visited.has(next)) continue
      visited.add(next)
      queue.push([...current, next])
    }
  }
  return null
}

export function evidenceGaps(db, options = {}) {
  const limit = Math.min(500, Number(options.limit ?? 120))
  const rows = db.prepare(`
    SELECT * FROM memory_events WHERE availability IN ('partial','unavailable')
    ORDER BY occurred_at DESC LIMIT ?
  `).all(limit)
  const groups = new Map()
  for (const row of rows) {
    const key = `${row.type}:${row.availability}`
    const group = groups.get(key) ?? { type: row.type, availability: row.availability, count: 0, sample: [] }
    group.count += 1
    if (group.sample.length < 5) group.sample.push(row.event_id)
    groups.set(key, group)
  }
  const scenarios = listScenarios(db, { limit: 200 }).filter(item => item.completeness !== 'complete')
  const legacy = db.prepare("SELECT COUNT(*) AS n FROM memory_events WHERE legacy = 1").get().n
  return {
    groups: [...groups.values()].sort((a, b) => b.count - a.count),
    scenarios: scenarios.slice(0, 30).map(item => ({ snapshotId: item.snapshotId, runId: item.runId, completeness: item.completeness, dataAsOf: item.dataAsOf })),
    legacy,
    totalGaps: rows.length,
  }
}

export function summary(db) {
  const stats = diskGuard(db)
  const lastRun = db.prepare("SELECT run_id, MAX(occurred_at) AS at FROM memory_events WHERE run_id IS NOT NULL GROUP BY run_id ORDER BY at DESC LIMIT 1").get()
  return {
    ok: true,
    storage: stats,
    lastRun: lastRun ? { runId: lastRun.run_id, at: lastRun.at } : null,
    retention: metaGet(db, 'retention', { keepTicksDays: 14, keepDailyDays: 30, limitBytes: 5 * 1024 * 1024 * 1024 }),
    lastPrune: metaGet(db, 'prune.last', null),
    counts: memoryStats(db),
  }
}

export function researchExport(db, options = {}) {
  const from = Number(options.from ?? 0)
  const to = Number(options.to ?? Date.now())
  const events = listEvents(db, { from, to, limit: 2000, order: 'asc' }).events
  const experiences = listExperiences(db, { limit: 200 })
  const experiments = listExperiments(db, { limit: 200 })
  const scenarios = listScenarios(db, { limit: 100 })
  const graphData = graphQuery(db, { from, to, limit: 800 })
  return {
    manifest: {
      schema: 'd01.memory.package.v1',
      created_at: Date.now(),
      workspace: 'd01-local',
      range: { from, to },
      counts: { events: events.length, experiences: experiences.length, experiments: experiments.length, scenarios: scenarios.length, nodes: graphData.nodes.length, edges: graphData.edges.length },
      redaction: { mode: 'none-detected', note: '本地研究导出；不含交易密钥，账户字段仅含权益/成本。' },
      license: 'local-only',
    },
    events,
    experiences,
    experiments,
    scenarios,
    graph: graphData,
    exportedAt: Date.now(),
  }
}

export { getEvent, getScenario }
