import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PERP_DEFAULTS, sizeEntry } from '../packages/d01-quant/quant/portfolio.js'
import { roundContractLots } from '../packages/d01-quant/quant/venue-okx.js'

const perp = { ...PERP_DEFAULTS, maxSymbolPct: 0.2, maxGrossPct: 2, minNotional: 25, maxLeverage: 3 }
const mk = (equity, over = {}) => sizeEntry({ equity, price: 92.67, stopDistance: 1.5, leverage: 10, perp, positionMode: 'manual', singlePositionPct: 0.30, liquidityUsd: 1e9, minSinglePositionPct: 0.20, minSinglePositionUsd: 25, smallBookUsd: 100, ...over })

test('small book (<smallBookUsd): ratio-first — target never below equity×minSinglePositionPct even if hedge/weekend/exposure cuts it; no dust 0.09U margin', () => {
  // manual 30% × exposure 0.3 (e.g. hedge 30% / weekend) on 5.84U → 0.526U, but floor 20% = 1.168U
  const r = mk(5.84, { exposureMult: 0.3 })
  assert.ok(r.positionPolicy, 'policy present')
  assert.ok(Math.abs(r.positionPolicy.minTargetNotional - 1.17) < 0.02, `minTarget ${r.positionPolicy.minTargetNotional}`)
  assert.ok(r.notional >= 1.05, `notional ${r.notional} ≥ 90% of 1.17 floor`)
  assert.ok(r.targetNotional === undefined)
  // manual 30% without exposure cut on 5.84U → target 1.75U; COIN one lot 0.01=.93U too small → 0.02=1.85U (margin≈0.18U)
  const coin = mk(5.84)
  assert.ok(coin.notional >= 1.75 * 0.9, `COIN notional ${coin.notional} should be ~1.85U, not 0.93U`)
  assert.ok(coin.margin >= 0.16, `margin ${coin.margin} should be ~0.18U, not 0.09U`)
  assert.ok(coin.positionPolicy.minSinglePositionPct === 0.2)
  assert.equal(coin.positionPolicy.smallBookUsd, 100)
})

test('large book + fixed USD: minSinglePositionUsd floor applies only when equity ≥ smallBookUsd; fixed 5U on 1000U → 25U; on 50U small → stays 5U; 50U/500U/50000U fixed work', () => {
  const big = mk(1000, { manualNotionalUsd: 5 })
  assert.equal(big.positionPolicy.mode, 'fixed')
  assert.equal(big.notional, 25, 'big account fixed 5U is floored to 25U; % target not applied')
  const small = mk(50, { manualNotionalUsd: 5 })
  assert.equal(small.notional, 5, 'small account (<100U) fixed 5U stays 5U (ratio/small-first)')
  const fifty = mk(1000, { manualNotionalUsd: 50 }); assert.equal(fifty.notional, 50)
  const fiveK = mk(100000, { manualNotionalUsd: 5000 }); assert.equal(fiveK.notional, 5000)
  const fiftyK = mk(1000000, { manualNotionalUsd: 50000 }); assert.equal(fiftyK.notional, 50000)
  // % mode large book (≥100U): large-book USD floor only (25U), NOT 20% of equity;
  // manual 30% × exposure .3 = 90U → target 90U.
  const pct = mk(1000, { manualNotionalUsd: 0, exposureMult: 0.3 })
  assert.ok(Math.abs(pct.notional - 90) < 0.1, `large % target: ${pct.notional}`)
})

test('lot rounding: entries use nearest/next-up instead of floor (COIN .01898→.02, SOL .026→.03); close floors; oversized single lot skipped', () => {
  const coin = { ctVal: 0.01, lotSz: 1, minSz: 1 }
  // 1.75U target at 92.67 → 0.01898 base → 1.898 contracts → nearest 2 contracts
  // (ctVal .01 → 0.02 base = 1.85U). contractsFor returns contracts.
  assert.equal(roundContractLots(1.75 / 92.67, coin, { round: 'nearest' }), 2)
  // close/floors: 1.898 contracts → 1 contract (0.01 base)
  assert.equal(roundContractLots(0.01898, coin, { round: 'floor' }), 1)
  // SOL-like: 1.75U at 56.85 → .03078 base; lot .01 → nearest .03 (not .02 = 1.14U)
  const sol = { ctVal: 1, lotSz: 0.01, minSz: 0.01 }
  assert.ok(Math.abs(roundContractLots(1.75 / 56.85, sol, { round: 'nearest' }) - 0.03) < 1e-9)
  // target just above one lot but nearest underfills >10% → next lot up (1.01 lots? raw 1.05 → nearest 1 < 0.945? no; use raw 1.16 → nearest 1 <1.044 → ceil 2)
  assert.equal(roundContractLots(0.0116, { ctVal: 0.01, lotSz: 1, minSz: 1 }, { round: 'nearest' }), 2)
  // high-priced BTC-like: 1.75U target → one 4.5U lot = 2.57× target → skip (null), never open oversized
  assert.equal(roundContractLots(1.75 / 45000, { ctVal: 0.01, lotSz: 0.01, minSz: 0.01 }, { round: 'nearest' }), null)
})

test('sizing minimums wired: config defaults, paper passes, API clamps, UI dials + footer, lot rounding used for entry only', () => {
  const config = readFileSync(new URL('../packages/d01-quant/quant/config.js', import.meta.url), 'utf8')
  const paper = readFileSync(new URL('../packages/d01-quant/quant/paper.js', import.meta.url), 'utf8')
  const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
  const venue = readFileSync(new URL('../packages/d01-quant/quant/venue-okx.js', import.meta.url), 'utf8')
  assert.match(config, /minSinglePositionPct: 0\.20, minSinglePositionUsd: 25, smallBookUsd: 100/)
  assert.match(paper, /minSinglePositionPct: sizing\?\.minSinglePositionPct \?\? 0\.20/)
  assert.match(paper, /minSinglePositionUsd: sizing\?\.minSinglePositionUsd \?\? 25/)
  assert.match(paper, /smallBookUsd: sizing\?\.smallBookUsd \?\? 100/)
  assert.match(index, /sizing\.minSinglePositionPct = clamp\(bs\.minSinglePositionPct, 0\.05, 0\.50, 0\.20\)/)
  assert.match(index, /sizing\.minSinglePositionUsd = clamp\(bs\.minSinglePositionUsd, 0, 5000, 25\)/)
  assert.match(index, /sizing\.smallBookUsd = clamp\(bs\.smallBookUsd, 10, 5000, 100\)/)
  assert.match(client, /id: 'minSinglePositionPct'/)
  assert.match(client, /id: 'minSinglePositionUsd'/)
  assert.match(client, /id: 'smallBookUsd'/)
  assert.match(client, /单标的仓位最小比例（固定死）/)
  assert.match(client, /新开仓按合约步长就近取整|按合约步长取整|step.*round/i)
  assert.match(venue, /export function roundContractLots/)
  assert.match(venue, /reduceOnly \? \{ round: 'floor', minLotClose: true \} : \{ round: 'nearest'/)
  assert.match(venue, /minFillRatio: 0\.9, maxOvershoot: 1\.75/)
})

test('1.0.101: float-dust full close and below-lot reduce-only orders are executable; entry min-lot guard still rejects oversized lots', () => {
  const nvdl = { ctVal: 1, lotSz: 0.1, minSz: 0.1 }
  const mstr = { ctVal: 1, lotSz: 0.01, minSz: 0.01 }
  const btw = { ctVal: 1, lotSz: 1, minSz: 1 }
  // The live ledger stored 0.1 as 0.09999999999999998 / 0.01 as 0.009999999999999997.
  // Stop/target full closes must floor to the intended whole lot, not 0.
  assert.equal(roundContractLots(0.09999999999999998, nvdl, { round: 'floor', minLotClose: true }), 0.1)
  assert.equal(roundContractLots(0.009999999999999997, mstr, { round: 'floor', minLotClose: true }), 0.01)
  assert.equal(roundContractLots(0.09999999999999996, nvdl, { round: 'floor' }), 0.1)
  // A 50% risk cut of a 1-lot BTW (0.5) cannot be floored; close-mode rounds up
  // to the smallest executable lot (1) so de-risk works instead of 166 rejects.
  assert.equal(roundContractLots(0.5, btw, { round: 'floor', minLotClose: true }), 1)
  assert.equal(roundContractLots(0.5, btw, { round: 'floor' }), null)
  // Entry path unchanged: 1.75U SPY target at 729 with 0.01 lot (7.29U) is
  // still rejected as oversized (>1.75x target); no silent oversized entry.
  assert.equal(roundContractLots(1.75 / 729, { ctVal: 1, lotSz: 0.01, minSz: 0.01 }, { round: 'nearest', minFillRatio: 0.9, maxOvershoot: 1.75 }), null)
  const venue = readFileSync(new URL('../packages/d01-quant/quant/venue-okx.js', import.meta.url), 'utf8')
  assert.match(venue, /Math\.floor\(value \/ step \+ 1e-9\) \* step/)
})
