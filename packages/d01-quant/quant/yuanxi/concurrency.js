/**
 * Tiny concurrency helpers shared by the engine's per-symbol evaluation and the
 * bars fetch layer. Pure JS, no imports; every env var is read at call time.
 *
 * Why: a full-market macro pool is ~172 OKX USDT perps. Building one snapshot
 * used to fire 172 `evaluate()` calls at once, each fetching 1h + 1d bars
 * (344 requests burst; OKX public candles is roughly 40 req / 2s). The limits
 * here keep the burst bounded without changing caching, retries or fallbacks.
 *
 * Env knobs (all optional):
 *   D01_EVAL_CONCURRENCY   evaluate() tasks in flight in buildSnapshot  (default 8)
 *   D01_BARS_CONCURRENCY   outbound bars HTTP requests in flight        (default 6)
 *   D01_BARS_1D_TTL_SEC    daily bars cache TTL seconds                 (default 300)
 *   D01_BARS_RETRIES       transient-error retries per network attempt  (default 1)
 */
export function envInt(name, fallback, { min = 1, max = 1_000_000 } = {}) {
  const raw = process.env[name]
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

/**
 * Async semaphore: `run(fn)` admits at most `limit` concurrent calls. The slot
 * is held until the returned promise settles (so it bounds actual HTTP work,
 * not just queueing). FIFO.
 */
export function createLimiter(limit = 8) {
  const max = Math.max(1, Math.round(Number(limit) || 1))
  let active = 0
  const queue = []
  const pump = () => {
    while (active < max && queue.length) {
      const task = queue.shift()
      active += 1
      Promise.resolve()
        .then(task.fn)
        .then(task.resolve, task.reject)
        .finally(() => { active -= 1; pump() })
    }
  }
  return function run(fn) {
    return new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject })
      pump()
    })
  }
}

/**
 * Promise.allSettled with a concurrency cap, preserving input order and the
 * `{status:'fulfilled'|'rejected'}` result shape. Never rejects itself: one
 * failed symbol is recorded like Promise.allSettled and the rest continue.
 */
export async function mapSettledLimit(items = [], limit = 8, worker = async item => item) {
  const list = Array.isArray(items) ? items : []
  const results = new Array(list.length)
  if (!list.length) return results
  const concurrency = Math.max(1, Math.min(list.length, Math.round(Number(limit) || 1)))
  let cursor = 0
  async function lane() {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= list.length) return
      try {
        results[index] = { status: 'fulfilled', value: await worker(list[index], index) }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => lane()))
  return results
}

// Transient network failures worth ONE retry. 429/451/4xx are deliberate
// upstream answers: retrying them immediately would only add load.
const TRANSIENT_ERROR = /upstream 5\d\d|request timeout|network failed|proxy CONNECT|socket hang up|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|aborted/i
const CLIENT_ERROR = /upstream 4\d\d/i

export function isTransientError(error) {
  const message = String(error?.message ?? error ?? '')
  if (CLIENT_ERROR.test(message)) return false
  return TRANSIENT_ERROR.test(message)
}

/**
 * Run `fn` and retry only transient failures (`retries` extra attempts, linear
 * backoff `delayMs * attempt`). 429/451/other 4xx and JSON/shape errors are
 * rethrown immediately so callers keep the existing fallback/cache path.
 */
export async function retryTransient(fn, { retries = 1, delayMs = 350, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const attempts = Math.max(0, Math.min(3, Math.round(Number(retries) || 0)))
  let attempt = 0
  for (;;) {
    try {
      return await fn()
    } catch (error) {
      if (attempt >= attempts || !isTransientError(error)) throw error
      attempt += 1
      await sleep(delayMs * attempt)
    }
  }
}

export default { envInt, createLimiter, mapSettledLimit, isTransientError, retryTransient }
