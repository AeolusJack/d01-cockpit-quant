import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evaluatePlaybook } from '../packages/d01-quant/quant/playbook.js'

const crypto = (over = {}) => ({ key: 'BTCUSDT', market: 'crypto', kind: 'crypto', price: 108.7, features: { rsi: 28, atr: 10, ema20: 104 }, lastBar: { open: 100, high: 110, low: 99, close: 109, volume: 1000 }, volumeRatio: 2.2, barRangeAtr: 2.0, ...over })
const cfg = { playbook: { usStartHour: 7.5, usSplitHour: 10.5, usEndHour: 11.5, usSizeMult: 0.7, usThresholdAddPct: 3, usStopWidenPct: 120, usChaseGuardAtr: 2, weekendSizeMult: 0.85, weekendRsiLow: 32, weekendRsiHigh: 68, weekendBoostPct: 5, volumeSpikeMult: 1.8, volumeProxyAtr: 1.6, volumeRetestMinPct: 0.15, volumeRetestMaxPct: 1.2, volumeRetestBoostPct: 5 } }

test('US high-vol window: 07:30–10:30 ET premarket + 10:30–11:30 ET open; outside idle; weekend US idle', () => {
  // 2026-12-18 Friday: EST = UTC-5. 13:00Z = 08:00 ET, 15:45Z = 10:45 ET, 17:00Z = 12:00 ET
  const pre = evaluatePlaybook({ now: new Date('2026-12-18T13:00:00Z'), instruments: [crypto()], config: cfg })
  assert.equal(pre.us.active, true)
  assert.equal(pre.us.phase, 'premarket')
  assert.equal(pre.us.sizeMult, 0.7)
  assert.equal(pre.us.thresholdAdd, 0.03)
  assert.equal(pre.us.stopWidenMult, 1.2)
  assert.equal(pre.us.localTime, '08:00')
  assert.equal(pre.us.chaseGuardAtr, 2)
  const open = evaluatePlaybook({ now: new Date('2026-12-18T15:45:00Z'), instruments: [crypto()], config: cfg })
  assert.equal(open.us.active, true)
  assert.equal(open.us.phase, 'open')
  const out = evaluatePlaybook({ now: new Date('2026-12-18T17:00:00Z'), instruments: [crypto()], config: cfg })
  assert.equal(out.us.active, false)
  const sat = evaluatePlaybook({ now: new Date('2026-12-19T12:00:00Z'), instruments: [crypto()], config: cfg })
  assert.equal(sat.us.active, false)
  assert.equal(sat.weekend.active, true)
  assert.equal(sat.weekend.weekday, 'Sat')
})

test('weekend range (crypto only): RSI extreme → mean-reversion desired direction + boost; US stocks not in weekend mode', () => {
  const pb = evaluatePlaybook({ now: new Date('2026-12-19T12:00:00Z'), instruments: [crypto({ features: { rsi: 28, atr: 10, ema20: 104 } }), crypto({ key: 'AAPLUSDT', market: 'us', kind: 'stock', features: { rsi: 20, atr: 1, ema20: 100 } })], config: cfg })
  assert.equal(pb.weekend.active, true)
  assert.equal(pb.weekend.sizeMult, 0.85)
  assert.equal(pb.weekend.boost, 0.05)
  assert.equal(pb.perSymbol.BTCUSDT.reversion.desired, 'long')
  assert.equal(pb.perSymbol.AAPLUSDT.reversion, null, 'weekend range is crypto only')
  const over = evaluatePlaybook({ now: new Date('2026-12-19T12:00:00Z'), instruments: [crypto({ features: { rsi: 75, atr: 10, ema20: 104 } })], config: cfg })
  assert.equal(over.perSymbol.BTCUSDT.reversion.desired, 'short')
  assert.equal(over.perSymbol.BTCUSDT.reversion.extreme, 'high')
})

test('1h volume spike + pullback hold (or range proxy): hold → long boost; failed → no chase; spike proxy flagged without volume history', () => {
  const pb = evaluatePlaybook({ now: new Date('2026-12-18T10:00:00Z'), instruments: [crypto()], config: cfg })
  const row = pb.perSymbol.BTCUSDT
  assert.equal(row.spike, true)
  assert.equal(row.spikeProxy, false)
  assert.equal(row.retest.direction, 'long')
  assert.equal(row.retest.status, 'hold')
  assert.ok(row.retest.pullbackPct > 0.15 && row.retest.pullbackPct < 1.2)
  const failed = evaluatePlaybook({ now: new Date('2026-12-18T10:00:00Z'), instruments: [crypto({ price: 101, features: { rsi: 60, atr: 10, ema20: 104 } })], config: cfg })
  assert.equal(failed.perSymbol.BTCUSDT.retest.status, 'failed')
  assert.equal(failed.perSymbol.BTCUSDT.retest.direction, 'long')
  const proxy = evaluatePlaybook({ now: new Date('2026-12-18T10:00:00Z'), instruments: [crypto({ volumeRatio: null, barRangeAtr: 2.0 })], config: cfg })
  assert.equal(proxy.perSymbol.BTCUSDT.spike, true)
  assert.equal(proxy.perSymbol.BTCUSDT.spikeProxy, true)
  const chase = evaluatePlaybook({ now: new Date('2026-12-18T14:00:00Z'), instruments: [crypto({ barRangeAtr: 2.6 })], config: cfg })
  assert.equal(chase.perSymbol.BTCUSDT.chase, true)
})

test('playbook is wired: engine applies per-symbol conviction/size/stop/block, snapshot exposes it; UI panel + dials + API exist', () => {
  const engine = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  const paper = readFileSync(new URL('../packages/d01-quant/quant/paper.js', import.meta.url), 'utf8')
  const portfolio = readFileSync(new URL('../packages/d01-quant/quant/portfolio.js', import.meta.url), 'utf8')
  assert.match(engine, /import \{ evaluatePlaybook \} from '\.\/playbook\.js'/)
  assert.match(engine, /const playbook = evaluatePlaybook\(\{ now: Date\.now\(\), instruments, config \}\)/)
  assert.match(engine, /weekend_reversion_chase/)
  assert.match(engine, /volume_retest_failed/)
  assert.match(engine, /us_volatile_chase_guard/)
  assert.match(engine, /sizing\.exposureMultByKey\[update\.key\]/)
  assert.match(engine, /blockOpenForStep/)
  assert.match(engine, /playbook,/)
  assert.match(engine, /volumeRatio:/)
  assert.match(engine, /barRangeAtr:/)
  assert.match(portfolio, /exposureMult = 1/)
  assert.match(paper, /exposureMult: sizing\?\.exposureMultByKey\?\.\[update\.key\]/)
  assert.match(index, /playbookPatch = \{ playbook: book \}/)
  assert.match(index, /usVolatileEnabled/)
  assert.match(index, /volumeRetestBoostPct/)
  assert.match(client, /function PlaybookPanel/)
  assert.match(client, /'data-playbook': 'true'/)
  assert.match(client, /data-playbook-us/)
  assert.match(client, /h\(PlaybookPanel, \{ state \}\)/)
  for (const id of ['usVolatileEnabled', 'usStartHour', 'usSplitHour', 'usEndHour', 'usSizeMult', 'usThresholdAddPct', 'usStopWidenPct', 'usChaseGuardAtr', 'weekendModeEnabled', 'weekendSizeMult', 'weekendRsiLow', 'weekendRsiHigh', 'weekendBoostPct', 'volumeRetestEnabled', 'volumeSpikeMult', 'volumeProxyAtr', 'volumeRetestMinPct', 'volumeRetestMaxPct', 'volumeRetestBoostPct']) {
    assert.match(client, new RegExp("id: '" + id + "'"), `missing playbook dial ${id}`)
  }
  assert.match(client, /else riskDialWrite\(payload, row\.path, canonical\)/)
})
