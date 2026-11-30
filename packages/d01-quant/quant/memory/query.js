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

/**
 * Concept graph: a lane-based, aggregated projection for humans. The raw graph
 * (`graph`) keeps every decision/execution node for evidence work; this view
 * folds the same rows into "what the system does" concepts so the picture stays
 * readable as the run grows. Node counts and samples always point back to the
 * raw events, so aggregation never hides the underlying evidence.
 */
export function conceptGraph(db, { from, to } = {}) {
  const range = { from: from ?? 0, to: to ?? Date.now() }
  const events = db.prepare('SELECT * FROM memory_events WHERE occurred_at BETWEEN ? AND ? ORDER BY occurred_at DESC LIMIT 12000').all(range.from, range.to)
  const parse = text => { try { return JSON.parse(text ?? '{}') ?? {} } catch { return {} } }
  const nodes = new Map()
  const addNode = node => {
    if (!node.count || node.count <= 0) return
    nodes.set(node.id, { samples: [], ...node, samples: node.samples ?? [] })
  }
  const decisions = []
  const orders = []
  const counts = { ticks: 0, decisions: 0, orders: 0, brain: 0, risk: 0, reviews: 0, complete: 0 }
  for (const row of events) {
    const payload = parse(row.payload)
    if (row.type === 'market.snapshot') counts.ticks += 1
    else if (row.type === 'decision') {
      counts.decisions += 1
      if (row.availability === 'complete') counts.complete += 1
      decisions.push({ row, payload })
    } else if (row.type === 'execution.order') { counts.orders += 1; orders.push({ row, payload }) }
    else if (row.type === 'brain.report') counts.brain += 1
    else if (row.type === 'risk.action') counts.risk += 1
    else if (row.type === 'review') counts.reviews += 1
  }
  const sample = row => {
    const payload = parse(row.payload)
    return { id: row.event_id, type: row.type, at: row.occurred_at, runId: row.run_id, instrument: row.instrument, status: row.status, summary: summarize({ ...row, payload }) }
  }
  const byCount = (items, limit) => [...items.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit)

  // market lane
  const instruments = new Map()
  for (const row of events) {
    if (row.type === 'market.snapshot' && row.instrument && row.instrument !== '*') instruments.set(row.instrument, (instruments.get(row.instrument) ?? 0) + 1)
  }
  const regimes = new Map()
  for (const row of events) if (row.regime) regimes.set(row.regime, (regimes.get(row.regime) ?? 0) + 1)
  for (const [key, count] of byCount(instruments, 7)) {
    const first = events.find(row => row.type === 'market.snapshot' && row.instrument === key)
    addNode({ id: `c:inst:${key}`, lane: 'market', kind: 'instrument', label: first ? (parse(first.payload).instruments?.find(item => item.key === key)?.label ?? key) : key, count, filter: { instrument: key }, samples: first ? [sample(first)] : [] })
  }
  addNode({ id: 'c:snapshot', lane: 'market', kind: 'snapshot', label: '行情快照', count: counts.ticks, filter: { type: 'market.snapshot' } })
  for (const [id, count] of byCount(regimes, 4)) addNode({ id: `c:regime:${id}`, lane: 'market', kind: 'regime', label: REGIME_LABEL[id] ?? id, count, filter: { regime: id } })

  // decision lane
  const actions = new Map()
  const strategies = new Map()
  for (const item of decisions) {
    const action = normalizeAction(item.payload.action)
    actions.set(action, (actions.get(action) ?? 0) + 1)
    if (item.row.strategy_id) strategies.set(item.row.strategy_id, (strategies.get(item.row.strategy_id) ?? 0) + 1)
  }
  const actionLabel = { long: '做多决策', short: '做空决策', wait: '观望决策', close: '平仓决策', watch: '观察' }
  for (const [action, count] of actions) {
    const sampleRow = decisions.find(item => normalizeAction(item.payload.action) === action)?.row
    addNode({ id: `c:action:${action}`, lane: 'decision', kind: 'decision', label: actionLabel[action] ?? action, count, filter: { type: 'decision', action }, samples: sampleRow ? [sample(sampleRow)] : [] })
  }
  for (const [id, count] of byCount(strategies, 4)) addNode({ id: `c:strategy:${id}`, lane: 'decision', kind: 'strategy', label: id, count, filter: { strategy: id } })
  addNode({ id: 'c:brain', lane: 'decision', kind: 'brain', label: '盘面大脑', count: counts.brain, filter: { type: 'brain.report' } })

  // execution lane
  const opens = orders.filter(item => String(item.payload.action) === 'open')
  const closes = orders.filter(item => String(item.payload.action) === 'close')
  const wins = closes.filter(item => Number(item.payload.pnl) > 0)
  const losses = closes.filter(item => Number(item.payload.pnl) <= 0)
  addNode({ id: 'c:open', lane: 'execution', kind: 'execution', label: '开仓成交', count: opens.length, filter: { type: 'execution.order', action: 'open' }, samples: opens.slice(0, 2).map(item => sample(item.row)) })
  addNode({ id: 'c:close', lane: 'execution', kind: 'execution', label: '平仓成交', count: closes.length, filter: { type: 'execution.order', action: 'close' }, samples: closes.slice(0, 2).map(item => sample(item.row)) })
  addNode({ id: 'c:win', lane: 'execution', kind: 'execution', label: '盈利退出', count: wins.length, filter: { type: 'execution.order', action: 'close', result: 'win' } })
  addNode({ id: 'c:loss', lane: 'execution', kind: 'execution', label: '亏损退出', count: losses.length, filter: { type: 'execution.order', action: 'close', result: 'loss' } })
  addNode({ id: 'c:risk', lane: 'execution', kind: 'risk', label: '风控动作', count: counts.risk, filter: { type: 'risk.action' } })

  // review / experience / evolution lanes
  addNode({ id: 'c:review', lane: 'review', kind: 'review', label: '运行复盘', count: counts.reviews, filter: { type: 'review' } })
  const expRows = db.prepare('SELECT id, status FROM memory_experiences').all()
  const expCount = { candidate: 0, validating: 0, validated: 0, falsified: 0, disputed: 0 }
  for (const row of expRows) expCount[row.status] = (expCount[row.status] ?? 0) + 1
  for (const [status, label] of [['candidate', '候经验'], ['validating', '验证中'], ['validated', '已验证'], ['disputed', '有争议'], ['falsified', '已证伪']]) {
    addNode({ id: `c:exp:${status}`, lane: 'experience', kind: 'experience', label, count: expCount[status] ?? 0, filter: { experiences: status } })
  }
  const expCountAll = db.prepare('SELECT COUNT(*) AS n FROM memory_experiments').get()?.n ?? 0
  addNode({ id: 'c:experiment', lane: 'experience', kind: 'experiment', label: '独立实验', count: expCountAll, filter: { experiments: true } })
  const core = db.prepare('SELECT quality, COUNT(*) AS n FROM memory_core GROUP BY quality').all()
  const coreCount = core.reduce((sum, row) => sum + row.n, 0)
  const qualities = core.map(row => row.quality).join(',')
  addNode({ id: 'c:core', lane: 'evolution', kind: 'core', label: '核心修正资产', count: coreCount, filter: { core: true }, meta: { qualities } })
  const audit = db.prepare("SELECT severity, COUNT(*) AS n FROM memory_audit WHERE status = 'pending' GROUP BY severity").all()
  const auditCount = audit.reduce((sum, row) => sum + row.n, 0)
  addNode({ id: 'c:audit', lane: 'evolution', kind: 'audit', label: '待审计数据', count: auditCount, filter: { audit: 'pending' }, meta: { critical: audit.find(row => row.severity === 'critical')?.n ?? 0 } })
  const versions = db.prepare('SELECT COUNT(*) AS n FROM memory_lineage').get()?.n ?? 0
  addNode({ id: 'c:version', lane: 'evolution', kind: 'version', label: '版本谱系', count: versions, filter: { lineage: true } })

  // edges: only between nodes that survived (count > 0)
  const edges = []
  const edge = (from, to, relation, count) => {
    if (!nodes.has(from) || !nodes.has(to) || !count) return
    edges.push({ from, to, relation, count })
  }
  const regimeAction = new Map()
  const strategyAction = new Map()
  for (const item of decisions) {
    const action = normalizeAction(item.payload.action)
    if (item.row.regime) regimeAction.set(`${item.row.regime}|${action}`, (regimeAction.get(`${item.row.regime}|${action}`) ?? 0) + 1)
    if (item.row.strategy_id) strategyAction.set(`${item.row.strategy_id}|${action}`, (strategyAction.get(`${item.row.strategy_id}|${action}`) ?? 0) + 1)
  }
  for (const [key] of byCount(instruments, 7)) edge(`c:inst:${key}`, 'c:snapshot', '观测', instruments.get(key) ?? 0)
  for (const [regime] of byCount(regimes, 4)) edge('c:snapshot', `c:regime:${regime}`, '判定', regimes.get(regime) ?? 0)
  for (const [regime] of byCount(regimes, 4)) {
    for (const [action] of actions) edge(`c:regime:${regime}`, `c:action:${action}`, '同场', regimeAction.get(`${regime}|${action}`) ?? 0)
  }
  for (const [id] of byCount(strategies, 4)) for (const [action] of actions) edge(`c:strategy:${id}`, `c:action:${action}`, '贡献', strategyAction.get(`${id}|${action}`) ?? 0)
  for (const [action] of actions) edge(`c:action:${action}`, 'c:open', '触发', Math.max(1, Math.round(opens.length / Math.max(1, actions.size))))
  edge('c:brain', 'c:action:long', '建议', counts.brain)
  edge('c:open', 'c:close', '持仓', opens.length)
  edge('c:close', 'c:win', '结果', wins.length)
  edge('c:close', 'c:loss', '结果', losses.length)
  edge('c:close', 'c:review', '进入', counts.reviews)
  edge('c:risk', 'c:close', '干预', counts.risk)
  edge('c:review', 'c:exp:candidate', '提炼', expCount.candidate ?? 0)
  edge('c:exp:candidate', 'c:experiment', '检验', expCountAll)
  edge('c:experiment', 'c:exp:validated', '通过', expCount.validated ?? 0)
  edge('c:audit', 'c:core', '修正', auditCount)
  edge('c:exp:validated', 'c:core', '写入', expCount.validated ?? 0)
  edge('c:core', 'c:action:long', '约束', coreCount)
  edge('c:version', 'c:core', '版本', versions)

  const quality = {
    completenessPct: counts.decisions ? Math.round((counts.complete / counts.decisions) * 100) : null,
    pendingAudit: auditCount,
    coreCells: coreCount,
    note: '节点数字是样本数；聚合不替代原始轨迹，点开节点可看样本与证据。',
  }
  return {
    range,
    lanes: [
      { id: 'market', label: '市场输入', note: '行情、状态、时效' },
      { id: 'decision', label: '信号与决策', note: '策略加权后形成动作' },
      { id: 'execution', label: '风险与执行', note: '风控闸门与纸面成交' },
      { id: 'review', label: '复盘', note: '一次运行结束后的归因' },
      { id: 'experience', label: '经验与验证', note: '提炼→检验→人工确认' },
      { id: 'evolution', label: '核心与进化', note: '审计修正后的结构化资产' },
    ],
    nodes: [...nodes.values()],
    edges,
    totals: { ...counts, experiences: expRows.length, coreCells: coreCount, auditPending: auditCount, versions },
    quality,
  }
}

const REGIME_LABEL = { trendUp: '上升趋势', trendDown: '下降趋势', range: '震荡', squeeze: '收口', expansion: '扩张', unknown: '未知' }
function normalizeAction(action) {
  const value = String(action ?? '').toLowerCase()
  if (['buy', 'long', '开多', '做多'].includes(value)) return 'long'
  if (['sell', 'short', '开空', '做空'].includes(value)) return 'short'
  if (['close', '平仓'].includes(value)) return 'close'
  if (['watch', '观察'].includes(value)) return 'watch'
  return 'wait'
}
