// Agent Control Plane — lease state machine (spec 14.5, P1 foundation).
//
// Pure, deterministic module: no SQLite, no timers, no I/O. It models who holds
// control of the local quant engine and how control moves between the human
// (native) and an external agent (observe/shadow/brain_external/…), so the
// higher layers (MCP tools, ControlPlane persistence) share one contract.
//
// State machine:
//   native → pending_user_approval → external_active ⇄ paused → native
//   (expired / revoked / unhealthy all land in paused, then reset back to native)

import { randomUUID } from 'node:crypto'

export const CONTROL_MODES = [
  'native',
  'observe',
  'shadow',
  'brain_external',
  'decision_external',
  'full_external',
  'paused',
]

export const LEASE_TTL_MS = 90_000 // initial lease lifetime
export const HEARTBEAT_MS = 30_000 // heartbeat cadence
export const EXTERNAL_MODES = ['observe', 'shadow', 'brain_external', 'decision_external', 'full_external']

export function initialControl() {
  return { mode: 'native', lease: null, fenceEpoch: 0 }
}

export function isExternalMode(mode) {
  return EXTERNAL_MODES.includes(mode)
}

/**
 * An external principal asks for control. Returns a pending lease; the human
 * must approve it before any external mode becomes active.
 */
export function requestControl({ principalId, scopeKey, mode = 'observe', bootId, ttlMs = LEASE_TTL_MS, now = Date.now() } = {}) {
  if (!principalId || !scopeKey) return { ok: false, error: 'principal_id 与 scope_key 必填' }
  if (!isExternalMode(mode)) return { ok: false, error: `外部接管模式非法: ${mode}` }
  const lease = {
    lease_id: randomUUID(),
    principal_id: principalId,
    scope_key: scopeKey,
    mode,
    fence_epoch: 1,
    boot_id: bootId ?? randomUUID(),
    issued_at: now,
    expires_at: now + ttlMs,
    heartbeat_at: now,
    status: 'pending_user_approval',
    status_reason: null,
    revoked_at: null,
  }
  return { ok: true, lease }
}

/** Human approves the pending lease; it becomes active with a fresh lifetime. */
export function approve(control, { ttlMs = LEASE_TTL_MS, now = Date.now() } = {}) {
  const lease = control.lease
  if (!lease || lease.status !== 'pending_user_approval') {
    return { ok: false, error: '没有待批准的接管请求', control }
  }
  lease.status = 'external_active'
  lease.expires_at = now + ttlMs
  lease.heartbeat_at = now
  const next = { mode: lease.mode, lease, fenceEpoch: lease.fence_epoch }
  return { ok: true, control: next }
}

/** Human rejects the pending lease; control stays native and the epoch advances. */
export function reject(control) {
  const lease = control.lease
  if (!lease || lease.status !== 'pending_user_approval') {
    return { ok: false, error: '没有待批准的接管请求', control }
  }
  const next = { mode: 'native', lease: null, fenceEpoch: (control.fenceEpoch ?? 0) + 1 }
  return { ok: true, control: next }
}

/** Active lease sends a heartbeat; extends expiry. Only valid while active. */
export function heartbeat(control, { now = Date.now() } = {}) {
  const lease = control.lease
  if (!lease || lease.status !== 'external_active') {
    return { ok: false, error: '当前没有活跃的接管租约', control }
  }
  lease.heartbeat_at = now
  lease.expires_at = now + HEARTBEAT_MS
  return { ok: true, control: { mode: lease.mode, lease, fenceEpoch: lease.fence_epoch } }
}

/** Human revokes control; the agent is fenced out and lands in paused. */
export function revoke(control, { reason = 'revoked', now = Date.now() } = {}) {
  const lease = control.lease
  if (!lease || lease.status !== 'external_active') {
    return { ok: false, error: '没有活跃的接管租约可撤销', control }
  }
  lease.status = 'paused'
  lease.status_reason = reason
  lease.revoked_at = now
  const next = { mode: 'paused', lease, fenceEpoch: (control.fenceEpoch ?? 0) + 1 }
  return { ok: true, control: next }
}

/** Expired/unhealthy active leases decay to paused; the epoch advances. */
export function evaluate(control, { now = Date.now() } = {}) {
  const lease = control.lease
  if (lease && lease.status === 'external_active' && now > lease.expires_at) {
    lease.status = 'paused'
    lease.status_reason = 'expired'
    lease.revoked_at = now
    return { ok: true, control: { mode: 'paused', lease, fenceEpoch: (control.fenceEpoch ?? 0) + 1 }, changed: true }
  }
  return { ok: true, control, changed: false }
}

/** Paused lease is reset; control returns to native with a fresh epoch. */
export function reset(control) {
  const next = { mode: 'native', lease: null, fenceEpoch: (control.fenceEpoch ?? 0) + 1 }
  return { ok: true, control: next }
}

/** Whether an external agent currently holds active control. */
export function isExternalActive(control) {
  return Boolean(control.lease && control.lease.status === 'external_active' && isExternalMode(control.mode))
}
