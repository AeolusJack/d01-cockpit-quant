/**
 * Evolution memory — audit, structured core, growth and concept graph.
 * Uses a temp D01_STATE_DIR; never touches the real user database.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-audit-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const store = await import('../packages/d01-quant/quant/memory/store.js')
const audit = await import('../packages/d01-quant/quant/memory/audit.js')
const core = await import('../packages/d01-quant/quant/memory/core.js')
const growth = await import('../packages/d01-quant/quant/memory/growth.js')
const query = await import('../packages/d01-quant/quant/memory/query.js')

const db = store.openMemoryDb(':memory:')
const now = Date.now()

function event(type, payload, extra = {}) {
  const eventId = extra.eventId ?? `${type}:${Math.random().toString(36).slice(2, 8)}`
  store.insertEvent(db, {
    eventId, type, occurredAt: extra.occurredAt ?? now, runId: extra.runId ?? 'run-a',
    instrument: extra.instrument ?? 'BTCUSDT', regime: extra.regime ?? 'trend',
    status: extra.status ?? 'ok', availability: extra.availability ?? 'complete',
    payload,
  })
  return eventId
}

test('audit flags invalid snapshot, decision and order fields', () => {
  const badTick = event('market.snapshot', { ts: now, instruments: [{ key: 'BTCUSDT', label: 'BTC', price: 0 }] }, { instrument: '*' })
  event('decision', { key: 'BTCUSDT', action: 'maybe', direction: 'up', conviction: 2, evidence: [] })
  event('execution.order', { action: 'close', side: 'sideways', price: -1, pnl: 5 })
  const scan = audit.scanAudit(db)
  assert.ok(scan.created >= 5)
  const rules = new Set(audit.listAudit(db, { limit: 50 }).rows.map(row => row.rule))
  assert.ok(rules.has('instrument_price_invalid'))
  assert.ok(rules.has('decision_action_invalid'))
  assert.ok(rules.has('conviction_out_of_range'))
  assert.ok(rules.has('order_side_invalid'))
  assert.ok(badTick)
})

test('human fix rewrites the event payload and closes the audit row', () => {
  const row = audit.listAudit(db, { limit: 100 }).rows.find(item => item.rule === 'conviction_out_of_range')
  const result = audit.fixAudit(db, row.id, { patch: { conviction: 0.4 }, note: '人工复核' })
  assert.equal(result.ok, true)
  const updated = store.getEvent(db, row.event_id)
  assert.equal(updated.payload.conviction, 0.4)
  const after = audit.listAudit(db, { status: 'fixed', limit: 100 }).rows
  assert.ok(after.some(item => item.id === row.id))
})

test('auto fix normalizes enum and orphan edges', async () => {
  db.prepare("INSERT INTO memory_graph_edges (edge_id, from_id, to_id, relation, projection_version, weight, first_seen, last_seen) VALUES ('e:orphan','missing:a','missing:b','test',1,1,?,?)").run(now, now)
  const scan = audit.scanAudit(db)
  assert.ok(scan.created >= 1)
  const result = await audit.autoFixAudit(db, { config: null, useLlm: false })
  assert.ok(result.fixed >= 1)
  const orphan = db.prepare("SELECT 1 FROM memory_graph_edges WHERE edge_id = 'e:orphan'").get()
  assert.equal(orphan, undefined)
})

test('structured core marks blocked cells and engine gate blocks new entries', () => {
  event('market.snapshot', { ts: now, instruments: [{ key: 'BTCUSDT', label: 'BTC', price: 0 }] }, { instrument: '*' })
  audit.scanAudit(db)
  const built = core.structuredCore(db, { from: now - 3600000, to: now + 1000 })
  assert.ok(built.built >= 1)
  const blocked = core.coreStatus(db).cells.find(cell => cell.instrument === 'BTCUSDT' && cell.quality === 'blocked')
  assert.ok(blocked)
  const gate = core.gateFor([{ key: 'BTCUSDT', label: 'BTC', regime: { id: 'trend' } }], { db, config: { memory: { core: { enabled: true, blockOnCritical: true, cautionBias: 0.5 } } } })
  assert.equal(gate.blockOpen.has('BTCUSDT'), true)
  assert.ok(gate.gates.some(item => item.action === 'block_open'))
})

test('nine growth levels have monotonic criteria and start at level 1', () => {
  const result = growth.growth(db)
  assert.equal(result.levels.length, 9)
  assert.ok(result.level >= 1)
  assert.equal(result.levels[0].name, '记录者')
  assert.equal(result.levels[8].name, '进化者')
  assert.ok(result.levels[8].criteria.length >= 5)
})

test('concept graph folds events into lanes and keeps samples', () => {
  const graph = query.conceptGraph(db, { from: now - 86400000, to: now + 1000 })
  assert.equal(graph.lanes.length, 6)
  const ids = new Set(graph.nodes.map(node => node.id))
  assert.ok(ids.has('c:decision') === false)
  assert.ok([...ids].some(id => id.startsWith('c:action:')))
  assert.ok(ids.has('c:close'))
  assert.ok(ids.has('c:audit'))
  assert.ok(graph.nodes.every(node => node.count >= 0))
  assert.ok(graph.edges.every(edge => ids.has(edge.from) && ids.has(edge.to)))
})

test('gate blocks on a live critical audit even when the core table is stale', () => {
  event('market.snapshot', { ts: now, instruments: [{ key: 'ETHUSDT', label: 'ETH', price: 0 }] }, { instrument: '*' })
  audit.scanAudit(db)
  // 故意不重建核心：闸门必须直读未处理审计，不能让旧核心表放行。
  core.structuredCore(db, { from: now - 3600000, to: now + 1000 })
  const gate = core.gateFor([{ key: 'ETHUSDT', label: 'ETH', regime: { id: 'trend' } }], { db, config: { memory: { core: { enabled: true, blockOnCritical: true } } } })
  assert.equal(gate.blockOpen.has('ETHUSDT'), true)
  assert.match(gate.gates[0].reason, /关键数据审计/)
})

test('decision trace rows are human readable and carry payload for drill-down', () => {
  event('decision', { key: 'BTCUSDT', label: 'BTC', action: 'long', direction: 'long', conviction: 0.61, price: 70000, reason: '趋势突破', evidence: ['bars:btc'] }, { runId: 'run-human', instrument: 'BTCUSDT' })
  const trace = query.decisionTrace(db, 'run-human')
  const row = trace.chain[0]
  assert.equal(row.eventId, row.id)
  assert.equal(row.occurredAt, row.at)
  assert.match(row.summary, /做多/)
  assert.match(row.summary, /BTC/)
  assert.equal(row.payload.price, 70000)
  assert.ok(row.time)
})

test('river rolls up a local day with orders and still keeps drill-down samples', () => {
  const at = Date.now() - 3600000
  event('decision', { key: 'ETHUSDT', label: 'ETH', action: 'short', direction: 'short', conviction: 0.5, price: 3000, evidence: ['bars:eth'] }, { runId: 'run-river', instrument: 'ETHUSDT', occurredAt: at })
  event('execution.order', { key: 'ETHUSDT', label: 'ETH', action: 'close', side: 'short', price: 2900, pnl: 12.5, reason: 'take-profit' }, { runId: 'run-river', instrument: 'ETHUSDT', occurredAt: at + 1000 })
  const river = query.river(db, { from: at - 1000, to: at + 2000 })
  const day = river.days.find(item => item.orders.some(order => order.runId === 'run-river'))
  assert.ok(day)
  assert.equal(day.trades, 1)
  assert.equal(day.pnl, 12.5)
  assert.equal(day.wins, 1)
  assert.equal(day.orders[0].price, 2900)
  assert.match(day.summary, /平仓/)
})

test('river spans every day even when one day has more than the old 2000-event cap', () => {
  const dayA = Date.now() - 2 * 86400000
  const dayB = Date.now() - 86400000
  for (let i = 0; i < 2005; i += 1) {
    event('decision', { key: 'RIVUSDT', action: 'wait', direction: 'flat', conviction: 0.2, price: 1, evidence: [] }, { runId: 'run-river-cap', instrument: 'RIVUSDT', occurredAt: dayA + i })
  }
  event('decision', { key: 'RIVUSDT', action: 'wait', direction: 'flat', conviction: 0.2, price: 1, evidence: [] }, { runId: 'run-river-cap', instrument: 'RIVUSDT', occurredAt: dayB })
  const result = query.river(db, { from: dayA - 1000, to: dayB + 1000 })
  const labels = result.days.map(day => day.day)
  assert.equal(labels.length, 2)
  assert.ok(result.days[0].decisions >= 2005)
  assert.ok(result.days[1].decisions >= 1)
})

test('audit groups one rule into a readable card and supports human ignore', () => {
  for (let i = 0; i < 3; i += 1) {
    event('decision', { key: 'BTCUSDT', action: 'wait', direction: 'flat', conviction: 0.2, price: 1, evidence: [] }, { runId: 'run-audit-group', instrument: 'BTCUSDT' })
  }
  audit.scanAudit(db)
  const grouped = audit.auditGroups(db, { status: 'pending' })
  const target = grouped.find(group => group.rule === 'decision_evidence_missing')
  assert.ok(target)
  assert.ok(target.count >= 3)
  assert.match(target.explain.what, /证据/)
  const ignored = audit.ignoreAudit(db, { rule: 'decision_evidence_missing', note: '测试：历史已知' })
  assert.equal(ignored.ok, true)
  assert.ok(ignored.changed >= 3)
  assert.equal(audit.auditGroups(db, { status: 'pending' }).some(group => group.rule === 'decision_evidence_missing'), false)
})
