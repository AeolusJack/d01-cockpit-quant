import { test } from 'node:test'
import assert from 'node:assert'
import {
  CONTROL_MODES,
  LEASE_TTL_MS,
  HEARTBEAT_MS,
  EXTERNAL_MODES,
  initialControl,
  isExternalMode,
  requestControl,
  approve,
  reject,
  heartbeat,
  revoke,
  evaluate,
  reset,
  isExternalActive,
} from '../packages/d01-quant/quant/control.js'

const T0 = 1_000_000_000_000

test('初始控制权是 native、无租约、epoch 0', () => {
  const control = initialControl()
  assert.equal(control.mode, 'native')
  assert.equal(control.lease, null)
  assert.equal(control.fenceEpoch, 0)
  assert.equal(isExternalActive(control), false)
})

test('CONTROL_MODES 覆盖 native 与全部外部模式', () => {
  for (const mode of ['native', 'observe', 'shadow', 'brain_external', 'decision_external', 'full_external', 'paused']) {
    assert.ok(CONTROL_MODES.includes(mode), mode)
  }
  assert.deepEqual(EXTERNAL_MODES, ['observe', 'shadow', 'brain_external', 'decision_external', 'full_external'])
  assert.equal(isExternalMode('full_external'), true)
  assert.equal(isExternalMode('native'), false)
})

test('requestControl 生成 pending 租约并携带必要字段', () => {
  const { ok, lease } = requestControl({ principalId: 'agent-1', scopeKey: 'workspace:main', mode: 'observe', now: T0 })
  assert.equal(ok, true)
  assert.equal(lease.status, 'pending_user_approval')
  assert.equal(lease.principal_id, 'agent-1')
  assert.equal(lease.scope_key, 'workspace:main')
  assert.equal(lease.fence_epoch, 1)
  assert.equal(lease.expires_at, T0 + LEASE_TTL_MS)
  assert.ok(lease.lease_id)
})

test('requestControl 拒绝缺参或非法模式', () => {
  assert.equal(requestControl({ principalId: 'x' }).ok, false)
  assert.equal(requestControl({ scopeKey: 'x' }).ok, false)
  assert.equal(requestControl({ principalId: 'x', scopeKey: 'y', mode: 'native' }).ok, false)
})

test('approve 将 pending 变为 external_active 并刷新过期时间', () => {
  const { lease } = requestControl({ principalId: 'agent-1', scopeKey: 's', mode: 'shadow', now: T0 })
  const control = { mode: 'native', lease, fenceEpoch: 0 }
  const { ok, control: next } = approve(control, { now: T0 + 1000 })
  assert.equal(ok, true)
  assert.equal(next.mode, 'shadow')
  assert.equal(next.lease.status, 'external_active')
  assert.equal(next.lease.expires_at, T0 + 1000 + LEASE_TTL_MS)
  assert.equal(isExternalActive(next), true)
})

test('approve 在无 pending 请求时失败', () => {
  const { ok } = approve(initialControl())
  assert.equal(ok, false)
})

test('reject 回到 native 并推进 epoch', () => {
  const { lease } = requestControl({ principalId: 'a', scopeKey: 's', now: T0 })
  const control = { mode: 'native', lease, fenceEpoch: 0 }
  const { ok, control: next } = reject(control)
  assert.equal(ok, true)
  assert.equal(next.mode, 'native')
  assert.equal(next.lease, null)
  assert.equal(next.fenceEpoch, 1)
})

test('heartbeat 续期活跃租约', () => {
  const { lease } = requestControl({ principalId: 'a', scopeKey: 's', now: T0 })
  const control = { mode: 'observe', lease, fenceEpoch: 1 }
  approve(control, { now: T0 })
  const { ok, control: next } = heartbeat(control, { now: T0 + 20_000 })
  assert.equal(ok, true)
  assert.equal(next.lease.heartbeat_at, T0 + 20_000)
  assert.equal(next.lease.expires_at, T0 + 20_000 + HEARTBEAT_MS)
})

test('heartbeat 对非活跃租约失败', () => {
  assert.equal(heartbeat(initialControl()).ok, false)
})

test('revoke 将活跃租约打入 paused 并推进 epoch', () => {
  const { lease } = requestControl({ principalId: 'a', scopeKey: 's', now: T0 })
  const control = { mode: 'observe', lease, fenceEpoch: 1 }
  approve(control, { now: T0 })
  const { ok, control: next } = revoke(control, { reason: 'user took back control', now: T0 + 1000 })
  assert.equal(ok, true)
  assert.equal(next.mode, 'paused')
  assert.equal(next.lease.status, 'paused')
  assert.equal(next.lease.status_reason, 'user took back control')
  assert.equal(next.fenceEpoch, 2)
  assert.equal(isExternalActive(next), false)
})

test('evaluate 将过期活跃租约降级为 paused', () => {
  const { lease } = requestControl({ principalId: 'a', scopeKey: 's', ttlMs: 1000, now: T0 })
  const control = { mode: 'observe', lease, fenceEpoch: 1 }
  approve(control, { ttlMs: 1000, now: T0 })
  const { ok, control: next, changed } = evaluate(control, { now: T0 + 2000 })
  assert.equal(ok, true)
  assert.equal(changed, true)
  assert.equal(next.mode, 'paused')
  assert.equal(next.lease.status_reason, 'expired')
  assert.equal(next.fenceEpoch, 2)
})

test('evaluate 对未过期租约不改动', () => {
  const { lease } = requestControl({ principalId: 'a', scopeKey: 's', now: T0 })
  const control = { mode: 'observe', lease, fenceEpoch: 1 }
  approve(control, { now: T0 })
  const { ok, control: next, changed } = evaluate(control, { now: T0 + 100 })
  assert.equal(ok, true)
  assert.equal(changed, false)
  assert.equal(next.mode, 'observe')
})

test('reset 将 paused 收回 native 并推进 epoch', () => {
  const control = { mode: 'paused', lease: { status: 'paused' }, fenceEpoch: 3 }
  const { ok, control: next } = reset(control)
  assert.equal(ok, true)
  assert.equal(next.mode, 'native')
  assert.equal(next.lease, null)
  assert.equal(next.fenceEpoch, 4)
})
