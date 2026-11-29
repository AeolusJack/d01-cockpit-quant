/**
 * Evolution Memory — lineage.
 *
 * Every run is anchored to an immutable configuration hash; strategy source
 * edits create a new version node whose parent is the previous version. A
 * historical run always points at the version it actually used, so comparison
 * never silently borrows today's settings.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { listLineage, upsertLineage, sha, memoryDb } from './store.js'

export function configHashOf(config) {
  return createHash('sha1').update(JSON.stringify(config ?? {})).digest('hex').slice(0, 16)
}

export function recordRunVersion(db, { runId, config, startedAt = Date.now(), label = null } = {}) {
  if (!runId || !config) return null
  const hash = configHashOf(config)
  const versionId = `run:${hash}`
  const previous = db.prepare("SELECT * FROM memory_lineage WHERE kind = 'run' ORDER BY created_at DESC LIMIT 1").get()
  const existing = db.prepare('SELECT * FROM memory_lineage WHERE version_id = ?').get(versionId)
  if (existing) {
    // Same config used again: keep a stable version node, but remember the newest run.
    const meta = { ...existing.meta, lastRunId: runId, lastStartedAt: startedAt }
    db.prepare('UPDATE memory_lineage SET meta = ?, created_at = MAX(created_at, ?) WHERE version_id = ?').run(JSON.stringify(meta), startedAt, versionId)
    return versionId
  }
  return upsertLineage(db, {
    versionId,
    kind: 'run',
    ref: runId,
    hash,
    configHash: hash,
    label: label ?? `run ${hash.slice(0, 6)}`,
    createdAt: startedAt,
    parentId: previous && previous.version_id !== versionId ? previous.version_id : null,
    meta: { config, runId, startedAt },
  })
}

export function recordStrategyVersion(db, { file, content, ids = [] } = {}) {
  const name = String(file ?? '').trim()
  if (!name) return null
  const text = content != null ? String(content) : (() => { try { return readFileSync(file, 'utf8') } catch { return '' } })()
  const hash = sha(text, 16)
  const versionId = `strategy:${name}:${hash.slice(0, 10)}`
  const previous = db.prepare("SELECT * FROM memory_lineage WHERE kind = 'strategy' AND ref = ? ORDER BY created_at DESC LIMIT 1").get(name)
  return upsertLineage(db, {
    versionId,
    kind: 'strategy',
    ref: name,
    hash,
    label: `${name} @ ${hash.slice(0, 6)}`,
    createdAt: Date.now(),
    parentId: previous ? previous.version_id : null,
    meta: { ids, bytes: text.length },
  })
}

export function recordPromptVersion(db, { model, style = null, promptVersion = 1 } = {}) {
  if (!model) return null
  const hash = sha(`${model}|${style ?? ''}|${promptVersion}`, 12)
  const versionId = `prompt:${hash}`
  return upsertLineage(db, {
    versionId,
    kind: 'prompt',
    ref: model,
    hash,
    model,
    promptVersion: String(promptVersion),
    label: `${model} · prompt v${promptVersion}`,
    createdAt: Date.now(),
    parentId: null,
    meta: { style },
  })
}

export function lineageView(db = memoryDb(), { limit = 200 } = {}) {
  const rows = listLineage(db, { limit })
  const byKind = new Map()
  const ids = new Set(rows.map(row => row.versionId))
  for (const row of rows) {
    const list = byKind.get(row.kind) ?? []
    list.push(row)
    byKind.set(row.kind, list)
  }
  const chains = []
  const children = new Map()
  for (const row of rows) {
    if (row.parentId && ids.has(row.parentId)) {
      const list = children.get(row.parentId) ?? []
      list.push(row.versionId)
      children.set(row.parentId, list)
    }
  }
  const roots = rows.filter(row => !row.parentId || !ids.has(row.parentId))
  const visit = (id, depth) => {
    const row = rows.find(item => item.versionId === id)
    if (!row || depth > 30) return null
    return {
      ...row,
      depth,
      children: (children.get(id) ?? []).map(child => visit(child, depth + 1)).filter(Boolean),
    }
  }
  for (const root of roots.slice(0, 60)) chains.push(visit(root.versionId, 0))
  return {
    chains: chains.filter(Boolean),
    byKind: Object.fromEntries([...byKind.entries()].map(([kind, list]) => [kind, list.length])),
    total: rows.length,
    latestRun: rows.find(row => row.kind === 'run') ?? null,
  }
}

function diffObjects(a, b, prefix = '') {
  const changes = []
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])
  for (const key of keys) {
    const path = prefix ? `${prefix}.${key}` : key
    const left = a?.[key]
    const right = b?.[key]
    if (left && right && typeof left === 'object' && typeof right === 'object' && !Array.isArray(left) && !Array.isArray(right)) {
      changes.push(...diffObjects(left, right, path))
      continue
    }
    if (JSON.stringify(left) !== JSON.stringify(right)) changes.push({ path, from: left ?? null, to: right ?? null })
  }
  return changes
}

export function diffVersions(db, aId, bId) {
  const a = db.prepare('SELECT * FROM memory_lineage WHERE version_id = ?').get(aId)
  const b = db.prepare('SELECT * FROM memory_lineage WHERE version_id = ?').get(bId)
  if (!a || !b) return null
  const metaA = JSON.parse(a.meta ?? '{}')
  const metaB = JSON.parse(b.meta ?? '{}')
  return {
    a: { versionId: a.version_id, kind: a.kind, label: a.label, createdAt: a.created_at },
    b: { versionId: b.version_id, kind: b.kind, label: b.label, createdAt: b.created_at },
    changes: diffObjects(metaA.config ?? metaA, metaB.config ?? metaB),
    sameHash: a.hash === b.hash,
  }
}
