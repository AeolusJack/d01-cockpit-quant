#!/usr/bin/env node
/**
 * D-01 data lifecycle / retention CLI (task-49).
 *
 *   node scripts/data-retention.mjs --dry-run [--state-dir DIR] [--now ISO|ms] [--json]
 *   node scripts/data-retention.mjs --apply   [--state-dir DIR] [--now ISO|ms] [--json] [--no-backup]
 *   node scripts/data-retention.mjs --restore <backupId> [--state-dir DIR]
 *
 * --dry-run is strictly read-only (no backup, no status write, no file changes).
 * --apply backs up all affected files (memory.db via VACUUM INTO) into
 * state/retention-backup/<id>/ first, then writes rollups/gz atomically and only
 * then removes/trims high-frequency detail.  Critical data (orders, trades,
 * fills, notes, strategies, experiences, evolution, lineage, evidence,
 * scenarios, models/contracts, the current forecast run) is never deleted.
 *
 * Manual run for the default state:
 *   node scripts/data-retention.mjs --dry-run        # inspect plan only
 *   node scripts/data-retention.mjs --apply          # backup + apply
 * Recovery:
 *   node scripts/data-retention.mjs --restore <id>   # id printed by --apply
 * Automatic: index.js runs retentionAutoTick() at startup and every 30 min
 * (only when due; D01_RETENTION_AUTO=0 or config.retention.auto=false disables).
 */
import { basename, dirname, join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'

function parseArgs(argv) {
  const out = { dryRun: false, apply: false, restore: null, stateDir: null, now: null, json: false, noBackup: false, policy: null, help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    const next = () => argv[++i]
    if (a === '--dry-run' || a === '--plan') out.dryRun = true
    else if (a === '--apply') out.apply = true
    else if (a === '--restore') out.restore = String(next() ?? '')
    else if (a === '--state-dir') out.stateDir = String(next() ?? '')
    else if (a === '--now') out.now = String(next() ?? '')
    else if (a === '--json') out.json = true
    else if (a === '--no-backup') out.noBackup = true
    else if (a === '--policy') out.policy = String(next() ?? '')
    else if (a === '--help' || a === '-h') out.help = true
    else if (a.startsWith('--')) throw new Error(`unknown option: ${a}`)
    else throw new Error(`unexpected argument: ${a}`)
  }
  if (out.dryRun && out.apply) throw new Error('--dry-run and --apply are mutually exclusive')
  if (!out.apply && !out.restore) out.dryRun = true // default: safe read-only plan
  return out
}

function parseNow(value) {
  if (value == null || value === '') return Date.now()
  const s = String(value).trim()
  if (/^\d+$/.test(s)) { const n = Number(s); return n > 10_000_000_000 ? n : n * 1000 }
  const t = Date.parse(s)
  if (!Number.isFinite(t)) throw new Error(`invalid --now value: ${s}`)
  return t
}

function mb(bytes) { return `${(Number(bytes || 0) / 1048576).toFixed(2)}MB` }

function humanPlan(p) {
  const s = p.summary ?? {}
  const lines = []
  lines.push(`[retention] DRY-RUN state=${p.stateDir} now=${p.nowIso} today=${p.today}`)
  lines.push(`  tiers: hot=${mb(p.inventory?.tiers?.hot)} warm=${mb(p.inventory?.tiers?.warm)} cold=${mb(p.inventory?.tiers?.cold)} archive=${mb(p.inventory?.tiers?.archive)} models=${mb(p.inventory?.tiers?.models)} cache=${mb(p.inventory?.tiers?.cache)} backup=${mb(p.inventory?.tiers?.backup)}`)
  const mem = p.memory
  if (mem?.available) {
    lines.push(`  memory.db: events=${mem.totalEvents ?? '?'} snapshots=${mem.snapshots?.rows ?? 0} rows/${mb(mem.snapshots?.bytes)} (olderThan ${p.policy.snapshotHotHours}h: ${mem.snapshots?.olderThanCutoff ?? 0} rows → archive${mem.snapshots?.olderThanCutoff ? ' & delete' : ''})`)
  } else {
    lines.push(`  memory.db: ${mem?.error ?? 'not found'}`)
  }
  if (p.actions?.execution) lines.push(`  execution.json: archive ${p.actions.execution.events} old events (keep ${p.actions.execution.kept})`)
  if (p.actions?.world) lines.push(`  world-events.json: archive ${p.actions.world.events} old events (keep ${p.actions.world.kept}) — archived, never dropped`)
  if (p.actions?.messages) lines.push(`  messages.json: archive ${p.actions.messages.events} old messages (keep ${p.actions.messages.kept}) — archived, never dropped`)
  if (p.actions?.memory) lines.push(`  memory snapshots → archive/market-snapshots/*.jsonl.gz then delete from DB: ${p.actions.memory.rows} rows, days=${Object.keys(p.actions.memory.days ?? {}).join(',')}`)
  for (const c of p.actions?.compress ?? []) lines.push(`  gzip: ${c.path.replace(p.stateDir + '\\', '').replace(p.stateDir + '/', '')} ${mb(c.bytesBefore)} (older than ${p.policy.warmDays}d)`)
  for (const r of p.actions?.rollups ?? []) lines.push(`  rollup: ${r.day} daily=${r.dailyChanged} hourly=${r.hourlyChanged}`)
  for (const t of p.actions?.ttl ?? []) lines.push(`  TTL drop: ${t.path.replace(p.stateDir + '\\', '').replace(p.stateDir + '/', '')} ${mb(t.bytes)} (${t.reason})`)
  for (const r of p.actions?.dropRollups ?? []) lines.push(`  TTL drop rollup: ${r.day} ${mb(r.bytes)}`)
  for (const l of p.actions?.logs ?? []) lines.push(`  rotate log: ${l.name} ${mb(l.bytes)} → archive + tail ${l.keepTailLines} lines`)
  for (const l of (p.logs ?? []).filter(x => x.protected)) lines.push(`  (protected) ${l.name}: ${mb(l.bytes)} — ${l.reason}`)
  for (const t of p.actions?.budgetTrims ?? []) lines.push(`  budget trim: ${t.path.replace(p.stateDir + '\\', '').replace(p.stateDir + '/', '')} ${mb(t.bytes)} (${t.reason})`)
  lines.push(`  actions=${s.actionCount ?? 0}: compress ${s.compressFiles ?? 0} files/${mb(s.compressBytes)} · rollups ${s.rollups ?? 0} · TTL ${s.ttlFiles ?? 0} files/${mb(s.ttlBytes)} · archived events exec=${s.executionArchive ?? 0} world=${s.worldArchive ?? 0} messages=${s.messagesArchive ?? 0} snapshots=${s.memorySnapshotsArchive ?? 0}`)
  lines.push(`  archive ${mb(s.archiveBytesBefore)} → projected ${mb(s.archiveBytesProjected)} (budget ${mb(s.archiveBudgetBytes)}); estimated sizes (dry-run)`)
  for (const w of p.warnings ?? []) lines.push(`  warning: ${w}`)
  lines.push('  no files were written (dry-run). Re-run with --apply to backup + execute.')
  return lines.join('\n')
}

function humanResult(s) {
  const lines = []
  const sm = s.summary ?? {}
  lines.push(`[retention] APPLY ${s.ok === false ? 'PARTIAL/FAILED' : 'OK'} backup=${s.backup?.id ?? 'none'} elapsed=${s.elapsedMs ?? 0}ms`)
  lines.push(`  archived: execution=${sm.executionArchived ?? 0} world=${sm.worldArchived ?? 0} messages=${sm.messagesArchived ?? 0} memorySnapshots=${sm.memorySnapshotsArchived ?? 0} (deleted ${sm.memorySnapshotsDeleted ?? 0})`)
  lines.push(`  rollups=${sm.rollupsWritten ?? 0} gzip=${sm.compressedFiles ?? 0} files ${mb(sm.compressedBytesBefore)}→${mb(sm.compressedBytesAfter)} ttl=${sm.ttlDroppedFiles ?? 0} files/${mb(sm.ttlDroppedBytes)} logsRotated=${sm.logsRotated ?? 0} budgetTrim=${sm.budgetTrimmedFiles ?? 0}/${mb(sm.budgetTrimmedBytes)}`)
  lines.push(`  archive ${mb(sm.archiveBytesBefore)} → ${mb(sm.archiveBytesAfter)}; tiers hot=${mb(s.tiers?.hot)} warm=${mb(s.tiers?.warm)} cold=${mb(s.tiers?.cold)} archive=${mb(s.tiers?.archive)} backup=${mb(s.tiers?.backup)}`)
  for (const e of s.errors ?? []) lines.push(`  error: ${e}`)
  for (const w of s.warnings ?? []) lines.push(`  warning: ${w}`)
  if (s.backup?.id) lines.push(`  restore: node scripts/data-retention.mjs --restore ${s.backup.id}`)
  return lines.join('\n')
}

async function main(argv = process.argv.slice(2)) {
  let args
  try { args = parseArgs(argv) } catch (error) {
    console.error(`[retention] ${String(error?.message ?? error)}`)
    return 2
  }
  if (args.help) {
    console.log('usage: node scripts/data-retention.mjs --dry-run|--apply|--restore <backupId> [--state-dir DIR] [--now ISO|ms] [--json] [--no-backup] [--policy JSON]')
    return 0
  }
  // paths.js / memory DB read D01_STATE_DIR at import time: set it BEFORE importing retention.
  // --state-dir accepts either the D-01 state root (…/d01-quant, contains state/) or the
  // state directory itself (…/d01-quant/state, contains memory.db/archive).  D01_STATE_DIR
  // is the root; paths.stateDir() = D01_STATE_DIR/state.
  if (args.stateDir) {
    const r = resolve(args.stateDir)
    const looksLikeStateDir = basename(r) === 'state' || ((existsSync(join(r, 'memory.db')) || existsSync(join(r, 'execution.json')) || existsSync(join(r, 'archive'))) && !existsSync(join(r, 'state')))
    process.env.D01_STATE_DIR = looksLikeStateDir ? dirname(r) : r
  }
  // Resolve the actual state directory explicitly (root/state) WITHOUT calling
  // paths.stateDir(), because that triggers the legacy-state migration marker
  // (a write) — dry-run must be strictly read-only even on a brand-new dir.
  const envRoot = (process.env.D01_STATE_DIR ?? '').trim() || join(homedir(), '.dsh', 'd01-quant')
  const statePath = join(envRoot, 'state')
  let mod
  try { mod = await import('../packages/d01-quant/quant/retention.js') } catch (error) {
    console.error(`[retention] cannot load retention module: ${String(error?.message ?? error)}`)
    return 1
  }
  const { planRetention, runRetention, restoreRetentionBackup, listRetentionBackups } = mod
  try {
    if (args.restore) {
      const res = restoreRetentionBackup({ backup: args.restore, stateDir: statePath })
      if (args.json) console.log(JSON.stringify(res))
      else console.log(res.ok ? `[retention] restored ${res.restoredCount} files from backup ${res.backup}${res.errors.length ? ` (errors: ${res.errors.length})` : ''}` : `[retention] restore failed: ${JSON.stringify(res.errors)}`)
      return res.ok ? 0 : 1
    }
    const now = parseNow(args.now)
    let policy = null
    if (args.policy) {
      try { policy = JSON.parse(args.policy) } catch { console.error('[retention] --policy must be JSON'); return 2 }
    }
    if (args.apply) {
      const res = runRetention({ mode: 'apply', now, policy, stateDir: statePath, backup: args.noBackup !== true, log: args.json ? null : (m) => console.error(m) })
      if (args.json) console.log(JSON.stringify(res))
      else console.log(humanResult(res))
      return res.ok === false ? 1 : 0
    }
    const plan = planRetention({ now, policy, stateDir: statePath })
    if (args.json) console.log(JSON.stringify(plan))
    else console.log(humanPlan(plan))
    return 0
  } catch (error) {
    console.error(`[retention] ERROR: ${String(error?.stack ?? error)}`)
    return 1
  }
}

const isMain = (() => { try { return Boolean(process.argv[1]) && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')) } catch { return false } })()
if (isMain) {
  main().then(code => { process.exitCode = Number.isInteger(code) ? code : 0 }).catch(error => { console.error(`[retention] fatal: ${error?.stack ?? error}`); process.exitCode = 1 })
}

export { main, parseArgs, parseNow }
