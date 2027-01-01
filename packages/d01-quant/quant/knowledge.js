/**
 * Knowledge Core — a read-only index over the memory that already exists:
 * facts (decisions/orders), cognitions (experiences), scenarios, procedures
 * (strategy rules), errors (audit/risk) and evolution (traces/candidates).
 * It never mutates memory and never promotes an experience.
 */
import { researchCounts } from './memory/research-library.js'
import { memoryDb } from './memory/store.js'
import { loadConfig } from './config.js'
import { listCandidates, listTraces, strategyProfile } from './world/strategy-evolve.js'
import { listScenarios } from './world/scenarios.js'

function safePayload(value) {
  try { return JSON.parse(value ?? '{}') } catch { return {} }
}

export function knowledgeCore({ db = memoryDb(), config = loadConfig() } = {}) {
  const count = sql => Number(db.prepare(sql).get()?.n ?? 0)
  const latest = (sql, params = []) => {
    try {
      return db.prepare(sql).all(...params).map(row => {
        const payload = safePayload(row.payload)
        return {
          id: row.event_id ?? row.id,
          at: row.occurred_at ?? row.created_at,
          type: row.type,
          label: payload.label ?? payload.title ?? row.instrument ?? row.type,
          summary: payload.reason ?? payload.note ?? payload.summary ?? null,
        }
      })
    } catch { return [] }
  }
  const experiences = (() => {
    try {
      return db.prepare(`SELECT id, title, status, hypothesis, updated_at FROM memory_experiences ORDER BY updated_at DESC LIMIT 5`).all()
        .map(row => ({ id: row.id, at: row.updated_at, label: row.title, status: row.status, summary: row.hypothesis }))
    } catch { return [] }
  })()
  const profile = strategyProfile()
  const traces = listTraces()
  const scenarios = (() => { try { return listScenarios() } catch { return [] } })()
  const candidates = listCandidates()
  const categories = [
    {
      id: 'facts', label: '事实', count: count("SELECT COUNT(*) AS n FROM memory_events WHERE type IN ('decision','execution.order','market.snapshot')"),
      note: '决策、成交与当时行情；缺失保持未知。',
      items: latest("SELECT * FROM memory_events WHERE type IN ('decision','execution.order') ORDER BY occurred_at DESC LIMIT 5"),
    },
    {
      id: 'cognitions', label: '认知', count: count('SELECT COUNT(*) AS n FROM memory_experiences'),
      note: '复盘提炼的假设与验证状态，不自动改写生产权重。',
      items: experiences,
    },
    {
      id: 'scenarios', label: '情景', count: scenarios.length,
      note: '带触发/失效条件的未来分支，不是事实。',
      items: scenarios.slice(0, 5).map(item => ({ id: item.id, at: item.createdAt, label: item.actor, status: item.status, summary: item.action })),
    },
    {
      id: 'procedures', label: '程序', count: Object.keys(config.strategies?.weights ?? {}).length,
      note: `规则开关 ${(config.strategies?.disabled ?? []).length} 条；权重来自 ${profile.updatedAt ?? '未训练'}。`,
      items: Object.entries(config.strategies?.weights ?? {}).slice(0, 5).map(([id, weight]) => ({ id, label: id, status: 'weight', summary: `权重 ${weight}` })),
    },
    {
      id: 'errors', label: '错误', count: count("SELECT COUNT(*) AS n FROM memory_audit WHERE status = 'pending'"),
      note: '待处理审计与盲区；不是“已解决”。',
      items: (() => { try { return db.prepare('SELECT * FROM memory_audit WHERE status = ? ORDER BY created_at DESC LIMIT 5').all('pending').map(row => ({ id: row.id, at: row.created_at, label: row.title ?? row.code, status: row.severity, summary: row.detail })) } catch { return [] } })(),
    },
    {
      id: 'evolution', label: '演化', count: traces.length + candidates.length,
      note: '参数轨迹与候选；只有通过样本外验证才进入生产。',
      items: [
        ...candidates.slice(0, 3).map(item => ({ id: item.id, at: item.createdAt, label: `候选 ${item.status}`, status: item.status, summary: `${item.sample} 笔 · ${item.reason ?? ''}` })),
        ...traces.slice(0, 2).map(item => ({ id: item.id, at: item.at, label: item.reason, status: item.source, summary: `权重 ${JSON.stringify(item.weights ?? {})}` })),
      ],
    },
  ]
  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    totals: Object.fromEntries(categories.map(category => [category.id, category.count])),
    categories,
    researchTypes: researchCounts(),
    caveat: '知识核心只索引已有证据；经验自动验证晋级，人工可事后否决；空分类表示还没学会，不代表没有风险。',
  }
}
