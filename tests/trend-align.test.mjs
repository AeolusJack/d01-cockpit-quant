import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { applyTrendAlign } from '../packages/d01-quant/quant/trend-align.js'

const cfg = { trendAlign: { enabled: true, minClassic: 0.08, flatNonTrend: true, stopAtrMult: 1.2, target1R: 1.5, target2R: 2.2 } }
const inst = (key, regime, classicNet, modelDir = 'short', over = {}) => ({ key, market: 'crypto', price: 100, regime: { id: regime }, features: { adx: 30, atr: 2, ret24: 3, rsi: 60, ema20: 99, ema50: 98 }, control: { mode: 'model_primary', modelDirection: modelDir, classicNet, classicDirection: 'flat' }, signal: { direction: modelDir, conviction: modelDir === 'flat' ? 0 : 0.75, net: modelDir === 'short' ? -0.75 : 0.75, engine: 'yuanxi' }, yuanxi: { valid: modelDir !== 'flat', direction: modelDir === 'flat' ? null : modelDir, up: 0.33, down: 0.67, entryMs: 1, validUntilMs: 2 }, plan: null, ...over })

test('trendUp → long (overrides 12h model short), trendDown → short; plans/conviction set; no longer all short in uptrend', () => {
  const a = inst('LDOUSDT', 'trendUp', 0.218, 'short')
  const b = inst('BTCUSDT', 'trendDown', -0.195, 'flat')
  const c = inst('METAUSDT', 'trendUp', 0.138, 'flat')
  const out = applyTrendAlign({ instruments: [a, b, c], now: 123, config: cfg })
  assert.equal(out.enabled, true)
  assert.equal(out.longCount, 2)
  assert.equal(out.shortCount, 1)
  assert.equal(out.overrides, 3) // LDO short→long, BTC flat→short, META flat→long (all differ from raw model direction)
  assert.equal(a.signal.direction, 'long')
  assert.equal(a.trendAlign.direction, 'long')
  assert.equal(a.trendAlign.overrodeModel, true)
  assert.ok(a.signal.conviction >= 0.24)
  assert.equal(a.plan.entry, 100)
  assert.ok(Math.abs(a.plan.stop - 97.6) < 1e-9) // 100 - 2×1.2
  assert.ok(Math.abs(a.plan.target1 - 103.6) < 1e-9) // +2.4×1.5
  assert.ok(Math.abs(a.plan.target2 - 105.28) < 1e-9) // +2.4×2.2
  assert.equal(b.signal.direction, 'short')
  assert.equal(b.trendAlign.action, 'align')
  assert.ok(b.plan.stop > 100) // short stop above entry
  assert.equal(c.signal.direction, 'long')
  assert.equal(c.trendAlign.overrodeModel, true) // flat → long also differs from raw model
})

test('trendUp with weak/non-confirming classicNet → flat/观望, never short; shock/range/squeeze → flat (default); flatNonTrend=false preserves model', () => {
  const weak = inst('WEAKUSDT', 'trendUp', 0.03, 'short')
  const shock = inst('EIGENUSDT', 'shock', 0.0, 'short')
  const out = applyTrendAlign({ instruments: [weak, shock], now: 1, config: cfg })
  assert.equal(out.longCount, 0); assert.equal(out.shortCount, 0); assert.equal(out.flatCount, 2)
  assert.equal(weak.signal.direction, 'flat')
  assert.equal(weak.trendAlign.direction, 'flat')
  assert.equal(shock.signal.direction, 'flat')
  assert.equal(shock.trendAlign.reason.includes('非趋势'), true)
  const keep = applyTrendAlign({ instruments: [inst('SHOCK2', 'shock', 0, 'short')], now: 1, config: { trendAlign: { ...cfg.trendAlign, flatNonTrend: false } } })
  assert.equal(keep.byKey.SHOCK2, undefined)
})

test('disabled trend-align leaves the model signal untouched; engine wires trendAlign into updates/snapshot & controls; UI dials exist', () => {
  const d = inst('DOTUSDT', 'trendUp', 0.124, 'short')
  const out = applyTrendAlign({ instruments: [d], now: 1, config: { trendAlign: { enabled: false } } })
  assert.equal(out.enabled, false)
  assert.equal(d.signal.direction, 'short')
  assert.equal(out.byKey.DOTUSDT, undefined)
  const engine = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
  assert.match(engine, /import \{ applyTrendAlign \} from '\.\/trend-align\.js'/)
  assert.match(engine, /trendAlign = applyTrendAlign\(\{ instruments, now: Date\.now\(\), config \}\)/)
  assert.match(engine, /const t = trendAlign\?\.byKey\?\.\[update\.key\]/)
  assert.match(engine, /update\.direction = t\.direction/)
  assert.match(engine, /update\.stop = t\.stop/)
  assert.match(engine, /trendAlign: trendAlign \? \{ \.\.\.trendAlign, byKey: undefined \} : null/)
  assert.match(index, /trendPatch = \{ trendAlign: t \}/)
  assert.match(index, /trendAlign: fresh\.trendAlign/)
  for (const id of ['trendAlignEnabled', 'trendMinClassic', 'trendFlatNonTrend', 'trendStopAtrMult', 'trendTarget1R', 'trendTarget2R']) assert.ok(client.includes(`id: '${id}'`), `missing trend dial ${id}`)
  assert.match(client, /阶段趋势对齐（上升→多 \/ 下降→空）/)
})
