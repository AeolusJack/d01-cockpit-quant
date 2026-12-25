/** 1.0.123: auto-training card & paper-shadow session card share marked equity/open positions; floating PnL % displays 2 decimals (storage keeps precision). */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { markedTrainingView } from '../packages/d01-quant/quant/training-view.js'
import { summarise } from '../packages/d01-quant/quant/paper.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

test('1.0.123 markedTrainingView: training equity/floating PnL use current marks, not autotrain raw cash or stale checkpoint positions', () => {
  const book = {
    startEquity: 500, equity: 538.0, peakEquity: 550, curve: [], trades: [],
    positions: {
      BTCUSDT: { key: 'BTCUSDT', label: 'BTC', side: 'long', entry: 100, qty: 2, lastPrice: 100, stop: 90, takeProfit: 120, openedAt: 1, leverage: 5 },
      ETHUSDT: { key: 'ETHUSDT', label: 'ETH', side: 'short', entry: 100, qty: 1, lastPrice: 100, stop: 110, takeProfit: 80, openedAt: 2 },
    },
  }
  const marks = { BTCUSDT: 110, ETHUSDT: 90 }
  const view = markedTrainingView(book, marks)
  const raw = summarise(book, marks)
  // raw cash was 538; marked equity = 538 + (+20) + (+10) = 568
  assert.equal(view.equity, 568)
  assert.equal(view.equity, raw.equity, 'same marked equity as dual/session view')
  assert.notEqual(view.equity, book.equity, 'raw cash equity is stale and must not be shown as training equity')
  const btc = view.openPositions.find(p => p.key === 'BTCUSDT')
  const eth = view.openPositions.find(p => p.key === 'ETHUSDT')
  assert.equal(btc.unrealised, 20)
  assert.equal(btc.unrealisedPct, 10)
  assert.equal(btc.lastPrice, 110)
  assert.equal(eth.unrealised, 10, 'short gains when price falls')
  assert.equal(eth.unrealisedPct, 10, 'short PnL% positive when price falls')
  const rawSummary = raw.openPositions.find(p => p.key === 'BTCUSDT')
  assert.equal(btc.unrealised, rawSummary.unrealised, 'floating PnL matches summarise')
  // high precision is still stored (4 dp) — only display rounds to 2
  const pctBook = { ...book, positions: { X: { key: 'X', side: 'long', entry: 3, qty: 1, lastPrice: 3 } } }
  const pv = markedTrainingView(pctBook, { X: 3.0333333 })
  assert.equal(pv.openPositions[0].unrealisedPct, 1.1111)
})

test('1.0.123 wiring: /autotrain/status uses markedTrainingView for equity + openPositions + progress; both cards read same run PnL; floating PnL % renders 2 decimals', () => {
  const idx = read('packages/d01-quant/index.js')
  assert.match(idx, /import \{ markedTrainingView \} from '\.\/quant\/training-view\.js'/)
  assert.match(idx, /const markedTraining = account !== null \? markedTrainingView\(trainingBook, trainingMarks\) : null/)
  assert.match(idx, /const trainingEquity = markedTraining \? Number\(markedTraining\.equity\) : Number\(trainingBook\.equity \?\? 0\)/)
  assert.match(idx, /const trainingOpenPositions = markedTraining \? markedTraining\.openPositions : \(state\.openPositions \?\? \[\]\)/)
  assert.match(idx, /openPositions: trainingOpenPositions,/)
  assert.match(idx, /progress: progressOf\(state, trainingEquity\)/)
  const c = read('packages/d01-quant/client.js')
  // no raw interpolation of floating PnL percent in either live or training positions table
  assert.doesNotMatch(c, /\$\{position\.unrealisedPct\}%/)
  assert.doesNotMatch(c, /\$\{pnlPct\}%/)
  assert.match(c, /Number\(position\.unrealisedPct\)\.toFixed\(2\)/)
  assert.match(c, /Number\(pnlPct\)\.toFixed\(2\)/)
  // display still keeps >2 decimals only behind title/tooltip? value text uses toFixed(2)
  const trainRow = c.split('\n').find(line => line.includes('fmtMoney(pnl ?? 0)') && line.includes('pnlPct'))
  assert.ok(trainRow && trainRow.includes('Number(pnlPct).toFixed(2)'))
})
