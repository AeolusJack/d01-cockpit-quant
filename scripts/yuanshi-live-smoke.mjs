#!/usr/bin/env node
/**
 * Real-data smoke for the YUANSHI bridge.
 *
 * Collects one public-data observation packet, asks the local model service for
 * a forecast, and prints the sealed forecast + a preview of the status view as
 * it will look at the 8h entry boundary. It never touches exchange accounts or
 * places orders, and it writes only the bridge's own state cache.
 *
 *   node scripts/yuanshi-live-smoke.mjs [BTC|ETH|SOL|BNB] [--allow-late]
 *   YUANXI_BASE_URL=http://127.0.0.1:8787 node scripts/yuanshi-live-smoke.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2).filter(arg => !arg.startsWith('--'))
const symbol = String(args[0] ?? 'BTC').toUpperCase()
const allowLate = process.argv.includes('--allow-late')
if (!['BTC', 'ETH', 'SOL', 'BNB'].includes(symbol)) {
  console.error('usage: node scripts/yuanshi-live-smoke.mjs [BTC|ETH|SOL|BNB] [--allow-late]')
  process.exit(2)
}

// Isolate the bridge's local cache; predictions still live in the service home.
if (!process.env.D01_STATE_DIR && !process.argv.includes('--keep-state')) {
  const temp = mkdtempSync(join(tmpdir(), 'd01-yuanxi-smoke-'))
  process.env.D01_STATE_DIR = temp
  process.on('exit', () => { try { rmSync(temp, { recursive: true, force: true }) } catch {} })
}

const provider = await import('../packages/d01-quant/quant/yuanxi/provider.js')

const config = {
  yuanxi: {
    enabled: true,
    mode: 'primary',
    baseUrl: process.env.YUANXI_BASE_URL || 'http://127.0.0.1:8787',
    token: process.env.D01_YUANXI_TOKEN || null,
    venue: 'auto',
    stalePolicy: 'flatten',
  },
}
const defs = [{ key: `${symbol}USDT`, symbol: `${symbol}USDT`, label: symbol, market: 'crypto', kind: 'perp' }]
const startedAt = Date.now()
const report = await provider.manualYuanxiRefresh({ config, defs, now: startedAt, allowLate })
const elapsedMs = Date.now() - startedAt
if (!report.ok) {
  console.error(JSON.stringify({ ok: false, elapsedMs, code: report.code ?? null, error: report.error, errors: report.errors ?? null }, null, 2))
  process.exit(1)
}
const entryMs = Number(report.entryMs)
const forecast = report.forecasts?.[0]?.forecast ?? null
// Preview the status at entry+1min without waiting for the boundary; forecasts
// sealed before entry are exactly what the engine will read then.
const previewNow = Math.max(Date.now(), entryMs + 60_000)
const status = await provider.yuanxiStatus({ config, defs, now: previewNow, forceService: true })
const row = status.forecasts?.[0] ?? null
console.log(JSON.stringify({
  ok: report.ok,
  elapsedMs,
  entryMs,
  entryAt: new Date(entryMs).toISOString(),
  late: Boolean(report.late),
  onTime: report.late !== true && forecast?.late === false && Number(forecast?.made_at) < entryMs,
  serviceActive: status.service?.activeVersion ?? null,
  forecast: forecast && {
    predictionId: forecast.prediction_id,
    modelVersion: forecast.model_version,
    madeAt: new Date(forecast.made_at).toISOString(),
    direction: forecast.direction,
    size: forecast.size,
    net: forecast.net,
    up: forecast.up,
    down: forecast.down,
  },
  previewAtEntry: row && {
    valid: row.valid,
    upcoming: row.upcoming,
    late: row.late,
    reason: row.reason,
    validUntilMs: row.validUntilMs,
    validForHours: Number(((row.validUntilMs - entryMs) / 3600000).toFixed(1)),
  },
}, null, 2))
if (!forecast) process.exit(1)
// A late research forecast is never treated as tradable.
const anyLate = report.late > 0 || report.forecasts?.some(item => item.late)
if (anyLate) {
  console.error('note: late/replay forecast recorded for research only; it will not be auto-traded.')
}
// No background work is needed after the report; exit cleanly even if the
// provider left an optional service-status refresh in flight.
process.exit(0)
