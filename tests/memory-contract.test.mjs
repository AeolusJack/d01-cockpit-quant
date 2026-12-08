/**
 * Evolution data contract: the read models depend on fields written by the
 * engine. A missing field must be reported as a gap, never silently rendered
 * as an empty panel.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-contract-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const store = await import('../packages/d01-quant/quant/memory/store.js')
const { CONTRACT_VERSION, CONTRACT, contractAudit } = await import('../packages/d01-quant/quant/memory/contract.js')

test('contract has versioned, documented fields', () => {
  assert.equal(CONTRACT_VERSION, 2)
  assert.ok(Object.keys(CONTRACT).length >= 7)
  for (const spec of Object.values(CONTRACT)) {
    assert.ok(spec.fields.length > 0)
    for (const [path, label] of spec.fields) {
      assert.match(path, /^[a-zA-Z0-9_.]+$/)
      assert.ok(label && label.length > 0)
    }
  }
})

test('contractAudit counts present and missing fields per event family', () => {
  const db = store.memoryDb()
  const now = Date.now()
  store.insertEvent(db, {
    eventId: 'contract-complete', type: 'market.snapshot', runId: 'r1', traceId: 'r1',
    occurredAt: now, payload: {
      session: { runId: 'r1' },
      stats: { equity: 100, pnl: 1, openPositions: [{ key: 'BTCUSDT' }], costs: { totalFees: 1 } },
      risk: { group: 'normal', summary: 'ok' },
      configHash: 'abc', strategies: { weights: { trend: 1 } },
      timing: { avgMs: 12 }, dataNotes: [], failures: [], regimeCounts: { trend: 1 }, market: { crypto: { count: 1 } },
    },
  })
  store.insertEvent(db, {
    eventId: 'contract-sparse', type: 'decision', runId: 'r1', traceId: 'r1',
    occurredAt: now + 1, payload: { action: 'watch' },
  })
  const report = contractAudit(db, { limit: 50 })
  assert.equal(report.version, 2)
  const snapshot = report.types.find(item => item.type === 'market.snapshot')
  const decision = report.types.find(item => item.type === 'decision')
  assert.equal(snapshot.total, 1)
  assert.equal(snapshot.fields.find(field => field.path === 'configHash').missing, 0)
  assert.equal(decision.total, 1)
  assert.ok(decision.fields.find(field => field.path === 'evidence').missing >= 1)
  assert.ok(decision.coveragePct < 100)
  assert.ok(report.overallPct > 0 && report.overallPct < 100)
})

test('a degraded current bar stays partial in memory and plan identity includes the decision revision', async () => {
  const { instrumentEvidence } = await import('../packages/d01-quant/quant/memory/capture.js')
  const { identifyPlan } = await import('../packages/d01-quant/quant/trade-plan.js')
  const item = { key:'T', evidence:{ quality:'degraded', source:'binance-spot', barStart:Date.now() }, lastBar:{ts:Date.now(),close:1} }
  assert.equal(instrumentEvidence({},item).availability,'partial')
  assert.equal(instrumentEvidence({},item).source,'binance-spot')
  const p = identifyPlan({...item, purpose:'normal', geometry:{ entry:1 }, configHash:'v1'})
  const q = identifyPlan({...item, purpose:'reverse', geometry:{ entry:1 }, configHash:'v1'})
  assert.equal(p.decisionId,q.decisionId)
  assert.notEqual(p.planId,q.planId)
})
