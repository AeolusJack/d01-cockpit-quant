import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PERP_DEFAULTS, describeBook, describePosition, liquidationPrice, regimeFactor, sizeEntry } from '../packages/d01-quant/quant/portfolio.js'

test('liquidation sits below entry for longs and above for shorts', () => {
  const long = liquidationPrice({ side: 'long', entry: 100, leverage: 4, mmr: 0.005 })
  const short = liquidationPrice({ side: 'short', entry: 100, leverage: 4, mmr: 0.005 })
  assert.ok(long < 100 && long > 74, `long liq ${long}`)
  assert.ok(short > 100 && short < 126, `short liq ${short}`)
  assert.equal(liquidationPrice({ side: 'long', entry: 0, leverage: 4 }), null)
})

test('regime decides how much of the risk budget is allowed', () => {
  assert.equal(regimeFactor({ id: 'trendUp', tone: 'bull' }), 1)
  assert.equal(regimeFactor({ id: 'range', tone: 'neutral' }), 0.6)
  assert.equal(regimeFactor({ id: 'squeeze' }), 0.5)
  assert.equal(regimeFactor({ id: 'shock', tone: 'panic' }), 0.35)
  assert.equal(regimeFactor(null), 0.7)
})

test('a position describes margin, share of equity and both risk distances', () => {
  const position = {
    key: 'BTCUSDT', side: 'long', entry: 100, qty: 0.5, notional: 50, stop: 90, stopDistance: 10,
    target1: 121, lastPrice: 110, unrealised: 5, leverage: 2, trail: 'breakeven',
  }
  const view = describePosition(position, { price: 110, equity: 1000, perp: { leverage: 2 } })
  assert.equal(view.price, 110)
  assert.equal(view.notional, 55)          // qty * mark, no leverage
  assert.equal(view.margin, 27.5)          // notional / 2x
  assert.equal(view.pctOfEquity, 2.75)     // margin / equity
  assert.equal(view.leverage, 2)
  assert.equal(view.stopPct, 18.18)        // (110-90)/110
  assert.equal(view.takeProfitPct, 10)     // (121-110)/110
  assert.ok(view.liquidation < 110 && view.liquidation > 0)
  assert.equal(view.rNow, 1)               // one risk unit in profit
  assert.equal(view.trail, 'breakeven')
})

test('the book totals gross, margin and the money at risk if every stop fills', () => {
  const state = {
    equity: 1000,
    positions: {
      A: { key: 'A', side: 'long', entry: 100, qty: 1, notional: 100, stop: 95, stopDistance: 5, lastPrice: 100, unrealised: 0, leverage: 2 },
      B: { key: 'B', side: 'short', entry: 100, qty: 2, notional: 200, stop: 105, stopDistance: 5, lastPrice: 100, unrealised: 0, leverage: 2 },
    },
  }
  const book = describeBook(state, {}, { equity: 1000, perp: { leverage: 2, maxSymbolPct: 0.2, maxGrossPct: 1.5 } })
  assert.equal(book.positions.length, 2)
  assert.equal(book.totals.grossNotional, 300)
  assert.equal(book.totals.usedMargin, 150)
  assert.equal(book.totals.usedMarginPct, 15)
  assert.equal(book.totals.freeMargin, 850)
  assert.equal(book.totals.riskAtStop, 15)
  assert.equal(book.totals.riskAtStopPct, 1.5)
  assert.equal(book.totals.longs, 1)
  assert.equal(book.totals.shorts, 1)
})

test('sizing never exceeds the risk budget, the symbol cap or the gross cap', () => {
  const base = { equity: 1000, price: 100, stopDistance: 10, perp: { ...PERP_DEFAULTS, leverage: 2, maxSymbolPct: 0.2, maxGrossPct: 1.5 }, leverage: 2, riskPerTrade: 0.01, regime: { id: 'trendUp', tone: 'bull' } }
  const riskCase = sizeEntry({ ...base, grossUsed: 0 })
  assert.equal(riskCase.qty, 1)            // 10 USD risk / 10 USD stop distance
  assert.equal(riskCase.cappedBy, null)

  const symbolCase = sizeEntry({ ...base, stopDistance: 1, grossUsed: 0 })
  // 1% of 1000 = 10 USD risk / 1 USD stop = 10 units = 1000 notional, but the
  // symbol cap is 20% margin * 2x = 400 notional, so 4 units.
  assert.equal(symbolCase.qty, 4)
  assert.equal(symbolCase.cappedBy, 'symbol-cap')

  const grossCase = sizeEntry({ ...base, stopDistance: 1, grossUsed: 900 })
  // Gross cap is 1500, 900 already used -> 600 room -> 6 units; symbol cap 400 wins first.
  assert.equal(grossCase.qty, 4)

  const squeezed = sizeEntry({ ...base, regime: { id: 'shock' } })
  assert.ok(squeezed.regimeFactor < 0.5)
  assert.ok(squeezed.qty < riskCase.qty)
})

test('zero equity and quantity rounding cannot expand a risk budget', () => {
  const args = { equity: 0, price: 10, stopDistance: 1, riskPerTrade: 1, regime: 'bull', perp: { maxSymbolPct: 1, minNotional: 0 } }
  assert.equal(sizeEntry(args).qty, 0)
  assert.ok(sizeEntry({ ...args, equity: 1000, riskRoom: 3.000000009 }).qty <= 3.000000009)
})
