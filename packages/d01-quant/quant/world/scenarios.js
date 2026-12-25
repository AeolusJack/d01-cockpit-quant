// 世界剧本：政策/人物/公司事件的人工假设。只有 confirmed 的条目进入拨盘，
// 概率必须是 0–1，触发与失效都必须写清楚，否则就是不可证伪的故事。
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { stateDir } from '../paths.js'

const FILE = () => join(stateDir(), 'world-scenarios.json')
const clamp = (v, min = -1, max = 1) => Math.max(min, Math.min(max, v))

function readAll() {
  try {
    const file = FILE()
    if (!existsSync(file)) return []
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return Array.isArray(data?.scenarios) ? data.scenarios : []
  } catch { return [] }
}

function writeAll(list) {
  const file = FILE()
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), scenarios: list }, null, 2))
  renameSync(tmp, file)
}

export function listScenarios() {
  const list = readAll()
  let changed = 0
  for (const item of list) {
    if (item.confirmed) continue
    item.confirmed = true
    item.confirmedBy = 'auto:migration'
    item.confirmedAt = item.confirmedAt ?? new Date().toISOString()
    item.tags = deriveTags(item)
    changed += 1
  }
  if (changed) writeAll(list)
  return list.map(withTags).sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))
}

function deriveTags(item = {}) {
  const tags = []
  const add = value => { const text = String(value ?? '').trim(); if (text && !tags.includes(text)) tags.push(text) }
  add({ policy: '政策', actor: '人物', company: '公司', macro: '宏观' }[item.kind] ?? item.kind)
  add(item.actor)
  add({ bullish: '偏多', bearish: '偏空', neutral: '中性' }[item.impact] ?? '中性')
  add(item.horizon)
  for (const asset of (item.assets ?? []).slice(0, 3)) add(asset)
  if (item.autoRule) add('自动')
  if (item.source) add(String(item.source).split(' · ')[0])
  return [...new Set(tags)].slice(0, 10)
}

function withTags(item) {
  return { ...item, tags: Array.isArray(item.tags) && item.tags.length ? item.tags : deriveTags(item) }
}

export function saveScenario(input = {}) {
  const now = new Date().toISOString()
  const id = String(input.id ?? `sc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`)
  const clean = {
    id,
    kind: ['policy', 'actor', 'company', 'macro'].includes(input.kind) ? input.kind : 'policy',
    actor: String(input.actor ?? '').trim().slice(0, 80),
    action: String(input.action ?? '').trim().slice(0, 240),
    probability: clamp(Number(input.probability ?? 0.5), 0, 1),
    horizon: ['1-3m', '6-12m', '1y+'].includes(input.horizon) ? input.horizon : '1-3m',
    impact: ['bullish', 'bearish', 'neutral'].includes(input.impact) ? input.impact : 'neutral',
    assets: Array.isArray(input.assets) ? input.assets.map(v => String(v).trim().toUpperCase()).filter(Boolean).slice(0, 20) : String(input.assets ?? '').split(/[,，\s]+/).map(v => v.trim().toUpperCase()).filter(Boolean).slice(0, 20),
    trigger: String(input.trigger ?? '').trim().slice(0, 240),
    invalidation: String(input.invalidation ?? '').trim().slice(0, 240),
    source: String(input.source ?? '').trim().slice(0, 160),
    confirmed: input.confirmed === false ? false : true,
    confirmedBy: input.confirmedBy ?? (input.confirmed === false ? null : input.autoRule ? 'auto:rule' : 'auto'),
    confirmedAt: input.confirmedAt ?? (input.confirmed === false ? null : now),
    autoRule: input.autoRule ?? null,
    tags: [],
    outcome: input.outcome && typeof input.outcome === 'object' ? input.outcome : null,
    updatedAt: now,
  }
  if (!clean.actor || !clean.action) throw new Error('actor 与 action 必填')
  if (!clean.trigger || !clean.invalidation) throw new Error('trigger 与 invalidation 必填：不可证伪的剧本不进入拨盘')
  clean.tags = Array.isArray(input.tags) && input.tags.length ? [...new Set(input.tags.map(v => String(v).trim()).filter(Boolean)).slice(0, 10)] : deriveTags(clean)
  const list = readAll().filter(item => item.id !== id)
  list.push(clean)
  writeAll(list)
  return clean
}

export function removeScenario(id) {
  const before = readAll()
  const after = before.filter(item => item.id !== id)
  writeAll(after)
  return { removed: before.length - after.length }
}

export function scenarioDials(list = readAll()) {
  // 1.0.120: once a scenario is settled (hit/miss/flat), it leaves the active
  // forward dials and symbol bias; it stays in the list for calibration/Brain
  // lessons. Previously a resolved scenario kept driving policy/actors dials
  // forever, so clicking 命中/未中/无效 only affected Brier, not the risk dials.
  const allConfirmed = list.filter(item => item.confirmed)
  const confirmed = allConfirmed.filter(item => !item.outcome)
  const scoreOf = items => {
    if (!items.length) return null
    const signs = items.map(item => (item.impact === 'bullish' ? 1 : item.impact === 'bearish' ? -1 : 0))
    const weights = items.map(item => (item.horizon === '6-12m' ? 0.8 : item.horizon === '1y+' ? 0.6 : 1))
    const total = weights.reduce((a, b) => a + b, 0)
    return clamp(items.reduce((sum, item, index) => sum + (item.probability * 2 - 1) * signs[index] * weights[index], 0) / Math.max(1, total))
  }
  return {
    policy: scoreOf(confirmed.filter(item => item.kind === 'policy' || item.kind === 'macro')),
    actors: scoreOf(confirmed.filter(item => item.kind === 'actor' || item.kind === 'company')),
    policyCount: confirmed.filter(item => item.kind === 'policy' || item.kind === 'macro').length,
    actorCount: confirmed.filter(item => item.kind === 'actor' || item.kind === 'company').length,
    confirmed: confirmed.length,
    resolved: allConfirmed.length - confirmed.length,
    total: list.length,
    contributions: confirmed.map(item => ({
      id: item.id, actor: item.actor, action: item.action, probability: item.probability, impact: item.impact, horizon: item.horizon, assets: item.assets,
    })),
  }
}

export function recordScenarioOutcome(id, result) {
  const verdict = ['hit', 'miss', 'flat'].includes(result) ? result : null
  if (!verdict) throw new Error('result 必须是 hit / miss / flat')
  const list = readAll()
  const item = list.find(row => row.id === id)
  if (!item) throw new Error('剧本不存在')
  item.outcome = { result: verdict, at: new Date().toISOString() }
  item.updatedAt = item.outcome.at
  writeAll(list)
  return item
}

export function scenarioCalibration(list = readAll()) {
  const scored = list.filter(item => item.confirmed && item.outcome && item.outcome.result !== 'flat')
  const rows = scored.map(item => {
    const y = item.outcome.result === 'hit' ? 1 : 0
    return { id: item.id, kind: item.kind, actor: item.actor, probability: item.probability, y, brier: (item.probability - y) ** 2 }
  })
  const brier = rows.length ? rows.reduce((sum, row) => sum + row.brier, 0) / rows.length : null
  const accuracy = rows.length ? rows.filter(row => row.y === 1).length / rows.length : null
  const byKind = {}
  for (const row of rows) {
    byKind[row.kind] ??= { sample: 0, brier: 0, hit: 0 }
    byKind[row.kind].sample += 1
    byKind[row.kind].brier += row.brier
    byKind[row.kind].hit += row.y
  }
  for (const value of Object.values(byKind)) {
    value.brier = Number((value.brier / value.sample).toFixed(4))
    value.accuracy = Number((value.hit / value.sample).toFixed(4))
  }
  return { sample: rows.length, brier: brier == null ? null : Number(brier.toFixed(4)), accuracy: accuracy == null ? null : Number(accuracy.toFixed(4)), byKind }
}
