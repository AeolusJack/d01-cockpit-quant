// MCP tool surface for D-01 quant.
// These wrap the same local functions the web panel uses, so an external agent
// (or a DSH MCP client bundle) can inspect the local quant engine and take part
// in the agent control plane — WITHOUT ever being able to start/stop a session,
// place an order, or mutate account/trading state. The writes allowed are:
//   * append a local research note (never touches positions/config/network);
//   * request/renew/release control (control is human-approved, paper|replay only);
//   * submit a brain report or a decision proposal (validated + risk-gated,
//     live environment is rejected, model confidence never grants risk).
//
// Spec: D01 统一实施规格书 14.7.1 (MCP 工具) + 6.10 (外接数据 API) + 14.5 (控制权).

import { getSession } from '../quant/session.js'
import { loadState, summarise } from '../quant/paper.js'
import { catalog } from '../quant/strategies.js'
import { recentEvents, venueInfo } from '../quant/execution.js'
import { lastGood } from '../quant/engine.js'
import { archiveStats, listSessions } from '../quant/archive.js'
import { lockStatus } from '../quant/runtime-lock.js'
import { userStrategies } from '../quant/user.js'
import { loadConfig, publicConfig } from '../quant/config.js'
import { transformSignal } from '../quant/signal-transform.js'
import { costBreakdown } from '../quant/cost.js'
import { addNote } from '../quant/notes.js'
import { backtest } from '../quant/backtest.js'
import { runPaper } from '../quant/paper-run.js'
import { stateDir } from '../quant/paths.js'
import { openAgentDb } from '../quant/agent-db.js'
import { createControlPlane } from '../quant/agent-control.js'
import {
  memoryDb, listEvents as memoryEvents, decisionTrace, graphQuery, computeMetrics, similarCases,
  evidenceGaps, lineageView, diffVersions, proposeExperience, validateExperience, researchExport,
} from '../quant/memory/index.js'

export const CAPABILITIES = {
  product: 'd01-quant',
  edition: 'community',
  schema: 'd01.capability.v1',
  mode: 'read-write',
  features: {
    engine: true,
    paper: true,
    backtest: true,
    replay: true,
    brain: true,
    local_import: true,
    local_export: true,
    llm_context: true,
    research_notes: true,
    agent_control: true,
    live_review: false,
    live_trading: false,
    paid_credits: false,
    public_market: false,
    executable_market_strategy: false,
    referral_rewards: false,
    shadow_strategy: false,
    position_lifecycle: true,
    cost_engine: false,
    research_lab: true,
    paper_execution: true,
    evolution_memory: true,
  },
}

// The control plane is a process-lifetime singleton: it opens one WAL database
// in the state dir and holds the single authoritative control lease for this
// machine. All control/submit tools share it, so a request survives across MCP
// calls and across the server restarting (persisted in runtime.db).
let controlPlane = null
function getControlPlane() {
  if (!controlPlane) {
    controlPlane = createControlPlane({ db: openAgentDb(stateDir()) })
  }
  return controlPlane
}

const numberArg = (args, key, fallback) => {
  const value = Number(args?.[key])
  if (Number.isFinite(value) && value > 0) return value
  return fallback
}

function brainReport() {
  const { events } = recentEvents(200)
  const brain = events.filter(event => event.kind === 'llm')
  return {
    latest: brain[0] ?? null,
    count: brain.length,
    history: brain.slice(0, 20),
    generatedAt: brain[0]?.ts ?? null,
  }
}

function buildContextText({ limit = 2400 } = {}) {
  const snap = lastGood()
  const session = getSession()
  const state = loadState()
  const summary = summarise(state)
  const events = recentEvents(12)
  const lines = []
  lines.push('# D-01 盘面上下文')
  lines.push(`会话: ${session.status}${session.runId ? ` (run ${session.runId.slice(0, 8)})` : ''}`)
  if (session.status === 'running') {
    const goals = session.goals ?? {}
    lines.push(`目标: 盈利 ${goals.profitPct}% / 止损 ${goals.lossPct}% / ${goals.hours}h / ${goals.maxTrades} 笔`)
  }
  lines.push(`纸面: 权益 ${summary.equity} U · 净PnL ${summary.pnl} U (${summary.pnlPct}%) · 持仓 ${summary.openPositions.length} · 已平 ${summary.trades} 笔`)
  if (snap?.stats) lines.push(`盘面统计: ${JSON.stringify(snap.stats)}`)
  if (snap?.session?.stopReason) lines.push(`最近停止: ${snap.session.stopReason}`)
  const notes = (events.events ?? []).slice(0, 6).map(event => `[${event.kind}] ${event.note ?? event.action ?? ''}`).filter(Boolean)
  if (notes.length) lines.push(`最近事件: ${notes.join('; ')}`)
  const text = lines.join('\n')
  return text.length <= limit ? text : `${text.slice(0, limit - 3)}...`
}

export const TOOLS = [
  {
    name: 'd01_query_events',
    description: '查询演化记忆事件（只读、有界）：按类型/运行/标的/时间过滤，返回证据缺口标记。',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'command 类型，如 decision / execution.order / risk.action' },
        run_id: { type: 'string', description: '运行 ID' },
        instrument: { type: 'string', description: '标的' },
        from: { type: 'number', description: '起始毫秒时间戳' },
        to: { type: 'number', description: '结束毫秒时间戳' },
        limit: { type: 'number', description: '返回条数，默认 40，最大 100' },
      },
    },
  },
  {
    name: 'd01_get_decision_trace',
    description: '一次运行的决策轨迹：行情输入、信号、风控、纸面委托、复盘与证据完整度（只读）。',
    inputSchema: {
      type: 'object',
      properties: { run_id: { type: 'string', description: '运行 ID，缺省为最近一次运行' } },
    },
  },
  {
    name: 'd01_query_evolution_graph',
    description: '演化图谱投影（聚合节点与关系，按时间/标的/类型过滤，只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '节点上限，默认 200，最大 600' },
        kinds: { type: 'string', description: '逗号分隔的节点类型，如 instrument,strategy,decision' },
        instrument: { type: 'string', description: '按标的过滤' },
      },
    },
  },
  {
    name: 'd01_get_evolution_metrics',
    description: '演化度量：证据完整率、复盘覆盖率、经验验证覆盖率、认知覆盖与系统指标（只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'number', description: '起始毫秒时间戳，默认 30 天前' },
        to: { type: 'number', description: '结束毫秒时间戳，默认现在' },
        min_samples: { type: 'number', description: '认知覆盖的最小样本，默认 5' },
      },
    },
  },
  {
    name: 'd01_find_similar_cases',
    description: '检索相似案例：同标的/同状态的历史决策与当时结果，未知结果单列（只读）。',
    inputSchema: {
      type: 'object',
      properties: {
        instrument: { type: 'string' },
        regime: { type: 'string' },
        strategy_id: { type: 'string' },
        limit: { type: 'number', description: '默认 12，最大 30' },
      },
    },
  },
  {
    name: 'd01_get_strategy_lineage',
    description: '策略/运行/提示词版本谱系与父子关系（只读）。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: '返回版本数，默认 200' } },
    },
  },
  {
    name: 'd01_compare_versions',
    description: '对比两个版本节点的配置差异（只读，不切换当前配置）。',
    inputSchema: {
      type: 'object',
      properties: {
        a: { type: 'string', description: '版本 A 的 versionId' },
        b: { type: 'string', description: '版本 B 的 versionId' },
      },
      required: ['a', 'b'],
    },
  },
  {
    name: 'd01_get_evidence_gaps',
    description: '证据缺口：部分/不可用事件、未完成快照与旧数据计数（只读）。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: '返回条数，默认 120' } },
    },
  },
  {
    name: 'd01_export_research_graph',
    description: '导出研究图谱摘要（清单 + 聚合图，只读、有界，不含交易密钥）。',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'number', description: '起始毫秒时间戳' },
        to: { type: 'number', description: '结束毫秒时间戳' },
      },
    },
  },
  {
    name: 'd01_propose_experience',
    description: '（研究候选）提交一条可证伪的候选经验，默认进入 candidate，不会自动晋级。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '标题' },
        hypothesis: { type: 'string', description: '可证伪假设' },
        scope: { type: 'object', description: '适用范围 {key, regime}' },
        test_key: { type: 'string', description: '机械检验所用标的' },
      },
      required: ['title', 'hypothesis'],
    },
  },
  {
    name: 'd01_validate_experience',
    description: '（研究候选）对候选经验运行正反镜像检验，最高只到 validating，需人工确认才能晋级。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '经验 ID' },
        days: { type: 'number', description: '数据集天数，默认 180' },
      },
      required: ['id'],
    },
  },
  {
    name: 'd01_get_capabilities',
    description: '本地量化引擎的能力与权益契约（只读）。列出哪些能力已启用、哪些被禁用。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'd01_get_status',
    description: '本地运行状态：会话、单写者锁、交易场所与归档统计。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'd01_get_snapshot',
    description: '最近一次盘面快照（缓存，不触发网络抓取）。含标的、统计、会话、进度与风险状态。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'd01_get_history',
    description: '历史会话归档列表（按开始时间倒序）。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: '返回条数，默认 20' } },
    },
  },
  {
    name: 'd01_get_brain_report',
    description: '盘面大脑最近判断记录（只读）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'd01_list_strategies',
    description: '内置策略目录与用户本地策略文件清单（只读，不执行任何策略）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'd01_get_portfolio_summary',
    description: '纸面账户汇总：权益、净盈亏、胜率、持仓、近期成交。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'd01_get_risk_budget',
    description: '本地风险护栏：负/正收益动作、回撤与速度阈值、策略禁用与变换模式（独立本地风险预算）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'd01_build_context',
    description: '为 LLM 组装一段本地盘面上下文文本（会话/纸面/盘面统计/最近事件）。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: '最大字符数，默认 2400' } },
    },
  },
  {
    name: 'd01_list_events',
    description: '本地事件日志（交易/风控/会话/模型判断等）。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: '返回条数，默认 40' } },
    },
  },
  {
    name: 'd01_get_signal_transform',
    description: '把一条规范信号按 normal/reverse/shadow 模式变换（纯计算，不改任何状态）。',
    inputSchema: {
      type: 'object',
      properties: {
        signal: { type: 'object', description: '规范信号 {signal_id, kind, instrument_id, ...}' },
        mode: { type: 'string', description: 'normal | reverse | shadow，默认 normal' },
      },
      required: ['signal'],
    },
  },
  {
    name: 'd01_estimate_trading_cost',
    description: '用定点数估算一笔成交的费用分解与净盈亏（纯计算，不落账）。',
    inputSchema: {
      type: 'object',
      properties: {
        trade: {
          type: 'object',
          description: '{side, entryPrice, exitPrice, qty, feeBps?, slippageBps?, spreadBps?, funding?, borrow?, tax?, executionDeviation?}',
        },
      },
      required: ['trade'],
    },
  },
  {
    name: 'd01_run_backtest',
    description: '在给定 K 线序列上跑一次向前推进回测（纯计算，不落账、不联网、不改任何状态）。',
    inputSchema: {
      type: 'object',
      properties: {
        candles: { type: 'array', description: 'OHLCV 序列，形如 [[open, high, low, close, volume], ...]' },
        options: { type: 'object', description: '{warmup?, threshold?, step?, chan?, fees?, trail?, strategies?, transformMode?}' },
      },
      required: ['candles'],
    },
  },
  {
    name: 'd01_run_parameter_sweep',
    description: '对同一个回测参数（当前支持 threshold）在候选值上扫一遍，返回逐值统计表。纯计算，候选数 ≤32。',
    inputSchema: {
      type: 'object',
      properties: {
        candles: { type: 'array', description: 'OHLCV 序列，形如 [[open, high, low, close, volume], ...]' },
        values: { type: 'array', items: { type: 'number' }, description: '候选门槛值数组，≤32 个' },
        options: { type: 'object', description: '{warmup?, step?, chan?, fees?, trail?, strategies?}（threshold 由 values 提供）' },
      },
      required: ['candles', 'values'],
    },
  },
  {
    name: 'd01_run_paper',
    description: '用真实纸面账簿在给定 K 线序列上做纸面执行回放（多持仓/真实手续费/移动止损，纯内存，不落账不联网）。单标的。',
    inputSchema: {
      type: 'object',
      properties: {
        candles: { type: 'array', description: 'OHLCV 序列，形如 [[open, high, low, close, volume], ...]' },
        options: { type: 'object', description: '{key?, label?, warmup?, threshold?, step?, chan?, transformMode?, startEquity?, fees?, trail?, strategies?}' },
      },
      required: ['candles'],
    },
  },
  {
    name: 'd01_append_research_note',
    description: '追加一条本地研究笔记（洞察/计划/复盘/错误/观察）。不改交易状态，不上传，不触发模型。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '笔记正文，必填，≤4000 字符' },
        kind: { type: 'string', description: 'insight | plan | review | mistake | watch，默认 insight' },
        symbol: { type: 'string', description: '关联标的，可选，≤20 字符' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签数组，≤8 个' },
        mood: { type: 'string', description: 'calm | greedy | fearful | tilted，可选' },
      },
      required: ['text'],
    },
  },
  {
    name: 'd01_get_control',
    description: '查询本地引擎当前的控制权状态（native / 待批准 / 外部活跃 / 已暂停）。只读。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'd01_request_control',
    description: '外部智能体请求接管本地引擎（observe/shadow/brain_external/decision_external/full_external）。生成待批准租约，需人类批准后才生效；不改交易状态。',
    inputSchema: {
      type: 'object',
      properties: {
        principal_id: { type: 'string', description: '请求方身份标识，必填' },
        mode: { type: 'string', description: 'observe | shadow | brain_external | decision_external | full_external，默认 observe' },
      },
      required: ['principal_id'],
    },
  },
  {
    name: 'd01_renew_control',
    description: '为当前活跃的接管租约续期（心跳）。仅活跃租约可续。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'd01_release_control',
    description: '释放当前接管权，回到人类控制并进入 paused（epoch 递增，隔离旧租约）。',
    inputSchema: {
      type: 'object',
      properties: { reason: { type: 'string', description: '释放原因，默认 released' } },
    },
  },
  {
    name: 'd01_submit_brain_report',
    description: '提交一条盘面大脑报告（含证据/风险/不确定项），本地持久化。不上传、不触发交易。',
    inputSchema: {
      type: 'object',
      properties: {
        report: {
          type: 'object',
          description: '{report_id, snapshot_id, producer, created_at, valid_until, summary?, observations?, risks?, ...}',
        },
      },
      required: ['report'],
    },
  },
  {
    name: 'd01_submit_decision',
    description: '提交一条决策提案（仅 paper|replay 环境，经本地确定性风险门校验）。模型自报信心不直接换风险额度；不触发真实交易。',
    inputSchema: {
      type: 'object',
      properties: {
        decision: {
          type: 'object',
          description: '{proposal_id, snapshot_id, strategy_version, environment, intent, created_at, valid_until, ...}',
        },
      },
      required: ['decision'],
    },
  },
  {
    name: 'd01_get_decision',
    description: '按 proposal_id 查询一条已提交的决策提案。只读。',
    inputSchema: {
      type: 'object',
      properties: { decision_id: { type: 'string', description: '决策提案 ID（proposal_id），必填' } },
      required: ['decision_id'],
    },
  },
  {
    name: 'd01_get_task',
    description: '查询任务队列中的一个任务（含状态与结果）。只读。',
    inputSchema: {
      type: 'object',
      properties: { task_id: { type: 'string', description: '任务 ID，必填' } },
      required: ['task_id'],
    },
  },
  {
    name: 'd01_claim_task',
    description: '原子认领一个 pending 任务（置为 in_progress 并记录认领人）。',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string', description: '任务 ID，必填' },
        principal_id: { type: 'string', description: '认领人身份，必填' },
      },
      required: ['task_id', 'principal_id'],
    },
  },
  {
    name: 'd01_get_job',
    description: '查询一个后台作业的状态与结果。只读。',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string', description: '作业 ID，必填' } },
      required: ['job_id'],
    },
  },
  {
    name: 'd01_cancel_job',
    description: '取消一个未完成的后台作业。',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string', description: '作业 ID，必填' } },
      required: ['job_id'],
    },
  },
]

export async function callTool(name, args = {}) {
  switch (name) {
    case 'd01_get_capabilities':
      return { ok: true, data: CAPABILITIES }
    case 'd01_get_status':
      return {
        ok: true,
        data: {
          session: getSession(),
          lock: lockStatus(),
          venue: venueInfo(),
          archive: archiveStats(),
          config: publicConfig(),
        },
      }
    case 'd01_get_snapshot': {
      const snap = lastGood()
      return snap
        ? { ok: true, data: snap }
        : { ok: false, error: '还没有盘面快照，等一次 tick 或手动刷新' }
    }
    case 'd01_get_history': {
      const sessions = listSessions(Math.floor(numberArg(args, 'limit', 20)))
      return { ok: true, data: { sessions, total: sessions.length } }
    }
    case 'd01_get_brain_report':
      return { ok: true, data: brainReport() }
    case 'd01_list_strategies': {
      const user = await userStrategies()
      return {
        ok: true,
        data: {
          builtIn: catalog(),
          user: user.list,
          userErrors: user.errors,
          userDir: user.dir,
          userFiles: user.files,
        },
      }
    }
    case 'd01_get_portfolio_summary':
      return { ok: true, data: summarise(loadState()) }
    case 'd01_get_risk_budget': {
      const config = loadConfig()
      return {
        ok: true,
        data: {
          risk: config.risk,
          strategies: { disabled: config.strategies?.disabled ?? [], weights: config.strategies?.weights ?? {} },
          strategy_runtime: config.strategy_runtime,
          margin: config.margin,
        },
      }
    }
    case 'd01_build_context':
      return { ok: true, data: { text: buildContextText({ limit: Math.floor(numberArg(args, 'limit', 2400)) }) } }
    case 'd01_list_events':
      return { ok: true, data: recentEvents(Math.floor(numberArg(args, 'limit', 40))) }
    case 'd01_get_signal_transform': {
      const { signal, mode } = args ?? {}
      if (!signal) return { ok: false, error: '缺少 signal 参数' }
      const result = transformSignal(signal, { mode: mode || 'normal' })
      return result.ok ? { ok: true, data: result } : { ok: false, error: result.error }
    }
    case 'd01_estimate_trading_cost': {
      const trade = args?.trade
      if (!trade) return { ok: false, error: '缺少 trade 参数' }
      try {
        return { ok: true, data: costBreakdown(trade) }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    }
    case 'd01_run_backtest': {
      const candles = args?.candles
      if (!Array.isArray(candles) || candles.length === 0) return { ok: false, error: '缺少 candles（OHLCV 序列）' }
      try {
        const result = backtest(candles, args?.options ?? {})
        return { ok: true, data: result }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    }
    case 'd01_run_paper': {
      const candles = args?.candles
      if (!Array.isArray(candles) || candles.length === 0) return { ok: false, error: '缺少 candles（OHLCV 序列）' }
      try {
        const result = runPaper(candles, args?.options ?? {})
        return { ok: true, data: result }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    }
    case 'd01_run_parameter_sweep': {
      const candles = args?.candles
      const values = args?.values
      if (!Array.isArray(candles) || candles.length === 0) return { ok: false, error: '缺少 candles（OHLCV 序列）' }
      if (!Array.isArray(values) || values.length === 0) return { ok: false, error: '缺少 values（候选值数组）' }
      if (values.length > 32) return { ok: false, error: 'values 候选数超过上限 32' }
      try {
        const base = args?.options ?? {}
        const rows = values.map((value) => {
          const result = backtest(candles, { ...base, threshold: Number(value) })
          return {
            value: Number(value),
            trades: result.trades,
            winRate: result.winRate,
            profitFactor: result.profitFactor,
            totalPnlPct: result.totalPnlPct,
            maxDrawdownPct: result.maxDrawdownPct,
          }
        })
        return { ok: true, data: { param: 'threshold', rows } }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    }
    case 'd01_append_research_note': {
      const result = addNote(args ?? {})
      return result.ok ? { ok: true, data: result.note } : { ok: false, error: result.error }
    }
    case 'd01_get_control':
      return { ok: true, data: getControlPlane().status() }
    case 'd01_request_control': {
      const { principal_id, mode } = args ?? {}
      if (!principal_id) return { ok: false, error: '缺少 principal_id 参数' }
      const result = getControlPlane().requestControl({ principalId: principal_id, mode: mode || 'observe' })
      return result.ok ? { ok: true, data: result.control } : { ok: false, error: result.error }
    }
    case 'd01_renew_control': {
      const result = getControlPlane().renew()
      return result.ok ? { ok: true, data: result.control } : { ok: false, error: result.error }
    }
    case 'd01_release_control': {
      const result = getControlPlane().release({ reason: args?.reason })
      return result.ok ? { ok: true, data: result.control } : { ok: false, error: result.error }
    }
    case 'd01_submit_brain_report': {
      const report = args?.report
      if (!report) return { ok: false, error: '缺少 report 参数' }
      const result = getControlPlane().submitBrainReport(report)
      return result.ok ? { ok: true, data: result.report } : { ok: false, error: result.errors?.join('; ') ?? result.error }
    }
    case 'd01_submit_decision': {
      const decision = args?.decision
      if (!decision) return { ok: false, error: '缺少 decision 参数' }
      const result = getControlPlane().submitDecision(decision)
      return result.ok ? { ok: true, data: result.decision } : { ok: false, error: result.reason ?? result.errors?.join('; ') ?? result.error }
    }
    case 'd01_get_decision': {
      const decisionId = args?.decision_id
      if (!decisionId) return { ok: false, error: '缺少 decision_id 参数' }
      const result = getControlPlane().getDecision(decisionId)
      return result.ok ? { ok: true, data: result.decision } : { ok: false, error: result.error }
    }
    case 'd01_get_task': {
      const taskId = args?.task_id
      if (!taskId) return { ok: false, error: '缺少 task_id 参数' }
      const result = getControlPlane().getTask(taskId)
      return result.ok ? { ok: true, data: result.task } : { ok: false, error: result.error }
    }
    case 'd01_claim_task': {
      const { task_id: taskId, principal_id: principalId } = args ?? {}
      if (!taskId || !principalId) return { ok: false, error: '缺少 task_id 或 principal_id 参数' }
      const result = getControlPlane().claimTask(taskId, principalId)
      return result.ok ? { ok: true, data: result.task } : { ok: false, error: result.error }
    }
    case 'd01_get_job': {
      const jobId = args?.job_id
      if (!jobId) return { ok: false, error: '缺少 job_id 参数' }
      const result = getControlPlane().getJob(jobId)
      return result.ok ? { ok: true, data: result.job } : { ok: false, error: result.error }
    }
    case 'd01_cancel_job': {
      const jobId = args?.job_id
      if (!jobId) return { ok: false, error: '缺少 job_id 参数' }
      const result = getControlPlane().cancelJob(jobId)
      return result.ok ? { ok: true, data: result.job } : { ok: false, error: result.error }
    }
    case 'd01_query_events': {
      const from = numberArg(args, 'from', 0)
      const to = Number(args?.to) > 0 ? Number(args.to) : Date.now()
      return { ok: true, data: memoryEvents(memoryDb(), {
        type: args?.type, runId: args?.run_id, instrument: args?.instrument,
        from, to, limit: Math.min(100, Math.floor(numberArg(args, 'limit', 40))),
      }) }
    }
    case 'd01_get_decision_trace': {
      const runId = args?.run_id ?? getSession().runId
      const trace = runId ? decisionTrace(memoryDb(), runId) : null
      return trace ? { ok: true, data: trace } : { ok: false, error: '没有可回溯的运行' }
    }
    case 'd01_query_evolution_graph': {
      const kinds = String(args?.kinds ?? '').split(',').map(item => item.trim()).filter(Boolean)
      return { ok: true, data: graphQuery(memoryDb(), {
        kinds: kinds.length ? kinds : undefined,
        instrument: args?.instrument,
        limit: Math.min(600, Math.floor(numberArg(args, 'limit', 200))),
      }) }
    }
    case 'd01_get_evolution_metrics': {
      const to = Number(args?.to) > 0 ? Number(args.to) : Date.now()
      const from = Number(args?.from) > 0 ? Number(args.from) : to - 30 * 86400000
      return { ok: true, data: computeMetrics(memoryDb(), { from, to, minSamples: numberArg(args, 'min_samples', 5) }) }
    }
    case 'd01_find_similar_cases':
      return { ok: true, data: similarCases({
        db: memoryDb(), instrument: args?.instrument ?? null, regime: args?.regime ?? null,
        strategyId: args?.strategy_id ?? null, limit: Math.min(30, Math.floor(numberArg(args, 'limit', 12))),
      }) }
    case 'd01_get_strategy_lineage':
      return { ok: true, data: lineageView(memoryDb(), { limit: Math.min(500, Math.floor(numberArg(args, 'limit', 200))) }) }
    case 'd01_compare_versions': {
      const result = args?.a && args?.b ? diffVersions(memoryDb(), args.a, args.b) : null
      return result ? { ok: true, data: result } : { ok: false, error: '缺少版本 id 或版本不存在' }
    }
    case 'd01_get_evidence_gaps':
      return { ok: true, data: evidenceGaps(memoryDb(), { limit: Math.min(500, Math.floor(numberArg(args, 'limit', 120))) }) }
    case 'd01_export_research_graph': {
      const to = Number(args?.to) > 0 ? Number(args.to) : Date.now()
      const from = Number(args?.from) > 0 ? Number(args.from) : to - 30 * 86400000
      const pack = researchExport(memoryDb(), { from, to })
      return { ok: true, data: { manifest: pack.manifest, graph: pack.graph, experiences: pack.experiences } }
    }
    case 'd01_propose_experience': {
      const title = String(args?.title ?? '').trim()
      const hypothesis = String(args?.hypothesis ?? '').trim()
      if (!title || !hypothesis) return { ok: false, error: '缺少 title 或 hypothesis' }
      const result = proposeExperience({
        title, hypothesis, scope: args?.scope ?? {}, testSpec: { key: args?.test_key ?? args?.scope?.key ?? 'BTCUSDT', transformMode: 'normal' },
      }, { db: memoryDb(), source: 'external' })
      return result.ok ? { ok: true, data: result.experience } : { ok: false, error: result.error }
    }
    case 'd01_validate_experience': {
      const id = args?.id
      if (!id) return { ok: false, error: '缺少 id' }
      const result = await validateExperience(id, { days: numberArg(args, 'days', 180), db: memoryDb() })
      return result.ok ? { ok: true, data: result } : { ok: false, error: result.error }
    }
    default:
      return { ok: false, error: `未知工具: ${name}` }
  }
}

// Re-exported so server.js and tests can agree on the config surface without
// pulling the whole web plugin entry.
export { loadConfig }
