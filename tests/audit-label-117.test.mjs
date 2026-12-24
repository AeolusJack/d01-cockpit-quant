/** 1.0.117: 训练与审计 "模型无效" 文案/口径 + stale audit dedupe fix. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readTraceLog } from '../packages/d01-quant/quant/evolution-view.js'

const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

function row(key, { valid = false, highConf = false, stale = 'low_confidence', action = 'waiting', reasonCode = 'session_not_running', version = 'ys-macro-one-r206-20261224-122555', ts = Date.now() } = {}) {
  return {
    schema: 'yuanshi.decision-trace.v1', id: `trc_${key}_${valid}_${stale}`, ts, at: new Date(ts).toISOString(), key, label: key,
    market: 'crypto', kind: 'perp', title: `${key} · ${action} (${reasonCode})`, action, reasonCode, reason: '会话未运行（stopped），不新开仓；当前只展示最近判定',
    live: false, profile: null,
    model: { present: true, valid, covered: true, version, family: 'fullmarket_v3', direction: valid ? 'long' : 'flat', confidence: valid ? 0.5 : 0.0439, threshold: 0.3, highConf, staleReason: valid ? null : stale },
    arbitration: { mode: 'model_primary', driver: 'trend', fallback: 'flat', conflict: 'none', summary: '模型为主（可回退经典）；空仓观望；模型无效 → 空仓(stalePolicy)' },
    outputs: { action, direction: 'flat', reasonCode, reason: '会话未运行' },
  }
}

test('1.0.117 readTraceLog exposes staleReason + lowConfidence/noValidForecast counts for honest labels', () => {
  const dir = mkdtempSync(join(tmpdir(), 'd01-117-'))
  const file = join(dir, 'decision-traces.jsonl')
  const now = Date.now()
  writeFileSync(file, [
    row('AAAUSDT', { stale: 'low_confidence', ts: now - 2000 }),
    row('BBBUSDT', { stale: 'low_confidence', ts: now - 1000 }),
    row('CCCUSDT', { highConf: true, stale: 'no_valid_forecast', ts: now - 500 }),
    row('DDDUSDT', { valid: true, highConf: true, stale: null, action: 'open', reasonCode: 'signal', ts: now }),
  ].map(r => JSON.stringify(r)).join('\n') + '\n')
  const log = readTraceLog(file, { recentLimit: 20 })
  assert.equal(log.stats.sampleSize, 4)
  assert.equal(log.stats.modelPresent, 4)
  assert.equal(log.stats.modelValid, 1)
  assert.equal(log.stats.highConf, 2)
  assert.equal(log.stats.lowConfidence, 2)
  assert.equal(log.stats.noValidForecast, 1)
  assert.deepEqual(log.stats.modelStaleReasons, { low_confidence: 2, no_valid_forecast: 1 })
  const recent = log.recent.map(r => r.modelStaleReason)
  assert.deepEqual(recent, [null, 'no_valid_forecast', 'low_confidence', 'low_confidence'])
})

test('1.0.117 UI no longer calls every invalid model "模型无效"; uses specific low-confidence / no-tradable-forecast labels + model summary', () => {
  const client = read('packages/d01-quant/client.js')
  assert.doesNotMatch(client, /r\?\.modelValid === false \? h\('span', \{ style: \{ color: WARN \} \}, en \? 'model invalid' : '模型无效'\) : null/, 'old blanket 模型无效 label is gone')
  assert.match(client, /模型低置信（未达门槛）/)
  assert.match(client, /模型无有效预测（等待\/迟到\/过期\/版本）/)
  assert.match(client, /'data-rawlog-model-summary': 'true'/)
  assert.match(client, /'data-rawlog-model-note': 'true'/)
  assert.match(client, /valid \$\{raw\.stats\?\.modelValid \?\? '—'\}/)
  const evo = read('packages/d01-quant/quant/evolution-view.js')
  assert.match(evo, /modelStaleReason: str\(model\.staleReason\) \|\| null/)
  assert.match(evo, /lowConfidence: modelStaleReasons\.low_confidence \?\? 0/)
  assert.match(evo, /modelNote: '模型提示口径：modelValid=false/)
})

test('1.0.117 trace dedupe records state transitions (valid/highConf/staleReason/fallback + reasonCode)', () => {
  const trace = read('packages/d01-quant/quant/yuanxi/trace.js')
  assert.match(trace, /const modelStateKey = \[model\.valid === true \? 'valid' : 'invalid', model\.highConf === true \? 'hc' : 'lo', String\(model\.staleReason \?\? ''\), String\(arbitration\?\.fallback \?\? ''\)\]\.join\(','\)/)
  assert.match(trace, /const dedupeKey = \[slotMs, profile \?\? '-', key, model\.version \?\? '-', controlModeKey, action, outcome\.reasonCode \?\? '', modelStateKey\]\.join\('\|'\)/)
  // old id formula must be gone
  assert.doesNotMatch(trace, /const dedupeKey = \[slotMs, profile \?\? '-', key, model\.version \?\? '-', controlModeKey, action\]\.join\('\|'\)/)
})
