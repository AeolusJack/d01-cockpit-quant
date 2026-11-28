// Agent Control Plane — orchestrates the lease state machine (control.js),
// the canonical payload contracts (providers.js) and the SQLite persistence
// layer (agent-db.js) into one durable, auditable control plane (spec 14 /
// 17). It is what the MCP write tools and the native UI share, so every
// control transition, snapshot, brain report and decision is validated,
// persisted and audited in one place.
//
//   requestControl → approve → external_active ⇄ paused → reset → native
//
// Hard rules enforced here:
//   * a decision can never target the live environment (paper|replay only);
//   * model self-reported confidence never grants risk capacity (riskGate);
//   * every mutation is appended to the audit log and persisted before return.

import { randomUUID } from 'node:crypto'

import {
  requestControl, approve, reject, heartbeat, revoke, evaluate, reset,
  isExternalActive,
} from './control.js'
import {
  validateSnapshot, validateBrainReport, validateDecisionProposal, riskGate,
} from './providers.js'
import {
  getControl, clearControl, upsertControl,
  insertSnapshot, listSnapshots,
  insertReport, insertDecision, getDecision, listDecisions,
  insertTask, updateTask, getTask, listTasks, claimTask,
  insertJob, updateJob, getJob, listJobs, cancelJob,
  addAudit, listAudit,
} from './agent-db.js'

export const SCOPE_DEFAULT = 'default'

export function createControlPlane({ db, now = () => Date.now(), scopeKey = SCOPE_DEFAULT } = {}) {
  if (!db) throw new Error('createControlPlane: db is required')

  // Hydrate persisted control; reconcile any lease that expired while offline.
  let control = { mode: 'native', lease: null, fenceEpoch: 0 }
  const persisted = getControl(db, scopeKey)
  if (persisted) {
    const status = persisted.status ?? 'paused'
    const mode = status === 'external_active'
      ? (persisted.mode ?? 'paused')
      : (status === 'paused' ? 'paused' : 'native')
    control = { mode, lease: persisted, fenceEpoch: persisted.fence_epoch ?? 0 }
    const ev = evaluate(control, { now: now() })
    if (ev.changed) {
      control = ev.control
      upsertControl(db, control.lease)
      addAudit(db, { action: 'control_expired', principal_id: control.lease?.principal_id ?? null, scope_key: scopeKey })
    }
  }

  const status = () => ({
    mode: control.mode,
    fenceEpoch: control.fenceEpoch,
    lease: control.lease,
    isExternalActive: isExternalActive(control),
  })

  const audit = (action, detail) => addAudit(db, {
    action,
    principal_id: control.lease?.principal_id ?? null,
    scope_key: scopeKey,
    detail,
  })

  return {
    scopeKey,
    status,

    requestControl({ principalId, mode = 'observe', bootId = randomUUID() } = {}) {
      if (!principalId) return { ok: false, error: 'principalId 必填' }
      const res = requestControl({ principalId, scopeKey, mode, bootId, now: now() })
      if (!res.ok) return res
      control = { mode: 'native', lease: res.lease, fenceEpoch: (control.fenceEpoch ?? 0) + 1 }
      upsertControl(db, control.lease)
      audit('request_control', { mode, principalId })
      return { ok: true, control: status(), lease: control.lease }
    },

    approve() {
      const res = approve(control, { now: now() })
      if (!res.ok) return res
      control = res.control
      upsertControl(db, control.lease)
      audit('approve_control')
      return { ok: true, control: status() }
    },

    reject() {
      const res = reject(control)
      if (!res.ok) return res
      control = res.control
      clearControl(db, scopeKey)
      audit('reject_control')
      return { ok: true, control: status() }
    },

    renew() {
      const res = heartbeat(control, { now: now() })
      if (!res.ok) return res
      control = res.control
      upsertControl(db, control.lease)
      audit('renew_control')
      return { ok: true, control: status() }
    },

    release({ reason = 'released' } = {}) {
      const res = revoke(control, { reason, now: now() })
      if (!res.ok) return res
      control = res.control
      upsertControl(db, control.lease)
      audit('release_control', { reason })
      return { ok: true, control: status() }
    },

    reset() {
      const res = reset(control)
      control = res.control
      clearControl(db, scopeKey)
      audit('reset_control')
      return { ok: true, control: status() }
    },

    evaluateNow() {
      const res = evaluate(control, { now: now() })
      if (res.changed) {
        control = res.control
        upsertControl(db, control.lease)
        audit('control_expired')
      }
      return { ok: true, control: status(), changed: res.changed }
    },

    recordSnapshot(snapshot) {
      const v = validateSnapshot(snapshot)
      if (!v.ok) return v
      insertSnapshot(db, snapshot)
      return { ok: true, snapshot }
    },

    latestSnapshot() {
      return listSnapshots(db, { limit: 1 })[0] ?? null
    },

    snapshotHistory({ limit = 50 } = {}) {
      return listSnapshots(db, { limit })
    },

    submitBrainReport(report) {
      const v = validateBrainReport(report)
      if (!v.ok) return v
      insertReport(db, report)
      audit('submit_brain_report', { report_id: report.report_id })
      return { ok: true, report }
    },

    submitDecision(proposal) {
      const v = validateDecisionProposal(proposal)
      if (!v.ok) return v
      const gate = riskGate(proposal, { now: now() })
      if (!gate.ok) return gate
      insertDecision(db, proposal)
      audit('submit_decision', { decision_id: proposal.proposal_id ?? proposal.decision_id, intent: proposal.intent })
      return { ok: true, decision: proposal }
    },

    getDecision(decisionId) {
      const decision = getDecision(db, decisionId)
      return decision ? { ok: true, decision } : { ok: false, error: `决策不存在: ${decisionId}` }
    },

    listDecisions({ limit = 50 } = {}) {
      return { ok: true, decisions: listDecisions(db, { limit }) }
    },

    submitTask(task) {
      insertTask(db, task)
      audit('submit_task', { task_id: task.task_id, capability: task.capability })
      return { ok: true, task: getTask(db, task.task_id) }
    },

    claimTask(taskId, principalId) {
      if (!taskId || !principalId) return { ok: false, error: 'taskId 与 principalId 必填' }
      const claimed = claimTask(db, taskId, principalId)
      if (!claimed) return { ok: false, error: `任务不可认领: ${taskId}` }
      audit('claim_task', { task_id: taskId, principal_id: principalId })
      return { ok: true, task: claimed }
    },

    getTask(taskId) {
      return { ok: true, task: getTask(db, taskId) }
    },

    listTasks({ status = null, limit = 50 } = {}) {
      return { ok: true, tasks: listTasks(db, { status, limit }) }
    },

    submitJob(job) {
      insertJob(db, job)
      audit('submit_job', { job_id: job.job_id, kind: job.kind })
      return { ok: true, job: getJob(db, job.job_id) }
    },

    getJob(jobId) {
      return { ok: true, job: getJob(db, jobId) }
    },

    listJobs({ status = null, limit = 50 } = {}) {
      return { ok: true, jobs: listJobs(db, { status, limit }) }
    },

    cancelJob(jobId) {
      const cancelled = cancelJob(db, jobId)
      if (!cancelled) return { ok: false, error: `作业不可取消: ${jobId}` }
      audit('cancel_job', { job_id: jobId })
      return { ok: true, job: cancelled }
    },

    auditLog({ limit = 100 } = {}) {
      return listAudit(db, { limit })
    },
  }
}
