import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { applyCapitalReset } from '../packages/d01-quant/quant/autotrain.js'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('shadow tick no longer references undefined buildSnapshot-local trendAlign (paper shadow runs; dual.paper/training sync); capital reset clears stale openPositions', () => {
  const engine = read('../packages/d01-quant/quant/engine.js')
  const start = engine.indexOf('export async function runPaperShadowTick')
  const end = engine.indexOf('/**\n * Tick serialisation', start)
  assert.ok(start > 0 && end > start)
  const shadow = engine.slice(start, end)
  assert.doesNotMatch(shadow, /trendAlign\?\.byKey/, 'no undefined trendAlign inside runPaperShadowTick')
  assert.match(shadow, /const trendAlignByKey = new Map\(instruments\.filter\(item => item\.trendAlign\)/)
  assert.match(shadow, /trendAlignByKey\.get\(update\.key\)/)
  assert.match(shadow, /trades: current\.trades \?\? \[\]/)
  assert.match(shadow, /let paperSession = getSession\('paper'\)/, 'paperSession is reassigned by setPartial → must be let (was Assignment to constant variable, aborting shadow recordAutotrain)')
  // Primary live call in dual must read the paper shadow ledger for training, and
  // shadow fallback must never fall back to live positions.
  assert.match(engine, /const trainingBook = dualCfg \? paper\.loadState\('paper'\) : current/)
  assert.match(engine, /openPositions: dualCfg \? Object\.values\(trainingBook\.positions \?\? \{\}\) : Object\.values\(current\.positions \?\? \{\}\)/)
  assert.match(engine, /openPositions: shadow\.positions \?\? \[\], source: 'paper'/)
  const st = { startEquity: 500, peakEquity: 500, journal: [{ pnl: 1 }], journalOffset: 32, openPositions: [{ key: 'DOTUSDT' }] }
  const reset = applyCapitalReset(st, 500, { source: 'custom' })
  assert.deepEqual(reset.openPositions, [], 'stale 训练持仓 cleared on capital reset')
  assert.equal(reset.journalOffset, 1)
  assert.equal(reset.startEquity, 500)
})

test('dual.paper / dual.live labels translated; DualSessionsCard data is session-backed (opens/trades/positions)', () => {
  const client = read('../packages/d01-quant/client.js')
  assert.match(client, /'dual\.paper': '模拟盘（paper 影子）'/)
  assert.match(client, /'dual\.live': '实盘主轨（live）'/)
  assert.match(client, /'dual\.paper': 'Paper shadow'/)
  assert.match(client, /'dual\.live': 'Live primary'/)
  const dual = read('../packages/d01-quant/quant/dual.js')
  assert.match(dual, /opens: session\.opens \?\? 0, trades: session\.trades \?\? 0, closedTrades: session\.trades \?\? 0/)
  assert.match(dual, /positionsCount,/)
  assert.match(dual, /sessions\.paper = dual\s*\n\s*\? activeTrack\(\{ key: 'paper', primary: false, source: 'shadow', ledger: 'paper-parallel', account: 'paper'/)
})

test('training tables use one shared column template + matching header alignment + horizontal scroll', () => {
  const client = read('../packages/d01-quant/client.js')
  assert.match(client, /const posCols = 'minmax\(96px, 1\.25fr\) 40px 82px 78px 86px 86px 82px 104px minmax\(120px, 1\.3fr\)'/)
  assert.match(client, /const posAligns = \['left', 'center', 'right', 'right', 'right', 'right', 'right', 'right', 'left'\]/)
  assert.match(client, /const journalCols = '86px minmax\(96px, 1\.1fr\) 40px 82px 82px 74px 86px minmax\(100px, 1fr\)'/)
  assert.match(client, /'data-training-positions-header': 'true'/)
  assert.match(client, /'data-training-position-row': 'true'/)
  assert.match(client, /gridTemplateColumns: posCols, gap: 6, minWidth: 920, color: MUTED/)
  assert.match(client, /gridTemplateColumns: posCols, gap: 6, minWidth: 920, padding: '4px 4px'/)
  assert.match(client, /textAlign: posAligns\[index\], whiteSpace: 'nowrap'/)
  assert.match(client, /'data-training-journal-header': 'true'/)
  assert.match(client, /'data-training-journal-row': 'true'/)
  assert.match(client, /overflowX: 'auto', maxWidth: '100%'/)
})
