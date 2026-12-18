import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evaluateBalance } from '../packages/d01-quant/quant/balance.js'
import { PERP_DEFAULTS, sizeEntry } from '../packages/d01-quant/quant/portfolio.js'

const cfg = { risk: { maxPositions: 6 }, balance: { enabled: true, maxSideSharePct: 70, maxNetExposurePct: 60, minBalancePositions: 4, hedgeBoostPct: 5, hedgeSizeMultPct: 100, cryptoWeight: 1, usWeight: 1.1, otherWeight: 0.9, cryptoMaxSharePct: 70, usMaxSharePct: 70, otherMaxSharePct: 40 } }
const shortCrypto = Array.from({ length: 6 }, (_, i) => ({ key: `C${i}USDT`, side: 'short', qty: 10, entry: 1, market: 'crypto' }))
const prices = Object.fromEntries(shortCrypto.map(p => [p.key, 1]))
const candidate = (key, direction, market = 'crypto') => ({ key, direction, market, price: 1, conviction: 0.7 })

test('six crypto shorts: further crypto/US shorts blocked by net/balance; opposite-side hedge signals allowed + boost; no invented longs', () => {
  const updates = [candidate('SHORT_C', 'short'), candidate('LONG_C', 'long'), candidate('SHORT_US', 'short', 'us'), candidate('LONG_US', 'long', 'us')]
  const b = evaluateBalance({ updates, openPositions: shortCrypto, prices, equity: 5.86, config: cfg })
  assert.equal(b.total, 6)
  assert.deepEqual({ long: b.longCount, short: b.shortCount }, { long: 0, short: 6 })
  assert.ok(Math.abs(b.netExposurePct) > 60)
  assert.equal(b.dominantSide, 'short')
  assert.equal(b.marketCaps.crypto, 4)
  assert.equal(b.perSymbol.SHORT_C.block, 'balance_net_exposure')
  assert.equal(b.perSymbol.SHORT_US.block, 'balance_net_exposure')
  assert.equal(b.perSymbol.LONG_C.block, null)
  assert.equal(b.perSymbol.LONG_C.isHedge, true)
  assert.equal(b.perSymbol.LONG_C.convictionDelta, 0.05)
  assert.equal(b.perSymbol.LONG_C.sizeMult, 1)
  assert.equal(b.perSymbol.LONG_US.block, null)
  assert.equal(b.perSymbol.LONG_US.isHedge, true)
  assert.ok(b.perSymbol.LONG_C.score > b.perSymbol.SHORT_C.score)
})

test('market quota caps same-market crowding at 70% of maxPositions; hedges may exceed quota; US gets weight edge', () => {
  // 2 long + 2 short crypto (net ~0), full market quota used; crypto new entries blocked; US allowed.
  const open = [{ key: 'L1', side: 'long', qty: 10, entry: 1, market: 'crypto' }, { key: 'L2', side: 'long', qty: 10, entry: 1, market: 'crypto' }, { key: 'S1', side: 'short', qty: 10, entry: 1, market: 'crypto' }, { key: 'S2', side: 'short', qty: 10, entry: 1, market: 'crypto' }]
  const px = { L1: 1, L2: 1, S1: 1, S2: 1 }
  const b = evaluateBalance({ updates: [candidate('NEW_C', 'short'), candidate('NEW_C_LONG', 'long'), candidate('NEW_US', 'short', 'us')], openPositions: open, prices: px, equity: 100, config: cfg })
  assert.equal(b.marketCounts.crypto, 4)
  assert.equal(b.marketCaps.crypto, 4)
  assert.equal(b.perSymbol.NEW_C.block, 'market_quota')
  assert.equal(b.perSymbol.NEW_C_LONG.block, 'market_quota')
  assert.equal(b.perSymbol.NEW_US.block, null)
  assert.equal(b.perSymbol.NEW_US.weight, 1.1)
  assert.equal(b.perSymbol.NEW_C.weight, 1)
  assert.ok(Math.abs(evaluateBalance({ updates: [candidate('US', 'long', 'us'), candidate('C', 'long')], openPositions: [], prices: {}, equity: 100, config: cfg }).perSymbol.US.score - 0.77) < 1e-9)
})

test('flat book: no balance blocks; US weight 1.1 ranks above crypto at equal conviction; other weight 0.9 below', () => {
  const b = evaluateBalance({ updates: [candidate('C', 'long'), candidate('U', 'long', 'us'), candidate('O', 'long', 'other')], openPositions: [], prices: {}, equity: 100, config: cfg })
  assert.equal(b.perSymbol.C.block, null)
  assert.equal(b.perSymbol.U.block, null)
  assert.equal(b.perSymbol.O.block, null)
  assert.ok(b.perSymbol.U.score > b.perSymbol.C.score && b.perSymbol.C.score > b.perSymbol.O.score)
})

test('build-up grace: one 30% manual short (net ~25%) is NOT blocked by net 10%/side 30% caps until minBalancePositions; adding same-side allowed', () => {
  const one = [{ key: 'EIGENUSDT', side: 'short', qty: 19, entry: 0.076, market: 'crypto' }]
  const b = evaluateBalance({ updates: [candidate('EIGENUSDT', 'short'), candidate('BTCUSDT', 'short'), candidate('AAPLUSDT', 'short', 'us')], openPositions: one, prices: { EIGENUSDT: 0.076 }, equity: 5.85, config: cfg })
  assert.equal(b.total, 1)
  assert.ok(Math.abs(b.netExposurePct) > 10, 'actual net is >10%')
  assert.equal(b.minBalancePositions, 4)
  assert.equal(b.perSymbol.EIGENUSDT.block, null, 'build-up: no hard block on a 1-position book')
  assert.equal(b.perSymbol.BTCUSDT.block, null)
  assert.equal(b.perSymbol.AAPLUSDT.block, null)
  // Once the book has minBalancePositions, the net/side guards apply again.
  const four = [{ key: 'A', side: 'short', qty: 10, entry: 1, market: 'crypto' }, { key: 'B', side: 'short', qty: 10, entry: 1, market: 'crypto' }, { key: 'C', side: 'short', qty: 10, entry: 1, market: 'crypto' }, { key: 'D', side: 'short', qty: 10, entry: 1, market: 'crypto' }]
  const b4 = evaluateBalance({ updates: [candidate('E', 'short')], openPositions: four, prices: { A: 1, B: 1, C: 1, D: 1 }, equity: 100, config: cfg })
  assert.equal(b4.total, 4)
  assert.equal(b4.perSymbol.E.block, 'balance_side_share') // net 40% < 60% cap here, but side share 100% ≥ 70%
})

test('manual fixed notional dial supports 5U–50k across account sizes without being strangled by % targets (caps still apply)', () => {
  const perp = { ...PERP_DEFAULTS, maxSymbolPct: 0.2, maxGrossPct: 1.5, minNotional: 25, maxLeverage: 1.5 }
  const at = (equity, usd) => sizeEntry({ equity, price: 100, stopDistance: 20, leverage: 10, perp, positionMode: 'manual', singlePositionPct: 0.3, manualNotionalUsd: usd, liquidityUsd: 1e9 })
  const small = at(1000, 50); assert.equal(small.notional, 50)
  const mid = at(10000, 500); assert.equal(mid.notional, 500)
  const large = at(100000, 5000); assert.equal(large.notional, 5000)
  const big = at(1000000, 50000); assert.equal(big.notional, 50000)
  assert.equal(big.positionPolicy.mode, 'fixed')
  const capped = at(10, 500); assert.equal(capped.notional, 15) // gross cap = 10 × 1.5× (symbol cap 20 is looser)
  assert.equal(capped.cappedBy, 'gross-cap')
})

test('balance & fixed-notional dials wired: engine, paper intra-tick gate, API, UI panel + dials', () => {
  const engine = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
  const paper = readFileSync(new URL('../packages/d01-quant/quant/paper.js', import.meta.url), 'utf8')
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
  const portfolio = readFileSync(new URL('../packages/d01-quant/quant/portfolio.js', import.meta.url), 'utf8')
  assert.match(engine, /import \{ evaluateBalance \} from '\.\/balance\.js'/)
  assert.match(engine, /balance = evaluateBalance\(/)
  assert.match(engine, /balanceBlocks/)
  assert.match(engine, /updates\.sort\(\(a, b\) => Number\(balance\.perSymbol/)
  assert.match(engine, /sizing\.balance = \{ \.\.\.\(config\.balance \?\? \{\}\) \}/)
  assert.match(engine, /manualNotionalUsd = Math\.max/)
  assert.match(engine, /balance,/)
  // Tick/snapshot scope regression: playbook/balance must be outer-scope bindings,
  // not const inside the conditional entry block (caused "playbook is not defined"
  // after paper.step → lastSnapshot never refreshed).
  assert.match(engine, /let playbook = null\s*\n\s*let balance = null/)
  assert.match(engine, /playbook = evaluatePlaybook\(/)
  assert.match(engine, /balance = evaluateBalance\(/)
  assert.doesNotMatch(engine, /const playbook = evaluatePlaybook\(/)
  assert.doesNotMatch(engine, /const balance = evaluateBalance\(/)
  assert.match(paper, /const balCfg = sizing\?\.balance/)
  assert.match(paper, /sameDominant && netPct >= maxNet/)
  assert.match(paper, /mktCount >= maxForMarket/)
  assert.match(portfolio, /manualNotionalUsd = 0/)
  assert.match(portfolio, /targetNotional = eq \* pct \* exposure/)
  assert.match(portfolio, /minTargetNotional = smallBook \? eq \* minSinglePct : usdFloor/)
  assert.match(index, /balancePatch = \{ balance: b \}/)
  assert.match(index, /manualNotionalUsd = clamp/)
  assert.match(index, /cryptoMaxSharePct/)
  assert.match(client, /function PlaybookPanel/)
  assert.match(client, /'data-balance': 'true'/)
  for (const id of ['balanceEnabled', 'maxSideSharePct', 'maxNetExposurePct', 'minBalancePositions', 'hedgeBoostPct', 'hedgeSizeMultPct', 'cryptoWeight', 'usWeight', 'otherWeight', 'cryptoMaxSharePct', 'usMaxSharePct', 'otherMaxSharePct', 'manualNotionalUsd']) {
    assert.match(client, new RegExp("id: '" + id + "'"), `missing allocation dial ${id}`)
  }
})
