/**
 * D-01 Evolution Memory — data audit (private enhancement).
 *
 * Capture must never drop raw evidence, so the engine writes what it sees even
 * when a field is missing or out of range. This module turns those defects into
 * explicit audit rows: a deterministic rule scan, a human correction path, and
 * an optional AI batch suggestion. Nothing is silently "repaired": every patch
 * carries an actor and a note, and the original value is kept in the audit row.
 */
import { createHash } from 'node:crypto'
import { memoryDb } from './store.js'
import { request as netRequest } from '../../net.js'

const RULES = {
  snapshot_instruments_missing: { severity: 'critical', label: '快照缺少标的数组', fixable: false },
  instrument_price_invalid: { severity: 'critical', label: '标的价格无效（≤0 或非数字）', fixable: true },
  bar_time_missing: { severity: 'warning', label: '标的缺少 K 线时间', fixable: true },
  decision_action_invalid: { severity: 'warning', label: '决策动作不在枚举内', fixable: true },
  decision_direction_invalid: { severity: 'warning', label: '决策方向不在枚举内', fixable: true },
  conviction_out_of_range: { severity: 'warning', label: '置信度不在 0–1', fixable: true },
  decision_instrument_missing: { severity: 'warning', label: '决策缺少标的', fixable: false },
  // 证据完整度已有独立度量；旧决策在采集上线前本就没有引用，属于历史事实，
  // 不能按“当前风险”处理，否则会长期把所有标的的仓位减半。
  decision_evidence_missing: { severity: 'info', label: '决策缺少证据引用', fixable: true },
  order_price_invalid: { severity: 'warning', label: '委托价格无效', fixable: true },
  order_side_invalid: { severity: 'warning', label: '委托方向无效', fixable: true },
  graph_orphan_edge: { severity: 'critical', label: '图投影存在孤儿边', fixable: true },
  scenario_partial: { severity: 'info', label: '快照证据不完整（仅提示）', fixable: false },
}


// 每条规则都要能回答四个问题：这是什么、为什么会出现、会影响什么、怎么处理。
// 这些文字直接展示在审计抽屉里，避免用户只看到一条英文规则名。
export const AUDIT_EXPLAIN = {
  snapshot_instruments_missing: {
    what: '一次行情快照里没有任何标的，引擎当时看到的是一张空行情。',
    why: '数据源整体失败、请求超时，或采集发生在启动早期还没有行情。',
    impact: '如果发生在决策时，决策没有可依据的价格；回放也无法还原当时盘面。',
    fix: '先查上游数据源和网络，再重跑；不要用补出来的价格长期替代真实行情。',
  },
  instrument_price_invalid: {
    what: '某个标的的价格是 0、负数或非数字。',
    why: '上游返回空值、币种换算失败，或解析到了错误的字段。',
    impact: '无法计算仓位、止损和盈亏，属于关键问题，会暂停该标的开仓。',
    fix: '优先回源确认最新价格；应急可在补丁里填人工核验过的价格，并注明来源。',
  },
  bar_time_missing: {
    what: '标的缺少 K 线时间戳。',
    why: '部分美股/A 股日线接口不返回 lastBarTs，或缓存写入时丢了字段。',
    impact: '时效校验无法判断数据是否新鲜，回放时不知道这根 K 线的截止时间。',
    fix: '用该市场最近交易日补 lastBarTs；确认与价格来自同一根 K 线。',
  },
  decision_action_invalid: {
    what: '决策动作不在 long/short/wait/close/watch/buy/sell/hold/none 之内。',
    why: '上游模型或旧版本写入了别名/空值。',
    impact: '统计和回放无法归类这笔决策。',
    fix: '按语义归一（buy→long、sell→short、hold→none），无法判断就保留原值并标注。',
  },
  decision_direction_invalid: {
    what: '决策方向不是 long/short/flat/wait。',
    why: '与动作字段混写，或信号层返回了未定义枚举。',
    impact: '方向统计与镜像实验会失真。',
    fix: '按动作推导方向；推导不出时置 flat，并保留原值在审计记录里。',
  },
  conviction_out_of_range: {
    what: '置信度不在 0–1 区间。',
    why: '有人把百分比（如 62）当成了 0–1 小数写入。',
    impact: '阈值比较和仓位缩放会严重失真。',
    fix: '夹取到 0–1；若原值是百分比，先除以 100。',
  },
  decision_instrument_missing: {
    what: '决策事件没有标的代码。',
    why: '采集时上下文为空，或旧版本字段名不一致。',
    impact: '无法归因到具体标的，轨迹里只能显示全局。',
    fix: '回查同一 run 的行情快照补标的；找不到就保留为未知，不能猜。',
  },
  decision_evidence_missing: {
    what: '决策没有引用任何行情/信号证据，回放时只能看到结论。',
    why: '多数是采集上线前的历史决策，当时还没有证据字段；也可能是新版本采集遗漏。',
    impact: '不影响当前下单，但会让“为什么开这一单”无法复核；属于提示级。',
    fix: '新决策应自动带 evidence；历史决策可标记“已知历史”或补一条人工复核引用。',
  },
  order_price_invalid: {
    what: '委托价格无效。',
    why: '纸面撮合拿到了空价格，或成交回报缺字段。',
    impact: '无法核对成交与滑点。',
    fix: '用同标的同时间的行情补价，并注明是回填；不能编造成交价。',
  },
  order_side_invalid: {
    what: '委托方向不在 long/short/buy/sell。',
    why: '旧版本或外部接入写入了别名。',
    impact: '开平仓方向统计错误。',
    fix: '按语义归一；无法判断时保留原值并标注。',
  },
  graph_orphan_edge: {
    what: '图投影里有一条边指向不存在的节点。',
    why: '采集升级过程中旧节点被裁剪，但边还在。',
    impact: '图谱会出现断头线，不影响引擎；图是派生数据，可重建。',
    fix: '自动清理孤儿边；如需保留关系，从事件重新投影。',
  },
  scenario_partial: {
    what: '这一轮的研究快照证据不完整。',
    why: '运行早期采集尚未齐全，或部分事件缺失。',
    impact: '回放能看到结论，但证据链不完整；不影响实时交易。',
    fix: '把它当“部分可证”，不要据此做强结论；后续轮次会补齐。',
  },
}

const ACTIONS = new Set(['long', 'short', 'wait', 'close', 'watch', 'buy', 'sell', 'hold', 'none'])
const DIRECTIONS = new Set(['long', 'short', 'flat', 'wait', null, undefined])
const SIDES = new Set(['long', 'short', 'buy', 'sell'])
const STATUS = new Set(['pending', 'fixed', 'auto_fixed', 'ignored'])

function dbOf(db) { return db ?? memoryDb() }
function parse(text, fallback = null) {
  if (text === null || text === undefined || text === '') return fallback
  if (typeof text === 'object') return text
  try { return JSON.parse(text) } catch { return fallback }
}
function auditId(rule, eventId, payload) {
  return `aud:${rule}:${eventId}:${shaOf(payload).slice(0, 10)}`
}
function shaOf(value) {
  return createHash('sha1').update(JSON.stringify(value ?? null)).digest('hex')
}
function record(db, issue) {
  const id = issue.id
  const exists = db.prepare('SELECT status FROM memory_audit WHERE id = ?').get(id)
  if (exists) return false
  db.prepare(`INSERT INTO memory_audit
    (id, event_id, instrument, kind, severity, rule, message, status, patch, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).run(
    id, issue.eventId, issue.instrument ?? null, issue.kind ?? null,
    issue.severity, issue.rule, issue.message ?? null,
    issue.patch ? JSON.stringify(issue.patch) : null, Date.now(),
  )
  return true
}

/** Scan recent events and rebuild the pending audit queue. */
export function scanAudit(db, { limit = 4000 } = {}) {
  db = dbOf(db)
  const rows = db.prepare('SELECT * FROM memory_events ORDER BY occurred_at DESC LIMIT ?').all(limit)
  let created = 0
  for (const row of rows) {
    const payload = parse(row.payload, {}) ?? {}
    const eventId = row.event_id
    const kind = row.type
    if (row.type === 'market.snapshot') {
      const list = Array.isArray(payload.instruments) ? payload.instruments : null
      if (!list || list.length === 0) {
        created += record(db, { id: auditId('snapshot_instruments_missing', eventId, payload), eventId, kind, severity: RULES.snapshot_instruments_missing.severity, rule: 'snapshot_instruments_missing', message: '快照没有可用的标的行，必须回到原始行情排查' })
      }
      for (const item of list ?? []) {
        if (!(Number(item.price) > 0)) {
          created += record(db, { id: auditId('instrument_price_invalid', eventId, { key: item.key, price: item.price }), eventId, instrument: item.key ?? null, kind, severity: 'critical', rule: 'instrument_price_invalid', message: `价格 ${item.price ?? '空'} 无法用于计算`, patch: { key: item.key, price: null } })
        }
        if (!item.lastBarTs) {
          created += record(db, { id: auditId('bar_time_missing', eventId, { key: item.key, ts: payload.ts }), eventId, instrument: item.key ?? null, kind, severity: 'warning', rule: 'bar_time_missing', message: '缺少最后一根 K 线时间，无法判断时效', patch: { key: item.key, lastBarTs: payload.ts ?? row.occurred_at } })
        }
      }
    } else if (row.type === 'decision') {
      if (payload.action != null && !ACTIONS.has(String(payload.action))) {
        created += record(db, { id: auditId('decision_action_invalid', eventId, payload), eventId, instrument: row.instrument, kind, severity: 'warning', rule: 'decision_action_invalid', message: `动作「${payload.action}」不在 long/short/wait/close/watch 内`, patch: { action: normalizeAction(payload.action) } })
      }
      if (!DIRECTIONS.has(payload.direction ?? null)) {
        created += record(db, { id: auditId('decision_direction_invalid', eventId, payload), eventId, instrument: row.instrument, kind, severity: 'warning', rule: 'decision_direction_invalid', message: `方向「${payload.direction}」无效`, patch: { direction: null } })
      }
      if (payload.conviction != null && !(Number(payload.conviction) >= 0 && Number(payload.conviction) <= 1)) {
        created += record(db, { id: auditId('conviction_out_of_range', eventId, payload), eventId, instrument: row.instrument, kind, severity: 'warning', rule: 'conviction_out_of_range', message: `置信度 ${payload.conviction} 越界`, patch: { conviction: Math.max(0, Math.min(1, Number(payload.conviction) || 0)) } })
      }
      if (!payload.key && !payload.instrument) {
        created += record(db, { id: auditId('decision_instrument_missing', eventId, payload), eventId, kind, severity: 'warning', rule: 'decision_instrument_missing', message: '决策没有标的，无法归属' })
      }
      if (!Array.isArray(payload.evidence) || payload.evidence.length === 0) {
        // 旧决策（采集上线前）没有证据是历史事实，不能反复生成待办；
        // 只有“本应带证据却没有”的新决策才进入审计队列。
        const legacy = payload.evidenceLegacy === true
        if (!legacy) {
          created += record(db, { id: auditId('decision_evidence_missing', eventId, payload), eventId, instrument: row.instrument, kind, severity: 'warning', rule: 'decision_evidence_missing', message: '决策没有证据引用，回放会失去依据', patch: { evidence: [] } })
        } else {
          db.prepare("UPDATE memory_audit SET status = 'ignored', note = ? WHERE event_id = ? AND rule = 'decision_evidence_missing' AND status = 'pending'")
            .run('采集上线前的历史决策，无法回填；已标记为历史已知', eventId)
        }
      }
    } else if (row.type === 'execution.order') {
      if (payload.price != null && !(Number(payload.price) > 0)) {
        created += record(db, { id: auditId('order_price_invalid', eventId, payload), eventId, instrument: row.instrument, kind, severity: 'warning', rule: 'order_price_invalid', message: `成交价 ${payload.price} 无效`, patch: { price: null } })
      }
      if (payload.side != null && !SIDES.has(String(payload.side))) {
        created += record(db, { id: auditId('order_side_invalid', eventId, payload), eventId, instrument: row.instrument, kind, severity: 'warning', rule: 'order_side_invalid', message: `方向「${payload.side}」无效`, patch: { side: null } })
      }
    }
  }
  // 图投影是派生数据，孤儿边不承载原始证据：扫描时直接清理并保留计数，
  // 而不是为每条边生成一条会阻断开仓的 critical 待办。历史遗留的同类待办
  // 一并结案，避免旧数据把新决策永久锁死。
  const orphans = db.prepare(`SELECT e.edge_id FROM memory_graph_edges e
    LEFT JOIN memory_graph_nodes a ON a.node_id = e.from_id
    LEFT JOIN memory_graph_nodes b ON b.node_id = e.to_id
    WHERE a.node_id IS NULL OR b.node_id IS NULL`).all()
  if (orphans.length) {
    const del = db.prepare('DELETE FROM memory_graph_edges WHERE edge_id = ?')
    for (const edge of orphans) del.run(edge.edge_id)
    db.prepare("UPDATE memory_audit SET status = 'auto_fixed', resolved_at = ?, note = ? WHERE rule = 'graph_orphan_edge' AND status = 'pending'")
      .run(Date.now(), `清理 ${orphans.length} 条孤儿投影边（图可由事件重建）`)
  }
  // 旧版本把“缺证据引用”记成 warning；这里按新口径降级为 info（历史事实），
  // 避免升级后所有标的被永久按“谨慎”减半。
  db.prepare("UPDATE memory_audit SET severity = 'info' WHERE rule = 'decision_evidence_missing' AND status = 'pending' AND severity != 'info'").run()
  db.prepare("INSERT OR REPLACE INTO memory_meta (key, value) VALUES ('audit.last_scan', ?)").run(String(Date.now()))
  return { created, scanned: rows.length, cleanedEdges: orphans.length, summary: auditSummary(db) }
}

function normalizeAction(action) {
  const value = String(action ?? '').toLowerCase()
  if (['buy', 'long', '开多', '做多'].includes(value)) return 'long'
  if (['sell', 'short', '开空', '做空'].includes(value)) return 'short'
  if (['close', '平仓'].includes(value)) return 'close'
  if (['watch', '观察'].includes(value)) return 'watch'
  return 'wait'
}

export function auditSummary(db) {
  db = dbOf(db)
  const rows = db.prepare('SELECT status, severity, COUNT(*) AS n FROM memory_audit GROUP BY status, severity').all()
  const byStatus = { pending: 0, fixed: 0, auto_fixed: 0, ignored: 0 }
  const bySeverity = { critical: 0, warning: 0, info: 0 }
  for (const row of rows) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + row.n
    if (row.status === 'pending') bySeverity[row.severity] = (bySeverity[row.severity] ?? 0) + row.n
  }
  const lastScan = Number(db.prepare("SELECT value FROM memory_meta WHERE key = 'audit.last_scan'").get()?.value ?? 0)
  return { rules: Object.keys(RULES).length, pending: byStatus.pending, byStatus, bySeverity, lastScan, total: rows.reduce((sum, row) => sum + row.n, 0) }
}

export function listAudit(db, { status = 'pending', severity = '', rule = '', limit = 60 } = {}) {
  db = dbOf(db)
  const where = []
  const args = []
  if (status && status !== 'all') { where.push('status = ?'); args.push(status) }
  if (severity) { where.push('severity = ?'); args.push(severity) }
  if (rule) { where.push('rule = ?'); args.push(rule) }
  const rows = db.prepare(`SELECT * FROM memory_audit ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, created_at DESC LIMIT ?`).all(...args, limit)
  return { rows: rows.map(row => ({ ...row, patch: parse(row.patch) })), summary: auditSummary(db), groups: auditGroups(db, { status, severity }) }
}

/**
 * Group identical findings so 260 rows of the same rule become one readable card.
 * The group keeps the newest sample, affected instruments and a plain-language
 * explanation; the raw rows stay available by `rule` for drill-down.
 */
export function auditGroups(db, { status = 'pending', severity = '' } = {}) {
  db = dbOf(db)
  const where = []
  const args = []
  if (status && status !== 'all') { where.push('status = ?'); args.push(status) }
  if (severity) { where.push('severity = ?'); args.push(severity) }
  const rows = db.prepare(`SELECT * FROM memory_audit ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 3000`).all(...args)
  const groups = new Map()
  for (const row of rows) {
    const key = row.rule
    const group = groups.get(key) ?? {
      rule: key, severity: row.severity, count: 0, latest: row.created_at, oldest: row.created_at,
      instruments: new Set(), sampleIds: [], sample: null,
      label: RULES[key]?.label ?? key, explain: AUDIT_EXPLAIN[key] ?? null,
    }
    group.count += 1
    group.latest = Math.max(group.latest, row.created_at)
    group.oldest = Math.min(group.oldest, row.created_at)
    if (row.instrument) group.instruments.add(row.instrument)
    if (group.sampleIds.length < 5) group.sampleIds.push(row.id)
    if (!group.sample) group.sample = { id: row.id, eventId: row.event_id, instrument: row.instrument, message: row.message, patch: parse(row.patch) }
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => {
    const rank = { critical: 0, warning: 1, info: 2 }
    return (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || b.count - a.count
  }).map(group => ({ ...group, instruments: [...group.instruments].slice(0, 12) }))
}

/** Human reviewed and accepted as historical; keeps the row for the record. */
export function ignoreAudit(db, { rule = '', ids = [], note = '' } = {}) {
  db = dbOf(db)
  const targets = Array.isArray(ids) && ids.length ? ids : null
  if (!targets && !rule) return { ok: false, error: '需要 rule 或 ids' }
  const now = Date.now()
  if (targets) {
    const stmt = db.prepare("UPDATE memory_audit SET status = 'ignored', actor = 'human', note = ?, resolved_at = ? WHERE id = ? AND status = 'pending'")
    let changed = 0
    for (const id of targets.slice(0, 500)) changed += stmt.run(String(note ?? '人工标记为历史已知').slice(0, 200), now, id).changes
    return { ok: true, changed }
  }
  const result = db.prepare("UPDATE memory_audit SET status = 'ignored', actor = 'human', note = ?, resolved_at = ? WHERE rule = ? AND status = 'pending'")
    .run(String(note ?? '人工标记为历史已知').slice(0, 200), now, rule)
  return { ok: true, changed: result.changes }
}

function loadEvent(db, eventId) {
  if (!eventId) return null
  const row = db.prepare('SELECT * FROM memory_events WHERE event_id = ?').get(eventId)
  if (!row) return null
  return { ...row, payload: parse(row.payload, {}) ?? {} }
}

function patchSnapshot(payload, patch) {
  if (!Array.isArray(payload.instruments)) return false
  const key = patch.key
  let changed = false
  for (const item of payload.instruments) {
    if (key && item.key !== key) continue
    for (const [field, value] of Object.entries(patch)) {
      if (field === 'key') continue
      if (value === undefined) continue
      item[field] = value
      changed = true
    }
  }
  return changed
}

/** Apply one human-approved correction. */
export function fixAudit(db, id, { patch, note = '', actor = 'human' } = {}) {
  db = dbOf(db)
  const row = db.prepare('SELECT * FROM memory_audit WHERE id = ?').get(id)
  if (!row) throw new Error('审计记录不存在')
  if (row.status !== 'pending') return { ok: false, error: `该记录状态为 ${row.status}，无需重复修复` }
  const rule = RULES[row.rule]
  if (!rule || !rule.fixable) return { ok: false, error: '该规则不支持人工改写，请回到原始数据排查' }
  let next = patch
  if (!next || typeof next !== 'object') next = parse(row.patch, {})
  if (row.rule === 'graph_orphan_edge') {
    const edgeId = next?.edgeId ?? parse(row.patch, {})?.edgeId
    db.prepare('DELETE FROM memory_graph_edges WHERE edge_id = ?').run(edgeId)
    db.prepare("UPDATE memory_audit SET status = 'fixed', actor = ?, note = ?, resolved_at = ? WHERE id = ?").run(actor, note || '删除孤儿边', Date.now(), id)
    return { ok: true, fixed: 'graph_orphan_edge' }
  }
  const event = loadEvent(db, row.event_id)
  if (!event) return { ok: false, error: '事件已不存在，无法修复' }
  const payload = event.payload
  let changed = false
  if (event.type === 'market.snapshot') changed = patchSnapshot(payload, next)
  else {
    for (const [field, value] of Object.entries(next)) {
      if (field === 'key') continue
      if (value === undefined) continue
      payload[field] = value
      changed = true
    }
  }
  if (!changed) return { ok: false, error: '补丁没有产生变化' }
  const hash = shaOf(payload)
  db.prepare('UPDATE memory_events SET payload = ?, payload_hash = ? WHERE event_id = ?').run(JSON.stringify(payload), hash, event.event_id)
  db.prepare("UPDATE memory_audit SET status = 'fixed', patch = ?, actor = ?, note = ?, resolved_at = ? WHERE id = ?").run(JSON.stringify(next), actor, note || null, Date.now(), id)
  return { ok: true, eventId: event.event_id, payload }
}

/** Deterministic normalization; the LLM may refine what rules cannot infer. */
export async function autoFixAudit(db, { config = null, limit = 30, useLlm = true, rule = '' } = {}) {
  db = dbOf(db)
  scanAudit(db, { limit: 2000 })
  const pending = rule
    ? db.prepare("SELECT * FROM memory_audit WHERE status = 'pending' AND rule = ? LIMIT ?").all(rule, limit)
    : db.prepare("SELECT * FROM memory_audit WHERE status = 'pending' LIMIT ?").all(limit)
  let fixed = 0
  const skipped = []
  const applied = []
  for (const row of pending) {
    const patch = parse(row.patch, {}) ?? {}
    if (row.rule === 'conviction_out_of_range' || row.rule === 'decision_action_invalid' || row.rule === 'bar_time_missing' || row.rule === 'graph_orphan_edge') {
      try {
        const result = fixAudit(db, row.id, { patch, note: '规则归一化（自动）', actor: 'auto' })
        if (result.ok) { fixed += 1; applied.push({ id: row.id, rule: row.rule }) }
      } catch { skipped.push(row.id) }
    }
  }
  let ai = null
  const remaining = rule
    ? db.prepare("SELECT * FROM memory_audit WHERE status = 'pending' AND severity != 'info' AND rule = ? LIMIT 12").all(rule)
    : db.prepare("SELECT * FROM memory_audit WHERE status = 'pending' AND severity != 'info' LIMIT 12").all()
  if (useLlm && remaining.length && config?.llm?.enabled && config?.llm?.apiKey && config?.llm?.baseUrl) {
    try {
      const brief = remaining.map(row => ({ id: row.id, rule: row.rule, severity: row.severity, message: row.message, event: row.event_id, instrument: row.instrument, suggested: parse(row.patch, {}) }))
      const response = await netRequest(`${String(config.llm.baseUrl).replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.llm.apiKey}` },
        body: JSON.stringify({
          model: config.llm.model || 'deepseek-chat',
          temperature: 0.1,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: '你是量化数据审计员。只输出 JSON：{"fixes":[{"id":"审计id","patch":{...},"note":"理由"}]}。只允许修正 action/direction/conviction/evidence/price/lastBarTs/side；不能编造行情，不能改 run_id。无法确定的条目不要输出。' },
            { role: 'user', content: JSON.stringify(brief) },
          ],
        }),
        timeout: 30000,
      })
      const content = response?.choices?.[0]?.message?.content
      const parsed = typeof content === 'string' ? JSON.parse(content.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()) : null
      for (const fix of parsed?.fixes ?? []) {
        const target = remaining.find(row => row.id === fix.id)
        if (!target) continue
        const result = fixAudit(db, fix.id, { patch: fix.patch, note: `AI 建议：${String(fix.note ?? '').slice(0, 120)}`, actor: 'ai' })
        if (result.ok) { fixed += 1; applied.push({ id: fix.id, rule: target.rule, ai: true }) }
      }
      ai = { suggested: parsed?.fixes?.length ?? 0 }
    } catch (error) {
      ai = { error: String(error?.message ?? error) }
    }
  }
  return { fixed, applied, skipped, ai, summary: auditSummary(db) }
}

export { RULES, STATUS }
