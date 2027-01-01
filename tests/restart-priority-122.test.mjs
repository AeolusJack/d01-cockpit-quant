/** 1.0.122: restart shows current-run PnL (not previous round lifetime); asset priority/allocation for opening order & high-risk alt caps. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { buildAssetPriority } from '../packages/d01-quant/quant/asset-priority.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

test('1.0.122 asset priority: majors/liquid first; high-risk alt/meme smaller allocation; extreme micro/volatile blocked; score blends liquidity/maturity/volatility/history', () => {
  const universe = new Map([
    ['BTCUSDT', { key: 'BTCUSDT', volume24hUsd: 8.3e9, listedDays: 2500 }],
    ['NVDAUSDT', { key: 'NVDAUSDT', volume24hUsd: 6.1e8, listedDays: 289 }],
    ['AKEUSDT', { key: 'AKEUSDT', volume24hUsd: 33e6, listedDays: 93 }],
    ['PEPEUSDT', { key: 'PEPEUSDT', volume24hUsd: 160e6, listedDays: 1300 }],
    ['WIFUSDT', { key: 'WIFUSDT', volume24hUsd: 5.4e6, listedDays: 970 }],
    ['TINYUSDT', { key: 'TINYUSDT', volume24hUsd: 1.2e6, listedDays: 80 }],
    ['NEWUSDT', { key: 'NEWUSDT', volume24hUsd: 20e6, listedDays: 20 }],
  ])
  const mk = (key, atrPct) => ({ key, features: { atrPct } })
  const instruments = [mk('BTCUSDT', 1.5), mk('NVDAUSDT', 1.8), mk('AKEUSDT', 4), mk('PEPEUSDT', 5), mk('WIFUSDT', 8.5), mk('TINYUSDT', 4), mk('NEWUSDT', 6), mk('UNKNOWNUSDT', 2)]
  const history = new Map([['BTCUSDT', { winRate: 58, expectancy: 0.15, samples: 40 }], ['NVDAUSDT', { winRate: 55, expectancy: 0.1, samples: 20 }], ['AKEUSDT', { winRate: 32, expectancy: -0.2, samples: 12 }]])
  const p = buildAssetPriority(instruments, { now: Date.now(), universe, history })
  const r = p.byKey
  assert.equal(r.BTCUSDT.tier, 'core'); assert.equal(r.NVDAUSDT.tier, 'core')
  assert.equal(r.BTCUSDT.allocation, 1); assert.equal(r.NVDAUSDT.allocation, 1)
  assert.equal(r.PEPEUSDT.tier, 'high', 'meme is high-risk even with high volume'); assert.equal(r.PEPEUSDT.allocation, 0.22)
  assert.equal(r.WIFUSDT.tier, 'extreme'); assert.equal(r.WIFUSDT.blockOpen, true, 'low-volume meme blocked')
  assert.equal(r.AKEUSDT.tier, 'mid'); assert.equal(r.AKEUSDT.allocation, 0.5)
  assert.equal(r.TINYUSDT.tier, 'extreme'); assert.equal(r.TINYUSDT.blockOpen, true); assert.equal(r.TINYUSDT.allocation, 0)
  assert.equal(r.NEWUSDT.tier, 'extreme'); assert.equal(r.NEWUSDT.blockOpen, true, 'listed<45d blocked')
  assert.equal(r.UNKNOWNUSDT.tier, 'extreme', 'unknown volume defaults high risk and blocked')
  assert.ok(r.BTCUSDT.score > r.NVDAUSDT.score, 'BTC liquidity+maturity beats NVDA')
  assert.ok(r.NVDAUSDT.score > r.AKEUSDT.score, 'reliable NVDA ahead of mid alt')
  assert.ok(r.AKEUSDT.score > r.PEPEUSDT.score, 'mid alt ahead of meme')
  assert.ok(r.BTCUSDT.winRate === 58 && r.NVDAUSDT.expectancy === 0.1)
  assert.ok(p.top[0].key === 'BTCUSDT' || p.top[0].key === 'NVDAUSDT')
  assert.match(p.note, /流动性.*32%.*上市天数.*13%.*波动.*20%.*主流.*20%.*历史胜率.*15%/)
  // high ATR alone → extreme (>=10%)
  const hi = buildAssetPriority([mk('BTCUSDT', 11)], { universe, history })
  assert.equal(hi.byKey.BTCUSDT.tier, 'extreme')
})

test('1.0.122 opening order/risk wiring: priority sort + allocation on sizing.bias + extreme block for BOTH live & shadow; snapshot exposes priority note', () => {
  const e = read('packages/d01-quant/quant/engine.js')
  assert.match(e, /import \{ buildAssetPriority \} from '\.\/asset-priority\.js'/)
  assert.equal((e.match(/buildAssetPriority\(instruments, \{ now: Date\.now\(\) \}\)/g) || []).length >= 2, true, 'live + shadow both build')
  assert.match(e, /updates\.sort\(\(a, b\) => Number\(balance\.perSymbol\?\.\[b\.key\]\?\.score \?\? 0\) - Number\(balance\.perSymbol\?\.\[a\.key\]\?\.score \?\? 0\) \+ \(\(assetPriority\.byKey\[b\.key\]\?\.score \?\? 50\) - \(assetPriority\.byKey\[a\.key\]\?\.score \?\? 50\)\) \* 0\.01\)/)
  assert.match(e, /assetPriority\.byKey\[b\.key\]\?\.score \?\? 50\) \* 0\.01\) - \(Number\(shadowBalance\.perSymbol/)
  assert.match(e, /if \(row\.allocation !== 1\) sizing\.bias\[key\] = Number\(\(\(sizing\.bias\[key\] \?\? 1\) \* row\.allocation\)\.toFixed\(6\)\)/)
  assert.match(e, /if \(row\.blockOpen\) assetBlocks\.add\(key\)/)
  assert.match(e, /if \(row\.blockOpen\) shadowBlocks\.add\(key\)/)
  assert.match(e, /\.\.\.balanceBlocks, \.\.\.assetBlocks\]/)
  assert.match(e, /assetPriority: lastAssetPriority/)
  const c = read('packages/d01-quant/client.js')
  assert.match(c, /'data-asset-priority-note': 'true'/)
  assert.match(c, /开仓优先级（高→低）：/)
  assert.match(c, /历史轮次累计 \$\{fmtMoney\(st\.pnl\)\}U（不计入本轮）/)
})

test('1.0.122 restart PnL: dual track pnl is current-run (equity - baselineEquity), not lifetime; UI shows run PnL and lifetime separately', () => {
  const d = read('packages/d01-quant/quant/dual.js')
  assert.match(d, /const baseline = Number\(session\.baselineEquity \?\? summary\.equity \?\? 0\)/)
  assert.match(d, /const runPnl = Number\.isFinite\(Number\(summary\.equity\)\) && Number\.isFinite\(baseline\) \? Number\(\(Number\(summary\.equity\) - baseline\)\.toFixed\(4\)\) : null/)
  assert.match(d, /equity: summary\.equity, pnl: runPnl, lifetimePnl: summary\.pnl \?\? null, baselineEquity: baseline/)
  const c = read('packages/d01-quant/client.js')
  assert.match(c, /const runPnl = equity != null && s\.baselineEquity != null \? equity - s\.baselineEquity : null/)
  assert.match(c, /const pnl = runPnl \?\? track\.pnl \?\? \(st\.pnl \?\? null\)/)
  // after restart baseline comes from the NEW session, so previous round's 45U cannot be displayed as 本轮盈亏
  assert.match(c, /const pnlPct = \(pnl != null && s\.baselineEquity\) \? \(pnl \/ s\.baselineEquity\) \* 100/)
})
