import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'd01-reject-cooldown-'))
process.env.D01_STATE_DIR = dir
process.on('exit', () => { try { rmSync(dir, { recursive: true, force: true }) } catch {} })

const cd = await import('../packages/d01-quant/quant/reject-cooldown.js')

const config = () => ({
  margin: { mode: 'isolated', leverage: 10 },
  sizing: { riskPerTrade: 0.01 },
  risk: { negative: { action: 'derisk', drawdownPct: 2.5 } },
  fees: { takerBps: 5, slippageBps: 0 },
  capital: { source: 'venue', venue: 'okx', useFraction: 1 },
  universe: ['BTCUSDT', 'AMZNUSDT', 'AVGOUSDT'],
})
const info = { accountFingerprint: 'fp1', venue: 'okx', simulated: false, live: true }
const request = (over = {}) => ({
  runId: 'run-1',
  position: { key: 'AVGOUSDT', side: 'long' },
  qty: 0.00301918,
  price: 387.62,
  ...over,
})
const ctx = (over = {}) => cd.buildRejectContext({
  request: over.request ?? request(),
  info: over.info ?? info,
  config: over.config ?? config(),
  available: over.available ?? 3.3808,
})

test('cooldown is per symbol only', () => {
  cd.clearAllCooldowns()
  const now = 2_000_000
  cd.noteRejection({ key: 'AVGOUSDT', error: 'min lot', context: ctx(), now, ttlMs: 600_000 })
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx(), { now: now + 1000 }).active, true)
  assert.equal(cd.activeCooldown('AMZNUSDT', ctx(), { now: now + 1000 }).active, false, 'AVGO must not block AMZN')
  assert.equal(cd.activeCooldown('ETHUSDT', ctx(), { now: now + 1000 }).active, false)
  const rows = cd.listCooldowns({ now: now + 1000 })
  assert.deepEqual(rows.map(r => r.key), ['AVGOUSDT'])
})

test('TTL expires and reopens the gate', () => {
  cd.clearAllCooldowns()
  const now = 3_000_000
  cd.noteRejection({ key: 'AVGOUSDT', error: 'min lot', context: ctx(), now, ttlMs: 60_000 })
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx(), { now: now + 59_999 }).active, true)
  const after = cd.activeCooldown('AVGOUSDT', ctx(), { now: now + 60_000 })
  assert.equal(after.active, false)
  assert.equal(after.reason, 'expired')
  assert.equal(cd.listCooldowns({ now: now + 60_000 }).length, 0)
})

test('deposit / available increase resets the gate; tiny PnL drift does not', () => {
  cd.clearAllCooldowns()
  const now = 4_000_000
  cd.noteRejection({ key: 'AVGOUSDT', error: 'min lot', context: ctx({ available: 3.3808 }), now, ttlMs: 600_000 })
  // -0.02 / +0.01 are ordinary equity/fee noise: stay in cooldown.
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ available: 3.36 }), { now: now + 1000 }).active, true)
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ available: 3.39 }), { now: now + 2000 }).active, true)
  // A real deposit pushes available well past max(0.05, 1%): reopen.
  const opened = cd.activeCooldown('AVGOUSDT', ctx({ available: 3.45 }), { now: now + 3000 })
  assert.equal(opened.active, false)
  assert.equal(opened.reason, 'conditions-changed')
  // And the record is gone, so a later check does not re-activate it.
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ available: 3.3808 }), { now: now + 4000 }).active, false)
})

test('leverage / margin mode / risk / sizing / universe / fees changes reset the gate', () => {
  cd.clearAllCooldowns()
  const now = 5_000_000
  const note = (over) => {
    cd.clearAllCooldowns()
    cd.noteRejection({ key: 'AVGOUSDT', error: 'min lot', context: ctx(over), now, ttlMs: 600_000 })
  }
  note()
  const levCfg = { ...config(), margin: { mode: 'isolated', leverage: 20 } }
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ config: levCfg }), { now: now + 1 }).active, false, 'leverage 10→20')
  note()
  const cross = { ...config(), margin: { mode: 'cross', leverage: 10 } }
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ config: cross }), { now: now + 1 }).active, false, 'margin mode')
  note()
  const risk = { ...config(), risk: { negative: { action: 'derisk', drawdownPct: 5 } } }
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ config: risk }), { now: now + 1 }).active, false, 'risk')
  note()
  const sizing = { ...config(), sizing: { riskPerTrade: 0.02 } }
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ config: sizing }), { now: now + 1 }).active, false, 'sizing')
  note()
  const universe = { ...config(), universe: ['BTCUSDT', 'AMZNUSDT', 'AVGOUSDT', 'ETHUSDT'] }
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ config: universe }), { now: now + 1 }).active, false, 'universe')
  note()
  const fees = { ...config(), fees: { takerBps: 4, slippageBps: 0 } }
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ config: fees }), { now: now + 1 }).active, false, 'fees')
})

test('new session / account or a changed planned quantity bucket resets the gate', () => {
  cd.clearAllCooldowns()
  const now = 6_000_000
  cd.noteRejection({ key: 'AVGOUSDT', error: 'min lot', context: ctx(), now, ttlMs: 600_000 })
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ request: request({ runId: 'run-2' }) }), { now: now + 1 }).active, false, 'new session')
  cd.noteRejection({ key: 'AVGOUSDT', error: 'min lot', context: ctx(), now, ttlMs: 600_000 })
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ info: { ...info, accountFingerprint: 'fp2' } }), { now: now + 1 }).active, false, 'account changed')
  cd.noteRejection({ key: 'AVGOUSDT', error: 'min lot', context: ctx(), now, ttlMs: 600_000 })
  // Price drift that barely changes qty keeps the same 2-significant-digit bucket.
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ request: request({ qty: 0.00302 }) }), { now: now + 1 }).active, true, 'tiny qty drift stays')
  // A plan that really grows (e.g. more gross cap) is a changed condition.
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx({ request: request({ qty: 0.0038 }) }), { now: now + 2 }).active, false, 'qty bucket grew')
})

test('successful open clears the cooldown; ttl is configurable (default 10min)', () => {
  cd.clearAllCooldowns()
  assert.equal(cd.rejectCooldownMs({}), 600_000)
  assert.equal(cd.rejectCooldownMs({ rejectCooldownMin: 2 }), 120_000)
  const now = 7_000_000
  cd.noteRejection({ key: 'AVGOUSDT', error: 'x', context: ctx(), now, ttlMs: cd.rejectCooldownMs({ rejectCooldownMin: 2 }) })
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx(), { now: now + 119_999 }).active, true)
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx(), { now: now + 120_000 }).active, false)
  cd.noteRejection({ key: 'AVGOUSDT', error: 'x', context: ctx(), now, ttlMs: 600_000 })
  assert.equal(cd.clearCooldown('AVGOUSDT'), true)
  assert.equal(cd.activeCooldown('AVGOUSDT', ctx(), { now: now + 1 }).active, false)
})

test('cooldown state is persisted in reject-cooldowns.json', () => {
  cd.clearAllCooldowns()
  const now = 8_000_000
  cd.noteRejection({ key: 'AVGOUSDT', error: 'OKX 最小 0.01 张，当前分配不足', context: ctx(), now, ttlMs: 600_000 })
  const file = join(dir, 'state', 'reject-cooldowns.json')
  assert.equal(existsSync(file), true)
  const book = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(book.cooldowns.AVGOUSDT.key, 'AVGOUSDT')
  assert.equal(book.cooldowns.AVGOUSDT.until, now + 600_000)
  assert.match(book.cooldowns.AVGOUSDT.error, /最小 0\.01 张/)
  assert.equal(book.cooldowns.AVGOUSDT.context.key, 'AVGOUSDT')
  assert.equal(book.cooldowns.AVGOUSDT.context.leverage, 10)
})
