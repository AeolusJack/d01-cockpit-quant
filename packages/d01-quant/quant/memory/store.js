/**
 * D-01 Evolution Memory — persistence layer (private enhancement).
 *
 * One SQLite database (`memory.db`) next to the rest of the D-01 state, using
 * `node:sqlite` exactly like `agent-db.js`: no native dependency, WAL, one
 * writer (the Host process).
 *
 * The tables hold four kinds of durable evidence:
 *   - events: the append-only decision/execution/review trace
 *   - evidence + scenarios: what the trace was based on, and the frozen inputs
 *   - experiences + experiments + lineage: what was learned and how it was tested
 *   - graph nodes/edges: a rebuildable projection over all of the above
 *
 * Everything here is local. Exports are redacted and previewed before they
 * leave the machine.
 */
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from '../paths.js'

const SCHEMA_VERSION = 2
const WORKSPACE = 'd01-local'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS memory_events (
  event_id       TEXT PRIMARY KEY,
  type           TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  workspace_id   TEXT,
  run_id         TEXT,
  trace_id       TEXT,
  environment    TEXT,
  occurred_at    INTEGER NOT NULL,
  observed_at    INTEGER,
  persist_seq    INTEGER,
  parent_ids     TEXT,
  payload        TEXT,
  payload_hash   TEXT,
  instrument     TEXT,
  regime         TEXT,
  strategy_id    TEXT,
  model          TEXT,
  status         TEXT,
  availability   TEXT,
  legacy         INTEGER NOT NULL DEFAULT 0,
  source         TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_events_time ON memory_events(occurred_at);
CREATE INDEX IF NOT EXISTS memory_events_type ON memory_events(type, occurred_at);
CREATE INDEX IF NOT EXISTS memory_events_run ON memory_events(run_id, occurred_at);
CREATE INDEX IF NOT EXISTS memory_events_instrument ON memory_events(instrument, occurred_at);

CREATE TABLE IF NOT EXISTS memory_evidence (
  evidence_id TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  path        TEXT,
  size        INTEGER,
  hash        TEXT,
  source      TEXT,
  license     TEXT,
  redaction   TEXT,
  retention   TEXT,
  availability TEXT,
  created_at  INTEGER NOT NULL,
  meta        TEXT
);

CREATE TABLE IF NOT EXISTS memory_scenarios (
  snapshot_id    TEXT PRIMARY KEY,
  run_id         TEXT,
  instrument     TEXT,
  source         TEXT,
  revision       TEXT,
  strategy_id    TEXT,
  model          TEXT,
  prompt_version TEXT,
  data_as_of     INTEGER,
  window_start   INTEGER,
  window_end     INTEGER,
  metrics        TEXT,
  event_ids      TEXT,
  completeness   TEXT,
  environment    TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_scenarios_run ON memory_scenarios(run_id);

CREATE TABLE IF NOT EXISTS memory_experiences (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  hypothesis   TEXT NOT NULL,
  scope        TEXT,
  status       TEXT NOT NULL DEFAULT 'candidate',
  support_ids  TEXT,
  counter_ids  TEXT,
  dataset      TEXT,
  as_of        INTEGER,
  metrics      TEXT,
  version      INTEGER NOT NULL DEFAULT 1,
  test_spec    TEXT,
  lineage      TEXT,
  parent_id    TEXT,
  source       TEXT,
  note         TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  validated_at INTEGER,
  approved_by  TEXT
);
CREATE INDEX IF NOT EXISTS memory_experiences_status ON memory_experiences(status, created_at);

CREATE TABLE IF NOT EXISTS memory_experiments (
  id            TEXT PRIMARY KEY,
  experience_id TEXT,
  kind          TEXT NOT NULL,
  baseline      TEXT,
  candidate     TEXT,
  dataset       TEXT,
  as_of         INTEGER,
  config        TEXT,
  metrics       TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',
  result        TEXT,
  note          TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_experiments_exp ON memory_experiments(experience_id, created_at);

CREATE TABLE IF NOT EXISTS memory_lineage (
  version_id     TEXT PRIMARY KEY,
  parent_id      TEXT,
  kind           TEXT NOT NULL,
  ref            TEXT,
  hash           TEXT,
  config_hash    TEXT,
  label          TEXT,
  instrument     TEXT,
  strategy_id    TEXT,
  model          TEXT,
  prompt_version TEXT,
  created_at     INTEGER NOT NULL,
  meta           TEXT
);
CREATE INDEX IF NOT EXISTS memory_lineage_parent ON memory_lineage(parent_id);

CREATE TABLE IF NOT EXISTS memory_graph_nodes (
  node_id     TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  label       TEXT,
  meta        TEXT,
  instrument  TEXT,
  strategy_id TEXT,
  model       TEXT,
  status      TEXT,
  first_seen  INTEGER NOT NULL,
  last_seen   INTEGER NOT NULL,
  count       INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS memory_graph_nodes_kind ON memory_graph_nodes(kind);
CREATE INDEX IF NOT EXISTS memory_graph_nodes_time ON memory_graph_nodes(first_seen, last_seen);

CREATE TABLE IF NOT EXISTS memory_graph_edges (
  edge_id            TEXT PRIMARY KEY,
  from_id            TEXT NOT NULL,
  to_id              TEXT NOT NULL,
  relation           TEXT NOT NULL,
  evidence           TEXT,
  projection_version INTEGER NOT NULL DEFAULT 1,
  weight             REAL NOT NULL DEFAULT 1,
  first_seen         INTEGER NOT NULL,
  last_seen          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_graph_edges_from ON memory_graph_edges(from_id);
CREATE INDEX IF NOT EXISTS memory_graph_edges_to ON memory_graph_edges(to_id);

-- Materialized human concept graph. It is maintained independently from the
-- raw evidence graph and only refreshed when the event checkpoint changes.
CREATE TABLE IF NOT EXISTS memory_concept_graph (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  range_key    TEXT NOT NULL,
  last_rowid   INTEGER NOT NULL DEFAULT 0,
  built_at     INTEGER NOT NULL,
  payload      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_audit (
  id         TEXT PRIMARY KEY,
  event_id   TEXT,
  instrument TEXT,
  kind       TEXT,
  severity   TEXT NOT NULL,
  rule       TEXT NOT NULL,
  message    TEXT,
  status     TEXT NOT NULL DEFAULT 'pending',
  patch      TEXT,
  actor      TEXT,
  note       TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE INDEX IF NOT EXISTS memory_audit_status ON memory_audit(status, severity, created_at);

CREATE TABLE IF NOT EXISTS memory_core (
  id            TEXT PRIMARY KEY,
  instrument    TEXT,
  regime        TEXT,
  quality       TEXT NOT NULL,
  samples       INTEGER NOT NULL DEFAULT 0,
  win_rate      REAL,
  expectancy    REAL,
  constraints   TEXT,
  experience_ids TEXT,
  audit_ids     TEXT,
  version       INTEGER NOT NULL DEFAULT 1,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_core_quality ON memory_core(quality, updated_at);
`

let singleton = null
let singletonPath = null

export function memoryPath() {
  return join(stateDir(), 'memory.db')
}

export function openMemoryDb(location) {
  const target = location ?? memoryPath()
  if (target !== ':memory:') mkdirSync(join(target, '..'), { recursive: true })
  const db = new DatabaseSync(target)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL')
  db.exec('PRAGMA busy_timeout = 4000')
  db.exec('PRAGMA foreign_keys = ON')
db.exec('PRAGMA cache_size = -20000')
db.exec('PRAGMA temp_store = MEMORY')
// 1.0.125: keep the WAL from growing to hundreds of MB; checkpoint more often
// and truncate WAL after checkpoints. (Existing large WAL is cleaned by
// memoryMaintenance / POST /memory/optimize.)
db.exec('PRAGMA wal_autocheckpoint = 200')
db.exec('PRAGMA journal_size_limit = 67108864')
  db.exec(SCHEMA)
  const version = Number(db.prepare('SELECT value FROM memory_meta WHERE key = ?').get('schema_version')?.value ?? 0)
  if (!version) {
    db.prepare('INSERT OR REPLACE INTO memory_meta (key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION))
    db.prepare('INSERT OR REPLACE INTO memory_meta (key, value) VALUES (?, ?)').run('created_at', String(Date.now()))
  }
  return db
}

/** Process-wide default database (the Host is the single writer). */
export function memoryDb() {
  const target = memoryPath()
  if (!singleton || singletonPath !== target) {
    if (singleton) { try { singleton.close() } catch { /* ignore */ } }
    singleton = openMemoryDb(target)
    singletonPath = target
  }
  return singleton
}

export function closeMemoryDb() {
  if (singleton) { try { singleton.close() } catch { /* ignore */ } }
  singleton = null
  singletonPath = null
}

export function sha(text) {
  return createHash('sha1').update(String(text)).digest('hex')
}

export function makeEventId(type, runId, occurredAt, payload) {
  return `ev_${sha([type, runId ?? '', occurredAt ?? 0, JSON.stringify(payload ?? {})].join('|')).slice(0, 20)}`
}

function parse(text, fallback) {
  if (text == null || text === '') return fallback
  try { return JSON.parse(text) } catch { return fallback }
}

function eventRow(row) {
  if (!row) return null
  return {
    eventId: row.event_id,
    type: row.type,
    schemaVersion: row.schema_version,
    workspaceId: row.workspace_id,
    runId: row.run_id,
    traceId: row.trace_id,
    environment: row.environment,
    occurredAt: row.occurred_at,
    observedAt: row.observed_at,
    persistSeq: row.persist_seq,
    parentIds: parse(row.parent_ids, []),
    payload: parse(row.payload, {}),
    payloadHash: row.payload_hash,
    instrument: row.instrument,
    regime: row.regime,
    strategyId: row.strategy_id,
    model: row.model,
    status: row.status,
    availability: row.availability,
    legacy: Boolean(row.legacy),
    source: row.source,
  }
}

export function insertEvent(db, input) {
  const now = Date.now()
  const payload = input.payload ?? {}
  const occurredAt = Number(input.occurredAt ?? now)
  const eventId = input.eventId ?? makeEventId(input.type, input.runId, occurredAt, payload)
  const result = db.prepare(`
    INSERT OR IGNORE INTO memory_events (
      event_id, type, schema_version, workspace_id, run_id, trace_id, environment,
      occurred_at, observed_at, persist_seq, parent_ids, payload, payload_hash,
      instrument, regime, strategy_id, model, status, availability, legacy, source, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    eventId,
    input.type,
    input.schemaVersion ?? 1,
    input.workspaceId ?? WORKSPACE,
    input.runId ?? null,
    input.traceId ?? null,
    input.environment ?? 'paper',
    occurredAt,
    Number(input.observedAt ?? now),
    input.persistSeq ?? null,
    JSON.stringify(input.parentIds ?? []),
    JSON.stringify(payload),
    sha(JSON.stringify(payload)),
    input.instrument ?? null,
    input.regime ?? null,
    input.strategyId ?? null,
    input.model ?? null,
    input.status ?? null,
    input.availability ?? 'complete',
    input.legacy ? 1 : 0,
    input.source ?? 'engine',
    now,
  )
  if (result.changes) {
    db.prepare('UPDATE memory_events SET persist_seq = ? WHERE event_id = ? AND persist_seq IS NULL')
      .run(Number(db.prepare('SELECT COALESCE(MAX(persist_seq), 0) + 1 AS n FROM memory_events').get().n), eventId)
  }
  return { eventId, inserted: result.changes > 0 }
}

export function getEvent(db, eventId) {
  return eventRow(db.prepare('SELECT * FROM memory_events WHERE event_id = ?').get(eventId))
}

export function listEvents(db, options = {}) {
  const where = []
  const args = []
  if (options.type) { where.push('type = ?'); args.push(options.type) }
  if (Array.isArray(options.types) && options.types.length) {
    where.push(`type IN (${options.types.map(() => '?').join(',')})`)
    args.push(...options.types)
  }
  if (options.runId) { where.push('run_id = ?'); args.push(options.runId) }
  if (options.environment && options.environment !== 'all') { where.push('environment = ?'); args.push(options.environment) }
  if (options.instrument) { where.push('instrument = ?'); args.push(options.instrument) }
  if (options.status) { where.push('status = ?'); args.push(options.status) }
  if (options.from) { where.push('occurred_at >= ?'); args.push(Number(options.from)) }
  if (options.to) { where.push('occurred_at <= ?'); args.push(Number(options.to)) }
  if (options.q) {
    where.push('(payload LIKE ? OR type LIKE ? OR instrument LIKE ? OR strategy_id LIKE ?)')
    const like = `%${options.q}%`
    args.push(like, like, like, like)
  }
  const ceiling = Math.min(200000, Math.max(1, Number(options.maxLimit ?? 2000)))
  const limit = Math.min(ceiling, Math.max(1, Number(options.limit ?? 200)))
  const offset = Math.max(0, Number(options.offset ?? 0))
  const sql = `SELECT * FROM memory_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY occurred_at ${options.order === 'asc' ? 'ASC' : 'DESC'}, persist_seq DESC LIMIT ? OFFSET ?`
  const total = db.prepare(`SELECT COUNT(*) AS n FROM memory_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`).get(...args).n
  return { total, events: db.prepare(sql).all(...args, limit, offset).map(eventRow) }
}

export function countEvents(db, type) {
  return type
    ? db.prepare('SELECT COUNT(*) AS n FROM memory_events WHERE type = ?').get(type).n
    : db.prepare('SELECT COUNT(*) AS n FROM memory_events').get().n
}

export function insertEvidence(db, evidence) {
  const id = evidence.evidenceId ?? `evd_${sha([evidence.kind, evidence.hash ?? '', evidence.path ?? '', Date.now()].join('|')).slice(0, 16)}`
  db.prepare(`
    INSERT OR IGNORE INTO memory_evidence
      (evidence_id, kind, path, size, hash, source, license, redaction, retention, availability, created_at, meta)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, evidence.kind, evidence.path ?? null, evidence.size ?? null, evidence.hash ?? null,
    evidence.source ?? null, evidence.license ?? 'local-only', evidence.redaction ?? 'none',
    evidence.retention ?? 'standard', evidence.availability ?? 'complete', Date.now(),
    JSON.stringify(evidence.meta ?? {}),
  )
  return id
}

export function getEvidence(db, id) {
  const row = db.prepare('SELECT * FROM memory_evidence WHERE evidence_id = ?').get(id)
  return row ? { ...row, meta: parse(row.meta, {}) } : null
}

export function upsertScenario(db, scenario) {
  const now = Date.now()
  db.prepare(`
    INSERT INTO memory_scenarios
      (snapshot_id, run_id, instrument, source, revision, strategy_id, model, prompt_version,
       data_as_of, window_start, window_end, metrics, event_ids, completeness, environment, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(snapshot_id) DO UPDATE SET
      data_as_of = excluded.data_as_of,
      window_end = excluded.window_end,
      metrics = excluded.metrics,
      event_ids = excluded.event_ids,
      completeness = excluded.completeness,
      updated_at = excluded.updated_at
  `).run(
    scenario.snapshotId, scenario.runId ?? null, scenario.instrument ?? null, scenario.source ?? null,
    scenario.revision ?? null, scenario.strategyId ?? null, scenario.model ?? null, scenario.promptVersion ?? null,
    scenario.dataAsOf ?? now, scenario.windowStart ?? now, scenario.windowEnd ?? null,
    JSON.stringify(scenario.metrics ?? {}), JSON.stringify(scenario.eventIds ?? []),
    scenario.completeness ?? 'partial', scenario.environment ?? 'paper', now, now,
  )
}

export function getScenario(db, id) {
  const row = db.prepare('SELECT * FROM memory_scenarios WHERE snapshot_id = ?').get(id)
  if (!row) return null
  return {
    snapshotId: row.snapshot_id, runId: row.run_id, instrument: row.instrument, source: row.source,
    revision: row.revision, strategyId: row.strategy_id, model: row.model, promptVersion: row.prompt_version,
    dataAsOf: row.data_as_of, windowStart: row.window_start, windowEnd: row.window_end,
    metrics: parse(row.metrics, {}), eventIds: parse(row.event_ids, []), completeness: row.completeness,
    environment: row.environment, createdAt: row.created_at, updatedAt: row.updated_at,
  }
}

export function listScenarios(db, options = {}) {
  const where = []
  const args = []
  if (options.runId) { where.push('run_id = ?'); args.push(options.runId) }
  if (options.environment && options.environment !== 'all') { where.push('environment = ?'); args.push(options.environment) }
  if (options.from) { where.push('data_as_of >= ?'); args.push(Number(options.from)) }
  const limit = Math.min(500, Math.max(1, Number(options.limit ?? 40)))
  return db.prepare(`SELECT * FROM memory_scenarios ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT ?`)
    .all(...args, limit).map(row => getScenario(db, row.snapshot_id))
}

function experienceRow(row) {
  if (!row) return null
  return {
    id: row.id, title: row.title, hypothesis: row.hypothesis, scope: parse(row.scope, null),
    status: row.status, supportIds: parse(row.support_ids, []), counterIds: parse(row.counter_ids, []),
    dataset: parse(row.dataset, null), asOf: row.as_of, metrics: parse(row.metrics, {}),
    version: row.version, testSpec: parse(row.test_spec, null), lineage: parse(row.lineage, []),
    parentId: row.parent_id, source: row.source, note: row.note, createdAt: row.created_at,
    updatedAt: row.updated_at, validatedAt: row.validated_at, approvedBy: row.approved_by,
  }
}

export function insertExperience(db, experience) {
  const now = Date.now()
  const id = experience.id ?? `exp_${now.toString(36)}_${sha(experience.hypothesis + now).slice(0, 6)}`
  db.prepare(`
    INSERT INTO memory_experiences
      (id, title, hypothesis, scope, status, support_ids, counter_ids, dataset, as_of, metrics,
       version, test_spec, lineage, parent_id, source, note, created_at, updated_at, validated_at, approved_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, experience.title, experience.hypothesis, JSON.stringify(experience.scope ?? null),
    experience.status ?? 'candidate', JSON.stringify(experience.supportIds ?? []),
    JSON.stringify(experience.counterIds ?? []), JSON.stringify(experience.dataset ?? null),
    experience.asOf ?? now, JSON.stringify(experience.metrics ?? {}), experience.version ?? 1,
    JSON.stringify(experience.testSpec ?? null), JSON.stringify(experience.lineage ?? []),
    experience.parentId ?? null, experience.source ?? 'meta', experience.note ?? null,
    now, now, experience.validatedAt ?? null, experience.approvedBy ?? null,
  )
  return getExperience(db, id)
}

export function getExperience(db, id) {
  return experienceRow(db.prepare('SELECT * FROM memory_experiences WHERE id = ?').get(id))
}

export function listExperiences(db, options = {}) {
  const where = []
  const args = []
  if (options.status) { where.push('status = ?'); args.push(options.status) }
  if (options.from) { where.push('created_at >= ?'); args.push(Number(options.from)) }
  const limit = Math.min(500, Math.max(1, Number(options.limit ?? 100)))
  return db.prepare(`SELECT * FROM memory_experiences ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`)
    .all(...args, limit).map(experienceRow)
}

export function updateExperience(db, id, patch) {
  const current = getExperience(db, id)
  if (!current) return null
  const next = { ...current, ...patch, updatedAt: Date.now() }
  db.prepare(`
    UPDATE memory_experiences SET title = ?, hypothesis = ?, scope = ?, status = ?, support_ids = ?,
      counter_ids = ?, dataset = ?, as_of = ?, metrics = ?, version = ?, test_spec = ?, lineage = ?,
      parent_id = ?, source = ?, note = ?, updated_at = ?, validated_at = ?, approved_by = ? WHERE id = ?
  `).run(
    next.title, next.hypothesis, JSON.stringify(next.scope ?? null), next.status,
    JSON.stringify(next.supportIds ?? []), JSON.stringify(next.counterIds ?? []),
    JSON.stringify(next.dataset ?? null), next.asOf ?? Date.now(), JSON.stringify(next.metrics ?? {}),
    next.version ?? 1, JSON.stringify(next.testSpec ?? null), JSON.stringify(next.lineage ?? []),
    next.parentId ?? null, next.source ?? 'meta', next.note ?? null, next.updatedAt,
    next.validatedAt ?? null, next.approvedBy ?? null, id,
  )
  return getExperience(db, id)
}

export function insertExperiment(db, experiment) {
  const now = Date.now()
  const id = experiment.id ?? `exr_${now.toString(36)}_${sha(JSON.stringify(experiment)).slice(0, 6)}`
  db.prepare(`
    INSERT INTO memory_experiments
      (id, experience_id, kind, baseline, candidate, dataset, as_of, config, metrics, status, result, note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, experiment.experienceId ?? null, experiment.kind ?? 'backtest',
    JSON.stringify(experiment.baseline ?? null), JSON.stringify(experiment.candidate ?? null),
    JSON.stringify(experiment.dataset ?? null), experiment.asOf ?? now,
    JSON.stringify(experiment.config ?? {}), JSON.stringify(experiment.metrics ?? {}),
    experiment.status ?? 'pending', JSON.stringify(experiment.result ?? null),
    experiment.note ?? null, now, now,
  )
  return getExperiment(db, id)
}

export function getExperiment(db, id) {
  const row = db.prepare('SELECT * FROM memory_experiments WHERE id = ?').get(id)
  if (!row) return null
  return {
    id: row.id, experienceId: row.experience_id, kind: row.kind,
    baseline: parse(row.baseline, null), candidate: parse(row.candidate, null),
    dataset: parse(row.dataset, null), asOf: row.as_of, config: parse(row.config, {}),
    metrics: parse(row.metrics, {}), status: row.status, result: parse(row.result, null),
    note: row.note, createdAt: row.created_at, updatedAt: row.updated_at,
  }
}

export function updateExperiment(db, id, patch) {
  const current = getExperiment(db, id)
  if (!current) return null
  const next = { ...current, ...patch }
  db.prepare(`
    UPDATE memory_experiments SET status = ?, metrics = ?, result = ?, note = ?, updated_at = ? WHERE id = ?
  `).run(next.status, JSON.stringify(next.metrics ?? {}), JSON.stringify(next.result ?? null), next.note ?? null, Date.now(), id)
  return getExperiment(db, id)
}

export function listExperiments(db, options = {}) {
  const where = []
  const args = []
  if (options.experienceId) { where.push('experience_id = ?'); args.push(options.experienceId) }
  if (options.status) { where.push('status = ?'); args.push(options.status) }
  const limit = Math.min(300, Math.max(1, Number(options.limit ?? 60)))
  return db.prepare(`SELECT * FROM memory_experiments ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`)
    .all(...args, limit).map(row => getExperiment(db, row.id))
}

export function upsertLineage(db, version) {
  const id = version.versionId ?? `ver_${sha([version.kind, version.ref, version.hash, Date.now()].join('|')).slice(0, 16)}`
  db.prepare(`
    INSERT OR IGNORE INTO memory_lineage
      (version_id, parent_id, kind, ref, hash, config_hash, label, instrument, strategy_id, model, prompt_version, created_at, meta)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, version.parentId ?? null, version.kind ?? 'snapshot', version.ref ?? null,
    version.hash ?? null, version.configHash ?? null, version.label ?? null,
    version.instrument ?? null, version.strategyId ?? null, version.model ?? null,
    version.promptVersion ?? null, version.createdAt ?? Date.now(), JSON.stringify(version.meta ?? {}),
  )
  return id
}

export function listLineage(db, options = {}) {
  const where = []
  const args = []
  if (options.instrument) { where.push('instrument = ?'); args.push(options.instrument) }
  if (options.strategyId) { where.push('strategy_id = ?'); args.push(options.strategyId) }
  const limit = Math.min(500, Math.max(1, Number(options.limit ?? 120)))
  return db.prepare(`SELECT * FROM memory_lineage ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`)
    .all(...args, limit).map(row => ({ ...row, meta: parse(row.meta, {}) }))
}

export function upsertNode(db, node) {
  const now = node.lastSeen ?? Date.now()
  const first = node.firstSeen ?? now
  const existing = db.prepare('SELECT count FROM memory_graph_nodes WHERE node_id = ?').get(node.nodeId)
  db.prepare(`
    INSERT INTO memory_graph_nodes
      (node_id, kind, label, meta, instrument, strategy_id, model, status, first_seen, last_seen, count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(node_id) DO UPDATE SET
      label = excluded.label,
      meta = excluded.meta,
      status = excluded.status,
      last_seen = MAX(memory_graph_nodes.last_seen, excluded.last_seen),
      count = memory_graph_nodes.count + 1
  `).run(
    node.nodeId, node.kind, node.label ?? node.nodeId, JSON.stringify(node.meta ?? {}),
    node.instrument ?? null, node.strategyId ?? null, node.model ?? null, node.status ?? null,
    first, now, existing?.count ? 0 : 1,
  )
}

export function upsertEdge(db, edge) {
  const existing = db.prepare('SELECT * FROM memory_graph_edges WHERE edge_id = ?').get(edge.edgeId)
  const now = edge.lastSeen ?? Date.now()
  if (!existing) {
    db.prepare(`
      INSERT INTO memory_graph_edges (edge_id, from_id, to_id, relation, evidence, projection_version, weight, first_seen, last_seen)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)
    `).run(
      edge.edgeId, edge.fromId, edge.toId, edge.relation,
      JSON.stringify([edge.evidence].flat().filter(Boolean).slice(0, 12)),
      Number(edge.weight ?? 1), edge.firstSeen ?? now, now,
    )
    return
  }
  const evidence = parse(existing.evidence, [])
  for (const item of [edge.evidence].flat().filter(Boolean)) {
    if (item && !evidence.includes(item)) evidence.push(item)
  }
  db.prepare(`
    UPDATE memory_graph_edges SET weight = weight + ?, last_seen = MAX(last_seen, ?), evidence = ? WHERE edge_id = ?
  `).run(Number(edge.weight ?? 1), now, JSON.stringify(evidence.slice(-16)), edge.edgeId)
}

export function graphQuery(db, options = {}) {
  const from = Number(options.from ?? 0)
  const to = Number(options.to ?? Date.now() + 1)
  const asOf = options.asOf ? Number(options.asOf) : to
  const where = ['first_seen <= ?', '(last_seen >= ? OR last_seen >= first_seen)']
  const args = [asOf, from]
  if (options.kinds?.length) {
    where.push(`kind IN (${options.kinds.map(() => '?').join(',')})`)
    args.push(...options.kinds)
  }
  for (const field of ['instrument', 'strategy_id', 'model', 'status']) {
    if (options[field]) {
      const column = field === 'strategy_id' ? 'strategy_id' : field
      where.push(`(${column} = ? OR ${column} IS NULL)`)
      args.push(options[field])
    }
  }
  const nodes = db.prepare(`SELECT * FROM memory_graph_nodes WHERE ${where.join(' AND ')} ORDER BY count DESC, last_seen DESC LIMIT ?`)
    .all(...args, Math.min(1200, Number(options.limit ?? 600)))
  const ids = new Set(nodes.map(node => node.node_id))
  if (!ids.size) return { nodes: [], edges: [], truncated: false }
  const edges = db.prepare(`SELECT * FROM memory_graph_edges WHERE first_seen <= ? AND (from_id IN (${[...ids].map(() => '?').join(',')}) OR to_id IN (${[...ids].map(() => '?').join(',')})) ORDER BY weight DESC LIMIT 4000`)
    .all(asOf, ...[...ids], ...[...ids])
  const filtered = edges.filter(edge => ids.has(edge.from_id) && ids.has(edge.to_id))
  return {
    nodes: nodes.map(row => ({
      id: row.node_id, kind: row.kind, label: row.label, meta: parse(row.meta, {}),
      instrument: row.instrument, strategyId: row.strategy_id, model: row.model, status: row.status,
      firstSeen: row.first_seen, lastSeen: row.last_seen, count: row.count,
    })),
    edges: filtered.map(row => ({
      id: row.edge_id, from: row.from_id, to: row.to_id, relation: row.relation,
      evidence: parse(row.evidence, []), weight: row.weight, firstSeen: row.first_seen, lastSeen: row.last_seen,
    })),
    truncated: nodes.length >= Math.min(1200, Number(options.limit ?? 600)),
  }
}

export function metaGet(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM memory_meta WHERE key = ?').get(key)
  if (!row) return fallback
  try { return JSON.parse(row.value) } catch { return row.value }
}

export function metaSet(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO memory_meta (key, value) VALUES (?, ?)').run(key, JSON.stringify(value))
}

let statsCache = { at: 0, value: null }
export function memoryStats(db) {
  if (statsCache.value && Date.now() - statsCache.at < 30000) return statsCache.value
  const dbPath = memoryPath()
  let bytes = 0
  try { bytes = statSync(dbPath).size } catch { /* not created yet */ }
  const value = {
    path: dbPath,
    bytes,
    events: countEvents(db),
    evidence: db.prepare('SELECT COUNT(*) AS n FROM memory_evidence').get().n,
    scenarios: db.prepare('SELECT COUNT(*) AS n FROM memory_scenarios').get().n,
    experiences: db.prepare('SELECT COUNT(*) AS n FROM memory_experiences').get().n,
    experiments: db.prepare('SELECT COUNT(*) AS n FROM memory_experiments').get().n,
    nodes: db.prepare('SELECT COUNT(*) AS n FROM memory_graph_nodes').get().n,
    edges: db.prepare('SELECT COUNT(*) AS n FROM memory_graph_edges').get().n,
    schemaVersion: Number(metaGet(db, 'schema_version', 1)),
  }
  statsCache = { at: Date.now(), value }
  return value
}

export function prune(db, options = {}) {
  const keepDaily = Number(options.keepDailyDays ?? 30)
  const keepTicks = Number(options.keepTickDays ?? 14)
  const keepDecisions = Number(options.keepDecisionDays ?? 14)
  const now = Date.now()
  const tickCut = now - keepTicks * 86400000
  const dailyCut = now - keepDaily * 86400000
  const decisionCut = now - Math.max(1, keepDecisions) * 86400000
  const removedTicks = db.prepare("DELETE FROM memory_events WHERE type = 'market.snapshot' AND occurred_at < ?").run(tickCut).changes
  const removedLegacy = db.prepare("DELETE FROM memory_events WHERE type = 'market.bars' AND occurred_at < ?").run(dailyCut).changes
  // Decisions are the second-biggest growth source (after snapshots); slimmed to
  // ~1–2KB by capture.slimDecisionPayload and pruned here to keep the DB bounded.
  const removedDecisions = db.prepare("DELETE FROM memory_events WHERE type = 'decision' AND occurred_at < ?").run(decisionCut).changes
  return { removedTicks, removedLegacy, removedDecisions, keepTickDays: keepTicks, keepDecisionDays: keepDecisions }
}

export function diskGuard(db, limitBytes = 5 * 1024 * 1024 * 1024) {
  const stats = memoryStats(db)
  return {
    ...stats,
    limitBytes,
    usedPct: Number(((stats.bytes / limitBytes) * 100).toFixed(1)),
    level: stats.bytes >= limitBytes * 0.9 ? 'critical' : stats.bytes >= limitBytes * 0.8 ? 'warn' : 'ok',
  }
}

export { SCHEMA_VERSION, WORKSPACE }
