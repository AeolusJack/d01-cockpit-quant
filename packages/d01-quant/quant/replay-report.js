import { createHash } from 'node:crypto'
import { Worker, workerData, parentPort } from 'node:worker_threads'
import { runPaper } from './paper-run.js'

const HOUR = 3600000
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function replayReport({ key, bars, fees, strategies, now }) {
  const rows = bars.filter(row => row[0] + HOUR <= now)
  if (rows.length < 151 || rows.some((r, i) => r[6]?.source !== 'binance-perp' || (i && r[0] !== rows[i - 1][0] + HOUR))) {
    return { ok: false, error: '缺少连续、同一合约的已收盘小时线' }
  }
  const manifest = { key, source: 'binance-perp', timeframe: '1h', dataHash: digest(rows), strategyHash: digest(strategies),
    retrievedForReportAt: now, firstBar: rows[0][0], firstDecision: rows[150][0], endExclusive: rows.at(-1)[0] + HOUR,
    bars: rows.length, warmup: 150, fees: { takerBps: fees.takerBps, slippageBps: fees.slippageBps },
    gaps: ['historical-funding', 'market-depth', 'intrabar-path'], revision: 1 }
  const results = []
  for (const execution of ['signal-close', 'next-open']) {
    for (const transformMode of ['normal', 'reverse']) {
      const result = runPaper(rows, { key, warmup: 150, fees, strategies, execution, transformMode })
      const { trades, pnl, maxDrawdownPct, costs } = result.summary
      results.push({ execution, transformMode, trades, pnl, maxDrawdownPct, costs })
    }
  }
  return { ok: true, manifest, results, cash: { trades: 0, pnl: 0, maxDrawdownPct: 0 } }
}

if (workerData?.job === 'd01-research-replay') parentPort.postMessage(replayReport(workerData.input))

let active = null
export function replayInWorker(input) {
  const key = digest(input)
  if (active) return active.key === key ? active.promise : Promise.resolve({ ok: false, error: '回放进行中，请稍后重试' })
  const promise = new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { job: 'd01-research-replay', input } })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', code => { if (code) reject(new Error('回放中断')) })
  }).finally(() => { active = null })
  active = { key, promise }
  return promise
}
