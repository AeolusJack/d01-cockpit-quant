import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

import {
  openAgentDb, closeAgentDb,
  upsertControl, getControl, clearControl,
  insertSnapshot, listSnapshots,
  insertTask, getTask, updateTask, listTasks, claimTask,
  insertReport, insertDecision,
  insertJob, updateJob, getJob, listJobs, cancelJob,
  claimIdempotency, addAudit, listAudit,
} from '../packages/d01-quant/quant/agent-db.js'

function fresh() {
  return openAgentDb(':memory:')
}

test('schema creates the ten agent tables', () => {
  const db = fresh()
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'agent_%' ORDER BY name").all()
  closeAgentDb(db)
  const names = rows.map(r => r.name)
  assert.deepEqual(names, [
    'agent_audit', 'agent_control', 'agent_decisions', 'agent_grants',
    'agent_idempotency', 'agent_jobs', 'agent_principals', 'agent_reports',
    'agent_snapshots', 'agent_tasks',
  ])
})

test('control lease upserts and reads back', () => {
  const db = fresh()
  const lease = {
    lease_id: 'L1', principal_id: 'p-1', scope_key: 'default', mode: 'observe',
    fence_epoch: 3, boot_id: 'b-1', issued_at: 1000, expires_at: 1090000,
    heartbeat_at: 1000, status: 'pending_user_approval', status_reason: null, revoked_at: null,
  }
  upsertControl(db, lease)
  const got = getControl(db)
  closeAgentDb(db)
  assert.equal(got.lease_id, 'L1')
  assert.equal(got.mode, 'observe')
  assert.equal(got.fence_epoch, 3)
  assert.equal(got.status, 'pending_user_approval')
})

test('control lease upsert updates in place', () => {
  const db = fresh()
  upsertControl(db, { lease_id: 'L1', mode: 'observe', fence_epoch: 1 })
  upsertControl(db, { lease_id: 'L2', mode: 'external_active', fence_epoch: 4 })
  const got = getControl(db)
  const count = db.prepare('SELECT COUNT(*) AS n FROM agent_control').get().n
  closeAgentDb(db)
  assert.equal(got.lease_id, 'L2')
  assert.equal(got.mode, 'external_active')
  assert.equal(got.fence_epoch, 4)
  assert.equal(count, 1)
})

test('clearControl removes the lease', () => {
  const db = fresh()
  upsertControl(db, { lease_id: 'L1', mode: 'observe' })
  clearControl(db)
  const got = getControl(db)
  closeAgentDb(db)
  assert.equal(got, null)
})

test('snapshot inserts and lists with JSON payload', () => {
  const db = fresh()
  insertSnapshot(db, { snapshot_id: 'S1', workspace_id: 'w', environment: 'paper', payload: { price: '1.23' } })
  const list = listSnapshots(db)
  closeAgentDb(db)
  assert.equal(list.length, 1)
  assert.equal(list[0].snapshot_id, 'S1')
  assert.deepEqual(list[0].payload, { price: '1.23' })
})

test('task lifecycle: insert, get, update status', () => {
  const db = fresh()
  insertTask(db, { task_id: 'T1', task_key: 'k', capability: 'research', payload: { x: 1 } })
  assert.equal(getTask(db, 'T1').status, 'pending')
  const updated = updateTask(db, 'T1', { status: 'done', result: { ok: true } })
  closeAgentDb(db)
  assert.equal(updated.status, 'done')
  assert.equal(updated.result.ok, true)
})

test('claimTask atomically claims a pending task', () => {
  const db = fresh()
  insertTask(db, { task_id: 'T2', task_key: 'k2', capability: 'research' })
  const claimed = claimTask(db, 'T2', 'agent-1')
  assert.equal(claimed.status, 'in_progress')
  assert.equal(claimed.claimed_by, 'agent-1')
  assert.ok(claimed.claimed_at > 0)
  // 二次认领失败（原子条件）
  assert.equal(claimTask(db, 'T2', 'agent-2'), null)
  closeAgentDb(db)
})

test('listTasks filters by status', () => {
  const db = fresh()
  insertTask(db, { task_id: 'T3', task_key: 'k3' })
  insertTask(db, { task_id: 'T4', task_key: 'k4', status: 'done' })
  assert.equal(listTasks(db).length, 2)
  assert.equal(listTasks(db, { status: 'done' }).length, 1)
  closeAgentDb(db)
})

test('job lifecycle: get, list, cancel', () => {
  const db = fresh()
  insertJob(db, { job_id: 'J1', kind: 'backtest', status: 'queued' })
  assert.equal(getJob(db, 'J1').status, 'queued')
  assert.equal(listJobs(db).length, 1)
  const cancelled = cancelJob(db, 'J1')
  assert.equal(cancelled.status, 'cancelled')
  // 已完成/已取消作业不可再取消
  assert.equal(cancelJob(db, 'J1'), null)
  closeAgentDb(db)
})

test('report and decision insert', () => {
  const db = fresh()
  insertReport(db, { report_id: 'R1', snapshot_id: 'S1', producer: 'brain', model_label: 'm' })
  insertDecision(db, { decision_id: 'D1', snapshot_id: 'S1', environment: 'paper', intent: 'paper' })
  const reports = db.prepare('SELECT COUNT(*) AS n FROM agent_reports').get().n
  const decisions = db.prepare('SELECT COUNT(*) AS n FROM agent_decisions').get().n
  closeAgentDb(db)
  assert.equal(reports, 1)
  assert.equal(decisions, 1)
})

test('job inserts and updates', () => {
  const db = fresh()
  insertJob(db, { job_id: 'J1', kind: 'backtest', payload: { candles: 100 } })
  updateJob(db, 'J1', { status: 'done', result: { trades: 3 } })
  const row = db.prepare('SELECT * FROM agent_jobs WHERE job_id = ?').get('J1')
  closeAgentDb(db)
  assert.equal(row.status, 'done')
  assert.deepEqual(JSON.parse(row.result_json), { trades: 3 })
})

test('idempotency claim: first true, second false, expired true again', () => {
  const db = fresh()
  assert.equal(claimIdempotency(db, 'k', 60000), true)
  assert.equal(claimIdempotency(db, 'k', 60000), false)
  db.prepare('UPDATE agent_idempotency SET expires_at = 0 WHERE key = ?').run('k')
  assert.equal(claimIdempotency(db, 'k', 60000), true)
  closeAgentDb(db)
})

test('audit appends and lists newest first', () => {
  const db = fresh()
  addAudit(db, { action: 'request_control', principal_id: 'p-1', detail: { mode: 'observe' } })
  addAudit(db, { action: 'revoke_control' })
  const list = listAudit(db)
  closeAgentDb(db)
  assert.equal(list.length, 2)
  assert.equal(list[0].action, 'revoke_control')
  assert.deepEqual(list[1].detail, { mode: 'observe' })
})

test('file-backed db writes a real runtime.db with WAL', async () => {
  const os = await import('node:os')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-db-'))
  try {
    const db = openAgentDb(dir)
    upsertControl(db, { lease_id: 'L-file', mode: 'paused' })
    closeAgentDb(db)
    assert.ok(fs.existsSync(path.join(dir, 'runtime.db')))
    const reopened = openAgentDb(dir)
    const got = getControl(reopened)
    closeAgentDb(reopened)
    assert.equal(got.lease_id, 'L-file')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
