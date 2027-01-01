import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(root, rel), 'utf8')

test('1.0.113 shadow tick independence: background loop ticks while paper shadow runs even if live is stopped', () => {
  const idx = read('packages/d01-quant/index.js')
  assert.match(idx, /const liveRunning = getSession\(\)\.status === 'running'/)
  assert.match(idx, /const shadowRunning = dualEnabled\(loadConfig\(\)\) && getSession\('paper'\)\.status === 'running'/)
  assert.match(idx, /if \(!liveRunning && !shadowRunning\) \{/)
  // the shadow check must be before the early return, not after it
  const loopStart = idx.indexOf('// 1.0.113: shadow tick independence')
  const ret = idx.indexOf('if (!liveRunning && !shadowRunning) {', loopStart)
  const tickCall = idx.indexOf('await quantSnapshot({ tick: true })', loopStart)
  assert.ok(loopStart > 0 && ret > loopStart && tickCall > ret, 'shadowRunning gate precedes the tick call')
})

test('1.0.113 shadow tick time is exposed and training start kicks a tick', () => {
  const idx = read('packages/d01-quant/index.js')
  const engine = read('packages/d01-quant/quant/engine.js')
  assert.match(engine, /shadowTick: \{ lastAt: lastPaperShadowAt \|\| null, diag: lastShadowDiag \}/)
  assert.match(idx, /lastShadowTickAt: lastSnap\?\.shadowTick\?\.lastAt \?\? null/)
  assert.match(idx, /lastSnapshotAt: lastSnap\?\.ts \?\? null/)
  // starting/restarting training must not wait 60s for the loop
  assert.match(idx, /setTimeout\(\(\) => \{ if \(isLockHeld\(\)\) void quantSnapshot\(\{ tick: true \}\)\.catch\(\(\) => \{\}\) \}, 700\)/)
})

test('1.0.113 training candidates UI exists and live desk no longer duplicates 阶段与信号', () => {
  const client = read('packages/d01-quant/client.js')
  assert.match(client, /function TrainingCandidates\(\{ state, train \}\)/)
  assert.match(client, /'data-training-candidates': 'true'/)
  assert.match(client, /'data-training-candidate-row': 'true'/)
  assert.match(client, /'data-training-no-candidates': 'true'/)
  assert.match(client, /'data-training-candidate-tick': 'true'/)
  assert.match(client, /候选≠成交/)
  assert.match(client, /h\(TrainingCandidates, \{ state: viewState, train \}\)/)
  // polling of the read-only snapshot while the training tab is open
  assert.match(client, /readJson\(`\$\{API\}\/snapshot\?tick=0`\)/)
  // exactly one SignalTable for live (review present or not)
  assert.match(client, /!state\.venue\?\.live && state\.review \? h\(SignalTable, \{ state, t \}\) : null,/)
  assert.doesNotMatch(client, /\n\s*state\.review \? h\(SignalTable, \{ state, t \}\) : null,/)
})
