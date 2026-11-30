// 事件透镜：价格不是原因，而是目标；事件、政策、人物与指标是达成目标的手段。
// 人工录入可证伪的事件，按“层级 × 时间范围”合成张力，并识别短长背离（洗盘/诱多）。
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from '../paths.js'

const FILE = () => join(stateDir(), 'world-events.json')
const clamp = (v, min = -1, max = 1) => Math.max(min, Math.min(max, v))
const HORIZONS = ['intraday', '1-3m', '6-12m']
const LAYERS = ['liquidity', 'policy', 'geopolitics', 'industry', 'company']

function readAll() {
  try {
    const file = FILE()
    if (!existsSync(file)) return []
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(data?.events) ? data.events : []
  } catch { return [] }
}

function writeAll(list) {
  const file = FILE()
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), events: list }, null, 2))
  renameSync(tmp, file)
}

export function listEvents() {
  return readAll().sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
}

export function saveEvent(input = {}) {
  const now = new Date().toISOString()
  const id = String(input.id ?? `ev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`)
  const clean = {
    id,
    layer: LAYERS.includes(input.layer) ? input.layer : 'policy',
    horizon: HORIZONS.includes(input.horizon) ? input.horizon : '1-3m',
    actor: String(input.actor ?? '').trim().slice(0, 80),
    action: String(input.action ?? '').trim().slice(0, 240),
    assets: Array.isArray(input.assets) ? input.assets.map(v => String(v).trim().toUpperCase()).filter(Boolean).slice(0, 20) : String(input.assets ?? '').split(/[,，\s]+/).map(v => v.trim().toUpperCase()).filter(Boolean).slice(0, 20),
    direction: ['bullish', 'bearish', 'neutral'].includes(input.direction) ? input.direction : 'neutral',
    probability: clamp(Number(input.probability ?? 0.5), 0, 1),
    visibility: ['public', 'stealth'].includes(input.visibility) ? input.visibility : 'public',
    stage: ['setup', 'shock', 'absorption'].includes(input.stage) ? input.stage : 'setup',
    expectedVol: clamp(Number(input.expectedVol ?? 1), 0.1, 3),
    note: String(input.note ?? '').trim().slice(0, 500),
    confirmed: Boolean(input.confirmed),
    updatedAt: now,
  }
  if (!clean.actor || !clean.action) throw new Error('actor 与 action 必填')
  if (!clean.assets.length) throw new Error('至少写一个影响标的')
  const list = readAll().filter(item => item.id !== id)
  list.push(clean)
  writeAll(list)
  return clean
}

export function removeEvent(id) {
  const before = readAll()
  const after = before.filter(item => item.id !== id)
  writeAll(after)
  return { removed: before.length - after.length }
}

const signOf = item => item.direction === 'bullish' ? 1 : item.direction === 'bearish' ? -1 : 0
const layerWeight = { liquidity: 1.2, policy: 1.15, geopolitics: 1.1, industry: 1, company: 0.85 }

export function eventTensions(list = readAll()) {
  const confirmed = list.filter(item => item.confirmed)
  const assets = [...new Set(confirmed.flatMap(item => item.assets))]
  return assets.map(asset => {
    const rows = confirmed.filter(item => item.assets.includes(asset))
    const byHorizon = {}
    for (const horizon of HORIZONS) {
      const items = rows.filter(item => item.horizon === horizon)
      const total = items.reduce((sum, item) => sum + Math.abs(item.probability * 2 - 1) * (layerWeight[item.layer] ?? 1), 0)
      byHorizon[horizon] = items.length
        ? clamp(items.reduce((sum, item) => sum + (item.probability * 2 - 1) * signOf(item) * (layerWeight[item.layer] ?? 1), 0) / Math.max(0.0001, total))
        : null
    }
    const short = byHorizon.intraday ?? byHorizon['1-3m']
    const long = byHorizon['6-12m']
    const divergence = short == null || long == null ? null : short < -0.15 && long > 0.15 ? '制造恐慌洗盘' : short > 0.15 && long < -0.15 ? '诱多出货' : null
    return { asset, horizons: byHorizon, divergence, events: rows.map(item => ({ id: item.id, layer: item.layer, actor: item.actor, action: item.action, direction: item.direction, probability: item.probability, visibility: item.visibility, stage: item.stage })) }
  })
}

export function eventView(list = readAll()) {
  return {
    events: list,
    tensions: eventTensions(list),
    total: list.length,
    confirmed: list.filter(item => item.confirmed).length,
    explanation: '价格是目标，事件与指标是手段。先定层级与时间范围，再看短长张力是否背离：短空长多常是洗盘，短多长空常是诱多。',
  }
}
