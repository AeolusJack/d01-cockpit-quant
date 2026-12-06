/**
 * 律动 BlockBeats：加密快讯 + 情绪/ETF/稳定币数据。
 * 免费 key 自动申请并保存在 state/blockbeats-key.json；只读展示，不直接作为交易信号。
 */
import fs from 'node:fs'
import path from 'node:path'
import { request } from '../../net.js'
import { stateDir } from '../paths.js'

const BASE = 'https://api-pro.theblockbeats.info'
const TTL = 5 * 60_000
const state = { at: 0, value: null, pending: null }
const keyFile = () => path.join(stateDir(), 'blockbeats-key.json')

function readKey() {
  if (process.env.BLOCKBEATS_API_KEY) return process.env.BLOCKBEATS_API_KEY
  try {
    const saved = JSON.parse(fs.readFileSync(keyFile(), 'utf8'))
    if (saved?.apiKey) return saved.apiKey
  } catch { /* no saved key */ }
  return null
}

async function ensureKey() {
  const existing = readKey()
  if (existing) return existing
  const text = await request(`${BASE}/v1/api-key/free`, { timeout: 8000 })
  const data = JSON.parse(text)
  const apiKey = data?.data?.api_key
  if (!apiKey) throw new Error(data?.message || '律动免费 key 申请失败')
  try {
    fs.mkdirSync(path.dirname(keyFile()), { recursive: true })
    fs.writeFileSync(keyFile(), JSON.stringify({ apiKey, at: Date.now() }), { mode: 0o600 })
  } catch { /* key 仍可在本次进程内使用 */ }
  return apiKey
}

const clean = html => String(html ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&amp;|&quot;|&#39;/g, ' ').replace(/\s+/g, ' ').trim()
const num = value => {
  const n = Number(String(value ?? '').replace(/[$,%\s]/g, ''))
  return Number.isFinite(n) ? n : null
}

async function bbGet(apiKey, endpoint, params = {}) {
  const url = new URL(`${BASE}${endpoint}`)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
  const text = await request(url.toString(), { headers: { 'api-key': apiKey, accept: 'application/json' }, timeout: 6000 })
  const payload = JSON.parse(text)
  if (payload?.status !== 0) throw new Error(payload?.message || `律动接口 ${endpoint} 失败`)
  return payload.data
}

function normalizeNews(rows = []) {
  return rows.map(row => ({
    id: `bb:${row.id ?? row.url ?? row.title}`,
    at: row.create_time ?? row.time ?? null,
    title: clean(row.title || ''),
    content: clean(row.content || row.abstract || '').slice(0, 260),
    important: Boolean(row.is_important ?? row.important),
    link: row.url ?? null,
    source: 'blockbeats',
  })).filter(row => row.title || row.content).slice(0, 12)
}

export function loadBlockBeats({ force = false } = {}) {
  if (!force && state.value && Date.now() - state.at < TTL) return Promise.resolve(state.value)
  if (state.pending) return state.pending
  state.pending = (async () => {
    try {
      const apiKey = await ensureKey()
      const [important, all, sentiment, etf, stable, flow] = await Promise.all([
        bbGet(apiKey, '/v1/newsflash/important', { size: 6, lang: 'cn' }).catch(() => null),
        bbGet(apiKey, '/v1/newsflash', { size: 8, lang: 'cn' }).catch(() => null),
        bbGet(apiKey, '/v1/data/bottom_top_indicator').catch(() => null),
        bbGet(apiKey, '/v1/data/btc_etf').catch(() => null),
        bbGet(apiKey, '/v1/data/stablecoin_marketcap').catch(() => null),
        bbGet(apiKey, '/v1/data/top10_netflow', { network: 'solana' }).catch(() => null),
      ])
      const newsOf = value => Array.isArray(value?.data) ? value.data : Array.isArray(value) ? value : []
      const merged = [...newsOf(important), ...newsOf(all)]
      const seen = new Set()
      const news = normalizeNews(merged).filter(row => {
        const key = row.title || row.content
        if (seen.has(key)) return false
        seen.add(key)
        return true
      }).slice(0, 10)
      const list = value => Array.isArray(value?.data) ? value.data : Array.isArray(value) ? value : []
      const signals = list(sentiment)
      const counts = signals.reduce((out, row) => {
        const status = String(row?.status ?? '').toLowerCase()
        if (status === 'buy') out.buy += 1
        else if (status === 'sell') out.sell += 1
        else if (status === 'hold') out.hold += 1
        return out
      }, { buy: 0, hold: 0, sell: 0 })
      const knownSignals = counts.buy + counts.hold + counts.sell
      const latest = rows => rows.filter(row => row?.date).sort((a, b) => String(a.date).localeCompare(String(b.date))).at(-1) ?? null
      const etfRows = list(etf)
      const etfLatest = latest(etfRows)
      const stableValue = key => {
        const rows = Array.isArray(stable?.[key]) ? stable[key] : []
        return num(latest(rows)?.market_cap)
      }
      const flowRows = list(flow).slice(0, 5).map(row => ({
        symbol: row.tokenSymbol ?? row.symbol ?? '',
        netflow: num(row.netflow),
        marketCap: num(row.marketCap),
        price: num(row.priceUsd),
      })).filter(row => row.symbol)
      const value = {
        news,
        sentiment: knownSignals ? { ...counts, total: knownSignals, at: signals[0]?.create_time ?? null, signals: signals.filter(row => /buy|sell/i.test(String(row.status ?? ''))).slice(0, 6).map(row => ({ name: row.name, status: row.status, info: row.info })) } : null,
        etf: etfLatest ? { today: num(etfLatest.day_net_inflow_million), total: num(etfLatest.total_net_inflow_million), at: etfLatest.date } : null,
        stablecoin: stable ? { usdt: stableValue('usdt'), usdc: stableValue('usdc'), total: stableValue('usdt') == null && stableValue('usdc') == null ? null : (stableValue('usdt') ?? 0) + (stableValue('usdc') ?? 0), at: new Date().toISOString().slice(0, 10) } : null,
        flow: flowRows,
        at: Date.now(),
      }
      state.value = value
      state.at = Date.now()
      return value
    } catch (error) {
      return state.value ?? { news: [], sentiment: null, etf: null, stablecoin: null, error: String(error?.message ?? error), at: Date.now() }
    } finally { state.pending = null }
  })()
  return state.pending
}
