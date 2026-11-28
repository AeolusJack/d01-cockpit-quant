/**
 * Runtime single-writer lock — spec 15.1 / 16.4 (RECOVERY).
 *
 * Exactly one D-01 process may own the state directory at a time. The lock is
 * a file created with O_EXCL (atomic create-if-absent); the holder records its
 * PID, a boot id and a rolling heartbeat. A crashed holder is detected two
 * ways, so that neither failure below blocks a healthy restart forever:
 *
 *  - its PID is no longer alive, or
 *  - its heartbeat is stale (covers PID reuse after a crash).
 *
 * Clean shutdown removes the lock; a crash leaves a stale lock that the next
 * healthy process steals. This is advisory-but-real: the session loop refuses
 * to mutate while another live holder owns the lock.
 */
import { openSync, writeFileSync, closeSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { stateDir } from './paths.js'

const LOCK_FILE = join(stateDir(), 'runtime.lock')
const HEARTBEAT_MS = 10_000
const STALE_MS = 60_000   // a holder that hasn't heartbeated in 60s is dead

let held = false
let heartbeat = null
let bootId = null

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0) // signal 0: existence probe only
    return true
  } catch (error) {
    return error?.code === 'EPERM' // exists but we can't signal it → still alive
  }
}

function readLock() {
  try {
    const parsed = JSON.parse(readFileSync(LOCK_FILE, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function writePayload(stoleStale = false) {
  const payload = {
    pid: process.pid,
    boot_id: bootId,
    started_at: Date.now(),
    heartbeat_at: Date.now(),
    host: process.env.DSH_PROFILE_ID ?? null,
  }
  if (stoleStale) payload.stole_stale = true
  writeFileSync(LOCK_FILE, JSON.stringify(payload))
}

function isStale(lock) {
  if (!lock) return true
  const last = Number(lock.heartbeat_at ?? lock.started_at ?? 0)
  return !pidAlive(Number(lock.pid)) || Date.now() - last > STALE_MS
}

function startHeartbeat() {
  heartbeat = setInterval(() => {
    try { writePayload() } catch { /* best effort */ }
  }, HEARTBEAT_MS)
  heartbeat.unref?.()
}

/**
 * Acquire the state-directory lock.
 *
 * @returns {{ acquired: true, stole: boolean } | { acquired: false, holder: object|null }}
 */
export function acquireLock() {
  if (held) return { acquired: true, stole: false }
  bootId = randomUUID()

  const tryCreate = (stoleStale) => {
    try {
      const fd = openSync(LOCK_FILE, 'wx') // O_EXCL: fail if it already exists
      closeSync(fd)
      held = true
      writePayload(stoleStale)
      startHeartbeat()
      return { acquired: true, stole: stoleStale }
    } catch (error) {
      if (error?.code === 'EEXIST') return null
      throw error
    }
  }

  const first = tryCreate(false)
  if (first) return first

  const lock = readLock()
  if (!isStale(lock)) {
    return { acquired: false, stole: false, holder: lock }
  }

  // Steal the stale lock and retry exactly once.
  rmSync(LOCK_FILE, { force: true })
  const second = tryCreate(true)
  if (second) return second
  // Raced with another process that stole it first — they own it now.
  return { acquired: false, stole: false, holder: readLock() }
}

export function releaseLock() {
  if (heartbeat) { clearInterval(heartbeat); heartbeat = null }
  if (held) {
    try { rmSync(LOCK_FILE, { force: true }) } catch { /* ignore */ }
    held = false
  }
  bootId = null
}

export function isLockHeld() {
  return held
}

export function lockStatus() {
  if (held) return { held: true, pid: process.pid, boot_id: bootId }
  const lock = readLock()
  return { held: false, holder: lock ?? null, stale: lock ? isStale(lock) : null }
}
