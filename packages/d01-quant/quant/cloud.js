/**
 * Portable cloud archive for the data a new machine actually needs.
 *
 * The live database is large (market snapshots dominate). This module builds a
 * compact copy that keeps experience, decisions, reviews, training results and
 * notes, drops raw tape/lineage, writes a monthly snapshot plus `latest/`, and
 * lets the user commit/push that folder with the system git. API keys and the
 * exchange config are never copied.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { basename, join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createGunzip, createGzip } from 'node:zlib'
import { createReadStream, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { stateDir } from './paths.js'

const FORMAT = 'd01-cockpit-data'
const FORMAT_VERSION = 1
const JSON_FILES = [
  'autotrain.json', 'paper.json', 'session.json', 'execution.json', 'messages.json',
  'world-events.json', 'world-scenarios.json', 'world-inbox.json',
  'strategy-traces.json', 'strategy-profiles.json', 'last-snapshot.json',
]
const EXCLUDED_EVENT_TYPES = ['market.snapshot', 'core.guard']

export const CLOUD_DEFAULTS = {
  repoPath: join(homedir(), 'D01-Cloud'),
  remote: '',
  auto: false,
  lastExportAt: null,
  lastSnapshot: null,
  lastCommit: null,
  lastError: null,
}

const stateDirPath = stateDir()

function nowIso() {
  return new Date().toISOString()
}

function monthKey(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit' }).format(date)
}

function dateKey(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(file)
      .on('data', chunk => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })
}

function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) walk(full, base, out)
    else out.push(relative(base, full))
  }
  return out
}

function sqlQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function git(cwd, args, allowFail = false) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (error) {
    if (allowFail) return null
    const stderr = error?.stderr ? String(error.stderr).trim() : ''
    throw new Error(`git ${args[0]} 失败：${stderr || error.message}`)
  }
}

function ensureRepo(repoPath, remote) {
  mkdirSync(repoPath, { recursive: true })
  if (!existsSync(join(repoPath, '.git'))) {
    git(repoPath, ['init'])
    git(repoPath, ['checkout', '-B', 'main'])
    git(repoPath, ['config', 'user.name', 'D-01 Cockpit'])
    git(repoPath, ['config', 'user.email', 'd01@localhost'])
  }
  if (!existsSync(join(repoPath, 'README.md'))) {
    writeFileSync(join(repoPath, 'README.md'), [
      '# D-01 Cockpit 数据仓库',
      '',
      '这是 D-01 Cockpit 的私有数据归档，不是代码仓库。',
      '',
      '- `latest/`：最近一次导出的紧凑数据库、归档和 JSON；',
      '- `snapshots/YYYY-MM/`：按月的不可变快照；',
      '- 不包含 Exchange API Key、`config.json` 或 `blockbeats-key.json`。',
      '',
      '新电脑恢复：关闭应用后运行 `node scripts/restore-data.mjs --repo <此目录>`。',
      '',
    ].join('\n'), 'utf8')
  }
  if (remote) {
    const current = git(repoPath, ['remote', 'get-url', 'origin'], true)
    if (!current) git(repoPath, ['remote', 'add', 'origin', remote])
    else if (current !== remote) git(repoPath, ['remote', 'set-url', 'origin', remote])
  }
}

async function buildCompactDb(target) {
  const src = join(stateDirPath, 'memory.db')
  if (!existsSync(src)) throw new Error('找不到 memory.db')
  const temp = join(stateDirPath, `.cloud-${process.pid}-${Date.now()}.db`)
  const db = new DatabaseSync(src)
  try {
    db.exec(`VACUUM INTO ${sqlQuote(temp)}`)
  } finally {
    db.close()
  }
  const compact = new DatabaseSync(temp)
  try {
    compact.exec(`DELETE FROM memory_events WHERE type IN (${EXCLUDED_EVENT_TYPES.map(sqlQuote).join(',')})`)
    compact.exec('DELETE FROM memory_lineage')
    compact.exec('VACUUM')
    compact.close()
    await pipeline(createReadStream(temp), createGzip({ level: 9 }), createWriteStream(target))
  } finally {
    try { compact.close() } catch { /* already closed */ }
    rmSync(temp, { force: true })
  }
}

async function buildArchive(target) {
  const archive = join(stateDirPath, 'archive')
  if (!existsSync(archive)) return
  execFileSync('tar', ['-czf', target, '-C', stateDirPath, 'archive'], { stdio: ['ignore', 'ignore', 'pipe'] })
}

async function manifestFor(dir, extra) {
  const files = walk(dir).sort().map(path => {
    const full = join(dir, path)
    return { path, bytes: statSync(full).size, sha256: null }
  })
  for (const file of files) file.sha256 = await sha256(join(dir, file.path))
  return {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    generatedAt: nowIso(),
    files,
    excludedSecrets: ['config.json', 'blockbeats-key.json', 'runtime.lock', '*.db-wal', '*.db-shm'],
    ...extra,
  }
}

export async function cloudStatus(cloud = CLOUD_DEFAULTS) {
  const repoPath = cloud.repoPath || CLOUD_DEFAULTS.repoPath
  const exists = existsSync(repoPath)
  const snapshotDir = join(repoPath, 'snapshots')
  const snapshots = exists && existsSync(snapshotDir)
    ? readdirSync(snapshotDir).filter(name => /^\d{4}-\d{2}$/.test(name)).sort().reverse()
    : []
  const latestManifest = join(repoPath, 'latest', 'manifest.json')
  let latest = null
  if (existsSync(latestManifest)) {
    try { latest = JSON.parse(readFileSync(latestManifest, 'utf8')) } catch { latest = null }
  }
  return {
    configured: Boolean(cloud.repoPath),
    repoPath,
    remote: cloud.remote || (exists ? git(repoPath, ['remote', 'get-url', 'origin'], true) : null),
    auto: Boolean(cloud.auto),
    snapshots,
    latest,
    lastExportAt: cloud.lastExportAt ?? latest?.exportedAt ?? null,
    lastSnapshot: cloud.lastSnapshot ?? snapshots[0] ?? null,
    lastCommit: cloud.lastCommit ?? null,
    lastError: cloud.lastError ?? null,
    hasGit: existsSync(join(repoPath, '.git')),
  }
}

/**
 * Export the portable data. Always refreshes `latest/`; creates (or, with
 * force, replaces) this month's snapshot. Commit/push is opt-in.
 */
export async function exportCloud(cloud, { click = 'manual', force = false, push = false, version = null } = {}) {
  const repoPath = cloud.repoPath || CLOUD_DEFAULTS.repoPath
  ensureRepo(repoPath, cloud.remote)
  const month = monthKey()
  const latestDir = join(repoPath, 'latest')
  const snapshotDir = join(repoPath, 'snapshots', month)
  rmSync(latestDir, { recursive: true, force: true })
  mkdirSync(latestDir, { recursive: true })

  const db = join(latestDir, 'memory.db.gz')
  const archive = join(latestDir, 'archive.tar.gz')
  await buildCompactDb(db)
  await buildArchive(archive)

  for (const name of JSON_FILES) {
    const src = join(stateDirPath, name)
    if (existsSync(src)) copyFileSync(src, join(latestDir, name))
  }

  const counts = {
    events: 0,
    experiences: 0,
    notes: 0,
    files: 0,
  }
  try {
    const src = new DatabaseSync(join(stateDirPath, 'memory.db'))
    counts.events = src.prepare('SELECT COUNT(*) c FROM memory_events').get().c
    counts.experiences = src.prepare('SELECT COUNT(*) c FROM memory_experiences').get().c
    src.close()
  } catch { /* optional */ }
  try {
    const noteDir = join(stateDirPath, 'archive', 'notes')
    if (existsSync(noteDir)) {
      const noteFiles = readdirSync(noteDir).filter(name => name.endsWith('.jsonl'))
      counts.files = noteFiles.length
      counts.notes = noteFiles.reduce((sum, name) => sum + readFileSync(join(noteDir, name), 'utf8').split('\n').filter(Boolean).length, 0)
    }
  } catch { /* optional */ }

  const manifest = await manifestFor(latestDir, {
    appVersion: version,
    machine: platform(),
    month,
    click,
    counts,
    dbMode: 'compact:drop market.snapshot/core.guard/lineage',
  })
  writeFileSync(join(latestDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')

  let createdSnapshot = false
  if (!existsSync(snapshotDir) || force) {
    rmSync(snapshotDir, { recursive: true, force: true })
    mkdirSync(snapshotDir, { recursive: true })
    cpSync(latestDir, snapshotDir, { recursive: true })
    // The snapshot is the immutable monthly copy; its manifest records the month.
    const snapManifest = JSON.parse(readFileSync(join(snapshotDir, 'manifest.json'), 'utf8'))
    snapManifest.month = month
    snapManifest.click = click
    writeFileSync(join(snapshotDir, 'manifest.json'), JSON.stringify(snapManifest, null, 2), 'utf8')
    createdSnapshot = true
  }

  let commit = null
  let pushError = null
  try {
    git(repoPath, ['add', '-A'])
    const status = git(repoPath, ['status', '--porcelain'])
    if (status) {
      git(repoPath, ['commit', '-m', `data: ${createdSnapshot ? `snapshot ${month}` : `latest ${dateKey()}`}${version ? ` (${version})` : ''}`])
      commit = git(repoPath, ['rev-parse', '--short', 'HEAD'])
    }
    if (createdSnapshot) {
      try {
        const snapshotCommit = git(repoPath, ['log', '--format=%H', '-1', '--', `snapshots/${month}`])
        if (snapshotCommit) git(repoPath, ['tag', '-f', `data-${month}`, snapshotCommit, '-m', `D-01 data snapshot ${month}`])
      } catch { /* tag is optional */ }
    }
    if (push && cloud.remote) {
      try {
        git(repoPath, ['push', '-u', 'origin', 'main'])
        if (createdSnapshot) git(repoPath, ['push', '--tags'])
      } catch (error) {
        pushError = String(error.message)
      }
    }
  } catch (error) {
    pushError = error.message
  }

  return {
    ok: !pushError,
    repoPath,
    month,
    createdSnapshot,
    commit,
    pushed: Boolean(push && cloud.remote && !pushError),
    pushError,
    latest: manifest,
    snapshotDir,
    manifest,
  }
}

/** Restore a snapshot into the live state directory. The caller must stop the app/engine first. */
export async function restoreCloud({ repoPath, snapshot = 'latest' } = {}) {
  const source = snapshot === 'latest'
    ? join(repoPath, 'latest')
    : join(repoPath, 'snapshots', snapshot)
  const manifestPath = join(source, 'manifest.json')
  if (!existsSync(manifestPath)) throw new Error(`找不到快照清单：${manifestPath}`)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (manifest.format !== FORMAT) throw new Error('这不是 D-01 数据快照')
  const backup = join(stateDirPath, '..', `restore-backup-${Date.now()}`)
  mkdirSync(backup, { recursive: true })
  for (const name of ['memory.db', 'memory.db-wal', 'memory.db-shm', 'archive', ...JSON_FILES]) {
    const src = join(stateDirPath, name)
    if (existsSync(src)) cpSync(src, join(backup, name), { recursive: true })
  }
  const db = join(source, 'memory.db.gz')
  if (!existsSync(db)) throw new Error('快照缺少 memory.db.gz')
  rmSync(join(stateDirPath, 'memory.db-wal'), { force: true })
  rmSync(join(stateDirPath, 'memory.db-shm'), { force: true })
  await pipeline(createReadStream(db), createGunzip(), createWriteStream(join(stateDirPath, 'memory.db')))
  const archive = join(source, 'archive.tar.gz')
  if (existsSync(archive)) execFileSync('tar', ['-xzf', archive, '-C', stateDirPath], { stdio: ['ignore', 'ignore', 'pipe'] })
  for (const name of JSON_FILES) {
    const src = join(source, name)
    if (existsSync(src)) copyFileSync(src, join(stateDirPath, name))
  }
  return { restored: true, source, backup, manifest }
}

export async function autoExportIfDue(cloud, version) {
  if (!cloud?.auto || !cloud.repoPath) return null
  const status = await cloudStatus(cloud)
  const month = monthKey()
  if (status.snapshots.includes(month)) return null
  return exportCloud(cloud, { click: 'auto', version })
}
