/**
 * Evolution data contract.
 *
 * The evolution views are only as good as what the engine writes down at the
 * source. This module freezes the minimum field set each event family must
 * carry, so a missing field shows up as a contract gap instead of an empty
 * panel. New fields are additive: bump CONTRACT_VERSION and add a row.
 *
 * Path syntax is dot-based; `get` tolerates arrays and missing objects.
 */
export const CONTRACT_VERSION = 2

export const CONTRACT = {
  'market.snapshot': {
    label: '行情快照',
    fields: [
      ['session.runId', '所属运行'],
      ['stats.equity', '权益'],
      ['stats.pnl', '浮动盈亏'],
      ['stats.openPositions', '持仓明细'],
      ['stats.costs', '费用/滑点/资金费'],
      ['risk.group', '风险等级'],
      ['risk.summary', '风险摘要'],
      ['configHash', '配置指纹'],
      ['strategies.weights', '策略权重'],
      ['timing.avgMs', '采集耗时'],
      ['dataNotes', '数据源降级标记'],
      ['failures', '失败标的'],
      ['regimeCounts', '市场状态分布'],
      ['market', '市场宽度'],
    ],
  },
  decision: {
    label: '决策',
    fields: [
      ['evidence', '证据引用'],
      ['snapshotId', '快照引用'],
      ['inputs.price', '当时价格'],
      ['inputs.features', '特征输入'],
      ['outputs.action', '输出动作'],
      ['reasoning', '推理贡献'],
      ['portfolio.equity', '决策时权益'],
      ['risk.group', '决策时风险'],
      ['dataQuality.availability', '数据质量'],
      ['configHash', '配置指纹'],
    ],
  },
  'execution.order': {
    label: '委托/成交',
    fields: [
      ['evidence', '证据引用'],
      ['decisionEventId', '关联决策'],
      ['plan.entry', '计划入场'],
      ['notional', '名义价值'],
      ['margin', '保证金'],
      ['leverage', '杠杆'],
      ['slippageBps', '滑点'],
      ['fees', '费用明细'],
      ['holdingMs', '持有时间'],
      ['exitReason', '退出原因'],
    ],
  },
  'risk.action': {
    label: '风险动作',
    fields: [
      ['risk.group', '风险等级'],
      ['risk.summary', '风险摘要'],
      ['risk.triggers', '触发项'],
      ['portfolio.equity', '处置时权益'],
    ],
  },
  'brain.report': {
    label: '盘面大脑',
    fields: [
      ['model', '模型'],
      ['report.stance', '立场'],
      ['report.conviction', '置信度'],
      ['latencyMs', '耗时'],
      ['promptVersion', '提示词版本'],
      ['usage', 'token 用量'],
    ],
  },
  review: {
    label: '复盘',
    fields: [
      ['pnl', '盈亏'],
      ['pnlPct', '收益率'],
      ['trades', '成交数'],
      ['winRate', '胜率'],
      ['profitFactor', '盈亏比'],
      ['byRegime', '分市场状态'],
      ['findings', '结论'],
    ],
  },
  'scenario': {
    label: '研究快照',
    fields: [
      ['metrics.equity', '权益'],
      ['metrics.pnl', '盈亏'],
      ['metrics.trades', '成交数'],
      ['metrics.winRate', '胜率'],
      ['metrics.fees', '费用'],
      ['metrics.maxDrawdownPct', '最大回撤'],
      ['metrics.expectancy', '期望'],
      ['eventIds', '关联事件'],
      ['dataAsOf', '数据截止'],
    ],
  },
}

function getPath(object, path) {
  let cursor = object
  for (const part of String(path).split('.')) {
    if (cursor === null || cursor === undefined) return undefined
    cursor = cursor[part]
  }
  return cursor
}

function present(value, path = '') {
  if (value === null || value === undefined || value === '') return false
  if (Array.isArray(value)) {
    // Empty lists are meaningful for failures/dataNotes/openPositions, but an
    // empty evidence list means the decision has no citation at all.
    if (path.endsWith('evidence') || path === 'eventIds') return value.length > 0
    return true
  }
  if (typeof value === 'object') return true
  return true
}

/** Inspect recent events and report per-field coverage. Read-only. */
export function contractAudit(db, { limit = 400, since = 0 } = {}) {
  if (!since) {
    try {
      const row = db.prepare('SELECT value FROM memory_meta WHERE key = ?').get(`contract.since.v${CONTRACT_VERSION}`)
      since = Number(row?.value ?? 0) || 0
    } catch { since = 0 }
  }
  const types = Object.entries(CONTRACT).map(([type, spec]) => {
    const rows = since > 0
      ? db.prepare('SELECT payload FROM memory_events WHERE type = ? AND occurred_at >= ? ORDER BY occurred_at DESC LIMIT ?').all(type, since, limit)
      : db.prepare('SELECT payload FROM memory_events WHERE type = ? ORDER BY occurred_at DESC LIMIT ?').all(type, limit)
    const fields = spec.fields.map(([path, label]) => {
      let missing = 0
      for (const row of rows) {
        let payload
        try { payload = JSON.parse(row.payload || '{}') } catch { payload = {} }
        if (!present(getPath(payload, path), path)) missing += 1
      }
      return { path, label, missing, coveragePct: rows.length ? Math.round(((rows.length - missing) / rows.length) * 1000) / 10 : null }
    })
    const cells = rows.length * fields.length
    const missing = fields.reduce((sum, field) => sum + field.missing, 0)
    return {
      type, label: spec.label, total: rows.length, fields,
      coveragePct: cells ? Math.round(((cells - missing) / cells) * 1000) / 10 : null,
    }
  }).filter(item => item.total > 0)
  const cells = types.reduce((sum, item) => sum + item.total * item.fields.length, 0)
  const missing = types.reduce((sum, item) => sum + item.fields.reduce((s, field) => s + field.missing, 0), 0)
  return {
    version: CONTRACT_VERSION,
    since: since || null,
    overallPct: cells ? Math.round(((cells - missing) / cells) * 1000) / 10 : null,
    scanned: types.reduce((sum, item) => sum + item.total, 0),
    types,
  }
}
