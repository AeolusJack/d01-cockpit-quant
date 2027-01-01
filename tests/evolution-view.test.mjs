import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildEvolutionView, readDecisionLog, sanitizeTraceRecord, resolveEvolutionSources,
  EVOLUTION_VIEW_SCHEMA, EVOLUTION_VIEW_VERSION, RAW_LOG_RECENT_LIMIT, RAW_LOG_EXPORT_MAX, RAW_LOG_TTL_NOTE,
} from '../packages/d01-quant/quant/evolution-view.js'

const RELATIONS = new Set(['based_on', 'produced', 'reviewed_by', 'governed_by', 'evaluated_by', 'retained_by', 'traced_by'])

function traceLine(i, opts = {}) {
  const degraded = opts.degraded === true
  const valid = opts.valid === true
  return JSON.stringify({
    schema: 'd01.yuanxi.decision-trace.v1',
    id: `trc_fixture_${String(i).padStart(2, '0')}`,
    ts: 1797590000000 + i * 1000,
    key: i % 2 ? 'BTCUSDT' : 'ETHUSDT',
    label: i % 2 ? 'BTC' : 'ETH',
    market: 'crypto', kind: 'perp', live: true,
    title: degraded ? 'BTC · blocked (data_degraded)' : (valid ? 'BTC · long' : 'BTC · skip (model_unavailable)'),
    action: degraded ? 'blocked' : (valid ? 'open' : 'skip'),
    reasonCode: degraded ? 'data_degraded' : (valid ? 'model_signal' : 'model_unavailable'),
    reason: degraded ? '数据降级，阻断新开仓' : (valid ? '模型高置信做多' : '模型无有效信号（no_valid_forecast）'),
    model: { present: true, valid, version: valid ? 'fixture-active' : null, family: 'market', direction: valid ? 'long' : 'flat', highConf: valid, confidence: valid ? 0.21 : null, threshold: 0.14 },
    arbitration: { mode: 'model_primary', conflict: 'none', fallback: 'flat', driver: valid ? 'model' : 'flat', summary: 'fixture' },
    risk: { block: degraded, blockReasons: degraded ? ['data_degraded'] : [] },
    execution: { orders: valid ? 1 : 0 },
    outputs: { action: degraded ? 'blocked' : (valid ? 'open' : 'skip'), orderStatus: valid ? 'filled' : 'none', reasonCode: degraded ? 'data_degraded' : 'model_unavailable', reason: degraded ? '数据降级' : '无信号' },
    // Canaries that must never appear in the sanitized log/export.
    inputs: { secret: 'SECRET_CANARY_INPUT', apiKey: 'sk-SECRET-CANARY', bars: [1, 2, 3] },
    outputsRaw: { fullFeatures: [0.1, 0.2] },
  })
}

function setupFixture({ v3Ready = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'd01-evolution-view-'))
  const state = join(root, 'state')
  mkdirSync(join(state, 'yuanxi'), { recursive: true })
  mkdirSync(join(state, 'retention'), { recursive: true })
  const fm = join(root, 'fullmarket-state')
  mkdirSync(join(fm, 'evolution'), { recursive: true })
  const traces = []
  for (let i = 1; i <= 25; i += 1) traces.push(traceLine(i, { degraded: i <= 3, valid: i >= 23 }))
  writeFileSync(join(state, 'yuanxi', 'decision-traces.jsonl'), traces.join('\n') + '\n')
  writeFileSync(join(state, 'retention', 'status.json'), JSON.stringify({
    lastRunAt: '2026-12-18T11:24:28.081Z', mode: 'apply', errors: [], warnings: [], runs: [{ at: 1 }],
    tiers: { hot: 4096, warm: 2048, cold: 1024, archive: 512, backup: 8192, models: 100, cache: 50, total: 16000 },
    summary: { executionArchived: 9, worldArchived: 8, messagesArchived: 0, memorySnapshotsArchived: 0, rollupsWritten: 2, archiveBytesBefore: 100, archiveBytesAfter: 512 },
    backup: { id: 'retention-fixture', enabled: true, files: ['a'], bytes: 8192 },
  }))
  writeFileSync(join(state, 'paper.json'), JSON.stringify({ equity: 1234.5, positions: { BTCUSDT: { qty: 1 } }, trades: [{ id: 't1' }, { id: 't2' }] }))
  writeFileSync(join(state, 'session.json'), JSON.stringify({ status: 'running', runId: 'run-fixture', goals: { profitPct: 3, hours: 168 }, opens: 0, trades: 0 }))
  writeFileSync(join(state, 'last-snapshot.json'), JSON.stringify({
    universeSize: 7, yuanxi: { covered: ['AUSDT', 'BUSDT', 'CUSDT', 'DUSDT', 'EUSDT', 'FUSDT', 'GUSDT'] },
    dataNotes: [{ kind: 'degraded', reason: 'r1' }, { kind: 'degraded', reason: 'r2' }, { kind: 'degraded', reason: 'r3' }, { kind: 'info', reason: 'ok' }],
  }))
  writeFileSync(join(root, 'evidence-audit.json'), JSON.stringify({
    generated_at: '2026-12-18T10:48:03.576Z', evidence_dim: 73,
    evidence_groups: { event: 10, calibration: 10, global: 8, memory: 14, narrative: 8, history: 8, fills: 6, evolution: 9 },
    records: { by_kind: { decision: 5, fill: 2, review: 1 } },
    coverage: {
      now: { cells: 10, feature_mask_ratio: 0.55, feature_counts_by_group: { event: 10, memory: 14 } },
      tail_since_2026_12_04: { cells: 100, feature_mask_ratio: 0.05, first_ts: '2026-12-04T20:00:00Z', last_ts: '2026-12-18T08:00:00Z' },
    },
    findings: [{ code: 'f1' }, { code: 'f2' }],
    limitations: ['recent-only'],
  }))
  const rounds = [1, 2, 3].map(n => ({ round: n, at: `2026-12-18T11:0${n}:00Z`, promoted: false, gate: { accepted: false, wins: n }, incumbent: 'ys-v3-fixture', candidate: `cand-${n}`, activeAfterRound: 'ys-v3-fixture', elapsedSec: 10 + n }))
  writeFileSync(join(fm, 'evolution', 'evolution_report.json'), JSON.stringify({ version: 'evolution-fixture', generatedAt: '2026-12-18T11:05:00Z', rounds }))
  writeFileSync(join(fm, 'evolution', 'lineage.jsonl'), '{"a":1}\n{"a":2}\n{"a":3}\n{"a":4}\n')
  const active = { version: 'ys-macro-fullmarket-fixture', family: 'fullmarket', label: '全市场 fixture', state: 'ready', active: true, paramCount: 500000, threshold: 0.14, featureSet: 'market', featureContract: { allEvidence: false, evidenceDim: null, inputDim: 361 } }
  const v3 = { version: 'ys-macro-v3_all-fixture', family: 'fullmarket', label: 'v3 fixture', state: 'ready', active: false, paramCount: 765000, threshold: 0.03, featureSet: 'all', featureContract: { allEvidence: true, evidenceDim: 73, inputDim: 434 } }
  const v2old = { version: 'ys-macro-ft-fixture', family: 'macro', label: 'old base', state: 'archived', active: false, paramCount: 137122, threshold: 0.1928419, featureSet: 'base' }
  const catalog = {
    ok: true, active: active.version, previous: null,
    current: {
      active: active.version, engine: 'macro', controlMode: 'model_primary', effectiveControlMode: 'model_primary', controlModeExplicit: 'model_primary', universeCount: 7,
      trading: { mode: 'paper', liveEnabled: false, liveReady: false, venue: 'okx', reasons: ['live off fixture'], keysReady: true },
      session: { status: 'running', runId: 'run-fixture', goals: { profitPct: 3, hours: 168 }, trades: 0, opens: 0 },
      loop: { alive: true, pid: 12345, kind: 'fullmarket', modelVersion: active.version, target: 'paper', ticks: 4, nextTickAt: '2026-12-18T16:03:00Z', lastError: null },
      activeModel: { version: active.version, family: active.family, label: active.label, featureSet: 'market', featureContract: active.featureContract, threshold: 0.14, profiles: ['4h', '8h'], symbolsCount: 7, state: 'ready', source: { kind: 'scan' } },
      config: { mode: 'primary', timeframe: '4h' },
      deploy: { updatedAt: Date.now() },
    },
    models: [active, v3, { ...v2old, version: 'ys-macro-v3_noev-fixture', family: 'fullmarket', featureSet: 'all', featureContract: { allEvidence: false, evidenceDim: 0 } }, v2old],
    training: [], registry: { importedCount: 0 },
    capabilities: { v3: v3Ready ? { ok: true, reasons: [] } : { ok: false, reasons: ['live_v3.py missing (fixture)'] }, targets: { live: { ok: false, reasons: ['live off'] } } },
    sources: { fullmarket: { stateDir: fm }, macro: {}, registry: '' },
  }
  const legacy = {
    lanes: [
      { id: 'market', label: '市场输入', note: 'old' }, { id: 'decision', label: '信号与决策', note: 'old' },
      { id: 'execution', label: '风险与执行', note: 'old' }, { id: 'review', label: '复盘', note: 'old' },
      { id: 'experience', label: '经验与验证', note: 'old' }, { id: 'evolution', label: '核心与进化', note: 'old' },
    ],
    nodes: [
      { id: 'c:decision', lane: 'decision', kind: 'decision', label: '做多决策', count: 25, filter: { type: 'decision' }, samples: [] },
      { id: 'c:open', lane: 'execution', kind: 'execution', label: '开仓成交', count: 1 },
      { id: 'c:close', lane: 'execution', kind: 'execution', label: '平仓成交', count: 2 },
      { id: 'c:core', lane: 'evolution', kind: 'core', label: '核心修正资产', count: 3 },
    ],
    edges: [{ from: 'c:open', to: 'c:close', relation: '持仓', count: 1 }],
    totals: { decisions: 25, orders: 3, reviews: 1, ticks: 4, coreCells: 3, auditPending: 0, experiences: 2, versions: 2 },
    quality: { completenessPct: 100, pendingAudit: 0, coreCells: 3, note: 'fixture quality' },
  }
  const cfg = { yuanxi: { engine: 'macro', enabled: true, autoFallback: false, fallbackEngine: 'flat', stalePolicy: 'flatten', mode: 'primary', timeframe: '4h' }, universe: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] }
  return {
    root, state, fm, catalog, legacy, cfg,
    sources: { evidenceAuditFile: join(root, 'evidence-audit.json') },
    cleanup() { try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ } },
  }
}

test('concept v2: 12 lanes, real counts, empty nodes and only real edges', () => {
  const fx = setupFixture()
  try {
    const view = buildEvolutionView({ stateRoot: fx.root, config: fx.cfg, catalog: fx.catalog, legacy: fx.legacy, sources: fx.sources, now: 1797595000000 })
    assert.equal(view.schema, EVOLUTION_VIEW_SCHEMA)
    assert.equal(view.version, EVOLUTION_VIEW_VERSION)
    assert.equal(view.concept.version, 'yuanshi.evolution.v2')
    assert.equal(view.conceptV2, view.concept)
    assert.equal(view.concept.lanes.length, 12)
    assert.deepEqual(view.concept.lanes.map(l => l.id), ['models', 'control', 'evidence', 'lifecycle', 'decisionChain', 'dualTrack', 'market', 'decision', 'execution', 'review', 'experience', 'evolution'])
    assert.equal(view.concept.lanes.find(l => l.id === 'models').empty, false)
    assert.equal(view.concept.lanes.find(l => l.id === 'dualTrack').empty, false)
    // legacy six phases survive, old nodes are carried into the v2 graph
    assert.equal(view.lanes.length, 6)
    assert.equal(view.concept.nodes.find(n => n.id === 'c:decision')?.count, 25)
    assert.equal(view.concept.nodes.find(n => n.id === 'c:decision')?.samples?.length, 0)
    const byId = new Map(view.concept.nodes.map(n => [n.id, n]))
    assert.equal(byId.get('n:model:active').meta.version, 'ys-macro-fullmarket-fixture')
    assert.equal(byId.get('n:model:active').meta.paramCount, 500000)
    assert.equal(byId.get('n:model:active').empty, false)
    assert.equal(byId.get('n:model:v3').count, 2)
    assert.equal(byId.get('n:model:training').count, 0)
    assert.equal(byId.get('n:model:training').empty, true)
    assert.equal(byId.get('n:control:mode').meta.effective, 'model_primary')
    assert.equal(byId.get('n:control:fallback').count, 0)
    assert.equal(byId.get('n:control:fallback').empty, true)
    assert.equal(byId.get('n:control:flat').count, 25)
    assert.equal(byId.get('n:evidence:records').count, 8)
    const groupDims = view.concept.nodes.filter(n => n.id.startsWith('n:evidence:group:')).reduce((sum, n) => sum + n.count, 0)
    assert.equal(groupDims, 73)
    assert.equal(byId.get('n:evidence:tail').count, 100)
    assert.equal(byId.get('n:evidence:tail').meta.maskRatio, 0.05)
    assert.equal(byId.get('n:life:hot').count, 4096)
    assert.equal(byId.get('n:life:hot').unit, 'bytes')
    assert.equal(byId.get('n:trace:ring').count, 25)
    assert.equal(byId.get('n:trace:blocked').count, 3)
    assert.equal(byId.get('n:track:paper').count, 2)
    assert.equal(byId.get('n:track:paper').meta.equity, 1234.5)
    assert.equal(byId.get('n:track:live').count, 0)
    assert.equal(byId.get('n:track:live').empty, true)
    assert.equal(byId.get('n:evo:rounds').count, 3)
    assert.equal(byId.get('n:evo:rejected').count, 3)
    assert.equal(byId.get('n:evo:lineage').count, 4)
    // edges: both ends exist, real positive counts, relation in the allowed enum
    assert.ok(view.concept.edges.length >= 5)
    for (const e of view.concept.edges) {
      assert.ok(RELATIONS.has(e.relation), `bad relation ${e.relation}`)
      assert.ok(byId.has(e.from), `missing from ${e.from}`)
      assert.ok(byId.has(e.to), `missing to ${e.to}`)
      assert.ok(e.count > 0, `edge ${e.from}->${e.to} has no count`)
    }
    const has = (from, to, relation) => view.concept.edges.some(e => e.from === from && e.to === to && e.relation === relation)
    assert.ok(has('c:decision', 'n:model:active', 'based_on'))
    assert.ok(has('c:decision', 'n:trace:ring', 'traced_by'))
    assert.ok(has('n:trace:ring', 'n:control:mode', 'governed_by'))
    assert.ok(has('n:model:v3', 'n:evidence:tail', 'based_on'))
    assert.ok(has('n:model:v3', 'n:evo:rounds', 'evaluated_by'))
    assert.ok(has('c:core', 'n:life:hot', 'retained_by'))
    assert.ok(has('n:track:paper', 'c:close', 'produced'))
    // no active->evidence edge because the deployed fixture model does not use evidence
    assert.equal(view.concept.edges.some(e => e.from === 'n:model:active' && e.to === 'n:evidence:records'), false)
    // legacy edges remain available separately, top-level still the legacy graph
    assert.equal(view.concept.legacyEdges.length, 1)
    assert.equal(view.edges.length, 1)
    assert.equal(view.nodes.length, 4)
  } finally { fx.cleanup() }
})

test('thirdPerson: 10 readable layers, real current state and whatToWatch (no old 4-coin/100000 hardcode)', () => {
  const fx = setupFixture()
  try {
    const view = buildEvolutionView({ stateRoot: fx.root, config: fx.cfg, catalog: fx.catalog, legacy: fx.legacy, sources: fx.sources, now: 1797595000000 })
    const tp = view.thirdPerson
    assert.equal(tp.version, 'yuanshi.evolution.v2')
    assert.equal(tp.generatedAt, new Date(1797595000000).toISOString())
    assert.deepEqual(tp.layers.map(l => l.id), ['data', 'models', 'control', 'evidence', 'memory', 'evolution', 'execution', 'retention', 'trace', 'trainingRoom'])
    for (const layer of tp.layers) {
      assert.ok(layer.title && layer.role && layer.headline, `layer ${layer.id} missing copy`)
      assert.ok(['ok', 'warn', 'error', 'empty', 'off'].includes(layer.status))
      assert.ok(Array.isArray(layer.metrics) && layer.metrics.length > 0, `layer ${layer.id} metrics`)
      assert.ok(Array.isArray(layer.warnings))
      assert.ok(Array.isArray(layer.evidence) && layer.evidence.length > 0, `layer ${layer.id} evidence`)
      for (const m of layer.metrics) assert.ok('label' in m && 'value' in m)
      assert.ok('empty' in layer)
    }
    const cs = tp.currentState
    assert.equal(cs.engine, 'macro')
    assert.equal(cs.controlMode, 'model_primary')
    assert.equal(cs.tradingMode, 'paper')
    assert.equal(cs.liveEnabled, false)
    assert.equal(cs.activeModel.version, 'ys-macro-fullmarket-fixture')
    assert.equal(cs.activeModel.paramCount, 500000)
    assert.equal(cs.activeLoop.pid, 12345)
    assert.equal(cs.activeLoop.target, 'paper')
    assert.equal(cs.paper.equity, 1234.5)
    assert.equal(cs.paper.positions, 1)
    assert.equal(cs.paper.trades, 2)
    assert.equal(cs.data.universeCount, 7)
    assert.equal(cs.data.degradedNotes, 3)
    assert.equal(cs.data.blockedTraces, 3)
    assert.equal(cs.evidence.groups, 8)
    assert.equal(cs.evidence.dims, 73)
    assert.equal(cs.evidence.records, 8)
    assert.equal(cs.evidence.activeModelUsesEvidence, false)
    assert.equal(cs.evolution.rounds, 3)
    assert.equal(cs.evolution.rejected, 3)
    assert.equal(cs.trainingJobs, 0)
    assert.equal(cs.v3.liveReady, true)
    const ids = tp.whatToWatch.map(w => w.id)
    assert.ok(ids.includes('data_degraded'))
    assert.ok(ids.includes('evidence_not_used_by_active'))
    assert.ok(ids.includes('evolution_rejected'))
    assert.ok(ids.includes('live_disabled'))
    assert.ok(ids.includes('v3_live_ready_not_active'))
    assert.ok(!ids.includes('v3_live_not_ready'))
    const evo = tp.layers.find(l => l.id === 'evolution')
    assert.match(evo.headline, /3 轮.*accepted 0 \/ rejected 3/)
    const traceLayer = tp.layers.find(l => l.id === 'trace')
    assert.match(traceLayer.warnings.join(' '), /trace/)
    // active fixture values are dynamic, not the old hardcoded 4 coins / 100000 paper
    const text = JSON.stringify(tp)
    assert.ok(!text.includes('BTC/ETH/SOL/BNB'))
    assert.ok(!text.includes('100000'))
    assert.ok(!text.includes('100,000'))
    assert.ok(text.includes('ys-macro-fullmarket-fixture'))
    assert.ok(text.includes('1234.5'))
    // switching v3 readiness changes the projection honestly
    const off = buildEvolutionView({ stateRoot: fx.root, config: fx.cfg, catalog: { ...fx.catalog, capabilities: { v3: { ok: false, reasons: ['live_v3.py missing (fixture)'] } } }, legacy: fx.legacy, sources: fx.sources })
    assert.ok(off.thirdPerson.whatToWatch.some(w => w.id === 'v3_live_not_ready'))
    assert.ok(!off.thirdPerson.whatToWatch.some(w => w.id === 'v3_live_ready_not_active'))
    assert.equal(off.thirdPerson.currentState.v3.liveReady, false)
  } finally { fx.cleanup() }
})

test('rawLog: recent <= 20, count/bytes real, no inputs/secrets in summaries or export', () => {
  const fx = setupFixture()
  try {
    const view = buildEvolutionView({ stateRoot: fx.root, config: fx.cfg, catalog: fx.catalog, legacy: fx.legacy, sources: fx.sources })
    const raw = view.rawLog
    assert.equal(raw.available, true)
    assert.equal(raw.kind, 'decision-traces.jsonl')
    assert.equal(raw.count, 25)
    assert.equal(raw.recentLimit, RAW_LOG_RECENT_LIMIT)
    assert.equal(raw.recent.length, 20)
    assert.equal(raw.recent[0].id, 'trc_fixture_25') // newest first
    assert.equal(raw.stats.sampleSize, 25)
    assert.equal(raw.stats.dataDegraded, 3)
    assert.equal(raw.stats.modelUnavailable, 19)
    assert.equal(raw.stats.blocked, 3)
    assert.equal(raw.stats.modelValid, 3)
    assert.match(raw.note, /尚未进入 v3 训练特征/)
    assert.match(raw.note, /不在普通页面全量铺开/)
    assert.equal(raw.export.maxLimit, RAW_LOG_EXPORT_MAX)
    assert.equal(raw.export.url, '/d01/api/memory/decision-log?format=jsonl&limit=500')
    const rawText = JSON.stringify(raw)
    assert.ok(!rawText.includes('SECRET_CANARY'))
    assert.ok(!rawText.includes('sk-SECRET'))
    assert.ok(!rawText.includes('fullFeatures'))
    assert.ok(!rawText.includes('"inputs"'))
    // sanitizer whitelist
    const one = sanitizeTraceRecord(JSON.parse(traceLine(1)))
    assert.deepEqual(Object.keys(one).filter(k => k === 'inputs' || k === 'outputsRaw'), [])
    assert.equal(one.key, 'BTCUSDT')
    assert.equal(one.modelValid, false)
    assert.equal(one.explain, true)
    // jsonl export
    const jl = readDecisionLog({ stateRoot: fx.root, limit: 5, format: 'jsonl', sources: fx.sources })
    assert.equal(jl.format, 'jsonl')
    assert.equal(jl.count, 5)
    assert.equal(jl.redacted, true)
    const rows = jl.jsonl.split('\n').map(line => JSON.parse(line))
    assert.equal(rows.length, 5)
    assert.equal(rows[4].id, 'trc_fixture_25')
    assert.equal(jl.jsonl.includes('SECRET_CANARY'), false)
    assert.equal(rows.every(r => r.schema === 'd01.decision-trace.summary.v1'), true)
    // json export + cap + default
    const js = readDecisionLog({ stateRoot: fx.root, limit: 9999, format: 'json', sources: fx.sources })
    assert.equal(js.format, 'json')
    assert.equal(js.limit, RAW_LOG_EXPORT_MAX)
    assert.equal(js.count, 25)
    assert.equal(js.records.length, 25)
    const def = readDecisionLog({ stateRoot: fx.root, sources: fx.sources })
    assert.equal(def.limit, 100)
    assert.equal(def.count, 25)
    const noFormat = readDecisionLog({ stateRoot: fx.root, limit: 1, format: 'jsonl', sources: fx.sources })
    assert.equal(noFormat.records, undefined)
    assert.equal(noFormat.jsonl.split('\n').length, 1)
  } finally { fx.cleanup() }
})

test('missing files: empty states, no throw, no fabricated counts', () => {
  const root = mkdtempSync(join(tmpdir(), 'd01-evolution-empty-'))
  try {
    const view = buildEvolutionView({
      stateRoot: root,
      catalog: { current: {}, models: [], training: [], capabilities: {}, sources: {} },
      legacy: { lanes: [], nodes: [], edges: [], totals: {}, quality: {} },
      config: {},
      sources: { evidenceAuditFile: null, evolutionReportFile: null, fullmarketStateDir: null },
    })
    assert.equal(view.concept.lanes.length, 12)
    assert.ok(view.concept.lanes.every(l => l.empty === true))
    // placeholder nodes are listed for empty-state rendering, but carry no data
    assert.ok(view.concept.nodes.length > 0)
    assert.ok(view.concept.nodes.every(n => n.empty === true && n.count === 0))
    assert.equal(view.concept.edges.length, 0)
    assert.equal(view.thirdPerson.layers.length, 10)
    assert.ok(view.thirdPerson.layers.every(l => l.empty === true || l.status === 'empty' || l.status === 'warn' || l.status === 'ok'))
    assert.equal(view.thirdPerson.currentState.activeModel, null)
    assert.equal(view.thirdPerson.currentState.paper.equity, null)
    assert.equal(view.rawLog.available, false)
    assert.equal(view.rawLog.count, 0)
    assert.deepEqual(view.rawLog.recent, [])
    // missing file layers say so instead of inventing coverage
    const ev = view.thirdPerson.layers.find(l => l.id === 'evidence')
    assert.equal(ev.empty, true)
    assert.match(ev.warnings.join(' '), /未找到 Evidence Fabric 审计文件/)
    assert.equal(view.thirdPerson.currentState.evidence.available, false)
    const exp = readDecisionLog({ stateRoot: root, format: 'jsonl', sources: {} })
    assert.equal(exp.ok, true)
    assert.equal(exp.count, 0)
    assert.equal(exp.jsonl, '')
    const j = readDecisionLog({ stateRoot: root, sources: {} })
    assert.deepEqual(j.records, [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('read-only: projection and export do not modify fixture state files', () => {
  const fx = setupFixture()
  try {
    const files = [
      join(fx.state, 'yuanxi', 'decision-traces.jsonl'), join(fx.state, 'retention', 'status.json'),
      join(fx.state, 'paper.json'), join(fx.state, 'session.json'), join(fx.state, 'last-snapshot.json'),
      join(fx.root, 'evidence-audit.json'), join(fx.fm, 'evolution', 'evolution_report.json'),
    ]
    const before = files.map(file => readFileSync(file))
    buildEvolutionView({ stateRoot: fx.root, config: fx.cfg, catalog: fx.catalog, legacy: fx.legacy, sources: fx.sources })
    readDecisionLog({ stateRoot: fx.root, format: 'jsonl', limit: 500, sources: fx.sources })
    const after = files.map(file => readFileSync(file))
    assert.deepEqual(after, before)
  } finally { fx.cleanup() }
})

test('resolveEvolutionSources and TTL note are stable for UI/docs', () => {
  const src = resolveEvolutionSources({ stateRoot: 'C:/tmp/d01-quant', catalog: { sources: { fullmarket: { stateDir: 'C:/tmp/work/fullmarket-state' } } }, sources: { evidenceAuditFile: 'C:/tmp/e.json' } })
  assert.equal(src.traceFile, join('C:/tmp/d01-quant', 'state', 'yuanxi', 'decision-traces.jsonl'))
  assert.equal(src.evidenceAuditFile, 'C:/tmp/e.json')
  assert.equal(src.evolutionReportFile, join('C:/tmp/work/fullmarket-state', 'evolution', 'evolution_report.json'))
  assert.match(RAW_LOG_TTL_NOTE, /训练\/审计/)
  assert.match(RAW_LOG_TTL_NOTE, /尚未进入 v3 训练特征/)
})
