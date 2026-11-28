import { test } from 'node:test'
import assert from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Point the engine at an isolated temp state dir BEFORE any quant module loads,
// then reset the archive back inside the temp dir so read-only MCP calls never
// touch the user's real D:\dsh-data archive.
const root = mkdtempSync(join(tmpdir(), 'd01-mcp-'))
process.env.D01_STATE_DIR = root
process.on('exit', () => {
  try { rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ }
})

const { resetConfig } = await import('../packages/d01-quant/quant/config.js')
resetConfig()

const { TOOLS, CAPABILITIES, callTool } = await import('../packages/d01-quant/mcp/tools.js')
const { handle } = await import('../packages/d01-quant/mcp/server.js')

test('MCP 工具目录为 27 个工具，全部以 d01_ 前缀命名并带 inputSchema', () => {
  assert.equal(TOOLS.length, 27)
  for (const tool of TOOLS) {
    assert.match(tool.name, /^d01_/, tool.name)
    assert.equal(typeof tool.description, 'string')
    assert.equal(typeof tool.inputSchema, 'object')
  }
})

test('d01_get_capabilities 返回社区版权益', async () => {
  const { ok, data } = await callTool('d01_get_capabilities')
  assert.equal(ok, true)
  assert.equal(data.edition, 'community')
  assert.equal(data.mode, 'read-write')
  assert.equal(data.features.engine, true)
  assert.equal(data.features.agent_control, true)
  assert.equal(data.features.live_trading, false)
  assert.equal(CAPABILITIES.product, 'd01-quant')
})

test('d01_get_status 返回会话/锁/场所/归档/配置', async () => {
  const { ok, data } = await callTool('d01_get_status')
  assert.equal(ok, true)
  assert.equal(typeof data.session.status, 'string')
  assert.equal(typeof data.lock, 'object')
  assert.equal(typeof data.venue.venue, 'string')
  assert.equal(typeof data.archive.dir, 'string')
  assert.equal(typeof data.config, 'object')
})

test('d01_get_snapshot 冷启动时返回可读错误而非假数据', async () => {
  const result = await callTool('d01_get_snapshot')
  assert.equal(result.ok, false)
  assert.match(result.error, /快照/)
})

test('d01_get_history 返回数组', async () => {
  const { ok, data } = await callTool('d01_get_history', { limit: 10 })
  assert.equal(ok, true)
  assert.ok(Array.isArray(data.sessions))
})

test('d01_get_brain_report 返回历史数组', async () => {
  const { ok, data } = await callTool('d01_get_brain_report')
  assert.equal(ok, true)
  assert.ok(Array.isArray(data.history))
})

test('d01_list_strategies 返回非空内置目录 + 用户策略', async () => {
  const { ok, data } = await callTool('d01_list_strategies')
  assert.equal(ok, true)
  assert.ok(Array.isArray(data.builtIn))
  assert.ok(data.builtIn.length > 0, '内置策略目录不应为空')
  assert.ok(data.builtIn.every(item => item.id && item.name))
  assert.ok(Array.isArray(data.user))
  assert.ok(Array.isArray(data.userErrors))
})

test('d01_get_portfolio_summary 返回权益与起始本金', async () => {
  const { ok, data } = await callTool('d01_get_portfolio_summary')
  assert.equal(ok, true)
  assert.equal(typeof data.equity, 'number')
  assert.ok(data.startEquity > 0)
  assert.ok(Array.isArray(data.openPositions))
})

test('d01_get_risk_budget 返回本地风险护栏', async () => {
  const { ok, data } = await callTool('d01_get_risk_budget')
  assert.equal(ok, true)
  assert.equal(typeof data.risk, 'object')
  assert.ok(data.risk.negative, '应含负收益护栏')
  assert.ok(data.risk.positive, '应含正收益护栏')
  assert.ok(Array.isArray(data.strategies.disabled))
})

test('d01_build_context 返回含标题的文本', async () => {
  const { ok, data } = await callTool('d01_build_context', { limit: 500 })
  assert.equal(ok, true)
  assert.match(data.text, /D-01/)
  assert.ok(data.text.length <= 503, '应遵守 limit')
})

test('d01_list_events 返回事件数组', async () => {
  const { ok, data } = await callTool('d01_list_events', { limit: 10 })
  assert.equal(ok, true)
  assert.ok(Array.isArray(data.events))
})

test('未知工具返回 ok:false', async () => {
  const result = await callTool('d01_does_not_exist')
  assert.equal(result.ok, false)
  assert.match(result.error, /未知工具/)
})

test('d01_get_signal_transform 反转开仓信号（纯计算）', async () => {
  const signal = { signal_id: 's-1', kind: 'enter_long', instrument_id: 'BTCUSDT' }
  const { ok, data } = await callTool('d01_get_signal_transform', { signal, mode: 'reverse' })
  assert.equal(ok, true)
  assert.equal(data.ok, true)
  assert.equal(data.signals.length, 1)
  assert.equal(data.signals[0].effective_kind, 'enter_short')
  assert.equal(data.signals[0].original_signal_id, 's-1')
})

test('d01_estimate_trading_cost 返回定点费用分解', async () => {
  const trade = { side: 'long', entryPrice: '100', exitPrice: '110', qty: '1', feeBps: '4', slippageBps: '2' }
  const { ok, data } = await callTool('d01_estimate_trading_cost', { trade })
  assert.equal(ok, true)
  assert.equal(typeof data.grossPnL, 'string')
  assert.equal(typeof data.netPnL, 'string')
  assert.equal(typeof data.totalCost, 'string')
})

test('d01_run_backtest 对给定 K 线跑回测（纯计算）', async () => {
  const candles = Array.from({ length: 160 }, (_, i) => [
    100 + i * 0.1, 100.5 + i * 0.1, 99.5 + i * 0.1, 100.2 + i * 0.1, 1000 + i,
  ])
  const { ok, data } = await callTool('d01_run_backtest', { candles, options: { warmup: 120, step: 2 } })
  assert.equal(ok, true)
  assert.equal(typeof data.trades, 'number')
  assert.ok(data.winRate === null || typeof data.winRate === 'number')
  assert.ok(Number.isFinite(data.totalPnlPct))
})

test('d01_run_backtest 缺少 candles 返回错误', async () => {
  const result = await callTool('d01_run_backtest', {})
  assert.equal(result.ok, false)
  assert.match(result.error, /candles/)
})

test('d01_run_parameter_sweep 扫描门槛值返回逐值统计表', async () => {
  const candles = Array.from({ length: 160 }, (_, i) => [
    100 + i * 0.1, 100.5 + i * 0.1, 99.5 + i * 0.1, 100.2 + i * 0.1, 1000 + i,
  ])
  const { ok, data } = await callTool('d01_run_parameter_sweep', {
    candles, values: [0.18, 0.24, 0.3], options: { warmup: 120, step: 2 },
  })
  assert.equal(ok, true)
  assert.equal(data.param, 'threshold')
  assert.equal(data.rows.length, 3)
  assert.deepEqual(data.rows.map((r) => r.value), [0.18, 0.24, 0.3])
  for (const row of data.rows) {
    assert.equal(typeof row.trades, 'number')
    assert.ok(Number.isFinite(row.totalPnlPct))
  }
})

test('d01_run_parameter_sweep 候选数超 32 拒绝', async () => {
  const candles = Array.from({ length: 160 }, (_, i) => [100, 100.5, 99.5, 100.2, 1000 + i])
  const result = await callTool('d01_run_parameter_sweep', { candles, values: Array.from({ length: 33 }, (_, i) => 0.1 + i * 0.01) })
  assert.equal(result.ok, false)
  assert.match(result.error, /32/)
})

test('d01_run_paper 用真实纸面账簿回放 K 线', async () => {
  const candles = Array.from({ length: 180 }, (_, i) => [
    100 + i * 0.05, 100.5 + i * 0.05, 99.5 + i * 0.05, 100.2 + i * 0.05, 1000 + i,
  ])
  const { ok, data } = await callTool('d01_run_paper', { candles, options: { warmup: 120, key: 'BTCUSDT' } })
  assert.equal(ok, true)
  assert.equal(data.key, 'BTCUSDT')
  assert.ok(Array.isArray(data.trades))
  assert.ok(data.summary && typeof data.summary.equity === 'number')
  assert.equal(data.applied.singleInstrument, true)
})

test('d01_run_paper 缺少 candles 返回错误', async () => {
  const result = await callTool('d01_run_paper', {})
  assert.equal(result.ok, false)
  assert.match(result.error, /candles/)
})

test('d01_append_research_note 追加本地笔记并回读', async () => {
  const { ok, data } = await callTool('d01_append_research_note', {
    text: '测试笔记：回测显示 regime 分组有意义', kind: 'insight', tags: ['mcp', 'smoke'],
  })
  assert.equal(ok, true)
  assert.equal(typeof data.id, 'string')
  assert.equal(data.kind, 'insight')
  assert.match(data.text, /回测显示/)
})

test('d01_append_research_note 空文本返回错误', async () => {
  const result = await callTool('d01_append_research_note', { text: '' })
  assert.equal(result.ok, false)
  assert.match(result.error, /text/)
})

test('d01_get_control 初始为 native 且无租约', async () => {
  const { ok, data } = await callTool('d01_get_control')
  assert.equal(ok, true)
  assert.equal(data.mode, 'native')
  assert.equal(data.lease, null)
  assert.equal(data.isExternalActive, false)
})

test('d01_request_control 生成待批准租约', async () => {
  const { ok, data } = await callTool('d01_request_control', { principal_id: 'agent-x', mode: 'observe' })
  assert.equal(ok, true)
  assert.equal(data.mode, 'native')
  assert.equal(data.lease.status, 'pending_user_approval')
  assert.equal(data.lease.principal_id, 'agent-x')
  assert.equal(data.lease.mode, 'observe')
})

test('d01_request_control 缺少 principal_id 返回错误', async () => {
  const result = await callTool('d01_request_control', {})
  assert.equal(result.ok, false)
  assert.match(result.error, /principal_id/)
})

test('d01_renew_control / release_control 在无活跃租约时返回错误', async () => {
  const renew = await callTool('d01_renew_control')
  assert.equal(renew.ok, false)
  const release = await callTool('d01_release_control', { reason: 'test' })
  assert.equal(release.ok, false)
})

test('d01_submit_brain_report 持久化合法报告', async () => {
  const { ok, data } = await callTool('d01_submit_brain_report', {
    report: { report_id: 'R-mcp', snapshot_id: 'S1', producer: 'brain', created_at: Date.now() - 1000, valid_until: Date.now() + 60000 },
  })
  assert.equal(ok, true)
  assert.equal(data.report_id, 'R-mcp')
})

test('d01_submit_brain_report 缺少字段返回错误', async () => {
  const result = await callTool('d01_submit_brain_report', { report: { report_id: 'R-bad' } })
  assert.equal(result.ok, false)
  assert.match(result.error, /缺少字段/)
})

test('d01_submit_decision 接受 paper、拒绝 live', async () => {
  const now = Date.now()
  const paper = await callTool('d01_submit_decision', {
    decision: { proposal_id: 'D-paper', snapshot_id: 'S1', strategy_version: 'v1', environment: 'paper', intent: 'paper', created_at: now, valid_until: now + 60000 },
  })
  assert.equal(paper.ok, true)
  assert.equal(paper.data.proposal_id, 'D-paper')

  const live = await callTool('d01_submit_decision', {
    decision: { proposal_id: 'D-live', snapshot_id: 'S1', strategy_version: 'v1', environment: 'live', intent: 'paper', created_at: now, valid_until: now + 60000 },
  })
  assert.equal(live.ok, false)
  assert.match(live.error, /live/)
})

test('d01_get_decision 按 proposal_id 读取已提交决策', async () => {
  const now = Date.now()
  await callTool('d01_submit_decision', {
    decision: { proposal_id: 'D-get', snapshot_id: 'S1', strategy_version: 'v1', environment: 'paper', intent: 'paper', created_at: now, valid_until: now + 60000 },
  })
  const found = await callTool('d01_get_decision', { decision_id: 'D-get' })
  assert.equal(found.ok, true)
  assert.equal(found.data.proposal_id, 'D-get')
  assert.equal(found.data.environment, 'paper')

  const missing = await callTool('d01_get_decision', { decision_id: 'D-nope' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /不存在/)
})

test('d01_get_task / d01_claim_task 认领并读取任务', async () => {
  // 直接经同一 stateDir 下的 db 写入一个 pending 任务，再经 MCP 工具读/认领。
  const { openAgentDb, insertTask, insertJob } = await import('../packages/d01-quant/quant/agent-db.js')
  const { stateDir } = await import('../packages/d01-quant/quant/paths.js')
  const db = openAgentDb(stateDir())
  insertTask(db, { task_id: 'T-mcp', task_key: 'T-mcp', capability: 'research', status: 'pending' })
  insertJob(db, { job_id: 'J-mcp', kind: 'backtest', status: 'queued' })

  const found = await callTool('d01_get_task', { task_id: 'T-mcp' })
  assert.equal(found.ok, true)
  assert.equal(found.data.task_id, 'T-mcp')
  assert.equal(found.data.status, 'pending')

  const claimed = await callTool('d01_claim_task', { task_id: 'T-mcp', principal_id: 'agent-1' })
  assert.equal(claimed.ok, true)
  assert.equal(claimed.data.status, 'in_progress')
  assert.equal(claimed.data.claimed_by, 'agent-1')

  const again = await callTool('d01_claim_task', { task_id: 'T-mcp', principal_id: 'agent-2' })
  assert.equal(again.ok, false)
  assert.match(again.error, /不可认领/)
})

test('d01_get_job / d01_cancel_job 取消未完成作业', async () => {
  const get = await callTool('d01_get_job', { job_id: 'J-mcp' })
  assert.equal(get.ok, true)
  assert.equal(get.data.job_id, 'J-mcp')
  assert.equal(get.data.status, 'queued')

  const cancel = await callTool('d01_cancel_job', { job_id: 'J-mcp' })
  assert.equal(cancel.ok, true)
  assert.equal(cancel.data.status, 'cancelled')

  const again = await callTool('d01_cancel_job', { job_id: 'J-mcp' })
  assert.equal(again.ok, false)
  assert.match(again.error, /不可取消/)
})

test('JSON-RPC: initialize 返回协议版本与服务信息', async () => {
  const response = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
  assert.equal(response.id, 1)
  assert.equal(response.result.protocolVersion, '2024-11-05')
  assert.equal(response.result.serverInfo.name, 'd01-quant')
  assert.deepEqual(response.result.capabilities, { tools: {} })
})

test('JSON-RPC: tools/list 返回 27 个工具', async () => {
  const response = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  assert.equal(response.result.tools.length, 27)
})

test('JSON-RPC: tools/call 成功返回 content 文本', async () => {
  const response = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'd01_get_capabilities', arguments: {} } })
  assert.equal(response.result.isError, false)
  assert.equal(response.result.content[0].type, 'text')
  const payload = JSON.parse(response.result.content[0].text)
  assert.equal(payload.features.engine, true)
})

test('JSON-RPC: tools/call 错误返回 isError:true', async () => {
  const response = await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'd01_nope', arguments: {} } })
  assert.equal(response.result.isError, true)
  assert.equal(typeof response.result.content[0].text, 'string')
})

test('JSON-RPC: 未知方法返回 -32601', async () => {
  const response = await handle({ jsonrpc: '2.0', id: 5, method: 'resources/list', params: {} })
  assert.equal(response.error.code, -32601)
})

test('JSON-RPC: notifications/initialized 不返回响应', async () => {
  const response = await handle({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
  assert.equal(response, null)
})
