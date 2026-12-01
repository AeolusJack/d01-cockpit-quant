/**
 * Experience cloud: one read-only projection of what D01 has learned.
 * It deliberately mixes validated experiences, confirmed scenarios, archived
 * combinations and tagged notes. Nothing here changes the strategy.
 */
import { memoryDb, listExperiences } from '../memory/store.js'
import { listNotes } from '../notes.js'
import { listScenarios } from './scenarios.js'
import { strategyProfile } from './strategy-evolve.js'

const num = (v, d = 0) => Number.isFinite(Number(v)) ? Number(v) : d
const clip = (v, min = 0, max = 1) => Math.max(min, Math.min(max, v))

export function brainView() {
  const items = []
  let db = null
  try {
    db = memoryDb()
    for (const exp of listExperiences(db, { limit: 120 })) {
      if (!['validated', 'validating', 'candidate'].includes(exp.status)) continue
      const metrics = exp.metrics ?? {}
      const confidence = clip(num(metrics.confidence ?? metrics.normal?.confidence, exp.status === 'validated' ? 0.75 : 0.45))
      const support = Array.isArray(exp.supportIds) ? exp.supportIds : []
      const counter = Array.isArray(exp.counterIds) ? exp.counterIds : []
      items.push({
        id: exp.id,
        kind: 'experience',
        label: String(exp.title ?? '未命名经验').slice(0, 40),
        detail: exp.hypothesis ?? exp.note ?? '',
        reasoning: exp.hypothesis ?? exp.note ?? '',
        context: { status: exp.status, scope: exp.scope ?? null, metrics },
        at: exp.createdAt ?? exp.updatedAt ?? null,
        refs: [...support, ...counter].slice(0, 8),
        status: exp.status,
        weight: Number((0.6 + confidence * 1.4).toFixed(2)),
        tone: num(metrics.expectancy ?? metrics.normal?.expectancy) >= 0 ? 'good' : 'bad',
      })
    }
  } catch { /* 记忆库未就绪时仍展示笔记/剧本 */ }

  for (const scenario of listScenarios().filter(item => item.confirmed)) {
    items.push({
      id: scenario.id,
      kind: 'scenario',
      label: `${scenario.actor} · ${scenario.action}`.slice(0, 44),
      detail: `${Math.round((scenario.probability ?? 0) * 100)}% · ${scenario.horizon} · ${scenario.trigger}`,
      reasoning: `${scenario.actor}${scenario.action}；触发：${scenario.trigger}；失效：${scenario.invalidation}；方向 ${scenario.impact}，周期 ${scenario.horizon}，概率 ${Math.round((scenario.probability ?? 0) * 100)}%。`,
      context: { kind: scenario.kind, assets: scenario.assets ?? [], confirmedBy: scenario.confirmedBy ?? 'human', autoRule: scenario.autoRule ?? null, source: scenario.source ?? null },
      at: scenario.confirmedAt ?? scenario.updatedAt ?? null,
      refs: [scenario.id],
      status: scenario.confirmedBy === 'auto' ? 'auto' : 'confirmed',
      weight: Number((0.8 + (scenario.probability ?? 0.5) * 1.2).toFixed(2)),
      tone: scenario.impact === 'bullish' ? 'good' : scenario.impact === 'bearish' ? 'bad' : 'neutral',
    })
  }

  try {
    for (const note of (listNotes({ limit: 80 }).notes ?? [])) {
      const tags = note.tags ?? []
      const bull = tags.some(tag => ['偏多', '看多', '做多'].includes(tag))
      const bear = tags.some(tag => ['偏空', '看空', '做空'].includes(tag))
      items.push({
        id: note.id,
        kind: 'note',
        label: String(note.text ?? '').replace(/\s+/g, ' ').slice(0, 42),
        detail: (tags.length ? `#${tags.join(' #')}` : '') + (note.actors?.length ? ` · @${note.actors.join(' @')}` : ''),
        reasoning: note.text ?? '',
        context: { tags, actors: note.actors ?? [], assets: note.assets ?? [] },
        at: note.createdAt ?? null,
        refs: note.tradeIds ?? [],
        status: 'note',
        weight: 1.0,
        tone: bull ? 'good' : bear ? 'bad' : 'neutral',
      })
    }
  } catch { /* notes are optional */ }

  const profile = strategyProfile()
  for (const combo of (profile.library ?? []).slice(-12)) {
    items.push({
      id: combo.id,
      kind: 'combination',
      label: combo.summary?.slice(0, 38) ?? combo.id,
      detail: `样本 ${combo.sample ?? '—'} · 胜率 ${combo.winRate ?? '—'}% · 盈亏比 ${combo.profitFactor ?? '—'}`,
      reasoning: `${combo.summary ?? '验证组合'}；样本 ${combo.sample ?? '—'}，胜率 ${combo.winRate ?? '—'}%，盈亏比 ${combo.profitFactor ?? '—'}。`,
      context: { stats: combo.stats ?? null, conditions: combo.conditions ?? null },
      at: combo.archivedAt ?? combo.at ?? null,
      refs: combo.tradeIds ?? [],
      status: 'archived',
      weight: Number((0.9 + (num(combo.winRate) / 100) * 1.6).toFixed(2)),
      tone: num(combo.winRate) >= 50 ? 'good' : 'bad',
    })
  }

  const kinds = items.reduce((acc, item) => { acc[item.kind] = (acc[item.kind] ?? 0) + 1; return acc }, {})
  return { items: items.slice(0, 80), stats: { total: items.length, ...kinds, generatedAt: new Date().toISOString() } }
}
