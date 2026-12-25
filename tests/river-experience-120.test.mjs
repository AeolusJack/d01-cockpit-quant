/** 1.0.120: time-river accuracy (paper-shadow fills → memory, trade-only, net PnL, continuous days) + experience/growth explanations. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-120-'))
process.env.D01_STATE_DIR = ROOT
mkdirSync(join(ROOT, 'state'), { recursive: true })
const { capturePaperShadowOrders } = await import('../packages/d01-quant/quant/memory/capture.js')
const { river } = await import('../packages/d01-quant/quant/memory/query.js')
const { memoryDb } = await import('../packages/d01-quant/quant/memory/store.js')
const { insertEvent } = await import('../packages/d01-quant/quant/memory/store.js')
const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

const now = Date.now()
const DAY = 86400000
const runStart = now - 3600000
const runStop = now - 900000

test('1.0.120 paper-shadow execution-paper → memory execution.order (opens/closes, run mapping, dedupe, net pnl); river trade-only + continuous days', () => {
  const S = join(ROOT, 'state')
  writeFileSync(join(S, 'session-paper.json'), JSON.stringify({
    status: 'stopped', desired: 'stopped', stopReason: 'profit', runId: 'run-paper-120', startedAt: runStart, stoppedAt: runStop, opens: 1, trades: 1, positions: {}, history: [
      { runId: 'run-old-120', startedAt: now - 10 * DAY, stoppedAt: now - 8 * DAY, reason: 'manual' },
    ],
  }))
  writeFileSync(join(S, 'execution-paper.json'), JSON.stringify({ events: [
    { id: 'pp_old_close', kind: 'trade', action: 'close', key: 'OLDUSDT', label: 'OLD', side: 'long', qty: 1, price: 11, pnl: 3, fee: 0.1, funding: 0, status: 'filled', reason: 'target', ts: now - 9 * DAY },
    { id: 'pp_open_btc', kind: 'trade', action: 'open', key: 'BTCUSDT', label: 'BTC', side: 'long', qty: 1, price: 100, pnl: null, fee: 0.05, funding: 0, status: 'filled', reason: 'regime:trendUp', ts: now - 3000000 },
    { id: 'pp_close_btc', kind: 'trade', action: 'close', key: 'BTCUSDT', label: 'BTC', side: 'long', qty: 1, price: 110, pnl: 10, fee: 0.5, funding: 0, status: 'filled', reason: 'session-stop:profit', ts: now - 1000000 },
    { id: 'pp_session', kind: 'session', action: 'stop', status: 'profit', ts: now - 900000 },
  ] }))
  const first = capturePaperShadowOrders()
  assert.equal(first.captured, 3, 'old close + current open + current close captured')
  assert.equal(capturePaperShadowOrders().captured, 0, 'deterministic ids/dedupe: second run inserts nothing')
  assert.equal(memoryDb().prepare("SELECT COUNT(*) n FROM memory_events WHERE type='execution.order' AND source='paper-shadow'").get().n, 3)

  // A legacy order intent (kind:order, action:null, reason:risk-derisk) must NOT be counted as a fill.
  insertEvent(memoryDb(), { eventId: 'intent:120', type: 'execution.order', runId: 'run-old-120', traceId: 'run-old-120', environment: 'paper', occurredAt: now - 9 * DAY + 1000, payload: { kind: 'order', action: null, key: 'OLDUSDT', reason: 'risk-derisk', qty: 1, price: 11 }, instrument: 'OLDUSDT', status: 'intent', availability: 'partial', source: 'execution' })
  // Legacy close with action:'' but pnl → close; net = 2 - 0.2 = 1.8.
  insertEvent(memoryDb(), { eventId: 'legacy:close:120', type: 'execution.order', runId: 'run-old-120', traceId: 'run-old-120', environment: 'paper', occurredAt: now - 9 * DAY + 2000, payload: { kind: 'trade', action: '', key: 'LEGACYUSDT', reason: 'target', price: 1, pnl: 2, fee: 0.2 }, instrument: 'LEGACYUSDT', status: 'filled', availability: 'complete', source: 'execution' })

  const rv = river(memoryDb(), { from: now - 11 * DAY, to: now + 1000, environment: 'paper' })
  const today = rv.days.find(d => d.day === rv.today)
  assert.ok(today, 'today bucket is always present even when no events yet')
  const zeroDay = rv.days.find(d => d.observed === false && d.day !== today.day)
  assert.ok(zeroDay, 'days without any captured event are marked observed:false, not a fake complete 0 day')
  assert.ok(rv.captureGaps.includes(zeroDay.day))
  assert.equal(rv.pnlBasis, 'net_after_fees')
  const cur = today // current run events are "today"
  // current-day bucket: BTC open+close; intent ignored
  assert.equal(cur.opens, 1)
  assert.equal(cur.trades, 1)
  assert.equal(cur.pnl, 9.5, 'net: 10 - 0.5')
  assert.equal(cur.orders.length, 2)
  assert.deepEqual(cur.orders.map(o => o.action).sort(), ['close', 'open'])
  const open = cur.orders.find(o => o.action === 'open')
  assert.equal(open.pnl, null)
  const btcClose = cur.orders.find(o => o.key === 'BTCUSDT' && o.action === 'close')
  assert.equal(btcClose.pnl, 9.5)
  assert.equal(btcClose.grossPnl, 10)
  assert.equal(btcClose.fee, 0.5)
  assert.match(cur.summary, /净盈亏/)
  const oldDay = rv.days.find(d => d.orders.some(o => o.key === 'OLDUSDT' && o.action === 'close'))
  assert.ok(oldDay)
  assert.equal(oldDay.opens, 0, 'intent is not an open')
  assert.equal(oldDay.trades, 2, 'old close + legacy action:"" close')
  assert.equal(oldDay.pnl, 4.7, 'net: (3-0.1) + (2-0.2)')
  // consecutive zero days are present & unflagged
  const gaps = rv.days.filter(d => d.observed === false)
  assert.ok(gaps.length >= 2)
  assert.ok(gaps.some(d => d.summary.includes('无采集')))
})

test('1.0.120 UI/rules: river drops 未平 + shows gaps/net basis; experience candidate/falsified & growth level get explanations', () => {
  const client = read('packages/d01-quant/client.js')
  // river row: open orders show —, only close orders show pnl; no blanket 未平
  assert.doesNotMatch(client, /order\.pnl == null \? '未平' : fmtMoney\(order\.pnl\)/)
  assert.match(client, /order\.action === 'close' \? \(order\.pnl == null \? '—' : fmtMoney\(order\.pnl\)\) : '—'/)
  assert.match(client, /'data-river-gaps': 'true'/)
  assert.match(client, /无采集事件/)
  assert.match(client, /扣手续费\/资金费；未实现浮盈不计/)
  // insights legend: candidate = pending mechanical validation; falsified = counterexample, kept 7d, not a failure
  assert.match(client, /'data-exp-legend': 'true'/)
  assert.match(client, /候选=刚由复盘\/Meta Brain 提出、尚未机械验证的假设/)
  assert.match(client, /已证伪=机械检验未通过（alpha 类看正反镜像；风险规避类看去掉该子集后回撤\/亏损是否下降）/)
  assert.match(client, /Meta Brain 审查只提出候选，不直接晋级/)
  // meta click note says proposed ≠ promoted
  assert.match(client, /Meta Brain 提出 \$\{data\.items\?\.length \?\? 0\} 条候选（待机械验证；提出≠晋级）/)
  // growth note: candidates are a live pending queue; validatingPlus=validating+validated
  assert.match(client, /'data-growth-note': 'true'/)
  assert.match(client, /提出过的经验 \$\{growth\.totals\?\.proposed \?\? 0\} 条（含已证伪）/)
  assert.match(client, /“归纳者”按提出过的经验（含已证伪）计/)
  assert.match(client, /待验证候选是临时队列/)
  assert.match(client, /下一级“检验者”要求已验证\+验证中的经验≥1/)
  const growth = read('packages/d01-quant/quant/memory/growth.js')
  assert.match(growth, /label: '已验证\/验证中的经验'/)
  assert.match(growth, /proposed: count\('SELECT COUNT\(\*\) AS n FROM memory_experiences'\)/)
  // river backend trade-only & net basis
  const query = read('packages/d01-quant/quant/memory/query.js')
  assert.match(query, /const isTrade = p\.kind === 'trade' \|\| rawAction === 'open' \|\| rawAction === 'close' \|\| p\.exit != null \|\| p\.pnl != null/)
  assert.match(query, /if \(!isTrade\) continue/)
  assert.match(query, /pnlBasis: 'net_after_fees'/)
  // engine wires paper-shadow order capture on tick
  const engine = read('packages/d01-quant/quant/engine.js')
  assert.match(engine, /capturePaperShadowOrders\(\)/)
})
