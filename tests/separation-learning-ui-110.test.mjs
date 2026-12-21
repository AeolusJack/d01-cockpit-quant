import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.D01_STATE_DIR = mkdtempSync(join(tmpdir(), 'd01-110-'))
const autotrain = await import('../packages/d01-quant/quant/autotrain.js')
const store = await import('../packages/d01-quant/quant/memory/store.js')
const metrics = await import('../packages/d01-quant/quant/memory/metrics.js')
const exps = await import('../packages/d01-quant/quant/memory/experiences.js')

const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

test('1.0.110 starting/restarting autotrain preserves the shadow journal and history (no data wipe)', () => {
  const dir = process.env.D01_STATE_DIR
  const journal = [{ at: new Date().toISOString(), key: 'AAVEUSDT', pnl: 1.2, source: 'paper' }, { at: new Date().toISOString(), key: 'AEONUSDT', pnl: -0.8, source: 'paper' }]
  writeFileSync(join(dir, 'autotrain.json'), JSON.stringify({ enabled: false, status: 'stopped', journal, journalOffset: 0, history: [{ at: new Date().toISOString(), action: 'start', reason: 'old' }] }, null, 2))
  const next = autotrain.startAutotrain({ targetDays: 30, targetProfitPct: 8, minTrades: 30, maxDrawdownPct: 12 }, 500)
  assert.equal(next.journal.length, 2, 'old journal kept for learning')
  assert.equal(next.history.length >= 1, true, 'history kept')
  assert.equal(next.journalOffset, 2, 'new run starts after old journal')
  const st = autotrain.autotrainStatus()
  assert.equal(st.startEquity, 500)
  // resuming an already-running training must keep the cursor and journal
  const again = autotrain.startAutotrain({}, 500)
  assert.equal(again.journal.length, 2)
  assert.equal(again.journalOffset, 2)
})

test('1.0.110 experience detail/validate/transition reject a missing id instead of throwing a SQLite bind error', async () => {
  const db = store.memoryDb()
  assert.equal(exps.experienceDetail(undefined, { db }), null)
  const v = await exps.validateExperience(undefined, { db })
  assert.equal(v.ok, false)
  assert.match(String(v.error), /缺少经验 id/)
  const t = exps.transitionExperience(undefined, 'candidate', { db })
  assert.equal(t.ok, false)
  assert.match(String(t.error), /缺少经验 id/)
})

test('1.0.110 cognitive blind spots: only ACTIVE low-sample contexts, with key/minSamples; coverage uses contexts that have decisions', () => {
  const db = store.memoryDb()
  const now = Date.now()
  const base = { runId: 'r110', traceId: 'r110', environment: 'paper', observedAt: now, source: 'test', status: 'complete', availability: 'complete' }
  store.insertEvent(db, { ...base, eventId: 'tick110', type: 'market.snapshot', occurredAt: now - 5000, payload: { instruments: [{ key: 'AUSDT', regime: 'trendUp' }, { key: 'BUSDT', regime: 'range' }, { key: 'CUSDT', regime: 'shock' }] } })
  for (let i = 0; i < 2; i += 1) store.insertEvent(db, { ...base, eventId: `dA${i}`, type: 'decision', occurredAt: now - 4000 + i, instrument: 'AUSDT', regime: 'trendUp', strategyId: 'trend', payload: { direction: 'long', key: 'AUSDT', regime: 'trendUp' } })
  for (let i = 0; i < 6; i += 1) store.insertEvent(db, { ...base, eventId: `dB${i}`, type: 'decision', occurredAt: now - 3000 + i, instrument: 'BUSDT', regime: 'range', strategyId: 'trend', payload: { direction: 'short', key: 'BUSDT', regime: 'range' } })
  const m = metrics.computeMetrics(db, { from: now - 86400000, to: now + 1000, minSamples: 5, dueDays: 7, environment: 'all' })
  assert.equal(m.cognitive.definedContexts, 3)
  assert.equal(m.cognitive.activeContexts, 2)
  assert.equal(m.cognitive.coveredContexts, 1)
  assert.equal(m.cognitive.unseenContexts, 1, 'CUSDT has no decisions and is NOT listed as 0/5')
  assert.equal(m.cognitive.coveragePct, 50, 'covered / active contexts, not / all tick contexts')
  assert.equal(m.cognitive.unknownTotal, 1)
  const item = m.cognitive.unknown[0]
  assert.equal(item.key, 'AUSDT')
  assert.equal(item.instrument, 'AUSDT')
  assert.equal(item.cases, 2)
  assert.equal(item.minSamples, 5)
  assert.equal(m.cognitive.unknown.some(x => x.cases === 0), false)
})

test('1.0.110 UI/API wiring: training tab is paper-only, custom capital honored, experience detail unwrapped', () => {
  const idx = read('packages/d01-quant/index.js')
  const client = read('packages/d01-quant/client.js')
  assert.match(idx, /async function startTrainingTrack\(/)
  assert.match(idx, /trainingSessionRunning/)
  assert.match(idx, /capMode === 'custom'/)
  assert.match(idx, /resetPaperState\(capital, account\)/)
  assert.match(idx, /stopSession\('autotrain-stop', eq, account\)/)
  // auto-training routes must not call default/live session start/stop
  const startBlock = idx.slice(idx.indexOf('async function startTrainingTrack('), idx.indexOf("endpoint('autotrain/start'"))
  assert.equal(/getSession\(\)/.test(startBlock), false, 'no default (live) session access')
  assert.equal(/startSession\([^)]*\)/.test(startBlock.replace(/startSession\(goals, account\)/g, '').replace(/startSession\(\{ \.\.\.goals, equity: currentEquity \}, account\)/g, '')), false, 'all startSession calls pass training account')
  // client: training running state comes from training session, not state.session (live)
  assert.match(client, /const sessionRunning = train\?\.trainingSessionRunning === true/)
  assert.match(client, /const experience = data\?\.experience \?\? data/)
  assert.match(client, /item\.key \?\? item\.instrument/)
  assert.match(client, /activeContexts/)
})
