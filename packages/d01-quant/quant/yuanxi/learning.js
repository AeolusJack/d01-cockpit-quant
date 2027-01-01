/**
 * Model registry / training-job facade for the platform.
 *
 * The service owns the lifecycle (champion, challenger, gate, rollback). D-01
 * only reads the registry, asks for a challenger, and relays an explicit
 * operator decision. It never promotes a model automatically on its own.
 */

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export function normalizeModel(raw) {
  if (!raw || typeof raw !== 'object') return null
  const gate = raw.gate && typeof raw.gate === 'object' ? raw.gate : null
  const status = String(raw.status ?? 'unknown')
  const gatePassed = typeof gate?.passed === 'boolean' ? gate.passed : Boolean(raw.bootstrap === true || status === 'active')
  return {
    ...raw,
    version: String(raw.version ?? raw.id ?? ''),
    status,
    created_at: raw.created_at ?? raw.createdAt ?? null,
    parent: raw.parent ?? raw.parent_version ?? null,
    metrics: raw.metrics ?? null,
    gate,
    gatePassed,
    promotable: ['shadow', 'archived'].includes(status) && gatePassed,
  }
}

export function normalizeJob(raw) {
  if (!raw || typeof raw !== 'object') return null
  return {
    ...raw,
    id: String(raw.id ?? raw.job_id ?? ''),
    status: String(raw.status ?? 'unknown'),
    created_at: raw.created_at ?? raw.createdAt ?? null,
    started_at: raw.started_at ?? raw.startedAt ?? null,
    finished_at: raw.finished_at ?? raw.finishedAt ?? null,
  }
}

/**
 * Read everything the UI needs from the model service in one parallel pass.
 * A single failing endpoint degrades only that block; `/health` decides the
 * main online/offline badge.
 */
export async function readServiceSnapshot(client) {
  const at = Date.now()
  const [healthR, modelsR, jobsR, datasetR] = await Promise.allSettled([
    client.health(),
    client.models(),
    client.jobs(),
    client.datasetStats(),
  ])
  const errors = []
  const take = (result, label) => {
    if (result.status === 'fulfilled') return result.value
    errors.push({ block: label, error: String(result.reason?.message ?? result.reason).slice(0, 220) })
    return null
  }
  const health = take(healthR, 'health')
  const modelsPayload = take(modelsR, 'models')
  const jobsPayload = take(jobsR, 'jobs')
  const dataset = take(datasetR, 'dataset')
  const rawModels = Array.isArray(modelsPayload?.versions)
    ? modelsPayload.versions
    : Array.isArray(modelsPayload?.models) ? modelsPayload.models : []
  const models = rawModels.map(normalizeModel).filter(Boolean)
  const rawJobs = Array.isArray(jobsPayload?.jobs) ? jobsPayload.jobs : Array.isArray(jobsPayload) ? jobsPayload : []
  const jobs = rawJobs.map(normalizeJob).filter(Boolean).sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
  const active = modelsPayload?.active ?? modelsPayload?.active_version ?? health?.active_version ?? models.find(model => model.status === 'active')?.version ?? null
  return {
    ok: Boolean(health?.ok),
    at,
    errors,
    health: health ?? null,
    active: active ?? null,
    models,
    jobs,
    dataset: dataset ?? null,
  }
}

export async function startTrainingJob(client, body = {}) {
  const result = await client.startTraining(body)
  return { raw: result, job: normalizeJob(result?.job ?? result) }
}

export async function promoteModelVersion(client, version, reason = 'manual promotion from D-01') {
  if (!version) throw new Error('缺少要晋升的模型版本')
  const result = await client.promote(version, reason)
  return { raw: result, model: normalizeModel(result?.model ?? result?.version ?? null) }
}

export async function rejectModelVersion(client, version, reason = 'rejected from D-01') {
  if (!version) throw new Error('缺少要拒绝的模型版本')
  const result = await client.reject(version, reason)
  return { raw: result, model: normalizeModel(result?.model ?? result?.version ?? null) }
}

export function summarizeModelForStatus(model) {
  return {
    version: model.version,
    status: model.status,
    created_at: model.created_at,
    parent: model.parent,
    gatePassed: model.gatePassed,
    promotable: model.promotable,
    metrics: model.metrics,
    gate: model.gate,
    bootstrap: model.bootstrap === true,
    samples: finite(model.training?.samples ?? model.samples),
  }
}
