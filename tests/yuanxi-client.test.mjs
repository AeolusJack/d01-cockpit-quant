/**
 * YUANSHI HTTP client contract: auth header, JSON shape, error propagation and
 * timeouts. Uses an injected fetch; no Python service is needed here.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createYuanxiClient, normalizeBaseUrl, YuanxiClientError } from '../packages/d01-quant/quant/yuanxi/client.js'

function response(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  }
}

test('normalizes base URLs and rejects non-http schemes', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:8787/'), 'http://127.0.0.1:8787')
  assert.equal(normalizeBaseUrl('http://localhost:8787/api/'), 'http://localhost:8787/api')
  assert.throws(() => normalizeBaseUrl('file:///etc/passwd'), /http/)
  assert.throws(() => normalizeBaseUrl('not a url'), /无效/)
})

test('sends token, JSON body and parses forecast responses', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : null })
    return response(200, { ok: true, forecast: { prediction_id: 'pred_1', model_version: 'v1', entry_ms: 1, size: 0.1 } })
  }
  const client = createYuanxiClient({ baseUrl: 'http://127.0.0.1:8787/', token: 'secret-token', fetchImpl, timeoutMs: 1000 })
  const packet = { schema: 'yuanshi.observation.v1', entry_ms: 1, venue: 'binance', symbol: 'BTC', series: {} }
  const result = await client.forecast(packet)
  assert.equal(result.forecast.prediction_id, 'pred_1')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://127.0.0.1:8787/v1/forecasts')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['x-yuanshi-token'], 'secret-token')
  assert.equal(calls[0].init.headers['content-type'], 'application/json')
  assert.deepEqual(calls[0].body, packet)
})

test('does not send a token header when none is configured', async () => {
  let headers = null
  const client = createYuanxiClient({
    fetchImpl: async (_url, init) => { headers = init.headers; return response(200, { ok: true }) },
  })
  await client.health()
  assert.equal(headers['x-yuanshi-token'], undefined)
})

test('propagates service error bodies and details without leaking the token', async () => {
  const client = createYuanxiClient({
    token: 'top-secret-token',
    fetchImpl: async () => response(409, {
      ok: false,
      error: 'insufficient samples',
      code: 'INSUFFICIENT_SAMPLES',
      details: { samples: 3, min_samples: 120 },
    }),
  })
  await assert.rejects(client.startTraining({}), error => {
    assert.ok(error instanceof YuanxiClientError)
    assert.equal(error.status, 409)
    assert.equal(error.code, 'INSUFFICIENT_SAMPLES')
    assert.match(error.message, /insufficient samples/)
    assert.equal(error.details.samples, 3)
    assert.ok(!String(error.message).includes('top-secret-token'))
    return true
  })
})

test('rejects non-JSON 2xx responses instead of returning undefined', async () => {
  const client = createYuanxiClient({
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html>gateway</html>' }),
  })
  await assert.rejects(client.health(), /非 JSON/)
})

test('turns an aborted request into a readable timeout', async () => {
  const client = createYuanxiClient({
    timeoutMs: 500,
    fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.name = 'AbortError'
        reject(error)
      })
    }),
  })
  await assert.rejects(client.health(), /超时/)
})
