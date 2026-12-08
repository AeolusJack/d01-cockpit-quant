/**
 * Regression tests for the runtime single-writer lock (spec 15.1 / 16.4).
 *
 * Locks in: exactly one process owns the state directory, a clean release
 * removes the lock, a crashed holder is stolen via dead-PID or stale-heartbeat
 * detection, and a live, fresh holder is never evicted.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-lock-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const lock = await import('../packages/d01-quant/quant/runtime-lock.js')
const LOCK_FILE = join(ROOT, 'state', 'runtime.lock')

test('acquire creates the lock; release removes it', () => {
  assert.equal(lock.isLockHeld(), false)
  const result = lock.acquireLock()
  assert.equal(result.acquired, true)
  assert.equal(result.stole, false)
  assert.equal(lock.isLockHeld(), true)
  assert.equal(existsSync(LOCK_FILE), true)
  lock.releaseLock()
  assert.equal(lock.isLockHeld(), false)
  assert.equal(existsSync(LOCK_FILE), false)
})

test('lockStatus reports the current holder while held', () => {
  lock.acquireLock()
  const status = lock.lockStatus()
  assert.equal(status.held, true)
  assert.equal(status.pid, process.pid)
  assert.ok(status.boot_id)
  lock.releaseLock()
})

test('re-acquire after release gets a fresh boot id', () => {
  const first = lock.acquireLock()
  const firstBoot = lock.lockStatus().boot_id
  lock.releaseLock()
  const second = lock.acquireLock()
  const secondBoot = lock.lockStatus().boot_id
  assert.notEqual(firstBoot, secondBoot)
  assert.equal(first.stole, false)
  assert.equal(second.stole, false)
  lock.releaseLock()
})

test('steals a lock whose holder PID is dead', () => {
  const child = spawnSync(process.execPath, ['-e', ''])
  const deadPid = child.pid
  writeFileSync(LOCK_FILE, JSON.stringify({
    pid: deadPid, boot_id: 'dead-boot', started_at: Date.now() - 1000, heartbeat_at: Date.now() - 1000,
  }))
  const result = lock.acquireLock()
  assert.equal(result.acquired, true)
  assert.equal(result.stole, true)
  lock.releaseLock()
})

test('steals a lock whose heartbeat is stale even if the PID is alive', () => {
  // process.pid is alive right now, but a heartbeat two minutes old means the
  // holder stopped breathing (PID reuse protection — spec 16.4).
  writeFileSync(LOCK_FILE, JSON.stringify({
    pid: process.pid, boot_id: 'stale-boot', started_at: Date.now() - 120_000, heartbeat_at: Date.now() - 120_000,
  }))
  const result = lock.acquireLock()
  assert.equal(result.acquired, true)
  assert.equal(result.stole, true)
  lock.releaseLock()
})

test('refuses a live holder with a fresh heartbeat', () => {
  writeFileSync(LOCK_FILE, JSON.stringify({
    pid: process.pid, boot_id: 'live-boot', started_at: Date.now(), heartbeat_at: Date.now(),
  }))
  const result = lock.acquireLock()
  assert.equal(result.acquired, false)
  assert.equal(result.stole, false)
  assert.equal(result.holder.pid, process.pid)
  assert.equal(lock.isLockHeld(), false)
  rmSync(LOCK_FILE, { force: true }) // clean up the simulated foreign lock
})

test('a second process cannot steal a stalled writer and an old owner cannot delete its successor', () => {
  lock.acquireLock()
  const owner = lock.lockStatus()
  writeFileSync(LOCK_FILE, JSON.stringify({ ...owner, heartbeat_at: Date.now() - 120000 }))
  const moduleUrl = new URL('../packages/d01-quant/quant/runtime-lock.js', import.meta.url).href
  const contender = spawnSync(process.execPath, ['--input-type=module', '-e',
    'const m = await import(' + JSON.stringify(moduleUrl) + ');process.exit(m.acquireLock().acquired ? 2 : 0)'])
  assert.equal(contender.status, 0)
  writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, boot_id: 'successor' }))
  assert.equal(lock.isLockHeld(), false)
  lock.releaseLock()
  assert.equal(existsSync(LOCK_FILE), true)
  rmSync(LOCK_FILE)
})
