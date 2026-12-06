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
const clean = value => String(value ?? '').replace(/^复盘发现[：:]\s*/, '').replace(/^这一轮真正在投票的是[：:]\s*/, '').replace(/\s+/g, ' ').trim()
const entityKey = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9\u4e00-\u9fa5]/g, '')
const entityLabel = value => {
  const raw = String(value ?? '').trim()
  if (/USDT$/i.test(raw)) return raw.slice(0, -4)
  return raw.replace(/^SH|^SZ/, '').slice(0, 12)
}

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
      const tone = num(metrics.expectancy ?? metrics.normal?.expectancy) >= 0 ? 'good' : 'bad'
      const entities = [exp.scope?.key, exp.scope?.market].filter(Boolean)
      const mc = exp.scope?.marketContext
      const marketLine = mc ? `资金${mc.flow ?? '未知'}${mc.flowScore == null ? '' : `（${Number(mc.flowScore).toFixed(2)}）`}，世界分${mc.world == null ? '未知' : Number(mc.world).toFixed(2)}，宽度${mc.breadth == null ? '未知' : Math.round(mc.breadth * 100) + '%'}。` : ''
      items.push({
        id: exp.id,
        kind: 'experience',
        label: clean(exp.title) || '未命名经验',
        detail: clean(exp.hypothesis ?? exp.note ?? ''),
        reasoning: clean(exp.hypothesis ?? exp.note ?? ''),
        market: `${marketLine}${clean(exp.hypothesis ?? exp.note ?? '') || '这轮没有形成可复述的盘面判断。'}`,
        outcome: exp.status === 'validated' ? (tone === 'good' ? 'right' : 'wrong') : 'pending',
        lesson: exp.note ? clean(exp.note) : (exp.status === 'validated' ? '已验证；继续用新样本检验是否稳定。' : '样本还不足，先作为待验证假设。'),
        at: exp.createdAt ?? exp.updatedAt ?? null,
        refs: [...support, ...counter].slice(0, 8),
        entities: [...new Set(entities.map(entityKey).filter(Boolean))],
        entityLabels: entities,
        status: exp.status,
        weight: Number((0.6 + confidence * 1.4).toFixed(2)),
        tone,
      })
    }
  } catch { /* 记忆库未就绪时仍展示笔记/剧本 */ }

  for (const scenario of listScenarios().filter(item => item.confirmed)) {
    items.push({
      id: scenario.id,
      kind: 'scenario',
      label: `${scenario.actor} · ${scenario.action}`.slice(0, 44),
      detail: `触发：${scenario.trigger}；失效：${scenario.invalidation}`,
      reasoning: `${scenario.actor}${scenario.action}；触发：${scenario.trigger}；失效：${scenario.invalidation}。`,
      market: `${scenario.actor}${scenario.action}。市场在等的是：${scenario.trigger}；如果出现 ${scenario.invalidation}，这个判断就作废。`,
      outcome: scenario.outcome?.result === 'hit' ? 'right' : scenario.outcome?.result === 'miss' ? 'wrong' : 'pending',
      lesson: scenario.outcome?.result === 'hit' ? '已命中，保留为同情景样本。' : scenario.outcome?.result === 'miss' ? '已证伪，检查触发条件是否被提前兑现。' : '等待触发；不把概率当结果。',
      at: scenario.confirmedAt ?? scenario.updatedAt ?? null,
      refs: [scenario.id],
      entities: [...new Set((scenario.assets ?? []).map(entityKey).filter(Boolean))],
      entityLabels: scenario.assets ?? [],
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
        market: clean(note.text),
        outcome: 'pending',
        lesson: tags.length || note.actors?.length ? `标签：${tags.join('/') || '无'}；关联：${(note.actors ?? []).join('/') || '无'}。` : '这条笔记还没有形成可验证结论。',
        at: note.createdAt ?? null,
        refs: note.tradeIds ?? [],
        entities: [...new Set([...(note.assets ?? []), ...(note.actors ?? [])].map(entityKey).filter(Boolean))],
        entityLabels: [...(note.assets ?? []), ...(note.actors ?? [])],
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
      detail: `样本 ${combo.sample ?? '—'} 笔 · 胜率 ${combo.winRate ?? '—'}%`,
      reasoning: combo.summary ?? '验证组合',
      market: combo.summary ? `这套组合在盘面里验证的是：${combo.summary}` : '组合验证：只保留在真实模拟中跑过的组合。',
      outcome: num(combo.winRate) >= 50 ? 'right' : 'wrong',
      lesson: `样本 ${combo.sample ?? '—'} 笔，胜率 ${combo.winRate ?? '—'}%；只用结果校准，不把参数当结论。`,
      at: combo.archivedAt ?? combo.at ?? null,
      refs: combo.tradeIds ?? [],
      entities: [],
      entityLabels: [],
      status: 'archived',
      weight: Number((0.9 + (num(combo.winRate) / 100) * 1.6).toFixed(2)),
      tone: num(combo.winRate) >= 50 ? 'good' : 'bad',
    })
  }

  const kinds = items.reduce((acc, item) => { acc[item.kind] = (acc[item.kind] ?? 0) + 1; return acc }, {})
  // 关系网：同一标的/人物把不同来源的碎片连起来。只在共享实体之间连边，
  // 不做全连接，避免“看起来像网络、其实全是噪声”。
  const byEntity = new Map()
  for (const item of items) {
    for (const key of item.entities ?? []) {
      if (!byEntity.has(key)) byEntity.set(key, [])
      byEntity.get(key).push(item)
    }
  }
  const threads = [...byEntity.entries()]
    .filter(([, rows]) => rows.length >= 2)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 10)
    .map(([key, rows]) => {
      const seen = new Set()
      const unique = []
      for (const row of rows) {
        const signature = String(row.label ?? '').replace(/\s+/g, '').slice(0, 30)
        if (seen.has(signature)) continue
        seen.add(signature)
        unique.push({ id: row.id, label: row.label, kind: row.kind, tone: row.tone, at: row.at, outcome: row.outcome })
        if (unique.length >= 6) break
      }
      return {
        key,
        label: entityLabel(key),
        count: rows.length,
        tone: rows.filter(row => row.tone === 'good').length >= rows.filter(row => row.tone === 'bad').length ? 'good' : 'bad',
        ids: rows.slice(0, 30).map(row => row.id),
        outcomes: {
          right: rows.filter(row => row.outcome === 'right').length,
          wrong: rows.filter(row => row.outcome === 'wrong').length,
          pending: rows.filter(row => row.outcome === 'pending').length,
        },
        items: unique,
      }
    })
  const edgeMap = new Map()
  for (const [entity, rows] of byEntity) {
    if (rows.length < 2) continue
    for (let i = 0; i < rows.length; i += 1) {
      for (let j = i + 1; j < rows.length; j += 1) {
        const pair = [rows[i].id, rows[j].id].sort()
        const edgeKey = `${pair[0]}|${pair[1]}`
        const current = edgeMap.get(edgeKey)
        if (current) { current.weight += 1; current.labels.push(entityLabel(entity)) }
        else edgeMap.set(edgeKey, { source: pair[0], target: pair[1], weight: 1, labels: [entityLabel(entity)] })
      }
    }
  }
  const nodes = items.slice(0, 80).map(item => ({ id: item.id, label: item.label.slice(0, 28), kind: item.kind, tone: item.tone }))
  const edges = [...edgeMap.values()].sort((a, b) => b.weight - a.weight).slice(0, 80).map(edge => ({ ...edge, label: [...new Set(edge.labels)].slice(0, 2).join(' · ') }))
  return {
    items: items.slice(0, 80),
    graph: { nodes, edges, threads },
    stats: { total: items.length, ...kinds, generatedAt: new Date().toISOString() },
  }
}
