import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { forceEntryPick } from '../packages/d01-quant/quant/force-entry.js'
import { applyTrendAlign } from '../packages/d01-quant/quant/trend-align.js'

const baseCfg = { risk: { maxPositions: 13 }, forcedEntry: { enabled: true, afterMinutes: 15, minPositions: 2, bothSides: true, sideMinPositions: 1, hedgeSizePct: 30, maxPriceUsd: 50, convictionBonus: 0.02 } }
const u = (key, over = {}) => ({ key, price: 0.1, direction: 'long', conviction: 0.69, stop: 0.09, target1: 0.12, target2: 0.13, atr: 0.005, rawSignalDirection: 'flat', modelDirection: 'flat', classicNet: 0.2, ...over })

test('forced-entry timeout: empty book past afterMinutes → force an affordable long; conviction raised above threshold', () => {
  const pick = forceEntryPick({ updates: [u('FLOKIUSDT'), u('AVGOUSDT', { price: 390 })], positions: [], now: 20 * 60_000, sessionStartedAt: 0, entryThreshold: 0.24, config: baseCfg })
  assert.ok(pick)
  assert.equal(pick.kind, 'timeout')
  assert.equal(pick.key, 'FLOKIUSDT')
  assert.equal(pick.direction, 'long')
  assert.ok(pick.conviction >= 0.26)
  assert.ok(pick.stop < pick.price && pick.target1 > pick.price)
})

test('one-sided long book → forced SHORT hedge; flipped side rebuilds stop above entry/TP below entry; high-price ignored; maxPositions respected', () => {
  const pos = [{ key: 'DOTUSDT', side: 'long', qty: 3, entry: 0.6, openedAt: 1000 }]
  const pick = forceEntryPick({ updates: [u('FLOKIUSDT', { direction: 'long', conviction: 0.69, stop: 0.00001, target1: 0.00002, atr: 0.000001 }), u('MSFTUSDT', { price: 400, direction: 'short', stop: 410, target1: 380, conviction: 0.9 })], positions: pos, now: 1000 + 5 * 60_000, sessionStartedAt: 0, entryThreshold: 0.24, config: baseCfg })
  assert.ok(pick)
  assert.equal(pick.kind, 'hedge')
  assert.equal(pick.hedge, true)
  assert.equal(pick.direction, 'short')
  assert.equal(pick.key, 'FLOKIUSDT')
  assert.ok(pick.stop > pick.price, 'short hedge stop must be above entry even when flipped from a long candidate')
  assert.ok(pick.target1 < pick.price)
  const full = forceEntryPick({ updates: [u('FLOKIUSDT')], positions: Array.from({ length: 13 }, (_, i) => ({ key: 'K' + i, side: 'long' })), now: 1e12, sessionStartedAt: 0, entryThreshold: 0.24, config: baseCfg })
  assert.equal(full, null)
})

test('trend alignment adds an opposite hedge leg when all trend-aligned signals are one side; both directions present', () => {
  const mk = (key, rsi) => ({ key, market: 'crypto', price: 1, regime: { id: 'trendUp' }, features: { adx: 30, atr: 0.05, rsi }, control: { mode: 'model_primary', modelDirection: 'flat', classicNet: 0.2 }, signal: { direction: 'flat', conviction: 0 }, yuanxi: {} })
  const out = applyTrendAlign({ instruments: [mk('A', 50), mk('B', 65), mk('C', 75), mk('D', 55)], now: 1, config: { trendAlign: { enabled: true, minClassic: 0.08, stopAtrMult: 1.2, target1R: 1.5, target2R: 2.2, hedgeEnabled: true, hedgeMax: 2 } } })
  assert.ok(out.longCount >= 2)
  assert.equal(out.shortCount, 1, 'one long-only book gets a short hedge leg')
  const shorts = out.byKey ? Object.values(out.byKey).filter(x => x.direction === 'short') : []
  assert.equal(shorts.length, 1)
  assert.equal(shorts[0].hedge, true)
  assert.ok(shorts[0].stop > 1 && shorts[0].target1 < 1, 'short hedge plan has stop above entry')
})

test('training capital endpoint: live equity or custom U, only resets paper shadow, live primary untouched; UI has selector+apply; force/hedge wired', () => {
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
  const engine = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  const settlement = readFileSync(new URL('../packages/d01-quant/quant/order-settlement.js', import.meta.url), 'utf8')
  assert.match(index, /const capMode = rawMode === 'custom' \? 'custom' : rawMode === 'live' \? 'live' : 'keep'/)
  assert.match(index, /capital = Number\(body\.capitalUsd\)/)
  assert.match(index, /resetPaperState\(capital, account\)\s*\n\s*const started = startSession\(goals, account\)/)
  assert.match(index, /live 主轨\/实盘会话完全未动/)
  assert.match(client, /'data-training-capital': 'true'/)
  assert.match(client, /以实盘资金 \$\{fmtMoney\(liveEquity\)\}U 重置训练盘/)
  assert.match(client, /保持当前训练资金/)
  assert.match(client, /应用资金并重启训练盘/)
  assert.match(client, /const body = \{ \.\.\.\(form \|\| \{\}\), capitalMode, \.\.\.\(capitalMode === 'custom' \? \{ capitalUsd: Number\(capitalUsd\) \} : \{\}\), restart \}/)
  assert.match(client, /postJson\('autotrain\/start', body\)/)
  assert.match(client, /id: 'forcedEntryEnabled'/)
  assert.match(engine, /forceEntryPick\(/)
  assert.match(engine, /force-\$\{forced\.kind\}-\$\{u\.key\}/)
  assert.match(engine, /pendingOrders\(\)\.length === 0 && \(reconcileState\.autoRepairSig/)
  assert.match(settlement, /maxFillQty = Math\.max\(order\.qty, order\.qty \* 1\.75\)/)
  assert.match(settlement, /fillsInferred: true/)
})
