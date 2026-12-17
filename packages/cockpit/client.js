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
      'cockpit.yuanxi.models': '模型版本',
      'cockpit.yuanxi.models.empty': '暂无模型版本',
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
      'cockpit.yuanxi.training': '提交中…',
      'cockpit.yuanxi.job.status': '状态',
      'cockpit.yuanxi.job.time': '时间',
      'cockpit.yuanxi.job.result': '结果',
      'cockpit.yuanxi.coverage': '覆盖标的',
      'cockpit.yuanxi.keys': '全部标的',
      'cockpit.yuanxi.lastRefresh': '最近刷新',
      'cockpit.yuanxi.lastRefreshSaved': '保存',
      'cockpit.yuanxi.lastRefreshFailed': '失败',
      'cockpit.yuanxi.refreshErrors': '刷新错误',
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
      'cockpit.yuanxi.models': 'Model versions',
      'cockpit.yuanxi.models.empty': 'No model versions yet',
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
      'cockpit.yuanxi.training': 'Starting…',
      'cockpit.yuanxi.job.status': 'Status',
      'cockpit.yuanxi.job.time': 'Time',
      'cockpit.yuanxi.job.result': 'Result',
      'cockpit.yuanxi.coverage': 'Coverage',
      'cockpit.yuanxi.keys': 'Configured keys',
      'cockpit.yuanxi.lastRefresh': 'Last refresh',
      'cockpit.yuanxi.lastRefreshSaved': 'saved',
      'cockpit.yuanxi.lastRefreshFailed': 'failed',
      'cockpit.yuanxi.refreshErrors': 'Refresh errors',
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
      const [dragging, setDragging] = useState(false)
      const [narrow, setNarrow] = useState(false)
      const [uiConfig, setUiConfig] = useState(null)
      const bodyRef = useRef(null)
      const shellRef = useRef(null)
      const yxDraftRef = useRef(null)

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
        window.addEventListener('d01:prefs', sync)
        window.addEventListener('d01:view', onView)
        return () => {
          window.removeEventListener('d01:prefs', sync)
          window.removeEventListener('d01:view', onView)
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
          const signature = `${cfg.baseUrl ?? ''}|${cfg.stalePolicy ?? ''}`
          // 只有服务端配置真的变了才覆盖草稿；15s 轮询不会打断正在输入/选择的用户。
          if (yxDraftRef.current !== signature) {
            yxDraftRef.current = signature
            setYxBaseUrl(cfg.baseUrl == null ? '' : String(cfg.baseUrl))
            setYxStalePolicy(cfg.stalePolicy === 'hold' ? 'hold' : 'flatten')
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
        // 元始是新增的独立模型面板：旧版「极简/自定义」菜单设置页只枚举了原来的
        // 5 个视图，因此这里始终放行，避免切到极简/自定义后没有入口。
        if (key === 'yuanxi') return true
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
        const models = Array.isArray(yuanxi?.models) ? yuanxi.models : []
        const jobs = Array.isArray(yuanxi?.jobs) ? yuanxi.jobs : []
        const enabled = cfg.enabled === true
        const healthy = svc.ok === true
        const mode = cfg.mode === 'advisory' ? 'advisory' : 'primary'
        const activeModel = models.find((m) => m?.status === 'active') ?? null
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
          if (f?.error != null || status === 'error' || status === 'failed') return { key: 'error', label: t('cockpit.yuanxi.statusError'), color: UP }
          if (f?.late === true || status === 'late' || reason === 'late') return { key: 'late', label: t('cockpit.yuanxi.statusLate'), color: WARN }
          if (f?.upcoming === true || status === 'upcoming' || reason === 'upcoming' || reason === 'not_active') return { key: 'upcoming', label: t('cockpit.yuanxi.statusUpcoming'), color: BRAND }
          if (reason === 'no_forecast') return { key: 'none', label: t('cockpit.yuanxi.statusNone'), color: MUTED }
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

        const forecastCard = h('div', { style: cardStyle },
          sectionTitle(t('cockpit.yuanxi.forecasts'), h('span', { style: { fontSize: 10, color: MUTED } }, String(forecasts.filter(rowHasData).length))),
          forecasts.length && hasForecastData
            ? h('div', { style: { overflowX: 'auto' } },
              h('table', { style: { width: '100%', minWidth: 940, borderCollapse: 'collapse', fontVariantNumeric: 'tabular-nums' } },
                h('thead', null, h('tr', null,
                  th(t('cockpit.yuanxi.col.symbol')), th(t('cockpit.yuanxi.col.direction')), th(t('cockpit.yuanxi.col.size')),
                  th(t('cockpit.yuanxi.col.net')), th(t('cockpit.yuanxi.col.up')), th(t('cockpit.yuanxi.col.down')),
                  th(t('cockpit.yuanxi.col.entry')), th(t('cockpit.yuanxi.col.valid')), th(t('cockpit.yuanxi.col.age')),
                  th(t('cockpit.yuanxi.col.model')), th(t('cockpit.yuanxi.col.status')))),
                h('tbody', null, forecasts.map((f, index) => {
                  const state = forecastState(f)
                  const dirRaw = typeof f?.direction === 'string' ? f.direction.toLowerCase() : f?.direction
                  const ageMin = f?.ageMin != null && Number.isFinite(Number(f.ageMin))
                    ? Number(f.ageMin)
                    : (Number.isFinite(yxEpoch(f?.madeAt)) ? (nowMs - yxEpoch(f?.madeAt)) / 60000 : null)
                  const labelText = yxText(f?.label || f?.key)
                  const keyText = yxText(f?.key)
                  const reasonText = [f?.reason, f?.error].filter((v) => v != null && v !== '').map((v) => yxDetail(v)).join(' · ')
                  const netNumber = Number(f?.net)
                  const statusCell = h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 3, whiteSpace: 'normal' } },
                    h('span', { style: { ...chipStyle(state.color, true), background: 'transparent' }, title: reasonText || undefined }, state.label),
                    reasonText && state.key === 'error'
                      ? h('div', { style: { fontSize: 9.5, color: MUTED, maxWidth: 160, wordBreak: 'break-word' } }, reasonText)
                      : null)
                  return h('tr', { key: `${keyText}-${index}` },
                    td(h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1 } },
                      h('span', { style: { fontWeight: 600 } }, labelText),
                      labelText !== keyText ? h('span', { style: { fontSize: 9.5, color: MUTED } }, keyText) : null)),
                    td(h('span', { style: { color: dirColor(dirRaw), fontWeight: 650 } }, dirText(dirRaw))),
                    td(fmtSize(f?.size)),
                    td(h('span', { style: { color: netNumber > 0 ? UP : netNumber < 0 ? DOWN : MUTED, fontWeight: 600 } }, fmtReturn(f?.net))),
                    td(h('span', { style: { color: UP } }, fmtReturn(f?.up))),
                    td(h('span', { style: { color: DOWN } }, fmtReturn(f?.down))),
                    td(yxTime(f?.entryMs)),
                    td(yxTime(f?.validUntilMs)),
                    td(fmtAge(ageMin)),
                    td(yxText(f?.modelVersion ?? f?.model)),
                    td(statusCell, { whiteSpace: 'normal' }),
                  )
                }))),
            )
            : h('div', { style: { fontSize: 11, color: MUTED, padding: '8px 0' } }, t('cockpit.yuanxi.forecasts.empty')))

        const modelCard = h('div', { style: cardStyle },
          sectionTitle(t('cockpit.yuanxi.models'), h('span', { style: { fontSize: 10, color: MUTED } }, String(models.length))),
          models.length
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              models.map((m, index) => {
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
                  h('span', { style: { fontSize: 10.5, color: MUTED } }, `${t('cockpit.yuanxi.parent')} ${yxText(m?.parent ?? m?.parentVersion ?? m?.parent_version)}`),
                  h('span', { style: { fontSize: 10.5, color: MUTED } }, `${t('cockpit.yuanxi.created')} ${yxTime(m?.created_at ?? m?.createdAt ?? m?.created)}`),
                  h('span', { title: m?.gate != null ? yxDetail(m.gate) : undefined, style: { fontSize: 10.5, color: gate.passed === false ? WARN : MUTED } }, gateInfo),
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
              }))
            : h('div', { style: { fontSize: 11, color: MUTED, padding: '4px 0' } }, t('cockpit.yuanxi.models.empty')))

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

        body = h('div', { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 14 } },
          statusCard, configCard, forecastCard, modelCard, jobsCard)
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
