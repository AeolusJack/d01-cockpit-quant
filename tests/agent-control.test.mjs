import test from 'node:test'
import assert from 'node:assert/strict'

import { openAgentDb, closeAgentDb } from '../packages/d01-quant/quant/agent-db.js'
import { createControlPlane } from '../packages/d01-quant/quant/agent-control.js'

const now = () => 1_000_000

function plane() {
  const db = openAgentDb(':memory:')
  const cp = createControlPlane({ db, now })
  return { db, cp }
}

function snapshot(over = {}) {
  return {
    snapshot_id: 'S1', as_of: 1000, observed_at: 1000, data_source: 'okx',
    environment: 'paper', instrument_id: 'BTCUSDT', sequence: 1, quality: 'fresh',
    ...over,
  }
}

test('starts native with no lease', () => {
  const { cp } = plane()
  assert.deepEqual(cp.status(), { mode: 'native', fenceEpoch: 0, lease: null, isExternalActive: false })
})

test('request → approve → active → renew → release → paused', () => {
  const { cp } = plane()
  const req = cp.requestControl({ principalId: 'p-1', mode: 'observe' })
  assert.equal(req.ok, true)
  assert.equal(req.control.mode, 'native')
  assert.equal(req.lease.status, 'pending_user_approval')
  assert.equal(cp.status().isExternalActive, false)

  const approved = cp.approve()
  assert.equal(approved.ok, true)
  assert.equal(cp.status().mode, 'observe')
  assert.equal(cp.status().isExternalActive, true)

  assert.equal(cp.renew().ok, true)

  const released = cp.release({ reason: 'done' })
  assert.equal(released.ok, true)
  assert.equal(cp.status().mode, 'paused')
  assert.equal(cp.status().isExternalActive, false)
})

test('reject stays native and advances epoch', () => {
  const { cp } = plane()
  cp.requestControl({ principalId: 'p-1' })
  const res = cp.reject()
  assert.equal(res.ok, true)
  assert.deepEqual(cp.status(), { mode: 'native', fenceEpoch: 2, lease: null, isExternalActive: false })
})

test('expired active lease decays to paused on evaluateNow', () => {
  const db = openAgentDb(':memory:')
  let t = 1_000_000
  const cp = createControlPlane({ db, now: () => t })
  cp.requestControl({ principalId: 'p-1', mode: 'shadow' })
  cp.approve()
  assert.equal(cp.status().isExternalActive, true)
  t = 2_000_000 // advance past expires_at (1_000_000 + LEASE_TTL_MS 90_000)
  const ev = cp.evaluateNow()
  assert.equal(ev.changed, true)
  assert.equal(cp.status().mode, 'paused')
  assert.equal(cp.status().isExternalActive, false)
})

test('reset returns to native', () => {
  const { cp } = plane()
  cp.requestControl({ principalId: 'p-1' })
  cp.approve()
  cp.release()
  const res = cp.reset()
  assert.equal(res.ok, true)
  assert.deepEqual(cp.status(), { mode: 'native', fenceEpoch: 3, lease: null, isExternalActive: false })
})

test('recordSnapshot validates and persists', () => {
  const { cp } = plane()
  assert.equal(cp.recordSnapshot(snapshot()).ok, true)
  assert.equal(cp.latestSnapshot().snapshot_id, 'S1')
  assert.equal(cp.snapshotHistory().length, 1)
})

test('recordSnapshot rejects missing fields', () => {
  const { cp } = plane()
  const res = cp.recordSnapshot({ snapshot_id: 'S1' })
  assert.equal(res.ok, false)
  assert.ok(res.errors.some(e => e.includes('缺少字段')))
})

test('submitBrainReport validates and persists', () => {
  const { cp } = plane()
  const report = { report_id: 'R1', snapshot_id: 'S1', producer: 'brain', created_at: 1000, valid_until: 2000 }
  assert.equal(cp.submitBrainReport(report).ok, true)
})

test('submitDecision accepts paper and rejects live', () => {
  const { cp } = plane()
  const paper = {
    proposal_id: 'D1', snapshot_id: 'S1', strategy_version: 'v1', environment: 'paper',
    intent: 'paper', created_at: 1_000_000, valid_until: 2_000_000,
  }
  assert.equal(cp.submitDecision(paper).ok, true)

  const live = { ...paper, proposal_id: 'D2', environment: 'live' }
  const res = cp.submitDecision(live)
  assert.equal(res.ok, false)
  assert.ok(res.errors.some(e => e.includes('live')))
})

test('submitDecision rejects expired via riskGate', () => {
  const { cp } = plane()
  const stale = {
    proposal_id: 'D3', snapshot_id: 'S1', strategy_version: 'v1', environment: 'paper',
    intent: 'paper', created_at: 900_000, valid_until: 950_000, // < now() 1_000_000
  }
  const res = cp.submitDecision(stale)
  assert.equal(res.ok, false)
  assert.equal(res.reason, '决策已过期')
})

test('getDecision / listDecisions 按 proposal_id 回读并持久化', () => {
  const { cp } = plane()
  const paper = {
    proposal_id: 'D-read', snapshot_id: 'S1', strategy_version: 'v1', environment: 'paper',
    intent: 'paper', created_at: 1_000_000, valid_until: 2_000_000,
  }
  assert.equal(cp.submitDecision(paper).ok, true)

  const found = cp.getDecision('D-read')
  assert.equal(found.ok, true)
  assert.equal(found.decision.proposal_id, 'D-read')
  assert.equal(found.decision.environment, 'paper')

  const list = cp.listDecisions()
  assert.equal(list.ok, true)
  assert.ok(list.decisions.some(d => d.proposal_id === 'D-read'))

  assert.equal(cp.getDecision('D-nope').ok, false)
})

test('audit log records every mutation newest-first', () => {
  const { cp } = plane()
  cp.requestControl({ principalId: 'p-1' })
  cp.approve()
  cp.release()
  const log = cp.auditLog()
  assert.equal(log.length, 3)
  assert.equal(log[0].action, 'release_control')
  assert.equal(log[1].action, 'approve_control')
  assert.equal(log[2].action, 'request_control')
  assert.equal(log[2].principal_id, 'p-1')
})

test('persists control across reopen (same file db)', async () => {
  const os = await import('node:os')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-control-'))
  try {
    const db1 = openAgentDb(dir)
    const cp1 = createControlPlane({ db: db1, now })
    cp1.requestControl({ principalId: 'p-9', mode: 'brain_external' })
    cp1.approve()
    closeAgentDb(db1)

    const db2 = openAgentDb(dir)
    const cp2 = createControlPlane({ db: db2, now })
    assert.equal(cp2.status().mode, 'brain_external')
    assert.equal(cp2.status().lease.principal_id, 'p-9')
    closeAgentDb(db2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('task submit → claim → get → list', () => {
  const { cp } = plane()
  const submitted = cp.submitTask({ task_id: 'T1', task_key: 'T1', capability: 'research' })
  assert.equal(submitted.ok, true)
  assert.equal(submitted.task.status, 'pending')

  const claimed = cp.claimTask('T1', 'agent-1')
  assert.equal(claimed.ok, true)
  assert.equal(claimed.task.status, 'in_progress')
  assert.equal(claimed.task.claimed_by, 'agent-1')

  const got = cp.getTask('T1')
  assert.equal(got.task.status, 'in_progress')
  assert.equal(cp.listTasks().tasks.length, 1)
  assert.equal(cp.listTasks({ status: 'done' }).tasks.length, 0)

  // 重复认领失败
  assert.equal(cp.claimTask('T1', 'agent-2').ok, false)
})

test('job submit → get → list → cancel', () => {
  const { cp } = plane()
  const submitted = cp.submitJob({ job_id: 'J1', kind: 'backtest' })
  assert.equal(submitted.ok, true)
  assert.equal(cp.getJob('J1').job.status, 'queued')
  assert.equal(cp.listJobs().jobs.length, 1)

  const cancelled = cp.cancelJob('J1')
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.job.status, 'cancelled')
  assert.equal(cp.cancelJob('J1').ok, false)
})
