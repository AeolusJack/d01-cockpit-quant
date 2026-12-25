/**
 * HTTP client for the external YUANSHI model service.
 *
 * The service is a separate Python process: the platform sends structured
 * observations and receives forecasts / training-job state. It never receives
 * exchange credentials or order instructions. Keep this module boring: one
 * JSON request per call, an explicit timeout, and errors that say what failed
 * without ever echoing a token.
 */

export const DEFAULT_YUANXI_BASE_URL = 'http://127.0.0.1:8787'

export class YuanxiClientError extends Error {
  constructor(message, { status = null, code = null, details = null } = {}) {
    super(message)
    this.name = 'YuanxiClientError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export function normalizeBaseUrl(raw) {
  const value = String(raw ?? '').trim() || DEFAULT_YUANXI_BASE_URL
  let url
  try {
    url = new URL(value)
  } catch {
    throw new YuanxiClientError(`YUANSHI 服务地址无效：${value}`)
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new YuanxiClientError('YUANSHI 服务地址必须是 http:// 或 https://')
  }
  return url.toString().replace(/\/+$/, '')
}

function abortError(timeoutMs) {
  const error = new Error(`YUANSHI 服务请求超时（${timeoutMs}ms）`)
  error.name = 'YuanxiTimeoutError'
  return error
}

function errorFromPayload(status, payload, text) {
  const body = payload && typeof payload === 'object' ? payload : null
  const detail = body?.error ?? body?.message ?? String(text ?? '').slice(0, 200)
  const message = `YUANSHI 服务返回 ${status}${detail ? `：${detail}` : ''}`
  return new YuanxiClientError(message, {
    status,
    code: body?.code ?? null,
    details: body?.details ?? null,
  })
}

export function createYuanxiClient({
  baseUrl = DEFAULT_YUANXI_BASE_URL,
  token = null,
  timeoutMs = 7000,
  fetchImpl = globalThis.fetch,
} = {}) {
  const base = normalizeBaseUrl(baseUrl)
  const timeout = Math.max(500, Math.min(120000, Number(timeoutMs) || 7000))
  if (typeof fetchImpl !== 'function') throw new YuanxiClientError('当前运行环境不支持 fetch')

  async function request(path, { method = 'GET', body, timeoutMs: overrideMs, headers = {} } = {}) {
    const ms = Math.max(500, Math.min(120000, Number(overrideMs) || timeout))
    const url = `${base}${path.startsWith('/') ? path : `/${path}`}`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), ms)
    let response
    let text = ''
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(token ? { 'x-yuanshi-token': String(token) } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      text = await response.text()
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || controller.signal.aborted) {
        throw abortError(ms)
      }
      throw new YuanxiClientError(`无法连接 YUANSHI 服务（${base}）：${String(error?.message ?? error).slice(0, 180)}`)
    } finally {
      clearTimeout(timer)
    }

    let payload = null
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      if (!response.ok) throw errorFromPayload(response.status, null, text)
      throw new YuanxiClientError(`YUANSHI 服务返回了非 JSON 响应（${response.status}）`, { status: response.status })
    }
    if (!response.ok) throw errorFromPayload(response.status, payload, text)
    if (payload && payload.ok === false) {
      throw new YuanxiClientError(`YUANSHI 拒绝请求：${payload.error ?? 'unknown error'}`, {
        status: response.status,
        code: payload.code ?? null,
        details: payload.details ?? null,
      })
    }
    return payload
  }

  return {
    baseUrl: base,
    timeoutMs: timeout,
    request,
    health: () => request('/health'),
    models: () => request('/v1/models'),
    model: version => request(`/v1/models/${encodeURIComponent(version)}`),
    forecast: packet => request('/v1/forecasts', { method: 'POST', body: packet }),
    predictions: ({ status = 'open', limit = 200 } = {}) => {
      const query = new URLSearchParams({ status: String(status), limit: String(Math.max(1, Math.min(1000, Number(limit) || 200))) })
      return request(`/v1/predictions?${query}`)
    },
    outcomes: outcomes => request('/v1/outcomes', { method: 'POST', body: { outcomes } }),
    datasetStats: () => request('/v1/dataset/stats'),
    jobs: () => request('/v1/training/jobs'),
    job: id => request(`/v1/training/jobs/${encodeURIComponent(id)}`),
    startTraining: (body = {}) => request('/v1/training/jobs', { method: 'POST', body }),
    promote: (version, reason = 'manual promotion from D-01') =>
      request(`/v1/models/${encodeURIComponent(version)}/promote`, { method: 'POST', body: { reason } }),
    reject: (version, reason = 'rejected from D-01') =>
      request(`/v1/models/${encodeURIComponent(version)}/reject`, { method: 'POST', body: { reason } }),
    // Multi-timeframe model family (YUANSHI-MTF). Training is synchronous on
    // the service and can take tens of seconds, so it gets a longer timeout.
    mtfModels: () => request('/v1/mtf/models'),
    mtfTrain: (body, { timeoutMs: trainTimeoutMs = 300000 } = {}) =>
      request('/v1/mtf/train', { method: 'POST', body, timeoutMs: trainTimeoutMs }),
    mtfForecast: (body, { timeoutMs: forecastTimeoutMs = 30000 } = {}) =>
      request('/v1/mtf/forecast', { method: 'POST', body, timeoutMs: forecastTimeoutMs }),
    mtfActivate: (version, reason = 'activated from D-01') =>
      request(`/v1/mtf/models/${encodeURIComponent(version)}/activate`, { method: 'POST', body: { reason } }),
    // Parameter-conditioned unified model (one weight set for all timeframes
    // and horizons). Training sends all profiles in one request and may take a
    // few minutes on CPU, so it gets a longer timeout than forecasts.
    unifiedModels: () => request('/v1/unified/models'),
    unifiedTrain: (body, { timeoutMs: trainTimeoutMs = 900000 } = {}) =>
      request('/v1/unified/train', { method: 'POST', body, timeoutMs: trainTimeoutMs }),
    unifiedForecast: (body, { timeoutMs: forecastTimeoutMs = 30000 } = {}) =>
      request('/v1/unified/forecast', { method: 'POST', body, timeoutMs: forecastTimeoutMs }),
    unifiedActivate: (version, reason = 'activated from D-01') =>
      request(`/v1/unified/models/${encodeURIComponent(version)}/activate`, { method: 'POST', body: { reason } }),
  }
}
