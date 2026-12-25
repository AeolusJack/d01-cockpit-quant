import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const engine = readFileSync(new URL('../packages/d01-quant/quant/engine.js', import.meta.url), 'utf8')
const auto = readFileSync(new URL('../packages/d01-quant/quant/autotrain.js', import.meta.url), 'utf8')
const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')

test('auto-train 训练持仓 is linked to the paper shadow: every shadow tick records shadow equity/positions; not just on closes', () => {
  assert.match(engine, /return \{ ran: true, key: 'paper', opened, closed: events\.length, events, positions: Object\.values\(current\.positions \?\? \{\}\)/)
  const i = engine.indexOf('if (shadow?.ran) {')
  assert.ok(i > 0, 'shadow ran block present')
  const block = engine.slice(i, i + 1600)
  assert.match(block, /equity: shadow\.equity, closed: shadow\.events \?\? \[\], trades: shadow\.trades \?\? \[\],/)
  assert.match(block, /openPositions: shadow\.positions \?\? \[\], source: 'paper'/)
  assert.doesNotMatch(block, /if \(Array\.isArray\(shadow\.events\) && shadow\.events\.length\)/)
})

test('training positions map shadow lastPrice/target1 into price/unrealised/takeProfit so UI shows real marks even without live overlay', () => {
  assert.match(auto, /price: num\(position\.price \?\? position\.lastPrice \?\? position\.entry\)/)
  assert.match(auto, /unrealised: num\(\(num\(position\.lastPrice \?\? position\.price, num\(position\.entry\)\) - num\(position\.entry\)\) \* num\(position\.qty\)/)
  assert.match(auto, /takeProfit: num\(position\.takeProfit \?\? position\.target1 \?\? position\.targets\?\.\[0\]\)/)
  assert.match(auto, /source: position\.source \?\? 'paper'/)
})

test('/autotrain/status in dual uses paper-shadow equity + exposes trainingSource; TrainingView renders train.openPositions as shadow positions', () => {
  // 1.0.123: training equity is now the marked paper book (same as the paper-shadow session card)
  assert.match(index, /const markedTraining = account !== null \? markedTrainingView\(trainingBook, trainingMarks\) : null/)
  assert.match(index, /const trainingEquity = markedTraining \? Number\(markedTraining\.equity\) : Number\(trainingBook\.equity \?\? 0\)/)
  assert.match(index, /const trainingSource = dual \? 'paper-shadow' : \(cfg\.trading\?\.mode === 'paper' \? 'paper' : 'live'\)/)
  assert.match(index, /\.\.\.state, trainingSource, trainingEquity, trainingSession,\s*\n(?:.*\n){0,5}\s*trainingSessionRunning: trainingSession\?\.status === 'running',/)
  assert.match(index, /trainingAccount: dual \? 'paper' : \(cfg\.trading\?\.mode === 'paper' \? 'primary' : null\),/)
  assert.match(client, /const shadowTraining = train\?\.trainingSource === 'paper-shadow'/)
  assert.match(client, /const positions = train\?\.openPositions \?\? \[\]/)
  assert.match(client, /训练盘持仓 = paper shadow（paper-parallel 账本）/)
  assert.match(client, /h\(DualSessionsCard, \{ state: viewState, t, scope: 'training' \}\)/, 'paper shadow session card lives in 自动训练')
  assert.match(client, /const live = \{\}/)
  assert.match(client, /h\(Section, \{ title: '训练持仓'/)
})
