/**
 * D-01 Cockpit — the unified cockpit shell.
 *
 * Composes the two D-01 panels (markets + quant) into one dual-screen cockpit,
 * per spec §29: a single "D-01 Cockpit · 量化" entry with internal navigation,
 * a running-status capsule and a data-freshness read in the header, and a
 * draggable 60/40 split that can collapse to either full panel.
 *
 * This file is intentionally only ever bundled by scripts/bundle-client.mjs,
 * which wraps it alongside the `markets` and `quant` closures so `markets.panel`
 * and `quant.panel` are in scope. Do not load it standalone — those bindings do
 * not exist outside the bundle.
 */
window.__ModuleLoader__.load({
  id: '@local/d01-cockpit',
  factory(require) {
    const React = require('react')
    const { useEffect, useRef, useState } = React
    const h = React.createElement

    const PANEL_ID = 'd01-cockpit'
    const NS = 'd01-suite-cockpit'
    const QUANT_API = '/d01/api'
    const MARKET_API = '/market-radar/api'

    const UP = '#e5484d'
    const DOWN = '#30a46c'
    const FLAT = '#8b8d98'
    const LINE = 'var(--dsw-alias-border-l1)'
    const INK = 'var(--dsw-alias-label-primary)'
    const MUTED = 'var(--dsw-alias-label-secondary)'
    const BRAND = 'var(--dsw-alias-brand-primary)'
    const WARN = 'var(--dsw-alias-state-warn-primary, #d9a636)'
    const STORE_KEY = 'd01-cockpit'
    const NARROW_PX = 1024
    // 社区入口（规格 29.6）：群/社区链接，可配置。留空则不显示入口，不强制加群。
    const COMMUNITY_LINK = ''

    function readPref() {
      try { return JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') } catch { return {} }
    }

    function writePref(patch) {
      try { localStorage.setItem(STORE_KEY, JSON.stringify({ ...readPref(), ...patch })) } catch { /* 忽略配额/隐私模式异常 */ }
    }

    function flattenKeys(source, prefix = '', target = {}) {
      for (const [key, value] of Object.entries(source ?? {})) {
        const path = prefix ? `${prefix}.${key}` : key
        if (value && typeof value === 'object' && !Array.isArray(value)) flattenKeys(value, path, target)
        else target[path] = value
      }
      return target
    }

    async function readJson(url) {
      const response = await fetch(url, { headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
      return response.json()
    }

    // Mutating endpoints on the plugin's own server take a JSON body; the panel
    // uses this for the update action, which must not be a GET.
    async function postJson(url, body) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      if (!response.ok) {
        // 失败时也把 JSON 错误体带上（如训练样本不足的 details），调用方仍按异常处理。
        let payload = null
        try { payload = await response.json() } catch { /* 响应不是 JSON */ }
        const error = new Error(`${response.status} ${response.statusText}`)
        error.status = response.status
        error.payload = payload
        throw error
      }
      return response.json()
    }

    // ── 元始模型（YUANSHI）视图的展示小工具：纯格式化，无外部依赖。 ──
    // 这些函数在组件外定义，避免每次轮询都重建一批闭包；不读取任何全局状态。
    function yxText(value, fallback = '—') {
      if (value == null || value === '') return fallback
      if (typeof value === 'string') return value
      if (typeof value === 'number' || typeof value === 'boolean') return String(value)
      try { return JSON.stringify(value) } catch { return fallback }
    }

    // 时间戳约定是 UTC 毫秒，但配置/服务偶尔可能给秒或 ISO 字符串；展示时统一转本地时间。
    function yxEpoch(value) {
      if (typeof value === 'number' && Number.isFinite(value)) return value > 0 && value < 1e11 ? value * 1000 : value
      if (typeof value === 'string' && value) {
        if (/^\d+$/.test(value)) {
          const n = Number(value)
          return n > 0 && n < 1e11 ? n * 1000 : n
        }
        const n = Date.parse(value)
        return Number.isFinite(n) ? n : NaN
      }
      return NaN
    }

    function yxTime(value) {
      if (value == null || value === '') return '—'
      const ms = yxEpoch(value)
      if (!Number.isFinite(ms) || ms <= 0) return yxText(value)
      const d = new Date(ms)
      if (Number.isNaN(d.getTime())) return yxText(value)
      const pad = (n) => String(n).padStart(2, '0')
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    // 把 details / error 对象压成一行可读文本；数组逐项拼接，其余对象 JSON 序列化。
    function yxDetail(value) {
      if (value == null || value === '') return ''
      if (typeof value === 'string') return value
      if (typeof value === 'number' || typeof value === 'boolean') return String(value)
      if (Array.isArray(value)) return value.map((item) => yxDetail(item)).filter(Boolean).join('; ')
      try { return JSON.stringify(value) } catch { return String(value) }
    }

    // 优先取服务端 {ok:false, error, details} 里的错误与明细（404/网络错误则退回异常文本）。
    function yxErrorText(error, fallback) {
      const payload = error && typeof error.payload === 'object' ? error.payload : null
      let head = payload ? yxDetail(payload.error ?? payload.message ?? '') : ''
      if (!head) head = yxDetail(error?.message ?? error ?? '')
      const detail = payload ? (payload.details ?? payload.detail ?? null) : null
      const tail = detail != null ? yxDetail(detail) : ''
      let text = head || fallback || ''
      if (tail && tail !== head) text = text ? `${text} · ${tail}` : tail
      return text || fallback || 'failed'
    }

    const ZH = {
      'panel.name': 'D-01 Cockpit · 量化',
      'cockpit.running': '运行中',
      'cockpit.idle': '待机',
      'cockpit.view.cockpit': '驾驶舱',
      'cockpit.view.market': '行情',
      'cockpit.view.quant': '量化',
      'cockpit.fresh': '数据正常',
      'cockpit.stale': '数据滞后',
      'cockpit.marketOpen': '盘中',
      'cockpit.marketClosed': '休市',
      'cockpit.link': '联动',
      'cockpit.hint': '拖拽中缝调整分屏；点击上方标签切换单屏。',
      'cockpit.community': '社区',
      'cockpit.signals': '信号',
      'cockpit.view.agent': '智能体',
      'cockpit.agent.native': '本地控制',
      'cockpit.agent.pending': '待批准',
      'cockpit.agent.active': '外部接管中',
      'cockpit.agent.paused': '已暂停',
      'cockpit.agent.approve': '批准接管',
      'cockpit.agent.reject': '拒绝',
      'cockpit.agent.reset': '重置',
      'cockpit.agent.mode': '模式',
      'cockpit.agent.principal': '接管方',
      'cockpit.agent.epoch': '栅栏',
      'cockpit.agent.audit': '审计日志',
      'cockpit.agent.none': '暂无接管请求',
      'cockpit.agent.leasescope': '作用域',
      'cockpit.view.research': '研究',
      'cockpit.view.yuanxi': '元始',
      'cockpit.research.run': '运行对比',
      'cockpit.research.busy': '回放中…',
      'cockpit.research.normal': '正向',
      'cockpit.research.reverse': '反向',
      'cockpit.research.hint': '同一段 K 线，正向 vs 反向开仓的影子对比（单仓、无资金费、按 K 线极值成交）。',
      'cockpit.research.empty': '选一个标的跑一遍正向/反向对比。',
      'cockpit.research.trades': '笔',
      'cockpit.research.pnl': '总收益',
      'cockpit.research.win': '胜率',
      'cockpit.research.dd': '最大回撤',
      'cockpit.research.pf': '盈亏比',
      'cockpit.yuanxi.title': '元始模型',
      'cockpit.yuanxi.hint': '元始模型在预窗口自动刷新预测。主决策：被覆盖标的的方向/仓位由模型决定；仅观察：只记录和展示，不覆盖旧策略。',
      'cockpit.yuanxi.enabled': '已启用',
      'cockpit.yuanxi.disabled': '未启用',
      'cockpit.yuanxi.enabledDone': '已启用',
      'cockpit.yuanxi.disabledDone': '已停用',
      'cockpit.yuanxi.healthy': '服务健康',
      'cockpit.yuanxi.unhealthy': '服务异常',
      'cockpit.yuanxi.disconnected': '服务未连接/未启用',
      'cockpit.yuanxi.serviceDisabled': '服务未启用',
      'cockpit.yuanxi.activeVersion': 'active 版本',
      'cockpit.yuanxi.venue': 'venue',
      'cockpit.yuanxi.mode': '模式',
      'cockpit.yuanxi.primary': '主决策',
      'cockpit.yuanxi.advisory': '仅观察',
      'cockpit.yuanxi.enable': '启用',
      'cockpit.yuanxi.disable': '停用',
      'cockpit.yuanxi.toPrimary': '切为主决策',
      'cockpit.yuanxi.toAdvisory': '切为仅观察',
      'cockpit.yuanxi.refresh': '立即刷新',
      'cockpit.yuanxi.refreshing': '刷新中…',
      'cockpit.yuanxi.saving': '保存中…',
      'cockpit.yuanxi.acting': '处理中…',
      'cockpit.yuanxi.serviceError': '服务错误',
      'cockpit.yuanxi.lastError': '最近错误',
      'cockpit.yuanxi.saved': '已保存',
      'cockpit.yuanxi.refreshed': '已刷新',
      'cockpit.yuanxi.trained': '训练已启动',
      'cockpit.yuanxi.promoted': '已晋升',
      'cockpit.yuanxi.rolledBack': '已回退',
      'cockpit.yuanxi.rejected': '已拒绝',
      'cockpit.yuanxi.actionFailed': '操作失败',
      'cockpit.yuanxi.config': '配置',
      'cockpit.yuanxi.baseUrl': '服务地址 baseUrl',
      'cockpit.yuanxi.baseUrlEmpty': 'baseUrl 不能为空',
      'cockpit.yuanxi.saveBaseUrl': '保存地址',
      'cockpit.yuanxi.stalePolicy': '过期策略 stalePolicy',
      'cockpit.yuanxi.staleFlatten': 'flatten · 平仓并禁止新开',
      'cockpit.yuanxi.staleHold': 'hold · 保留旧仓并禁止新开',
      'cockpit.yuanxi.savePolicy': '保存策略',
      'cockpit.yuanxi.autoTrain': '自动训练',
      'cockpit.yuanxi.autoPromote': '自动晋升',
      'cockpit.yuanxi.on': '开启',
      'cockpit.yuanxi.off': '关闭',
      'cockpit.yuanxi.configReadonly': '自动训练 / 自动晋升从配置只读展示；如需调整，请到量化设置的配置或 config.json 修改。',
      'cockpit.yuanxi.forecasts': '当前预测',
      'cockpit.yuanxi.forecasts.empty': '等待预窗口刷新',
      'cockpit.yuanxi.forecasts.summary': '有效 {valid} / 共 {total} · 版本 {version} · 阈值 {threshold}',
      'cockpit.yuanxi.forecasts.page': '第 {page} / {pages} 页',
      'cockpit.yuanxi.forecasts.range': '显示 {from}–{to} / 共 {total}',
      'cockpit.yuanxi.forecasts.prev': '上一页',
      'cockpit.yuanxi.forecasts.next': '下一页',
      'cockpit.yuanxi.forecasts.collapse': '收起',
      'cockpit.yuanxi.forecasts.expand': '展开',
      'cockpit.yuanxi.col.symbol': '标的',
      'cockpit.yuanxi.col.direction': '方向',
      'cockpit.yuanxi.col.size': '仓位 size',
      'cockpit.yuanxi.col.net': '净收益 net',
      'cockpit.yuanxi.col.up': '上行 up',
      'cockpit.yuanxi.col.down': '下行 down',
      'cockpit.yuanxi.col.entry': '入场 entry',
      'cockpit.yuanxi.col.valid': '有效至 valid',
      'cockpit.yuanxi.col.age': '年龄',
      'cockpit.yuanxi.col.model': '模型版本',
      'cockpit.yuanxi.col.status': '状态',
      'cockpit.yuanxi.long': '做多',
      'cockpit.yuanxi.short': '做空',
      'cockpit.yuanxi.flat': '空仓',
      'cockpit.yuanxi.statusValid': '有效',
      'cockpit.yuanxi.statusLate': '迟到',
      'cockpit.yuanxi.statusExpired': '过期',
      'cockpit.yuanxi.statusError': '错误',
      'cockpit.yuanxi.statusUpcoming': '待入场',
      'cockpit.yuanxi.statusNone': '无预测',
      'cockpit.yuanxi.statusWaitingForecast': '等待 live 预测',
      'cockpit.yuanxi.statusLowConfidence': '低置信 · 不交易',
      'cockpit.yuanxi.statusAwaitingLive': '等待 live',
      'cockpit.yuanxi.statusVersionMismatch': '版本切换中 · 等待下一边界',
      'cockpit.yuanxi.statusDeployInactive': '未上线',
      'cockpit.yuanxi.models': '模型版本',
      'cockpit.yuanxi.models.empty': '暂无模型版本',
      // 模型与接入（task-47）：训练中 / 已训练隔离模型 → 用于实盘 / 用于模拟盘 + 确认。
      'cockpit.yuanxi.access.title': '模型与接入',
      'cockpit.yuanxi.access.subtitle': '训练中的模型、已训练/隔离模型 → 一键「用于实盘 / 用于模拟盘」。切换会停止当前会话与旧 loop、按确认平仓，并改 deploy / universe / trading.mode / controlMode；训练完成不会自动激活或改 deploy。',
      'cockpit.yuanxi.access.currentTitle': '当前接入',
      'cockpit.yuanxi.access.currentActive': '当前模型',
      'cockpit.yuanxi.access.currentNone': '未接入任何模型（deploy 未激活）',
      'cockpit.yuanxi.access.session': '会话',
      'cockpit.yuanxi.access.sessionRunning': '运行中',
      'cockpit.yuanxi.access.sessionStopped': '未运行',
      'cockpit.yuanxi.access.loop': '推理 loop',
      'cockpit.yuanxi.access.loopAlive': '运行中',
      'cockpit.yuanxi.access.loopDown': '未运行',
      'cockpit.yuanxi.access.trading': '交易模式',
      'cockpit.yuanxi.access.tradingPaper': '模拟盘 paper',
      'cockpit.yuanxi.access.tradingLive': '实盘 live',
      'cockpit.yuanxi.access.liveGate': '实盘条件未满足：',
      'cockpit.yuanxi.access.controlMode': '控制模式',
      'cockpit.yuanxi.access.universe': 'universe',
      'cockpit.yuanxi.access.rollbackBtn': '回滚到上一版本',
      'cockpit.yuanxi.access.rollbackHint': '回滚会停止当前会话/loop，并把上一版本重新接入（同样需要确认与持仓 flatten）。',
      'cockpit.yuanxi.access.trainingTitle': '训练中',
      'cockpit.yuanxi.access.trainingEmpty': '当前没有训练中的任务。训练在隔离区运行，不会自动修改 deploy 或实盘；完成后新模型会出现在下方「已训练 / 隔离模型」。',
      'cockpit.yuanxi.access.trainingSwitchable': '何时可切：训练完成并出现在模型列表后，由你手动点「用于实盘 / 用于模拟盘」并确认。',
      'cockpit.yuanxi.access.trainingFailed': '失败',
      'cockpit.yuanxi.access.trainingEpoch': 'epoch',
      'cockpit.yuanxi.access.trainingLoss': 'loss',
      'cockpit.yuanxi.access.trainingEta': '剩余',
      'cockpit.yuanxi.access.modelsTitle': '已训练 / 隔离模型',
      'cockpit.yuanxi.access.modelsEmpty': '还没有可接入的模型。先完成训练，或通过 POST /d01/api/yuanxi/models/import 导入隔离 checkpoint。',
      'cockpit.yuanxi.access.useLive': '用于实盘',
      'cockpit.yuanxi.access.usePaper': '用于模拟盘',
      'cockpit.yuanxi.access.paperUnavailable': '模拟盘不可用：',
      'cockpit.yuanxi.access.liveUnavailable': '实盘不可用：',
      'cockpit.yuanxi.access.contract': '契约',
      'cockpit.yuanxi.access.threshold': '阈值',
      'cockpit.yuanxi.access.imported': '已导入',
      'cockpit.yuanxi.access.smoke': '试跑',
      'cockpit.yuanxi.access.archived': '归档',
      'cockpit.yuanxi.access.ready': '就绪',
      'cockpit.yuanxi.access.active': '当前生效',
      'cockpit.yuanxi.access.previous': '上一版本',
      'cockpit.yuanxi.access.failed': '不可用',
      'cockpit.yuanxi.access.error.load': '模型目录读取失败',
      'cockpit.yuanxi.access.error.activate': '模型接入失败',
      'cockpit.yuanxi.access.error.flattenRequired': '当前有持仓：必须先勾选「确认平仓」才能继续；否则不会切换。',
      'cockpit.yuanxi.access.notice.done': '已接入 {version} → {target}',
      'cockpit.yuanxi.access.notice.warnings': '{count} 条提示',
      'cockpit.yuanxi.access.target.paper': '模拟盘',
      'cockpit.yuanxi.access.target.live': '实盘',
      'cockpit.yuanxi.access.confirm.titleLive': '确认：用于实盘',
      'cockpit.yuanxi.access.confirm.titlePaper': '确认：用于模拟盘',
      'cockpit.yuanxi.access.confirm.titleRollback': '确认：回滚到上一版本',
      'cockpit.yuanxi.access.confirm.targetLine': '目标模型：{version}（{target}）',
      'cockpit.yuanxi.access.confirm.steps': '确认后将执行：',
      'cockpit.yuanxi.access.confirm.stepStop': '① 停止当前会话（若在运行）与旧推理 loop，确认旧 loop 退出后才继续',
      'cockpit.yuanxi.access.confirm.stepFlatten': '② 先市价平掉当前持仓（实盘走 reduceOnly 市价单并确认成交），平完才继续；未平完则中止并回滚',
      'cockpit.yuanxi.access.confirm.stepKeep': '② 未勾选平仓：保留现有 paper 持仓，由新会话继续管理',
      'cockpit.yuanxi.access.confirm.stepDeploy': '③ 写 deploy：目标模型 / 阈值 / profiles / symbols；旧模型保留可回滚',
      'cockpit.yuanxi.access.confirm.stepConfig': '④ 写 config：engine=macro、controlMode={mode}、universe={symbols} 个 symbols、trading.mode={target}、liveEnabled={live}、autoFallback/fallback 按安全默认',
      'cockpit.yuanxi.access.confirm.stepLoop': '⑤ 启动对应推理 loop（旧 macro live.py 或全市场 live.py --loop + refresh）',
      'cockpit.yuanxi.access.confirm.stepSession': '⑥ 启动新会话并校验 session / trading.mode / deploy / universe / loop（模拟盘默认 7 天 goals + 当前 capital；实盘用现有 venue capital）',
      'cockpit.yuanxi.access.confirm.stepRollback': '任一步失败 → 停止新 loop、恢复上一版本 deploy/config，并重启旧 loop 与会话；全部写入 audit / execution',
      'cockpit.yuanxi.access.confirm.positions': '当前持仓',
      'cockpit.yuanxi.access.confirm.noPositions': '当前没有 D-01 记录的持仓（交易所手动仓位不在检查范围）',
      'cockpit.yuanxi.access.confirm.flattenLabel': '确认先停止并市价平掉当前 {count} 个持仓',
      'cockpit.yuanxi.access.confirm.flattenRequired': '目标为实盘（或当前实盘切模拟盘）且有持仓：必须先平仓，该项已锁定。',
      'cockpit.yuanxi.access.confirm.flattenOptional': '可保留现有 paper 持仓（不勾选），或勾选先平仓。',
      'cockpit.yuanxi.access.confirm.flattenNone': '无持仓，无需平仓。',
      'cockpit.yuanxi.access.confirm.flattenFallback': '平仓失败或仍有持仓时会中止并回滚；不会带着未平仓位切换。',
      'cockpit.yuanxi.access.confirm.liveRisk': '实盘风险：将用真实资金按模型信号自动下单，可能亏损。要求 trading.liveEnabled=true、对应交易所实盘 API key 完整、OKX simulated=false；本操作不会替你打开实盘开关，条件不满足会直接拒绝。',
      'cockpit.yuanxi.access.confirm.paperNote': '模拟盘不需要交易所密钥。切换后 trading.mode=paper、liveEnabled=false。',
      'cockpit.yuanxi.access.confirm.rollbackNote': '回滚将重新接入上一版本，并把旧模型的 autoFallback / fallbackEngine / stalePolicy 恢复为接入前的配置。',
      'cockpit.yuanxi.access.confirm.modeLabel': '控制模式（经典 × 模型）',
      'cockpit.yuanxi.access.confirm.cancel': '取消',
      'cockpit.yuanxi.access.confirm.submit': '确认执行',
      'cockpit.yuanxi.access.confirm.working': '切换中…（停旧会话/loop、平仓、起新 loop/会话、校验）',
      'cockpit.yuanxi.access.mode.classic_only': 'classic_only · 经典为主，模型仅观察',
      'cockpit.yuanxi.access.mode.model_only': 'model_only · 覆盖标的只用模型',
      'cockpit.yuanxi.access.mode.model_primary': 'model_primary · 模型为主（默认）',
      'cockpit.yuanxi.access.mode.model_primary_classic_aux': 'model_primary_classic_aux · 模型为主，经典辅助加成/否决',
      'cockpit.yuanxi.access.mode.classic_primary_model_aux': 'classic_primary_model_aux · 经典为主，模型辅助加成/否决',
      'cockpit.yuanxi.access.mode.blend': 'blend · 经典与模型按权重融合',
      'cockpit.yuanxi.access.mode.shadow_model': 'shadow_model · 经典执行、模型观察',
      'cockpit.yuanxi.access.mode.shadow_classic': 'shadow_classic · 模型执行、经典观察',
      'cockpit.yuanxi.model.active': 'active · 生效中',
      'cockpit.yuanxi.model.shadow': 'shadow · 候选',
      'cockpit.yuanxi.model.archived': 'archived · 归档',
      'cockpit.yuanxi.model.rejected': 'rejected · 已拒绝',
      'cockpit.yuanxi.parent': '父版本',
      'cockpit.yuanxi.created': '创建时间',
      'cockpit.yuanxi.gate': '门禁 gate',
      'cockpit.yuanxi.gatePassed': '通过',
      'cockpit.yuanxi.gateFailed': '未通过',
      'cockpit.yuanxi.gateImprovement': '提升',
      'cockpit.yuanxi.gateBlocked': 'gate 未通过，不可晋升',
      'cockpit.yuanxi.promote': '晋升',
      'cockpit.yuanxi.rollback': '回退',
      'cockpit.yuanxi.reject': '拒绝',
      'cockpit.yuanxi.jobs': '训练作业',
      'cockpit.yuanxi.jobs.empty': '暂无训练作业',
      'cockpit.yuanxi.jobs.recent': '最近 8 条',
      'cockpit.yuanxi.train': '启动训练',
      'cockpit.yuanxi.training': '训练中…',
      'cockpit.yuanxi.job.status': '状态',
      'cockpit.yuanxi.job.time': '时间',
      'cockpit.yuanxi.job.result': '结果',
      'cockpit.yuanxi.coverage': '覆盖标的',
      'cockpit.yuanxi.keys': '全部标的',
      'cockpit.yuanxi.lastRefresh': '最近刷新',
      'cockpit.yuanxi.lastRefreshSaved': '保存',
      'cockpit.yuanxi.lastRefreshFailed': '失败',
      'cockpit.yuanxi.refreshErrors': '刷新错误',
      'cockpit.yuanxi.unified.title': '统一模型效果',
      'cockpit.yuanxi.unified.single': '单模型 · 多周期',
      'cockpit.yuanxi.unified.kind': '统一模型',
      'cockpit.yuanxi.unified.engine': '引擎',
      'cockpit.yuanxi.unified.version': '统一模型版本',
  'cockpit.yuanxi.unified.hint': '同一套权重覆盖全部周期；每个周期独立留出验证并各自过 gate，只有通过 gate 的周期才生效。',
      'cockpit.yuanxi.unified.none': '尚无统一模型；等待服务连接或训练完成后会显示各周期效果。',
      'cockpit.yuanxi.unified.device': '设备',
      'cockpit.yuanxi.unified.trainingDevice': '训练设备',
      'cockpit.yuanxi.unified.architecture': '架构',
      'cockpit.yuanxi.unified.inputDim': '输入维度',
      'cockpit.yuanxi.unified.trainDuration': '训练耗时',
      'cockpit.yuanxi.unified.gpuMemory': '峰值显存',
      'cockpit.yuanxi.unified.valSamples': '验证样本',
      'cockpit.yuanxi.unified.gateProfiles': '验证门 profile',
      'cockpit.yuanxi.unified.gateFailedShort': '未过',
      'cockpit.yuanxi.unified.overallAcc': '整体方向准确率',
      'cockpit.yuanxi.unified.overallNet': '整体 val_net_mean',
      'cockpit.yuanxi.unified.contexts': '上下文周期',
      'cockpit.yuanxi.unified.trainParams': '训练参数',
      'cockpit.yuanxi.unified.byTimeframe': '按周期效果',
      'cockpit.yuanxi.unified.selectHint': '点击任一行查看该周期的验证曲线与波动分桶',
      'cockpit.yuanxi.unified.legendSelected': '当前选中',
      'cockpit.yuanxi.unified.legendPassed': '通过验证',
      'cockpit.yuanxi.unified.legendFailed': '未通过',
      'cockpit.yuanxi.unified.profileUnit': '个周期',
      'cockpit.yuanxi.unified.col.timeframe': '周期',
      'cockpit.yuanxi.unified.col.hold': '持有 H',
      'cockpit.yuanxi.unified.col.acc': '方向准确率',
      'cockpit.yuanxi.unified.col.net': '扣费后 val_net_mean',
      'cockpit.yuanxi.unified.col.loss': 'val_loss',
      'cockpit.yuanxi.unified.col.samples': '验证样本',
      'cockpit.yuanxi.unified.col.trades': '交易数',
      'cockpit.yuanxi.unified.col.gate': '验证门',
      'cockpit.yuanxi.unified.noProfiles': '统一模型尚未返回各周期效果数据',
      'cockpit.yuanxi.unified.selected': '选中周期',
      'cockpit.yuanxi.unified.reason': '未过原因',
      'cockpit.yuanxi.unified.valCurve': '验证累计收益曲线',
      'cockpit.yuanxi.unified.trainLoss': '训练损失',
      'cockpit.yuanxi.unified.noCharts': '该周期暂无验证曲线与训练损失历史',
      'cockpit.yuanxi.unified.buckets': '波动分桶（CIRL 视角）',
      'cockpit.yuanxi.unified.bucketsHint': '按低波动 / 高波动分层看方向准确率与扣费后均值',
      'cockpit.yuanxi.unified.bucket': '分桶',
      'cockpit.yuanxi.unified.lowVol': '低波动 low_vol',
      'cockpit.yuanxi.unified.highVol': '高波动 high_vol',
      'cockpit.yuanxi.unified.bucketSamples': '样本数',
      'cockpit.yuanxi.unified.noBuckets': '该周期暂无波动分桶数据',
      'cockpit.yuanxi.unified.points': '点',
      'cockpit.yuanxi.unified.seriesTrain': '训练',
      'cockpit.yuanxi.unified.seriesVal': '验证',
      'cockpit.yuanxi.run.title': '运行与回退',
      'cockpit.yuanxi.run.engine': '运行引擎',
      'cockpit.yuanxi.run.engine.yuanshi': 'yuanshi · 统一模型（默认）',
      'cockpit.yuanxi.run.engine.macro': 'macro · 元始宏观模型（当前部署）',
      'cockpit.yuanxi.run.engine.mtf': 'mtf · 逐周期模型（旧）',
      'cockpit.yuanxi.run.engine.ys': 'ys · 旧 8h 模型',
      'cockpit.yuanxi.run.engine.rules': 'rules · 经典规则策略（不用模型）',
      'cockpit.yuanxi.run.engineNote': '引擎 yuanshi 使用统一模型家族；macro 使用元始训练室部署的 ys-macro-ft-*（deploy.json），与独立元始宏观模拟盘共用，不写入 unified registry。版本前缀 ys-unified-* 是模型家族/训练版本，不是引擎名。切到 mtf / ys / rules 不会删除模型或状态。',
      'cockpit.yuanxi.run.fallback': '模型不可用时',
      'cockpit.yuanxi.run.fallback.rules': 'rules · 回退到经典规则策略（默认）',
      'cockpit.yuanxi.run.fallback.flat': 'flat · 不开新仓',
      'cockpit.yuanxi.run.autoFallback': '模型不可用时自动回退',
      'cockpit.yuanxi.run.save': '保存运行设置',
      'cockpit.yuanxi.run.saved': '运行设置已保存',
      'cockpit.yuanxi.run.note': '保存后下一轮 tick 生效；修改引擎不会删除模型或状态。',
      'cockpit.yuanxi.run.device': '推理设备',
      'cockpit.yuanxi.run.device.gpu': 'GPU · CUDA',
      'cockpit.yuanxi.run.device.cpu': 'CPU',
      'cockpit.yuanxi.run.device.cpuNoCuda': 'CPU（无 CUDA）',
      'cockpit.yuanxi.run.device.cpuForced': 'CPU（已强制）',
      'cockpit.yuanxi.run.device.cpuUnknown': 'CPU（未上报 CUDA 状态）',
      'cockpit.yuanxi.run.device.none': '—',
      'cockpit.yuanxi.run.deviceNote': '设备由模型服务环境决定：默认 YUANSHI_DEVICE=auto（有 CUDA 用 GPU，否则 CPU）；强制 CPU 设 YUANSHI_DEVICE=cpu；强制/恢复 GPU 设 auto 或 cuda；修改后需重启应用/服务。Mac / 无 NVIDIA 的机器可继续用 CPU，或改用规则引擎（engine=rules）；Windows 安装版仅支持 Windows，Mac 请用 DSH/脚本 + CPU。',
      'cockpit.yuanxi.run.reasonLabel': '原因：',
      'cockpit.yuanxi.run.reason.rules_engine': 'rules 引擎',
      'cockpit.yuanxi.run.reason.service_unavailable': '服务不可用',
      'cockpit.yuanxi.run.reason.no_active_model': '无 active 模型',
      'cockpit.yuanxi.run.reason.no_valid_forecast': '当前无有效预测',
      'cockpit.yuanxi.run.reason.no_valid_signal': '当前无有效信号',
      'cockpit.yuanxi.run.reason.fallback_disabled': '自动回退已关闭',
      'cockpit.yuanxi.run.reason.model_error': '模型或预测刷新失败',
      'cockpit.yuanxi.run.reason.disabled': '元始模型未启用',
      'cockpit.yuanxi.run.reason.unknown': '原因未上报',
      'cockpit.yuanxi.run.banner.rulesTitle': '当前为经典规则策略引擎（yuanxi.engine=rules）',
      'cockpit.yuanxi.run.banner.rulesBody': 'D-01 原有规则策略参与决策，YuanShi 模型不参与；模型 / GPU 仅参考。可在下方「运行与回退」切回 yuanshi（统一模型，默认）。',
      'cockpit.yuanxi.run.banner.cpuNoCudaTitle': '未检测到可用 NVIDIA CUDA，统一模型正在 CPU 运行',
      'cockpit.yuanxi.run.banner.cpuNoCudaTitleModel': '未检测到可用 NVIDIA CUDA，模型正在 CPU 运行',
      'cockpit.yuanxi.run.banner.cpuNoCudaBody': '训练与推理会慢一些，功能可用。有 NVIDIA 显卡：安装 CUDA 版 PyTorch（requirements-gpu.txt），保持 YUANSHI_DEVICE=auto（默认）或 cuda；无 GPU 的电脑 / Mac 可继续用 CPU，或改用规则引擎（设置 engine=rules）。',
      'cockpit.yuanxi.run.banner.cpuForcedTitle': '检测到 CUDA，但当前被强制使用 CPU',
      'cockpit.yuanxi.run.banner.cpuForcedBody': '可能是 YUANSHI_DEVICE=cpu（或被配置强制）；移除该环境变量并重启服务/应用即可恢复 GPU。',
      'cockpit.yuanxi.run.banner.cpuUnknownTitle': '当前设备为 CPU（未上报 CUDA 状态）',
      'cockpit.yuanxi.run.banner.cpuUnknownBody': '训练与推理会慢一些，功能可用。有 NVIDIA 显卡请确认 CUDA 版 PyTorch 与 YUANSHI_DEVICE=auto；否则可继续用 CPU，或改用规则引擎（engine=rules）。',
      'cockpit.yuanxi.run.banner.gpuTitle': 'GPU · CUDA 运行中',
      'cockpit.yuanxi.run.banner.fallbackRulesTitle': '当前没有可用模型信号，已自动回退到经典规则策略',
      'cockpit.yuanxi.run.banner.fallbackRulesBody': '模型恢复后会自动切回；当前由经典规则策略参与决策。',
      'cockpit.yuanxi.run.banner.fallbackFlatTitle': '当前没有可用模型信号，回退为不开新仓（flat）',
      'cockpit.yuanxi.run.banner.fallbackFlatBody': '已有仓位按退出规则管理；模型恢复后会自动切回。',
      'cockpit.yuanxi.run.banner.fallbackOtherTitle': '当前模型信号不可用，已进入回退',
      'cockpit.yuanxi.run.banner.fallbackOtherBody': '请检查下方「运行与回退」设置。',
      'cockpit.yuanxi.run.banner.autoOffTitle': '模型暂无可用信号，且自动回退已关闭（autoFallback=false）',
      'cockpit.yuanxi.run.banner.autoOffBody': '当前不会开新仓。可在下方「运行与回退」开启自动回退，或把「模型不可用时」设为 rules。',
      'cockpit.yuanxi.macro.title': '元始训练室 · 宏观增强模型',
      'cockpit.yuanxi.macro.tagResearch': '研究预览',
      'cockpit.yuanxi.macro.tagArch': 'CNN + 多源宏观',
      'cockpit.yuanxi.macro.desc': '用 K 线 / 时间 / 油 / 美元 / 美债 / VIX / 股指 / 半导体 / 能源 / 中国 / 现货 / 资金费率 / 稳定币 / 算力 / 政策文档等多源数据增强的宏观模型训练；真实覆盖以 report 为准。',
      'cockpit.yuanxi.macro.disclaimer': '训练本身只写 state/yuanxi/macro/；上线后（deploy active）训练室 / 元始宏观模拟盘与主引擎 engine=macro 的主纸面/实盘都使用部署模型；65% 是目标，不是保证（未达到会如实显示）。',
      'cockpit.yuanxi.macro.start4h': '开始 4 小时长训',
      'cockpit.yuanxi.macro.retrain4h': '重新训练（4 小时）',
      'cockpit.yuanxi.macro.quick': '快速验证',
      'cockpit.yuanxi.macro.stop': '停止训练',
      'cockpit.yuanxi.macro.starting': '启动中…',
      'cockpit.yuanxi.macro.verifying': '验证中…',
      'cockpit.yuanxi.macro.stopping': '停止中…',
      'cockpit.yuanxi.macro.phase.fetching': '准备数据',
      'cockpit.yuanxi.macro.phase.training': '训练中',
      'cockpit.yuanxi.macro.phase.validating': '验证中',
      'cockpit.yuanxi.macro.phase.online': '在线适应',
      'cockpit.yuanxi.macro.phase.done': '已完成',
      'cockpit.yuanxi.macro.phase.stopped': '已停止',
      'cockpit.yuanxi.macro.phase.error': '失败',
      'cockpit.yuanxi.macro.phase.idle': '待开始',
      'cockpit.yuanxi.macro.phase.running': '运行中',
      'cockpit.yuanxi.macro.epoch': 'epoch',
      'cockpit.yuanxi.macro.elapsed': '耗时',
      'cockpit.yuanxi.macro.progressUnknown': '进度待上报',
      'cockpit.yuanxi.macro.seed': 'seed',
      'cockpit.yuanxi.macro.seedsDone': '已完成 seed',
      'cockpit.yuanxi.macro.metric.trainLoss': 'train loss',
      'cockpit.yuanxi.macro.metric.valAcc': 'val acc',
      'cockpit.yuanxi.macro.metric.highConf': 'val 高置信度 acc',
      'cockpit.yuanxi.macro.metric.valNet': 'val_net_mean',
      'cockpit.yuanxi.macro.metric.best': '最佳 epoch / val acc',
      'cockpit.yuanxi.macro.metric.testAcc': 'test acc',
      'cockpit.yuanxi.macro.metric.testNet': 'test net',
      'cockpit.yuanxi.macro.metric.testHighConf': 'test 高置信度 acc',
      'cockpit.yuanxi.macro.coverage': '覆盖',
      'cockpit.yuanxi.macro.samples': '样本',
      'cockpit.yuanxi.macro.curves.trainLoss': '训练损失（实时）',
      'cockpit.yuanxi.macro.curves.acc': '验证准确率（实时）',
      'cockpit.yuanxi.macro.curves.highConf': '高置信度准确率（实时）',
      'cockpit.yuanxi.macro.points': '点',
      'cockpit.yuanxi.macro.logs.title': '训练日志',
      'cockpit.yuanxi.macro.logs.recent': '最后 10 行',
      'cockpit.yuanxi.macro.logs.empty': '暂无日志',
      'cockpit.yuanxi.macro.logs.lines': '行',
      'cockpit.yuanxi.macro.data.title': '数据',
      'cockpit.yuanxi.macro.data.samples': '样本',
      'cockpit.yuanxi.macro.data.features': '特征',
      'cockpit.yuanxi.macro.data.bars': 'K 线',
      'cockpit.yuanxi.macro.data.range': '区间',
      'cockpit.yuanxi.macro.data.profiles': '周期',
      'cockpit.yuanxi.macro.report.title': '训练结果',
      'cockpit.yuanxi.macro.report.version': '版本',
      'cockpit.yuanxi.macro.report.device': '设备',
      'cockpit.yuanxi.macro.report.duration': '耗时',
      'cockpit.yuanxi.macro.report.architecture': '架构',
      'cockpit.yuanxi.macro.report.inputDim': '输入维度',
      'cockpit.yuanxi.macro.report.seqLen': 'seqLen',
      'cockpit.yuanxi.macro.report.epochs': 'epochs',
      'cockpit.yuanxi.macro.report.createdAt': '完成时间',
      'cockpit.yuanxi.macro.overall.title': '整体效果',
      'cockpit.yuanxi.macro.overall.acc': '整体方向准确率',
      'cockpit.yuanxi.macro.overall.net': '整体 netMean',
      'cockpit.yuanxi.macro.overall.highConf': '整体高置信度 acc',
      'cockpit.yuanxi.macro.overall.samples': '整体样本',
      'cockpit.yuanxi.macro.confidence.label': '高置信度口径',
      'cockpit.yuanxi.macro.confidence.threshold': '阈值',
      'cockpit.yuanxi.macro.confidence.accuracy': '准确率',
      'cockpit.yuanxi.macro.confidence.samples': '样本',
      'cockpit.yuanxi.macro.sources.unavailable': '不可用',
      'cockpit.yuanxi.macro.goal.target': '目标 65%：整体 / 高置信度实测见报告；未达到会如实显示。',
      'cockpit.yuanxi.macro.goal.reached': '达到 65% 目标（覆盖 {coverage}，{samples} 样本；高置信度准确率 {acc}）',
      'cockpit.yuanxi.macro.goal.missed': '未达到 65% — 真实结果（高置信度准确率 {acc}，覆盖 {coverage}，{samples} 样本）',
      'cockpit.yuanxi.macro.goal.unknown': '高置信度结果待报告；65% 是目标，不是保证。',
      'cockpit.yuanxi.macro.profiles.title': '逐周期结果',
      'cockpit.yuanxi.macro.profiles.empty': '报告未包含逐周期结果',
      'cockpit.yuanxi.macro.col.profile': '周期 / profile',
      'cockpit.yuanxi.macro.col.acc': '方向准确率',
      'cockpit.yuanxi.macro.col.highConf': '高置信度（acc · 覆盖）',
      'cockpit.yuanxi.macro.col.net': 'netMean',
      'cockpit.yuanxi.macro.col.samples': '样本',
      'cockpit.yuanxi.macro.sources.title': '数据来源',
      'cockpit.yuanxi.macro.sources.empty': '报告未列出数据来源',
      'cockpit.yuanxi.macro.notes.title': '说明',
      'cockpit.yuanxi.macro.limitations.title': '限制',
      'cockpit.yuanxi.macro.online.title': '在线适应（历史回放 + 门控，非实盘反馈）',
      'cockpit.yuanxi.macro.online.none': '尚未运行在线适应',
      'cockpit.yuanxi.macro.online.steps': 'steps',
      'cockpit.yuanxi.macro.online.accepted': 'accepted',
      'cockpit.yuanxi.macro.online.rejected': 'rejected',
      'cockpit.yuanxi.macro.online.beforeAfter': 'before → after acc',
      'cockpit.yuanxi.macro.online.streamRange': '回放区间',
      'cockpit.yuanxi.macro.error.status': '训练室状态读取失败',
      'cockpit.yuanxi.macro.error.start': '启动训练失败',
      'cockpit.yuanxi.macro.error.quick': '启动快速验证失败',
      'cockpit.yuanxi.macro.error.stop': '停止训练失败',
      'cockpit.yuanxi.macro.notice.started': '已开始 4 小时长训（研究预览；不改线上模型 / 纸面）',
      'cockpit.yuanxi.macro.notice.quickStarted': '已开始快速验证（quick）',
      'cockpit.yuanxi.macro.notice.stopped': '已请求停止训练；等待运行结束',
      'cockpit.yuanxi.macro.live.title': '上线与 7 天模拟盘',
      'cockpit.yuanxi.macro.live.offlineText': '当前未上线：deploy.active=false；主引擎若为 engine=macro 将无宏观信号（不会用宏观模型下单）；上线后由主引擎 engine=macro 的主纸面/实盘与独立元始宏观模拟盘使用部署的 MacroCNN。',
      'cockpit.yuanxi.macro.live.deployBtn': '上线模型并启动 7 天模拟盘',
      'cockpit.yuanxi.macro.live.undeployBtn': '下线并停止模拟盘',
      'cockpit.yuanxi.macro.live.startBtn': '启动 7 天模拟盘',
      'cockpit.yuanxi.macro.live.stopBtn': '停止模拟盘',
      'cockpit.yuanxi.macro.live.finetuneBtn': '微调模型（经验回放 + 门控）',
      'cockpit.yuanxi.macro.live.ftBusy': '微调中…',
      'cockpit.yuanxi.macro.live.working': '处理中…',
      'cockpit.yuanxi.macro.live.deployed': '已上线',
      'cockpit.yuanxi.macro.live.threshold': '阈值',
      'cockpit.yuanxi.macro.live.tier': '高置信度档',
      'cockpit.yuanxi.macro.live.profiles': '周期',
      'cockpit.yuanxi.macro.live.deployedAt': '上线时间',
      'cockpit.yuanxi.macro.live.source': '来源',
      'cockpit.yuanxi.macro.live.source.manual': '手动',
      'cockpit.yuanxi.macro.live.source.auto': '自动',
      'cockpit.yuanxi.macro.live.stateLabel': '模拟盘',
      'cockpit.yuanxi.macro.live.state.offline': '未上线',
      'cockpit.yuanxi.macro.live.state.idle': '未运行',
      'cockpit.yuanxi.macro.live.state.starting': '启动中',
      'cockpit.yuanxi.macro.live.state.warmup': '预热中',
      'cockpit.yuanxi.macro.live.state.running': '运行中',
      'cockpit.yuanxi.macro.live.state.paused': '已暂停',
      'cockpit.yuanxi.macro.live.state.stopped': '已停止',
      'cockpit.yuanxi.macro.live.state.done': '已完成',
      'cockpit.yuanxi.macro.live.state.error': '出错',
      'cockpit.yuanxi.macro.live.window': '运行窗口',
      'cockpit.yuanxi.macro.live.remaining': '剩余',
      'cockpit.yuanxi.macro.live.total': '总时长',
      'cockpit.yuanxi.macro.live.days': '天',
      'cockpit.yuanxi.macro.live.hours': '小时',
      'cockpit.yuanxi.macro.live.minutes': '分',
      'cockpit.yuanxi.macro.live.ticks': 'ticks',
      'cockpit.yuanxi.macro.live.forecasts': '预测',
      'cockpit.yuanxi.macro.live.outcomes': '结果',
      'cockpit.yuanxi.macro.live.trades': '模拟交易',
      'cockpit.yuanxi.macro.live.closedTrades': '已平仓',
      'cockpit.yuanxi.macro.live.openPositions': '持仓',
      'cockpit.yuanxi.macro.live.equity': '权益',
      'cockpit.yuanxi.macro.live.initial': '初始',
      'cockpit.yuanxi.macro.live.return': '收益率',
      'cockpit.yuanxi.macro.live.accuracy': '整体准确率',
      'cockpit.yuanxi.macro.live.highConf': '高置信度 acc',
      'cockpit.yuanxi.macro.live.experience': '经验样本',
      'cockpit.yuanxi.macro.live.evolution': '自进化',
      'cockpit.yuanxi.macro.live.lastFineTune': '最近微调',
      'cockpit.yuanxi.macro.live.lastAccepted': '最近晋升',
      'cockpit.yuanxi.macro.live.lastError': '最近错误',
      'cockpit.yuanxi.macro.live.warmup': '预热（历史回放，非实时）',
      'cockpit.yuanxi.macro.live.warmupDone': '已完成',
      'cockpit.yuanxi.macro.live.disclaimer': '元始宏观模拟盘是独立研究账户（用自己的 ledger 积累经验/门控微调）；主 D-01 在 engine=macro 时使用同一部署模型进行主纸面/实盘（交易模式 paper 为纸面，live 且启用密钥才实盘）；warmup 是历史回放；高置信度阈值来自 val 20% 档；周期微调仅在独立 holdout 上优于当前才晋升；不保证盈利。',
      'cockpit.yuanxi.macro.evo.title': '自进化 rounds（经验回放 + 独立 holdout 门控）',
      'cockpit.yuanxi.macro.evo.none': '尚无微调记录；模拟盘积累到 min-experience 后会在后台/手动触发',
      'cockpit.yuanxi.macro.evo.accepted': '已接受',
      'cockpit.yuanxi.macro.evo.rejected': '已拒绝',
      'cockpit.yuanxi.macro.evo.holdout': 'holdout',
      'cockpit.yuanxi.macro.evo.reason': '原因',
      'cockpit.yuanxi.macro.live.ftReason': '原因',
      'cockpit.yuanxi.macro.notice.deployed': '已上线并启动 7 天模拟盘（engine=macro 的主纸面/实盘也使用该部署模型；不保证盈利）',
      'cockpit.yuanxi.macro.notice.offline': '已下线并停止模拟盘（engine=macro 将无宏观信号）',
      'cockpit.yuanxi.macro.notice.rolledTo': '已部署/回退到 {version}：主引擎下一 tick 使用；7 天 loop 下一 live 边界用新版本（已运行时不重启）',
      'cockpit.yuanxi.macro.notice.liveStarted': '已启动 7 天模拟盘',
      'cockpit.yuanxi.macro.notice.liveStopped': '已停止模拟盘（保持上线状态）',
      'cockpit.yuanxi.macro.notice.ftAccepted': '微调已接受（accepted）；新版本按门控晋升',
      'cockpit.yuanxi.macro.notice.ftRejected': '微调被拒绝，保留当前版本',
      'cockpit.yuanxi.macro.notice.ftDone': '微调完成',
      'cockpit.yuanxi.macro.error.deploy': '上线失败',
      'cockpit.yuanxi.macro.error.offline': '下线失败',
      'cockpit.yuanxi.macro.error.liveStart': '启动模拟盘失败',
      'cockpit.yuanxi.macro.error.liveStop': '停止模拟盘失败',
      'cockpit.yuanxi.macro.error.finetune': '微调失败',
      'cockpit.yuanxi.macro.models.title': '宏观研究模型 · 主引擎当前部署',
      'cockpit.yuanxi.macro.models.kind': '宏观研究模型',
      'cockpit.yuanxi.macro.models.active': 'active · 当前部署',
      'cockpit.yuanxi.macro.models.archived': 'archived · 归档',
      'cockpit.yuanxi.macro.models.empty': '暂无宏观模型（先在元始训练室训练 / 上线）',
      'cockpit.yuanxi.macro.models.managed': '宏观版本可在此手动部署 / 回退；训练室「上线 / 微调」与独立 holdout 门控也管理当前部署；统一模型的晋升 / 回退 / 拒绝按钮不用于宏观。',
      'cockpit.yuanxi.macro.models.usage': '主 D-01 在 engine=macro 时使用当前部署版本进行主纸面 / 实盘；独立元始宏观模拟盘也使用同一部署模型；交易模式为 paper 时是纸面，live 且启用密钥才实盘。切换版本后，旧版本在本 slot 的 live 预测会被忽略；新版本从下一 live 边界生效（已运行 loop 不重启）。',
      'cockpit.yuanxi.macro.models.deployBtn': '部署 / 回退到此版本',
      'cockpit.yuanxi.macro.models.feature.full': '全量 · 含中国术数',
      'cockpit.yuanxi.macro.models.feature.base': '基础特征',
      'cockpit.yuanxi.macro.models.feature.fullNoCn': '全量 · 不含中国术数',
      'cockpit.yuanxi.macro.models.dim': '维',
      'cockpit.yuanxi.macro.models.params': '参数',
      'cockpit.yuanxi.macro.models.threshold': '阈值 |p−0.5| ≥ {value}',
      'cockpit.yuanxi.macro.models.noticeThresholdSuffix': '（阈值 {value}）',
      'cockpit.yuanxi.macro.models.gate': '门控',
      'cockpit.yuanxi.trace.title': '模型决策链 · 实时思维链',
      'cockpit.yuanxi.trace.subtitle': '可核查的输入、输出与归因记录，不包含生成式推理文本',
      'cockpit.yuanxi.trace.noAttention': '模型只输出概率、方向与净预测等数值，没有可展示的注意力权重。本面板列出输入摘要、模型输出，以及仲裁、风控与执行结果。',
      'cockpit.yuanxi.trace.plain.techShow': '展开技术细节（五段链 / 只读 JSON）',
      'cockpit.yuanxi.trace.plain.techHide': '收起技术细节',
      'cockpit.yuanxi.trace.plain.verdict': '结论',
      'cockpit.yuanxi.trace.plain.warnings': '需要注意',
      'cockpit.yuanxi.trace.plain.whyNot': '为什么不是别的动作',
      'cockpit.yuanxi.trace.plain.evidenceNote': '证据与归因边界',
      'cockpit.yuanxi.trace.plain.glossary': '术语（悬浮/点开看解释）',
      'cockpit.yuanxi.trace.plain.sourceBackend': '解释内容来自后端 explain（trace-language.v1）',
      'cockpit.yuanxi.trace.plain.sourceFallback': '后端 explain 尚未就绪：当前解释由本地 trace 字段按规则生成，可核查。',
      'cockpit.yuanxi.trace.plain.whatHappened': '现在发生了什么',
      'cockpit.yuanxi.trace.plain.steps': '一步一步看',
      'cockpit.yuanxi.trace.plain.attentionNote': '模型只输出概率、方向与净预测，没有可展示的注意力权重。',
      'cockpit.yuanxi.trace.plain.dataIssue': '数据问题 ≠ 模型看空',
      'cockpit.yuanxi.trace.plain.dataIssueBody': '行情数据降级时，风控暂停新开仓；这不代表模型看空。请先看数据是否恢复。',
      'cockpit.yuanxi.trace.refresh': '刷新决策链',
      'cockpit.yuanxi.trace.symbol': '标的',
      'cockpit.yuanxi.trace.updated': '更新于',
      'cockpit.yuanxi.trace.loading': '加载决策链…',
      'cockpit.yuanxi.trace.empty': '暂无判定记录；等待下一个 tick 或模型判定写入最近 ring。',
      'cockpit.yuanxi.trace.unavailable': '决策链暂不可用',
      'cockpit.yuanxi.trace.retry': '保留上次结果，5 秒后自动重试',
      'cockpit.yuanxi.trace.current': '当前判定',
      'cockpit.yuanxi.trace.recent': '最近判定',
      'cockpit.yuanxi.trace.pickHint': '点击最近判定可查看当时的链；只保留近期关键过程，不是完整历史。',
      'cockpit.yuanxi.trace.ringNote': '显示 {shown} / {total} 条（ring 上限 {max}）；最近 {limit} 条滚动保留。',
      'cockpit.yuanxi.trace.showAll': '显示全部 {n} 条',
      'cockpit.yuanxi.trace.showLess': '仅显示最近 20 条',
      'cockpit.yuanxi.trace.noRecent': '该标的暂无 ring 记录（仅显示当前判定）。',
      'cockpit.yuanxi.trace.expandJson': '展开只读 JSON',
      'cockpit.yuanxi.trace.collapseJson': '收起只读 JSON',
      'cockpit.yuanxi.trace.jsonNote': '只读 · 长值已截断 · 密钥类字段已脱敏',
      'cockpit.yuanxi.trace.stage.inputs': '输入',
      'cockpit.yuanxi.trace.stage.model': '模型',
      'cockpit.yuanxi.trace.stage.arbitration': '仲裁',
      'cockpit.yuanxi.trace.stage.risk': '风控 / 计划',
      'cockpit.yuanxi.trace.stage.execution': '执行 / 输出',
      'cockpit.yuanxi.trace.action.open': '开仓',
      'cockpit.yuanxi.trace.action.hold': '持有',
      'cockpit.yuanxi.trace.action.watch': '观察',
      'cockpit.yuanxi.trace.action.skip': '跳过',
      'cockpit.yuanxi.trace.action.blocked': '阻止',
      'cockpit.yuanxi.trace.action.close': '平仓',
      'cockpit.yuanxi.trace.action.rejected': '拒单',
      'cockpit.yuanxi.trace.action.cooldown': '冷却中',
      'cockpit.yuanxi.trace.action.waiting': '等待',
      'cockpit.yuanxi.trace.action.other': '其他',
      'cockpit.yuanxi.trace.reasonCode.low_confidence': '低置信 · 不交易',
      'cockpit.yuanxi.trace.reasonCode.awaiting_live': '等待 live 预测',
      'cockpit.yuanxi.trace.reasonCode.version_mismatch': '版本切换中 · 等待下一 live 边界',
      'cockpit.yuanxi.trace.reasonCode.deploy_inactive': '未上线 / 部署未激活',
      'cockpit.yuanxi.trace.reasonCode.no_forecast': '暂无预测',
      'cockpit.yuanxi.trace.reasonCode.no_live_forecast': '暂无 live 预测',
      'cockpit.yuanxi.trace.reasonCode.cooldown': '拒单冷却中',
      'cockpit.yuanxi.trace.reasonCode.order_pending': '订单待成交',
      'cockpit.yuanxi.trace.reasonCode.order_rejected': '订单被拒',
      'cockpit.yuanxi.trace.reasonCode.risk_frozen': '风控冻结',
      'cockpit.yuanxi.trace.reasonCode.world_block': '世界模型阻断',
      'cockpit.yuanxi.trace.reasonCode.portfolio_block': '组合风控阻断',
      'cockpit.yuanxi.trace.reasonCode.data_degraded': '数据降级',
      'cockpit.yuanxi.trace.reasonCode.below_threshold': '未达阈值',
      'cockpit.yuanxi.trace.reasonCode.not_executed': '达标但未成交',
      'cockpit.yuanxi.trace.reasonCode.model_flat': '模型方向为 flat',
      'cockpit.yuanxi.trace.reasonCode.conflict_flat': '仲裁冲突 → flat',
      'cockpit.yuanxi.trace.reasonCode.entry': '入场信号',
      'cockpit.yuanxi.trace.reasonCode.position_open': '已有持仓',
      'cockpit.yuanxi.trace.reasonCode.manual_close': '手动平仓',
      'cockpit.yuanxi.trace.reasonCode.closed_stop_loss': '止损平仓',
      'cockpit.yuanxi.trace.reasonCode.closed_take_profit': '止盈平仓',
      'cockpit.yuanxi.trace.reasonCode.session_not_running': '会话未运行',
      'cockpit.yuanxi.trace.reasonCode.model_unavailable': '模型不可用',
      'cockpit.yuanxi.lifecycle.title': '模型再训练 · 自动门控',
      'cockpit.yuanxi.lifecycle.hint': '选择已加载的模型作为基座继续训练；基座不被覆盖，新版本进入模型列表；训练结果仍需门控/人工确认，不会静默切实盘。',
      'cockpit.yuanxi.lifecycle.base': '基座模型',
      'cockpit.yuanxi.lifecycle.baseHint': '只列出已加载、可用于继续训练的模型（macro / fullmarket v2/v3 / 外部）；默认当前 active。',
      'cockpit.yuanxi.lifecycle.baseEmpty': '暂无可选基座（先在「加载模型」或模型列表里加载一个模型）',
      'cockpit.yuanxi.lifecycle.epochs': 'epochs',
      'cockpit.yuanxi.lifecycle.seeds': 'seeds',
      'cockpit.yuanxi.lifecycle.dataDays': '数据范围（天）',
      'cockpit.yuanxi.lifecycle.notes': '备注 / 数据与权重说明',
      'cockpit.yuanxi.lifecycle.notesPlaceholder': '例如：加入最近 7 天成交与笔记；手动权重/控制配置变更…',
      'cockpit.yuanxi.lifecycle.baseTip': '继续训练/fine-tune 从基座初始化；数据积累（新成交/笔记/经验/证据）与手动权重/控制配置会作为训练或评估上下文记录（v3 模型权重不能由 UI 手调）；不覆盖基座，lineage 记录 parent。',
      'cockpit.yuanxi.lifecycle.retrainBtn': '用此基座继续训练',
      'cockpit.yuanxi.lifecycle.retrainBusy': '提交再训练…',
      'cockpit.yuanxi.lifecycle.retrainConfirmTitle': '确认从该基座继续训练',
      'cockpit.yuanxi.lifecycle.retrainConfirmBody': '将基于 {version} 创建一个新版本（不覆盖基座、不删除 lineage）；训练结果需门控，不会自动切 live；不保证提升。',
      'cockpit.yuanxi.lifecycle.retrainConfirmBtn': '确认继续训练',
      'cockpit.yuanxi.lifecycle.cancel': '取消',
      'cockpit.yuanxi.lifecycle.retrainNotice': '已提交再训练：{job}（基座 {base}）；新版本完成后进入模型列表，需门控/人工确认。',
      'cockpit.yuanxi.lifecycle.retrainFailed': '提交再训练失败',
      'cockpit.yuanxi.lifecycle.retrainNotReady': '后端 retrain API 未就绪或失败时不会创建任务；当前真实状态仍是原模型，不会假装训练中。',
      'cockpit.yuanxi.lifecycle.retrainResultTitle': '最近再训练 / 门控',
      'cockpit.yuanxi.lifecycle.retrainEmpty': '暂无再训练任务。开启下方自动再训练后，新数据/成交/笔记/经验积累到条件时会创建基座隔离的新版本。',
      'cockpit.yuanxi.lifecycle.autoTitle': '自动再训练与门控升级',
      'cockpit.yuanxi.lifecycle.autoEnabled': '开启自动再训练（建议：paper 门控）',
      'cockpit.yuanxi.lifecycle.autoHint': '默认关闭；开启后达到触发条件时自动从当前基座创建隔离新版本，过门控后才可能晋升；不保证提升。',
      'cockpit.yuanxi.lifecycle.autoTriggers': '触发条件',
      'cockpit.yuanxi.lifecycle.trig.newData': '新数据',
      'cockpit.yuanxi.lifecycle.trig.newTrades': '新成交',
      'cockpit.yuanxi.lifecycle.trig.newNotes': '新笔记',
      'cockpit.yuanxi.lifecycle.trig.newExperience': '新经验',
      'cockpit.yuanxi.lifecycle.trig.manualWeights': '手动权重变更',
      'cockpit.yuanxi.lifecycle.trig.interval': '按间隔',
      'cockpit.yuanxi.lifecycle.autoInterval': '最短间隔（小时）',
      'cockpit.yuanxi.lifecycle.autoPromote': '自动晋升',
      'cockpit.yuanxi.lifecycle.promote.off': '关闭（只训练，不自动切换）',
      'cockpit.yuanxi.lifecycle.promote.paper': '仅 paper（门控通过后自动切模拟盘）',
      'cockpit.yuanxi.lifecycle.promote.prompt': '仅提示人工确认',
      'cockpit.yuanxi.lifecycle.autoLiveNote': 'live 永不自动升级：实盘切换必须人工在「模型与接入」里确认（liveEnabled/密钥/持仓校验不绕过）。',
      'cockpit.yuanxi.lifecycle.autoSafety': '不保证提升；不静默切实盘；可回滚（保留 lineage/previous）；失败不影响当前模型/loop。',
      'cockpit.yuanxi.lifecycle.autoSave': '保存自动设置',
      'cockpit.yuanxi.lifecycle.autoSaving': '保存中…',
      'cockpit.yuanxi.lifecycle.autoSaved': '自动再训练设置已保存',
      'cockpit.yuanxi.lifecycle.autoSaveFailed': '自动设置保存失败',
      'cockpit.yuanxi.lifecycle.autoNotReady': '后端 autoTrain API 尚未就绪（或保存失败）：当前仅保存为本机草稿，不会实际自动训练/晋升（不假装已启用）。',
      'cockpit.yuanxi.lifecycle.autoDraftOnly': '仅本机草稿（未生效）',
      'cockpit.yuanxi.lifecycle.autoBackend': '后端已保存',
      'cockpit.yuanxi.lifecycle.autoRecent': '最近自动再训练 / 门控结果',
      'cockpit.yuanxi.lifecycle.autoRecentEmpty': '暂无自动再训练/门控记录。',
      'cockpit.yuanxi.lifecycle.autoAccepted': '接受',
      'cockpit.yuanxi.lifecycle.autoRejected': '拒绝',
      'cockpit.yuanxi.lifecycle.autoGateNote': '门控基于独立 holdout/指标与安全下限；accepted 才晋升；结果与 lineage 记录在演化/模型目录。',
      'cockpit.yuanxi.access.hide': '移除',
      'cockpit.yuanxi.access.hideTitle': '从列表移除（仅隐藏，不删文件/lineage；active/使用中由后端拒绝）',
      'cockpit.yuanxi.access.hideConfirmTitle': '从列表移除 {version}？',
      'cockpit.yuanxi.access.hideConfirmBody': '仅从模型列表隐藏，不删除 ckpt/report/lineage；可随时在「加载模型」里恢复。active/使用中的模型会被后端拒绝。',
      'cockpit.yuanxi.access.hideConfirmBtn': '确认移除',
      'cockpit.yuanxi.access.hideBusy': '移除中…',
      'cockpit.yuanxi.access.hideNotice': '已从列表隐藏 {version}（文件与 lineage 未删除；可在「加载模型」恢复）',
      'cockpit.yuanxi.access.hideFailed': '移除失败',
      'cockpit.yuanxi.access.loadPanelBtn': '加载模型',
      'cockpit.yuanxi.access.loadPanelTitle': '加载模型 / 搜索已移除与外部模型',
      'cockpit.yuanxi.access.loadPanelHint': '仅从模型目录加载/恢复，不删除任何文件；加载后可出现在模型列表并可作为训练基座。',
      'cockpit.yuanxi.access.loadSearchPlaceholder': '搜索 版本 / 名字 / 家族 / 来源…',
      'cockpit.yuanxi.access.loadFilter.all': '全部',
      'cockpit.yuanxi.access.loadFilter.loaded': '已加载',
      'cockpit.yuanxi.access.loadFilter.hidden': '已移除',
      'cockpit.yuanxi.access.loadFilter.external': '外部/独立训练',
      'cockpit.yuanxi.access.loadPanelEmpty': '没有匹配的模型（或后端未返回隐藏/外部目录）。',
      'cockpit.yuanxi.access.loadPanelLoading': '读取模型目录…',
      'cockpit.yuanxi.access.loadPanelError': '读取加载目录失败',
      'cockpit.yuanxi.access.loadBtn': '加载',
      'cockpit.yuanxi.access.loadBusy': '加载中…',
      'cockpit.yuanxi.access.loadedChip': '已加载',
      'cockpit.yuanxi.access.loadNotice': '已加载 {version}；现在可在模型列表/训练室基座中选择。',
      'cockpit.yuanxi.access.loadFailed': '加载失败',
      'cockpit.yuanxi.access.hiddenChip': '已移除',
      'cockpit.yuanxi.access.externalChip': '外部/独立训练',
      'cockpit.yuanxi.access.unavailable': '不可用',
      'cockpit.yuanxi.access.externalPathPlaceholder': '外部模型路径（ckpt / report / 目录）',
      'cockpit.yuanxi.access.externalVersionPlaceholder': '版本名（可选）',
      'cockpit.yuanxi.access.loadExternalBtn': '加载外部模型',
      'cockpit.yuanxi.access.about': '说明',
      'cockpit.yuanxi.access.aboutTitle': '关于此模型',
      'cockpit.yuanxi.access.aboutClose': '收起说明',
      'cockpit.yuanxi.access.aboutSummary': '一句话',
      'cockpit.yuanxi.access.aboutSupports': '支持',
      'cockpit.yuanxi.access.aboutAvailability': '可用性',
      'cockpit.yuanxi.access.aboutHowTo': '怎么用',
      'cockpit.yuanxi.access.aboutLimits': '限制 / 风险',
      'cockpit.yuanxi.access.aboutRecommended': '建议',
      'cockpit.yuanxi.access.aboutFallback': '后端 description 未就绪：以下由本地目录字段/报告如实生成，不含营销文案。',
      'cockpit.yuanxi.access.aboutFromCatalog': '说明来自模型目录 description。',
      'cockpit.yuanxi.lifecycle.autoTickBtn': '立即检查 / 运行一次',
      'cockpit.yuanxi.lifecycle.autoTickDone': '自动再训练检查完成',
      'cockpit.yuanxi.lifecycle.autoTickFailed': '自动再训练检查失败',
      'cockpit.yuanxi.access.externalPathRequired': '请填写外部模型路径',
      'cockpit.yuanxi.lifecycle.autoBase': '自动再训练基座：当前 active（跟随切换）',
      'cockpit.yuanxi.lifecycle.retrainJob': '再训练任务',
      'cockpit.yuanxi.lifecycle.jobState': '状态',
      'cockpit.yuanxi.lifecycle.gateResult': '门控',
      'cockpit.yuanxi.lifecycle.promotion': '晋升',
      'cockpit.yuanxi.lifecycle.gatePassed': '通过',
      'cockpit.yuanxi.lifecycle.gateFailed': '未通过',
      'cockpit.yuanxi.lifecycle.gatePending': '待评估',
      'about.title': 'D-01 Cockpit · 量化',
      'about.tagline': '一台装好：读懂今天、按纪律执行、让 AI 接管。',
      'about.version': '版本',
      'about.star': '给个 Star',
      'about.community': '加入交流群',
      'about.sponsor': '赞助',
      'about.download': '下载',
      'about.docs': '文档',
      'about.repo': 'GitHub',
      'about.sponsorTitle': '赞助（USDT 链上）',
      'about.sponsorChain': '网络',
      'about.sponsorAddress': '地址',
      'about.sponsorMin': '最小',
      'about.copy': '复制',
      'about.copied': '已复制',
      'about.communityTitle': '飞书交流群',
      'about.communityHint': '用飞书扫码进群，反馈问题、交流策略。',
      'about.updateTitle': '更新',
      'about.updateHint': '在插件页点「更新」，或重装最新版。数据、笔记、策略都在本地，不会丢。',
      'about.recheck': '重新检查',
      'about.checking': '检查中…',
      'about.latest': '已是最新版本',
      'about.outdated': '有新版本',
      'about.checkFailed': '检查失败，稍后再试',
      'about.settings': '设置',
      'about.settingsHint': '只影响你自己的界面，随时能改回来。',
      'about.yuanxiTitle': '元始模型 / 元始训练室',
      'about.yuanxiHint': '模型版本、手动部署 / 回退、7 天宏观模拟盘与自进化；主引擎 engine=macro 的主纸面 / 实盘。元始主菜单已在顶部导航；这里提供快捷入口，便于从设置直接进入模型版本 / 训练室（不改变量化设置里的引擎）。',
      'about.openYuanxi': '打开元始',
      'about.expand': '展开',
      'about.collapse': '收起',
      'about.update': '版本更新',
      'about.updating': '更新中…',
      'about.updated': '已更新，刷新页面生效',
      'about.money': '面板左下角的 ¥/$ 快捷按钮',
      'about.sidebar': '侧边栏里的 D-01 入口',
      'about.sidebarHint': '关掉后只能用 ¥/$ 按钮进来',
      'about.moneyHint': '点一下，先别急着下单',
      'about.on': '显示',
      'about.off': '隐藏',
      'about.eggKicker': '三句话，看完再决定',
      'about.eggTitle': '你盯了这一盘，够了',
      'about.eggBody': '按下的这一刻，行情什么都没变。变的是你有没有在收盘前，把该做的三件事做完。',
      'about.eggOne': '第一件：把今天的单子过一遍。赚的、亏的、扛单的，各写一行原因，不写结论。',
      'about.eggTwo': '第二件：别加仓来追回亏损。手会痒，那是情绪，不是机会。',
      'about.eggThree': '第三件：定好明天的边界。止盈多少、止损多少、最多做几笔，写下来就不算破戒。',
      'about.eggRisk': '这里不给点位、不承诺收益。任何一笔交易都可能亏光；别借钱、别满仓、别把生活押上去。',
      'about.eggEnter': '进驾驶舱',
      'about.eggView.market': '只看行情',
      'about.eggView.quant': '只看量化',
      'about.eggView.research': '去研究',
      'about.eggClose': '关掉',
      'about.eggMarket': '逛逛集市',
    }

    const EN = {
      'panel.name': 'D-01 Cockpit',
      'cockpit.running': 'Running',
      'cockpit.idle': 'Idle',
      'cockpit.view.cockpit': 'Cockpit',
      'cockpit.view.market': 'Markets',
      'cockpit.view.quant': 'Quant',
      'cockpit.fresh': 'Data fresh',
      'cockpit.stale': 'Data stale',
      'cockpit.marketOpen': 'Open',
      'cockpit.marketClosed': 'Closed',
      'cockpit.link': 'Linked',
      'cockpit.hint': 'Drag the divider to resize; click a tab above for a full view.',
      'cockpit.community': 'Community',
      'cockpit.signals': 'Signals',
      'cockpit.view.agent': 'Agent',
      'cockpit.agent.native': 'Native',
      'cockpit.agent.pending': 'Pending approval',
      'cockpit.agent.active': 'External active',
      'cockpit.agent.paused': 'Paused',
      'cockpit.agent.approve': 'Approve',
      'cockpit.agent.reject': 'Reject',
      'cockpit.agent.reset': 'Reset',
      'cockpit.agent.mode': 'Mode',
      'cockpit.agent.principal': 'Principal',
      'cockpit.agent.epoch': 'Fence',
      'cockpit.agent.audit': 'Audit log',
      'cockpit.agent.none': 'No takeover request',
      'cockpit.agent.leasescope': 'Scope',
      'cockpit.view.research': 'Research',
      'cockpit.view.yuanxi': 'Yuanshi',
      'cockpit.research.run': 'Compare',
      'cockpit.research.busy': 'Replaying…',
      'cockpit.research.normal': 'Normal',
      'cockpit.research.reverse': 'Reversed',
      'cockpit.research.hint': 'Shadow comparison of a strategy vs its mirror on the same bars (single position, no funding, candle-extreme fills).',
      'cockpit.research.empty': 'Pick an instrument to compare normal vs reversed.',
      'cockpit.research.trades': 'trades',
      'cockpit.research.pnl': 'Total',
      'cockpit.research.win': 'Win rate',
      'cockpit.research.dd': 'Max DD',
      'cockpit.research.pf': 'PF',
      'cockpit.yuanxi.title': 'YUANSHI model',
      'cockpit.yuanxi.hint': 'YUANSHI refreshes forecasts in the pre-window. Primary: the model owns direction/size on covered symbols. Advisory: record and display only; old strategies stay in charge.',
      'cockpit.yuanxi.enabled': 'Enabled',
      'cockpit.yuanxi.disabled': 'Disabled',
      'cockpit.yuanxi.enabledDone': 'Enabled',
      'cockpit.yuanxi.disabledDone': 'Disabled',
      'cockpit.yuanxi.healthy': 'Service healthy',
      'cockpit.yuanxi.unhealthy': 'Service error',
      'cockpit.yuanxi.disconnected': 'Service unavailable / not enabled',
      'cockpit.yuanxi.serviceDisabled': 'Service not enabled',
      'cockpit.yuanxi.activeVersion': 'active version',
      'cockpit.yuanxi.venue': 'venue',
      'cockpit.yuanxi.mode': 'mode',
      'cockpit.yuanxi.primary': 'primary',
      'cockpit.yuanxi.advisory': 'advisory',
      'cockpit.yuanxi.enable': 'Enable',
      'cockpit.yuanxi.disable': 'Disable',
      'cockpit.yuanxi.toPrimary': 'Use primary',
      'cockpit.yuanxi.toAdvisory': 'Use advisory',
      'cockpit.yuanxi.refresh': 'Refresh now',
      'cockpit.yuanxi.refreshing': 'Refreshing…',
      'cockpit.yuanxi.saving': 'Saving…',
      'cockpit.yuanxi.acting': 'Working…',
      'cockpit.yuanxi.serviceError': 'Service error',
      'cockpit.yuanxi.lastError': 'Last error',
      'cockpit.yuanxi.saved': 'Saved',
      'cockpit.yuanxi.refreshed': 'Refreshed',
      'cockpit.yuanxi.trained': 'Training started',
      'cockpit.yuanxi.promoted': 'Promoted',
      'cockpit.yuanxi.rolledBack': 'Rolled back',
      'cockpit.yuanxi.rejected': 'Rejected',
      'cockpit.yuanxi.actionFailed': 'Action failed',
      'cockpit.yuanxi.config': 'Configuration',
      'cockpit.yuanxi.baseUrl': 'Service baseUrl',
      'cockpit.yuanxi.baseUrlEmpty': 'baseUrl is required',
      'cockpit.yuanxi.saveBaseUrl': 'Save URL',
      'cockpit.yuanxi.stalePolicy': 'Stale policy',
      'cockpit.yuanxi.staleFlatten': 'flatten · flatten and block new entries',
      'cockpit.yuanxi.staleHold': 'hold · keep positions, block new entries',
      'cockpit.yuanxi.savePolicy': 'Save policy',
      'cockpit.yuanxi.autoTrain': 'Auto train',
      'cockpit.yuanxi.autoPromote': 'Auto promote',
      'cockpit.yuanxi.on': 'on',
      'cockpit.yuanxi.off': 'off',
      'cockpit.yuanxi.configReadonly': 'Auto-train / auto-promote are read-only here; change them in the quant settings or config.json.',
      'cockpit.yuanxi.forecasts': 'Current forecasts',
      'cockpit.yuanxi.forecasts.empty': 'Waiting for the pre-window refresh',
      'cockpit.yuanxi.forecasts.summary': 'Valid {valid} / {total} · version {version} · threshold {threshold}',
      'cockpit.yuanxi.forecasts.page': 'Page {page} / {pages}',
      'cockpit.yuanxi.forecasts.range': 'Showing {from}–{to} of {total}',
      'cockpit.yuanxi.forecasts.prev': 'Prev',
      'cockpit.yuanxi.forecasts.next': 'Next',
      'cockpit.yuanxi.forecasts.collapse': 'Collapse',
      'cockpit.yuanxi.forecasts.expand': 'Expand',
      'cockpit.yuanxi.col.symbol': 'Symbol',
      'cockpit.yuanxi.col.direction': 'Direction',
      'cockpit.yuanxi.col.size': 'Size',
      'cockpit.yuanxi.col.net': 'Net',
      'cockpit.yuanxi.col.up': 'Up',
      'cockpit.yuanxi.col.down': 'Down',
      'cockpit.yuanxi.col.entry': 'Entry',
      'cockpit.yuanxi.col.valid': 'Valid until',
      'cockpit.yuanxi.col.age': 'Age',
      'cockpit.yuanxi.col.model': 'Model',
      'cockpit.yuanxi.col.status': 'Status',
      'cockpit.yuanxi.long': 'Long',
      'cockpit.yuanxi.short': 'Short',
      'cockpit.yuanxi.flat': 'Flat',
      'cockpit.yuanxi.statusValid': 'Valid',
      'cockpit.yuanxi.statusLate': 'Late',
      'cockpit.yuanxi.statusExpired': 'Expired',
      'cockpit.yuanxi.statusError': 'Error',
      'cockpit.yuanxi.statusUpcoming': 'Upcoming',
      'cockpit.yuanxi.statusNone': 'No forecast',
      'cockpit.yuanxi.statusWaitingForecast': 'Waiting for live forecast',
      'cockpit.yuanxi.statusLowConfidence': 'Low confidence · no trade',
      'cockpit.yuanxi.statusAwaitingLive': 'Waiting for live',
      'cockpit.yuanxi.statusVersionMismatch': 'Switching version · waiting for next boundary',
      'cockpit.yuanxi.statusDeployInactive': 'Not deployed',
      'cockpit.yuanxi.models': 'Model versions',
      'cockpit.yuanxi.models.empty': 'No model versions yet',
      // Model access (task-47): training / isolated trained models -> use for live / paper + confirmation.
      'cockpit.yuanxi.access.title': 'Models & activation',
      'cockpit.yuanxi.access.subtitle': 'Models in training and trained/isolated models → one-click “Use for live / Use for paper”. A switch stops the current session and old loop, flattens only when confirmed, and changes deploy / universe / trading.mode / controlMode. Training completion never auto-activates or edits deploy.',
      'cockpit.yuanxi.access.currentTitle': 'Current activation',
      'cockpit.yuanxi.access.currentActive': 'Active model',
      'cockpit.yuanxi.access.currentNone': 'No model activated (deploy inactive)',
      'cockpit.yuanxi.access.session': 'Session',
      'cockpit.yuanxi.access.sessionRunning': 'running',
      'cockpit.yuanxi.access.sessionStopped': 'stopped',
      'cockpit.yuanxi.access.loop': 'Inference loop',
      'cockpit.yuanxi.access.loopAlive': 'running',
      'cockpit.yuanxi.access.loopDown': 'stopped',
      'cockpit.yuanxi.access.trading': 'Trading mode',
      'cockpit.yuanxi.access.tradingPaper': 'paper',
      'cockpit.yuanxi.access.tradingLive': 'live',
      'cockpit.yuanxi.access.liveGate': 'Live requirements not met: ',
      'cockpit.yuanxi.access.controlMode': 'Control mode',
      'cockpit.yuanxi.access.universe': 'universe',
      'cockpit.yuanxi.access.rollbackBtn': 'Roll back to previous version',
      'cockpit.yuanxi.access.rollbackHint': 'Rollback stops the current session/loop and re-activates the previous version (confirmation and position flatten still apply).',
      'cockpit.yuanxi.access.trainingTitle': 'Training',
      'cockpit.yuanxi.access.trainingEmpty': 'No training job is running. Training runs in an isolated area and never edits deploy or live state; when done the new model appears below under “Trained / isolated models”.',
      'cockpit.yuanxi.access.trainingSwitchable': 'When can it be used: after training finishes and the version appears in the model list, click “Use for live / Use for paper” and confirm.',
      'cockpit.yuanxi.access.trainingFailed': 'failed',
      'cockpit.yuanxi.access.trainingEpoch': 'epoch',
      'cockpit.yuanxi.access.trainingLoss': 'loss',
      'cockpit.yuanxi.access.trainingEta': 'ETA',
      'cockpit.yuanxi.access.modelsTitle': 'Trained / isolated models',
      'cockpit.yuanxi.access.modelsEmpty': 'No model can be activated yet. Finish a training run, or import an isolated checkpoint via POST /d01/api/yuanxi/models/import.',
      'cockpit.yuanxi.access.useLive': 'Use for live',
      'cockpit.yuanxi.access.usePaper': 'Use for paper',
      'cockpit.yuanxi.access.paperUnavailable': 'Paper unavailable: ',
      'cockpit.yuanxi.access.liveUnavailable': 'Live unavailable: ',
      'cockpit.yuanxi.access.contract': 'contract',
      'cockpit.yuanxi.access.threshold': 'threshold',
      'cockpit.yuanxi.access.imported': 'imported',
      'cockpit.yuanxi.access.smoke': 'smoke',
      'cockpit.yuanxi.access.archived': 'archived',
      'cockpit.yuanxi.access.ready': 'ready',
      'cockpit.yuanxi.access.active': 'active',
      'cockpit.yuanxi.access.previous': 'previous',
      'cockpit.yuanxi.access.failed': 'unavailable',
      'cockpit.yuanxi.access.error.load': 'Failed to read model catalog',
      'cockpit.yuanxi.access.error.activate': 'Model activation failed',
      'cockpit.yuanxi.access.error.flattenRequired': 'There are open positions: tick “confirm flatten” first, otherwise nothing will switch.',
      'cockpit.yuanxi.access.notice.done': 'Activated {version} → {target}',
      'cockpit.yuanxi.access.notice.warnings': '{count} warning(s)',
      'cockpit.yuanxi.access.target.paper': 'paper',
      'cockpit.yuanxi.access.target.live': 'live',
      'cockpit.yuanxi.access.confirm.titleLive': 'Confirm: use for live',
      'cockpit.yuanxi.access.confirm.titlePaper': 'Confirm: use for paper',
      'cockpit.yuanxi.access.confirm.titleRollback': 'Confirm: roll back to previous version',
      'cockpit.yuanxi.access.confirm.targetLine': 'Target model: {version} ({target})',
      'cockpit.yuanxi.access.confirm.steps': 'What will happen:',
      'cockpit.yuanxi.access.confirm.stepStop': '1. Stop the current session (if running) and the old inference loop; wait until the old loop has exited',
      'cockpit.yuanxi.access.confirm.stepFlatten': '2. First close open positions at market (live uses reduceOnly market orders and waits for fills); only then continue — incomplete flatten aborts and rolls back',
      'cockpit.yuanxi.access.confirm.stepKeep': '2. Flatten not selected: existing paper positions are kept and managed by the new session',
      'cockpit.yuanxi.access.confirm.stepDeploy': '3. Write deploy: target model / threshold / profiles / symbols; the old model stays available for rollback',
      'cockpit.yuanxi.access.confirm.stepConfig': '4. Write config: engine=macro, controlMode={mode}, universe={symbols} symbols, trading.mode={target}, liveEnabled={live}, safe autoFallback/fallback defaults',
      'cockpit.yuanxi.access.confirm.stepLoop': '5. Start the matching inference loop (legacy macro live.py or fullmarket live.py --loop + refresh)',
      'cockpit.yuanxi.access.confirm.stepSession': '6. Start a new session and verify session / trading.mode / deploy / universe / loop (paper: 7-day goals + current capital plan; live: existing venue capital)',
      'cockpit.yuanxi.access.confirm.stepRollback': 'Any failure → stop the new loop, restore previous deploy/config, restart the old loop and session; everything is written to audit / execution',
      'cockpit.yuanxi.access.confirm.positions': 'Open positions',
      'cockpit.yuanxi.access.confirm.noPositions': 'No D-01-tracked positions (positions opened manually on the exchange are not checked)',
      'cockpit.yuanxi.access.confirm.flattenLabel': 'Confirm: stop and close the current {count} position(s) at market first',
      'cockpit.yuanxi.access.confirm.flattenRequired': 'Live target (or live→paper with open positions) requires flattening first; this box is locked on.',
      'cockpit.yuanxi.access.confirm.flattenOptional': 'Keep existing paper positions (leave unchecked) or flatten first (checked).',
      'cockpit.yuanxi.access.confirm.flattenNone': 'No open positions — nothing to flatten.',
      'cockpit.yuanxi.access.confirm.flattenFallback': 'If flattening fails or positions remain, the switch aborts and rolls back; it never switches with unclosed positions.',
      'cockpit.yuanxi.access.confirm.liveRisk': 'LIVE RISK: real money will be traded automatically from model signals and losses are possible. Requires trading.liveEnabled=true, complete live API keys for the venue, and OKX simulated=false. This action never enables live trading for you; unmet conditions are rejected.',
      'cockpit.yuanxi.access.confirm.paperNote': 'Paper trading needs no exchange keys. After switching, trading.mode=paper and liveEnabled=false.',
      'cockpit.yuanxi.access.confirm.rollbackNote': 'Rollback re-activates the previous version and restores its pre-activation autoFallback / fallbackEngine / stalePolicy settings.',
      'cockpit.yuanxi.access.confirm.modeLabel': 'Control mode (classic × model)',
      'cockpit.yuanxi.access.confirm.cancel': 'Cancel',
      'cockpit.yuanxi.access.confirm.submit': 'Confirm',
      'cockpit.yuanxi.access.confirm.working': 'Switching… (stop old session/loop, flatten, start new loop/session, verify)',
      'cockpit.yuanxi.access.mode.classic_only': 'classic_only · classic only, model observes',
      'cockpit.yuanxi.access.mode.model_only': 'model_only · covered symbols use the model only',
      'cockpit.yuanxi.access.mode.model_primary': 'model_primary · model first (default)',
      'cockpit.yuanxi.access.mode.model_primary_classic_aux': 'model_primary_classic_aux · model first, classic as aux boost/veto',
      'cockpit.yuanxi.access.mode.classic_primary_model_aux': 'classic_primary_model_aux · classic first, model as aux boost/veto',
      'cockpit.yuanxi.access.mode.blend': 'blend · weighted classic + model blend',
      'cockpit.yuanxi.access.mode.shadow_model': 'shadow_model · classic executes, model observes',
      'cockpit.yuanxi.access.mode.shadow_classic': 'shadow_classic · model executes, classic observes',
      'cockpit.yuanxi.model.active': 'active · live',
      'cockpit.yuanxi.model.shadow': 'shadow · candidate',
      'cockpit.yuanxi.model.archived': 'archived · inactive',
      'cockpit.yuanxi.model.rejected': 'rejected · rejected',
      'cockpit.yuanxi.parent': 'parent',
      'cockpit.yuanxi.created': 'created',
      'cockpit.yuanxi.gate': 'gate',
      'cockpit.yuanxi.gatePassed': 'passed',
      'cockpit.yuanxi.gateFailed': 'failed',
      'cockpit.yuanxi.gateImprovement': 'improvement',
      'cockpit.yuanxi.gateBlocked': 'gate not passed — cannot promote',
      'cockpit.yuanxi.promote': 'Promote',
      'cockpit.yuanxi.rollback': 'Roll back',
      'cockpit.yuanxi.reject': 'Reject',
      'cockpit.yuanxi.jobs': 'Training jobs',
      'cockpit.yuanxi.jobs.empty': 'No training jobs yet',
      'cockpit.yuanxi.jobs.recent': 'latest 8',
      'cockpit.yuanxi.train': 'Start training',
      'cockpit.yuanxi.training': 'Training…',
      'cockpit.yuanxi.job.status': 'Status',
      'cockpit.yuanxi.job.time': 'Time',
      'cockpit.yuanxi.job.result': 'Result',
      'cockpit.yuanxi.coverage': 'Coverage',
      'cockpit.yuanxi.keys': 'Configured keys',
      'cockpit.yuanxi.lastRefresh': 'Last refresh',
      'cockpit.yuanxi.lastRefreshSaved': 'saved',
      'cockpit.yuanxi.lastRefreshFailed': 'failed',
      'cockpit.yuanxi.refreshErrors': 'Refresh errors',
      'cockpit.yuanxi.unified.title': 'Unified model performance',
      'cockpit.yuanxi.unified.single': 'One model · multi-timeframe',
      'cockpit.yuanxi.unified.kind': 'unified',
      'cockpit.yuanxi.unified.engine': 'engine',
      'cockpit.yuanxi.unified.version': 'Unified version',
  'cockpit.yuanxi.unified.hint': 'One weight set covers every timeframe; each profile has its own held-out validation gate and only passing profiles take effect.',
      'cockpit.yuanxi.unified.none': 'No unified model yet — per-timeframe results appear once the service is reachable and training has completed.',
      'cockpit.yuanxi.unified.device': 'Device',
      'cockpit.yuanxi.unified.trainingDevice': 'Trained on',
      'cockpit.yuanxi.unified.architecture': 'Architecture',
      'cockpit.yuanxi.unified.inputDim': 'Input dim',
      'cockpit.yuanxi.unified.trainDuration': 'Train time',
      'cockpit.yuanxi.unified.gpuMemory': 'Peak VRAM',
      'cockpit.yuanxi.unified.valSamples': 'Val samples',
      'cockpit.yuanxi.unified.gateProfiles': 'Profile gates',
      'cockpit.yuanxi.unified.gateFailedShort': 'failed',
      'cockpit.yuanxi.unified.overallAcc': 'Overall dir. acc.',
      'cockpit.yuanxi.unified.overallNet': 'Overall val_net_mean',
      'cockpit.yuanxi.unified.contexts': 'Context timeframes',
      'cockpit.yuanxi.unified.trainParams': 'Training',
      'cockpit.yuanxi.unified.byTimeframe': 'Performance by timeframe',
      'cockpit.yuanxi.unified.selectHint': 'Click any row to inspect its validation curve and volatility buckets',
      'cockpit.yuanxi.unified.legendSelected': 'selected',
      'cockpit.yuanxi.unified.legendPassed': 'gate passed',
      'cockpit.yuanxi.unified.legendFailed': 'not passed',
      'cockpit.yuanxi.unified.profileUnit': 'timeframes',
      'cockpit.yuanxi.unified.col.timeframe': 'TF',
      'cockpit.yuanxi.unified.col.hold': 'Hold H',
      'cockpit.yuanxi.unified.col.acc': 'Dir. accuracy',
      'cockpit.yuanxi.unified.col.net': 'Net after fees',
      'cockpit.yuanxi.unified.col.loss': 'val_loss',
      'cockpit.yuanxi.unified.col.samples': 'Val samples',
      'cockpit.yuanxi.unified.col.trades': 'Trades',
      'cockpit.yuanxi.unified.col.gate': 'Gate',
      'cockpit.yuanxi.unified.noProfiles': 'The unified model has not reported per-timeframe results yet',
      'cockpit.yuanxi.unified.selected': 'Selected',
      'cockpit.yuanxi.unified.reason': 'Reason',
      'cockpit.yuanxi.unified.valCurve': 'Validation cumulative return',
      'cockpit.yuanxi.unified.trainLoss': 'Training loss',
      'cockpit.yuanxi.unified.noCharts': 'No validation curve or training-loss history for this profile',
      'cockpit.yuanxi.unified.buckets': 'Volatility buckets (CIRL view)',
      'cockpit.yuanxi.unified.bucketsHint': 'Direction accuracy and after-fee mean by low / high volatility regime',
      'cockpit.yuanxi.unified.bucket': 'Bucket',
      'cockpit.yuanxi.unified.lowVol': 'Low vol',
      'cockpit.yuanxi.unified.highVol': 'High vol',
      'cockpit.yuanxi.unified.bucketSamples': 'Samples',
      'cockpit.yuanxi.unified.noBuckets': 'No volatility bucket data for this profile',
      'cockpit.yuanxi.unified.points': 'pts',
      'cockpit.yuanxi.unified.seriesTrain': 'train',
      'cockpit.yuanxi.unified.seriesVal': 'val',
      'cockpit.yuanxi.run.title': 'Runtime & fallback',
      'cockpit.yuanxi.run.engine': 'Runtime engine',
      'cockpit.yuanxi.run.engine.yuanshi': 'yuanshi · unified model (default)',
      'cockpit.yuanxi.run.engine.macro': 'macro · YuanShi macro model (deployed)',
      'cockpit.yuanxi.run.engine.mtf': 'mtf · per-timeframe models (legacy)',
      'cockpit.yuanxi.run.engine.ys': 'ys · legacy 8h model',
      'cockpit.yuanxi.run.engine.rules': 'rules · classic rule strategy (no model)',
      'cockpit.yuanxi.run.engineNote': 'Engine yuanshi uses the unified model family; macro uses the ys-macro-ft-* deployed in the YUANSHI training room (deploy.json), shared with the independent YUANSHI macro paper loop and not written to the unified registry. The ys-unified-* prefix is the model family / training version, not the engine name. Switching to mtf / ys / rules never deletes models or state.',
      'cockpit.yuanxi.run.fallback': 'When the model is unavailable',
      'cockpit.yuanxi.run.fallback.rules': 'rules · fall back to the classic rule strategy (default)',
      'cockpit.yuanxi.run.fallback.flat': 'flat · no new positions',
      'cockpit.yuanxi.run.autoFallback': 'Auto-fallback when the model is unavailable',
      'cockpit.yuanxi.run.save': 'Save runtime settings',
      'cockpit.yuanxi.run.saved': 'Runtime settings saved',
      'cockpit.yuanxi.run.note': 'Takes effect on the next tick; changing the engine does not delete models or state.',
      'cockpit.yuanxi.run.device': 'Inference device',
      'cockpit.yuanxi.run.device.gpu': 'GPU · CUDA',
      'cockpit.yuanxi.run.device.cpu': 'CPU',
      'cockpit.yuanxi.run.device.cpuNoCuda': 'CPU (no CUDA)',
      'cockpit.yuanxi.run.device.cpuForced': 'CPU (forced)',
      'cockpit.yuanxi.run.device.cpuUnknown': 'CPU (CUDA status not reported)',
      'cockpit.yuanxi.run.device.none': '—',
      'cockpit.yuanxi.run.deviceNote': 'The device comes from the model service environment: YUANSHI_DEVICE=auto (default) uses GPU when CUDA is available, otherwise CPU; set YUANSHI_DEVICE=cpu to force CPU; set auto or cuda to force/restore GPU; restart the app/service after changing it. Macs and machines without NVIDIA can stay on CPU or switch to the rule engine (engine=rules); the Windows installer supports Windows only — on Mac use DSH/scripts + CPU.',
      'cockpit.yuanxi.run.reasonLabel': 'Reason: ',
      'cockpit.yuanxi.run.reason.rules_engine': 'rules engine',
      'cockpit.yuanxi.run.reason.service_unavailable': 'service unavailable',
      'cockpit.yuanxi.run.reason.no_active_model': 'no active model',
      'cockpit.yuanxi.run.reason.no_valid_forecast': 'no valid forecast',
      'cockpit.yuanxi.run.reason.no_valid_signal': 'no valid signal',
      'cockpit.yuanxi.run.reason.fallback_disabled': 'auto-fallback is disabled',
      'cockpit.yuanxi.run.reason.model_error': 'model or forecast refresh failed',
      'cockpit.yuanxi.run.reason.disabled': 'YuanShi is disabled',
      'cockpit.yuanxi.run.reason.unknown': 'reason not reported',
      'cockpit.yuanxi.run.banner.rulesTitle': 'Classic rule strategy engine is active (yuanxi.engine=rules)',
      'cockpit.yuanxi.run.banner.rulesBody': 'D-01 classic rule strategies make the decisions; the YuanShi model is not used (model / GPU are shown for reference only). Switch back to yuanshi (unified model, default) in Runtime & fallback below.',
      'cockpit.yuanxi.run.banner.cpuNoCudaTitle': 'No usable NVIDIA CUDA detected — the unified model is running on CPU',
      'cockpit.yuanxi.run.banner.cpuNoCudaTitleModel': 'No usable NVIDIA CUDA detected — the model is running on CPU',
      'cockpit.yuanxi.run.banner.cpuNoCudaBody': 'Training and inference will be slower, but everything works. With an NVIDIA GPU: install CUDA PyTorch (requirements-gpu.txt) and keep YUANSHI_DEVICE=auto (default) or cuda; machines without a GPU / Macs can stay on CPU or switch to the rule engine (engine=rules).',
      'cockpit.yuanxi.run.banner.cpuForcedTitle': 'CUDA is available, but CPU is currently forced',
      'cockpit.yuanxi.run.banner.cpuForcedBody': 'This is likely YUANSHI_DEVICE=cpu (or forced by config); remove that environment variable and restart the service/app to restore GPU.',
      'cockpit.yuanxi.run.banner.cpuUnknownTitle': 'Running on CPU (CUDA status not reported)',
      'cockpit.yuanxi.run.banner.cpuUnknownBody': 'Training and inference will be slower, but everything works. If this machine has an NVIDIA GPU, make sure CUDA PyTorch is installed and YUANSHI_DEVICE=auto; otherwise stay on CPU or switch to the rule engine (engine=rules).',
      'cockpit.yuanxi.run.banner.gpuTitle': 'GPU · CUDA running',
      'cockpit.yuanxi.run.banner.fallbackRulesTitle': 'No usable model signal — automatically falling back to the classic rule strategy',
      'cockpit.yuanxi.run.banner.fallbackRulesBody': 'Switches back automatically when the model recovers; the classic rule strategy is deciding now.',
      'cockpit.yuanxi.run.banner.fallbackFlatTitle': 'No usable model signal — falling back to flat (no new positions)',
      'cockpit.yuanxi.run.banner.fallbackFlatBody': 'Existing positions are managed by the exit rules; switches back automatically when the model recovers.',
      'cockpit.yuanxi.run.banner.fallbackOtherTitle': 'Model signal unavailable — fallback is active',
      'cockpit.yuanxi.run.banner.fallbackOtherBody': 'Check the Runtime & fallback settings below.',
      'cockpit.yuanxi.run.banner.autoOffTitle': 'No usable model signal and auto-fallback is off (autoFallback=false)',
      'cockpit.yuanxi.run.banner.autoOffBody': 'No new positions will be opened. Enable auto-fallback in Runtime & fallback below, or set "When the model is unavailable" to rules.',
      'cockpit.yuanxi.macro.title': 'YUANSHI Training Room · Macro-enhanced model',
      'cockpit.yuanxi.macro.tagResearch': 'Research preview',
      'cockpit.yuanxi.macro.tagArch': 'CNN + multi-source macro',
      'cockpit.yuanxi.macro.desc': 'Macro-enhanced model training on K-lines / time / oil / USD / Treasuries / VIX / equities / semiconductors / energy / China / spot / funding / stablecoins / compute / policy documents and more; actual coverage is whatever the report lists.',
      'cockpit.yuanxi.macro.disclaimer': 'Training itself only writes state/yuanxi/macro/. Once deployed (deploy active), the training room / YUANSHI macro paper loop and the main engine engine=macro main paper/live account all use the deployed model; 65% is a target, not a guarantee (a miss is shown as-is).',
      'cockpit.yuanxi.macro.start4h': 'Start 4-hour training',
      'cockpit.yuanxi.macro.retrain4h': 'Retrain (4 hours)',
      'cockpit.yuanxi.macro.quick': 'Quick validation',
      'cockpit.yuanxi.macro.stop': 'Stop training',
      'cockpit.yuanxi.macro.starting': 'Starting…',
      'cockpit.yuanxi.macro.verifying': 'Validating…',
      'cockpit.yuanxi.macro.stopping': 'Stopping…',
      'cockpit.yuanxi.macro.phase.fetching': 'Fetching data',
      'cockpit.yuanxi.macro.phase.training': 'Training',
      'cockpit.yuanxi.macro.phase.validating': 'Validating',
      'cockpit.yuanxi.macro.phase.online': 'Online adaptation',
      'cockpit.yuanxi.macro.phase.done': 'Done',
      'cockpit.yuanxi.macro.phase.stopped': 'Stopped',
      'cockpit.yuanxi.macro.phase.error': 'Failed',
      'cockpit.yuanxi.macro.phase.idle': 'Idle',
      'cockpit.yuanxi.macro.phase.running': 'Running',
      'cockpit.yuanxi.macro.epoch': 'epoch',
      'cockpit.yuanxi.macro.elapsed': 'Elapsed',
      'cockpit.yuanxi.macro.progressUnknown': 'Progress not reported',
      'cockpit.yuanxi.macro.seed': 'seed',
      'cockpit.yuanxi.macro.seedsDone': 'seeds done',
      'cockpit.yuanxi.macro.metric.trainLoss': 'train loss',
      'cockpit.yuanxi.macro.metric.valAcc': 'val acc',
      'cockpit.yuanxi.macro.metric.highConf': 'val high-confidence acc',
      'cockpit.yuanxi.macro.metric.valNet': 'val_net_mean',
      'cockpit.yuanxi.macro.metric.best': 'best epoch / val acc',
      'cockpit.yuanxi.macro.metric.testAcc': 'test acc',
      'cockpit.yuanxi.macro.metric.testNet': 'test net',
      'cockpit.yuanxi.macro.metric.testHighConf': 'test high-confidence acc',
      'cockpit.yuanxi.macro.coverage': 'coverage',
      'cockpit.yuanxi.macro.samples': 'samples',
      'cockpit.yuanxi.macro.curves.trainLoss': 'Training loss (live)',
      'cockpit.yuanxi.macro.curves.acc': 'Validation accuracy (live)',
      'cockpit.yuanxi.macro.curves.highConf': 'High-confidence accuracy (live)',
      'cockpit.yuanxi.macro.points': 'pts',
      'cockpit.yuanxi.macro.logs.title': 'Training log',
      'cockpit.yuanxi.macro.logs.recent': 'last 10 lines',
      'cockpit.yuanxi.macro.logs.empty': 'No log yet',
      'cockpit.yuanxi.macro.logs.lines': 'lines',
      'cockpit.yuanxi.macro.data.title': 'Data',
      'cockpit.yuanxi.macro.data.samples': 'samples',
      'cockpit.yuanxi.macro.data.features': 'features',
      'cockpit.yuanxi.macro.data.bars': 'bars',
      'cockpit.yuanxi.macro.data.range': 'range',
      'cockpit.yuanxi.macro.data.profiles': 'profiles',
      'cockpit.yuanxi.macro.report.title': 'Training result',
      'cockpit.yuanxi.macro.report.version': 'version',
      'cockpit.yuanxi.macro.report.device': 'device',
      'cockpit.yuanxi.macro.report.duration': 'duration',
      'cockpit.yuanxi.macro.report.architecture': 'architecture',
      'cockpit.yuanxi.macro.report.inputDim': 'input dim',
      'cockpit.yuanxi.macro.report.seqLen': 'seqLen',
      'cockpit.yuanxi.macro.report.epochs': 'epochs',
      'cockpit.yuanxi.macro.report.createdAt': 'finished',
      'cockpit.yuanxi.macro.overall.title': 'Overall',
      'cockpit.yuanxi.macro.overall.acc': 'Overall direction accuracy',
      'cockpit.yuanxi.macro.overall.net': 'Overall netMean',
      'cockpit.yuanxi.macro.overall.highConf': 'Overall high-confidence acc',
      'cockpit.yuanxi.macro.overall.samples': 'Overall samples',
      'cockpit.yuanxi.macro.confidence.label': 'High-confidence definition',
      'cockpit.yuanxi.macro.confidence.threshold': 'threshold',
      'cockpit.yuanxi.macro.confidence.accuracy': 'accuracy',
      'cockpit.yuanxi.macro.confidence.samples': 'samples',
      'cockpit.yuanxi.macro.sources.unavailable': 'unavailable',
      'cockpit.yuanxi.macro.goal.target': 'Target 65%: see the measured overall / high-confidence results; a miss is shown as-is.',
      'cockpit.yuanxi.macro.goal.reached': '65% target met (coverage {coverage}, {samples} samples; high-confidence accuracy {acc})',
      'cockpit.yuanxi.macro.goal.missed': '65% target not met — actual result (high-confidence accuracy {acc}, coverage {coverage}, {samples} samples)',
      'cockpit.yuanxi.macro.goal.unknown': 'High-confidence results pending; 65% is a target, not a guarantee.',
      'cockpit.yuanxi.macro.profiles.title': 'Per-profile results',
      'cockpit.yuanxi.macro.profiles.empty': 'The report has no per-profile results',
      'cockpit.yuanxi.macro.col.profile': 'Timeframe / profile',
      'cockpit.yuanxi.macro.col.acc': 'Direction accuracy',
      'cockpit.yuanxi.macro.col.highConf': 'High confidence (acc · coverage)',
      'cockpit.yuanxi.macro.col.net': 'netMean',
      'cockpit.yuanxi.macro.col.samples': 'samples',
      'cockpit.yuanxi.macro.sources.title': 'Data sources',
      'cockpit.yuanxi.macro.sources.empty': 'No data sources listed in the report',
      'cockpit.yuanxi.macro.notes.title': 'Notes',
      'cockpit.yuanxi.macro.limitations.title': 'Limitations',
      'cockpit.yuanxi.macro.online.title': 'Online adaptation (historical replay + gating, not live feedback)',
      'cockpit.yuanxi.macro.online.none': 'Online adaptation has not run yet',
      'cockpit.yuanxi.macro.online.steps': 'steps',
      'cockpit.yuanxi.macro.online.accepted': 'accepted',
      'cockpit.yuanxi.macro.online.rejected': 'rejected',
      'cockpit.yuanxi.macro.online.beforeAfter': 'before → after acc',
      'cockpit.yuanxi.macro.online.streamRange': 'replay range',
      'cockpit.yuanxi.macro.error.status': 'Failed to read training-room status',
      'cockpit.yuanxi.macro.error.start': 'Failed to start training',
      'cockpit.yuanxi.macro.error.quick': 'Failed to start quick validation',
      'cockpit.yuanxi.macro.error.stop': 'Failed to stop training',
      'cockpit.yuanxi.macro.notice.started': '4-hour training started (research preview; live model / paper untouched)',
      'cockpit.yuanxi.macro.notice.quickStarted': 'Quick validation started',
      'cockpit.yuanxi.macro.notice.stopped': 'Stop requested; waiting for the run to end',
      'cockpit.yuanxi.macro.live.title': 'Deploy & 7-day paper loop',
      'cockpit.yuanxi.macro.live.offlineText': 'Not deployed: deploy.active=false. If the main engine is engine=macro there will be no macro signal (no macro-model orders); once deployed, the main engine engine=macro paper/live account and the independent YUANSHI macro paper loop both use the deployed MacroCNN.',
      'cockpit.yuanxi.macro.live.deployBtn': 'Deploy model & start 7-day paper loop',
      'cockpit.yuanxi.macro.live.undeployBtn': 'Undeploy & stop paper loop',
      'cockpit.yuanxi.macro.live.startBtn': 'Start 7-day paper loop',
      'cockpit.yuanxi.macro.live.stopBtn': 'Stop paper loop',
      'cockpit.yuanxi.macro.live.finetuneBtn': 'Fine-tune model (experience replay + gating)',
      'cockpit.yuanxi.macro.live.ftBusy': 'Fine-tuning…',
      'cockpit.yuanxi.macro.live.working': 'Working…',
      'cockpit.yuanxi.macro.live.deployed': 'Deployed',
      'cockpit.yuanxi.macro.live.threshold': 'threshold',
      'cockpit.yuanxi.macro.live.tier': 'high-confidence tier',
      'cockpit.yuanxi.macro.live.profiles': 'profiles',
      'cockpit.yuanxi.macro.live.deployedAt': 'deployed at',
      'cockpit.yuanxi.macro.live.source': 'source',
      'cockpit.yuanxi.macro.live.source.manual': 'manual',
      'cockpit.yuanxi.macro.live.source.auto': 'auto',
      'cockpit.yuanxi.macro.live.stateLabel': 'Paper loop',
      'cockpit.yuanxi.macro.live.state.offline': 'not deployed',
      'cockpit.yuanxi.macro.live.state.idle': 'not running',
      'cockpit.yuanxi.macro.live.state.starting': 'starting',
      'cockpit.yuanxi.macro.live.state.warmup': 'warmup',
      'cockpit.yuanxi.macro.live.state.running': 'running',
      'cockpit.yuanxi.macro.live.state.paused': 'paused',
      'cockpit.yuanxi.macro.live.state.stopped': 'stopped',
      'cockpit.yuanxi.macro.live.state.done': 'done',
      'cockpit.yuanxi.macro.live.state.error': 'error',
      'cockpit.yuanxi.macro.live.window': 'Window',
      'cockpit.yuanxi.macro.live.remaining': 'remaining',
      'cockpit.yuanxi.macro.live.total': 'Total',
      'cockpit.yuanxi.macro.live.days': 'd',
      'cockpit.yuanxi.macro.live.hours': 'h',
      'cockpit.yuanxi.macro.live.minutes': 'm',
      'cockpit.yuanxi.macro.live.ticks': 'ticks',
      'cockpit.yuanxi.macro.live.forecasts': 'forecasts',
      'cockpit.yuanxi.macro.live.outcomes': 'outcomes',
      'cockpit.yuanxi.macro.live.trades': 'paper trades',
      'cockpit.yuanxi.macro.live.closedTrades': 'closed',
      'cockpit.yuanxi.macro.live.openPositions': 'open positions',
      'cockpit.yuanxi.macro.live.equity': 'Equity',
      'cockpit.yuanxi.macro.live.initial': 'initial',
      'cockpit.yuanxi.macro.live.return': 'Return',
      'cockpit.yuanxi.macro.live.accuracy': 'Overall accuracy',
      'cockpit.yuanxi.macro.live.highConf': 'High-confidence acc',
      'cockpit.yuanxi.macro.live.experience': 'Experience samples',
      'cockpit.yuanxi.macro.live.evolution': 'Self-evolution',
      'cockpit.yuanxi.macro.live.lastFineTune': 'Last fine-tune',
      'cockpit.yuanxi.macro.live.lastAccepted': 'Last promotion',
      'cockpit.yuanxi.macro.live.lastError': 'Last error',
      'cockpit.yuanxi.macro.live.warmup': 'Warmup (historical replay, not live)',
      'cockpit.yuanxi.macro.live.warmupDone': 'done',
      'cockpit.yuanxi.macro.live.disclaimer': 'The YUANSHI macro paper loop is a separate research account (its own ledger accumulates experience / gated fine-tunes); when engine=macro, main D-01 uses the same deployed model for its main paper/live account (paper mode means paper; only live with keys enabled is live trading). Warmup is historical replay; the high-confidence threshold comes from the val 20% tier; periodic fine-tunes are promoted only when they beat the current model on an independent holdout; no profit is guaranteed.',
      'cockpit.yuanxi.macro.evo.title': 'Self-evolution rounds (experience replay + independent holdout gate)',
      'cockpit.yuanxi.macro.evo.none': 'No fine-tune records yet; once the paper loop reaches min-experience it runs in the background / can be triggered manually',
      'cockpit.yuanxi.macro.evo.accepted': 'accepted',
      'cockpit.yuanxi.macro.evo.rejected': 'rejected',
      'cockpit.yuanxi.macro.evo.holdout': 'holdout',
      'cockpit.yuanxi.macro.evo.reason': 'reason',
      'cockpit.yuanxi.macro.live.ftReason': 'reason',
      'cockpit.yuanxi.macro.notice.deployed': 'Deployed and started the 7-day paper loop (the main engine engine=macro paper/live account also uses this deployed model; no profit guaranteed)',
      'cockpit.yuanxi.macro.notice.offline': 'Undeployed and stopped the paper loop (engine=macro will have no macro signal)',
      'cockpit.yuanxi.macro.notice.rolledTo': 'Deployed / rolled back to {version}: the main engine uses it from the next tick; the 7-day loop uses the new version at the next live boundary (a running loop is not restarted)',
      'cockpit.yuanxi.macro.notice.liveStarted': '7-day paper loop started',
      'cockpit.yuanxi.macro.notice.liveStopped': 'Paper loop stopped (model stays deployed)',
      'cockpit.yuanxi.macro.notice.ftAccepted': 'Fine-tune accepted; the new version was promoted by the gate',
      'cockpit.yuanxi.macro.notice.ftRejected': 'Fine-tune rejected; the current version is kept',
      'cockpit.yuanxi.macro.notice.ftDone': 'Fine-tune finished',
      'cockpit.yuanxi.macro.error.deploy': 'Deploy failed',
      'cockpit.yuanxi.macro.error.offline': 'Undeploy failed',
      'cockpit.yuanxi.macro.error.liveStart': 'Failed to start the paper loop',
      'cockpit.yuanxi.macro.error.liveStop': 'Failed to stop the paper loop',
      'cockpit.yuanxi.macro.error.finetune': 'Fine-tune failed',
      'cockpit.yuanxi.macro.models.title': 'Macro research models · current main-engine deployment',
      'cockpit.yuanxi.macro.models.kind': 'Macro research model',
      'cockpit.yuanxi.macro.models.active': 'active · deployed',
      'cockpit.yuanxi.macro.models.archived': 'archived · archived',
      'cockpit.yuanxi.macro.models.empty': 'No macro models yet (train / deploy in the YUANSHI training room first)',
      'cockpit.yuanxi.macro.models.managed': 'Macro versions can be manually deployed / rolled back here; the training room (deploy / fine-tune) and the independent holdout gate also manage the current deployment; unified promote / rollback / reject buttons do not apply to macro models.',
      'cockpit.yuanxi.macro.models.usage': 'When engine=macro, main D-01 uses the currently deployed version for the main paper / live account; the independent YUANSHI macro paper loop uses the same deployed model. Trading mode paper means paper; only live with keys enabled is live trading. After switching versions, live predictions from the old version in this slot are ignored; the new version takes effect at the next live boundary (a running loop is not restarted).',
      'cockpit.yuanxi.macro.models.deployBtn': 'Deploy / roll back to this version',
      'cockpit.yuanxi.macro.models.feature.full': 'Full · incl. Chinese almanac',
      'cockpit.yuanxi.macro.models.feature.base': 'Base features',
      'cockpit.yuanxi.macro.models.feature.fullNoCn': 'Full · no Chinese almanac',
      'cockpit.yuanxi.macro.models.dim': 'dim',
      'cockpit.yuanxi.macro.models.params': 'params',
      'cockpit.yuanxi.macro.models.threshold': 'threshold |p−0.5| ≥ {value}',
      'cockpit.yuanxi.macro.models.noticeThresholdSuffix': ' (threshold {value})',
      'cockpit.yuanxi.macro.models.gate': 'gate',
      'cockpit.yuanxi.trace.title': 'Model decision chain · live thought chain',
      'cockpit.yuanxi.trace.subtitle': 'Auditable input/output/attribution chain — not an LLM inner monologue',
      'cockpit.yuanxi.trace.noAttention': 'No attention weights: the model only outputs probabilities / direction / net prediction. This panel shows real input summaries + outputs + arbitration / risk / execution results; nothing is invented as an inner monologue.',
      'cockpit.yuanxi.trace.plain.techShow': 'Show technical details (5-stage chain / raw JSON)',
      'cockpit.yuanxi.trace.plain.techHide': 'Hide technical details',
      'cockpit.yuanxi.trace.plain.verdict': 'Verdict',
      'cockpit.yuanxi.trace.plain.warnings': 'Watch out',
      'cockpit.yuanxi.trace.plain.whyNot': 'Why not another action',
      'cockpit.yuanxi.trace.plain.evidenceNote': 'Evidence & attribution limits',
      'cockpit.yuanxi.trace.plain.glossary': 'Glossary (hover / tap for plain meaning)',
      'cockpit.yuanxi.trace.plain.sourceBackend': 'Plain explanation comes from the backend explain (trace-language.v1)',
      'cockpit.yuanxi.trace.plain.sourceFallback': 'Backend explain is not ready yet: plain language is generated locally from trace fields by rules — auditable, not an LLM inner monologue.',
      'cockpit.yuanxi.trace.plain.whatHappened': 'What just happened',
      'cockpit.yuanxi.trace.plain.steps': 'Step by step',
      'cockpit.yuanxi.trace.plain.attentionNote': 'The model only outputs probability / direction / net forecast; there are no attention weights to show. This is not an LLM inner monologue.',
      'cockpit.yuanxi.trace.plain.dataIssue': 'Data problem ≠ bearish model view',
      'cockpit.yuanxi.trace.plain.dataIssueBody': 'When market data is degraded, risk pauses new entries; this does not mean the model is bearish. Check whether data recovers first.',
      'cockpit.yuanxi.trace.refresh': 'Refresh chain',
      'cockpit.yuanxi.trace.symbol': 'Symbol',
      'cockpit.yuanxi.trace.updated': 'Updated',
      'cockpit.yuanxi.trace.loading': 'Loading decision chain…',
      'cockpit.yuanxi.trace.empty': 'No decisions recorded yet; waiting for the next tick / model decision to be written to the recent ring.',
      'cockpit.yuanxi.trace.unavailable': 'Decision chain unavailable',
      'cockpit.yuanxi.trace.retry': 'Keeping the last result; retrying every 5s.',
      'cockpit.yuanxi.trace.current': 'Current decision',
      'cockpit.yuanxi.trace.recent': 'Recent decisions',
      'cockpit.yuanxi.trace.pickHint': 'Click a recent decision to inspect its chain; only recent key steps are kept, not full history.',
      'cockpit.yuanxi.trace.ringNote': 'Showing {shown} / {total} (ring max {max}); newest {limit} kept.',
      'cockpit.yuanxi.trace.showAll': 'Show all {n}',
      'cockpit.yuanxi.trace.showLess': 'Show latest 20 only',
      'cockpit.yuanxi.trace.noRecent': 'No ring entries for this symbol yet (showing current only).',
      'cockpit.yuanxi.trace.expandJson': 'Expand read-only JSON',
      'cockpit.yuanxi.trace.collapseJson': 'Collapse read-only JSON',
      'cockpit.yuanxi.trace.jsonNote': 'read-only · long values truncated · secret-like fields redacted',
      'cockpit.yuanxi.trace.stage.inputs': 'Inputs',
      'cockpit.yuanxi.trace.stage.model': 'Model',
      'cockpit.yuanxi.trace.stage.arbitration': 'Arbitration',
      'cockpit.yuanxi.trace.stage.risk': 'Risk / plan',
      'cockpit.yuanxi.trace.stage.execution': 'Execution / output',
      'cockpit.yuanxi.trace.action.open': 'Open',
      'cockpit.yuanxi.trace.action.hold': 'Hold',
      'cockpit.yuanxi.trace.action.watch': 'Watch',
      'cockpit.yuanxi.trace.action.skip': 'Skip',
      'cockpit.yuanxi.trace.action.blocked': 'Blocked',
      'cockpit.yuanxi.trace.action.close': 'Close',
      'cockpit.yuanxi.trace.action.rejected': 'Rejected',
      'cockpit.yuanxi.trace.action.cooldown': 'Cooldown',
      'cockpit.yuanxi.trace.action.waiting': 'Waiting',
      'cockpit.yuanxi.trace.action.other': 'Other',
      'cockpit.yuanxi.trace.reasonCode.low_confidence': 'Low confidence · no trade',
      'cockpit.yuanxi.trace.reasonCode.awaiting_live': 'Waiting for live forecast',
      'cockpit.yuanxi.trace.reasonCode.version_mismatch': 'Switching version · waiting for next live boundary',
      'cockpit.yuanxi.trace.reasonCode.deploy_inactive': 'Not deployed / deploy inactive',
      'cockpit.yuanxi.trace.reasonCode.no_forecast': 'No forecast',
      'cockpit.yuanxi.trace.reasonCode.no_live_forecast': 'No live forecast',
      'cockpit.yuanxi.trace.reasonCode.cooldown': 'Reject cooldown',
      'cockpit.yuanxi.trace.reasonCode.order_pending': 'Order pending',
      'cockpit.yuanxi.trace.reasonCode.order_rejected': 'Order rejected',
      'cockpit.yuanxi.trace.reasonCode.risk_frozen': 'Risk frozen',
      'cockpit.yuanxi.trace.reasonCode.world_block': 'World-model block',
      'cockpit.yuanxi.trace.reasonCode.portfolio_block': 'Portfolio risk block',
      'cockpit.yuanxi.trace.reasonCode.data_degraded': 'Data degraded',
      'cockpit.yuanxi.trace.reasonCode.below_threshold': 'Below threshold',
      'cockpit.yuanxi.trace.reasonCode.not_executed': 'Qualified but not executed',
      'cockpit.yuanxi.trace.reasonCode.model_flat': 'Model direction flat',
      'cockpit.yuanxi.trace.reasonCode.conflict_flat': 'Arbitration conflict → flat',
      'cockpit.yuanxi.trace.reasonCode.entry': 'Entry signal',
      'cockpit.yuanxi.trace.reasonCode.position_open': 'Position open',
      'cockpit.yuanxi.trace.reasonCode.manual_close': 'Manual close',
      'cockpit.yuanxi.trace.reasonCode.closed_stop_loss': 'Stop-loss close',
      'cockpit.yuanxi.trace.reasonCode.closed_take_profit': 'Take-profit close',
      'cockpit.yuanxi.trace.reasonCode.session_not_running': 'Session not running',
      'cockpit.yuanxi.trace.reasonCode.model_unavailable': 'Model unavailable',
      'cockpit.yuanxi.lifecycle.title': 'Model retraining · auto gate',
      'cockpit.yuanxi.lifecycle.hint': 'Pick a loaded model as the base to continue training; the base is never overwritten and the new version enters the model list; results still need the gate / human confirmation and never silently switch live.',
      'cockpit.yuanxi.lifecycle.base': 'Base model',
      'cockpit.yuanxi.lifecycle.baseHint': 'Only loaded, trainable models are listed (macro / fullmarket v2/v3 / external); defaults to the current active model.',
      'cockpit.yuanxi.lifecycle.baseEmpty': 'No trainable base yet (load a model first via Load model or the model list)',
      'cockpit.yuanxi.lifecycle.epochs': 'epochs',
      'cockpit.yuanxi.lifecycle.seeds': 'seeds',
      'cockpit.yuanxi.lifecycle.dataDays': 'Data window (days)',
      'cockpit.yuanxi.lifecycle.notes': 'Notes / data & weights context',
      'cockpit.yuanxi.lifecycle.notesPlaceholder': 'e.g. include last 7 days of trades & notes; manual weight / control changes…',
      'cockpit.yuanxi.lifecycle.baseTip': 'Continue/fine-tune initialises from the base; accumulated data (trades/notes/experience/evidence) and manual weight/control context are recorded for training or evaluation (v3 weights are not hand-editable in the UI); the base is not overwritten and lineage records parent.',
      'cockpit.yuanxi.lifecycle.retrainBtn': 'Continue training from this base',
      'cockpit.yuanxi.lifecycle.retrainBusy': 'Submitting retrain…',
      'cockpit.yuanxi.lifecycle.retrainConfirmTitle': 'Confirm continue training from this base',
      'cockpit.yuanxi.lifecycle.retrainConfirmBody': 'A new version will be created from {version} (base not overwritten, lineage kept); results need the gate and never auto-switch live; no improvement is guaranteed.',
      'cockpit.yuanxi.lifecycle.retrainConfirmBtn': 'Confirm retrain',
      'cockpit.yuanxi.lifecycle.cancel': 'Cancel',
      'cockpit.yuanxi.lifecycle.retrainNotice': 'Retrain submitted: {job} (base {base}); the new version enters the model list when ready and needs gate / human confirmation.',
      'cockpit.yuanxi.lifecycle.retrainFailed': 'Retrain submission failed',
      'cockpit.yuanxi.lifecycle.retrainNotReady': 'If the retrain API is not ready or fails, no job is created; the real state stays on the current model and nothing pretends to be training.',
      'cockpit.yuanxi.lifecycle.retrainResultTitle': 'Recent retrain / gate',
      'cockpit.yuanxi.lifecycle.retrainEmpty': 'No retrain jobs yet. With auto-retrain enabled, accumulated data/trades/notes/experience can create isolated base-derived versions.',
      'cockpit.yuanxi.lifecycle.autoTitle': 'Auto-retrain & gated promotion',
      'cockpit.yuanxi.lifecycle.autoEnabled': 'Enable auto-retrain (recommended: paper gate)',
      'cockpit.yuanxi.lifecycle.autoHint': 'Off by default; when enabled, triggers create an isolated new version from the current base, which may be promoted only after the gate; no improvement is guaranteed.',
      'cockpit.yuanxi.lifecycle.autoTriggers': 'Triggers',
      'cockpit.yuanxi.lifecycle.trig.newData': 'New data',
      'cockpit.yuanxi.lifecycle.trig.newTrades': 'New trades',
      'cockpit.yuanxi.lifecycle.trig.newNotes': 'New notes',
      'cockpit.yuanxi.lifecycle.trig.newExperience': 'New experience',
      'cockpit.yuanxi.lifecycle.trig.manualWeights': 'Manual weight changes',
      'cockpit.yuanxi.lifecycle.trig.interval': 'On interval',
      'cockpit.yuanxi.lifecycle.autoInterval': 'Minimum interval (hours)',
      'cockpit.yuanxi.lifecycle.autoPromote': 'Auto-promote',
      'cockpit.yuanxi.lifecycle.promote.off': 'Off (train only, no auto switch)',
      'cockpit.yuanxi.lifecycle.promote.paper': 'Paper only (auto-switch paper after the gate)',
      'cockpit.yuanxi.lifecycle.promote.prompt': 'Prompt for manual confirmation only',
      'cockpit.yuanxi.lifecycle.autoLiveNote': 'Live is never auto-promoted: switching live always requires explicit manual confirmation in Model & access (liveEnabled / keys / positions checks are never bypassed).',
      'cockpit.yuanxi.lifecycle.autoSafety': 'No improvement guaranteed; never silently switches live; rollback via lineage/previous; failures do not affect the current model/loop.',
      'cockpit.yuanxi.lifecycle.autoSave': 'Save auto settings',
      'cockpit.yuanxi.lifecycle.autoSaving': 'Saving…',
      'cockpit.yuanxi.lifecycle.autoSaved': 'Auto-retrain settings saved',
      'cockpit.yuanxi.lifecycle.autoSaveFailed': 'Failed to save auto settings',
      'cockpit.yuanxi.lifecycle.autoNotReady': 'The autoTrain API is not ready (or saving failed): this is only a local draft and will not actually train/promote anything (we do not pretend it is enabled).',
      'cockpit.yuanxi.lifecycle.autoDraftOnly': 'local draft only (not active)',
      'cockpit.yuanxi.lifecycle.autoBackend': 'saved on backend',
      'cockpit.yuanxi.lifecycle.autoRecent': 'Recent auto-retrain / gate results',
      'cockpit.yuanxi.lifecycle.autoRecentEmpty': 'No auto-retrain / gate records yet.',
      'cockpit.yuanxi.lifecycle.autoAccepted': 'accepted',
      'cockpit.yuanxi.lifecycle.autoRejected': 'rejected',
      'cockpit.yuanxi.lifecycle.autoGateNote': 'The gate uses independent holdout / metrics and safety floors; only accepted versions are promoted; results and lineage live in evolution / the model catalog.',
      'cockpit.yuanxi.access.hide': 'Hide',
      'cockpit.yuanxi.access.hideTitle': 'Remove from the list (hide only; files/lineage kept; active/in-use ones are rejected by the backend)',
      'cockpit.yuanxi.access.hideConfirmTitle': 'Remove {version} from the list?',
      'cockpit.yuanxi.access.hideConfirmBody': 'Hidden from the model list only — ckpt/report/lineage are not deleted; restore anytime via Load model. Active/in-use models are rejected by the backend.',
      'cockpit.yuanxi.access.hideConfirmBtn': 'Confirm hide',
      'cockpit.yuanxi.access.hideBusy': 'Hiding…',
      'cockpit.yuanxi.access.hideNotice': 'Hidden {version} from the list (files and lineage kept; restore via Load model)',
      'cockpit.yuanxi.access.hideFailed': 'Failed to hide',
      'cockpit.yuanxi.access.loadPanelBtn': 'Load model',
      'cockpit.yuanxi.access.loadPanelTitle': 'Load model / search hidden & external models',
      'cockpit.yuanxi.access.loadPanelHint': 'Load/restore from the model catalog only; no files are deleted. Loaded models appear in the list and can be used as a training base.',
      'cockpit.yuanxi.access.loadSearchPlaceholder': 'Search version / name / family / source…',
      'cockpit.yuanxi.access.loadFilter.all': 'All',
      'cockpit.yuanxi.access.loadFilter.loaded': 'Loaded',
      'cockpit.yuanxi.access.loadFilter.hidden': 'Hidden',
      'cockpit.yuanxi.access.loadFilter.external': 'External / standalone',
      'cockpit.yuanxi.access.loadPanelEmpty': 'No matching models (or the backend does not return hidden/external catalog yet).',
      'cockpit.yuanxi.access.loadPanelLoading': 'Reading model catalog…',
      'cockpit.yuanxi.access.loadPanelError': 'Failed to read the load catalog',
      'cockpit.yuanxi.access.loadBtn': 'Load',
      'cockpit.yuanxi.access.loadBusy': 'Loading…',
      'cockpit.yuanxi.access.loadedChip': 'loaded',
      'cockpit.yuanxi.access.loadNotice': 'Loaded {version}; it is now available in the model list / training base selector.',
      'cockpit.yuanxi.access.loadFailed': 'Load failed',
      'cockpit.yuanxi.access.hiddenChip': 'hidden',
      'cockpit.yuanxi.access.externalChip': 'external / standalone',
      'cockpit.yuanxi.access.unavailable': 'unavailable',
      'cockpit.yuanxi.access.externalPathPlaceholder': 'External model path (ckpt / report / dir)',
      'cockpit.yuanxi.access.externalVersionPlaceholder': 'Version name (optional)',
      'cockpit.yuanxi.access.loadExternalBtn': 'Load external model',
      'cockpit.yuanxi.access.about': 'About',
      'cockpit.yuanxi.access.aboutTitle': 'About this model',
      'cockpit.yuanxi.access.aboutClose': 'Collapse about',
      'cockpit.yuanxi.access.aboutSummary': 'Summary',
      'cockpit.yuanxi.access.aboutSupports': 'Supports',
      'cockpit.yuanxi.access.aboutAvailability': 'Availability',
      'cockpit.yuanxi.access.aboutHowTo': 'How to use',
      'cockpit.yuanxi.access.aboutLimits': 'Limitations / risks',
      'cockpit.yuanxi.access.aboutRecommended': 'Recommendation',
      'cockpit.yuanxi.access.aboutFallback': 'Backend description is not ready: the following is generated honestly from local catalog fields / reports, without marketing copy.',
      'cockpit.yuanxi.access.aboutFromCatalog': 'Description comes from the model catalog description.',
      'cockpit.yuanxi.lifecycle.autoTickBtn': 'Check / run once now',
      'cockpit.yuanxi.lifecycle.autoTickDone': 'Auto-retrain check finished',
      'cockpit.yuanxi.lifecycle.autoTickFailed': 'Auto-retrain check failed',
      'cockpit.yuanxi.access.externalPathRequired': 'External model path is required',
      'cockpit.yuanxi.lifecycle.autoBase': 'Auto-retrain base: current active (follows switches)',
      'cockpit.yuanxi.lifecycle.retrainJob': 'Retrain job',
      'cockpit.yuanxi.lifecycle.jobState': 'state',
      'cockpit.yuanxi.lifecycle.gateResult': 'Gate',
      'cockpit.yuanxi.lifecycle.promotion': 'Promotion',
      'cockpit.yuanxi.lifecycle.gatePassed': 'passed',
      'cockpit.yuanxi.lifecycle.gateFailed': 'failed',
      'cockpit.yuanxi.lifecycle.gatePending': 'pending',
      'about.title': 'D-01 Cockpit',
      'about.tagline': 'One install: read the tape, trade the plan, let an AI take over.',
      'about.version': 'Version',
      'about.star': 'Star on GitHub',
      'about.community': 'Join the group',
      'about.sponsor': 'Sponsor',
      'about.download': 'Download',
      'about.docs': 'Docs',
      'about.repo': 'GitHub',
      'about.sponsorTitle': 'Sponsor (USDT on-chain)',
      'about.sponsorChain': 'Network',
      'about.sponsorAddress': 'Address',
      'about.sponsorMin': 'Min',
      'about.copy': 'Copy',
      'about.copied': 'Copied',
      'about.communityTitle': 'Feishu group',
      'about.communityHint': 'Scan with Feishu to join — questions, feedback and strategy talk.',
      'about.updateTitle': 'Update',
      'about.updateHint': 'Use the plugin page’s update action or reinstall the latest build. Data, notes and strategies stay local.',
      'about.recheck': 'Check again',
      'about.checking': 'Checking…',
      'about.latest': 'Up to date',
      'about.outdated': 'Update available',
      'about.checkFailed': 'Check failed, try later',
      'about.settings': 'Settings',
      'about.settingsHint': 'These only affect your own UI — flip them back any time.',
      'about.yuanxiTitle': 'YuanShi model / training room',
      'about.yuanxiHint': 'Model versions, manual deploy / rollback, the 7-day macro paper loop and self-evolution; the main engine engine=macro main paper/live account. The YuanShi tab is already in the top navigation; this is a shortcut from settings into model versions / the training room (it does not change the engine in quant settings).',
      'about.openYuanxi': 'Open YuanShi',
      'about.expand': 'Expand',
      'about.collapse': 'Collapse',
      'about.update': 'Check update',
      'about.updating': 'Updating…',
      'about.updated': 'Updated — reload the page',
      'about.money': '¥/$ shortcut in the panel corner',
      'about.sidebar': 'D-01 entry in the sidebar',
      'about.sidebarHint': 'When off, only the ¥/$ chip gets you in',
      'about.moneyHint': 'Press it before you press buy',
      'about.on': 'Shown',
      'about.off': 'Hidden',
      'about.eggKicker': 'Three lines, then decide',
      'about.eggTitle': 'You watched the tape. That is enough.',
      'about.eggBody': 'Nothing in the market changed when you pressed this. What changes is whether you closed the day properly.',
      'about.eggOne': 'First: walk today’s orders. One line of why per trade — wins, losses, holds. No conclusions yet.',
      'about.eggTwo': 'Second: do not size up to win it back. The itch is emotion, not an edge.',
      'about.eggThree': 'Third: write tomorrow’s boundaries. Take profit, stop, max trades. Written down is not broken.',
      'about.eggRisk': 'No calls, no promised returns. Any trade can lose everything: no borrowed money, no all-in, no betting your life on it.',
      'about.eggEnter': 'Open cockpit',
      'about.eggView.market': 'Market only',
      'about.eggView.quant': 'Quant only',
      'about.eggView.research': 'Research',
      'about.eggClose': 'Close',
      'about.eggMarket': 'Browse the market',
    }

    function PanelIcon({ size = 18, active }) {
      const color = active ? BRAND : MUTED
      return h('svg', {
        width: size, height: size, viewBox: '0 0 18 18', fill: 'none',
        style: { display: 'block' },
      },
        h('rect', { x: 1.5, y: 2, width: 14.5, height: 14, rx: 2, stroke: color, strokeWidth: 1.4 }),
        h('line', { x1: 9.2, y1: 2.5, x2: 9.2, y2: 15.5, stroke: color, strokeWidth: 1.2 }),
        h('line', { x1: 2.5, y1: 11.5, x2: 8.2, y2: 11.5, stroke: color, strokeWidth: 1.2, opacity: 0.6 }),
        h('circle', { cx: 5.3, cy: 6.5, r: 1.1, fill: color, opacity: 0.7 }),
        h('path', { d: 'M11 7l1.6 1.8L11 10.6', stroke: color, strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        // Profit badge: a small green coin with a ¥ mark so the entry reads as
        // "this is where the money is made" without adding another nav row.
        h('circle', { cx: 14.4, cy: 14.3, r: 3.5, fill: '#30a46c', stroke: '#ffffff', strokeWidth: 1 }),
        h('text', {
          x: 14.4, y: 16.15, textAnchor: 'middle', fontSize: 4.6,
          fontWeight: 700, fill: '#ffffff', fontFamily: 'system-ui, sans-serif',
        }, '¥'),
      )
    }

    // Links row shown at the top of the cockpit panel, left aligned: Star /
    // community / sponsor / download. Sponsor and community reveal their details
    // in a floating box, so the resting bar stays one compact line and never
    // pushes the trading content around. Version + update are deliberately NOT
    // here — they belong to the plugin card (AboutCard) where the build lives.
    function AboutLinks({ t }) {
      const [links, setLinks] = useState(null)
      const [panel, setPanel] = useState(null)
      const [copied, setCopied] = useState('')
      useEffect(() => {
        void readJson(`${QUANT_API}/about`).then((data) => setLinks(data?.links ?? null)).catch(() => setLinks(null))
      }, [])
      const copy = async (address) => {
        try { await navigator.clipboard.writeText(address) } catch { /* clipboard denied */ }
        setCopied(address)
        setTimeout(() => setCopied(''), 1500)
      }
      const item = (key, label, onClick, href) => h(href ? 'a' : 'button', {
        type: href ? undefined : 'button',
        href,
        target: href ? '_blank' : undefined,
        rel: href ? 'noreferrer' : undefined,
        onClick: onClick ?? undefined,
        style: {
          appearance: 'none', background: 'transparent', border: 0, padding: 0,
          fontSize: 11.5, cursor: 'pointer', textDecoration: 'none', whiteSpace: 'nowrap',
          color: panel === key ? INK : MUTED, fontWeight: panel === key ? 600 : 400,
        },
      }, label)
      const panelBox = {
        position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 30,
        border: `1px solid ${LINE}`, borderRadius: 10, padding: '12px 14px',
        background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
        boxShadow: '0 10px 26px rgba(0,0,0,.14)', width: 300,
      }
      const kv = (label, value, mono) => h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 11.5, padding: '2px 0' } },
        h('span', { style: { color: MUTED, flexShrink: 0 } }, label),
        h('span', { style: { color: INK, textAlign: 'right', wordBreak: 'break-all', fontFamily: mono ? 'var(--dsw-alias-font-mono, monospace)' : undefined } }, value))
      const sponsor = links?.sponsor
      const assets = links?.assets
      return h('div', { style: { position: 'relative', display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', minHeight: 20 } },
        links?.star ? item('star', `★ ${t('about.star')}`, null, links.star) : null,
        item('community', `☞ ${t('about.community')}`, () => setPanel(panel === 'community' ? null : 'community')),
        item('sponsor', `♥ ${t('about.sponsor')}`, () => setPanel(panel === 'sponsor' ? null : 'sponsor')),
        panel === 'community'
          ? h('div', { style: panelBox },
            h('div', { style: { fontSize: 12, fontWeight: 650, color: INK, marginBottom: 2 } }, t('about.communityTitle')),
            h('div', { style: { fontSize: 11.5, color: MUTED, marginBottom: 8 } }, t('about.communityHint')),
            assets?.feishu ? h('img', {
              src: assets.feishu, alt: 'community QR', width: 150, height: 150,
              style: { borderRadius: 8, border: `1px solid ${LINE}`, objectFit: 'contain', background: '#fff' },
            }) : null)
          : null,
        panel === 'sponsor' && sponsor
          ? h('div', { style: panelBox },
            h('div', { style: { fontSize: 12, fontWeight: 650, color: INK, marginBottom: 4 } }, t('about.sponsorTitle')),
            kv(t('about.sponsorChain'), `${sponsor.asset} · ${sponsor.chain}`),
            kv(t('about.sponsorAddress'), sponsor.address, true),
            kv(t('about.sponsorMin'), `${sponsor.minUsdt} USDT`),
            h('button', {
              type: 'button', onClick: () => void copy(sponsor.address),
              style: { marginTop: 8, appearance: 'none', border: `1px solid ${LINE}`, background: 'transparent', color: INK, borderRadius: 7, padding: '4px 10px', fontSize: 11.5, cursor: 'pointer' },
            }, copied === sponsor.address ? t('about.copied') : t('about.copy')),
            assets?.sponsor ? h('img', {
              src: assets.sponsor, alt: 'sponsor QR', width: 150, height: 150,
              style: { marginTop: 10, borderRadius: 8, border: `1px solid ${LINE}`, objectFit: 'contain', background: '#fff' },
            }) : null)
          : null)
    }

    // Plugin card for the plugins tab / plugin detail page: the build you are
    // running, its update state and the re-check action. Star / community /
    // sponsor / download live inside the cockpit panel (AboutLinks) so they are
    // one click away while trading; this card stays about the version.
    // Which plugin page are we on? The host does not hand the subject down to
    // every detail section, so read the page itself: the detail title sits in
    // the content column, while the sidebar row lives left of it.
    function looksLikeOurPage() {
      try {
        const href = typeof location !== 'undefined'
          ? `${location.hash}${location.pathname}${location.search}` : ''
        if (/d01/i.test(href)) return true
        const nodes = Array.from(document.querySelectorAll('h1, h2, h3, [class*="title" i], [class*="name" i]'))
        return nodes.some((n) => {
          const text = (n.textContent || '').trim()
          if (!text || text.length > 80) return false
          if (!/D-01|d01-suite|行情与量化/.test(text)) return false
          const rect = n.getBoundingClientRect()
          return rect.width > 0 && rect.left > 150
        })
      } catch { return false }
    }

    function AboutCard({ t, subject, strict }) {
      // The detail section renders for every plugin in the host, so when it is
      // drawn from there we require positive proof that this is D-01. The
      // settings card is already scoped to our plugin, so it passes strict=false.
      // The host keeps one instance of this section alive while you walk
      // between plugin pages, so the page check cannot run once at mount: it is
      // evaluated on every render, and while we are on somebody else's page a
      // small timer keeps re-rendering until the D-01 page shows up.
      const [, setTick] = useState(0)
      const english = typeof navigator !== 'undefined' && navigator.language?.startsWith('en')
      // Translator keys can lag one host build behind; fall back to plain text
      // instead of leaking raw keys like "about.recheck" into the page.
      const say = (key, zh, en) => {
        const value = t(key)
        return value === key ? (english ? en : zh) : value
      }
      const [about, setAbout] = useState(null)
      const [money, setMoney] = useState(() => { try { return readPref().money !== false } catch { return true } })
      const [side, setSide] = useState(() => { try { return readPref().sidebar !== false } catch { return true } })
      const toggleSide = () => {
        const next = !side
        setSide(next)
        writePref({ sidebar: next })
        try { window.dispatchEvent(new CustomEvent('d01:prefs')) } catch { /* 事件不可用也不影响持久化 */ }
      }
      const toggleMoney = () => {
        const next = !money
        setMoney(next)
        writePref({ money: next })
        try { window.dispatchEvent(new CustomEvent('d01:prefs')) } catch { /* 事件不可用也不影响持久化 */ }
      }
      const [check, setCheck] = useState({ state: 'checking', latest: null })
      const runCheck = () => {
        setCheck({ state: 'checking', latest: null })
        void readJson(`${QUANT_API}/update/check`)
          .then((r) => setCheck({
            state: r?.upToDate === false ? 'outdated' : (r?.upToDate === true ? 'latest' : 'unknown'),
            latest: r?.latest ?? null,
          }))
          .catch(() => setCheck({ state: 'error', latest: null }))
      }
      useEffect(() => {
        void readJson(`${QUANT_API}/about`).then((data) => setAbout(data)).catch(() => setAbout(null))
        runCheck()
      }, [])
      const mine = !strict || looksLikeOurPage()
      useEffect(() => {
        if (!strict || mine) return undefined
        const id = setInterval(() => setTick((n) => n + 1), 400)
        return () => clearInterval(id)
      }, [strict, mine])
      if (!mine) return null

      const version = about?.version ?? '—'
      const status = check.state === 'checking' ? say('about.checking', '检查中…', 'Checking…')
        : check.state === 'latest' ? say('about.latest', '已是最新版本', 'Up to date')
          : check.state === 'outdated' ? `${say('about.outdated', '有新版本', 'Update available')} v${check.latest ?? '?'}`
            : say('about.checkFailed', '检查失败，稍后再试', 'Check failed, try later')
      const statusColor = check.state === 'outdated' ? '#d97706' : (check.state === 'error' ? '#d93f3f' : MUTED)
      return h('div', { style: { padding: '4px 0' } },
        h('div', { style: { fontSize: 12, color: MUTED } }, t('about.tagline')),
        h('div', { style: { marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: MUTED, flexWrap: 'wrap' } },
          h('span', {}, say('about.money', '面板左下角的 ¥/$ 快捷按钮', '¥/$ shortcut in the panel corner')),
          h('button', {
            type: 'button', onClick: toggleMoney, title: say('about.moneyHint', '点一下进入量化视图', 'Jump straight to the quant view'),
            style: {
              appearance: 'none', border: `1px solid ${money ? BRAND : LINE}`, borderRadius: 999,
              background: money ? BRAND : 'transparent', color: money ? '#fff' : MUTED,
              padding: '1px 9px', fontSize: 11, cursor: 'pointer',
            },
          }, money ? say('about.on', '显示', 'Shown') : say('about.off', '隐藏', 'Hidden'))),
        h('div', { style: { marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: MUTED, flexWrap: 'wrap' } },
          h('span', {}, say('about.sidebar', '侧边栏里的 D-01 入口', 'D-01 entry in the sidebar')),
          h('button', {
            type: 'button', onClick: toggleSide, title: say('about.sidebarHint', '关掉后只能用 ¥/$ 按钮进来', 'When off, only the ¥/$ chip gets you in'),
            style: {
              appearance: 'none', border: `1px solid ${side ? BRAND : LINE}`, borderRadius: 999,
              background: side ? BRAND : 'transparent', color: side ? '#fff' : MUTED,
              padding: '1px 9px', fontSize: 11, cursor: 'pointer',
            },
          }, side ? say('about.on', '显示', 'Shown') : say('about.off', '隐藏', 'Hidden'))),
        h('div', { style: { marginTop: 10, paddingTop: 10, borderTop: `1px solid ${LINE}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, color: MUTED } },
            h('span', { style: { color: INK, fontWeight: 650 } }, `${t('about.version')} ${version}`),
            h('span', { style: { color: statusColor } }, status)),
          h('button', {
            type: 'button', onClick: runCheck, disabled: check.state === 'checking',
            style: { appearance: 'none', border: `1px solid ${LINE}`, background: 'transparent', color: INK, borderRadius: 7, padding: '4px 10px', fontSize: 12, cursor: check.state === 'checking' ? 'default' : 'pointer', opacity: check.state === 'checking' ? 0.6 : 1 },
          }, `↻ ${say('about.recheck', '重新检查', 'Check again')}`)))
    }



    // Version line inside the settings block: the host hides its own version
    // section for a Git-installed bundle, so D-01 carries both the re-check and
    // the real update. The update endpoint starts a reinstall in the background
    // (the plugin is disposed mid-flight), so polling the check endpoint — not
    // the response — is what tells us it landed.
    function VersionRow({ t }) {
      const say = (key) => sayText(t, key)
      const [state, setState] = useState({ phase: 'idle', installed: null, latest: null, behind: false, error: null })
      const startedRef = useRef(null)
      const check = (force) => {
        void readJson(`${QUANT_API}/update/check`)
          .then((r) => setState((prev) => ({
            phase: prev.phase === 'checking' ? 'idle' : prev.phase,
            installed: r?.installed ?? prev.installed,
            latest: r?.latest ?? prev.latest,
            behind: r?.upToDate === false,
            error: r?.ok === false ? (r?.error ?? 'check failed') : null,
          })))
          .catch((error) => setState((prev) => ({ ...prev, phase: 'idle', error: String(error?.message ?? error) })))
      }
      const refresh = () => {
        setState((prev) => ({ ...prev, phase: 'checking', error: null }))
        check(true)
      }
      const apply = () => {
        setState((prev) => ({ ...prev, phase: 'updating', error: null }))
        startedRef.current = state.installed ?? null
        void postJson(`${QUANT_API}/update/apply`, {})
          .then((r) => {
            if (r?.ok === false) {
              setState((prev) => ({ ...prev, phase: 'idle', error: String(r?.error ?? 'update failed') }))
              return
            }
            if (r?.started === false) {
              setState((prev) => ({ ...prev, phase: 'idle', behind: false }))
              return
            }
            const begun = Date.now()
            const timer = setInterval(() => {
              void readJson(`${QUANT_API}/update/check`).then((c) => {
                const moved = c?.installed && startedRef.current && c.installed !== startedRef.current
                const settled = moved || Date.now() - begun > 120000
                if (!settled) return
                clearInterval(timer)
                setState({
                  phase: moved ? 'done' : 'idle',
                  installed: c?.installed ?? null,
                  latest: c?.latest ?? null,
                  behind: c?.upToDate === false,
                  error: null,
                })
              }).catch(() => clearInterval(timer))
            }, 2500)
          })
          .catch((error) => setState((prev) => ({ ...prev, phase: 'idle', error: String(error?.message ?? error) })))
      }
      useEffect(() => { check(false) }, [])
      const version = state.installed ?? '—'
      const label = state.phase === 'checking' ? say('about.checking')
        : state.phase === 'updating' ? say('about.updating')
          : state.phase === 'done' ? say('about.updated')
            : state.error ? say('about.checkFailed')
              : state.behind ? `${say('about.outdated')} v${state.latest ?? '?'}`
                : say('about.latest')
      const color = state.error ? '#d93f3f' : (state.behind ? '#d97706' : MUTED)
      const busy = state.phase === 'checking' || state.phase === 'updating'
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 } },
        h('span', { style: { color: INK, fontWeight: 650 } }, `${sayText(t, 'about.version')} ${version}`),
        h('span', { style: { color } }, label),
        h('div', { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 } },
          h('button', {
            type: 'button',
            onClick: refresh,
            disabled: busy,
            style: {
              appearance: 'none', border: `1px solid ${LINE}`, background: 'transparent', color: INK,
              borderRadius: 7, padding: '3px 10px', fontSize: 12, cursor: busy ? 'default' : 'pointer',
              opacity: busy ? 0.6 : 1,
            },
          }, `↻ ${say('about.recheck')}`),
          h('button', {
            type: 'button',
            onClick: apply,
            disabled: busy || state.behind !== true,
            title: state.behind ? '' : say('about.updateHint'),
            style: {
              appearance: 'none', border: `1px solid ${state.behind ? BRAND : LINE}`,
              background: state.behind ? BRAND : 'transparent', color: state.behind ? '#fff' : MUTED,
              borderRadius: 7, padding: '3px 10px', fontSize: 12, cursor: busy || !state.behind ? 'default' : 'pointer',
              opacity: busy ? 0.6 : 1,
            },
          }, `⬆ ${say('about.update')}`)))
    }

    // The two switches the plugin page owns. Both are local preferences, so the
    // block only ever writes to this browser and tells the panel to re-read.
    function SwitchRow({ t, label, hint, on, onToggle }) {
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, color: MUTED, flexWrap: 'wrap' } },
        h('span', { style: { color: INK } }, label),
        h('span', { style: { fontSize: 11 } }, hint ?? ''),
        h('button', {
          type: 'button',
          onClick: onToggle,
          style: {
            appearance: 'none', marginLeft: 'auto', border: `1px solid ${on ? BRAND : LINE}`, borderRadius: 999,
            background: on ? BRAND : 'transparent', color: on ? '#fff' : MUTED,
            padding: '2px 10px', fontSize: 11, cursor: 'pointer',
          },
        }, on ? sayText(t, 'about.on') : sayText(t, 'about.off')))
    }

    // Collapsible settings block. The host draws `plugins.bundle.config` right
    // above the "包含的组件" list when a registration exists for the bundle, so
    // this is the seat that keeps the switches on the plugin page instead of on
    // a shared section every plugin writes into.
    function BundleSettings({ t }) {
      const [open, setOpen] = useState(true)
      const [money, setMoney] = useState(() => { try { return readPref().money !== false } catch { return true } })
      const [side, setSide] = useState(() => { try { return readPref().sidebar !== false } catch { return true } })
      const flip = (key, value, set) => {
        set(value)
        writePref({ [key]: value })
        try { window.dispatchEvent(new CustomEvent('d01:prefs')) } catch { /* 事件不可用也不影响持久化 */ }
      }
      return h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 10, background: '#fff' } },
        h('button', {
          type: 'button',
          onClick: () => setOpen((v) => !v),
          style: {
            appearance: 'none', width: '100%', border: 'none', background: 'transparent', cursor: 'pointer',
            display: 'flex', alignItems: 'center', gap: 8, padding: '9px 12px', textAlign: 'left',
          },
        },
          h('span', { style: { fontSize: 13, fontWeight: 650, color: INK } }, sayText(t, 'about.settings')),
          h('span', { style: { marginLeft: 'auto', fontSize: 11, color: MUTED } },
            open ? sayText(t, 'about.collapse') : sayText(t, 'about.expand'))),
        open
          ? h('div', { style: { borderTop: `1px solid ${LINE}`, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 } },
            h(SwitchRow, {
              t,
              label: sayText(t, 'about.money'),
              hint: sayText(t, 'about.moneyHint'),
              on: money,
              onToggle: () => flip('money', !money, setMoney),
            }),
            h(SwitchRow, {
              t,
              label: sayText(t, 'about.sidebar'),
              hint: sayText(t, 'about.sidebarHint'),
              on: side,
              onToggle: () => flip('sidebar', !side, setSide),
            }),
            h('div', { style: { fontSize: 11, color: MUTED } }, sayText(t, 'about.settingsHint')),
            h('div', { style: { borderTop: `1px solid ${LINE}`, paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 5 } },
              h('div', { style: { fontSize: 12, fontWeight: 650, color: INK } }, sayText(t, 'about.yuanxiTitle')),
              h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, sayText(t, 'about.yuanxiHint')),
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h('button', {
                  type: 'button',
                  'data-open-yuanxi': 'true',
                  onClick: () => {
                    // 设置页可能盖在主面板之上：先写共享 pref（回到主面板时落在元始），再广播事件。
                    try { writePref({ view: 'yuanxi' }) } catch { /* storage may be off */ }
                    try { window.dispatchEvent(new CustomEvent('d01-suite:open-yuanxi', { detail: { view: 'yuanxi' } })) } catch { /* no window */ }
                    try { window.dispatchEvent(new CustomEvent('d01:view', { detail: { view: 'yuanxi' } })) } catch { /* no window */ }
                  },
                  style: {
                    appearance: 'none', cursor: 'pointer', fontSize: 11.5, fontWeight: 600,
                    padding: '5px 12px', borderRadius: 6, color: '#fff', background: BRAND, border: `1px solid ${BRAND}`,
                  },
                }, sayText(t, 'about.openYuanxi')))),
            h('div', { style: { borderTop: `1px solid ${LINE}`, paddingTop: 8 } }, h(VersionRow, { t })))
          : null)
    }

    // True only on the bundle page that carries our own package name.
    function ourBundlePage() {
      try {
        const node = document.querySelector('[data-plugin-name]')
        return Boolean(node) && (node.textContent || '').trim() === 'd01-suite'
      } catch {
        return false
      }
    }

    // The host translator only knows the host's own strings. When a key is missing
    // it returns the key itself, so fall back to our packed dictionaries.
    function sayText(t, key) {
      const value = t(key)
      if (value !== key) return value
      const dict = (typeof navigator !== 'undefined' && navigator.language?.startsWith('en')) ? EN : ZH
      return dict[key] ?? key
    }

    // Walking into a main panel: ask the layout service first, and if the host
    // refuses (panel still mounting, id not registered yet) click the very row
    // the user would have clicked. Never leave the egg closing onto a blank page.
    function enterPanel(openPanel, id, props) {
      // The injected layout proxy may only be read inside the injection scope,
      // so callers receive an already-bound opener. Fall back to the row click.
      try {
        if (typeof openPanel === 'function') openPanel(id)
      } catch (error) { console.warn('[d01] selectPanel failed', error) }
      try {
        const name = props?.label || (typeof props?.t === 'function' ? props.t('panel.name') : '')
        const nodes = Array.from(document.querySelectorAll('*'))
        const label = nodes.find((n) => n.children.length === 0 && name && (n.textContent || '').trim() === name)
        const row = label && (label.closest('button, a, [role="button"], [role="option"], [role="menuitem"], li, [tabindex]') || label)
        if (row) { row.click(); return true }
      } catch { /* no sidebar on this host */ }
      try {
        const byId = document.querySelector('[data-panel-id="' + id + '"], [data-panelid="' + id + '"]')
        if (byId) { (byId.closest('button, a, [role="button"], li') || byId).click(); return true }
      } catch { /* ignore */ }
      // The row may be hidden on purpose; ask for a short reveal and retry.
      try { window.dispatchEvent(new CustomEvent('d01:reveal')) } catch { /* no window */ }
      setTimeout(() => {
        try {
          const name = props?.label || (typeof props?.t === 'function' ? props.t('panel.name') : '')
          const label = name && Array.from(document.querySelectorAll('*'))
            .find((n) => n.children.length === 0 && (n.textContent || '').trim() === name)
          const row = label && (label.closest('button, a, [role="button"], [role="option"], li, [tabindex]') || label)
          if (row) { row.click(); return }
        } catch { /* ignore */ }
        try { if (typeof openPanel === 'function') openPanel(id) } catch { /* panel may not be registered yet */ }
      }, 180)
      return true
    }

    // The chip rests as bare glyphs; the frame only hints itself on hover, so
    // the resting state truly has no box.
    function ensureChipStyle() {
      if (typeof document === 'undefined') return
      const id = 'd01-suite-cockpit.money-chip-style'
      if (document.getElementById(id)) return
      const style = document.createElement('style')
      style.id = id
      style.textContent = '.d01-money-chip{background:transparent;border:none;box-shadow:none}'
        + '.d01-money-chip:hover{background:rgba(15,23,42,0.06)}'
        + '.d01-money-chip:active{background:rgba(15,23,42,0.12)}'
      document.head.appendChild(style)
    }

    // Shell overlay shortcut: a ¥/$ chip pinned above the sidebar foot. Overlay
    // content is passive by default, so the chip re-enables pointer events on
    // itself; one click opens the breather card, which links into the cockpit.
    function playMessagePing() {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext
        if (!Ctx) return
        const ctx = new Ctx(), now = ctx.currentTime
        for (const [at, freq] of [[0, 880], [0.12, 1174]]) {
          const osc = ctx.createOscillator(), gain = ctx.createGain()
          osc.type = 'sine'; osc.frequency.value = freq
          gain.gain.setValueAtTime(0.0001, now + at)
          gain.gain.exponentialRampToValueAtTime(0.18, now + at + 0.02)
          gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.16)
          osc.connect(gain); gain.connect(ctx.destination)
          osc.start(now + at); osc.stop(now + at + 0.18)
        }
        setTimeout(() => { try { void ctx.close() } catch { /* noop */ } }, 500)
      } catch { /* 音频未授权时静默 */ }
    }

    const MESSAGE_CATEGORIES = [
      ['all', '全部'], ['position', '平仓'], ['actor', '人物剧本'], ['policy', '政策剧本'],
      ['data', '数据审核'], ['review', '待审核'], ['system', '系统'],
    ]

    function MessageCenter({ t, onClose, openPanel }) {
      const [data, setData] = useState(null)
      const [tab, setTab] = useState('all')
      const [error, setError] = useState(null)
      const [hasMore, setHasMore] = useState(false)
      const [moreBusy, setMoreBusy] = useState(false)
      const [loading, setLoading] = useState(true)
      const [readAllBusy, setReadAllBusy] = useState(false)
      useEffect(() => {
        let live = true
        setLoading(true)
        setData(prev => prev ? { ...prev, items: [] } : prev)
        setError(null)
        const load = async () => {
          try {
            const params = new URLSearchParams({ limit: '20', offset: '0' })
            if (tab !== 'all') params.set('category', tab)
            const response = await fetch(`${QUANT_API}/messages?${params}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
            if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
            const body = await response.json()
            if (live) { setData(body); setHasMore(Boolean(body.hasMore)); setError(null) }
          } catch (err) { if (live) setError(String(err?.message ?? err)) }
          finally { if (live) setLoading(false) }
        }
        void load(); return () => { live = false }
      }, [tab])
      useEffect(() => {
        const onKey = event => { if (event.key === 'Escape') onClose() }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])
      const more = async () => {
        setMoreBusy(true)
        try {
          const params = new URLSearchParams({ limit: '20', offset: String(data?.items?.length ?? 0) })
          if (tab !== 'all') params.set('category', tab)
          const response = await fetch(`${QUANT_API}/messages?${params}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
          const body = await response.json()
          setData(prev => prev ? { ...prev, items: [...prev.items, ...(body.items ?? [])], summary: body.summary ?? prev.summary } : prev)
          setHasMore(Boolean(body.hasMore))
        } catch { /* keep current */ } finally { setMoreBusy(false) }
      }
      const read = async id => {
        const target = (data?.items ?? []).find(item => item.id === id)
        try {
          await fetch(`${QUANT_API}/messages/read`, { method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ id }), signal: AbortSignal.timeout(8000) })
        } catch { /* best effort */ }
        setData(prev => {
          if (!prev) return prev
          const items = prev.items.map(item => item.id === id ? { ...item, read: true } : item)
          const wasUnread = target && !target.read
          const byCategory = { ...(prev.summary?.byCategory ?? {}) }
          if (wasUnread && target?.category) byCategory[target.category] = Math.max(0, (byCategory[target.category] ?? 1) - 1)
          return { ...prev, items, summary: { ...prev.summary, unread: wasUnread ? Math.max(0, (prev.summary?.unread ?? 1) - 1) : prev.summary?.unread, byCategory } }
        })
      }
      const readAll = async () => {
        setReadAllBusy(true)
        try {
          await fetch(`${QUANT_API}/messages/read`, { method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({}), signal: AbortSignal.timeout(10000) })
          setData(prev => prev ? { ...prev, items: prev.items.map(item => ({ ...item, read: true })), summary: { ...prev.summary, unread: 0, byCategory: {} } } : prev)
        } catch { /* best effort */ } finally { setReadAllBusy(false) }
      }
      const act = async item => {
        await read(item.id)
        try { await fetch(`${QUANT_API}/messages/archive`, { method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ id: item.id }), signal: AbortSignal.timeout(8000) }) } catch { /* 归档失败不阻断跳转 */ }
        setData(prev => prev ? { ...prev, items: prev.items.filter(entry => entry.id !== item.id), summary: { ...prev.summary, total: Math.max(0, (prev.summary?.total ?? 1) - 1) } } : prev)
        onClose()
        try { openPanel?.(PANEL_ID) } catch { /* layout may be unavailable */ }
        const view = item.action?.view || (item.category === 'position' ? 'desk' : 'world')
        const focus = item.category === 'data' ? 'inbox' : item.category === 'actor' || item.category === 'policy' || item.category === 'review' ? 'drafts' : null
        for (const delay of [300, 900, 1600]) {
          setTimeout(() => {
            window.dispatchEvent(new CustomEvent('d01:view', { detail: { view } }))
            if (focus) setTimeout(() => window.dispatchEvent(new CustomEvent('d01:focus', { detail: { focus } })), 300)
          }, delay)
        }
      }
      const items = (data?.items ?? []).filter(item => tab === 'all' || item.category === tab)
      const latest = (data?.items ?? []).find(item => item.category === 'position')
      const summary = data?.summary ?? { unread: 0, byCategory: {} }
      const cards = items.map(item => h('div', {
        key: item.id,
        onClick: () => { void read(item.id) },
        style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '8px 10px', background: item.read ? 'transparent' : 'var(--dsw-alias-bg-layer-2)', cursor: 'pointer' },
      },
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'baseline' } },
          h('span', { style: { width: 6, height: 6, borderRadius: 3, background: item.read ? LINE : BRAND, flex: '0 0 auto' } }),
          h('span', { style: { fontSize: 12, fontWeight: 600 } }, item.title),
          h('span', { style: { marginLeft: 'auto', fontSize: 9, color: MUTED } }, String(item.createdAt).slice(5, 16).replace('T', ' '))),
        h('div', { style: { fontSize: 10, color: MUTED, marginTop: 3, whiteSpace: 'pre-wrap' } }, item.body),
        item.category === 'position' && item.meta?.pnl != null
          ? h('div', { style: { fontSize: 10, marginTop: 2, color: item.meta.pnl >= 0 ? UP : DOWN } }, `${item.meta.pnl >= 0 ? '盈利' : '亏损'} ${Number(item.meta.pnl).toFixed(2)} U${item.meta.equity != null ? ` · 权益 ${Number(item.meta.equity).toFixed(0)}` : ''}`)
          : null,
        item.action
          ? h('button', { onClick: event => { event.stopPropagation(); void act(item) }, style: { marginTop: 5, border: 'none', borderRadius: 5, background: BRAND, color: '#fff', padding: '2px 9px', fontSize: 9.5, cursor: 'pointer' } }, '去处理')
          : null))
      const tabs = MESSAGE_CATEGORIES.map(([id, label]) => h('button', {
        key: id, onClick: () => setTab(id),
        style: { border: `1px solid ${tab === id ? BRAND : LINE}`, background: tab === id ? BRAND : 'transparent', color: tab === id ? '#fff' : MUTED, borderRadius: 999, padding: '3px 10px', fontSize: 10, cursor: 'pointer', flexShrink: 0, whiteSpace: 'nowrap' },
      }, label, id !== 'all'
        ? h('span', { style: { display: 'inline-block', minWidth: 18, textAlign: 'right', opacity: summary.byCategory?.[id] ? 1 : 0 } }, summary.byCategory?.[id] ?? 0)
        : null))
      const header = h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, minHeight: 30, flexShrink: 0 } },
        h('div', { style: { fontSize: 16, fontWeight: 700, minWidth: 76 } }, '消息中心'),
        h('span', { style: { fontSize: 10, color: MUTED } }, `未读 ${summary.unread} · 共 ${summary.total ?? 0}`),
        latest?.meta?.roundPnl != null
          ? h('span', { style: { marginLeft: 'auto', fontSize: 11, fontWeight: 700, color: latest.meta.roundPnl >= 0 ? UP : DOWN } }, `本轮 ${latest.meta.roundPnl >= 0 ? '+' : ''}${Number(latest.meta.roundPnl).toFixed(2)} U`)
          : h('span', { marginLeft: 'auto', minWidth: 120 }),
        h('button', {
          onClick: () => { void readAll() },
          disabled: readAllBusy || !summary.unread,
          style: { border: `1px solid ${LINE}`, background: 'transparent', color: summary.unread ? INK : MUTED, borderRadius: 6, padding: '3px 9px', fontSize: 9.5, cursor: summary.unread ? 'pointer' : 'default' },
        }, readAllBusy ? '处理中…' : '全部已读'),
        h('button', { onClick: onClose, style: { border: 'none', background: 'transparent', color: MUTED, fontSize: 18, cursor: 'pointer' } }, '×'))
      const panel = h('div', {
        onClick: event => event.stopPropagation(),
        style: { width: 'min(780px,94vw)', height: 'min(690px,86vh)', maxHeight: '86vh', display: 'flex', flexDirection: 'column', background: 'var(--dsw-alias-bg-layer-1, #fff)', color: INK, borderRadius: 14, border: `1px solid ${LINE}`, boxShadow: '0 24px 80px rgba(0,0,0,.35)', padding: 16, overflow: 'hidden', boxSizing: 'border-box' },
      },
        h('div', { style: { flexShrink: 0 } }, header),
        h('div', { style: { display: 'flex', gap: 6, marginTop: 12, flexWrap: 'nowrap', overflowX: 'auto', flexShrink: 0, paddingBottom: 2 } }, tabs),
        error ? h('div', { style: { color: DOWN, fontSize: 10, marginTop: 10, flexShrink: 0 } }, error) : null,
        h('div', { style: { flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, marginTop: 12, paddingRight: 2 } },
          loading ? h('div', { style: { fontSize: 11, color: MUTED, padding: 20, textAlign: 'center' } }, '读取中…')
            : cards.length ? cards
              : h('div', { style: { fontSize: 11, color: MUTED, padding: 20, textAlign: 'center' } }, '这一类还没有消息。'),
          hasMore ? h('button', { onClick: more, disabled: moreBusy, style: { marginTop: 4, border: `1px solid ${LINE}`, background: 'transparent', color: MUTED, borderRadius: 6, padding: '5px 12px', fontSize: 10, cursor: 'pointer', flexShrink: 0 } }, moreBusy ? '加载中…' : '加载更多') : null))
      return h('div', {
        style: { position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(12,14,18,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 },
        onClick: onClose,
      }, panel)
    }

    function MessageBell({ t, openPanel }) {
      const [summary, setSummary] = useState({ unread: 0, byCategory: {} })
      const [open, setOpen] = useState(false)
      const [pulse, setPulse] = useState(false)
      const [toast, setToast] = useState(null)
      const previous = useRef(0)
      const bellRef = useRef(null)
      useEffect(() => {
        // DSH 侧栏底部有时会盖在 shell.overlay 上，按钮的 click 收不到。
        // 在 document 捕获阶段按坐标兜底，保证铃铛一定能打开消息中心。
        const onDown = event => {
          const rect = bellRef.current?.getBoundingClientRect()
          if (!rect) return
          if (event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) setOpen(true)
        }
        document.addEventListener('pointerdown', onDown, true)
        return () => document.removeEventListener('pointerdown', onDown, true)
      }, [])
      useEffect(() => {
        let live = true
        const load = async () => {
          try {
            const response = await fetch(`${QUANT_API}/messages`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
            if (!response.ok) return
            const data = await response.json()
            if (!live) return
            const unread = Number(data?.summary?.unread) || 0
            if (unread > previous.current) {
              playMessagePing(); setPulse(true)
              setToast({ title: data?.items?.[0]?.title ?? '有新消息', at: Date.now() })
              setTimeout(() => { if (live) setPulse(false) }, 1600)
              setTimeout(() => { if (live) setToast(null) }, 4200)
            }
            previous.current = unread
            setSummary(data.summary ?? { unread, byCategory: {} })
          } catch { /* 通知失败不打扰面板 */ }
        }
        void load(); const timer = setInterval(() => { void load() }, 30000)
        return () => { live = false; clearInterval(timer) }
      }, [])
      return h(React.Fragment, null,
        h('style', null, '@keyframes d01-msg-pulse{0%{transform:scale(1)}35%{transform:scale(1.18)}70%{transform:scale(.96)}100%{transform:scale(1)}}@keyframes d01-toast-in{0%{opacity:0;transform:translateX(-16px)}100%{opacity:1;transform:translateX(0)}}'),
        toast ? h('div', { style: { position: 'fixed', left: 138, bottom: 96, zIndex: 9999, maxWidth: 260, background: 'rgba(20,22,28,.94)', color: '#fff', borderRadius: 10, padding: '7px 11px', fontSize: 10.5, boxShadow: '0 10px 30px rgba(0,0,0,.35)', border: '1px solid rgba(255,255,255,.12)', animation: 'd01-toast-in .25s ease' } },
          h('div', { style: { fontSize: 9, color: '#9ea3b0', marginBottom: 2 } }, 'D-01 新消息'),
          h('div', { style: { fontWeight: 600 } }, toast.title)) : null,
        h('button', { ref: bellRef, onClick: () => setOpen(true), title: '消息中心', style: { position: 'fixed', left: 78, bottom: 96, zIndex: 9998, width: 52, height: 30, borderRadius: 15, border: '1px solid rgba(255,255,255,.18)', background: 'rgba(20,22,28,.88)', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, boxShadow: '0 6px 20px rgba(0,0,0,.28)', animation: pulse ? 'd01-msg-pulse .6s ease' : 'none' } },
          h('span', { style: { fontSize: 14 } }, '🔔'),
          summary.unread ? h('span', { style: { minWidth: 16, height: 16, padding: '0 4px', borderRadius: 8, background: '#e5484d', color: '#fff', fontSize: 9, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' } }, summary.unread > 99 ? '99+' : summary.unread) : null),
        open ? h(MessageCenter, { t, onClose: () => setOpen(false), openPanel }) : null)
    }

    function RoundPnlChip() {
      const [value, setValue] = useState(null)
      useEffect(() => {
        let live = true
        const load = async () => {
          try {
            const response = await fetch('/d01/api/snapshot', { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(12000) })
            if (!response.ok) return
            const data = await response.json()
            const paper = data?.paper ?? data?.run?.paper ?? null
            if (live && paper && Number.isFinite(Number(paper.pnl))) setValue({ pnl: Number(paper.pnl), pct: Number(paper.pnlPct) || 0, live: Boolean(data?.run?.active) })
          } catch { /* 状态读取失败不打扰 */ }
        }
        void load(); const timer = setInterval(() => { void load() }, 20000)
        return () => { live = false; clearInterval(timer) }
      }, [])
      if (!value) return null
      const up = value.pnl >= 0
      return h('div', { title: '本轮累计盈亏（纸面）', style: { position: 'fixed', left: 16, bottom: 64, zIndex: 40, height: 22, padding: '0 8px', borderRadius: 11, background: 'rgba(20,22,28,.82)', border: '1px solid rgba(255,255,255,.12)', color: up ? '#e5484d' : '#30a46c', fontSize: 10, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 4, pointerEvents: 'none' } },
        h('span', { style: { opacity: .62, fontWeight: 500 } }, value.live ? '本轮' : '上轮'),
        h('span', null, `${up ? '+' : ''}${value.pnl.toFixed(0)}`),
        h('span', { style: { opacity: .75 } }, `(${up ? '+' : ''}${value.pct.toFixed(1)}%)`))
    }

    function ShellShortcut({ t, onOpen, onLaunch }) {
      const [on, setOn] = useState(() => { try { return readPref().money !== false } catch { return true } })
      ensureChipStyle()
      useEffect(() => {
        const sync = () => setOn(readPref().money !== false)
        window.addEventListener('d01:prefs', sync)
        window.addEventListener('storage', sync)
        return () => {
          window.removeEventListener('d01:prefs', sync)
          window.removeEventListener('storage', sync)
        }
      }, [])
      const open = () => { if (typeof onOpen === 'function') onOpen() }
      const chipRef = useRef(null)
      useEffect(() => {
        const onDown = event => {
          const rect = chipRef.current?.getBoundingClientRect()
          if (!rect) return
          if (event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) open()
        }
        document.addEventListener('pointerdown', onDown, true)
        return () => document.removeEventListener('pointerdown', onDown, true)
      })
      return h('div', { style: { position: 'fixed', left: 16, bottom: 96, zIndex: 100000, pointerEvents: 'auto' } },
        h(RoundPnlChip, null),
        h(MessageBell, { t: t, openPanel: onLaunch }),
        h('button', {
          ref: chipRef,
          type: 'button',
          title: sayText(t, 'about.moneyHint'),
          'aria-label': sayText(t, 'about.moneyHint'),
          onClick: open,
          className: 'd01-money-chip',
          style: {
            appearance: 'none', border: 'none', background: 'transparent',
            borderRadius: 999, padding: '4px 6px', cursor: 'pointer',
            display: 'inline-flex', alignItems: 'center', gap: 2,
            fontSize: 22, fontWeight: 800, lineHeight: 1, letterSpacing: 0.2,
            boxShadow: 'none', transition: 'background 120ms ease',
          },
        }, h('span', { style: { color: DOWN } }, '¥'), h('span', { style: { color: UP } }, '$')))
    }

    function D01Launcher({ t, openPanel }) {
      const openCockpit = () => {
        try {
          if (typeof openPanel === 'function') { openPanel(PANEL_ID); return }
        } catch { /* fall through to row click */ }
        try {
          const row = [...document.querySelectorAll('button,a,[role="button"]')].find(node => /D-01\s*Cockpit/i.test(node.textContent ?? ''))
          if (row) row.click()
        } catch { /* ignore */ }
      }
      const launch = () => {
        // 徽标只负责弹“三句话”彩蛋；彩蛋里的“进驾驶舱”跳到侧栏同一个主面板，
        // 不再另开全屏应用，也不叠加第二个 D-01 窗口。
        showMoneyEgg({
          t,
          onOpen: () => {
            try {
              if (typeof openPanel === 'function') { openPanel(PANEL_ID); return }
            } catch (error) { console.warn('[d01] panel open failed', error) }
            // 兜底：找侧栏里的 D-01 入口并点击，仍然是主面板内跳转。
            try {
              const row = Array.from(document.querySelectorAll('[role="button"], button, a'))
                .find(el => /D-01\s*Cockpit|D-01\s*驾驶舱/.test(el.textContent || ''))
              if (row) { row.click(); return }
            } catch { /* ignore */ }
          },
        })
      }
      return h(ShellShortcut, { t, onOpen: launch, onLaunch: openCockpit })
    }

    const EGG_STYLE_ID = `${NS}.money-egg-style`

    function ensureEggStyle() {
      if (typeof document === 'undefined' || document.getElementById(EGG_STYLE_ID)) return
      const style = document.createElement('style')
      style.id = EGG_STYLE_ID
      style.textContent = `
@keyframes d01-egg-in { from { opacity: 0; transform: translateY(16px) scale(.97) } to { opacity: 1; transform: none } }
@keyframes d01-egg-piece { 0% { opacity: 0; transform: translate3d(0,0,0) rotate(0deg) } 10% { opacity: 1 } 100% { opacity: 0; transform: translate3d(var(--dx), var(--dy), 0) rotate(var(--rot)) } }
@keyframes d01-egg-pulse { 0%,100% { transform: scale(1) } 50% { transform: scale(1.045) } }`
      document.head.appendChild(style)
    }

    // The ¥/$ press opens a small, story-shaped breather instead of jumping
    // straight into the cockpit. Drawn as plain DOM on document.body: the host's
    // overlay seat renders below page content, so its buttons never took clicks.
    function showMoneyEgg({ t, layout, onOpen }) {
      if (typeof document === 'undefined') return
      if (document.getElementById('d01-money-egg')) return
      ensureEggStyle()
      const say = (key) => sayText(t, key)
      const el = (tag, styles, text) => {
        const node = document.createElement(tag)
        if (styles) Object.assign(node.style, styles)
        if (text != null) node.textContent = text
        return node
      }
      const root = el('div', { position: 'fixed', left: '0', top: '0', right: '0', bottom: '0', zIndex: '2147483000', background: 'rgba(12, 18, 32, 0.42)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'inherit' })
      root.id = 'd01-money-egg'
      root.setAttribute('role', 'dialog')

      const confetti = el('div', { position: 'absolute', left: '0', top: '0', right: '0', bottom: '0', overflow: 'hidden', pointerEvents: 'none' })
      const palette = [DOWN, UP, BRAND, '#e8b23f', '#7c5cff', '#22a06b']
      for (let i = 0; i < 34; i += 1) {
        const piece = el('span', {
          position: 'absolute', left: `${Math.random() * 100}%`, top: `${38 + Math.random() * 10}%`,
          width: `${5 + Math.random() * 7}px`, height: `${9 + Math.random() * 11}px`, borderRadius: '2px',
          background: palette[i % palette.length], opacity: '0',
          animation: `d01-egg-piece 1.5s cubic-bezier(.2,.7,.3,1) ${Math.random() * 0.45}s forwards`,
        })
        piece.style.setProperty('--dx', `${(Math.random() - 0.5) * 720}px`)
        piece.style.setProperty('--dy', `${-320 - Math.random() * 420}px`)
        piece.style.setProperty('--rot', `${(Math.random() - 0.5) * 900}deg`)
        confetti.appendChild(piece)
      }
      root.appendChild(confetti)

      const card = el('div', { position: 'relative', width: '500px', maxWidth: 'calc(100vw - 40px)', background: '#fff', borderRadius: '16px', border: `1px solid ${LINE}`, boxShadow: '0 24px 70px rgba(9, 14, 26, 0.28)', padding: '24px 26px 20px', animation: 'd01-egg-in .28s ease-out' })

      const head = el('div', { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' })
      const kicker = el('div', { display: 'flex', alignItems: 'center', gap: '8px' })
      const glyphs = el('span', { display: 'inline-flex', alignItems: 'center', gap: '1px', fontWeight: '800', fontSize: '18px', animation: 'd01-egg-pulse 2.4s ease-in-out infinite' })
      glyphs.appendChild(el('span', { color: DOWN }, '\u00a5'))
      glyphs.appendChild(el('span', { color: UP }, '$'))
      kicker.appendChild(glyphs)
      kicker.appendChild(el('span', { fontSize: '12px', color: MUTED }, say('about.eggKicker')))
      head.appendChild(kicker)
      const closeBtn = el('button', { appearance: 'none', border: 'none', background: 'transparent', cursor: 'pointer', fontSize: '18px', lineHeight: '1', color: MUTED, padding: '2px 4px' }, '\u00d7')
      closeBtn.type = 'button'
      closeBtn.title = say('about.eggClose')
      head.appendChild(closeBtn)
      card.appendChild(head)

      card.appendChild(el('div', { marginTop: '14px', fontSize: '15px', fontWeight: '650', color: INK, lineHeight: '1.75' }, say('about.eggTitle')))
      card.appendChild(el('div', { marginTop: '8px', fontSize: '12px', color: MUTED, lineHeight: '1.7' }, say('about.eggBody')))

      const steps = el('div', { marginTop: '12px', paddingTop: '12px', borderTop: `1px dashed ${LINE}`, display: 'grid', gap: '8px' })
      ;[['01', 'about.eggOne'], ['02', 'about.eggTwo'], ['03', 'about.eggThree']].forEach(([num, key]) => {
        const row = el('div', { display: 'flex', gap: '8px', alignItems: 'baseline' })
        row.appendChild(el('span', { fontSize: '11px', color: BRAND, fontWeight: '700' }, num))
        row.appendChild(el('span', { fontSize: '13px', color: INK, lineHeight: '1.75' }, say(key)))
        steps.appendChild(row)
      })
      card.appendChild(steps)
      card.appendChild(el('div', { marginTop: '12px', fontSize: '11px', color: MUTED, lineHeight: '1.6' }, say('about.eggRisk')))

      const close = () => {
        document.removeEventListener('keydown', onKey, true)
        root.remove()
      }
      const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); close() } }

      const actions = el('div', { marginTop: '14px', display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' })
      const goPanel = (view) => {
        try { writePref({ view }) } catch { /* storage may be off */ }
        try { window.dispatchEvent(new CustomEvent('d01:prefs')) } catch { /* no window */ }
        if (typeof onOpen === 'function') {
          try { onOpen() } catch { /* noop */ }
        } else {
          enterPanel(layout, PANEL_ID, { t })
        }
        close()
      }
      const primary = el('button', { appearance: 'none', border: `1px solid ${BRAND}`, background: BRAND, color: '#fff', borderRadius: '8px', padding: '6px 12px', fontSize: '12px', fontWeight: '600', cursor: 'pointer' }, say('about.eggEnter'))
      primary.type = 'button'
      primary.onclick = () => goPanel('cockpit')
      actions.appendChild(primary)
      ;[['market', 'about.eggView.market'], ['quant', 'about.eggView.quant'], ['research', 'about.eggView.research']].forEach(([view, key]) => {
        const btn = el('button', { appearance: 'none', border: `1px solid ${LINE}`, background: 'transparent', color: INK, borderRadius: '8px', padding: '6px 12px', fontSize: '12px', cursor: 'pointer' }, say(key))
        btn.type = 'button'
        btn.onclick = () => goPanel(view)
        actions.appendChild(btn)
      })
      const market = el('button', { appearance: 'none', border: 'none', background: 'transparent', color: MUTED, fontSize: '12px', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: '3px', padding: '6px 2px' }, say('about.eggMarket'))
      market.type = 'button'
      market.onclick = () => {
        try { layout?.selectPanel?.('dsh-market') } catch { /* market may be absent */ }
        close()
      }
      actions.appendChild(market)
      card.appendChild(actions)

      root.appendChild(card)
      root.addEventListener('click', (event) => { if (event.target === root) close() })
      closeBtn.onclick = close
      document.addEventListener('keydown', onKey, true)
      document.body.appendChild(root)
    }

    class PanelBoundary extends React.Component {
      constructor(props) { super(props); this.state = { error: null, retries: 0 } }
      static getDerivedStateFromError(error) { return { error } }
      componentDidCatch(error, info) {
        console.error('[d01] panel render failed', error, info)
        if (this.state.retries < 2) {
          setTimeout(() => this.setState(prev => ({ error: null, retries: prev.retries + 1 })), 1200)
        }
      }
      render() {
        if (!this.state.error) return this.props.children
        return h('div', { style: { padding: 20, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 } },
          h('div', { style: { fontWeight: 700, color: '#b3261e' } }, 'D-01 面板渲染出错，已拦截，不再白屏'),
          h('div', { style: { color: MUTED, lineHeight: 1.7 } }, String(this.state.error?.message ?? this.state.error)),
          h('button', { onClick: () => this.setState({ error: null, retries: 0 }), style: { alignSelf: 'flex-start', padding: '4px 10px', cursor: 'pointer' } }, '重试渲染'))
      }
    }

    function Cockpit({ t, locale, marketT, quantT, marketPanel, quantPanel }) {
      const [view, setViewState] = useState(() => {
        const v = readPref().view
        return v === 'market' || v === 'quant' || v === 'cockpit' || v === 'agent' || v === 'research' || v === 'yuanxi' ? v : 'cockpit'
      })
      const [split, setSplit] = useState(() => {
        const s = Number(readPref().split)
        return s >= 28 && s <= 72 ? s : 60
      })
      const [status, setStatus] = useState(null)
      const [market, setMarket] = useState(null)
      const [agent, setAgent] = useState(null)
      const [agentBusy, setAgentBusy] = useState(false)
      const [research, setResearch] = useState(null)
      const [researchBusy, setResearchBusy] = useState(false)
      const [researchKey, setResearchKey] = useState('BTCUSDT')
      // 元始模型（YUANSHI）：最后一个成功的 status 快照、加载/操作错误、忙碌键与配置草稿。
      const [yuanxi, setYuanxi] = useState(null)
      const [yxLoadError, setYxLoadError] = useState(null)
      const [yxActionError, setYxActionError] = useState(null)
      const [yxNotice, setYxNotice] = useState(null)
      const [yxBusy, setYxBusy] = useState(null)
      const [yxBaseUrl, setYxBaseUrl] = useState('')
      const [yxStalePolicy, setYxStalePolicy] = useState('flatten')
      // 统一模型效果面板当前选中的 profile（'12h|1' 等）；null 时按 config/通过列表推导默认值。
      const [yxProfileKey, setYxProfileKey] = useState(null)
      // 运行与回退草稿（engine / fallbackEngine / autoFallback），随 status.config 同步，轮询不覆盖正在编辑的值。
      const [yxEngineDraft, setYxEngineDraft] = useState('yuanshi')
      const [yxFallbackDraft, setYxFallbackDraft] = useState('rules')
      const [yxAutoFallbackDraft, setYxAutoFallbackDraft] = useState(true)
      // 元始训练室（宏观增强模型）：独立轮询状态、忙碌键、错误/提示与手动刷新计数。
      const [macro, setMacro] = useState(null)
      const [macroBusy, setMacroBusy] = useState(null)
      const [macroError, setMacroError] = useState(null)
      // 写操作（开始/停止训练、上线/模拟盘/微调）的错误与 status 轮询错误分开：
      // 操作失败后 macroReload 会立刻重新 GET status，不能把刚显示的操作错误顺手清掉。
      const [macroActionError, setMacroActionError] = useState(null)
      const [macroNotice, setMacroNotice] = useState(null)
      const [macroReload, setMacroReload] = useState(0)
      // 上线 / 7 天模拟盘 / 手动微调（三个独立 busy，单一 ref 防并发）。
      const [macroDeployBusy, setMacroDeployBusy] = useState(false)
      const [macroLiveBusy, setMacroLiveBusy] = useState(false)
        const [macroFtBusy, setMacroFtBusy] = useState(false)
        const [macroFtResult, setMacroFtResult] = useState(null)
        // YUANSHI-ONE: single model + continuous observation/evolution.
        const [one, setOne] = useState(null)
        const [oneBusy, setOneBusy] = useState(null)
        const [oneMsg, setOneMsg] = useState(null)
        const loadOne = () => readJson(`${QUANT_API}/yuanxi/one/status`).then(next => setOne(next)).catch(() => {})
        useEffect(() => {
          if (view !== 'yuanxi') return undefined
          let stop = false
          const tick = () => { if (!stop) void loadOne() }
          tick()
          const timer = setInterval(tick, 5000)
          return () => { stop = true; clearInterval(timer) }
        }, [view])
        const oneAct = async (action, body = {}) => {
          setOneBusy(action); setOneMsg(null)
          try {
            const r = await postJson(`${QUANT_API}/yuanxi/one/${action}`, body)
            setOneMsg(r?.ok === false ? `失败：${r?.error ?? r?.note ?? 'unknown'}` : (r?.note ?? (action === 'train-now' ? '已提交训练请求（GPU 候选；过门才落地）' : action === 'rollback' ? '回滚完成' : '已更新')))
            await loadOne()
          } catch (e) { setOneMsg(`失败：${String(e?.message ?? e)}`) } finally { setOneBusy(null) }
        }
      // 全市场 macro forecasts (~172 rows): client-side pagination + collapse.
      // ≤25 rows (legacy 4-coin) renders exactly as before (no pager, no toggle).
      const [macroForecastPage, setMacroForecastPage] = useState(0)
      const [macroForecastOpen, setMacroForecastOpen] = useState(true)
      // 标的排序：默认按 24h 流动性/成交额（来自 fullmarket universe.json），
      // 也支持热度（高置信+置信度）、置信度、名称；不默认按字母。
      const [macroForecastSort, setMacroForecastSort] = useState('liquidity')
      // 模型与接入（task-47）：注册表/训练中/已训练隔离模型 + 一键用于实盘/模拟盘。
      // 独立目录轮询（5s 热 / 12s 空闲，与 macroPol 的 3s/10s 区分）；失败保留上一份成功目录。
      const [modelsCatalog, setModelsCatalog] = useState(null)
      const [modelsError, setModelsError] = useState(null)
      const [modelsActionError, setModelsActionError] = useState(null)
      const [modelsNotice, setModelsNotice] = useState(null)
      const [modelsReload, setModelsReload] = useState(0)
      const [modelConfirm, setModelConfirm] = useState(null)
      const [modelBusy, setModelBusy] = useState(null)
      // task-58 A：模型管理（加载/移除/说明）+ 基座继续训练 + 自动再训练/门控。
      const [modelPanel, setModelPanel] = useState({ open: false, query: '', filter: 'all', data: null, loading: false, error: null, busy: null, externalPath: '', externalVersion: '' })
      const [modelAbout, setModelAbout] = useState({})
      const [modelHideConfirm, setModelHideConfirm] = useState(null)
      const [modelHideBusy, setModelHideBusy] = useState(false)
      const [lifecycle, setLifecycle] = useState({ base: '', epochs: 2, seeds: 1, dataDays: 30, notes: '', confirm: false, busy: false, result: null, error: null })
      const [autoState, setAutoState] = useState(() => {
        let draft = null
        try { const raw = localStorage.getItem('d01.yuanxi.autoTrain.draft'); if (raw) draft = JSON.parse(raw) } catch { /* ignore */ }
        return { settings: null, state: null, retrain: null, draft: draft && typeof draft === 'object' ? draft : null, busy: null, notice: null, error: null }
      })
      // 模型决策链 · 实时思维链（task-50 decision-trace API）：独立 5s 轮询；失败保留旧数据并轻量报错。
      const [traceData, setTraceData] = useState(null)
      const [traceError, setTraceError] = useState(null)
      const [traceSymbol, setTraceSymbol] = useState('')
      const [tracePickedId, setTracePickedId] = useState('')
      const [traceShowAll, setTraceShowAll] = useState(false)
      const [traceExpanded, setTraceExpanded] = useState(false)
      const [traceTechOpen, setTraceTechOpen] = useState(false)
      const [traceReload, setTraceReload] = useState(0)
      const YX_ACCESS_MODES = ['classic_only', 'model_only', 'model_primary', 'model_primary_classic_aux', 'classic_primary_model_aux', 'blend', 'shadow_model', 'shadow_classic']
      const macroForecastTotal = Array.isArray(yuanxi?.forecasts) ? yuanxi.forecasts.length : 0
      // The pool size changes when a deploy switches between 4-coin and full
      // market; reset to page 1 so a stale page index can never hide data.
      useEffect(() => { setMacroForecastPage(0) }, [macroForecastTotal])
      const [dragging, setDragging] = useState(false)
      const [narrow, setNarrow] = useState(false)
      const [uiConfig, setUiConfig] = useState(null)
      const bodyRef = useRef(null)
      const shellRef = useRef(null)
      const yxDraftRef = useRef(null)
      const macroBusyRef = useRef(false)
      const macroCtlRef = useRef(false)

      const setView = (v) => { setViewState(v); writePref({ view: v }) }

      useEffect(() => {
        let alive = true
        const load = () => {
          void readJson(`${QUANT_API}/config`).then((data) => {
            if (alive) setUiConfig(data?.config?.ui ?? {})
          }).catch(() => {})
        }
        load()
        window.addEventListener('d01:config', load)
        return () => { alive = false; window.removeEventListener('d01:config', load) }
      }, [])

      // Anything outside the panel can steer the view through the shared pref
      // (the ¥/$ card in the sidebar foot does); follow it live.
      useEffect(() => {
        const sync = () => {
          const v = readPref().view
          if (v === 'market' || v === 'quant' || v === 'cockpit' || v === 'agent' || v === 'research' || v === 'yuanxi') setViewState(v)
        }
        // 顶部视图切换事件：后端推送（如 YUANSHI 晋升通知）用 d01:view 指向「元始」等顶层视图。
        // 注意 'research' 是量化面板内部页签（方法），沿用旧的 d01:view 语义，不在这里抢。
        const onView = (event) => {
          const target = event?.detail?.view
          if (target !== 'cockpit' && target !== 'market' && target !== 'quant' && target !== 'agent' && target !== 'yuanxi') return
          setViewState(target)
          writePref({ view: target })
          // 量化面板把任何 d01:view 都当作内部页签；切到顶层视图后把它复位到「运行台」，
          // 免得下次回到量化时停在一个不存在的内部页签上。
          try { window.dispatchEvent(new CustomEvent('d01:view', { detail: { view: 'desk' } })) } catch { /* no window */ }
        }
        // 设置页（BundleSettings）的「打开元始」快捷入口：直接切到元始页并写 pref（宿主设置页盖住主面板时也能落位）。
        const onOpenYuanxi = () => {
          setViewState('yuanxi')
          writePref({ view: 'yuanxi' })
        }
        window.addEventListener('d01:prefs', sync)
        window.addEventListener('d01:view', onView)
        window.addEventListener('d01-suite:open-yuanxi', onOpenYuanxi)
        return () => {
          window.removeEventListener('d01:prefs', sync)
          window.removeEventListener('d01:view', onView)
          window.removeEventListener('d01-suite:open-yuanxi', onOpenYuanxi)
        }
      }, [])

      const loadAgent = () => {
        void readJson(`${QUANT_API}/agent`).then((a) => setAgent(a)).catch(() => setAgent(null))
      }

      const agentAction = (suffix) => {
        if (agentBusy) return
        setAgentBusy(true)
        void fetch(`${QUANT_API}/agent/${suffix}`, { method: 'POST', headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .finally(() => { setAgentBusy(false); loadAgent() })
      }

      const runResearch = (key) => {
        if (researchBusy) return
        setResearchBusy(true)
        setResearch(null)
        void readJson(`${QUANT_API}/backtest/compare?key=${encodeURIComponent(key)}&limit=700`)
          .then((r) => setResearch(r))
          .catch(() => setResearch({ ok: false, error: '对比失败' }))
          .finally(() => setResearchBusy(false))
      }

      // 元始模型 status：失败时只记错误、保留上一份成功快照（不 setYuanxi(null)），
      // 这样 404/网络错误/服务未启用只会让页面降级成「服务未连接/未启用」，不会白屏。
      const loadYuanxi = () => {
        void readJson(`${QUANT_API}/yuanxi/status`).then((data) => {
          if (!data || typeof data !== 'object') throw new Error('invalid status payload')
          if (data.ok === false) throw new Error(yxErrorText({ payload: data }, 'status unavailable'))
          setYuanxi(data)
          setYxLoadError(null)
          const cfg = data.config ?? {}
          // 引擎草稿：旧 unified 归一化为 yuanshi；未知值回退 yuanshi。fallbackEngine 默认 rules、autoFallback 默认 true。
          const rawEngine = String(cfg.engine ?? data.engine ?? '').toLowerCase()
          const draftEngine = ['macro', 'mtf', 'ys', 'rules'].includes(rawEngine) ? rawEngine : 'yuanshi'
          const draftFallback = cfg.fallbackEngine === 'flat' ? 'flat' : 'rules'
          const draftAuto = cfg.autoFallback !== false
          const signature = `${cfg.baseUrl ?? ''}|${cfg.stalePolicy ?? ''}|${draftEngine}|${draftFallback}|${draftAuto}`
          // 只有服务端配置真的变了才覆盖草稿；15s 轮询不会打断正在输入/选择的用户。
          if (yxDraftRef.current !== signature) {
            yxDraftRef.current = signature
            setYxBaseUrl(cfg.baseUrl == null ? '' : String(cfg.baseUrl))
            setYxStalePolicy(cfg.stalePolicy === 'hold' ? 'hold' : 'flatten')
            setYxEngineDraft(draftEngine)
            setYxFallbackDraft(draftFallback)
            setYxAutoFallbackDraft(draftAuto)
          }
        }).catch((error) => {
          setYxLoadError(yxErrorText(error, 'status unavailable'))
        })
      }

      // 元始模型写操作：统一走 postJson；忙碌键防重复提交；成功/失败都在页内提示；
      // 无论成败最后都立即重载一次 status。
      const yxAct = (key, suffix, body, okKey) => {
        if (yxBusy) return
        setYxBusy(key)
        setYxNotice(null)
        setYxActionError(null)
        void postJson(`${QUANT_API}/yuanxi/${suffix}`, body ?? {})
          .then((res) => {
            if (res && res.ok === false) {
              const error = new Error(yxErrorText({ payload: res }, 'request failed'))
              error.payload = res
              throw error
            }
            setYxNotice(okKey ? t(okKey) : t('cockpit.yuanxi.saved'))
            return res
          })
          .catch((error) => {
            setYxActionError(yxErrorText(error, t('cockpit.yuanxi.actionFailed')))
          })
          .finally(() => {
            setYxBusy(null)
            loadYuanxi()
          })
      }

      // 元始训练室（宏观增强模型）：start/stop 直接 POST /d01/api/yuanxi/macro/*（credentials same-origin, JSON）。
      // 成功后递增 macroReload → 轮询 effect 清旧 timer 并立即 GET status；失败只显示轻量错误、不清旧数据。
      const macroPost = async (suffix, body) => {
        const response = await fetch(`${QUANT_API}/yuanxi/macro/${suffix}`, {
          method: 'POST', credentials: 'same-origin',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        })
        let payload = null
        try { payload = await response.json() } catch { /* non-JSON response */ }
        if (!response.ok) {
          const error = new Error(`${response.status} ${response.statusText}`)
          error.payload = payload
          throw error
        }
        if (payload && payload.ok === false) {
          const error = new Error(yxErrorText({ payload }, 'request failed'))
          error.payload = payload
          throw error
        }
        return payload ?? {}
      }
      const macroAction = (kind, suffix, body, noticeKey, errorKey) => {
        if (macroBusyRef.current) return
        macroBusyRef.current = true
        setMacroBusy(kind)
        setMacroActionError(null)
        setMacroNotice(null)
        void macroPost(suffix, body)
          .then(() => { setMacroNotice(t(noticeKey)) })
          .catch((error) => { setMacroActionError(`${t(errorKey)}: ${yxErrorText(error, t(errorKey))}`) })
          .finally(() => {
            macroBusyRef.current = false
            setMacroBusy(null)
            setMacroReload((n) => n + 1)
          })
      }
      const macroStart = (quick) => {
        if (macroBusyRef.current) return
        const body = quick ? { maxHours: 4, quick: true, online: false } : { maxHours: 4, quick: false, online: true }
        macroAction(quick ? 'quick' : 'start', 'start', body, quick ? 'cockpit.yuanxi.macro.notice.quickStarted' : 'cockpit.yuanxi.macro.notice.started', quick ? 'cockpit.yuanxi.macro.error.quick' : 'cockpit.yuanxi.macro.error.start')
      }
      const macroStop = () => macroAction('stop', 'stop', {}, 'cockpit.yuanxi.macro.notice.stopped', 'cockpit.yuanxi.macro.error.stop')
      // 上线 / 模拟盘 / 微调：各自 busy 状态 + 单一 in-flight ref；成功后立即递增 macroReload 重新拉 status。
      const macroCtlAction = (kind, suffix, body, onSuccess, errorKey) => {
        if (macroCtlRef.current) return
        macroCtlRef.current = true
        if (kind === 'deploy') setMacroDeployBusy(true)
        else if (kind === 'live') setMacroLiveBusy(true)
        else setMacroFtBusy(true)
        setMacroActionError(null)
        setMacroNotice(null)
        if (kind === 'ft') setMacroFtResult(null)
        void macroPost(suffix, body)
          .then((res) => { try { onSuccess(res) } catch { /* UI callback must not break the action */ } })
          .catch((error) => { setMacroActionError(`${t(errorKey)}: ${yxErrorText(error, t(errorKey))}`) })
          .finally(() => {
            macroCtlRef.current = false
            if (kind === 'deploy') setMacroDeployBusy(false)
            else if (kind === 'live') setMacroLiveBusy(false)
            else setMacroFtBusy(false)
            setMacroReload((n) => n + 1)
            // deploy / finetune 可能改变 deploy.version 与宏观模型 active/archived 列表：同时重拉 yuanxi status（模型版本卡）。
            loadYuanxi()
          })
      }
      const macroDeploy = (active) => macroCtlAction(
        'deploy', 'deploy',
        active ? { active: true, days: 7, startLive: true } : { active: false },
        () => setMacroNotice(t(active ? 'cockpit.yuanxi.macro.notice.deployed' : 'cockpit.yuanxi.macro.notice.offline')),
        active ? 'cockpit.yuanxi.macro.error.deploy' : 'cockpit.yuanxi.macro.error.offline',
      )
      // 手动部署 / 回退到某个宏观 checkpoint：active:true + version；主引擎下一 tick 用新版本，已运行的 7 天 loop 不重启。
      const macroDeployVersion = (version, threshold) => {
        if (!version || macroCtlRef.current) return
        const body = { active: true, version: String(version), days: 7, startLive: true }
        // sidecar 阈值：只有有限数字才带 threshold（旧模型 / 无 sidecar 不带 → 后端保留当前阈值或用 sidecar）。
        const numericThreshold = typeof threshold === 'number' ? threshold : (typeof threshold === 'string' && threshold.trim() !== '' ? Number(threshold) : NaN)
        if (Number.isFinite(numericThreshold)) body.threshold = numericThreshold
        const suffix = Number.isFinite(numericThreshold)
          ? t('cockpit.yuanxi.macro.models.noticeThresholdSuffix').replace('{value}', numericThreshold.toFixed(4))
          : ''
        macroCtlAction(
          'deploy', 'deploy', body,
          () => setMacroNotice(`${t('cockpit.yuanxi.macro.notice.rolledTo').replace('{version}', String(version))}${suffix}`),
          'cockpit.yuanxi.macro.error.deploy',
        )
      }
      const macroLiveControl = (start) => macroCtlAction(
        'live', start ? 'live/start' : 'live/stop', start ? { days: 7 } : {},
        () => setMacroNotice(t(start ? 'cockpit.yuanxi.macro.notice.liveStarted' : 'cockpit.yuanxi.macro.notice.liveStopped')),
        start ? 'cockpit.yuanxi.macro.error.liveStart' : 'cockpit.yuanxi.macro.error.liveStop',
      )
      const macroFinetune = () => macroCtlAction('ft', 'finetune', {}, (res) => {
        const result = res && typeof res === 'object' ? res : {}
        setMacroFtResult(result)
        setMacroNotice(t('cockpit.yuanxi.macro.notice.ftDone'))
      }, 'cockpit.yuanxi.macro.error.finetune')

      // 模型与接入：打开确认弹窗 → POST activate|rollback（confirm:true；有持仓时必须 flatten:true）。
      // 后端仍会独立校验：liveEnabled/keys/simulated、持仓 flatten、loop 依赖、失败回滚；前端只做提示与确认。
      const modelEntryOf = (version) => (Array.isArray(modelsCatalog?.models) ? modelsCatalog.models : []).find((m) => m && String(m.version) === String(version)) ?? null
      const modelOpenConfirm = (entry, target, action = 'activate') => {
        if (!entry || !entry.version || !target) return
        const posBlock = modelsCatalog?.current?.positions ?? {}
        const keys = Array.isArray(posBlock.keys) ? posBlock.keys.map(String) : []
        const positionCount = Number.isFinite(Number(posBlock.count)) ? Number(posBlock.count) : keys.length
        const armedLive = modelsCatalog?.current?.trading?.armed === true
        const flattenRequired = positionCount > 0 && (target === 'live' || armedLive)
        const defaultMode = String(modelsCatalog?.current?.effectiveControlMode ?? modelsCatalog?.current?.controlMode ?? 'model_primary')
        setModelsActionError(null)
        setModelsNotice(null)
        setModelConfirm({
          action, target, version: String(entry.version), label: entry.label ?? String(entry.version), family: entry.family ?? null,
          symbolsCount: Number.isFinite(Number(entry.symbolsCount)) ? Number(entry.symbolsCount) : (Array.isArray(entry.symbols) ? entry.symbols.length : null),
          positionCount, positions: keys, armedLive, flattenRequired, flatten: flattenRequired,
          controlMode: YX_ACCESS_MODES.includes(defaultMode) ? defaultMode : 'model_primary',
          controlModeTouched: false,
          immediateControlMode: String(modelsCatalog?.current?.effectiveControlMode ?? modelsCatalog?.current?.controlMode ?? 'model_primary'),
        })
      }
      const modelOpenRollback = () => {
        const version = modelsCatalog?.previous
        if (!version) return
        const entry = modelEntryOf(version) ?? { version, label: version, family: 'unknown' }
        const target = modelsCatalog?.registry?.lastActivation?.previousTarget === 'live' ? 'live' : 'paper'
        modelOpenConfirm(entry, target, 'rollback')
      }
      // ── task-58 A：模型管理（加载/移除/说明）+ 基座继续训练 + 自动再训练/门控 ───────────────────
      const DEFAULT_AUTO_SETTINGS = { enabled: false, autoPromote: 'off', baseVersion: null, triggers: { intervalMin: 0, newDataBoundaries: 0, newTrades: 0, newNotes: 0, newExperience: 0, manualWeightChange: false }, epochs: 2, seeds: 1, maxHours: 1 }
      const normalizeAutoSettings = (s) => {
        const src = s && typeof s === 'object' ? s : {}
        const tr = src.triggers && typeof src.triggers === 'object' ? src.triggers : {}
        return {
          enabled: src.enabled === true,
          autoPromote: src.autoPromote === 'paper' ? 'paper' : 'off',
          baseVersion: src.baseVersion ?? null,
          triggers: {
            intervalMin: Math.max(0, Number(tr.intervalMin ?? 0) || 0),
            newDataBoundaries: Math.max(0, Number(tr.newDataBoundaries ?? 0) || 0),
            newTrades: Math.max(0, Number(tr.newTrades ?? 0) || 0),
            newNotes: Math.max(0, Number(tr.newNotes ?? 0) || 0),
            newExperience: Math.max(0, Number(tr.newExperience ?? 0) || 0),
            manualWeightChange: tr.manualWeightChange === true,
          },
          epochs: Math.max(1, Number(src.epochs ?? 2) || 2),
          seeds: Math.max(1, Number(src.seeds ?? 1) || 1),
          maxHours: Math.max(0.1, Number(src.maxHours ?? 1) || 1),
        }
      }
      const patchAutoDraft = (patch) => {
        setAutoState((prev) => {
          const base = prev.draft ?? normalizeAutoSettings(prev.settings ?? DEFAULT_AUTO_SETTINGS)
          const draft = { ...base, ...patch }
          try { localStorage.setItem('d01.yuanxi.autoTrain.draft', JSON.stringify(draft)) } catch { /* ignore */ }
          return { ...prev, draft, notice: null, error: null }
        })
      }
      const loadModelPanel = () => {
        setModelPanel((prev) => ({ ...prev, loading: true, error: null }))
        void readJson(`${QUANT_API}/yuanxi/models?includeHidden=1&includeExternal=1`).then((data) => {
          if (!data || typeof data !== 'object') throw new Error('invalid models payload')
          if (data.ok === false) throw new Error(yxErrorText({ payload: data }, t('cockpit.yuanxi.access.loadPanelError')))
          setModelPanel((prev) => ({ ...prev, loading: false, data, error: null }))
        }).catch((error) => {
          setModelPanel((prev) => ({ ...prev, loading: false, error: `${t('cockpit.yuanxi.access.loadPanelError')}: ${yxErrorText(error, t('cockpit.yuanxi.access.loadPanelError'))}` }))
        })
      }
      const openModelPanel = () => {
        setModelPanel((prev) => ({ ...prev, open: true, error: null }))
        loadModelPanel()
      }
      const closeModelPanel = () => { if (!modelPanel.busy) setModelPanel((prev) => ({ ...prev, open: false })) }
      const modelHideSubmit = () => {
        const target = modelHideConfirm
        if (!target || modelHideBusy) return
        const version = String(target.version ?? '')
        if (!version) return
        setModelHideBusy(true)
        setModelsActionError(null)
        setModelsNotice(null)
        void postJson(`${QUANT_API}/yuanxi/models/hide`, { version, confirm: true }).then((res) => {
          if (res && res.ok === false) {
            const error = new Error(yxErrorText({ payload: res }, t('cockpit.yuanxi.access.hideFailed')))
            error.payload = res
            throw error
          }
          setModelsNotice(t('cockpit.yuanxi.access.hideNotice').replace('{version}', version))
          setModelHideConfirm(null)
          setModelsReload((n) => n + 1)
          if (modelPanel.open) loadModelPanel()
        }).catch((error) => {
          setModelsActionError(`${t('cockpit.yuanxi.access.hideFailed')}: ${yxErrorText(error, t('cockpit.yuanxi.access.hideFailed'))}`)
        }).finally(() => setModelHideBusy(false))
      }
      const modelLoadSubmit = (entry, external) => {
        if (modelPanel.busy) return
        let body = null
        let versionLabel = ''
        if (external) {
          const path = String(modelPanel.externalPath ?? '').trim()
          if (!path) { setModelPanel((prev) => ({ ...prev, error: t('cockpit.yuanxi.access.externalPathRequired') })); return }
          body = { path }
          const v = String(modelPanel.externalVersion ?? '').trim()
          if (v) { body.version = v; versionLabel = v } else versionLabel = path.split(/[\\/]/).pop() || path
        } else if (entry) {
          const version = String(entry.version ?? entry.id ?? '')
          if (!version) return
          versionLabel = version
          body = { version }
          const path = entry.ckptPath ?? entry.reportPath ?? entry.path ?? entry.source?.ckptPath ?? entry.source?.path ?? null
          const sc = String(entry.sourceClass ?? '').toLowerCase()
          if ((entry.external === true || entry.standalone === true || sc === 'external' || sc === 'standalone') && entry.hidden !== true && path) body.path = path
        }
        if (!body) return
        setModelPanel((prev) => ({ ...prev, busy: versionLabel || 'load', error: null }))
        setModelsActionError(null)
        setModelsNotice(null)
        void postJson(`${QUANT_API}/yuanxi/models/load`, body).then((res) => {
          if (res && res.ok === false) {
            const error = new Error(yxErrorText({ payload: res }, t('cockpit.yuanxi.access.loadFailed')))
            error.payload = res
            throw error
          }
          setModelsNotice(t('cockpit.yuanxi.access.loadNotice').replace('{version}', String(res?.version ?? versionLabel ?? '')))
          setModelPanel((prev) => ({ ...prev, busy: null, data: null, externalPath: '', externalVersion: '' }))
          loadModelPanel()
          setModelsReload((n) => n + 1)
        }).catch((error) => {
          setModelPanel((prev) => ({ ...prev, busy: null, error: `${t('cockpit.yuanxi.access.loadFailed')}: ${yxErrorText(error, t('cockpit.yuanxi.access.loadFailed'))}` }))
        })
      }
      const retrainSubmit = () => {
        const base = String(lifecycle.base || modelsCatalog?.current?.version || '')
        if (!base || lifecycle.busy) return
        if (lifecycle.confirm !== true) { setLifecycle((prev) => ({ ...prev, confirm: true, error: null })); return }
        setLifecycle((prev) => ({ ...prev, busy: true, error: null, result: null }))
        setModelsNotice(null)
        setModelsActionError(null)
        const body = {
          baseVersion: base, confirm: true, family: 'auto', mode: 'continue', initFromBase: true,
          epochs: Math.max(1, Number(lifecycle.epochs) || 1), seeds: Math.max(1, Number(lifecycle.seeds) || 1),
          dataDays: Math.max(1, Number(lifecycle.dataDays) || 30), notes: String(lifecycle.notes ?? ''), autoPromote: false,
        }
        void postJson(`${QUANT_API}/yuanxi/models/retrain`, body).then((res) => {
          if (res && res.ok === false) {
            const error = new Error(yxErrorText({ payload: res }, t('cockpit.yuanxi.lifecycle.retrainFailed')))
            error.payload = res
            throw error
          }
          const job = res?.job ?? res ?? {}
          setLifecycle((prev) => ({ ...prev, busy: false, confirm: false, result: job }))
          setModelsNotice(t('cockpit.yuanxi.lifecycle.retrainNotice').replace('{job}', String(job?.id ?? job?.childVersion ?? 'job')).replace('{base}', base))
          setModelsReload((n) => n + 1)
        }).catch((error) => {
          setLifecycle((prev) => ({ ...prev, busy: false, error: `${t('cockpit.yuanxi.lifecycle.retrainFailed')}: ${yxErrorText(error, t('cockpit.yuanxi.lifecycle.retrainFailed'))} · ${t('cockpit.yuanxi.lifecycle.retrainNotReady')}` }))
        })
      }
      const saveAutoSettings = () => {
        if (autoState.busy) return
        const draft = autoState.draft ?? normalizeAutoSettings(autoState.settings ?? DEFAULT_AUTO_SETTINGS)
        const body = { enabled: draft.enabled === true, autoPromote: draft.autoPromote === 'paper' ? 'paper' : 'off', triggers: draft.triggers, epochs: draft.epochs, seeds: draft.seeds, maxHours: draft.maxHours }
        if (draft.baseVersion) body.baseVersion = draft.baseVersion
        setAutoState((prev) => ({ ...prev, busy: 'save', notice: null, error: null }))
        void postJson(`${QUANT_API}/yuanxi/models/auto`, body).then((res) => {
          if (res && res.ok === false) {
            const error = new Error(yxErrorText({ payload: res }, t('cockpit.yuanxi.lifecycle.autoSaveFailed')))
            error.payload = res
            throw error
          }
          try { localStorage.removeItem('d01.yuanxi.autoTrain.draft') } catch { /* ignore */ }
          setAutoState((prev) => ({ ...prev, busy: null, draft: null, settings: res?.settings ?? body, state: res?.state ?? prev.state, notice: t('cockpit.yuanxi.lifecycle.autoSaved'), error: null }))
          setModelsReload((n) => n + 1)
        }).catch((error) => {
          try { localStorage.setItem('d01.yuanxi.autoTrain.draft', JSON.stringify(draft)) } catch { /* ignore */ }
          setAutoState((prev) => ({ ...prev, busy: null, draft, notice: null, error: `${t('cockpit.yuanxi.lifecycle.autoSaveFailed')}: ${yxErrorText(error, t('cockpit.yuanxi.lifecycle.autoSaveFailed'))} · ${t('cockpit.yuanxi.lifecycle.autoNotReady')}` }))
        })
      }
      const runAutoTick = () => {
        if (autoState.busy) return
        setAutoState((prev) => ({ ...prev, busy: 'tick', notice: null, error: null }))
        void postJson(`${QUANT_API}/yuanxi/models/auto/tick`, { force: true, confirm: true }).then((res) => {
          if (res && res.ok === false) {
            const error = new Error(yxErrorText({ payload: res }, t('cockpit.yuanxi.lifecycle.autoTickFailed')))
            error.payload = res
            throw error
          }
          setAutoState((prev) => ({ ...prev, busy: null, state: res?.state ?? prev.state, notice: `${t('cockpit.yuanxi.lifecycle.autoTickDone')}: ${yxText(res?.action ?? 'idle')}`, error: null }))
          setModelsReload((n) => n + 1)
        }).catch((error) => {
          setAutoState((prev) => ({ ...prev, busy: null, error: `${t('cockpit.yuanxi.lifecycle.autoTickFailed')}: ${yxErrorText(error, t('cockpit.yuanxi.lifecycle.autoTickFailed'))}` }))
        })
      }
      const modelCloseConfirm = () => { if (!modelBusy) setModelConfirm(null) }
      const modelSubmitConfirm = () => {
        const c = modelConfirm
        if (!c || modelBusy) return
        if (c.flattenRequired === true && c.flatten !== true) {
          setModelsActionError(t('cockpit.yuanxi.access.error.flattenRequired'))
          return
        }
        const busyKey = c.action === 'rollback' ? 'rollback' : 'activate'
        setModelBusy(busyKey)
        setModelsActionError(null)
        setModelsNotice(null)
        const suffix = c.action === 'rollback' ? 'rollback' : 'activate'
        const body = { version: c.version, target: c.target, confirm: true, flatten: c.flatten === true }
        // Rollback restores the previous activation's control mode/config unless the
        // operator explicitly picks a different control mode in the dialog.
        if (c.action !== 'rollback' || c.controlModeTouched === true) body.controlMode = c.controlMode
        void postJson(`${QUANT_API}/yuanxi/models/${suffix}`, body).then((res) => {
          if (res && res.ok === false) {
            const error = new Error(yxErrorText({ payload: res }, t('cockpit.yuanxi.access.error.activate')))
            error.payload = res
            throw error
          }
          const warnings = Array.isArray(res?.warnings) ? res.warnings : []
          const targetText = t(c.target === 'live' ? 'cockpit.yuanxi.access.target.live' : 'cockpit.yuanxi.access.target.paper')
          setModelsNotice(`${t('cockpit.yuanxi.access.notice.done').replace('{version}', String(res?.version ?? c.version)).replace('{target}', targetText)}${res?.loop?.pid ? ` · pid ${res.loop.pid}` : ''}${warnings.length ? ` · ${t('cockpit.yuanxi.access.notice.warnings').replace('{count}', String(warnings.length))}` : ''}`)
          setModelConfirm(null)
          return res
        }).catch((error) => {
          setModelsActionError(yxErrorText(error, t('cockpit.yuanxi.access.error.activate')))
        }).finally(() => {
          setModelBusy(null)
          setModelsReload((n) => n + 1)
          loadYuanxi()
        })
      }

      const macroPhaseIsRunning = (phase) => ['fetching', 'training', 'validating', 'online'].includes(String(phase ?? '').toLowerCase())
      const macroPollIsRunning = (data) => {
        if (!data || typeof data !== 'object') return false
        const block = data.macro && typeof data.macro === 'object' ? data.macro : {}
        // 3s cadence while training OR while deployed / paper loop running (independent research account).
        return data.running === true || macroPhaseIsRunning(block.progress?.phase)
          || block.liveRunning === true || block.live?.running === true || block.deploy?.active === true
      }

      // 训练室独立轮询：仅元始视图激活；运行中 3s、空闲 10s（不占用现有 15s 元始 status 轮询）。
      // 切换视图/卸载时 cleanup 清掉 timeout；请求失败只记轻量错误、保留上一份 macro 数据。
      useEffect(() => {
        if (view !== 'yuanxi') return
        let alive = true
        let timer = null
        const poll = () => {
          void readJson(`${QUANT_API}/yuanxi/macro/status`).then((data) => {
            if (!alive) return
            if (!data || typeof data !== 'object') throw new Error('invalid macro status')
            if (data.ok === false) throw new Error(yxErrorText({ payload: data }, 'macro status unavailable'))
            setMacro(data)
            setMacroError(null)
            timer = setTimeout(poll, macroPollIsRunning(data) ? 3000 : 10000)
          }).catch((error) => {
            if (!alive) return
            setMacroError(`${t('cockpit.yuanxi.macro.error.status')}: ${yxErrorText(error, 'macro status unavailable')}`)
            timer = setTimeout(poll, 10000)
          })
        }
        poll()
        return () => { alive = false; if (timer) clearTimeout(timer) }
      }, [view, macroReload])

      // 模型与接入目录轮询：仅元始视图激活；热状态（loop 活着 / 会话运行 / 训练中 / 刚切换）5s，空闲 12s。
      // 与 macroPoll 的 3s/10s 刻意区分；切换视图时 cleanup 清 timer；失败保留上一份成功目录。
      useEffect(() => {
        if (view !== 'yuanxi') return
        let alive = true
        let timer = null
        const poll = () => {
          void readJson(`${QUANT_API}/yuanxi/models`).then((data) => {
            if (!alive) return
            if (!data || typeof data !== 'object') throw new Error('invalid models payload')
            if (data.ok === false) throw new Error(yxErrorText({ payload: data }, 'models unavailable'))
            setModelsCatalog(data)
            setModelsError(null)
            const hot = data.current?.loop?.alive === true || data.current?.session?.status === 'running'
              || (Array.isArray(data.training) && data.training.some((job) => job && job.state === 'training' && job.running !== false))
            timer = setTimeout(poll, hot ? 5000 : 12000)
          }).catch((error) => {
            if (!alive) return
            setModelsError(`${t('cockpit.yuanxi.access.error.load')}: ${yxErrorText(error, 'models unavailable')}`)
            timer = setTimeout(poll, 12000)
          })
        }
        poll()
        return () => { alive = false; if (timer) clearTimeout(timer) }
      }, [view, modelsReload])

      // task-58 A：自动再训练设置 / 最近门控结果（/models/auto + /models/retrain/status）；失败静默（UI 明示草稿/未就绪）。
      useEffect(() => {
        if (view !== 'yuanxi') return
        let alive = true
        void readJson(`${QUANT_API}/yuanxi/models/auto`).then((data) => {
          if (!alive || !data || data.ok === false) return
          setAutoState((prev) => ({ ...prev, settings: data.settings ?? prev.settings, state: data.state ?? prev.state }))
        }).catch(() => { /* auto API may not be ready yet */ })
        void readJson(`${QUANT_API}/yuanxi/models/retrain/status`).then((data) => {
          if (!alive || !data || data.ok === false) return
          setAutoState((prev) => ({ ...prev, retrain: data }))
        }).catch(() => { /* retrain API may not be ready yet */ })
        return () => { alive = false }
      }, [view, modelsReload])

      // 模型决策链（/yuanxi/decision-trace）：仅元始视图；5s 轮询（与 15s status、3s/10s macro、5s/12s models 各自独立）；
      // 切标的 / 手动刷新 / 切回视图立即重拉；alive+seq 保证旧响应不覆盖新选择；失败保留旧数据并轻量报错。
      useEffect(() => {
        if (view !== 'yuanxi') return
        let alive = true
        let timer = null
        let seq = 0
        const load = () => {
          const id = ++seq
        const qs = new URLSearchParams({ limit: '50', current: '1', locale: String(locale ?? '').toLowerCase().startsWith('en') ? 'en' : 'zh' })
          if (traceSymbol) qs.set('symbol', traceSymbol)
          void readJson(`${QUANT_API}/yuanxi/decision-trace?${qs.toString()}`).then((data) => {
            if (!alive || id !== seq) return
            if (!data || typeof data !== 'object') throw new Error('invalid decision trace')
            // ok:false 时保留上一份成功数据（如果已有）；首次失败则用错误 payload 里的 ring/元信息兜底。
            setTraceData((prev) => (data.ok === false && prev ? prev : data))
            setTraceError(data.ok === false ? yxErrorText({ payload: data }, t('cockpit.yuanxi.trace.unavailable')) : null)
          }).catch((error) => {
            if (!alive || id !== seq) return
            setTraceError(yxErrorText(error, t('cockpit.yuanxi.trace.unavailable')))
          })
        }
        load()
        timer = setInterval(load, 5000)
        return () => { alive = false; if (timer) clearInterval(timer) }
      }, [view, traceSymbol, traceReload, locale])

      useEffect(() => {
        let alive = true
        let revision = 0
        const updateSession = event => {
          revision++
          setStatus(old => ({ ...old, running: event.detail?.status === 'running' }))
        }
        window.addEventListener('d01:session', updateSession)
        const poll = () => {
          const requested = ++revision
          void readJson(`${QUANT_API}/snapshot`).then((snap) => {
            if (!alive || revision !== requested) return
            const signals = (snap?.instruments ?? [])
              .filter((it) => it?.signal && it.signal.direction && it.signal.direction !== 'flat' && !it.signal.vetoed)
              .map((it) => ({ key: it.key, label: it.label ?? it.key, direction: it.signal.direction, conviction: it.signal.conviction ?? null }))
              .slice(0, 6)
            setStatus({
              running: snap?.session?.status === 'running',
              mode: snap?.venue?.mode === 'paper' ? '纸面' : snap?.venue?.shadow ? '影子' : snap?.venue?.live ? (snap.venue.simulated ? '交易所模拟' : '实盘') : '模式待确认',
              pending: snap?.recovery?.stale ?? 0,
              uncertain: snap?.venue?.live && snap?.reconcile?.ok !== true,
              held: snap?.stats?.openPositions?.length ?? 0,
              equity: snap?.stats?.equity ?? snap?.session?.baselineEquity ?? null,
              signals,
              instruments: (snap?.instruments ?? []).map((it) => ({ key: it.key, label: it.label ?? it.key })),
            })
          }).catch(() => {})
          void readJson(`${MARKET_API}/health`).then((mh) => {
            if (!alive) return
            const sources = Array.isArray(mh?.sources) ? mh.sources : []
            const stale = sources.filter((s) => s?.state === 'stale').length
            setMarket({ session: mh?.session, stale, total: sources.length })
          }).catch(() => {})
          void readJson(`${QUANT_API}/agent`).then((a) => {
            if (alive) setAgent(a)
          }).catch(() => {})
          // 元始状态与其他轮询同频（15s 一次），仅在失败时静默记错，不影响其他视图。
          loadYuanxi()
        }
        poll()
        const id = setInterval(poll, 15000)
        return () => { alive = false; clearInterval(id); window.removeEventListener('d01:session', updateSession) }
      }, [])

      useEffect(() => {
        if (!dragging) return
        const onMove = (event) => {
          const el = bodyRef.current
          if (!el) return
          const rect = el.getBoundingClientRect()
          if (!rect.width) return
          const pct = ((event.clientX - rect.left) / rect.width) * 100
          setSplit(Math.max(28, Math.min(72, pct)))
        }
        const onUp = () => setDragging(false)
        document.addEventListener('mousemove', onMove)
        document.addEventListener('mouseup', onUp)
        return () => {
          document.removeEventListener('mousemove', onMove)
          document.removeEventListener('mouseup', onUp)
        }
      }, [dragging])

      // 拖拽结束后持久化分屏比例（拖拽过程中不写，避免高频写 localStorage）。
      useEffect(() => {
        if (!dragging) writePref({ split })
      }, [dragging, split])

      // 容器 < 760px 时切单屏（规格 29.1）。
      useEffect(() => {
        const el = shellRef.current
        if (!el) return
        const update = () => setNarrow(el.getBoundingClientRect().width < NARROW_PX)
        update()
        if (typeof ResizeObserver === 'undefined') return
        const ro = new ResizeObserver(update)
        ro.observe(el)
        return () => ro.disconnect()
      }, [])

      const running = status?.running === true
      const marketOpen = market?.session?.state === 'open' || market?.session?.state === 'break'
      const staleCount = market?.stale ?? 0

      const topAllowed = (key) => {
        if (!uiConfig) return true
        // 元始：专业/极简始终可见（极简保留模型入口，避免找不到）；自定义且由
        // 新版菜单设置（menuV2=true）保存时，尊重 ui.top 里是否包含 yuanxi。
        // 旧版自定义设置没有 yuanxi 字段（menuV2 缺省）→ 继续放行，避免升级后入口消失。
        if (key === 'yuanxi') {
          if (uiConfig.mode === 'custom' && uiConfig.menuV2 === true && Array.isArray(uiConfig.top)) return uiConfig.top.includes('yuanxi')
          return true
        }
        if (uiConfig.mode === 'simple') return ['cockpit', 'market', 'quant'].includes(key)
        if (uiConfig.mode === 'custom' && Array.isArray(uiConfig.top) && uiConfig.top.length) return uiConfig.top.includes(key)
        return true
      }

      useEffect(() => {
        if (uiConfig && !topAllowed(view)) setViewState('cockpit')
      }, [uiConfig, view])

      const navChip = (key, label) => h('span', {
        onClick: () => setView(key),
        style: {
          cursor: 'pointer',
          fontSize: 11.5,
          fontWeight: view === key ? 650 : 500,
          color: view === key ? INK : MUTED,
          padding: '3px 10px',
          borderRadius: 999,
          background: view === key ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
          border: `1px solid ${view === key ? LINE : 'transparent'}`,
          userSelect: 'none',
        },
      }, label)

      const header = h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          padding: '8px 12px', borderBottom: `1px solid ${LINE}`,
        },
      },
        // 品牌做成一个整体胸牌：图形 + 名称 + 量化，整体偏淡，不跟运行状态抢视线。
        h('span', {
          title: t('panel.name'),
          'aria-label': t('panel.name'),
          style: {
            display: 'inline-flex', alignItems: 'center', gap: 6,
            padding: '3px 9px 3px 6px', borderRadius: 8, flexShrink: 0,
            border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-2)',
            opacity: 0.66, userSelect: 'none',
          },
        },
          h('span', {
            style: {
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 18, height: 18, borderRadius: 5, flexShrink: 0,
              color: BRAND, background: 'rgba(59,130,246,0.10)',
            },
          }, h('svg', {
            width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true',
          },
          h('path', { d: 'M3 2.5h4.1a5.5 5.5 0 0 1 0 11H3z', stroke: 'currentColor', strokeWidth: 1.3, strokeLinejoin: 'round' }),
          h('path', { d: 'M6.1 5.4v5.2', stroke: 'currentColor', strokeWidth: 1.1, strokeLinecap: 'round' }))),
          h('span', { style: { display: 'flex', flexDirection: 'column', lineHeight: 1.05 } },
            h('span', { style: { fontSize: 10, fontWeight: 650, letterSpacing: '0.02em', color: INK } }, 'D-01 Cockpit'),
            h('span', { style: { fontSize: 7.5, color: MUTED, letterSpacing: '0.10em' } }, '量化 · QUANT'),
          ),
        ),
        h('span', {
          style: {
            fontSize: 9.5, fontWeight: 600, padding: '2px 8px', borderRadius: 999,
            color: running ? UP : MUTED,
            background: running ? 'rgba(229,72,77,0.12)' : 'var(--dsw-alias-bg-layer-2)',
            border: `1px solid ${running ? UP : LINE}`,
          },
        }, [status?.mode ?? '模式待确认', running ? t('cockpit.running') : t('cockpit.idle'),
          !running && status?.held ? `持仓 ${status.held}` : null, status?.pending ? `待确认 ${status.pending}` : null,
          status?.uncertain ? '对账待核对' : null].filter(Boolean).join(' · ')),
        market
          ? h('span', {
            style: {
              fontSize: 9.5, fontWeight: 600, padding: '2px 8px', borderRadius: 999,
              color: staleCount > 0 ? WARN : DOWN,
              background: 'var(--dsw-alias-bg-layer-2)',
              border: `1px solid ${staleCount > 0 ? WARN : DOWN}`,
            },
          }, `${staleCount > 0 ? t('cockpit.stale') : t('cockpit.fresh')} · ${marketOpen ? t('cockpit.marketOpen') : t('cockpit.marketClosed')}`)
          : null,
        h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 4, alignItems: 'center' } },
          COMMUNITY_LINK
            ? h('a', {
              href: COMMUNITY_LINK, target: '_blank', rel: 'noopener noreferrer',
              title: t('cockpit.community'),
              style: { fontSize: 11.5, color: MUTED, textDecoration: 'none', padding: '3px 8px', cursor: 'pointer', flexShrink: 0 },
            }, t('cockpit.community'))
            : null,
          topAllowed('cockpit') ? navChip('cockpit', t('cockpit.view.cockpit')) : null,
          topAllowed('market') ? navChip('market', t('cockpit.view.market')) : null,
          topAllowed('quant') ? navChip('quant', t('cockpit.view.quant')) : null,
          topAllowed('research') ? navChip('research', t('cockpit.view.research')) : null,
          topAllowed('agent') ? navChip('agent', t('cockpit.view.agent')) : null,
          topAllowed('yuanxi') ? navChip('yuanxi', t('cockpit.view.yuanxi')) : null),
      )

      let body
      if (view === 'agent') {
        const mode = agent?.mode ?? 'native'
        const lease = agent?.lease ?? null
        const isActive = agent?.isExternalActive === true
        const isPending = lease?.status === 'pending_user_approval'
        const modeLabel = isActive ? t('cockpit.agent.active') : isPending ? t('cockpit.agent.pending') : (mode === 'paused' ? t('cockpit.agent.paused') : t('cockpit.agent.native'))
        const modeColor = isActive ? UP : isPending ? WARN : (mode === 'paused' ? WARN : DOWN)
        const audit = Array.isArray(agent?.audit) ? agent.audit : []
        const btn = (label, suffix, primary, disabled) => h('button', {
          type: 'button',
          disabled: disabled || agentBusy,
          onClick: () => agentAction(suffix),
          style: {
            cursor: (disabled || agentBusy) ? 'not-allowed' : 'pointer',
            fontSize: 11.5, fontWeight: 600, padding: '5px 12px', borderRadius: 6,
            color: primary ? '#fff' : INK,
            background: primary ? BRAND : 'var(--dsw-alias-bg-layer-2)',
            border: `1px solid ${primary ? BRAND : LINE}`,
            opacity: (disabled || agentBusy) ? 0.5 : 1,
          },
        }, label)
        body = h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 12.5, fontWeight: 650, color: INK } }, t('cockpit.view.agent')),
            h('span', {
              style: {
                fontSize: 10, fontWeight: 650, padding: '3px 10px', borderRadius: 999,
                color: modeColor, background: 'var(--dsw-alias-bg-layer-2)', border: `1px solid ${modeColor}`,
              },
            }, modeLabel),
            h('span', { style: { fontSize: 11, color: MUTED } }, `${t('cockpit.agent.epoch')} ${agent?.fenceEpoch ?? 0}`)),
          lease
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: INK } },
              h('div', null, `${t('cockpit.agent.principal')}: ${lease.principal_id ?? '—'}`),
              h('div', null, `${t('cockpit.agent.leasescope')}: ${lease.scope_key ?? '—'} · ${t('cockpit.agent.mode')}: ${lease.mode ?? '—'}`))
            : h('div', { style: { fontSize: 11.5, color: MUTED } }, t('cockpit.agent.none')),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
            btn(t('cockpit.agent.approve'), 'approve', true, !isPending),
            btn(t('cockpit.agent.reject'), 'reject', false, !isPending && !isActive && !(mode === 'paused')),
            btn(t('cockpit.agent.reset'), 'reset', false, false)),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            h('div', { style: { fontSize: 11, fontWeight: 650, color: MUTED, marginBottom: 4 } }, t('cockpit.agent.audit')),
            audit.length
              ? audit.slice(0, 12).map((entry) => h('div', {
                key: entry.id,
                style: {
                  fontSize: 11, color: INK, padding: '4px 8px', borderRadius: 6,
                  background: 'var(--dsw-alias-bg-layer-2)', border: `1px solid ${LINE}`,
                  display: 'flex', gap: 8, alignItems: 'center', fontVariantNumeric: 'tabular-nums',
                },
              },
                h('span', { style: { color: MUTED, flexShrink: 0 } }, String(entry.id)),
                h('span', { style: { fontWeight: 600 } }, entry.action ?? '—'),
                h('span', { style: { color: MUTED, marginLeft: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.detail ? JSON.stringify(entry.detail) : '')))
              : h('div', { style: { fontSize: 11, color: MUTED } }, '—')))
      } else if (view === 'research') {
        const instruments = status?.instruments ?? []
        const keys = instruments.length ? instruments : [
          { key: 'BTCUSDT', label: 'BTC/USDT' },
          { key: 'ETHUSDT', label: 'ETH/USDT' },
          { key: 'SH000001', label: '上证指数' },
        ]
        const fmtPct = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v}%`)
        const statLine = (label, value) => h('div', null, `${label} ${value}`)
        const col = (title, r, accent) => h('div', {
          style: {
            flex: 1, minWidth: 200, padding: 12, borderRadius: 8,
            background: 'var(--dsw-alias-bg-layer-2)', border: `1px solid ${LINE}`,
            display: 'flex', flexDirection: 'column', gap: 6,
          },
        },
          h('div', { style: { fontSize: 11, fontWeight: 650, color: accent } }, title),
          r
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11.5, color: INK, fontVariantNumeric: 'tabular-nums' } },
              statLine(t('cockpit.research.trades'), r.trades),
              statLine(t('cockpit.research.pnl'), fmtPct(r.totalPnlPct)),
              statLine(t('cockpit.research.win'), r.winRate == null ? '—' : `${r.winRate}%`),
              statLine(t('cockpit.research.dd'), fmtPct(r.maxDrawdownPct)),
              statLine(t('cockpit.research.pf'), r.profitFactor ?? '—'))
            : h('div', { style: { fontSize: 11, color: MUTED } }, '—'))
        body = h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 12.5, fontWeight: 650, color: INK } }, t('cockpit.view.research')),
            h('select', {
              value: researchKey,
              onChange: (e) => setResearchKey(e.target.value),
              style: { fontSize: 11.5, padding: '4px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-2)', color: INK, border: `1px solid ${LINE}` },
            }, keys.map((it) => h('option', { key: it.key, value: it.key }, `${it.label} (${it.key})`))),
            h('button', {
              type: 'button',
              disabled: researchBusy,
              onClick: () => runResearch(researchKey),
              style: {
                cursor: researchBusy ? 'not-allowed' : 'pointer', fontSize: 11.5, fontWeight: 600,
                padding: '5px 12px', borderRadius: 6, color: '#fff', background: BRAND,
                border: `1px solid ${BRAND}`, opacity: researchBusy ? 0.5 : 1,
              },
            }, researchBusy ? t('cockpit.research.busy') : t('cockpit.research.run')),
            h('button', {
              type: 'button',
              title: '打开量化面板的演化图谱：证据、轨迹、经验与版本谱系',
              onClick: () => {
                setView('quant')
                setTimeout(() => {
                  try { window.dispatchEvent(new CustomEvent('d01-suite:evolution', { detail: {} })) } catch { /* no window */ }
                }, 80)
              },
              style: {
                cursor: 'pointer', fontSize: 11.5, fontWeight: 600,
                padding: '5px 12px', borderRadius: 6, color: INK, background: 'var(--dsw-alias-bg-layer-2)',
                border: `1px solid ${LINE}`,
              },
            }, '演化图谱'),
          ),
          h('div', { style: { fontSize: 10.5, color: MUTED } }, t('cockpit.research.hint')),
          (research && research.ok !== false)
            ? h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap' } },
              col(t('cockpit.research.normal'), research.normal, INK),
              col(t('cockpit.research.reverse'), research.reverse, WARN))
            : h('div', { style: { fontSize: 11, color: MUTED } }, research?.error ?? t('cockpit.research.empty')))
      } else if (view === 'yuanxi') {
        // ── 元始模型（YUANSHI）─────────────────────────────────────────────
        // 后端路由可能尚未上线、服务可能未启动：所有字段按「缺失也能渲染」处理。
        // 读取失败只显示降级提示并保留上一份快照；写操作失败只在页内报错，不抛出。
        const cfg = yuanxi?.config ?? {}
        const svc = yuanxi?.service ?? {}
        const cov = yuanxi?.coverage ?? {}
        const forecasts = Array.isArray(yuanxi?.forecasts) ? yuanxi.forecasts : []
        const allModels = Array.isArray(yuanxi?.models) ? yuanxi.models : []
        const isMacroModel = (m) => Boolean(m && typeof m === 'object' && (m.kind === 'macro' || m.kind === 'ys-macro'))
        const dedupeModels = (list) => {
          const seen = new Set()
          const out = []
          for (const m of list) {
            if (!m || typeof m !== 'object') continue
            const key = String(m.version ?? m.id ?? '')
            if (key && seen.has(key)) continue
            if (key) seen.add(key)
            out.push(m)
          }
          return out
        }
        // 宏观模型：yuanxi.macroModels 与 models[] 中 kind=macro 的并集去重（以 models 为主，兼容单独字段）。
        const macroList = dedupeModels([...(Array.isArray(yuanxi?.macroModels) ? yuanxi.macroModels : []), ...allModels.filter(isMacroModel)])
        // 统一/旧模型列表：排除宏观模型；统一效果卡与模型版本卡原逻辑只走这个列表。
        const unifiedList = allModels.filter((m) => !isMacroModel(m))
        // 兼容旧变量名；此后的统一模型逻辑只用非宏观列表。
        const models = unifiedList
        const jobs = Array.isArray(yuanxi?.jobs) ? yuanxi.jobs : []
        const enabled = cfg.enabled === true
        const healthy = svc.ok === true
        const mode = cfg.mode === 'advisory' ? 'advisory' : 'primary'
        // 当前模型：优先非宏观 active（统一/旧模型），其次宏观 active；activeVersion 仍以 service.activeVersion 为准。
        const activeModel = unifiedList.find((m) => m?.status === 'active') ?? macroList.find((m) => m?.status === 'active') ?? allModels.find((m) => m?.status === 'active') ?? null
        const activeVersion = svc.activeVersion ?? activeModel?.version ?? null
        const serviceError = yxDetail(svc.error)
        const lastError = yxDetail(yuanxi?.lastError)
        const lastRefresh = yuanxi && typeof yuanxi.lastRefresh === 'object' && yuanxi.lastRefresh ? yuanxi.lastRefresh : null
        // lastRefresh.errors 在后端是 { key: '错误' } 映射（空对象表示无错误）；数组/字符串也兼容。
        const refreshErrors = lastRefresh ? (() => {
          const raw = lastRefresh.errors
          if (raw == null || raw === '') return ''
          if (Array.isArray(raw)) return raw.map((item) => yxDetail(item)).filter(Boolean).join('; ')
          if (typeof raw === 'object') return Object.entries(raw).map(([key, value]) => `${key}: ${yxDetail(value)}`).join('; ')
          return yxDetail(raw)
        })() : ''
        const nowMs = (() => { const n = yxEpoch(svc.nowMs); return Number.isFinite(n) && n > 0 ? n : Date.now() })()
        const keyOf = (k) => yxText(typeof k === 'object' && k ? (k.key ?? k.symbol ?? '') : k, '')
        const coveredKeys = (Array.isArray(cov.covered) ? cov.covered : []).map(keyOf).filter(Boolean)
        const coverageKeys = (Array.isArray(cov.keys) ? cov.keys : []).map(keyOf).filter(Boolean)
        // 当前后端里 covered 与 keys 都等于全部 target；两者一致时不重复显示「全部标的」。
        const sameCoverage = coverageKeys.length > 0 && coverageKeys.join('|') === coveredKeys.join('|')
        // 后端在还没生成预测时也会返回每个标的的占位行（reason='no_forecast'）。
        // 全是占位行时按空态显示「等待预窗口刷新」，而不是一堆「无预测/过期」。
        const rowHasData = (f) => Boolean(f) && (
          f.madeAt != null || f.predictionId != null || f.entryMs != null || f.net != null || f.size != null
          || f.valid === true || f.late === true || f.upcoming === true || f.error != null
          || (typeof f.reason === 'string' && f.reason !== 'no_forecast')
        )
        const hasForecastData = forecasts.some(rowHasData)

        // 统一模型（YuanShi-Unified）识别：models 里可能混着旧 ys / mtf 版本，不能假设 models[0]。
        // 只有 kind==='unified' 或带对象型 profiles 的非宏观版本才渲染「统一模型效果」面板；旧状态完全走旧布局。
        const isUnifiedModel = (m) => Boolean(m && typeof m === 'object' && (m.kind === 'unified' || (m.kind !== 'macro' && m.profiles && typeof m.profiles === 'object' && !Array.isArray(m.profiles))))
        const unifiedModels = unifiedList.filter(isUnifiedModel)
        // 引擎标识统一显示 yuanshi：旧 unified 只是别名；macro 保持 macro（不归一到 yuanshi）。
        const engineRaw = yxText(yuanxi?.engine ?? cfg.engine ?? '', '').toLowerCase()
        const engineKind = engineRaw === 'unified' ? 'yuanshi' : engineRaw
        const unifiedEngine = engineKind === 'yuanshi'
        const macroEngine = engineKind === 'macro'
        // engine=macro 时统一模型效果卡隐藏（即使状态里残留旧统一模型）；空态卡只对 yuanshi 显示，macro 不会误报统一模型。
        const unified = macroEngine ? null : (unifiedModels.find((m) => m.status === 'active') ?? unifiedModels[0] ?? null)
        // 运行提示/设置用的设备与回退字段（平台新契约；缺失时降级不误报）。
        const cudaAvailable = typeof svc.cudaAvailable === 'boolean' ? svc.cudaAvailable : null
        const runDeviceRaw = yxText(svc.device ?? yuanxi?.device ?? '', '').toLowerCase()
        const runIsGpu = /cuda|gpu/.test(runDeviceRaw)
        const runIsCpu = /^cpu/.test(runDeviceRaw)
        const runDeviceTitle = [svc.gpuName, svc.torchVersion ? `torch ${svc.torchVersion}` : '', svc.torchCudaVersion ? `CUDA ${svc.torchCudaVersion}` : '', svc.device ? `device ${svc.device}` : ''].filter(Boolean).join(' · ') || undefined
        const fallbackInfo = yuanxi?.fallback && typeof yuanxi.fallback === 'object' ? yuanxi.fallback : null
        const runReasonText = (reason) => {
          if (!reason) return t('cockpit.yuanxi.run.reason.unknown')
          const key = `cockpit.yuanxi.run.reason.${String(reason).toLowerCase()}`
          const label = t(key)
          return label && label !== key ? label : yxText(reason)
        }

        const cardStyle = { display: 'flex', flexDirection: 'column', gap: 10, padding: 12, borderRadius: 8, background: 'var(--dsw-alias-bg-layer-2)', border: `1px solid ${LINE}` }
        const chipStyle = (color, small) => ({
          display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap',
          fontSize: small ? 9.5 : 10, fontWeight: 600, padding: '2px 8px', borderRadius: 999,
          color, background: 'var(--dsw-alias-bg-layer-2)', border: `1px solid ${color}`,
        })
        const chip = (label, color, small) => h('span', { style: chipStyle(color, small) }, label)
        const sectionTitle = (label, extra) => h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, label), extra ?? null)
      const actionBtn = (label, onClick, options = {}) => {
        const off = !!yxBusy || options.disabled === true
        return h('button', {
          type: 'button', disabled: off, title: options.title, onClick,
          ...(options.attrs && typeof options.attrs === 'object' ? options.attrs : {}),
          style: {
              cursor: off ? 'not-allowed' : 'pointer', fontSize: 11.5, fontWeight: 600,
              padding: '5px 12px', borderRadius: 6, whiteSpace: 'nowrap',
              color: options.primary ? '#fff' : INK,
              background: options.primary ? BRAND : 'var(--dsw-alias-bg-layer-2)',
              border: `1px solid ${options.primary ? BRAND : LINE}`,
              opacity: off ? 0.5 : 1,
            },
          }, label)
        }

        const thStyle = { textAlign: 'left', padding: '6px 8px', fontSize: 10, fontWeight: 650, color: MUTED, borderBottom: `1px solid ${LINE}`, whiteSpace: 'nowrap' }
        const tdStyle = { padding: '6px 8px', fontSize: 11, color: INK, borderBottom: `1px solid ${LINE}`, verticalAlign: 'top', whiteSpace: 'nowrap' }
        const th = (label) => h('th', { style: thStyle }, label)
        const td = (children, extra) => h('td', { style: extra ? { ...tdStyle, ...extra } : tdStyle }, children)

        // 文档 4.2：net/up/down 是原始小数收益（0.0033 = 33bp）；展示统一 ×100 成百分比，
        // 不做 >1 的猜测（lead 已确认 status 原样返回小数）。size 为 -0.60..0.60 相对仓位，直接显示。
        const fmtReturn = (value) => {
          if (value == null || value === '') return '—'
          const n = Number(value)
          if (!Number.isFinite(n)) return yxText(value)
          const pct = n * 100
          return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
        }
        const fmtSize = (value) => {
          if (value == null || value === '') return '—'
          const n = Number(value)
          if (!Number.isFinite(n)) return yxText(value)
          return `${n > 0 ? '+' : ''}${n.toFixed(4)}`
        }
        const fmtAge = (minutes) => {
          if (minutes == null) return '—'
          const m = Number(minutes)
          if (!Number.isFinite(m)) return '—'
          const v = Math.max(0, m)
          if (v >= 1440) return `${(v / 1440).toFixed(1)}d`
          if (v >= 120) return `${(v / 60).toFixed(1)}h`
          return `${Math.round(v)}m`
        }
        const fmtImprovement = (value) => {
          if (value == null || value === '') return '—'
          const n = Number(value)
          if (!Number.isFinite(n)) return yxText(value)
          const fixed = Math.abs(n) < 1 ? n.toFixed(4) : n.toFixed(2)
          return n > 0 ? `+${fixed}` : fixed
        }
        const dirText = (dir) => dir === 'long' ? `▲ ${t('cockpit.yuanxi.long')}` : dir === 'short' ? `▼ ${t('cockpit.yuanxi.short')}` : dir === 'flat' ? t('cockpit.yuanxi.flat') : yxText(dir)
        const dirColor = (dir) => dir === 'long' ? UP : dir === 'short' ? DOWN : MUTED

        // 后端 forecastView 还会给出 upcoming / reason（no_forecast、upcoming、not_active、expired、
        // late 或校验错误文本）。按它映射成 有效/迟到/过期/错误 以及 待入场/无预测，避免把
        // 盘前尚未入场的预测显示成「过期」，也避免把还没生成预测的行显示成「过期」。
        const forecastState = (f) => {
          const status = typeof f?.status === 'string' ? f.status.toLowerCase() : ''
          const reason = typeof f?.reason === 'string' ? f.reason.toLowerCase() : ''
          // 低置信 / 尚无 live / 等待下一 live 边界 / 版本切换 / 未上线 都是正常状态：灰色提示，不是错误。
          // 只有真正的 error/校验错误才用红色 error 态（见下）。
          if (reason === 'no_forecast' || reason === 'no_live_forecast') return { key: 'none', label: t('cockpit.yuanxi.statusWaitingForecast'), color: MUTED }
          if (reason === 'low_confidence') return { key: 'none', label: t('cockpit.yuanxi.statusLowConfidence'), color: MUTED }
          if (reason === 'awaiting_live') return { key: 'none', label: t('cockpit.yuanxi.statusAwaitingLive'), color: MUTED }
          if (reason === 'version_mismatch') return { key: 'none', label: t('cockpit.yuanxi.statusVersionMismatch'), color: MUTED }
          if (reason === 'deploy_inactive') return { key: 'none', label: t('cockpit.yuanxi.statusDeployInactive'), color: MUTED }
          if (f?.error != null || status === 'error' || status === 'failed') return { key: 'error', label: t('cockpit.yuanxi.statusError'), color: UP }
          if (f?.late === true || status === 'late' || reason === 'late') return { key: 'late', label: t('cockpit.yuanxi.statusLate'), color: WARN }
          if (f?.upcoming === true || status === 'upcoming' || reason === 'upcoming' || reason === 'not_active') return { key: 'upcoming', label: t('cockpit.yuanxi.statusUpcoming'), color: BRAND }
          const hasData = f?.madeAt != null || f?.entryMs != null || f?.predictionId != null || f?.net != null || f?.size != null
          if (!hasData && f?.valid !== true) return { key: 'none', label: t('cockpit.yuanxi.statusNone'), color: MUTED }
          const validUntil = yxEpoch(f?.validUntilMs)
          const expired = f?.valid === false || status === 'expired' || status === 'stale' || reason === 'expired' || reason === 'stale'
            || (f?.valid !== true && Number.isFinite(validUntil) && validUntil > 0 && nowMs > validUntil)
          if (expired) {
            // 不是「过期」而是校验错误（如方向与 size 冲突、字段非法）：用错误态把原因显示出来。
            if (f?.valid === false && reason && reason !== 'expired' && reason !== 'stale') return { key: 'error', label: t('cockpit.yuanxi.statusError'), color: UP }
            return { key: 'expired', label: t('cockpit.yuanxi.statusExpired'), color: MUTED }
          }
          if (f?.valid === true || status === 'valid' || status === 'ok') return { key: 'valid', label: t('cockpit.yuanxi.statusValid'), color: DOWN }
          return { key: 'unknown', label: yxText(f?.status), color: MUTED }
        }

        // status 的 models 已带 gatePassed/promotable（lead 确认），优先用它们；
        // 同时兼容只有 gate:{passed,improvement} 或 bootstrap 的旧形态。
        const gateOf = (m) => {
          const raw = m?.gate
          let passed = null
          if (typeof m?.gatePassed === 'boolean') passed = m.gatePassed
          else if (typeof raw === 'boolean') passed = raw
          else if (typeof raw === 'string') {
            const low = raw.toLowerCase()
            if (['passed', 'pass', 'ok', 'bootstrap'].includes(low)) passed = true
            else if (['failed', 'fail', 'rejected'].includes(low)) passed = false
          } else if (raw && typeof raw === 'object') {
            if (raw.passed === true || raw.ok === true || raw.pass === true || raw.bootstrap === true) passed = true
            else if (raw.passed === false || raw.ok === false || raw.pass === false) passed = false
          }
          if (passed == null && m?.bootstrap === true) passed = true
          if (passed == null && typeof m?.promotable === 'boolean' && (m?.status === 'shadow' || m?.status === 'archived')) passed = m.promotable
          const improvement = raw && typeof raw === 'object' ? (raw.improvement ?? raw.improvementPct ?? raw.improvement_pct ?? null) : null
          return { passed, improvement }
        }
        const canPromoteModel = (m, statusRaw, gate, versionRaw) => {
          if (versionRaw == null || versionRaw === '') return false
          if (statusRaw !== 'shadow' && statusRaw !== 'archived') return false
          if (typeof m?.promotable === 'boolean') return m.promotable === true
          return gate.passed !== false
        }
        const modelStatusColor = (s) => s === 'active' ? DOWN : s === 'shadow' ? BRAND : s === 'rejected' ? UP : MUTED
        const modelStatusLabel = (s) => {
          const key = `cockpit.yuanxi.model.${s}`
          const label = t(key)
          return label && label !== key ? label : yxText(s)
        }

        const jobEpoch = (j) => yxEpoch(j?.created_at ?? j?.createdAt ?? j?.created ?? j?.at)
        const recentJobs = jobs
          .map((job, index) => ({ job, index, at: jobEpoch(job) }))
          .sort((a, b) => (Number.isFinite(b.at) && b.at > 0 ? b.at : -1) - (Number.isFinite(a.at) && a.at > 0 ? a.at : -1) || a.index - b.index)
          .slice(0, 8)
          .map((entry) => entry.job)
        const jobColor = (s) => {
          const low = String(s ?? '').toLowerCase()
          if (['succeeded', 'success', 'completed', 'complete', 'done', 'ok'].includes(low)) return DOWN
          if (['failed', 'failure', 'error', 'interrupted', 'cancelled', 'canceled'].includes(low)) return UP
          if (['running', 'training', 'in_progress', 'started'].includes(low)) return WARN
          return MUTED
        }
        const jobOutcome = (job) => {
          const bits = []
          const err = job?.error ?? job?.reason ?? job?.result?.error
          if (err != null && err !== '') bits.push(yxDetail(err?.message ?? err))
          const ver = job?.modelVersion ?? job?.model_version ?? job?.version ?? job?.result?.modelVersion ?? job?.result?.model_version ?? job?.result?.version ?? job?.output?.version ?? job?.artifact?.version
          if (ver != null && ver !== '') bits.push(`v ${yxText(ver)}`)
          const gate = job?.gate ?? job?.result?.gate
          if (gate != null) bits.push(`gate ${gate.passed === true ? '✓' : gate.passed === false ? '✗' : yxDetail(gate.passed ?? gate)}`)
          if (job?.result != null && typeof job.result !== 'object') bits.push(yxText(job.result))
          const extra = job?.details ?? job?.detail ?? job?.message ?? job?.metrics ?? job?.result?.metrics ?? job?.result?.message ?? job?.result?.details
          if (extra != null && extra !== '') bits.push(yxDetail(extra))
          return bits.length ? bits.join(' · ') : '—'
        }

        const serviceLabel = yxLoadError ? t('cockpit.yuanxi.disconnected') : healthy ? t('cockpit.yuanxi.healthy') : enabled ? t('cockpit.yuanxi.unhealthy') : t('cockpit.yuanxi.serviceDisabled')
        const serviceColor = yxLoadError ? UP : healthy ? DOWN : enabled ? UP : MUTED
        const boolLabel = (v) => v === true ? t('cockpit.yuanxi.on') : v === false ? t('cockpit.yuanxi.off') : '—'
        const autoTrain = cfg.autoTrainEnabled ?? svc.autoTrain
        const autoPromote = cfg.autoPromote ?? svc.autoPromote

        const errLines = []
        if (yxLoadError) errLines.push({ key: 'load', text: `${t('cockpit.yuanxi.disconnected')} · ${yxLoadError}` })
        if (serviceError && serviceError !== yxLoadError) errLines.push({ key: 'service', text: `${t('cockpit.yuanxi.serviceError')}: ${serviceError}` })
        if (lastError && lastError !== serviceError) errLines.push({ key: 'last', text: `${t('cockpit.yuanxi.lastError')}: ${lastError}` })
        if (yxActionError) errLines.push({ key: 'action', text: `${t('cockpit.yuanxi.actionFailed')}: ${yxActionError}` })

        const saveBaseUrl = () => {
          if (yxBusy) return
          const url = yxBaseUrl.trim()
          if (!url) { setYxActionError(t('cockpit.yuanxi.baseUrlEmpty')); return }
          yxAct('baseUrl', 'config', { baseUrl: url }, 'cockpit.yuanxi.saved')
        }
        const savePolicy = () => {
          if (yxBusy) return
          yxAct('policy', 'config', { stalePolicy: yxStalePolicy === 'hold' ? 'hold' : 'flatten' }, 'cockpit.yuanxi.saved')
        }

        const statusCard = h('div', { style: cardStyle },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 12.5, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.title')),
            chip(enabled ? t('cockpit.yuanxi.enabled') : t('cockpit.yuanxi.disabled'), enabled ? DOWN : MUTED),
            chip(serviceLabel, serviceColor),
            engineKind ? chip(`${t('cockpit.yuanxi.unified.engine')} ${engineKind}`, macroEngine ? DOWN : BRAND) : null,
            h('span', { style: { fontSize: 11, color: MUTED } }, `${t('cockpit.yuanxi.activeVersion')} ${yxText(activeVersion)}`),
            h('span', { style: { fontSize: 11, color: MUTED } }, `${t('cockpit.yuanxi.venue')} ${yxText(cfg.venue ?? cov.venue)}`),
            h('span', { style: { fontSize: 11, color: MUTED } }, `${t('cockpit.yuanxi.mode')} ${mode === 'advisory' ? t('cockpit.yuanxi.advisory') : t('cockpit.yuanxi.primary')}`),
            h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } },
              actionBtn(yxBusy === 'enabled' ? t('cockpit.yuanxi.saving') : enabled ? t('cockpit.yuanxi.disable') : t('cockpit.yuanxi.enable'),
                () => yxAct('enabled', 'config', { enabled: !enabled }, enabled ? 'cockpit.yuanxi.disabledDone' : 'cockpit.yuanxi.enabledDone'),
                { primary: !enabled }),
              actionBtn(yxBusy === 'mode' ? t('cockpit.yuanxi.saving') : mode === 'advisory' ? t('cockpit.yuanxi.toPrimary') : t('cockpit.yuanxi.toAdvisory'),
                () => yxAct('mode', 'config', { mode: mode === 'advisory' ? 'primary' : 'advisory' }, 'cockpit.yuanxi.saved')),
              actionBtn(yxBusy === 'refresh' ? t('cockpit.yuanxi.refreshing') : t('cockpit.yuanxi.refresh'),
                () => yxAct('refresh', 'refresh', {}, 'cockpit.yuanxi.refreshed'), { primary: true }))),
          h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.hint')),
          errLines.length
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
              errLines.map((line) => h('div', { key: line.key, title: line.text, style: { fontSize: 11, color: UP, lineHeight: 1.55, wordBreak: 'break-word' } }, line.text)))
            : null,
          yxNotice ? h('div', { style: { fontSize: 11, color: DOWN, lineHeight: 1.55 } }, yxNotice) : null,
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: MUTED, lineHeight: 1.55 } },
            h('div', null,
              h('span', { style: { fontWeight: 600, color: INK } }, t('cockpit.yuanxi.coverage')),
              `: ${coveredKeys.length ? coveredKeys.join(' · ') : '—'}`,
              coverageKeys.length && !sameCoverage ? `　${t('cockpit.yuanxi.keys')}: ${coverageKeys.join(' · ')}` : ''),
            h('div', null,
              `${t('cockpit.yuanxi.lastRefresh')}: ${lastRefresh ? yxTime(lastRefresh.at ?? lastRefresh.atMs ?? lastRefresh.time) : '—'}`,
              lastRefresh?.entryMs != null ? ` · entry ${yxTime(lastRefresh.entryMs)}` : '',
              lastRefresh?.saved != null ? ` · ${t('cockpit.yuanxi.lastRefreshSaved')} ${lastRefresh.saved}${lastRefresh.expected != null ? `/${lastRefresh.expected}` : ''}` : '',
              lastRefresh?.ok === false ? ` · ${t('cockpit.yuanxi.lastRefreshFailed')}` : ''),
            refreshErrors
              ? h('div', { title: refreshErrors, style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' } }, `${t('cockpit.yuanxi.refreshErrors')}: ${refreshErrors}`)
              : null))

        const inputStyle = { fontSize: 11.5, padding: '5px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-2)', color: INK, border: `1px solid ${LINE}`, flex: '1 1 240px', minWidth: 160, boxSizing: 'border-box' }
        const selectStyle = { fontSize: 11.5, padding: '5px 8px', borderRadius: 6, background: 'var(--dsw-alias-bg-layer-2)', color: INK, border: `1px solid ${LINE}`, maxWidth: '100%' }
        const configCard = h('div', { style: cardStyle },
          sectionTitle(t('cockpit.yuanxi.config')),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11, color: MUTED, minWidth: 110 } }, t('cockpit.yuanxi.baseUrl')),
            h('input', {
              type: 'text', value: yxBaseUrl, placeholder: 'http://127.0.0.1:8787', spellCheck: false,
              'aria-label': t('cockpit.yuanxi.baseUrl'),
              onChange: (e) => setYxBaseUrl(e.target.value ?? ''),
              onKeyDown: (e) => { if (e.key === 'Enter') saveBaseUrl() },
              style: inputStyle,
            }),
            actionBtn(yxBusy === 'baseUrl' ? t('cockpit.yuanxi.saving') : t('cockpit.yuanxi.saveBaseUrl'), saveBaseUrl)),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11, color: MUTED, minWidth: 110 } }, t('cockpit.yuanxi.stalePolicy')),
            h('select', {
              value: yxStalePolicy, 'aria-label': t('cockpit.yuanxi.stalePolicy'),
              onChange: (e) => setYxStalePolicy(e.target.value === 'hold' ? 'hold' : 'flatten'),
              style: selectStyle,
            },
              h('option', { value: 'flatten' }, t('cockpit.yuanxi.staleFlatten')),
              h('option', { value: 'hold' }, t('cockpit.yuanxi.staleHold'))),
            actionBtn(yxBusy === 'policy' ? t('cockpit.yuanxi.saving') : t('cockpit.yuanxi.savePolicy'), savePolicy),
            chip(`${t('cockpit.yuanxi.autoTrain')} ${boolLabel(autoTrain)}`, autoTrain === true ? DOWN : MUTED),
            chip(`${t('cockpit.yuanxi.autoPromote')} ${boolLabel(autoPromote)}`, autoPromote === true ? DOWN : MUTED)),
          h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.configReadonly')))

        // ── 统一模型（YuanShi-Unified）效果：只读展示，沿用现有刷新/训练按钮与轮询 ──
        // models[] 里的统一模型带 kind:'unified' + profiles；旧 ys/mtf 没有这些字段，unified 为 null，
        // 本卡片完全不渲染，旧布局与旧测试不受影响。所有字段缺失时降级为「—」/空态，不抛错。
        let unifiedCard = null
        if (unified) {
          const YX_TF_ORDER = ['3m', '5m', '15m', '1h', '4h', '8h', '12h', '24h']
          const uTw = unified.training && typeof unified.training === 'object' ? unified.training : {}
          const uGate = unified.gate && typeof unified.gate === 'object' ? unified.gate : {}
          const uMetrics = unified.metrics && typeof unified.metrics === 'object' ? unified.metrics : {}
          const uOverallSrc = uMetrics.overall && typeof uMetrics.overall === 'object' ? uMetrics.overall : uMetrics
          const numOf = (v) => { if (v == null || v === '' || typeof v === 'boolean') return null; const n = Number(v); return Number.isFinite(n) ? n : null }
          // 方向准确率按 0..1 的小数展示为百分比（若后端已是百分数则原样保留）。
          const fmtAcc = (v) => { const n = numOf(v); if (n == null) return '—'; return `${(n <= 1 ? n * 100 : n).toFixed(1)}%` }
          // lead 确认：val_net_mean / cum_net 都是原始小数收益，×10000 显示 bp（0.0000702 → +0.70 bp）。
          // 负值用红色警示（按需求：负值红色）；正值用主题的 DOWN 绿色。
          const fmtBp = (v) => {
            const n = numOf(v)
            if (n == null) return '—'
            const bp = n * 10000
            if (Math.abs(bp) < 0.005) return '0.0 bp'
            return `${bp > 0 ? '+' : ''}${bp.toFixed(Math.abs(bp) < 1 ? 2 : 1)} bp`
          }
          const fmtLoss = (v) => { const n = numOf(v); return n == null ? '—' : n.toFixed(4) }
          const fmtInt = (v) => { const n = numOf(v); return n == null ? '—' : String(Math.round(n)) }
          const netColor = (v) => { const n = numOf(v); return n == null ? MUTED : n < 0 ? UP : n > 0 ? DOWN : MUTED }
          const fmtDuration = (ms) => {
            const n = numOf(ms)
            if (n == null) return '—'
            if (n >= 3600000) return `${Math.floor(n / 3600000)}h ${Math.round((n % 3600000) / 60000)}m`
            if (n >= 60000) return `${Math.floor(n / 60000)}m ${Math.round((n % 60000) / 1000)}s`
            if (n >= 1000) return `${(n / 1000).toFixed(1)}s`
            return `${Math.round(n)}ms`
          }
          const fmtMem = (mb) => {
            const n = numOf(mb)
            if (n == null) return '—'
            return n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${Math.round(n)} MB`
          }

          // 运行设备：/health 的 device 优先（无 GPU 时这里会是 CPU），
          // 服务不可用/未上报时才退回模型训练时记录的 device；训练设备保留在 tooltip。
          const runtimeDeviceValue = svc.device ?? yuanxi?.device ?? ''
          const trainingDeviceValue = unified.device ?? uTw.device ?? ''
          const deviceValue = runtimeDeviceValue || trainingDeviceValue || ''
          const deviceRaw = typeof deviceValue === 'object' && deviceValue ? yxText(deviceValue.type ?? deviceValue.name ?? deviceValue.device ?? '', '') : yxText(deviceValue, '')
          const isGpu = /cuda|gpu/i.test(deviceRaw)
          const deviceLabel = !deviceRaw ? '—' : isGpu ? (deviceRaw.toLowerCase() === 'gpu' ? 'GPU' : `GPU · ${deviceRaw.toUpperCase()}`) : /^cpu/i.test(deviceRaw) ? 'CPU' : deviceRaw
          const trainingDeviceRaw = typeof trainingDeviceValue === 'object' && trainingDeviceValue ? yxText(trainingDeviceValue.type ?? trainingDeviceValue.name ?? trainingDeviceValue.device ?? '', '') : yxText(trainingDeviceValue, '')
          const deviceTitle = trainingDeviceRaw ? `${t('cockpit.yuanxi.unified.trainingDevice')}: ${trainingDeviceRaw}` : undefined
          const architecture = yxText(unified.architecture ?? unified.arch ?? '', '')
          const inputDim = unified.input_dim ?? unified.inputDim ?? unified.input_dimension ?? null
          const versionText = yxText(unified.version ?? unified.id ?? '—')
          const uStatus = typeof unified.status === 'string'
            ? unified.status.toLowerCase()
            : (svc.activeVersion != null && String(svc.activeVersion) === versionText ? 'active' : '')

          // profiles：按 context_timeframes / 默认周期顺序排（3m→24h），同周期按 horizon 升序。
          // gate 优先取 profiles[key].gate，再取统一 gate.profiles[key]；passed 可用 passed_profiles /
          // rejected_profiles 兜底；reasons 合并两处，保证 rejected 行能看到原因。
          const tfOrder = Array.isArray(unified.context_timeframes) && unified.context_timeframes.length ? unified.context_timeframes.map((tf) => String(tf)) : YX_TF_ORDER
          const tfRank = (tf) => {
            const i = tfOrder.indexOf(tf)
            if (i >= 0) return i
            const j = YX_TF_ORDER.indexOf(tf)
            return j >= 0 ? 100 + j : 200
          }
          const profilesRaw = unified.profiles && typeof unified.profiles === 'object' ? unified.profiles : {}
          const passedProfiles = Array.isArray(uGate.passed_profiles) ? uGate.passed_profiles.map(String) : []
          const rejectedProfiles = Array.isArray(uGate.rejected_profiles) ? uGate.rejected_profiles.map(String) : []
          const gateProfilesMap = uGate.profiles && typeof uGate.profiles === 'object' ? uGate.profiles : {}
          const reasonsOf = (gate) => {
            const out = []
            const push = (r) => {
              if (r == null || r === '') return
              if (Array.isArray(r)) { r.forEach(push); return }
              if (typeof r === 'string') { out.push(r); return }
              if (typeof r === 'object') { out.push(yxDetail(r.message ?? r.reason ?? r.code ?? r)); return }
              out.push(String(r))
            }
            push(gate?.reasons)
            push(gate?.reason)
            return out
          }
          const profileRows = Object.entries(profilesRaw).map(([key, raw], index) => {
            const p = raw && typeof raw === 'object' ? raw : {}
            const pm = p.metrics && typeof p.metrics === 'object' ? p.metrics : p
            const parts = String(key).split('|')
            const gateKey = String(key)
            const ownGate = p.gate && typeof p.gate === 'object' ? p.gate : null
            const globalGate = gateProfilesMap[gateKey] && typeof gateProfilesMap[gateKey] === 'object' ? gateProfilesMap[gateKey] : null
            const gateRaw = ownGate ?? globalGate
            let passed = null
            if (ownGate && typeof ownGate.passed === 'boolean') passed = ownGate.passed
            else if (globalGate && typeof globalGate.passed === 'boolean') passed = globalGate.passed
            else if (passedProfiles.includes(gateKey)) passed = true
            else if (rejectedProfiles.includes(gateKey)) passed = false
            else if (typeof p.passed === 'boolean') passed = p.passed
            else if (typeof pm.passed === 'boolean') passed = pm.passed
            // profile.gate.reasons 与统一 gate.profiles[key].reasons 任一处有都展示（并集去重）。
            const reasons = [...new Set([...reasonsOf(gateRaw), ...reasonsOf(ownGate), ...reasonsOf(globalGate), ...reasonsOf(p)])]
            return {
              key: gateKey, index,
              timeframe: yxText(p.timeframe ?? parts[0] ?? '—'),
              horizon: p.horizon_bars ?? p.horizonBars ?? (parts[1] != null ? parts[1] : '—'),
              passed, reasons,
              acc: pm.direction_accuracy ?? p.direction_accuracy ?? null,
              net: pm.val_net_mean ?? p.val_net_mean ?? null,
              loss: pm.val_loss ?? p.val_loss ?? null,
              samples: p.val_samples ?? pm.val_samples ?? null,
              trades: p.trades ?? pm.trades ?? null,
              profile: p,
            }
          }).sort((a, b) => tfRank(a.timeframe) - tfRank(b.timeframe) || (Number(a.horizon) || 0) - (Number(b.horizon) || 0) || a.index - b.index)

          const passedCount = profileRows.filter((row) => row.passed === true).length
          const rejectedCount = profileRows.filter((row) => row.passed === false).length
          const passedTotal = passedProfiles.length || passedCount
          const rejectedTotal = rejectedProfiles.length || rejectedCount
          // 默认选中：显式 active_profile → config.timeframe/horizonBars 对应的当前周期 → 第一个通过行 → 第一行。
          // 用户点击表格行后以 yxProfileKey 为准；若新快照里没有该 key 则回退。
          const preferredTf = String(cfg.timeframe ?? '').toLowerCase()
          const preferredH = numOf(cfg.horizonBars ?? cfg.horizon_bars)
          const explicitActive = unified.active_profile ?? unified.activeProfile ?? yuanxi?.activeProfile ?? yuanxi?.service?.activeProfile ?? null
          const passedKeys = passedProfiles.length ? passedProfiles : profileRows.filter((row) => row.passed === true).map((row) => row.key)
          const preferredRow = preferredTf
            ? (profileRows.find((row) => row.timeframe === preferredTf && (preferredH == null || Number(row.horizon) === preferredH)) ?? profileRows.find((row) => row.timeframe === preferredTf))
            : null
          const defaultKey = (explicitActive != null && profileRows.some((row) => row.key === String(explicitActive)) ? String(explicitActive) : null)
            ?? preferredRow?.key
            ?? passedKeys.find((key) => profileRows.some((row) => row.key === key))
            ?? profileRows[0]?.key
            ?? ''
          const selectedKey = yxProfileKey != null && profileRows.some((row) => row.key === String(yxProfileKey)) ? String(yxProfileKey) : defaultKey
          const selectedRow = profileRows.find((row) => row.key === selectedKey) ?? null

          const sampleSum = profileRows.reduce((sum, row) => sum + (numOf(row.samples) ?? 0), 0)
          const totalSamples = numOf(uMetrics.val_samples ?? uOverallSrc.val_samples ?? unified.val_samples) ?? (sampleSum > 0 ? sampleSum : null)
          const overallAcc = uOverallSrc.direction_accuracy ?? uMetrics.direction_accuracy ?? null
          const overallNet = uOverallSrc.val_net_mean ?? uMetrics.val_net_mean ?? null
          const durationMs = uTw.duration_ms ?? uTw.durationMs ?? uTw.train_duration_ms ?? uTw.duration ?? null
          const peakMemMb = uTw.peak_gpu_memory_mb ?? uTw.peakGpuMemoryMb ?? uTw.gpu_memory_mb ?? uTw.peak_memory_mb ?? uTw.peak_vram_mb ?? null
          const epochs = uTw.epochs ?? uTw.epoch ?? null
          const batchSize = uTw.batch_size ?? uTw.batchSize ?? null
          const lr = uTw.lr ?? uTw.learning_rate ?? uTw.learningRate ?? null
          const ctxTfs = Array.isArray(unified.context_timeframes) ? unified.context_timeframes.map((tf) => String(tf)) : []
          const paramsBits = []
          if (epochs != null) paramsBits.push(`epochs ${yxText(epochs)}`)
          if (batchSize != null) paramsBits.push(`batch ${yxText(batchSize)}`)
          if (lr != null) paramsBits.push(`lr ${yxText(lr)}`)
          const paramsText = paramsBits.join(' · ')

          // 纯 SVG 小图：0 轴（zero:true）与任意折线；不引入依赖。x 用序号等距，y 按数据域映射。
          const spark = (seriesList, { zero = false, label = 'chart' } = {}) => {
            const valid = (Array.isArray(seriesList) ? seriesList : []).filter((s) => s && Array.isArray(s.values) && s.values.length >= 2 && s.values.every((v) => Number.isFinite(v)))
            if (!valid.length) return null
            const all = valid.flatMap((s) => s.values)
            let lo = Math.min(...all)
            let hi = Math.max(...all)
            if (zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0) }
            if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null
            if (lo === hi) { const pad = Math.abs(lo || 1) * 0.1 || 1; lo -= pad; hi += pad }
            const W = 320
            const H = 72
            const padX = 5
            const padY = 7
            const px = (i, len) => padX + (len <= 1 ? 0 : (i / (len - 1)) * (W - padX * 2))
            const py = (v) => padY + ((hi - v) / (hi - lo)) * (H - padY * 2)
            const zeroY = py(0)
            return h('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': label, style: { width: '100%', height: 78, display: 'block' } },
              zero && lo <= 0 && hi >= 0
                ? h('line', { x1: padX, x2: W - padX, y1: zeroY, y2: zeroY, stroke: MUTED, strokeWidth: 1, strokeDasharray: '3 3', vectorEffect: 'non-scaling-stroke', opacity: 0.75 })
                : null,
              valid.map((s, si) => h('polyline', {
                key: `series-${si}`,
                points: s.values.map((v, i) => `${px(i, s.values.length).toFixed(1)},${py(v).toFixed(1)}`).join(' '),
                fill: 'none', stroke: s.color ?? BRAND, strokeWidth: 1.8, strokeLinejoin: 'round', strokeLinecap: 'round',
                strokeDasharray: s.dash ? '4 3' : undefined, vectorEffect: 'non-scaling-stroke',
              })))
          }
          const chartCard = (title, right, svg, footer) => h('div', { style: { flex: '1 1 260px', minWidth: 220, padding: 10, borderRadius: 8, border: `1px solid ${LINE}`, display: 'flex', flexDirection: 'column', gap: 4 } },
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 10.5, fontWeight: 650, color: MUTED } }, title),
              right != null ? h('span', { style: { marginLeft: 'auto', fontSize: 11.5, fontWeight: 650, fontVariantNumeric: 'tabular-nums' } }, right) : null),
            svg,
            footer ? h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.5 } }, footer) : null)

          // 选中 profile 的验证累计收益曲线：cum_net 是小数，×10000 显示 bp；含 0 轴，终点颜色按正负。
          // 空数组/空对象视为缺失，继续走下一层 fallback（例如 profile 无 history 时用模型级 training_history）。
          const nonEmpty = (item) => (Array.isArray(item) && item.length > 0) || (Boolean(item) && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length > 0)
          const rawCurve = selectedRow
            ? ([selectedRow.profile.val_curve, selectedRow.profile.valCurve, selectedRow.profile.curve].find(nonEmpty) ?? null)
            : null
          const curvePoints = (Array.isArray(rawCurve) ? rawCurve : []).map((pt, i) => {
            if (typeof pt === 'number') return Number.isFinite(pt) ? { x: i, y: pt } : null
            if (!pt || typeof pt !== 'object') return null
            const y = numOf(pt.cum_net ?? pt.cumNet ?? pt.cumulative_net ?? pt.cumulative ?? pt.value)
            if (y == null) return null
            const xr = yxEpoch(pt.entry_ms ?? pt.entryMs ?? pt.at ?? pt.time)
            return { x: Number.isFinite(xr) ? xr : i, y }
          }).filter(Boolean).sort((a, b) => a.x - b.x)
          const curveVals = curvePoints.map((pt) => pt.y)
          const curveLast = curveVals.length ? curveVals[curveVals.length - 1] : null
          const curveColor = curveLast == null ? MUTED : curveLast < 0 ? UP : DOWN
          const curveSvg = spark([{ values: curveVals, color: curveColor }], { zero: true, label: t('cockpit.yuanxi.unified.valCurve') })
          const curveFooter = curvePoints.length >= 2
            ? `${yxTime(curvePoints[0].x)} → ${yxTime(curvePoints[curvePoints.length - 1].x)} · ${curvePoints.length} ${t('cockpit.yuanxi.unified.points')}`
            : ''
          const curveCard = curveSvg
            ? chartCard(t('cockpit.yuanxi.unified.valCurve'), h('span', { style: { color: curveColor } }, fmtBp(curveLast)), curveSvg, curveFooter)
            : null

          // 训练损失：lead 统一为 [{epoch, train_loss}]；同时兼容 [{loss}]、[{val_loss}]、{train_loss:[...]}。
          // 没有 training_history 就不画；有 val_loss 时用虚线叠加。
          const rawHistory = selectedRow
            ? ([selectedRow.profile.training_history, selectedRow.profile.trainingHistory, unified.training_history, unified.trainingHistory, uTw.training_history, uTw.history].find(nonEmpty) ?? null)
            : null
          const historyPoints = []
          if (Array.isArray(rawHistory)) {
            rawHistory.forEach((item, i) => {
              if (typeof item === 'number') { if (Number.isFinite(item)) historyPoints.push({ train: item, val: null }); return }
              if (!item || typeof item !== 'object') return
              const tr = numOf(item.train_loss ?? item.trainLoss ?? item.loss ?? item.train ?? item.value)
              const va = numOf(item.val_loss ?? item.valLoss ?? item.val ?? item.validation_loss)
              if (tr == null && va == null) return
              historyPoints.push({ train: tr, val: va })
            })
          } else if (rawHistory && typeof rawHistory === 'object') {
            const trArr = Array.isArray(rawHistory.train_loss) ? rawHistory.train_loss : Array.isArray(rawHistory.train) ? rawHistory.train : []
            const vaArr = Array.isArray(rawHistory.val_loss) ? rawHistory.val_loss : Array.isArray(rawHistory.val) ? rawHistory.val : []
            const len = Math.max(trArr.length, vaArr.length)
            for (let i = 0; i < len; i++) {
              const tr = numOf(trArr[i])
              const va = numOf(vaArr[i])
              if (tr == null && va == null) continue
              historyPoints.push({ train: tr, val: va })
            }
          }
          const trainVals = historyPoints.filter((pt) => pt.train != null).map((pt) => pt.train)
          const valVals = historyPoints.filter((pt) => pt.val != null).map((pt) => pt.val)
          const lossSeries = []
          if (trainVals.length >= 2) lossSeries.push({ values: trainVals, color: BRAND })
          if (valVals.length >= 2) lossSeries.push({ values: valVals, color: WARN, dash: true })
          const lossSvg = spark(lossSeries, { zero: false, label: t('cockpit.yuanxi.unified.trainLoss') })
          const lossLast = trainVals.length ? trainVals[trainVals.length - 1] : (valVals.length ? valVals[valVals.length - 1] : null)
          const lossColor = trainVals.length >= 2 ? BRAND : WARN
          const lossFooterBits = []
          if (historyPoints.length) lossFooterBits.push(`${historyPoints.length} ${t('cockpit.yuanxi.unified.points')}`)
          if (trainVals.length >= 2 && valVals.length >= 2) lossFooterBits.push(`${t('cockpit.yuanxi.unified.seriesTrain')} / ${t('cockpit.yuanxi.unified.seriesVal')}`)
          const lossCard = lossSvg
            ? chartCard(t('cockpit.yuanxi.unified.trainLoss'), h('span', { style: { color: lossColor } }, fmtLoss(lossLast)), lossSvg, lossFooterBits.join(' · '))
            : null
          const chartsRow = (curveCard || lossCard)
            ? h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'stretch' } }, curveCard, lossCard)
            : h('div', { style: { fontSize: 10.5, color: MUTED } }, t('cockpit.yuanxi.unified.noCharts'))

          // 波动分桶：val_buckets.low_vol / high_vol 各含 direction_accuracy / val_net_mean / val_samples。
          const rawBuckets = selectedRow
            ? ([selectedRow.profile.val_buckets, selectedRow.profile.valBuckets, selectedRow.profile.buckets].find(nonEmpty) ?? null)
            : null
          const bucketOf = (b) => {
            if (!b || typeof b !== 'object') return null
            const bm = b.metrics && typeof b.metrics === 'object' ? b.metrics : b
            return {
              acc: bm.direction_accuracy ?? b.direction_accuracy ?? null,
              net: bm.val_net_mean ?? b.val_net_mean ?? null,
              samples: bm.val_samples ?? bm.samples ?? b.val_samples ?? b.samples ?? b.n ?? b.count ?? null,
            }
          }
          const lowBucket = rawBuckets && typeof rawBuckets === 'object' ? bucketOf(rawBuckets.low_vol ?? rawBuckets.lowVol ?? rawBuckets.low ?? null) : null
          const highBucket = rawBuckets && typeof rawBuckets === 'object' ? bucketOf(rawBuckets.high_vol ?? rawBuckets.highVol ?? rawBuckets.high ?? null) : null
          const bucketTable = (lowBucket || highBucket)
            ? h('table', { style: { width: '100%', borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums' } },
              h('thead', null, h('tr', null, th(t('cockpit.yuanxi.unified.bucket')), th(t('cockpit.yuanxi.unified.col.acc')), th(t('cockpit.yuanxi.unified.col.net')), th(t('cockpit.yuanxi.unified.bucketSamples')))),
              h('tbody', null, [{ label: t('cockpit.yuanxi.unified.lowVol'), view: lowBucket }, { label: t('cockpit.yuanxi.unified.highVol'), view: highBucket }].map(({ label, view }) =>
                h('tr', { key: label },
                  td(label),
                  td(view ? fmtAcc(view.acc) : '—'),
                  td(view ? h('span', { style: { color: netColor(view.net), fontWeight: 650 } }, fmtBp(view.net)) : '—'),
                  td(view ? fmtInt(view.samples) : '—')))))
            : h('div', { style: { fontSize: 10.5, color: MUTED } }, t('cockpit.yuanxi.unified.noBuckets'))
          const bucketsCard = h('div', { style: { flex: '1 1 260px', minWidth: 240, padding: 10, borderRadius: 8, border: `1px solid ${LINE}`, display: 'flex', flexDirection: 'column', gap: 6 } },
            h('div', { style: { fontSize: 10.5, fontWeight: 650, color: MUTED } }, t('cockpit.yuanxi.unified.buckets')),
            h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.5 } }, t('cockpit.yuanxi.unified.bucketsHint')),
            bucketTable)

          const statTile = (label, value, color, title) => h('div', { title, style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 9px', borderRadius: 7, border: `1px solid ${LINE}`, minWidth: 96, flex: '1 1 108px' } },
            h('span', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.4, whiteSpace: 'nowrap' } }, label),
            h('span', { style: { fontSize: 11.5, fontWeight: 650, color: color ?? INK, lineHeight: 1.45, fontVariantNumeric: 'tabular-nums', wordBreak: 'break-word' } }, value))
          const statTiles = [
          statTile(t('cockpit.yuanxi.unified.device'), deviceLabel, isGpu ? BRAND : INK, deviceTitle),
            statTile(t('cockpit.yuanxi.unified.architecture'), architecture || '—', INK, architecture || undefined),
            statTile(t('cockpit.yuanxi.unified.inputDim'), inputDim != null ? yxText(inputDim) : '—'),
            statTile(t('cockpit.yuanxi.unified.trainDuration'), fmtDuration(durationMs)),
            peakMemMb != null ? statTile(t('cockpit.yuanxi.unified.gpuMemory'), fmtMem(peakMemMb)) : null,
            statTile(t('cockpit.yuanxi.unified.valSamples'), fmtInt(totalSamples)),
            statTile(t('cockpit.yuanxi.unified.gateProfiles'), (passedTotal + rejectedTotal) > 0
              ? h('span', null,
                h('span', { style: { color: DOWN } }, `${t('cockpit.yuanxi.gatePassed')} ${passedTotal}`),
                h('span', { style: { color: MUTED } }, ' · '),
                h('span', { style: { color: rejectedTotal > 0 ? UP : MUTED } }, `${t('cockpit.yuanxi.unified.gateFailedShort')} ${rejectedTotal}`))
              : '—'),
            overallAcc != null ? statTile(t('cockpit.yuanxi.unified.overallAcc'), fmtAcc(overallAcc)) : null,
            overallNet != null ? statTile(t('cockpit.yuanxi.unified.overallNet'), fmtBp(overallNet), netColor(overallNet)) : null,
          ].filter(Boolean)

          const legendDot = (color) => h('span', { style: { display: 'inline-block', width: 6, height: 6, borderRadius: 999, background: color, flexShrink: 0 } })
          const legendItem = (color, label) => h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 9.5, color: MUTED } }, legendDot(color), label)

          unifiedCard = h('div', { style: { ...cardStyle, border: `1px solid ${BRAND}` } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 13, fontWeight: 700, color: INK, letterSpacing: '0.01em' } }, `◆ ${t('cockpit.yuanxi.unified.title')}`),
              chip('YuanShi-Unified', BRAND),
              chip(t('cockpit.yuanxi.unified.single'), BRAND),
              engineKind ? chip(`${t('cockpit.yuanxi.unified.engine')} ${engineKind}`, BRAND) : null,
              profileRows.length ? chip(`${profileRows.length} ${t('cockpit.yuanxi.unified.profileUnit')}`, MUTED) : null,
              uStatus ? chip(modelStatusLabel(uStatus), modelStatusColor(uStatus)) : null,
              h('span', { style: { fontSize: 11, color: MUTED } }, t('cockpit.yuanxi.unified.version')),
              h('span', { style: { fontSize: 12, fontWeight: 700, color: INK, fontVariantNumeric: 'tabular-nums', wordBreak: 'break-all' } }, versionText)),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } }, statTiles),
            (ctxTfs.length || paramsText)
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 10.5, color: MUTED, lineHeight: 1.6 } },
                ctxTfs.length ? h('div', null, h('span', { style: { fontWeight: 600, color: INK } }, t('cockpit.yuanxi.unified.contexts')), `: ${ctxTfs.join(' · ')}`) : null,
                paramsText ? h('div', null, h('span', { style: { fontWeight: 600, color: INK } }, t('cockpit.yuanxi.unified.trainParams')), `: ${paramsText}`) : null)
              : null,
            h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.unified.hint')),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.unified.byTimeframe')),
                h('span', { style: { fontSize: 10, color: MUTED } }, t('cockpit.yuanxi.unified.selectHint')),
                h('span', { style: { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  legendItem(BRAND, t('cockpit.yuanxi.unified.legendSelected')),
                  legendItem(DOWN, t('cockpit.yuanxi.unified.legendPassed')),
                  legendItem(UP, t('cockpit.yuanxi.unified.legendFailed')))),
              profileRows.length
                ? h('div', { style: { overflowX: 'auto' } },
                  h('table', { style: { width: '100%', minWidth: 880, borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums' } },
                    h('thead', null, h('tr', null,
                      th(t('cockpit.yuanxi.unified.col.timeframe')), th(t('cockpit.yuanxi.unified.col.hold')), th(t('cockpit.yuanxi.unified.col.acc')),
                      th(t('cockpit.yuanxi.unified.col.net')), th(t('cockpit.yuanxi.unified.col.loss')), th(t('cockpit.yuanxi.unified.col.samples')),
                      th(t('cockpit.yuanxi.unified.col.trades')), th(t('cockpit.yuanxi.unified.col.gate')))),
                    h('tbody', null, profileRows.map((row) => {
                      const selected = row.key === selectedKey
                      const gateColor = row.passed === true ? DOWN : row.passed === false ? UP : MUTED
                      const gateLabel = row.passed === true ? t('cockpit.yuanxi.gatePassed') : row.passed === false ? t('cockpit.yuanxi.gateFailed') : '—'
                      const reasonText = row.reasons.join('; ')
                      // 通过验证的行始终带绿色底（选中时加深）；未通过的选中行用品牌蓝底；行首圆点标当前选中。
                      const rowBg = row.passed === true
                        ? (selected ? 'rgba(48,164,108,0.14)' : 'rgba(48,164,108,0.07)')
                        : (selected ? 'rgba(59,130,246,0.10)' : 'transparent')
                      return h('tr', {
                        key: row.key,
                        tabIndex: 0,
                        'data-selected': selected ? 'true' : 'false',
                        'data-profile': row.key,
                        onClick: () => setYxProfileKey(row.key),
                        onKeyDown: (event) => {
                          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setYxProfileKey(row.key) }
                        },
                        title: `${row.timeframe} · ${t('cockpit.yuanxi.unified.col.hold')} ${row.horizon}${reasonText ? ` · ${reasonText}` : ''}`,
                        style: { cursor: 'pointer', background: rowBg },
                      },
                        td(h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5, fontWeight: selected ? 700 : 600 } },
                          h('span', { style: { width: 6, height: 6, borderRadius: 999, display: 'inline-block', flexShrink: 0, background: selected ? BRAND : row.passed === true ? DOWN : row.passed === false ? UP : 'transparent', border: selected || row.passed != null ? 'none' : `1px solid ${LINE}` } }),
                          row.timeframe)),
                        td(yxText(row.horizon)),
                        td(h('span', { style: { fontWeight: 600 } }, fmtAcc(row.acc))),
                        td(h('span', { style: { color: netColor(row.net), fontWeight: 650 } }, fmtBp(row.net))),
                        td(fmtLoss(row.loss)),
                        td(fmtInt(row.samples)),
                        td(fmtInt(row.trades)),
                        td(h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, whiteSpace: 'normal' } },
                          h('span', { style: { ...chipStyle(gateColor, true), background: 'transparent' }, title: reasonText || undefined }, gateLabel),
                          row.passed === false && reasonText
                            ? h('span', { title: reasonText, style: { fontSize: 9.5, color: MUTED, maxWidth: 230, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block' } }, reasonText)
                            : null), { whiteSpace: 'normal' }),
                      )
                    }))),
                )
                : h('div', { style: { fontSize: 11, color: MUTED, padding: '4px 0' } }, t('cockpit.yuanxi.unified.noProfiles'))),
            selectedRow
              ? h('div', { style: { borderTop: `1px dashed ${LINE}`, paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 8 } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, `${t('cockpit.yuanxi.unified.selected')}: ${selectedRow.timeframe} · ${t('cockpit.yuanxi.unified.col.hold')} ${yxText(selectedRow.horizon)}`),
                  selectedRow.passed === true ? chip(t('cockpit.yuanxi.gatePassed'), DOWN, true) : selectedRow.passed === false ? chip(t('cockpit.yuanxi.gateFailed'), UP, true) : null,
                  selectedRow.passed === false && selectedRow.reasons.length
                    ? h('span', { title: selectedRow.reasons.join('; '), style: { fontSize: 10.5, color: WARN, lineHeight: 1.5, wordBreak: 'break-word' } }, `${t('cockpit.yuanxi.unified.reason')}: ${selectedRow.reasons.join('; ')}`)
                    : null),
                chartsRow,
                bucketsCard)
              : null)
        } else if (unifiedEngine) {
          // 引擎已切到 unified 但服务还没返回统一模型（首次训练前/服务离线）：给一个明确的空态，
          // 不让「统一模型效果」入口凭空消失。旧 ys/mtf 状态 engine 不是 unified，不会出现此卡片。
          unifiedCard = h('div', { style: { ...cardStyle, border: `1px solid ${BRAND}` } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 13, fontWeight: 700, color: INK, letterSpacing: '0.01em' } }, `◆ ${t('cockpit.yuanxi.unified.title')}`),
              chip('YuanShi-Unified', BRAND),
              chip(t('cockpit.yuanxi.unified.single'), BRAND),
              chip(`${t('cockpit.yuanxi.unified.engine')} ${engineKind || 'yuanshi'}`, BRAND)),
            h('div', { style: { fontSize: 11, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.unified.none')))
        }

        // ── 运行提示 banner（rules / 回退 / 自动回退关闭 / CPU 无 CUDA / 强制 CPU / GPU 正常）──
        // 只在元始页顶部、服务状态下方显示；不遮主内容，不新增关闭按钮。engine='rules' 时不再基于
        // 模型/GPU 状态误报 CPU 提示；fallback.reason='rules_engine' 由 rules 提示覆盖，不重复。
        const runBanners = []
        if (engineKind === 'rules') {
          runBanners.push({ key: 'rules', color: BRAND, title: t('cockpit.yuanxi.run.banner.rulesTitle'), body: t('cockpit.yuanxi.run.banner.rulesBody') })
        } else if (engineKind === 'yuanshi' || engineKind === 'mtf' || engineKind === 'ys' || engineKind === '') {
          const fb = fallbackInfo
          const fbTo = fb && typeof fb.to === 'string' ? fb.to.toLowerCase() : ''
          const fbReason = fb && typeof fb.reason === 'string' ? fb.reason : ''
          if (fb && fb.active === true) {
            if (fbTo === 'flat') {
              runBanners.push({ key: 'fallback-flat', color: WARN, title: t('cockpit.yuanxi.run.banner.fallbackFlatTitle'), body: `${t('cockpit.yuanxi.run.reasonLabel')}${runReasonText(fbReason)} · ${t('cockpit.yuanxi.run.banner.fallbackFlatBody')}` })
            } else if (fbTo === 'rules' && fbReason !== 'rules_engine') {
              runBanners.push({ key: 'fallback-rules', color: WARN, title: t('cockpit.yuanxi.run.banner.fallbackRulesTitle'), body: `${t('cockpit.yuanxi.run.reasonLabel')}${runReasonText(fbReason)} · ${t('cockpit.yuanxi.run.banner.fallbackRulesBody')}` })
            } else if (fbTo !== 'rules') {
              runBanners.push({ key: 'fallback-other', color: WARN, title: t('cockpit.yuanxi.run.banner.fallbackOtherTitle'), body: `${t('cockpit.yuanxi.run.reasonLabel')}${runReasonText(fbReason)} · ${t('cockpit.yuanxi.run.banner.fallbackOtherBody')}` })
            }
          } else if (fb && fb.active === false && (fb.wouldFallback === true || fbReason === 'fallback_disabled')) {
            const cause = fbReason && fbReason !== 'fallback_disabled' ? `${t('cockpit.yuanxi.run.reasonLabel')}${runReasonText(fbReason)} · ` : ''
            runBanners.push({ key: 'auto-off', color: WARN, title: t('cockpit.yuanxi.run.banner.autoOffTitle'), body: `${cause}${t('cockpit.yuanxi.run.banner.autoOffBody')}` })
          }
          // CPU 提示：设备必须明确为 cpu 且服务未标记离线；cudaAvailable 缺失/未上报时不误报“无 CUDA”。
          if (runIsCpu && svc.ok !== false) {
            if (cudaAvailable === false) {
              runBanners.push({
                key: 'cpu-no-cuda', color: WARN,
                title: t(engineKind === 'yuanshi' ? 'cockpit.yuanxi.run.banner.cpuNoCudaTitle' : 'cockpit.yuanxi.run.banner.cpuNoCudaTitleModel'),
                body: t('cockpit.yuanxi.run.banner.cpuNoCudaBody'),
              })
            } else if (cudaAvailable === true) {
              runBanners.push({ key: 'cpu-forced', color: WARN, title: t('cockpit.yuanxi.run.banner.cpuForcedTitle'), body: t('cockpit.yuanxi.run.banner.cpuForcedBody') })
            } else {
              runBanners.push({ key: 'cpu-unknown', color: WARN, title: t('cockpit.yuanxi.run.banner.cpuUnknownTitle'), body: t('cockpit.yuanxi.run.banner.cpuUnknownBody') })
            }
          }
        }
        const gpuRunning = runIsGpu && svc.ok !== false
        const bannerBg = (color) => color === BRAND ? 'rgba(59,130,246,0.09)' : color === DOWN ? 'rgba(48,164,108,0.08)' : 'rgba(217,166,54,0.10)'
        const runBanner = (runBanners.length || gpuRunning)
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            runBanners.map((banner) => h('div', {
              key: banner.key,
              role: 'status',
              'data-run-banner': banner.key,
              style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '8px 11px', borderRadius: 8, border: `1px solid ${banner.color}`, background: bannerBg(banner.color), lineHeight: 1.55 },
            },
              h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 6, fontSize: 11.5, fontWeight: 650, color: INK } },
                h('span', { style: { color: banner.color, flexShrink: 0 } }, banner.color === BRAND ? '◆' : '▲'),
                h('span', null, banner.title)),
              h('div', { style: { fontSize: 10.5, color: INK, opacity: 0.86, paddingLeft: 16, wordBreak: 'break-word' } }, banner.body))),
            gpuRunning
              ? h('div', { 'data-run-banner': 'gpu-ok', style: { display: 'flex', alignItems: 'center', gap: 6, padding: '5px 10px', borderRadius: 8, border: `1px solid ${DOWN}`, background: 'rgba(48,164,108,0.08)', fontSize: 10.5, fontWeight: 600, color: INK } },
                h('span', { style: { width: 6, height: 6, borderRadius: 999, background: DOWN, flexShrink: 0 } }),
                t('cockpit.yuanxi.run.banner.gpuTitle'))
              : null)
          : null

        // ── 运行与回退设置卡（engine / fallbackEngine / autoFallback + 只读设备说明）──────────
        // 保存走现有 yxAct('run','config',...) → POST /d01/api/yuanxi/config，body 恰为三个 key；
        // 成功/失败后由 yxAct 立即 reload status。切到 rules/mtf/ys 不会清空本地模型/状态。
        const runDeviceLabel = runIsGpu
          ? t('cockpit.yuanxi.run.device.gpu')
          : runIsCpu
            ? (cudaAvailable === false ? t('cockpit.yuanxi.run.device.cpuNoCuda') : cudaAvailable === true ? t('cockpit.yuanxi.run.device.cpuForced') : t('cockpit.yuanxi.run.device.cpuUnknown'))
            : t('cockpit.yuanxi.run.device.none')
        const runDeviceColor = runIsGpu ? DOWN : runIsCpu ? (cudaAvailable === true ? WARN : INK) : MUTED
        const runSelectStyle = { ...selectStyle, minWidth: 200, maxWidth: '100%' }
        const runEngineOptions = [['yuanshi', 'cockpit.yuanxi.run.engine.yuanshi'], ['macro', 'cockpit.yuanxi.run.engine.macro'], ['mtf', 'cockpit.yuanxi.run.engine.mtf'], ['ys', 'cockpit.yuanxi.run.engine.ys'], ['rules', 'cockpit.yuanxi.run.engine.rules']]
        const runFallbackOptions = [['rules', 'cockpit.yuanxi.run.fallback.rules'], ['flat', 'cockpit.yuanxi.run.fallback.flat']]
        const saveRunSettings = () => {
          if (yxBusy) return
          yxAct('run', 'config', { engine: yxEngineDraft, fallbackEngine: yxFallbackDraft, autoFallback: yxAutoFallbackDraft === true }, 'cockpit.yuanxi.run.saved')
        }
        const runCard = h('div', { style: cardStyle },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.run.title')),
            h('span', { style: { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 10.5, color: MUTED } },
              h('span', null, `${t('cockpit.yuanxi.run.device')}:`),
              h('span', { 'data-run-device': 'true', title: runDeviceTitle, style: { fontWeight: 650, color: runDeviceColor } }, runDeviceLabel))),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11, color: MUTED, minWidth: 110 } }, t('cockpit.yuanxi.run.engine')),
            h('select', {
              value: yxEngineDraft, 'aria-label': t('cockpit.yuanxi.run.engine'),
              onChange: (event) => setYxEngineDraft(['yuanshi', 'macro', 'mtf', 'ys', 'rules'].includes(event.target.value) ? event.target.value : 'yuanshi'),
              style: runSelectStyle,
            }, runEngineOptions.map(([value, key]) => h('option', { key: value, value }, t(key)))),
            h('span', { style: { fontSize: 10, color: MUTED, lineHeight: 1.5, flex: '1 1 260px' } }, t('cockpit.yuanxi.run.engineNote'))),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11, color: MUTED, minWidth: 110 } }, t('cockpit.yuanxi.run.fallback')),
            h('select', {
              value: yxFallbackDraft, 'aria-label': t('cockpit.yuanxi.run.fallback'),
              onChange: (event) => setYxFallbackDraft(event.target.value === 'flat' ? 'flat' : 'rules'),
              style: runSelectStyle,
            }, runFallbackOptions.map(([value, key]) => h('option', { key: value, value }, t(key)))),
            h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: INK, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox', checked: yxAutoFallbackDraft === true,
                'aria-label': t('cockpit.yuanxi.run.autoFallback'),
                onChange: (event) => setYxAutoFallbackDraft(event.target.checked === true),
                style: { width: 14, height: 14, accentColor: BRAND, verticalAlign: 'middle', margin: 0 },
              }),
              t('cockpit.yuanxi.run.autoFallback')),
            h('div', { style: { marginLeft: 'auto' } },
              actionBtn(yxBusy === 'run' ? t('cockpit.yuanxi.saving') : t('cockpit.yuanxi.run.save'), saveRunSettings, { primary: true }))),
          h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.run.note')),
          h('div', { style: { borderTop: `1px dashed ${LINE}`, paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: MUTED, lineHeight: 1.6 } },
            h('div', null,
              h('span', { style: { fontWeight: 600, color: INK } }, `${t('cockpit.yuanxi.run.device')}: `),
              h('span', { title: runDeviceTitle, style: { fontWeight: 650, color: runDeviceColor } }, runDeviceLabel)),
            h('div', { style: { wordBreak: 'break-word' } }, t('cockpit.yuanxi.run.deviceNote'))))

        // ── 元始训练室 · 宏观增强模型（实时训练 / 结果；研究预览）────────────────────────
        // 独立轮询 /yuanxi/macro/status（运行中 3s / 空闲 10s）；字段全部可选、缺失时降级；
        // 训练只写 state/yuanxi/macro/，不改线上 171257、不参与 paper 决策；65% 是目标不是保证。
        const macroData = macro && typeof macro === 'object' ? macro : null
        const mBlock = macroData?.macro && typeof macroData.macro === 'object' ? macroData.macro : {}
        const mProgress = mBlock.progress && typeof mBlock.progress === 'object' ? mBlock.progress : null
        const mReport = mBlock.report && typeof mBlock.report === 'object' ? mBlock.report : null
        const mOnline = (mBlock.online && typeof mBlock.online === 'object' ? mBlock.online : null) ?? (mReport?.online && typeof mReport.online === 'object' ? mReport.online : null)
        const mPhaseRaw = String(mProgress?.phase ?? '').toLowerCase()
        const mRunning = macroData?.running === true || macroPhaseIsRunning(mPhaseRaw)
        const mPhaseKey = mRunning ? (mPhaseRaw || 'running') : (mPhaseRaw || (mReport ? 'done' : 'idle'))
        const mEmpty = !mRunning && !mProgress && !mReport
        const mNum = (v) => { if (v == null || v === '' || typeof v === 'boolean') return null; const n = Number(v); return Number.isFinite(n) ? n : null }
        const mAcc = (v) => { const n = mNum(v); if (n == null) return '—'; return `${(n <= 1 ? n * 100 : n).toFixed(1)}%` }
        const mBp = (v) => {
          const n = mNum(v)
          if (n == null) return '—'
          const bp = n * 10000
          if (Math.abs(bp) < 0.005) return '0.0 bp'
          return `${bp > 0 ? '+' : ''}${bp.toFixed(Math.abs(bp) < 1 ? 2 : 1)} bp`
        }
        const mFmt = (v, digits = 4) => { const n = mNum(v); return n == null ? '—' : n.toFixed(digits) }
        const mInt = (v) => { const n = mNum(v); return n == null ? '—' : String(Math.round(n)) }
        const mDur = (sec) => {
          const n = mNum(sec)
          if (n == null) return '—'
  const ms = n * 1000
  if (ms >= 3600000) return `${Math.floor(ms / 3600000)}h ${Math.round((ms % 3600000) / 60000)}m`
  if (ms >= 60000) return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`
  // `ms` is already milliseconds; print seconds here (37.68s -> "37.7s").
  const seconds = ms / 1000
  return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`
}
        const mNetColor = (v) => { const n = mNum(v); return n == null ? MUTED : n < 0 ? UP : n > 0 ? DOWN : MUTED }
        const mMoney = (v, digits = 2) => { const n = mNum(v); if (n == null) return '—'; return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }) }
        const mSignedPct = (v) => { const n = mNum(v); if (n == null) return '—'; return `${n > 0 ? '+' : ''}${n.toFixed(2)}%` }
        const mTpl = (template, vars) => String(template ?? '').replace(/\{(\w+)\}/g, (whole, name) => (vars && vars[name] != null ? String(vars[name]) : whole))
        // 高置信度指标总是与覆盖率、样本数一起展示（accuracy 只在覆盖子集上有意义）。
        const mHcText = (hc, cov, hcSamples) => `${mAcc(hc)}${cov != null ? ` · ${t('cockpit.yuanxi.macro.coverage')} ${mAcc(cov)}` : ''}${hcSamples != null ? ` · ${mInt(hcSamples)} ${t('cockpit.yuanxi.macro.samples')}` : ''}`
        const mTile = (label, value, color, title) => h('div', { title, style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 9px', borderRadius: 7, border: `1px solid ${LINE}`, minWidth: 92, flex: '1 1 104px' } },
          h('span', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.4 } }, label),
          h('span', { style: { fontSize: 11.5, fontWeight: 650, color: color ?? INK, lineHeight: 1.45, fontVariantNumeric: 'tabular-nums', wordBreak: 'break-word' } }, value))
        const mSpark = (seriesList, { zero = false, label = 'chart' } = {}) => {
          const valid = (Array.isArray(seriesList) ? seriesList : []).filter((s) => s && Array.isArray(s.values) && s.values.length >= 2 && s.values.every((v) => Number.isFinite(v)))
          if (!valid.length) return null
          const all = valid.flatMap((s) => s.values)
          let lo = Math.min(...all)
          let hi = Math.max(...all)
          if (zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0) }
          if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null
          if (lo === hi) { const pad = Math.abs(lo || 1) * 0.1 || 1; lo -= pad; hi += pad }
          const W = 240
          const H = 56
          const padX = 4
          const padY = 5
          const px = (i, len) => padX + (len <= 1 ? 0 : (i / (len - 1)) * (W - padX * 2))
          const py = (v) => padY + ((hi - v) / (hi - lo)) * (H - padY * 2)
          return h('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': label, style: { width: '100%', height: 58, display: 'block' } },
            zero && lo <= 0 && hi >= 0
              ? h('line', { x1: padX, x2: W - padX, y1: py(0), y2: py(0), stroke: MUTED, strokeWidth: 1, strokeDasharray: '3 3', vectorEffect: 'non-scaling-stroke', opacity: 0.75 })
              : null,
            valid.map((s, si) => h('polyline', {
              key: `ms-${si}`,
              points: s.values.map((v, i) => `${px(i, s.values.length).toFixed(1)},${py(v).toFixed(1)}`).join(' '),
              fill: 'none', stroke: s.color ?? BRAND, strokeWidth: 1.7, strokeLinejoin: 'round', strokeLinecap: 'round',
              strokeDasharray: s.dash ? '4 3' : undefined, vectorEffect: 'non-scaling-stroke',
            })))
        }
        const mChartCard = (title, right, svg) => h('div', { style: { flex: '1 1 200px', minWidth: 170, padding: '8px 9px', borderRadius: 8, border: `1px solid ${LINE}`, display: 'flex', flexDirection: 'column', gap: 3 } },
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 10, fontWeight: 650, color: MUTED } }, title),
            right != null ? h('span', { style: { marginLeft: 'auto', fontSize: 10.5, fontWeight: 650, fontVariantNumeric: 'tabular-nums', color: INK } }, right) : null),
          svg)

        // 进度：epoch/totalEpochs 优先，其次 elapsedSec/maxHours；都没有时运行中显示 indeterminate。
        const mEpoch = mNum(mProgress?.epoch)
        const mTotalEpochs = mNum(mProgress?.totalEpochs)
        const mElapsedSec = mNum(mProgress?.elapsedSec)
        const mMaxHours = mNum(mProgress?.maxHours)
        let mPct = null
        if (mEpoch != null && mTotalEpochs != null && mTotalEpochs > 0) mPct = Math.max(0, Math.min(1, mEpoch / mTotalEpochs))
        else if (mElapsedSec != null && mMaxHours != null && mMaxHours > 0) mPct = Math.max(0, Math.min(1, mElapsedSec / (mMaxHours * 3600)))
        const mIndeterminate = mPct == null && mRunning

        // 实时曲线
        const mCurves = mProgress?.curves && typeof mProgress.curves === 'object' ? mProgress.curves : {}
        const mCurveVals = (v) => (Array.isArray(v) ? v.map((x) => mNum(x)).filter((x) => x != null) : [])
        const mTrainCurve = mCurveVals(mCurves.trainLoss ?? mCurves.train_loss)
        const mAccCurve = mCurveVals(mCurves.valAcc ?? mCurves.val_acc)
        const mHcCurve = mCurveVals(mCurves.valHighConfAcc ?? mCurves.val_high_conf_acc ?? mCurves.highConfAcc)
        const mCharts = []
        if (mTrainCurve.length >= 2) mCharts.push(mChartCard(t('cockpit.yuanxi.macro.curves.trainLoss'), mFmt(mTrainCurve[mTrainCurve.length - 1], 4), mSpark([{ values: mTrainCurve, color: WARN }], { label: t('cockpit.yuanxi.macro.curves.trainLoss') })))
        if (mAccCurve.length >= 2) mCharts.push(mChartCard(t('cockpit.yuanxi.macro.curves.acc'), mAcc(mAccCurve[mAccCurve.length - 1]), mSpark([{ values: mAccCurve, color: BRAND }], { label: t('cockpit.yuanxi.macro.curves.acc') })))
        if (mHcCurve.length >= 2) mCharts.push(mChartCard(t('cockpit.yuanxi.macro.curves.highConf'), mAcc(mHcCurve[mHcCurve.length - 1]), mSpark([{ values: mHcCurve, color: DOWN }], { label: t('cockpit.yuanxi.macro.curves.highConf') })))

        // 数据 chips（progress.data 优先，否则 report.data）
        const mDataRaw = (mProgress?.data && typeof mProgress.data === 'object' ? mProgress.data : null) ?? (mReport?.data && typeof mReport.data === 'object' ? mReport.data : null)
        const mRange = (() => {
          if (!mDataRaw) return ''
          const r = mDataRaw.dateRange ?? mDataRaw.date_range ?? mDataRaw.range ?? null
          if (r == null) return (mDataRaw.start != null && mDataRaw.end != null) ? `${yxTime(mDataRaw.start)} → ${yxTime(mDataRaw.end)}` : ''
          if (typeof r === 'string') return r
          if (Array.isArray(r)) return r.length >= 2 ? `${yxTime(r[0])} → ${yxTime(r[1])}` : yxText(r)
          if (typeof r === 'object') {
            const a = r.start ?? r.from ?? r.begin ?? r[0]
            const b = r.end ?? r.to ?? r[1]
            return (a != null || b != null) ? `${yxTime(a)} → ${yxTime(b)}` : yxDetail(r)
          }
          return yxText(r)
        })()
        const mProfilesRawData = mDataRaw?.profiles ?? null
        const mDataProfileCount = Array.isArray(mProfilesRawData) ? mProfilesRawData.length : (mProfilesRawData && typeof mProfilesRawData === 'object' ? Object.keys(mProfilesRawData).length : mNum(mProfilesRawData))
        const mDataChips = []
        if (mDataRaw) {
          if (mNum(mDataRaw.samples) != null) mDataChips.push(`${t('cockpit.yuanxi.macro.data.samples')} ${mInt(mDataRaw.samples)}`)
          if (mNum(mDataRaw.features) != null) mDataChips.push(`${t('cockpit.yuanxi.macro.data.features')} ${mInt(mDataRaw.features)}`)
          if (mNum(mDataRaw.bars) != null) mDataChips.push(`${t('cockpit.yuanxi.macro.data.bars')} ${mInt(mDataRaw.bars)}`)
          if (mRange) mDataChips.push(`${t('cockpit.yuanxi.macro.data.range')} ${mRange}`)
          if (mDataProfileCount != null) mDataChips.push(`${t('cockpit.yuanxi.macro.data.profiles')} ${mInt(mDataProfileCount)}`)
        }

        // 日志尾：最后 10 行；纯文本或 JSON 行 {ts,level,msg} 都兼容。
        const mLogRaw = Array.isArray(mBlock.logTail) ? mBlock.logTail : []
        const mLogText = (line) => {
          if (typeof line === 'string') {
            const trimmed = line.trim()
            if (trimmed.startsWith('{')) {
              try {
                const obj = JSON.parse(trimmed)
                if (obj && typeof obj === 'object') return [obj.ts != null ? yxTime(obj.ts) : '', obj.level ? `[${obj.level}]` : '', yxDetail(obj.msg ?? obj.message ?? '')].filter(Boolean).join(' ')
              } catch { /* plain text */ }
            }
            return line
          }
          if (line && typeof line === 'object') return [line.ts != null ? yxTime(line.ts) : '', line.level ? `[${line.level}]` : '', yxDetail(line.msg ?? line.message ?? line)].filter(Boolean).join(' ')
          return yxDetail(line)
        }
        const mLogs = mLogRaw.map(mLogText).filter((s) => s !== '').slice(-10)
        const mLogTotal = mNum(mBlock.logLines) ?? mLogRaw.length

        // report：overall / confidence / 目标 65% / 逐 profile / sources / notes / limitations
        const mOverall = mReport?.overall && typeof mReport.overall === 'object' ? mReport.overall : {}
        const mConf = mReport?.confidence && typeof mReport.confidence === 'object' ? mReport.confidence : {}
        const mOverAcc = mOverall.acc ?? mOverall.accuracy ?? mOverall.direction_accuracy ?? null
        const mOverNet = mOverall.netMean ?? mOverall.net_mean ?? mOverall.val_net_mean ?? null
        const mOverHc = mOverall.highConfAcc ?? mOverall.high_conf_acc ?? mOverall.highConfidenceAcc ?? mConf.accuracy ?? null
        const mOverCov = mOverall.highConfCoverage ?? mOverall.high_conf_coverage ?? mOverall.highConfidenceCoverage ?? mConf.coverage ?? null
        const mOverSamples = mOverall.samples ?? mOverall.val_samples ?? mConf.samples ?? mReport?.data?.samples ?? null
        const mOverHcSamples = mOverall.highConfSamples ?? mOverall.high_conf_samples ?? mConf.samples ?? null
        const mGoal = (() => {
          if (!mReport) return null
          const acc = mNum(mOverHc)
          if (acc == null) return { reached: false, unknown: true, color: MUTED, text: t('cockpit.yuanxi.macro.goal.unknown') }
          const reached = (acc <= 1 ? acc * 100 : acc) >= 65
          // 65% 是高置信度子集指标：样本数优先用高置信度样本数（与覆盖口径一致），没有时退回总体样本。
          const vars = { acc: mAcc(mOverHc), coverage: mAcc(mOverCov), samples: mInt(mOverHcSamples ?? mOverSamples) }
          return { reached, unknown: false, color: reached ? DOWN : WARN, text: reached ? mTpl(t('cockpit.yuanxi.macro.goal.reached'), vars) : mTpl(t('cockpit.yuanxi.macro.goal.missed'), vars) }
        })()
        const M_TF_ORDER = ['3m', '5m', '15m', '1h', '4h', '8h', '12h', '24h']
        const mProfileRows = (() => {
          const raw = mReport?.profiles
          let entries = []
          if (Array.isArray(raw)) entries = raw.map((p, i) => (p && typeof p === 'object' ? { key: String(p.key ?? p.profile ?? p.name ?? p.timeframe ?? `#${i + 1}`), ...p } : null)).filter(Boolean)
          else if (raw && typeof raw === 'object') entries = Object.entries(raw).map(([key, p]) => ({ key, ...(p && typeof p === 'object' ? p : {}) }))
          return entries.map((p, i) => {
            const parts = String(p.key).split('|')
            const pm = p.metrics && typeof p.metrics === 'object' ? p.metrics : p
            return {
              key: String(p.key), i,
              tf: String(p.timeframe ?? p.tf ?? parts[0] ?? p.key),
              hold: p.horizon ?? p.horizonBars ?? p.horizon_bars ?? (parts[1] != null ? parts[1] : null),
              acc: p.acc ?? p.accuracy ?? p.direction_accuracy ?? pm.acc ?? pm.accuracy ?? pm.direction_accuracy ?? null,
              hc: p.highConfAcc ?? p.high_conf_acc ?? p.highConfidenceAcc ?? pm.highConfAcc ?? pm.high_conf_acc ?? null,
              cov: p.highConfCoverage ?? p.high_conf_coverage ?? p.highConfidenceCoverage ?? p.coverage ?? pm.highConfCoverage ?? pm.high_conf_coverage ?? pm.coverage ?? null,
              hcSamples: p.highConfSamples ?? p.high_conf_samples ?? pm.highConfSamples ?? pm.high_conf_samples ?? null,
              net: p.netMean ?? p.net_mean ?? p.val_net_mean ?? pm.netMean ?? pm.net_mean ?? pm.val_net_mean ?? null,
              samples: p.samples ?? p.val_samples ?? pm.samples ?? pm.val_samples ?? null,
            }
          }).sort((a, b) => {
            const ia = M_TF_ORDER.indexOf(a.tf)
            const ib = M_TF_ORDER.indexOf(b.tf)
            return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (Number(a.hold) || 0) - (Number(b.hold) || 0) || a.i - b.i
          })
        })()
        const mReportMeta = []
        if (mReport) {
          const pushMeta = (label, value) => { if (value != null && value !== '') mReportMeta.push(`${label} ${yxText(value)}`) }
          pushMeta(t('cockpit.yuanxi.macro.report.version'), mReport.version)
          pushMeta(t('cockpit.yuanxi.macro.report.device'), mReport.device)
          pushMeta(t('cockpit.yuanxi.macro.report.duration'), mDur(mReport.elapsedSec ?? mReport.elapsed_sec))
          pushMeta(t('cockpit.yuanxi.macro.report.architecture'), mReport.architecture)
          pushMeta(t('cockpit.yuanxi.macro.report.inputDim'), mReport.inputDim ?? mReport.input_dim)
          pushMeta(t('cockpit.yuanxi.macro.report.seqLen'), mReport.seqLen ?? mReport.seq_len)
          pushMeta(t('cockpit.yuanxi.macro.report.epochs'), mReport.epochs)
          pushMeta(t('cockpit.yuanxi.macro.report.createdAt'), mReport.createdAt != null ? yxTime(mReport.createdAt) : null)
        }
        const mSources = (() => {
          const raw = mReport?.sources
          if (!raw) return []
          if (Array.isArray(raw)) return raw.map((s) => {
            if (typeof s === 'string') return s
            if (!s || typeof s !== 'object') return yxText(s)
            const name = s.name ?? s.key ?? s.id ?? s.label ?? '—'
            const detail = s.ok === false || s.error ? t('cockpit.yuanxi.macro.sources.unavailable') : (s.rows ?? s.bars ?? s.samples ?? s.count ?? s.status ?? null)
            return detail != null ? `${name} (${yxText(detail)})` : yxText(name)
          }).filter(Boolean)
          if (typeof raw === 'object') return Object.entries(raw).map(([key, v]) => {
            if (v == null || v === false) return null
            if (typeof v === 'string') return `${key} (${v})`
            if (v === true) return key
            if (typeof v === 'object') {
              if (v.ok === false || v.error) return `${key} (${t('cockpit.yuanxi.macro.sources.unavailable')})`
              const detail = v.rows ?? v.bars ?? v.samples ?? v.count ?? v.status ?? v.message ?? null
              return detail != null ? `${key} (${yxText(detail)})` : key
            }
            return `${key} (${yxText(v)})`
          }).filter(Boolean)
          return []
        })()
        const mAsList = (v) => {
          if (Array.isArray(v)) return v.map((x) => yxDetail(x)).filter(Boolean)
          if (typeof v === 'string' && v) return [v]
          if (v && typeof v === 'object') return Object.values(v).map((x) => yxDetail(x)).filter(Boolean)
          return []
        }
        const mNotes = mAsList(mReport?.notes)
        const mLimits = mAsList(mReport?.limitations ?? mReport?.limitation)

        const mPhaseText = (() => {
          const key = `cockpit.yuanxi.macro.phase.${mPhaseKey}`
          const label = t(key)
          return label && label !== key ? label : mPhaseKey
        })()
        const mStartLabel = macroBusy === 'start' ? t('cockpit.yuanxi.macro.starting') : (mReport ? t('cockpit.yuanxi.macro.retrain4h') : t('cockpit.yuanxi.macro.start4h'))
        const mQuickLabel = macroBusy === 'quick' ? t('cockpit.yuanxi.macro.verifying') : t('cockpit.yuanxi.macro.quick')
        const mStopLabel = macroBusy === 'stop' ? t('cockpit.yuanxi.macro.stopping') : t('cockpit.yuanxi.macro.stop')

        const mLive = (mRunning || mProgress)
          ? h('div', { 'data-macro-train-live': 'true', style: { display: 'flex', flexDirection: 'column', gap: 8, borderTop: `1px dashed ${LINE}`, paddingTop: 9 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 10.5, color: MUTED } },
              h('span', { style: { fontWeight: 650, color: INK } }, mPhaseText),
              (mEpoch != null || mTotalEpochs != null)
                ? h('span', null, `${t('cockpit.yuanxi.macro.epoch')} ${mEpoch != null ? mInt(mEpoch) : '—'}${mTotalEpochs != null ? ` / ${mInt(mTotalEpochs)}` : ''}`)
                : null,
              mElapsedSec != null ? h('span', null, `${t('cockpit.yuanxi.macro.elapsed')} ${mDur(mElapsedSec)}${mMaxHours != null ? ` / ${yxText(mMaxHours)}h` : ''}`) : null,
              mProgress?.seed != null ? h('span', null, `${t('cockpit.yuanxi.macro.seed')} ${yxText(mProgress.seed)}`) : null,
              mProgress?.seedsDone != null ? h('span', null, `${t('cockpit.yuanxi.macro.seedsDone')} ${yxText(mProgress.seedsDone)}`) : null,
              h('span', { style: { marginLeft: 'auto', fontVariantNumeric: 'tabular-nums' } }, mPct != null ? `${Math.round(mPct * 100)}%` : (mRunning ? t('cockpit.yuanxi.macro.progressUnknown') : ''))),
            h('div', { role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': mPct != null ? Math.round(mPct * 100) : undefined, style: { height: 5, borderRadius: 999, background: 'rgba(127,127,127,0.20)', overflow: 'hidden' } },
              h('div', { 'data-macro-progress': mPct != null ? 'determinate' : 'indeterminate', style: { height: '100%', width: mPct != null ? `${Math.max(2, Math.round(mPct * 100))}%` : '100%', background: mIndeterminate ? 'repeating-linear-gradient(45deg, rgba(59,130,246,0.55) 0 6px, rgba(59,130,246,0.18) 6px 12px)' : (mPhaseKey === 'error' ? UP : BRAND), borderRadius: 999 } })),
            (mProgress?.message || mProgress?.error)
              ? h('div', { style: { fontSize: 10.5, color: mProgress?.error ? UP : MUTED, lineHeight: 1.55, wordBreak: 'break-word' } },
                mProgress?.error ? `${t('cockpit.yuanxi.macro.phase.error')}: ${yxDetail(mProgress.error)}${mProgress?.message ? ` · ${yxDetail(mProgress.message)}` : ''}` : yxDetail(mProgress.message))
              : null,
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
              mTile(t('cockpit.yuanxi.macro.metric.trainLoss'), mFmt(mProgress?.trainLoss, 4)),
              mTile(t('cockpit.yuanxi.macro.metric.valAcc'), mAcc(mProgress?.valAcc)),
              mTile(t('cockpit.yuanxi.macro.metric.highConf'), mHcText(mProgress?.valHighConfAcc, mProgress?.valHighConfCoverage)),
              mTile(t('cockpit.yuanxi.macro.metric.valNet'), mBp(mProgress?.valNetMean), mNetColor(mProgress?.valNetMean)),
              mTile(t('cockpit.yuanxi.macro.metric.best'), `${mProgress?.bestEpoch != null ? mInt(mProgress.bestEpoch) : '—'} · ${mAcc(mProgress?.bestValAcc)}`),
              mProgress?.testAcc != null ? mTile(t('cockpit.yuanxi.macro.metric.testAcc'), mAcc(mProgress.testAcc)) : null,
              mProgress?.testNetMean != null ? mTile(t('cockpit.yuanxi.macro.metric.testNet'), mBp(mProgress.testNetMean), mNetColor(mProgress.testNetMean)) : null,
              mProgress?.testHighConfAcc != null ? mTile(t('cockpit.yuanxi.macro.metric.testHighConf'), mHcText(mProgress.testHighConfAcc, mProgress.testHighConfCoverage)) : null),
            mCharts.length ? h('div', { 'data-macro-curves': 'true', style: { display: 'flex', gap: 8, flexWrap: 'wrap' } }, mCharts) : null)
          : null

        const mProfileTable = mProfileRows.length
          ? h('div', { style: { overflowX: 'auto' } },
            h('table', { style: { width: '100%', minWidth: 640, borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums' } },
              h('thead', null, h('tr', null,
                th(t('cockpit.yuanxi.macro.col.profile')), th(t('cockpit.yuanxi.macro.col.acc')), th(t('cockpit.yuanxi.macro.col.highConf')), th(t('cockpit.yuanxi.macro.col.net')), th(t('cockpit.yuanxi.macro.col.samples')))),
              h('tbody', null, mProfileRows.map((p) => {
                const hcNum = mNum(p.hc)
                const hcPct = hcNum == null ? null : (hcNum <= 1 ? hcNum * 100 : hcNum)
                const nameCell = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1 } },
                  h('span', { style: { fontWeight: 600, color: INK, whiteSpace: 'nowrap' } }, `${p.tf}${p.hold != null ? ` · H${p.hold}` : ''}`),
                  p.key !== `${p.tf}|${p.hold}` ? h('span', { style: { fontSize: 9, color: MUTED } }, p.key) : null)
                return h('tr', { key: p.key, 'data-macro-profile': p.key },
                  td(nameCell),
                  td(mAcc(p.acc)),
                  td(h('span', { style: { color: hcPct != null && hcPct >= 65 ? DOWN : INK, fontWeight: 650 } }, mHcText(p.hc, p.cov, p.hcSamples))),
                  td(h('span', { style: { color: mNetColor(p.net), fontWeight: 600 } }, mBp(p.net))),
                  td(mInt(p.samples)))
              }))))
          : h('div', { style: { fontSize: 10.5, color: MUTED } }, t('cockpit.yuanxi.macro.profiles.empty'))

        const mReportSection = mReport
          ? h('div', { 'data-macro-report': 'true', style: { display: 'flex', flexDirection: 'column', gap: 8, borderTop: `1px dashed ${LINE}`, paddingTop: 9 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.macro.report.title')),
              mReportMeta.map((text) => chip(text, MUTED, true))),
            h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.macro.goal.target')),
            mGoal ? h('div', { 'data-macro-goal': mGoal.reached ? 'reached' : (mGoal.unknown ? 'unknown' : 'missed'), style: { fontSize: 11, fontWeight: 650, color: mGoal.color, lineHeight: 1.55, wordBreak: 'break-word' } }, mGoal.text) : null,
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
              mTile(t('cockpit.yuanxi.macro.overall.acc'), mAcc(mOverAcc)),
              mTile(t('cockpit.yuanxi.macro.overall.net'), mBp(mOverNet), mNetColor(mOverNet)),
              mTile(t('cockpit.yuanxi.macro.overall.highConf'), mHcText(mOverHc, mOverCov, mOverHcSamples)),
              mTile(t('cockpit.yuanxi.macro.overall.samples'), mInt(mOverSamples))),
            (mConf.threshold != null || mConf.coverage != null || mConf.accuracy != null || mConf.samples != null)
              ? h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } },
                `${t('cockpit.yuanxi.macro.confidence.label')}: ${t('cockpit.yuanxi.macro.confidence.threshold')} ${mAcc(mConf.threshold)} · ${t('cockpit.yuanxi.macro.coverage')} ${mAcc(mConf.coverage)} · ${t('cockpit.yuanxi.macro.confidence.accuracy')} ${mAcc(mConf.accuracy)} · ${t('cockpit.yuanxi.macro.confidence.samples')} ${mInt(mConf.samples)}`)
              : null,
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
              h('div', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.macro.profiles.title')),
              mProfileTable),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
              h('div', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.macro.sources.title')),
              mSources.length
                ? h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } }, mSources.map((s, i) => chip(s, MUTED, true)))
                : h('div', { style: { fontSize: 10.5, color: MUTED } }, t('cockpit.yuanxi.macro.sources.empty'))),
            (mNotes.length || mLimits.length)
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: MUTED, lineHeight: 1.6 } },
                mNotes.length ? h('div', { style: { wordBreak: 'break-word' } }, h('span', { style: { fontWeight: 650, color: INK } }, `${t('cockpit.yuanxi.macro.notes.title')}: `), mNotes.join(' · ')) : null,
                mLimits.length ? h('div', { style: { wordBreak: 'break-word' } }, h('span', { style: { fontWeight: 650, color: INK } }, `${t('cockpit.yuanxi.macro.limitations.title')}: `), mLimits.join(' · ')) : null)
              : null)
          : null

        const mOnlineSection = (mReport || mOnline)
          ? h('div', { 'data-macro-online': 'true', style: { borderTop: `1px dashed ${LINE}`, paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4 } },
            h('div', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.macro.online.title')),
            mOnline
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: MUTED, lineHeight: 1.6 } },
                h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
                  h('span', null, `${t('cockpit.yuanxi.macro.online.steps')} ${mInt(mOnline.steps)}`),
                  h('span', null, `${t('cockpit.yuanxi.macro.online.accepted')} ${mInt(mOnline.accepted)}`),
                  h('span', null, `${t('cockpit.yuanxi.macro.online.rejected')} ${mInt(mOnline.rejected)}`),
                  h('span', { style: { color: INK, fontWeight: 600 } }, `${t('cockpit.yuanxi.macro.online.beforeAfter')} ${mAcc(mOnline.beforeAcc)} → ${mAcc(mOnline.afterAcc)}`)),
                mOnline.streamRange != null
                  ? h('div', { style: { wordBreak: 'break-word' } }, `${t('cockpit.yuanxi.macro.online.streamRange')}: ${mOnline.streamRange && typeof mOnline.streamRange === 'object' && !Array.isArray(mOnline.streamRange) ? `${yxTime(mOnline.streamRange.start ?? mOnline.streamRange.from)} → ${yxTime(mOnline.streamRange.end ?? mOnline.streamRange.to)}${mOnline.streamRange.samples != null ? ` · ${mInt(mOnline.streamRange.samples)} ${t('cockpit.yuanxi.macro.samples')}` : ''}` : yxDetail(mOnline.streamRange)}`)
                  : null,
                mOnline.notes != null ? h('div', { style: { wordBreak: 'break-word' } }, yxDetail(mOnline.notes)) : null)
              : h('div', { style: { fontSize: 10.5, color: MUTED } }, t('cockpit.yuanxi.macro.online.none')))
          : null

        // ── 上线与 7 天模拟盘（deploy / live / evolution / finetune）────────────────────────
        // 独立研究账户：不改主 D-01 纸面账本 / 线上 171257；字段缺失按 null/空容错；不保证盈利。
        const mDeploy = mBlock.deploy && typeof mBlock.deploy === 'object' ? mBlock.deploy : null
        const mLiveInfo = mBlock.live && typeof mBlock.live === 'object' ? mBlock.live : null
        const mEvolution = mBlock.evolution && typeof mBlock.evolution === 'object' ? mBlock.evolution : null
        const mLiveRunning = mBlock.liveRunning === true || mLiveInfo?.running === true || ['starting', 'warmup', 'running'].includes(String(mLiveInfo?.state ?? '').toLowerCase())
        const mDeployActive = mDeploy?.active === true
        const mLiveStateRaw = String(mLiveInfo?.state ?? '').toLowerCase()
        const mLiveStateKey = mLiveRunning
          ? (['starting', 'warmup', 'running'].includes(mLiveStateRaw) ? mLiveStateRaw : 'running')
          : (!mDeployActive ? 'offline' : (!mLiveInfo ? 'idle' : (['starting', 'warmup', 'running', 'paused', 'stopped', 'done', 'error'].includes(mLiveStateRaw) ? mLiveStateRaw : 'stopped')))
        const mLiveStateText = (() => {
          const key = `cockpit.yuanxi.macro.live.state.${mLiveStateKey}`
          const label = t(key)
          return label && label !== key ? label : mLiveStateKey
        })()
        const mLiveStateColor = ['running', 'warmup', 'starting'].includes(mLiveStateKey) ? DOWN : mLiveStateKey === 'error' ? UP : mLiveStateKey === 'done' ? DOWN : (mLiveStateKey === 'offline' || mLiveStateKey === 'idle') ? MUTED : WARN
        const mDeployVersion = yxText(mDeploy?.version ?? mDeploy?.modelVersion ?? mLiveInfo?.modelVersion ?? '', '')
        const mDeployThreshold = mNum(mDeploy?.threshold)
        const mDeployTier = String(mDeploy?.thresholdTier ?? '').replace(/%$/, '')
        const mDeployProfiles = Array.isArray(mDeploy?.profiles) ? mDeploy.profiles.map(String) : (typeof mDeploy?.profiles === 'string' ? [mDeploy.profiles] : [])
        const mDeployStartMs = yxEpoch(mDeploy?.startedAt ?? mLiveInfo?.startedAt)
        const mDeployDays = mNum(mDeploy?.days ?? mLiveInfo?.days ?? 7)
        const mLiveStartMs = yxEpoch(mLiveInfo?.startedAt ?? mDeploy?.startedAt)
        const mLiveEndsMs = (() => {
          const e = yxEpoch(mLiveInfo?.endsAt ?? mDeploy?.endsAt)
          if (Number.isFinite(e) && e > 0) return e
          if (Number.isFinite(mLiveStartMs) && mLiveStartMs > 0 && mDeployDays != null && mDeployDays > 0) return mLiveStartMs + mDeployDays * 86400000
          return NaN
        })()
        const mLiveRemainMs = Number.isFinite(mLiveEndsMs) ? Math.max(0, mLiveEndsMs - Date.now()) : null
        const mLiveRemainText = mLiveRemainMs == null ? '—' : (() => {
          const totalMin = Math.floor(mLiveRemainMs / 60000)
          const d = Math.floor(totalMin / 1440)
          const h = Math.floor((totalMin % 1440) / 60)
          const mi = totalMin % 60
          if (d > 0) return `${d} ${t('cockpit.yuanxi.macro.live.days')} ${h} ${t('cockpit.yuanxi.macro.live.hours')}`
          if (h > 0) return `${h} ${t('cockpit.yuanxi.macro.live.hours')} ${mi} ${t('cockpit.yuanxi.macro.live.minutes')}`
          return `${mi} ${t('cockpit.yuanxi.macro.live.minutes')}`
        })()
        const mLiveEquity = mNum(mLiveInfo?.equity)
        const mLiveInitial = mNum(mLiveInfo?.initialCapital ?? mDeploy?.initialCapital)
        const mLiveReturn = (() => {
          if (mLiveEquity != null && mLiveInitial != null && mLiveInitial > 0) return (mLiveEquity / mLiveInitial - 1) * 100
          const rp = mNum(mLiveInfo?.returnPct)
          if (rp != null) return Math.abs(rp) <= 1 ? rp * 100 : rp
          return null
        })()
        const mEvoAccepted = mNum(mEvolution?.accepted ?? mLiveInfo?.evolution?.accepted)
        const mEvoRejected = mNum(mEvolution?.rejected ?? mLiveInfo?.evolution?.rejected)
        const mEvoLastAt = mEvolution?.lastAt ?? mLiveInfo?.evolution?.lastAt ?? mLiveInfo?.lastFineTuneAt ?? null
        const mEvoLastAcceptedAt = mEvolution?.lastAcceptedAt ?? mLiveInfo?.evolution?.lastAcceptedAt ?? null
        const mEvoRawRounds = Array.isArray(mEvolution?.rounds) ? mEvolution.rounds : (Array.isArray(mLiveInfo?.evolution?.rounds) ? mLiveInfo.evolution.rounds : [])
        const mEvoRounds = mEvoRawRounds.filter((r) => r && typeof r === 'object').slice(-5).reverse()
        const mCtlBusy = macroDeployBusy || macroLiveBusy || macroFtBusy
        const mFtHasVerdict = macroFtResult ? (typeof macroFtResult.accepted === 'boolean' || typeof macroFtResult.round?.accepted === 'boolean') : false
        const mFtAccepted = macroFtResult ? (macroFtResult.accepted === true || macroFtResult.round?.accepted === true) : null
        const mFtReason = macroFtResult ? yxDetail(macroFtResult.round?.reason ?? macroFtResult.reason ?? macroFtResult.error ?? '') : ''
        const mFtLine = macroFtResult
          ? (mFtHasVerdict
            ? `${mFtAccepted ? t('cockpit.yuanxi.macro.notice.ftAccepted') : t('cockpit.yuanxi.macro.notice.ftRejected')}${mFtReason ? ` · ${t('cockpit.yuanxi.macro.live.ftReason')}: ${mFtReason}` : ''}`
            : `${t('cockpit.yuanxi.macro.notice.ftDone')}${mFtReason ? ` · ${t('cockpit.yuanxi.macro.live.ftReason')}: ${mFtReason}` : ''}`)
          : null
        const mLiveCountsText = mLiveInfo
          ? `${t('cockpit.yuanxi.macro.live.forecasts')} ${mInt(mLiveInfo.forecasts)} · ${t('cockpit.yuanxi.macro.live.outcomes')} ${mInt(mLiveInfo.outcomes)} · ${t('cockpit.yuanxi.macro.live.trades')} ${mInt(mLiveInfo.trades)} · ${t('cockpit.yuanxi.macro.live.openPositions')} ${mInt(mLiveInfo.openPositions)}`
          : ''
        const mDeploySection = h('div', { 'data-macro-live': 'true', 'data-macro-deploy': 'true', style: { borderTop: `1px dashed ${LINE}`, paddingTop: 9, display: 'flex', flexDirection: 'column', gap: 8 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.macro.live.title')),
            chip(mLiveStateText, mLiveStateColor),
            h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } },
              actionBtn(macroDeployBusy ? t('cockpit.yuanxi.macro.live.working') : (mDeployActive ? t('cockpit.yuanxi.macro.live.undeployBtn') : t('cockpit.yuanxi.macro.live.deployBtn')), () => macroDeploy(!mDeployActive), { primary: !mDeployActive, disabled: mCtlBusy }),
              mDeployActive
                ? (mLiveRunning
                  ? actionBtn(macroLiveBusy ? t('cockpit.yuanxi.macro.live.working') : t('cockpit.yuanxi.macro.live.stopBtn'), () => macroLiveControl(false), { disabled: mCtlBusy })
                  : actionBtn(macroLiveBusy ? t('cockpit.yuanxi.macro.live.working') : t('cockpit.yuanxi.macro.live.startBtn'), () => macroLiveControl(true), { primary: true, disabled: mCtlBusy }))
                : null,
              actionBtn(macroFtBusy ? t('cockpit.yuanxi.macro.live.ftBusy') : t('cockpit.yuanxi.macro.live.finetuneBtn'), macroFinetune, { disabled: mCtlBusy }))),
          mDeployActive
            ? h('div', { 'data-macro-deploy-info': 'true', style: { fontSize: 10.5, color: MUTED, lineHeight: 1.65, wordBreak: 'break-word' } },
              h('span', { style: { color: INK, fontWeight: 650 } }, `${t('cockpit.yuanxi.macro.live.deployed')}：${mDeployVersion || '—'}`),
              mDeployThreshold != null ? ` · ${t('cockpit.yuanxi.macro.live.threshold')} |p-0.5| ≥ ${yxText(mDeployThreshold)}${mDeployTier ? `（${mDeployTier}% ${t('cockpit.yuanxi.macro.live.tier')}）` : ''}` : '',
              mDeployProfiles.length ? ` · ${t('cockpit.yuanxi.macro.live.profiles')} ${mDeployProfiles.join(' / ')}` : '',
              Number.isFinite(mDeployStartMs) && mDeployStartMs > 0 ? ` · ${t('cockpit.yuanxi.macro.live.deployedAt')} ${yxTime(mDeployStartMs)}` : '',
              mDeploy?.source ? ` · ${t('cockpit.yuanxi.macro.live.source')} ${yxText(mDeploy.source)}` : '')
            : h('div', { style: { fontSize: 10.5, color: INK, lineHeight: 1.65, wordBreak: 'break-word' } }, t('cockpit.yuanxi.macro.live.offlineText')),
          (mDeployActive || mLiveInfo)
            ? h('div', { 'data-macro-live-state': mLiveStateKey, style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 10.5, color: MUTED, lineHeight: 1.6 } },
              h('span', { style: { fontWeight: 650, color: mLiveStateColor } }, `${t('cockpit.yuanxi.macro.live.stateLabel')}: ${mLiveStateText}`),
              (Number.isFinite(mLiveStartMs) && mLiveStartMs > 0) || Number.isFinite(mLiveEndsMs)
                ? h('span', null, `${t('cockpit.yuanxi.macro.live.window')}: ${Number.isFinite(mLiveStartMs) && mLiveStartMs > 0 ? yxTime(mLiveStartMs) : '—'} → ${Number.isFinite(mLiveEndsMs) ? yxTime(mLiveEndsMs) : '—'}`)
                : null,
              mLiveRunning && mLiveRemainMs != null ? h('span', { style: { fontWeight: 650, color: BRAND } }, `${t('cockpit.yuanxi.macro.live.remaining')} ${mLiveRemainText}`) : null,
              mDeployDays != null ? h('span', null, `${t('cockpit.yuanxi.macro.live.total')}: ${yxText(mDeployDays)} ${t('cockpit.yuanxi.macro.live.days')}`) : null,
              h('span', { style: { marginLeft: 'auto' } }, `${t('cockpit.yuanxi.macro.live.ticks')} ${mInt(mLiveInfo?.ticks)}${mLiveCountsText ? ` · ${mLiveCountsText}` : ''}`))
            : null,
          mLiveInfo
            ? h('div', { 'data-macro-live-metrics': 'true', style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
              mTile(`${t('cockpit.yuanxi.macro.live.equity')}（${t('cockpit.yuanxi.macro.live.initial')} ${mMoney(mLiveInitial)}）`, mMoney(mLiveEquity), INK),
              mTile(t('cockpit.yuanxi.macro.live.return'), mSignedPct(mLiveReturn), mNetColor(mLiveReturn)),
              mTile(t('cockpit.yuanxi.macro.live.accuracy'), mAcc(mLiveInfo.accuracy)),
              mTile(t('cockpit.yuanxi.macro.live.highConf'), mHcText(mLiveInfo.highConfAccuracy, mLiveInfo.highConfCoverage, mLiveInfo.highConfSamples)),
              mTile(t('cockpit.yuanxi.macro.live.experience'), mInt(mLiveInfo.experienceSamples)),
              mTile(t('cockpit.yuanxi.macro.live.evolution'), `${t('cockpit.yuanxi.macro.evo.accepted')} ${mInt(mEvoAccepted ?? 0)} · ${t('cockpit.yuanxi.macro.evo.rejected')} ${mInt(mEvoRejected ?? 0)}`),
              mTile(t('cockpit.yuanxi.macro.live.closedTrades'), mInt(mLiveInfo.closedTrades)))
            : null,
          mLiveInfo?.warmup && typeof mLiveInfo.warmup === 'object'
            ? h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } },
              `${t('cockpit.yuanxi.macro.live.warmup')}${mLiveInfo.warmup.done === true ? ` · ${t('cockpit.yuanxi.macro.live.warmupDone')}` : ''}: ${t('cockpit.yuanxi.macro.live.forecasts')} ${mInt(mLiveInfo.warmup.forecasts)} · ${t('cockpit.yuanxi.macro.live.outcomes')} ${mInt(mLiveInfo.warmup.outcomes)} · ${t('cockpit.yuanxi.macro.live.trades')} ${mInt(mLiveInfo.warmup.trades)}${(mLiveInfo.warmup.from != null || mLiveInfo.warmup.to != null) ? ` · ${yxTime(mLiveInfo.warmup.from)} → ${yxTime(mLiveInfo.warmup.to)}` : ''}`)
            : null,
          (mLiveInfo?.lastFineTuneAt != null || mEvoLastAt != null || mEvoLastAcceptedAt != null || mLiveInfo?.note)
            ? h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 10.5, color: MUTED, lineHeight: 1.6 } },
              (mLiveInfo?.lastFineTuneAt ?? mEvoLastAt) != null ? h('span', null, `${t('cockpit.yuanxi.macro.live.lastFineTune')}: ${yxTime(mLiveInfo?.lastFineTuneAt ?? mEvoLastAt)}`) : null,
              mEvoLastAcceptedAt != null ? h('span', null, `${t('cockpit.yuanxi.macro.live.lastAccepted')}: ${yxTime(mEvoLastAcceptedAt)}`) : null,
              mLiveInfo?.note ? h('span', { style: { wordBreak: 'break-word' } }, yxDetail(mLiveInfo.note)) : null)
            : null,
          mLiveInfo?.lastError ? h('div', { role: 'alert', style: { fontSize: 10.5, color: UP, lineHeight: 1.55, wordBreak: 'break-word' } }, `${t('cockpit.yuanxi.macro.live.lastError')}: ${yxDetail(mLiveInfo.lastError)}`) : null,
          macroFtResult ? h('div', { 'data-macro-ft-result': mFtHasVerdict ? (mFtAccepted ? 'accepted' : 'rejected') : 'done', role: 'status', style: { fontSize: 10.5, fontWeight: 650, color: mFtHasVerdict ? (mFtAccepted ? DOWN : WARN) : MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, mFtLine) : null,
          h('div', { 'data-macro-evolution': 'true', style: { display: 'flex', flexDirection: 'column', gap: 5 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.macro.evo.title')),
              (mEvoAccepted != null || mEvoRejected != null)
                ? h('span', { style: { fontSize: 10, color: MUTED } }, `${t('cockpit.yuanxi.macro.evo.accepted')} ${mInt(mEvoAccepted ?? 0)} · ${t('cockpit.yuanxi.macro.evo.rejected')} ${mInt(mEvoRejected ?? 0)}`)
                : null),
            mEvoRounds.length
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } }, mEvoRounds.map((r, i) => {
                const accepted = r.accepted === true
                const color = accepted ? DOWN : UP
                const before = yxText(r.versionBefore ?? r.beforeVersion ?? '—')
                const after = yxText(r.versionAfter ?? r.afterVersion ?? '—')
                const reason = yxDetail(r.reason ?? r.note ?? '')
                return h('div', { key: `evo-${i}`, 'data-evo-round': accepted ? 'accepted' : 'rejected', style: { display: 'flex', flexDirection: 'column', gap: 1, padding: '6px 8px', borderRadius: 6, border: `1px solid ${LINE}`, fontSize: 10, lineHeight: 1.55, color: MUTED } },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    chip(accepted ? t('cockpit.yuanxi.macro.evo.accepted') : t('cockpit.yuanxi.macro.evo.rejected'), color, true),
                    h('span', { style: { color: INK, fontWeight: 600 } }, `${before} → ${after}`),
                    h('span', { style: { color: INK, fontWeight: 600 } }, `${mAcc(r.beforeAcc)} → ${mAcc(r.candidateAcc)}`),
                    r.holdoutSamples != null ? h('span', null, `${t('cockpit.yuanxi.macro.evo.holdout')} ${mInt(r.holdoutSamples)}`) : null,
                    r.samples != null ? h('span', null, `${mInt(r.samples)} ${t('cockpit.yuanxi.macro.samples')}`) : null,
                    r.at != null ? h('span', { style: { marginLeft: 'auto' } }, yxTime(r.at)) : null),
                  reason ? h('div', { title: reason, style: { wordBreak: 'break-word' } }, `${t('cockpit.yuanxi.macro.evo.reason')}: ${reason}`) : null)
              }))
              : h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.55 } }, t('cockpit.yuanxi.macro.evo.none'))),
          h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, t('cockpit.yuanxi.macro.live.disclaimer')))

        const mLogsSection = (mRunning || mLogs.length)
          ? h('div', { 'data-macro-logs': 'true', style: { borderTop: `1px dashed ${LINE}`, paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.macro.logs.title')),
              h('span', { style: { fontSize: 9.5, color: MUTED } }, `${t('cockpit.yuanxi.macro.logs.recent')} · ${mLogs.length}/${mLogTotal} ${t('cockpit.yuanxi.macro.logs.lines')}`)),
            mLogs.length
              ? h('div', { style: { maxHeight: 150, overflowY: 'auto', padding: '7px 9px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'rgba(127,127,127,0.08)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 10, lineHeight: 1.55, color: INK, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } },
                mLogs.map((line, i) => h('div', { key: `mlog-${i}` }, line)))
              : h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, mProgress?.message ? yxDetail(mProgress.message) : t('cockpit.yuanxi.macro.logs.empty')))
          : null

        const macroCard = h('div', { 'data-macro-card': 'true', style: { ...cardStyle, border: `1px solid ${WARN}`, gap: 9 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 13, fontWeight: 700, color: INK, letterSpacing: '0.01em' } }, `◆ ${t('cockpit.yuanxi.macro.title')}`),
            chip(t('cockpit.yuanxi.macro.tagResearch'), BRAND),
            chip(t('cockpit.yuanxi.macro.tagArch'), BRAND),
            chip(mPhaseText, mRunning ? WARN : mPhaseKey === 'error' ? UP : mReport ? DOWN : MUTED),
            macroData?.pid != null ? h('span', { style: { fontSize: 10, color: MUTED } }, `pid ${yxText(macroData.pid)}`) : null,
            h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } },
              mRunning
                ? actionBtn(mStopLabel, macroStop, { primary: true, disabled: !!macroBusy })
                : [
                  actionBtn(mStartLabel, () => macroStart(false), { primary: true, disabled: !!macroBusy }),
                  actionBtn(mQuickLabel, () => macroStart(true), { disabled: !!macroBusy }),
                ])),
          h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, t('cockpit.yuanxi.macro.disclaimer')),
          macroError ? h('div', { role: 'alert', style: { fontSize: 10.5, color: UP, lineHeight: 1.55, wordBreak: 'break-word' } }, macroError) : null,
          macroActionError ? h('div', { role: 'alert', style: { fontSize: 10.5, color: UP, lineHeight: 1.55, wordBreak: 'break-word' } }, macroActionError) : null,
          macroNotice && !macroError && !macroActionError ? h('div', { style: { fontSize: 10.5, color: DOWN, lineHeight: 1.55, wordBreak: 'break-word' } }, macroNotice) : null,
          mEmpty ? h('div', { style: { fontSize: 11, color: INK, lineHeight: 1.65, wordBreak: 'break-word' } }, t('cockpit.yuanxi.macro.desc')) : null,
          mDataChips.length ? h('div', { 'data-macro-data': 'true', style: { display: 'flex', gap: 5, flexWrap: 'wrap' } }, mDataChips.map((c, i) => chip(c, MUTED, true))) : null,
          mLive,
          mReportSection,
          mOnlineSection,
          mDeploySection,
          mLogsSection)

        // Full-market macro forecasts (~172 rows): 25 per page + collapse. The
        // legacy 4-coin pool (<=25 rows) renders without pager/toggle, exactly as
        // before. Paging is display-only: the engine still consumes every row.
        const MACRO_FORECAST_PAGE_SIZE = 25
        const forecastIndexMap = new Map(forecasts.map((row, index) => [row, index]))
        const forecastSorted = [...forecasts].sort((a, b) => {
          const ai = forecastIndexMap.get(a) ?? 0
          const bi = forecastIndexMap.get(b) ?? 0
          if (macroForecastSort === 'name') return String(a?.key ?? '').localeCompare(String(b?.key ?? '')) || ai - bi
          if (macroForecastSort === 'confidence') return (Number(b?.confidence) || 0) - (Number(a?.confidence) || 0) || ai - bi
          if (macroForecastSort === 'heat') return (Number(b?.heat) || 0) - (Number(a?.heat) || 0) || ai - bi
          return (Number(b?.liquidityUsd) || 0) - (Number(a?.liquidityUsd) || 0) || ai - bi
        })
        const forecastPaged = forecasts.length > MACRO_FORECAST_PAGE_SIZE
        const forecastPages = Math.max(1, Math.ceil(forecasts.length / MACRO_FORECAST_PAGE_SIZE))
        const forecastPage = Math.min(Math.max(0, Number(macroForecastPage) || 0), forecastPages - 1)
        const forecastRows = forecastPaged
          ? forecastSorted.slice(forecastPage * MACRO_FORECAST_PAGE_SIZE, (forecastPage + 1) * MACRO_FORECAST_PAGE_SIZE)
          : forecastSorted
        const forecastFrom = forecastPaged ? forecastPage * MACRO_FORECAST_PAGE_SIZE + 1 : 1
        const forecastTo = forecastPaged ? Math.min(forecasts.length, (forecastPage + 1) * MACRO_FORECAST_PAGE_SIZE) : forecasts.length
        const forecastValidCount = forecasts.filter((f) => f?.valid === true).length
        const forecastShownCount = forecasts.filter(rowHasData).length
        const forecastVersion = yxText(svc.activeVersion ?? yuanxi?.activeVersion ?? activeVersion ?? '—')
        const forecastThresholdRaw = svc.threshold ?? yuanxi?.macro?.threshold ?? yuanxi?.threshold
        const forecastThreshold = forecastThresholdRaw != null && Number.isFinite(Number(forecastThresholdRaw))
          ? Number(forecastThresholdRaw).toFixed(3)
          : '—'
        const forecastPagerBtn = (label, nav, disabled, onClick) => h('button', {
          type: 'button', 'data-macro-forecast-nav': nav, disabled, onClick,
          style: {
            cursor: disabled ? 'not-allowed' : 'pointer', fontSize: 10, fontWeight: 600,
            padding: '3px 9px', borderRadius: 6, color: INK,
            background: 'var(--dsw-alias-bg-layer-2)', border: `1px solid ${LINE}`,
            opacity: disabled ? 0.45 : 1,
          },
        }, label)
        const forecastSortBtn = (value, label) => h('button', {
          type: 'button', 'data-macro-forecast-sort': value, 'data-macro-forecast-sort-active': macroForecastSort === value ? 'true' : undefined,
          onClick: () => { setMacroForecastSort(value); setMacroForecastPage(0) },
          style: {
            cursor: 'pointer', fontSize: 9.5, fontWeight: macroForecastSort === value ? 700 : 500,
            padding: '2px 8px', borderRadius: 999,
            color: macroForecastSort === value ? BRAND : MUTED,
            background: macroForecastSort === value ? `${BRAND}14` : 'transparent',
            border: `1px solid ${macroForecastSort === value ? BRAND : LINE}`,
          },
        }, label)
        const forecastLiquidityText = (value) => {
          const n = Number(value)
          if (!Number.isFinite(n) || n <= 0) return '—'
          if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
          if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`
          return `$${Math.round(n)}`
        }
        const forecastCard = h('div', { style: cardStyle },
          sectionTitle(t('cockpit.yuanxi.forecasts'), h('span', { style: { fontSize: 10, color: MUTED } }, forecastPaged ? `${forecastShownCount} / ${forecasts.length}` : String(forecastShownCount))),
          forecasts.length && hasForecastData
            ? [
              h('div', { 'data-macro-forecast-sortbar': 'true', style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', fontSize: 9.5, color: MUTED } },
                h('span', null, '排序'),
                forecastSortBtn('liquidity', '流动性'),
                forecastSortBtn('heat', '热度'),
                forecastSortBtn('confidence', '置信度'),
                forecastSortBtn('name', '名称')),
              forecastPaged ? h('div', { 'data-macro-forecast-summary': 'true', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 10, color: MUTED } },
                h('span', { style: { color: INK, fontWeight: 600 } }, mTpl(t('cockpit.yuanxi.forecasts.summary'), {
                  valid: forecastValidCount, total: forecasts.length, version: forecastVersion, threshold: forecastThreshold,
                })),
                h('button', {
                  type: 'button', 'data-macro-forecast-toggle': 'true',
                  onClick: () => setMacroForecastOpen((open) => !open),
                  style: {
                    cursor: 'pointer', marginLeft: 'auto', fontSize: 10, fontWeight: 600,
                    padding: '3px 9px', borderRadius: 6, color: INK,
                    background: 'var(--dsw-alias-bg-layer-2)', border: `1px solid ${LINE}`,
                  },
                }, macroForecastOpen ? t('cockpit.yuanxi.forecasts.collapse') : t('cockpit.yuanxi.forecasts.expand')))
                : null,
              (forecastValidCount === 0 || forecasts.some(f => f?.lowConfidence === true)) ? h('div', { 'data-macro-forecast-note': 'true', style: { fontSize: 9.5, color: WARN, lineHeight: 1.55, padding: '4px 7px', border: `1px dashed ${LINE}`, borderRadius: 6 } },
                forecasts.some(f => f?.calibrated === true)
                  ? `方向校准（横截面）：模型绝对概率有做空偏置（训练样本下跌居多，原始预测做空占比高）；本表方向/仓位/净收益/上行/下行已按全市场概率分位做相对校准——前20%高置信偏多、后20%高置信偏空、中间低置信参考；上行/下行为相对强度分位（%），净收益为相对市场的预期净收益；raw* 字段保留原始绝对预测。${forecastValidCount === 0 ? '当前无高置信可交易信号，低置信仅供参考、不构成开仓。' : `当前高置信 ${forecastValidCount} 个（多空按分位均衡）；低置信行仅参考、不构成开仓。`}`
                  : (forecastValidCount === 0
                    ? '当前无高置信可交易信号（全部为低置信）：表中方向、仓位、净收益、上行/下行展示的是模型原始预测值，仅作参考、不构成开仓；状态列为“低置信”。'
                    : '低置信行同样展示模型原始预测值（方向/仓位/净收益/上行/下行），仅作参考、不构成开仓；只有状态为有效的行才参与信号。')) : null,
              forecastPaged && !macroForecastOpen
                ? null
                : h('div', { style: { overflowX: 'auto' } },
              h('table', { style: { width: '100%', minWidth: 1060, borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums' } },
                h('thead', null, h('tr', null,
                  th(t('cockpit.yuanxi.col.symbol')), th('流动性'), th('热度'), th(t('cockpit.yuanxi.col.direction')), th(t('cockpit.yuanxi.col.size')),
                  th(t('cockpit.yuanxi.col.net')), th(t('cockpit.yuanxi.col.up')), th(t('cockpit.yuanxi.col.down')),
                  th(t('cockpit.yuanxi.col.entry')), th(t('cockpit.yuanxi.col.valid')), th(t('cockpit.yuanxi.col.age')),
                  th(t('cockpit.yuanxi.col.model')), th(t('cockpit.yuanxi.col.status')))),
                h('tbody', null, forecastRows.map((f, index) => {
                  const state = forecastState(f)
                  // Low-confidence rows keep direction='flat' for tradability,
                  // but the table should show the model's raw predicted
                  // direction (predDirection/lowConfDirection) instead of “—”.
                  const dispDir = f?.predDirection ?? (f?.lowConfidence ? f?.lowConfDirection : null) ?? f?.direction
                  const dirRaw = typeof dispDir === 'string' ? dispDir.toLowerCase() : dispDir
                  const ageMin = f?.ageMin != null && Number.isFinite(Number(f.ageMin))
                    ? Number(f.ageMin)
                    : (Number.isFinite(yxEpoch(f?.madeAt)) ? (nowMs - yxEpoch(f?.madeAt)) / 60000 : null)
                  const labelText = yxText(f?.label || f?.key)
                  const keyText = yxText(f?.key)
                  const reasonText = [f?.reason, f?.error].filter((v) => v != null && v !== '').map((v) => yxDetail(v)).join(' · ')
                  const netNumber = Number(f?.net)
                  const lowTag = f?.lowConfidence === true ? (f?.calibrated ? '低置信：横截面相对校准参考（仅展示，不交易）' : '低置信：模型原始预测（仅展示，不交易）') : undefined
                  const statusCell = h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 3, whiteSpace: 'normal' } },
                    h('span', { style: { ...chipStyle(state.color, true), background: 'transparent' }, title: reasonText || undefined }, state.label),
                    reasonText && state.key === 'error'
                      ? h('div', { style: { fontSize: 9.5, color: MUTED, maxWidth: 160, wordBreak: 'break-word' } }, reasonText)
                      : null)
                  return h('tr', { key: `${keyText}-${forecastPage}-${index}`, 'data-macro-forecast-row': keyText },
                    td(h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1 } },
                      h('span', { style: { fontWeight: 600 } }, labelText),
                      labelText !== keyText ? h('span', { style: { fontSize: 9.5, color: MUTED } }, keyText) : null)),
                    td(h('span', { style: { color: MUTED, fontSize: 9.5 } }, forecastLiquidityText(f?.liquidityUsd))),
                    td(h('span', { style: { color: Number(f?.heat) > 0 ? INK : MUTED, fontSize: 9.5 } }, f?.heat != null && Number.isFinite(Number(f.heat)) ? Number(f.heat).toFixed(2) : '—')),
                    td(h('span', { style: { color: dirColor(dirRaw), fontWeight: 650 } }, dirText(dirRaw))),
                    td(h('span', { title: lowTag }, fmtSize(f?.size))),
                    td(h('span', { title: lowTag, style: { color: netNumber > 0 ? UP : netNumber < 0 ? DOWN : MUTED, fontWeight: 600 } }, fmtReturn(f?.net))),
                    td(h('span', { title: lowTag, style: { color: UP } }, fmtReturn(f?.up))),
                    td(h('span', { title: lowTag, style: { color: DOWN } }, fmtReturn(f?.down))),
                    td(yxTime(f?.entryMs)),
                    td(yxTime(f?.validUntilMs)),
                    td(fmtAge(ageMin)),
                    td(yxText(f?.modelVersion ?? f?.model)),
                    td(statusCell, { whiteSpace: 'normal' }),
                  )
                }))),
                ),
              forecastPaged && macroForecastOpen
                ? h('div', { 'data-macro-forecast-pager': 'true', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 10, color: MUTED } },
                  forecastPagerBtn(t('cockpit.yuanxi.forecasts.prev'), 'prev', forecastPage <= 0, () => setMacroForecastPage(Math.max(0, forecastPage - 1))),
                  h('span', { 'data-macro-forecast-page': String(forecastPage + 1) }, mTpl(t('cockpit.yuanxi.forecasts.page'), { page: forecastPage + 1, pages: forecastPages })),
                  forecastPagerBtn(t('cockpit.yuanxi.forecasts.next'), 'next', forecastPage >= forecastPages - 1, () => setMacroForecastPage(Math.min(forecastPages - 1, forecastPage + 1))),
                  h('span', { style: { marginLeft: 'auto' } }, mTpl(t('cockpit.yuanxi.forecasts.range'), { from: forecastFrom, to: forecastTo, total: forecasts.length })))
                : null,
            ]
            : h('div', { style: { fontSize: 11, color: MUTED, padding: '8px 0' } }, t('cockpit.yuanxi.forecasts.empty')))

        const unifiedModelRows = unifiedList.map((m, index) => {
          const versionRaw = m?.version ?? m?.id ?? ''
          const versionText = yxText(versionRaw)
          const statusRaw = typeof m?.status === 'string' ? m.status.toLowerCase() : ''
          const gate = gateOf(m)
          const canPromote = canPromoteModel(m, statusRaw, gate, versionRaw)
          const promoteKey = `promote:${versionText}`
          const rejectKey = `reject:${versionText}`
          const promoteLabel = statusRaw === 'archived' ? t('cockpit.yuanxi.rollback') : t('cockpit.yuanxi.promote')
          const gateInfo = `${t('cockpit.yuanxi.gate')}: ${gate.passed === true ? t('cockpit.yuanxi.gatePassed') : gate.passed === false ? t('cockpit.yuanxi.gateFailed') : '—'}${gate.improvement != null ? ` · ${t('cockpit.yuanxi.gateImprovement')} ${fmtImprovement(gate.improvement)}` : ''}`
          return h('div', { key: `${versionText}-${index}`, style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '7px 9px', borderRadius: 7, border: `1px solid ${LINE}` } },
            h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK, fontVariantNumeric: 'tabular-nums' } }, versionText),
            chip(modelStatusLabel(statusRaw), modelStatusColor(statusRaw), true),
            isUnifiedModel(m) ? chip(t('cockpit.yuanxi.unified.kind'), BRAND, true) : null,
            h('span', { style: { fontSize: 10.5, color: MUTED } }, `${t('cockpit.yuanxi.parent')} ${yxText(m?.parent ?? m?.parentVersion ?? m?.parent_version)}`),
            h('span', { style: { fontSize: 10.5, color: MUTED } }, `${t('cockpit.yuanxi.created')} ${yxTime(m?.created_at ?? m?.createdAt ?? m?.created)}`),
            // 统一模型的 gate 带 profiles/checks，整段 JSON 太长，不做 title；简略显示 passed。
            h('span', { title: m?.gate != null && !isUnifiedModel(m) ? yxDetail(m.gate) : undefined, style: { fontSize: 10.5, color: gate.passed === false ? WARN : MUTED } }, gateInfo),
            statusRaw === 'shadow' || statusRaw === 'archived'
              ? h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } },
                actionBtn(yxBusy === promoteKey ? t('cockpit.yuanxi.acting') : promoteLabel,
                  () => yxAct(promoteKey, 'promote', { version: versionRaw }, statusRaw === 'archived' ? 'cockpit.yuanxi.rolledBack' : 'cockpit.yuanxi.promoted'),
                  { primary: true, disabled: !canPromote, title: canPromote ? undefined : t('cockpit.yuanxi.gateBlocked') }),
                statusRaw === 'shadow'
                  ? actionBtn(yxBusy === rejectKey ? t('cockpit.yuanxi.acting') : t('cockpit.yuanxi.reject'),
                    () => yxAct(rejectKey, 'reject', { version: versionRaw }, 'cockpit.yuanxi.rejected'),
                    { disabled: versionRaw === '' || versionRaw == null })
                  : null)
              : null)
        })
        // 宏观研究模型组：无统一模型的 晋升/回退/拒绝 按钮；archived 行可手动部署/回退（POST macro/deploy，
        // 与训练室「上线 / 微调」及独立 holdout 门控共用同一 deploy 状态）；active 行只展示、无操作按钮。
        const macroModelRows = macroList.map((m, index) => {
          const versionRaw = m?.version ?? m?.id ?? ''
          const versionText = yxText(versionRaw)
          const statusRaw = typeof m?.status === 'string' ? m.status.toLowerCase() : ''
          const isDeployed = statusRaw === 'active' || m?.active === true || (svc.activeVersion != null && String(svc.activeVersion) === versionText)
          const parentRaw = m?.parent ?? m?.parentVersion ?? m?.parent_version ?? null
          const createdRaw = m?.created_at ?? m?.createdAt ?? m?.created ?? null
          const macroProfiles = Array.isArray(m?.profiles) ? m.profiles.map(String) : (typeof m?.profiles === 'string' ? [m.profiles] : [])
          const gateNote = yxDetail(m?.gate?.note ?? m?.gateNote ?? '')
          const statusLabel = isDeployed ? t('cockpit.yuanxi.macro.models.active') : (statusRaw === 'archived' ? t('cockpit.yuanxi.macro.models.archived') : modelStatusLabel(statusRaw))
          // sidecar 元数据（旧条目没有这些字段 → 不显示，保持兼容）：
          // label（如 全量模型 v2）、featureSet（full/base/full-no-cn）、paramCount/inputDim、该版本阈值、metrics 简表。
          const macroLabel = m?.label != null && m.label !== '' ? yxText(m.label) : ''
          const featureSetRaw = String(m?.featureSet ?? m?.feature_set ?? '').toLowerCase()
          const featureSetKey = featureSetRaw === 'full' ? 'full' : featureSetRaw === 'base' ? 'base' : (featureSetRaw === 'full-no-cn' || featureSetRaw === 'full_no_cn') ? 'fullNoCn' : ''
          const featureSetLabel = featureSetKey ? t(`cockpit.yuanxi.macro.models.feature.${featureSetKey}`) : featureSetRaw
          const macroParamCount = mNum(m?.paramCount ?? m?.param_count)
          const macroInputDim = mNum(m?.inputDim ?? m?.input_dim)
          const macroThreshold = mNum(m?.threshold)
          const macroShapeBits = []
          if (macroInputDim != null) macroShapeBits.push(`${mInt(macroInputDim)} ${t('cockpit.yuanxi.macro.models.dim')}`)
          if (macroParamCount != null) macroShapeBits.push(`${mMoney(macroParamCount, 0)} ${t('cockpit.yuanxi.macro.models.params')}`)
          const macroMetricBits = []
          if (m?.metrics && typeof m.metrics === 'object') {
            const mm = m.metrics
            const atText = (a, c) => `${mAcc(a)}${c != null ? `@${mAcc(c)}` : ''}`
            if (mNum(mm.overall_acc) != null) macroMetricBits.push(`overall ${mAcc(mm.overall_acc)}`)
            if (mNum(mm.high_conf_acc) != null) macroMetricBits.push(`hc20 ${atText(mm.high_conf_acc, mm.high_conf_coverage)}`)
            if (mNum(mm.tier10_acc) != null) macroMetricBits.push(`tier10 ${atText(mm.tier10_acc, mm.tier10_coverage)}`)
            if (mNum(mm.overall_net_mean) != null) macroMetricBits.push(`net ${mBp(mm.overall_net_mean)}`)
          }
          return h('div', { key: `macro-${versionText}-${index}`, 'data-macro-model-version': versionText, 'data-macro-model-status': isDeployed ? 'active' : (statusRaw || 'archived'), 'data-macro-model-label': macroLabel || undefined, 'data-macro-model-feature-set': featureSetRaw || undefined, 'data-macro-model-threshold': macroThreshold != null ? String(macroThreshold) : undefined, style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '7px 9px', borderRadius: 7, border: `1px solid ${isDeployed ? DOWN : LINE}`, background: isDeployed ? 'rgba(48,164,108,0.05)' : 'transparent' } },
            h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK, fontVariantNumeric: 'tabular-nums', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } }, versionText),
            macroLabel ? h('span', { 'data-macro-model-label': macroLabel, style: { display: 'inline-flex' } }, chip(macroLabel, BRAND, true)) : null,
            chip(statusLabel, isDeployed ? DOWN : MUTED, true),
            featureSetRaw ? chip(featureSetLabel, featureSetRaw === 'full' ? WARN : MUTED, true) : null,
            chip(t('cockpit.yuanxi.macro.models.kind'), BRAND, true),
            macroShapeBits.length ? h('span', { 'data-macro-model-shape': 'true', style: { fontSize: 10.5, color: INK, fontWeight: 600, fontVariantNumeric: 'tabular-nums' } }, macroShapeBits.join(' · ')) : null,
            macroThreshold != null ? h('span', { 'data-macro-model-threshold': String(macroThreshold), style: { fontSize: 10.5, color: WARN, fontWeight: 650, fontVariantNumeric: 'tabular-nums' } }, mTpl(t('cockpit.yuanxi.macro.models.threshold'), { value: macroThreshold.toFixed(4) })) : null,
            macroMetricBits.length ? h('span', { 'data-macro-model-metrics': 'true', style: { fontSize: 10.5, color: MUTED, fontVariantNumeric: 'tabular-nums' } }, macroMetricBits.join(' · ')) : null,
            h('span', { style: { fontSize: 10.5, color: MUTED } }, `${t('cockpit.yuanxi.parent')} ${parentRaw == null || parentRaw === '' ? '—' : yxText(parentRaw)}`),
            h('span', { style: { fontSize: 10.5, color: MUTED } }, `${t('cockpit.yuanxi.created')} ${yxTime(createdRaw)}`),
            macroProfiles.length ? h('span', { style: { fontSize: 10.5, color: MUTED } }, `profiles ${macroProfiles.join(' / ')}`) : null,
            gateNote ? h('span', { style: { fontSize: 10.5, color: MUTED } }, `${t('cockpit.yuanxi.macro.models.gate')}: ${gateNote}`) : null,
            !isDeployed
              ? h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } },
                actionBtn(macroDeployBusy ? t('cockpit.yuanxi.macro.live.working') : t('cockpit.yuanxi.macro.models.deployBtn'), () => macroDeployVersion(versionRaw, macroThreshold), {
                  disabled: mCtlBusy || versionRaw == null || versionRaw === '',
                  attrs: { 'data-macro-model-deploy': versionText },
                }))
              : null)
        })
        const modelCard = h('div', { style: cardStyle },
          sectionTitle(t('cockpit.yuanxi.models'), h('span', { style: { fontSize: 10, color: MUTED } }, String(unifiedList.length + macroList.length))),
          unifiedList.length
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, unifiedModelRows)
            : (macroList.length ? null : h('div', { style: { fontSize: 11, color: MUTED, padding: '4px 0' } }, t('cockpit.yuanxi.models.empty'))),
          h('div', { 'data-macro-models': 'true', 'data-macro-models-engine': engineKind || '', style: { marginTop: unifiedList.length ? 8 : 4, paddingTop: 9, borderTop: `1px dashed ${LINE}`, display: 'flex', flexDirection: 'column', gap: 6 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.macro.models.title')),
              h('span', { style: { fontSize: 10, color: MUTED } }, String(macroList.length)),
              chip(`engine=${engineKind || '—'}`, macroEngine ? DOWN : MUTED, true)),
            h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, t('cockpit.yuanxi.macro.models.usage')),
            macroList.length
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, macroModelRows)
              : h('div', { style: { fontSize: 10.5, color: MUTED, padding: '2px 0' } }, t('cockpit.yuanxi.macro.models.empty')),
            h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, t('cockpit.yuanxi.macro.models.managed'))))

        // ── 模型与接入（task-47）：训练中 / 已训练/隔离模型 / 当前 active；用于实盘 / 用于模拟盘 + 确认弹窗 ──
        // 旧「模型版本」卡里的部署/回退按钮保持不变；这里只做注册表展示与一键接入（API 端仍做全部安全校验）。
        const access = modelsCatalog && typeof modelsCatalog === 'object' ? modelsCatalog : null
        const accessModels = Array.isArray(access?.models) ? access.models : []
        const accessTraining = Array.isArray(access?.training) ? access.training : []
        const accessCurrent = access?.current ?? {}
        const accessTrading = accessCurrent.trading ?? {}
        const accessLoop = accessCurrent.loop ?? {}
        const accessSession = accessCurrent.session ?? {}
        const accessPrevious = access?.previous ?? null
        const accessFmtEta = (sec) => {
          const n = Number(sec)
          if (!Number.isFinite(n) || n < 0) return '—'
          if (n >= 3600) return `${Math.floor(n / 3600)}h ${Math.round((n % 3600) / 60)}m`
          return `${Math.max(1, Math.round(n / 60))}m`
        }
        const accessStateKey = (m) => (m?.active === true ? 'active' : m?.previous === true ? 'previous' : m?.state === 'archived' ? 'archived' : m?.state === 'failed' ? 'failed' : 'ready')
        const accessStateColor = (m) => (m?.active === true ? DOWN : m?.previous === true ? BRAND : m?.state === 'failed' ? WARN : m?.state === 'archived' ? MUTED : INK)
        const accessStateText = (m) => t(`cockpit.yuanxi.access.${accessStateKey(m)}`)
        const accessEn = String(locale ?? '').toLowerCase().startsWith('en')
        const accessIsHidden = (m) => m?.hidden === true || m?.removed === true || m?.state === 'hidden' || m?.visible === false
        const accessIsExternal = (m) => m?.external === true || m?.standalone === true || ['external', 'standalone'].includes(String(m?.sourceClass ?? m?.sourceKind ?? m?.origin ?? '')) || m?.family === 'external' || m?.source?.external === true
        const accessL10n = (v, en) => {
          if (v == null) return ''
          if (typeof v === 'string') return v
          if (Array.isArray(v)) return v.map((x) => accessL10n(x, en)).filter(Boolean).join(' · ')
          if (typeof v === 'object') {
            const pick = en ? (v.en ?? v.enUS ?? v['en-US']) : (v.zh ?? v['zh-CN'])
            if (typeof pick === 'string') return pick
            return yxDetail(v)
          }
          return String(v)
        }
        // 模型说明：优先 catalog.description（task-53 最终键：summary/summaryEn、supports、availability、howToUse/En、limitations/En、recommendedForLabel）；
        // 后端未就绪时由本地目录字段如实生成并明确标注 fallback；不写营销/不承诺收益。
        const accessAboutOf = (m) => {
          const en = accessEn
          const d = m?.description && typeof m.description === 'object' ? m.description : null
          const fromCatalog = Boolean(d && (d.summary || d.summaryEn || d.limitations || d.limitationsEn))
          if (fromCatalog) {
            const sup = d.supports && typeof d.supports === 'object' ? d.supports : null
            const avail = d.availability && typeof d.availability === 'object' ? d.availability : null
            const supports = []
            if (sup) {
              if (sup.symbolsCount != null) supports.push(en ? `${sup.symbolsCount} symbols` : `${sup.symbolsCount} 个标的`)
              if (Array.isArray(sup.profiles) && sup.profiles.length) supports.push(`${en ? 'profiles' : '周期'} ${sup.profiles.join('/')}`)
              if (sup.featureSet) supports.push(`${en ? 'features' : '特征'} ${accessL10n(sup.featureSet, en)}`)
              if (sup.featureContract || sup.evidenceDim != null || sup.inputDim != null) supports.push(`${en ? 'contract' : '契约'} ${accessL10n(sup.featureContract ?? '—', en)}${sup.evidenceDim != null ? ` · ev ${sup.evidenceDim}` : ''}${sup.inputDim != null ? ` · ${sup.inputDim} dim` : ''}`)
              if (sup.attention != null) supports.push(sup.attention ? (en ? 'v3 same-entry attention (training-side; not exported live)' : 'v3 same-entry attention（训练侧；live 未导出权重）') : (en ? 'no attention weights' : '无 attention 权重（不伪造）'))
              if (sup.paramCount != null) supports.push(`${Number(sup.paramCount).toLocaleString('en-US')} ${en ? 'params' : '参数'}`)
              if (sup.architecture) supports.push(accessL10n(sup.architecture, en))
              if (sup.threshold != null) supports.push(`${en ? 'threshold' : '阈值'} ${Number(sup.threshold).toFixed(4)}`)
              if (sup.samples && typeof sup.samples === 'object') {
                const s = sup.samples
                const bits = []
                if (s.train != null) bits.push(`train ${s.train}`)
                if (s.val != null) bits.push(`val ${s.val}`)
                if (s.test != null) bits.push(`test ${s.test}`)
                if (bits.length) supports.push(`${en ? 'samples' : '样本'} ${bits.join(' / ')}`)
              }
              if (sup.trainingWindow && (sup.trainingWindow.from || sup.trainingWindow.to)) supports.push(`${en ? 'window' : '训练窗口'} ${accessL10n(sup.trainingWindow.from, en) || '—'} → ${accessL10n(sup.trainingWindow.to, en) || '—'}`)
            }
            const availability = []
            if (avail) {
              availability.push(`${en ? 'paper' : '模拟盘'}: ${avail.paper?.ok ? (en ? 'available' : '可用') : `${en ? 'unavailable' : '不可用'}${Array.isArray(avail.paper?.reasons) && avail.paper.reasons.length ? ` · ${avail.paper.reasons.join('；')}` : ''}`}`)
              availability.push(`${en ? 'live' : '实盘'}: ${avail.live?.ok ? (en ? 'available (needs liveEnabled/keys/confirm)' : '可用（需 liveEnabled/密钥/确认）') : `${en ? 'unavailable' : '不可用'}${Array.isArray(avail.live?.reasons) && avail.live.reasons.length ? ` · ${avail.live.reasons.join('；')}` : ''}`}`)
              if (avail.recommendedForLabel || avail.recommendedFor) availability.push(`${en ? 'recommended' : '建议'} ${accessL10n(en ? (d.recommendedForLive === false ? 'paper / research' : (avail.recommendedFor ?? '')) : (avail.recommendedForLabel ?? avail.recommendedFor ?? ''), en)}`)
            }
            return {
              source: 'catalog',
              summary: accessL10n(en ? (d.summaryEn ?? d.summary ?? '') : (d.summary ?? d.summaryEn ?? ''), en),
              supports,
              availability: availability.length ? availability : [en ? 'see model readiness' : '见模型就绪状态'],
              howToUse: (en ? (d.howToUseEn ?? d.howToUse) : (d.howToUse ?? d.howToUseEn)) ?? [],
              limitations: (en ? (d.limitationsEn ?? d.limitations) : (d.limitations ?? d.limitationsEn)) ?? [],
              recommendedFor: accessL10n(en ? (d.recommendedForLabel ?? d.recommendedFor ?? '') : (d.recommendedForLabel ?? d.recommendedFor ?? ''), en),
            }
          }
          const fc = m?.featureContract ?? {}
          const supports = []
          if (m?.symbolsCount != null) supports.push(en ? `${m.symbolsCount} symbols` : `${m.symbolsCount} 个标的`)
          if (fc.name) supports.push(`${en ? 'features' : '特征'} ${yxText(fc.name)}${fc.allEvidence ? ' · evidence' : ''}${fc.evidenceDim != null ? ` · ev ${fc.evidenceDim}` : ''}${fc.inputDim != null ? ` · ${fc.inputDim} dim` : ''}`)
          if (m?.threshold != null) supports.push(`${en ? 'threshold' : '阈值'} ${Number(m.threshold).toFixed(4)}`)
          if (m?.paramCount != null) supports.push(`${Number(m.paramCount).toLocaleString('en-US')} ${en ? 'params' : '参数'}`)
          supports.push(m?.attention?.available === true || m?.attention?.implemented === true ? (en ? 'v3 same-entry attention (training-side, not exported live)' : 'v3 same-entry attention（训练侧；live 未导出权重）') : (en ? 'no attention weights exported (not fabricated)' : '无 attention 权重（不伪造）'))
          const test = m?.metrics?.test ?? null
          const limitations = [en ? '65% is a target, not a guarantee; misses are shown as-is.' : '65% 是目标不是保证（未达如实显示）。']
          if (test?.accuracy != null) { const acc = Number(test.accuracy) <= 1 ? Number(test.accuracy) * 100 : Number(test.accuracy); if (acc < 65) limitations.push(en ? `test accuracy ${acc.toFixed(1)}% (below 65%)` : `test 准确率 ${acc.toFixed(1)}%（未达 65%）`) }
          if (m?.smoke === true) limitations.push(en ? 'smoke/shim model — not for live.' : 'smoke/冒烟模型，不可实盘。')
          if (String(m?.family ?? '').includes('v3') || String(m?.modelKind ?? '').includes('v3')) limitations.push(en ? 'v3 evidence is sparse; live usefulness unproven — paper first, no heavy live.' : 'v3 证据稀疏、尚无 edge；先 paper，不建议重仓实盘。')
          if (m?.state === 'failed') limitations.push(en ? 'state failed — unusable until fixed.' : '状态 failed，修复前不可用。')
          return {
            source: 'fallback',
            summary: en ? `${m?.label ?? yxText(m?.version)} · ${m?.familyLabel ?? m?.family ?? 'model'} · ${m?.symbolsCount ?? '—'} symbols` : `${m?.label ?? yxText(m?.version)} · ${m?.familyLabel ?? m?.family ?? 'model'} · ${m?.symbolsCount ?? '—'} 个标的`,
            supports,
            availability: [en ? 'Paper first; live requires liveEnabled + keys + explicit confirm/flatten.' : '先 paper；实盘需 liveEnabled + 密钥 + 明确确认/平仓。'],
            howToUse: [en ? 'Paper first; live requires liveEnabled + exchange keys + explicit confirm/flatten.' : '先 paper；实盘需 liveEnabled + 交易所密钥 + 明确确认/平仓。'],
            limitations,
            recommendedFor: en ? 'observation / paper first; not recommended for heavy live.' : '观察 / 先 paper；不推荐重仓实盘。',
          }
        }
        const accessAllModels = (() => {
          const map = new Map()
          const add = (m) => {
            if (typeof m === 'string' && m) m = { version: m }
            if (!m || typeof m !== 'object') return
            const v = String(m.version ?? m.id ?? '')
            if (!v) return
            map.set(v, { ...(map.get(v) ?? {}), ...m })
          }
          const pd = modelPanel.data
          if (pd) for (const list of [pd.models, pd.allModels, pd.hiddenModels, pd.externalModels, pd.hidden, pd.external, pd.standalone]) if (Array.isArray(list)) list.forEach(add)
          for (const m of accessModels) add(m)
          return [...map.values()]
        })()
        const accessPanelQuery = String(modelPanel.query ?? '').trim().toLowerCase()
        const accessPanelRows = accessAllModels.filter((m) => {
          const hidden = accessIsHidden(m)
          const external = accessIsExternal(m)
          if (modelPanel.filter === 'loaded' && hidden) return false
          if (modelPanel.filter === 'hidden' && !hidden) return false
          if (modelPanel.filter === 'external' && !external) return false
          if (!accessPanelQuery) return true
          const hay = [m.version, m.label, m.family, m.familyLabel, m.modelKind, m.featureSet, m.sourceClass, m.source?.path, m.source?.dir, m.source?.reportPath, m.ckptPath, m.reportPath, m.description?.summary, m.description?.summaryEn, m.parent, m.parentVersion].filter((x) => x != null).join(' ').toLowerCase()
          return hay.includes(accessPanelQuery)
        })
        const accessRows = accessModels.map((m, index) => {
          const version = yxText(m?.version)
          const paperOk = m?.canActivate?.paper?.ok === true
          const liveOk = m?.canActivate?.live?.ok === true
          const paperReasons = Array.isArray(m?.canActivate?.paper?.reasons) ? m.canActivate.paper.reasons : []
          const liveReasons = (Array.isArray(m?.canActivate?.live?.reasons) ? m.canActivate.live.reasons : []).filter((r) => !paperReasons.includes(r))
          const contract = m?.featureContract ?? {}
          const testMetrics = m?.metrics?.test ?? null
          const metricBits = []
          if (testMetrics) {
            if (testMetrics.accuracy != null) metricBits.push(`acc ${mAcc(testMetrics.accuracy)}`)
            if (testMetrics.highConfAccuracy != null) metricBits.push(`hc ${mAcc(testMetrics.highConfAccuracy)}${testMetrics.highConfCoverage != null ? `@${mAcc(testMetrics.highConfCoverage)}` : ''}`)
            if (testMetrics.netMean != null) metricBits.push(`net ${mBp(testMetrics.netMean)}`)
          }
          const sourcePath = m?.source?.reportPath ?? m?.source?.path ?? m?.ckptPath ?? ''
          const sourceDir = m?.source?.dir ?? ''
          const isActive = m?.active === true
          const useDisabled = Boolean(modelBusy)
          const hiddenFlag = accessIsHidden(m)
          const externalFlag = accessIsExternal(m)
          const aboutOpen = modelAbout[version] === true
          const about = accessAboutOf(m)
          return h('div', { key: `access-${version}-${index}`, 'data-model-row': version, 'data-model-state': accessStateKey(m), 'data-model-active': isActive ? 'true' : undefined, 'data-model-family': String(m?.family ?? ''), style: { display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 9px', borderRadius: 7, border: `1px solid ${isActive ? DOWN : LINE}`, background: isActive ? 'rgba(48,164,108,0.05)' : 'transparent' } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK, fontVariantNumeric: 'tabular-nums', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } }, version),
              h('span', { title: m?.label ?? version, style: { fontSize: 10.5, color: MUTED, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, yxText(m?.label ?? version)),
              chip(accessStateText(m), accessStateColor(m), true),
              chip(yxText(m?.familyLabel ?? m?.family ?? '—'), m?.family === 'fullmarket' ? BRAND : MUTED, true),
              m?.imported === true ? chip(t('cockpit.yuanxi.access.imported'), BRAND, true) : null,
              hiddenFlag ? chip(t('cockpit.yuanxi.access.hiddenChip'), WARN, true) : null,
              externalFlag ? chip(t('cockpit.yuanxi.access.externalChip'), BRAND, true) : null,
              m?.smoke === true ? chip(t('cockpit.yuanxi.access.smoke'), WARN, true) : null,
              chip(`${t('cockpit.yuanxi.access.contract')} ${yxText(contract?.name ?? m?.featureSet ?? '—')}${contract?.evidenceDim != null ? ` · ev ${mInt(contract.evidenceDim)}` : ''}`, contract?.name === 'all' ? BRAND : MUTED, true),
              chip(`${mInt(m?.symbolsCount)} symbols`, MUTED, true),
              m?.threshold != null ? chip(`${t('cockpit.yuanxi.access.threshold')} ${Number(m.threshold).toFixed(4)}`, WARN, true) : null,
              m?.featureSet ? chip(String(m.featureSet), MUTED, true) : null
            ),
            metricBits.length ? h('div', { 'data-model-metrics': 'true', style: { fontSize: 10.5, color: MUTED, fontVariantNumeric: 'tabular-nums', lineHeight: 1.5 } }, metricBits.join(' · ')) : null,
            h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.5, wordBreak: 'break-word' } },
              `${sourceDir ? `${sourceDir}${sourcePath ? ' · ' : ''}` : ''}${sourcePath || '—'}${m?.ckptBytes != null ? ` · ${(Number(m.ckptBytes) / 1024 / 1024).toFixed(2)} MB` : ''}${m?.source?.sha256 ? ` · sha256 ${String(m.source.sha256).slice(0, 12)}…` : ''}${m?.source?.origin === 'copy' ? ' · copied' : ''}`),
            paperReasons.length ? h('div', { 'data-model-paper-reasons': 'true', style: { fontSize: 10, color: WARN, lineHeight: 1.55, wordBreak: 'break-word' } }, `${t('cockpit.yuanxi.access.paperUnavailable')}${paperReasons.join('；')}`) : null,
            liveReasons.length ? h('div', { 'data-model-live-reasons': 'true', style: { fontSize: 10, color: WARN, lineHeight: 1.55, wordBreak: 'break-word' } }, `${t('cockpit.yuanxi.access.liveUnavailable')}${liveReasons.join('；')}`) : null,
            aboutOpen ? h('div', { 'data-model-about': version, style: { display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 9px', borderRadius: 7, border: `1px dashed ${LINE}`, background: 'var(--dsw-alias-bg-layer-2, transparent)' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('span', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.access.aboutTitle')),
                h('span', { style: { fontSize: 9.5, color: MUTED } }, about.source === 'catalog' ? t('cockpit.yuanxi.access.aboutFromCatalog') : t('cockpit.yuanxi.access.aboutFallback'))),
              about.summary ? h('div', { 'data-model-about-summary': 'true', style: { fontSize: 10.5, color: INK, lineHeight: 1.6, wordBreak: 'break-word' } }, about.summary) : null,
              [['supports', about.supports], ['availability', about.availability], ['howToUse', about.howToUse], ['limitations', about.limitations]].map(([key, items]) => {
                const labelKey = key === 'supports' ? 'aboutSupports' : key === 'availability' ? 'aboutAvailability' : key === 'howToUse' ? 'aboutHowTo' : 'aboutLimits'
                const lines = Array.isArray(items) ? items.filter(Boolean) : (items ? [items] : [])
                if (!lines.length) return null
                return h('div', { key: `about-${key}`, 'data-model-about-section': key, style: { display: 'grid', gridTemplateColumns: 'minmax(72px, auto) minmax(0, 1fr)', gap: 6, alignItems: 'baseline', fontSize: 10, lineHeight: 1.55 } },
                  h('span', { style: { color: MUTED } }, t(`cockpit.yuanxi.access.${labelKey}`)),
                  h('div', { style: { color: INK, wordBreak: 'break-word' } }, lines.map((line, i) => h('div', { key: i }, key === 'limitations' ? `· ${line}` : line))))
              }),
              about.recommendedFor ? h('div', { 'data-model-about-recommended': 'true', style: { display: 'grid', gridTemplateColumns: 'minmax(72px, auto) minmax(0, 1fr)', gap: 6, fontSize: 10, lineHeight: 1.55 } },
                h('span', { style: { color: MUTED } }, t('cockpit.yuanxi.access.aboutRecommended')),
                h('span', { style: { color: WARN, fontWeight: 600, wordBreak: 'break-word' } }, about.recommendedFor)) : null
            ) : null,
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 1 } },
              isActive ? chip(t('cockpit.yuanxi.access.currentTitle'), DOWN, true) : null,
              h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } },
                actionBtn(aboutOpen ? t('cockpit.yuanxi.access.aboutClose') : t('cockpit.yuanxi.access.about'), () => setModelAbout((prev) => ({ ...prev, [version]: !prev[version] })), { primary: false, attrs: { 'data-model-about-toggle': version } }),
                actionBtn(t('cockpit.yuanxi.access.hide'), () => { setModelsActionError(null); setModelsNotice(null); setModelHideConfirm({ version, label: m?.label ?? version }) }, { disabled: useDisabled || isActive || hiddenFlag, primary: false, title: isActive ? t('cockpit.yuanxi.access.hideTitle') : t('cockpit.yuanxi.access.hideTitle'), attrs: { 'data-model-hide': version, 'data-model-hide-disabled': isActive ? 'true' : undefined } }),
                actionBtn(t('cockpit.yuanxi.access.useLive'), () => modelOpenConfirm(m, 'live'), { disabled: useDisabled || !liveOk, primary: false, title: liveOk ? t('cockpit.yuanxi.access.useLive') : liveReasons.concat(paperReasons).join('；'), attrs: { 'data-model-use': version, 'data-model-target': 'live' } }),
                actionBtn(t('cockpit.yuanxi.access.usePaper'), () => modelOpenConfirm(m, 'paper'), { disabled: useDisabled || !paperOk, primary: true, title: paperOk ? t('cockpit.yuanxi.access.usePaper') : paperReasons.join('；'), attrs: { 'data-model-use': version, 'data-model-target': 'paper' } })
              )
            )
          )
        })
        const accessTrainingRows = accessTraining.map((job, index) => {
          const p = job?.progress && typeof job.progress === 'object' ? job.progress : {}
          const pctRaw = Number(p.percent)
          const pct = Number.isFinite(pctRaw) ? Math.max(0, Math.min(100, pctRaw)) : null
          const bits = []
          if (p.epoch != null) bits.push(`${t('cockpit.yuanxi.access.trainingEpoch')} ${mInt(p.epoch)}${p.totalEpochs != null ? ` / ${mInt(p.totalEpochs)}` : ''}`)
          if (p.loss != null) bits.push(`${t('cockpit.yuanxi.access.trainingLoss')} ${Number(p.loss).toFixed(4)}`)
          if (p.valAcc != null) bits.push(`val ${mAcc(p.valAcc)}`)
          if (p.etaSec != null) bits.push(`${t('cockpit.yuanxi.access.trainingEta')} ${accessFmtEta(p.etaSec)}`)
          if (pct != null) bits.push(`${pct}%`)
          return h('div', { key: `access-job-${job?.id ?? index}`, 'data-model-training-job': String(job?.id ?? index), 'data-model-training-state': String(job?.state ?? ''), style: { display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 9px', borderRadius: 7, border: `1px solid ${LINE}` } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, yxText(job?.label ?? job?.id)),
              chip(job?.state === 'training' ? t('cockpit.yuanxi.training') : job?.state === 'failed' ? t('cockpit.yuanxi.access.trainingFailed') : yxText(job?.state), job?.state === 'training' ? BRAND : WARN, true),
              job?.version ? h('span', { style: { fontSize: 10.5, color: MUTED, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } }, yxText(job.version)) : null,
              job?.family ? chip(String(job.family), MUTED, true) : null,
              job?.kind === 'external' ? chip('external', MUTED, true) : null
            ),
            bits.length ? h('div', { style: { fontSize: 10.5, color: MUTED, fontVariantNumeric: 'tabular-nums', lineHeight: 1.5 } }, bits.join(' · ')) : null,
            pct != null ? h('div', { style: { height: 5, borderRadius: 3, background: 'var(--dsw-alias-bg-layer-1)', overflow: 'hidden', border: `1px solid ${LINE}` } }, h('div', { style: { width: `${pct}%`, height: '100%', background: BRAND } })) : null,
            h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, yxText(job?.note ?? t('cockpit.yuanxi.access.trainingSwitchable'))),
            job?.error ? h('div', { style: { fontSize: 10, color: WARN, lineHeight: 1.5, wordBreak: 'break-word' } }, yxText(job.error)) : null
          )
        })
        const accessCurrentBlock = access ? h('div', { 'data-model-current': 'true', style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', padding: '8px 9px', borderRadius: 7, border: `1px solid ${LINE}`, background: 'rgba(48,164,108,0.04)' } },
          chip(t('cockpit.yuanxi.access.currentTitle'), BRAND, true),
          h('span', { style: { fontSize: 11, fontWeight: 650, color: INK, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } }, accessCurrent.version ? `${t('cockpit.yuanxi.access.currentActive')}：${yxText(accessCurrent.version)}` : t('cockpit.yuanxi.access.currentNone')),
          accessCurrent?.activeModel?.label ? h('span', { style: { fontSize: 10.5, color: MUTED } }, yxText(accessCurrent.activeModel.label)) : null,
          chip(`${t('cockpit.yuanxi.access.session')} ${accessSession.status === 'running' ? t('cockpit.yuanxi.access.sessionRunning') : t('cockpit.yuanxi.access.sessionStopped')}${accessSession.runId ? ` · ${String(accessSession.runId).slice(0, 8)}` : ''}`, accessSession.status === 'running' ? DOWN : MUTED, true),
          chip(`${t('cockpit.yuanxi.access.loop')} ${accessLoop.alive === true ? `${t('cockpit.yuanxi.access.loopAlive')}${accessLoop.pid ? ` · pid ${accessLoop.pid}` : ''}${accessLoop.kind ? ` · ${accessLoop.kind}` : ''}` : t('cockpit.yuanxi.access.loopDown')}`, accessLoop.alive === true ? DOWN : MUTED, true),
          chip(`${t('cockpit.yuanxi.access.trading')} ${accessTrading.mode === 'live' ? t('cockpit.yuanxi.access.tradingLive') : t('cockpit.yuanxi.access.tradingPaper')}${accessTrading.liveEnabled === true ? ' · liveEnabled' : ''}`, accessTrading.armed === true ? WARN : MUTED, true),
          chip(`${t('cockpit.yuanxi.access.controlMode')} ${yxText(accessCurrent.effectiveControlMode ?? accessCurrent.controlMode ?? 'model_primary')}`, BRAND, true),
          chip(`${t('cockpit.yuanxi.access.universe')} ${mInt(accessCurrent.universeCount ?? 0)}`, MUTED, true),
          (() => { const n = Number(accessCurrent?.positions?.count ?? 0); return chip(`${t('cockpit.yuanxi.access.confirm.positions')} ${Number.isFinite(n) ? n : 0}`, n > 0 ? WARN : MUTED, true) })(),
          accessPrevious ? actionBtn(t('cockpit.yuanxi.access.rollbackBtn'), modelOpenRollback, { disabled: Boolean(modelBusy), title: t('cockpit.yuanxi.access.rollbackHint'), attrs: { 'data-model-rollback': 'true' } }) : null,
          accessTrading.liveReady !== true ? h('div', { 'data-model-live-gate': 'true', style: { width: '100%', fontSize: 10, color: WARN, lineHeight: 1.55, wordBreak: 'break-word' } }, `${t('cockpit.yuanxi.access.liveGate')}${(Array.isArray(accessTrading.reasons) ? accessTrading.reasons : []).join('；') || '—'}`) : null
        ) : null
        const accessTrainingBlock = access ? h('div', { 'data-model-training': 'true', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } }, h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.access.trainingTitle')), h('span', { style: { fontSize: 10, color: MUTED } }, String(accessTraining.length))),
          accessTraining.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, accessTrainingRows) : h('div', { 'data-model-training-empty': 'true', style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.access.trainingEmpty')),
          h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.55 } }, t('cockpit.yuanxi.access.trainingSwitchable'))
        ) : null
        const loadFilterKeys = ['all', 'loaded', 'hidden', 'external']
        const modelLoadPanel = modelPanel.open ? h('div', { 'data-model-load-panel': 'true', style: { display: 'flex', flexDirection: 'column', gap: 7, padding: '9px 10px', borderRadius: 9, border: `1px solid ${BRAND}`, background: 'var(--dsw-alias-bg-layer-2, transparent)' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.access.loadPanelTitle')),
            h('span', { style: { fontSize: 9.5, color: MUTED } }, `${accessPanelRows.length} / ${accessAllModels.length}`),
            h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
              actionBtn(t('cockpit.yuanxi.access.loadPanelBtn'), loadModelPanel, { primary: false, disabled: modelPanel.loading, attrs: { 'data-model-load-reload': 'true' } }),
              actionBtn(t('cockpit.yuanxi.lifecycle.cancel'), closeModelPanel, { primary: false, attrs: { 'data-model-load-close': 'true' } }))),
          h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, t('cockpit.yuanxi.access.loadPanelHint')),
          h('input', { type: 'search', 'data-model-search': 'true', value: modelPanel.query ?? '', placeholder: t('cockpit.yuanxi.access.loadSearchPlaceholder'), onChange: (event) => setModelPanel((prev) => ({ ...prev, query: event?.target?.value ?? '' })), style: { fontSize: 10.5, padding: '5px 8px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-1)', color: INK, width: '100%', boxSizing: 'border-box' } }),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            loadFilterKeys.map((key) => h('button', { key, type: 'button', 'data-model-filter': key, 'data-model-filter-active': modelPanel.filter === key ? 'true' : undefined, onClick: () => setModelPanel((prev) => ({ ...prev, filter: key })), style: { appearance: 'none', cursor: 'pointer', fontSize: 10, fontWeight: 600, padding: '3px 9px', borderRadius: 999, border: `1px solid ${modelPanel.filter === key ? BRAND : LINE}`, background: modelPanel.filter === key ? 'rgba(59,130,246,0.10)' : 'transparent', color: modelPanel.filter === key ? BRAND : MUTED } }, t(`cockpit.yuanxi.access.loadFilter.${key}`))),
            h('span', { style: { marginLeft: 'auto', fontSize: 9.5, color: MUTED } }, modelPanel.data ? (() => { const c = modelPanel.data.counts ?? {}; return `${t('cockpit.yuanxi.access.loadFilter.loaded')} ${c.loaded ?? c.visible ?? '—'} · ${t('cockpit.yuanxi.access.loadFilter.hidden')} ${c.hidden ?? '—'} · ${t('cockpit.yuanxi.access.loadFilter.external')} ${c.external ?? '—'} / ${c.standalone ?? '—'}` })() : '')),
          modelPanel.error ? h('div', { 'data-model-panel-error': 'true', style: { fontSize: 10.5, color: WARN, lineHeight: 1.55, wordBreak: 'break-word' } }, modelPanel.error) : null,
          modelPanel.loading ? h('div', { style: { fontSize: 10.5, color: MUTED } }, t('cockpit.yuanxi.access.loadPanelLoading')) : null,
          accessPanelRows.length
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 280, overflowY: 'auto' } }, accessPanelRows.map((m, i) => {
              const v = yxText(m?.version ?? m?.id ?? `#${i}`)
              const hidden = accessIsHidden(m)
              const external = accessIsExternal(m)
              const canLoad = hidden || (external && m?.loaded !== true && m?.active !== true)
              const busy = String(modelPanel.busy ?? '') === v
              return h('div', { key: `panel-${v}-${i}`, 'data-model-panel-row': v, 'data-model-panel-state': hidden ? 'hidden' : external ? 'external' : 'loaded', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', padding: '6px 8px', borderRadius: 6, border: `1px solid ${hidden ? WARN : LINE}`, background: hidden ? 'rgba(217,166,54,0.05)' : 'transparent' } },
                h('span', { style: { fontSize: 10.5, fontWeight: 650, color: INK, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', wordBreak: 'break-all' } }, v),
                h('span', { style: { fontSize: 10, color: MUTED } }, yxText(m?.label ?? '')),
                chip(yxText(m?.familyLabel ?? m?.family ?? '—'), MUTED, true),
                hidden ? chip(t('cockpit.yuanxi.access.hiddenChip'), WARN, true) : null,
                external ? chip(t('cockpit.yuanxi.access.externalChip'), BRAND, true) : null,
                !hidden && !external ? chip(t('cockpit.yuanxi.access.loadedChip'), DOWN, true) : null,
                m?.active === true ? chip(t('cockpit.yuanxi.access.currentTitle'), DOWN, true) : null,
                m?.hiddenAt ? h('span', { style: { fontSize: 9, color: MUTED } }, `${yxText(String(m.hiddenAt))}`) : null,
                h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 5 } },
                  canLoad
                    ? actionBtn(busy ? t('cockpit.yuanxi.access.loadBusy') : t('cockpit.yuanxi.access.loadBtn'), () => modelLoadSubmit(m, false), { primary: true, disabled: Boolean(modelPanel.busy), attrs: { 'data-model-load': v } })
                    : null)
              )
            }))
            : (!modelPanel.loading && !modelPanel.error ? h('div', { 'data-model-panel-empty': 'true', style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.access.loadPanelEmpty')) : null),
          h('div', { style: { borderTop: `1px dashed ${LINE}`, paddingTop: 7, display: 'flex', flexDirection: 'column', gap: 5 } },
            h('span', { style: { fontSize: 10, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.access.externalChip')),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
              h('input', { type: 'text', 'data-model-external-path': 'true', value: modelPanel.externalPath ?? '', placeholder: t('cockpit.yuanxi.access.externalPathPlaceholder'), onChange: (event) => setModelPanel((prev) => ({ ...prev, externalPath: event?.target?.value ?? '' })), style: { flex: '1 1 220px', fontSize: 10.5, padding: '5px 8px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-1)', color: INK } }),
              h('input', { type: 'text', 'data-model-external-version': 'true', value: modelPanel.externalVersion ?? '', placeholder: t('cockpit.yuanxi.access.externalVersionPlaceholder'), onChange: (event) => setModelPanel((prev) => ({ ...prev, externalVersion: event?.target?.value ?? '' })), style: { flex: '0 1 170px', fontSize: 10.5, padding: '5px 8px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-1)', color: INK } }),
              actionBtn(modelPanel.busy && modelPanel.busy !== 'load' ? t('cockpit.yuanxi.access.loadBusy') : t('cockpit.yuanxi.access.loadExternalBtn'), () => modelLoadSubmit(null, true), { primary: false, disabled: Boolean(modelPanel.busy), attrs: { 'data-model-load-external': 'true' } }))
          )
        ) : null
        const accessListBlock = access ? h('div', { 'data-model-list': 'true', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.access.modelsTitle')), h('span', { style: { fontSize: 10, color: MUTED } }, String(accessModels.length)),
            h('div', { style: { marginLeft: 'auto' } }, actionBtn(modelPanel.open ? t('cockpit.yuanxi.access.loadPanelBtn') : t('cockpit.yuanxi.access.loadPanelBtn'), () => (modelPanel.open ? loadModelPanel() : openModelPanel()), { primary: false, attrs: { 'data-model-load-open': 'true' } }))),
          modelLoadPanel,
          accessModels.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } }, accessRows) : h('div', { 'data-model-list-empty': 'true', style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.access.modelsEmpty')),
          Array.isArray(access.limitations) && access.limitations.length ? h('div', { 'data-model-limitations': 'true', style: { fontSize: 10, color: MUTED, lineHeight: 1.55 } }, access.limitations.map((line, i) => h('div', { key: `access-limit-${i}` }, `· ${yxText(line)}`))) : null
        ) : null
        const modelAccessCard = h('div', { 'data-model-access': 'true', style: cardStyle },
          sectionTitle(t('cockpit.yuanxi.access.title'), h('span', { style: { fontSize: 10, color: MUTED } }, `${accessModels.filter((m) => m?.ready === true).length} / ${accessModels.length}`)),
          h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, t('cockpit.yuanxi.access.subtitle')),
          modelsError ? h('div', { 'data-model-load-error': 'true', style: { fontSize: 10.5, color: WARN, lineHeight: 1.5, wordBreak: 'break-word' } }, modelsError) : null,
          modelsNotice ? h('div', { 'data-model-notice': 'true', style: { fontSize: 10.5, color: DOWN, lineHeight: 1.5, wordBreak: 'break-word' } }, modelsNotice) : null,
          modelsActionError && !modelConfirm ? h('div', { 'data-model-error': 'true', style: { fontSize: 10.5, color: DOWN, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, modelsActionError) : null,
          modelHideConfirm ? h('div', { 'data-model-hide-confirm': String(modelHideConfirm.version ?? ''), style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '9px 10px', borderRadius: 8, border: `1px solid ${WARN}`, background: 'rgba(217,166,54,0.06)' } },
            h('div', { style: { fontSize: 11, fontWeight: 650, color: INK, wordBreak: 'break-word' } }, t('cockpit.yuanxi.access.hideConfirmTitle').replace('{version}', String(modelHideConfirm.version ?? ''))),
            h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, t('cockpit.yuanxi.access.hideConfirmBody')),
            h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' } },
              actionBtn(t('cockpit.yuanxi.lifecycle.cancel'), () => { if (!modelHideBusy) setModelHideConfirm(null) }, { primary: false, disabled: modelHideBusy, attrs: { 'data-model-hide-cancel': 'true' } }),
              actionBtn(modelHideBusy ? t('cockpit.yuanxi.access.hideBusy') : t('cockpit.yuanxi.access.hideConfirmBtn'), modelHideSubmit, { primary: true, disabled: modelHideBusy, attrs: { 'data-model-hide-confirm-submit': 'true' } }))) : null,
          !access ? h('div', { 'data-model-loading': 'true', style: { fontSize: 10.5, color: MUTED, padding: '4px 0' } }, modelsError ? t('cockpit.yuanxi.access.error.load') : '…') : accessCurrentBlock,
          accessTrainingBlock,
          accessListBlock
        )
        const accessConfirm = modelConfirm ? (() => {
          const c = modelConfirm
          const target = c.target === 'live' ? 'live' : 'paper'
          const targetText = t(target === 'live' ? 'cockpit.yuanxi.access.target.live' : 'cockpit.yuanxi.access.target.paper')
          const confirmBusy = modelBusy != null
          const flattenChecked = c.flattenRequired === true ? true : c.flatten === true
          const title = c.action === 'rollback'
            ? t('cockpit.yuanxi.access.confirm.titleRollback')
            : (target === 'live' ? t('cockpit.yuanxi.access.confirm.titleLive') : t('cockpit.yuanxi.access.confirm.titlePaper'))
          const stepBits = [
            t('cockpit.yuanxi.access.confirm.stepStop'),
            flattenChecked && c.positionCount > 0 ? t('cockpit.yuanxi.access.confirm.stepFlatten') : (c.positionCount > 0 ? t('cockpit.yuanxi.access.confirm.stepKeep') : t('cockpit.yuanxi.access.confirm.flattenNone')),
            t('cockpit.yuanxi.access.confirm.stepDeploy'),
            t('cockpit.yuanxi.access.confirm.stepConfig').replace('{mode}', String(c.controlMode)).replace('{symbols}', c.symbolsCount != null ? String(c.symbolsCount) : '—').replace('{target}', targetText).replace('{live}', target === 'live' ? 'true' : 'false'),
            t('cockpit.yuanxi.access.confirm.stepLoop'),
            t('cockpit.yuanxi.access.confirm.stepSession'),
            t('cockpit.yuanxi.access.confirm.stepRollback'),
          ]
          return h('div', { 'data-model-confirm': c.action, 'data-model-confirm-target': target, style: { position: 'fixed', inset: 0, zIndex: 10001, background: 'rgba(12,14,18,.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }, onClick: modelCloseConfirm },
            h('div', { onClick: (event) => event.stopPropagation(), style: { width: 'min(700px,94vw)', maxHeight: '88vh', overflowY: 'auto', background: 'var(--dsw-alias-bg-layer-1, #fff)', color: INK, borderRadius: 14, border: `1px solid ${LINE}`, boxShadow: '0 24px 80px rgba(0,0,0,.35)', padding: 16, display: 'flex', flexDirection: 'column', gap: 10 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                h('span', { style: { fontSize: 14, fontWeight: 700 } }, title),
                h('div', { style: { marginLeft: 'auto' } }, h('button', { type: 'button', 'data-model-confirm-close': 'true', onClick: modelCloseConfirm, disabled: confirmBusy, style: { border: 'none', background: 'transparent', color: MUTED, fontSize: 18, cursor: confirmBusy ? 'default' : 'pointer' } }, '×'))),
              h('div', { style: { fontSize: 11.5, color: INK, fontWeight: 600, wordBreak: 'break-word' } }, t('cockpit.yuanxi.access.confirm.targetLine').replace('{version}', String(c.version)).replace('{target}', targetText)),
              h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, `${c.label}${c.family ? ` · ${c.family}` : ''}`),
              target === 'live' ? h('div', { 'data-model-risk': 'true', style: { fontSize: 10.5, color: WARN, lineHeight: 1.6, border: `1px solid ${WARN}`, borderRadius: 7, padding: '8px 9px', background: 'rgba(217,166,54,0.08)', wordBreak: 'break-word' } }, t('cockpit.yuanxi.access.confirm.liveRisk')) : h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.access.confirm.paperNote')),
              c.action === 'rollback' ? h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.access.confirm.rollbackNote')) : null,
              h('div', { 'data-model-confirm-positions': 'true', style: { fontSize: 10.5, color: INK, lineHeight: 1.6, wordBreak: 'break-word' } },
                c.positionCount > 0
                  ? `${t('cockpit.yuanxi.access.confirm.positions')}：${c.positionCount}（${(c.positions ?? []).slice(0, 8).join(', ')}${c.positionCount > 8 ? '…' : ''}）· ${c.flattenRequired === true ? t('cockpit.yuanxi.access.confirm.flattenRequired') : t('cockpit.yuanxi.access.confirm.flattenOptional')}`
                  : t('cockpit.yuanxi.access.confirm.noPositions')),
              c.positionCount > 0 ? h('label', { 'data-model-flatten-label': 'true', style: { display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, color: c.flattenRequired === true ? WARN : INK, fontWeight: c.flattenRequired === true ? 650 : 500 } },
                h('input', { type: 'checkbox', checked: flattenChecked, disabled: c.flattenRequired === true || confirmBusy, 'data-model-confirm-flatten': 'true', onChange: (event) => { const checked = event?.target?.checked === true; setModelConfirm((prev) => (prev ? { ...prev, flatten: checked } : prev)) } }),
                t('cockpit.yuanxi.access.confirm.flattenLabel').replace('{count}', String(c.positionCount))) : null,
              c.positionCount > 0 ? h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.55 } }, t('cockpit.yuanxi.access.confirm.flattenFallback')) : null,
              h('label', { style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 11, color: INK, flexWrap: 'wrap' } },
                t('cockpit.yuanxi.access.confirm.modeLabel'),
                h('select', { 'data-model-confirm-mode': 'true', value: c.controlMode, disabled: confirmBusy, onChange: (event) => { const value = event?.target?.value; if (YX_ACCESS_MODES.includes(value)) setModelConfirm((prev) => (prev ? { ...prev, controlMode: value, controlModeTouched: true } : prev)) }, style: { fontSize: 11, padding: '4px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-2)', color: INK } },
                  YX_ACCESS_MODES.map((mode) => h('option', { key: mode, value: mode }, t(`cockpit.yuanxi.access.mode.${mode}`))))),
              h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.access.confirm.steps')),
              h('div', { 'data-model-confirm-steps': 'true', style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 9px', borderRadius: 7, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-2)' } },
                stepBits.map((line, i) => h('div', { key: `access-step-${i}`, style: { fontSize: 10.5, color: INK, lineHeight: 1.55, wordBreak: 'break-word' } }, line))),
              confirmBusy ? h('div', { 'data-model-confirm-busy': 'true', style: { fontSize: 10.5, color: BRAND, lineHeight: 1.55 } }, t('cockpit.yuanxi.access.confirm.working')) : null,
              modelsActionError ? h('div', { 'data-model-error': 'true', style: { fontSize: 10.5, color: DOWN, lineHeight: 1.55, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, modelsActionError) : null,
              h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 2 } },
                h('button', { type: 'button', 'data-model-confirm-cancel': 'true', onClick: modelCloseConfirm, disabled: confirmBusy, style: { cursor: confirmBusy ? 'not-allowed' : 'pointer', border: `1px solid ${LINE}`, background: 'transparent', color: INK, borderRadius: 6, padding: '6px 12px', fontSize: 11, opacity: confirmBusy ? 0.5 : 1 } }, t('cockpit.yuanxi.access.confirm.cancel')),
                h('button', { type: 'button', 'data-model-confirm-submit': 'true', onClick: modelSubmitConfirm, disabled: confirmBusy || (c.flattenRequired === true && flattenChecked !== true), style: { cursor: confirmBusy ? 'not-allowed' : 'pointer', border: `1px solid ${BRAND}`, background: BRAND, color: '#fff', borderRadius: 6, padding: '6px 14px', fontSize: 11, fontWeight: 650, opacity: confirmBusy ? 0.6 : 1 } }, confirmBusy ? t('cockpit.yuanxi.access.confirm.working') : t('cockpit.yuanxi.access.confirm.submit')))
            )
          )
        })() : null

        // ── task-58 A：模型再训练（选已加载基座继续训练） + 自动再训练/门控升级（paper 门控；live 永不自动）──
        const lifecycleBaseModels = accessAllModels.filter((m) => !accessIsHidden(m) && m?.ready !== false && m?.state !== 'failed' && ['macro', 'fullmarket', 'fullmarket_v2', 'fullmarket_v3', 'external', 'standalone', ''].includes(String(m?.family ?? m?.modelKind ?? '').toLowerCase()) || m?.active === true)
        lifecycleBaseModels.sort((a, b) => Number(b?.active === true) - Number(a?.active === true) || String(a?.version ?? '').localeCompare(String(b?.version ?? '')))
        const lifecycleBase = lifecycle.base || accessCurrent.version || lifecycleBaseModels[0]?.version || ''
        const lifecycleBaseEntry = lifecycleBaseModels.find((m) => String(m.version) === String(lifecycleBase)) ?? accessModels.find((m) => String(m.version) === String(lifecycleBase)) ?? null
        const retrainJobMap = new Map()
        for (const list of [autoState.retrain?.jobs, autoState.retrain?.active ? [autoState.retrain.active] : null, autoState.retrain?.last ? [autoState.retrain.last] : null, accessTraining, lifecycle.result ? [lifecycle.result] : null]) {
          if (!Array.isArray(list)) continue
          for (const job of list) {
            if (!job || typeof job !== 'object') continue
            const isRetrain = job.kind === 'retrain' || job.jobKind === 'retrain' || job.baseVersion != null || job.childVersion != null || job.baseVersion === String(job.baseVersion)
            if (!isRetrain) continue
            const id = String(job.id ?? job.jobId ?? `${job.childVersion ?? ''}-${job.startedAt ?? ''}`)
            retrainJobMap.set(id, { ...(retrainJobMap.get(id) ?? {}), ...job })
          }
        }
        const retrainJobs = [...retrainJobMap.values()].sort((a, b) => (Number(b?.updatedAt ?? b?.startedAt ?? 0) || 0) - (Number(a?.updatedAt ?? a?.startedAt ?? 0) || 0)).slice(0, 5)
        const autoDraft = autoState.draft ?? normalizeAutoSettings(autoState.settings ?? DEFAULT_AUTO_SETTINGS)
        const autoDirty = autoState.draft != null
        const autoInfo = autoState.state && typeof autoState.state === 'object' ? autoState.state : {}
        const autoSaved = Boolean(autoState.settings) && !autoDirty
        const autoNumber = (value, setter, attrs, width = 64) => h('input', { type: 'number', min: 0, step: 1, value: value ?? 0, ...attrs, onChange: (event) => setter(Math.max(0, Number(event?.target?.value ?? 0) || 0)), style: { width, fontSize: 10.5, padding: '3px 6px', borderRadius: 5, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-1)', color: INK, fontVariantNumeric: 'tabular-nums' } })
        const autoTriggerFields = [
          ['intervalMin', 'trig.interval', 60], ['newDataBoundaries', 'trig.newData', 48], ['newTrades', 'trig.newTrades', 64],
          ['newNotes', 'trig.newNotes', 64], ['newExperience', 'trig.newExperience', 64],
        ]
        const retrainStateLabel = (state) => {
          const map = { training: t('cockpit.yuanxi.training'), completed: 'completed', failed: t('cockpit.yuanxi.access.trainingFailed'), cancelled: 'cancelled', gate_passed: 'gate passed', gate_failed: 'gate failed', promoted: 'promoted', gate_passed_manual: 'gate passed · manual' }
          return map[String(state ?? '')] ?? yxText(state ?? '—')
        }
        const modelLifecycleCard = h('div', { 'data-model-lifecycle': 'true', style: cardStyle },
          sectionTitle(t('cockpit.yuanxi.lifecycle.title'), h('span', { style: { fontSize: 10, color: MUTED } }, yxText(accessCurrent.version ?? '—'))),
          h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, t('cockpit.yuanxi.lifecycle.hint')),
          h('div', { 'data-jobs-removed-note': 'true', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6, padding: '6px 8px', borderRadius: 7, border: `1px dashed ${LINE}` } },
            '说明：旧版「训练作业」卡片已移除。它原本只是旧 yuanxi_service 的训练队列 + 一个旧“启动训练”按钮，和本页「元始训练室」（宏观训练/部署）以及这里的「模型再训练 · 自动门控」（选基座继续训练、retrain 历史、gate/自动晋升）重复，且旧 generic 训练已不是主路径。旧 job 记录仍保留在 state / 日志中可审计，不再在页面重复展示；训练入口统一为上方元始训练室（宏观模型）与这里（基座续训 / 自动门控）。'),
          // 基座选择 + 继续训练
          h('div', { 'data-retrain-base-block': 'true', style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '9px 10px', borderRadius: 8, border: `1px solid ${LINE}` } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.lifecycle.base')),
              h('select', { 'data-retrain-base': 'true', 'aria-label': t('cockpit.yuanxi.lifecycle.base'), value: lifecycleBase, onChange: (event) => setLifecycle((prev) => ({ ...prev, base: event?.target?.value ?? '', confirm: false, error: null })), style: { fontSize: 10.5, padding: '4px 7px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-2)', color: INK, maxWidth: '100%', minWidth: 240 } },
                lifecycleBaseModels.length ? lifecycleBaseModels.map((m) => h('option', { key: m.version, value: m.version }, `${m.version} · ${m.familyLabel ?? m.family ?? 'model'}${m.active === true ? ' · active' : ''}${m.parentVersion || m.parent ? ` · base ${m.parentVersion ?? m.parent}` : ''}`)) : h('option', { value: '' }, t('cockpit.yuanxi.lifecycle.baseEmpty'))),
              lifecycleBaseEntry?.active === true ? chip(t('cockpit.yuanxi.access.currentTitle'), DOWN, true) : null,
              lifecycleBaseEntry?.parentVersion || lifecycleBaseEntry?.parent ? chip(`${t('cockpit.yuanxi.lifecycle.base')} ${yxText(lifecycleBaseEntry.parentVersion ?? lifecycleBaseEntry.parent)}`, MUTED, true) : null),
            h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55 } }, t('cockpit.yuanxi.lifecycle.baseHint')),
            lifecycleBaseModels.length ? null : h('div', { 'data-retrain-base-empty': 'true', style: { fontSize: 10, color: WARN, lineHeight: 1.55 } }, t('cockpit.yuanxi.lifecycle.baseEmpty')),
            lifecycleBaseEntry ? h('div', { 'data-retrain-base-meta': 'true', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word', fontVariantNumeric: 'tabular-nums' } }, [
              `family ${yxText(lifecycleBaseEntry.family ?? '—')}`,
              lifecycleBaseEntry.featureSet ? `featureSet ${yxText(lifecycleBaseEntry.featureSet)}` : null,
              lifecycleBaseEntry.featureContract?.name ? `contract ${yxText(lifecycleBaseEntry.featureContract.name)}${lifecycleBaseEntry.featureContract.evidenceDim != null ? ` · ev ${mInt(lifecycleBaseEntry.featureContract.evidenceDim)}` : ''}` : null,
              lifecycleBaseEntry.threshold != null ? `threshold ${Number(lifecycleBaseEntry.threshold).toFixed(4)}` : null,
              lifecycleBaseEntry.metrics?.test?.accuracy != null ? `acc ${mAcc(lifecycleBaseEntry.metrics.test.accuracy)}` : null,
              lifecycleBaseEntry.symbolsCount != null ? `${mInt(lifecycleBaseEntry.symbolsCount)} symbols` : null,
              lifecycleBaseEntry.description?.recommendedForLabel ? t('cockpit.yuanxi.lifecycle.gateResult') + ' ' + yxText(lifecycleBaseEntry.description.recommendedForLabel) : null,
            ].filter(Boolean).join(' · ')) : null,
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 10, color: MUTED } },
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, t('cockpit.yuanxi.lifecycle.epochs'), h('input', { type: 'number', min: 1, 'data-retrain-epochs': 'true', value: lifecycle.epochs, onChange: (event) => setLifecycle((prev) => ({ ...prev, epochs: Math.max(1, Number(event?.target?.value ?? 1) || 1), confirm: false })), style: { width: 56, fontSize: 10.5, padding: '3px 6px', borderRadius: 5, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-1)', color: INK } })),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, t('cockpit.yuanxi.lifecycle.seeds'), h('input', { type: 'number', min: 1, 'data-retrain-seeds': 'true', value: lifecycle.seeds, onChange: (event) => setLifecycle((prev) => ({ ...prev, seeds: Math.max(1, Number(event?.target?.value ?? 1) || 1), confirm: false })), style: { width: 56, fontSize: 10.5, padding: '3px 6px', borderRadius: 5, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-1)', color: INK } })),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, t('cockpit.yuanxi.lifecycle.dataDays'), h('input', { type: 'number', min: 1, 'data-retrain-datadays': 'true', value: lifecycle.dataDays, onChange: (event) => setLifecycle((prev) => ({ ...prev, dataDays: Math.max(1, Number(event?.target?.value ?? 30) || 30), confirm: false })), style: { width: 64, fontSize: 10.5, padding: '3px 6px', borderRadius: 5, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-1)', color: INK } }))),
            h('input', { type: 'text', 'data-retrain-notes': 'true', value: lifecycle.notes ?? '', placeholder: t('cockpit.yuanxi.lifecycle.notesPlaceholder'), onChange: (event) => setLifecycle((prev) => ({ ...prev, notes: event?.target?.value ?? '', confirm: false })), style: { width: '100%', boxSizing: 'border-box', fontSize: 10.5, padding: '5px 8px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-1)', color: INK } }),
            h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, t('cockpit.yuanxi.lifecycle.baseTip')),
            lifecycle.confirm ? h('div', { 'data-retrain-confirm-panel': 'true', style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '8px 9px', borderRadius: 7, border: `1px solid ${WARN}`, background: 'rgba(217,166,54,0.06)' } },
              h('div', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.lifecycle.retrainConfirmTitle')),
              h('div', { style: { fontSize: 10.5, color: INK, lineHeight: 1.6, wordBreak: 'break-word' } }, t('cockpit.yuanxi.lifecycle.retrainConfirmBody').replace('{version}', String(lifecycleBase))),
              h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55 } }, t('cockpit.yuanxi.lifecycle.autoSafety')),
              h('div', { style: { display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' } },
                actionBtn(t('cockpit.yuanxi.lifecycle.cancel'), () => setLifecycle((prev) => ({ ...prev, confirm: false })), { primary: false, disabled: lifecycle.busy, attrs: { 'data-retrain-cancel': 'true' } }),
                actionBtn(lifecycle.busy ? t('cockpit.yuanxi.lifecycle.retrainBusy') : t('cockpit.yuanxi.lifecycle.retrainConfirmBtn'), retrainSubmit, { primary: true, disabled: lifecycle.busy, attrs: { 'data-retrain-confirm-submit': 'true' } }))) : null,
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
              actionBtn(lifecycle.busy ? t('cockpit.yuanxi.lifecycle.retrainBusy') : t('cockpit.yuanxi.lifecycle.retrainBtn'), retrainSubmit, { primary: true, disabled: lifecycle.busy || !lifecycleBase, attrs: { 'data-retrain-submit': 'true' } }),
              lifecycle.base ? chip(`${t('cockpit.yuanxi.lifecycle.base')} ${lifecycleBase}`, MUTED, true) : null),
            lifecycle.error ? h('div', { 'data-retrain-error': 'true', style: { fontSize: 10.5, color: WARN, lineHeight: 1.55, wordBreak: 'break-word' } }, lifecycle.error) : null
          ),
          // 最近再训练 / 门控结果
          h('div', { 'data-retrain-jobs': 'true', style: { display: 'flex', flexDirection: 'column', gap: 5, borderTop: `1px dashed ${LINE}`, paddingTop: 7 } },
            h('span', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.lifecycle.retrainResultTitle')),
            retrainJobs.length ? retrainJobs.map((job, i) => {
              const jobId = String(job.id ?? job.jobId ?? `job-${i}`)
              const gate = job.gate && typeof job.gate === 'object' ? job.gate : null
              const promo = job.promotion && typeof job.promotion === 'object' ? job.promotion : null
              const gatePassed = gate ? (gate.passed === true || gate.status === 'passed') : (['gate_passed', 'promoted', 'gate_passed_manual'].includes(String(job.state ?? job.status ?? '')))
              const gateFailed = gate ? (gate.passed === false || gate.status === 'failed') : (['gate_failed'].includes(String(job.state ?? job.status ?? '')))
              return h('div', { key: `retrain-job-${jobId}-${i}`, 'data-retrain-job': jobId, 'data-retrain-job-state': String(job.state ?? job.status ?? ''), style: { display: 'flex', flexDirection: 'column', gap: 3, padding: '6px 8px', borderRadius: 6, border: `1px solid ${LINE}` } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 10.5, color: INK } },
                  h('span', { style: { fontWeight: 650, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } }, jobId),
                  chip(retrainStateLabel(job.state ?? job.status), gateFailed || job.state === 'failed' ? WARN : (gatePassed || job.state === 'promoted' || job.state === 'training' ? DOWN : MUTED), true),
                  job.trigger ? chip(String(job.trigger), MUTED, true) : null,
                  job.baseVersion ? h('span', { style: { color: MUTED } }, `${t('cockpit.yuanxi.lifecycle.base')} ${yxText(job.baseVersion)}`) : null,
                  job.childVersion ? h('span', { style: { color: MUTED } }, `→ ${yxText(job.childVersion)}`) : null),
                gate ? h('div', { style: { fontSize: 9.5, color: gateFailed ? WARN : (gatePassed ? DOWN : MUTED), lineHeight: 1.5 } }, `${t('cockpit.yuanxi.lifecycle.gateResult')}: ${gateFailed ? t('cockpit.yuanxi.lifecycle.gateFailed') : (gatePassed ? t('cockpit.yuanxi.lifecycle.gatePassed') : t('cockpit.yuanxi.lifecycle.gatePending'))}${Array.isArray(gate.checks) ? ` · ${gate.checks.filter((c) => c?.ok === true).length}/${gate.checks.length}` : ''}${Array.isArray(gate.improvedMetrics) && gate.improvedMetrics.length ? ` · improved ${gate.improvedMetrics.join(', ')}` : ''}${gate.reason ? ` · ${yxText(gate.reason)}` : ''}`) : null,
                promo ? h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.5 } }, `${t('cockpit.yuanxi.lifecycle.promotion')}: ${yxText(promo.status ?? '—')}${promo.target ? ` → ${yxText(promo.target)}` : ''}${promo.previousVersion ? ` · previous ${yxText(promo.previousVersion)}` : ''}${promo.reason ? ` · ${yxText(promo.reason)}` : ''}`) : null,
                job.error ? h('div', { style: { fontSize: 9.5, color: WARN, lineHeight: 1.5, wordBreak: 'break-word' } }, yxText(job.error)) : null)
            }) : h('div', { 'data-retrain-jobs-empty': 'true', style: { fontSize: 10, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.lifecycle.retrainEmpty')),
            h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55 } }, t('cockpit.yuanxi.lifecycle.autoGateNote'))),
          // 自动再训练/门控升级设置（默认关；live 永不自动）
          h('div', { 'data-auto-train': 'true', style: { display: 'flex', flexDirection: 'column', gap: 6, borderTop: `1px dashed ${LINE}`, paddingTop: 8 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.lifecycle.autoTitle')),
              chip(autoSaved ? t('cockpit.yuanxi.lifecycle.autoBackend') : t('cockpit.yuanxi.lifecycle.autoDraftOnly'), autoSaved ? DOWN : WARN, true),
              autoDirty ? chip(t('cockpit.yuanxi.lifecycle.autoDraftOnly'), WARN, true) : null,
              autoInfo.runsToday != null ? h('span', { style: { fontSize: 9.5, color: MUTED } }, `today ${autoInfo.runsToday} · lastCheck ${autoInfo.lastCheckAt ? yxTime(Number(autoInfo.lastCheckAt)) : '—'}`) : null),
            h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, `${t('cockpit.yuanxi.lifecycle.autoHint')} ${t('cockpit.yuanxi.lifecycle.autoBase')}`),
            h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 10.5, color: INK, fontWeight: 600 } },
              h('input', { type: 'checkbox', 'data-auto-enabled': 'true', checked: autoDraft.enabled === true, onChange: (event) => patchAutoDraft({ enabled: event?.target?.checked === true }) }),
              t('cockpit.yuanxi.lifecycle.autoEnabled')),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 10, color: MUTED } },
              h('span', null, t('cockpit.yuanxi.lifecycle.autoPromote')),
              h('select', { 'data-auto-promote': 'true', value: autoDraft.autoPromote, onChange: (event) => patchAutoDraft({ autoPromote: event?.target?.value === 'paper' ? 'paper' : 'off' }), style: { fontSize: 10.5, padding: '3px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-1)', color: INK } },
                h('option', { value: 'off' }, t('cockpit.yuanxi.lifecycle.promote.off')),
                h('option', { value: 'paper' }, t('cockpit.yuanxi.lifecycle.promote.paper')),
                h('option', { value: 'prompt', disabled: true }, t('cockpit.yuanxi.lifecycle.promote.prompt'))),
              h('span', { style: { fontSize: 9.5, color: WARN } }, 'live 不自动')),
            h('div', { 'data-auto-triggers': 'true', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 10, color: MUTED } },
              h('span', { style: { fontWeight: 600, color: INK } }, t('cockpit.yuanxi.lifecycle.autoTriggers')),
              autoTriggerFields.map(([key, labelKey, width]) => h('label', { key, style: { display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' } }, t(`cockpit.yuanxi.lifecycle.${labelKey}`), autoNumber(autoDraft.triggers?.[key] ?? 0, (value) => patchAutoDraft({ triggers: { ...(autoDraft.triggers ?? {}), [key]: value } }), { 'data-auto-trigger': key }, width))),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' } }, h('input', { type: 'checkbox', 'data-auto-trigger': 'manualWeightChange', checked: autoDraft.triggers?.manualWeightChange === true, onChange: (event) => patchAutoDraft({ triggers: { ...(autoDraft.triggers ?? {}), manualWeightChange: event?.target?.checked === true } }) }), t('cockpit.yuanxi.lifecycle.trig.manualWeights'))),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 10, color: MUTED } },
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, t('cockpit.yuanxi.lifecycle.autoInterval'), autoNumber(autoDraft.triggers?.intervalMin ?? 0, (value) => patchAutoDraft({ triggers: { ...(autoDraft.triggers ?? {}), intervalMin: value } }), { 'data-auto-interval': 'true' }, 64)),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, 'epochs', autoNumber(autoDraft.epochs, (value) => patchAutoDraft({ epochs: Math.max(1, value || 1) }), { 'data-auto-epochs': 'true' }, 52)),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, 'seeds', autoNumber(autoDraft.seeds, (value) => patchAutoDraft({ seeds: Math.max(1, value || 1) }), { 'data-auto-seeds': 'true' }, 52)),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } }, 'maxHours', autoNumber(autoDraft.maxHours, (value) => patchAutoDraft({ maxHours: value || 0.1 }), { 'data-auto-maxhours': 'true' }, 52))),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
              actionBtn(autoState.busy === 'save' ? t('cockpit.yuanxi.lifecycle.autoSaving') : t('cockpit.yuanxi.lifecycle.autoSave'), saveAutoSettings, { primary: true, disabled: Boolean(autoState.busy), attrs: { 'data-auto-save': 'true' } }),
              actionBtn(autoState.busy === 'tick' ? t('cockpit.yuanxi.lifecycle.autoSaving') : t('cockpit.yuanxi.lifecycle.autoTickBtn'), runAutoTick, { primary: false, disabled: Boolean(autoState.busy), attrs: { 'data-auto-tick': 'true' } })),
            autoState.notice ? h('div', { 'data-auto-notice': 'true', style: { fontSize: 10.5, color: DOWN, lineHeight: 1.55, wordBreak: 'break-word' } }, yxText(autoState.notice)) : null,
            autoState.error ? h('div', { 'data-auto-error': 'true', style: { fontSize: 10.5, color: WARN, lineHeight: 1.55, wordBreak: 'break-word' } }, yxText(autoState.error)) : null,
            h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, t('cockpit.yuanxi.lifecycle.autoLiveNote')),
            h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, t('cockpit.yuanxi.lifecycle.autoSafety')),
            h('div', { 'data-auto-recent': 'true', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } },
              h('span', { style: { fontWeight: 600, color: INK } }, `${t('cockpit.yuanxi.lifecycle.autoRecent')}：`),
              autoInfo.lastGate ? h('div', { 'data-auto-last-gate': 'true' }, `gate ${autoInfo.lastGate.childVersion ?? autoInfo.lastGate.jobId ?? '—'} ${autoInfo.lastGate.passed === true ? t('cockpit.yuanxi.lifecycle.autoAccepted') : t('cockpit.yuanxi.lifecycle.autoRejected')}${autoInfo.lastGate.evaluatedAt ? ` · ${yxTime(Number(autoInfo.lastGate.evaluatedAt))}` : ''}`) : null,
              autoInfo.lastPromotion ? h('span', { 'data-auto-last-promotion': 'true' }, ` · promotion ${yxText(autoInfo.lastPromotion.status ?? '—')}${autoInfo.lastPromotion.target ? ` → ${yxText(autoInfo.lastPromotion.target)}` : ''}${autoInfo.lastPromotion.reason ? ` · ${yxText(autoInfo.lastPromotion.reason)}` : ''}`) : null,
              !autoInfo.lastGate && !autoInfo.lastPromotion ? h('span', { 'data-auto-recent-empty': 'true' }, t('cockpit.yuanxi.lifecycle.autoRecentEmpty')) : null)
          )
        )

        const jobsCard = h('div', { style: cardStyle },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11.5, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.jobs')),
            h('span', { style: { fontSize: 10, color: MUTED } }, t('cockpit.yuanxi.jobs.recent')),
            h('div', { style: { marginLeft: 'auto' } },
              actionBtn(yxBusy === 'train' ? t('cockpit.yuanxi.training') : t('cockpit.yuanxi.train'),
                () => yxAct('train', 'train', {}, 'cockpit.yuanxi.trained'), { primary: true }))),
          recentJobs.length
            ? h('div', { style: { overflowX: 'auto' } },
              h('table', { style: { width: '100%', minWidth: 560, borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums' } },
                h('thead', null, h('tr', null, th('id'), th(t('cockpit.yuanxi.job.status')), th(t('cockpit.yuanxi.job.time')), th(t('cockpit.yuanxi.job.result')))),
                h('tbody', null, recentJobs.map((job, index) => {
                  const jobIdText = yxText(job?.id ?? job?.jobId ?? job?.job_id)
                  const jobStatusText = yxText(job?.status)
                  const outcome = jobOutcome(job)
                  return h('tr', { key: `${jobIdText}-${index}` },
                    td(jobIdText),
                    td(chip(jobStatusText, jobColor(jobStatusText), true)),
                    td(yxTime(job?.created_at ?? job?.createdAt ?? job?.created ?? job?.at)),
                    td(h('span', { title: outcome, style: { display: 'inline-block', maxWidth: 380, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' } }, outcome)))
                })))
            )
            : h('div', { style: { fontSize: 11, color: MUTED, padding: '4px 0' } }, t('cockpit.yuanxi.jobs.empty')))

        // ── 模型决策链 · 实时思维链（task-50 decision-trace；只读、可核查的输入/输出/归因链）──────────
        // 副标题与提示：无 attention 权重；只展示关键入/出与最近 ring，不铺全量向量/密钥。
        const trEn = String(locale ?? '').toLowerCase().startsWith('en')
        const trRaw = traceData && typeof traceData === 'object' ? traceData : null
        const trOk = Boolean(trRaw && trRaw.ok !== false)
        const trPayloadError = trRaw && trRaw.ok === false ? yxErrorText({ payload: trRaw }, t('cockpit.yuanxi.trace.unavailable')) : ''
        const trErrorText = traceError || trPayloadError || ''
        const trTpl = (template, vars) => String(template ?? '').replace(/\{(\w+)\}/g, (all, name) => (vars && vars[name] != null ? String(vars[name]) : all))
        const trClock = (value) => {
          const n = yxEpoch(value)
          if (!Number.isFinite(n) || n <= 0) return '—'
          const d = new Date(n)
          return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
        }
        const trClip = (value, max = 110) => {
          const s = value == null ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value)
          return s.length > max ? `${s.slice(0, max)}…` : s
        }
        const trSecretRe = /(api[-_]?key|secret|token|password|passwd|private[-_]?key|authorization|cookie)/i
        const trVal = (value) => {
          if (value == null) return '—'
          if (typeof value === 'boolean') return value ? (trEn ? 'yes' : '是') : (trEn ? 'no' : '否')
          if (typeof value === 'number') return Number.isFinite(value) ? String(Number.isInteger(value) ? value : Number(value.toFixed(6))) : '—'
          if (typeof value === 'string') return trClip(value, 130)
          if (Array.isArray(value)) return value.length ? trClip(value.map((x) => (x && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' · '), 150) : '—'
          return trClip(JSON.stringify(value), 140)
        }
        // 可展开只读 JSON：深层截断（字符串 ≤220 / 数组 ≤12 项）、密钥字段脱敏、循环保护。
        const trSafeJson = (value) => {
          const seen = new WeakSet()
          const walk = (v, depth = 0) => {
            if (v == null) return v
            if (typeof v === 'string') return v.length > 220 ? `${v.slice(0, 220)}…` : v
            if (typeof v !== 'object') return v
            if (depth > 7) return '…'
            if (seen.has(v)) return '[circular]'
            seen.add(v)
            if (Array.isArray(v)) {
              const lim = 12
              const out = v.slice(0, lim).map((x) => walk(x, depth + 1))
              if (v.length > lim) out.push(`… +${v.length - lim}`)
              return out
            }
            const out = {}
            for (const [k, val] of Object.entries(v)) out[k] = trSecretRe.test(k) ? '[redacted]' : walk(val, depth + 1)
            return out
          }
          try { return JSON.stringify(walk(value), null, 2) } catch { return String(value) }
        }
        const TR_FIELD_LABELS = trEn
          ? {
              price: 'price', lastBar: 'last bar', barsQuality: 'bar quality', regime: 'regime', regimeLabel: 'regime', worldScore: 'world score', worldScale: 'world scale', worldBlock: 'world block', session: 'session', flow: 'flow', breadth: 'breadth', score: 'score', count: 'count', confirmed: 'confirmed', memory: 'memory', samples: 'samples', winRate: 'win rate', expectancy: 'expectancy', quality: 'quality', available: 'available', evidence: 'evidence', featureGroups: 'feature groups', evidenceDim: 'evidence dim', featureContract: 'feature contract', name: 'name', featureSet: 'feature set', hash: 'hash', inputDim: 'input dim', classic: 'classic', direction: 'direction', conviction: 'conviction', net: 'net', threshold: 'threshold', topContributions: 'top contributions', probUp: 'probUp', probDown: 'probDown', probFlat: 'probFlat', probSource: 'prob source', confidence: 'confidence', highConf: 'high confidence', modelNet: 'model net', size: 'size', version: 'version', family: 'family', staleReason: 'stale reason', driver: 'driver', mode: 'control mode', legacy: 'legacy', agree: 'agreement', conflict: 'conflict', conflictAction: 'conflict action', agreeBoost: 'agree boost', conflictSize: 'conflict size', riskMultiplier: 'risk multiplier', effectiveSize: 'effective size', vetoed: 'vetoed', fallback: 'fallback', riskBudget: 'risk budget', riskBudgetEstimate: 'risk budget estimate', cappedBy: 'capped by', riskPerTradePct: 'risk per trade %', bias: 'bias', effectiveBias: 'effective bias', atr: 'ATR', leverage: 'leverage', entry: 'entry', stop: 'stop', target1: 'target 1', target2: 'target 2', stopDistance: 'stop distance', planExplain: 'plan explain', explain: 'explain', blockReasons: 'block reasons', orderStatus: 'order status', order: 'order', qty: 'qty', filledQty: 'filled qty', avgPrice: 'avg price', fee: 'fee', fees: 'fees', slippageBps: 'slippage bps', error: 'error', reason: 'reason', reasonCode: 'reason code', cooldown: 'cooldown', position: 'position', lastTrade: 'last trade', events: 'events', opens: 'opens', trades: 'closed trades', positionsCount: 'positions', maxTrades: 'max trades', action: 'action', open: 'open', runId: 'run', status: 'status', slotMs: 'slot', profile: 'profile', live: 'live', fastPath: 'fast path', planSource: 'plan source', planId: 'plan id', present: 'present', stale: 'stale',
            }
          : {
              price: '现价', lastBar: '最新 K 线', barsQuality: 'K 线质量', regime: '市场阶段', regimeLabel: '阶段', worldScore: 'World 分数', worldScale: 'World 缩放', worldBlock: 'World 阻断', session: '交易时段', flow: '资金流', breadth: '广度', score: '分数', count: '数量', confirmed: '已确认', memory: '记忆', samples: '样本', winRate: '胜率', expectancy: '期望', quality: '质量', available: '可用', evidence: '证据', featureGroups: '特征组', evidenceDim: '证据维度', featureContract: '特征契约', name: '名称', featureSet: '特征集', hash: '哈希', inputDim: '输入维度', classic: '经典信号', direction: '方向', conviction: '确信度', net: '净分', threshold: '阈值', topContributions: '主要贡献', probUp: '涨概率', probDown: '跌概率', probFlat: '横盘概率', probSource: '概率来源', confidence: '置信度', highConf: '高置信', modelNet: '模型净分', size: '仓位', version: '版本', family: '家族', staleReason: '过期 / 等待原因', driver: '驱动', mode: '控制模式', legacy: '旧行为', agree: '一致度', conflict: '冲突', conflictAction: '冲突处理', agreeBoost: '同向加成', conflictSize: '冲突缩放', riskMultiplier: '风险乘数', effectiveSize: '有效仓位', vetoed: '被否决', fallback: '回退', riskBudget: '风险预算', riskBudgetEstimate: '风险预算估算', cappedBy: '封顶来源', riskPerTradePct: '单笔风险 %', bias: '偏置', effectiveBias: '有效偏置', atr: 'ATR', leverage: '杠杆', entry: '入场', stop: '止损', target1: '目标 1', target2: '目标 2', stopDistance: '止损距离', planExplain: '计划说明', explain: '解释', blockReasons: '阻断原因', orderStatus: '订单状态', order: '订单', qty: '数量', filledQty: '已成交', avgPrice: '均价', fee: '手续费', fees: '费用', slippageBps: '滑点 bps', error: '错误', reason: '原因', reasonCode: '原因码', cooldown: '冷却', position: '持仓', lastTrade: '最近成交', events: '执行事件', opens: '已开仓', trades: '已平仓', positionsCount: '持仓数', maxTrades: '最多笔数', action: '动作', open: '是否开仓', runId: '轮次', status: '状态', slotMs: '时段', profile: '周期', live: '实时', fastPath: '快速路径', planSource: '计划来源', planId: '计划 id', present: '存在', stale: '过期',
            }
        const trFieldLabel = (key) => TR_FIELD_LABELS[key] ?? String(key).replace(/_/g, ' ')
        const trMakeRows = (pairs) => pairs.filter((p) => p && p[1] !== undefined && p[1] !== null && p[1] !== '').map(([label, value]) => ({ label, value: trVal(value) }))
        const trSymbolsRaw = Array.isArray(trRaw?.symbols) ? trRaw.symbols : []
        const trSymbolItems = trSymbolsRaw.map((s) => (typeof s === 'string' ? { key: s, label: s } : (s && typeof s === 'object' ? { ...s, key: String(s.key ?? s.symbol ?? s.instrument ?? '') } : null))).filter((s) => s && s.key)
        const trSymbolKeys = trSymbolItems.map((s) => s.key)
        const trEffectiveSymbol = traceSymbol && trSymbolKeys.includes(traceSymbol) ? traceSymbol : String(trRaw?.selected ?? trSymbolKeys[0] ?? '')
        const trCurrent = trRaw?.current && typeof trRaw.current === 'object' ? trRaw.current : null
        const trRecentAll = Array.isArray(trRaw?.recent) ? trRaw.recent.filter((x) => x && typeof x === 'object') : []
        const trTsOf = (item) => Number(item?.ts ?? item?.asOf ?? item?.slotMs ?? 0) || 0
        const trRecentSorted = [...trRecentAll].sort((a, b) => trTsOf(b) - trTsOf(a))
        const trRecent = trEffectiveSymbol ? trRecentSorted.filter((item) => String(item.key ?? item.symbol ?? item.instrument ?? '') === trEffectiveSymbol) : trRecentSorted
        const trRecentShown = traceShowAll ? trRecent.slice(0, 50) : trRecent.slice(0, 20)
        const trPicked = tracePickedId ? (trRecentAll.find((x) => String(x.id ?? '') === tracePickedId) ?? null) : null
        const trChain = trPicked ?? trCurrent ?? (trEffectiveSymbol ? trRecent[0] : null) ?? trRecent[0] ?? null
        const trLimits = trRaw?.limits && typeof trRaw.limits === 'object' ? trRaw.limits : {}
        const trRingMax = Number(trLimits.ringMax ?? trRaw?.retention?.ringMax ?? 300) || 300
        const trLimit = Number(trLimits.limit ?? 50) || 50
        const trGenerated = trRaw?.generatedAt ?? trRaw?.serverNow ?? trRaw?.snapshot?.ts ?? null
        const trUpdatedText = trGenerated != null ? trClock(trGenerated) : '—'
        const trLoading = !trRaw && !traceError
        const trActionRaw = String(trChain?.action ?? trChain?.outputs?.action ?? '').toLowerCase()
        const trActionKey = ['open', 'hold', 'watch', 'skip', 'blocked', 'close', 'rejected', 'cooldown', 'waiting'].includes(trActionRaw) ? trActionRaw : 'other'
        const trActionLabel = trActionRaw ? t(`cockpit.yuanxi.trace.action.${trActionKey}`) : '—'
        const trActionColor = trActionKey === 'open' ? DOWN : trActionKey === 'close' ? WARN : (trActionKey === 'blocked' || trActionKey === 'rejected') ? UP : trActionKey === 'cooldown' ? WARN : MUTED
        const trReasonCode = String(trChain?.reasonCode ?? trChain?.outputs?.reasonCode ?? trChain?.reason_code ?? '').toLowerCase()
        const trReasonHuman = (() => {
          const reason = trChain?.reason ?? trChain?.outputs?.reason ?? ''
          return typeof reason === 'string' ? reason : ''
        })()
        const trReasonMapped = (() => {
          if (!trReasonCode) return ''
          const key = `cockpit.yuanxi.trace.reasonCode.${trReasonCode}`
          const label = t(key)
          return label && label !== key ? label : ''
        })()
        const trReasonText = trReasonMapped || trReasonHuman || trReasonCode || '—'

        // 五段链：输入 → 模型 → 仲裁 → 风控/计划 → 执行/输出。只取关键字段（不铺全量向量/特征）。
        const trInputs = trChain?.inputs && typeof trChain.inputs === 'object' ? trChain.inputs : (trChain?.input && typeof trChain.input === 'object' ? trChain.input : {})
        const trMarket = trInputs.market && typeof trInputs.market === 'object' ? trInputs.market : {}
        const trWorldEvents = trInputs.worldEvents && typeof trInputs.worldEvents === 'object' ? trInputs.worldEvents : {}
        const trMemory = trInputs.memory && typeof trInputs.memory === 'object' ? trInputs.memory : null
        const trEvidence = trInputs.evidence && typeof trInputs.evidence === 'object' ? trInputs.evidence : null
        const trClassic = trInputs.classic && typeof trInputs.classic === 'object' ? trInputs.classic : null
        const trBar = trInputs.lastBar && typeof trInputs.lastBar === 'object' ? trInputs.lastBar : null
        const trContract = trInputs.featureContract && typeof trInputs.featureContract === 'object' ? trInputs.featureContract : (trRaw?.model?.featureContract && typeof trRaw.model.featureContract === 'object' ? trRaw.model.featureContract : null)
        const trInputRows = trMakeRows([
          [trFieldLabel('price'), trInputs.price],
          [trFieldLabel('barsQuality'), trInputs.barsQuality],
          [trFieldLabel('lastBar'), trBar ? `${trVal(trBar.close)} (O ${trVal(trBar.open)} / H ${trVal(trBar.high)} / L ${trVal(trBar.low)} / V ${trVal(trBar.volume)})` : null],
          [trFieldLabel('regime'), trMarket.regimeLabel ?? trMarket.regime],
          [trFieldLabel('worldScore'), trMarket.worldScore],
          [trFieldLabel('worldScale'), trMarket.worldScale],
          [trFieldLabel('worldBlock'), trMarket.worldBlock],
          [trFieldLabel('flow'), trMarket.flow && typeof trMarket.flow === 'object' ? `score ${trVal(trMarket.flow.score)} · breadth ${trVal(trMarket.flow.breadth)} · ${trVal(trMarket.flow.side)}` : trMarket.breadth],
          [trFieldLabel('session'), trMarket.session && typeof trMarket.session === 'object' ? `${trVal(trMarket.session.session)} · risk×${trVal(trMarket.session.riskMult)}` : null],
          [trFieldLabel('worldEvents'), (trWorldEvents.count != null || trWorldEvents.score != null) ? `${trVal(trWorldEvents.count ?? 0)} ${trEn ? 'events' : '条'} · score ${trVal(trWorldEvents.score)} · ${trEn ? 'confirmed' : '确认'} ${trVal(trWorldEvents.confirmed)}` : null],
          [trFieldLabel('memory'), trMemory ? (trMemory.available === false ? (trEn ? 'unavailable' : '不可用') : `${trVal(trMemory.samples ?? '—')} ${trEn ? 'samples' : '样本'} · win ${trVal(trMemory.winRate)} · exp ${trVal(trMemory.expectancy)} · ${trVal(trMemory.quality)}`) : null],
          [trEn ? 'experiences' : '经验', trInputs.experiences && typeof trInputs.experiences === 'object' ? `${trVal(trInputs.experiences.total ?? (Array.isArray(trInputs.experiences.recent) ? trInputs.experiences.recent.length : 0))} ${trEn ? 'total' : '条'}${Array.isArray(trInputs.experiences.recent) && trInputs.experiences.recent[0]?.title ? ` · ${trClip(trInputs.experiences.recent[0].title, 40)}` : ''}` : null],
          [trEn ? 'notes' : '笔记', trInputs.notes && typeof trInputs.notes === 'object' ? `${trEn ? 'matched' : '已匹配'} ${trVal(trInputs.notes.matched ?? 0)} / ${trVal(trInputs.notes.total ?? 0)}${Array.isArray(trInputs.notes.recent) && trInputs.notes.recent[0]?.text ? ` · ${trClip(trInputs.notes.recent[0].text, 40)}` : ''}` : null],
          [trFieldLabel('evidence'), trEvidence ? (trEvidence.available === false ? (trEn ? 'unavailable' : '不可用') : (Array.isArray(trEvidence.featureGroups) ? trEvidence.featureGroups.join(' / ') : trVal(trEvidence.source))) : null],
          [trFieldLabel('featureContract'), trContract ? `${trVal(trContract.name ?? trContract.featureSet ?? '—')}${trContract.inputDim != null ? ` · ${trVal(trContract.inputDim)} ${trEn ? 'dim' : '维'}` : ''}${trContract.hash ? ` · ${trClip(trContract.hash, 16)}` : ''}` : null],
          [trFieldLabel('classic'), trClassic ? `${trVal(trClassic.direction)} · ${trEn ? 'conviction' : '确信度'} ${trVal(trClassic.conviction)} · ${trEn ? 'net' : '净分'} ${trVal(trClassic.net)}` : (trInputs.fastPath === true ? (trEn ? 'fastPath · classic not evaluated' : 'fastPath · 未评估经典信号') : null)],
        ])
        const trModel = trChain?.model && typeof trChain.model === 'object' ? trChain.model : {}
        const trModelRows = trMakeRows([
          [trFieldLabel('present'), trModel.present === true ? (trEn ? 'yes' : '是') : (trModel.present === false ? (trEn ? 'no (not covered / not participating)' : '否（未覆盖 / 未参与）') : null)],
          [trFieldLabel('version'), trModel.version ?? trChain?.modelVersion],
          [trFieldLabel('family'), trModel.family],
          [trFieldLabel('probUp'), trModel.probUp],
          [trFieldLabel('probDown'), trModel.probDown],
          [trFieldLabel('probFlat'), trModel.probFlat],
          [trFieldLabel('probSource'), trModel.probSource],
          [trFieldLabel('confidence'), trModel.confidence],
          [trFieldLabel('threshold'), trModel.threshold],
          [trFieldLabel('highConf'), trModel.highConf],
          [trFieldLabel('direction'), trModel.direction],
          [trFieldLabel('conviction'), trModel.conviction],
          [trFieldLabel('modelNet'), trModel.modelNet ?? trModel.net],
          [trFieldLabel('size'), trModel.size],
          [trFieldLabel('staleReason'), trModel.staleReason],
        ])
        const trArb = trChain?.arbitration && typeof trChain.arbitration === 'object' ? trChain.arbitration : {}
        const trArbRows = trMakeRows([
          [trFieldLabel('mode'), trArb.mode],
          [trEn ? 'engine' : '引擎', trArb.engine],
          [trFieldLabel('driver'), trArb.driver],
          [trFieldLabel('legacy'), trArb.legacy],
          [trFieldLabel('classic'), trArb.classic && typeof trArb.classic === 'object' ? `${trVal(trArb.classic.direction)} · ${trVal(trArb.classic.conviction)} · ${trVal(trArb.classic.net)}` : null],
          [trFieldLabel('model'), trArb.model && typeof trArb.model === 'object' ? `${trVal(trArb.model.direction)} · ${trVal(trArb.model.conviction)} · ${trVal(trArb.model.signed ?? trArb.model.modelNet)}` : null],
          [trFieldLabel('agree'), trArb.agree],
          [trFieldLabel('conflict'), trArb.conflict],
          [trFieldLabel('conflictAction'), trArb.conflictAction],
          [trFieldLabel('agreeBoost'), trArb.agreeBoost],
          [trFieldLabel('conflictSize'), trArb.conflictSize],
          [trFieldLabel('riskMultiplier'), trArb.riskMultiplier],
          [trFieldLabel('effectiveSize'), trArb.effectiveSize],
          [trFieldLabel('vetoed'), trArb.vetoed],
          [trFieldLabel('fallback'), trArb.fallback],
          [trEn ? 'score' : '评分', trArb.score],
          [trEn ? 'scenario weights' : '情景权重', trArb.scenarioWeights ?? trArb.scenario_weights ?? trArb.weights],
        ])
        if (trArb.summary) trArbRows.push({ label: trEn ? 'summary' : '摘要', value: trVal(trArb.summary) })
        const trRisk = trChain?.risk && typeof trChain.risk === 'object' ? trChain.risk : {}
        const trPlan = trChain?.plan && typeof trChain.plan === 'object' ? trChain.plan : {}
        const trPortfolio = trRisk.portfolio && typeof trRisk.portfolio === 'object' ? trRisk.portfolio : null
        const trRiskRows = trMakeRows([
          [trFieldLabel('riskBudget'), trRisk.riskBudget],
          [trFieldLabel('cappedBy'), trRisk.cappedBy],
          [trFieldLabel('riskPerTradePct'), trRisk.riskPerTradePct],
          [trFieldLabel('bias'), trRisk.bias],
          [trFieldLabel('riskMultiplier'), trRisk.riskMultiplier],
          [trFieldLabel('effectiveBias'), trRisk.effectiveBias],
          [trFieldLabel('atr'), trRisk.atr ?? trPlan.atr],
          [trFieldLabel('leverage'), trRisk.leverage ?? trPlan.leverage],
          [trFieldLabel('blockReasons'), Array.isArray(trRisk.blockReasons) && trRisk.blockReasons.length ? trRisk.blockReasons.join(' · ') : null],
          [trFieldLabel('portfolio'), trPortfolio ? `${trEn ? 'block' : '阻断'} ${trVal(trPortfolio.block)} · scale ${trVal(trPortfolio.scale)} · ${trEn ? 'notional' : '名义'} ${trVal(trPortfolio.notionalPct)}% · ${trEn ? 'heat' : '热度'} ${trVal(trPortfolio.heatPct)}%` : null],
          [trFieldLabel('entry'), trPlan.entry],
          [trFieldLabel('stop'), trPlan.stop],
          [trFieldLabel('target1'), trPlan.target1],
          [trFieldLabel('target2'), trPlan.target2],
          [trFieldLabel('stopDistance'), trPlan.stopDistance],
          [trFieldLabel('planExplain'), Array.isArray(trPlan.planExplain) ? trPlan.planExplain.join('；') : (trPlan.planExplain ?? trPlan.explain)],
          [trFieldLabel('planSource'), trPlan.planSource ?? trPlan.planId],
        ])
        const trExec = trChain?.execution && typeof trChain.execution === 'object' ? trChain.execution : {}
        const trOut = trChain?.outputs && typeof trChain.outputs === 'object' ? trChain.outputs : {}
        const trOrder = trExec.order && typeof trExec.order === 'object' ? trExec.order : null
        const trCooldown = trExec.cooldown && typeof trExec.cooldown === 'object' ? trExec.cooldown : null
        const trPosition = trExec.position && typeof trExec.position === 'object' ? trExec.position : null
        const trLastTrade = trExec.lastTrade && typeof trExec.lastTrade === 'object' ? trExec.lastTrade : null
        const trEventsList = Array.isArray(trExec.events) ? trExec.events : []
        const trExecRows = trMakeRows([
          [trFieldLabel('action'), trOut.action ?? trChain?.action],
          [trFieldLabel('direction'), trOut.direction],
          [trFieldLabel('size'), trOut.size],
          [trFieldLabel('orderStatus'), trOut.orderStatus ?? trOrder?.status],
          [trFieldLabel('position'), trPosition ? `${trVal(trPosition.side)} ${trVal(trPosition.qty)} @ ${trVal(trPosition.entry ?? trPosition.lastPrice)} · uPnL ${trVal(trPosition.unrealised ?? trPosition.pnl)}` : null],
          [trEn ? 'latest order (may be historical)' : '最近订单（可能为历史单）', trOrder ? `${trVal(trOrder.status)} · ${trVal(trOrder.side)} ${trVal(trOrder.qty)} · ${trEn ? 'filled' : '成交'} ${trVal(trOrder.filledQty)} · avg ${trVal(trOrder.avgPrice ?? trOrder.price)}${trOrder.error ? ` · ${trVal(trOrder.error)}` : ''}` : null],
          [trFieldLabel('fee'), trOrder?.fee != null ? trOrder.fee : (trOrder?.fees != null ? trOrder.fees : null)],
          [trFieldLabel('slippageBps'), trOrder?.slippageBps],
          [trFieldLabel('cooldown'), trCooldown ? `${trEn ? 'remaining' : '剩余'} ${Math.round((Number(trCooldown.remainingMs) || 0) / 1000)}s${trCooldown.error ? ` · ${trVal(trCooldown.error)}` : ''}` : null],
          [trFieldLabel('lastTrade'), trLastTrade ? `${trVal(trLastTrade.action)} · ${trVal(trLastTrade.side)} ${trVal(trLastTrade.qty)} @ ${trVal(trLastTrade.price)}${trLastTrade.pnl != null ? ` · pnl ${trVal(trLastTrade.pnl)}` : ''}${trLastTrade.reason ? ` · ${trVal(trLastTrade.reason)}` : ''}` : null],
          [trFieldLabel('events'), trEventsList.length ? trEventsList.slice(0, 3).map((ev) => `${trClock(ev.ts)} ${trVal(ev.action ?? ev.kind)}${ev.status ? `/${trVal(ev.status)}` : ''}${ev.reason ? ` ${trVal(ev.reason)}` : ''}`).join(' · ') : null],
          [trFieldLabel('session'), trExec.session && typeof trExec.session === 'object' ? `${trVal(trExec.session.status)} · ${trEn ? 'closed' : '已平仓'} ${trVal(trExec.session.trades)} · ${trEn ? 'opens' : '已开仓'} ${trVal(trExec.session.opens)} · ${trEn ? 'positions' : '持仓'} ${trVal(trExec.session.positionsCount ?? trExec.session.positions)}` : null],
          [trEn ? 'note' : '备注', trExec.note],
        ])
        // ── task-58 C：决策链默认人话（explain-ready 优先；后端 explain 未就绪时用本地规则 fallback）──
        const trPctText = (value) => { const n = Number(value); if (!Number.isFinite(n)) return '—'; return `${(n >= 0 && n <= 1 ? n * 100 : n).toFixed(1)}%` }
        const trScoreText = (value) => { const n = Number(value); if (!Number.isFinite(n)) return '—'; return `${(n >= 0 && n <= 1 ? n * 100 : n).toFixed(1)} ${trEn ? 'pts' : '分'}` }
        const trSideText = (direction) => { const s = String(direction ?? '').toLowerCase(); return s === 'long' ? (trEn ? 'long' : '做多') : s === 'short' ? (trEn ? 'short' : '做空') : (trEn ? 'flat/neutral' : '观望/无方向') }
        const trToneColor = (tone) => tone === 'bad' ? UP : tone === 'warn' ? WARN : tone === 'ok' ? DOWN : BRAND
        const trToneBg = (tone) => tone === 'bad' ? 'rgba(229,72,77,0.07)' : tone === 'warn' ? 'rgba(217,166,54,0.08)' : tone === 'ok' ? 'rgba(48,164,108,0.07)' : 'rgba(59,130,246,0.05)'
        const trPlainBackend = (() => {
          const ex = trChain?.explain
          if (!ex || typeof ex !== 'object' || !(ex.headline || ex.summary || ex.plain || (Array.isArray(ex.steps) && ex.steps.length))) return null
          const steps = (Array.isArray(ex.steps) ? ex.steps : []).filter((s) => s && typeof s === 'object' && (s.text || s.title)).map((s, i) => ({ key: String(s.key ?? `step-${i}`), title: yxText(s.title ?? ''), text: yxText(s.text ?? ''), tone: ['ok', 'warn', 'bad', 'info'].includes(s.tone) ? s.tone : 'info' }))
          const v = ex.verdict && typeof ex.verdict === 'object' ? ex.verdict : { label: ex.verdict }
          const warnings = (Array.isArray(ex.warnings) ? ex.warnings : (Array.isArray(ex.warningTexts) ? ex.warningTexts : [])).map((w) => (w && typeof w === 'object' ? { code: String(w.code ?? ''), severity: ['info', 'warn', 'critical'].includes(w.severity) ? w.severity : 'warn', text: yxText(w.text ?? '') } : { code: '', severity: 'warn', text: yxText(w) })).filter((w) => w.text)
          const glossary = (Array.isArray(ex.glossary) ? ex.glossary : []).filter((g) => g && typeof g === 'object' && (g.label || g.plain || g.key)).map((g) => ({ key: String(g.key ?? g.term ?? ''), label: yxText(g.label ?? g.term ?? g.key ?? ''), plain: yxText(g.plain ?? ''), technical: yxText(g.technical ?? '') }))
          return {
            source: 'backend', tone: ['ok', 'warn', 'bad', 'info'].includes(ex.tone) ? ex.tone : 'info',
            headline: yxText(ex.headline ?? ex.summary ?? ex.plain ?? ''),
            summary: yxText(ex.summary ?? ex.plain ?? ''),
            steps,
            verdict: { label: yxText(v.label ?? ''), plain: yxText(v.plain ?? ''), action: yxText(v.action ?? trActionRaw), tone: ['ok', 'warn', 'bad', 'info'].includes(v.tone) ? v.tone : 'info' },
            whyNot: (Array.isArray(ex.whyNot) ? ex.whyNot : []).map((x) => yxText(x && typeof x === 'object' ? (x.text ?? '') : x)).filter(Boolean),
            warnings,
            evidenceNote: yxText(ex.evidenceNote ?? ''),
            attributionNote: yxText(ex.attributionNote ?? t('cockpit.yuanxi.trace.plain.attentionNote')),
            glossary,
          }
        })()
        const trPlainFallback = (() => {
          if (!trChain) return null
          const label = yxText(trChain.label ?? trChain.key ?? trRaw?.selected ?? '')
          const pUp = Number(trModel.probUp); const pDown = Number(trModel.probDown); const pFlat = Number(trModel.probFlat)
          const conf = Number(trModel.confidence); const thr = Number(trModel.threshold ?? trRaw?.model?.threshold)
          const hasProbs = trModel.present !== false && Number.isFinite(pUp) && Number.isFinite(pDown)
          const modelAbsent = trModel.present === false || trModel.valid === false
          const blockCodes = (Array.isArray(trRisk.blockReasons) ? trRisk.blockReasons : []).map((b) => typeof b === 'string' ? b : (b?.code ?? '')).map((x) => String(x).toLowerCase())
          const degraded = trReasonCode === 'data_degraded' || blockCodes.some((c) => c.includes('degraded')) || (trInputs.barsQuality != null && /degrad|stale|partial|missing|fallback/i.test(String(trInputs.barsQuality)))
          const leverage = Number(trRisk.leverage ?? trPlan.leverage ?? trPosition?.leverage)
          const actionPlain = { open: trEn ? 'Opening a position' : '开仓', hold: trEn ? 'Holding the existing position' : '继续持有', watch: trEn ? 'Watching only' : '观望', skip: trEn ? 'No trade this time' : '这次不交易', blocked: trEn ? 'Blocked by risk/data checks' : '被风控/数据检查拦截', close: trEn ? 'Closing the position' : '平仓', rejected: trEn ? 'Order rejected' : '下单被拒', cooldown: trEn ? 'In cooldown' : '拒单冷却中', waiting: trEn ? 'Waiting for a valid forecast' : '等待下一轮有效预测' }[trActionKey] ?? (trEn ? 'No action' : '暂无动作')
          let headline = ''
          if (trReasonCode === 'data_degraded' || blockCodes.includes('data_degraded')) headline = trEn ? `${label}: no trade — market data is degraded, so risk pauses new entries. This is NOT a bearish model view.` : `${label} 这次不交易：行情数据降级（degraded），风控暂停新开仓——不是模型看空。`
          else if (trActionKey === 'hold' && trPosition) headline = trEn ? `${label}: keep holding ${trSideText(trPosition.side)} ${trVal(trPosition.qty)} @ ${trVal(trPosition.entry)}; stop ${trVal(trPosition.stop ?? trPlan.stop)} / target ${trVal(trPosition.target1 ?? trPlan.target1)}.` : `${label} 继续持有：已有多单 ${trVal(trPosition.qty)} 个（入场 ${trVal(trPosition.entry)}），当前没有新的反向信号；止损 ${trVal(trPosition.stop ?? trPlan.stop)}，目标 ${trVal(trPosition.target1 ?? trPlan.target1)}。`
          else if (trActionKey === 'open') headline = trEn ? `${label}: open ${trSideText(trOut.direction ?? trModel.direction)} ${trVal(trOut.size ?? trModel.size ?? '—')}; stop ${trVal(trPlan.stop)}, target ${trVal(trPlan.target1)}.` : `${label} 开仓：${trSideText(trOut.direction ?? trModel.direction)} ${trVal(trOut.size ?? trModel.size ?? '—')}，止损 ${trVal(trPlan.stop)}，目标 ${trVal(trPlan.target1)}。`
          else if (trActionKey === 'close') headline = trEn ? `${label}: position closed — ${trReasonMapped || trReasonHuman || 'closed'}.` : `${label} 平仓：${trReasonMapped || trReasonHuman || '已平仓'}。`
          else if (trActionKey === 'cooldown') headline = trEn ? `${label}: the last order was rejected; cooldown is active and no retry will be made yet.` : `${label} 上次挂单被拒，冷却中，期间不再尝试。`
          else if (trActionKey === 'rejected') headline = trEn ? `${label}: the order was rejected${trOrder?.error ? ` (${trVal(trOrder.error)})` : ''}.` : `${label} 这次没开成：下单被交易所拒绝${trOrder?.error ? `（${trOrder.error}）` : ''}。`
          else if (trActionKey === 'waiting') headline = trEn ? `${label}: waiting — ${trReasonMapped || trReasonHuman || 'no valid forecast yet'}.` : `${label} 正在等待：${trReasonMapped || trReasonHuman || '暂无有效预测'}。`
          else if (trActionKey === 'blocked') headline = trEn ? `${label}: blocked — ${trReasonMapped || trReasonHuman || 'risk/data check not passed'}; this does not mean the model is bearish.` : `${label} 被拦截：${trReasonMapped || trReasonHuman || '风控/数据条件不允许'}；这不等于模型看空。`
          else if (trActionKey === 'skip' && trReasonCode === 'low_confidence' && hasProbs) headline = trEn ? `${label}: no trade — the model sees up ${trPctText(pUp)}, down ${trPctText(pDown)}${Number.isFinite(pFlat) ? `, flat ${trPctText(pFlat)}` : ''}; confidence ${trScoreText(conf)} is below the ${trScoreText(thr)} threshold.` : `${label} 这次不交易：模型认为上涨 ${trPctText(pUp)}、下跌 ${trPctText(pDown)}${Number.isFinite(pFlat) ? `、横盘 ${trPctText(pFlat)}` : ''}，把握 ${trScoreText(conf)}，低于 ${trScoreText(thr)} 的门槛，所以不出手。`
          else if (trActionKey === 'skip') headline = trEn ? `${label}: no trade — ${trReasonMapped || trReasonHuman || 'entry conditions not met'}.` : `${label} 这次不交易：${trReasonMapped || trReasonHuman || '入场条件未满足'}。`
          else if (trActionKey === 'watch') headline = trEn ? `${label}: watching for now — ${trReasonMapped || trReasonHuman || 'entry threshold not reached'}.` : `${label} 暂时观望：${trReasonMapped || trReasonHuman || '还没到入场门槛'}。`
          else headline = trEn ? `${label}: ${actionPlain}.` : `${label}：${actionPlain}。`
          const sumBits = []
          if (trReasonHuman && trReasonHuman !== trReasonMapped) sumBits.push(trReasonHuman)
          else if (trReasonMapped && trActionKey !== 'skip') sumBits.push(trReasonMapped)
          if (trActionKey === 'hold' && trPosition) sumBits.push(trEn ? `Unrealised P&L about ${trVal(trPosition.unrealised ?? trPosition.pnl)}; stop/target rules keep managing the position — this is not a new entry.` : `当前浮盈约 ${trVal(trPosition.unrealised ?? trPosition.pnl)}；继续由止损/目标规则管理，不是新开仓。`)
          if (trActionKey === 'hold') sumBits.push(trEn ? 'Why not add: no new same-direction entry signal; why not sell: exit rules are not triggered.' : '为什么不加仓：没有新的同向入场信号；为什么不卖：止损/目标等退出条件尚未触发。')
          if (modelAbsent && trActionKey !== 'hold') sumBits.push(trEn ? 'This symbol is not covered / the model is not participating here — this is not a bearish model view.' : '这只标的当前不在模型覆盖内 / 模型未参与，这次判断不是模型看空。')
          if (trReasonCode === 'low_confidence' && hasProbs) sumBits.push(trEn ? `Confidence ${trScoreText(conf)} vs threshold ${trScoreText(thr)}; it did not reach the entry bar.` : `把握 ${trScoreText(conf)} 对门槛 ${trScoreText(thr)}，没达到出手标准。`)
          if (degraded) sumBits.push(trEn ? 'Market data is degraded, so risk pauses new entries — not a bearish call.' : '行情数据降级，风控暂停新开仓；这不是模型看空。')
          const summary = sumBits.filter(Boolean).join(' ')
          const steps = []
          {
            const b = []
            if (trInputs.price != null) b.push(`${trEn ? 'price' : '现价'} ${trVal(trInputs.price)}`)
            if ((trMarket.regimeLabel ?? trMarket.regime) != null) b.push(`${trEn ? 'regime' : '市场阶段'} ${trVal(trMarket.regimeLabel ?? trMarket.regime)}`)
            if (trMarket.worldScore != null) b.push(`${trEn ? 'world score' : '世界分'} ${trVal(trMarket.worldScore)}`)
            if (trInputs.barsQuality != null) b.push(`${trEn ? 'bar quality' : 'K 线质量'} ${trVal(trInputs.barsQuality)}`)
            if (trEvidence) b.push(trEvidence.available === false ? (trEn ? 'evidence: unavailable' : '证据层：不可用') : (trEn ? `evidence groups: ${Array.isArray(trEvidence.featureGroups) ? trEvidence.featureGroups.join('/') : trVal(trEvidence.source)}` : `证据组：${Array.isArray(trEvidence.featureGroups) ? trEvidence.featureGroups.join('/') : trVal(trEvidence.source)}`))
            if (trMemory) b.push(trMemory.available === false ? (trEn ? 'memory: unavailable' : '记忆：不可用') : (trEn ? `memory ${trVal(trMemory.samples)} samples, win ${trVal(trMemory.winRate)}` : `记忆 ${trVal(trMemory.samples)} 样本、胜率 ${trVal(trMemory.winRate)}`))
            if (trClassic) b.push(`${trEn ? 'classic signal' : '经典策略'} ${trSideText(trClassic.direction)}（${trEn ? 'net' : '净分'} ${trVal(trClassic.net)}${trClassic.threshold != null ? ` / ${trEn ? 'threshold' : '门槛'} ${trVal(trClassic.threshold)}` : ''}）`)
            steps.push({ key: 'inputs', title: trEn ? 'What it saw' : '看到了什么', tone: degraded ? 'warn' : 'info', text: (trEn ? 'What it saw: ' : '看到了什么：') + (b.length ? b.join(trEn ? '; ' : '；') + (trEn ? '.' : '。') : (trEn ? 'limited input summary.' : '输入摘要有限。')) + (degraded ? (trEn ? ' Market data is degraded — the risk layer pauses new entries, which is not a bearish model call.' : ' 行情数据处于降级状态——风控因此暂停新开仓，这不是模型看空。') : '') })
          }
          {
            let text = ''
            if (modelAbsent) text = trEn ? `The model is not covering / not participating for ${label}. No probability is fabricated; this is not a bearish model view.` : `模型没有覆盖 / 未参与 ${label} 的判断，不会伪造概率；这不等于模型看空。`
            else if (hasProbs) text = trEn ? `Model: up ${trPctText(pUp)}, down ${trPctText(pDown)}${Number.isFinite(pFlat) ? `, flat ${trPctText(pFlat)}` : ' (binary up/down — no flat probability)'}; confidence ${trScoreText(conf)} vs threshold ${trScoreText(thr)} (${trModel.highConf === true ? 'above the high-confidence bar' : 'below the high-confidence bar'}); direction ${trSideText(trModel.direction)}, net ${trVal(trModel.modelNet ?? trModel.net)}, size ${trVal(trModel.size)}.` : `模型：上涨 ${trPctText(pUp)}、下跌 ${trPctText(pDown)}${Number.isFinite(pFlat) ? `、横盘 ${trPctText(pFlat)}` : '（二分类，无横盘概率）'}；把握 ${trScoreText(conf)} 对门槛 ${trScoreText(thr)}（${trModel.highConf === true ? '达到高置信档' : '未达高置信档'}）；方向 ${trSideText(trModel.direction)}，净分 ${trVal(trModel.modelNet ?? trModel.net)}，仓位 ${trVal(trModel.size)}。`
            else text = trEn ? `The model has no valid probability this round${trModel.staleReason ? ` (${trReasonMapped || trReasonHuman || trModel.staleReason})` : ''}; this is not a bearish view.` : `本轮模型没有有效概率${trModel.staleReason || trReasonMapped || trReasonHuman ? `（${trReasonMapped || trReasonHuman || trModel.staleReason}）` : ''}；这不等于模型看空。`
            steps.push({ key: 'model', title: trEn ? 'How the model judged' : '模型怎么判断', tone: modelAbsent ? 'warn' : (hasProbs && trModel.highConf !== true && (trActionKey === 'skip' || trActionKey === 'watch') ? 'warn' : 'info'), text })
          }
          {
            let text = ''
            const modeLabel = trArb.mode ? `${trEn ? 'Control mode' : '控制模式'} ${yxText(trRaw?.control?.label ?? trArb.mode)}（mode=${trVal(trArb.mode)}${trArb.legacy === true ? ' · legacy' : ''}${trArb.driver ? ` · driver=${trVal(trArb.driver)}` : ''}）` : ''
            if (trArb.summary) text = yxText(trArb.summary)
            else if (trArb.legacy === true) text = trEn ? `Legacy behaviour: classic rules and the model each handle part of the universe (engine ${trVal(trArb.engine ?? 'classic')}, driver ${trVal(trArb.driver ?? 'flat')}).` : `旧行为 legacy：经典规则与模型各管一部分（engine ${trVal(trArb.engine ?? 'classic')}，driver ${trVal(trArb.driver ?? 'flat')}）。`
            else text = trEn ? `Control mode ${trVal(trArb.mode ?? '—')}, driver ${trVal(trArb.driver ?? '—')}.` : `控制模式 ${trVal(trArb.mode ?? '—')}，由 ${trVal(trArb.driver ?? '—')} 主导。`
            if (trClassic && hasProbs) text += trEn ? ` Classic says ${trSideText(trClassic.direction)} (net ${trVal(trClassic.net)}); model says ${trSideText(trModel.direction)}.` : ` 经典策略方向 ${trSideText(trClassic.direction)}（净分 ${trVal(trClassic.net)}），模型方向 ${trSideText(trModel.direction)}。`
            steps.push({ key: 'arbitration', title: trEn ? 'Who decides' : '谁说了算', tone: 'info', text: modeLabel ? `${modeLabel}。${text}` : text })
          }
          {
            const rb = []
            if (Array.isArray(trRisk.blockReasons) && trRisk.blockReasons.length) rb.push((trEn ? 'risk/data checks not passed: ' : '风控/数据检查未通过：') + trRisk.blockReasons.map((x) => (typeof x === 'string' ? x : (x?.reason ?? x?.code ?? yxText(x)))).join('；') + ((degraded || blockCodes.includes('data_degraded')) ? (trEn ? ' — not a bearish model view.' : '（不是模型看空）。') : ''))
            const hasPlan = trPlan.present !== false && (trPlan.entry != null || trPlan.stop != null)
            if (hasPlan) {
              const entryN = Number(trPlan.entry); const stopN = Number(trPlan.stop)
              const stopPct = Number.isFinite(entryN) && entryN !== 0 && Number.isFinite(stopN) ? Math.abs((stopN - entryN) / entryN) * 100 : null
              let ptext = trEn ? `Plan: entry ${trVal(trPlan.entry)}, stop ${trVal(trPlan.stop)}${stopPct != null ? ` (~${stopPct.toFixed(2)}% away)` : ''}, target 1 ${trVal(trPlan.target1)}, target 2 ${trVal(trPlan.target2)}.` : `计划：入场 ${trVal(trPlan.entry)}，止损 ${trVal(trPlan.stop)}${stopPct != null ? `（距入场约 ${stopPct.toFixed(2)}%）` : ''}，目标 1 ${trVal(trPlan.target1)} / 目标 2 ${trVal(trPlan.target2)}。`
              if (trRisk.riskBudget != null) ptext += trEn ? ` Risk budget ${trVal(trRisk.riskBudget)}${trRisk.cappedBy ? ` (capped by ${trVal(trRisk.cappedBy)})` : ''}.` : ` 风险预算 ${trVal(trRisk.riskBudget)}${trRisk.cappedBy ? `（封顶来源 ${trVal(trRisk.cappedBy)}）` : ''}。`
              if (Number.isFinite(leverage) && leverage > 0) ptext += trEn ? ` Leverage ${trVal(leverage)}x amplifies both gains and losses.` : ` 杠杆 ${trVal(leverage)}x，会同时放大盈亏。`
              rb.push(ptext)
            } else if (trActionKey === 'hold' && trPosition) {
              rb.push(trEn ? `Existing position ${trVal(trPosition.qty)} @ ${trVal(trPosition.entry)}; stop ${trVal(trPosition.stop ?? trPlan.stop)}, target ${trVal(trPosition.target1 ?? trPlan.target1)}; no new add-on order this round.` : `已有持仓 ${trVal(trPosition.qty)} @ ${trVal(trPosition.entry)}；止损 ${trVal(trPosition.stop ?? trPlan.stop)}、目标 ${trVal(trPosition.target1 ?? trPlan.target1)}；本次不加仓、也不新开仓。`)
            } else if (!rb.length) rb.push(trEn ? 'No new position plan this round (not opened / no valid plan); no risk budget consumed.' : '本轮没有新开仓计划（未开仓/无有效计划），不占用新的风险预算。')
            steps.push({ key: 'risk', title: trEn ? 'Risk & position check' : '风险与仓位检查', tone: (Array.isArray(trRisk.blockReasons) && trRisk.blockReasons.length) || degraded ? 'warn' : 'info', text: rb.join(' ') })
          }
          {
            const eb = []
            eb.push(`${trEn ? 'Action' : '动作'}：${trActionLabel}${trReasonMapped ? `（${trReasonMapped}）` : ''}`)
            if (trOrder) eb.push(trEn ? `latest order ${trVal(trOrder.status)} · ${trVal(trOrder.side)} ${trVal(trOrder.qty)} · filled ${trVal(trOrder.filledQty)} · avg ${trVal(trOrder.avgPrice ?? trOrder.price)}` : `最近订单 ${trVal(trOrder.status)} · ${trVal(trOrder.side)} ${trVal(trOrder.qty)} · 成交 ${trVal(trOrder.filledQty)} · 均价 ${trVal(trOrder.avgPrice ?? trOrder.price)}（可能为历史单）`)
            if (trCooldown) eb.push((trEn ? 'cooldown remaining ' : '冷却剩余 ') + `${Math.max(0, Math.round((Number(trCooldown.remainingMs) || 0) / 1000))}s${trCooldown.error ? ` · ${trVal(trCooldown.error)}` : ''}`)
            if (trOrder?.error) eb.push(`${trEn ? 'order error' : '订单错误'}：${trVal(trOrder.error)}`)
            if (trExec.session && typeof trExec.session === 'object') eb.push(trEn ? `session ${trVal(trExec.session.status)} · closed ${trVal(trExec.session.trades ?? 0)} · opens ${trVal(trExec.session.opens ?? 0)} · positions ${trVal(trExec.session.positionsCount ?? trExec.session.positions ?? 0)}` : `本轮会话 ${trVal(trExec.session.status)} · 已平仓 ${trVal(trExec.session.trades ?? 0)} · 已开仓 ${trVal(trExec.session.opens ?? 0)} · 持仓 ${trVal(trExec.session.positionsCount ?? trExec.session.positions ?? 0)}`)
            steps.push({ key: 'execution', title: trEn ? 'What was actually done' : '最后做了什么', tone: trActionKey === 'rejected' ? 'bad' : (trActionKey === 'cooldown' || trActionKey === 'blocked') ? 'warn' : (trActionKey === 'open' || trActionKey === 'hold') ? 'ok' : 'info', text: eb.join(trEn ? '; ' : '；') + (trEn ? '.' : '。') })
          }
          const tone = trActionKey === 'rejected' ? 'bad' : (trActionKey === 'blocked' || trActionKey === 'cooldown' || degraded) ? 'warn' : (trActionKey === 'open' || trActionKey === 'hold') ? 'ok' : 'info'
          const verdictPlain = trActionKey === 'hold' ? (trEn ? 'Keep holding; manage by stop/target; no new add-on.' : '继续拿着，由止损/目标管理；不加仓也不卖。') : trActionKey === 'open' ? (trEn ? 'Open the planned position; risk budget and stop apply.' : '按计划开仓，占用风险预算并挂好止损。') : (trActionKey === 'skip' || trActionKey === 'watch') ? (trEn ? 'Do nothing this round; wait for the next valid signal.' : '这轮不操作，等下一次有效信号。') : trActionKey === 'blocked' ? (trEn ? 'Risk/data blocks take precedence; no new entry.' : '风控/数据阻断优先，不开新仓。') : (trEn ? 'See the action above.' : '见上方动作与原因。')
          const whyNot = []
          if (degraded) whyNot.push(trEn ? 'Not a bearish model call: market data is degraded and risk pauses new entries.' : '不是模型看空：行情数据降级，风控暂停新开仓，真正原因是数据不合格/不完整。')
          if (modelAbsent) whyNot.push(trEn ? 'Not a model sell signal: this symbol is outside model coverage / the model did not participate.' : '不是模型看空：这只不在模型覆盖内 / 模型未参与，无法据此做方向判断。')
          if (trReasonCode === 'low_confidence' && hasProbs) whyNot.push(trEn ? `Confidence ${trScoreText(conf)} is below the threshold ${trScoreText(thr)} — no entry.` : `把握不够：置信度 ${trScoreText(conf)} 低于门槛 ${trScoreText(thr)}，所以不出手。`)
          if (Array.isArray(trRisk.blockReasons) && trRisk.blockReasons.length) whyNot.push((trEn ? 'Risk checks: ' : '风控条件未满足：') + trRisk.blockReasons.map((x) => (typeof x === 'string' ? x : (x?.reason ?? x?.code ?? ''))).join('；'))
          if (trCooldown) whyNot.push(trEn ? 'Cooldown after the last rejected order is still active — no retry yet.' : '上次拒单后的冷却尚未结束，期间不会重试。')
          if (trOrder?.error) whyNot.push(trEn ? `The order was rejected: ${trVal(trOrder.error)}` : `下单被拒：${trVal(trOrder.error)}`)
          if (trActionKey === 'hold') whyNot.push(trEn ? 'Why not add: no new same-direction entry signal; why not sell: exit rules are not triggered.' : '为什么不加仓：没有新的同向入场信号；为什么不卖：止损/目标等退出条件尚未触发。')
          const warnings = []
          if (degraded || trReasonCode === 'data_degraded') warnings.push({ code: 'data_degraded', severity: 'warn', text: trEn ? 'Market data is degraded: risk pauses new entries. This is NOT a bearish model view; check data recovery first.' : '行情数据降级（degraded）：风控暂停新开仓；这不是模型看空，先看数据是否恢复。' })
          for (const c of blockCodes) if (c && c !== 'data_degraded') warnings.push({ code: c, severity: 'warn', text: (trEn ? 'Risk/data block: ' : '风控/数据阻断：') + c })
          if (modelAbsent && trActionKey !== 'hold') warnings.push({ code: 'model_not_covered', severity: 'info', text: trEn ? 'The model does not cover / did not participate for this symbol; no probability is fabricated.' : '该标的未被模型覆盖 / 模型未参与；没有伪造概率。' })
          if (trEvidence && (trEvidence.available === false || trEvidence.evidenceDim === 0 || trEvidence.allEvidence === false)) warnings.push({ code: 'evidence_sparse', severity: 'warn', text: trEn ? 'Evidence layer is unavailable / effectively empty this round — events/notes are not driving the model; this is evidence sparsity, not a bearish call.' : '证据层本轮不可用 / 有效维度为 0：事件、笔记等证据没有参与模型判断，不能说它们在起作用；这是证据不足，不是模型看空。' })
          if (trCooldown) warnings.push({ code: 'cooldown', severity: 'warn', text: trEn ? `Cooldown is active: ${Math.max(0, Math.round((Number(trCooldown.remainingMs) || 0) / 1000))}s remaining; no retry during cooldown.` : `拒单冷却中（剩余 ${Math.max(0, Math.round((Number(trCooldown.remainingMs) || 0) / 1000))}s），期间不会重试。` })
          if (trOrder?.error) warnings.push({ code: 'order_rejected', severity: 'critical', text: (trEn ? 'Order rejected: ' : '订单被拒：') + trVal(trOrder.error) })
          if (Number.isFinite(leverage) && leverage >= 10) warnings.push({ code: 'leverage_risk', severity: 'info', text: trEn ? `Leverage ${trVal(leverage)}x magnifies both gains and losses; size carefully.` : `杠杆 ${trVal(leverage)}x 会同时放大盈亏，请控制仓位。` })
          if (trModel.staleReason) warnings.push({ code: 'model_stale', severity: 'warn', text: (trEn ? 'Model state: ' : '模型状态：') + yxText(trModel.staleReason) })
          const evidenceNote = (modelAbsent ? (trEn ? 'The model did not participate; this round has no model-output evidence attribution. This is not a bearish model view. ' : '模型本轮未参与，不存在模型输出的证据归因；这不等于模型看空。') : '') + (trEvidence && trEvidence.available === false ? (trEn ? 'Evidence is unavailable this round; events/notes did not enter the judgment — this is evidence sparsity, not a bearish view. ' : '本轮证据层不可用/有效维度为 0：事件、笔记等证据没有参与模型判断，不能说它们在起作用；这是证据积累不足，不是模型看空。') : '') + t('cockpit.yuanxi.trace.plain.attentionNote')
          const glossary = [
            { key: 'probability', label: trEn ? 'probability' : '概率', plain: trEn ? 'The model\'s estimated chance of up/down; it is not a certainty.' : '模型对涨/跌的估计概率，不是确定会涨/会跌。', technical: 'probUp / probDown' },
            { key: 'confidence', label: trEn ? 'confidence' : '把握分', plain: trEn ? 'How far the model is from a coin flip; higher means more decisive, not more likely to be right.' : '模型离“五五开”有多远；越高只是越有把握，不等于一定对。', technical: 'confidence = |p − 0.5| × 2 (display 0–100)' },
            { key: 'threshold', label: trEn ? 'threshold' : '阈值 / 门槛', plain: trEn ? 'The minimum confidence required to act; below it the system does not open a new position.' : '达到才会出手的最低把握分；低于它就不开新仓。', technical: 'model.threshold / risk gates' },
            { key: 'high_conf', label: trEn ? 'high-confidence tier' : '高置信档', plain: trEn ? 'A stricter bar; not reaching it does not mean bearish.' : '更高一档的门槛；没达到不代表看空。', technical: 'highConf' },
            { key: 'evidence', label: trEn ? 'evidence' : '证据层', plain: trEn ? 'Events, notes, experience and other evidence groups; missing values are masked, not bearish.' : '事件、笔记、经验等证据组；缺失按 mask 处理，不代表看空。', technical: 'evidenceDim / mask' },
            { key: 'data_degraded', label: trEn ? 'data degraded' : '数据降级', plain: trEn ? 'Market data is incomplete or fallback; risk pauses new entries. Not a model direction call.' : '行情数据不完整或用替代数据；风控暂停新开仓，不是模型的方向判断。', technical: 'barsQuality: degraded' },
            { key: 'attention', label: trEn ? 'attention' : 'attention 权重', plain: trEn ? 'There are no exported attention weights in live forecasts; none are fabricated.' : '实时预测不导出注意力权重，本页只展示实际存在的数值。', technical: 'attention.available=false' },
          ]
          return { source: 'fallback', tone, headline, summary, steps, verdict: { label: trActionLabel, plain: verdictPlain, action: trActionRaw, tone }, whyNot: whyNot.filter(Boolean), warnings, evidenceNote, attributionNote: t('cockpit.yuanxi.trace.plain.attentionNote'), glossary }
        })()
        const trPlain = trPlainBackend ?? trPlainFallback
        const trStages = trChain ? [
          { key: 'inputs', icon: '①', title: t('cockpit.yuanxi.trace.stage.inputs'), rows: trInputRows },
          { key: 'model', icon: '②', title: t('cockpit.yuanxi.trace.stage.model'), rows: trModelRows },
          { key: 'arbitration', icon: '③', title: t('cockpit.yuanxi.trace.stage.arbitration'), rows: trArbRows },
          { key: 'risk', icon: '④', title: t('cockpit.yuanxi.trace.stage.risk'), rows: trRiskRows },
          { key: 'execution', icon: '⑤', title: t('cockpit.yuanxi.trace.stage.execution'), rows: trExecRows },
        ] : []
        const trStageEl = (stage) => h('div', { key: stage.key, 'data-trace-stage': stage.key, style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 9px', borderRadius: 8, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-2, transparent)', minWidth: 0 } },
          h('span', { style: { fontSize: 11, fontWeight: 700, color: INK } }, `${stage.icon} ${stage.title}`),
          stage.rows.length
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
              stage.rows.map((row, i) => h('div', { key: `${stage.key}-${i}`, style: { display: 'grid', gridTemplateColumns: 'minmax(68px, auto) minmax(0, 1fr)', gap: 6, alignItems: 'baseline', fontSize: 10, lineHeight: 1.55 } },
                h('span', { title: row.label, style: { color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.label),
                h('span', { title: row.value, style: { color: INK, textAlign: 'right', fontVariantNumeric: 'tabular-nums', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.value))))
            : h('span', { style: { fontSize: 10, color: MUTED } }, trEn ? 'no data' : '无数据'))
        const trRecentRow = (item, i) => {
          const id = String(item.id ?? `${trTsOf(item)}-${i}`)
          const aRaw = String(item.action ?? '').toLowerCase()
          const aKey = ['open', 'hold', 'watch', 'skip', 'blocked', 'close', 'rejected', 'cooldown', 'waiting'].includes(aRaw) ? aRaw : 'other'
          const rc = String(item.reasonCode ?? '').toLowerCase()
          let reason = ''
          if (rc) { const key = `cockpit.yuanxi.trace.reasonCode.${rc}`; const label = t(key); if (label && label !== key) reason = label }
          if (!reason) reason = typeof item.reason === 'string' && item.reason ? item.reason : (rc || '—')
          const picked = tracePickedId === id
          return h('button', {
            key: `trace-recent-${id}-${i}`, type: 'button', 'data-trace-recent': id, 'data-trace-action': aRaw || 'other',
            title: `${trClock(item.ts ?? item.asOf ?? item.slotMs)} · ${reason}`,
            onClick: () => setTracePickedId((prev) => (prev === id ? '' : id)),
            style: { appearance: 'none', textAlign: 'left', cursor: 'pointer', display: 'grid', gridTemplateColumns: 'auto auto minmax(0,1fr) auto', gap: 8, alignItems: 'center', padding: '4px 7px', borderRadius: 6, border: `1px solid ${picked ? BRAND : LINE}`, background: picked ? 'rgba(59,130,246,0.08)' : 'transparent', color: INK, fontSize: 10, lineHeight: 1.5 },
          },
            h('span', { style: { color: MUTED, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, trClock(item.ts ?? item.asOf ?? item.slotMs)),
            chip(t(`cockpit.yuanxi.trace.action.${aKey}`), aKey === 'open' ? DOWN : (aKey === 'blocked' || aKey === 'rejected') ? UP : (aKey === 'close' || aKey === 'cooldown') ? WARN : MUTED, true),
            h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, reason),
            h('span', { style: { color: MUTED, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, `${trVal(item.direction ?? item.outputs?.direction ?? '')}${item.confidence != null ? ` · c ${Number(item.confidence).toFixed(2)}` : ''}`))
        }
        const trSymbolSelect = trSymbolItems.length
          ? h('select', {
              'data-trace-symbol-select': 'true', 'aria-label': t('cockpit.yuanxi.trace.symbol'), value: trEffectiveSymbol,
              onChange: (event) => { const value = event?.target?.value ?? ''; setTraceSymbol(value); setTracePickedId(''); setTraceShowAll(false); setTraceExpanded(false) },
              style: { fontSize: 10.5, padding: '4px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-2)', color: INK, maxWidth: 200 },
            }, trSymbolItems.map((s) => h('option', { key: s.key, value: s.key }, `${s.label ?? s.key}${s.label && s.label !== s.key ? ` · ${s.key}` : ''}${s.action ? ` · ${s.action}` : ''}`)))
          : null
        const trHead = trChain
          ? h('div', { 'data-trace-chain-head': 'true', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 12.5, fontWeight: 700, color: INK } }, `${trChain.label ?? trChain.key ?? ''}${trChain.key && trChain.label && trChain.label !== trChain.key ? ` · ${trChain.key}` : ''}`),
              chip(trActionLabel, trActionColor),
              h('span', { 'data-trace-reason': 'true', style: { fontSize: 11, fontWeight: 600, color: INK, wordBreak: 'break-word' } }, trReasonText),
              (trReasonHuman && trReasonMapped && trReasonHuman !== trReasonMapped) ? h('span', { 'data-trace-reason-human': 'true', style: { fontSize: 10, color: MUTED, wordBreak: 'break-word' } }, trReasonHuman) : null,
              trReasonCode ? h('span', { style: { fontSize: 9.5, color: MUTED, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } }, trReasonCode) : null,
              trPicked ? chip(trEn ? 'ring entry' : '历史 ring 条目', BRAND, true) : null,
              h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 9.5, color: MUTED } },
                trChain.model?.version ? h('span', null, trChain.model.version) : null,
                trChain.profile ? h('span', null, String(trChain.profile)) : null,
                h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, trClock(trChain.ts ?? trChain.asOf ?? trChain.slotMs))))
            : null
        const decisionTraceCard = h('div', { 'data-trace-panel': 'true', style: { ...cardStyle, border: `1px solid ${LINE}`, gap: 8 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 13, fontWeight: 700, color: INK, letterSpacing: '0.01em' } }, `◆ ${t('cockpit.yuanxi.trace.title')}`),
            trRaw?.control?.label ? chip(String(trRaw.control.label), BRAND, true) : (trRaw?.control?.mode ? chip(String(trRaw.control.mode), BRAND, true) : null),
            (trRaw?.model?.activeVersion || trRaw?.model?.family) ? chip(`${trRaw.model?.family ?? 'model'} ${trRaw.model?.activeVersion ?? ''}`.trim(), MUTED, true) : null,
            trUpdatedText !== '—' ? h('span', { 'data-trace-updated': 'true', style: { fontSize: 9.5, color: MUTED } }, `${t('cockpit.yuanxi.trace.updated')} ${trUpdatedText}`) : null,
            h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
              trSymbolSelect,
              actionBtn(t('cockpit.yuanxi.trace.refresh'), () => setTraceReload((n) => n + 1), { attrs: { 'data-trace-refresh': 'true' } }))),
          h('div', { style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, t('cockpit.yuanxi.trace.subtitle')),
          trErrorText ? h('div', { role: 'alert', 'data-trace-error': 'true', style: { fontSize: 10.5, color: UP, lineHeight: 1.55, wordBreak: 'break-word' } }, `${trErrorText}${trRaw ? ` · ${t('cockpit.yuanxi.trace.retry')}` : ''}`) : null,
          trLoading ? h('div', { style: { fontSize: 10.5, color: MUTED } }, t('cockpit.yuanxi.trace.loading')) : null,
          trOk && !trChain && !trLoading
            ? h('div', { 'data-trace-empty': 'true', style: { fontSize: 10.5, color: MUTED, lineHeight: 1.65, wordBreak: 'break-word' } }, (typeof trRaw?.message === 'string' && trRaw.message) ? trRaw.message : t('cockpit.yuanxi.trace.empty'))
            : null,
          trChain
            ? h('div', { 'data-trace-current': 'true', style: { display: 'flex', flexDirection: 'column', gap: 6, borderTop: `1px dashed ${LINE}`, paddingTop: 8 } },
                trHead,
                trPlain ? h('div', { 'data-trace-plain': 'true', 'data-trace-plain-source': trPlain.source, style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                  trPlain.warnings.some((w) => w.code === 'data_degraded') ? h('div', { 'data-trace-data-issue': 'true', role: 'note', style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '7px 9px', borderRadius: 8, border: `1px solid ${WARN}`, background: 'rgba(217,166,54,0.08)' } },
                    h('span', { style: { fontSize: 10.5, fontWeight: 700, color: WARN } }, `⚠ ${t('cockpit.yuanxi.trace.plain.dataIssue')}`),
                    h('span', { style: { fontSize: 10.5, color: INK, lineHeight: 1.6, wordBreak: 'break-word' } }, t('cockpit.yuanxi.trace.plain.dataIssueBody'))) : null,
                  h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' } },
                    h('div', { 'data-trace-headline': 'true', style: { flex: '1 1 320px', fontSize: 12.5, fontWeight: 700, color: INK, lineHeight: 1.65, wordBreak: 'break-word' } }, trPlain.headline || trPlain.summary || '—'),
                    trPlain.verdict?.label ? h('span', { 'data-trace-verdict': 'true', style: { fontSize: 10, fontWeight: 700, padding: '2px 9px', borderRadius: 999, border: `1px solid ${trToneColor(trPlain.verdict.tone)}`, color: trToneColor(trPlain.verdict.tone), background: trToneBg(trPlain.verdict.tone), whiteSpace: 'nowrap' } }, trPlain.verdict.label) : null),
                  trPlain.summary && trPlain.summary !== trPlain.headline ? h('div', { 'data-trace-summary': 'true', style: { fontSize: 11, color: INK, lineHeight: 1.65, wordBreak: 'break-word' } }, trPlain.summary) : null,
                  trPlain.verdict?.plain ? h('div', { 'data-trace-verdict-plain': 'true', style: { fontSize: 10.5, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, trPlain.verdict.plain) : null,
                  trPlain.warnings.length ? h('div', { 'data-trace-warnings': 'true', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                    h('span', { style: { fontSize: 10, fontWeight: 700, color: MUTED } }, t('cockpit.yuanxi.trace.plain.warnings')),
                    trPlain.warnings.map((w, i) => h('div', { key: `warn-${w.code || i}`, 'data-trace-warning': w.code || 'warn', 'data-trace-warning-severity': w.severity, style: { fontSize: 10.5, color: w.severity === 'critical' ? UP : (w.severity === 'info' ? INK : WARN), lineHeight: 1.6, padding: '5px 8px', borderRadius: 6, border: `1px solid ${w.severity === 'critical' ? UP : (w.severity === 'info' ? LINE : WARN)}`, background: w.severity === 'critical' ? 'rgba(229,72,77,0.07)' : (w.severity === 'info' ? 'transparent' : 'rgba(217,166,54,0.06)'), wordBreak: 'break-word' } }, `${w.severity === 'critical' ? '⛔' : w.severity === 'info' ? 'ℹ' : '⚠'} ${w.text}`))) : null,
                  trPlain.steps.length ? h('div', { 'data-trace-plain-steps': 'true', style: { display: 'flex', flexDirection: 'column', gap: 5 } },
                    trPlain.steps.map((s, i) => h('div', { key: `plain-step-${s.key}-${i}`, 'data-trace-step': s.key, 'data-trace-step-tone': s.tone, style: { display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: 8, alignItems: 'start', padding: '6px 8px', borderRadius: 7, border: `1px solid ${LINE}`, background: trToneBg(s.tone) } },
                      h('span', { style: { width: 17, height: 17, borderRadius: 9, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 9.5, fontWeight: 700, color: trToneColor(s.tone), border: `1px solid ${trToneColor(s.tone)}` } }, String(i + 1)),
                      h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 } },
                        h('span', { style: { fontSize: 10.5, fontWeight: 700, color: trToneColor(s.tone) } }, s.title),
                        h('span', { 'data-trace-step-text': 'true', style: { fontSize: 10.5, color: INK, lineHeight: 1.65, wordBreak: 'break-word' } }, s.text))))) : null,
                  trPlain.whyNot.length ? h('div', { 'data-trace-why-not': 'true', style: { display: 'flex', flexDirection: 'column', gap: 2 } },
                    h('span', { style: { fontSize: 10, fontWeight: 700, color: MUTED } }, t('cockpit.yuanxi.trace.plain.whyNot')),
                    trPlain.whyNot.map((line, i) => h('div', { key: `why-not-${i}`, style: { fontSize: 10.5, color: INK, lineHeight: 1.65, wordBreak: 'break-word' } }, `· ${line}`))) : null,
                  trPlain.evidenceNote ? h('div', { 'data-trace-evidence-note': 'true', style: { display: 'flex', flexDirection: 'column', gap: 2 } },
                    h('span', { style: { fontSize: 10, fontWeight: 700, color: MUTED } }, t('cockpit.yuanxi.trace.plain.evidenceNote')),
                    h('span', { style: { fontSize: 10, color: MUTED, lineHeight: 1.65, wordBreak: 'break-word' } }, trPlain.evidenceNote)) : null,
                  trPlain.attributionNote ? h('div', { 'data-trace-attribution-note': 'true', style: { fontSize: 10, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, trPlain.attributionNote) : null,
                  trPlain.glossary.length ? h('div', { 'data-trace-glossary-list': 'true', style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
                    h('span', { style: { fontSize: 9.5, color: MUTED } }, t('cockpit.yuanxi.trace.plain.glossary')),
                    trPlain.glossary.map((g) => h('span', { key: `glossary-${g.key}`, 'data-trace-glossary': g.key, title: `${g.plain}${g.technical ? ` · ${g.technical}` : ''}`, style: { fontSize: 9.5, padding: '2px 7px', borderRadius: 999, border: `1px dashed ${LINE}`, color: BRAND, cursor: 'help', whiteSpace: 'nowrap' } }, g.label || g.key))) : null,
                  h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, trPlain.source === 'backend' ? t('cockpit.yuanxi.trace.plain.sourceBackend') : t('cockpit.yuanxi.trace.plain.sourceFallback')),
                  h('div', { 'data-trace-no-attention': 'true', style: { fontSize: 10, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, t('cockpit.yuanxi.trace.noAttention')),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                    h('button', { type: 'button', 'data-trace-tech-toggle': 'true', onClick: () => setTraceTechOpen((v) => !v), style: { appearance: 'none', cursor: 'pointer', fontSize: 10, fontWeight: 600, padding: '4px 10px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK } }, traceTechOpen ? t('cockpit.yuanxi.trace.plain.techHide') : t('cockpit.yuanxi.trace.plain.techShow')))) : null,
                traceTechOpen ? h('div', { 'data-trace-tech': 'true', style: { display: 'flex', flexDirection: 'column', gap: 6, borderTop: `1px dashed ${LINE}`, paddingTop: 7 } },
                  h('div', { 'data-trace-stages': 'true', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 8, alignItems: 'start' } }, trStages.map(trStageEl)),
                  h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                    h('button', { type: 'button', 'data-trace-json-toggle': 'true', onClick: () => setTraceExpanded((v) => !v), style: { appearance: 'none', cursor: 'pointer', fontSize: 10, fontWeight: 600, padding: '3px 9px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK } }, traceExpanded ? t('cockpit.yuanxi.trace.collapseJson') : t('cockpit.yuanxi.trace.expandJson')),
                    h('span', { style: { fontSize: 9.5, color: MUTED } }, t('cockpit.yuanxi.trace.jsonNote'))),
                  traceExpanded ? h('pre', { 'data-trace-json': 'true', style: { margin: 0, padding: '8px 9px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'rgba(127,127,127,0.08)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 9.5, lineHeight: 1.55, color: INK, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 280, overflowY: 'auto' } }, trSafeJson(trChain)) : null) : null)
            : null,
          trRecent.length
            ? h('div', { 'data-trace-ring': 'true', style: { borderTop: `1px dashed ${LINE}`, paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 5 } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('span', { style: { fontSize: 11, fontWeight: 650, color: INK } }, t('cockpit.yuanxi.trace.recent')),
                  h('span', { style: { fontSize: 9.5, color: MUTED } }, trTpl(t('cockpit.yuanxi.trace.ringNote'), { shown: trRecentShown.length, total: trRecent.length, max: trRingMax, limit: trLimit })),
                  trRecent.length > 20
                    ? h('button', { type: 'button', 'data-trace-show-all': 'true', onClick: () => setTraceShowAll((v) => !v), style: { appearance: 'none', cursor: 'pointer', fontSize: 9.5, padding: '2px 8px', borderRadius: 999, border: `1px solid ${LINE}`, background: 'transparent', color: MUTED } }, trTpl(t(traceShowAll ? 'cockpit.yuanxi.trace.showLess' : 'cockpit.yuanxi.trace.showAll'), { n: trRecent.length }))
                    : null),
                h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } }, trRecentShown.map(trRecentRow)),
                h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55 } }, t('cockpit.yuanxi.trace.pickHint')))
            : (trChain ? h('div', { style: { fontSize: 10, color: MUTED, borderTop: `1px dashed ${LINE}`, paddingTop: 7 } }, t('cockpit.yuanxi.trace.noRecent')) : null),
          (Array.isArray(trRaw?.errors) && trRaw.errors.length)
            ? h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, `${trEn ? 'source notes' : '数据源提示'}: ${trRaw.errors.slice(0, 3).map((x) => yxText(x, '')).filter(Boolean).join(' · ')}`)
            : null)

        // ---- YUANSHI-ONE single-model dashboard --------------------------------
        // Only ONE model is presented; the legacy multi-model cards (unified /
        // macro training room / model version lists / manual access rollback) are
        // no longer rendered on the 元始 page. Their underlying data/apis stay for
        // compatibility/audit, but the operator only sees ONE.
        const oneOn = !one || one.enabled !== false
        const oneMetrics = one?.active?.metrics || {}
        const oneTrial = one?.active?.trial?.trial === true
        const oneGate = one?.training?.lastGate || null
        const oneRounds = Array.isArray(one?.evolution) ? one.evolution.slice(-6).reverse() : []
        const oneCfg = one?.config || {}
        const oneBtn = (label, action, body, primary = false) => h('button', { type: 'button', 'data-one-action': action, disabled: Boolean(oneBusy), onClick: () => { void oneAct(action, body) }, style: { cursor: 'pointer', fontSize: 10, fontWeight: 650, padding: '4px 11px', borderRadius: 6, color: primary ? '#fff' : INK, background: primary ? BRAND : 'transparent', border: `1px solid ${BRAND}`, opacity: oneBusy ? 0.55 : 1 } }, oneBusy === action ? '处理中…' : label)
        const oneEvery = m => { const n = Number(m); if (!Number.isFinite(n) || n <= 0) return '—'; return n >= 1440 && n % 1440 === 0 ? `${n / 1440} 天` : n >= 60 ? `${(n / 60).toFixed(1)} 小时` : `${n} 分钟` }
        const onePct = v => (Number.isFinite(Number(v)) && v != null ? `${(Number(v) * 100).toFixed(2)}%` : '—')
        const oneNum = (v, d = 2) => (Number.isFinite(Number(v)) && v != null ? Number(v).toFixed(d) : '—')
        const oneCard = h('div', { 'data-yuanxi-one-card': 'true', style: { ...cardStyle, border: `1px solid ${BRAND}`, gap: 9 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 14, fontWeight: 750, color: INK } }, '◆ YUANSHI-ONE · 单一全市场持续进化模型'),
            chip('唯一模型', BRAND, true), chip('434 维 ALL', BRAND, true), chip('GPU 持续训练', WARN, true),
            oneTrial ? chip('TRIAL 试验上线 · 未过门控', WARN, true) : null,
            chip(one?.running ? '持续进化运行中' : (one?.state === 'disabled' ? '已暂停' : '未启动'), one?.running ? DOWN : WARN, true),
            one?.pid ? h('span', { style: { fontSize: 9.5, color: MUTED } }, `pid ${one.pid}`) : null,
            h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } },
              oneOn ? oneBtn(one?.running ? '暂停持续进化' : '启动持续进化', one?.running ? 'stop' : 'start', {}, !one?.running) : oneBtn('启动持续进化', 'start', {}),
              oneBtn('立即训练一轮（GPU）', 'train-now', {}),
              oneBtn('回滚上一版', 'rollback', {}))),
          h('div', { 'data-one-explain': 'true', style: { fontSize: 11, color: INK, lineHeight: 1.75, wordBreak: 'break-word', padding: '7px 9px', borderRadius: 8, background: 'rgba(127,127,127,0.06)' } },
            h('b', null, '模型说明：'), ' YUANSHI-ONE 持续学习全市场数据：价量盘口、资金流、主要市场（美元、美债、原油、黄金、股指、商品）、事件、情绪与成交反馈，共 434 个输入。系统每 30–60 秒把数据整理成观察记录，持有期结束后才把结果作为标签（按时间顺序切分，避免使用未来数据）。模型每隔一段时间在 GPU 上小步再训练，用最近留出窗口评估；评估通过才自动上线，未通过则保留旧模型，可回滚。运行时间越长数据越多；模型是否变强以滚动评估为准，不保证盈利。'),
          h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, one?.note ?? '单一模型：FullMarketNetV3 ALL（434 = 全市场 v2 361 + 证据 73，含 attention / 中国术数 / 全球宏观 / 事件 / 经验 / 成交反馈）；核心设计（证据先行、风险闸门、单写者/tick、纸面优先、人工最终否决、经典策略层）保留。'),
          oneMsg ? h('div', { role: 'status', style: { fontSize: 10.5, color: oneMsg.startsWith('失败') ? UP : DOWN } }, oneMsg) : null,
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(128px, 1fr))', gap: 6 } },
            [['当前模型版本', `${one?.modelVersion ?? '—'}${oneTrial ? ' · TRIAL' : ''}`], ['输入维度', `${one?.modelInputDim ?? 434}（${one?.factorGroups?.length ?? 15} 组 / ${one?.factorCategories?.length ?? 10} 大类）`], ['候选 holdout 准确率（非实盘）', onePct(oneMetrics.overallAcc)], ['高置信准确率（holdout）', onePct(oneMetrics.highConfAcc)], ['净收益均值', oneMetrics.netMean != null ? `${(Number(oneMetrics.netMean) * 100).toFixed(3)}%` : '—'], ['阈值', one?.active?.threshold ?? one?.threshold ?? '—'], ['观察样本', mInt ? mInt(one?.collector?.observations ?? 0) : String(one?.collector?.observations ?? 0)], ['最后采集', yxTime(one?.collector?.lastCollectAt)], ['采集因子', one?.collector?.factorCount ?? '—'], ['训练状态', one?.training?.state ?? '—'], ['最近训练', yxTime(one?.training?.lastTrainAt)], ['下次训练', yxTime(one?.training?.nextTrainAt)]].map(([k, v]) => h('div', { key: k, style: { border: `1px solid ${LINE}`, borderRadius: 7, padding: '5px 7px', display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
              h('span', { style: { fontSize: 8.5, color: MUTED } }, k), h('span', { title: String(v), style: { fontSize: 10.5, fontWeight: 650, color: INK, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, v)))),
          h('div', { 'data-one-factors': 'true', style: { display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' } },
            h('span', { style: { fontSize: 9.5, color: MUTED } }, `模型输入 ${one?.modelInputDim ?? 434} 维：`),
            (one?.factorGroups ?? []).map(g => h('span', { key: g.id, title: g.label, style: { fontSize: 9, padding: '1px 6px', borderRadius: 999, border: `1px solid ${LINE}`, color: MUTED } }, `${g.id} ${g.dims}`))),
          h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } }, `算子/搜索空间：${one?.operatorSpace?.note ?? ''} ${one?.operatorSpace?.searchSpace ?? ''}`),
          h('div', { 'data-one-sources': 'true', style: { display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' } },
            h('span', { style: { fontSize: 9.5, color: MUTED } }, '数据源（主/备/补，不重复拉全量）：'),
            (one?.dataSources ?? []).map(s => h('span', { key: s.id, title: s.note, style: { fontSize: 9, padding: '1px 6px', borderRadius: 999, border: `1px solid ${s.role === 'primary' ? BRAND : LINE}`, color: s.role === 'primary' ? BRAND : MUTED } }, `${s.id}·${s.role === 'primary' ? '主' : s.role === 'backup' ? '备' : s.role === 'supplement' ? '补' : '本地'}`))),
          h('div', { 'data-one-live': 'true', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } }, `7 天 live loop：${one?.liveLoop ? `${one.liveLoop.running ? '运行中' : '未运行'} · 模型 ${one.liveLoop.modelVersion ?? '—'} · lastTick ${yxTime(one.liveLoop.lastTickAt)}${one.liveLoop.lastError ? ' · 错误 ' + one.liveLoop.lastError : ''}` : '—'} · 采集源状态：${(one?.collector?.sources || []).map(s => `${s.id}:${s.ok ? 'ok' : 'fail'}${s.stale ? '(stale)' : ''}`).join(' · ') || '仅本地快照/宏观缓存'}`),
          h('div', { 'data-one-actions': 'true', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } }, `自动评估/落地：默认开启（autoPromote=${oneCfg.autoPromote !== false ? 'on' : 'off'}，autoDeploy=${oneCfg.autoDeploy !== false ? 'on' : 'off'}）· 每 ${oneEvery(oneCfg.trainEveryMin ?? 30)}（${oneCfg.trainEveryMin ?? 30} 分钟）全量训练一次 · 每 ${Math.round((oneCfg.collectMs ?? 30000) / 1000)} 秒采集；候选只在隔离目录训练，过门（准确率/高置信/净收益/基线差距）才自动落地并保留回滚。`),
          h('div', { 'data-one-schedule': 'true', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } }, `训练节奏：每 ${oneEvery(oneCfg.trainEveryMin ?? 30)}（${oneCfg.trainEveryMin ?? 30} 分钟）· 上次训练 ${yxTime(one?.training?.lastTrainAt)} · 下次训练 ${yxTime(one?.training?.nextTrainAt)} · 暂停/重启/自动恢复不重置已排定窗口（“立即训练一轮”除外）`),
          one?.training?.lastError ? h('div', { style: { fontSize: 10, color: UP } }, `最近错误：${one.training.lastError}`) : null,
          oneTrial ? h('div', { 'data-one-trial-state': 'true', style: { fontSize: 9.8, color: WARN, lineHeight: 1.6 } }, `当前 active ${one?.active?.version ?? '—'} 是试验上线（trial，未过门控）；自 ${yxTime(one?.active?.activatedAt)} 起观察，4h 内不会被下一次 trial 覆盖，到期仍无到期 outcomes/确认证据自动回滚到安全 baseline ${one?.active?.trial?.baseline?.version ?? one?.active?.previousActive?.version ?? '—'}。实盘只交易 ${oneCfg?.timeframe ?? '12h'} 周期；候选 holdout 指标不代表实盘表现。`) : null,
          oneGate ? h('div', { 'data-one-gate': oneGate.passed ? 'passed' : 'rejected', style: { fontSize: 10, color: oneGate.passed ? DOWN : WARN, lineHeight: 1.6 } }, `最近候选门控：${oneGate.passed ? '通过' : '未通过'}${oneGate.reasons?.length ? ' · ' + oneGate.reasons.join('；') : ''}${oneTrial ? `（当前 active 仍为 trial ${one?.active?.version ?? ''}，此门控不是当前 active 的门控）` : ''}`) : null,
          oneRounds.length ? h('div', { 'data-one-evolution': 'true', style: { borderTop: `1px dashed ${LINE}`, paddingTop: 7, display: 'flex', flexDirection: 'column', gap: 4 } },
            h('span', { style: { fontSize: 10.5, fontWeight: 650, color: INK } }, '自动进化记录（最近）'),
            oneRounds.map((r, i) => h('div', { key: `one-round-${i}`, style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55, display: 'flex', gap: 6, flexWrap: 'wrap' } },
              h('span', { style: { color: r.accepted && r.gate?.passed === true && r.promotion !== 'trial' && r.trial == null ? DOWN : r.accepted ? WARN : WARN, fontWeight: 650 } }, `${r.accepted ? (r.gate?.passed === true && r.promotion !== 'trial' && r.trial == null ? '门控通过并落地' : '试验上线（未过门控）') : '已拒绝'}`),
              h('span', null, `R${r.round} ${r.versionBefore ?? '—'} → ${r.versionAfter ?? '—'}`),
              h('span', null, `acc ${onePct(r.metrics?.overallAcc)} · hc ${onePct(r.metrics?.highConfAcc)} · net ${r.metrics?.netMean != null ? (Number(r.metrics.netMean) * 100).toFixed(3) + '%' : '—'}`),
              h('span', null, yxTime(r.at)),
              r.accepted ? (() => { const d = r.deploy || r.trialDeploy; return d ? h('span', { style: { color: d.deployed ? (r.gate?.passed === true && r.promotion !== 'trial' ? DOWN : WARN) : WARN } }, d.deployed ? `${r.promotion === 'trial' || r.gate?.passed === false ? '试验上线' : '自动落地'}${d.pid ? ' pid ' + d.pid : ''}` : `落地失败，已回滚 ${d.rolledBackTo ?? ''}`) : null })() : null,
              !r.accepted && r.gate?.reasons?.length ? h('span', { title: r.gate.reasons.join('；') }, `· ${r.gate.reasons[0]}`) : null))) : h('div', { style: { fontSize: 9.5, color: MUTED } }, '尚无自动进化记录；首次采集/训练后这里会出现每轮结果（过门才落地）。'))

        body = h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 } },
        oneCard, statusCard, runBanner, decisionTraceCard, runCard, configCard, forecastCard, accessConfirm)
      } else if (view === 'market') {
        body = h('div', { style: { flex: 1, minHeight: 0, height: '100%', overflow: 'hidden' } },
          h(marketPanel, { t: marketT, locale }))
      } else if (view === 'quant') {
        body = h('div', { style: { flex: 1, minHeight: 0, height: '100%', overflow: 'hidden' } },
          h(quantPanel, { t: quantT, locale }))
      } else if (narrow) {
        // 窄屏：上下分屏（复用 split 作纵向比例），标签页可切单屏。
        body = h('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
          h('div', { style: { flex: `0 0 ${split}%`, minHeight: 0, overflow: 'hidden', borderBottom: `1px solid ${LINE}` } },
            h(marketPanel, { t: marketT, locale })),
          h('div', { style: { flex: 1, minHeight: 0, overflow: 'hidden' } },
            h(quantPanel, { t: quantT, locale })),
        )
      } else {
        body = h('div', {
          ref: bodyRef,
          style: { flex: 1, minHeight: 0, display: 'flex', overflow: 'hidden' },
        },
          h('div', { style: { width: `${split}%`, minWidth: 0, height: '100%', overflow: 'hidden', borderRight: `1px solid ${LINE}` } },
            h(marketPanel, { t: marketT, locale })),
          h('div', {
            onMouseDown: () => setDragging(true),
            title: t('cockpit.hint'),
            style: {
              width: 5, cursor: 'col-resize', flexShrink: 0,
              background: dragging ? BRAND : 'transparent',
              borderLeft: `1px solid ${LINE}`, borderRight: `1px solid ${LINE}`,
            },
          }),
          h('div', { style: { flex: 1, minWidth: 0, height: '100%', overflow: 'hidden' } },
            h(quantPanel, { t: quantT, locale })),
        )
      }

      const signals = status?.signals ?? []
      const signalStrip = view === 'cockpit' && signals.length
        ? h('div', {
          style: {
            display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
            padding: '4px 12px', borderBottom: `1px solid ${LINE}`,
            fontSize: 10.5, color: MUTED,
          },
        },
          h('span', { style: { fontWeight: 600, flexShrink: 0 } }, t('cockpit.signals')),
          signals.map((s) => h('span', {
            key: s.key,
            style: {
              color: s.direction === 'long' ? UP : DOWN,
              fontVariantNumeric: 'tabular-nums', fontWeight: 600,
            },
          }, `${s.direction === 'long' ? '▲' : '▼'} ${s.label}${s.conviction != null ? ` ${Math.round(s.conviction * 100)}%` : ''}`)),
        )
        : null

      // Top strip inside the panel body (left aligned): Star / community /
      // sponsor / download. One line at rest; sponsor and community open their
      // details on click, so nothing covers the tape while watching it.
      // macOS 的窗口交通灯压在左上角，关于入口如果左对齐会被盖住。
      // 右对齐后与窗口控制区解耦，窄屏也只会往右自适应，不改变原有入口顺序。
      const aboutBar = h('div', {
        style: {
          display: 'flex', alignItems: 'center', justifyContent: 'flex-end',
          padding: '3px 14px 3px 88px',
          minHeight: 26, flexShrink: 0, borderBottom: `1px solid ${LINE}`,
        },
      }, h(AboutLinks, { t }))

      return h(PanelBoundary, null, h('div', {
        ref: shellRef,
        style: { display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' },
      },
        aboutBar,
        header,
        signalStrip,
        body))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        try {
          ctx.locale.register(NS, { zh: flattenKeys(ZH), en: flattenKeys(EN) })
        } catch (error) {
          console.warn(`[${NS}] locale namespace taken, mounting without it`, error)
        }
        const t = ctx.locale.bind(NS)
        const initialLocale = typeof navigator !== 'undefined' && navigator.language?.startsWith('en') ? 'en' : 'zh'
        // Both panels already register these namespaces in their own apply (which
        // the bundle runs before this one), so binding here reuses their strings.
        const marketT = ctx.locale.bind('d01-suite-markets')
        const quantT = ctx.locale.bind('d01-suite-quant')

        // The sidebar entry can be switched off (someone at your desk should not
        // have to see it). The ¥/$ chip asks for a reveal, clicks the row and
        // lets it disappear again, so hiding the entry never locks you out.
        const registerEntry = () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 10,
          priority: -1,
          label: () => t('panel.name'),
          locale: NS,
        }, PanelIcon)
        let entryDispose = null
        let revealTimer = null
        const syncEntry = () => {
          let show = true
          try { show = readPref().sidebar !== false } catch { /* private mode */ }
          if (show && !entryDispose) { try { entryDispose = registerEntry() } catch { entryDispose = null } }
          else if (!show && entryDispose) { try { entryDispose() } catch { /* already gone */ } entryDispose = null }
        }
        const revealEntry = () => {
          if (!entryDispose) { try { entryDispose = registerEntry() } catch { entryDispose = null } }
          if (revealTimer) clearTimeout(revealTimer)
          revealTimer = setTimeout(() => { syncEntry() }, 2600)
        }
        try {
          ctx.slots.inject('sidebar.panellist', () => {
            syncEntry()
            try {
              window.addEventListener('d01:prefs', syncEntry)
              window.addEventListener('storage', syncEntry)
              window.addEventListener('d01:reveal', revealEntry)
            } catch { /* no window */ }
            return () => {
              try {
                window.removeEventListener('d01:prefs', syncEntry)
                window.removeEventListener('storage', syncEntry)
                window.removeEventListener('d01:reveal', revealEntry)
              } catch { /* no window */ }
              if (revealTimer) clearTimeout(revealTimer)
              if (entryDispose) { try { entryDispose() } catch { /* already gone */ } entryDispose = null }
            }
          })
        } catch { /* host without sidebar */ }

        // Bottom-left shortcut, right beside the Settings icon at the sidebar
        // foot: one tap walks straight into the cockpit from any page. Lives in
        // the sidebar footer list so it never overlays content, and only when the
        // user keeps it on in the plugin card.
        try {
          // `layout` is declared in the module-level inject list, so the typed
          // accessor needs no ctx.inject() wrapper. Bind the method at setup.
          let openPanel
          try {
            // 可选注入 layout；回调首参是子 ctx，硬依赖会拖垮整个插件挂载。
            ctx.inject(['layout'], (injected) => {
              const service = injected?.layout
              if (service?.selectPanel) openPanel = (id) => service.selectPanel(id)
            })
          } catch (error) { console.warn('[d01] layout unavailable', error) }
          // Overlay content is passive by default; the chip re-enables pointer
          // events on itself so it stays clickable above the sidebar foot.
          ctx.slots.inject('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay',
            id: `${NS}.money`,
            order: 5,
            inject: () => ({ t, openPanel }),
          }, D01Launcher))
        } catch { /* host without the overlay seat */ }

        // Plugin card: the plugin manager projects one card for a plugin that
        // ships a browser half, plus a section on the detail page. Pointing both
        // at AboutCard puts Star / community / sponsor where the user installs
        // or updates D-01. Wrapped because older hosts lack these slots.
        try {
          ctx.inject(['settingsScope'], (scoped) => {
            scoped.slots.inject('settings.plugin.item', () => scoped.slots.register({
              name: 'settings.plugin.item',
              key: 'd01-suite',
              locale: NS,
              inject: () => ({ t }),
            }, () => h(AboutCard, { t, strict: false })))
          })
        } catch { /* host without the plugin-card seat */ }
        // Plugin page: a collapsible settings block above the component list.
        // `plugins.bundle.config` is keyed by bundle name and the host only draws
        // the section when a registration exists for that key, so this cannot
        // leak onto other plugins.
        try {
          ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
            name: 'plugins.bundle.config',
            key: 'd01-suite',
            locale: NS,
            order: 10,
            inject: () => ({ t }),
          }, BundleSettings))
        } catch { /* host without the bundle-config seat */ }

        // The card deliberately lives ONLY on the keyed settings seat
        // (`settings.plugin.item`). The detail-page section is a single shared
        // region that every plugin writes into, and the host does not tell a
        // section which plugin it is drawing for, so anything mounted there
        // leaks onto other plugins' pages. The keyed seat cannot leak.

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          priority: -1,
          locale: NS,
          inject: () => ({
            t,
            locale: initialLocale,
            marketT,
            quantT,
            marketPanel: markets.panel,
            quantPanel: quant.panel,
          }),
        }, Cockpit))
      },
    }
  },
})
