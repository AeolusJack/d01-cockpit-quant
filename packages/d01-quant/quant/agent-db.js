/**
 * Agent persistence (spec 14.11) — SQLite WAL store for the D-01 control
 * plane: principals, grants, the control lease, snapshots, tasks, reports,
 * decisions, jobs, idempotency and audit.
 *
 * Uses `node:sqlite` (no native dependency, available since Node 22.5; the
 * runtime pins Node >= 22). The store is a single writer and only ever opened
 * by the D-01 Host, matching the runtime single-writer guarantee.
 */
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_principals (
  principal_id TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  type        TEXT NOT NULL DEFAULT 'external',
  created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_grants (
  principal_id TEXT NOT NULL,
  scope_key    TEXT NOT NULL,
  granted_at   INTEGER NOT NULL,
  PRIMARY KEY (principal_id, scope_key)
);
CREATE TABLE IF NOT EXISTS agent_control (
  scope_key     TEXT PRIMARY KEY,
  lease_id      TEXT,
  principal_id  TEXT,
  mode          TEXT NOT NULL DEFAULT 'native',
  fence_epoch   INTEGER NOT NULL DEFAULT 0,
  boot_id       TEXT,
  issued_at     INTEGER,
  expires_at    INTEGER,
  heartbeat_at  INTEGER,
  status        TEXT NOT NULL DEFAULT 'native',
  status_reason TEXT,
  revoked_at    INTEGER,
  updated_at    INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_snapshots (
  snapshot_id    TEXT PRIMARY KEY,
  workspace_id   TEXT,
  environment    TEXT,
  instrument_id  TEXT,
  as_of          INTEGER,
  data_source    TEXT,
  quality        TEXT,
  payload_json   TEXT NOT NULL,
  created_at     INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_tasks (
  task_id      TEXT PRIMARY KEY,
  task_key     TEXT NOT NULL,
  workspace_id TEXT,
  environment  TEXT,
  capability   TEXT,
  status       TEXT NOT NULL DEFAULT 'pending',
  claimed_by   TEXT,
  claimed_at   INTEGER,
  payload_json TEXT,
  result_json  TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_reports (
  report_id   TEXT PRIMARY KEY,
  snapshot_id TEXT,
  producer    TEXT,
  model_label TEXT,
  created_at  INTEGER NOT NULL,
  valid_until INTEGER,
  payload_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_decisions (
  decision_id     TEXT PRIMARY KEY,
  snapshot_id     TEXT,
  brain_report_id TEXT,
  environment     TEXT,
  intent          TEXT,
  risk_state      TEXT,
  payload_json    TEXT NOT NULL,
  created_at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_jobs (
  job_id       TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'queued',
  payload_json TEXT,
  result_json  TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_idempotency (
  key        TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_audit (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  principal_id TEXT,
  action       TEXT NOT NULL,
  scope_key    TEXT,
  detail_json  TEXT,
  created_at   INTEGER NOT NULL
);
`

export function openAgentDb(location) {
  const file = location === ':memory:' ? ':memory:' : join(location, 'runtime.db')
  if (file !== ':memory:') mkdirSync(location, { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 3000')
  db.exec('PRAGMA synchronous = FULL')
  db.exec(SCHEMA)
  return db
}

export function closeAgentDb(db) {
  try { db.close() } catch { /* already closed */ }
}

function now() {
  return Date.now()
}

// ---------------------------------------------------------------- control lease
export function upsertControl(db, lease, scopeKey = lease.scope_key ?? 'default') {
  db.prepare(`
    INSERT INTO agent_control
      (scope_key, lease_id, principal_id, mode, fence_epoch, boot_id,
       issued_at, expires_at, heartbeat_at, status, status_reason, revoked_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(scope_key) DO UPDATE SET
      lease_id = excluded.lease_id,
      principal_id = excluded.principal_id,
      mode = excluded.mode,
      fence_epoch = excluded.fence_epoch,
      boot_id = excluded.boot_id,
      issued_at = excluded.issued_at,
      expires_at = excluded.expires_at,
      heartbeat_at = excluded.heartbeat_at,
      status = excluded.status,
      status_reason = excluded.status_reason,
      revoked_at = excluded.revoked_at,
      updated_at = excluded.updated_at
  `).run(
    scopeKey, lease.lease_id ?? null, lease.principal_id ?? null,
    lease.mode ?? 'native', lease.fence_epoch ?? 0, lease.boot_id ?? null,
    lease.issued_at ?? null, lease.expires_at ?? null, lease.heartbeat_at ?? null,
    lease.status ?? 'native', lease.status_reason ?? null, lease.revoked_at ?? null, now(),
  )
}

export function getControl(db, scopeKey = 'default') {
  const row = db.prepare('SELECT * FROM agent_control WHERE scope_key = ?').get(scopeKey)
  if (!row) return null
  return {
    lease_id: row.lease_id,
    principal_id: row.principal_id,
    scope_key: row.scope_key,
    mode: row.mode,
    fence_epoch: row.fence_epoch,
    boot_id: row.boot_id,
    issued_at: row.issued_at,
    expires_at: row.expires_at,
    heartbeat_at: row.heartbeat_at,
    status: row.status,
    status_reason: row.status_reason,
    revoked_at: row.revoked_at,
  }
}

export function clearControl(db, scopeKey = 'default') {
  db.prepare('DELETE FROM agent_control WHERE scope_key = ?').run(scopeKey)
}

// ---------------------------------------------------------------- snapshots
export function insertSnapshot(db, snap) {
  db.prepare(`
    INSERT OR REPLACE INTO agent_snapshots
      (snapshot_id, workspace_id, environment, instrument_id, as_of, data_source, quality, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    snap.snapshot_id ?? null, snap.workspace_id ?? null, snap.environment ?? null,
    snap.instrument_id ?? null, snap.as_of ?? null, snap.data_source ?? null,
    snap.quality ?? null, JSON.stringify(snap.payload ?? snap), now(),
  )
}

export function listSnapshots(db, { limit = 50 } = {}) {
  const rows = db.prepare('SELECT * FROM agent_snapshots ORDER BY created_at DESC LIMIT ?').all(limit)
  return rows.map(r => ({ ...r, payload: r.payload_json ? JSON.parse(r.payload_json) : null }))
}

// ---------------------------------------------------------------- tasks
export function insertTask(db, task) {
  db.prepare(`
    INSERT INTO agent_tasks (task_id, task_key, workspace_id, environment, capability, status, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    task.task_id ?? null, task.task_key ?? task.task_id ?? '', task.workspace_id ?? null,
    task.environment ?? null, task.capability ?? null, task.status ?? 'pending',
    task.payload ? JSON.stringify(task.payload) : null, now(), now(),
  )
}

export function updateTask(db, taskId, patch) {
  const task = getTask(db, taskId)
  if (!task) return null
  const status = patch.status ?? task.status
  const resultJson = patch.result != null ? JSON.stringify(patch.result) : task.result_json ?? null
  db.prepare(`
    UPDATE agent_tasks SET status = ?, result_json = ?, updated_at = ? WHERE task_id = ?
  `).run(status, resultJson, now(), taskId)
  return getTask(db, taskId)
}

export function getTask(db, taskId) {
  const row = db.prepare('SELECT * FROM agent_tasks WHERE task_id = ?').get(taskId)
  if (!row) return null
  return { ...row, payload: row.payload_json ? JSON.parse(row.payload_json) : null, result: row.result_json ? JSON.parse(row.result_json) : null }
}

export function listTasks(db, { status = null, limit = 50 } = {}) {
  const rows = status
    ? db.prepare('SELECT * FROM agent_tasks WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(status, limit)
    : db.prepare('SELECT * FROM agent_tasks ORDER BY created_at DESC LIMIT ?').all(limit)
  return rows.map(r => ({ ...r, payload: r.payload_json ? JSON.parse(r.payload_json) : null, result: r.result_json ? JSON.parse(r.result_json) : null }))
}

/** Atomically claim a pending task for a principal. Returns the claimed task, or null. */
export function claimTask(db, taskId, principalId) {
  const t = now()
  const res = db.prepare(`
    UPDATE agent_tasks SET status = 'in_progress', claimed_by = ?, claimed_at = ?, updated_at = ?
    WHERE task_id = ? AND status = 'pending'
  `).run(principalId, t, t, taskId)
  return res.changes === 1 ? getTask(db, taskId) : null
}

// ---------------------------------------------------------------- reports / decisions
export function insertReport(db, report) {
  db.prepare(`
    INSERT INTO agent_reports (report_id, snapshot_id, producer, model_label, created_at, valid_until, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    report.report_id ?? null, report.snapshot_id ?? null, report.producer ?? null,
    report.model_label ?? null, report.created_at ?? now(), report.valid_until ?? null,
    JSON.stringify(report),
  )
}

export function insertDecision(db, decision) {
  db.prepare(`
    INSERT INTO agent_decisions (decision_id, snapshot_id, brain_report_id, environment, intent, risk_state, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    decision.proposal_id ?? decision.decision_id ?? null, decision.snapshot_id ?? null, decision.brain_report_id ?? null,
    decision.environment ?? null, decision.intent ?? null, decision.risk_state ?? null,
    JSON.stringify(decision), now(),
  )
}

export function getDecision(db, decisionId) {
  const row = db.prepare(`SELECT * FROM agent_decisions WHERE decision_id = ?`).get(decisionId)
  if (!row) return null
  const payload = row.payload_json ? JSON.parse(row.payload_json) : null
  return { ...(payload ?? {}), decision_id: row.decision_id, created_at: row.created_at }
}

export function listDecisions(db, { limit = 50 } = {}) {
  return db.prepare(`SELECT * FROM agent_decisions ORDER BY created_at DESC LIMIT ?`)
    .all(limit)
    .map(row => {
      const payload = row.payload_json ? JSON.parse(row.payload_json) : null
      return { ...(payload ?? {}), decision_id: row.decision_id, created_at: row.created_at }
    })
}

// ---------------------------------------------------------------- jobs
export function insertJob(db, job) {
  db.prepare(`
    INSERT INTO agent_jobs (job_id, kind, status, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    job.job_id ?? null, job.kind ?? 'generic', job.status ?? 'queued',
    job.payload ? JSON.stringify(job.payload) : null, now(), now(),
  )
}

export function updateJob(db, jobId, patch) {
  db.prepare(`
    UPDATE agent_jobs SET status = ?, result_json = ?, updated_at = ? WHERE job_id = ?
  `).run(patch.status ?? 'running', patch.result ? JSON.stringify(patch.result) : null, now(), jobId)
}

export function getJob(db, jobId) {
  const row = db.prepare('SELECT * FROM agent_jobs WHERE job_id = ?').get(jobId)
  if (!row) return null
  return { ...row, payload: row.payload_json ? JSON.parse(row.payload_json) : null, result: row.result_json ? JSON.parse(row.result_json) : null }
}

export function listJobs(db, { status = null, limit = 50 } = {}) {
  const rows = status
    ? db.prepare('SELECT * FROM agent_jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(status, limit)
    : db.prepare('SELECT * FROM agent_jobs ORDER BY created_at DESC LIMIT ?').all(limit)
  return rows.map(r => ({ ...r, payload: r.payload_json ? JSON.parse(r.payload_json) : null, result: r.result_json ? JSON.parse(r.result_json) : null }))
}

/** Cancel a job that has not completed. Returns the updated job, or null. */
export function cancelJob(db, jobId) {
  const res = db.prepare(`
    UPDATE agent_jobs SET status = 'cancelled', updated_at = ? WHERE job_id = ? AND status NOT IN ('done', 'failed', 'cancelled')
  `).run(now(), jobId)
  return res.changes === 1 ? getJob(db, jobId) : null
}

// ---------------------------------------------------------------- idempotency
export function claimIdempotency(db, key, ttlMs) {
  const t = now()
  db.prepare('DELETE FROM agent_idempotency WHERE expires_at <= ?').run(t)
  try {
    db.prepare('INSERT INTO agent_idempotency (key, expires_at) VALUES (?, ?)').run(key, t + ttlMs)
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- audit
export function addAudit(db, entry) {
  db.prepare(`
    INSERT INTO agent_audit (principal_id, action, scope_key, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    entry.principal_id ?? null, entry.action ?? 'event', entry.scope_key ?? null,
    entry.detail ? JSON.stringify(entry.detail) : null, now(),
  )
}

export function listAudit(db, { limit = 100 } = {}) {
  const rows = db.prepare('SELECT * FROM agent_audit ORDER BY id DESC LIMIT ?').all(limit)
  return rows.map(r => ({ ...r, detail: r.detail_json ? JSON.parse(r.detail_json) : null }))
}
