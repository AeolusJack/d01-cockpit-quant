/**
 * D-01 quant - browser half.
 *
 * One sidebar entry ("D-01 quant") and one panel built around a single question:
 * should the machine be running right now, and if it is, what is it doing?
 *
 * Layout
 * - Run card: state pill, goals (profit / loss / hours / trades), venue chips,
 *   a start button; while running it turns into equity + progress-to-goal bars
 *   and a two-step stop button.
 * - Account card: equity, this-run P&L, realised vs open, peak, drawdown, win
 *   rate, profit factor, open positions.
 * - Review card: written when a run stops: what happened per regime and what
 *   to change next run.
 * - Signal table, execution trace, strategy library, backtest.
 *
 * Every number comes from this plugin's own Host routes (/d01/api/*).
 */
window.__ModuleLoader__.load({
  id: '@local/d01-quant',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React
    const h = React.createElement

    const PANEL_ID = 'd01-quant'
    // Namespace is bundle-scoped on purpose: a leftover single-package install of
    // the same panel may already own the plain name, and a failed register would
    // leave every label rendering as a raw key.
    const NS = 'd01-suite-quant'
    const PREFS_KEY = 'd01-suite.prefs'
    const API = '/d01/api'

    const UP = '#e5484d'
    const DOWN = '#30a46c'
    const FLAT = '#8b8d98'
    const LINE = 'var(--dsw-alias-border-l1)'
    const INK = 'var(--dsw-alias-label-primary)'
    const MUTED = 'var(--dsw-alias-label-secondary)'
    const BRAND = 'var(--dsw-alias-brand-primary)'
    const WARN = 'var(--dsw-alias-state-warn-primary, #d9a636)'

    const pctColor = value => (value == null ? MUTED : value > 0 ? UP : value < 0 ? DOWN : MUTED)
    const fmtPct = value => (value == null || Number.isNaN(value) ? '—' : `${value > 0 ? '+' : ''}${Number(value).toFixed(2)}%`)
    const fmtPrice = value => {
      if (value == null || Number.isNaN(value)) return '—'
      if (Math.abs(value) >= 1000) return Number(value).toFixed(1)
      if (Math.abs(value) >= 10) return Number(value).toFixed(2)
      if (Math.abs(value) >= 1) return Number(value).toFixed(3)
      return Number(value).toFixed(5)
    }
    // Small amounts keep two decimals: a 7.39 USDT live balance must not read "7".
    const fmtMoney = value => (value == null
      ? '—'
      : Number(value).toLocaleString('en-US', {
        minimumFractionDigits: Math.abs(Number(value)) < 1000 ? 2 : 0,
        maximumFractionDigits: Math.abs(Number(value)) < 1000 ? 2 : 0,
      }))
    // 时间工具：ISO 字符串 / epoch 秒 / epoch 毫秒 都能读；时间显示统一 24h HH:mm:ss（本地时区）。
    const toMs = value => {
      if (value == null || value === '') return null
      if (typeof value === 'number' && Number.isFinite(value)) return value > 0 && value < 1e12 ? value * 1000 : value
      const n = Date.parse(String(value))
      return Number.isFinite(n) ? n : null
    }
    const fmtCount = value => (value == null || !Number.isFinite(Number(value)) ? '—' : Math.round(Number(value)).toLocaleString('en-US'))
    const pad2 = value => String(Math.max(0, Math.floor(value))).padStart(2, '0')
    const fmtClock = ms => {
      const n = toMs(ms)
      if (n == null) return '—'
      const date = new Date(n)
      return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
    }
    const fmtElapsed = ms => {
      const n = Number(ms)
      if (!Number.isFinite(n) || n < 0) return '—'
      const total = Math.floor(n / 1000)
      return `${Math.floor(total / 3600)}h ${pad2(Math.floor((total % 3600) / 60))}m ${pad2(total % 60)}s`
    }

    function flattenKeys(source, prefix = '', target = {}) {
      for (const [key, value] of Object.entries(source ?? {})) {
        const path = prefix ? `${prefix}.${key}` : key
        if (value && typeof value === 'object' && !Array.isArray(value)) flattenKeys(value, path, target)
        else target[path] = value
      }
      return target
    }

    function fmtSize(bytes) {
      const n = Number(bytes) || 0
      if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
      if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
      if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`
      return `${n} B`
    }

    async function readJson(url, timeout = 20000) {
      let lastError = null
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeout) })
          if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
          return await response.json()
        } catch (error) {
          lastError = error
          const network = error?.name === 'TypeError' || error?.name === 'TimeoutError' || error?.name === 'AbortError'
          if (!network || attempt === 1) break
          await new Promise(resolve => setTimeout(resolve, 250))
        }
      }
      const network = lastError?.name === 'TypeError' || lastError?.name === 'TimeoutError' || lastError?.name === 'AbortError'
      if (network) throw new Error('连接 D-01 服务失败（DSH 可能正在重启或端口已变化），请刷新页面后重试。')
      throw lastError
    }

    // 一行「标签 / 数值」的等宽单元格：同一列的数字右对齐，方便竖着读。
function cell(label, value, color) {
  return h('span', { style: { display: 'flex', gap: 4, alignItems: 'baseline', minWidth: 0 } },
    h('span', { style: { color: MUTED, flex: '0 0 auto', fontSize: 9 } }, label),
    h('span', { style: { color: color ?? INK, marginLeft: 'auto', fontVariantNumeric: 'tabular-nums', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, value),
  )
}

function createStore(initial) {
      let state = initial
      const listeners = new Set()
      return {
        get: () => state,
        patch: (partial) => {
          state = { ...state, ...partial }
          for (const listener of listeners) listener()
        },
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      }
    }

    const store = createStore({
      locale: 'zh',
      session: null,
      snapshot: null,
      snapshotAt: null,
      execution: null,
      catalog: null,
      backtest: null,
      backtestKey: 'BTCUSDT',
      backtestBusy: false,
      venue: null,
      review: null,
      error: null,
      loading: true,
      confirmStop: false,
      actionBusy: null,
      config: null,
      settingsOpen: false,
      settingsModal: false,
      venueCheck: null,
      llmCheck: null,
      brainAudits: null,
      busy: null,
      form: { profit: 3, loss: 2, hours: 24, trades: 40 },
      view: 'desk',
      archive: null,
      archiveError: null,
      archiveDetail: null,
      archiveBusy: null,
      notes: null,
      notesError: null,
      notesQuery: '',
      notesTag: null,
      notesKind: null,
      notesDraft: { text: '', kind: 'insight', tags: '', symbol: '', actors: '' },
      notesBusy: null,
      notesEditing: null,
      notesConfirm: null,
      rules: null,
      rulesError: null,
      rulesTemplate: null,
      rulesDraftOpen: false,
      rulesDraft: { filename: 'my-strategy.mjs', code: '' },
      rulesBusy: null,
      rulesNote: null,
      rulesConfirm: null,
      exportResult: null,
      exportBusy: null,
      // importing a folder this plugin exported (same shape as the export)
      importDir: '',
      importInfo: null,
      importBusy: false,
      importNote: null,
      // extreme mode: boundaries other than time must not switch the machine off
      extreme: false,
      coachBefore: false,
      coach: null,
      coachBusy: null,
      coachError: null,
      coachOpen: false,
      notify: null,
      notifyBusy: null,
      notifyDraft: null,
      // 本金：手动输入还是跟交易所钱包，以及按历史习惯推导的默认参数
      capital: null,
      capitalBusy: null,
      defaults: null,
      defaultsBusy: null,
      defaultsNote: null,
      evolution: {
        tab: 'overview',
        environment: 'all',
        concept: null,
        conceptV2: null,
        thirdPerson: null,
        rawLog: null,
        conceptNode: null,
        growth: null,
        core: null,
        audit: null,
        auditRow: null,
        auditPatch: '',
        auditGroup: null,
        auditRows: null,
        riverDay: null,
        graph: null,
        metrics: null,
        experiences: null,
        lineage: null,
        river: null,
        trace: null,
        traceRun: null,
        node: null,
        neighbours: null,
        experience: null,
        similar: null,
        gaps: null,
        snapshots: null,
        scenario: null,
        counterfactual: null,
        range: 30,
        instrument: '',
        query: '',
        asOf: null,
        busy: false,
        error: null,
        note: null,
      },
    })

    async function loadNotes() {
      const current = store.get()
      const query = new URLSearchParams()
      if (current.notesQuery) query.set('q', current.notesQuery)
      if (current.notesTag) query.set('tag', current.notesTag)
      if (current.notesKind) query.set('kind', current.notesKind)
      query.set('limit', '200')
      try {
        const data = await readJson(`${API}/notes?${query.toString()}`)
        store.patch({ notes: data, notesError: null })
      } catch (error) {
        store.patch({ notesError: String(error?.message ?? error) })
      }
    }

    async function postJson(path, payload, timeout = 25000) {
      const response = await fetch(`${API}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=UTF-8', accept: 'application/json' },
        body: JSON.stringify(payload ?? {}),
        signal: AbortSignal.timeout(timeout),
      })
      const text = await response.text()
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = { error: text }
      }
      if (!response.ok) throw new Error(data?.error ?? `${response.status} ${response.statusText}`)
      return data
    }

    async function addNote() {
      const draft = store.get().notesDraft
      const text = String(draft.text ?? '').trim()
      if (!text) return
      store.patch({ notesBusy: 'add' })
      try {
        const tags = String(draft.tags ?? '').split(/[,，\s]+/).map(tag => tag.trim()).filter(Boolean)
        const actors = String(draft.actors ?? '').split(/[,，\s]+/).map(actor => actor.trim()).filter(Boolean)
        await postJson('notes/add', { text, kind: draft.kind, tags, actors, symbol: draft.symbol || null })
        store.patch({ notesDraft: { text: '', kind: draft.kind, tags: '', symbol: '', actors: '' }, notesBusy: null })
        await loadNotes()
      } catch (error) {
        store.patch({ notesBusy: null, notesError: String(error?.message ?? error) })
      }
    }

    async function updateNote(id, patch) {
      store.patch({ notesBusy: id })
      try {
        await postJson('notes/update', { id, ...patch })
        store.patch({ notesBusy: null, notesEditing: null })
        await loadNotes()
      } catch (error) {
        store.patch({ notesBusy: null, notesError: String(error?.message ?? error) })
      }
    }

    async function removeNote(id) {
      store.patch({ notesBusy: id })
      try {
        await postJson('notes/remove', { id })
        store.patch({ notesBusy: null, notesConfirm: null })
        await loadNotes()
      } catch (error) {
        store.patch({ notesBusy: null, notesError: String(error?.message ?? error) })
      }
    }

    async function loadRules() {
      try {
        const data = await readJson(`${API}/strategies`)
        store.patch({ rules: data, rulesError: null })
      } catch (error) {
        store.patch({ rulesError: String(error?.message ?? error) })
      }
    }

    async function loadTemplate() {
      if (store.get().rulesTemplate) return
      try {
        const data = await readJson(`${API}/strategies/template`)
        const code = String(data?.code ?? '')
        store.patch({
          rulesTemplate: code,
          rulesDraft: { ...store.get().rulesDraft, code: store.get().rulesDraft.code || code },
        })
      } catch (error) {
        store.patch({ rulesError: String(error?.message ?? error) })
      }
    }

    async function toggleRule(id, enabled) {
      store.patch({ rulesBusy: id, rulesNote: null })
      try {
        await postJson('strategies/toggle', { id, enabled })
        await loadRules()
        store.patch({ rulesBusy: null })
        await loadAll({ tick: false })
      } catch (error) {
        store.patch({ rulesBusy: null, rulesError: String(error?.message ?? error) })
      }
    }

    async function weightRule(id, weight) {
      store.patch({ rulesBusy: id, rulesNote: null })
      try {
        await postJson('strategies/weight', { id, weight: Number(weight) })
        await loadRules()
        store.patch({ rulesBusy: null })
        await loadAll({ tick: false })
      } catch (error) {
        store.patch({ rulesBusy: null, rulesError: String(error?.message ?? error) })
      }
    }

    async function saveRule() {
      const draft = store.get().rulesDraft
      store.patch({ rulesBusy: 'save', rulesNote: null })
      try {
        const data = await postJson('strategies/save', {
          filename: String(draft.filename ?? '').trim(),
          code: draft.code,
          overwrite: true,
        })
        store.patch({ rulesBusy: null, rulesNote: { ok: true, ids: data?.ids ?? [] } })
        await loadRules()
        await loadAll({ tick: false })
      } catch (error) {
        store.patch({ rulesBusy: null, rulesNote: { ok: false, error: String(error?.message ?? error) } })
      }
    }

    async function removeRule(filename) {
      store.patch({ rulesBusy: filename, rulesNote: null })
      try {
        await postJson('strategies/remove', { filename })
        store.patch({ rulesBusy: null, rulesConfirm: null })
        await loadRules()
        await loadAll({ tick: false })
      } catch (error) {
        store.patch({ rulesBusy: null, rulesError: String(error?.message ?? error) })
      }
    }

    async function runExport(kinds) {
      store.patch({ exportBusy: 'export' })
      try {
        const data = await postJson('export', { kinds })
        store.patch({ exportBusy: null, exportResult: data })
      } catch (error) {
        store.patch({ exportBusy: null, exportResult: { error: String(error?.message ?? error) } })
      }
    }

    /** Look at an export folder before touching the archive. */
    async function inspectImport(dir) {
      const target = String(dir ?? '').trim()
      store.patch({ importDir: target, importBusy: true, importNote: null })
      try {
        const data = await readJson(`${API}/import/inspect?dir=${encodeURIComponent(target)}`)
        store.patch({ importInfo: data, importBusy: false })
      } catch (error) {
        store.patch({ importInfo: null, importBusy: false, importNote: String(error?.message ?? error) })
      }
    }

    async function runImport(mode = 'merge') {
      const dir = String(store.get().importDir ?? '').trim()
      if (!dir) {
        store.patch({ importNote: 'noDir' })
        return
      }
      store.patch({ importBusy: true, importNote: null })
      try {
        const data = await postJson('import', { dir, mode })
        if (!data.ok) {
          store.patch({ importBusy: false, importNote: String(data.error ?? 'failed') })
          return
        }
        const imported = Object.entries(data.imported ?? {}).filter(([, count]) => Number(count) > 0)
        const skipped = Object.values(data.skipped ?? {}).reduce((sum, count) => sum + Number(count || 0), 0)
        const renamed = (data.renamed ?? []).length
        store.patch({
          importBusy: false,
          importInfo: data,
          importNote: JSON.stringify({ imported, skipped, renamed, mode }),
        })
      } catch (error) {
        store.patch({ importBusy: false, importNote: String(error?.message ?? error) })
      }
    }

    async function loadCapital({ force = false } = {}) {
      try {
        const data = await readJson(`${API}/capital${force ? '?force=1' : ''}`)
        store.patch({ capital: data, capitalBusy: null })
      } catch (error) {
        store.patch({ capital: { plan: null, venue: null, error: String(error?.message ?? error) }, capitalBusy: null })
      }
    }

    async function loadDefaults() {
      try {
        const data = await readJson(`${API}/defaults`)
        store.patch({ defaults: data, defaultsBusy: null })
      } catch (error) {
        store.patch({ defaults: null, defaultsBusy: null, defaultsNote: 'defaults.failed' })
      }
    }

    async function applyDefaults() {
      const suggestion = store.get().defaults?.suggested
      if (!suggestion) return
      store.patch({ defaultsBusy: 'apply', defaultsNote: null })
      try {
        const data = await postJson('defaults/apply', { goals: suggestion })
        store.patch({
          defaultsBusy: null,
          defaultsNote: data?.ok === false ? 'defaults.failed' : 'defaults.applied',
          config: data?.config ?? store.get().config,
        })
        await loadDefaults()
      } catch (error) {
        store.patch({ defaultsBusy: null, defaultsNote: 'defaults.failed' })
      }
    }

    const runtime = { timer: null, pending: {} }

    async function loadArchive(limit = 60) {
      try {
        const data = await readJson(`${API}/archive?limit=${limit}`)
        store.patch({ archive: data, archiveError: null })
      } catch (error) {
        store.patch({ archiveError: String(error?.message ?? error) })
      }
    }

    async function loadArchiveSession(id) {
      if (!id) return
      store.patch({ archiveBusy: id })
      try {
        const data = await readJson(`${API}/archive/session?id=${encodeURIComponent(id)}`)
        store.patch({ archiveDetail: data?.session ? data : null, archiveBusy: null, archiveError: data?.ok === false ? String(data.error) : null })
      } catch (error) {
        store.patch({ archiveBusy: null, archiveError: String(error?.message ?? error) })
      }
    }

    async function loadBrainAudits(limit = 50) {
      try {
        const data = await readJson(`${API}/brain/audits?limit=${limit}`)
        store.patch({ brainAudits: data })
      } catch {
        store.patch({ brainAudits: null })
      }
    }

    async function clearBrainAudits() {
      try {
        await postJson('brain/audits/clear', {})
      } catch {
        /* the list simply stays as it was */
      }
      void loadBrainAudits()
    }

    let refreshRevision = 0
    // 由 apply() 末尾注入：loadAll 完成后按当前 session 状态重排轮询（运行中 5s / 空闲 300s）。
    let rearmQuantPoll = null
    function sessionChanged(session) {
      refreshRevision++
      store.patch({ session })
      window.dispatchEvent(new CustomEvent('d01:session', { detail: { status: session.status } }))
    }
    async function loadAll({ tick = false } = {}) {
      const revision = ++refreshRevision
      try {
        const snapshot = await readJson(`${API}/snapshot${tick ? '?tick=1' : ''}`)
        const execution = await readJson(`${API}/execution?limit=30`)
        if (revision !== refreshRevision) return
        store.patch({
          snapshot,
          snapshotAt: Date.now(),
          execution,
          // execution.venue is computed from the current config on every call;
          // snapshot may be the last good cache and can carry the previous mode.
          venue: execution.venue ?? snapshot.venue ?? null,
          session: snapshot.session ?? null,
          review: snapshot.review ?? null,
          config: snapshot.config ?? store.get().config,
          error: null,
          loading: false,
        })
      } catch (error) {
        if (revision !== refreshRevision) return
        store.patch({ error: String(error?.message ?? error), loading: false })
      }
      const current = store.get()
      if (!current.notify) void loadNotify()
      if (current.snapshot?.config?.mode?.extreme !== undefined && !current.snapshot?.session?.status) {
        store.patch({ extreme: Boolean(current.snapshot.config.mode.extreme) })
      }
      if (!current.archive || current.view === 'archive') void loadArchive()
      if (!current.capital) void loadCapital()
      if (!current.defaults) void loadDefaults()
      if (current.view === 'notes' && !current.notes) void loadNotes()
      if (current.view === 'rules' && !current.rules) void loadRules()
      if (!current.brainAudits) void loadBrainAudits()
      // 数据变化（start/stop/mode/universe/控制模式）后立刻按最新 session 状态重排轮询定时器。
      if (typeof rearmQuantPoll === 'function') rearmQuantPoll()
    }

    async function loadConfig() {
      try {
        const data = await readJson(`${API}/config`)
        store.patch({ config: data.config ?? null })
      } catch (error) {
        store.patch({ error: String(error?.message ?? error) })
      }
    }

    /** Save any settings patch as query params; the server returns the full config. */
    async function saveSettings(params, busyKey = 'settings') {
      const query = new URLSearchParams()
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null) continue
        query.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value))
      }
      store.patch({ busy: busyKey })
      try {
        const data = await postJson('config/save', Object.fromEntries(query))
        store.patch({ config: data.config ?? null, busy: null, error: null })
        window.dispatchEvent(new Event('d01:config'))
        // Margin/leverage changes only edit config on the server; push them to
        // OKX immediately when trading live, otherwise the next order can open
        // at the exchange's stale/default leverage (e.g. 3x vs configured 20x).
        const c = data.config
        if (('leverage' in params || 'margin' in params) && c?.trading?.mode === 'live' && c?.trading?.liveEnabled) {
          void applyVenue()
        }
      } catch (error) {
        store.patch({ error: String(error?.message ?? error), busy: null })
      }
    }

    async function saveKeys({ key, secret, testnet, okxKey, okxSecret, okxPassphrase, okxSimulated }) {
      const query = new URLSearchParams()
      if (key !== undefined) query.set('key', key)
      if (secret !== undefined) query.set('secret', secret)
      if (testnet !== undefined) query.set('testnet', testnet ? '1' : '0')
      if (okxKey !== undefined) query.set('okxKey', okxKey)
      if (okxSecret !== undefined) query.set('okxSecret', okxSecret)
      if (okxPassphrase !== undefined) query.set('okxPassphrase', okxPassphrase)
      if (okxSimulated !== undefined) query.set('okxSimulated', okxSimulated ? '1' : '0')
      store.patch({ busy: 'keys' })
      try {
        const data = await postJson('keys', Object.fromEntries(query))
        store.patch({ config: data.config ?? null, venue: data.venue ?? store.get().venue, busy: null, error: null })
      } catch (error) {
        store.patch({ error: String(error?.message ?? error), busy: null })
      }
    }

    async function testVenue(venue) {
      store.patch({ busy: 'venueTest', venueCheck: null })
      try {
        const data = await readJson(`${API}/venue/test?venue=${encodeURIComponent(venue ?? store.get().venue?.venue ?? 'okx')}`)
        store.patch({ venueCheck: data, busy: null })
        await loadAll({ tick: false })
      } catch (error) {
        store.patch({ venueCheck: { ok: false, error: String(error?.message ?? error) }, busy: null })
      }
    }

    async function applyVenue() {
      store.patch({ busy: 'venueApply' })
      try {
        const data = await readJson(`${API}/venue/apply`)
        store.patch({ busy: null, venueCheck: { ok: data.ok, applied: data.rows?.length ?? 0, margin: data.margin } })
      } catch (error) {
        store.patch({ error: String(error?.message ?? error), busy: null })
      }
    }

    async function testLlm() {
      store.patch({ busy: 'llmTest', llmCheck: null })
      try {
        const data = await readJson(`${API}/llm/test`)
        store.patch({ llmCheck: data, busy: null })
      } catch (error) {
        store.patch({ llmCheck: { ok: false, error: String(error?.message ?? error) }, busy: null })
      }
    }

    /** "Think now": one extra call outside the interval, then refresh. */
    async function askBrain() {
      store.patch({ busy: 'brain' })
      try {
        const data = await postJson('brain/ask', {})
        store.patch({ busy: null, brainNote: data?.ok ? 'brain.done' : 'brain.failed' })
        await loadAll({ tick: false })
      } catch (error) {
        store.patch({ busy: null, error: String(error?.message ?? error) })
      }
    }

    /** Download the full sizing-plan ledger (what each entry was based on). */
    async function exportPlans() {
      store.patch({ busy: 'planExport' })
      try {
        const data = await readJson(`${API}/plan/export`)
        const blob = new Blob([JSON.stringify({ format: 'd01-sizing-plan', version: 1, plans: data.plans ?? [] }, null, 2)], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `d01-sizing-plan-${new Date().toISOString().slice(0, 10)}.json`
        document.body.appendChild(link)
        link.click()
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 2000)
        store.patch({ busy: null, planNote: `plan.exported:${data.plans?.length ?? 0}` })
      } catch (error) {
        store.patch({ busy: null, error: String(error?.message ?? error) })
      }
    }

    /** Merge an exported plan ledger back in (duplicates are skipped). */
    async function importPlansFile(file) {
      if (!file) return
      store.patch({ busy: 'planImport' })
      try {
        const text = await file.text()
        const parsed = JSON.parse(text)
        const data = await postJson('plan/import', { plans: parsed?.plans ?? [] })
        store.patch({ busy: null, planNote: `plan.imported:${data?.added ?? 0}/${data?.skipped ?? 0}` })
        await loadAll({ tick: false })
      } catch (error) {
        store.patch({ busy: null, error: String(error?.message ?? error) })
      }
    }

    async function closePositions(key) {
      store.patch({ busy: 'close' })
      try {
        const data = await readJson(`${API}/close${key ? `?key=${encodeURIComponent(key)}` : ''}`)
        store.patch({ busy: null })
        await loadAll({ tick: false })
        return data
      } catch (error) {
        store.patch({ error: String(error?.message ?? error), busy: null })
      }
    }

    async function loadCatalog() {
      try {
        const catalog = await readJson(`${API}/catalog`)
        store.patch({ catalog })
      } catch (error) {
        store.patch({ error: String(error?.message ?? error) })
      }
    }

    async function startRun(target) {
      if (store.get().actionBusy) return
      store.patch({ actionBusy: 'start', error: null })
      const form = store.get().form
      const query = new URLSearchParams({
        profit: String(form.profit),
        loss: String(form.loss),
        hours: String(form.hours),
        trades: String(form.trades),
      })
      if (store.get().extreme) query.set('extreme', '1')
      if (target) {
        query.set('target', String(target))
        if (target === 'both') query.set('confirm', '1')
      }
      try {
        const result = await readJson(`${API}/start?${query.toString()}`, 90000)
        if (result.session) sessionChanged(result.session)
        store.patch({ coachOpen: false })
        // 先取一份即时快照（让权益/时长/仓位立刻刷新），再触发一次 tick 让首笔动作尽快出现。
        await loadAll({ tick: false })
        void loadAll({ tick: true })
      } catch (error) {
        store.patch({ error: String(error?.message ?? error) })
      } finally {
        store.patch({ actionBusy: null })
      }
    }

    /**
     * The coach runs *before* the machine starts. It is a separate step on
     * purpose: the model reads a digest of past runs and your notes, and you
     * decide whether its patch is applied — nothing is changed behind your back.
     */
    async function askCoach() {
      store.patch({ coachBusy: 'ask', coachError: null, coachOpen: true, coach: null })
      try {
        const data = await postJson('coach/suggest', {})
        store.patch({ coach: data, coachBusy: null, coachError: data?.ok ? null : String(data?.error ?? '失败') })
      } catch (error) {
        store.patch({ coachBusy: null, coachError: String(error?.message ?? error) })
      }
    }

    async function applyCoachAndStart() {
      const coach = store.get().coach
      if (!coach?.id) return startRun()
      store.patch({ coachBusy: 'apply' })
      try {
        await postJson('coach/apply', { id: coach.id })
        store.patch({ coachBusy: null })
        await startRun()
      } catch (error) {
        store.patch({ coachBusy: null, coachError: String(error?.message ?? error) })
      }
    }

    function startWithOptionalCoach() {
      if (store.get().coachBefore) void askCoach()
      else void startRun()
    }

    async function loadNotify() {
      try {
        const data = await readJson(`${API}/notify`)
        store.patch({
          notify: data,
          notifyDraft: data?.channels ? data.channels.map(channel => ({ ...channel, key: '', url: channel.url ?? '' })) : [],
        })
      } catch (error) {
        store.patch({ error: String(error?.message ?? error) })
      }
    }

    async function saveNotify(patch = {}) {
      const current = store.get()
      const draft = current.notifyDraft ?? []
      const body = {
        enabled: patch.enabled ?? current.notify?.enabled ?? false,
        on: patch.on ?? current.notify?.on ?? [],
        quietMs: current.notify?.quietMs ?? 90000,
        channels: draft.map(channel => ({
          id: channel.id,
          type: channel.type,
          name: channel.name,
          url: channel.url,
          key: channel.key || null,
          chat: channel.chat ?? null,
          enabled: channel.enabled !== false,
        })),
        ...patch,
      }
      store.patch({ notifyBusy: 'save' })
      try {
        const data = await postJson('notify/save', body)
        store.patch({
          notify: data,
          notifyDraft: (data.channels ?? []).map(channel => ({ ...channel, key: '', url: channel.url ?? '' })),
          notifyBusy: null,
        })
      } catch (error) {
        store.patch({ notifyBusy: null, error: String(error?.message ?? error) })
      }
    }

    async function runNotifyTest() {
      store.patch({ notifyBusy: 'test' })
      try {
        const data = await postJson('notify/test', {})
        const failed = (data.sent ?? []).filter(item => !item.ok)
        store.patch({
          notifyBusy: null,
          error: data.ok ? null : `通知发送失败：${failed.map(item => `${item.type} ${item.error}`).join(' · ') || data.error || '未配置渠道'}`,
        })
      } catch (error) {
        store.patch({ notifyBusy: null, error: String(error?.message ?? error) })
      }
    }

    async function patchChannel(index, patch, save) {
      const draft = (store.get().notifyDraft ?? []).map((channel, at) => (at === index ? { ...channel, ...patch } : channel))
      store.patch({ notifyDraft: draft })
      if (save) await saveNotify()
    }

    async function addChannel(type) {
      const draft = store.get().notifyDraft ?? []
      const channel = {
        id: `${type}-${Math.random().toString(36).slice(2, 8)}`,
        type,
        name: type,
        url: type === 'bark' || type === 'telegram' || type === 'webhook' ? '' : '',
        key: '',
        chat: null,
        enabled: true,
      }
      store.patch({ notifyDraft: [...draft, channel] })
      await saveNotify()
    }

    async function dropChannel(index) {
      const draft = (store.get().notifyDraft ?? []).filter((_, at) => at !== index)
      store.patch({ notifyDraft: draft })
      await saveNotify()
    }

    async function saveExtremeDefault(extreme) {
      try {
        const data = await postJson('mode/extreme', { extreme })
        store.patch({ config: data?.config ?? store.get().config, extreme })
      } catch (error) {
        store.patch({ error: String(error?.message ?? error) })
      }
    }

    async function stopRun() {
      if (store.get().actionBusy) return
      store.patch({ actionBusy: 'stop', error: null })
      try {
        const result = await readJson(`${API}/stop?reason=manual`, 90000)
        if (result.session) sessionChanged(result.session)
        store.patch({ confirmStop: false })
        await loadAll({ tick: false })
      } catch (error) {
        store.patch({ error: String(error?.message ?? error) })
      } finally {
        store.patch({ actionBusy: null })
      }
    }

    async function switchVenue(mode) {
      try {
        await readJson(`${API}/mode?set=${mode}`)
        await loadAll({ tick: false })
      } catch (error) {
        store.patch({ error: String(error?.message ?? error) })
      }
    }

    async function runBacktest(key) {
      store.patch({ backtestKey: key, backtestBusy: true })
      try {
        const data = await readJson(`${API}/backtest?key=${encodeURIComponent(key)}&limit=700`)
        store.patch({ backtest: data, backtestBusy: false })
      } catch (error) {
        store.patch({ error: String(error?.message ?? error), backtestBusy: false })
      }
    }

    function useStore() {
      return useSyncExternalStore(store.subscribe, store.get, store.get)
    }

    // ---- primitives -------------------------------------------------------
    function Section({ title, hint, right, children }) {
      return h('section', {
        style: {
          border: `1px solid ${LINE}`,
          borderRadius: 10,
          padding: '10px 12px 12px',
          background: 'var(--dsw-alias-bg-layer-1)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        },
      },
      h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
        h('span', { style: { fontSize: 11.5, fontWeight: 600, color: INK } }, title),
        hint ? h('span', { style: { fontSize: 9.5, color: MUTED } }, hint) : null,
        right ? h('div', { style: { marginLeft: 'auto' } }, right) : null,
      ),
      children,
      )
    }

    function CollapseSection({ title, hint, defaultOpen = true, right, children }) {
      const [open, setOpen] = useState(defaultOpen)
      return h('section', {
        style: {
          border: `1px solid ${LINE}`,
          borderRadius: 10,
          padding: '8px 12px',
          background: 'var(--dsw-alias-bg-layer-1)',
          display: 'flex',
          flexDirection: 'column',
          gap: open ? 8 : 0,
        },
      },
      h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
        h('button', {
          type: 'button',
          'aria-expanded': open,
          onClick: () => setOpen(prev => !prev),
          style: { appearance: 'none', border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', color: INK, fontSize: 11.5, fontWeight: 600 },
        }, `${open ? '▾' : '▸'} ${title}`),
        hint ? h('span', { style: { fontSize: 9.5, color: MUTED } }, hint) : null,
        right ? h('div', { style: { marginLeft: 'auto' } }, right) : null,
      ),
      open ? children : null)
    }

    function Chip({ children, active, onClick, title, tone, disabled, ...rest }) {
      return h('button', {
        type: 'button',
        title,
        onClick,
        disabled,
        ...rest,
        style: {
          appearance: 'none',
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.55 : 1,
          fontSize: 10,
          padding: '2px 9px',
          whiteSpace: 'nowrap',
          borderRadius: 999,
          border: `1px solid ${active ? (tone ?? BRAND) : LINE}`,
          background: active ? (tone ?? BRAND) : 'transparent',
          color: active ? '#fff' : MUTED,
          fontWeight: active ? 600 : 400,
        },
      }, children)
    }

    function HelpTip({ text }) {
      const [tip, setTip] = useState(null)
      const show = event => {
        const rect = event.currentTarget.getBoundingClientRect()
        setTip({ x: rect.left + rect.width / 2, y: rect.bottom + 8 })
      }
      const hide = () => setTip(null)
      return h('span', {
        onMouseEnter: show, onMouseLeave: hide, onFocus: show, onBlur: hide,
        tabIndex: 0, role: 'note', 'aria-label': text,
        style: { display: 'inline-flex', width: 13, height: 13, alignItems: 'center', justifyContent: 'center', borderRadius: 7, border: `1px solid ${LINE}`, color: MUTED, fontSize: 8.5, cursor: 'help', flexShrink: 0, position: 'relative' },
      }, '?',
        tip ? h('span', {
          style: {
            position: 'fixed', left: Math.min(tip.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 300), top: tip.y, zIndex: 99999,
            width: 270, transform: 'translateX(-50%)', background: '#1f2329', color: '#fff', border: '1px solid rgba(255,255,255,.12)',
            borderRadius: 7, padding: '7px 9px', fontSize: 10, lineHeight: 1.6, fontWeight: 400, textAlign: 'left',
            boxShadow: '0 10px 30px rgba(15,23,42,.22)', pointerEvents: 'none', whiteSpace: 'normal',
          },
        }, text) : null)
    }

    function Stat({ label, value, color, bold, hint }) {
      const head = h('span', { style: { fontSize: 9.5, color: MUTED, cursor: hint ? 'help' : 'default', display: 'inline-flex', gap: 3, alignItems: 'center' } },
        label, hint ? h(HelpTip, { text: hint }) : null)
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 56 } },
        head,
        h('span', { style: { fontSize: 13, fontWeight: bold ?? 600, color: color ?? INK, fontVariantNumeric: 'tabular-nums' } }, value),
      )
    }

    function Spark({ points, color, height = 26 }) {
      if (!points || points.length < 2) return h('div', { style: { height } })
      const values = points.map(point => (typeof point === 'number' ? point : point.v))
      const min = Math.min(...values)
      const max = Math.max(...values)
      const span = max - min || 1
      const path = values.map((value, index) => {
        const x = (index / (values.length - 1)) * 100
        const y = height - ((value - min) / span) * height
        return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`
      }).join(' ')
      return h('svg', { viewBox: `0 0 100 ${height}`, preserveAspectRatio: 'none', style: { width: '100%', height } },
        h('path', { d: path, fill: 'none', stroke: color ?? BRAND, strokeWidth: 1.4, vectorEffect: 'non-scaling-stroke' }))
    }

    function LineChart({ points, height = 96, base = null, area = false }) {
      if (!points || points.length < 2) return h('div', { style: { height } })
      const values = points.map(point => point.v)
      const min = Math.min(...values, ...(base === null ? [] : [base]))
      const max = Math.max(...values, ...(base === null ? [] : [base]))
      const flat = max - min < Math.max(1e-9, Math.abs(max) * 1e-7)
      const span = flat ? 1 : max - min
      const width = 100
      const yOf = value => (flat ? height / 2 : height - ((value - min) / span) * (height - 8) - 4)
      const path = points.map((point, index) => {
        const x = (index / (points.length - 1)) * width
        return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${yOf(point.v).toFixed(2)}`
      }).join(' ')
      const areaPath = `${path} L${width},${height} L0,${height} Z`
      return h('svg', { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none', style: { width: '100%', height } },
        area ? h('path', { d: areaPath, fill: BRAND, opacity: 0.08, stroke: 'none' }) : null,
        base === null ? null : h('line', {
          x1: 0, x2: width, y1: yOf(base), y2: yOf(base),
          stroke: LINE, strokeWidth: 1, strokeDasharray: '3 3', vectorEffect: 'non-scaling-stroke',
        }),
        h('path', { d: path, fill: 'none', stroke: BRAND, strokeWidth: 1.6, vectorEffect: 'non-scaling-stroke' }),
      )
    }

    function RegimeChip({ regime, t }) {
      if (!regime) return null
      const color = regime.tone === 'bull' ? UP : regime.tone === 'bear' ? DOWN : regime.tone === 'warn' ? WARN : FLAT
      return h('span', {
        style: { fontSize: 9.5, padding: '1px 7px', borderRadius: 999, border: `1px solid ${color}`, color, whiteSpace: 'nowrap' },
      }, `${t(`regime.${regime.id}`)}${regime.confidence ? ` ${Math.round(regime.confidence * 100)}%` : ''}`)
    }

    function NetBar({ value }) {
      const net = Number(value ?? 0)
      const width = Math.min(100, Math.abs(net) * 100)
      const color = net > 0 ? UP : net < 0 ? DOWN : FLAT
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 5 } },
        h('div', { style: { position: 'relative', flex: 1, height: 4, borderRadius: 2, background: LINE } },
          h('div', {
            style: {
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: net >= 0 ? '50%' : `${50 - width / 2}%`,
              width: `${width / 2}%`,
              background: color,
              borderRadius: 2,
            },
          }),
        ),
        h('span', { style: { fontSize: 10, color, fontVariantNumeric: 'tabular-nums', width: 34, textAlign: 'right' } }, net.toFixed(2)),
      )
    }

    function ProgressBar({ value, color, label }) {
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
        h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: MUTED } },
          h('span', null, label.left), h('span', null, label.right)),
        h('div', { style: { height: 5, borderRadius: 3, background: LINE, overflow: 'hidden' } },
h('div', { style: { height: '100%', width: `${(Math.max(0, Math.min(1, value)) * 100).toFixed(1)}%`, background: color } })),
      )
    }

    // ---- panel ------------------------------------------------------------
    /**
     * The brain's last read of the tape. It sits right under the run controls
     * because it answers the operator's first question while a run is live:
     * "does the machine still agree with why I started this?"
     */
    function BrainCard({ state, t }) {
      const brain = state.snapshot?.llm ?? null
      const last = brain?.last ?? null
      const busy = state.busy === 'brain' || brain?.busy === true
      const tone = (value) => (value === 'risk-on' ? UP : value === 'risk-off' ? DOWN : MUTED)
      const label = (value) => (value === 'risk-on' ? t('brain.stanceOn') : value === 'risk-off' ? t('brain.stanceOff') : t('brain.stanceFlat'))
      const minutes = brain?.nextAt ? Math.max(0, Math.round((brain.nextAt - Date.now()) / 60000)) : null
      const meta = []
      if (brain) meta.push(`${t('brain.every')} ${brain.intervalMin} ${t('brain.minutes')}`)
      if (brain?.callsLastHour !== undefined) meta.push(`${t('brain.used')} ${brain.callsLastHour}/${brain.maxCallsPerHour}`)
      if (last?.at) meta.push(`${t('brain.lastAt')} ${new Date(last.at).toLocaleTimeString()}`)
      else if (minutes !== null) meta.push(`${t('brain.next')} ${minutes} ${t('brain.minutes')}`)

      const chips = []
      if (last?.gateTweak) chips.push(h(Chip, { key: 'gate', active: true, tone: WARN }, `${t('brain.gate')} ${last.gateTweak > 0 ? '+' : ''}${Math.round(last.gateTweak * 100)}%`))
      if (last?.trailBias && last.trailBias !== 'keep') chips.push(h(Chip, { key: 'trail', active: true, tone: WARN }, last.trailBias === 'tighten' ? t('brain.trailTight') : t('brain.trailLoose')))
      if (last?.riskPosture === 'freeze') chips.push(h(Chip, { key: 'freeze', active: true, tone: WARN }, t('brain.freeze')))
      if (last?.riskPosture === 'cautious') chips.push(h(Chip, { key: 'cautious', active: true, tone: WARN }, t('brain.cautious')))

      const head = h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
        h(Chip, { key: 'ask', onClick: () => { void askBrain() }, title: t('brain.askTip') }, busy ? t('brain.asking') : t('brain.ask')),
        h('span', { key: 'meta', style: { fontSize: 9, color: MUTED } }, meta.join(' · ')),
      ])

      if (!brain?.enabled) {
        return h(Section, { title: t('brain.title'), hint: t('brain.hint'), right: head },
          h('span', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } }, t('brain.off')))
      }

      const body = []
      if (!brain.ready) {
        body.push(h('span', { key: 'nokey', style: { fontSize: 9.5, color: DOWN, lineHeight: 1.6 } }, t('brain.noKey')))
      }
      if (brain.error) {
        body.push(h('span', { key: 'err', style: { fontSize: 9.5, color: DOWN, lineHeight: 1.6 } }, String(brain.error).slice(0, 160)))
      }
      if (last) {
        body.push(h('div', { key: 'row', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, [
          h('span', { key: 'stance', style: { fontSize: 11, fontWeight: 700, color: tone(last.stance) } }, `${label(last.stance)} · ${Math.round((last.conviction ?? 0) * 100)}%`),
          ...chips,
        ]))
        const line = (key, title, value) => (value
          ? h('div', { key, style: { fontSize: 9.5, color: INK, lineHeight: 1.7 } }, [
            h('span', { key: 'k', style: { color: MUTED } }, `${title} `),
            h('span', { key: 'v' }, value),
          ])
          : null)
        body.push(line('tape', t('brain.tape'), last.tape))
        body.push(line('crowd', t('brain.crowd'), last.crowd))
        body.push(line('edge', t('brain.edge'), last.edge))
        body.push(line('ifWrong', t('brain.ifWrong'), last.ifWrong))
      body.push(line('selfAudit', t('brain.selfAudit'), last.selfAudit))
        if (Array.isArray(last.watch) && last.watch.length) {
          body.push(h('div', { key: 'watch', style: { fontSize: 9.5, color: MUTED } }, `${t('brain.watch')} ${last.watch.join(' · ')}`))
        }
        if (Array.isArray(last.veto) && last.veto.length) {
          body.push(h('div', { key: 'veto', style: { fontSize: 9.5, color: DOWN } }, `${t('brain.veto')} ${last.veto.join(' · ')}`))
        }
      } else if (brain.ready) {
        body.push(h('span', { key: 'idle', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } }, t('brain.idle')))
      }
      if (state.brainNote) {
        body.push(h('span', { key: 'note', style: { fontSize: 9, color: MUTED } }, t(state.brainNote)))
      }
      return h(Section, { title: t('brain.title'), hint: t('brain.hint'), right: head }, body)
    }

    function RunCard({ state, t }) {
      const session = state.session ?? {}
      const snapshot = state.snapshot ?? {}
      const stats = snapshot.stats ?? {}
      const progress = snapshot.progress
      const venue = state.venue ?? {}
      const running = session.status === 'running'
      const stopped = session.status === 'stopped'
      const live = venue.live === true
      const shadow = venue.shadow === true
      const liveAccount = live === true
      // Live run control must use the SAME exchange equity as the live account
      // card (/live/account), not stale paper snapshot/reconcile numbers.
      const [liveAcct, setLiveAcct] = React.useState(null)
      React.useEffect(() => {
        if (!liveAccount) return undefined
        let stop = false
        const load = () => readJson(`${API}/live/account`).then(d => { if (!stop) setLiveAcct(d) }).catch(() => {})
        void load()
        const timer = setInterval(load, 10000)
        return () => { stop = true; clearInterval(timer) }
      }, [liveAccount])
      const equity = liveAccount ? (Number.isFinite(Number(liveAcct?.equity)) ? Number(liveAcct.equity) : (Number.isFinite(snapshot.reconcile?.equity) ? snapshot.reconcile.equity : (Number.isFinite(snapshot.reconcile?.available) ? snapshot.reconcile.available : (stats.equity ?? session.baselineEquity ?? 0)))) : (stats.equity ?? session.baselineEquity ?? 0)
      const openPositions = liveAccount ? (Array.isArray(liveAcct?.positions) && liveAcct.positions.length ? liveAcct.positions : (Array.isArray(snapshot.reconcile?.remotePositions) ? snapshot.reconcile.remotePositions : [])) : (stats.book?.positions?.length ? stats.book.positions : (stats.openPositions ?? []))
      const base = session.baselineEquity ?? equity
      const runPnl = equity - base
      const runPct = base ? (runPnl / base) * 100 : 0
      const statusText = running ? t('status.running') : stopped ? t('status.stopped') : t('status.idle')
      const statusColor = running ? UP : stopped ? WARN : MUTED

      // 本地秒表：运行中每秒重算已运行时长（不等 5s 快照）；snapshot 到来时用服务器时间校准偏差。
      const [nowTick, setNowTick] = useState(() => Date.now())
      useEffect(() => {
        if (!running) return undefined
        const timer = setInterval(() => setNowTick(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [running])
      const serverNowMs = toMs(snapshot.serverNow ?? snapshot.asOf ?? snapshot.ts)
      // 偏差在「快照到达时刻」固定下来（serverNow - 本地收到快照的 snapshotAt）；不能每次渲染用 Date.now()
      // 重算，否则快照里的固定 serverNow 会把本地秒表的增量抵消掉，时长看起来不动。
      const clockOffset = serverNowMs != null && Number.isFinite(Number(state.snapshotAt)) ? serverNowMs - Number(state.snapshotAt) : 0
      const startedMs = toMs(session.startedAt ?? progress?.startedAt)
      const endedMs = toMs(session.endedAt ?? session.stoppedAt ?? progress?.endedAt)
      const fallbackHours = Number(progress?.elapsedHours)
      const elapsedMs = running
        ? (startedMs != null ? Math.max(0, nowTick + clockOffset - startedMs) : (Number.isFinite(fallbackHours) ? fallbackHours * 3600000 : null))
        : (Number.isFinite(fallbackHours) ? fallbackHours * 3600000 : (startedMs != null && endedMs != null ? Math.max(0, endedMs - startedMs) : null))
      const elapsedText = elapsedMs == null ? '—' : fmtElapsed(elapsedMs)
      const goalHours = Number(session.goals?.hours)
      const elapsedValue = `${elapsedText}${Number.isFinite(goalHours) && goalHours > 0 ? ` / ${goalHours}h` : ''}`
      // 已平仓/已开仓/持仓：优先 task-50 的 progress 新字段（含手动平仓后的 trades、positionsCount）；
      // 缺失时退回 session 计数 / 当前持仓数组，不显示 undefined。
      const closedCount = Number.isFinite(Number(progress?.trades)) ? Number(progress.trades) : (Number.isFinite(Number(session.trades)) ? Number(session.trades) : 0)
      const opensCount = Number.isFinite(Number(progress?.opens)) ? Number(progress.opens) : (Number.isFinite(Number(session.opens)) ? Number(session.opens) : 0)
      const positionsCount = progress?.positionsCount != null && Number.isFinite(Number(progress.positionsCount)) ? Number(progress.positionsCount) : openPositions.length
      const inheritedCount = Number(progress?.inherited ?? 0) || 0
      const maxTradesGoal = Number(session.goals?.maxTrades)
      const tradesValue = Number.isFinite(maxTradesGoal) && maxTradesGoal > 0 ? `${fmtCount(closedCount)} / ${fmtCount(maxTradesGoal)}` : fmtCount(closedCount)
      const positionsValue = inheritedCount > 0 ? `${fmtCount(positionsCount)} · ${t('account.inherited')} ${fmtCount(inheritedCount)}` : fmtCount(positionsCount)
      const cumulativePnl = Number.isFinite(Number(stats.pnl)) ? Number(stats.pnl) : null
      const updatedAtMs = toMs(snapshot.asOf ?? snapshot.serverNow ?? snapshot.ts) ?? state.snapshotAt ?? null
      const updatedText = fmtClock(updatedAtMs)
      const changePct = liveAccount ? runPct : (Number.isFinite(Number(progress?.changePct)) ? Number(progress.changePct) : runPct)
      const tpGoal = Number(session.goals?.profitPct)
      const slGoal = Number(session.goals?.lossPct)
      // ProgressBar expects a 0..1 FRACTION (it multiplies by 100 for width).
      // Do NOT multiply by 100 here: 0.20% / 23% must be 0.0087 → ~1% width,
      // not 0.87 → clamped to 100%/89%. (1.0.76 regression: bar filled instantly.)
      const liveProgressToProfit = tpGoal > 0 ? Math.max(0, Math.min(1, changePct / tpGoal)) : Math.max(0, Math.min(1, Number(progress?.progressToProfit ?? 0)))
      const liveProgressToLoss = slGoal > 0 ? Math.max(0, Math.min(1, -changePct / slGoal)) : Math.max(0, Math.min(1, Number(progress?.progressToLoss ?? 0)))
      const tpRight = `${Math.max(0, changePct).toFixed(2)}% / ${Number.isFinite(tpGoal) ? tpGoal : '—'}%`
      const slRight = `${Math.max(0, -changePct).toFixed(2)}% / ${Number.isFinite(slGoal) ? slGoal : '—'}%`
      // 指标单元：标签行（帮助符只跟在标签旁，带 title/aria-label）+ 数值行（右对齐、等宽、单行省略）。
      // `?` 永远不会进入数值行；长数值用 title 展示完整内容，不挤坏对齐。
      const metric = (key, label, hint, value, opts = {}) => h('div', { key, 'data-run-metric': key, style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 8px', borderRadius: 8, border: `1px solid ${LINE}`, minWidth: 0 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 9.5, color: MUTED, minWidth: 0 } },
          h('span', { title: hint || undefined, style: { cursor: hint ? 'help' : 'default', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, label),
          hint ? h(HelpTip, { text: hint }) : null),
        h('div', { 'data-run-metric-value': key, title: typeof value === 'string' ? value : undefined, style: { fontSize: 13, fontWeight: 650, color: opts.color ?? INK, fontVariantNumeric: 'tabular-nums', textAlign: 'right', alignSelf: 'stretch', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, value))

      const setField = (field) => (event) => {
        const value = Number(event.target.value)
        store.patch({ form: { ...store.get().form, [field]: Number.isFinite(value) ? value : 0 } })
      }

      return h(Section, {
        title: t('run.title'),
      // DSH's plugin locale `t()` does not fill `{name}` placeholders for us
      // (the old `{{name}}` form was not filled either and leaked raw braces
      // into the run card). Fill the three values explicitly and deterministically.
      hint: running ? t('run.goalLine')
        .replace('{profit}', String(session.goals?.profitPct ?? '—'))
        .replace('{loss}', String(session.goals?.lossPct ?? '—'))
        .replace('{hours}', String(session.goals?.hours ?? '—')) : t('run.hint'),
        right: h('span', {
          style: { fontSize: 10, padding: '1px 9px', borderRadius: 999, border: `1px solid ${statusColor}`, color: statusColor },
        }, statusText),
      },
      running
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          snapshot.frozen
            ? h('div', {
              style: {
                display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', borderRadius: 8,
                background: 'rgba(226,164,74,0.10)', border: `1px solid ${LINE}`, fontSize: 9.5, color: WARN,
              },
            },
            h('span', null, t('run.frozen')),
            snapshot.frozenUntil
              ? h('span', { style: { color: MUTED } }, `${new Date(snapshot.frozenUntil).toLocaleTimeString()} ${t('run.frozenResume')}`)
              : null)
            : null,
          session.extreme
            ? h('div', {
              style: {
                display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', borderRadius: 8,
                background: 'rgba(226,164,74,0.10)', border: `1px solid ${LINE}`, fontSize: 9.5, color: WARN,
              },
              title: t('run.extremeTip'),
            }, h('span', null, t('run.extremeOn')), h('span', { style: { color: MUTED } }, t('run.extremeHint')))
            : null,
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start', justifyContent: 'space-between' } },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 170, flex: '1 1 220px' } },
              h('div', { style: { fontSize: 9.5, color: MUTED } }, `${t('run.equity')}${liveAccount ? '（交易所权益 · 与实盘账户一致）' : ''}`),
            h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' } },
              h('span', { 'data-run-equity': 'true', style: { fontSize: 24, fontWeight: 650, fontVariantNumeric: 'tabular-nums' } }, fmtMoney(equity)),
              h('span', { 'data-run-pnl': 'true', title: t('run.runPnl'), style: { fontSize: 12, color: pctColor(runPnl), paddingBottom: 4, fontVariantNumeric: 'tabular-nums' } },
                `${runPnl >= 0 ? '+' : ''}${fmtMoney(runPnl)} · ${fmtPct(runPct)}`),
            ),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 9.5, color: MUTED } },
              h('span', { style: { color: UP, fontWeight: 650 } }, '●'),
              h('span', null, t('run.liveNow')),
              h('span', { 'data-run-updated': 'true', title: t('run.updatedHint') }, `${t('run.updatedAt')} ${updatedText}`),
            ),
          ),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 7, alignItems: 'flex-end' } },
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h('span', { style: { fontSize: 9.5, fontWeight: 650, color: BRAND, border: `1px solid ${BRAND}`, borderRadius: 999, padding: '1px 8px' } }, '实盘 live · 运行台专属'),
              shadow ? h('span', { style: { fontSize: 9.5, color: WARN } }, t('venue.shadow')) : null,
            ),
            state.confirmStop
              ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                h('span', { style: { fontSize: 9.5, color: WARN } }, t('run.confirmHint')),
                h('button', {
                  type: 'button',
                  onClick: () => { void stopRun() },
                  style: {
                    fontSize: 11, fontWeight: 650, padding: '6px 14px', borderRadius: 7,
                    border: `1px solid ${DOWN}`, background: DOWN, color: '#fff', cursor: 'pointer',
                  },
                }, t('run.confirmStop')),
                h(Chip, { onClick: () => store.patch({ confirmStop: false }) }, t('run.cancel')),
              )
              : h('button', {
                type: 'button',
                onClick: () => {
                  store.patch({ confirmStop: true })
                  setTimeout(() => { if (store.get().confirmStop) store.patch({ confirmStop: false }) }, 9000)
                },
                style: {
                  fontSize: 11, fontWeight: 600, padding: '6px 16px', borderRadius: 7,
                  border: `1px solid ${DOWN}`, background: 'transparent', color: DOWN, cursor: 'pointer',
                },
              }, t('run.stop')),
          ),
          ),
          h('div', { 'data-run-metrics': 'true', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(148px, 1fr))', gap: 8 } },
            metric('elapsed', t('account.elapsed'), t('account.elapsedHint'), elapsedValue),
            metric('trades', t('account.trades'), t('account.tradesHint'), tradesValue),
            metric('opens', t('account.opens'), t('account.opensHint'), fmtCount(opensCount)),
            metric('positions', t('account.positions'), t('account.positionsHint'), positionsValue),
            metric('cumPnl', t('run.cumPnl'), t('run.cumPnlHint'), cumulativePnl == null ? '—' : `${cumulativePnl >= 0 ? '+' : ''}${fmtMoney(cumulativePnl)}`, { color: pctColor(cumulativePnl) }),
          ),
          Number(progress?.partialCloses ?? 0) > 0
            ? h('div', { 'data-run-partial': 'true', style: { fontSize: 9, color: MUTED, lineHeight: 1.55 } },
              `风险部分减仓 / 锁盈：${Number(progress.partialCloses)} 次（已实现盈亏，但不计入“已平仓”和最多笔数上限；当前完整平仓 ${Number(progress?.trades ?? 0)} 笔）`)
            : null,
          h('div', { 'data-run-progress': 'true', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 } },
            h(ProgressBar, { value: liveAccount ? liveProgressToProfit : (progress?.progressToProfit ?? 0), color: UP, label: { left: t('run.toProfit'), right: tpRight } }),
            h(ProgressBar, { value: liveAccount ? liveProgressToLoss : (progress?.progressToLoss ?? 0), color: DOWN, label: { left: t('run.toLoss'), right: slRight } }),
          ),
        )
        : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0,1fr)) 120px', gap: 10, alignItems: 'end' } },
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9.5, color: MUTED } },
            t('form.profit'),
            h('input', {
              type: 'number', value: state.form.profit, min: 0.5, step: 0.5, onChange: setField('profit'),
              style: { fontSize: 12, padding: '5px 7px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK },
            }),
          ),
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9.5, color: MUTED } },
            t('form.loss'),
            h('input', {
              type: 'number', value: state.form.loss, min: 0.5, step: 0.5, onChange: setField('loss'),
              style: { fontSize: 12, padding: '5px 7px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK },
            }),
          ),
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9.5, color: MUTED } },
            t('form.hours'),
            h('input', {
              type: 'number', value: state.form.hours, min: 1, step: 1, onChange: setField('hours'),
              style: { fontSize: 12, padding: '5px 7px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK },
            }),
          ),
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9.5, color: MUTED } },
            t('form.trades'),
            h('input', {
              type: 'number', value: state.form.trades, min: 1, step: 1, onChange: setField('trades'),
              style: { fontSize: 12, padding: '5px 7px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK },
            }),
          ),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
            h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.5 } }, '运行台只做实盘 live；模拟盘/训练盘请到「自动训练」页签。'),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 9.5, color: state.extreme ? WARN : MUTED, cursor: 'pointer' }, title: t('run.extremeTip') },
              h('input', {
                type: 'checkbox',
                checked: Boolean(state.extreme),
                onChange: event => store.patch({ extreme: event.target.checked }),
                style: { margin: 0, accentColor: WARN },
              }),
              t('run.extreme'),
            ),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 9.5, color: state.coachBefore ? BRAND : MUTED, cursor: 'pointer' }, title: t('run.coachTip') },
              h('input', {
                type: 'checkbox',
                checked: Boolean(state.coachBefore),
                onChange: event => store.patch({ coachBefore: event.target.checked }),
                style: { margin: 0, accentColor: BRAND },
              }),
              t('run.coach'),
            ),
            h('button', {
              type: 'button',
              onClick: () => { startWithOptionalCoach() },
              style: {
                fontSize: 11.5, fontWeight: 650, padding: '7px 12px', borderRadius: 7,
                border: `1px solid ${UP}`, background: UP, color: '#fff', cursor: 'pointer',
              },
            }, t('run.start')),
          ),
        ),
      stopped && state.review
        ? h('div', { style: { fontSize: 10, color: MUTED } }, `${t('run.lastStop')} ${state.review.reasonText} · ${fmtPct(state.review.pnlPct)}`)
        : null,
      shadow ? h('div', { style: { fontSize: 9.5, color: WARN } }, t('venue.shadowHint')) : null,
      )
    }

    function AccountCard({ state, t }) {
      const snapshot = state.snapshot ?? {}
      const sizingCfg = snapshot.config?.sizing ?? {}
      const [dialPct, setDialPct] = React.useState(15)
      const [dialBusy, setDialBusy] = React.useState(false)
      const [dialMsg, setDialMsg] = React.useState('')
      React.useEffect(() => {
        setDialPct(Math.max(5, Math.min(50, Math.round(Number(sizingCfg.singlePositionPct ?? 0.15) * 100))))
      }, [sizingCfg.singlePositionPct])
      const [liveData, setLiveData] = React.useState(null)
      React.useEffect(() => {
        let stop = false
        const load = () => readJson(`${API}/live/account`).then(next => { if (!stop) setLiveData(next) }).catch(() => {})
        void load()
        const timer = setInterval(load, 15000)
        return () => { stop = true; clearInterval(timer) }
      }, [])
      const remoteData = liveData?.ok ? liveData : snapshot.reconcile
      const stats = snapshot.stats ?? {}
      const session = state.session ?? {}
      const curve = (stats.curve ?? []).map(point => ({ t: point.ts, v: point.equity }))
      const liveAccount = snapshot.venue?.live === true || liveData?.paper === false
      const livePositions = liveAccount && Array.isArray(remoteData?.positions) ? remoteData.positions : (liveAccount && Array.isArray(remoteData?.remotePositions) ? remoteData.remotePositions : [])
      const bookPositions = Array.isArray(stats.book?.positions) && stats.book.positions.length ? stats.book.positions : (Array.isArray(stats.openPositions) ? stats.openPositions : [])
      const bookByKey = new Map(bookPositions.map(p => [String(p.key ?? ''), p]))
      const equity = liveAccount ? (Number.isFinite(remoteData?.equity) ? remoteData.equity : (Number.isFinite(remoteData?.available) ? remoteData.available : (stats.equity ?? 0))) : (stats.equity ?? 0)
      const sizingDial = (() => {
        const eqNow = Number((liveAccount ? equity : stats.equity) ?? equity) || 0
        const levNow = Math.max(1, Number(snapshot.config?.margin?.leverage ?? 10))
        const capMargin = eqNow > 0 ? eqNow * 3 / levNow : 0
        const [goalPreset, setGoalPreset] = React.useState('balanced')
        const [goalUtil, setGoalUtil] = React.useState(50)
        const [goalLimit, setGoalLimit] = React.useState('unlimited')
        const [goalPerMin, setGoalPerMin] = React.useState(0.8)
        const [goalPerMax, setGoalPerMax] = React.useState(1.2)
        const [goalPreview, setGoalPreview] = React.useState(null)
        const [goalLoading, setGoalLoading] = React.useState(false)
        const [goalBusy, setGoalBusy] = React.useState(false)
        const [goalMsg, setGoalMsg] = React.useState('')
        React.useEffect(() => {
          if (!liveAccount || !(capMargin > 0) || goalPreset === 'custom') return
          setGoalUtil(goalPreset === 'steady' ? 25 : 50)
          // 目标单笔约为权益的 14%–20%（保证金）；50% 目标通常是 3 笔 × ~0.17×权益。
          setGoalPerMin(Number(Math.max(0.05, eqNow * (goalPreset === 'steady' ? 0.08 : 0.14)).toFixed(2)))
          setGoalPerMax(Number(Math.max(0.06, eqNow * (goalPreset === 'steady' ? 0.18 : 0.20)).toFixed(2)))
        }, [liveAccount, capMargin, goalPreset])
        const goalPayload = () => ({
          utilizationPct: Number(goalUtil),
          positionLimit: goalLimit === 'unlimited' ? null : Number(goalLimit),
          perPositionMin: Number(goalPerMin),
          perPositionMax: Number(goalPerMax),
        })
        React.useEffect(() => {
          if (!liveAccount || !(eqNow > 0)) return undefined
          let stop = false
          setGoalLoading(true)
          const timer = setTimeout(async () => {
            try {
              const r = await postJson('plan/goal', { dryRun: true, goals: goalPayload() })
              if (!stop) { setGoalPreview(r); if (!r?.ok) setGoalMsg(`无法预览：${r?.error ?? '目标不可用'}`); else if (!r?.plan?.feasible) setGoalMsg(''); }
            } catch (error) {
              if (!stop) { setGoalPreview(null); setGoalMsg(`预览失败：${String(error?.message ?? error)}`) }
            } finally { if (!stop) setGoalLoading(false) }
          }, 450)
          return () => { stop = true; clearTimeout(timer) }
        }, [liveAccount, eqNow, levNow, goalUtil, goalLimit, goalPerMin, goalPerMax])
        const applyGoal = async () => {
          setGoalBusy(true); setGoalMsg('')
          try {
            const r = await postJson('plan/goal', { goals: goalPayload() })
            if (r?.ok && r?.applied && r?.plan?.result) {
              setGoalPreview({ ok: true, feasible: true, plan: r.plan })
              setGoalMsg(`已应用：目标占用 ${r.plan.result.targetUtilizationPct}% · 约 ${r.plan.result.positions} 笔 × 单笔保证金 ${r.plan.result.perPositionMarginUsd}U；新开仓生效，已有持仓不变。`)
            } else {
              setGoalPreview(r?.plan ? { ok: false, feasible: false, error: r.error, plan: r.plan } : null)
              setGoalMsg(`未应用：${r?.error ?? '目标不可行'}`)
            }
          } catch (error) { setGoalMsg(`应用失败：${String(error?.message ?? error)}`) } finally { setGoalBusy(false) }
        }
        const manualDial = h('details', { 'data-sizing-manual': 'true', style: { marginTop: 2 } },
          h('summary', { style: { cursor: 'pointer', fontSize: 9.5, color: MUTED } }, `手动微调单笔占权益（当前 ${dialPct}% ≈ ${fmtMoney(eqNow * dialPct / 100)}U 名义 / 保证金≈${fmtMoney(eqNow * dialPct / 100 / levNow)}U）`),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('input', { type: 'range', min: 5, max: 50, step: 1, value: dialPct, 'data-sizing-dial-range': 'true', onChange: event => { setDialPct(Number(event.target.value)); setDialMsg('') }, style: { flex: 1, minWidth: 180, accentColor: BRAND } }),
              h('b', { 'data-sizing-dial-value': 'true', style: { fontSize: 13, minWidth: 42, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, `${dialPct}%`)),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('button', { type: 'button', 'data-sizing-dial-save': 'true', disabled: dialBusy, onClick: async () => { setDialBusy(true); setDialMsg(''); try { const res = await postJson('plan/apply', { positionMode: 'manual', singlePositionPct: dialPct / 100 }); setDialMsg(res?.ok ? `已保存：手动 ${dialPct}%（下一笔新开仓生效，已有持仓不动）` : `保存失败：${res?.error ?? '未知错误'}`) } catch (error) { setDialMsg(`保存失败：${String(error?.message ?? error)}`) } finally { setDialBusy(false) } }, style: { fontSize: 10, fontWeight: 650, padding: '4px 11px', borderRadius: 7, border: `1px solid ${BRAND}`, background: dialBusy ? MUTED : BRAND, color: '#fff', cursor: dialBusy ? 'wait' : 'pointer' } }, dialBusy ? '保存中…' : '保存手动拨盘'),
              dialMsg ? h('span', { 'data-sizing-dial-msg': 'true', style: { fontSize: 9, color: dialMsg.startsWith('已保存') ? DOWN : UP } }, dialMsg) : null,
              h('span', { style: { fontSize: 8.8, color: MUTED } }, '手动会覆盖目标模式设定的单笔占权益；风控上限保持不变。'))))
        if (!liveAccount) {
          return h('div', { 'data-sizing-dial': 'true', style: { border: `1px solid ${LINE}`, borderRadius: 9, padding: '8px 10px', background: 'rgba(255,255,255,0.55)', display: 'flex', flexDirection: 'column', gap: 6 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 10.5, fontWeight: 650, color: INK } }, '仓位拨盘 · 单笔占权益'),
              h('span', { style: { fontSize: 9, color: MUTED } }, `当前权益 ${fmtMoney(eqNow)} U · ${levNow}x · 可手动微调 5%–50%`)),
            manualDial,
            h('div', { style: { fontSize: 9, color: MUTED } }, '资金目标模式（按利用率/单笔范围自动配置）只适用于实盘账户。'))
        }
        const plan = goalPreview?.plan
        const res = plan?.result
        const okPlan = Boolean(goalPreview?.ok && plan?.feasible)
        const presets = [['steady', '稳健 25%'], ['balanced', '均衡 50%'], ['custom', '自定义']]
        const numInput = (value, onChange, attrs = {}) => h('input', { type: 'number', value, min: 5, step: 1, ...attrs, onChange: event => { setGoalPreset('custom'); setGoalMsg(''); onChange(event.target.value) }, style: { width: '100%', boxSizing: 'border-box', fontSize: 12, padding: '5px 7px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK } })
        return h('div', { 'data-sizing-dial': 'true', 'data-goal-preset': 'true', style: { border: `1px solid ${LINE}`, borderRadius: 9, padding: '9px 11px', background: 'rgba(255,255,255,0.55)', display: 'flex', flexDirection: 'column', gap: 7 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11.5, fontWeight: 700, color: INK } }, '仓位与资金目标'),
            h('span', { style: { fontSize: 9, color: MUTED } }, `权益 ${fmtMoney(eqNow)}U · 当前占用 ${(eqNow > 0 && Number.isFinite(Number(remoteData?.available)) ? ((eqNow - Number(remoteData.available)) / eqNow * 100).toFixed(1) : '—')}% · ${levNow}x`),
            h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 4 } }, presets.map(([id, label]) => h(Chip, { key: id, active: goalPreset === id, onClick: () => { setGoalPreset(id); setGoalMsg('') } }, label)))),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(110px, 1fr))', gap: 8, alignItems: 'end' } },
            h('label', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9.5, color: MUTED } }, '目标资金利用率（%）', h('input', { type: 'number', min: 5, max: 100, step: 5, value: goalUtil, 'data-goal-utilization': 'true', onChange: event => { setGoalPreset('custom'); setGoalMsg(''); setGoalUtil(event.target.value) }, style: { fontSize: 13, fontWeight: 650, padding: '5px 7px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK } }), h('span', { style: { fontSize: 8.5, color: MUTED } }, '已用保证金 ÷ 权益；当前不是目标值')),
            h('label', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9.5, color: MUTED } }, '持仓数量', h('select', { value: goalLimit, 'data-goal-positions': 'true', onChange: event => { setGoalPreset('custom'); setGoalMsg(''); setGoalLimit(event.target.value) }, style: { fontSize: 12, padding: '5px 7px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK } }, [['unlimited', '不限（按系统上限20笔）'], ...Array.from({ length: 20 }, (_, i) => [String(i + 1), `${i + 1} 笔`])].map(([v, l]) => h('option', { key: v, value: v }, l))), h('span', { style: { fontSize: 8.5, color: MUTED } }, '不限 = 按信号与资金自动，最多20笔')),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9.5, color: MUTED } }, '单笔保证金范围（U）',
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 4 } },
                h('input', { type: 'number', min: 0.01, step: 0.05, value: goalPerMin, 'data-goal-permin': 'true', onChange: event => { setGoalPreset('custom'); setGoalMsg(''); setGoalPerMin(event.target.value) }, style: { width: '50%', fontSize: 12, padding: '5px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK } }),
                h('span', null, '–'),
                h('input', { type: 'number', min: 0.01, step: 0.05, value: goalPerMax, 'data-goal-permax': 'true', onChange: event => { setGoalPreset('custom'); setGoalMsg(''); setGoalPerMax(event.target.value) }, style: { width: '50%', fontSize: 12, padding: '5px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK } })),
              h('span', { style: { fontSize: 8.5, color: MUTED } }, `按 ${levNow}x ≈ 名义 ${fmtMoney(Number(goalPerMin || 0) * levNow)}–${fmtMoney(Number(goalPerMax || 0) * levNow)}U；单笔上限约 ${fmtMoney(capMargin)}U 保证金`))),
          h('div', { 'data-goal-preview': 'true', style: { fontSize: 9.5, color: INK, lineHeight: 1.65, padding: '6px 8px', borderRadius: 7, background: 'rgba(127,127,127,0.06)', minHeight: 34 } },
            goalLoading && !plan ? '正在按当前权益计算…' : null,
            !goalLoading && !plan && goalMsg ? goalMsg : null,
            plan ? (okPlan
              ? h('div', null,
                  h('div', null, `应用后：约 ${res.positions} 笔 × 单笔保证金 ${res.perPositionMarginUsd}U（名义 ${res.perPositionNotionalUsd}U，占权益 ${res.perPositionPctEquity}%）→ 目标占用 ${res.targetMarginUsd}U（${res.expectedUtilizationPct}%）；总名义约 ${res.grossNotionalUsd}U（${res.grossExposureMult}× 权益）。`),
                  h('div', { style: { color: MUTED } }, `自动调整：单笔占权益 ${(Number(res.singlePositionPct) * 100).toFixed(1)}% · 仓位上限 ${res.maxPositionsSetting} 笔 · 总敞口上限 ${plan.patch?.sizing?.maxGrossPct}× · 组合热 ${plan.patch?.risk?.maxHeatPct}% · 组合名义 ${plan.patch?.risk?.maxPortfolioNotionalPct}% · 放宽多空/市场配额。`),
                  (plan.warnings || []).slice(0, 2).map((w, i) => h('div', { key: `gw-${i}`, style: { color: i === 0 ? WARN : MUTED, fontSize: 9 } }, w)))
              : h('div', { style: { color: WARN } }, `目标不可行：${plan.error ?? goalPreview?.error ?? goalMsg ?? '请调整目标或单笔范围'}`,
                  (plan.warnings || []).slice(0, 2).map((w, i) => h('div', { key: `gwx-${i}`, style: { color: MUTED, fontSize: 9 } }, w))))
              : null),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
            h('button', { type: 'button', 'data-goal-apply': 'true', disabled: goalBusy || goalLoading || !okPlan, onClick: () => { void applyGoal() }, style: { fontSize: 10.5, fontWeight: 650, padding: '5px 14px', borderRadius: 7, border: `1px solid ${BRAND}`, background: (goalBusy || goalLoading || !okPlan) ? MUTED : BRAND, color: '#fff', cursor: (goalBusy || goalLoading || !okPlan) ? 'not-allowed' : 'pointer' } }, goalBusy ? '应用中…' : '应用目标'),
            h('button', { type: 'button', 'data-goal-reset': 'true', onClick: () => { setGoalPreset('balanced'); setGoalUtil(50); setGoalLimit('unlimited'); setGoalMsg(''); }, style: { fontSize: 9.5, padding: '4px 9px', borderRadius: 7, border: `1px solid ${LINE}`, background: 'transparent', color: INK, cursor: 'pointer' } }, '恢复均衡'),
            goalMsg ? h('span', { 'data-goal-msg': 'true', style: { fontSize: 9, color: goalMsg.startsWith('已应用') ? DOWN : UP } }, goalMsg) : null),
          h('div', { style: { fontSize: 8.8, color: MUTED, lineHeight: 1.55 } }, '只调整仓位与风控限制，不改杠杆、止损止盈、熔断、强制开仓；已有持仓不重开/不加仓，新开仓生效。实际占用受可用信号、流动性与最小手数影响；占用越高回撤放大越明显。'),
          manualDial)
      })()
      if (liveAccount) {
        const available = Number.isFinite(remoteData?.available) ? remoteData.available : equity
        const usedMargin = Math.max(0, equity - available)
        const usePct = equity > 0 ? usedMargin / equity * 100 : 0
        return h(Section, { title: '实盘账户与持仓', hint: '只显示 OKX 交易所实时权益与真实持仓，不再混用纸面账本' },
          h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 14, flexWrap: 'wrap' } },
            h('div', null, h('div', { style: { fontSize: 9.5, color: MUTED } }, '交易所权益'), h('div', { style: { fontSize: 22, fontWeight: 650, fontVariantNumeric: 'tabular-nums' } }, fmtMoney(equity))),
            h('div', null, h('div', { style: { fontSize: 9.5, color: MUTED } }, '可用余额'), h('div', { style: { fontSize: 16, fontWeight: 600, fontVariantNumeric: 'tabular-nums' } }, fmtMoney(available))),
            h('div', { 'data-live-used-margin': 'true' }, h('div', { style: { fontSize: 9.5, color: MUTED } }, '已用保证金'), h('div', { style: { fontSize: 16, fontWeight: 600, fontVariantNumeric: 'tabular-nums' } }, `${fmtMoney(usedMargin)} U`)),
            h('div', { 'data-live-utilization': 'true' }, h('div', { style: { fontSize: 9.5, color: MUTED } }, '资金占用'), h('div', { style: { fontSize: 16, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: usePct >= 50 ? WARN : INK } }, `${usePct.toFixed(1)}%`)),
            h('div', null, h('div', { style: { fontSize: 9.5, color: MUTED } }, '持仓'), h('div', { style: { fontSize: 16, fontWeight: 600 } }, `${livePositions.length} 笔`)),
          ),
          livePositions.length
            ? h('div', { 'data-live-positions': 'true', style: { display: 'flex', flexDirection: 'column', gap: 3, marginTop: 6, overflowX: 'auto' } },
              h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(66px,1.1fr) 26px 64px 66px 66px 40px 58px 98px 34px', gap: 5, fontSize: 8.5, color: MUTED, padding: '0 4px' } },
                [['标的', 'left'], ['方向', 'center'], ['数量', 'right'], ['开仓价', 'right'], ['现价', 'right'], ['杠杆', 'right'], ['保证金', 'right'], ['浮动盈亏', 'right'], ['操作', 'center']].map(([label, align]) => h('span', { key: label, style: { textAlign: align } }, label))),
              livePositions.map(row => {
                const bp = bookByKey.get(String(row.key ?? '')) ?? {}
                const lev = Number(row.leverage ?? bp.leverage)
                const margin = Number(row.margin ?? bp.margin)
                const pnlPct = Number(row.unrealisedPct ?? bp.unrealisedPct)
                const liq = row.liquidation ?? bp.liquidation
                return h('div', { key: row.key, style: { display: 'grid', gridTemplateColumns: 'minmax(66px,1.1fr) 26px 64px 66px 66px 40px 58px 98px 34px', gap: 5, fontSize: 9.5, padding: '4px', borderTop: `1px solid ${LINE}`, alignItems: 'center' } },
                h('b', { style: { textAlign: 'left', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.key), h('span', { style: { color: row.side === 'long' ? UP : DOWN, textAlign: 'center' } }, row.side === 'long' ? '多' : '空'),
                h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, Number(row.qty ?? 0).toLocaleString('en-US', { maximumFractionDigits: 4 })),
                h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, fmtPrice(row.entry)),
                h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, fmtPrice(row.price ?? bp.price)),
                h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, Number.isFinite(lev) && lev > 0 ? `${lev}x` : '—'),
                h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, Number.isFinite(margin) ? (Math.abs(margin) < 0.01 ? margin.toFixed(4) : fmtMoney(margin)) : '—'),
                h('span', { style: { textAlign: 'right', color: pctColor(row.unrealised), fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, `${fmtMoney(row.unrealised ?? 0)}${Number.isFinite(pnlPct) ? ` (${pnlPct >= 0 ? '+' : ''}${Number(pnlPct).toFixed(2)}%)` : ''}`),
                h('span', { style: { textAlign: 'center' } }, h('button', { type: 'button', 'data-live-close': row.key, title: `手动平掉 ${row.key}（实盘 reduceOnly；只平该标的）`, onClick: () => { void closePositions(row.key) }, style: { fontSize: 9, padding: '1px 6px', borderRadius: 6, cursor: 'pointer', border: `1px solid ${LINE}`, background: 'transparent', color: INK } }, '平')))
              })
            )
            : h('div', { style: { fontSize: 10, color: MUTED, padding: '8px 0 2px' } }, '交易所当前没有合约持仓。'),
          h('div', { 'data-live-dial-note': 'true', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } },
            '资金目标只调整仓位与风控限制，不改杠杆、止损/止盈、熔断和强制开仓；已有持仓不重开、不加仓，新开仓按新拨盘生效；新开仓按合约步长就近取整，一手超过目标 1.75× 则跳过（不放大）。实际占用受信号数量、流动性与交易所最小手数影响，不保证达到目标；占用越高，回撤放大越明显。'),
          sizingDial,
        )
      }
      const base = session.baselineEquity ?? equity
      const runPnl = equity - base
      const open = liveAccount ? livePositions : bookPositions
      const totals = liveAccount ? { ...(stats.book?.totals ?? {}), freeMargin: snapshot.reconcile.available ?? equity } : (stats.book?.totals ?? {})
      const unrealised = open.reduce((sum, position) => sum + (position.unrealised ?? 0), 0)
      const cumulative = stats.pnl ?? 0
      const realised = cumulative - unrealised
      const peak = Math.max(equity, ...(stats.curve ?? []).map(point => Number(point.equity) || 0))
      return h(Section, { title: t('account.title'), hint: t('account.hint') },
        h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 10 } },
          h('span', { style: { fontSize: 22, fontWeight: 650, fontVariantNumeric: 'tabular-nums' } }, fmtMoney(equity)),
          h('span', { style: { fontSize: 11.5, color: pctColor(runPnl), paddingBottom: 3 } },
            `${runPnl >= 0 ? '+' : ''}${fmtMoney(runPnl)} · ${fmtPct(base ? (runPnl / base) * 100 : 0)}`),
        ),
        curve.length > 1
          ? h(LineChart, { points: curve, height: 84, base: base || null, area: true })
          : h('div', { style: { fontSize: 10, color: MUTED, padding: '10px 0 6px' } }, t('account.flat')),
        h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap' } },
          h(Stat, { label: '本轮盈亏', value: `${runPnl >= 0 ? '+' : ''}${fmtMoney(runPnl)}`, color: pctColor(runPnl), hint: '本轮权益减去本轮起始权益' }),
          h(Stat, { label: '累计已实现', value: fmtMoney(realised), color: pctColor(realised), hint: '累计盈亏减去当前未实现盈亏' }),
          h(Stat, { label: t('account.unrealised'), value: fmtMoney(unrealised), color: pctColor(unrealised) }),
          h(Stat, { label: '累计盈亏', value: `${cumulative >= 0 ? '+' : ''}${fmtMoney(cumulative)}`, color: pctColor(cumulative) }),
          h(Stat, { label: t('account.peak'), value: fmtMoney(peak) }),
          h(Stat, { label: t('account.drawdown'), value: `${(stats.maxDrawdownPct ?? 0).toFixed(2)}%`, color: (stats.maxDrawdownPct ?? 0) > 10 ? WARN : INK }),
          h(Stat, { label: t('account.winRate'), value: stats.winRate == null ? '—' : `${stats.winRate}%` }),
          h(Stat, { label: t('account.pf'), value: stats.profitFactor ?? '—' }),
        ),
        h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap' } },
          h(Stat, { label: t('account.margin'), value: `${totals.usedMarginPct ?? 0}%`, color: (totals.usedMarginPct ?? 0) > 60 ? WARN : INK }),
          h(Stat, { label: t('account.gross'), value: `${totals.grossPctOfEquity ?? 0}%` }),
          h(Stat, { label: t('account.free'), value: fmtMoney(totals.freeMargin ?? equity) }),
          h(Stat, { label: t('account.riskStop'), value: `${totals.riskAtStopPct ?? 0}%`, color: (totals.riskAtStopPct ?? 0) > 4 ? WARN : INK }),
        ),
        h('div', { style: { fontSize: 9.5, color: MUTED, display: 'flex', gap: 8, flexWrap: 'wrap' } },
          h('span', null, `${t('account.plan')}: ${t('account.perSymbol')} ≤ ${totals.maxSymbolPct ?? 20}% · ${t('account.grossCap')} ≤ ${totals.maxGrossPct ?? 150}%`),
        ),
        sizingDial,
        open.length
          ? h('div', { 'data-positions-table': 'true', style: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
              h('span', { style: { fontSize: 9.5, color: MUTED } }, `${t('account.positions')} ${open.length} · ${t('account.longs')} ${totals.longs ?? 0} / ${t('account.shorts')} ${totals.shorts ?? 0} · ${t('account.riskStop')} ${fmtMoney(totals.riskAtStop ?? 0)}`),
              h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 4, alignItems: 'center' } },
                h(Chip, { onClick: () => { void exportPlans() } }, state.busy === 'planExport' ? t('account.exporting') : t('account.exportPlan')),
                h('label', {
                  style: { fontSize: 9.5, padding: '1px 7px', borderRadius: 999, border: `1px solid ${LINE}`, color: MUTED, cursor: 'pointer' },
                  title: t('account.importPlanHint'),
                },
                state.busy === 'planImport' ? t('account.importing') : t('account.importPlan'),
                h('input', {
                  type: 'file',
                  accept: 'application/json,.json',
                  style: { display: 'none' },
                  onChange: event => { void importPlansFile(event?.target?.files?.[0] ?? null) },
                })),
                h(Chip, { onClick: () => { void closePositions() } }, state.busy === 'close' ? t('account.closing') : t('account.closeAll')),
              ),
            ),
            h('div', {
              style: {
                display: 'grid', alignItems: 'center', gap: 6, padding: '2px 0 3px',
                gridTemplateColumns: 'minmax(58px,1fr) 26px 60px 36px 52px 64px 64px 98px 64px 64px 28px',
                fontSize: 8.5, color: MUTED, borderBottom: `1px solid ${LINE}`,
              },
            },
            h('span', null, '标的'),
            h('span', { style: { textAlign: 'center' } }, '方向'),
            h('span', { style: { textAlign: 'right' } }, '数量'),
            h('span', { style: { textAlign: 'right' } }, '杠杆'),
            h('span', { style: { textAlign: 'right' } }, '保证金'),
            h('span', { style: { textAlign: 'right' } }, '开仓价'),
            h('span', { style: { textAlign: 'right' } }, '现价'),
            h('span', { style: { textAlign: 'right' } }, '浮动盈亏'),
            h('span', { style: { textAlign: 'right' } }, '止损'),
            h('span', { style: { textAlign: 'right' } }, '止盈'),
            h('span', { style: { textAlign: 'center' } }, '操作')),
            open.map(position => {
              const long = position.side === 'long'
              const liqNear = position.liquidationPct != null && position.liquidationPct < 8
              const rawQty = Number(position.qty)
              const qtyText = !Number.isFinite(rawQty) ? '—' : Math.abs(rawQty) < 0.001 ? rawQty.toExponential(2) : rawQty.toLocaleString('en-US', { maximumFractionDigits: 6 })
              const cols = 'minmax(58px,1fr) 26px 60px 36px 52px 64px 64px 98px 64px 64px 28px'
              const num = { textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
              const current = Number(position.price)
              const notional = Number(position.notional) || (Number.isFinite(current) ? Math.abs(rawQty * current) : 0)
              const lev = Number(position.leverage)
              const margin = Number(position.margin)
              return h('div', {
                key: position.key,
                style: { borderBottom: `1px solid ${LINE}`, padding: '4px 0' },
              },
              h('div', { style: { display: 'grid', alignItems: 'center', gap: 6, gridTemplateColumns: cols, fontSize: 10.5 } },
                h('span', { style: { fontWeight: 620, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: position.key }, position.label ?? position.key),
                h('span', { style: { color: long ? UP : DOWN, fontSize: 9.5, textAlign: 'center' } }, long ? '多' : '空'),
                h('span', { style: num, title: '持仓数量' }, qtyText),
                h('span', { style: num, title: '杠杆倍数' }, Number.isFinite(lev) && lev > 0 ? `${lev}x` : '—'),
                h('span', { style: num, title: '占用保证金' }, Number.isFinite(margin) ? (Math.abs(margin) < 0.01 ? margin.toFixed(4) : fmtMoney(margin)) : (lev > 0 ? (notional / lev).toFixed(4) : '—')),
                h('span', { style: num, title: '开仓均价' }, fmtPrice(position.entry ?? current)),
                h('span', { style: num, title: '当前标记价' }, fmtPrice(current)),
                h('span', { style: { ...num, color: pctColor(position.unrealised), fontWeight: 600 }, title: `浮动盈亏（当前名义市值 ${fmtMoney(notional)}）` },
                  `${(position.unrealised ?? 0) >= 0 ? '+' : ''}${fmtMoney(position.unrealised ?? 0)}${position.unrealisedPct != null ? ` (${Number(position.unrealisedPct) >= 0 ? '+' : ''}${Number(position.unrealisedPct).toFixed(2)}%)` : ''}`),
                h('span', { style: num, title: position.stop == null ? '未设止损' : `止损 ${fmtPrice(position.stop)}${position.stopPct != null ? `（距入场约 ${position.stopPct}%）` : ''}` }, position.stop == null ? '—' : fmtPrice(position.stop)),
                h('span', { style: num, title: position.takeProfit == null ? '未设止盈' : `止盈 ${fmtPrice(position.takeProfit)}${position.takeProfitPct != null ? `（距入场约 ${position.takeProfitPct}%）` : ''}` }, position.takeProfit == null ? '—' : fmtPrice(position.takeProfit)),
                h('button', {
                  type: 'button',
                  onClick: () => { void closePositions(position.key) },
                  style: { fontSize: 9, padding: '1px 6px', borderRadius: 6, cursor: 'pointer', border: `1px solid ${LINE}`, background: 'transparent', color: MUTED, justifySelf: 'center' },
                }, '平'),
              ),
              position.planExplain
                ? h('div', { style: { fontSize: 9, color: MUTED, padding: '2px 0 0 0', fontVariantNumeric: 'tabular-nums' } },
                  `${t('account.planTrace')}${position.planSource === 'override' ? ` · ${t('account.planOverride')}` : position.planSource === 'bias' ? ` · ${t('account.planBias')} ×${position.bias}` : ''} · ${position.planExplain}`)
                : null
              )
            }),
          )
          : null,
        (() => {
          const rows = Object.entries(stats.byInstrument ?? {})
            .map(([key, row]) => ({ key, ...row }))
            .filter(row => Number(row.trades) > 0)
            .sort((a, b) => Number(b.pnl ?? 0) - Number(a.pnl ?? 0))
            .slice(0, 8)
          if (!rows.length) return null
          return h('div', { style: { marginTop: 4, borderTop: `1px solid ${LINE}`, paddingTop: 6 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 } },
              h('span', { style: { fontSize: 9.5, color: MUTED } }, '分标的累计（全部轮次，按盈亏排序）'),
              h(HelpTip, { text: '单标的跨轮次的累计已实现盈亏；换手高但长期为负的标的应降低权重。' })),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(110px,1.4fr) 60px 60px 100px', gap: 6, fontSize: 8.5, color: MUTED, padding: '2px 4px', borderBottom: `1px solid ${LINE}` } },
              h('span', null, '标的'), h('span', { style: { textAlign: 'right' } }, '交易'), h('span', { style: { textAlign: 'right' } }, '胜率'), h('span', { style: { textAlign: 'right' } }, '累计盈亏')),
            rows.map(row => h('div', { key: row.key, style: { display: 'grid', gridTemplateColumns: 'minmax(110px,1.4fr) 60px 60px 100px', gap: 6, fontSize: 9.5, padding: '3px 4px', borderBottom: `1px solid ${LINE}` } },
              h('span', { style: { fontWeight: 600 } }, row.label ?? row.key),
              h('span', { style: { textAlign: 'right', color: MUTED } }, Number(row.trades ?? 0)),
              h('span', { style: { textAlign: 'right', color: MUTED } }, `${row.trades ? Math.round((Number(row.wins ?? 0) / Number(row.trades)) * 100) : 0}%`),
              h('span', { style: { textAlign: 'right', color: pctColor(row.pnl), fontVariantNumeric: 'tabular-nums' } }, `${Number(row.pnl ?? 0) >= 0 ? '+' : ''}${fmtMoney(row.pnl ?? 0)}`))) 
          )
        })(),
      )
    }

    function ReviewCard({ review, t }) {
      if (!review) return null
      return h(Section, {
        title: t('review.title'),
        hint: `${review.reasonText} · ${review.hours}h · ${review.trades} ${t('account.trades')}`,
      },
      h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '5px 9px', borderRadius: 8,
          background: 'rgba(120,132,150,0.06)', border: `1px solid ${LINE}`,
        },
      },
      h('span', { style: { fontSize: 9, color: MUTED } }, t('review.stoppedBecause')),
      h('span', { style: { fontSize: 10.5, color: INK, fontWeight: 600 } }, review.reasonText ?? '—'),
      review.reason
        ? h('span', { style: { fontSize: 9, color: MUTED, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' } }, review.reason)
        : null),
      review.strategies?.length
        ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
          h('span', { style: { fontSize: 9, color: MUTED } }, t('review.rulesVoted')),
          review.strategies.map(row => h('span', {
            key: row.id,
            style: { fontSize: 9.5, padding: '1px 7px', borderRadius: 999, border: `1px solid ${LINE}`, color: INK, fontVariantNumeric: 'tabular-nums' },
          }, `${row.id} ×${row.hits}`)))
        : null,
      h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap' } },
        h(Stat, { label: t('review.pnl'), value: `${review.pnl >= 0 ? '+' : ''}${fmtMoney(review.pnl)}`, color: pctColor(review.pnl) }),
        h(Stat, { label: t('review.pnlPct'), value: fmtPct(review.pnlPct), color: pctColor(review.pnlPct) }),
        h(Stat, { label: t('account.winRate'), value: review.winRate == null ? '—' : `${review.winRate}%` }),
        h(Stat, { label: t('account.pf'), value: review.profitFactor ?? '—' }),
        h(Stat, { label: t('review.goals'), value: `${review.goals.profitPct}% / -${review.goals.lossPct}%` }),
      ),
      review.byRegime?.length
        ? h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
          review.byRegime.map(row => h('span', {
            key: row.regime,
            style: { fontSize: 9.5, padding: '1px 7px', borderRadius: 999, border: `1px solid ${pctColor(row.pnl)}`, color: pctColor(row.pnl) },
          }, `${t(`regime.${row.regime}`)} ${row.n} · ${row.winRate ?? 0}% · ${row.pnl >= 0 ? '+' : ''}${row.pnl.toFixed(0)}`)),
        )
        : null,
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
        review.findings.map((line, index) => h('div', { key: index, style: { fontSize: 10.5, color: INK, lineHeight: 1.6 } }, `· ${line}`)),
      ),
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, borderTop: `1px dashed ${LINE}`, paddingTop: 6 } },
        h('span', { style: { fontSize: 9.5, color: MUTED } }, t('review.next')),
        review.nextIdeas.map((line, index) => h('div', { key: index, style: { fontSize: 10.5, color: BRAND, lineHeight: 1.6 } }, `→ ${line}`)),
      ),
      )
    }

    function SignalTable({ state, t, compact = false }) {
      const snapshot = state.snapshot ?? {}
      const instruments = [...(snapshot.instruments ?? [])].sort((a, b) => Math.abs(b.signal?.net ?? 0) - Math.abs(a.signal?.net ?? 0))
      const top = instruments[0]
      const topNet = Math.abs(top?.signal?.net ?? 0)
      return h(Section, {
        title: t('signals.title'),
        hint: top
          ? `${t('signals.hint')} · ${t('signals.top')} ${top.zh ?? top.key} ${topNet.toFixed(2)} / ${t('signals.gate')} ${top.market === 'cn' ? 0.18 : 0.24}`
          : t('signals.hint'),
        right: h('span', { style: { fontSize: 9.5, color: MUTED } },
          `${t('signals.latency')} ${snapshot.timing?.totalMs ?? '—'}ms`),
      },
      h('div', {
        style: { display: 'grid', gridTemplateColumns: 'minmax(0,1.2fr) 86px 92px 54px 1fr', gap: 6, fontSize: 9, color: MUTED, padding: '0 4px 3px' },
      },
      h('span', null, t('signals.name')), h('span', null, t('signals.regime')), h('span', null, t('signals.net')),
      h('span', null, t('signals.side')), h('span', { style: { textAlign: 'right' } }, `${t('signals.entry')} / ${t('signals.stop')} · ${t('signals.target')}`)),
      h('div', { style: { maxHeight: 330, overflowY: 'auto' } },
        instruments.slice(0, compact ? 4 : instruments.length).map(item => {
          const net = item.signal?.net ?? 0
          const gate = item.market === 'cn' ? 0.18 : 0.24
          const side = item.signal?.direction
          const near = side === 'flat' && Math.abs(net) >= gate - 0.06
          const color = side === 'long' ? UP : side === 'short' ? DOWN : near ? WARN : FLAT
          const label = side === 'long' ? t('side.long') : side === 'short' ? t('side.short') : near ? t('side.near') : t('side.flat')
          const plan = item.plan
          return h('div', {
            key: item.key,
            style: { display: 'grid', gridTemplateColumns: 'minmax(0,1.2fr) 86px 92px 54px 1fr', gap: 6, alignItems: 'center', padding: '3px 4px', borderBottom: `1px solid ${LINE}` },
          },
          h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
            h('span', { style: { fontSize: 11, fontWeight: 550, color: INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.zh ?? item.label),
            h('span', { style: { fontSize: 9, color: MUTED, display: 'flex', gap: 5 } },
              h('span', null, t(`market.${item.market}`)),
              h('span', { style: { color: pctColor(item.pct24) } }, fmtPct(item.pct24)),
              item.chan?.points?.length
                ? h('span', { style: { color: BRAND } }, t(`point.${item.chan.points[item.chan.points.length - 1].type}`))
                : null),
            (() => {
              const raw = item.signal?.contributions
              const votes = (Array.isArray(raw) ? raw : Object.entries(raw ?? {}).map(([id, value]) => ({ id, score: value })))
                .filter(vote => Number(vote.score) > 0)
                .sort((a, b) => Number(b.score) - Number(a.score))
                .slice(0, 4)
              if (votes.length === 0) return null
              return h('span', {
                title: (Array.isArray(raw) ? raw : []).map(vote => `${vote.id} ${vote.direction ?? ''} ${Number(vote.score ?? 0).toFixed(2)} · 权重${vote.weight ?? '—'}`).join('  '),
                style: { fontSize: 8.5, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
              }, votes.map(vote => `${vote.id} ${Number(vote.score).toFixed(2)}`).join(' · '))
            })()),
          h(RegimeChip, { regime: item.regime, t }),
          h(NetBar, { value: net }),
          h('span', { style: { fontSize: 10, color, fontWeight: 600 } }, label),
          h('span', {
            style: { fontSize: 9.5, color: plan ? INK : MUTED, textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
            title: plan ? '' : t('signals.reference'),
          },
          (() => {
            const levels = plan ?? item.reference
            if (!levels) return '—'
            return `${fmtPrice(levels.entry)} / ${fmtPrice(levels.stop)} · ${fmtPrice(levels.target1)}`
          })()),
          )
        }),
      ),
      )
    }

    // The cockpit's "what is the board doing, and why" surface. Every row is
    // derived from the same snapshot the engine acted on, so the displayed
    // regime, contributions and gate can be checked against the decision log.
    function AutotrainBadge() {
      const [train, setTrain] = useState(null)
      useEffect(() => {
        let stop = false
        const load = async () => {
          try {
            let next = await readJson(`${API}/autotrain/status`)
            if (!stop && next.enabled && next.status === 'running' && next.autoSession === false) {
              // One-time migration: a training switch created before session auto-start
              // should not sit forever without a paper run.
              try { await postJson('autotrain/session/start', {}); next = await readJson(`${API}/autotrain/status`) } catch { /* keep status */ }
            }
            if (!stop) setTrain(next)
          } catch { /* ignore */ }
        }
        void load()
        const timer = setInterval(load, 8000)
        return () => { stop = true; clearInterval(timer) }
      }, [])
      if (!train?.enabled) return null
      const p = train.progress ?? {}
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 9, fontWeight: 700, color: DOWN, border: `1px solid ${DOWN}66`, background: `${DOWN}18`, borderRadius: 999, padding: '2px 8px' } },
        h('span', { style: { width: 6, height: 6, borderRadius: 999, background: DOWN, boxShadow: `0 0 0 3px ${DOWN}22` } }),
        `训练中 ${Number(p.profitPct ?? 0).toFixed(1)}% / ${Number(p.targetProfitPct ?? 0).toFixed(0)}%`)
    }

    function AutotrainCard({ t, sessionRunning = true, onStart = null }) {
      const [train, setTrain] = useState(null)
      const [form, setForm] = useState({ targetDays: 30, targetProfitPct: 8, minTrades: 30, maxDrawdownPct: 12, fast: false })
      const [busy, setBusy] = useState(false)
      const [historyShown, setHistoryShown] = useState(6)
      const load = useCallback(async () => { try { setTrain(await readJson(`${API}/autotrain/status`)) } catch { /* keep previous */ } }, [])
      useEffect(() => { void load(); const timer = setInterval(() => { void load() }, train?.enabled ? 5000 : 15000); return () => clearInterval(timer) }, [load, train?.enabled])
      const start = async () => {
        setBusy(true)
        try {
          if (onStart) { await onStart(form); try { setTrain(await readJson(`${API}/autotrain/status`)) } catch { /* refresh later */ } }
          else setTrain(await postJson('autotrain/start', form))
        } finally { setBusy(false) }
      }
      const stop = async () => { setBusy(true); try { setTrain(await postJson('autotrain/stop', {})) } finally { setBusy(false) } }
      const p = train?.progress ?? {}
      // Old builds summed an undefined field and logged "本轮净盈亏 0.00"
      // before cutting risk. Keep the state, but do not present that bug as a
      // real trading decision.
      const history = [...(train?.history ?? [])]
        .filter(entry => !(entry.action === 'cut_risk' && entry.reason === '本轮净盈亏 0.00' && Number(entry.pnl ?? 0) === 0))
        .reverse()
      const actionText = { start: '启动', raise_risk: '提高风险', cut_risk: '降低风险', passed: '达标', time_review: '到期复盘', stop: '停止', auto_stop: '自动停止', defensive: '回撤保护' }
      const statusText = { running: '训练中', passed: '已达标 · 已止盈停止', review: '到期待复盘', defensive: '回撤保护', stopped: '已停止', failed: '已止损停止', idle: '未开始' }[train?.status] ?? '未开始'
      const pct = value => `${Math.max(0, Math.min(100, Number(value) || 0)).toFixed(1)}%`
      return h('div', { style: { marginTop: 8, padding: '9px 10px', border: `1px solid ${train?.enabled ? DOWN : LINE}`, borderRadius: 8, background: train?.enabled ? `${DOWN}09` : 'var(--dsw-alias-bg-layer-1)' } },
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 9 } },
          h('span', { style: { fontWeight: 700, color: INK } }, '自动训练'),
          h('span', { style: { color: train?.enabled ? (sessionRunning ? DOWN : WARN) : train?.status === 'passed' ? UP : MUTED, fontWeight: 600 } }, train?.enabled ? (sessionRunning ? '● 运行中' : '● 训练中 · 模拟盘未运行') : statusText),
          train?.enabled ? h('span', { style: { color: MUTED } }, `第 ${p.days ?? 0} 天 / 目标 ${p.targetDays ?? form.targetDays} 天`) : null,
          train?.enabled ? h(Chip, { onClick: stop, disabled: busy }, '停止训练') : h('label', { style: { display: 'flex', gap: 3, alignItems: 'center', fontSize: 8.5, color: MUTED, cursor: 'pointer' }, title: '快速积累：略降入场阈值，增加样本；仍受风险、回撤和仓位上限约束。' },
            h('input', { type: 'checkbox', checked: Boolean(form.fast), onChange: event => setForm(prev => ({ ...prev, fast: event.target.checked })) }), '快速积累'),
          train?.enabled ? null : h(Chip, { onClick: start, disabled: busy }, busy ? '启动中…' : '开始训练')),
        train?.enabled ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5, marginTop: 7 } },
          h('div', { style: { display: 'flex', gap: 14, alignItems: 'baseline', flexWrap: 'wrap', fontSize: 9, color: MUTED } },
            h('span', null, '本轮净盈亏 '),
            h('b', { style: { fontSize: 14, color: pctColor(p.pnl), fontVariantNumeric: 'tabular-nums' } },
              `${Number(p.pnl ?? 0) >= 0 ? '+' : ''}${fmtMoney(p.pnl ?? 0)}`),
            h('span', { style: { color: pctColor(p.profitPct), fontVariantNumeric: 'tabular-nums' } }, `${Number(p.profitPct ?? 0) >= 0 ? '+' : ''}${Number(p.profitPct ?? 0).toFixed(2)}%`),
            h('span', null, `权益 ${fmtMoney(p.equity ?? 0)} / 起始 ${fmtMoney(p.startEquity ?? 0)}`),
            h('span', null, `已实现 ${fmtMoney(p.realizedPnl ?? 0)}`)),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 8.5, color: MUTED } },
            h('span', { style: { width: 74 } }, '盈利进度'),
            h('div', { style: { flex: 1, height: 7, borderRadius: 4, background: 'var(--dsw-alias-bg-layer-2)', overflow: 'hidden' } },
              h('div', { style: { height: '100%', width: pct((p.profitPct ?? 0) / Math.max(1, p.targetProfitPct ?? 8) * 100), background: (p.profitPct ?? 0) >= 0 ? UP : DOWN, transition: 'width .4s' } })),
            h('span', { style: { width: 118, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, `${Number(p.profitPct ?? 0).toFixed(2)}% / ${Number(p.targetProfitPct ?? 8).toFixed(0)}%`)),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 8.5, color: MUTED } },
            h('span', { style: { width: 74 } }, '回撤'),
            h('div', { style: { flex: 1, height: 7, borderRadius: 4, background: 'var(--dsw-alias-bg-layer-2)', overflow: 'hidden' } },
              h('div', { style: { height: '100%', width: pct((p.drawdownPct ?? 0) / Math.max(1, p.maxDrawdownPct ?? 12) * 100), background: (p.drawdownPct ?? 0) >= (p.maxDrawdownPct ?? 12) * 0.8 ? DOWN : WARN, transition: 'width .4s' } })),
            h('span', { style: { width: 118, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, `${Number(p.drawdownPct ?? 0).toFixed(2)}% / ${Number(p.maxDrawdownPct ?? 12).toFixed(0)}%`)),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(100px,1fr))', gap: 4, marginTop: 2, fontSize: 8.5, color: MUTED } },
            h('span', null, `风险倍率 ×${Number(p.riskScale ?? 1).toFixed(2)}`),
            h('span', null, `最少 ${p.minTrades ?? form.minTrades} 笔`),
            h('span', null, `状态 ${statusText}`),
            h('span', null, `最近 ${train?.lastDecision ? new Date(train.lastDecision.at).toLocaleTimeString('zh-CN', { hour12: false }) : '—'}`),
            h('span', null, `已保存 ${train?.updatedAt ? new Date(train.updatedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '—'}`))) : h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(95px,1fr))', gap: 5, marginTop: 6 } },
          [['targetDays', '目标天数'], ['targetProfitPct', '目标盈利%'], ['minTrades', '最少笔数'], ['maxDrawdownPct', '最大回撤%']].map(([key, label]) =>
            h('label', { key, style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 8, color: MUTED } }, label,
              h('input', { type: 'number', value: form[key], min: 1, step: 1, onChange: event => setForm(prev => ({ ...prev, [key]: Number(event.target.value) })), style: { width: '100%', fontSize: 9, padding: '2px 4px', border: `1px solid ${LINE}`, borderRadius: 4, background: 'transparent', color: INK } })))),
        history.length ? h('div', { style: { marginTop: 8, borderTop: `1px dashed ${LINE}`, paddingTop: 6 } },
          h('div', { style: { fontSize: 8.5, color: MUTED, marginBottom: 4 } }, `反馈调整记录（${history.length}）· 人可全程看到训练器每次为什么改风险`),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            history.slice(0, historyShown).map((entry, index) => h('div', { key: `${entry.at}-${index}`, style: { display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 8.5, padding: '3px 0', borderBottom: `1px solid ${LINE}` } },
              h('span', { style: { width: 64, color: MUTED, fontVariantNumeric: 'tabular-nums' } }, new Date(entry.at).toLocaleTimeString('zh-CN', { hour12: false })),
              h('span', { style: { width: 68, color: entry.action === 'cut_risk' ? DOWN : entry.action === 'raise_risk' ? UP : INK, fontWeight: 600 } }, actionText[entry.action] ?? entry.action),
              h('span', { style: { flex: 1, color: MUTED } }, entry.reason),
              h('span', { style: { width: 50, textAlign: 'right', color: MUTED } }, `×${Number(entry.riskScale ?? 1).toFixed(2)}`))),
            history.length > historyShown ? h('div', { style: { marginTop: 3 } }, h(Chip, { onClick: () => setHistoryShown(prev => prev + 8) }, `加载更多（${history.length - historyShown}）`)) : null)) : null,
        h('div', { style: { fontSize: 8, color: MUTED, marginTop: 5, lineHeight: 1.6 } }, '边界：只调风险倍率/训练状态，不改止损止盈、不自动平仓；人工可随时停止。自动审批只处理系统训练通知，交易与剧本确认仍由你点。'))
    }

    function StrategyLoop({ t }) {
      const rows = [
        ['第 1 层 · 直接决定下单', '运行台：信号净分 → 阈值 → 仓位 → 纸面/实盘。只有这一层直接产生交易。'],
        ['第 2 层 · 世界画像', '世界分/政策/人物/笔记/剧本校准 → 方向倾斜、风险倍率、阈值偏移、策略权重；它改的是第 1 层的参数，不直接下单。'],
        ['第 3 层 · 证据与经验', '核心资产/经验验证/审计 → 单标的 bias 或禁止开仓；只在第 1 层生效。'],
        ['第 4 层 · 消息与人工', '消息中心/干预面板 → 人给方向扰动、风险倍率、阈值、禁开仓；训练器按盈利/回撤调风险。'],
      ]
      return h('div', { style: { marginTop: 8, padding: '8px 9px', border: `1px solid ${BRAND}`, borderRadius: 8, background: 'var(--dsw-alias-bg-layer-1)' } },
        h('div', { style: { fontSize: 10, fontWeight: 700, color: INK } }, '最直接影响运行台赚钱能力的一层'),
        h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 2, lineHeight: 1.7 } }, '下面四层从上到下穿透；只有“第 1 层”直接下单，其他层都是改它的参数。'),
        h('div', { style: { display: 'grid', gap: 3, marginTop: 5 } }, rows.map(([title, body]) => h('div', { key: title, style: { display: 'grid', gridTemplateColumns: '150px 1fr', gap: 6, fontSize: 8.5 } },
          h('span', { style: { color: title.startsWith('第 1') ? UP : INK, fontWeight: 600 } }, title),
          h('span', { style: { color: MUTED } }, body)))),
        h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 6, lineHeight: 1.8, borderTop: `1px dashed ${LINE}`, paddingTop: 5 } },
          h('div', null, '净分 = Σ(方向 × 强度 × 阶段亲和 × 调权) ÷ Σ(阶段亲和 × 调权)'),
          h('div', null, '阈值 = 0.24 + 世界/人工阈值偏移（A股 0.18）'),
          h('div', null, '单笔风险 = 权益 × risk% × 核心系数 × 世界倍率 × 训练倍率'),
          h('div', null, '仓位 = 单笔风险 ÷ 止损距离；世界/训练/人工只改预算，不改止损止盈')),
        h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 5, lineHeight: 1.7 } },
          '正常：按净分方向开仓；反向：只把开仓方向反过来，止损/止盈/持仓管理不变；影子：不新开仓、不下单，只观察信号与计划（已持仓照常管理）。'))
    }

/** Natural-language direction label for model-owned decision math (BasisPanel). */
const dirText = dir => dir === 'long' ? '做多' : dir === 'short' ? '做空' : dir === 'flat' ? '观望' : String(dir ?? '—')

function TacticalPanel({ state, t, compact = false }) {
      const snapshot = state.snapshot ?? {}
      const config = state.config ?? {}
      const instruments = [...(snapshot.instruments ?? [])].sort((a, b) => Math.abs(b.signal?.net ?? 0) - Math.abs(a.signal?.net ?? 0))
      const runtime = config.strategy_runtime ?? {}
      const mode = runtime.transform_mode ?? 'normal'
      const strategies = state.catalog?.strategies ?? []
      const weights = config.strategies?.weights ?? {}
      const disabled = new Set(config.strategies?.disabled ?? [])
      const markets = Object.entries(snapshot.byMarket ?? {})
      const setMode = (next) => {
        store.patch({ busy: 'mode', error: null })
        void postJson('config/strategy-runtime', { mode: next })
          .then(async data => {
            store.patch({ config: data.config ?? store.get().config, busy: null, note: `执行模式：${next}` })
            // 1.0.114: immediately re-evaluate + tick so the table/effective
            // directions and any entry/exit decisions change right away instead
            // of looking frozen until the next 60s loop tick.
            try { await loadAll({ tick: true }) } catch { /* next poll/loop will retry */ }
          })
          .catch(error => store.patch({ busy: null, error: String(error?.message ?? error) }))
      }
      const marketLabel = { crypto: '币圈', us: '美股', cn: 'A股' }
      const sideOf = (item) => item.signal?.direction === 'long' ? t('side.long') : item.signal?.direction === 'short' ? t('side.short') : Math.abs(item.signal?.net ?? 0) >= (item.market === 'cn' ? 0.18 : 0.24) - 0.06 ? t('side.near') : t('side.flat')
      // 1.0.114: show the EFFECTIVE execution direction under 正向/反向/影子,
      // matching the engine's final transform (applied after ensemble). Raw
      // signal stays visible underneath. Previously the table only showed the
      // raw signal, so the three mode chips appeared to do nothing.
      const transform = ['reverse', 'shadow'].includes(mode) ? mode : 'normal'
      const effectiveOf = (item) => {
        const raw = item.signal?.direction
        if (!['long', 'short'].includes(raw)) return 'flat'
        if (transform === 'shadow') return 'flat'
        return transform === 'reverse' ? (raw === 'long' ? 'short' : 'long') : raw
      }
      const rawCounts = { long: 0, short: 0, flat: 0 }
      const effectiveCounts = { long: 0, short: 0, flat: 0 }
      for (const item of instruments) {
        const raw = item.signal?.direction
        rawCounts[['long', 'short'].includes(raw) ? raw : 'flat'] += 1
        effectiveCounts[effectiveOf(item)] += 1
      }
      const modeLabel = transform === 'reverse' ? '反向（只反转入场方向，止损/止盈同步镜像）' : transform === 'shadow' ? '影子（暂停新开仓；已有仓位仍按止损止盈/风控管理）' : '正向（按信号方向开仓）'
      return h(Section, {
        title: '盘面与策略判定',
        hint: '同一份快照 · 盘面 → 策略贡献 → 净分 → 闸门',
        right: h('div', { style: { display: 'flex', gap: 4, alignItems: 'center' } },
          compact
            ? h(Chip, { onClick: () => store.patch({ view: 'tactical' }) }, '展开盘面策略')
            : [h('span', { key: 'label', style: { fontSize: 8.5, color: MUTED } }, '执行'),
              h(HelpTip, { key: 'mode-help', text: '正向：按信号方向开仓；反向：把最终入场方向反过来（止损/止盈镜像），用于验证信号是否长期反向；影子：暂停新开仓，已有仓位继续执行保护规则。' }),
              ...([['normal', '正向'], ['reverse', '反向'], ['shadow', '影子']].map(([id, label]) =>
                h(Chip, { key: id, active: mode === id, onClick: () => setMode(id) }, label))),
              h(Chip, { key: 'refresh', onClick: () => { void loadAll({ tick: true }) } }, '刷新盘面')]),
      },
      snapshot.recovery?.blocked
        ? h('div', { style: { marginBottom: 7, fontSize: 9.5, color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 7, padding: '5px 8px' } },
          `启动检查发现 ${snapshot.recovery.stale} 笔未确认历史订单（${(snapshot.recovery.orders ?? []).join('、')}）。已暂停新开仓，请到交易所核对；等待成交回放与账本核对。`)
        : null,
      snapshot.venue?.live && snapshot.reconcile?.ok !== true
        ? h('div', { style: { marginBottom: 7, fontSize: 9.5, color: '#b91c1c', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 7, padding: '5px 8px' } },
          snapshot.reconcile?.ok == null ? `实盘对账待确认 · ${snapshot.reconcile?.error ?? '等待交易所响应'} · 暂停新开仓` : `实盘对账不一致：账面缺失 ${snapshot.reconcile.missing?.length ?? 0} · 交易所多出 ${snapshot.reconcile.extra?.length ?? 0} · 方向相反 ${snapshot.reconcile.flipped?.length ?? 0}。已暂停新开仓，请核对交易所持仓。`)
        : null,
      h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 7 } },
        markets.length
          ? markets.map(([id, bucket]) => h('span', {
            key: id,
            style: { fontSize: 9, color: MUTED, border: `1px solid ${LINE}`, borderRadius: 6, padding: '2px 6px' },
          }, `${marketLabel[id] ?? id} · ${bucket.count} 标的 · 多 ${bucket.long} / 空 ${bucket.short} / 平 ${bucket.flat} · 均置信 ${Math.round((bucket.avgConviction ?? 0) * 100)}%`))
          : h('span', { style: { fontSize: 9, color: MUTED } }, '还没有盘面快照，启动量化后这里会自动刷新。')),
      compact ? null : h(StrategyLoop, { t }),
      compact ? null : h(StrategyLibrary, { t }),
      compact ? null : h('div', { 'data-tactical-mode': transform, style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 9, lineHeight: 1.6, padding: '5px 7px', borderRadius: 7, border: `1px solid ${transform === 'normal' ? LINE : WARN}`, background: transform === 'normal' ? 'transparent' : 'rgba(226,164,74,0.06)' } },
        h('b', { style: { color: transform === 'normal' ? INK : WARN } }, `当前执行模式：${modeLabel}`),
        h('span', { 'data-effective-summary': 'true', style: { color: MUTED } }, `有效执行：做多 ${effectiveCounts.long} / 做空 ${effectiveCounts.short} / 观望 ${effectiveCounts.flat}`),
        h('span', { style: { color: MUTED } }, `原始信号：做多 ${rawCounts.long} / 做空 ${rawCounts.short} / 观望 ${rawCounts.flat}`)),
      h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1.25fr) 78px 104px 70px minmax(0,1fr)', gap: 6, fontSize: 8.5, color: MUTED, padding: '0 4px 3px' } },
        h('span', null, '标的 / 趋势'), h('span', null, '净分'), h('span', null, '判定（信号→执行）'), h('span', null, '阈值'), h('span', null, '证据与计划')),
      h('div', { style: { maxHeight: 300, overflowY: 'auto', borderTop: `1px solid ${LINE}` } },
        instruments.map(item => {
          const net = item.signal?.net ?? 0
          const gate = item.market === 'cn' ? 0.18 : 0.24
          const contributions = Array.isArray(item.signal?.contributions) ? item.signal.contributions.slice(0, 3) : []
          const last = item.lastBar
          const plan = item.plan ?? item.reference
          const eff = effectiveOf(item)
          return h('div', {
            key: item.key,
            'data-tactical-row': 'true', 'data-tactical-key': item.key, 'data-effective-direction': eff, 'data-raw-direction': item.signal?.direction ?? 'flat',
            style: { display: 'grid', gridTemplateColumns: 'minmax(0,1.25fr) 78px 104px 70px minmax(0,1fr)', gap: 6, alignItems: 'start', padding: '4px 4px', borderBottom: `1px solid ${LINE}` },
          },
          h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
            h('span', { style: { fontSize: 10.5, color: INK, fontWeight: 550, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${item.zh ?? item.label} · ${item.label}`),
            h('span', { style: { fontSize: 8.5, color: MUTED, display: 'flex', gap: 5, flexWrap: 'wrap' } },
              h(RegimeChip, { regime: item.regime, t }),
              h('span', { style: { color: pctColor(item.pct24) } }, fmtPct(item.pct24)),
              h('span', { title: item.evidence?.reason ?? item.evidence?.source ?? '来源未知' }, `${item.dataQuality === 'live' ? (item.evidence?.closed ? '已收盘' : '形成中') : '行情降级'} · ${last?.ts ? evTime(last.ts) : '时间未知'}`))),
          h(NetBar, { value: net }),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
            h('span', { style: { fontSize: 9.5, color: eff === 'long' ? UP : eff === 'short' ? DOWN : MUTED, fontWeight: 650 } },
              transform === 'shadow' ? '影子 · 不开新仓' : transform === 'reverse' ? (eff === 'long' ? '反多' : eff === 'short' ? '反空' : '观望') : sideOf(item)),
            transform !== 'normal' ? h('span', { style: { fontSize: 8, color: MUTED, whiteSpace: 'nowrap' } }, `原信号 ${sideOf(item)}`) : null),
          h('span', { style: { fontSize: 9, color: MUTED, fontVariantNumeric: 'tabular-nums' } }, `${Math.round(gate * 100)}% · ${Math.round((item.signal?.conviction ?? 0) * 100)}%`),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
            h('span', { style: { fontSize: 8.5, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: contributions.map(c => `${c.id} ${c.direction} ${c.score} · 权重${c.weight}${c.reason ? ` · ${c.reason}` : ''}`).join('\n') },
              contributions.length ? contributions.map(c => `${c.id} ${c.score > 0 ? '+' : ''}${Number(c.score).toFixed(2)}`).join(' · ') : '无策略贡献'),
            h('span', { style: { fontSize: 8.5, color: MUTED } },
              plan ? `入 ${fmtPrice(plan.entry)} · 损 ${fmtPrice(plan.stop)} · 标 ${fmtPrice(plan.target1)}` : '仅观察，不生成委托'),
            h('span', { style: { fontSize: 8.5, color: MUTED } }, `${item.evidence?.source ?? '来源未知'} · ${item.latency?.totalMs ?? '—'}ms`)),
          )
        })),
      compact ? null : h('div', { style: { marginTop: 8, paddingTop: 7, borderTop: `1px dashed ${LINE}`, display: 'flex', flexDirection: 'column', gap: 4 } },
        h('div', { style: { fontSize: 9, color: MUTED } }, '组合策略 · 权重与开关（改完下一次快照生效）'),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 4 } },
          strategies.map(strategy => {
            const on = !disabled.has(strategy.id)
            const weight = Number(weights[strategy.id] ?? 1)
            return h('div', { key: strategy.id, style: { display: 'flex', gap: 4, alignItems: 'center', border: `1px solid ${LINE}`, borderRadius: 6, padding: '3px 6px' } },
              h('input', {
                type: 'checkbox', checked: on, title: on ? '关闭这条策略' : '启用这条策略',
                onChange: event => { void toggleRule(strategy.id, event.target.checked) },
              }),
              h('span', { style: { fontSize: 9.5, color: INK, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, strategy.name?.zh ?? strategy.id),
              h('input', {
                type: 'number', defaultValue: weight, min: 0, max: 3, step: 0.1,
                title: '权重，回车应用',
                onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); void weightRule(strategy.id, event.currentTarget.value) } },
                style: { width: 42, fontSize: 9, padding: '1px 3px', border: `1px solid ${LINE}`, borderRadius: 4, background: 'transparent', color: INK },
              }))
          })),
      ))
    }

    function NetGauge({ net, gate }) {
      const center = 50
      const half = Math.max(0, Math.min(1, Math.abs(net))) * 50
      const left = net >= 0 ? center : center - half
      const width = half
      return h('div', { style: { position: 'relative', height: 16, borderRadius: 8, background: 'var(--dsw-alias-bg-base)', border: `1px solid ${LINE}`, overflow: 'hidden' } },
        h('div', { style: { position: 'absolute', left: '50%', top: 0, bottom: 0, width: 1, background: MUTED, opacity: 0.5 } }),
        h('div', { style: { position: 'absolute', left: `${left}%`, top: 2, bottom: 2, width: `${width}%`, borderRadius: 6, background: net >= 0 ? UP : DOWN, opacity: 0.75 } }),
        h('div', { style: { position: 'absolute', left: `${center + gate * 50}%`, top: 0, bottom: 0, width: 1, background: UP } }),
        h('div', { style: { position: 'absolute', left: `${center - gate * 50}%`, top: 0, bottom: 0, width: 1, background: DOWN } }),
        h('div', { style: { position: 'absolute', left: 4, top: 1, fontSize: 8, color: MUTED } }, '空'),
        h('div', { style: { position: 'absolute', right: 4, top: 1, fontSize: 8, color: MUTED } }, '多'))
    }

    // "这一分怎么来的"：把策略合成、阶段判定、闸门与仓位公式摊开。
    // 每个数字都来自本轮快照，读到什么就能和决策日志逐项对上。
    function BasisPanel({ state, t }) {
      const snapshot = state.snapshot ?? {}
      const config = state.config ?? {}
      const stats = snapshot.stats ?? {}
      const equity = Number(stats.equity ?? 0)
      const items = [...(snapshot.instruments ?? [])]
        .filter(item => item.kind !== 'index')
        .sort((a, b) => Math.abs(b.signal?.net ?? 0) - Math.abs(a.signal?.net ?? 0))
      const [focus, setFocus] = useState(null)
      if (!items.length) {
        return h(Section, { title: '决策依据', hint: '盘面 → 阶段 → 策略 → 净分 → 闸门 → 仓位' },
          h('div', { style: { fontSize: 10, color: MUTED, padding: '18px 2px' } }, '还没有盘面快照。启动量化后，这里会按本轮真实数据展开公式。'))
      }
      const active = items.find(item => item.key === focus) ?? items[0]
      const signal = active.signal ?? {}
      const regime = active.regime ?? {}
      const f = regime.features ?? {}
      const gate = Number(signal.threshold ?? (active.market === 'cn' ? 0.18 : 0.24))
      const net = Number(signal.net ?? 0)
      const contribs = Array.isArray(signal.contributions) ? signal.contributions : []
      const sumScore = contribs.reduce((sum, c) => sum + Number(c.score ?? 0), 0)
      const sumWeight = contribs.reduce((sum, c) => sum + Number(c.weight ?? 0), 0)
      const weighted = Number(signal.weightedTotal ?? sumScore)
      const weightTotal = Number(signal.weightTotal ?? sumWeight)
      const derived = weightTotal > 0 ? weighted / weightTotal : 0
      const maxAbs = Math.max(0.01, ...contribs.map(c => Math.abs(Number(c.score ?? 0))))
      const plan = active.plan ?? active.reference
      const coreGate = (snapshot.core?.gates ?? []).find(g => g.key === active.key) ?? null
      const bias = coreGate?.action === 'block_open' ? 0 : coreGate?.action === 'reduce_risk' ? 0.5 : 1
      const riskPct = Number(config.sizing?.riskPerTrade ?? 0.01)
      const stopPct = Number(plan?.stopDistancePct ?? 0)
      const budget = equity > 0 && stopPct > 0 ? (equity * riskPct * bias) / (stopPct / 100) : null
      const position = (snapshot.stats?.book?.positions ?? []).find(p => p.key === active.key)
      const side = net >= gate ? '做多' : net <= -gate ? '做空' : '观望'
      const sideColor = net >= gate ? UP : net <= -gate ? DOWN : MUTED
      const gap = Math.abs(net) - gate
      // YUANSHI primary covers the symbol: direction/size/net come from the model
      // (on the fullmarket fast path classic contributions are intentionally not
      // computed), so the classic "Σscore ÷ Σweight" formula below would be 0/0.
      const modelOwned = signal.engine === 'yuanxi' && (active.yuanxi?.valid === true || active.fastPath === true)
      const check = (ok, text) => h('div', { key: text, style: { display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 9, lineHeight: 1.55 } },
        h('span', { style: { color: ok ? UP : MUTED, width: 10 } }, ok ? '●' : '○'),
        h('span', { style: { color: ok ? INK : MUTED } }, text))
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 9 } },
        snapshot.stale ? h('div', { style: { fontSize: 10, color: WARN, border: `1px solid ${LINE}`, borderRadius: 8, padding: '6px 9px', background: 'var(--dsw-alias-bg-layer-1)' } }, '当前显示的是上一轮持久化快照（重启后尚未产生新 tick）。启动量化后会刷新为实时数据；公式和阈值仍按这份快照计算。') : null,
        h(Section, { title: '决策依据', hint: '同一份快照：盘面 → 阶段 → 策略贡献 → 净分 → 阈值 → 仓位' },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 8 } },
            h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 9, padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-1)' } },
              h('div', { style: { fontSize: 9, color: MUTED, marginBottom: 4 } }, '合成公式（策略层）'),
              h('div', { style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 10.5, lineHeight: 1.8, color: INK } },
                'net = Σ(方向 × 强度 × 阶段亲和 × 调权)',
                h('br'), '      ÷ Σ(阶段亲和 × 调权)'),
              h('div', { style: { fontSize: 8.8, color: MUTED, marginTop: 4, lineHeight: 1.55 } },
                '阶段亲和来自当前 market regime；调权来自策略开关与权重。净分落在 [-1, 1]，越接近 ±1 越一致。')),
            h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 9, padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-1)' } },
              h('div', { style: { fontSize: 9, color: MUTED, marginBottom: 4 } }, '闸门公式（是否开仓）'),
              h('div', { style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 10.5, lineHeight: 1.8, color: INK } },
                `做多  net ≥ +${gate.toFixed(2)}`,
                h('br'), `做空  net ≤ -${gate.toFixed(2)}`,
                h('br'), '其余  观望（不下单）'),
              h('div', { style: { fontSize: 8.8, color: MUTED, marginTop: 4, lineHeight: 1.55 } },
                `A股阈值 0.18，美股/币 0.24，再由 AI 覆盖层微调；当前 ${active.market === 'cn' ? 'A股' : active.market === 'crypto' ? '币圈' : '美股'}阈值 ${gate.toFixed(3)}。`)),
            h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 9, padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-1)' } },
              h('div', { style: { fontSize: 9, color: MUTED, marginBottom: 4 } }, '交易时段（新开仓闸门）'),
              h('div', { style: { fontSize: 12, fontWeight: 650, color: WARN } }, signal.session?.label ?? '未记录时段'),
              h('div', { style: { fontSize: 9, color: MUTED, marginTop: 4, lineHeight: 1.6 } },
                `阈值 ×${signal.session?.thresholdMult ?? 1} · 风险预算 ×${signal.session?.riskMult ?? 1} · 净分 ×${signal.session?.netMult ?? 1}；${signal.session?.note ?? '时段模块未返回，按中性处理。'}`)),
          )),
        h(Section, { title: '选中标的的算账过程', hint: '点标的切换；所有数字来自本轮快照', right: h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' } },
          items.slice(0, 10).map(item => h(Chip, {
            key: item.key, active: item.key === active.key,
            onClick: () => setFocus(item.key),
          }, item.label))) },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1.15fr) minmax(0,1fr)', gap: 8, alignItems: 'start' } },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 7 } },
              h('div', { style: { display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' } },
                h('span', { style: { fontSize: 15, fontWeight: 700 } }, `${active.zh ?? active.label} · ${active.label}`),
                h('span', { style: { fontSize: 10, color: MUTED } }, `${active.market === 'crypto' ? '币圈' : active.market === 'cn' ? 'A股' : '美股'} · ${active.source ?? '—'} · ${active.latency?.totalMs ?? '—'}ms`),
                h('span', { style: { marginLeft: 'auto', fontSize: 12, fontWeight: 700, color: sideColor } }, `${side} · net ${net.toFixed(3)}`)),
              h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 5 } },
                h('div', { style: { fontSize: 9, color: MUTED } }, '净分从 −1 到 +1；绿区为做多阈值，红区为做空阈值'),
                h(NetGauge, { net, gate }),
                h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 9, color: MUTED } },
                  h('span', null, `多空分歧度 |net| = ${Math.abs(net).toFixed(3)}`),
                  h('span', null, `阈值 = ${gate.toFixed(3)}`),
                  h('span', { style: { color: gap >= 0 ? UP : WARN } }, gap >= 0 ? `已越过阈值 ${gap.toFixed(3)}` : `距阈值还差 ${Math.abs(gap).toFixed(3)}`))),
              h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 3 } },
                h('div', { style: { fontSize: 9, color: MUTED } }, '本标的的代入'),
                h('div', { style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 10, lineHeight: 1.8 } },
                  modelOwned
                    ? [`net = 模型方向(${dirText(signal.direction)}) × conviction = ${net.toFixed(3)}`,
                      h('br'), `模型 ${signal.modelVersion ?? '—'} · size ${fmtSize(signal.modelSize)} · modelNet ${Number(signal.modelNet ?? 0).toFixed(3)} · 阈值 ${gate.toFixed(3)} → ${side}`]
                    : [`net = ${weighted.toFixed(3)} ÷ ${weightTotal.toFixed(3)} = ${derived.toFixed(3)}`,
                      h('br'), `${derived.toFixed(3)} ${Math.abs(derived) >= gate ? (derived > 0 ? '≥' : '≤') : '<'} ${Math.abs(derived) >= gate ? (derived > 0 ? '+' : '−') : ''}${gate.toFixed(3)} → ${side}`]),
                h('div', { style: { fontSize: 8.8, color: MUTED } },
                  signal.vetoed ? 'AI 覆盖层已否决该标的，净分被强制归零。'
                    : signal.llmAdjust ? `AI 覆盖层微调 ${signal.llmAdjust > 0 ? '+' : ''}${signal.llmAdjust}；基础净分 ${Number(signal.baseNet ?? 0).toFixed(3)}。`
                      : '本标的没有 AI 覆盖层修正。')),
              h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px' } },
                h('div', { style: { fontSize: 9, color: MUTED, marginBottom: 4 } }, '策略贡献（按 |贡献| 排序）'),
                contribs.length ? contribs.map(c => h('div', { key: c.id, style: { display: 'grid', gridTemplateColumns: '92px 40px 46px 52px 1fr', gap: 5, alignItems: 'center', fontSize: 8.8, padding: '2px 0' } },
                  h('span', { style: { color: INK } }, c.id),
                  h('span', { style: { color: c.direction > 0 ? UP : c.direction < 0 ? DOWN : MUTED } }, c.direction > 0 ? '偏多' : c.direction < 0 ? '偏空' : '中性'),
                  h('span', { style: { color: MUTED, fontVariantNumeric: 'tabular-nums' } }, Number(c.strength ?? 0).toFixed(2)),
                  h('span', { style: { color: MUTED, fontVariantNumeric: 'tabular-nums' } }, `×${Number(c.weight ?? 0).toFixed(2)}`),
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: 4 } },
                    h('div', { style: { flex: 1, height: 5, background: 'var(--dsw-alias-bg-base)', borderRadius: 3, overflow: 'hidden' } },
                      h('div', { style: { width: `${Math.min(100, Math.abs(Number(c.score ?? 0)) / maxAbs * 100)}%`, height: '100%', background: Number(c.score ?? 0) >= 0 ? UP : DOWN } })),
                    h('span', { style: { width: 44, textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: Number(c.score ?? 0) >= 0 ? UP : DOWN } }, `${Number(c.score ?? 0) >= 0 ? '+' : ''}${Number(c.score ?? 0).toFixed(2)}`)))) : h('div', { style: { fontSize: 9, color: MUTED } }, '本轮没有策略给出有效分数。'),
                h('div', { style: { marginTop: 4, paddingTop: 4, borderTop: `1px dashed ${LINE}`, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 8.5, color: MUTED } },
                  modelOwned
                    ? '模型主决策：经典策略分不参与（仅保留模型贡献行）'
                    : `Σ贡献 = ${weighted.toFixed(3)} · Σ权重 = ${weightTotal.toFixed(3)}`)),
              h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 3 } },
                h('div', { style: { fontSize: 9, color: MUTED } }, '仓位与风控（同一套数字）'),
                budget
                  ? h('div', { style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 9.5, lineHeight: 1.8 } },
                    `名义上限 = 权益 ${fmtMoney(equity)} × 单笔风险 ${(riskPct * 100).toFixed(1)}% × 核心 ${bias.toFixed(2)} ÷ 止损 ${stopPct.toFixed(2)}%`,
                    h('br'), `≈ ${fmtMoney(budget)} · ${position ? `已有仓位 ${fmtMoney(position.notional)}` : '当前未开仓'}`)
                  : h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.7 } }, '没有止损距离或权益数据，暂不推算名义仓位。'),
                coreGate
                  ? h('div', { style: { fontSize: 8.8, color: coreGate.action === 'block_open' ? DOWN : WARN } }, `核心修正层：${coreGate.reason}（系数 ${bias.toFixed(2)}）`)
                  : h('div', { style: { fontSize: 8.8, color: MUTED } }, '核心修正层：无闸门，系数 1.00。'),
                h('div', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.55 } },
                  '止损距离 = max(1.35 × ATR14, 0.25% × 价格)；目标1 = 2.1R，目标2 = 3.57R。这里只展示口径，不构成建议。'))),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 7 } },
              h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 3 } },
                h('div', { style: { display: 'flex', gap: 6, alignItems: 'baseline' } },
                  h('span', { style: { fontSize: 10, fontWeight: 650 } }, `阶段判定 · ${regime.zh ?? regime.id ?? '—'}`),
                  h('span', { style: { marginLeft: 'auto', fontSize: 8.5, color: MUTED } }, `置信 ${Math.round((regime.confidence ?? 0) * 100)}%`)),
                check((regime.id === 'shock'), `冲击：|ret24| ${Number(f.ret24 ?? 0).toFixed(2)}% ≥5% 且 ATR分位 ${Math.round(f.atrPctile ?? 0)} ≥80，或 |ret6| ${Number(f.ret6 ?? 0).toFixed(2)}% ≥6%`),
                check((regime.id === 'squeeze'), `压缩：布林带宽分位 ${Math.round(f.bbWidthPctile ?? 0)} ≤18 且 ADX ${Number(f.adx ?? 0).toFixed(1)} <18`),
                check((regime.id === 'trendUp' || regime.id === 'trendDown'), `趋势：ADX ${Number(f.adx ?? 0).toFixed(1)} ≥20 且 |EMA20−EMA60| ${Number(f.emaGapPct ?? 0).toFixed(2)}% ≥0.04%`),
                check(regime.id === 'range', `其余归入区间震荡；两条时钟不一致时只降置信，不阻止快切。`),
                h('div', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.55, borderTop: `1px dashed ${LINE}`, paddingTop: 4 } },
                  `实际：ADX ${Number(f.adx ?? 0).toFixed(1)} · EMA差 ${Number(f.emaGapPct ?? 0).toFixed(2)}% · ATR分位 ${Math.round(f.atrPctile ?? 0)} · 带宽分位 ${Math.round(f.bbWidthPctile ?? 0)} · ret6 ${Number(f.ret6 ?? 0).toFixed(2)}% · ret24 ${Number(f.ret24 ?? 0).toFixed(2)}%`)),
              h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 3 } },
                h('div', { style: { fontSize: 9, color: MUTED } }, '为什么现在开/不开'),
                h('div', { style: { fontSize: 9.5, lineHeight: 1.65, color: side === '观望' ? WARN : sideColor } },
                  side === '观望'
                    ? `净分 ${net.toFixed(3)} 没有越过 ±${gate.toFixed(3)}，量化不会下单；本轮记录为观察。`
                    : `净分 ${net.toFixed(3)} 已越过 ±${gate.toFixed(3)}，方向 ${side}；随后由仓位公式与核心闸门决定是否真正开仓。`),
                signal.vetoed ? h('div', { style: { fontSize: 9, color: DOWN } }, 'AI 覆盖层否决：即使净分够，也不会开仓。') : null,
                active.market === 'cn' ? h('div', { style: { fontSize: 9, color: MUTED } }, 'A股仅用于分析选股，不参与执行。') : null),
              h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px' } },
                h('div', { style: { fontSize: 9, color: MUTED, marginBottom: 3 } }, '同一时刻的其他标的（按 |net|）'),
                items.slice(0, 8).map(item => {
                  const n = Number(item.signal?.net ?? 0)
                  const g = Number(item.signal?.threshold ?? (item.market === 'cn' ? 0.18 : 0.24))
                  return h('div', { key: item.key, style: { display: 'grid', gridTemplateColumns: '74px 52px 48px 1fr', gap: 4, fontSize: 8.8, padding: '2px 0', color: item.key === active.key ? INK : MUTED } },
                    h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.label),
                    h('span', { style: { textAlign: 'right', color: n >= g ? UP : n <= -g ? DOWN : MUTED } }, n.toFixed(3)),
                    h('span', { style: { textAlign: 'right' } }, `±${g.toFixed(2)}`),
                    h('span', { style: { color: n >= g || n <= -g ? (n > 0 ? UP : DOWN) : MUTED } }, n >= g ? '越过做多' : n <= -g ? '越过做空' : `差 ${(g - Math.abs(n)).toFixed(3)}`))
                })),
              h('div', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.6 } },
                '公式与阈值来自 strategies.js / regime.js / paper.js 的当前实现；改策略权重后下一轮快照生效。')))
      ))
    }

    function ExecutionTable({ state, t }) {
      const execution = state.execution ?? {}
      const events = execution.events ?? []
      const [stage, setStage] = useState('')
      const ledger = execution.orders
      const labels = { intent: '意图', sent: '已发送', acked: '已受理', unknown: '待核对', partially_filled: '部分成交',
        filled: '全部成交', rejected: '拒单', canceled: '撤单', expired: '过期' }
      const stamp = (ts) => {
        if (!ts) return '—'
        const date = new Date(ts)
        return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}:${String(date.getSeconds()).padStart(2, '0')}`
      }
      const actionZh = {
        'strategy-runtime': '策略模式', 'block_open': '禁止开仓', 'blocked': '已拦截',
        'control_expired': '控制到期', 'derisk': '降风险', 'reduce_risk': '降风险',
        'audit-auto': '审计自动处理', 'audit-fix': '审计修正', 'audit-ignore': '审计忽略',
        'audit-scan': '审计扫描', 'core-build': '核心重建', 'resume': '恢复',
      }
      const statusZh = { ok: '正常', running: '运行中', stopped: '已停止', applied: '已应用', blocked: '已拦截', rejected: '已拒绝', pending: '待处理', ignored: '已忽略', passed: '通过', failed: '失败' }
      const translateMode = value => String(value)
        .replace(/\bopen-long\b/gi, '开多').replace(/\bopen-short\b/gi, '开空')
        .replace(/\bclose-long\b/gi, '平多').replace(/\bclose-short\b/gi, '平空')
        .replace(/\bentry\b/gi, '开仓').replace(/\bexit\b/gi, '平仓')
        .replace(/\bnet\b/gi, '净分').replace(/\bnear-threshold\b/gi, '接近阈值')
        .replace(/\btrendUp\b/g, '趋势上行').replace(/\btrendDown\b/g, '趋势下行').replace(/\btrendRange\b/g, '趋势震荡')
        .replace(/\bneutral\b/gi, '中性').replace(/\blong\b/gi, '多').replace(/\bshort\b/gi, '空').replace(/\bflat\b/gi, '观望')
        .replace(/normal/gi, '正常').replace(/reverse/gi, '反向').replace(/shadow/gi, '影子')
      const actionText = event => {
        const key = `action.${event.action}`
        const text = t(key)
        return text === key ? (actionZh[event.action] ?? event.action ?? '—') : text
      }
      const detailText = (event) => {
        if (event.note) return translateMode(event.note)
        if (!event.reason) return ''
        const key = `note.${event.reason}`
        const text = t(key)
        return translateMode(text === key ? String(event.reason) : text)
      }
      return h(Section, {
        title: t('exec.title'),
        hint: t('exec.hint'),
        right: h('span', { style: { fontSize: 9.5, color: MUTED } }, `${t('exec.count')} ${execution.total ?? 0}`),
      },
      h('details', { style: { padding: '5px 0', fontSize: 11 } },
        h('summary', null, `交易所订单 · 待确认 ${ledger?.pending ?? '—'} / 共 ${ledger?.total ?? '—'}`),
        h('select', { value: stage, onChange: e => setStage(e.target.value), 'aria-label': '按订单状态筛选' },
          h('option', { value: '' }, '全部状态'), ...Object.entries(labels).map(([k,v]) => h('option', { key:k, value:k }, v))),
        !(ledger?.rows ?? []).some(row => !stage || row.status === stage) ? h('p', null, '当前记录中没有此类订单') : null,
        ...(ledger?.rows ?? []).filter(row => !stage || row.status === stage).map(row => h('details', { key: row.clientOrderId },
          h('summary', null, `${row.key} · ${row.venue} · ${labels[row.status] ?? row.status} · 成交 ${row.filledQty ?? '未知'} / ${row.qty}`),
          h('p', null, `${row.clientOrderId} · ${row.reduceOnly ? '减仓' : '开仓'} · 均价 ${row.avgPrice ?? '未知'} · 预留 ${row.reservedNotional ?? '未知'} USDT`),
          h('p', null, `成交偏差 ${row.executionDeviationUsd ?? '未知'} USDT · 手续费 ${row.feeKind === 'observed' ? '观测' : row.feeKind === 'inferred' ? '推断' : '未知'} ${row.feeCurrencies?.join('/') ?? ''} · 对账 ${row.reconciledAt ? evTime(row.reconciledAt) : '待核对'}`),
          h('p', null, (row.history ?? []).map(item => (labels[item.status] ?? item.status) + ' ' + stamp(item.at)).join(' → '))))),
      h('div', { style: { display: 'grid', gridTemplateColumns: '54px minmax(0,1fr) 54px 1fr 70px 52px', gap: 6, fontSize: 9, color: MUTED, padding: '0 4px 3px' } },
        h('span', null, t('exec.time')), h('span', null, t('exec.name')), h('span', null, t('exec.action')),
        h('span', null, t('exec.detail')), h('span', { style: { textAlign: 'right' } }, t('exec.price')), h('span', { style: { textAlign: 'right' } }, t('exec.latency'))),
      h('div', { style: { maxHeight: 190, overflowY: 'auto' } },
        events.length === 0
          ? h('div', { style: { fontSize: 10.5, color: MUTED, padding: '12px 2px' } }, t('exec.empty'))
          : events.map(event => h('div', {
            key: event.id,
            style: { display: 'grid', gridTemplateColumns: '54px minmax(0,1fr) 54px 1fr 70px 52px', gap: 6, alignItems: 'center', fontSize: 10, padding: '3px 4px', borderBottom: `1px solid ${LINE}` },
          },
          h('span', { style: { color: MUTED, fontVariantNumeric: 'tabular-nums' } }, stamp(event.ts)),
          h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, event.label ?? event.key ?? '—'),
          h('span', { style: { color: event.status === 'rejected' ? DOWN : INK } }, actionText(event)),
          h('span', { style: { color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            event.kind === 'trade'
              ? `${event.side === 'long' ? t('side.long') : t('side.short')} ${event.qty ?? ''}${event.pnl == null ? '' : ` · ${event.pnl >= 0 ? '+' : ''}${event.pnl}`}`
              : detailText(event)),
          h('span', { style: { textAlign: 'right', color: event.pnl == null ? MUTED : pctColor(event.pnl), fontVariantNumeric: 'tabular-nums' } },
            event.price == null ? (statusZh[event.status] ?? event.status ?? '—') : fmtPrice(event.price)),
          h('span', { style: { textAlign: 'right', color: MUTED, fontVariantNumeric: 'tabular-nums' } },
            event.latencyMs == null ? '—' : `${Math.round(event.latencyMs)}ms`),
          )),
      ),
      )
    }

    function StrategyCard({ state, t }) {
      const catalog = state.catalog ?? {}
      const strategies = catalog.strategies ?? []
      const bt = state.backtest
      return h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)', gap: 10, alignItems: 'start' } },
        h(Section, { title: t('strategy.title') },          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 7 } },
            strategies.map(strategy => h('div', {
              key: strategy.id,
              style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 2 },
            },
            h('div', { style: { display: 'flex', gap: 5, alignItems: 'baseline' } },
              h('span', { style: { fontSize: 11, fontWeight: 600, color: INK } }, strategy.name?.zh ?? strategy.id),
              h('span', { style: { fontSize: 8.5, color: MUTED, border: `1px solid ${LINE}`, borderRadius: 999, padding: '0 5px' } }, t(`family.${strategy.family}`))),
            h('span', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.5 } }, strategy.explain?.zh ?? ''),
            )),
          ),
        ),
        h(Section, {
          title: t('backtest.title'),
          hint: t('backtest.hint'),
          right: h('div', { style: { display: 'flex', gap: 4 } },
            ['BTCUSDT', 'ETHUSDT', 'NVDAUSDT', '600519'].map(key => h(Chip, {
              key,
              active: state.backtestKey === key,
              onClick: () => { void runBacktest(key) },
            }, key === '600519' ? '600519' : key.replace('USDT', '')))),
        },
        state.backtestBusy
          ? h('div', { style: { fontSize: 10.5, color: MUTED } }, t('backtest.busy'))
          : bt
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
                h(Stat, { label: t('account.trades'), value: bt.trades?.length ?? 0 }),
                h(Stat, { label: t('account.winRate'), value: bt.winRate == null ? '—' : `${bt.winRate}%` }),
                h(Stat, { label: t('account.pf'), value: bt.profitFactor ?? '—' }),
                h(Stat, { label: t('backtest.pnl'), value: fmtPct(bt.totalPnlPct), color: pctColor(bt.totalPnlPct) }),
                h(Stat, { label: t('account.drawdown'), value: `${(bt.maxDrawdownPct ?? 0).toFixed(2)}%` }),
              ),
              bt.applied
                ? h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' } },
                  h('span', { style: { fontSize: 9, color: MUTED } }, t('backtest.applied')),
                  [
                    `${t('backtest.threshold')} ${Number(bt.applied.threshold ?? 0).toFixed(2)}`,
                    `${t('backtest.stride')} ${bt.applied.stride ?? 1}`,
                    `${t('backtest.fees')} ${bt.applied.fees?.takerBps ?? 0}+${bt.applied.fees?.slippageBps ?? 0}bp`,
                    `${t('backtest.trail')} ${bt.applied.trail?.enabled === false ? t('backtest.off') : `${bt.applied.trail.beAtR}R → ${bt.applied.trail.trailR}R`}`,
                    `${t('backtest.disabled')} ${(bt.applied.disabled ?? []).length}`,
                    `${t('backtest.weights')} ${Object.keys(bt.applied.weights ?? {}).length}`,
                  ].map((text, index) => h('span', {
                    key: `ap${index}`,
                    style: { fontSize: 9, padding: '1px 6px', borderRadius: 999, border: `1px solid ${LINE}`, color: MUTED },
                  }, text)),
                )
                : null,
              h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.55 } }, t('backtest.disclaimer')),
              h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
                Object.entries(bt.byRegime ?? {}).map(([regime, row]) => h('span', {
                  key: regime,
                  style: { fontSize: 9, padding: '1px 6px', borderRadius: 999, border: `1px solid ${pctColor(row.totalPnlPct)}`, color: pctColor(row.totalPnlPct) },
                }, `${t(`regime.${regime}`)} ${row.trades} · ${row.winRate ?? 0}% · ${fmtPct(row.totalPnlPct)}`)),
              ),
            )
            : h('div', { style: { fontSize: 10.5, color: MUTED } }, t('backtest.idle')),
        ),
      )
    }

    function RiskStrip({ risk, t }) {
      if (!risk) return null
      const tone = risk.group === 'negative' ? DOWN : risk.group === 'positive' ? UP : FLAT
      const actionLabel = {
        derisk: t('risk.act.derisk'),
        lock: t('risk.act.lock'),
        stop: t('risk.act.stop'),
        notify: t('risk.act.notify'),
        off: t('risk.act.off'),
      }[risk.action] ?? risk.action
      return h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
          border: `1px solid ${risk.group === 'neutral' ? LINE : tone}`, borderRadius: 8, padding: '5px 8px',
        },
      },
      h('span', { style: { fontSize: 10, fontWeight: 600, color: tone } },
        risk.group === 'neutral' ? t('risk.calm') : `${risk.group === 'negative' ? t('risk.negative') : t('risk.positive')} · ${actionLabel}`),
      risk.triggers.length
        ? risk.triggers.slice(0, 4).map(trigger => h('span', {
          key: `${trigger.id}-${trigger.key ?? ''}`,
          style: { fontSize: 9.5, color: MUTED, border: `1px solid ${LINE}`, borderRadius: 999, padding: '0 6px' },
          title: trigger.key ?? '',
        }, `${t(`risk.rule.${trigger.id}`)}${typeof trigger.value === 'number' ? ` ${trigger.value.toFixed(2)}` : ''}`))
        : null,
      h('span', { style: { fontSize: 9.5, color: MUTED, marginLeft: 'auto' } },
        `${t('risk.dd')} ${(risk.drawdownPct ?? 0).toFixed(2)}% · ${t('risk.vel')} ${(risk.velocityPct ?? 0).toFixed(2)}%`),
      )
    }

    /** Small circled "?" whose tooltip explains the setting next to it. */
    function Hint({ text }) {
      if (!text) return null
      return h(HelpTip, { text })
    }

    /**
     * 连通测试结果。以前 401 只能显示成一串英文，用户无法判断是 passphrase 还是
     * 实盘/模拟盘搞错了——这里把「哪个环境、哪个错误码、该怎么修」直接摊开。
     */
    function VenueCheck({ check, t }) {
      if (!check) return null
      const tone = check.ok ? UP : DOWN
      const head = check.ok
        ? `${t('settings.ok')} ${check.latencyMs ?? 0}ms · ${check.instruments ?? 0} 合约${check.envLabel ? ` · ${check.envLabel}` : ''}${check.keys ? '' : ` · ${t('settings.publicOnly')}`}${check.balance ? ` · ${fmtMoney(check.balance.balance)} U` : ''}`
        : `${check.code ? `#${check.code} ` : ''}${String(check.error ?? '').slice(0, 90)}`
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, maxWidth: 420 } },
        h('span', { style: { fontSize: 9, color: tone, lineHeight: 1.45 } }, head),
        check.hint ? h('span', { style: { fontSize: 9, color: check.ok ? MUTED : WARN, lineHeight: 1.45 } }, check.hint) : null,
        check.corrected
          ? h('span', { style: { fontSize: 9, color: UP, lineHeight: 1.45 } },
            check.corrected === 'live' ? t('settings.envSwitchedLive') : t('settings.envSwitchedDemo'))
          : null,
        check.balance
          ? h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.45 } },
            `${t('settings.available')} ${fmtMoney(check.balance.available)} U · ${t('settings.openPositions')} ${check.openPositions ?? 0}`)
          : null,
      )
    }

    function Field({ label, hint, children }) {
      return h('label', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9.5, color: MUTED, minWidth: 0 } },
        h('span', { title: hint ?? '', style: { display: 'flex', alignItems: 'center', gap: 3 } }, label, h(Hint, { text: hint })),
        children)
    }

    function NumberInput({ value, onCommit, step = 0.5, min = 0, width = 74 }) {
      return h('input', {
        type: 'number',
        defaultValue: value ?? '',
        step,
        min,
        onBlur: event => {
          const parsed = Number(event.target.value)
          if (Number.isFinite(parsed)) onCommit(parsed)
        },
        style: { fontSize: 11, padding: '4px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK, width },
      })
    }

    function TextInput({ value, placeholder, onCommit, onChange, width = 150, password }) {
      const controlled = typeof onChange === 'function'
      const shared = {
        type: password ? 'password' : 'text',
        placeholder: placeholder ?? '',
        style: { fontSize: 11, padding: '4px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK, width },
      }
      if (controlled) {
        return h('input', {
          ...shared,
          value: value ?? '',
          onChange: event => onChange(event.target.value),
          onBlur: onCommit ? event => onCommit(event.target.value) : undefined,
        })
      }
      return h('input', { ...shared, defaultValue: value ?? '', onBlur: event => onCommit(event.target.value) })
    }

    // Classic × model control UI: option ids mirror yuanxi/arbitration.js.
    const CONTROL_UI_MODES = ['', 'classic_only', 'model_only', 'model_primary', 'model_primary_classic_aux', 'classic_primary_model_aux', 'blend', 'shadow_model', 'shadow_classic']
    const CONTROL_UI_DEFAULTS = {
      modelWeight: 0.5, classicWeight: 0.5, conflictAction: 'flat', agreeBoost: 1.0, conflictSize: 0.5,
      classicVetoConviction: 0.5, modelVetoConfidence: 0, modelPrimaryFallback: 'classic', auxPolicy: 'ignore',
      blendThreshold: null, modelLeadOnClassicFlat: false, uncoveredPolicy: 'classic',
    }

    function SettingsCard({ state, t, embedded = false }) {
      const config = state.config ?? {}
      const open = embedded || Boolean(state.settingsOpen)
      const busy = state.busy
      const margin = config.margin ?? { mode: 'isolated', leverage: 2 }
      const fees = config.fees ?? { takerBps: 4, slippageBps: 2, fundingAware: true }
      const llm = config.llm ?? { enabled: false, intervalMin: 10, baseUrl: '', model: '', hasKey: false }
      const notify = state.notify ?? { enabled: false, on: [], channels: [] }
      const notifyBusy = state.notifyBusy
      const risk = config.risk ?? { negative: {}, positive: {} }
      const exitOnStop = config.exitPolicy?.onStop ?? 'keep'
      const active = new Set(config.universe ?? [])
      // Classic × model control (config.yuanxi.control; absent/invalid mode = legacy).
      const controlRaw = config.yuanxi?.control && typeof config.yuanxi.control === 'object'
        ? config.yuanxi.control
        : (typeof config.yuanxi?.control === 'string' ? { mode: config.yuanxi.control } : {})
      const controlModeRaw = String(controlRaw.mode ?? config.yuanxi?.controlMode ?? '').trim().toLowerCase()
      const controlMode = CONTROL_UI_MODES.includes(controlModeRaw) ? controlModeRaw : ''
      const controlNum = (key, fallback) => (Number.isFinite(Number(controlRaw[key])) ? Number(controlRaw[key]) : fallback)
      const control = {
        modelWeight: Math.max(0, Math.min(1, controlNum('modelWeight', CONTROL_UI_DEFAULTS.modelWeight))),
        classicWeight: Math.max(0, Math.min(1, controlNum('classicWeight', CONTROL_UI_DEFAULTS.classicWeight))),
        conflictAction: ['flat', 'reduce', 'model', 'classic'].includes(String(controlRaw.conflictAction ?? '')) ? String(controlRaw.conflictAction) : CONTROL_UI_DEFAULTS.conflictAction,
        agreeBoost: Math.max(1, Math.min(1.5, controlNum('agreeBoost', CONTROL_UI_DEFAULTS.agreeBoost))),
        conflictSize: Math.max(0.05, Math.min(1, controlNum('conflictSize', CONTROL_UI_DEFAULTS.conflictSize))),
        classicVetoConviction: Math.max(0, Math.min(1, controlNum('classicVetoConviction', CONTROL_UI_DEFAULTS.classicVetoConviction))),
        modelVetoConfidence: Math.max(0, Math.min(1, controlNum('modelVetoConfidence', CONTROL_UI_DEFAULTS.modelVetoConfidence))),
        modelPrimaryFallback: ['classic', 'flat'].includes(String(controlRaw.modelPrimaryFallback ?? '')) ? String(controlRaw.modelPrimaryFallback) : CONTROL_UI_DEFAULTS.modelPrimaryFallback,
        auxPolicy: ['ignore', 'veto'].includes(String(controlRaw.auxPolicy ?? '')) ? String(controlRaw.auxPolicy) : CONTROL_UI_DEFAULTS.auxPolicy,
        blendThreshold: controlRaw.blendThreshold == null || controlRaw.blendThreshold === '' ? null : Math.max(0.01, Math.min(1, controlNum('blendThreshold', 0.24))),
        modelLeadOnClassicFlat: controlRaw.modelLeadOnClassicFlat === true || controlRaw.modelLeadOnClassicFlat === 1 || controlRaw.modelLeadOnClassicFlat === '1' || controlRaw.modelLeadOnClassicFlat === 'true',
        uncoveredPolicy: ['classic', 'flat'].includes(String(controlRaw.uncoveredPolicy ?? '')) ? String(controlRaw.uncoveredPolicy) : CONTROL_UI_DEFAULTS.uncoveredPolicy,
      }
      const saveControl = patch => { void saveSettings(patch, 'control') }
      const capital = config.capital ?? { source: 'manual', venue: 'okx', manualUsd: 100000, useFraction: 1 }
      const current = config
      const venueName = config.trading?.venue === 'binance' ? 'binance' : 'okx'
      const okx = config.trading?.okx ?? {}
      // 密钥只在用户真的输入新值时提交：输入框永远留空，已配置只显示掩码，
      // 避免把掩码（或空串）当成新密钥回存，把真密钥覆盖掉。
      const [draft, setDraft] = useState({ okxKey: '', okxSecret: '', okxPassphrase: '', key: '', secret: '' })
      // Full-market pool (~172 symbols): search + collapse so the settings card
      // stays usable. <=24 keys (the legacy 4/20 pools) render exactly as before
      // (no search box, no expand/select controls).
      const [poolQuery, setPoolQuery] = useState('')
      const [poolExpanded, setPoolExpanded] = useState(false)
      const [liveConfirm, setLiveConfirm] = useState(false)
      const liveEnabled = config.trading?.liveEnabled === true
      const tradingMode = config.trading?.mode === 'live' ? 'live' : 'paper'
      const updateDraft = (patch) => setDraft(previous => ({ ...previous, ...patch }))
      const saveDraftKeys = async (venueName) => {
        const payload = venueName === 'okx'
          ? {
            okxKey: draft.okxKey.trim() || undefined,
            okxSecret: draft.okxSecret.trim() || undefined,
            okxPassphrase: draft.okxPassphrase.trim() || undefined,
          }
          : { key: draft.key.trim() || undefined, secret: draft.secret.trim() || undefined }
        const filled = Object.values(payload).some(Boolean)
        if (filled) {
          await saveKeys(payload)
          setDraft(previous => ({ ...previous, okxKey: '', okxSecret: '', okxPassphrase: '', key: '', secret: '' }))
        }
        await testVenue(venueName)
      }
      const library = (state.snapshot?.library ?? []).filter(item => !/^(SH|SZ)?\d{6}$/.test(item.key))
      const allKeys = [...new Set([...active, ...library.map(item => item.key)])].filter(key => !/^(SH|SZ)?\d{6}$/.test(key))
      const POOL_COLLAPSED_COUNT = 24
      const poolKeyLabel = key => (key.endsWith('USDT') ? key.slice(0, -4) : key)
      const poolLibrary = new Map(library.map(item => [item.key, item]))
      const poolQueryNorm = String(poolQuery ?? '').trim().toUpperCase()
      const poolMatched = poolQueryNorm
        ? allKeys.filter(key => {
          const item = poolLibrary.get(key)
          return [key, poolKeyLabel(key), item?.label, item?.zh].some(value => String(value ?? '').toUpperCase().includes(poolQueryNorm))
        })
        : allKeys
      const poolLarge = allKeys.length > POOL_COLLAPSED_COUNT
      const poolVisible = poolLarge && !poolQueryNorm && !poolExpanded ? poolMatched.slice(0, POOL_COLLAPSED_COUNT) : poolMatched
      const poolSelectable = poolQueryNorm ? poolMatched : poolVisible
      const selectPoolVisible = () => {
        const next = new Set(active)
        for (const key of poolSelectable) next.add(key)
        if (!next.size) return
        void saveSettings({ universe: [...next].join(',') }, 'universe')
      }
      const toggleUniverse = key => {
        const next = new Set(active)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        if (!next.size) return
        void saveSettings({ universe: [...next].join(',') }, 'universe')
      }
      const addSymbol = raw => {
        const code = String(raw ?? '').trim().toUpperCase()
        if (!code) return
        if (!/^[A-Z0-9]{2,20}$/.test(code)) return
        const next = new Set(active)
        next.add(code)
        void saveSettings({ universe: [...next].join(',') }, 'universe')
      }
      // Classic × model control helpers (flat control* params -> config/save).
      const controlSelect = (labelKey, value, param, options) => h(Field, { label: t(labelKey) },
        h('select', {
          value,
          'data-control-param': param,
          onChange: event => saveControl({ [param]: event.target.value }),
          style: { fontSize: 10.5, padding: '4px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK },
        }, options.map(([v, labelKey2]) => h('option', { key: `${param}-${v}`, value: v }, t(labelKey2)))))
      const controlNumber = (labelKey, value, param, { step = 0.05, min = 0, max = 1 } = {}) => h(Field, { label: t(labelKey) },
        h(NumberInput, {
          value: value ?? '',
          step,
          min,
          width: 74,
          onCommit: v => saveControl({ [param]: Math.max(min, Math.min(max, Number(v))) }),
        }))
      const controlSummary = (() => {
        if (!controlMode) return t('settings.control.legacyNote')
        const parts = [t(`settings.control.mode.${controlMode}`)]
        if (controlMode === 'model_primary_classic_aux' || controlMode === 'classic_primary_model_aux') {
          parts.push(`${t('settings.control.agreeBoost')} ×${Number(control.agreeBoost).toFixed(2)}`)
          parts.push(`${t('settings.control.conflictAction')} ${t(`settings.control.conflict.${control.conflictAction}`)}`)
        }
        if (controlMode === 'blend') {
          parts.push(`${t('settings.control.weights')} ${Number(control.modelWeight).toFixed(2)} / ${Number(control.classicWeight).toFixed(2)}`)
          parts.push(`${t('settings.control.blendThreshold')} ${(control.blendThreshold ?? 0.24).toFixed(2)}`)
        }
        if (['model_primary', 'model_primary_classic_aux', 'blend'].includes(controlMode)) {
          parts.push(`${t('settings.control.modelPrimaryFallback')} ${t(`settings.control.fallback.${control.modelPrimaryFallback}`)}`)
        }
        if (controlMode === 'classic_primary_model_aux' && control.modelLeadOnClassicFlat) parts.push(t('settings.control.modelLeadOnClassicFlat'))
        if (controlMode === 'shadow_model' || controlMode === 'shadow_classic') parts.push(t('settings.control.shadowNote'))
        return parts.join(' · ')
      })()
      const controlFields = []
      if (controlMode) {
        if (controlMode === 'blend') {
          controlFields.push(
            controlNumber('settings.control.modelWeight', control.modelWeight, 'controlModelWeight'),
            controlNumber('settings.control.classicWeight', control.classicWeight, 'controlClassicWeight'),
            controlNumber('settings.control.blendThreshold', control.blendThreshold ?? 0.24, 'controlBlendThreshold', { step: 0.01, min: 0.01, max: 1 }),
            controlSelect('settings.control.modelPrimaryFallback', control.modelPrimaryFallback, 'controlModelPrimaryFallback', [['classic', 'settings.control.fallback.classic'], ['flat', 'settings.control.fallback.flat']]),
          )
        }
        if (controlMode === 'model_primary') {
          controlFields.push(controlSelect('settings.control.modelPrimaryFallback', control.modelPrimaryFallback, 'controlModelPrimaryFallback', [['classic', 'settings.control.fallback.classic'], ['flat', 'settings.control.fallback.flat']]))
        }
        if (controlMode === 'model_primary_classic_aux') {
          controlFields.push(
            controlNumber('settings.control.agreeBoost', control.agreeBoost, 'controlAgreeBoost', { step: 0.05, min: 1, max: 1.5 }),
            controlSelect('settings.control.conflictAction', control.conflictAction, 'controlConflictAction', [['flat', 'settings.control.conflict.flat'], ['reduce', 'settings.control.conflict.reduce'], ['model', 'settings.control.conflict.model'], ['classic', 'settings.control.conflict.classic']]),
            ...(control.conflictAction === 'reduce' ? [controlNumber('settings.control.conflictSize', control.conflictSize, 'controlConflictSize', { step: 0.05, min: 0.05, max: 1 })] : []),
            controlNumber('settings.control.classicVetoConviction', control.classicVetoConviction, 'controlClassicVetoConviction', { step: 0.05, min: 0, max: 1 }),
            controlSelect('settings.control.modelPrimaryFallback', control.modelPrimaryFallback, 'controlModelPrimaryFallback', [['classic', 'settings.control.fallback.classic'], ['flat', 'settings.control.fallback.flat']]),
            controlSelect('settings.control.auxPolicy', control.auxPolicy, 'controlAuxPolicy', [['ignore', 'settings.control.aux.ignore'], ['veto', 'settings.control.aux.veto']]),
          )
        }
        if (controlMode === 'classic_primary_model_aux') {
          controlFields.push(
            controlNumber('settings.control.agreeBoost', control.agreeBoost, 'controlAgreeBoost', { step: 0.05, min: 1, max: 1.5 }),
            controlSelect('settings.control.conflictAction', control.conflictAction, 'controlConflictAction', [['flat', 'settings.control.conflict.flat'], ['reduce', 'settings.control.conflict.reduce'], ['model', 'settings.control.conflict.model'], ['classic', 'settings.control.conflict.classic']]),
            ...(control.conflictAction === 'reduce' ? [controlNumber('settings.control.conflictSize', control.conflictSize, 'controlConflictSize', { step: 0.05, min: 0.05, max: 1 })] : []),
            controlNumber('settings.control.modelVetoConfidence', control.modelVetoConfidence, 'controlModelVetoConfidence', { step: 0.05, min: 0, max: 1 }),
            controlSelect('settings.control.auxPolicy', control.auxPolicy, 'controlAuxPolicy', [['ignore', 'settings.control.aux.ignore'], ['veto', 'settings.control.aux.veto']]),
            h(Field, { label: t('settings.control.modelLeadOnClassicFlat') },
              h(Chip, {
                active: control.modelLeadOnClassicFlat === true,
                onClick: () => saveControl({ controlModelLeadOnClassicFlat: control.modelLeadOnClassicFlat !== true }),
              }, control.modelLeadOnClassicFlat === true ? t('settings.control.on') : t('settings.control.off'))),
          )
        }
        controlFields.push(controlSelect('settings.control.uncoveredPolicy', control.uncoveredPolicy, 'controlUncoveredPolicy', [['classic', 'settings.control.uncovered.classic'], ['flat', 'settings.control.uncovered.flat']]))
      }
      const header = embedded ? null : h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
        h('span', { style: { fontSize: 12.5, fontWeight: 650, color: INK } }, t('settings.title')),
        h('span', { style: { fontSize: 9.5, color: MUTED } }, t('settings.hint')),
        busy ? h('span', { style: { fontSize: 9.5, color: BRAND } }, t('settings.saving')) : null,
        h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
          h(Chip, { onClick: () => store.patch({ settingsOpen: !open }) }, open ? t('settings.collapse') : t('settings.expand')),
        ),
      )
      if (!open && !embedded) {
        return h('section', {
          style: { border: `1px solid ${LINE}`, borderRadius: 10, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 },
        }, header, h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 9.5, color: MUTED } },
          h('span', null, `${t('settings.exitLabel')} ${exitOnStop === 'close' ? t('settings.exitClose') : t('settings.exitKeep')}`),
          h('span', null, `${t('settings.margin')} ${margin.mode === 'cross' ? t('settings.cross') : t('settings.isolated')} ${margin.leverage}x`),
          h('span', null, `${t('settings.fee')} ${fees.takerBps}+${fees.slippageBps}bp`),
          h('span', null, `${t('settings.pool')} ${active.size}`),
          h('span', null, `${t('settings.llm')} ${llm.enabled ? `${llm.intervalMin}min` : t('settings.off')}`),
        ))
      }
      return h('section', {
        style: { border: `1px solid ${LINE}`, borderRadius: 10, padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 10 },
      },
      header,
      h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 } },
        // ---- liveEnabled: 实盘开关（用户反馈设置里找不到；后端 config/save 支持）
        // 它只是“允许实盘”的硬闸门：不会自动切 mode、不会下单；实盘仍需
        // OKX 实盘 key、simulated=false，以及模型接入里显式确认/flatten。
        h('div', { 'data-live-enabled-card': 'true', style: { gridColumn: '1 / -1', border: `1px solid ${liveEnabled ? UP : WARN}`, borderRadius: 10, padding: '9px 11px', background: liveEnabled ? 'rgba(48,164,108,.06)' : 'rgba(226,164,74,.06)', display: 'flex', flexDirection: 'column', gap: 6 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11.5, fontWeight: 750, color: INK } }, '实盘开关（liveEnabled）'),
            h('span', { style: { fontSize: 9.5, fontWeight: 700, color: liveEnabled ? UP : WARN, border: `1px solid ${liveEnabled ? UP : WARN}`, borderRadius: 999, padding: '1px 7px' } }, liveEnabled ? '已开启' : '未开启'),
            h('span', { style: { fontSize: 9.5, color: MUTED } }, `当前交易模式：${tradingMode === 'live' ? '实盘 live' : '模拟盘 paper'}`)),
          h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.65 } },
            '这是“允许真实下单”的总开关：只在这里打开它不会立刻下单、不会自动把 paper 改成 live，也不会绕过风控/确认。要把模型用于实盘，还需要：① OKX 实盘 API Key / Secret / Passphrase 已保存；② OKX simulated=false；③ 在「元始 → 模型与接入」点「用于实盘」并确认（有持仓需 flatten）。纸面模拟盘不需要打开它。'),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
            !liveEnabled
              ? (liveConfirm
                ? [
                  h(Chip, { 'data-live-enabled-confirm': 'true', onClick: () => { setLiveConfirm(false); void saveSettings({ liveEnabled: true }) } }, '确认开启（仍不会立即下单）'),
                  h(Chip, { onClick: () => setLiveConfirm(false) }, '取消'),
                ]
                : h(Chip, { 'data-live-enabled-toggle': 'true', onClick: () => setLiveConfirm(true) }, '开启实盘开关…'))
              : h(Chip, { 'data-live-enabled-toggle': 'true', onClick: () => { setLiveConfirm(false); void saveSettings({ liveEnabled: false }) } }, '关闭实盘开关'),
            h('span', { style: { fontSize: 9, color: MUTED } },
              `API key：${okx.hasKeys ? '已配置' : '未配置'} · OKX simulated：${okx.simulated === false ? 'false（实盘）' : okx.simulated === true ? 'true（模拟）' : '未确认'} · 模型接入的“实盘可用”还取决于持仓/确认`)),
          (!liveEnabled && okx.hasKeys !== true)
            ? h('div', { style: { fontSize: 9, color: WARN, lineHeight: 1.55 } }, '还没配置 API key；现在可以只打开开关，但实盘仍不可用。要实盘：先填好下方 OKX 实盘密钥并保存/测试，再打开此开关，最后在「模型与接入」确认切换到实盘。')
            : null,
        ),
        // ---- capital: 本金从哪来，决定 1% 到底是多少钱
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', { style: { fontSize: 10, fontWeight: 600, color: INK, display: 'flex', alignItems: 'center', gap: 4 } },
            t('settings.capitalTitle'), h(Hint, { text: t('settings.capitalTip') })),
          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
            h(Chip, { active: (capital?.source ?? 'manual') !== 'venue', onClick: () => { void saveSettings({ capitalSource: 'manual' }) } }, t('settings.capitalManual')),
            h(Chip, { active: capital?.source === 'venue', onClick: () => { void saveSettings({ capitalSource: 'venue' }) } }, t('settings.capitalVenue')),
          ),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'flex-end', flexWrap: 'wrap' } },
            h(Field, { label: t('settings.capitalManualUsd') },
              h(NumberInput, { value: capital?.manualUsd ?? 100000, step: 100, min: 10, width: 88, onCommit: value => { void saveSettings({ manualUsd: value }) } })),
            h(Field, { label: t('settings.capitalFraction') },
              h(NumberInput, { value: Math.round((capital?.useFraction ?? 1) * 100), step: 5, min: 5, width: 54, onCommit: value => { void saveSettings({ useFraction: Math.max(0.05, Math.min(1, value / 100)) }) } })),
            h(Chip, { onClick: () => { store.patch({ capitalBusy: 'refresh' }); void loadCapital({ force: true }).then(() => store.patch({ capitalBusy: null })) } },
              state.capitalBusy === 'refresh' ? t('settings.saving') : t('settings.capitalRefresh')),
          ),
          h('span', { style: { fontSize: 9.5, color: INK, lineHeight: 1.55 } },
            state.capital?.plan
              ? `${t('settings.capitalNow')} ${fmtMoney(state.capital.plan.equity)} U · ${state.capital.plan.note}`
              : t('settings.capitalUnknown')),
          state.capital?.venue?.ok === false ? h('span', { style: { fontSize: 9, color: WARN, lineHeight: 1.5 } }, String(state.capital.venue.error ?? '')) : null,
          h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.5 } }, t('settings.capitalHint')),
        ),
        // ---- defaults from history
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', { style: { fontSize: 10, fontWeight: 600, color: INK, display: 'flex', alignItems: 'center', gap: 4 } },
            t('settings.defaultsTitle'), h(Hint, { text: t('settings.defaultsTip') })),
          state.defaults?.enough
            ? h('div', { style: { fontSize: 9.5, color: INK, lineHeight: 1.6 } },
                `${t('settings.defaultsSuggest')} 止盈 ${state.defaults.suggested.profitPct}% · 止损 ${state.defaults.suggested.lossPct}% · ${state.defaults.suggested.hours}h · ${state.defaults.suggested.maxTrades} 笔`,
                h('div', { style: { color: MUTED } },
                  `${t('settings.defaultsSample')} ${state.defaults.runs}/${state.defaults.totalRuns} · ${t('settings.defaultsActual')} ${state.defaults.observed.actualHours ?? '—'}h · ${state.defaults.observed.actualTrades ?? '—'} 笔`),
              )
            : h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } },
                `${t('settings.defaultsNotEnough')}（${state.defaults?.runs ?? 0}/${state.defaults?.totalRuns ?? 0}）`),
          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
            h(Chip, {
              active: false,
              title: state.defaults?.enough ? undefined : t('settings.defaultsNotEnough'),
              onClick: () => { if (state.defaults?.enough) void applyDefaults() },
            }, state.defaultsBusy === 'apply' ? t('settings.saving') : t('settings.defaultsApply')),
            h(Chip, { onClick: () => { void loadDefaults() } }, t('settings.defaultsReload')),
            current?.startGoals
              ? h('span', { style: { fontSize: 9, color: MUTED, alignSelf: 'center' } },
                  `${t('settings.defaultsCurrent')} ${current.startGoals.profitPct}% / ${current.startGoals.lossPct}% / ${current.startGoals.hours}h / ${current.startGoals.maxTrades}`)
              : null,
          ),
          state.defaultsNote ? h('span', { style: { fontSize: 9, color: state.defaultsNote === 'defaults.applied' ? DOWN : WARN } }, t(state.defaultsNote)) : null,
        ),
        // ---- execution policy
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', { style: { fontSize: 10, fontWeight: 600, color: INK, display: 'flex', alignItems: 'center', gap: 4 } },
            t('settings.execTitle'), h(Hint, { text: t('settings.execTip') })),
          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
            h(Chip, { active: exitOnStop === 'keep', onClick: () => { void saveSettings({ onStop: 'keep' }) } }, t('settings.exitKeep')),
            h(Chip, { active: exitOnStop === 'close', onClick: () => { void saveSettings({ onStop: 'close' }) } }, t('settings.exitClose')),
          ),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'flex-end', flexWrap: 'wrap' } },
            h(Field, { label: t('settings.margin'), hint: t('settings.marginTip') },
              h('div', { style: { display: 'flex', gap: 4 } },
                h(Chip, { active: margin.mode !== 'cross', onClick: () => { void saveSettings({ margin: 'isolated' }) } }, t('settings.isolated')),
                h(Chip, { active: margin.mode === 'cross', onClick: () => { void saveSettings({ margin: 'cross' }) } }, t('settings.cross')),
              )),
            h(Field, { label: t('settings.leverage'), hint: t('settings.leverageTip') },
              h(NumberInput, { value: margin.leverage, step: 1, min: 1, onCommit: value => { void saveSettings({ leverage: value }) } })),
            h(Chip, { onClick: () => { void applyVenue() } }, busy === 'venueApply' ? t('settings.saving') : t('settings.applyVenue')),
          ),
          h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.5 } }, t('settings.marginHint')),
        ),
        // ---- costs
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', { style: { fontSize: 10, fontWeight: 600, color: INK, display: 'flex', alignItems: 'center', gap: 4 } },
            t('settings.costTitle'), h(Hint, { text: t('settings.costTip') })),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            h(Field, { label: t('settings.taker'), hint: t('settings.takerTip') },
              h(NumberInput, { value: fees.takerBps, step: 0.5, onCommit: value => { void saveSettings({ takerBps: value }) } })),
            h(Field, { label: t('settings.slippage'), hint: t('settings.slippageTip') },
              h(NumberInput, { value: fees.slippageBps, step: 0.5, onCommit: value => { void saveSettings({ slippageBps: value }) } })),
            h(Field, { label: t('settings.funding'), hint: t('settings.fundingTip') },
              h('div', { style: { display: 'flex', gap: 4 } },
                h(Chip, { active: fees.fundingAware !== false, onClick: () => { void saveSettings({ fundingAware: true }) } }, t('settings.on')),
                h(Chip, { active: fees.fundingAware === false, onClick: () => { void saveSettings({ fundingAware: false }) } }, t('settings.off')),
              )),
          ),
          h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.5 } }, t('settings.costHint')),
        ),
        // ---- keys
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', { style: { fontSize: 10, fontWeight: 600, color: INK } },
            `${t('settings.keysTitle')} · ${t(`settings.venueName.${venueName}`)}`),
          h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' } },
            h('span', { style: { fontSize: 9, color: MUTED, display: 'flex', alignItems: 'center', gap: 3 } },
              t('settings.venueLabel'), h(Hint, { text: t('settings.venueTip') })),
            h(Chip, { active: venueName === 'okx', onClick: () => { void saveSettings({ venue: 'okx' }) } }, 'OKX 欧易'),
            h(Chip, { active: venueName === 'binance', onClick: () => { void saveSettings({ venue: 'binance' }) } }, 'Binance 币安'),
          ),
          venueName === 'okx'
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h(Field, { label: 'API Key', hint: t('settings.okxKeyTip') },
                  h(TextInput, {
                    value: draft.okxKey,
                    placeholder: okx.keyMask ?? t('settings.noKeys'),
                    width: 132,
                    onChange: value => updateDraft({ okxKey: value }),
                  })),
                h(Field, { label: 'Secret', hint: t('settings.okxSecretTip') },
                  h(TextInput, {
                    value: draft.okxSecret,
                    placeholder: okx.has?.apiSecret ? '••••••••' : t('settings.noKeys'),
                    password: true,
                    width: 132,
                    onChange: value => updateDraft({ okxSecret: value }),
                  })),
                h(Field, { label: 'Passphrase', hint: t('settings.okxPassTip') },
                  h(TextInput, {
                    value: draft.okxPassphrase,
                    placeholder: okx.has?.passphrase ? '••••••••' : t('settings.noKeys'),
                    password: true,
                    width: 116,
                    onChange: value => updateDraft({ okxPassphrase: value }),
                  })),
              ),
              h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' } },
                h(Chip, { active: okx.simulated !== false, onClick: () => { void saveKeys({ okxSimulated: okx.simulated === false }) } }, t('settings.simulated')),
                h(Chip, { onClick: () => { void saveDraftKeys('okx') } }, busy === 'venueTest' ? t('settings.testing') : t('settings.saveTest')),
                h(Chip, { onClick: () => { void testVenue('okx') } }, t('settings.testOnly')),
                okx.hasKeys
                  ? h('span', { style: { fontSize: 9, color: UP } }, t('settings.keysReady'))
                  : h('span', { style: { fontSize: 9, color: WARN } }, `${t('settings.keysMissing')} ${(okx.missing ?? []).join(' / ') || t('settings.noKeys')}`),
                state.venueCheck && (state.venueCheck.venue ?? 'okx') === 'okx'
                  ? h(VenueCheck, { check: state.venueCheck, t })
                  : null,
              ),
            )
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                h(Field, { label: 'API Key', hint: t('settings.binanceKeyTip') },
                  h(TextInput, {
                    value: draft.key,
                    placeholder: config.trading?.keyMask ?? t('settings.noKeys'),
                    width: 140,
                    onChange: value => updateDraft({ key: value }),
                  })),
                h(Field, { label: 'Secret', hint: t('settings.binanceSecretTip') },
                  h(TextInput, {
                    value: draft.secret,
                    placeholder: config.trading?.has?.apiSecret ? '••••••••' : t('settings.noKeys'),
                    password: true,
                    width: 140,
                    onChange: value => updateDraft({ secret: value }),
                  })),
              ),
              h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' } },
                h(Chip, { active: config.trading?.testnet !== false, onClick: () => { void saveKeys({ testnet: config.trading?.testnet === false }) } }, t('settings.testnet')),
                h(Chip, { onClick: () => { void saveDraftKeys('binance') } }, busy === 'venueTest' ? t('settings.testing') : t('settings.saveTest')),
                h(Chip, { onClick: () => { void testVenue('binance') } }, t('settings.testOnly')),
                config.trading?.hasKeys
                  ? h('span', { style: { fontSize: 9, color: UP } }, t('settings.keysReady'))
                  : h('span', { style: { fontSize: 9, color: WARN } }, t('settings.keysMissing')),
                state.venueCheck && state.venueCheck.venue === 'binance'
                  ? h(VenueCheck, { check: state.venueCheck, t })
                  : null,
              ),
            ),
          h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.5 } }, t('settings.keysHint')),
        ),
        // ---- the brain
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', { style: { fontSize: 10, fontWeight: 600, color: INK, display: 'flex', alignItems: 'center', gap: 4 } },
            t('settings.llmTitle'), h(Hint, { text: t('settings.llmIntervalTip') })),
          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' } }, [
            h(Chip, { key: 'on', active: Boolean(llm.enabled), onClick: () => { void saveSettings({ llmEnabled: !llm.enabled }) } }, t('settings.llmOn')),
            h('span', { key: 'lbl', style: { fontSize: 9.5, color: MUTED } }, t('settings.llmCadence')),
            ...[5, 15, 30, 60].map(minutes => h(Chip, {
              key: `m${minutes}`,
              active: Number(llm.intervalMin) === minutes,
              onClick: () => { void saveSettings({ llmInterval: minutes }) },
            }, `${minutes}m`)),
            h('span', { key: 'custom', style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 9.5, color: MUTED } }, [
              h('span', { key: 't' }, t('settings.llmCustom')),
              h(NumberInput, {
                key: 'input',
                value: llm.intervalMin,
                step: 5,
                min: 3,
                width: 46,
                onCommit: value => { if (value) void saveSettings({ llmInterval: value }) },
              }),
            ]),
            h('span', { key: 'cap', style: { display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 9.5, color: MUTED } }, [
              h('span', { key: 't' }, t('settings.llmCap')),
              h(NumberInput, {
                key: 'input',
                value: llm.maxCallsPerHour ?? 6,
                step: 1,
                min: 1,
                width: 40,
                onCommit: value => { if (value) void saveSettings({ llmMaxCalls: value }) },
              }),
            ]),
          ]),
          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' } }, [
            h('span', { key: 'lbl', style: { fontSize: 9.5, color: MUTED } }, t('settings.llmStyle')),
            ...[['balanced', 'settings.llmStyleBalanced'], ['contrarian', 'settings.llmStyleContrarian'], ['trend', 'settings.llmStyleTrend']]
              .map(([value, key]) => h(Chip, {
                key: value,
                active: (llm.style ?? 'balanced') === value,
                onClick: () => { void saveSettings({ llmStyle: value }) },
              }, t(key))),
          ]),
          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' } }, [
            h('span', { key: 'lbl', style: { fontSize: 9.5, color: MUTED } }, t('settings.llmPower')),
            h(Chip, { key: 'gate', active: llm.allowGate !== false, onClick: () => { void saveSettings({ llmAllowGate: llm.allowGate === false }) } }, t('settings.llmGate')),
            h(Chip, { key: 'freeze', active: llm.allowFreeze !== false, onClick: () => { void saveSettings({ llmAllowFreeze: llm.allowFreeze === false }) } }, t('settings.llmFreeze')),
            h(Chip, { key: 'trail', active: llm.allowTrail !== false, onClick: () => { void saveSettings({ llmAllowTrail: llm.allowTrail === false }) } }, t('settings.llmTrail')),
          ]),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            h(Field, { label: 'Base URL' }, h(TextInput, { value: llm.baseUrl, width: 160, onCommit: value => { void saveSettings({ llmBaseUrl: value }) } })),
            h(Field, { label: t('settings.llmModel') }, h(TextInput, { value: llm.model, width: 110, onCommit: value => { void saveSettings({ llmModel: value }) } })),
            h(Field, { label: '备用模型' }, h(TextInput, { value: llm.fallbackModel ?? 'deepseek-chat', width: 110, onCommit: value => { void saveSettings({ llmFallbackModel: value }) } })),
            h(Field, { label: 'Key' }, h(TextInput, { placeholder: llm.hasKey ? '••••••' : 'sk-...', password: true, width: 120, onCommit: value => { void saveSettings({ llmKey: value }) } })),
          ),
          h('div', { style: { display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' } },
            h(Chip, { onClick: () => { void testLlm() } }, busy === 'llmTest' ? t('settings.testing') : t('settings.llmTest')),
            state.llmCheck
              ? h('span', { style: { fontSize: 9, color: state.llmCheck.ok ? UP : DOWN } },
                state.llmCheck.ok ? `${state.llmCheck.stance ?? state.llmCheck.bias} · ${state.llmCheck.tape ?? state.llmCheck.note ?? ''}` : String(state.llmCheck.error ?? '').slice(0, 60))
              : null,
          ),
          h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.5 } }, t('settings.llmHint')),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', paddingTop: 2 } },
            h('span', { style: { fontSize: 9.5, color: MUTED } }, t('settings.auditOn')),
            h(Chip, { active: llm.keepAudit !== false, onClick: () => { void saveSettings({ llmKeepAudit: llm.keepAudit === false }) } },
              llm.keepAudit === false ? t('settings.off') : t('settings.on')),
            h('span', { style: { fontSize: 9.5, color: MUTED } }, t('settings.auditKeep')),
            h(NumberInput, {
              value: llm.auditMax ?? 200,
              step: 50,
              min: 20,
              width: 60,
              onCommit: value => { void saveSettings({ llmAuditMax: value }) },
            }),
            h('span', { style: { fontSize: 9, color: MUTED } },
              `${t('settings.auditStored')} ${state.brainAudits?.total ?? 0}`),
            h(Chip, { onClick: () => { void clearBrainAudits() } }, t('settings.auditClear'))),
          h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.5 } }, t('settings.auditHint')),
        ),
        // ---- notifications
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', { style: { fontSize: 10, fontWeight: 600, color: INK, display: 'flex', alignItems: 'center', gap: 4 } },
            t('settings.notifyTitle'), h(Hint, { text: t('settings.notifyTip') })),
          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' } },
            h(Chip, { active: Boolean(notify.enabled), onClick: () => { void saveNotify({ enabled: !notify.enabled }) } },
              notify.enabled ? t('settings.on') : t('settings.off')),
            ['stop-loss', 'take-profit', 'trail', 'session-stop'].map(kind => h(Chip, {
              key: kind,
              active: (notify.on ?? []).includes(kind),
              onClick: () => {
                const on = notify.on ?? []
                void saveNotify({ on: on.includes(kind) ? on.filter(item => item !== kind) : [...on, kind] })
              },
            }, t(`notify.kind.${kind}`))),
            h(Chip, { onClick: () => { void runNotifyTest() } }, notifyBusy === 'test' ? t('settings.testing') : t('settings.notifyTest')),
          ),
          (state.notifyDraft ?? []).map((channel, index) => h('div', {
            key: channel.id ?? `ch-${index}`,
            style: { display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap', borderTop: `1px solid ${LINE}`, paddingTop: 5 },
          },
          h('span', { style: { fontSize: 9, color: MUTED, width: 62 } }, t(`notify.type.${channel.type}`)),
          h(TextInput, {
            value: channel.name ?? '',
            width: 84,
            placeholder: t('notify.namePh'),
            onCommit: value => { void patchChannel(index, { name: value }, true) },
          }),
          h(TextInput, {
            value: '',
            width: 196,
            placeholder: channel.url || t(`notify.urlPh.${channel.type}`),
            onCommit: value => { if (value) void patchChannel(index, { url: value }, true) },
          }),
          channel.type === 'telegram'
            ? h(TextInput, {
              value: channel.chat ?? '',
              width: 88,
              placeholder: 'chat_id',
              onCommit: value => { void patchChannel(index, { chat: value }, true) },
            })
            : h(TextInput, {
              value: channel.key ?? '',
              width: 104,
              password: true,
              placeholder: channel.keyMask ?? 'key',
              onCommit: value => { if (value) void patchChannel(index, { key: value }, true) },
            }),
          h(Chip, { onClick: () => { void dropChannel(index) } }, '×'))),
          h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' } },
            h('span', { style: { fontSize: 9, color: MUTED } }, t('notify.add')),
            ['wecom', 'serverchan', 'pushplus', 'bark', 'telegram', 'webhook'].map(type => h(Chip, {
              key: type,
              onClick: () => { void addChannel(type) },
            }, t(`notify.type.${type}`)))),
          h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.5 } }, t('settings.notifyHint')),
        ),
        // ---- extreme mode
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', { style: { fontSize: 10, fontWeight: 600, color: INK, display: 'flex', alignItems: 'center', gap: 4 } },
            t('settings.extremeTitle'), h(Hint, { text: t('settings.extremeTip') })),
          h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' } },
            h(Chip, {
              active: Boolean(config.mode?.extreme),
              onClick: () => { void saveExtremeDefault(!config.mode?.extreme) },
            }, config.mode?.extreme ? t('settings.extremeOn') : t('settings.extremeOff')),
            h('span', { style: { fontSize: 9, color: MUTED } }, t('settings.extremeDefault')),
          ),
          h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.6 } }, t('settings.extremeHint')),
        ),
        // ---- risk rules
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('span', { style: { fontSize: 10, fontWeight: 600, color: INK, display: 'flex', alignItems: 'center', gap: 4 } },
            t('settings.riskTitle'), h(Hint, { text: t('settings.riskTip') })),
          h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' } },
            h('span', { style: { fontSize: 9, color: MUTED, display: 'flex', alignItems: 'center', gap: 3 } },
              t('risk.negative'), h(Hint, { text: t('settings.negativeTip') })),
            ['notify', 'derisk', 'stop'].map(action => h(Chip, {
              key: action,
              active: (risk.negative?.action ?? 'derisk') === action,
              onClick: () => { void saveSettings({ negativeAction: action }) },
            }, t(`risk.act.${action}`)))),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            h(Field, { label: t('risk.dd'), hint: t('settings.ddTip') },
              h(NumberInput, { value: risk.negative?.drawdownPct, step: 0.5, onCommit: value => { void saveSettings({ drawdownPct: value }) } })),
            h(Field, { label: t('risk.vel'), hint: t('settings.velTip') },
              h(NumberInput, { value: risk.negative?.velocityPct, step: 0.2, onCommit: value => { void saveSettings({ velocityPct: value }) } })),
          ),
          h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' } },
            h('span', { style: { fontSize: 9, color: MUTED, display: 'flex', alignItems: 'center', gap: 3 } },
              t('risk.positive'), h(Hint, { text: t('settings.positiveTip') })),
            ['notify', 'lock', 'stop'].map(action => h(Chip, {
              key: action,
              active: (risk.positive?.action ?? 'notify') === action,
              onClick: () => { void saveSettings({ positiveAction: action }) },
            }, t(`risk.act.${action}`)))),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            h(Field, { label: t('risk.giveback'), hint: t('settings.givebackTip') },
              h(NumberInput, { value: risk.positive?.givebackPct, step: 0.2, onCommit: value => { void saveSettings({ givebackPct: value }) } })),
            h(Field, { label: t('risk.arm'), hint: t('settings.armTip') },
              h(NumberInput, { value: risk.positive?.armPct, step: 0.2, onCommit: value => { void saveSettings({ armPct: value }) } })),
          ),
        ),
      ),
      // ---- universe
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
        h('span', { style: { fontSize: 10, fontWeight: 600, color: INK, display: 'flex', alignItems: 'center', gap: 4 } },
          `${t('settings.poolTitle')} · ${active.size}`, h(Hint, { text: t('settings.poolTip') })),
        poolLarge ? h('div', { 'data-pool-controls': 'true', style: { display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' } },
          h(TextInput, {
            value: poolQuery,
            onChange: value => setPoolQuery(value),
            placeholder: t('settings.poolSearch'),
            width: 160,
          }),
          h('span', { 'data-pool-count': 'true', style: { fontSize: 9, color: MUTED } },
            `${poolVisible.length} / ${allKeys.length}`),
          h(Chip, { onClick: () => setPoolExpanded(value => !value) }, poolExpanded ? t('settings.poolCollapse') : t('settings.poolExpand')),
          poolSelectable.length ? h(Chip, { onClick: selectPoolVisible }, `${t('settings.poolSelectFiltered')} (${poolSelectable.length})`) : null,
          poolQueryNorm && !poolMatched.length ? h('span', { style: { fontSize: 9, color: MUTED } }, t('settings.poolNoMatch')) : null,
        ) : null,
        h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap' } },
          poolVisible.map(key => {
            const on = active.has(key)
            const label = key.endsWith('USDT') ? key.slice(0, -4) : key
            return h('span', {
              key,
              style: {
                display: 'inline-flex', alignItems: 'center', gap: 4, padding: '2px 4px 2px 7px',
                borderRadius: 999, fontSize: 9.5, cursor: 'pointer',
                border: `1px solid ${on ? UP : LINE}`, color: on ? UP : MUTED,
                background: on ? 'rgba(229,72,77,0.07)' : 'transparent',
              },
            },
            h('span', { onClick: () => toggleUniverse(key) }, label),
            on ? h('span', {
              onClick: () => toggleUniverse(key),
              title: t('settings.poolRemove'),
              style: { fontSize: 10, lineHeight: 1, color: MUTED, padding: '0 2px' },
            }, '×') : null)
          })),
        h('div', { style: { display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' } },
          h(TextInput, {
            placeholder: 'NVDAUSDT / SOLUSDT',
            width: 150,
            onCommit: value => addSymbol(value),
          }),
          h('span', { style: { fontSize: 9, color: MUTED } }, t('settings.poolAddHint')),
        ),
        h('span', { style: { fontSize: 9, color: MUTED } }, t('settings.poolHint')),
      ),
      // ---- classic × model control (independent section)
      h('div', { 'data-control-panel': 'true', style: { display: 'flex', flexDirection: 'column', gap: 7, borderTop: `1px dashed ${LINE}`, paddingTop: 8 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 10.5, fontWeight: 650, color: INK } }, `◆ ${t('settings.control.title')}`),
          h(Hint, { text: t('settings.control.hint') }),
          h('span', {
            'data-control-mode': controlMode || 'legacy',
            style: { fontSize: 9, fontWeight: 600, padding: '1px 7px', borderRadius: 999, border: `1px solid ${controlMode ? BRAND : LINE}`, color: controlMode ? BRAND : MUTED },
          }, controlMode ? controlMode : t('settings.control.mode.legacy'))),
        h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' } },
          h('div', { style: { minWidth: 250, flex: '1 1 280px' } },
            controlSelect('settings.control.modeLabel', controlMode, 'controlMode', CONTROL_UI_MODES.map(mode => [mode, `settings.control.mode.${mode || 'legacy'}`]))),
          controlFields),
        h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.55 } }, t(`settings.control.modeDesc.${controlMode || 'legacy'}`)),
        h('div', {
          'data-control-summary': controlMode || 'legacy',
          style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55, border: `1px dashed ${LINE}`, borderRadius: 8, padding: '6px 8px' },
        },
        h('span', { style: { fontWeight: 600, color: INK } }, `${t('settings.control.effective')}: `), controlSummary,
        h('span', null, ` · ${t('settings.control.savedHint')}`)),
      ),
      // ---- archive
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
        h('span', { style: { fontSize: 10, fontWeight: 600, color: INK, display: 'flex', alignItems: 'center', gap: 4 } },
          t('settings.archiveTitle'), h(Hint, { text: t('settings.archiveTip') })),
        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'flex-end' } },
          h(Field, { label: t('settings.archiveDir'), hint: t('settings.archiveDirTip') },
            h(TextInput, {
              value: config.archive?.dir ?? '',
              placeholder: 'D:\\d01-archive',
              width: 220,
              onCommit: value => { void saveSettings({ archiveDir: value.trim() }) },
            })),
          h(Field, { label: t('settings.archiveKeep'), hint: t('settings.archiveKeepTip') },
            h(NumberInput, { value: config.archive?.keepDays ?? 0, step: 30, onCommit: value => { void saveSettings({ archiveKeepDays: value }) } })),
          h(Chip, {
            active: config.archive?.enabled !== false,
            onClick: () => { void saveSettings({ archiveEnabled: !(config.archive?.enabled !== false) }) },
          }, config.archive?.enabled !== false ? t('settings.on') : t('settings.off'))),
        h('div', { style: { fontSize: 9, color: MUTED, display: 'flex', gap: 8, flexWrap: 'wrap' } },
          h('span', null, `${t('archive.dir')}: ${state.archive?.stats?.dir ?? t('archive.unknown')}`),
          h('span', null, `${t('archive.sessions')}: ${state.archive?.stats?.sessions ?? 0}`),
          h('span', null, `${t('archive.size')}: ${state.archive?.stats?.bytes ? `${(state.archive.stats.bytes / 1024).toFixed(0)} KB` : '0 KB'}`),
          h('span', {
            style: { color: BRAND, cursor: 'pointer' },
            onClick: () => { void readJson(`${API}/archive/prune`).then(() => loadArchive()) },
          }, t('settings.archivePrune'))),
      ),
      )
    }

    /**
     * History view: every archived run, with its curve, review and fills.
     * This is the raw material for evolving the strategy later, so it is a
     * first-class view rather than a debug page.
     */
    const NOTE_KINDS = ['insight', 'plan', 'review', 'mistake', 'watch']
    let notesSearchTimer = null

    const stampOf = (ts) => {
      if (!ts) return '—'
      const date = new Date(ts)
      return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    }

    function ExportBar({ state, t, kinds, label }) {
      const result = state.exportResult
      const busy = state.exportBusy === 'export'
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
        h(Chip, { onClick: busy ? undefined : () => { void runExport(kinds) } }, busy ? t('export.busy') : (label ?? t('export.run'))),
        result?.error
          ? h('span', { style: { fontSize: 9.5, color: DOWN } }, result.error)
          : null,
        result && !result.error
          ? h('span', { style: { fontSize: 9.5, color: MUTED } },
            `${t('export.done')} · ${result.files?.length ?? 0} ${t('export.files')} · `,
            h('span', { style: { color: INK, userSelect: 'text' } }, result.dir ?? ''))
          : null)
    }

    function NotesView({ state, t }) {
      const notes = state.notes ?? {}
      const rows = notes.notes ?? []
      const tags = notes.tags ?? []
      const draft = state.notesDraft
      const busy = state.notesBusy
      const search = value => {
        store.patch({ notesQuery: value })
        if (notesSearchTimer) clearTimeout(notesSearchTimer)
        notesSearchTimer = setTimeout(() => { void loadNotes() }, 300)
      }
      const kindLabel = kind => {
        const key = `notes.kind.${kind}`
        const text = t(key)
        return text === key ? kind : text
      }
      const statsRow = h('div', { style: { display: 'flex', gap: 18, flexWrap: 'wrap', padding: '2px 2px 4px' } },
        h(Stat, { label: t('notes.total'), value: String(notes.total ?? rows.length) }),
        h(Stat, { label: t('notes.months'), value: String((notes.months ?? []).length) }),
        h('div', { style: { minWidth: 0, flex: 1 } },
          h('div', { style: { fontSize: 9, color: MUTED } }, t('notes.dir')),
          h('div', { style: { fontSize: 9.5, color: INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: notes.dir ?? '' }, notes.dir ?? '—')))

      const kindRow = h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
        NOTE_KINDS.map(kind => h(Chip, {
          key: kind,
          active: draft.kind === kind,
          onClick: () => store.patch({ notesDraft: { ...draft, kind } }),
        }, kindLabel(kind))))

      const textarea = h('textarea', {
        value: draft.text,
        placeholder: t('notes.placeholder'),
        onChange: event => store.patch({ notesDraft: { ...draft, text: event.target.value } }),
        onKeyDown: event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing) {
            event.preventDefault()
            void addNote()
          }
        },
        style: {
          width: '100%',
          minHeight: 64,
          resize: 'vertical',
          fontSize: 11,
          lineHeight: 1.5,
          padding: '6px 8px',
          borderRadius: 8,
          border: `1px solid ${LINE}`,
          background: 'transparent',
          color: INK,
          fontFamily: 'inherit',
        },
      })

      const metaRow = h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
        h(TextInput, { value: draft.tags, placeholder: t('notes.tagsPlaceholder'), width: 200, onChange: value => store.patch({ notesDraft: { ...draft, tags: value } }) }),
        h(TextInput, { value: draft.actors, placeholder: '@美联储/英伟达', width: 140, onChange: value => store.patch({ notesDraft: { ...draft, actors: value } }) }),
        h(TextInput, { value: draft.symbol, placeholder: 'ETHUSDT', width: 110, onChange: value => store.patch({ notesDraft: { ...draft, symbol: value } }) }),
        h(Chip, { onClick: busy === 'add' || !String(draft.text).trim() ? undefined : () => { void addNote() } }, busy === 'add' ? t('notes.saving') : t('notes.save')),
        h('span', { style: { fontSize: 9, color: MUTED } }, t('notes.enterHint')))

      const composer = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, padding: '4px 2px 8px' } }, [kindRow, textarea, metaRow])

      const searchInput = h(TextInput, { value: state.notesQuery, placeholder: t('notes.search'), width: 180, onChange: search })
      const tagChips = tags.slice(0, 12).map(item => h(Chip, {
        key: item.tag,
        active: state.notesTag === item.tag,
        onClick: () => {
          store.patch({ notesTag: state.notesTag === item.tag ? null : item.tag })
          void loadNotes()
        },
      }, `${item.tag} ${item.count}`))
      const clearChip = state.notesTag
        ? h(Chip, { onClick: () => { store.patch({ notesTag: null }); void loadNotes() } }, t('notes.clearFilter'))
        : null
      const filterRow = h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', paddingBottom: 4 } }, [searchInput, ...tagChips, clearChip])

      const errorRow = state.notesError ? h('div', { style: { fontSize: 10, color: DOWN } }, state.notesError) : null

      const list = rows.length === 0
        ? h('div', { style: { fontSize: 10.5, color: MUTED, padding: '10px 2px', lineHeight: 1.7 } }, t('notes.empty'))
        : h('div', { style: { display: 'flex', flexDirection: 'column' } }, rows.map(row => h(NoteRow, { key: row.id, row, state, t, kindLabel })))

      const head = h(Section, {
        title: t('notes.title'),
        hint: t('notes.hint'),
        right: h(ExportBar, { state, t, kinds: ['notes'], label: t('notes.export') }),
      }, [statsRow, composer, filterRow, errorRow, list])

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [head])
    }

    function NoteRow({ row, state, t, kindLabel }) {
      const [editing, setEditing] = React.useState(false)
      const [draft, setDraft] = React.useState(row.text ?? '')
      const [confirm, setConfirm] = React.useState(false)
      const [open, setOpen] = React.useState(false)
      const busy = state.notesBusy === row.id
      const long = String(row.text ?? '').length > 220
      const expanded = open || !long
      const remove = () => {
        if (confirm) {
          void removeNote(row.id)
          return
        }
        setConfirm(true)
        setTimeout(() => setConfirm(false), 3000)
      }
      React.useEffect(() => { setDraft(row.text ?? '') }, [row.text, row.id])
      return h('div', {
        style: { padding: '7px 4px', borderBottom: `1px solid ${LINE}`, display: 'flex', flexDirection: 'column', gap: 4, opacity: busy ? 0.6 : 1 },
      },
      h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 9.5, color: MUTED } },
        h('span', { style: { color: BRAND, border: `1px solid ${LINE}`, borderRadius: 999, padding: '0 6px', fontSize: 9 } }, kindLabel(row.kind)),
        h('span', null, stampOf(row.ts)),
        row.symbol ? h('span', { style: { color: INK } }, row.symbol) : null,
        (row.tags ?? []).map(tag => h('span', { key: tag, style: { color: MUTED } }, `#${tag}`)),
        h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
          h(Chip, { onClick: () => setEditing(!editing) }, editing ? t('notes.cancel') : t('notes.edit')),
          h(Chip, { onClick: remove }, confirm ? t('notes.confirmDelete') : t('notes.delete')))),
      editing
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('textarea', {
            value: draft,
            onChange: event => setDraft(event.target.value),
            style: {
              width: '100%', minHeight: 60, resize: 'vertical', fontSize: 11, lineHeight: 1.6,
              padding: '6px 8px', borderRadius: 8, border: `1px solid ${LINE}`, background: 'transparent',
              color: INK, fontFamily: 'inherit',
            },
          }),
          h('div', { style: { display: 'flex', gap: 6 } },
            h(Chip, {
              onClick: () => {
                if (String(draft).trim()) void updateNote(row.id, { text: draft })
              },
            }, t('notes.save')),
            h(Chip, { onClick: () => { setDraft(row.text ?? ''); setEditing(false) } }, t('notes.cancel'))))
        : h('div', {
          onClick: () => { if (long) setOpen(!open) },
          style: {
            fontSize: 11, color: INK, lineHeight: 1.65, whiteSpace: 'pre-wrap', cursor: long ? 'pointer' : 'default',
            ...(expanded ? null : { display: '-webkit-box', WebkitLineClamp: 6, WebkitBoxOrient: 'vertical', overflow: 'hidden' }),
          },
        }, row.text),
      long
        ? h('div', { style: { fontSize: 9, color: BRAND, cursor: 'pointer' }, onClick: () => setOpen(!open) },
          expanded ? t('notes.collapse') : t('notes.expand'))
        : null)
    }

    function LibraryView({ state, t }) {
      const rules = state.rules ?? {}
      const builtin = rules.builtin ?? []
      const custom = rules.custom ?? []
      const disabled = new Set(rules.disabled ?? [])
      const weights = rules.weights ?? {}
      const errors = rules.errors ?? []
      const busy = state.rulesBusy
      const draft = state.rulesDraft
      const note = state.rulesNote
      const rows = [
        ...builtin.map(rule => ({ ...rule, custom: false })),
        ...custom.map(rule => ({ ...rule, file: rule.file ?? null, custom: true })),
      ]
      const nameOf = rule => (rule.name?.[state.locale] ?? rule.name?.zh ?? rule.id)
      const weighOf = rule => {
        const tuned = Number(weights[rule.id])
        return Number.isFinite(tuned) && tuned >= 0 ? tuned : 1
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h(Section, {
          title: t('rules.title'),
          hint: t('rules.hint'),
          right: h(Chip, { onClick: () => { void loadRules() } }, t('rules.reload')),
        },
        h('div', { style: { display: 'flex', gap: 18, flexWrap: 'wrap', padding: '2px 2px 4px' } },
          h(Stat, { label: t('rules.builtin'), value: String(builtin.length) }),
          h(Stat, { label: t('rules.custom'), value: String(custom.length) }),
          h(Stat, { label: t('rules.disabled'), value: String(disabled.size) }),
          h('div', { style: { minWidth: 0, flex: 1 } },
            h('div', { style: { fontSize: 9, color: MUTED } }, t('rules.dir')),
            h('div', { style: { fontSize: 9.5, color: INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: rules.dir ?? '' }, rules.dir ?? '—'))),
        errors.length
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '2px 2px 4px' } },
            h('div', { style: { fontSize: 9.5, color: DOWN } }, t('rules.errors')),
            errors.map(item => h('div', { key: item.file, style: { fontSize: 9.5, color: DOWN } }, `${item.file}: ${item.error}`)))
          : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 76px 56px 52px 96px', gap: 6, fontSize: 9, color: MUTED, padding: '0 4px 3px' } },
          h('span', null, t('rules.colName')),
          h('span', { style: { textAlign: 'right' } }, t('rules.colWeight')),
          h('span', { style: { textAlign: 'center' } }, t('rules.colVote')),
          h('span', { style: { textAlign: 'center' } }, t('rules.colState')),
          h('span', null, '')),
        h('div', { style: { display: 'flex', flexDirection: 'column' } },
          rows.map(rule => {
            const off = disabled.has(rule.id)
            const confirm = state.rulesConfirm === rule.id
            return h('div', {
              key: `${rule.id}-${rule.file ?? 'builtin'}`,
              style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 76px 56px 52px 96px', gap: 6, alignItems: 'center', padding: '5px 4px', borderBottom: `1px solid ${LINE}`, opacity: off ? 0.55 : 1 },
            },
            h('div', { style: { minWidth: 0 } },
              h('div', { style: { display: 'flex', gap: 6, alignItems: 'baseline' } },
                h('span', { style: { fontSize: 10.5, color: INK } }, nameOf(rule)),
                h('span', { style: { fontSize: 9, color: MUTED } }, rule.family ?? '—'),
                rule.custom ? h('span', { style: { fontSize: 8.5, color: BRAND, border: `1px solid ${LINE}`, borderRadius: 999, padding: '0 5px' } }, rule.file ?? t('rules.customTag')) : null),
              rule.explain?.[state.locale] || rule.explain?.zh
                ? h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: rule.explain?.[state.locale] ?? rule.explain?.zh }, rule.explain?.[state.locale] ?? rule.explain?.zh)
                : null),
            h('div', { style: { display: 'flex', justifyContent: 'flex-end' } },
              h(NumberInput, { value: weighOf(rule), step: 0.1, min: 0, width: 62, onCommit: value => { void weightRule(rule.id, value) } })),
            h('div', { style: { textAlign: 'center', fontSize: 9.5, color: MUTED } }, weighOf(rule) === 0 ? '0' : '●'),
            h('div', { style: { textAlign: 'center' } },
              h(Chip, { active: !off, onClick: busy === rule.id ? undefined : () => { void toggleRule(rule.id, off) } }, off ? t('rules.off') : t('rules.on'))),
            h('div', { style: { textAlign: 'right' } },
              rule.custom
                ? h(Chip, {
                  onClick: () => {
                    if (confirm) void removeRule(rule.file)
                    else {
                      store.patch({ rulesConfirm: rule.id })
                      setTimeout(() => {
                        if (store.get().rulesConfirm === rule.id) store.patch({ rulesConfirm: null })
                      }, 3000)
                    }
                  },
                }, confirm ? t('rules.confirmDelete') : t('rules.delete'))
                : null))
          })),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, paddingTop: 2 } },
          h(Chip, {
            active: state.rulesDraftOpen,
            onClick: () => {
              const next = !state.rulesDraftOpen
              store.patch({ rulesDraftOpen: next })
              if (next) void loadTemplate()
            },
          }, t('rules.add')),
          h('span', { style: { fontSize: 9, color: MUTED } }, t('rules.zeroHint'))),
        state.rulesDraftOpen
          ? h(Section, { title: t('rules.addTitle'), hint: t('rules.addHint') },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
                h(TextInput, { value: draft.filename, width: 200, onChange: value => store.patch({ rulesDraft: { ...draft, filename: value } }) }),
                h(Chip, { onClick: () => store.patch({ rulesDraft: { ...draft, code: state.rulesTemplate ?? '' }, rulesNote: null }) }, t('rules.useTemplate')),
                h(Chip, { onClick: busy === 'save' ? undefined : () => { void saveRule() } }, busy === 'save' ? t('rules.saving') : t('rules.save')),
                note?.ok ? h('span', { style: { fontSize: 9.5, color: DOWN } }, `${t('rules.saved')}: ${(note.ids ?? []).join(', ')}`) : null,
                note && !note.ok ? h('span', { style: { fontSize: 9.5, color: DOWN, maxWidth: 380 } }, note.error) : null),
              h('textarea', {
                value: draft.code,
                spellCheck: false,
                onChange: event => store.patch({ rulesDraft: { ...draft, code: event.target.value } }),
                style: {
                  width: '100%', minHeight: 240, resize: 'vertical', fontSize: 10.5, lineHeight: 1.55,
                  padding: '8px 10px', borderRadius: 8, border: `1px solid ${LINE}`, background: 'transparent',
                  color: INK, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                },
              }),
              h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.6 } }, t('rules.aiHint'))))
          : null))
    }

    function ArchiveView({ state, t }) {
      const archive = state.archive ?? {}
      const stats = archive.stats ?? {}
      const sessions = archive.sessions ?? []
      const detail = state.archiveDetail?.session ?? null
      const detailTrades = state.archiveDetail?.trades ?? []
      const size = stats.bytes ? `${(stats.bytes / 1024).toFixed(0)} KB` : '0 KB'
      const reasonText = (reason) => {
        if (!reason) return '—'
        const key = `archive.reason.${reason}`
        const text = t(key)
        return text === key ? String(reason) : text
      }
      const stamp = (ts) => {
        if (!ts) return '—'
        const date = new Date(ts)
        return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
      }
      const detailCurve = (detail?.curve ?? []).map(point => ({ t: point.ts, v: point.equity }))
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h(Section, {
          title: t('archive.title'),
          hint: t('archive.hint'),
          right: h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            h(ExportBar, { state, t, kinds: ['sessions', 'trades', 'equity', 'events', 'notes', 'brain', 'strategies'], label: t('archive.export') }),
            h(Chip, { onClick: () => { void loadArchive() } }, t('archive.reload'))),
        },
        h('div', { style: { display: 'flex', gap: 18, flexWrap: 'wrap', padding: '2px 2px 6px' } },
          h(Stat, { label: t('archive.sessions'), value: String(stats.sessions ?? sessions.length) }),
          h(Stat, { label: t('archive.size'), value: size }),
          h(Stat, { label: t('archive.keep'), value: stats.keepDays ? `${stats.keepDays} ${t('archive.days')}` : t('archive.forever') }),
          h('div', { style: { minWidth: 0, flex: 1 } },
            h('div', { style: { fontSize: 9, color: MUTED } }, t('archive.dir')),
            h('div', { style: { fontSize: 9.5, color: INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: stats.dir ?? '' }, stats.dir ?? '—'))),
        h('div', { style: { fontSize: 9, color: MUTED, padding: '0 2px 6px', lineHeight: 1.5 } },
          `${t('archive.exportKinds')} `,
          ['sessions', 'trades', 'equity', 'events', 'notes', 'brain', 'strategies'].map(kind => t(`export.kind.${kind}`)).join(' · ')),
        sessions.length === 0
          ? h('div', { style: { fontSize: 10.5, color: MUTED, padding: '10px 2px' } }, t('archive.empty'))
          : h('div', null,
            h('div', { style: { display: 'grid', gridTemplateColumns: '104px 62px 88px 52px 52px minmax(0,1fr)', gap: 6, fontSize: 9, color: MUTED, padding: '0 4px 3px' } },
              h('span', null, t('archive.colTime')),
              h('span', null, t('archive.colStatus')),
              h('span', { style: { textAlign: 'right' } }, t('archive.colPnl')),
              h('span', { style: { textAlign: 'right' } }, t('archive.colTrades')),
              h('span', { style: { textAlign: 'right' } }, t('archive.colWin')),
              h('span', null, t('archive.colReview'))),
            h('div', { style: { maxHeight: 260, overflowY: 'auto' } },
              sessions.map(row => h('div', {
                key: row.id,
                onClick: () => { void loadArchiveSession(row.id) },
                style: {
                  display: 'grid',
                  gridTemplateColumns: '104px 62px 88px 52px 52px minmax(0,1fr)',
                  gap: 6,
                  alignItems: 'center',
                  fontSize: 10,
                  padding: '4px',
                  borderBottom: `1px solid ${LINE}`,
                  cursor: 'pointer',
                  background: detail?.id === row.id ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
                },
              },
              h('span', { style: { color: MUTED, fontVariantNumeric: 'tabular-nums' } }, stamp(row.startedAt)),
              h('span', { style: { color: row.status === 'running' ? UP : MUTED } }, t(`status.${row.status}`)),
              h('span', { style: { textAlign: 'right', color: row.pnl == null ? MUTED : pctColor(row.pnl), fontVariantNumeric: 'tabular-nums' } },
                row.pnl == null ? '—' : `${row.pnl >= 0 ? '+' : ''}${fmtMoney(row.pnl)}`),
              h('span', { style: { textAlign: 'right', color: MUTED } }, String(row.trades ?? 0)),
              h('span', { style: { textAlign: 'right', color: MUTED } }, row.winRate == null ? '—' : `${Number(row.winRate).toFixed(0)}%`),
              h('span', { style: { color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                row.review?.headline ?? reasonText(row.stopReason))))))),
        detail
          ? h(Section, {
            title: `${t('archive.detail')} · ${stamp(detail.startedAt)}`,
            hint: detail.review?.headline ?? '',
            right: h(Chip, { onClick: () => store.patch({ archiveDetail: null }) }, t('archive.close')),
          },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1.2fr) minmax(0,1fr)', gap: 12, alignItems: 'start' } },
            h('div', null,
              detailCurve.length > 1
                ? h(LineChart, { points: detailCurve, height: 92, base: detail.baselineEquity ?? null, area: true })
                : h('div', { style: { fontSize: 10, color: MUTED } }, t('archive.noCurve')),
              h('div', { style: { display: 'flex', gap: 16, flexWrap: 'wrap', paddingTop: 6 } },
                h(Stat, { label: t('archive.baseline'), value: fmtMoney(detail.baselineEquity) }),
                h(Stat, { label: t('archive.final'), value: fmtMoney(detail.equity), color: pctColor((detail.equity ?? 0) - (detail.baselineEquity ?? 0)) }),
                h(Stat, { label: t('archive.colTrades'), value: String(detail.summary?.trades ?? 0) }),
                h(Stat, { label: t('archive.colWin'), value: detail.summary?.winRate == null ? '—' : `${Number(detail.summary.winRate).toFixed(0)}%` }),
                h(Stat, { label: t('account.pf'), value: detail.summary?.profitFactor ?? '—' }),
                h(Stat, { label: t('account.maxDD'), value: detail.summary?.maxDrawdownPct == null ? '—' : `${Number(detail.summary.maxDrawdownPct).toFixed(2)}%` })),
              detail.review?.findings?.length
                ? h('div', { style: { paddingTop: 8 } },
                  h('div', { style: { fontSize: 9, color: MUTED, paddingBottom: 3 } }, t('archive.findings')),
                  detail.review.findings.map((line, index) => h('div', { key: index, style: { fontSize: 10, color: INK, paddingBottom: 2 } }, `· ${line}`)))
                : null,
              detail.review?.nextIdeas?.length
                ? h('div', { style: { paddingTop: 6 } },
                  h('div', { style: { fontSize: 9, color: MUTED, paddingBottom: 3 } }, t('archive.next')),
                  detail.review.nextIdeas.map((line, index) => h('div', { key: index, style: { fontSize: 10, color: MUTED, paddingBottom: 2 } }, `· ${line}`)))
                : null),
            h('div', null,
              h('div', { style: { fontSize: 9, color: MUTED, paddingBottom: 3 } }, t('archive.detailTrades')),
              detailTrades.length === 0
                ? h('div', { style: { fontSize: 10, color: MUTED } }, t('archive.noTrades'))
                : h('div', { style: { maxHeight: 220, overflowY: 'auto' } },
                  detailTrades.map((trade, index) => h('div', {
                    key: index,
                    style: { display: 'grid', gridTemplateColumns: '52px minmax(0,1fr) 60px 60px', gap: 6, fontSize: 9.5, padding: '3px 2px', borderBottom: `1px solid ${LINE}` },
                  },
                  h('span', { style: { color: MUTED } }, stamp(trade.ts)),
                  h('span', null, `${trade.label ?? trade.key ?? ''}`),
                  h('span', { style: { textAlign: 'right', color: trade.pnl == null ? MUTED : pctColor(trade.pnl) } }, trade.pnl == null ? '—' : `${trade.pnl >= 0 ? '+' : ''}${Number(trade.pnl).toFixed(1)}`),
                  h('span', { style: { textAlign: 'right', color: MUTED } }, trade.fee == null ? '—' : `-${Number(trade.fee).toFixed(2)}`)))))),
          )
          : null,
        h(ImportPanel, { state, t }),
      )
    }

    /**
     * Import a folder this plugin exported. Same shape both ways, so a copy from
     * another machine lands here without a converter.
     */
    function ImportPanel({ state, t }) {
      const info = state.importInfo
      const busy = state.importBusy === true
      const note = state.importNote
      const [dir, setDir] = React.useState(state.importDir ?? '')
      const available = info?.available ?? {}
      const missing = info?.missing ?? []
      let summary = null
      if (note && String(note).startsWith('{')) {
        try {
          const parsed = JSON.parse(note)
          const parts = (parsed.imported ?? []).map(([kind, count]) => `${t(`export.kind.${kind}`)} ${count}`)
          summary = `${t('import.done')} · ${parts.join(' · ') || t('import.nothing')}`
          if (parsed.skipped) summary += ` · ${t('import.skipped')} ${parsed.skipped}`
          if (parsed.renamed) summary += ` · ${t('import.renamed')} ${parsed.renamed}`
        } catch {
          summary = note
        }
      } else if (note) {
        summary = note === 'noDir' ? t('import.noDir') : note
      }
      return h(Section, { title: t('import.title'), hint: t('import.hint') },
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
          h(TextInput, { value: dir, onChange: setDir, placeholder: t('import.placeholder'), width: 400 }),
          h(Chip, { onClick: busy ? undefined : () => { void inspectImport(dir) } }, busy ? t('import.checking') : t('import.check')),
          h(Chip, { onClick: busy || info?.ok !== true ? undefined : () => { void runImport('merge') } }, t('import.merge')),
          h(Chip, { onClick: busy || info?.ok !== true ? undefined : () => { void runImport('replace') } }, t('import.replace'))),
        info
          ? info.ok === true
            ? h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', paddingTop: 6 } },
              (info.kinds ?? []).map(kind => h('span', {
                key: kind,
                style: {
                  fontSize: 9,
                  padding: '1px 6px',
                  borderRadius: 999,
                  border: `1px solid ${LINE}`,
                  color: available[kind] ? INK : MUTED,
                },
                title: available[kind] ? '' : t('import.none'),
              }, `${t(`export.kind.${kind}`)} ${available[kind] ?? 0}`)),
              missing.length
                ? h('span', { style: { fontSize: 9, color: MUTED } }, `${t('import.missing')} ${missing.length}`)
                : null)
            : h('div', { style: { fontSize: 10, color: DOWN, paddingTop: 6 } }, String(info.error ?? ''))
          : null,
        summary ? h('div', { style: { fontSize: 10, color: MUTED, paddingTop: 6, userSelect: 'text' } }, summary) : null)
    }

    /**
     * Suite version badge. The markets panel owns `/market-radar/api/update`;
     * this panel reuses it, and hides itself when that route is absent (a
     * standalone quant install has no markets row).
     */
    function SuiteVersion({ t }) {
      const [info, setInfo] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [note, setNote] = React.useState(null)

      const read = React.useCallback(async () => {
        try {
          const response = await fetch('/market-radar/api/update?force=1', { credentials: 'same-origin', headers: { accept: 'application/json' } })
          if (!response.ok) { setInfo(null); return }
          setInfo(await response.json())
        } catch {
          setInfo(null)
        }
      }, [])

      React.useEffect(() => { void read() }, [read])

      const apply = async () => {
        if (busy) return
        setBusy(true)
        setNote(null)
        try {
          const response = await fetch('/market-radar/api/update/apply', {
            method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' },
          })
          const body = await response.json().catch(() => ({}))
          if (!body?.ok) {
            setBusy(false)
            setNote('failed')
            return
          }
          // The reinstall restarts the plugin: wait for the version to move, then reload.
          const from = body.from
          for (let attempt = 0; attempt < 40; attempt += 1) {
            await new Promise(resolve => { setTimeout(resolve, 3000) })
            try {
              const next = await (await fetch('/market-radar/api/update', { credentials: 'same-origin' })).json()
              if (next?.last?.state === 'failed') { setBusy(false); setNote('failed'); return }
              if (next?.current && from && next.current !== from) {
                setNote('done')
                setTimeout(() => { try { location.reload() } catch { /* noop */ } }, 800)
                return
              }
            } catch {
              /* Host restarting the plugin */
            }
          }
          setBusy(false)
          setNote('failed')
        } catch {
          setBusy(false)
          setNote('failed')
        }
      }

      const current = info?.current
      if (!current) return null
      const pending = info?.behind === true && info?.install?.updatable === true
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4 } },
        h('span', {
          title: info?.install?.reason === 'local-install' ? t('suite.local') : `${info?.repo ?? ''} · ${info?.commitShort ?? ''}`,
          style: {
            fontSize: 9.5,
            padding: '1px 6px',
            borderRadius: 999,
            border: `1px solid ${pending ? BRAND : LINE}`,
            color: note === 'failed' ? DOWN : pending ? BRAND : MUTED,
            whiteSpace: 'nowrap',
          },
        }, busy ? t('suite.updating') : note ? t(`suite.${note}`) : `v${current}`),
        pending && !busy
          ? h('button', {
            type: 'button',
            onClick: () => { void apply() },
            style: {
              fontSize: 9.5, padding: '1px 7px', borderRadius: 999, border: `1px solid ${BRAND}`,
              background: 'transparent', color: BRAND, cursor: 'pointer', font: 'inherit',
            },
          }, t('suite.update'))
          : null,
      )
    }

    // ---- evolution: 演化图谱 · 时间长河 · 决策轨迹 · 规律与验证 ----------
    //
    // 这里全部是可回溯的证据：节点/边来自 memory 投影，轨迹来自事件流，
    // 1.0.104: 经验自动验证/晋级；人工只做事后否决。
    const EV_KINDS = {
      run: { label: '运行', color: '#7c66dc' },
      snapshot: { label: '行情快照', color: '#6366f1' },
      instrument: { label: '标的', color: '#e5484d' },
      regime: { label: '市场状态', color: '#d9a636' },
      strategy: { label: '策略', color: '#30a46c' },
      decision: { label: '决策', color: '#0ea5e9' },
      execution: { label: '执行', color: '#f97316' },
      risk: { label: '风险', color: '#ef4444' },
      brain: { label: '大脑', color: '#a855f7' },
      model: { label: '模型', color: '#8b5cf6' },
      review: { label: '复盘', color: '#14b8a6' },
      experience: { label: '经验', color: '#eab308' },
      experiment: { label: '实验', color: '#84cc16' },
      version: { label: '版本', color: '#64748b' },
      external: { label: '外部', color: '#ec4899' },
      core: { label: '核心资产', color: '#0891b2' },
      audit: { label: '数据审计', color: '#be123c' },
    }
    const EV_KIND_FALLBACK = { label: '其他', color: '#8b8d98' }
    const EV_STATUS = {
      candidate: { label: '候选', color: '#0ea5e9' },
      validating: { label: '验证中', color: '#d9a636' },
      validated: { label: '已验证', color: '#30a46c' },
      disputed: { label: '有争议', color: '#f97316' },
      falsified: { label: '已证伪', color: '#e5484d' },
      expired: { label: '已过期', color: '#8b8d98' },
      archived: { label: '已归档', color: '#8b8d98' },
    }
    const EV_AVAIL = {
      complete: { label: '完整', color: '#30a46c' },
      partial: { label: '部分', color: '#d9a636' },
      unavailable: { label: '缺失', color: '#e5484d' },
      na: { label: '不适用', color: '#8b8d98' },
    }
    const EV_TABS = [
      ['overview', '总览'],
      ['graph', '概念图'],
      ['trace', '训练与审计日志'],
      ['river', '时间长河'],
      ['insights', '规律与验证'],
      ['audit', '数据审计'],
      ['growth', '成长度'],
      ['knowledge', '知识核心'],
      ['system', '第三视角'],
    ]
    const EV_HELP = {
      overview: {
        what: '这一页把“机器记了什么、哪里不可靠、现在强在哪、下一步该补什么”放在一屏里。',
        how: '先看成长度与核心质量，再看下方四个入口；红色待办优先处理，灰色是样本不足而不是 0。',
      },
      graph: {
        what: '概念图 v2 把最新系统纳入一张证据地图：模型与接入 / 控制模式 / Evidence / 数据生命周期 / 决策链 / 双轨 + 原六阶段；再往下保留旧六阶段证据图。',
        how: '新图只显示真实计数与真实关系（空节点=0、不造装饰边）；计数不是收益。旧六阶段图可继续点节点看样本与轨迹。',
      },
      trace: {
        what: '「训练与审计日志」：原始决策轨迹默认只写日志，用于训练/审计与可核查；当前 trace 尚未进入 v3 训练特征（v3 用 Evidence Fabric 的聚合 evidence/fills 等，trace 仅辅助）。',
        how: '默认折叠，不铺开原始长流；展开只显示最近 ≤20 条脱敏摘要 + 计数/大小；导出 JSONL/JSON 走 /memory/decision-log；完整历史在保留策略/导出里。',
      },
      river: {
        what: '按时间流动看每一天：浮球大小是当天事件量，颜色是当天已实现盈亏，位置就是日期。',
        how: '点浮球展开当天：决策/开仓/平仓/盈亏/胜率/权益和逐笔委托；再点“看这一天轨迹”继续下钻。点“冻结到这一天”只换历史视角，不重跑。',
      },
      insights: {
        what: '把证据变成可检验的经验：先检索相似案例与反例，再提交候选，跑正反镜像；通过即自动晋级，人工可事后否决。',
        how: '分母与样本量写在卡片上；无样本显示未知。机械检验通过即自动晋级；人工可事后标争议/证伪/归档否决。',
      },
      audit: {
        what: '原始事件里不合规、缺字段、价格异常或图谱投影断链的数据，会先进入审计队列，不会直接喂给引擎。',
        how: '点“扫描”发现问题；逐条看原始载荷后人工修正，或让 AI 给出补丁再逐条校验。只有合格且经审计的数据才进入核心。',
      },
      knowledge: {
        what: '只读知识核心：事实、认知、情景、程序、错误、演化六类，均从已有记忆派生，不生成新事实。',
        how: '先看每类计数与状态；点开条目看原始摘要。它不是交易信号，也不直接改权重。',
      },
      growth: {
        what: '九级成长度衡量的是“证据积累与自我修正能力”，不是收益率排名。',
        how: '每级要求全部满足才晋级；卡片列出还差多少。任何一级都不会因为单次盈利跳级。',
      },
      system: {
        what: '第三视角 v2：按最新系统层（数据/模型/控制/Evidence/记忆/演化/执行/保留/决策链/训练室）读当前真实状态；下方保留旧系统连线图。',
        how: '先看 currentState 与 whatToWatch（数据降级、证据未用、v3 ready 未激活、evolution rejected、训练空闲等）；再看每层状态与指标。状态来自真实 state，空/未启用不伪造。',
      },
    }
    const EV_SEVERITY = {
      critical: { label: '关键', color: '#e5484d' },
      warning: { label: '警告', color: '#d9a636' },
      info: { label: '提示', color: '#0ea5e9' },
    }

    function evTime(ts) {
      if (!ts) return '—'
      const date = new Date(typeof ts === 'number' ? ts : String(ts))
      if (Number.isNaN(date.getTime())) return '—'
      const pad = value => String(value).padStart(2, '0')
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function evDay(ts) {
      const date = new Date(typeof ts === 'number' ? ts : String(ts))
      if (Number.isNaN(date.getTime())) return '—'
      const pad = value => String(value).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }

    function evPatch(partial) {
      store.patch({ evolution: { ...store.get().evolution, ...partial } })
    }

    function evSummary(row) {
      const payload = row?.payload ?? {}
      const parts = []
      if (payload.action) parts.push(String(payload.action))
      if (payload.direction) parts.push(String(payload.direction))
      if (payload.reason) parts.push(String(payload.reason))
      if (payload.strategyId) parts.push(String(payload.strategyId))
      if (payload.pnl != null) parts.push(`盈亏 ${fmtMoney(payload.pnl)}`)
      if (payload.status) parts.push(String(payload.status))
      if (payload.summary) parts.push(String(payload.summary))
      return parts.filter(Boolean).join(' · ') || String(row?.type ?? '')
    }

    function evBadge(text, color) {
      return h('span', {
        style: {
          fontSize: 9, padding: '0 6px', borderRadius: 999, color,
          border: `1px solid ${color}`, background: 'transparent', whiteSpace: 'nowrap',
        },
      }, text)
    }

    function evRange(ev) {
      return { from: Date.now() - ev.range * 86400000, to: Date.now() }
    }

    // 「?」默认只显示一行提示，点开才是完整说明；悬浮也有同样的文字，
    // 这样第一次用的人不需要先读文档。
    function EvHelp({ help }) {
      const [open, setOpen] = useState(false)
      if (!help) return null
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
          h('span', {
            title: `${help.what}\n\n怎么看：${help.how}`,
            style: {
              width: 15, height: 15, borderRadius: 8, border: `1px solid ${LINE}`, color: MUTED,
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, cursor: 'help',
            },
          }, '?'),
          h('span', { style: { fontSize: 9, color: MUTED, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, help.what),
          h('button', {
            type: 'button', onClick: () => setOpen(value => !value),
            style: { appearance: 'none', border: 'none', background: 'transparent', color: BRAND, cursor: 'pointer', fontSize: 9, padding: 0 },
          }, open ? '收起' : '展开说明'),
        ),
        open
          ? h('div', {
            style: {
              fontSize: 9.5, color: MUTED, lineHeight: 1.7, padding: '7px 9px',
              border: `1px solid ${LINE}`, borderRadius: 8, background: 'var(--dsw-alias-bg-layer-2)',
            },
          },
          h('div', null, help.what),
          h('div', { style: { marginTop: 4, color: INK } }, `怎么看：${help.how}`))
          : null,
      )
    }

    let evolutionRequest = 0
    let evolutionPending = null
    function loadEvolution(options = {}) {
      const range = store.get().evolution.range
      if (evolutionPending?.range === range) return evolutionPending.promise
      const request = ++evolutionRequest
      const promise = fetchEvolution(request, options).finally(() => {
        if (request === evolutionRequest) evolutionPending = null
      })
      evolutionPending = { range, promise }
      return promise
    }

    async function fetchEvolution(request, { keepNode = false }) {
      const ev = store.get().evolution
      const { from, to } = evRange(ev)
      evPatch({ busy: true, error: null })
      try {
        const environment = ev.environment ?? 'all'
        const query = new URLSearchParams({ from: String(from), to: String(to), limit: '260', environment })
        // Phase 1: the overview needs only these. Render them immediately instead
        // of holding the whole page behind river/graph/audit scans.
        const fast = await Promise.allSettled([
          readJson(`${API}/memory/metrics?from=${from}&to=${to}&environment=${environment}`),
          readJson(`${API}/memory/growth`),
          readJson(`${API}/memory/core`),
          readJson(`${API}/memory/contract?limit=400`),
          readJson(`${API}/knowledge`),
        ])
        if (request !== evolutionRequest) return
        const fastLabels = ['指标', '成长度', '核心', '契约', '知识核心']
        const fastValues = fast.map(result => (result.status === 'fulfilled' ? result.value : null))
        const [metrics, growth, core, contract, knowledge] = fastValues
        const fastFailed = fast.map((result, index) => (result.status === 'rejected' ? fastLabels[index] : null)).filter(Boolean)
        evPatch({
          metrics, growth, core, contract, knowledge, busy: false,
          error: fastFailed.length ? `部分数据读取失败：${fastFailed.join('、')}；其余已加载，可稍后刷新重试。` : null,
          node: keepNode ? store.get().evolution.node : null,
          trace: store.get().evolution.trace,
        })
        // Phase 2: evidence-heavy views fill in independently. A slow scan
        // must not hold the overview/concept tabs behind one global promise.
        const slowRequests = [
          ['graph', `${API}/memory/graph?${query.toString()}`],
          ['experiences', `${API}/memory/experiences?limit=100`],
          ['lineage', `${API}/memory/lineage?limit=120`],
          ['river', `${API}/memory/river?from=${from}&to=${to}&environment=${environment}`],
          ['gaps', `${API}/memory/gaps?limit=60`],
          ['snapshots', `${API}/memory/snapshots?limit=40`],
          ['concept', `${API}/memory/concept?from=${from}&to=${to}`],
          ['audit', `${API}/memory/audit?limit=80`],
        ]
        const slowFailures = []
        await Promise.allSettled(slowRequests.map(async ([key, url]) => {
          try {
            const value = await readJson(url)
            if (request === evolutionRequest) {
              const patch = { [key]: value }
              if (key === 'concept' && value && typeof value === 'object') {
                patch.conceptV2 = value.concept ?? value.conceptV2 ?? null
                patch.thirdPerson = value.thirdPerson ?? null
                patch.rawLog = value.rawLog ?? null
                // 1.0.110: failure memory + guards travel on the concept payload
                // (the UI's loadEvolution fetches memory/concept, not
                // memory/evolution); without copying them ev.failureLessons
                // stayed undefined and the card always read "失败教训 0 条".
                patch.failureLessons = value.failureLessons ?? null
              }
              evPatch(patch)
            }
          } catch (error) {
            slowFailures.push(key)
            if (request === evolutionRequest) evPatch({ error: `部分数据读取失败：${key}` })
            throw error
          }
        }))
        if (request !== evolutionRequest) return
        if (slowFailures.length) evPatch({ error: `部分数据读取失败：${slowFailures.join('、')}；其余已加载，可稍后刷新重试。` })
      } catch (error) {
        evPatch({ busy: false, error: String(error?.message ?? error) })
      }
    }

    async function loadTrace(runId) {
      const ev = store.get().evolution
      evPatch({ busy: true, error: null })
      try {
        const query = new URLSearchParams()
        if (runId) query.set('runId', runId)
        const trace = await readJson(`${API}/memory/trace?${query.toString()}`)
        evPatch({ trace, traceRun: trace.runId ?? null, busy: false, tab: 'trace' })
      } catch (error) {
        evPatch({ busy: false, error: String(error?.message ?? error) })
      }
    }

    async function loadNode(nodeId) {
      if (!nodeId) {
        evPatch({ node: null, neighbours: null })
        return
      }
      const ev = store.get().evolution
      evPatch({ node: nodeId, neighbours: null })
      try {
        const query = new URLSearchParams({ node: nodeId, limit: '80' })
        if (ev.asOf) query.set('asOf', String(ev.asOf))
        const data = await readJson(`${API}/memory/neighbours?${query.toString()}`)
        if (store.get().evolution.node === nodeId) evPatch({ neighbours: data })
      } catch (error) {
        evPatch({ neighbours: { error: String(error?.message ?? error), edges: [] } })
      }
    }

    async function loadExperience(id) {
      if (!id) {
        evPatch({ experience: null })
        return
      }
      evPatch({ experience: { loading: true, id } })
      try {
        const data = await readJson(`${API}/memory/experience?id=${encodeURIComponent(id)}`)
        // 1.0.110: the endpoint returns {ok, experience}; the drawer used to
        // store the wrapper as ev.experience, so ev.experience.id was undefined
        // and the "正/反镜像检验" button posted {days:180} with no id → SQLite
        // "Provided value cannot be bound to SQLite parameter 1". Unwrap it.
        const experience = data?.experience ?? data
        if (!experience || !experience.id) throw new Error('经验不存在或 id 缺失')
        evPatch({ experience })
      } catch (error) {
        evPatch({ experience: { error: String(error?.message ?? error) } })
      }
    }

    async function loadScenario(id) {
      if (!id) return
      const query = new URLSearchParams({ id })
      try {
        const data = await readJson(`${API}/memory/scenario?${query.toString()}`)
        evPatch({ scenario: data })
      } catch (error) {
        evPatch({ scenario: { error: String(error?.message ?? error) } })
      }
    }

    async function fetchSimilar() {
      const ev = store.get().evolution
      const current = store.get().snapshot?.instruments?.[0]
      const query = new URLSearchParams({
        instrument: ev.instrument || current?.key || 'BTCUSDT',
        limit: '18',
      })
      if (current?.regime?.id) query.set('regime', current.regime.id)
      evPatch({ busy: true, error: null })
      try {
        const data = await readJson(`${API}/memory/similar?${query.toString()}`)
        evPatch({ similar: data, busy: false })
      } catch (error) {
        evPatch({ busy: false, error: String(error?.message ?? error) })
      }
    }

    async function exportEvolution() {
      const ev = store.get().evolution
      const { from, to } = evRange(ev)
      try {
        const response = await fetch(`${API}/memory/export?from=${from}&to=${to}`, { headers: { accept: 'application/json' } })
        if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
        const blob = await response.blob()
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = `d01-evolution-${evDay(Date.now())}.json`
        document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
        setTimeout(() => URL.revokeObjectURL(url), 2000)
        evPatch({ note: '已导出研究证据包（不含密钥）' })
      } catch (error) {
        evPatch({ error: String(error?.message ?? error) })
      }
    }

    async function experienceAction(action, payload) {
      evPatch({ busy: true, error: null })
      try {
        const data = await postJson(`memory/${action}`, payload)
        evPatch({ busy: false, note: data.note ?? '已记录' })
        await loadEvolution({ keepNode: true })
        const id = payload?.id ?? data?.experience?.id ?? data?.experiment?.experienceId
        if (id) await loadExperience(id)
      } catch (error) {
        evPatch({ busy: false, error: String(error?.message ?? error) })
      }
    }

    function Drawer({ title, subtitle, onClose, onDismiss, children }) {
      const dismiss = onDismiss ?? onClose
      const closeRef = useRef(null)
      const panelRef = useRef(null)
      // 用 ref 保存最新的关闭函数，effect 只挂载一次；否则每敲一个字符都会重挂
      // 监听并把焦点抢回关闭按钮，审计补丁输入框会没法连续输入。
      const dismissRef = useRef(dismiss)
      dismissRef.current = dismiss
      useEffect(() => {
        // 打开后把焦点放到关闭按钮，Esc 与外部点击都能退出；
        // preventScroll 避免在滚动的证据列表里把面板顶飞。
        const timer = setTimeout(() => {
          try { closeRef.current?.focus({ preventScroll: true }) } catch { /* ignore */ }
        }, 30)
        const onKey = event => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            dismissRef.current()
          }
        }
        // 捕获阶段监听 mousedown：点页签、点别的节点、点空白都先收起当前抽屉，
        // 但点击仍会传给底层控件，所以“关掉旧抽屉 + 打开新抽屉”是一步完成的。
        const onDown = event => {
          if (panelRef.current && !panelRef.current.contains(event.target)) dismissRef.current()
        }
        window.addEventListener('keydown', onKey)
        document.addEventListener('mousedown', onDown, true)
        return () => {
          clearTimeout(timer)
          window.removeEventListener('keydown', onKey)
          document.removeEventListener('mousedown', onDown, true)
        }
      }, [])
      return h('div', {
          ref: panelRef,
          role: 'dialog', 'aria-label': title, 'data-ev-drawer': 'true',
          style: {
            position: 'absolute', top: 8, right: 10, width: 420, maxWidth: 'calc(100% - 20px)',
            maxHeight: '86%', zIndex: 9, borderRadius: 10, overflow: 'hidden',
            background: 'var(--dsw-alias-bg-layer-1)', border: `1px solid ${LINE}`,
            boxShadow: '0 12px 32px rgba(0,0,0,.22)', display: 'flex', flexDirection: 'column',
          },
        },
        h('div', {
          style: {
            display: 'flex', alignItems: 'flex-start', gap: 8, padding: '10px 12px 8px',
            borderBottom: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-layer-1)',
          },
        },
        h('div', { style: { minWidth: 0, flex: 1 } },
          h('div', { style: { fontSize: 12, fontWeight: 650, color: INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, title),
          subtitle ? h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.5, marginTop: 2 } }, subtitle) : null,
        ),
        h('button', {
          ref: closeRef, type: 'button', onClick: onClose, 'aria-label': '关闭', title: '关闭（Esc）',
          style: { flex: '0 0 auto', appearance: 'none', border: 'none', background: 'transparent', color: MUTED, cursor: 'pointer', fontSize: 15, lineHeight: 1, padding: '1px 2px' },
        }, '×'),
        ),
        h('div', {
          style: { padding: '10px 12px 12px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8, overscrollBehavior: 'contain', minWidth: 0 },
        }, children),
      )
    }

    function EvolutionGraph({ ev, t }) {
      const [zoom, setZoom] = useState(1)
      const concept = ev.concept
      if (!concept) {
        return h('div', { style: { fontSize: 10, color: MUTED, padding: '28px 0', textAlign: 'center' } },
          ev.busy ? '正在折叠概念图…' : '还没有可展示的概念。先让引擎跑一轮，或把时间范围放宽。')
      }
      const query = ev.query.trim().toLowerCase()
      const lanes = concept.lanes ?? []
      const nodes = (concept.nodes ?? []).filter(node => {
        if (ev.instrument && node.filter?.instrument && node.filter.instrument !== ev.instrument) return false
        if (query && !String(node.label ?? '').toLowerCase().includes(query)) return false
        return true
      })
      const kept = new Set(nodes.map(node => node.id))
      const edges = (concept.edges ?? []).filter(edge => kept.has(edge.from) && kept.has(edge.to))
      const width = 980
      const height = 540
      const top = 86
      const bottom = height - 42
      const maxCount = Math.max(1, ...nodes.map(node => Number(node.count ?? 1)))
      const laneX = index => 88 + index * ((width - 176) / Math.max(1, lanes.length - 1))
      const layout = useMemo(() => {
        const result = new Map()
        lanes.forEach((lane, laneIndex) => {
          const list = nodes.filter(node => node.lane === lane.id).sort((a, b) => Number(b.count ?? 1) - Number(a.count ?? 1))
          const x = laneX(laneIndex)
          const gap = list.length > 1 ? (bottom - top) / (list.length - 1) : 0
          list.forEach((node, index) => {
            const y = list.length > 1 ? top + index * gap : (top + bottom) / 2
            result.set(node.id, { x, y })
          })
        })
        return result
      }, [nodes, lanes])
      const maxEdge = Math.max(1, ...edges.map(edge => Number(edge.count ?? 1)))
      const selected = ev.conceptNode ? nodes.find(node => node.id === ev.conceptNode) : null
      const selectedSamples = selected?.samples ?? []
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, position: 'relative' } },
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 9.5, color: MUTED } }, `${nodes.length} 个概念 · ${edges.length} 条关系 · 数字为样本数`),
          ev.asOf ? evBadge(`历史冻结 ${evDay(ev.asOf)}`, WARN) : null,
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 4, alignItems: 'center' } },
            h('button', { type: 'button', onClick: () => setZoom(value => Math.max(0.6, Number((value - 0.15).toFixed(2)))), style: { appearance: 'none', border: `1px solid ${LINE}`, background: 'transparent', color: MUTED, borderRadius: 6, cursor: 'pointer', fontSize: 10, padding: '1px 7px' } }, '−'),
            h('span', { style: { fontSize: 9, color: MUTED, minWidth: 32, textAlign: 'center' } }, `${Math.round(zoom * 100)}%`),
            h('button', { type: 'button', onClick: () => setZoom(value => Math.min(2, Number((value + 0.15).toFixed(2)))), style: { appearance: 'none', border: `1px solid ${LINE}`, background: 'transparent', color: MUTED, borderRadius: 6, cursor: 'pointer', fontSize: 10, padding: '1px 7px' } }, '+'),
          ),
        ),
        h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, background: 'var(--dsw-alias-bg-base)', overflow: 'hidden' } },
          h('svg', { viewBox: `0 0 ${width} ${height}`, style: { width: '100%', height: 'auto', display: 'block' } },
            h('defs', null,
              h('marker', { id: 'ev-arrow2', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 5, markerHeight: 5, orient: 'auto' },
                h('path', { d: 'M0,0 L8,4 L0,8 Z', fill: 'var(--dsw-alias-label-tertiary)' }))),
            h('g', { transform: `translate(${width / 2} ${height / 2}) scale(${zoom}) translate(${-width / 2} ${-height / 2})` },
              lanes.map((lane, index) => {
                const x = laneX(index)
                return h('g', { key: lane.id },
                  h('rect', { x: x - 68, y: 34, width: 136, height: height - 52, rx: 10, fill: index % 2 ? 'var(--dsw-alias-bg-layer-2)' : 'transparent', stroke: LINE, strokeOpacity: 0.35 }),
                  h('text', { x, y: 22, textAnchor: 'middle', fontSize: 11, fontWeight: 650, fill: INK }, lane.label),
                  h('text', { x, y: 35, textAnchor: 'middle', fontSize: 7.5, fill: MUTED }, lane.note),
                )
              }),
              edges.map((edge, index) => {
                const a = layout.get(edge.from)
                const b = layout.get(edge.to)
                if (!a || !b) return null
                const active = ev.conceptNode && (edge.from === ev.conceptNode || edge.to === ev.conceptNode)
                const midX = (a.x + b.x) / 2
                const path = `M ${a.x} ${a.y} C ${midX} ${a.y}, ${midX} ${b.y}, ${b.x} ${b.y}`
                return h('g', { key: `${edge.from}-${edge.to}-${index}` },
                  h('path', {
                    d: path, fill: 'none', markerEnd: 'url(#ev-arrow2)',
                    stroke: active ? BRAND : 'var(--dsw-alias-label-tertiary)',
                    strokeWidth: active ? 2 : 0.7 + (Number(edge.count ?? 1) / maxEdge) * 1.6,
                    strokeOpacity: active ? 0.9 : 0.28,
                  }),
                  h('text', { x: midX, y: (a.y + b.y) / 2 - 3, textAnchor: 'middle', fontSize: 6.5, fill: MUTED, opacity: 0.85 }, edge.relation),
                )
              }),
              nodes.map(node => {
                const point = layout.get(node.id)
                if (!point) return null
                const meta = EV_KINDS[node.kind] ?? EV_KIND_FALLBACK
                const radius = 10 + Math.sqrt(Number(node.count ?? 1) / maxCount) * 16
                const active = ev.conceptNode === node.id
                return h('g', {
                  key: node.id, transform: `translate(${point.x} ${point.y})`, style: { cursor: 'pointer' },
                  onClick: () => evPatch({ conceptNode: active ? null : node.id }),
                },
                h('circle', { r: radius, fill: meta.color, fillOpacity: active ? 0.95 : 0.8, stroke: active ? '#fff' : 'none', strokeWidth: 1.4 }),
                h('text', { y: -2, textAnchor: 'middle', fontSize: 7.5, fontWeight: 650, fill: '#fff', style: { paintOrder: 'stroke', stroke: meta.color, strokeWidth: 2 } }, String(node.count ?? '')),
                h('text', { y: radius + 10, textAnchor: 'middle', fontSize: 7.5, fill: INK, style: { paintOrder: 'stroke', stroke: 'var(--dsw-alias-bg-base)', strokeWidth: 2.4 } }, String(node.label ?? '').slice(0, 16)),
                )
              }),
            ),
          ),
        ),
        h('div', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.6 } },
          concept.quality?.note ?? '', ' 点节点看样本；原始证据仍以决策轨迹为准。'),
        selected
          ? h(Drawer, {
            title: selected.label,
            subtitle: `聚合样本 ${selected.count ?? 0} · ${(EV_KINDS[selected.kind] ?? EV_KIND_FALLBACK).label}${selected.meta?.critical ? ` · 关键审计 ${selected.meta.critical}` : ''}`,
            onClose: () => evPatch({ conceptNode: null }),
          },
          h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.6 } }, '样本（点击跳到对应运行轨迹）：'),
          selectedSamples.length
            ? selectedSamples.map(sample =>
              h('div', {
                key: sample.id, onClick: () => { if (sample.runId) void loadTrace(sample.runId) },
                style: { fontSize: 9, color: INK, borderBottom: `1px solid ${LINE}`, padding: '4px 0', cursor: sample.runId ? 'pointer' : 'default' },
              },
              h('div', { style: { color: MUTED, fontSize: 8.5 } }, `${evTime(sample.at)} · ${sample.type}`),
              h('div', null, sample.summary)))
            : h('div', { style: { fontSize: 9, color: MUTED } }, '这类节点是聚合概念，没有直接样本；到决策轨迹里按运行查看原始事件。'),
          selected.filter?.audit
            ? h('div', { style: { fontSize: 9, color: WARN } }, '到「数据审计」处理这些问题；处理后核心会在下一次构建时更新。')
            : null,
          )
          : null,
      )
    }

    function EvolutionRiver({ ev, t }) {
      const river = ev.river ?? { days: [], runs: [] }
      const days = river.days ?? []
      if (!days.length) {
        return h('div', { style: { fontSize: 10, color: MUTED, padding: '28px 0', textAlign: 'center' } },
          ev.busy ? '正在读取时间长河…' : '时间范围内还没有记录。运行一轮后，这里会出现按天的决策、委托与权益。')
      }
      const width = 1000
      const height = 250
      const count = days.length
      const xOf = index => (count === 1 ? width / 2 : 72 + index * ((width - 144) / (count - 1)))
      const centerY = index => 138 + Math.sin(index * 1.15) * 16
      const anchors = count === 1
        ? [[24, 138], [500, 122], [976, 138]]
        : days.map((day, index) => [xOf(index), centerY(index)])
      const bandTop = anchors.map(([x, y], index) => `${index === 0 ? 'M' : 'L'} ${x} ${y - 34}`).join(' ')
      const bandBottom = anchors.map(([x, y], index) => `${index === 0 ? 'M' : 'L'} ${x} ${y + 34}`).reverse().join(' L ')
      const band = `${bandTop} L ${anchors[anchors.length - 1][0]} ${anchors[anchors.length - 1][1] + 34} L ${anchors[anchors.length - 1][0]} ${anchors[anchors.length - 1][1] - 34} ${bandBottom} Z`
      const selected = ev.riverDay ? days.find(day => day.day === ev.riverDay) : null
      const maxEvents = Math.max(1, ...days.map(day => Number(day.events ?? 0)))
      const curve = river.curve ?? []
      const curveValues = curve.map(point => Number(point.cumulativePnl ?? 0))
      const curveMin = curveValues.length ? Math.min(0, ...curveValues) : 0
      const curveMax = curveValues.length ? Math.max(0, ...curveValues) : 0
      const curveSpan = Math.max(0.01, curveMax - curveMin)
      const curveY = value => 120 - ((Number(value) - curveMin) / curveSpan) * 90
      const curveText = values => values.map((value, index) => `${index === 0 ? 'M' : 'L'} ${curve.length === 1 ? 500 : 30 + index * (940 / (curve.length - 1))} ${curveY(value)}`).join(' ')
      const orderRows = (selected?.orders ?? []).slice(0, 40).map(order => h('div', {
        key: order.eventId ?? `${order.at}-${order.key}`,
        style: { display: 'flex', gap: 8, fontSize: 9, padding: '3px 0', borderBottom: `1px solid ${LINE}`, color: INK },
      },
      h('span', { style: { minWidth: 80, color: MUTED } }, evTime(order.at)),
      h('span', { style: { minWidth: 90 } }, order.label ?? order.key ?? '—'),
      h('span', { style: { minWidth: 52 } }, order.action === 'close' ? '平仓' : '开仓'),
      h('span', { style: { minWidth: 80, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, order.price ?? '—'),
      h('span', { style: { marginLeft: 'auto', color: order.pnl > 0 ? UP : order.pnl < 0 ? DOWN : MUTED } }, order.action === 'close' ? (order.pnl == null ? '—' : fmtMoney(order.pnl)) : '—')))
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, position: 'relative' } },
        h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } },
          '一条按时间流动的河：每个浮球是一天，大小=当天采集事件量，颜色=当天已实现净盈亏（扣手续费/资金费；未实现浮盈不计）。灰色/空白球=当天无采集事件（未运行或未采集），不代表完整 0 笔成交。训练盘 paper shadow 的开/平仓已补录；点浮球看当天开单、净盈亏和决策。', h('span', { style: { marginLeft: 6, color: MUTED } }, `当前：${(river.environment ?? ev.environment ?? 'all') === 'live' ? '实盘' : (river.environment ?? ev.environment ?? 'all') === 'paper' ? '模拟' : '混合'}`),
          days.length === 1 ? h('span', { style: { color: WARN, marginLeft: 6 } }, '目前只有 1 天记录（采集从本轮开始），运行越久河会越长。') : null),
        (river.captureGaps ?? []).length ? h('div', { 'data-river-gaps': 'true', style: { fontSize: 8.8, color: WARN, lineHeight: 1.6 } },
          `无采集事件的日期：${river.captureGaps.join('、')}。这些天没有可核实的事件记录，不要当作完整 0 笔成交；历史缺口（1.0.114 前训练盘决策未入库）不会被补造，今天无记录=训练/实盘均未运行或尚未采集。`) : null,
        h('div', { style: { width: '100%', overflowX: 'auto', background: 'var(--dsw-alias-bg-base)', borderRadius: 10, border: `1px solid ${LINE}` } },
          h('svg', { viewBox: `0 0 ${width} ${height}`, style: { width: '100%', minWidth: 620, display: 'block' } },
            h('defs', null,
              h('linearGradient', { id: 'riverWater', x1: '0', x2: '1', y1: '0', y2: '0' },
                h('stop', { offset: '0%', stopColor: 'rgba(14,165,233,.20)' }),
                h('stop', { offset: '55%', stopColor: 'rgba(14,165,233,.38)' }),
                h('stop', { offset: '100%', stopColor: 'rgba(14,165,233,.20)' })),
            ),
            h('path', { d: band, fill: 'url(#riverWater)', stroke: 'rgba(14,165,233,.45)', strokeWidth: 1 }),
            h('text', { x: 18, y: 30, fontSize: 10, fill: MUTED }, '更早'),
            h('text', { x: width - 18, y: 30, fontSize: 10, fill: MUTED, textAnchor: 'end' }, '现在'),
            days.map((day, index) => {
              const x = xOf(index)
              const y = centerY(index)
              const radius = 9 + Math.min(15, Math.sqrt(Number(day.events ?? 0) / maxEvents) * 16)
              const pnl = Number(day.pnl ?? 0)
              const observed = day.observed !== false
              const color = !observed ? MUTED : (pnl > 0 ? UP : pnl < 0 ? DOWN : BRAND)
              const active = ev.riverDay === day.day
              return h('g', {
                key: day.day, style: { cursor: 'pointer' },
                onClick: () => evPatch({ riverDay: active ? null : day.day }),
              },
              h('circle', { cx: x, cy: y, r: (observed ? radius : 8) + (active ? 5 : 0), fill: active ? color : 'var(--dsw-alias-bg-base)', stroke: color, strokeWidth: active ? 3 : 2, opacity: observed ? 0.95 : 0.45 }),
              h('text', { x, y: y + 3.5, textAnchor: 'middle', fontSize: 8.5, fill: active ? '#fff' : color, fontWeight: 600 }, observed ? String(day.trades ?? 0) : '·'),
              h('text', { x, y: y - radius - 9, textAnchor: 'middle', fontSize: 8.5, fill: INK }, day.day.slice(5)),
              h('text', { x, y: y + radius + 15, textAnchor: 'middle', fontSize: 8, fill: observed ? MUTED : WARN }, observed ? `${day.decisions} 决策${day.trades ? ` · ${day.trades} 笔` : ''}` : '无采集'),
              h('title', null, observed ? `${day.day} · 决策 ${day.decisions} · 开仓 ${day.opens} · 平仓 ${day.trades} · 净盈亏 ${day.pnl}` : `${day.day} · 无采集事件（未运行或未采集；不是完整 0 笔成交）`),
              )
            }),
          ),
        ),
        curve.length
          ? h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 10, padding: 10, background: 'var(--dsw-alias-bg-base)' } },
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 4 } },
              h('span', { style: { fontSize: 11, fontWeight: 650, color: INK } }, '盈亏轨迹'),
              h('span', { style: { fontSize: 8.5, color: MUTED } }, '按天累计已实现盈亏；点上方浮球可查看当天明细'),
              h('span', { style: { marginLeft: 'auto', fontSize: 10, fontWeight: 650, color: curveValues[curveValues.length - 1] >= 0 ? UP : DOWN } }, `累计 ${fmtMoney(curveValues[curveValues.length - 1])}`),
            ),
            h('svg', { viewBox: '0 0 1000 140', style: { width: '100%', height: 140, display: 'block' } },
              h('line', { x1: 30, x2: 970, y1: 120, y2: 120, stroke: LINE, strokeWidth: 1 }),
              curve.length > 1 ? h('path', { d: curveText(curveValues), fill: 'none', stroke: curveValues[curveValues.length - 1] >= 0 ? UP : DOWN, strokeWidth: 2.2, strokeLinejoin: 'round', strokeLinecap: 'round' }) : null,
              curve.map((point, index) => {
                const x = curve.length === 1 ? 500 : 30 + index * (940 / (curve.length - 1))
                const y = curveY(point.cumulativePnl)
                const color = Number(point.cumulativePnl) >= 0 ? UP : DOWN
                return h('g', { key: point.day },
                  h('circle', { cx: x, cy: y, r: 3.5, fill: color, stroke: 'var(--dsw-alias-bg-base)', strokeWidth: 1 }),
                  h('text', { x, y: 134, textAnchor: 'middle', fontSize: 8, fill: MUTED }, point.day.slice(5)),
                  h('title', null, `${point.day} 当日 ${fmtMoney(point.pnl)} / 累计 ${fmtMoney(point.cumulativePnl)}`),
                )
              }),
            ),
          )
          : null,
        selected
          ? h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 8, background: 'var(--dsw-alias-bg-layer-1)' } },
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 13, fontWeight: 650, color: INK } }, selected.day),
              h('span', { style: { fontSize: 9.5, color: MUTED } }, selected.summary),
              h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 4 } },
                h(Chip, {
                  onClick: () => {
                    const end = new Date(`${selected.day}T23:59:59`).getTime()
                    evPatch({ asOf: end, note: `已冻结到 ${selected.day} 23:59（只读历史投影）` })
                    void (async () => {
                      try {
                        const query = new URLSearchParams({ asOf: String(end), limit: '260', environment: ev.environment ?? 'all' })
                        const graph = await readJson(`${API}/memory/graph?${query.toString()}`)
                        evPatch({ graph })
                      } catch { /* keep last graph */ }
                    })()
                  },
                }, '冻结到这一天'),
                h(Chip, {
                  onClick: () => {
                    const runId = selected.runs?.[selected.runs.length - 1]
                    if (runId) { evPatch({ tab: 'trace' }); void loadTrace(runId) }
                  },
                }, '看这一天轨迹'),
                h(Chip, { onClick: () => evPatch({ riverDay: null }) }, '收起'),
              ),
            ),
            h('div', { style: { display: 'flex', gap: 14, flexWrap: 'wrap' } },
              [['决策', selected.decisions], ['开仓', selected.opens], ['平仓', selected.trades], ['胜/负', `${selected.wins}/${selected.losses}`],
                ['盈亏', fmtMoney(selected.pnl)], ['胜率', selected.winRate == null ? '—' : `${selected.winRate}%`], ['权益', selected.equity == null ? '—' : fmtMoney(selected.equity)], ['运行', selected.runs?.length ?? 0]]
                .map(([label, value]) => h('div', { key: label, style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 58 } },
                  h('span', { style: { fontSize: 8.5, color: MUTED } }, label),
                  h('span', { style: { fontSize: 12, fontWeight: 600, color: label === '盈亏' ? (selected.pnl > 0 ? UP : selected.pnl < 0 ? DOWN : INK) : INK } }, value)))),
            h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', fontSize: 8.5, color: MUTED } },
              (selected.instruments ?? []).slice(0, 10).map(key => h('span', { key, style: { border: `1px solid ${LINE}`, borderRadius: 999, padding: '0 6px' } }, key)),
              Object.entries(selected.actions ?? {}).map(([action, n]) => h('span', { key: action, style: { color: MUTED } }, `${humanActionClient(action)} ${n}`)),
            ),
            orderRows.length
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 0 } },
                h('div', { style: { display: 'flex', gap: 8, fontSize: 8.5, color: MUTED, padding: '3px 0', borderBottom: `1px solid ${LINE}` } },
                  h('span', { style: { minWidth: 80 } }, '时间'), h('span', { style: { minWidth: 90 } }, '标的'), h('span', { style: { minWidth: 52 } }, '动作'),
                  h('span', { style: { minWidth: 80, textAlign: 'right' } }, '价格'), h('span', { style: { marginLeft: 'auto' } }, '净盈亏(扣费)')),
                orderRows)
              : h('div', { style: { fontSize: 9, color: MUTED } }, '这一天没有开平仓记录；上方“决策”里仍能看到当时看到了什么。'),
            (selected.decisionSamples ?? []).length
              ? h('div', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.7 } },
                '当天决策样本：' + selected.decisionSamples.map(item => `${item.key ?? ''} ${humanActionClient(item.action)}(${Math.round(Number(item.conviction ?? 0) * 100)}%)`).join(' · '))
              : null)
          : null,
      )
    }

    function humanActionClient(action) {
      return ({ long: '做多', short: '做空', wait: '观望', watch: '观察', close: '平仓', buy: '买入', sell: '卖出', hold: '持有', none: '无动作' })[action] ?? (action || '—')
    }

    function EvolutionTrace({ ev, t }) {
      const trace = ev.trace
      const [detail, setDetail] = useState(null)
      const [filter, setFilter] = useState('all')
      if (!trace) {
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          h('div', { style: { fontSize: 9.5, color: MUTED } }, '选择一轮运行，查看它当时真实看到、想到与做了什么。'),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            (ev.river?.runs ?? []).slice(-10).reverse().map(run =>
              h(Chip, { key: run.runId, onClick: () => { void loadTrace(run.runId) } },
                `${evTime(run.start)} · ${run.trades ?? 0} 笔`)),
          ),
          h(Chip, { onClick: () => { void loadTrace(null) } }, '最近一轮'),
        )
      }
      const avail = trace.scenario?.completeness ?? 'na'
      const runs = ev.river?.runs ?? []
      const chain = (trace.chain ?? []).filter(row => filter === 'all' || String(row.type).startsWith(filter))
      const filters = [['all', '全部'], ['decision', '决策'], ['execution.order', '委托'], ['risk.action', '风险'], ['brain.report', '大脑'], ['review', '复盘'], ['session', '会话']]
      const detailPayload = detail?.payload ?? {}
      const evidence = Array.isArray(detailPayload.evidence) ? detailPayload.evidence : []
      const quality = detailPayload.dataQuality ?? null
      const inputs = detailPayload.inputs ?? null
      const plan = detailPayload.plan ?? null
      const reasoning = Array.isArray(detailPayload.reasoning) ? detailPayload.reasoning.slice(0, 8) : []
      const kv = (title, rows) => {
        const kept = rows.filter(([, value]) => value !== null && value !== undefined && value !== '')
        if (!kept.length) return null
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 } },
          h('div', { style: { fontSize: 8.5, fontWeight: 650, color: MUTED, letterSpacing: 0.3 } }, title),
          ...kept.map(([label, value]) => h('div', { key: `${title}-${label}`, style: { display: 'grid', gridTemplateColumns: 'minmax(58px, auto) minmax(0, 1fr)', gap: 8, fontSize: 9.5, minWidth: 0 } },
            h('span', { style: { color: MUTED, whiteSpace: 'nowrap' } }, label),
            h('span', { style: { color: INK, wordBreak: 'break-word', minWidth: 0 } }, String(value)))))
      }
      const fields = [
        ['动作', detailPayload.action ? humanActionClient(detailPayload.action) : null],
        ['方向', detailPayload.direction ?? null],
        ['置信度', detailPayload.conviction != null ? `${Math.round(Number(detailPayload.conviction) * 100)}%` : null],
        ['阈值', detailPayload.threshold != null ? Math.round(Number(detailPayload.threshold) * 100) + '%' : null],
        ['价格', detailPayload.price ?? null],
        ['盈亏', detailPayload.pnl != null ? fmtMoney(detailPayload.pnl) : null],
        ['状态', detailPayload.status ?? null],
        ['市场状态', detailPayload.regime ?? null],
        ['策略', detailPayload.strategyId ?? detailPayload.strategy ?? null],
        ['原因', detailPayload.reason ?? detailPayload.note ?? null],
      ].filter(([, value]) => value !== null && value !== undefined && value !== '')
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, position: 'relative' } },
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 11, fontWeight: 600, color: INK } }, `运行 ${String(trace.runId ?? '').slice(-12)}`),
          evBadge(`证据 ${EV_AVAIL[avail]?.label ?? avail}`, EV_AVAIL[avail]?.color ?? MUTED),
          trace.startedAt ? h('span', { style: { fontSize: 9, color: MUTED } }, `${evTime(trace.startedAt)} → ${evTime(trace.stoppedAt)}`) : null,
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 4 } },
            runs.length ? h('select', {
              value: trace.runId ?? '', onChange: event => { void loadTrace(event.target.value) },
              style: { fontSize: 9, background: 'transparent', color: MUTED, border: `1px solid ${LINE}`, borderRadius: 6, padding: '1px 4px' },
            }, runs.slice(-20).reverse().map(run => h('option', { key: run.runId, value: run.runId }, `${evTime(run.start)} · ${run.trades ?? 0}笔`))) : null,
            h(Chip, { onClick: () => { void loadTrace(trace.runId) } }, '刷新'),
          ),
        ),
        h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 9, color: MUTED } },
          [['行情快照', trace.counts?.ticks], ['决策', trace.counts?.decisions], ['委托', trace.counts?.orders],
            ['大脑', trace.counts?.brain], ['风险', trace.counts?.risk], ['复盘', trace.counts?.reviews]]
            .map(([label, value]) => cell(label, value ?? 0)),
        ),
        h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' } },
          filters.map(([value, label]) => h(Chip, { key: value, active: filter === value, onClick: () => setFilter(value) }, label)),
          h('span', { style: { fontSize: 8.5, color: MUTED, marginLeft: 'auto' } }, `${chain.length} 条事件 · 点击任意一条看当时细节`),
        ),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 0 } },
          chain.slice(0, 400).map((row, index) =>
            h('div', {
              key: row.id ?? `${row.type}-${index}`,
              onClick: () => setDetail(row),
              style: {
                display: 'flex', gap: 8, alignItems: 'baseline', padding: '5px 2px', cursor: 'pointer',
                borderBottom: `1px solid ${LINE}`,
                background: row.id === detail?.id ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
              },
            },
            h('span', { style: { fontSize: 8.5, color: MUTED, minWidth: 92, fontVariantNumeric: 'tabular-nums' } }, row.time ?? evTime(row.occurredAt ?? row.at)),
            h('span', { style: { width: 6, height: 6, borderRadius: 3, marginTop: 1, flex: '0 0 auto', background: (EV_KINDS[String(row.type).split('.')[0]] ?? EV_KIND_FALLBACK).color } }),
            h('span', { style: { fontSize: 8.5, color: MUTED, minWidth: 74 } }, (EV_KINDS[String(row.type).split('.')[0]] ?? EV_KIND_FALLBACK).label),
            h('span', { style: { fontSize: 9.5, color: INK, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.summary || row.title || evSummary(row)),
            row.availability
              ? evBadge(EV_AVAIL[row.availability]?.label ?? row.availability, EV_AVAIL[row.availability]?.color ?? MUTED)
              : null,
            ),
          ),
        ),
        chain.length === 0
          ? h('div', { style: { fontSize: 9.5, color: MUTED, padding: '16px 0' } }, '这一轮没有记录到事件。可能是采集刚上线，或该轮被拒绝/没有信号。')
          : null,
        detail
          ? h('div', {
            style: {
              marginTop: 10, border: `1px solid ${LINE}`, borderRadius: 10,
              background: 'var(--dsw-alias-bg-layer-2)', padding: 12,
              display: 'flex', flexDirection: 'column', gap: 10,
            },
          },
            h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 8 } },
              h('div', { style: { minWidth: 0 } },
                h('div', { style: { fontSize: 11, fontWeight: 650, color: INK } }, detail.summary || detail.title || detail.type),
                h('div', { style: { fontSize: 9, color: MUTED, marginTop: 2 } }, `${detail.time ?? evTime(detail.occurredAt)} · ${detail.instrument ?? '全局'} · ${detail.type}`)),
              h('div', { style: { marginLeft: 'auto' } }, h(Chip, { onClick: () => setDetail(null) }, '收起'))),
            fields.length
              ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '4px 16px', fontSize: 9.5, color: INK, minWidth: 0 } },
                fields.map(([label, value]) => h('div', { key: label, style: { display: 'grid', gridTemplateColumns: 'minmax(58px, auto) minmax(0, 1fr)', gap: 8, minWidth: 0 } },
                  h('span', { style: { color: MUTED, whiteSpace: 'nowrap' } }, label),
                  h('span', { style: { wordBreak: 'break-word', minWidth: 0 } }, String(value)))))
              : h('div', { style: { fontSize: 9.5, color: MUTED } }, '这条事件没有结构化摘要，下面是原始字段。'),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10, alignItems: 'start' } },
              evidence.length ? kv('证据链', evidence.map((item, index) => [`#${index + 1}`, item])) : null,
              inputs ? kv('当时输入', [
                ['价格', inputs.price],
                ['24h', inputs.pct24 != null ? `${inputs.pct24}%` : null],
                ['市场状态', inputs.regimeLabel ?? inputs.regime],
                ['来源', inputs.source],
                ['延迟', inputs.latencyMs != null ? `${inputs.latencyMs}ms` : null],
                ['K线', inputs.lastBar ?? inputs.lastBarTs],
              ]) : null,
              plan ? kv('执行计划', [
                ['入场', plan.entry], ['止损', plan.stop], ['目标1', plan.target1], ['目标2', plan.target2],
              ]) : null,
              quality ? kv('数据质量', [
                ['完整度', EV_AVAIL[quality.availability]?.label ?? quality.availability],
                ['新鲜度', quality.stale ? '过期' : '新鲜'],
                ['来源', quality.source],
                ['延迟', quality.latencyMs != null ? `${quality.latencyMs}ms` : null],
              ]) : null,
              reasoning.length ? kv('推理贡献', reasoning.map(item => [
                item.id ?? item.family ?? '—',
                `${item.direction ?? ''} ${item.score != null ? Number(item.score).toFixed(2) : ''}${item.weight != null ? ` · 权重 ${item.weight}` : ''}`,
              ])) : null,
            ),
            h('details', { style: { fontSize: 9, color: MUTED } },
              h('summary', { style: { cursor: 'pointer' } }, '原始 payload（排查用）'),
              h('pre', { style: { fontSize: 8.5, color: INK, whiteSpace: 'pre-wrap', wordBreak: 'break-all', margin: '6px 0 0', maxHeight: 220, overflowY: 'auto', background: 'var(--dsw-alias-bg-base)', padding: 8, borderRadius: 6 } },
                JSON.stringify(detailPayload, null, 2))),
            String(detail.type).startsWith('decision')
              ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                h(Chip, {
                  onClick: () => {
                    evPatch({ busy: true, note: null, error: null })
                    void postJson('memory/counterfactual', { eventId: detail.eventId, days: 30 })
                      .then(data => evPatch({ counterfactual: data, busy: false, note: '已生成独立镜像实验（不改变原记录）' }))
                      .catch(error => evPatch({ busy: false, error: String(error?.message ?? error) }))
                  },
                }, '反事实：正/反镜像'),
              )
              : null,
            ev.counterfactual?.comparison
              ? h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.6 } },
                `原方向期望 ${ev.counterfactual.comparison.normal?.expectancy ?? '—'} · 反向 ${ev.counterfactual.comparison.reverse?.expectancy ?? '—'} · ${ev.counterfactual.comparison.verdict?.label ?? ''}`,
                h('div', { style: { marginTop: 4, color: WARN } }, ev.counterfactual.caveat ?? ''))
              : null,
          )
          : null,
      )
    }

    function MetricCell({ label, value, hint, color }) {
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 86 } },
        h('span', { style: { fontSize: 9, color: MUTED, cursor: hint ? 'help' : 'default' }, title: hint ?? undefined }, label),
        h('span', { style: { fontSize: 14, fontWeight: 600, color: color ?? INK, fontVariantNumeric: 'tabular-nums' } }, value),
      )
    }

    function EvolutionInsights({ ev, t }) {
      const metrics = ev.metrics
      const [form, setForm] = useState({ title: '', hypothesis: '', busy: false, error: null })
      const [meta, setMeta] = useState({ busy: false, note: null })
      if (!metrics) {
        return h('div', { style: { fontSize: 10, color: MUTED, padding: '24px 0', textAlign: 'center' } }, ev.busy ? '正在计算度量…' : '暂无度量')
      }
      const evidence = metrics.evidence ?? {}
      const review = metrics.review ?? {}
      const validation = metrics.validation ?? {}
      const cognitive = metrics.cognitive ?? {}
      const system = metrics.system ?? {}
      const groups = metrics.groups ?? {}
      const pct = value => (value == null ? '未知' : `${Number(value).toFixed(1)}%`)
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, position: 'relative' } },
        h(Section, { title: '度量', hint: '分母写清楚，缺失单列，不用 0 假装有数据' },
          h('div', { style: { display: 'flex', gap: 14, flexWrap: 'wrap' } },
            h(MetricCell, { label: '证据完整率', value: pct(evidence.completenessPct), hint: '满足必要证据的决策 / 应记录决策；部分与缺失单列。' }),
            h(MetricCell, { label: '行情快照完整率', value: pct(evidence.tickCompletenessPct), hint: '含失败/超时标记的快照比例。' }),
            h(MetricCell, { label: '复盘覆盖率', value: pct(review.coveragePct), hint: '合格复盘 / 运行超过 60 秒的应复盘轮次。' }),
            h(MetricCell, { label: '验证覆盖率', value: pct(validation.coveragePct), hint: `到期候选 ${validation.due ?? 0} 条，已验证 ${validation.validated ?? 0} 条。` }),
            h(MetricCell, { label: '认知覆盖', value: pct(cognitive.coveragePct), hint: `达到最小样本 ${cognitive.coveredContexts ?? 0} / 有决策场景 ${cognitive.activeContexts ?? '—'}；未触及 ${cognitive.unseenContexts ?? 0} 个不计入分母，无样本显示未知而非 0%。` }),
            h(MetricCell, { label: '净成本期望', value: system.expectancy == null ? '未知' : fmtMoney(system.expectancy), color: system.expectancy > 0 ? UP : system.expectancy < 0 ? DOWN : INK }),
            h(MetricCell, { label: '最大回撤', value: system.maxDrawdownPct == null ? '未知' : `${Number(system.maxDrawdownPct).toFixed(2)}%` }),
            h(MetricCell, { label: '平均延迟', value: system.avgLatencyMs == null ? '未知' : `${Math.round(system.avgLatencyMs)}ms` }),
          ),
          h('div', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.6 } }, metrics.uncertainty?.note ?? '统计相关不等于因果；样本不足时结论保持未知。'),
        ),
        h(Section, { title: '经验与验证', hint: `候选 ${ev.experiences?.counts?.candidate ?? 0} · 验证中 ${ev.experiences?.counts?.validating ?? 0} · 已验证 ${ev.experiences?.counts?.validated ?? 0}`,
          right: h('div', { style: { display: 'flex', gap: 4 } },
            h(Chip, { onClick: () => { void postJson('memory/distill', {}).then(() => loadEvolution({ keepNode: true })).catch(error => evPatch({ error: String(error?.message ?? error) })) } }, '从最近复盘提炼'),
            h(Chip, {
              onClick: () => {
                setMeta({ busy: true, note: null })
                void postJson('memory/meta', {}).then(data => {
                  setMeta({ busy: false, note: `Meta Brain 提出 ${data.items?.length ?? 0} 条候选（待机械验证；提出≠晋级）` })
                  void loadEvolution({ keepNode: true })
                }).catch(error => setMeta({ busy: false, note: String(error?.message ?? error) }))
              },
            }, meta.busy ? '思考中…' : 'Meta Brain 审查'),
          ) },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            (ev.experiences?.experiences ?? []).slice(0, 12).map(item => {
              const status = EV_STATUS[item.status] ?? { label: item.status, color: MUTED }
              return h('div', {
                key: item.id, onClick: () => { void loadExperience(item.id) },
                style: { display: 'flex', gap: 8, alignItems: 'baseline', cursor: 'pointer', borderBottom: `1px solid ${LINE}`, padding: '4px 0' },
              },
              evBadge(status.label, status.color),
              h('span', { style: { fontSize: 9.5, color: INK, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title),
              h('span', { style: { fontSize: 8.5, color: MUTED } }, item.scope?.regime ?? item.scope?.key ?? '—'),
              h('span', { style: { fontSize: 8.5, color: MUTED } }, evTime(item.updatedAt)),
              )
            }),
            (ev.experiences?.experiences ?? []).length === 0
              ? h('div', { style: { fontSize: 9.5, color: MUTED } }, '当前没有正经验（会自动从每 30 分钟复盘/每 6h Meta 提出并机械验证）。失败经验不会删除：见下方“失败记忆与亏损保护”。')
              : null,
          ),
          meta.note ? h('div', { style: { fontSize: 9, color: MUTED } }, meta.note) : null,
          h('div', { 'data-exp-legend': 'true', style: { fontSize: 8.8, color: MUTED, lineHeight: 1.65, border: `1px dashed ${LINE}`, borderRadius: 7, padding: '6px 8px' } },
            `读法：候选=刚由复盘/Meta Brain 提出、尚未机械验证的假设（当前 ${ev.experiences?.counts?.candidate ?? 0} 条），会自动转成已验证或已证伪，所以候选数会在 0↔N 波动，不代表“经验没了”；已证伪=机械检验未通过（alpha 类看正反镜像；风险规避类看去掉该子集后回撤/亏损是否下降），保留 7 天作失败记忆，不是系统故障；Meta Brain 审查只提出候选，不直接晋级。风险规避经验（testSpec.intent='risk-avoid'）是生存规则：验证“该标的/状态是亏损簇，暂停后回撤/亏损下降”，通过后网格 gate 暂停该标的/状态新开仓（现有仓位照常管理）；不要求提高收益，也不是“这次没触发就无效”。`),
          h(Section, { title: '失败记忆与亏损保护', hint: `失败教训 ${ev.failureLessons?.total ?? 0} 条 · 暂停标的 ${(ev.failureLessons?.guards?.activeSymbols ?? []).length} · 暂停方向 ${(ev.failureLessons?.guards?.activeSides ?? []).length}` },
            h('div', { style: { fontSize: 8.8, color: MUTED, lineHeight: 1.6 } }, '失败经验/复盘亏损簇/完整回合亏损标的会写入失败记忆；引擎每 tick 读取亏损保护，暂停已知亏损标的与 regime×方向（默认 4h，自动过期）。partial 减仓不算亏损教训。'),
            ((ev.failureLessons?.guards?.activeSymbols ?? []).length || (ev.failureLessons?.guards?.activeSides ?? []).length) ? h('div', { style: { fontSize: 9, color: WARN, lineHeight: 1.6 } }, [...(ev.failureLessons?.guards?.activeSymbols ?? []), ...(ev.failureLessons?.guards?.activeSides ?? [])].map(k => `${k}${ev.failureLessons.guards.symbols?.[k]?.reason ? '：' + ev.failureLessons.guards.symbols[k].reason : ev.failureLessons.guards.sides?.[k]?.reason ? '：' + ev.failureLessons.guards.sides[k].reason : ''}`).join(' · ')) : null,
            (ev.failureLessons?.lessons ?? []).slice(0, 12).map(item => h('div', { key: item.id, style: { borderTop: `1px solid ${LINE}`, padding: '4px 0', fontSize: 9 } },
              h('div', { style: { color: INK, fontWeight: 600 } }, `${item.title} `, h('span', { style: { color: MUTED, fontWeight: 400 } }, `×${item.count} · ${item.source} · ${evTime(item.lastAt)}`)),
              h('div', { style: { color: MUTED, lineHeight: 1.55 } }, item.lesson))),
            (ev.failureLessons?.lessons ?? []).length === 0 ? h('div', { style: { fontSize: 9.5, color: MUTED } }, '暂无失败教训；下一次证伪/亏损簇/复盘后自动出现。') : null),
          ev.experience
            ? h(Drawer, {
              title: ev.experience.title ?? '经验',
              subtitle: ev.experience.loading ? '读取中…' : `${EV_STATUS[ev.experience.status]?.label ?? ev.experience.status} · ${ev.experience.id}`,
              onClose: () => evPatch({ experience: null }),
            },
            ev.experience.loading ? h('div', { style: { fontSize: 9.5, color: MUTED } }, '读取中…') : ev.experience.error
              ? h('div', { style: { fontSize: 9.5, color: DOWN } }, ev.experience.error)
              : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, fontSize: 9.5 } },
                h('div', { style: { color: INK, lineHeight: 1.6 } }, ev.experience.hypothesis),
                h('div', { style: { color: MUTED } }, `范围：${JSON.stringify(ev.experience.scope ?? {})}`),
                h('div', { style: { color: MUTED } }, `版本 v${ev.experience.version ?? 1} · 更新 ${evTime(ev.experience.updatedAt)}`),
                (ev.experience.experiments ?? []).slice(0, 6).map(exp =>
                  h('div', { key: exp.id, style: { color: MUTED, borderTop: `1px solid ${LINE}`, paddingTop: 4 } },
                    `实验 ${exp.status} · ${exp.note ?? ''}`)),
                h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 } },
                  h(Chip, {
                    onClick: () => { void experienceAction('experience/validate', { id: ev.experience.id, days: 180 }) },
                  }, '正/反镜像检验'),
                  // 1.0.104: validation auto-promotes (auto-evolve); no human
                  // approval chip. Humans keep the veto buttons below.
                  (ev.experience.allowed ?? []).includes('disputed')
                    ? h(Chip, { onClick: () => { void experienceAction('experience/transition', { id: ev.experience.id, status: 'disputed', note: '出现反例' }) } }, '标为争议')
                    : null,
                  (ev.experience.allowed ?? []).includes('falsified')
                    ? h(Chip, { onClick: () => { void experienceAction('experience/transition', { id: ev.experience.id, status: 'falsified', note: '反驳检验' }) } }, '证伪')
                    : null,
                  (ev.experience.allowed ?? []).includes('archived')
                    ? h(Chip, { onClick: () => { void experienceAction('experience/transition', { id: ev.experience.id, status: 'archived', note: '归档' }) } }, '归档')
                    : null,
                ),
                h('div', { style: { fontSize: 8.5, color: WARN, lineHeight: 1.6 } }, '自动进化：正/反机械检验通过即自动晋级（auto-evolve），写入核心并影响后续开仓；无需人工确认。人工看到问题可标争议/证伪/归档否决；不会自动改代码或实盘风险参数。'),
              ),
            )
            : null,
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 10, alignItems: 'start' } },
          h(Section, { title: '提交候选经验', hint: '可证伪、写明适用范围' },
            h('input', {
              value: form.title, placeholder: '一句话结论，例如：震荡里追单是负期望',
              onChange: event => setForm({ ...form, title: event.target.value }),
              style: { fontSize: 10, padding: '4px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK },
            }),
            h('textarea', {
              value: form.hypothesis, placeholder: '如果……那么……；在什么标的、状态、版本上成立？',
              onChange: event => setForm({ ...form, hypothesis: event.target.value }),
              rows: 3,
              style: { fontSize: 10, padding: '4px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK, resize: 'vertical' },
            }),
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h(Chip, {
                onClick: () => {
                  if (!form.title.trim() || !form.hypothesis.trim()) { setForm({ ...form, error: '标题与假设都要写' }); return }
                  setForm({ ...form, busy: true, error: null })
                  void postJson('memory/experiences/propose', { title: form.title.trim(), hypothesis: form.hypothesis.trim() })
                    .then(() => { setForm({ title: '', hypothesis: '', busy: false, error: null }); return loadEvolution({ keepNode: true }) })
                    .catch(error => setForm({ ...form, busy: false, error: String(error?.message ?? error) }))
                },
              }, form.busy ? '提交中…' : '提交候选'),
              form.error ? h('span', { style: { fontSize: 9, color: DOWN } }, form.error) : null,
            ),
          ),
          h(Section, { title: '认知盲区', hint: '样本不足 = 未知，不填 0' },
            h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.6 } }, `已定义场景 ${cognitive.definedContexts ?? 0} · 有决策 ${cognitive.activeContexts ?? 0} · 达到最小样本 ${cognitive.coveredContexts ?? 0} · 未触及 ${cognitive.unseenContexts ?? 0}（0 决策，不计入覆盖率）`),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 120, overflowY: 'auto' } },
              (cognitive.unknown ?? []).slice(0, 12).map(item =>
                h('div', { key: `${item.key ?? item.instrument}|${item.regime}`, style: { display: 'flex', gap: 6, fontSize: 9 } },
                  h('span', { style: { color: INK } }, item.key ?? item.instrument ?? '—'),
                  h('span', { style: { color: MUTED } }, item.regime ?? '未分类'),
                  item.lastAt ? h('span', { style: { fontSize: 8, color: MUTED } }, new Date(item.lastAt).toLocaleTimeString('zh-CN', { hour12: false })) : null,
                  h('span', { style: { marginLeft: 'auto', color: WARN } }, `${item.cases ?? 0}/${item.minSamples ?? cognitive.minSamples ?? 5} 样本`))),
              (cognitive.unknown ?? []).length === 0 ? h('div', { style: { fontSize: 9, color: MUTED } }, `当前没有 1–${Math.max(1, (cognitive.minSamples ?? 5) - 1)} 样本的活跃盲区；有决策场景已达最小样本（未触及 ${cognitive.unseenContexts ?? 0} 个尚无决策，未计入覆盖率）。`) : null,
              (cognitive.unknownTotal ?? 0) > 12 ? h('div', { style: { fontSize: 8.5, color: MUTED } }, `仅显示最近活跃的 12 个 / 共 ${cognitive.unknownTotal} 个活跃低样本场景（按最近决策时间排序，旧场景沉底）`) : null,
            ),
          ),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 10, alignItems: 'start' } },
          h(Section, { title: '相似案例', hint: '检索时同时找支持与反例',
            right: h(Chip, { onClick: () => { void fetchSimilar() } }, '检索当前标的') },
          ev.similar
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
                h('div', { style: { fontSize: 9, color: MUTED } }, `支持 ${ev.similar.supports?.length ?? 0} · 反例 ${ev.similar.counters?.length ?? 0} · 结果未知 ${ev.similar.unknown?.length ?? 0}`),
                (ev.similar.cases ?? []).slice(0, 8).map(item =>
                  h('div', { key: item.eventId, style: { fontSize: 9, borderBottom: `1px solid ${LINE}`, paddingBottom: 3 } },
                    h('span', { style: { color: MUTED } }, `${evTime(item.occurredAt)} `),
                    h('span', { style: { color: INK } }, item.outcome
                      ? `${item.outcome.pnl > 0 ? '正' : '负'} ${fmtMoney(item.outcome.pnl)}`
                      : '结果未记录（未知）'),
                    h('span', { style: { color: MUTED } }, ` · ${item.strategyId ?? '—'}`))),
              )
              : h('div', { style: { fontSize: 9, color: MUTED } }, '点上面的“检索当前标的”。'),
          ),
          h(Section, { title: '证据缺口', hint: `共 ${ev.gaps?.totalGaps ?? 0} 条` },
            (ev.gaps?.groups ?? []).slice(0, 8).map(group =>
              h('div', { key: `${group.type}|${group.availability}`, style: { display: 'flex', gap: 6, fontSize: 9, borderBottom: `1px solid ${LINE}`, paddingBottom: 3 } },
                h('span', { style: { color: INK } }, group.type),
                evBadge(EV_AVAIL[group.availability]?.label ?? group.availability, EV_AVAIL[group.availability]?.color ?? MUTED),
                h('span', { style: { marginLeft: 'auto', color: MUTED } }, `${group.count} 条`))),
            !(ev.gaps?.groups ?? []).length ? h('div', { style: { fontSize: 9, color: MUTED } }, '没有缺口记录。') : null,
            h('div', { style: { fontSize: 8.5, color: MUTED } }, `旧数据 ${ev.gaps?.legacy ?? 0} 条 · 快照缺失 ${ev.gaps?.scenarios?.missing ?? 0} 条`),
          ),
        ),
      )
    }

    function EvolutionSnapshots({ ev, t }) {
      const snapshots = ev.snapshots?.snapshots ?? []
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, position: 'relative' } },
        h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } },
          '研究快照冻结当时的数据引用、策略版本与结论条件；恢复它只恢复研究场景，不会恢复运行、委托或实盘。'),
        snapshots.length
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            snapshots.map(item =>
              h('div', {
                key: item.snapshotId, onClick: () => { void loadScenario(item.snapshotId) },
                style: { display: 'flex', gap: 8, alignItems: 'baseline', cursor: 'pointer', borderBottom: `1px solid ${LINE}`, padding: '4px 0' },
              },
              evBadge(EV_AVAIL[item.completeness]?.label ?? item.completeness, EV_AVAIL[item.completeness]?.color ?? MUTED),
              h('span', { style: { fontSize: 9.5, color: INK, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.label ?? item.snapshotId),
              h('span', { style: { fontSize: 8.5, color: MUTED } }, evTime(item.createdAt)),
              h('span', { style: { fontSize: 8.5, color: MUTED } }, item.eventIds?.length ? `${item.eventIds.length} 事件` : '无事件'),
              ),
            ),
          )
          : h('div', { style: { fontSize: 9.5, color: MUTED, padding: '18px 0' } }, ev.busy ? '读取中…' : '还没有研究快照。运行一轮后会按运行冻结一份。'),
        ev.scenario
          ? h(Drawer, {
            title: ev.scenario.label ?? ev.scenario.snapshotId ?? '研究快照',
            subtitle: `${EV_AVAIL[ev.scenario.completeness]?.label ?? ev.scenario.completeness} · ${ev.scenario.instrument ?? ''}`,
            onClose: () => evPatch({ scenario: null }),
          },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(64px, auto) minmax(0, 1fr)', gap: '4px 10px', fontSize: 9.5, minWidth: 0 } },
            ...[
              ['权益', ev.scenario.metrics?.equity != null ? fmtMoney(ev.scenario.metrics.equity) : null],
              ['本轮盈亏', ev.scenario.metrics?.pnl != null ? fmtMoney(ev.scenario.metrics.pnl) : null],
              ['收益率', ev.scenario.metrics?.pnlPct != null ? `${Number(ev.scenario.metrics.pnlPct).toFixed(2)}%` : null],
              ['成交', ev.scenario.metrics?.trades ?? null],
              ['持仓', ev.scenario.metrics?.openPositions ?? null],
              ['胜率', ev.scenario.metrics?.winRate != null ? `${Number(ev.scenario.metrics.winRate).toFixed(1)}%` : '—'],
              ['数据截止', ev.scenario.dataAsOf ? evTime(ev.scenario.dataAsOf) : null],
              ['事件', ev.scenario.eventIds?.length ?? 0],
            ].filter(([, value]) => value !== null && value !== undefined).map(([label, value]) => [
              h('span', { key: `${label}-l`, style: { color: MUTED, whiteSpace: 'nowrap' } }, label),
              h('span', { key: `${label}-v`, style: { color: INK, wordBreak: 'break-word' } }, String(value)),
            ]).flat()),
          h('details', { style: { fontSize: 9, color: MUTED } },
            h('summary', { style: { cursor: 'pointer' } }, '原始 metrics（排查用）'),
            h('pre', { style: { fontSize: 8.5, color: INK, whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 260, overflowY: 'auto', margin: '6px 0 0', background: 'var(--dsw-alias-bg-base)', padding: 8, borderRadius: 6 } },
              JSON.stringify(ev.scenario.metrics ?? {}, null, 2))),
          h('div', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.6 } }, '恢复研究场景只读证据，不会重放当时的运行或实盘状态。'),
          )
          : null,
      )
    }

    function EvolutionOverview({ ev, t }) {
      const growth = ev.growth
      const core = ev.core
      const audit = ev.audit
      const metrics = ev.metrics
      const contract = ev.contract
      const contractMissing = (contract?.types ?? []).reduce((sum, type) => sum + type.fields.reduce((n, field) => n + (field.missing ? 1 : 0), 0), 0)
      const pending = audit?.summary?.pending ?? audit?.pending ?? 0
      const critical = audit?.summary?.bySeverity?.critical ?? 0
      const qualities = core?.counts ?? {}
      const cards = [
        {
          label: '成长度', value: growth ? `Lv.${growth.level}` : '—', sub: growth?.name ?? '读取中',
          hint: growth ? `下一级：${growth.next?.name ?? '已到顶'}（${growth.nextProgress}%）· 证据 ${growth.dimensions?.evidence?.score ?? '—'} / 验证 ${growth.dimensions?.evaluation?.score ?? '—'}` : '',
          color: growth?.level >= 6 ? UP : BRAND,
        },
        {
          label: '核心资产', value: core ? `${core.counts?.ok ?? 0}/${(core.cells ?? []).length}` : '—', sub: '健康 / 全部单元',
          hint: `谨慎 ${qualities.caution ?? 0} · 阻断 ${qualities.blocked ?? 0} · 样本薄 ${qualities.thin ?? 0}`,
          color: qualities.blocked ? DOWN : qualities.caution ? WARN : UP,
        },
        {
          label: '待审计', value: String(pending), sub: critical ? `${critical} 条关键` : '无关键',
          hint: '关键项会阻断新开仓；警告项会把风险预算减半。', color: critical ? DOWN : pending ? WARN : UP,
        },
        {
          label: '复盘覆盖', value: metrics?.review?.coveragePct == null ? '暂无' : `${Number(metrics.review.coveragePct).toFixed(1)}%`,
          sub: `${metrics?.review?.reviewedRuns ?? 0}/${metrics?.review?.expectedRuns ?? 0} 轮`, hint: metrics?.review?.note ?? '只统计运行超过 60 秒的会话。',
        },
        {
          label: '证据完整率', value: metrics?.evidence?.completenessPct == null ? '—' : `${Number(metrics.evidence.completenessPct).toFixed(1)}%`,
          sub: `${metrics?.evidence?.decisions ?? 0} 条决策`, hint: '部分/缺失单列，不用 0 代替。',
        },
        {
          label: '已验证经验', value: String(metrics?.validation?.validated ?? 0), sub: '自动验证通过即计入（人工可否决）',
          hint: '自动验证通过即晋级；人工可事后标争议/证伪/归档否决。',
        },
        {
          label: '数据契约', value: contract?.overallPct == null ? '—' : `${Number(contract.overallPct).toFixed(1)}%`,
          sub: contract ? `v${contract.version} · ${contract.scanned} 个事件` : '读取中',
          hint: contractMissing ? `${contractMissing} 个字段覆盖不足，到「数据审计」看明细` : '演化所需字段已对齐采集端',
          color: contract?.overallPct >= 90 ? UP : WARN,
        },
      ]
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(128px,1fr))', gap: 8 } },
          cards.map(card => h('div', {
            key: card.label,
            style: { border: `1px solid ${LINE}`, borderRadius: 9, padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-1)', display: 'flex', flexDirection: 'column', gap: 1 },
          },
          h('span', { style: { fontSize: 9, color: MUTED } }, card.label),
          h('span', { style: { fontSize: 19, fontWeight: 650, color: card.color ?? INK, fontVariantNumeric: 'tabular-nums' } }, card.value),
          h('span', { style: { fontSize: 8.5, color: MUTED } }, card.sub),
          h('span', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.5, marginTop: 2 } }, card.hint),
          )),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 10, alignItems: 'start' } },
          h(Section, { title: '这页怎么用', hint: '第一次看从这里开始' },
            h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.8 } },
              h('div', null, '1. 先看“待审计”：红色关键项处理掉，决策才不会被阻断。'),
              h('div', null, '2. 再看“概念图”：从左到右是市场→决策→执行→复盘→经验→核心。'),
              h('div', null, '3. 经验自动跑正反检验，通过即自动晋级进入核心、影响下一次开仓；人工可事后否决。'),
              h('div', null, '4. 成长度只奖励可验证的积累，不奖励单次盈利或堆数据。'),
            ),
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 } },
              h(Chip, { onClick: () => evPatch({ tab: 'audit' }) }, `处理审计 ${pending}`),
              h(Chip, { onClick: () => evPatch({ tab: 'growth' }) }, '看成长度'),
              h(Chip, { onClick: () => evPatch({ tab: 'system' }) }, '看系统第三视角'),
            ),
          ),
          h(Section, { title: '核心修正层', hint: '决策前的最后一道本地闸门' },
            core?.cells?.length
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 150, overflowY: 'auto' } },
                core.cells.filter(cell => cell.quality !== 'ok').slice(0, 8).map(cell =>
                  h('div', { key: cell.id, style: { display: 'flex', gap: 6, fontSize: 9, borderBottom: `1px solid ${LINE}`, paddingBottom: 3 } },
                    evBadge(cell.quality === 'blocked' ? '阻断' : cell.quality === 'caution' ? '谨慎' : '样本薄', cell.quality === 'blocked' ? DOWN : cell.quality === 'caution' ? WARN : MUTED),
                    h('span', { style: { color: INK } }, cell.instrument),
                    h('span', { style: { color: MUTED } }, cell.regime ?? '全部'),
                    h('span', { style: { marginLeft: 'auto', color: MUTED } }, `${cell.constraints?.[0] ?? '样本不足'}`))),
                )
              : h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.6 } }, '还没有核心资产。到「数据审计」扫描并处理问题，或点“重建核心”。'),
            h('div', { style: { display: 'flex', gap: 6, marginTop: 4 } },
              h(Chip, {
                onClick: () => {
                  evPatch({ busy: true, note: null })
                  void postJson('memory/core/rebuild?days=30', {}).then(() => loadEvolution({ keepNode: true }))
                    .catch(error => evPatch({ busy: false, error: String(error?.message ?? error) }))
                },
              }, '重建核心'),
            ),
          ),
        ),
      )
    }

    function defaultAuditPatch(row) {
      const rule = String(row?.rule ?? '')
      if (rule === 'conviction_out_of_range') return { conviction: 0.5 }
      if (rule === 'decision_action_invalid') return { action: 'wait' }
      if (rule === 'direction_invalid') return { direction: 'flat' }
      if (rule === 'order_side_invalid') return { side: 'long' }
      if (rule === 'bar_time_missing') return { lastBarTs: Date.now() }
      if (rule === 'instrument_price_invalid' || rule === 'order_price_invalid') return { price: 1 }
      if (rule === 'decision_evidence_missing') return { evidence: ['manual:review'] }
      if (rule === 'graph_orphan_edge') return { deleteEdge: true }
      return {}
    }

    function EvolutionAudit({ ev, t }) {
      const [busy, setBusy] = useState(false)
      const [note, setNote] = useState(null)
      const [page, setPage] = useState(0)
      const groups = ev.audit?.groups ?? []
      const rows = ev.auditRows ?? []
      const pending = ev.audit?.summary?.pending ?? 0
      const close = () => evPatch({ auditRow: null, auditPatch: '', auditGroup: null, auditRows: null })
      const scan = async () => {
        setBusy(true); setNote(null)
        try {
          const result = await postJson('memory/audit/scan', {})
          setNote(`扫描完成：新增 ${result.created ?? 0} 条，清理孤儿边 ${result.cleanedEdges ?? 0} 条`)
          await loadEvolution({ keepNode: true })
        } catch (error) { setNote(String(error?.message ?? error)) } finally { setBusy(false) }
      }
      const openGroup = async group => {
        evPatch({ auditGroup: group, auditRows: null, auditRow: null })
        setPage(0)
        try {
          const data = await readJson(`${API}/memory/audit?rule=${encodeURIComponent(group.rule)}&status=pending&limit=200`)
          evPatch({ auditRows: data.rows ?? [] })
        } catch { evPatch({ auditRows: [] }) }
      }
      const runAuto = async rule => {
        setBusy(true); setNote(null)
        try {
          const result = await postJson('memory/audit/auto', { useLlm: true, rule, limit: 60 })
          setNote(`已处理 ${result.fixed ?? 0} 条${result.ai ? '（含 AI 建议）' : '（规则修复，未配置或未使用 AI）'}，跳过 ${result.skipped ?? 0} 条`)
          evPatch({ auditRow: null, auditRows: null })
          await loadEvolution({ keepNode: true })
          if (rule) await openGroup({ ...(groups.find(item => item.rule === rule) ?? {}), rule })
        } catch (error) { setNote(String(error?.message ?? error)) } finally { setBusy(false) }
      }
      const ignore = async rule => {
        setBusy(true); setNote(null)
        try {
          const result = await postJson('memory/audit/ignore', { rule, note: '人工复核：历史已知，保留原始记录' })
          setNote(`已标记 ${result.changed ?? 0} 条为历史已知（仍保留在记录里）`)
          close()
          await loadEvolution({ keepNode: true })
        } catch (error) { setNote(String(error?.message ?? error)) } finally { setBusy(false) }
      }
      const applyFix = async () => {
        const row = ev.auditRow
        if (!row) return
        let patch
        try { patch = JSON.parse(ev.auditPatch || '{}') } catch { setNote('补丁不是合法 JSON'); return }
        try {
          const result = await postJson('memory/audit/fix', { id: row.id, patch, note: `界面人工修正 ${row.rule}`, actor: '我' })
          if (!result.ok) { setNote(result.error ?? '修正失败'); return }
          setNote('已修正；对应事件的字段已更新，核心会重新计算')
          evPatch({ auditRow: null, auditPatch: '' })
          await loadEvolution({ keepNode: true })
          if (ev.auditGroup) await openGroup(ev.auditGroup)
        } catch (error) { setNote(String(error?.message ?? error)) }
      }
      const pickRow = row => {
        if (ev.auditRow && ev.auditRow.id === row.id) { evPatch({ auditRow: null, auditPatch: '' }); return }
        evPatch({ auditRow: row, auditPatch: JSON.stringify(defaultAuditPatch(row), null, 2) })
      }
      const editor = row => h('div', {
        style: { border: `1px solid ${BRAND}`, borderRadius: 8, padding: '8px 10px', margin: '4px 0 8px', display: 'flex', flexDirection: 'column', gap: 6, background: 'var(--dsw-alias-bg-layer-1)' },
      },
        h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.6 } }, `事件 ${row.event_id ?? '—'} · 标的 ${row.instrument ?? '—'}`),
        h('div', { style: { fontSize: 9, color: MUTED } }, '补丁（只允许该规则列出的字段；JSON）：'),
        h('textarea', {
          value: ev.auditPatch, rows: 4,
          onChange: event => evPatch({ auditPatch: event.target.value }),
          style: { fontSize: 9.5, fontFamily: 'ui-monospace,monospace', padding: 6, borderRadius: 6, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-base)', color: INK, resize: 'vertical' },
        }),
        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
          h(Chip, { active: true, onClick: () => { void applyFix() } }, '应用补丁'),
          h(Chip, { onClick: () => evPatch({ auditRow: null, auditPatch: '' }) }, '收起'),
        ),
        h('div', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.6 } },
          '提示：价格/时间类问题通常说明上游缺数据，优先确认来源，不要用假值长期掩盖。修正后核心会重新计算。'),
      )
      const pageSize = 12
      const totalPages = Math.max(1, Math.ceil(rows.length / pageSize))
      const safePage = Math.min(Math.max(page, 0), totalPages - 1)
      const pageRows = rows.slice(safePage * pageSize, (safePage + 1) * pageSize)
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, position: 'relative' } },
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
          evBadge(`待处理 ${pending}`, pending ? WARN : UP),
          h('span', { style: { fontSize: 9, color: MUTED } }, `累计 ${ev.audit?.summary?.total ?? 0} 条 · 关键 ${ev.audit?.summary?.bySeverity?.critical ?? 0} · 按规则合并为 ${groups.length} 组`),
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 4 } },
            h(Chip, { onClick: () => { void scan() } }, busy ? '处理中…' : '重新扫描'),
          ),
        ),
        note ? h('div', { style: { fontSize: 9, color: MUTED } }, note) : null,
        ev.contract ? h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 3 } },
          h('div', { style: { display: 'flex', gap: 7, alignItems: 'baseline', flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 9.5, fontWeight: 600, color: INK } }, `数据契约 v${ev.contract.version}`),
            h('span', { style: { fontSize: 9, color: MUTED } }, `采集端字段覆盖 ${ev.contract.overallPct ?? '—'}% · 扫描最近 ${ev.contract.scanned ?? 0} 个事件`),
            h('span', { style: { marginLeft: 'auto', fontSize: 8.5, color: MUTED } }, '旧事件不回写，缺口会随时间自然收敛'),
          ),
          h('div', { style: { fontSize: 8.8, color: MUTED, lineHeight: 1.6 } },
            (ev.contract.types ?? []).map(type => {
              const miss = type.fields.filter(field => field.missing)
              if (!miss.length) return null
              return h('div', { key: type.type }, `${type.label}：${miss.slice(0, 4).map(field => `${field.label} ${field.missing}`).join(' · ')}`)
            }).filter(Boolean),
          ),
        ) : null,
        h('div', { style: { fontSize: 9, color: WARN, lineHeight: 1.7 } },
          '这里修的是“数据格式/证据完整性”，不替你判断行情方向。每条规则先合并成一组，点开后在下方展开：这是什么、为什么会出现、影响什么、怎么处理；修正会写回原始事件并留记录。'),
        groups.length
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            groups.map(group => {
              const severity = EV_SEVERITY[group.severity] ?? EV_SEVERITY.warning
              const active = ev.auditGroup?.rule === group.rule
              return h('div', {
                key: group.rule, onClick: () => { void openGroup(group) },
                style: { border: `1px solid ${active ? BRAND : LINE}`, borderRadius: 8, padding: '7px 9px', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 3, background: 'var(--dsw-alias-bg-base)' },
              },
              h('div', { style: { display: 'flex', gap: 7, alignItems: 'baseline', flexWrap: 'wrap' } },
                evBadge(severity.label, severity.color),
                h('span', { style: { fontSize: 10, fontWeight: 600, color: INK } }, group.label ?? group.rule),
                h('span', { style: { fontSize: 9, color: MUTED } }, `${group.count} 条`),
                h('span', { style: { marginLeft: 'auto', fontSize: 8.5, color: MUTED } }, `最近 ${evTime(group.latest)}`),
              ),
              h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.55 } }, group.explain?.what ?? group.sample?.message ?? ''),
              h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', fontSize: 8.5, color: MUTED } },
                (group.instruments ?? []).slice(0, 8).map(key => h('span', { key, style: { border: `1px solid ${LINE}`, borderRadius: 999, padding: '0 6px' } }, key)),
                (group.instruments ?? []).length > 8 ? h('span', null, `+${group.instruments.length - 8}`) : null,
                h('span', { style: { marginLeft: 'auto', color: BRAND } }, active ? '收起 ↑' : '点开处理 ↓'),
              ))
            }),
          )
          : h('div', { style: { fontSize: 9.5, color: MUTED, padding: '22px 0', lineHeight: 1.8 } },
            '没有待处理问题。点“重新扫描”按规则检查最近事件；正常数据也会显示 0，这是好事。'),
        ev.auditGroup
          ? h('div', {
            style: { border: `1px solid ${BRAND}`, borderRadius: 10, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8, background: 'var(--dsw-alias-bg-layer-1)' },
          },
          h('div', { style: { display: 'flex', gap: 7, alignItems: 'baseline', flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11, fontWeight: 700, color: INK } }, ev.auditGroup.label ?? ev.auditGroup.rule),
            h('span', { style: { fontSize: 9, color: MUTED } }, `${EV_SEVERITY[ev.auditGroup.severity]?.label ?? ev.auditGroup.severity} · ${ev.auditGroup.count} 条 · 涉及 ${ev.auditGroup.instruments?.length ?? 0} 个标的`),
            h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 4 } },
              h(Chip, { onClick: close }, '收起')),
          ),
          ev.auditGroup.explain
            ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 6, fontSize: 9, lineHeight: 1.65, color: INK } },
              [['这是什么', ev.auditGroup.explain.what], ['为什么会出现', ev.auditGroup.explain.why], ['会影响什么', ev.auditGroup.explain.impact], ['怎么处理', ev.auditGroup.explain.fix]]
                .map(([label, text]) => h('div', { key: label, style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '6px 8px' } }, h('span', { style: { color: MUTED } }, `${label}：`), text)))
            : h('div', { style: { fontSize: 9, color: MUTED } }, ev.auditGroup.sample?.message ?? '暂无解释'),
          h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
            ev.auditGroup.severity === 'info'
              ? h('span', { style: { fontSize: 9, color: MUTED, alignSelf: 'center' } }, '提示级问题不自动改写；请逐条补证据或标记历史已知。')
              : h(Chip, { active: true, onClick: () => { void runAuto(ev.auditGroup.rule) } }, busy ? '处理中…' : '按此规则 AI 批处理'),
            h(Chip, { onClick: () => { void ignore(ev.auditGroup.rule) } }, '标记为历史已知'),
          ),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', borderTop: `1px dashed ${LINE}`, paddingTop: 7 } },
            h('span', { style: { fontSize: 9, color: MUTED, fontWeight: 600 } }, `受影响事件 ${rows.length} 条`),
            h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 4, alignItems: 'center' } },
              h(Chip, { onClick: () => setPage(Math.max(0, safePage - 1)) }, '上一页'),
              h('span', { style: { fontSize: 9, color: MUTED } }, `${safePage + 1} / ${totalPages}`),
              h(Chip, { onClick: () => setPage(Math.min(totalPages - 1, safePage + 1)) }, '下一页')),
          ),
          pageRows.length
            ? h('div', { style: { display: 'flex', flexDirection: 'column' } },
              pageRows.map(row => {
                const severity = EV_SEVERITY[row.severity] ?? EV_SEVERITY.warning
                const editing = ev.auditRow?.id === row.id
                return h(React.Fragment, { key: row.id },
                  h('div', {
                    onClick: () => pickRow(row),
                    style: { display: 'flex', gap: 7, alignItems: 'baseline', fontSize: 9, borderBottom: `1px solid ${LINE}`, padding: '5px 0', cursor: 'pointer', background: editing ? 'var(--dsw-alias-bg-base)' : 'transparent' },
                  },
                  h('span', { style: { color: severity.color, minWidth: 36 } }, severity.label),
                  h('span', { style: { color: MUTED, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.instrument ?? row.event_id ?? '—'),
                  h('span', { style: { color: MUTED, fontSize: 8.5 } }, evTime(row.created_at ?? row.createdAt)),
                  h('span', { style: { color: BRAND } }, editing ? '收起' : '修正')),
                  editing ? editor(row) : null)
              }))
            : h('div', { style: { fontSize: 9, color: MUTED } }, '正在读取受影响事件…'),
          )
          : null,
      )
    }

    function EvolutionKnowledge({ ev, t }) {
      const knowledge = ev.knowledge
      const categories = knowledge?.categories ?? []
      const card = category => {
        const items = (category.items ?? []).slice(0, 4).map(item => h('div', { key: item.id, style: { fontSize: 8.5, color: INK, lineHeight: 1.45 } },
          h('span', { style: { color: MUTED, marginRight: 5 } }, item.at ? evTime(item.at) : '—'),
          `${item.title ?? item.label ?? item.summary ?? ''}`))
        return h('div', { key: category.id, style: { border: `1px solid ${LINE}`, borderRadius: 10, padding: 9, background: '#fff' } },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8 } },
            h('span', { style: { fontSize: 11, fontWeight: 700 } }, category.label),
            h('span', { style: { fontSize: 13, fontWeight: 700, color: BRAND } }, String(category.count ?? 0))),
          h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 3, lineHeight: 1.5 } }, category.note),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 } }, items))
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h('div', { style: { display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 13, fontWeight: 700 } }, '知识核心'),
          h('span', { style: { fontSize: 9, color: MUTED } }, '只读索引 · 六类 · 不生成事实、不直接改权重'),
          knowledge?.generatedAt ? h('span', { style: { fontSize: 8.5, color: MUTED } }, `更新 ${evTime(knowledge.generatedAt)}`) : null),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 } }, categories.map(card)),
        knowledge?.researchTypes?.length ? h('div', { style: { fontSize: 10, color: MUTED } },
          '本地研究资料 · 按原文标记分组 · ' + knowledge.researchTypes.map(row => row.types + ' ' + row.n).join(' / ')) : null,
        !categories.length ? h('div', { style: { fontSize: 9, color: MUTED } }, '知识核心还没有数据。先积累决策、复盘和审计事件。') : null)
    }

    function EvolutionGrowth({ ev, t }) {
      const growth = ev.growth
      if (!growth) {
        return h('div', { style: { fontSize: 10, color: MUTED, padding: '24px 0', textAlign: 'center' } }, ev.busy ? '正在计算成长度…' : '暂无成长度数据')
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h('div', { style: { display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 26, fontWeight: 700, color: BRAND } }, `Lv.${growth.level}`),
          h('span', { style: { fontSize: 14, fontWeight: 650, color: INK } }, growth.name),
          h('span', { style: { fontSize: 9.5, color: MUTED } }, growth.motto),
          h('span', { style: { marginLeft: 'auto', fontSize: 9, color: MUTED } }, `已积累 ${growth.spanDays} 天 · 总分 ${growth.score}%`),
        ),
        h('div', { style: { height: 8, borderRadius: 4, background: 'var(--dsw-alias-bg-layer-2)', overflow: 'hidden' } },
          h('div', { style: { width: `${growth.score}%`, height: '100%', background: BRAND } }),
        ),
        h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.7 } },
          '判定只使用可验证的本地证据：事件量、复盘覆盖、独立实验、自动验证晋级的经验、认知覆盖、连续天数与审计卫生。每一级要求全部满足才晋级，单次盈利不会跳级。'),
        h('div', { 'data-growth-note': 'true', style: { fontSize: 8.8, color: MUTED, lineHeight: 1.65, border: `1px dashed ${LINE}`, borderRadius: 7, padding: '6px 8px' } },
          `读法：提出过的经验 ${growth.totals?.proposed ?? 0} 条（含已证伪）· 当前待验证候选 ${growth.totals?.candidates ?? 0} · 验证中 ${growth.totals?.validating ?? 0} · 已验证 ${growth.totals?.validated ?? 0}。“归纳者”按提出过的经验（含已证伪）计，不会因为假设被证伪而掉级；待验证候选是临时队列，刚由 Meta Brain/复盘提出时增加，自动验证会转成已验证或已证伪并让候选数回落（0↔N 波动正常）。下一级“检验者”要求已验证+验证中的经验≥1，当前 ${growth.totals?.validatingPlus ?? 0}；候选本身还不算“已验证”。已证伪假设保留 7 天作失败记忆。`),
        growth.next
          ? h('div', { style: { fontSize: 9.5, color: INK } }, `下一级：${growth.next.name} · 已满足 ${growth.nextProgress}%`)
          : h('div', { style: { fontSize: 9.5, color: UP } }, '已到最高级：保持长期、干净、可解释的自我修正。'),
        h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          growth.levels.map(level => {
            const current = level.level === growth.level
            const locked = level.level > growth.level + 1
            return h('div', {
              key: level.level,
              style: {
                border: `1px solid ${current ? BRAND : LINE}`, borderRadius: 9, padding: '7px 10px',
                background: current ? 'var(--dsw-alias-bg-layer-1)' : 'transparent', opacity: locked ? 0.6 : 1,
              },
            },
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 10, fontWeight: 650, color: current ? BRAND : INK } }, `Lv.${level.level} ${level.name}`),
              h('span', { style: { fontSize: 8.5, color: MUTED } }, level.motto),
              level.passed ? h('span', { style: { marginLeft: 'auto', fontSize: 8.5, color: UP } }, '已达成') : level.level === growth.level + 1 ? h('span', { style: { marginLeft: 'auto', fontSize: 8.5, color: WARN } }, '进行中') : null,
            ),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 3 } },
              level.criteria.map(criterion =>
                h('span', { key: criterion.key, style: { fontSize: 8.5, color: criterion.ok ? UP : MUTED, display: 'inline-flex', gap: 3 } },
                  h('span', null, criterion.ok ? '✓' : '○'),
                  h('span', null, `${criterion.label} ${criterion.have}${criterion.unit ?? ''} / 需 ${criterion.needText}${criterion.unit ?? ''}`))),
            ),
            )
          }),
        ),
      )
    }

    function EvolutionSystem({ ev, t }) {
      const boxes = [
        { id: 'market', x: 14, y: 44, label: '行情与市场状态', note: 'K线·盘口·数据时效', color: '#6366f1' },
        { id: 'engine', x: 178, y: 44, label: '量化引擎', note: '策略加权·信号·计划', color: '#0ea5e9' },
        { id: 'capture', x: 342, y: 44, label: '采集器', note: 'tick/决策/委托/复盘', color: '#14b8a6' },
        { id: 'memory', x: 506, y: 44, label: 'memory.db', note: '事件·证据·快照·谱系', color: '#7c66dc' },
        { id: 'readers', x: 670, y: 44, label: '界面 / MCP', note: '只读研究·外部 Agent', color: '#64748b' },
        { id: 'audit', x: 342, y: 140, label: '数据审计', note: '规则+人工/AI 修正', color: '#e5484d', gate: true },
        { id: 'core', x: 506, y: 140, label: '结构化核心', note: '质量·样本·约束', color: '#d9a636' },
        { id: 'decision', x: 670, y: 140, label: '决策修正', note: '关键=阻断 / 谨慎=减半', color: '#f97316' },
        { id: 'paper', x: 670, y: 236, label: '纸面执行', note: '风险内开平仓·成本', color: '#30a46c' },
        { id: 'review', x: 506, y: 236, label: '复盘与归因', note: '偏差·反例·结论', color: '#eab308' },
        { id: 'exp', x: 342, y: 236, label: '经验验证', note: '候选→自动正反检验→自动晋级（人工可否决）', color: '#84cc16', gate: false },
        { id: 'lineage', x: 178, y: 236, label: '版本与策略', note: '运行/策略/提示词谱系', color: '#8b5cf6' },
      ]
      const width = 812
      const height = 46
      const byId = new Map(boxes.map(box => [box.id, { ...box, w: 128, h: height }]))
      const arrows = [
        ['market', 'engine', '评估'], ['engine', 'capture', '产出'], ['capture', 'memory', '写入'],
        ['memory', 'readers', '只读'], ['memory', 'audit', '可疑数据'], ['audit', 'core', '合格后'],
        ['core', 'decision', '约束'], ['decision', 'paper', '放行/减半'], ['paper', 'review', '结束后'],
        ['review', 'exp', '提炼'], ['exp', 'core', '已验证'], ['lineage', 'decision', '版本'],
      ]
      function link(from, to) {
        const a = byId.get(from)
        const b = byId.get(to)
        if (!a || !b) return null
        const acx = a.x + a.w / 2
        const acy = a.y + a.h / 2
        const bcx = b.x + b.w / 2
        const bcy = b.y + b.h / 2
        const dx = bcx - acx
        const dy = bcy - acy
        if (Math.abs(dx) >= Math.abs(dy)) {
          const right = dx > 0
          const x1 = right ? a.x + a.w : a.x
          const x2 = right ? b.x : b.x + b.w
          const mid = (x1 + x2) / 2
          return { d: `M ${x1} ${acy} C ${mid} ${acy}, ${mid} ${bcy}, ${x2} ${bcy}`, lx: mid, ly: (acy + bcy) / 2 - 4 }
        }
        const down = dy > 0
        const y1 = down ? a.y + a.h : a.y
        const y2 = down ? b.y : b.y + b.h
        const mid = (y1 + y2) / 2
        return { d: `M ${acx} ${y1} C ${acx} ${mid}, ${bcx} ${mid}, ${bcx} ${y2}`, lx: (acx + bcx) / 2, ly: mid - 4 }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.7 } },
          '第三视角看“系统怎么配合、怎么进化”，不是当前行情。从上到下、从左到右是主链路；红框是人工可干预点（不是前置审批），虚线是只读研究通道，不会反向触发实盘。'),
        h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 9, background: 'var(--dsw-alias-bg-base)', overflow: 'hidden' } },
          h('svg', { viewBox: '0 0 812 310', style: { width: '100%', height: 'auto', display: 'block' } },
            h('defs', null,
              h('marker', { id: 'sys-arrow', viewBox: '0 0 8 8', refX: 7, refY: 4, markerWidth: 6, markerHeight: 6, orient: 'auto' },
                h('path', { d: 'M0,0 L8,4 L0,8 Z', fill: 'var(--dsw-alias-label-tertiary)' }))),
            arrows.map(([from, to, label], index) => {
              const path = link(from, to)
              if (!path) return null
              return h('g', { key: `${from}-${to}-${index}` },
                h('path', {
                  d: path.d, fill: 'none', stroke: 'var(--dsw-alias-label-tertiary)', strokeWidth: 1,
                  strokeDasharray: to === 'readers' ? '4 3' : undefined, markerEnd: 'url(#sys-arrow)',
                }),
                h('text', { x: path.lx, y: path.ly, textAnchor: 'middle', fontSize: 8, fill: MUTED }, label),
              )
            }),
            boxes.map(box =>
              h('g', { key: box.id },
                h('rect', {
                  x: box.x, y: box.y, width: 128, height: 46, rx: 9,
                  fill: 'var(--dsw-alias-bg-layer-1)', stroke: box.color, strokeWidth: box.gate ? 1.8 : 1,
                  strokeDasharray: box.id === 'readers' ? '4 3' : undefined,
                }),
                h('text', { x: box.x + 10, y: box.y + 19, fontSize: 10.5, fontWeight: 650, fill: INK }, box.label),
                h('text', { x: box.x + 10, y: box.y + 33, fontSize: 8, fill: MUTED }, box.note),
              )),
            h('text', { x: 14, y: 300, fontSize: 8.5, fill: WARN }, '实线红框 = 人工可干预点：审计修正可手动；经验已自动晋级、可事后否决'),
            h('text', { x: 420, y: 300, fontSize: 8.5, fill: MUTED }, '虚线 = 只读：界面/MCP 不能下单或改写风险参数'),
          ),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 10 } },
          h(Section, { title: '怎么运转', hint: '数据流' },
            h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.8 } },
              '行情进入引擎 → 每次 tick、决策、委托与复盘被采集进 memory.db → 审计挑出不合规数据 → 合格数据折叠成“核心资产” → 决策前读取核心：关键问题阻断新开仓，谨慎状态风险减半 → 纸面执行继续产生证据。'),
          ),
          h(Section, { title: '为什么会自我进化', hint: '闭环' },
            h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.8 } },
              '复盘产出候选经验；候选自动独立回测与正反镜像，通过即自动晋级写回核心；人工可事后标争议/证伪/归档否决，核心随之重建。'),
          ),
          h(Section, { title: '边界', hint: '私用' },
            h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.8 } },
              '全部在本机插件内；MCP/外部 Agent 只读或写研究草稿；不会自动改代码、密钥或实盘风险参数。经验自动晋级，人工可事后否决；原始数据审计仍可人工修正。'),
          ),
        ),
      )
    }

    // ── task-58 D：演化 v2（concept v2 / thirdPerson）与「训练与审计日志」（rawLog；默认折叠/最近≤20）──
    const EV2_EN = {
      models: 'Models & access', control: 'Control mode', evidence: 'Evidence Fabric', lifecycle: 'Data lifecycle', decisionChain: 'Decision chain', dualTrack: 'Dual track',
      market: 'Market input', decision: 'Decision', execution: 'Execution', review: 'Review', experience: 'Experience', evolution: 'Evolution core',
      data: 'Market data', memory: 'Memory', retention: 'Retention', trace: 'Decision trace', trainingRoom: 'Training room',
      ok: 'ok', warn: 'warn', error: 'error', empty: 'empty', off: 'off',
    }
    const evStr = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v))
    const ev2Title = (id, fallback, en) => (en ? (EV2_EN[id] ?? fallback ?? id) : (fallback ?? id))
    const ev2StatusColor = (s) => s === 'ok' ? DOWN : s === 'warn' ? WARN : (s === 'error' ? UP : MUTED)

    function EvolutionConceptV2({ concept, en, t }) {
      if (!concept || typeof concept !== 'object' || !Array.isArray(concept.lanes) || !concept.lanes.length) return null
      const nodes = Array.isArray(concept.nodes) ? concept.nodes : []
      const edges = Array.isArray(concept.edges) ? concept.edges : []
      const byLane = new Map()
      for (const n of nodes) {
        const laneId = String(n?.lane ?? '')
        if (!byLane.has(laneId)) byLane.set(laneId, [])
        byLane.get(laneId).push(n)
      }
      const nodeById = new Map(nodes.map((n) => [String(n?.id ?? ''), n]))
      const nodeLabel = (n) => en ? (EV2_EN[String(n?.id ?? '')] ?? String(n?.label ?? n?.id ?? '')) : String(n?.label ?? n?.id ?? '')
      const countText = (n) => {
        const unit = String(n?.unit ?? 'count')
        const base = n?.display != null ? String(n.display) : fmtCount(Number(n?.count ?? 0))
        return `${base}${unit === 'bytes' ? ' B' : unit === 'dims' ? (en ? ' dims' : ' 维') : ''}`
      }
      const nodeCard = (n, i) => {
        const status = String(n?.status ?? (n?.empty === true || Number(n?.count ?? 0) === 0 ? 'empty' : 'ok'))
        const color = ev2StatusColor(status)
        return h('div', { key: `ev2-node-${n?.id ?? i}`, 'data-ev2-node': String(n?.id ?? i), 'data-ev2-node-status': status, 'data-ev2-node-empty': n?.empty === true || status === 'empty' ? 'true' : undefined, style: { display: 'flex', flexDirection: 'column', gap: 3, padding: '6px 8px', borderRadius: 7, border: `1px solid ${color === MUTED ? LINE : color}`, background: status === 'empty' ? 'transparent' : 'rgba(127,127,127,0.035)', opacity: status === 'empty' ? 0.72 : 1, minWidth: 0 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 10, fontWeight: 650, color: INK, wordBreak: 'break-word' } }, nodeLabel(n)),
            h('span', { style: { marginLeft: 'auto', fontSize: 11, fontWeight: 700, color, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, countText(n)),
            status !== 'ok' ? h('span', { style: { fontSize: 8.5, padding: '0 5px', borderRadius: 999, border: `1px solid ${color}`, color } }, ev2Title(status, status, en)) : null),
          (n?.desc || n?.hint) ? h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, evStr(n?.hint ?? n?.desc)) : null,
          n?.updatedAt ? h('span', { style: { fontSize: 8.5, color: MUTED } }, evTime(n.updatedAt)) : null)
      }
      return h(Section, { title: en ? 'Concept map v2 · current system logic' : '概念图 v2 · 最新系统逻辑', hint: en ? 'Real counts & real edges only; empty = 0, no decorative edges' : '真实计数 / 真实边；空 = 0，不造装饰边', right: h('span', { style: { fontSize: 9, color: MUTED } }, `${concept.lanes.length} lanes · ${nodes.length} nodes · ${edges.length} edges`) },
        h('div', { 'data-ev2-concept': 'true', 'data-ev2-version': String(concept.version ?? ''), style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          concept.lanes.map((lane) => {
            const laneId = String(lane?.id ?? '')
            const laneNodes = byLane.get(laneId) ?? []
            return h('div', { key: `ev2-lane-${laneId}`, 'data-ev2-lane': laneId, 'data-ev2-lane-empty': lane?.empty === true || laneNodes.length === 0 ? 'true' : undefined, style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '7px 8px', borderRadius: 8, border: `1px solid ${LINE}`, background: lane?.empty === true ? 'transparent' : 'var(--dsw-alias-bg-layer-2, transparent)' } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('span', { style: { fontSize: 11, fontWeight: 700, color: INK } }, ev2Title(laneId, evStr(lane?.label ?? laneId), en)),
                h('span', { style: { fontSize: 9, color: MUTED } }, `${laneNodes.length} ${en ? 'nodes' : '节点'}`),
                h('span', { style: { marginLeft: 'auto', fontSize: 9, color: MUTED } }, lane?.count != null ? `${en ? 'count' : '计数'} ${fmtCount(lane.count)}` : ''),
                lane?.empty === true ? h('span', { style: { fontSize: 8.5, padding: '0 5px', borderRadius: 999, border: `1px solid ${MUTED}`, color: MUTED } }, en ? 'empty' : '空 / 未启用') : null),
              (lane?.summary && !en) ? h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, evStr(lane.summary)) : null,
              laneNodes.length
                ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 5, alignItems: 'start' } }, laneNodes.map(nodeCard))
                : h('span', { style: { fontSize: 9, color: MUTED } }, en ? 'No nodes in this lane (not enabled / no data).' : '该层暂无节点（未启用 / 无数据）。'))
          }),
          h('div', { 'data-ev2-edges': 'true', style: { display: 'flex', flexDirection: 'column', gap: 3, padding: '7px 8px', borderRadius: 8, border: `1px dashed ${LINE}` } },
            h('span', { style: { fontSize: 10, fontWeight: 700, color: INK } }, en ? `Real relations (${edges.length})` : `真实关系边（${edges.length}）`),
            edges.length
              ? edges.map((e, i) => {
                  const fromNode = nodeById.get(String(e?.from ?? ''))
                  const toNode = nodeById.get(String(e?.to ?? ''))
                  return h('div', { key: `ev2-edge-${i}`, 'data-ev2-edge': String(e?.relation ?? ''), style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } },
                    `${(fromNode ? nodeLabel(fromNode) : evStr(e?.from))} → ${(toNode ? nodeLabel(toNode) : evStr(e?.to))} · ${evStr(e?.relation)}${e?.label ? `（${evStr(e.label)}）` : ''}${e?.count != null ? ` · ${fmtCount(e.count)}` : ''}`)
                })
              : h('span', { style: { fontSize: 9.5, color: MUTED } }, en ? 'No real edges this round — nothing decorative is fabricated.' : '当前没有真实关系边（不造装饰边）。')),
          Array.isArray(concept.legacyEdges) && concept.legacyEdges.length ? h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.55 } }, (en ? 'Legacy six-stage relations: ' : '旧六阶段内部关系：') + `${concept.legacyEdges.length}` + (en ? ' (kept in the old graph below).' : '（保留在下方旧六阶段图中）。')) : null))
    }

    function EvolutionThirdPerson({ tp, en, t }) {
      if (!tp || typeof tp !== 'object' || !Array.isArray(tp.layers)) return null
      const cs = tp.currentState && typeof tp.currentState === 'object' ? tp.currentState : {}
      const watch = Array.isArray(tp.whatToWatch) ? tp.whatToWatch : []
      const layers = tp.layers
      const bits = []
      if (cs.activeModel?.version || cs.activeModel?.family) bits.push(`${en ? 'active model' : 'active 模型'} ${evStr(cs.activeModel?.version ?? '—')}${cs.activeModel?.family ? ` (${evStr(cs.activeModel.family)})` : ''}${cs.activeModel?.paramCount != null ? ` · ${fmtCount(cs.activeModel.paramCount)} params` : ''}`)
      if (cs.effectiveControlMode ?? cs.controlMode) bits.push(`${en ? 'control' : '控制模式'} ${evStr(cs.effectiveControlMode ?? cs.controlMode)}`)
      if (cs.tradingMode) bits.push(`${en ? 'trading' : '交易'} ${evStr(cs.tradingMode)}${cs.liveEnabled === true ? ' · liveEnabled' : ''}${cs.liveReady === true ? ' · liveReady' : ' · live not ready'}`)
      if (cs.activeLoop) bits.push(`${en ? 'loop' : 'loop'} ${cs.activeLoop.alive === true ? 'alive' : 'stopped'}${cs.activeLoop.pid ? ` · pid ${cs.activeLoop.pid}` : ''}${cs.activeLoop.kind ? ` · ${evStr(cs.activeLoop.kind)}` : ''}${cs.activeLoop.target ? ` · target ${evStr(cs.activeLoop.target)}` : ''}${cs.activeLoop.ticks != null ? ` · ticks ${fmtCount(cs.activeLoop.ticks)}` : ''}${cs.activeLoop.lastError ? ` · ${evStr(cs.activeLoop.lastError)}` : ''}`)
      if (cs.paper) bits.push(`${en ? 'paper' : '模拟盘'} equity ${evStr(cs.paper.equity ?? '—')} · ${cs.paper.positions ?? 0} pos · ${cs.paper.trades ?? 0} trades · ${cs.paper.opens ?? 0} opens${cs.paper.sessionStatus ? ` · session ${evStr(cs.paper.sessionStatus)}` : ''}`)
      if (cs.data) bits.push(`${en ? 'data' : '数据'} ${cs.data.universeCount ?? '—'} ${en ? 'symbols' : '标的'} · ${en ? 'degraded notes' : '降级提示'} ${cs.data.degradedNotes ?? 0} · ${en ? 'blocked traces' : '被阻断 trace'} ${cs.data.blockedTraces ?? 0}`)
      if (cs.evidence) bits.push(`${en ? 'evidence' : '证据'} ${cs.evidence.groups ?? '—'} ${en ? 'groups' : '组'} / ${cs.evidence.dims ?? '—'} ${en ? 'dims' : '维'} · ${fmtCount(cs.evidence.records ?? 0)} ${en ? 'records' : '条'}${cs.evidence.activeModelUsesEvidence === false ? (en ? ' · active model does NOT use evidence' : ' · 当前 active 模型未用 evidence') : ''}`)
      if (cs.evolution) bits.push(`${en ? 'evolution' : '演化'} ${cs.evolution.rounds ?? 0} ${en ? 'rounds' : '轮'} · accepted ${cs.evolution.accepted ?? 0} · rejected ${cs.evolution.rejected ?? 0}`)
      if (cs.trainingJobs != null) bits.push(`${en ? 'training jobs' : '训练队列'} ${evStr(cs.trainingJobs)}`)
      if (cs.v3) bits.push(`v3 liveReady=${cs.v3.liveReady === true ? 'true' : 'false'}${cs.v3.models != null ? ` · models ${evStr(cs.v3.models)}` : ''}${cs.v3.reason ? ` · ${evStr(cs.v3.reason)}` : ''}`)
      return h(Section, { title: en ? 'Third-person view v2 · current real system state' : '第三视角 v2 · 当前真实系统状态', hint: en ? 'Real state only; empty/off is shown as-is' : '只读真实状态；空 / 未启用如实显示', right: h('span', { style: { fontSize: 9, color: MUTED } }, `${layers.length} layers · ${watch.length} watch` + (tp.generatedAt ? ` · ${evTime(tp.generatedAt)}` : '')) },
        h('div', { 'data-ev2-thirdperson': 'true', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          tp.summary ? h('div', { 'data-ev2-summary': 'true', style: { fontSize: 11, lineHeight: 1.7, color: INK, wordBreak: 'break-word' } }, evStr(tp.summary)) : null,
          bits.length ? h('div', { 'data-ev2-current-state': 'true', style: { display: 'flex', flexWrap: 'wrap', gap: 5 } },
            bits.map((b, i) => h('span', { key: `cs-${i}`, style: { fontSize: 9, padding: '2px 7px', borderRadius: 999, border: `1px solid ${LINE}`, color: INK, background: 'var(--dsw-alias-bg-layer-2, transparent)', wordBreak: 'break-word' } }, b))) : null,
          watch.length ? h('div', { 'data-ev2-watch': 'true', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            h('span', { style: { fontSize: 10, fontWeight: 700, color: INK } }, en ? 'What to watch' : '建议关注'),
            watch.map((w, i) => {
              const sev = String(w?.severity ?? 'info'); const color = sev === 'error' ? UP : sev === 'warn' ? WARN : BRAND
              return h('div', { key: `watch-${w?.id ?? i}`, 'data-ev2-watch-row': String(w?.id ?? i), 'data-ev2-watch-severity': sev, style: { display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 10, lineHeight: 1.6, padding: '4px 7px', borderRadius: 6, border: `1px solid ${color}`, background: sev === 'info' ? 'transparent' : 'rgba(217,166,54,0.05)' } },
                h('span', { style: { fontSize: 8.5, fontWeight: 700, color, whiteSpace: 'nowrap' } }, sev.toUpperCase()),
                h('span', { style: { color: INK, wordBreak: 'break-word' } }, `${evStr(w?.title ?? '')}${w?.detail ? ` — ${evStr(w.detail)}` : ''}`))
            })) : null,
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 7, alignItems: 'start' } },
            layers.map((layer, i) => {
              const status = String(layer?.status ?? 'empty'); const color = ev2StatusColor(status)
              const metrics = Array.isArray(layer?.metrics) ? layer.metrics.filter((m) => m && (m.label != null || m.value != null)) : []
              const warnings = Array.isArray(layer?.warnings) ? layer.warnings.filter(Boolean) : []
              const evidence = Array.isArray(layer?.evidence) ? layer.evidence.filter(Boolean) : []
              return h('div', { key: `ev2-layer-${layer?.id ?? i}`, 'data-ev2-layer': String(layer?.id ?? i), 'data-ev2-layer-status': status, 'data-ev2-layer-empty': layer?.empty === true ? 'true' : undefined, style: { display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 9px', borderRadius: 8, border: `1px solid ${color === MUTED ? LINE : color}`, background: status === 'ok' ? 'rgba(48,164,108,0.03)' : status === 'empty' ? 'transparent' : 'rgba(217,166,54,0.04)', opacity: status === 'off' || status === 'empty' ? 0.78 : 1, minWidth: 0 } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                  h('span', { style: { fontSize: 11, fontWeight: 700, color: INK } }, ev2Title(String(layer?.id ?? ''), evStr(layer?.title ?? layer?.id ?? ''), en)),
                  h('span', { 'data-ev2-layer-status-label': 'true', style: { marginLeft: 'auto', fontSize: 8.5, fontWeight: 700, padding: '1px 6px', borderRadius: 999, border: `1px solid ${color}`, color } }, ev2Title(status, status, en))),
                layer?.role ? h('span', { style: { fontSize: 9, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, evStr(layer.role)) : null,
                layer?.headline ? h('span', { 'data-ev2-layer-headline': 'true', style: { fontSize: 10, color: INK, lineHeight: 1.6, wordBreak: 'break-word' } }, evStr(layer.headline)) : null,
                metrics.length ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } }, metrics.map((m, k) => h('span', { key: `m-${k}`, style: { fontSize: 9, padding: '1px 6px', borderRadius: 6, border: `1px solid ${LINE}`, color: MUTED, fontVariantNumeric: 'tabular-nums' } }, `${evStr(m.label)}: ${evStr(m.value)}`))) : null,
                warnings.length ? h('div', { style: { fontSize: 9, color: WARN, lineHeight: 1.55, wordBreak: 'break-word' } }, warnings.map((w, k) => h('div', { key: `w-${k}` }, `· ${evStr(w)}`))) : null,
                evidence.length ? h('div', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.5, wordBreak: 'break-word' } }, (en ? 'source: ' : '来源：') + evidence.slice(0, 3).map((e) => `${evStr(e?.label ?? '')}${e?.value != null ? `=${evStr(e.value)}` : ''}${e?.source ? ` (${evStr(e.source)})` : ''}`).join(' · ')) : null)
            })),
          tp.disclaimer ? h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, evStr(tp.disclaimer)) : null))
    }

    function EvolutionRawLog({ ev, en, t }) {
      const raw = ev.rawLog && typeof ev.rawLog === 'object' ? ev.rawLog : null
      const [open, setOpen] = useState(false)
      const defaultNote = en ? 'Raw decision traces are written to the log for training/audit only; they are NOT yet used as v3 training features (v3 uses aggregated evidence/fills etc.; trace is auxiliary). They are not spread out in normal pages.' : '原始决策轨迹默认只写日志，用于训练/审计；当前 trace 尚未进入 v3 训练特征（v3 用 Evidence Fabric 的聚合 evidence/fills 等；trace 仅辅助）；不在普通页面全量铺开。'
      if (!raw || raw.available === false) {
        return h(Section, { title: en ? 'Training & audit log' : '训练与审计日志', hint: en ? 'Folded by default; export only' : '默认折叠；只作训练/审计与导出' },
          h('div', { 'data-rawlog': 'true', 'data-rawlog-open': 'false', 'data-rawlog-available': 'false', style: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 10, color: MUTED, lineHeight: 1.65 } },
            h('span', { style: { color: INK, fontWeight: 600 } }, en ? 'Raw trace log is not available from the backend yet' : '后端 rawLog 尚未就绪'),
            h('span', null, defaultNote),
            h('span', null, en ? 'The old "decision trace" full event table is no longer rendered by default.' : '旧的「决策轨迹」全量事件流默认不再铺开；等待 /memory/concept 的 rawLog（计数 + 最近≤20 + 导出）。')))
      }
      const recent = Array.isArray(raw.recent) ? raw.recent.slice(0, 20) : []
      const exportUrl = raw.export?.url ?? `/d01/api/memory/decision-log?format=jsonl&limit=${raw.export?.defaultLimit ?? 100}`
      const jsonUrl = String(exportUrl).includes('format=jsonl') ? String(exportUrl).replace('format=jsonl', 'format=json') : '/d01/api/memory/decision-log?format=json&limit=100'
      const note = String(raw.note ?? '') || defaultNote
      const count = raw.count != null ? raw.count : recent.length
      return h(Section, { title: en ? 'Training & audit log' : '训练与审计日志', hint: en ? 'Folded by default; recent ≤20; export; not training features yet' : '默认折叠；最近 ≤20；导出；尚未进入训练特征', right: h('span', { 'data-rawlog-total': 'true', style: { fontSize: 9, color: MUTED } }, `${fmtCount(count)} ${en ? 'entries' : '条'}`) },
        h('div', { 'data-rawlog': 'true', 'data-rawlog-count': String(count), 'data-rawlog-open': open ? 'true' : 'false', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('div', { 'data-rawlog-note': 'true', style: { fontSize: 10, color: INK, lineHeight: 1.7, wordBreak: 'break-word', padding: '7px 9px', borderRadius: 7, border: `1px dashed ${LINE}`, background: 'var(--dsw-alias-bg-layer-2, transparent)' } }, note),
          h('div', { 'data-rawlog-model-summary': 'true', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.65 } },
            `模型信号：present ${raw.stats?.modelPresent ?? '—'}/${raw.stats?.sampleSize ?? '—'} · valid ${raw.stats?.modelValid ?? '—'} · 高置信 ${raw.stats?.highConf ?? '—'} · fallback flat ${raw.stats?.fallbackFlat ?? '—'} · 低置信 ${raw.stats?.lowConfidence ?? '—'} · 无有效预测 ${raw.stats?.noValidForecast ?? '—'}`),
          raw.modelNote ? h('div', { 'data-rawlog-model-note': 'true', style: { fontSize: 9, color: MUTED, lineHeight: 1.6 } }, String(raw.modelNote)) : null,
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 9.5, color: MUTED, lineHeight: 1.55 } },
            h('span', null, `${fmtCount(count)} ${en ? 'entries' : '条'}${raw.bytes != null ? ` · ${(Number(raw.bytes) / 1024).toFixed(1)} KB` : ''}${raw.updatedAt ? ` · ${evTime(raw.updatedAt)}` : ''}${raw.stats && typeof raw.stats === 'object' ? ` · ${Object.entries(raw.stats).map(([k, v]) => `${k} ${evStr(v)}`).join(' · ')}` : ''}`),
            h('span', { style: { marginLeft: 'auto', color: MUTED } }, `${en ? 'showing at most' : '最多显示'} ${recent.length} / ${en ? 'latest' : '最近'} ${raw.recentLimit ?? 20}`)),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            h('button', { type: 'button', 'data-rawlog-toggle': 'true', onClick: () => setOpen((v) => !v), style: { cursor: 'pointer', fontSize: 10, fontWeight: 650, padding: '4px 10px', borderRadius: 7, border: `1px solid ${BRAND}`, background: open ? 'rgba(59,130,246,0.10)' : 'transparent', color: BRAND } }, open ? (en ? 'Collapse recent summaries' : '收起最近摘要') : (en ? `Show recent ≤${Math.min(20, raw.recentLimit ?? 20)} summaries` : `展开最近 ≤${Math.min(20, raw.recentLimit ?? 20)} 条摘要`)),
            h('a', { 'data-rawlog-export': 'jsonl', href: exportUrl, download: 'decision-log.jsonl', style: { fontSize: 10, fontWeight: 600, padding: '4px 9px', borderRadius: 7, border: `1px solid ${LINE}`, color: INK, textDecoration: 'none' } }, en ? 'Export JSONL (≤500, redacted)' : '导出 JSONL（≤500，脱敏）'),
            h('a', { 'data-rawlog-export': 'json', href: jsonUrl, download: 'decision-log.json', style: { fontSize: 10, fontWeight: 600, padding: '4px 9px', borderRadius: 7, border: `1px solid ${LINE}`, color: INK, textDecoration: 'none' } }, en ? 'Export JSON' : '导出 JSON')),
          open ? h('div', { 'data-rawlog-recent': 'true', style: { display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 360, overflowY: 'auto' } },
            recent.length ? recent.map((r, i) => {
              const action = evStr(r?.action ?? '—'); const key = evStr(r?.key ?? r?.label ?? ''); const reason = evStr(r?.reason ?? r?.title ?? '')
              const ts = r?.ts != null ? evTime(r.ts) : '—'
              return h('div', { key: `raw-row-${r?.id ?? i}`, 'data-rawlog-row': String(r?.id ?? i), 'data-rawlog-action': action, style: { display: 'flex', flexDirection: 'column', gap: 2, padding: '5px 7px', borderRadius: 6, border: `1px solid ${LINE}` } },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 9.5, color: MUTED } },
                  h('span', { style: { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, ts),
                  h('span', { style: { fontSize: 9, fontWeight: 650, padding: '0 5px', borderRadius: 999, border: `1px solid ${LINE}`, color: INK } }, action),
                  key ? h('span', { style: { color: INK, fontWeight: 600 } }, key) : null,
                  r?.modelVersion || r?.modelFamily ? h('span', null, `${evStr(r?.modelFamily ?? '')} ${evStr(r?.modelVersion ?? '')}`) : null,
                  r?.modelValid === false ? h('span', { style: { color: r?.modelStaleReason === 'low_confidence' ? MUTED : WARN } },
                    en
                      ? (r?.modelStaleReason === 'low_confidence' ? 'model low confidence (below threshold)' : r?.modelStaleReason === 'no_valid_forecast' ? 'model has no tradable forecast (waiting/late/expired/version)' : 'model has no valid signal')
                      : (r?.modelStaleReason === 'low_confidence' ? '模型低置信（未达门槛）' : r?.modelStaleReason === 'no_valid_forecast' ? '模型无有效预测（等待/迟到/过期/版本）' : '模型无有效信号')) : null,
                  r?.direction ? h('span', null, `${evStr(r.direction)}${r?.confidence != null ? ` ${evStr(r.confidence)}` : ''}`) : null),
                reason ? h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.55, wordBreak: 'break-word' } }, reason) : null)
            }) : h('div', { 'data-rawlog-empty': 'true', style: { fontSize: 9.5, color: MUTED } }, en ? 'No recent summaries.' : '暂无最近摘要。'),
            h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.55 } }, en ? 'Recent summaries are redacted (no full inputs / keys); full export limit 500. 原始决策轨迹不直接铺开。' : '最近摘要已脱敏（不含完整 inputs / 密钥）；导出上限 500。原始决策轨迹不直接铺开。'))
            : null))
    }

    function EvolutionView({ state, t }) {
      const ev = state.evolution
      const evEn = /^Paper \+ live/.test(String(t('dual.title') ?? ''))
      useEffect(() => {
        if (!ev.graph) void loadEvolution()
        // 1.0.108: the evolution memory page used to load once and never refresh.
        const timer = setInterval(() => { void loadEvolution() }, 30000)
        return () => clearInterval(timer)
      }, [])
      // 切换页签/范围时收起所有抽屉，避免旧快照的证据盖在新页面上。
      const closeDrawers = {
        conceptNode: null, node: null, experience: null, scenario: null,
        auditGroup: null, auditRow: null, auditRows: null, auditPatch: '',
      }
      const current = state.snapshot?.instruments ?? []
      const instruments = useMemo(() => {
        const keys = new Set(current.map(item => item.key))
        for (const node of ev.graph?.nodes ?? []) if (node.kind === 'instrument' && node.instrument) keys.add(node.instrument)
        return [...keys]
      }, [current, ev.graph])
      return h('div', { style: { position: 'relative', display: 'flex', flexDirection: 'column', gap: 10 } },
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
          EV_TABS.map(([id, label]) => h(Chip, {
            key: id, active: ev.tab === id, 'data-ev': id,
            onClick: () => {
              evPatch({ ...closeDrawers, tab: id, note: null })
              // task-58 D：决策轨迹页改为「训练与审计日志」只用 rawLog（最近≤20/导出）；默认不再拉全量 /memory/trace。
            },
          }, label)),
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center' } },
            h('div', { style: { display: 'flex', gap: 3, alignItems: 'center' } },
              [['all', '混合'], ['paper', '模拟'], ['live', '实盘']].map(([value, label]) =>
                h(Chip, { key: value, active: (ev.environment ?? 'all') === value, onClick: () => {
                  evPatch({ environment: value, ...closeDrawers })
                  void (async () => {
                    const env = value
                    const { from, to } = evRange({ ...store.get().evolution, environment: env })
                    try {
                      const [metrics, river] = await Promise.all([
                        readJson(`${API}/memory/metrics?from=${from}&to=${to}&environment=${env}`),
                        readJson(`${API}/memory/river?from=${from}&to=${to}&environment=${env}`),
                      ])
                      evPatch({ metrics, river })
                    } catch { /* keep old data */ }
                  })()
                } }, label)),
            ),
            h('select', {
              value: String(ev.range), onChange: event => {
                evPatch({ ...closeDrawers, range: Number(event.target.value), asOf: null })
                void loadEvolution({ keepNode: true })
              },
              style: { fontSize: 9, background: 'transparent', color: MUTED, border: `1px solid ${LINE}`, borderRadius: 6, padding: '2px 4px' },
            }, [[7, '近 7 天'], [30, '近 30 天'], [90, '近 90 天']].map(([value, label]) => h('option', { key: value, value }, label))),
            h('select', {
              value: ev.instrument, onChange: event => evPatch({ ...closeDrawers, instrument: event.target.value }),
              style: { fontSize: 9, background: 'transparent', color: MUTED, border: `1px solid ${LINE}`, borderRadius: 6, padding: '2px 4px', maxWidth: 110 },
            }, h('option', { value: '' }, '全部标的'), instruments.map(key => h('option', { key, value: key }, key))),
            h('input', {
              value: ev.query, placeholder: '搜索节点…',
              onChange: event => evPatch({ query: event.target.value }),
              style: { width: 92, fontSize: 9, padding: '2px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK },
            }),
            h(Chip, { onClick: () => { void loadEvolution({ keepNode: true }) } }, ev.busy ? '读取中…' : '刷新'),
            ev.tab === 'graph' ? h(Chip, { onClick: async () => {
              evPatch({ busy: true, note: null })
              try { await postJson(`${API}/memory/concept/rebuild`, {}); await loadEvolution({ keepNode: false }) }
              catch (error) { evPatch({ busy: false, error: String(error?.message ?? error) }) }
            } }, '全量重建概念图') : null,
            h(Chip, { onClick: () => { void exportEvolution() } }, '导出证据'),
          ),
        ),
        ev.asOf
          ? h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', fontSize: 9, color: WARN } },
            `已冻结到 ${evDay(ev.asOf)}（只读历史投影，不影响实时引擎）`,
            h(Chip, { onClick: () => { evPatch({ asOf: null }); void loadEvolution({ keepNode: true }) } }, '回到实时'))
          : null,
        ev.error ? h('div', { style: { fontSize: 9, color: DOWN } }, `读取失败：${ev.error}`) : null,
        ev.note ? h('div', { style: { fontSize: 9, color: MUTED } }, ev.note) : null,
        h(EvHelp, { help: EV_HELP[ev.tab] ?? EV_HELP.overview }),
        ev.tab === 'overview' ? h(EvolutionOverview, { ev, t }) : null,
        ev.tab === 'graph'
          ? [
              ev.conceptV2 && Array.isArray(ev.conceptV2.lanes) && ev.conceptV2.lanes.length ? h(EvolutionConceptV2, { concept: ev.conceptV2, en: evEn, t }) : null,
              h('div', { 'data-ev-legacy-graph': 'true', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                h('div', { style: { fontSize: 10, fontWeight: 650, color: MUTED } }, evEn ? 'Legacy six-stage evidence graph (kept)' : '旧六阶段证据图（保留）'),
                h(EvolutionGraph, { ev, t })),
            ]
          : null,
        ev.tab === 'audit' ? h(EvolutionAudit, { ev, t }) : null,
        ev.tab === 'growth' ? h(EvolutionGrowth, { ev, t }) : null,
        ev.tab === 'knowledge' ? h(EvolutionKnowledge, { ev, t }) : null,
        ev.tab === 'system'
          ? [
              ev.thirdPerson ? h(EvolutionThirdPerson, { tp: ev.thirdPerson, en: evEn, t }) : null,
              h('div', { 'data-ev-legacy-system': 'true', style: { display: 'flex', flexDirection: 'column', gap: 6 } },
                h('div', { style: { fontSize: 10, fontWeight: 650, color: MUTED } }, evEn ? 'Legacy system connection diagram (kept)' : '旧系统连线图（保留）'),
                h(EvolutionSystem, { ev, t })),
            ]
          : null,
        ev.tab === 'river' ? h(EvolutionRiver, { ev, t }) : null,
        ev.tab === 'trace' ? h(EvolutionRawLog, { ev, en: evEn, t }) : null,
        ev.tab === 'insights' ? h(EvolutionInsights, { ev, t }) : null,
        ev.tab === 'snapshots' ? h(EvolutionSnapshots, { ev, t }) : null,
        h(Section, { title: '只读边界', hint: '私用增强' },
          h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.7 } },
            '演化视图只读取本地证据：不停止/启动量化、不修改策略版本、不触达交易所或密钥。外部 Agent 只能读取与研究草稿，经验自动晋级，人工可在这里事后否决。剪枝与导入会单独提示，并先备份。'),
        ),
      )
    }

    function WorldScenarios({ items, calibration, learning, eventShock, t, onChange }) {
      const empty = { kind: 'policy', actor: '', action: '', probability: 0.5, horizon: '1-3m', impact: 'neutral', assets: '', trigger: '', invalidation: '', source: '', confirmed: false }
      const [draft, setDraft] = useState(empty)
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState(null)
      const [seen, setSeen] = useState(8)
      const [autoNote, setAutoNote] = useState(null)
      const autoEvaluate = async () => {
        setAutoNote('自动结算中…')
        try {
          const r = await postJson('world/scenarios/auto-evaluate', {})
          setAutoNote(`自动结算 ${r.evaluated ?? 0} 条：命中 ${r.hit ?? 0} / 未中 ${r.miss ?? 0} / 无效 ${r.flat ?? 0}（窗口未到/无价格跳过 ${r.skipped ?? 0}）`)
          await onChange?.()
        } catch (e) { setAutoNote(`失败：${String(e?.message ?? e)}`) }
      }
      const field = (label, input) => h('label', { style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 8, color: MUTED } }, label, input)
      const text = (key, placeholder) => h('input', {
        value: draft[key], placeholder,
        onChange: event => setDraft(prev => ({ ...prev, [key]: event.target.value })),
        style: { fontSize: 9, padding: '3px 5px', border: `1px solid ${LINE}`, borderRadius: 5, background: 'transparent', color: INK },
      })
      const save = async (payload) => {
        setSaving(true); setError(null)
        try {
          await postJson('world/scenarios/save', payload)
          await onChange?.()
        } catch (err) { setError(String(err?.message ?? err)) } finally { setSaving(false) }
      }
      const submit = async () => {
        await save({ ...draft, probability: Number(draft.probability) })
        setDraft(empty)
      }
      const rows = items ?? []
      return h(CollapseSection, { title: '世界剧本', hint: '自动分析/确认/#标签；命中/未中/无效是人工结算标签（只有你点才写入，可改点修正；结算后退拨盘，留作校准/复盘）' },
        h('div', { 'data-world-scenario-help': 'true', style: { fontSize: 8.8, color: MUTED, lineHeight: 1.65, border: `1px dashed ${LINE}`, borderRadius: 7, padding: '6px 8px', marginBottom: 6 } },
          '作用：未结算的已确认剧本进入政策/人物拨盘、6–12 月政策展望与标的 bias（影响风险倍率/入场阈值/策略权重）；结算（人工点或自动）后退出未结算拨盘，只保留为校准样本：Brier/命中率→可靠度（样本≥10 才真正影响自动画像）+ 世界 Brain 的复盘 lesson。“无效”(flat) 表示事件没发生/无法判定，不计入 Brier/命中率，也不进入拨盘。谁打标签：#标签由系统按类型/角色/方向/期限/标的/来源自动生成；命中/未中/无效可人工点击修正，也会由系统按期限窗口自动结算（1–3 月→24h、6–12 月→7d、1 年以上→30d；比较创建时→当前价格，记 by:auto）。历史样本用于给新剧本预测命中率与对哪些标的偏多/偏空。事件冲击：48h 内未结算、概率>50% 的剧本按 8h 半衰聚合到标的，经统一风险画像即时影响经典策略与元始模型（风险预算/阈值/策略权重/标的 bias；不改写模型原始预测）。'),
        h('div', { 'data-world-shock': 'true', style: { fontSize: 8.8, color: MUTED, lineHeight: 1.65 } },
          `自动结算：累计 ${learning?.settled ?? 0} 条（自动 ${learning?.autoSettled ?? 0}）· 命中 ${learning?.counts?.hit ?? 0} / 未中 ${learning?.counts?.miss ?? 0} / 无效 ${learning?.counts?.flat ?? 0} · 到期待结算 ${learning?.pendingDue ?? 0} 条 `,
          h(Chip, { onClick: () => { void autoEvaluate() } }, '自动结算/学习'),
          autoNote ? h('span', { style: { marginLeft: 6, color: WARN } }, autoNote) : null),
        eventShock ? h('div', { 'data-world-shock-summary': 'true', style: { fontSize: 8.8, color: INK, lineHeight: 1.65 } },
          `当前事件冲击：${eventShock.activeScenarios ?? 0} 条未结算事件 · 聚合 ${Number(eventShock.aggregate ?? 0).toFixed(2)} · 偏多 ${(eventShock.longKeys ?? []).map(k => k.key).join(', ') || '—'} · 偏空 ${(eventShock.shortKeys ?? []).map(k => k.key).join(', ') || '—'}（作用于经典 + 元始模型共享风险画像）`) : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 5 } },
          field('角色', text('actor', '如 美联储 / 特朗普 / OPEC')),
          field('类型', h('select', { value: draft.kind, onChange: event => setDraft(prev => ({ ...prev, kind: event.target.value })), style: { fontSize: 9 } },
            [['policy', '政策'], ['actor', '人物'], ['company', '公司'], ['macro', '宏观']].map(([value, label]) => h('option', { key: value, value }, label)))),
          field('可能做什么', text('action', '如 降息 / 加关税 / 减产')),
          field('概率', h('input', { type: 'number', min: 0, max: 1, step: 0.05, value: draft.probability, onChange: event => setDraft(prev => ({ ...prev, probability: event.target.value })), style: { fontSize: 9 } })),
          field('时间', h('select', { value: draft.horizon, onChange: event => setDraft(prev => ({ ...prev, horizon: event.target.value })), style: { fontSize: 9 } },
            [['1-3m', '1–3 个月'], ['6-12m', '6–12 个月'], ['1y+', '1 年以上']].map(([value, label]) => h('option', { key: value, value }, label)))),
          field('方向', h('select', { value: draft.impact, onChange: event => setDraft(prev => ({ ...prev, impact: event.target.value })), style: { fontSize: 9 } },
            [['bullish', '利多'], ['bearish', '利空'], ['neutral', '中性']].map(([value, label]) => h('option', { key: value, value }, label)))),
          field('影响标的', text('assets', 'BTC, NVDA, SPY（逗号分隔）')),
          field('看到什么算发生', text('trigger', '如 点阵图降息 2 次')),
          field('什么算没发生', text('invalidation', '如 通胀反弹 >3.5%')),
          field('来源', text('source', '笔记/公告/新闻链接或标题'))),
        h('div', { style: { display: 'flex', gap: 6, marginTop: 5, alignItems: 'center' } },
          h(Chip, { onClick: () => { if (!saving) void submit() } }, saving ? '保存中…' : '加入剧本'),
          error ? h('span', { style: { fontSize: 8, color: DOWN } }, error) : null,
          h('span', { style: { fontSize: 8, color: MUTED } }, '新剧本自动确认并进入世界分；删除即可人工干预。')),
        rows.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6 } },
          rows.slice(0, seen).map(item => h('div', { key: item.id, style: { border: `1px solid ${LINE}`, borderRadius: 6, padding: '5px 7px', fontSize: 9 } },
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
              h('span', { style: { fontWeight: 600 } }, `${item.actor} · ${item.action}`),
              h('span', { style: { color: item.impact === 'bullish' ? UP : item.impact === 'bearish' ? DOWN : MUTED } }, `${item.impact} ${Math.round(item.probability * 100)}%`),
              h('span', { style: { color: MUTED } }, `${item.horizon} · ${item.kind}`),
              h('span', { style: { fontSize: 8, color: item.confirmed ? UP : WARN, border: `1px solid ${LINE}`, borderRadius: 7, padding: '0 4px' } }, item.confirmed ? '自动确认' : '待确认'),
              item.confirmed ? ['hit', 'miss', 'flat'].map(result => h(Chip, {
                key: result,
                active: item.outcome?.result === result,
                onClick: async () => { await postJson('world/scenarios/outcome', { id: item.id, result }); await onChange?.() },
              }, result === 'hit' ? '命中' : result === 'miss' ? '未中' : '无效')) : null,
              h('span', { style: { fontSize: 7.8, color: item.outcome?.result ? UP : MUTED } }, item.outcome?.result ? `已结算：${item.outcome.result === 'hit' ? '命中' : item.outcome.result === 'miss' ? '未中' : '无效'}（可改点其它标签）` : '未结算'),
              item.outcome?.by === 'auto' ? h('span', { style: { fontSize: 7.6, color: MUTED } }, `自动·${item.outcome.method === 'price_followthrough' ? '价格跟随' : item.outcome.by}`) : null,
              h(Chip, { onClick: async () => { await postJson('world/scenarios/delete', { id: item.id }); await onChange?.() } }, '删除')),
            item.prediction ? h('div', { 'data-scenario-prediction': 'true', style: { color: item.prediction.expected === 'unknown' ? MUTED : (item.prediction.expected === 'hit' ? UP : DOWN), marginTop: 2, fontSize: 8.5 } },
              `历史对比预测：${item.prediction.label}${Object.keys(item.prediction.expectedMoves ?? {}).length ? ` · 同类历史平均：${Object.entries(item.prediction.expectedMoves).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}%`).join(' / ')}` : ''}`) : null,
            h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 3 } },
              (item.tags ?? []).slice(0, 7).map(tag => h('span', { key: tag, style: { fontSize: 7.5, color: MUTED, border: `1px solid ${LINE}`, borderRadius: 6, padding: '0 4px' } }, `#${tag}`))),
            h('div', { style: { color: MUTED, marginTop: 2 } }, `触发：${item.trigger} · 失效：${item.invalidation} · 标的：${(item.assets ?? []).join(', ') || '—'}`))),
          rows.length > seen ? h('div', { style: { marginTop: 5 } }, h(Chip, { onClick: () => setSeen(prev => prev + 8) }, `加载更多（${rows.length - seen}）`)) : null) : h('div', { style: { fontSize: 8, color: MUTED, marginTop: 5 } }, '还没有剧本。先写一条可证伪的，再用模拟盘验证。'))
    }

    function EventLens({ t }) {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [eventSeen, setEventSeen] = useState(20)
      const [scanning, setScanning] = useState(false)
      const [notice, setNotice] = useState(null)
      const [draft, setDraft] = useState({ layer: 'policy', horizon: '1-3m', actor: '', action: '', assets: '', direction: 'neutral', probability: 0.5, visibility: 'public', stage: 'setup', note: '' })
      const load = useCallback(async () => {
        try { setData(await readJson(`${API}/world/events`)); setError(null) } catch (err) { setError(String(err?.message ?? err)) }
      }, [])
      useEffect(() => { void load(); const timer = setInterval(() => { void load() }, 60000); return () => clearInterval(timer) }, [load])
      const text = (key, placeholder) => h('input', { value: draft[key], placeholder, onChange: event => setDraft(prev => ({ ...prev, [key]: event.target.value })), style: { fontSize: 9 } })
      const pick = (key, options) => h('select', { value: draft[key], onChange: event => setDraft(prev => ({ ...prev, [key]: event.target.value })), style: { fontSize: 9 } },
        options.map(([value, label]) => h('option', { key: value, value }, label)))
      const field = (label, control) => h('label', { style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 8.5, color: MUTED } }, label, control)
      const submit = async () => {
        try {
          await postJson('world/events/save', { ...draft, assets: draft.assets, probability: Number(draft.probability) })
          setDraft(prev => ({ ...prev, actor: '', action: '', assets: '', note: '' }))
          await load()
        } catch (err) { setError(String(err?.message ?? err)) }
      }
      const scanNews = async () => {
        setScanning(true); setNotice(null)
        try {
          const result = await postJson('world/events/scan', {})
          setData(result.view ?? data)
          setNotice(`扫描 ${result.scanned ?? 0} 条，新增 ${result.created ?? 0} 条（已自动确认并打标）；可在清单删除不需要的。`)
        } catch (err) { setError(String(err?.message ?? err)) } finally { setScanning(false) }
      }
      if (!data) return h(Section, { title: '事件透镜' }, h('div', { style: { fontSize: 9, color: MUTED } }, error || '正在读取事件…'))
      const tensions = data.tensions ?? []
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h(Section, { title: '事件 vs 世界剧本', hint: '剧本是还没发生的假设，事件是已经发生/将要发生的具体动作' },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 6 } },
            h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px', fontSize: 9, lineHeight: 1.7 } },
              h('div', { style: { fontWeight: 600, marginBottom: 2 } }, '世界剧本：谁可能做什么'),
              '人物/政策/公司层面的行为假设，写概率、方向、触发与失效；确认后进入世界拨盘，影响风险倍率、阈值与仓位。'),
            h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px', fontSize: 9, lineHeight: 1.7 } },
              h('div', { style: { fontWeight: 600, marginBottom: 2 } }, '事件：价格要被推到哪里'),
              '具体动作/目标价/时间窗口，按层级 × 时间合成张力；日内与 6–12 月方向背离时标“洗盘/诱多”，并作为事件策略与反量化策略的证据。'))),
        h(Section, { title: '事件透镜', hint: '价格是目标，事件、政策、人物与指标是手段；按层级 × 时间范围看张力' },
          h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.7 } }, data.explanation),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 } },
            h(Chip, { onClick: () => { void scanNews() } }, scanning ? '扫描中…' : '自动分析新闻'),
            h('span', { style: { fontSize: 8.5, color: MUTED } }, '扫描后自动确认并打标；不需要的在清单删除。'),
            notice ? h('span', { style: { fontSize: 8.5, color: MUTED } }, notice) : null),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 6, marginTop: 6 } },
            tensions.length ? tensions.map(row => h('div', { key: row.asset, style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px' } },
              h('div', { style: { display: 'flex', gap: 6, alignItems: 'baseline' } },
                h('span', { style: { fontSize: 11, fontWeight: 700 } }, row.asset),
                row.divergence ? h('span', { style: { fontSize: 8.5, color: WARN } }, row.divergence) : null),
              ['intraday', '1-3m', '6-12m'].map(horizon => {
                const value = row.horizons[horizon]
                const width = value == null ? 0 : Math.round(Math.abs(value) * 50)
                return h('div', { key: horizon, style: { display: 'flex', alignItems: 'center', gap: 5, marginTop: 4, fontSize: 8.5, color: MUTED } },
                  h('span', { style: { width: 42 } }, horizon === 'intraday' ? '日内' : horizon),
                  h('div', { style: { position: 'relative', flex: 1, height: 6, background: 'var(--dsw-alias-bg-layer-2)', borderRadius: 3 } },
                    h('div', { style: { position: 'absolute', left: value == null ? '50%' : value >= 0 ? '50%' : `${50 - width}%`, width: value == null ? 1 : `${width}%`, height: '100%', background: value == null ? MUTED : value >= 0 ? UP : DOWN, borderRadius: 3 } })),
                  h('span', { style: { width: 34, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, value == null ? '—' : Number(value).toFixed(2)))
              }))) : h('div', { style: { fontSize: 9, color: MUTED } }, '还没有已确认事件。')),
          h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 6 } }, `已自动确认 ${data.confirmed} / ${data.total} 条；全部进入张力，删除即可人工干预。`)),
        h(Section, { title: '录入事件', hint: '先写谁、想达到什么价格、用什么事件、影响哪个时间范围' },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 6 } },
            field('层级', pick('layer', [['liquidity', '流动性'], ['policy', '政策'], ['geopolitics', '地缘'], ['industry', '行业'], ['company', '公司']])),
            field('时间范围', pick('horizon', [['intraday', '日内/数日'], ['1-3m', '1-3 个月'], ['6-12m', '6-12 个月']])),
            field('角色', text('actor', '美联储 / OPEC / 某公司')),
            field('动作', text('action', '降息 / 减产 / 回购')),
            field('影响标的', text('assets', 'BTC, NVDA, SPY')),
            field('意图方向', pick('direction', [['bullish', '做多'], ['bearish', '做空'], ['neutral', '中性']])),
            field('概率', h('input', { type: 'number', min: 0, max: 1, step: 0.05, value: draft.probability, onChange: event => setDraft(prev => ({ ...prev, probability: event.target.value })), style: { fontSize: 9 } })),
            field('可见性', pick('visibility', [['public', '公开'] , ['stealth', '隐蔽']])),
            field('阶段', pick('stage', [['setup', '布局'], ['shock', '冲击'], ['absorption', '消化']])),
            field('备注', text('note', '为什么这样做、失效条件'))),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginTop: 5 } },
            h(Chip, { onClick: () => { void submit() } }, '加入事件'),
            error ? h('span', { style: { fontSize: 8, color: DOWN } }, error) : null)),
        h(CollapseSection, { title: '事件清单', defaultOpen: true },
          (data.events ?? []).length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            (data.events ?? []).slice(0, eventSeen).map(item => h('div', { key: item.id, style: { border: `1px solid ${LINE}`, borderRadius: 6, padding: '5px 7px', fontSize: 9 } },
              h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                h('span', { style: { fontWeight: 600 } }, `${item.actor} · ${item.action}`),
                h('span', { style: { color: item.direction === 'bullish' ? UP : item.direction === 'bearish' ? DOWN : MUTED } }, `${item.direction} ${Math.round(item.probability * 100)}%`),
                h('span', { style: { color: MUTED } }, `${item.layer} · ${item.horizon} · ${item.visibility} · ${item.stage}`),
                h('span', { style: { fontSize: 8, color: item.confirmed ? UP : WARN, border: `1px solid ${LINE}`, borderRadius: 7, padding: '0 4px' } }, item.confirmed ? '自动确认' : '待确认'),
                h(Chip, { onClick: async () => { await postJson('world/events/delete', { id: item.id }); await load() } }, '删除')),
              h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 3, alignItems: 'center' } },
                h('span', { style: { fontSize: 7.5, color: item.confirmed ? UP : WARN } }, item.confirmed ? '已自动确认' : '待确认'),
                (item.tags ?? []).slice(0, 7).map(tag => h('span', { key: tag, style: { fontSize: 7.5, color: MUTED, border: `1px solid ${LINE}`, borderRadius: 6, padding: '0 4px' } }, `#${tag}`))),
              h('div', { style: { color: MUTED, marginTop: 2 } }, `${item.source && item.source !== 'manual' ? `${item.source} · ` : ''}标的：${(item.assets ?? []).join(', ')}${item.title ? ` · ${item.title}` : ''}${item.note ? ` · ${item.note}` : ''}`))),
            (data.events ?? []).length > eventSeen ? h('div', { style: { marginTop: 4 } }, h(Chip, { onClick: () => setEventSeen(prev => prev + 10) }, `加载更多（${(data.events ?? []).length - eventSeen}）`)) : null) : h('div', { style: { fontSize: 8.5, color: MUTED } }, '还没有事件。')))
    }

    function InboxButton({ t }) {
      const [count, setCount] = useState(0)
      const [open, setOpen] = useState(false)
      const [inbox, setInbox] = useState(null)
      const load = async () => {
        try { const data = await readJson(`${API}/world/inbox`); setCount(Number(data?.summary?.total) || 0); setInbox(data) } catch { /* 通知失败不影响面板 */ }
      }
      useEffect(() => {
        let live = true
        const loadCount = async () => { try { const data = await readJson(`${API}/world/inbox`); if (live) setCount(Number(data?.summary?.total) || 0) } catch { /* ignore */ } }
        void loadCount(); const timer = setInterval(() => { void loadCount() }, 60000)
        return () => { live = false; clearInterval(timer) }
      }, [])
      if (!count && !open) return h('span', { style: { display: 'inline-block', minWidth: 72, height: 22 } })
      return h('div', { style: { display: 'inline-flex' } },
        h(Chip, { onClick: () => { setOpen(true); void load() }, title: '打开待人工确认收件箱' }, `待确认 ${count}`),
        open ? h('div', {
          style: { position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(15,23,42,.35)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', paddingTop: 70 },
          onClick: event => { if (event.target === event.currentTarget) setOpen(false) },
        },
          h('div', { style: { width: 820, maxWidth: '94vw', maxHeight: '78vh', overflowY: 'auto', background: 'var(--dsw-alias-bg-layer-1, #fff)', border: `1px solid ${LINE}`, borderRadius: 12, boxShadow: '0 24px 70px rgba(0,0,0,.25)', padding: 12 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } },
              h('strong', { style: { fontSize: 13 } }, '待人工确认'),
              h('span', { style: { fontSize: 8.5, color: MUTED } }, '确认前不改动行情、事件或策略'),
              h('span', { style: { flex: 1 } }),
              h('button', { type: 'button', onClick: () => setOpen(false), style: { border: 0, background: 'transparent', cursor: 'pointer', fontSize: 16, color: MUTED } }, '×')),
            inbox ? h(WorldInbox, { t, inbox, onChange: load }) : h('div', { style: { fontSize: 9, color: MUTED } }, '读取中…')))
        : null)
    }

    function WorldInbox({ t, inbox, onChange }) {
      const [draft, setDraft] = useState({})
      const [note, setNote] = useState(null)
      const [seen, setSeen] = useState(8)
      const summary = inbox?.summary ?? { total: 0, byCategory: {} }
      const items = (inbox?.items ?? []).filter(item => item.status === 'pending')
      const scan = async () => {
        try { await postJson('world/inbox/scan', {}); await onChange() } catch (err) { setNote(String(err?.message ?? err)) }
      }
      const resolve = async (item, action) => {
        try {
          let payload = item.payload
          const raw = draft[item.id]
          if (raw) { try { payload = JSON.parse(raw) } catch { throw new Error('JSON 格式不对') } }
          await postJson('world/inbox/resolve', { id: item.id, action, payload })
          await onChange()
        } catch (err) { setNote(String(err?.message ?? err)) }
      }
      const labels = { quote: '行情缺口', industry: '行业板块', event: '事件/政策', scenario: '情景剧本', other: '其他' }
      const rows = items.slice(0, seen).map(item => h('details', { key: item.id, style: { border: `1px solid ${LINE}`, borderRadius: 7, padding: '6px 8px' } },
        h('summary', { style: { display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer', fontSize: 9.5 } },
          h('span', { style: { fontWeight: 600 } }, item.title),
          h('span', { style: { color: MUTED, fontSize: 8.5 } }, `${labels[item.category] ?? item.category} · ${item.trigger}`)),
        h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 8.5, color: MUTED, background: 'var(--dsw-alias-bg-layer-2)', padding: 6, borderRadius: 5 } }, item.prompt),
        h(Chip, { onClick: () => { void navigator.clipboard?.writeText(item.prompt); setNote('提示词已复制') }, style: { marginTop: 4 } }, '复制提示词'),
        h('textarea', { value: draft[item.id] ?? (item.payload ? JSON.stringify(item.payload, null, 2) : ''), onChange: event => setDraft(prev => ({ ...prev, [item.id]: event.target.value })), placeholder: '把模型返回的 JSON 粘贴到这里，确认后入库', rows: 3, style: { width: '100%', fontSize: 9, marginTop: 4 } }),
        h('div', { style: { display: 'flex', gap: 6, marginTop: 4 } },
          h(Chip, { onClick: () => { void resolve(item, 'confirm') } }, '确认并入库'),
          h(Chip, { onClick: () => { void resolve(item, 'reject') } }, '忽略'))))
      return h(CollapseSection, { title: '待人工确认', hint: '大模型/人工补的数据先进入收件箱，确认后才写进行情或事件' },
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 9 } },
          h('span', { style: { fontWeight: 600 } }, `待确认 ${summary.total}`),
          Object.entries(summary.byCategory ?? {}).filter(([, count]) => count).map(([id, count]) => h('span', { key: id, style: { border: `1px solid ${LINE}`, borderRadius: 999, padding: '1px 7px', color: MUTED } }, `${labels[id] ?? id} ${count}`)),
          h(Chip, { onClick: () => { void scan() } }, '扫描行情缺口'),
          note ? h('span', { style: { color: DOWN } }, note) : null),
        items.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 } },
          rows,
          items.length > seen ? h('div', { style: { marginTop: 2 } }, h(Chip, { onClick: () => setSeen(prev => prev + 8) }, `加载更多（${items.length - seen}）`)) : null) : h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 4 } }, '暂无待确认项。'),
        h('div', { style: { fontSize: 8, color: MUTED, marginTop: 4 } }, '触发：行情缺失自动扫描；事件/政策可定时或手动生成。确认前不改动任何行情与策略。'))
    }

    function AutoDrafts({ t, onChange }) {
      const [data, setData] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [seen, setSeen] = useState(6)
      const load = async () => {
        try {
          const response = await fetch(`${API}/world/actors`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) })
          if (!response.ok) throw new Error(`${response.status}`)
          setData(await response.json()); setError(null)
        } catch (err) { setError(String(err?.message ?? err)) }
      }
      useEffect(() => { void load() }, [])
      const post = async (path, body) => {
        setBusy(true)
        try {
          const response = await fetch(`${API}${path}`, { method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) })
          if (!response.ok) throw new Error(`${response.status}`)
          await load(); onChange?.()
        } catch (err) { setError(String(err?.message ?? err)) } finally { setBusy(false) }
      }
      const scan = async () => {
        setBusy(true)
        try {
          const response = await fetch(`${API}/world/actors/scan`, { method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: '{}', signal: AbortSignal.timeout(110000) })
          if (!response.ok) throw new Error(`${response.status}`)
          await load(); onChange?.()
        } catch (err) { setError(String(err?.message ?? err)) } finally { setBusy(false) }
      }
      const items = data?.items ?? []
      return h(CollapseSection, { title: '自动剧本草稿', hint: '公开新闻 → 模型/规则识别 → 自动确认 → 建档；人工可删除/否决' },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 } },
          h('span', { style: { fontSize: 9, color: MUTED } }, `待确认 ${data?.summary?.total ?? items.length} 条 · 政策 ${data?.summary?.policy ?? 0} · 人物 ${data?.summary?.actor ?? 0} · ${data?.summary?.llmReady ? '模型已启用' : '模型未启用（规则识别）'}`),
          h(Chip, { onClick: () => { void scan() }, disabled: busy }, busy ? '分析中…' : '立即分析新闻'),
          error ? h('span', { style: { fontSize: 9, color: DOWN } }, error) : null),
        items.length ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(320px,1fr))', gap: 6 } },
          items.slice(0, seen).map(item => h('div', { key: item.id, style: { border: `1px solid ${LINE}`, borderRadius: 7, padding: '7px 9px', background: 'var(--dsw-alias-bg-layer-2)' } },
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6 } },
              h('span', { style: { fontSize: 8.5, padding: '1px 4px', borderRadius: 3, background: item.kind === 'policy' ? '#7c5cff22' : '#2f81f722', color: item.kind === 'policy' ? '#8b6cff' : '#4c9aff' } }, item.kind === 'policy' ? '政策' : '人物'),
              h('span', { style: { fontSize: 11, fontWeight: 600 } }, item.actor),
              h('span', { style: { fontSize: 8.5, color: MUTED, marginLeft: 'auto' } }, `${item.origin === 'llm' ? 'AI' : '规则'} · ${Math.round((item.probability ?? 0) * 100)}% · 影响力 ${item.influence ?? '—'} · ${item.ttlHours ?? 24}h后自动`)),
            h('div', { style: { fontSize: 10, marginTop: 2 } }, `${item.action} · ${item.impact === 'bullish' ? '偏多' : item.impact === 'bearish' ? '偏空' : '中性'}`),
            h('div', { style: { fontSize: 9, color: MUTED, marginTop: 3, lineHeight: 1.45 } }, `${item.trigger}；失效：${item.invalidation}`),
            h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, `${item.source} · ${item.headline ?? ''}`),
            h('div', { style: { display: 'flex', gap: 6, marginTop: 5 } },
              h(Chip, { disabled: busy, onClick: () => { void post('/world/actors/confirm', { id: item.id }) } }, '确认建档'),
              h(Chip, { disabled: busy, onClick: () => { void post('/world/actors/discard', { id: item.id }) } }, '忽略')))),
          items.length > seen ? h('div', { style: { marginTop: 6 } }, h(Chip, { onClick: () => setSeen(prev => prev + 6) }, `加载更多（${items.length - seen}）`)) : null) : h('div', { style: { fontSize: 9.5, color: MUTED } }, '暂无草稿；点“立即分析新闻”拉取公开新闻做一次识别。'))
    }

    function InterventionPanel({ t, profile, onChange }) {
      const [draft, setDraft] = useState(profile?.override ?? { enabled: false, direction: 0, riskScale: 1, thresholdDelta: 0, blockOpen: false })
      const [busy, setBusy] = useState(false)
      useEffect(() => { setDraft(profile?.override ?? { enabled: false, direction: 0, riskScale: 1, thresholdDelta: 0, blockOpen: false }) }, [profile?.at])
      if (!profile) return null
      const loadCold = async () => {
        setColdBusy(true); setError(null)
        try {
          const from = new Date(`${coldFrom}T00:00:00`).getTime()
          const to = new Date(`${coldTo}T23:59:59`).getTime()
          const query = new URLSearchParams({ from: String(from), to: String(to), limit: '120' })
          if (coldType) query.set('type', coldType)
          const result = await readJson(`${API}/storage/cold/query?${query}`, 60000)
          setColdRows(result.rows ?? [])
          setNotice(`冷数据已加载：${result.rows?.length ?? 0} 条（扫描 ${result.scanned ?? 0} 条）`)
        } catch (err) { setError(String(err?.message ?? err)) } finally { setColdBusy(false) }
      }
      const save = async () => {
        setBusy(true)
        try { await postJson('world/override/save', draft); await onChange?.() } finally { setBusy(false) }
      }
      const field = (label, key, min, max, step, hint) => h('label', { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9, color: MUTED } },
        h('span', null, `${label}：${Number(draft[key] ?? 0).toFixed(2)}`),
        h('input', { type: 'range', min, max, step, value: draft[key] ?? 0, onChange: event => setDraft(prev => ({ ...prev, [key]: Number(event.target.value) })), style: { width: '100%' } }),
        h('span', { style: { fontSize: 8 } }, hint))
      return h(Section, { title: '运行台干预', hint: '自动为主，人可随时加方向扰动/风险倍率；保存后下一 tick 生效' },
        h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', fontSize: 9 } },
          h('label', { style: { display: 'flex', gap: 4, alignItems: 'center' } }, h('input', { type: 'checkbox', checked: Boolean(draft.enabled), onChange: event => setDraft(prev => ({ ...prev, enabled: event.target.checked })) }), '启用人工扰动'),
          h('label', { style: { display: 'flex', gap: 4, alignItems: 'center' } }, h('input', { type: 'checkbox', checked: Boolean(draft.blockOpen), onChange: event => setDraft(prev => ({ ...prev, blockOpen: event.target.checked })) }), '禁止新开仓'),
          h('span', { style: { color: MUTED } }, `当前模式 ${profile.mode === 'manual' ? '人工扰动' : '自动'} · 自动分 ${Number(profile.autoScore).toFixed(2)} · 可靠度 ${Number(profile.reliability).toFixed(2)}`)),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 8, marginTop: 6 } },
          field('方向扰动', 'direction', -1, 1, 0.05, '负=偏空，正=偏多'),
          field('风险倍率', 'riskScale', 0.5, 1.5, 0.05, '乘在单笔风险预算上'),
          field('阈值偏移', 'thresholdDelta', -0.08, 0.08, 0.01, '负=更容易开仓')),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 } },
          h(Chip, { onClick: save, disabled: busy }, busy ? '保存中…' : '保存干预'),
          h('span', { style: { fontSize: 8.5, color: MUTED } }, `生效：风险 ×${Number(profile.riskScale).toFixed(2)} · 阈值 ${Number(profile.threshold).toFixed(3)} · 趋势权重 ${Number(profile.weights?.trend ?? 1).toFixed(2)}`)),
        h('ul', { style: { margin: '6px 0 0', paddingLeft: 14, fontSize: 8.5, color: MUTED, lineHeight: 1.7 } },
          (profile.rationale ?? []).map((line, index) => h('li', { key: index }, line))))
    }

    function treemapLayout(rows, width = 1000, height = 560) {
      const value = row => Math.sqrt(Math.max(0, Math.abs(Number(row.netFlow) || 0))) + 2
      const sorted = [...rows].sort((a, b) => value(b) - value(a))
      const out = []
      const walk = (items, x, y, w, h) => {
        if (!items.length) return
        if (items.length === 1) { out.push({ row: items[0], x, y, w, h }); return }
        const total = items.reduce((sum, row) => sum + value(row), 0)
        let acc = 0
        let split = 1
        for (let i = 0; i < items.length - 1; i += 1) {
          acc += value(items[i])
          if (acc >= total / 2) { split = i + 1; break }
        }
        const first = items.slice(0, split)
        const second = items.slice(split)
        const ratio = first.reduce((sum, row) => sum + value(row), 0) / total
        if (w >= h) {
          walk(first, x, y, w * ratio, h)
          walk(second, x + w * ratio, y, w * (1 - ratio), h)
        } else {
          walk(first, x, y, w, h * ratio)
          walk(second, x, y + h * ratio, w, h * (1 - ratio))
        }
      }
      walk(sorted, 0, 0, width, height)
      return out
    }

    function WorldCalendar({ data, t }) {
      const calendar = data?.calendar
      const linkage = data?.linkage
      if (!calendar) return null
      const market = (id, label) => {
        const row = calendar.byMarket?.[id] ?? { score: 0, rows: [] }
        const score = Number(row.score ?? 0)
        return h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '8px 10px' } },
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
            h('b', { style: { fontSize: 12 } }, label),
            h('span', { style: { fontSize: 11, fontWeight: 700, color: pctColor(score), fontVariantNumeric: 'tabular-nums' } }, `${score >= 0 ? '+' : ''}${score.toFixed(2)}`),
            h('span', { style: { fontSize: 8.5, color: MUTED } }, row.rows?.length ? row.rows.map(item => item.name).join(' · ') : '当前无活跃季节窗口')),
          h('div', { style: { height: 6, borderRadius: 4, marginTop: 6, background: 'var(--dsw-alias-bg-layer-2)', position: 'relative', overflow: 'hidden' } },
            h('div', { style: { position: 'absolute', left: score >= 0 ? '50%' : `${50 + score * 50}%`, width: `${Math.abs(score) * 50}%`, height: '100%', background: pctColor(score) } })),
          (row.rows ?? []).map(item => h('div', { key: item.name, style: { fontSize: 8.5, color: MUTED, marginTop: 4, lineHeight: 1.5 } }, `${item.name}：${item.note}`)))
      }
      const events = calendar.events ?? []
      return h(Section, { title: '季节规律与年度事件', hint: '先验概率，只做小幅倾斜；每年重复发生的事，提前知道比事后解释有用' },
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(240px,1fr))', gap: 8 } },
          market('us', '美股季节分'), market('cn', 'A股季节分'),
          h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '8px 10px' } },
            h('b', { style: { fontSize: 12 } }, '未来 60 天固定事件'),
            events.length ? events.map(event => h('div', { key: `${event.name}-${event.at}`, style: { fontSize: 8.5, color: MUTED, marginTop: 3 } },
              `${event.at} · ${event.name}（${event.inDays} 天）· ${event.note}`)) : h('div', { style: { fontSize: 8.5, color: MUTED } }, '近期无固定事件'))),
        h('div', { style: { marginTop: 8, border: `1px solid ${LINE}`, borderRadius: 8, padding: '8px 10px' } },
          h('div', { style: { display: 'flex', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' } },
            h('b', { style: { fontSize: 12 } }, '美股 ↔ A股联动'),
            h('span', { style: { fontSize: 8.5, color: MUTED } }, `来源 ${linkage?.source ?? '—'} · 样本 ${linkage?.samples ?? 0} · 置信 ${Math.round(Number(linkage?.confidence ?? 0) * 100)}%`),
            linkage?.risk ? h('span', { style: { fontSize: 9, color: linkage.risk > 0 ? DOWN : UP, fontWeight: 600 } }, `联动风险 ${linkage.risk > 0 ? '+' : ''}${linkage.risk}`) : null),
          h('div', { style: { fontSize: 9, color: INK, marginTop: 4, lineHeight: 1.7 } }, linkage?.text ?? '联动数据读取中…'),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 6, marginTop: 6 } },
            [['同日相关', linkage?.sameDayCorr], ['A涨→美涨', linkage?.aUpToUsUp == null ? '—' : `${linkage.aUpToUsUp}%`], ['美跌→A跌', linkage?.usDownToADown == null ? '—' : `${linkage.usDownToADown}%`], ['A股β', linkage?.beta]].map(([label, value]) =>
              h('div', { key: label, style: { fontSize: 8.5, color: MUTED } }, `${label} `, h('b', { style: { color: INK, fontVariantNumeric: 'tabular-nums' } }, String(value ?? '—')))))),
        h('div', { style: { fontSize: 8, color: MUTED, lineHeight: 1.6, marginTop: 4 } },
          '读法：季节分只是先验，不覆盖当天价格；联动风险会缩小新开仓预算，但不改已有持仓止损。美元走强、长债收益率上行时，A股与高估值成长更脆弱。'))
    }

    function WorldBlockBeats({ data, t }) {
      if (!data) return null
      const sentiment = data.sentiment
      const etf = data.etf
      const stable = data.stablecoin
      const flow = Array.isArray(data.flow) ? data.flow.slice(0, 3) : []
      const money = value => value == null ? '—' : `${(Number(value) / 1e9).toFixed(2)}B`
      const flowText = row => `${row.symbol} ${row.netflow == null ? '—' : `+${(Number(row.netflow) / 1e6).toFixed(2)}M`}`
      return h(Section, { title: '律动 BlockBeats', hint: '加密情绪、ETF、稳定币与链上净流入；5 分钟缓存，只做环境观察' },
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(140px, 1fr))', gap: 8 } },
          h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px' } },
            h('div', { style: { fontSize: 8, color: MUTED } }, '市场情绪'),
            h('div', { style: { fontSize: 13, fontWeight: 700, marginTop: 2 } }, sentiment ? `买 ${sentiment.buy} / 持 ${sentiment.hold} / 卖 ${sentiment.sell}` : '未知'),
            h('div', { style: { fontSize: 8, color: MUTED, marginTop: 2 } }, sentiment?.at ? `更新 ${String(sentiment.at).slice(0, 10)}${Date.now() - new Date(sentiment.at).getTime() > 7 * 86400000 ? ' · 数据偏旧' : ''}` : '数据暂不可用')),
          h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px' } },
            h('div', { style: { fontSize: 8, color: MUTED } }, 'BTC ETF 净流入'),
            h('div', { style: { fontSize: 13, fontWeight: 700, marginTop: 2, color: etf?.today == null ? INK : etf.today >= 0 ? UP : DOWN } }, etf?.today == null ? '—' : `${etf.today >= 0 ? '+' : ''}${Number(etf.today).toFixed(1)}M`),
            h('div', { style: { fontSize: 8, color: MUTED, marginTop: 2 } }, etf?.total == null ? '累计 —' : `累计 ${(Number(etf.total) / 1000).toFixed(2)}B · ${etf.at ?? ''}`)),
          h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px' } },
            h('div', { style: { fontSize: 8, color: MUTED } }, 'USDT+USDC 市值'),
            h('div', { style: { fontSize: 13, fontWeight: 700, marginTop: 2 } }, stable?.total == null ? '—' : money(stable.total)),
            h('div', { style: { fontSize: 8, color: MUTED, marginTop: 2 } }, stable ? `USDT ${money(stable.usdt)} · USDC ${money(stable.usdc)}` : '数据暂不可用')),
          h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px' } },
            h('div', { style: { fontSize: 8, color: MUTED } }, 'Solana 链上净流入'),
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 3, fontSize: 9 } }, flow.length ? flow.map(row => h('span', { key: row.symbol, style: { color: UP } }, flowText(row))) : h('span', { style: { color: MUTED } }, '暂无数据')))),
        h('div', { style: { fontSize: 8, color: MUTED, marginTop: 4 } }, '来源：律动 BlockBeats 开放接口（免费 key 本地保存）；情绪按有效状态计数，不单独构成买卖信号。'))
    }

    function WorldNews({ news, t }) {
      const rows = Array.isArray(news) ? news : []
      return h(Section, { title: '金十 + 律动快讯', hint: '事实流，只做事件观察；红色为重要快讯，不直接当买卖信号' },
        rows.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          rows.slice(0, 12).map(row => h('div', { key: row.id || `${row.at}-${row.content.slice(0, 8)}`, style: { display: 'grid', gridTemplateColumns: '58px 1fr', gap: 8, borderBottom: `1px solid ${LINE}`, padding: '4px 0' } },
            h('span', { style: { fontSize: 8, color: MUTED, fontVariantNumeric: 'tabular-nums' } }, row.at ? new Date(row.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '—'),
            h('div', {},
              h('div', { style: { fontSize: 8, color: row.source === 'blockbeats' ? BRAND : MUTED, marginBottom: 1 } }, row.source === 'blockbeats' ? '律动' : '金十'),
              h('div', { style: { fontSize: 9.5, color: row.important ? DOWN : INK, lineHeight: 1.55 } }, row.content),
              row.link ? h('a', { href: row.link, target: '_blank', rel: 'noreferrer', style: { fontSize: 8, color: BRAND } }, '原文') : null)))) : h('div', { style: { fontSize: 9, color: MUTED } }, '暂无快讯（金十接口暂不可用或限流）'),
        h('div', { style: { fontSize: 8, color: MUTED, marginTop: 4 } }, '来源：金十数据 + 律动 BlockBeats，5 分钟缓存；按时间倒序。'))
    }

    function StrategyLibrary({ t }) {
      const [data, setData] = useState(null)
      const [traces, setTraces] = useState([])
      const [busy, setBusy] = useState(false)
      const load = useCallback(async () => {
        try {
          const [world, trace] = await Promise.all([readJson(`${API}/world`), readJson(`${API}/world/strategy/traces`)])
          setData(world)
          setTraces(Array.isArray(trace) ? trace : [])
        } catch { /* keep previous */ }
      }, [])
      useEffect(() => { void load(); const timer = setInterval(() => { void load() }, 60000); return () => clearInterval(timer) }, [load])
      const registry = data?.strategies
      if (!registry) return null
      const weights = registry.weights ?? {}
      const tuning = registry.tuning ?? {}
      const rows = Object.entries(weights).sort((a, b) => b[1] - a[1])
      const saveTrace = async () => {
        setBusy(true)
        try { await postJson('world/strategy/trace', { reason: '手动保存当前参数与计划' }); await load() } finally { setBusy(false) }
      }
      const rollback = async id => {
        setBusy(true)
        try { await postJson('world/strategy/rollback', { id }); await load() } finally { setBusy(false) }
      }
      return h(Section, { title: '训练验证组合库', hint: '只展示真实模拟训练过的组合；权重与止损止盈来自训练反馈，样本不足不写入' },
        h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 9, color: MUTED, alignItems: 'center' } },
          h('span', null, `止损 ${Number(tuning.stopMultiple ?? 1.35).toFixed(2)}×ATR`),
          h('span', null, `止盈 ${Number(tuning.targetMultiple ?? 2.1).toFixed(2)}×ATR`),
          h('span', null, `已归档 ${registry.library?.length ?? 0} 个高盈利组合`),
          h('span', { style: { marginLeft: 'auto' } }, h(Chip, { onClick: saveTrace, disabled: busy }, busy ? '处理中…' : '保存当前轨迹'))),
        rows.length ? h('div', { style: { display: 'grid', gap: 4, marginTop: 7 } },
          rows.map(([id, value]) => h('div', { key: id, style: { display: 'grid', gridTemplateColumns: '110px 1fr 52px', gap: 8, alignItems: 'center', fontSize: 9 } },
            h('span', { style: { fontWeight: 600 } }, id),
            h('div', { style: { height: 8, background: 'var(--dsw-alias-bg-layer-2)', borderRadius: 4, position: 'relative' } },
              h('div', { style: { position: 'absolute', left: '50%', width: `${Math.min(50, Math.abs(Number(value) - 1) * 100)}%`, height: '100%', background: Number(value) >= 1 ? UP : DOWN, transform: Number(value) >= 1 ? 'none' : 'translateX(-100%)' } })),
            h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, `×${Number(value).toFixed(2)}`)))) : h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 5 } }, '训练样本还不足以改写权重；至少 10 笔同策略贡献归因才会小步调整。'),
        (registry.library ?? []).length ? h('div', { style: { display: 'grid', gap: 5, marginTop: 8 } },
          registry.library.slice(0, 5).map(item => h('div', { key: item.id, style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '7px 9px' } },
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
              h('b', { style: { fontSize: 10.5 } }, item.name),
              h('span', { style: { fontSize: 8.5, color: MUTED } }, `${item.sample} 笔 · 胜率 ${item.winRate ?? '—'}% · 盈亏比 ${item.profitFactor ?? '—'}`),
              h('span', { style: { fontSize: 8.5, color: pctColor(item.stats?.pnl) } }, `净盈亏 ${item.stats?.pnl ?? '—'}`)),
            h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 3, lineHeight: 1.6 } }, item.summary),
            h('div', { style: { fontSize: 8, color: MUTED, marginTop: 3 } },
              `条件：${Object.entries(item.conditions?.regimes ?? {}).map(([key, count]) => `${key}×${count}`).join(' / ')} · 季节分 ${item.conditions?.calendar ?? '—'} · 联动相关 ${item.conditions?.linkageCorr ?? '—'}`)))) : null,
        h('div', { style: { marginTop: 10, borderTop: `1px dashed ${LINE}`, paddingTop: 8 } },
          h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
            h('b', { style: { fontSize: 11 } }, '策略轨迹与回退'),
            h('span', { style: { fontSize: 8.5, color: MUTED } }, '每次自动调参、手动保存都会留一份权重/止损止盈/当时计划；回退会恢复参数，不删除历史')),
          traces.length ? h('div', { style: { display: 'grid', gap: 4, marginTop: 6 } },
            traces.slice(0, 8).map(trace => h('div', { key: trace.id, style: { display: 'grid', gridTemplateColumns: '126px 1fr 92px 52px', gap: 7, alignItems: 'center', border: `1px solid ${LINE}`, borderRadius: 7, padding: '5px 7px', fontSize: 8.5 } },
              h('span', { style: { color: MUTED, fontVariantNumeric: 'tabular-nums' } }, new Date(trace.at).toLocaleString('zh-CN', { hour12: false })),
              h('span', { style: { color: INK } }, trace.reason, h('span', { style: { color: MUTED } }, ` · 权重 ${Object.keys(trace.weights ?? {}).length} · 计划 ${trace.plans?.length ?? 0}`)),
              h('span', { style: { color: MUTED } }, `止损 ${Number(trace.tuning?.stopMultiple ?? 1.35).toFixed(2)} / 止盈 ${Number(trace.tuning?.targetMultiple ?? 2.1).toFixed(2)}`),
              h(Chip, { onClick: () => rollback(trace.id), disabled: busy }, '回退')))) : h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 5 } }, '还没有轨迹；训练自动调参或点“保存当前轨迹”后出现。'),
          h('div', { style: { fontSize: 8, color: MUTED, lineHeight: 1.6, marginTop: 5 } }, '轨迹同时记录当时的世界分、季节分、联动相关和最多 20 条开盘计划（标的/净分/方向/止损/止盈/前三策略），用于复盘为什么选这套参数。')))
    }

    function WorldPanel({ t }) {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [pick, setPick] = useState(null)
      const [busy, setBusy] = useState(false)
      const load = useCallback(async (force = false) => {
        setBusy(true)
        try {
          const next = await readJson(`${API}/world-live${force ? '?force=1' : ''}`)
          setData(next)
          setError(null)
          readJson(`${API}/world-live/sectors`).then(part => setData(prev => prev ? { ...prev, sectors: part.sectors ?? [] } : prev)).catch(() => {})
        } catch (err) {
          setError(String(err?.message ?? err))
        } finally {
          setBusy(false)
        }
      }, [])
      useEffect(() => {
        const onFocus = event => {
          const target = event?.detail?.focus === 'drafts' ? 'd01-world-drafts' : event?.detail?.focus === 'inbox' ? 'd01-world-inbox' : null
          if (target) setTimeout(() => document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120)
        }
        window.addEventListener('d01:focus', onFocus)
        return () => window.removeEventListener('d01:focus', onFocus)
      }, [])
      useEffect(() => {
        void load()
        const timer = setInterval(() => { void load() }, 30000)
        return () => clearInterval(timer)
      }, [load])

      if (!data) {
        return h(Section, { title: '全球态势', hint: '世界 → 资金 → 产业 → 标的' },
          h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 240, border: `1px dashed ${LINE}`, borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)' } },
            h('div', { style: { width: 22, height: 22, borderRadius: '50%', border: `2px solid ${LINE}`, borderTopColor: BRAND, animation: 'd01-world-spin 1s linear infinite' } }),
            h('div', { style: { fontSize: 11, fontWeight: 600, color: error ? DOWN : INK } }, error ? `读取失败：${error}` : '正在读取全球行情与本地快照…'),
            h('div', { style: { fontSize: 9, color: MUTED } }, '东财 → 腾讯 → 新浪，多源降级；首次约 10–20 秒，缺失保持未知，不补假值。'),
            error ? h(Chip, { onClick: () => { void load(true) } }, '重试') : null,
            h('style', null, '@keyframes d01-world-spin{to{transform:rotate(360deg)}}')))
      }

      const dialColor = value => (value == null ? MUTED : value > 0.15 ? UP : value < -0.15 ? DOWN : WARN)
      const heatColor = heat => {
        const alpha = (0.18 + Math.min(0.62, Math.abs(heat) * 0.62)).toFixed(3)
        return heat >= 0 ? `rgba(229,72,77,${alpha})` : `rgba(48,164,108,${alpha})`
      }
      const assets = data.assets ?? []
      // ── 热力图 v2：只按 国家/地区 + 行业/板块 聚合，不再逐个列标的 ──
      // 数据来自 /world-live 的 assets（含 region/group/weight/pct）与
      // /world-live/sectors（东财行业板块，含 up/down/netFlow）。没有明细的
      // 不补假值；点击聚合块看涨跌/广度/龙头，龙头最多 4 个，不铺全市场。
      const dials = (data.dials ?? []).map(dial => h('div', {
        key: dial.id,
        style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '6px 8px', background: 'var(--dsw-alias-bg-layer-1)' },
      },
      h('div', { style: { fontSize: 9, color: MUTED } }, dial.label),
      h('div', { style: { fontSize: 14, fontWeight: 600, color: dialColor(dial.value) } }, dial.value == null ? '未知' : Number(dial.value).toFixed(2)),
      h('div', { style: { fontSize: 8, color: MUTED, marginTop: 2, lineHeight: 1.5 } }, dial.note)))
      const regionMeta = region => ({
        '中国': ['中国', '中国（A股/港股）'],
        '美洲': ['美国/加拿大', '美洲'],
        '欧洲': ['欧洲', '德国/英国/法国等'],
        '亚太': ['亚太', '日本/韩国/澳洲等'],
        '加密': ['加密市场', '全球（加密）'],
      }[region] ?? [region || '其他', region || '其他'])
      const summarize = (rows, id, kind, name, region, group, country) => {
        let wsum = 0
        let psum = 0
        let up = 0
        let down = 0
        const leaders = []
        for (const a of rows) {
          const w = Math.max(0.5, Number(a.weight) || 1)
          const pct = Number(a.pct)
          if (Number.isFinite(pct)) {
            wsum += w
            psum += pct * w
            if (pct > 0) up += 1
            else if (pct < 0) down += 1
          }
          leaders.push({ key: a.key, name: a.name, pct: Number.isFinite(pct) ? pct : null })
        }
        leaders.sort((a, b) => Math.abs(b.pct ?? 0) - Math.abs(a.pct ?? 0))
        const pct = wsum ? Number((psum / wsum).toFixed(2)) : null
        return {
          id, kind, name, region, group, country: country ?? regionMeta(region)[1],
          count: rows.length, pct, up, down, breadth: up + down ? up / (up + down) : null,
          leaders: leaders.slice(0, 4), heat: pct == null ? null : Math.max(-1, Math.min(1, pct / 2.5)),
        }
      }
      const byRegion = assets.reduce((acc, a) => { const r = a.region || '其他'; (acc[r] ??= []).push(a); return acc }, {})
      const regionTiles = Object.entries(byRegion).map(([region, rows]) => {
        const [name, country] = regionMeta(region)
        return { ...summarize(rows, 'region:' + region, 'region', name, region, null, country), label: name, sub: country }
      }).sort((a, b) => b.count - a.count)
      const byGroup = assets.reduce((acc, a) => { const r = a.region || '其他'; const g = a.group || '其他'; const k = r + '|' + g; (acc[k] ??= []).push(a); return acc }, {})
      const groupTiles = Object.entries(byGroup).map(([k, rows]) => {
        const [region, group] = k.split('|')
        const [rn, country] = regionMeta(region)
        return { ...summarize(rows, 'group:' + k, 'group', group, region, group, country), label: group, sub: rn }
      }).sort((a, b) => b.count - a.count).slice(0, 10)
      // 行业/板块聚合：即使东财行业接口不可用，也按资产的行业标签 + 国家/地区
      // 聚合（只展示行业 tile 与龙头前 4，不逐标的铺开）。有真实行业字段就优先用。
      const SECTOR_BY_KEY = {
        NVDA: '半导体', AMD: '半导体', AVGO: '半导体', TSM: '半导体', MU: '存储/半导体', INTC: '半导体',
        AAPL: '消费电子', MSFT: '软件与云', GOOGL: '互联网平台', META: '互联网平台', AMZN: '电商与云',
        TSLA: '新能源车', PLTR: '软件与AI', COIN: '加密金融', MSTR: '加密资产', HOOD: '互联网券商',
        ORCL: '软件与云', RKLB: '航天/卫星', SOXL: '半导体ETF', SOXS: '半导体ETF', SPY: '宽基指数', QQQ: '科技指数',
        XAU: '黄金', XAG: '白银', CL: '原油', NG: '天然气', '黄金': '黄金', '白银': '白银', '原油': '原油',
      }
      const sectorOf = (asset) => {
        const k = String(asset?.key ?? '').replace(/USDT$/i, '').toUpperCase()
        if (SECTOR_BY_KEY[k]) return SECTOR_BY_KEY[k]
        const g = String(asset?.group ?? '')
        if (asset?.region === '加密') return '加密资产'
        if (/指数/.test(g)) return '指数'
        if (/ETF/i.test(g)) return 'ETF'
        if (/A股/.test(g)) return 'A股个股'
        if (/美股/.test(g)) return '美股个股'
        return g || '其他'
      }
      const byIndustry = assets.reduce((acc, a) => {
        const region = a.region || '其他'
        const sector = sectorOf(a)
        const k = sector + '|' + region
        ;(acc[k] ??= []).push(a)
        return acc
      }, {})
      const industryTiles = Object.entries(byIndustry).map(([k, rows]) => {
        const [sector, region] = k.split('|')
        const [rn, country] = regionMeta(region)
        return { ...summarize(rows, 'industry:' + k, 'industry', `${sector} · ${rn}`, region, sector, country), label: sector, sub: rn }
      }).sort((a, b) => Math.abs(b.pct ?? 0) - Math.abs(a.pct ?? 0) || b.count - a.count).slice(0, 16)
      const sectorTiles = [...(data.sectors ?? [])].filter(row => row && row.name).map(row => {
        const pct = Number.isFinite(Number(row.pct)) ? Number(row.pct) : null
        const netFlow = Number.isFinite(Number(row.netFlow)) ? Number(row.netFlow) : null
        const up = Number(row.up) || 0
        const down = Number(row.down) || 0
        return {
          id: 'sector:' + row.code, kind: 'sector', name: row.name, region: '中国', country: '中国 · 行业板块',
          group: '行业板块', pct, netFlow, up, down, count: up + down,
          breadth: up + down ? up / (up + down) : null,
          heat: pct == null ? null : Math.max(-1, Math.min(1, pct / 2.5)), leaders: [],
        }
      }).sort((a, b) => Math.abs(b.netFlow ?? 0) - Math.abs(a.netFlow ?? 0)).slice(0, 18)
      const heatTiles = [...regionTiles, ...groupTiles, ...industryTiles, ...sectorTiles]
      const selected = pick ? heatTiles.find(tile => tile.id === pick) : null
      const tileStyle = (tile) => ({
        border: pick === tile.id ? `1px solid ${BRAND}` : '1px solid rgba(255,255,255,.65)',
        borderRadius: 7, cursor: 'pointer', padding: '6px 8px', overflow: 'hidden', textAlign: 'left',
        background: tile.pct == null ? 'var(--dsw-alias-bg-layer-1)' : heatColor(tile.heat ?? 0),
        color: tile.pct == null ? MUTED : '#fff', display: 'flex', flexDirection: 'column', gap: 2, minHeight: 62,
      })
      const tileInner = (tile, extra) => [
        h('span', { style: { fontSize: 10.5, fontWeight: 700, display: 'flex', gap: 4, alignItems: 'baseline', flexWrap: 'wrap' } },
          h('span', null, tile.name), h('span', { style: { fontSize: 8, fontWeight: 500, opacity: 0.82 } }, tile.country ?? '')),
        h('span', { style: { fontSize: 13, fontWeight: 750, fontVariantNumeric: 'tabular-nums' } }, tile.pct == null ? '未知' : fmtPct(tile.pct)),
        extra ?? null,
      ]
      const regionCards = regionTiles.map(tile => h('button', {
        key: tile.id, 'data-heatmap-tile': 'region', 'data-heatmap-id': tile.id,
        onClick: () => setPick(tile.id), title: `${tile.name} · ${tile.sub} · 涨 ${tile.up} / 跌 ${tile.down}`, style: tileStyle(tile),
      }, tileInner(tile, h('span', { style: { fontSize: 8.5, opacity: 0.86, lineHeight: 1.4 } },
        `涨 ${tile.up} · 跌 ${tile.down} · ${tile.count} 类资产${tile.leaders?.length ? ` · 龙头 ${tile.leaders.slice(0, 2).map(x => x.name).join('/')}` : ''}`))))
      const groupCards = groupTiles.map(tile => h('button', {
        key: tile.id, 'data-heatmap-tile': 'group', 'data-heatmap-id': tile.id,
        onClick: () => setPick(tile.id), title: `${tile.sub} · ${tile.label} · 涨 ${tile.up} / 跌 ${tile.down}`, style: tileStyle(tile),
      }, tileInner(tile, h('span', { style: { fontSize: 8.5, opacity: 0.86 } }, `${tile.sub} · 涨 ${tile.up}/跌 ${tile.down} · ${tile.count} 个`))))
      const industryCards = industryTiles.map(tile => h('button', {
        key: tile.id, 'data-heatmap-tile': 'industry', 'data-heatmap-id': tile.id,
        onClick: () => setPick(tile.id), title: `${tile.name} · ${tile.country} · 涨 ${tile.up}/跌 ${tile.down} · 龙头 ${tile.leaders.slice(0, 2).map(x => x.name).join('/')}`, style: tileStyle(tile),
      }, tileInner(tile, h('span', { style: { fontSize: 8.5, opacity: 0.86 } }, `涨 ${tile.up}/跌 ${tile.down} · ${tile.count} 个${tile.leaders?.length ? ` · 龙头 ${tile.leaders.slice(0, 2).map(x => x.name).join('/')}` : ''}`))))
      const detail = selected ? h(Section, { title: `${selected.name} · ${selected.country ?? selected.sub ?? '—'}`, hint: '聚合结果：不逐个列标的，龙头最多展示 4 个' },
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 6, fontSize: 9.5 } },
          h('div', {}, `涨跌（加权）：${selected.pct == null ? '未知' : fmtPct(selected.pct)}`),
          h('div', {}, `广度：${selected.breadth == null ? '—' : Math.round(selected.breadth * 100) + '% 上涨'}（涨 ${selected.up} / 跌 ${selected.down}）`),
          h('div', {}, `成分/板块数：${selected.count}`),
          selected.netFlow != null ? h('div', {}, `资金净流入：${fmtMoney(selected.netFlow)}`) : null,
          selected.kind === 'region' ? h('div', {}, `国家/地区：${selected.country ?? selected.name}`) : null,
        ),
        selected.leaders?.length ? h('div', { style: { fontSize: 9.5, marginTop: 7, color: INK } },
          h('span', { style: { color: MUTED } }, '龙头（仅前 4）：'),
          selected.leaders.map(row => h('span', { key: row.key, style: { marginLeft: 8, fontVariantNumeric: 'tabular-nums' } },
            `${row.name} ${row.pct == null ? '—' : fmtPct(row.pct)}`))) : null,
        h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 6, lineHeight: 1.65 } },
          '红色越深=加权涨幅越大，绿色越深=跌幅越大；没有报价的成分不按 0 处理。这里只展示国家/地区、行业/板块聚合与少量龙头，不铺全部标的；热度不构成买卖信号。')) : null
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 13, fontWeight: 600 } }, '全球态势'),
          h('span', { style: { fontSize: 9, color: MUTED } }, `世界分 ${data.world?.score == null ? '未知' : Number(data.world.score).toFixed(2)} · ${data.world?.label ?? ''}`),
          data.session ? h('span', { style: { fontSize: 9, color: WARN, border: `1px solid ${LINE}`, borderRadius: 7, padding: '1px 6px' } }, `${data.session.label} · 阈值×${data.session.thresholdMult} · 风险×${data.session.riskMult}`) : null,
          h('span', { style: { fontSize: 9, color: MUTED } }, `${data.totals?.assets ?? 0} 个资产 · 更新 ${new Date(data.at).toLocaleTimeString('zh-CN')}`),
          h('div', { style: { marginLeft: 'auto' } }, h(Chip, { onClick: () => { void load(true) } }, busy ? '刷新中…' : '刷新'))),
        h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.7 } }, data.explanation),
        error ? h('div', { style: { fontSize: 9, color: DOWN } }, `刷新失败，显示上次数据：${error}`) : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(110px,1fr))', gap: 6 } }, dials),
        data.flow ? h('div', { style: { fontSize: 9, color: MUTED, border: `1px solid ${LINE}`, borderRadius: 8, padding: '5px 8px' } }, `资金博弈：${data.flow.side} · 分数 ${data.flow.score ?? '—'} · 成交额推断 ${data.flow.bigMoney ?? '—'}% · 宽度 ${data.flow.breadth == null ? '—' : Math.round(data.flow.breadth * 100) + '%'} · 狙击风险 ${data.flow.sniperRisk ?? '—'}。${data.flow.note}`) : null,
        data.flow?.evidence?.map(row => h('div', { key: row.id, style: { fontSize: 10, color: MUTED } },
          `${row.label} · ${row.kind === 'observed' ? '观测' : row.kind === 'inferred' ? '推断' : '未知'} · ${row.values?.map(v => `${v.key} ${v.cvd ?? v.value} ${v.source ?? ''}`).join(' / ') || row.value || (row.value === 0 ? '0' : '未知')} ${row.unit ?? ''}`)),
        h(Section, { title: '底部四灯', hint: '估值 / 政策 / 流动性 / 投降：亮几盏决定观察、试仓还是加仓' },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 6 } },
            ((data.bottom?.lights) ?? []).map(light => h('div', { key: light.id, style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '6px 8px' } },
              h('div', { style: { fontSize: 9, color: MUTED } }, light.label),
              h('div', { style: { fontSize: 12, fontWeight: 600, color: light.value == null ? MUTED : light.value > 0 ? UP : DOWN } }, light.value == null ? '未知' : light.value > 0 ? '亮' : '暗'),
              h('div', { style: { fontSize: 8, color: MUTED, marginTop: 2 } }, light.note)))),
          h('div', { style: { fontSize: 9, color: MUTED, marginTop: 6 } },
            `确认：${data.bottom?.label ?? '未确认'} · 已知灯均值 ${data.bottom?.score == null ? '—' : Number(data.bottom.score).toFixed(2)}；估值灯未接入前不冒充底部。`)),
        h(WorldCalendar, { data, t }),
        h(WorldBlockBeats, { data: data.blockbeats, t }),
        h(WorldNews, { news: data.news, t }),
        h(InterventionPanel, { t, profile: data.profile, onChange: load }),
        data.scenarios?.calibration?.sample ? h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: -2 } },
          `已对账 ${data.scenarios.calibration.sample} 条 · Brier ${data.scenarios.calibration.brier}（越低越好）· 命中率 ${Math.round((data.scenarios.calibration.accuracy ?? 0) * 100)}%`) : null,
        h(Section, { title: '中长线展望', hint: '先定战略方向，再用短线风险触发；缺失特征显示未知' },
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 6 } },
            [data.outlook?.short, data.outlook?.long].filter(Boolean).map((item, index) => h('div', { key: index, style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '8px 10px' } },
              h('div', { style: { fontSize: 9, color: MUTED } }, item.horizon),
              h('div', { style: { fontSize: 15, fontWeight: 700, color: item.direction === '偏空' ? DOWN : item.direction === '偏多' ? UP : INK } }, item.direction),
              h('div', { style: { fontSize: 8.5, color: MUTED, marginTop: 3, lineHeight: 1.5 } }, `特征覆盖 ${Math.round((item.coverage ?? 0) * 100)}% · 标普同期方向验证 ${item.validation?.sample ?? 0} 次 · 命中率 ${item.validation?.accuracy == null ? '未知' : Math.round(item.validation.accuracy * 100) + '%'} · ${item.basis}`))),
            h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '8px 10px' } },
              h('div', { style: { fontSize: 9, color: MUTED } }, '什么时候算看错'),
              h('ul', { style: { margin: '3px 0 0', paddingLeft: 14, fontSize: 8.5, color: MUTED, lineHeight: 1.6 } },
                (data.outlook?.invalidation ?? []).map((line, index) => h('li', { key: index }, line)))))) ,
        h('div', { id: 'd01-world-inbox' }, h(WorldInbox, { t, inbox: data.inbox, onChange: load })),
        h(WorldScenarios, { items: data.scenarios?.items ?? [], calibration: data.scenarios?.calibration, learning: data.scenarios?.learning, eventShock: data.eventShock, t, onChange: load }),
        h('div', { id: 'd01-world-drafts' }, h(AutoDrafts, { t, onChange: load })),
        h(Section, { title: '全球板块热力图', hint: '只按国家/地区 + 行业/板块聚合，不逐个列标的；颜色=加权涨跌，面积/资金=成交/净流入强度；点板块看广度与龙头' },
          h('div', { style: { fontSize: 9.5, fontWeight: 650, color: MUTED, marginBottom: 4 } }, '国家 / 地区（按资产数量与加权涨跌）'),
          h('div', { 'data-heatmap-regions': 'true', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(168px,1fr))', gap: 6 } }, regionCards),
          h('div', { style: { fontSize: 9.5, fontWeight: 650, color: MUTED, margin: '10px 0 4px' } }, '国家/地区 × 板块（指数、个股、主流币等）'),
          h('div', { 'data-heatmap-groups': 'true', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 6 } }, groupCards),
          h('div', { style: { fontSize: 9.5, fontWeight: 650, color: MUTED, margin: '10px 0 4px' } }, '行业 / 板块（按行业标签 + 国家/地区聚合；龙头最多 2 个；不逐标的铺开）'),
          industryTiles.length
            ? h('div', { 'data-heatmap-industries': 'true', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 6 } }, industryCards)
            : h('div', { style: { fontSize: 9, color: MUTED } }, '行业标签聚合暂不可用。'),
          h('div', { style: { fontSize: 9.5, fontWeight: 650, color: MUTED, margin: '10px 0 4px' } }, '东财行业板块 · 中国（按资金净流入强度，前 18；只聚合不列个股）'),
          sectorTiles.length
            ? h('div', { 'data-heatmap-sectors': 'true', style: { position: 'relative', width: '100%', height: 560, background: '#fff', borderRadius: 8, overflow: 'hidden' } },
              treemapLayout(sectorTiles).map(({ row, x, y, w, h: tileH }) => h('button', {
                key: row.id, type: 'button', 'data-heatmap-tile': 'sector', 'data-heatmap-id': row.id,
                title: `${row.name} · 中国行业 · ${fmtPct(row.pct)} · 涨 ${row.up}/跌 ${row.down} · 净流入 ${fmtMoney(row.netFlow)}`,
                onClick: () => setPick(row.id),
                style: {
                  position: 'absolute', left: `calc(${(x / 10).toFixed(3)}% + 1px)`, top: `calc(${(y / 5.6).toFixed(3)}% + 1px)`, width: `calc(${(w / 10).toFixed(3)}% - 2px)`, height: `calc(${(tileH / 5.6).toFixed(3)}% - 2px)`,
                  padding: 4, boxSizing: 'border-box', border: pick === row.id ? `1px solid ${BRAND}` : '1px solid rgba(255,255,255,.78)', borderRadius: 5, overflow: 'hidden', cursor: 'pointer', textAlign: 'left',
                  background: row.pct == null ? 'var(--dsw-alias-bg-layer-2)' : row.pct > 0 ? 'rgba(229,72,77,.20)' : row.pct < 0 ? 'rgba(48,164,108,.20)' : 'var(--dsw-alias-bg-layer-2)',
                },
              },
              h('div', { style: { fontSize: 9.5, fontWeight: 650, lineHeight: 1.15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.name),
              h('div', { style: { fontSize: 11, fontWeight: 750, color: pctColor(row.pct), fontVariantNumeric: 'tabular-nums' } }, fmtPct(row.pct)),
              h('div', { style: { fontSize: 8, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `中国 · 净流入 ${fmtMoney(row.netFlow)} · ${row.up}↑/${row.down}↓`))))
            : h('div', { style: { fontSize: 9, color: MUTED } }, '东财行业板块源当前不可用（返回 0 条）；不会用假数据填充。上方“行业/板块”仍按资产行业标签聚合。')),
        (() => {
          const rows = (data.sectors ?? []).filter(row => Number.isFinite(Number(row.netFlow)))
          if (!rows.length) return null
          const inflow = rows.filter(row => row.netFlow > 0).reduce((sum, row) => sum + row.netFlow, 0)
          const outflow = rows.filter(row => row.netFlow < 0).reduce((sum, row) => sum + row.netFlow, 0)
          const topIn = [...rows].sort((a, b) => b.netFlow - a.netFlow).slice(0, 5)
          const topOut = [...rows].sort((a, b) => a.netFlow - b.netFlow).slice(0, 5)
          const strength = Math.abs(inflow + outflow) > 5e9 ? '强' : Math.abs(inflow + outflow) > 1e9 ? '中' : '弱'
          return h(Section, { title: '板块资金合力', hint: '净流入总额−净流出总额；正值说明资金在板块间净进攻，负值说明净撤退' },
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 6 } },
              h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '6px 8px' } }, h('div', { style: { fontSize: 8.5, color: MUTED } }, '净流入板块'), h('div', { style: { fontSize: 14, fontWeight: 700, color: UP } }, `${rows.filter(row => row.netFlow > 0).length} 个`), h('div', { style: { fontSize: 8, color: MUTED } }, fmtMoney(inflow))),
              h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '6px 8px' } }, h('div', { style: { fontSize: 8.5, color: MUTED } }, '净流出板块'), h('div', { style: { fontSize: 14, fontWeight: 700, color: DOWN } }, `${rows.filter(row => row.netFlow < 0).length} 个`), h('div', { style: { fontSize: 8, color: MUTED } }, fmtMoney(outflow))),
              h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '6px 8px' } }, h('div', { style: { fontSize: 8.5, color: MUTED } }, '合力'), h('div', { style: { fontSize: 14, fontWeight: 700, color: pctColor(inflow + outflow) } }, fmtMoney(inflow + outflow)), h('div', { style: { fontSize: 8, color: MUTED } }, `${strength}度`))),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 8, marginTop: 6 } },
              h('div', {}, h('div', { style: { fontSize: 8.5, color: UP, marginBottom: 3 } }, '资金净流入前五'), topIn.map(row => h('div', { key: row.code, style: { display: 'flex', justifyContent: 'space-between', fontSize: 8.5, padding: '2px 0', borderBottom: `1px solid ${LINE}` } }, h('span', {}, row.name), h('b', { style: { color: UP, fontVariantNumeric: 'tabular-nums' } }, fmtMoney(row.netFlow))))),
              h('div', {}, h('div', { style: { fontSize: 8.5, color: DOWN, marginBottom: 3 } }, '资金净流出前五'), topOut.map(row => h('div', { key: row.code, style: { display: 'flex', justifyContent: 'space-between', fontSize: 8.5, padding: '2px 0', borderBottom: `1px solid ${LINE}` } }, h('span', {}, row.name), h('b', { style: { color: DOWN, fontVariantNumeric: 'tabular-nums' } }, fmtMoney(row.netFlow)))))))
        })(),
        h('div', { style: { fontSize: 8, color: MUTED } },
          `缺失：${(data.missing ?? []).length ? data.missing.join('、') : '无'} · 数据源：东财/腾讯/新浪/币安/金十${data.source?.providers ? `（本次 东财 ${data.source.providers.eastmoney} / 腾讯 ${data.source.providers.tencent} / 新浪 ${data.source.providers.sina} / 币安 ${data.source.providers.binance ?? 0} / 金十 ${data.source.providers.jin10 ?? 0}）` : ''}${data.source?.error ? ` · ${data.source.error}` : ''}`),
        detail,
        h('div', { style: { fontSize: 8, color: MUTED, lineHeight: 1.6 } },
          '读法：先看一片红/绿还是结构性分化，再看资金从哪流向哪；政策/人物/笔记三个拨盘尚未接入，先显示未知，不参与世界分。'))
    }

    // 1.0.113: auto-training used to say "候选出现做多/做空才会开仓" without
    // showing any candidates. Render the same evaluated signals the shadow tick
    // uses (final ensemble direction / conviction / regime / align info) and,
    // when there are none, the near-threshold watchers + last shadow tick time.
    function TrainingCandidates({ state, train }) {
      const snap = state?.snapshot ?? {}
      const raw = Array.isArray(snap.instruments) ? snap.instruments : []
      const items = raw.filter(item => item.kind !== 'index' && item.market !== 'cn').map(item => {
        const dir = item.signal?.direction
        const ta = item.trendAlign ?? null
        const ens = item.ensemble ?? item.signal?.ensemble ?? null
        return {
          key: item.key, label: item.label ?? item.key, regime: item.regime?.id ?? item.regime?.zh ?? '—',
          direction: ['long', 'short'].includes(dir) ? dir : 'flat',
          conviction: Number(item.signal?.conviction ?? 0) || 0,
          price: item.price, ta,
          reason: String(ens?.reason ?? item.signal?.reason ?? ta?.reason ?? '—'),
        }
      })
      const long = items.filter(i => i.direction === 'long')
      const short = items.filter(i => i.direction === 'short')
      const flat = items.filter(i => i.direction === 'flat')
      const candidates = [...long, ...short].sort((a, b) => b.conviction - a.conviction)
      const near = flat.filter(i => i.conviction >= 0.18).sort((a, b) => b.conviction - a.conviction)
      const tickAt = train?.lastShadowTickAt ?? snap.shadowTick?.lastAt ?? null
      const snapAt = snap.ts ?? snap.asOf ?? train?.lastSnapshotAt ?? null
      const timeText = value => {
        const n = typeof value === 'number' ? value : Date.parse(String(value ?? ''))
        return Number.isFinite(n) && n > 0 ? new Date(n).toLocaleTimeString('zh-CN', { hour12: false }) : '尚未运行'
      }
      return h('div', { 'data-training-candidates': 'true' },
        h(Section, { title: '候选开仓（训练盘）', hint: '训练盘与实盘共用同一份模型/信号；候选方向还要通过同一套闸门、风控与仓位约束才会成交' },
        h('div', { 'data-training-candidate-summary': 'true', style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', fontSize: 9.2, color: MUTED, lineHeight: 1.6 } },
          h('span', { style: { color: INK, fontWeight: 650 } }, `已评估 ${items.length} 个标的`),
          h('span', { style: { color: UP, fontWeight: 650 } }, `做多 ${long.length}`),
          h('span', { style: { color: DOWN, fontWeight: 650 } }, `做空 ${short.length}`),
          h('span', null, `观望 ${flat.length}`),
          h('span', { 'data-training-candidate-tick': 'true', style: { color: tickAt ? MUTED : WARN } }, `上次训练盘 tick：${timeText(tickAt)}`),
          h('span', { style: { color: MUTED } }, `盘面快照：${timeText(snapAt)}`),
          snap.assetPriority?.top?.length ? h('div', { 'data-asset-priority-note': 'true', style: { flexBasis: '100%', color: MUTED, lineHeight: 1.65 } },
            `开仓优先级（高→低）：${snap.assetPriority.top.slice(0, 6).map(x => `${x.key} ${x.score}(${x.tier})`).join(' > ')}。${snap.assetPriority.note ?? ''}`) : null),
        !items.length
          ? h('div', { 'data-training-no-candidates': 'true', style: { fontSize: 9.3, color: WARN, lineHeight: 1.65, padding: '5px 7px', borderRadius: 7, border: `1px dashed ${LINE}` } },
              '尚未收到盘面快照，训练盘无法产生候选、也不会开仓。请确认模型/推理 loop 已启动；训练盘 tick 正常后这里会实时显示做多/做空候选与观望数量。')
          : candidates.length
            ? h('div', { 'data-training-candidate-list': 'true', style: { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 9, overflowX: 'auto', maxWidth: '100%' } },
                h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(120px, 1.2fr) 42px 84px 74px minmax(180px, 1.3fr) minmax(220px, 2fr)', gap: 6, minWidth: 760, color: MUTED, fontSize: 8, padding: '0 4px' } },
                  ['标的', '方向', '阶段', 'conviction', '趋势对齐 / 经典净分', '信号来源 / 说明'].map(label => h('span', { key: label, style: { whiteSpace: 'nowrap' } }, label))),
                candidates.slice(0, 24).map(item => {
                  const ta = item.ta
                  const taText = ta
                    ? `${ta.action === 'align' ? '趋势对齐' : (ta.action ?? '—')} · classicNet ${Number(ta.classicNet ?? 0).toFixed(2)}`
                    : '—'
                  return h('div', { key: item.key, 'data-training-candidate-row': 'true', 'data-candidate-key': item.key, 'data-candidate-direction': item.direction, style: { display: 'grid', gridTemplateColumns: 'minmax(120px, 1.2fr) 42px 84px 74px minmax(180px, 1.3fr) minmax(220px, 2fr)', gap: 6, minWidth: 760, padding: '4px 4px', borderTop: `1px solid ${LINE}`, alignItems: 'baseline' } },
                    h('span', { style: { fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, item.label),
                    h('span', { style: { color: item.direction === 'long' ? UP : DOWN, fontWeight: 650 } }, item.direction === 'long' ? '做多' : '做空'),
                    h('span', { style: { color: MUTED, whiteSpace: 'nowrap' } }, item.regime),
                    h('span', { style: { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } }, item.conviction.toFixed(2)),
                    h('span', { style: { color: MUTED, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, taText),
                    h('span', { title: item.reason, style: { color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.reason))
                }),
                candidates.length > 24 ? h('div', { style: { fontSize: 8.5, color: MUTED } }, `仅显示 conviction 最高的 24 个 / 共 ${candidates.length} 个做多/做空候选`) : null,
                h('div', { style: { fontSize: 8.6, color: MUTED, lineHeight: 1.55, marginTop: 2 } }, '候选≠成交：还要通过核心/playbook/亏损保护/最大持仓/热度/最小手数等闸门。若候选存在但训练持仓长时间仍为 0，请看训练持仓/失败保护与下方训练盘 tick 时间；若 tick 时间不更新，说明训练盘循环未运行。'))
            : h('div', { 'data-training-no-candidates': 'true', style: { fontSize: 9.3, color: WARN, lineHeight: 1.65, padding: '5px 7px', borderRadius: 7, border: `1px dashed ${LINE}` } },
                `当前没有做多/做空候选：${items.length} 个标的全部观望或低于阈值（做多 0 / 做空 0 / 观望 ${flat.length}）。训练盘不会在无候选时开仓。`,
                near.length
                  ? h('div', { 'data-training-near': 'true', style: { color: MUTED, marginTop: 3 } }, `最接近阈值的观望（按 conviction）：${near.slice(0, 10).map(i => `${i.label} ${i.regime} ${i.conviction.toFixed(2)}`).join(' · ')}`)
                  : h('div', { style: { color: MUTED, marginTop: 3 } }, '观望标的的 conviction 都很低（<0.18）；等阶段趋势/模型方向明确后才会有候选。'),
                h('div', { style: { color: MUTED, marginTop: 3 } }, `上次训练盘 tick：${timeText(tickAt)}。若长时间不更新，请检查训练循环/模型 loop；本版已修“实盘停止时训练盘不 tick”的问题。`)),
        candidates.length ? h('div', { style: { fontSize: 8.6, color: MUTED, lineHeight: 1.55 } }, `上次训练盘 tick：${timeText(tickAt)} · 盘面快照：${timeText(snapAt)}；候选按 conviction 从高到低。`) : null))
    }

    function TrainingView({ state, t, onBack, onOpenSelfEvolve }) {
      const [train, setTrain] = useState(null)
      // 1.0.113: when the LIVE session is stopped the parent's 5s snapshot poll
      // is idle; training candidates/session must still refresh while the
      // paper shadow is ticking. Poll the read-only snapshot here (tick=0).
      const [liveSnap, setLiveSnap] = useState(null)
      const [shown, setShown] = useState(20)
      const [sessionBusy, setSessionBusy] = useState(false)
      const [capitalMode, setCapitalMode] = useState('keep')
      const [capitalUsd, setCapitalUsd] = useState('')
      const [capitalBusy, setCapitalBusy] = useState(false)
      const [capitalMsg, setCapitalMsg] = useState('')
      // 1.0.110: the auto-training tab is PAPER-ONLY. Its running state must be
      // the training session (paper shadow), never the live primary session;
      // the old code read state.session (live) and therefore showed "训练模拟盘
      // 未运行" + asked to start it again even while the shadow was running.
      const sessionRunning = train?.trainingSessionRunning === true
      // Real live wallet equity for the explicit "copy live equity as training
      // capital" option only; it is never the default and never trades live.
      const liveEquity = Number(state?.session?.books?.live ?? state?.snapshot?.reconcile?.equity ?? state?.snapshot?.stats?.equity ?? 0)
      const runTrainingStart = async (form = {}, { restart = false } = {}) => {
        setSessionBusy(true); setCapitalBusy(true); setCapitalMsg('')
        try {
          if (capitalMode === 'custom' && !(Number(capitalUsd) > 0)) throw new Error('自定义训练资金需要 > 0')
          if (capitalMode === 'custom' && Number(capitalUsd) > 1e7) throw new Error('自定义训练资金过大（≤1e7）')
          const body = { ...(form || {}), capitalMode, ...(capitalMode === 'custom' ? { capitalUsd: Number(capitalUsd) } : {}), restart }
          const r = await postJson('autotrain/start', body)
          if (!r?.ok) throw new Error(r?.error ?? '启动训练盘失败')
          setCapitalMsg(r.message ?? `训练盘已启动：${r.capitalUsd ?? r.trainingEquity ?? ''}U`)
          setTrain(await readJson(`${API}/autotrain/status`))
        } catch (e) { setCapitalMsg(`失败：${String(e?.message ?? e)}`) } finally { setSessionBusy(false); setCapitalBusy(false) }
      }
      const startSession = async () => { await runTrainingStart({}, { restart: false }) }
      const applyTrainingCapital = async () => { await runTrainingStart({}, { restart: true }) }
      useEffect(() => {
        let stop = false
        const load = async () => {
          try { const next = await readJson(`${API}/autotrain/status`); if (!stop) setTrain(next) } catch { /* ignore */ }
          try { const snap = await readJson(`${API}/snapshot?tick=0`); if (!stop && snap?.instruments) setLiveSnap(snap) } catch { /* ignore */ }
        }
        void load()
        const timer = setInterval(load, 5000)
        return () => { stop = true; clearInterval(timer) }
      }, [])
      const shadowTraining = train?.trainingSource === 'paper-shadow'
      // 自动训练页只展示训练盘（paper shadow / paper）持仓；不再混入 live 主轨
      // 账户/持仓/信号/执行流水（那些在运行台）。两轨共用同一批 signals/学习数据。
      const positions = train?.openPositions ?? []
      const journal = [...(train?.journal ?? [])].reverse()
      const side = value => value === 'long' ? '多' : value === 'short' ? '空' : '—'
      const evo = train?.evolution ?? null
      const viewState = liveSnap ? { ...(state ?? {}), snapshot: liveSnap } : state
      const candidateSignals = (viewState?.snapshot?.instruments ?? []).filter(item => item.kind !== 'index' && item.market !== 'cn' && ['long', 'short'].includes(item.signal?.direction))
      const candidateLong = candidateSignals.filter(item => item.signal?.direction === 'long').length
      const candidateShort = candidateSignals.filter(item => item.signal?.direction === 'short').length
      // Fixed, shared column templates so header and rows align exactly; header
      // cells use the same alignment as their value cells, and both tables
      // scroll horizontally as a unit on narrow windows (no misaligned headers).
      const posCols = 'minmax(96px, 1.25fr) 40px 82px 78px 86px 86px 82px 104px minmax(120px, 1.3fr)'
      const posAligns = ['left', 'center', 'right', 'right', 'right', 'right', 'right', 'right', 'left']
      const journalCols = '86px minmax(96px, 1.1fr) 40px 82px 82px 74px 86px minmax(100px, 1fr)'
      const journalAligns = ['left', 'left', 'center', 'right', 'right', 'right', 'right', 'left']
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h('div', { 'data-training-scope': 'true', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 9.5, color: MUTED } },
          onBack ? h('button', { type: 'button', 'data-back-to-desk': 'true', onClick: onBack, style: { fontSize: 10, fontWeight: 650, padding: '3px 10px', borderRadius: 6, border: `1px solid ${BRAND}`, background: 'transparent', color: BRAND, cursor: 'pointer' } }, '← 返回运行台') : null,
          onOpenSelfEvolve ? h('button', { type: 'button', 'data-open-selfevo-from-training': 'true', onClick: onOpenSelfEvolve, style: { fontSize: 10, fontWeight: 650, padding: '3px 10px', borderRadius: 6, border: `1px solid ${WARN}`, background: 'transparent', color: WARN, cursor: 'pointer' } }, '查看自进化过程 →') : null,
          h('span', null, '自动训练 = paper 训练盘专属：训练资金 / 训练盘会话 / 训练持仓 / 训练成交 / 经典策略自动进化；模拟盘只在本页，运行台保留实盘。训练学到的权重 / 止损止盈 / 亏损保护与实盘共用同一套 config（通用），未来实盘直接生效。')),
        h(AutotrainCard, { t, sessionRunning, onStart: (form) => runTrainingStart(form, { restart: false }) }),
        // 1.0.111: the paper shadow session card now lives HERE (moved from 运行台).
        h(DualSessionsCard, { state: viewState, t, scope: 'training' }),
        h('div', { 'data-training-capital': 'true', style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 9, padding: '5px 7px', border: `1px solid ${LINE}`, borderRadius: 8 } },
          h('span', { style: { color: INK, fontWeight: 650 } }, '训练资金（每次启动训练前可设）：'),
          h('select', { value: capitalMode, onChange: e => setCapitalMode(e.target.value), style: { fontSize: 9, padding: '2px 4px', border: `1px solid ${LINE}`, borderRadius: 5 } },
            h('option', { value: 'keep' }, `保持当前训练资金 ${fmtMoney(train?.trainingEquity ?? 0)}U`),
            h('option', { value: 'custom' }, '自定义 U（只用于训练盘）'),
            h('option', { value: 'live' }, `以实盘资金 ${fmtMoney(liveEquity)}U 重置训练盘`)),
          capitalMode === 'custom' ? h('input', { type: 'number', min: 1, step: 10, value: capitalUsd, placeholder: '例如 100', onChange: e => setCapitalUsd(e.target.value), style: { width: 82, fontSize: 9, padding: '2px 4px', border: `1px solid ${LINE}`, borderRadius: 5 } }) : null,
          h('button', { type: 'button', 'data-training-capital-apply': 'true', disabled: capitalBusy || (capitalMode === 'custom' && !(Number(capitalUsd) > 0)), onClick: () => { void applyTrainingCapital() }, style: { fontSize: 9.5, fontWeight: 650, padding: '3px 10px', borderRadius: 6, border: `1px solid ${BRAND}`, background: 'transparent', color: BRAND, cursor: 'pointer' } }, capitalBusy ? '应用中…' : '应用资金并重启训练盘'),
          h('span', { style: { color: MUTED } }, capitalMsg || `当前训练资金 ${fmtMoney(train?.trainingEquity ?? 0)}U（${train?.trainingSource === 'paper-shadow' ? 'paper shadow 影子盘' : (train?.trainingSource === 'paper' ? '纸面训练盘' : '—')}）；重启只重置训练盘，live 主轨不变。`)),
        h('div', { 'data-training-shadow-summary': 'true', 'data-classic-evolution': 'true', style: { fontSize: 9.2, color: MUTED, lineHeight: 1.6, padding: '5px 7px', border: `1px dashed ${LINE}`, borderRadius: 8 } },
          `训练账户：${fmtMoney(train?.trainingEquity ?? 0)}U（${shadowTraining ? 'paper shadow 训练盘' : (train?.trainingSource === 'paper' ? '纸面训练盘' : '—')}）· 训练持仓 ${positions.length} 笔 · 训练成交累计 ${(train?.journal ?? []).length} 笔（progress.trades=${train?.progress?.trades ?? 0} 本轮）· 模拟盘只在本页；运行台只显示实盘。`,
          h('div', { style: { marginTop: 2, color: evo?.candidates?.length ? INK : MUTED } }, `经典策略自动进化：候选 ${evo?.candidates?.length ?? 0} 个 · 最近运行 ${evo?.at ? new Date(evo.at).toLocaleString('zh-CN', { hour12: false }) : '—'} · ${evo?.note ?? '等待调度'}`)),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 9, padding: '2px 2px' } },
          h('span', { style: { color: sessionRunning ? DOWN : (train?.enabled ? WARN : (train?.status === 'passed' ? UP : MUTED)), fontWeight: 700 } },
            sessionRunning ? '● 训练模拟盘运行中' : (train?.enabled ? '● 训练中 · 模拟盘未运行' : (train?.status === 'passed' ? '● 已达标停止（止盈）' : (train?.status === 'failed' ? '● 已止损停止' : '● 训练模拟盘已停止')))),
          !sessionRunning && train?.enabled ? h(Chip, { onClick: startSession, disabled: sessionBusy }, sessionBusy ? '启动中…' : '启动训练盘') : null,
          h('span', { style: { color: MUTED } }, sessionRunning ? (candidateSignals.length ? `训练盘运行中；当前有 ${candidateSignals.length} 个做多/做空候选（做多 ${candidateLong} / 做空 ${candidateShort}），满足闸门后开仓；详见下方「候选开仓（训练盘）」。` : '训练盘运行中；当前没有做多/做空候选（全部观望或低于阈值），不会开仓；详见下方「候选开仓（训练盘）」与原因。') : (train?.enabled ? '训练开关已开，但模拟盘停了；点左侧按钮恢复。' : (train?.status === 'passed' ? '训练已达标并自动停止（止盈）；训练持仓已清空，重新开始训练后才会再开仓；live 主轨未受影响。' : (train?.status === 'failed' ? '训练已触发止损并自动停止；训练持仓已清空，live 主轨未受影响。' : '未开始训练。'))))),
        h(TrainingCandidates, { state: viewState, train }),
        h(Section, { title: '训练持仓', hint: `当前 ${positions.length} 笔；${shadowTraining ? '训练盘持仓 = paper shadow（paper-parallel 账本），不是 live 主轨仓位；模拟盘只在本页' : '训练模拟盘持仓'}；现价、止损、止盈、浮动盈亏实时刷新` },
          positions.length ? h('div', { 'data-training-positions': 'true', style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9, overflowX: 'auto', maxWidth: '100%' } },
            h('div', { 'data-training-positions-header': 'true', style: { display: 'grid', gridTemplateColumns: posCols, gap: 6, minWidth: 920, color: MUTED, fontSize: 8, padding: '0 4px', boxSizing: 'border-box' } },
              ['标的', '方向', '开仓价', '数量', '止损', '止盈', '现价', '浮动盈亏', '开仓时间'].map((label, index) => h('span', { key: label, style: { textAlign: posAligns[index], whiteSpace: 'nowrap' } }, label))),
            positions.map(position => {
              // Training positions are always paper-shadow/paper marks; never
              // overlay live primary data here (both tracks are independent).
              const live = {}
              const pnl = live.unrealised ?? position.unrealised
              const pnlPct = live.unrealisedPct ?? position.unrealisedPct
              return h('div', { key: `${position.key}-${position.openedAt}`, 'data-training-position-row': 'true', style: { display: 'grid', gridTemplateColumns: posCols, gap: 6, minWidth: 920, padding: '4px 4px', borderTop: `1px solid ${LINE}`, alignItems: 'center', boxSizing: 'border-box' } },
                h('span', { style: { fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', textAlign: 'left' } }, position.label ?? position.key ?? '—'),
                h('span', { style: { color: position.side === 'long' ? UP : DOWN, textAlign: 'center', whiteSpace: 'nowrap' } }, side(position.side)),
                h('span', { style: { fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' } }, fmtPrice(position.entry)),
                h('span', { style: { fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' } }, Number(position.qty ?? 0).toLocaleString('en-US', { maximumFractionDigits: 4 })),
                h('span', { style: { fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' } }, (live.stop ?? position.stop) == null ? '—' : fmtPrice(live.stop ?? position.stop)),
                h('span', { style: { fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' } }, (live.takeProfit ?? position.takeProfit) == null ? '—' : fmtPrice(live.takeProfit ?? position.takeProfit)),
                h('span', { style: { fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' } }, fmtPrice(live.price ?? position.price ?? position.entry)),
                h('span', { style: { fontVariantNumeric: 'tabular-nums', textAlign: 'right', color: pctColor(pnl), fontWeight: 600, whiteSpace: 'nowrap' } },
                  `${Number(pnl ?? 0) >= 0 ? '+' : ''}${fmtMoney(pnl ?? 0)}${pnlPct != null ? ` (${Number(pnlPct) >= 0 ? '+' : ''}${Number(pnlPct).toFixed(2)}%)` : ''}`),
                h('span', { style: { color: MUTED, whiteSpace: 'nowrap', textAlign: 'left' } }, position.openedAt ? new Date(position.openedAt).toLocaleString('zh-CN', { hour12: false }) : '—'))
            }))
          : h('div', { style: { fontSize: 8.5, color: MUTED } }, sessionRunning ? '训练盘运行中，当前没有训练持仓；候选出现并通过闸门后才会开仓（见上方「候选开仓（训练盘）」与训练盘 tick 时间）。' : (train?.status === 'passed' ? '训练已达标并自动停止（止盈），当前无训练持仓；盈亏已结算进训练账本，重新开始训练后才会再开仓。' : (train?.status === 'failed' ? '训练已触发止损并自动停止，当前无训练持仓；重新开始训练后才会再开仓。' : '模拟盘未运行，启动训练盘后才会开始观察/开仓。')))),
        h(Section, { title: '训练成交明细', hint: '训练期间每次开仓/平仓、位置与盈亏；最新在上' },
          journal.length ? h('div', { 'data-training-journal': 'true', style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 9, overflowX: 'auto', maxWidth: '100%' } },
            h('div', { 'data-training-journal-header': 'true', style: { display: 'grid', gridTemplateColumns: journalCols, gap: 5, minWidth: 880, color: MUTED, fontSize: 8, padding: '0 4px', boxSizing: 'border-box' } },
              ['平仓时间', '标的', '方向', '开仓价', '平仓价', '数量', '净盈亏', '原因'].map((label, index) => h('span', { key: label, style: { textAlign: journalAligns[index], whiteSpace: 'nowrap' } }, label))),
            journal.slice(0, shown).map((trade, index) => h('div', { key: `${trade.at}-${index}`, 'data-training-journal-row': 'true', style: { display: 'grid', gridTemplateColumns: journalCols, gap: 5, minWidth: 880, padding: '4px', borderTop: `1px solid ${LINE}`, alignItems: 'baseline', boxSizing: 'border-box' } },
              h('span', { style: { color: MUTED, fontVariantNumeric: 'tabular-nums' } }, trade.at ? new Date(trade.at).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'),
              h('span', { style: { fontWeight: 600 } }, trade.label ?? trade.key ?? '—'),
              h('span', { style: { color: trade.side === 'long' ? UP : DOWN, textAlign: 'center', whiteSpace: 'nowrap' } }, side(trade.side)),
              h('span', { style: { fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' } }, fmtPrice(trade.entry)),
              h('span', { style: { fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' } }, fmtPrice(trade.exit)),
              h('span', { style: { fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' } }, Number(trade.qty ?? 0).toFixed(4)),
              h('span', { style: { color: Number(trade.pnl) >= 0 ? UP : DOWN, fontWeight: 600, fontVariantNumeric: 'tabular-nums', textAlign: 'right', whiteSpace: 'nowrap' } }, `${Number(trade.pnl) >= 0 ? '+' : ''}${Number(trade.pnl ?? 0).toFixed(2)}`),
              h('span', { style: { color: MUTED } }, trade.reason ?? '—'))),
            journal.length > shown ? h('div', { style: { marginTop: 4 } }, h(Chip, { onClick: () => setShown(prev => prev + 20) }, `加载更多（${journal.length - shown}）`)) : null)
          : h('div', { style: { fontSize: 8.5, color: MUTED } }, '还没有训练成交。启动训练并让模拟盘跑出平仓后，这里会出现逐笔明细。')))
    }

    // 自进化过程：经典策略 + ONE 模型 + 两者协调权重，数字→自然语言；只展示最近，早期归并。
    function SelfEvolutionView({ state, t }) {
      const [evo, setEvo] = useState(null)
      const [err, setErr] = useState(null)
      const [busy, setBusy] = useState(null)
      const [msg, setMsg] = useState(null)
      const [expanded, setExpanded] = useState(false)
      const load = () => readJson(`${API}/evolution/self`).then(next => { setEvo(next); setErr(null) }).catch(e => setErr(String(e?.message ?? e)))
      useEffect(() => { let stop = false; const tick = () => { if (!stop) void load() }; tick(); const timer = setInterval(tick, 6000); return () => { stop = true; clearInterval(timer) } }, [])
      const act = async (action, label) => {
        setBusy(action); setMsg(null)
        try {
          const r = await postJson(`${API}/${action}`, {})
          if (r?.ok === false) throw new Error(r?.error ?? '失败')
          setMsg(action === 'evolution/self/tick' ? `已运行一轮：${r?.classic?.note ?? '经典候选已检查'}；元控制权重已更新` : label)
          await load()
        } catch (e) { setMsg(`失败：${String(e?.message ?? e)}`) } finally { setBusy(null) }
      }
      const fmtAt = iso => { try { return iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—' } catch { return '—' } }
      const toneColor = tone => tone === 'good' ? DOWN : tone === 'bad' ? UP : tone === 'info' ? BRAND : WARN
      const kindLabel = kind => kind === 'classic' ? '经典策略' : kind === 'model' ? 'ONE 模型' : kind === 'rollback' ? '回滚监控' : kind === 'consistency' ? '一致性' : '协调权重'
      const btn = (label, action, key, primary = false) => h('button', { key, type: 'button', 'data-selfevo-action': key, disabled: Boolean(busy), onClick: () => { void act(action, label) }, style: { cursor: 'pointer', fontSize: 9.5, fontWeight: 650, padding: '3px 10px', borderRadius: 6, border: `1px solid ${primary ? BRAND : LINE}`, background: primary ? BRAND : 'transparent', color: primary ? '#fff' : INK, opacity: busy ? 0.55 : 1 } }, busy === action ? '处理中…' : label)
      if (!evo) return h('div', { 'data-selfevo-page': 'true', 'data-selfevo-state': err ? 'error' : 'loading', role: err ? 'alert' : 'status', style: { fontSize: 11, color: err ? UP : MUTED, padding: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
        h('span', null, err ? `读取自进化记录失败：${err}` : '正在读取自进化记录…'),
        err ? h('button', { type: 'button', 'data-selfevo-retry': 'true', onClick: () => { setErr(null); void load() }, style: { fontSize: 10, padding: '3px 10px', borderRadius: 6, border: `1px solid ${UP}`, background: 'transparent', color: UP, cursor: 'pointer' } }, '重试') : null)
      const wc = Number(evo.weights?.classicWeight ?? 0.60)
      const wm = Number(evo.weights?.modelWeight ?? 0.40)
      const recent = Array.isArray(evo.recent) ? evo.recent : []
      const shown = expanded ? recent : recent.slice(0, 6)
      const tone = c => toneColor(c)
      const summaryCard = h('div', { 'data-selfevo-summary': 'true', style: { padding: '9px 11px', borderRadius: 9, border: `1px solid ${BRAND}`, background: 'rgba(127,127,127,0.05)', display: 'flex', flexDirection: 'column', gap: 6 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 13.5, fontWeight: 750, color: INK } }, '◆ 自进化过程 · 经典策略 × YUANSHI-ONE'),
          h('span', { style: { fontSize: 9, padding: '2px 8px', borderRadius: 999, border: `1px solid ${BRAND}`, color: BRAND } }, '自然语言解释'),
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' } }, btn('刷新', 'evolution/self', 'refresh'), btn('立即检查一轮', 'evolution/self/tick', 'tick', true))),
        err ? h('div', { role: 'alert', style: { fontSize: 10, color: UP } }, `读取失败：${err}`) : null,
        msg ? h('div', { role: 'status', style: { fontSize: 10, color: msg.startsWith('失败') ? UP : DOWN } }, msg) : null,
        h('div', { style: { fontSize: 11, color: INK, lineHeight: 1.75, wordBreak: 'break-word' } }, evo.summary ?? '—'),
        h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } }, evo.note ?? ''))
      const weightRows = (evo.weightsHistory || []).slice(0, 4).map((w, i) => h('span', { key: `wh-${i}`, style: { marginRight: 10 } }, `${fmtAt(w.at)} classic ${Number(w.classicWeight).toFixed(2)} / model ${Number(w.modelWeight).toFixed(2)}`))
      const coordinationCard = h('div', { 'data-selfevo-coordination': 'true', style: { padding: '9px 11px', borderRadius: 9, border: `1px solid ${LINE}`, display: 'flex', flexDirection: 'column', gap: 7 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, fontWeight: 700, color: INK } }, '经典 × 模型：加权协调'),
          h('span', { style: { fontSize: 9.5, color: MUTED } }, `当前经典 ${wc.toFixed(2)} / 模型 ${wm.toFixed(2)} · 边界 0.35–0.65`)),
        h('div', { style: { display: 'flex', height: 8, borderRadius: 999, overflow: 'hidden', border: `1px solid ${LINE}` } },
          h('div', { title: `经典 ${wc.toFixed(2)}`, style: { width: `${Math.round(wc * 100)}%`, background: BRAND } }),
          h('div', { title: `模型 ${wm.toFixed(2)}`, style: { width: `${Math.round(wm * 100)}%`, background: WARN } })),
        h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.65 } }, evo.meta?.reason ?? '权重自学习：等待样本；默认 classic 0.60 / model 0.40。'),
        h('div', { 'data-selfevo-rule': 'true', style: { fontSize: 9.8, color: INK, lineHeight: 1.7, display: 'flex', flexDirection: 'column', gap: 2 } },
          h('span', null, `· 单边有观点：${evo.coordination?.oneLeg ?? ''}`),
          h('span', null, `· 同向：${evo.coordination?.agree ?? ''}`),
          h('span', null, `· 相反：${evo.coordination?.opposite ?? ''}`),
          h('span', null, `· 如何学习：${evo.coordination?.adaptive ?? ''}`)),
        weightRows.length ? h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } }, h('b', { style: { color: INK } }, '最近权重调整：'), weightRows) : null)
      const evCard = (e, i) => h('div', { key: `se-${i}-${e.at}`, 'data-selfevo-event': e.kind, style: { padding: '6px 8px', borderRadius: 7, border: `1px solid ${LINE}`, borderLeft: `3px solid ${tone(e)}`, display: 'flex', flexDirection: 'column', gap: 2 } },
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 9.5 } },
          h('span', { style: { fontWeight: 700, color: tone(e) } }, `[${kindLabel(e.kind)}] ${e.title}`),
          h('span', { style: { marginLeft: 'auto', color: MUTED } }, fmtAt(e.at))),
        h('div', { style: { fontSize: 10, color: INK, lineHeight: 1.65, wordBreak: 'break-word' } }, e.text))
      const recentCard = h('div', { 'data-selfevo-recent': 'true', style: { padding: '9px 11px', borderRadius: 9, border: `1px solid ${LINE}`, display: 'flex', flexDirection: 'column', gap: 6 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, fontWeight: 700, color: INK } }, '过程痕迹（自然语言 · 最近/归并）'),
          h('span', { style: { fontSize: 9.5, color: MUTED } }, `最近 ${shown.length} / ${recent.length} 条 · 更早约 ${evo.olderCount ?? 0} 条已归并`),
          recent.length > 6 ? h('button', { type: 'button', 'data-selfevo-expand': 'true', onClick: () => setExpanded(v => !v), style: { marginLeft: 'auto', cursor: 'pointer', fontSize: 9.5, padding: '2px 9px', borderRadius: 999, border: `1px solid ${LINE}`, background: 'transparent', color: INK } }, expanded ? '收起' : '展开更多') : null),
        shown.length ? shown.map(evCard) : h('div', { style: { fontSize: 10, color: MUTED } }, '还没有过程记录；每 5 分钟自动检查经典候选并更新协调权重。'))
      const rb = evo.rollback || null
      const rbLine = (label, row, activeVersion) => h('div', { style: { fontSize: 9.8, color: INK, lineHeight: 1.65, borderTop: `1px dashed ${LINE}`, paddingTop: 4 } },
        h('b', null, `${label} `), h('span', { style: { color: row?.status === 'rolled_back' ? WARN : row?.status === 'rollback_failed' ? UP : MUTED, fontWeight: 650 } }, `${row?.status ?? '未启动'}${activeVersion ? ` · ${activeVersion}` : ''} `), row?.reason ?? '等待首次调度（每 5 分钟检查；champion/ONE 上线后按后续成交或到期 outcomes 判断）。')
      const rollbackCard = h('div', { 'data-rollback-monitor': 'true', style: { padding: '9px 11px', borderRadius: 9, border: `1px solid ${LINE}`, display: 'flex', flexDirection: 'column', gap: 5 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, fontWeight: 700, color: INK } }, '自动回滚监控'),
          h('span', { style: { fontSize: 9.5, color: MUTED } }, rb ? `最近检查 ${fmtAt(rb.at)}` : '尚未运行') ),
        rbLine('经典 champion', rb?.classic, rb?.classic?.championId?.slice(0, 14)),
        rbLine('ONE 模型', rb?.one, rb?.one?.activeVersion),
        h('div', { 'data-consistency': 'true', style: { fontSize: 9.8, color: INK, lineHeight: 1.65, borderTop: `1px dashed ${LINE}`, paddingTop: 4 } },
          h('b', null, '一致性检查 '), h('span', { style: { color: evo.consistency && evo.consistency.ok === false ? UP : MUTED, fontWeight: 650 } }, evo.consistency ? (evo.consistency.ok ? `通过（${evo.consistency.checksCount ?? 0} 项检查${evo.consistency.runtime?.skipped ? '；运行时清单未包含' : '；含运行时清单 sha256'}）` : `异常 ${(evo.consistency.issues || []).filter(x => x.severity !== 'warn').length} 项`) : '未运行'), ' ', evo.consistency?.ok === false ? (evo.consistency.issues || []).filter(x => x.severity !== 'warn').map(x => x.message).slice(0, 3).join('；') : '校验：验证对象/落地对象 artifactHash、config 权重与 tuning、ONE active/deploy/evolution 一致、协调权重边界、运行时脚本 sha256。'),
        h('div', { style: { fontSize: 8.8, color: MUTED, lineHeight: 1.55 } }, `触发条件（默认）：经典上线后 ≥6 笔或 ≥2h 且胜率/笔均显著差于上线前，或训练账本已实现回撤 ≥6%；ONE 试验上线后 4h 观察窗内不被下一次 trial 覆盖，到期仍无到期 outcomes/确认证据则自动回滚到安全 baseline（v3 loop 重启）；gate 通过的正常上线仍按到期 outcomes ≥30 条或 ≥4h 且 ≥10 条比较 previousActive。回滚会恢复父代权重/tuning 或 previousActive，并写入 history；未达门槛只观察、不动作。`))
      const ob = evo.oneBias || null
      const pct1 = v => v == null || !Number.isFinite(Number(v)) ? '—' : `${(Number(v) * 100).toFixed(1)}%`
      const pp = v => v == null || !Number.isFinite(Number(v)) ? '—' : `${v >= 0 ? '+' : ''}${(Number(v) * 100).toFixed(1)}pp`
      const biasCard = ob ? h('div', { 'data-bias-monitor': 'true', style: { padding: '9px 11px', borderRadius: 9, border: `1px solid ${LINE}`, display: 'flex', flexDirection: 'column', gap: 5 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, fontWeight: 700, color: INK } }, '多空偏置与概率校准'),
          h('span', { style: { fontSize: 9.5, color: ob.passed ? DOWN : WARN, fontWeight: 650 } }, ob.passed ? '最近 gate 通过' : (evo.model?.active?.trial?.trial ? '最近 gate 拒绝；当前 active 为试验上线（未过门控）' : '最近 gate 拒绝（未上线）')),
          h('span', { style: { fontSize: 9.5, color: MUTED } }, `连续被拒 ${ob.consecutiveRejects ?? '—'} 轮`)),
        h('div', { style: { fontSize: 9.8, color: INK, lineHeight: 1.65 } }, `高置信：多 ${pct1(ob.bias?.highConfLongShare)}（${ob.bias?.highConfLongCount ?? '—'}）/ 空 ${pct1(ob.bias?.highConfShortShare)}（${ob.bias?.highConfShortCount ?? '—'}）· 整体预测做多 ${pct1(ob.bias?.predLongShare)} · 防单边门槛：多/空各≥15%`),
        h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.65 } }, `Platt 校准：${ob.calibration?.method ?? 'none'}${ob.calibration?.method === 'platt_logit_binary' ? ` · a=${ob.calibration.a} · b=${ob.calibration.b}（验证集拟合，test 不参与）` : ''}`),
        h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.65 } }, `时间折 hc 增量：${ob.folds.length ? ob.folds.map(f => `${f.fold} ${pp(f.hcDeltaAcc)}`).join(' / ') : '—'}；regime：${ob.regimes.length ? ob.regimes.map(r => `${r.family}/${r.regime} ${pp(r.hcDeltaAcc)}`).join(' / ') : '—'}`),
        h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.65 } }, `active 对比：${ob.active?.basis === 'same_test_window' ? '同一 test 窗口重评 active' : ob.active?.basis ?? '—'}${ob.active ? ` · overall ${pp(ob.active.overallDrop == null ? null : -ob.active.overallDrop)} / hc ${pp(ob.active.highConfDrop == null ? null : -ob.active.highConfDrop)} / net ${pp(ob.active.netDrop == null ? null : -ob.active.netDrop)}` : ''}`),
        ob.exploration ? h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.65 } }, `最近探索：cycle ${ob.exploration.cycle ?? '—'} · ${ob.exploration.epochs ?? '—'} ep / ${ob.exploration.blocks ?? '—'} blocks / lr ${ob.exploration.lr ?? '—'}${ob.exploration.reason ? ' · ' + String(ob.exploration.reason).slice(0, 120) : ''}`) : null,
        !ob.passed && ob.reasons?.length ? h('div', { style: { fontSize: 9.5, color: WARN, lineHeight: 1.65 } }, `本次拒绝原因：${ob.reasons.join('；')}`) : null) : null
      const cls = evo.classic || {}
      const classicRows = (cls.recent || []).slice(0, 10).map(c => h('div', { key: c.id, 'data-selfevo-classic-candidate': c.id, style: { fontSize: 9.8, color: INK, lineHeight: 1.65, borderTop: `1px dashed ${LINE}`, paddingTop: 4 } },
        h('span', { style: { color: tone(c), fontWeight: 650 } }, `${c.title} `), c.text))
      if (cls.counts?.total > 10) classicRows.push(h('div', { key: 'classic-more', style: { fontSize: 9.5, color: MUTED } }, `更早的 ${cls.counts.total - 10} 个经典候选已归并（等待 ${cls.counts.waiting} / 晋级 ${cls.counts.promoted} / 拒绝 ${cls.counts.rejected}）。`))
      const classicCard = h('div', { 'data-selfevo-classic': 'true', style: { padding: '9px 11px', borderRadius: 9, border: `1px solid ${LINE}`, display: 'flex', flexDirection: 'column', gap: 6 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, fontWeight: 700, color: INK } }, '经典策略自进化'),
          h('span', { style: { fontSize: 9.5, color: MUTED } }, `候选 ${cls.counts?.total ?? 0} · 等待${cls.windowHours ?? 6}h ${cls.counts?.waiting ?? 0} · 挑战者池 ${cls.counts?.challengers ?? 0} · 已晋级 ${cls.counts?.promoted ?? 0} · 拒绝 ${cls.counts?.rejected ?? 0}（稳健性 ${cls.counts?.robustnessRejected ?? 0} / 样本不足 ${cls.counts?.insufficient ?? 0}）· 历史回滚 ${cls.counts?.rolledBack ?? 0} · 基线过期归并 ${cls.counts?.superseded ?? 0}`)),
        cls.activeWeights ? h('div', { 'data-classic-active-weights': 'true', style: { fontSize: 9.8, color: INK, lineHeight: 1.65 } }, `生效权重（Settings 所见）：${Object.entries(cls.activeWeights).map(([k, v]) => `${k} ${Number(v).toFixed(2)}`).join(' · ')}${cls.activeTuning ? `；tuning stop ${Number(cls.activeTuning.stopMultiple).toFixed(2)} / target ${Number(cls.activeTuning.targetMultiple).toFixed(2)}` : ''}；自动晋级 ${cls.counts?.promoted ?? 0} 次，历史上人工晋级后回滚 ${cls.rolledBackCount ?? 0} 次`) : null,
        (() => {
          const ad = evo.adaptive || null
          if (!ad) return null
          const aw = ad.activeWeights || {}
          const wtxt = Object.entries(aw).map(([k, v]) => `${k} ${Number(v).toFixed(2)}`).join(' · ')
          const best = ad.counterfactual?.best || null
          const hst = (ad.history || []).slice(0, 4)
          return h('div', { 'data-adaptive-policy': 'true', style: { border: `1px dashed ${LINE}`, borderRadius: 7, padding: '5px 7px', display: 'flex', flexDirection: 'column', gap: 3 } },
            h('div', { style: { fontSize: 10, fontWeight: 650, color: INK } }, `在线自适应（每笔完整回合 · 500U paper shadow 学习 → 共享 config，未来实盘直接生效）`),
            h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6 } }, `已更新 ${ad.steps ?? 0} 次 · ${ad.stats?.trades ?? 0} 笔完整回合（胜 ${ad.stats?.wins ?? 0} / 负 ${ad.stats?.losses ?? 0}，净 ${Number(ad.stats?.net ?? 0).toFixed(2)}U）${ad.updatedAt ? ' · 最近 ' + fmtAt(ad.updatedAt) : ''} · 不用 5U 实盘调试单学习`),
            h('div', { style: { fontSize: 9.5, color: INK, lineHeight: 1.6 } }, `配置生效权重：${wtxt || '—'} · 止损×${ad.activeTrendAlign?.stopAtrMult ?? '—'}ATR / 目标×${ad.activeTrendAlign?.target1R ?? '—'}R、×${ad.activeTrendAlign?.target2R ?? '—'}R（每次亏损/盈利都会小步调权与反事实调参；0.65–1.80 硬边界）`),
            best ? h('div', { style: { fontSize: 9.2, color: MUTED, lineHeight: 1.55 } }, `反事实累计最优：止损×${best.stopMult} / 目标×${best.targetR}R，${best.n} 笔均值 ${best.avgNet}U（当前参数附近均值 ${ad.tuning?.basedOn?.currentAvgNet ?? '—'}U）；网格 ${ad.counterfactual?.totalCells ?? 0}/25 格`) : h('div', { style: { fontSize: 9.2, color: MUTED } }, '反事实网格等待首笔带路径的完整回合（新仓开始记录路径）'),
            hst.length ? h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.55 } }, hst.map(x => `${String(x.at || '').slice(11, 16)} ${x.key || ''} ${x.pnl >= 0 ? '+' : ''}${Number(x.pnl || 0).toFixed(2)}U（${(x.updates || []).map(u => `${u.id} ${u.before}→${u.after}`).join(' ') || '无归因'}）${x.cfBest ? ` · 当时最优 止损×${x.cfBest.stopMult}/目标×${x.cfBest.targetR}R=${x.cfBest.net}U` : ''}`).join(' ｜ ')) : null,
          )
        })(),
        cls.latestPending ? h('div', { 'data-classic-latest-pending': 'true', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.65 } }, `待验证候选 ${String(cls.latestPending.id).slice(0, 14)}…：拟改权 ${(cls.latestPending.changes || []).map(x => `${x.id} ${Number(x.before).toFixed(2)}→${Number(x.after).toFixed(2)}`).join(' / ') || '无'}${(cls.latestPending.tuningChanges || []).length ? `；拟调 ${cls.latestPending.tuningChanges.map(x => `${x.id} ${Number(x.before).toFixed(2)}→${Number(x.after).toFixed(2)}`).join(' / ')}` : ''}。候选权重只是提案；须先过 6h 前瞻窗口（≥8笔）+ 12 窗口×滑点×稳健性审计；失败近失进挑战者池滚动复核，累积证据可试验性转正`) : null,
        cls.lastRejected ? h('div', { 'data-classic-last-rejected': 'true', style: { fontSize: 9.5, color: WARN, lineHeight: 1.65 } }, `最近稳健性拒绝 ${String(cls.lastRejected.id).slice(0, 14)}…：${(cls.lastRejected.reasons || []).join('；')}`) : null,
        h('div', { style: { fontSize: 9.8, color: MUTED, lineHeight: 1.65 } }, `机制：每≥5笔平仓/最多每3h一个候选，按真实策略贡献归因（贡献方向×成交方向×实现净收益/名义；仅方向非0的策略计入，按相对全策略平均做差异化小步调权，单策略单次≤±8%、范围0.65–1.8；样本<10不调；最多1上调+1下调（按证据强度选最强））；tuning 按 edge-scaled-risk-v2 小幅调整；5m六标的篮子6h独立前瞻（≥8笔）+压力/回撤门控；过门审计；稳健性近失（passRate≥33%且胜≥4，或胜≥6）进挑战者池，按新窗口滚动重审、累积证据≥2次审计正期望可试验性晋级（回滚监控保护），耗尽退休；过门自动晋级并留 trace，旧权重可回滚；champion 上线后由回滚监控跟踪后续表现。${cls.metaStepScale != null ? ` 当前学习步幅 ${cls.metaStepScale}（样本少/近拒绝多自动缩小）。` : ''}`),
        ...classicRows,
        cls.note ? h('div', { style: { fontSize: 9.5, color: MUTED } }, `最近检查：${cls.note}（${fmtAt(cls.at)}）`) : null)
      const md = evo.model || {}
      const mActive = md.active
      const modelRows = (md.recent || []).slice(0, 5).map(r => h('div', { key: `mr-${r.round}`, 'data-selfevo-model-round': r.round, style: { fontSize: 9.8, color: INK, lineHeight: 1.65, borderTop: `1px dashed ${LINE}`, paddingTop: 4 } },
        h('span', { style: { color: tone(r), fontWeight: 650 } }, `${r.title} `), r.text))
      if (md.counts?.total > 5) modelRows.push(h('div', { key: 'model-more', style: { fontSize: 9.5, color: MUTED } }, `更早的 ${md.counts.total - 5} 轮模型进化已归并（门控通过 ${md.counts.gateAccepted ?? 0} / 试验 ${md.counts.trialPromoted ?? 0} / 拒绝 ${md.counts.rejected}）。`))
      const modelCard = h('div', { 'data-selfevo-model': 'true', style: { padding: '9px 11px', borderRadius: 9, border: `1px solid ${LINE}`, display: 'flex', flexDirection: 'column', gap: 6 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, fontWeight: 700, color: INK } }, 'YUANSHI-ONE 模型自进化'),
          h('span', { style: { fontSize: 9.5, color: MUTED } }, `自动训练 ${md.counts?.total ?? 0} 轮 · 正常门控通过 ${md.counts?.gateAccepted ?? 0} · 试验上线 ${md.counts?.trialPromoted ?? 0} · 拒绝 ${md.counts?.rejected ?? 0}`)),
        h('div', { style: { fontSize: 9.8, color: MUTED, lineHeight: 1.65 } }, `当前 active ${mActive?.version ?? '—'}${mActive?.trial?.trial ? ' · TRIAL（未过门控）' : ''}${mActive?.parent ? `（parent ${mActive.parent}）` : ''}；候选 holdout 准确率 ${mActive?.metrics?.overallAcc != null ? (Number(mActive.metrics.overallAcc) * 100).toFixed(2) + '%' : '—'} / 高置信 ${mActive?.metrics?.highConfAcc != null ? (Number(mActive.metrics.highConfAcc) * 100).toFixed(2) + '%' : '—'} / 净收益均值 ${mActive?.metrics?.netMean != null ? (Number(mActive.metrics.netMean) * 100).toFixed(3) + '%' : '—'}；观察 ${md.observations ?? 0} 次 / ${md.factorCount ?? '—'} 因子；${md.status?.nextTrainAt ? '下轮训练 ' + fmtAt(md.status.nextTrainAt) : ''}。`),
        md.challengers ? h('div', { 'data-selfevo-one-challengers': 'true', style: { fontSize: 9.5, color: MUTED, lineHeight: 1.65 } }, `ONE 挑战者池 ${md.challengers.count ?? 0} 个非退化近失（≥${md.challengers.trialAfterRejects ?? 4} 连续拒绝且观察≥${md.challengers.minWatchedRounds ?? 2} 轮 → 最优试验性上线，回滚监控保护）；${md.challengers.best ? `当前最优 ${md.challengers.best.version}（score ${Number(md.challengers.best.score || 0).toFixed(3)}，观察 ${md.challengers.best.watchedRounds} 轮，差：${(md.challengers.best.reasons || []).slice(0, 2).join('；')}）` : '当前无（全空/方向塌缩等硬失败不进池，只积累非退化近失）'}；探索 ${md.exploration?.classBalance ?? '—'} / seed ${md.exploration?.seedBase ?? '—'}；硬拒/退化候选不试验。`) : null,
        md.lastTrial ? h('div', { 'data-selfevo-one-trial': 'true', style: { fontSize: 9.5, color: WARN, lineHeight: 1.65 } }, `最近试验上线：${md.lastTrial.version ?? '—'} · ${md.lastTrial.reason || '—'}${md.active?.trial?.trial ? `（当前 active ${md.active.version} 为 trial；4h 观察窗内不被覆盖，到期无确认证据自动回滚 baseline）` : ''}`) : null,
        h('div', { style: { fontSize: 9.8, color: MUTED, lineHeight: 1.65 } }, '机制：30–60s 观察结构化→每约30分钟滚动留出（7天滚动：train≤d-14/val d-13..d-7/test最近6天）warm-start GPU 小步训练→验证集 Platt 校准→门控（同窗 active 对比/alwaysDown 同批 edge/反单边/时间折/regime/扣费）→过门自动落地并重启 v3 loop；失败不落地，旧 deploy 自动回滚；previousActive 可回滚。'),
        ...modelRows)
      return h('div', { 'data-selfevo-page': 'true', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        summaryCard,
        coordinationCard,
        recentCard,
        rollbackCard,
        biasCard,
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 10, alignItems: 'start' } }, classicCard, modelCard),
        h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6, borderTop: `1px dashed ${LINE}`, paddingTop: 6 } }, '说明：这里的“自进化”= 经典策略权重/tuning 的候选→6h验证→审计/挑战者池滚动复核→自动晋级或试验性转正 + ONE 模型的持续训练→门控/挑战者池（类别平衡/种子多样化探索，观察≥2轮可试验性上线）→自动落地 + 两者协调权重的元学习；不会修改风险上限/止损硬闸门/实盘资金，也不保证盈利；旧权重/旧 active 可回滚。'))
    }

    // 1.0.111: paper shadow moved OUT of 运行台. 运行台 renders ONLY the live
    // session card; 自动训练 renders ONLY the paper shadow (training) session
    // card. One component, explicit scope, never both tracks in one view.
    function DualSessionsCard({ state, t, scope = 'live' }) {
      const snapshot = state.snapshot ?? {}
      const sessions = snapshot.sessions && typeof snapshot.sessions === 'object' && !Array.isArray(snapshot.sessions) ? snapshot.sessions : null
      const trainingScope = scope === 'training'
      const scopeKey = trainingScope ? 'paper' : 'live'
      const track = trainingScope ? (sessions?.paper ?? null) : (sessions?.live ?? null)
      const nowMs = toMs(snapshot.serverNow ?? snapshot.asOf ?? snapshot.ts) ?? Date.now()
      // 1.0.112: `active` only means the track/session object exists; a stopped
      // live session is still active:true. Running must come from running/session
      // status, otherwise the retained live desk would falsely read "运行中".
      const isRunning = Boolean(track && (track.running === true || track.session?.status === 'running'))
      const isShadowTrack = track?.source === 'shadow'
      const stateKey = isRunning ? scopeKey : 'idle'
      const stopReason = track?.session?.stopReason ?? track?.stopReason ?? null
      const stateLabel = trainingScope
        ? (isRunning ? `训练模拟盘运行中（${isShadowTrack ? 'paper shadow' : 'paper'}）` : (stopReason === 'profit' ? '训练已达标停止（止盈）' : (stopReason === 'loss' ? '训练已止损停止' : '训练模拟盘已停止')))
        : (isRunning ? t('dual.onlyLive') : t('dual.idle'))
      const stateColor = isRunning ? DOWN : MUTED
      const dualStr = (v) => (v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : String(v)))
      const renderTrack = () => {
        const s = track.session && typeof track.session === 'object' ? track.session : {}
        const pr = track.progress && typeof track.progress === 'object' ? track.progress : {}
        const st = track.stats && typeof track.stats === 'object' ? track.stats : {}
        const equity = track.equity ?? st.equity ?? null
        const runPnl = equity != null && s.baselineEquity != null ? equity - s.baselineEquity : null
        const pnl = runPnl ?? track.pnl ?? (st.pnl ?? null)
        const pnlPct = (pnl != null && s.baselineEquity) ? (pnl / s.baselineEquity) * 100 : (st.pnlPct ?? null)
        const trades = track.trades ?? track.closedTrades ?? pr.trades ?? s.trades ?? 0
        const opens = track.opens ?? pr.opens ?? s.opens ?? 0
        const positions = track.positionsCount ?? pr.positionsCount ?? s.positionsCount ?? (Array.isArray(st.openPositions) ? st.openPositions.length : 0)
        const started = toMs(track.startedAt ?? pr.startedAt ?? s.startedAt)
        const elapsed = isRunning && started != null ? Math.max(0, nowMs - started) : (Number.isFinite(Number(pr.elapsedHours)) ? Number(pr.elapsedHours) * 3600000 : null)
        const metrics = [
          ['dual.equity', equity == null ? '—' : fmtMoney(equity), INK],
          ['dual.pnl', pnl == null ? '—' : `${pnl >= 0 ? '+' : ''}${fmtMoney(pnl)}${pnlPct != null ? ` (${pnlPct >= 0 ? '+' : ''}${Number(pnlPct).toFixed(2)}%)` : ''}`, pnl == null ? MUTED : (pnl >= 0 ? DOWN : UP)],
          ['dual.elapsed', elapsed == null ? '—' : fmtElapsed(elapsed), INK],
          ['dual.trades', fmtCount(trades), INK],
          ['dual.opens', fmtCount(opens), INK],
          ['dual.positions', fmtCount(positions), INK],
        ]
        return h('div', { 'data-session-track': scopeKey, 'data-session-track-running': isRunning ? 'true' : 'false', 'data-session-track-primary': !trainingScope ? 'true' : undefined, style: { display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 10px', borderRadius: 9, border: `1px solid ${trainingScope ? WARN : LINE}`, background: trainingScope ? 'rgba(226,164,74,0.04)' : 'transparent' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 11.5, fontWeight: 700, color: INK } }, trainingScope ? (track?.source === 'shadow' ? '模拟盘（paper shadow 训练盘）' : '模拟盘（paper 训练盘）') : t('dual.live')),
            h('span', { 'data-session-track-status': 'true', style: { fontSize: 9.5, padding: '1px 7px', borderRadius: 999, border: `1px solid ${isRunning ? DOWN : LINE}`, color: isRunning ? DOWN : MUTED } }, isRunning ? t('status.running') : (s.status ?? t('dual.inactive'))),
            trainingScope ? h('span', { style: { fontSize: 9, padding: '1px 6px', borderRadius: 999, border: `1px solid ${WARN}`, color: WARN } }, '自动训练专属') : h('span', { style: { fontSize: 9, padding: '1px 6px', borderRadius: 999, border: `1px solid ${BRAND}`, color: BRAND } }, t('dual.primary')),
            track.ledger ? h('span', { style: { fontSize: 9, color: MUTED, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' } }, dualStr(track.ledger)) : null),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(84px, 1fr))', gap: 6, fontVariantNumeric: 'tabular-nums' } },
            metrics.map(([k, v, c]) => h('div', { key: k, 'data-session-metric': k, style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 } },
              h('span', { style: { fontSize: 8.5, color: MUTED } }, t(k)),
              h('span', { title: String(v), style: { fontSize: 10.5, fontWeight: 600, color: c, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, v)))),
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 9.5, color: MUTED, lineHeight: 1.5, wordBreak: 'break-word' } },
            h('span', null, `${t('dual.sources')}: ${dualStr(track.ledger ?? '—')}${track.session?.runId ? ` · ${dualStr(track.session.runId)}` : ''}${track.goals?.hours ? ` · ${track.goals.hours}h` : ''}${track.maxTrades != null ? ` · max ${fmtCount(track.maxTrades)}` : ''}${track.note ? ` · ${dualStr(track.note)}` : ''}${trainingScope && st.pnl != null && pnl != null && Math.abs(Number(st.pnl) - Number(pnl)) > 0.01 ? ` · 历史轮次累计 ${fmtMoney(st.pnl)}U（不计入本轮）` : ''}`)))
      }
      return h('div', { 'data-session-scope': scopeKey, 'data-dual-sessions': 'true', 'data-dual-state': stateKey, 'data-dual-enabled': isRunning ? 'true' : 'false', 'data-training-session-card': trainingScope ? 'true' : undefined },
        h(Section, { title: trainingScope ? '训练盘会话（自动训练专属）' : '实盘会话', right: h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { 'data-dual-state-label': 'true', style: { fontSize: 9.5, fontWeight: 600, color: stateColor } }, stateLabel) ) },
          track ? renderTrack() : h('div', { style: { padding: '7px 9px', borderRadius: 7, border: `1px dashed ${LINE}`, fontSize: 10.5, color: MUTED, lineHeight: 1.6 } }, trainingScope ? '等待训练盘会话状态…（自动训练只显示训练盘，不读取实盘账户）' : '等待实盘主会话状态…（运行台只显示实盘，不读取训练盘）'),
          h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.6, wordBreak: 'break-word' } }, trainingScope
            ? '训练盘（模拟盘）只在本页展示与启停，使用独立训练账本（paper shadow 或 paper 主账本）；运行台只显示实盘主会话与实盘账户。'
            : '运行台只显示实盘主会话与实盘账户；训练盘（模拟盘）已移到「自动训练」页签。')))
    }

    // ── 风控 & 仓位限制拨盘：全部限制可手动、带推荐值/说明/例子、保存后下一 tick 热生效 ──
    const RISK_DIAL_GROUPS = [
      { id: 'portfolio', title: '组合闸门（限制新开 / 总风险）' },
      { id: 'risk', title: '风控触发与动作（负向 / 正向 / 冷却 / 冻结）' },
      { id: 'sizing', title: '单标的 / 风险预算（配合上方「仓位拨盘」）' },
      { id: 'playbook', title: '时段与形态辅助（美股盘前/开盘、周末区间、1h 放量回踩）' },
      { id: 'allocation', title: '多空均衡 / 对冲 & 市场权重（加密 vs 美股）& 固定名义' },
      { id: 'trend', title: '阶段趋势对齐（上升趋势→多 / 下降趋势→空，经典净分确认）' },
      { id: 'force', title: '强制开仓阀门 / 多空对冲腿（不再无限等待；一边倒时小仓对冲）' },
    ]
    const RISK_DIAL_ROWS = [
      { id: 'maxPositions', group: 'portfolio', path: ['risk', 'maxPositions'], label: '最大同时持仓数', unit: '个', min: 1, max: 20, step: 1, scale: 1, rec: 6,
        hint: '同时持仓上限（交易引擎与组合 kernel 共用）；达到后新开被 max-positions 拒绝，不会自动平仓。', example: '现 5 个：调到 6 仍最多 6；调到 8 才允许第 6–8 个（仍受热度等闸门）。推荐 6。' },
      { id: 'maxHeatPct', group: 'portfolio', path: ['risk', 'maxHeatPct'], label: '组合止损热度上限', unit: '%', min: 2, max: 20, step: 0.5, scale: 1, rec: 8,
        hint: '组合止损热 = Σ每仓(到止损距离×数量) ÷ 权益；超过 → portfolio.block → 新开全拦；>75%上限还会把风险缩放 0.5。', example: '现 0.49U/5.98=8.2% > 8% 正是它拦新开；调到 9% 本条不拦（仍受其它闸门）；调到 7.5% 更严。推荐 8%。' },
      { id: 'maxPortfolioNotionalPct', group: 'portfolio', path: ['risk', 'maxPortfolioNotionalPct'], label: '组合总名义上限', unit: '%权益', min: 50, max: 400, step: 10, scale: 1, rec: 150,
        hint: '组合总名义/权益上限；超过→block 新开；与 maxGrossPct、maxLeverage 取较小值。', example: '现 2.44U/5.98=40.8%；150% 上限≈8.97U。要放到 200% 需同时把 maxGrossPct、maxLeverage 提到 ≥200%/2×。' },
      { id: 'maxPerMarket', group: 'portfolio', path: ['risk', 'maxPerMarket'], label: '单市场最大持仓数', unit: '个', min: 1, max: 20, step: 1, scale: 1, rec: 8,
        hint: '同一市场（crypto / us / cn 等）最多持仓数；超过后该市场新开被拒。', example: '现 crypto 5 个；调到 4 → 该市场不再加仓；调到 10 → 允许更多。推荐 8。' },
      { id: 'maxSameSide', group: 'portfolio', path: ['risk', 'maxSameSide'], label: '同方向最大持仓数', unit: '个', min: 1, max: 20, step: 1, scale: 1, rec: 10,
        hint: '做多或做空任一侧的最大持仓数；超过后同方向新开被拒（不自动平）。', example: '现空单 5 个；调到 4 → 不能加空；调到 12 → 可加。推荐 10。' },
      { id: 'maxFactorHeatPct', group: 'portfolio', path: ['risk', 'maxFactorHeatPct'], label: '单因子/相关同向热度上限', unit: '%权益', min: 1, max: 12, step: 0.5, scale: 1, rec: 4,
        hint: 'entryRoom：同一因子/相关同向共享的止损风险上限；决定单笔新开可用风险额度。', example: '权益 6U×4%=0.24U 共享额度；已用越多，新单 riskRoom 越小；调到 6% 可放宽。推荐 4%。' },
      { id: 'maxSymbolPct', group: 'portfolio', path: ['sizing', 'maxSymbolPct'], label: '单标的保证金占用上限', unit: '%权益', min: 5, max: 50, step: 1, scale: 100, rec: 20,
        hint: '单标的保证金占用 ≤ 权益×此%；×逐仓杠杆 = 该标的名义上限。', example: '20%×6U×10x=12U 名义上限；现最大 EIGEN 0.60U，未触发。调到 10%→6U 名义。' },
      { id: 'maxGrossPct', group: 'portfolio', path: ['sizing', 'maxGrossPct'], label: '最大总敞口（名义/权益）', unit: '%', min: 50, max: 300, step: 10, scale: 100, rec: 150,
        hint: 'sizeEntry 总名义上限；与 maxPortfolioNotionalPct、maxLeverage 取 min；超过→symbol/gross cap 截断或拒。', example: '150%×6U=8.97U；现 2.44U。调到 200% 需同时提 maxLeverage/组合总名义。' },
      { id: 'maxLeverage', group: 'portfolio', path: ['sizing', 'maxLeverage'], label: '组合总杠杆上限（名义/权益）', unit: '×', min: 1, max: 5, step: 0.1, scale: 1, rec: 1.5,
        hint: '组合总杠杆（名义/权益），不是逐仓杠杆；与 maxGrossPct、maxPortfolioNotionalPct 取 min。', example: '1.5×6U=8.97U 名义；调到 2× 且其它上限≥200% 才允许 12U 总名义。推荐 1.5×。' },
      { id: 'minNotional', group: 'portfolio', path: ['sizing', 'minNotional'], label: '最小下单名义', unit: 'U', min: 1, max: 100, step: 1, scale: 1, rec: 25,
        hint: '低于此名义→below-min-notional；小账户缩放：<20U 0.25U、20–100U 0.5U、100U+ min(此值,5%权益)。', example: '6U 实际门槛 0.25U；1000U 门槛 25U；把 25 调到 10 → 1000U 可下 10U 单。' },
      { id: 'leverage', group: 'portfolio', path: ['leverage'], label: '逐仓杠杆倍数', unit: 'x', min: 1, max: 20, step: 1, scale: 1, rec: 10,
        hint: '逐仓杠杆，只影响新开仓保证金/强平价；已有仓位不重算；越高保证金越少但强平越近。', example: '0.56U 名义 @10x=0.056U 保证金；20x=0.028U，但强平距离约减半。推荐 5–10x。' },
      { id: 'entryThreshold', group: 'portfolio', path: ['entryThreshold'], label: '模型入场 conviction 阈值', unit: '', min: 0.10, max: 0.80, step: 0.01, scale: 1, rec: 0.24,
        hint: 'model_primary / blend 的入场门槛；与模型自身高置信阈值(报告自带)是两回事；只影响新开。', example: '现 top conviction .754 > .24 入选；调到 .8 → 被挡；调到 .3 → 更多边际信号入选。推荐 .24。' },
      { id: 'negAction', group: 'risk', path: ['risk', 'negative', 'action'], label: '负向风险动作', kind: 'select', options: ['derisk', 'freeze', 'notify', 'stop'], scale: 1, rec: 'derisk',
        hint: '负向触发（回撤/速度/资金费/基差/regimeFlip）时：derisk 每次减半；freeze 暂停新开；notify 仅提示；stop 停本轮。减仓仍受「保留下限」。', example: '现 3 个 regimeFlip → derisk；改成 freeze → 不乱减仓但暂停新开 N 分钟；改成 notify → 只提示不减。推荐 derisk。' },
      { id: 'negDrawdownPct', group: 'risk', path: ['risk', 'negative', 'drawdownPct'], label: '负向·回撤阈值', unit: '%', min: 0.2, max: 15, step: 0.1, scale: 1, rec: 2.5,
        hint: '本轮权益从峰值回撤 ≥此% → 负向风险。', example: '现回撤 0.167% 未触发；调到 0.1% → 立刻触发（更敏感）；推荐 2.5%。' },
      { id: 'negVelocityPct', group: 'risk', path: ['risk', 'negative', 'velocityPct'], label: '负向·3bar 速度阈值', unit: '%', min: 0.1, max: 10, step: 0.1, scale: 1, rec: 1.2,
        hint: '最近 3 个点权益速度 ≤ −此% → 负向风险。', example: '现 −0.167% 未触发（阈值 −1.2%）；调到 0.1% → 会触发；推荐 1.2%。' },
      { id: 'negFundingApr', group: 'risk', path: ['risk', 'negative', 'fundingApr'], label: '负向·资金费率阈值', unit: '%APR', min: 10, max: 500, step: 10, scale: 1, rec: 120,
        hint: '持仓需付资金费且 |APR|≥此值 → 负向风险。', example: '现未触发；调到 10% 更容易减仓；推荐 120%。' },
      { id: 'negBasisBps', group: 'risk', path: ['risk', 'negative', 'basisBps'], label: '负向·基差阈值', unit: 'bps', min: 5, max: 200, step: 5, scale: 1, rec: 45,
        hint: '持仓 |基差|≥此 bps → 负向风险。', example: '现未触发；调到 5bps 更敏感；推荐 45bps。' },
      { id: 'posAction', group: 'risk', path: ['risk', 'positive', 'action'], label: '正向风险动作', kind: 'select', options: ['notify', 'lock', 'freeze', 'stop'], scale: 1, rec: 'notify',
        hint: '正向触发（利润回吐/衰竭）时：notify 仅提示；lock 锁半仓利润；freeze 暂停新开；stop 停本轮。', example: '现 notify；改 lock → 盈利回吐时自动锁半仓（部分减仓也受保留下限）。推荐 notify。' },
      { id: 'posGivebackPct', group: 'risk', path: ['risk', 'positive', 'givebackPct'], label: '正向·回吐阈值', unit: '%', min: 0.1, max: 10, step: 0.1, scale: 1, rec: 1.2,
        hint: '峰值利润回吐 ≥此% → 正向风险。', example: '需先达到 posArmPct 才启用；现未触发；推荐 1.2%。' },
      { id: 'posArmPct', group: 'risk', path: ['risk', 'positive', 'armPct'], label: '正向·回吐保护启动阈值', unit: '%', min: 0.2, max: 20, step: 0.1, scale: 1, rec: 1.5,
        hint: '本轮峰值利润 ≥此% 才启用回吐保护。', example: '峰值利润 1.5% 后才看回吐；现未达到；推荐 1.5%。' },
      { id: 'cooldownMinutes', group: 'risk', path: ['risk', 'cooldownMinutes'], label: '风控减仓冷却', unit: '分钟', min: 0, max: 120, step: 5, scale: 1, rec: 20,
        hint: 'derisk/lock 后冷却时长；期间不重复部分减仓（重启以账本最近 risk 交易继续计）；0=每个 tick 都可减（危险）。', example: '现 20 分钟；调到 5 → 更频繁减仓；调到 60 → 更少。推荐 20。' },
      { id: 'freezeMinutes', group: 'risk', path: ['risk', 'freezeMinutes'], label: '风控冻结时长', unit: '分钟', min: 1, max: 240, step: 5, scale: 1, rec: 45,
        hint: '负向 freeze / 极端模式 freezes 暂停新开时长；从下次触发起，不追溯已开始冻结。', example: '现 45 分钟；调到 10 → 暂停更短；调到 120 → 更长。推荐 45。' },
      { id: 'brainFreezeMinutes', group: 'risk', path: ['risk', 'brainFreezeMinutes'], label: 'LLM 大脑冻结时长', unit: '分钟', min: 1, max: 240, step: 5, scale: 1, rec: 20,
        hint: 'LLM overlay 返回 riskPosture=freeze 时暂停新开时长；仅 LLM 启用时；不影响风险冻结。', example: '现 20 分钟；未触发；调到 10 → 更短。推荐 20。' },
      { id: 'riskPerTrade', group: 'sizing', path: ['sizing', 'riskPerTrade'], label: '基准单笔风险预算', unit: '%', min: 0.1, max: 10, step: 0.1, scale: 100, rec: 1,
        hint: '有效风险 = max(本值, 小/中账户地板)；风险预算=权益×有效风险×regime×bias；影响风险硬上限/trace，自动目标仓位主要由 15% 目标决定。', example: '6U 时 1% 被 5% 地板盖住（无感）；把地板降到 2% 后本值 1% 仍被 2% 盖；把本值调到 3% 才生效。' },
      { id: 'smallBookRiskPct', group: 'sizing', path: ['sizing', 'smallBookRiskPct'], label: '小账户(<20U)风险地板', unit: '%', min: 0, max: 20, step: 0.5, scale: 100, rec: 5,
        hint: '权益<20U 时的风险预算地板；与 riskPerTrade 取 max。', example: '现 5%×6U=0.30U 风险预算；调到 3% → 0.18U（若基准≤3%）；影响硬上限/预算，不直接改 0.9U 目标名义。' },
      { id: 'mediumBookRiskPct', group: 'sizing', path: ['sizing', 'mediumBookRiskPct'], label: '中账户(20–100U)风险地板', unit: '%', min: 0, max: 10, step: 0.5, scale: 100, rec: 2,
        hint: '权益 20–100U 时的风险预算地板；与 riskPerTrade 取 max；当前 6U 不适用。', example: '50U 账户现按 2% 地板；调到 3% → 风险预算从 1U 变 1.5U（若基准≤3%）。推荐 2%。' },
      { id: 'riskHardCapMult', group: 'sizing', path: ['sizing', 'riskHardCapMult'], label: '极端止损风险硬上限倍数', unit: '×有效风险', min: 1, max: 5, step: 0.5, scale: 1, rec: 2,
        hint: '自动目标名义 ≤ 权益×有效风险×此倍数×entry/stopDistance；只压极宽止损，不常触发。', example: '6U×5%×2=0.60U 风险；20% 止损→名义≤3.0U；现目标 0.9U 不触发；调到 1× → 上限 1.5U 仍不触发。' },
      { id: 'minPositionPct', group: 'sizing', path: ['sizing', 'minPositionPct'], label: '风控减仓保留下限', unit: '%权益', min: 1, max: 20, step: 1, scale: 100, rec: 5,
        hint: '部分减仓后剩余名义 < max(0.1U, 权益×此值) → 跳过该次 derisk/lock；也是自动仓位下限与流动性不足跳过阈值。', example: '现 5%×5.98=0.30U；DOT 减半剩 0.28U<0.30 → 跳过（当前）；调到 4%→0.24U→允许减半，但仓位更小；调到 8%→0.48U→更早停止减仓。' },
      { id: 'maxPositionPct', group: 'sizing', path: ['sizing', 'maxPositionPct'], label: '自动仓位目标上限', unit: '%权益', min: 10, max: 60, step: 1, scale: 100, rec: 30,
        hint: '自动推荐目标的上限；手动拨盘独立（5–40%，不受此上限）。', example: '现 30%；当前 15% 目标未触顶；调到 10% → 自动目标最多 10%（约 0.6U）。推荐 30%。' },
      { id: 'maxVolumeParticipationPct', group: 'sizing', path: ['sizing', 'maxVolumeParticipationPct'], label: '最大 24h 成交额参与比例', unit: '%', min: 0.01, max: 1, step: 0.01, scale: 100, rec: 0.05,
        hint: '单笔名义 ≤ 24h 成交额×此比例；若上限 < 权益×minPositionPct → 跳过该标的（liquidity-too-low）。', example: '6U 无影响；10万U 账户遇 300万U 成交额×0.05%=1500U<5000U→跳过。调到 0.2%→6000U，可进但滑点风险↑。推荐 0.05%。' },
      { id: 'profitLockEnabled', group: 'sizing', path: ['sizing', 'profitLockEnabled'], label: '单标的自动锁盈', kind: 'select', bool: true, options: ['on', 'off'], scale: 1, rec: 'on',
        hint: '单标的盈利达到阈值后自动把止损抬到“锁定利润”的位置；只抬不降（空单只下移），不会放宽原止损；达到后若回撤就打止损保住锁定的盈利。', example: '开启：EIGEN 空单入场 .07328，10x；价格跌到 .07181（实际有利 2%×10x=20% 保证金）→ 触发；锁一半 → 止损从 .09007 下移到 .07255（锁定约 10% 保证金≈0.018U 于该仓）。关闭→不自动锁。推荐开启。' },
      { id: 'profitLockTriggerPct', group: 'sizing', path: ['sizing', 'profitLockTriggerPct'], label: '锁盈触发（保证金收益 %）', unit: '%保证金', min: 5, max: 100, step: 1, scale: 1, rec: 20,
        hint: '触发=有利价格幅度×杠杆（保证金收益率）；杠杆越大，同样价格幅度放大越多→越早达到阈值。只影响有利方向的持仓；亏损仓不触发。', example: '10x：价格有利 2% = 20% 保证金→触发；20x：价格有利 1% 就=20%→更早触发；同一实际 2% 幅度在 20x 是 40% 保证金，锁定利润也翻倍。推荐 20%。' },
      { id: 'profitLockRatioPct', group: 'sizing', path: ['sizing', 'profitLockRatioPct'], label: '锁盈比例（峰值保证金盈利）', unit: '%峰值', min: 10, max: 100, step: 5, scale: 1, rec: 50,
        hint: '达到阈值后锁定“峰值保证金盈利×此比例”；止损只朝有利方向移动（棘轮），峰值继续增长会继续抬止损；锁得越多越稳但越容易被回撤扫掉。', example: '峰 20% 保证金 × 50% → 锁 10% 保证金：10x 止损抬到价格 +1%（空单下移 1%）；峰涨到 30% → 锁 15% → 止损抬到价格 +1.5%；不会倒退。推荐 50%。' },
      { id: 'usVolatileEnabled', group: 'playbook', path: ['playbook', 'usVolatileEnabled'], label: '美股高波动窗口防护', kind: 'select', bool: true, options: ['on', 'off'], rec: 'on',
        hint: '开启：默认 07:30–11:30 ET（07:30–10:30 盘前 / 10:30–11:30 开盘后）新开自动缩仓、提高门槛、放宽止损、拦截大振幅追单（防上下 V 反扫）。只影响新开，不替模型定方向、不替代风控。', example: '当前若在窗口内：仓位×0.7、门槛+0.03、止损宽×1.2；1h 振幅/ATR≥2.0 → 该标的新开被拦（chase guard），等回踩确认。关闭→窗口不生效。推荐开启。' },
      { id: 'usStartHour', group: 'playbook', path: ['playbook', 'usStartHour'], label: '美股高波动窗口 · 开始（ET 时）', unit: 'ET', min: 0, max: 12, step: 0.25, rec: 7.5,
        hint: 'America/New_York 时间；默认 7.5=07:30；窗口周一至周五（周末走周末模式）。', example: '7.5=07:30 ET；当前你所在时区可用右侧时间显示核对；修改后下一 tick 生效。' },
      { id: 'usSplitHour', group: 'playbook', path: ['playbook', 'usSplitHour'], label: '盘前 / 开盘后分界（ET 时）', unit: 'ET', min: 6, max: 16, step: 0.25, rec: 10.5,
        hint: '开始到分界=盘前窗口；分界到结束=刚开盘窗口（同一套防护；UI 分开展示阶段）。', example: '10.5=10:30 ET；7:30–10:30 盘前，10:30–11:30 开盘后。' },
      { id: 'usEndHour', group: 'playbook', path: ['playbook', 'usEndHour'], label: '美股高波动窗口 · 结束（ET 时）', unit: 'ET', min: 8, max: 20, step: 0.25, rec: 11.5,
        hint: '到结束时间窗口自动关闭，恢复常规参数；不会影响已有仓位。', example: '11.5=11:30 ET；过后不再缩仓/提门槛/追单拦截。' },
      { id: 'usSizeMult', group: 'playbook', path: ['playbook', 'usSizeMult'], label: '高波动窗口 · 新开仓位乘数', unit: '%', min: 20, max: 120, step: 5, scale: 100, rec: 70,
        hint: '窗口内自动目标/手动目标 × 此比例（仅新开）；降低 V 反扫时的亏损暴露。', example: '70%：当前手动 30% → 新开目标 1.79U×0.7≈1.25U；100%=不缩；推荐 70%。' },
      { id: 'usThresholdAddPct', group: 'playbook', path: ['playbook', 'usThresholdAddPct'], label: '高波动窗口 · 入场门槛提高', unit: '×0.01', min: 0, max: 20, step: 1, rec: 3,
        hint: '窗口内所有新开 conviction 门槛 +此值（按 0.01 计）；要求更强信号，避免噪音扫单。', example: '3 → 门槛 +0.03（0.24→0.27）；推荐 3。调到 0 → 不提高门槛。' },
      { id: 'usStopWidenPct', group: 'playbook', path: ['playbook', 'usStopWidenPct'], label: '高波动窗口 · 止损宽度乘数', unit: '%', min: 80, max: 200, step: 5, scale: 100, rec: 120,
        hint: '窗口内新开止损距离 × 此比例（给 V 反扫留空间；与缩仓配合，避免被插针扫掉；风险上限仍生效）。', example: '120%=止损宽度×1.2（20%→24%）；配合仓位×0.7，止损亏损额约 0.7×1.2=0.84 倍原值。推荐 120%。' },
      { id: 'usChaseGuardAtr', group: 'playbook', path: ['playbook', 'usChaseGuardAtr'], label: '高波动窗口 · V反追单保护（ATR 倍）', unit: '×ATR', min: 1, max: 5, step: 0.1, rec: 2,
        hint: '窗口内若 1h 振幅 或 |现价−1h开盘| ≥ 此×ATR → 该标的本 tick 新开被拦（blocked: us_volatile_chase_guard）；已有仓/平仓不受影响。', example: '2.0：1h 振幅≥2×ATR 不追（大概率上下扫）；调到 3 更宽松，调到 1.5 更严。推荐 2.0。' },
      { id: 'weekendModeEnabled', group: 'playbook', path: ['playbook', 'weekendModeEnabled'], label: '周末区间模式（crypto）', kind: 'select', bool: true, options: ['on', 'off'], rec: 'on',
        hint: '周末（Asia/Shanghai 周六/周日）只对 crypto：RSI 极端做均值回归（高抛低吸）；追极端方向的新开被拦；仓位略缩。非周末不生效。', example: '周末 RSI≤32 → 偏多辅助（+0.05 conviction）；RSI≥68 → 偏空辅助；若模型方向与回归相反 → 拦新开。推荐开启。' },
      { id: 'weekendSizeMult', group: 'playbook', path: ['playbook', 'weekendSizeMult'], label: '周末 · 新开仓位乘数', unit: '%', min: 20, max: 120, step: 5, scale: 100, rec: 85,
        hint: '仅周末 crypto 新开；和周末区间模式配合，降低周末高低震荡的暴露。', example: '85%：30% 手动 → 1.79U×0.85≈1.52U；推荐 85%。' },
      { id: 'weekendRsiLow', group: 'playbook', path: ['playbook', 'weekendRsiLow'], label: '周末超卖阈值（偏多）', unit: 'RSI', min: 10, max: 50, step: 1, rec: 32,
        hint: 'crypto RSI ≤ 此值 → 高抛低吸偏多辅助；只加信心/允许回归方向，不强制反着模型做。', example: 'RSI 28 ≤32 → 若模型做多则 conviction +0.05；若模型还在追空 → 周末追空被拦。推荐 32。' },
      { id: 'weekendRsiHigh', group: 'playbook', path: ['playbook', 'weekendRsiHigh'], label: '周末超买阈值（偏空）', unit: 'RSI', min: 50, max: 95, step: 1, rec: 68,
        hint: 'crypto RSI ≥ 此值 → 高抛低吸偏空辅助；若模型方向为追多 → 拦新开。', example: 'RSI 72 ≥68 → 模型做空则 +0.05；模型做多追高 → 拦。推荐 68。' },
      { id: 'weekendBoostPct', group: 'playbook', path: ['playbook', 'weekendBoostPct'], label: '周末回归 · 信心补偿', unit: '×0.01', min: 0, max: 20, step: 1, rec: 5,
        hint: '周末极端 RSI 且模型方向与高抛低吸一致 → conviction +此值（按 0.01 计）；反向追单直接拦，不加分。', example: '5 → +0.05（0.70→0.75）；推荐 5。' },
      { id: 'volumeRetestEnabled', group: 'playbook', path: ['playbook', 'volumeRetestEnabled'], label: '1h 放量回踩不破辅助', kind: 'select', bool: true, options: ['on', 'off'], rec: 'on',
        hint: '1h 放量（量比≥阈值；快照无量能历史时用振幅/ATR 代理）后回踩不破 EMA20/突破位 → 同向 conviction +补偿；假回踩破位 → 拦该方向追单；不替代模型方向。', example: 'BTC 1h 量比 2.2≥1.8、阳线冲高后回踩 0.5% 守住 EMA20：做多 conviction +0.05；若跌破 → 不再追多。推荐开启。' },
      { id: 'volumeSpikeMult', group: 'playbook', path: ['playbook', 'volumeSpikeMult'], label: '放量阈值（量比 × 20 均量）', unit: '×', min: 1, max: 5, step: 0.1, rec: 1.8,
        hint: '当前 1h 成交量 / 前 20 根均量 ≥ 此值 → 放量；放量是回踩确认的前提。', example: '1.8：最近 1h 量比 2.5 → 放量；下调 1.3 更容易触发（更多噪音），上调 3 更严。推荐 1.8。' },
      { id: 'volumeProxyAtr', group: 'playbook', path: ['playbook', 'volumeProxyAtr'], label: '无量能历史时的振幅代理', unit: '×ATR', min: 0.5, max: 4, step: 0.1, rec: 1.6,
        hint: '快照没有 volumeRatio 时，用 1h (高−低)/ATR ≥ 此值 作为“放量/急拉”代理（面板标 proxy）；有真实量比时优先用量比。', example: '1.6：1h 振幅≥1.6×ATR 视为放量代理；快照当前 BTC volumeRatio 可得时不用代理。推荐 1.6。' },
      { id: 'volumeRetestMinPct', group: 'playbook', path: ['playbook', 'volumeRetestMinPct'], label: '回踩幅度下限', unit: '%', min: 0, max: 3, step: 0.05, rec: 0.15,
        hint: '放量后回踩必须够深（≥此%）才算“回踩”，避免把横盘当回踩。', example: '0.15%：回踩小于 0.15% 不算；推荐 0.15%。' },
      { id: 'volumeRetestMaxPct', group: 'playbook', path: ['playbook', 'volumeRetestMaxPct'], label: '回踩幅度上限', unit: '%', min: 0.2, max: 6, step: 0.1, rec: 1.2,
        hint: '回踩超过此% 视为破位/太深，不算“回踩不破”（反成 failed → 不追该方向）。', example: '1.2%：回踩 0.5% 守住 → hold；回踩 2% 破位 → failed，不追。推荐 1.2%。' },
      { id: 'volumeRetestBoostPct', group: 'playbook', path: ['playbook', 'volumeRetestBoostPct'], label: '放量回踩 · 信心补偿', unit: '×0.01', min: 0, max: 20, step: 1, rec: 5,
        hint: '放量回踩不破且模型方向一致 → conviction +此值（按 0.01）；若方向相反 → 减同样分值；假突破 → 拦该方向。', example: '5 → +0.05；推荐 5。' },
      { id: 'balanceEnabled', group: 'allocation', path: ['balance', 'enabled'], label: '多空均衡 / 对冲辅助', kind: 'select', bool: true, options: ['on', 'off'], rec: 'on',
        hint: '开启：同向过度集中（单边占比/净敞口超限）→ 拦同向新开；反向（对冲）信号 → conviction 补偿 + 仓位乘数，允许其超出单市场配额；不凭空造反向信号。只影响新开。', example: '现 6 空 crypto：净空>60% → 新空被拦；若出现多头信号 → 获 +0.05 信心 & 对冲仓位×1.0；没有多头信号就停止加空，不硬开多。推荐开启。' },
      { id: 'maxSideSharePct', group: 'allocation', path: ['balance', 'maxSideSharePct'], label: '单边持仓占比上限', unit: '%', min: 30, max: 100, step: 1, rec: 70,
        hint: '持仓总数 ≥ minBalancePositions 后，同方向持仓占比 ≥ 此值 → 该方向新开被拦（反向对冲不受限）。', example: '70%：6 仓里同向最多 4 个；5 空 1 多时 83% → 不能再加空；加多（对冲）可。推荐 70%。' },
      { id: 'maxNetExposurePct', group: 'allocation', path: ['balance', 'maxNetExposurePct'], label: '净敞口上限（净多/净空）', unit: '%权益', min: 10, max: 300, step: 5, rec: 60,
        hint: '|多名义−空名义| ÷ 权益 ≥ 此值 → 只拦“继续扩大主导方向”的新开；反向对冲/减仓不受限。', example: '60%：权益 6U 净空≥3.6U 后不再加空；多头对冲可开。现 6 空≈80% → 新空被拦。推荐 60%。' },
      { id: 'minBalancePositions', group: 'allocation', path: ['balance', 'minBalancePositions'], label: '均衡生效最少持仓数', unit: '个', min: 2, max: 20, step: 1, rec: 4,
        hint: '持仓少于这个数时不按“单边占比”拦同向（允许先建 1–3 仓）；达到后才强制分散。净敞口上限不受此限制。', example: '4：前 3 仓可同向；第 4 仓若仍 100% 同向 → 被拦，等对冲/其它方向。推荐 4。' },
      { id: 'hedgeBoostPct', group: 'allocation', path: ['balance', 'hedgeBoostPct'], label: '对冲信号 · 信心补偿', unit: '×0.01', min: 0, max: 30, step: 1, rec: 5,
        hint: '当前净多/净空时，反向候选（对冲）conviction +此值；不改变模型方向，只在有反向信号时加分。', example: '5 → +0.05（0.70→0.75）；现 6 空时，多头候选获加分。推荐 5。' },
      { id: 'hedgeSizeMultPct', group: 'allocation', path: ['balance', 'hedgeSizeMultPct'], label: '对冲腿 · 仓位乘数', unit: '%', min: 30, max: 200, step: 5, rec: 100,
        hint: '反向（对冲）候选新开目标仓位 × 此比例；100%=与同向同等规模，<100 更保守，>100 更积极对冲。', example: '100%：多头对冲仓按当前 30% 目标≈1.79U；50%→≈0.9U；推荐 100%。' },
      { id: 'cryptoWeight', group: 'allocation', path: ['balance', 'cryptoWeight'], label: '加密 · 选择权重', unit: '×', min: 0.1, max: 3, step: 0.05, rec: 1,
        hint: '候选排序分 = conviction × 市场权重 × 对冲加分；权重只影响“先开谁/选谁”，不是概率也不是收益承诺。', example: 'crypto 1.0 vs us 1.1：同为 conviction 0.70，us 分 0.77 > crypto 0.70 → 美股优先；若美股无有效方向仍开 crypto。推荐 1.0。' },
      { id: 'usWeight', group: 'allocation', path: ['balance', 'usWeight'], label: '美股/ETF · 选择权重', unit: '×', min: 0.1, max: 3, step: 0.05, rec: 1.1,
        hint: 'US 股票/ETF（market=us）的市场权重；用于排序分与多空/市场均衡后的优先选择。', example: '1.1：同等 conviction 下优先于 crypto；现持仓全 crypto 时，US 合格信号排序更靠前。推荐 1.1。' },
      { id: 'otherWeight', group: 'allocation', path: ['balance', 'otherWeight'], label: '其它（商品等）· 选择权重', unit: '×', min: 0.1, max: 3, step: 0.05, rec: 0.9,
        hint: '非 crypto / 非 us market 的其它标的权重；同样用于排序分。', example: '0.9：同等 conviction 时排在 crypto/us 之后；推荐 0.9。' },
      { id: 'cryptoMaxSharePct', group: 'allocation', path: ['balance', 'cryptoMaxSharePct'], label: '加密 · 最大持仓占比', unit: '%', min: 5, max: 100, step: 5, rec: 70,
        hint: '允许的 crypto 新开上限 = floor(maxPositions×此%)；达到后 crypto 同向新开被拦，US/其它仍可；反向对冲可超配额。', example: '70%×6=4：最多 4 个 crypto 新仓（同向）；现在 6 crypto → 新 crypto 同向被 market_quota 拦；多头对冲或 US 可开。推荐 70%。' },
      { id: 'usMaxSharePct', group: 'allocation', path: ['balance', 'usMaxSharePct'], label: '美股/ETF · 最大持仓占比', unit: '%', min: 5, max: 100, step: 5, rec: 70,
        hint: '允许的 us 市场新开上限 = floor(maxPositions×此%)；用于防止全押美股。', example: '70%×6=4：最多 4 个 US 同向新仓；超出则 US 新开被 market_quota 拦，crypto/其它可。' },
      { id: 'otherMaxSharePct', group: 'allocation', path: ['balance', 'otherMaxSharePct'], label: '其它 · 最大持仓占比', unit: '%', min: 5, max: 100, step: 5, rec: 40,
        hint: '其它市场最大占比（商品等）；防止冷门品种过度集中。', example: '40%×6=2：最多 2 个其它市场新仓；推荐 40%。' },
      { id: 'manualNotionalUsd', group: 'allocation', path: ['sizing', 'manualNotionalUsd'], label: '固定单笔名义（0=按百分比）', unit: 'U', min: 0, max: 1000000, step: 100, rec: 0,
        hint: '>0：新开目标名义 = 此 U 数（再乘市场/时段/对冲乘数），忽略上方 auto/手动%目标；适合面值从几 U 到几百 U、几千 U、几万 U 的不同资金规模。仍受单标的/总敞口/流动性/最小名义约束，自动/手动均可生效；0=按上方拨盘。', example: '0=按 30% 目标；50→每笔目标 50U（1000U 账户）；5000→每笔 5000U（10万U 账户）；50000→每笔 5万U（需相应权益/流动性/上限；会受 maxSymbolPct/maxGrossPct/流动性上限约束）。' },
      { id: 'minSinglePositionPct', group: 'allocation', path: ['sizing', 'minSinglePositionPct'], label: '单标的仓位最小比例（固定死）', unit: '%权益', min: 5, max: 50, step: 1, scale: 100, rec: 20,
        hint: '硬下限（%模式/auto/手动都生效）：目标名义不低于 权益×此比例；hedge/weekend/时段乘数把目标压低时也会被抬回这个下限；低于下限 90% 的碎仓直接跳过，不再开 0.09U 保证金的小单。小资金（<smallBookUsd）以比例为主。', example: '20%：权益 5.84U → 每笔目标 ≥1.17U；手动 30%（1.75U）时按 30%；若对冲/周末乘数把它压到 0.5U → 抬回 1.17U；COIN 目标 1.75U → 一手 0.01≈0.92U 太小 → 取 0.02≈1.85U（保证金≈0.18U，不再 0.09U）。推荐 20%。' },
      { id: 'smallBookUsd', group: 'allocation', path: ['sizing', 'smallBookUsd'], label: '小资金阈值（低于=比例优先）', unit: 'U', min: 20, max: 1000, step: 20, rec: 100,
        hint: '权益 < 此值：小资金，按「最小比例」为主，不套用大资金的固定美元下限；权益 ≥ 此值：大资金，固定名义模式还会启用 minSinglePositionUsd 绝对下限。', example: '100U：5.84U / 50U 账户按比例（20% 下限）；≥100U 账户的固定名义（如填 5U）会被 minSinglePositionUsd=25U 抬到 25U。推荐 100U。' },
      { id: 'minSinglePositionUsd', group: 'allocation', path: ['sizing', 'minSinglePositionUsd'], label: '大资金/固定名义 · 单标的最小名义', unit: 'U', min: 0, max: 1000, step: 5, rec: 25,
        hint: '仅当 权益≥smallBookUsd 且用固定名义（manualNotionalUsd>0）时生效：固定名义目标不低于此 U 数；%模式仍以 minSinglePositionPct 为准（大资金 20% 通常已远大于此值）。小资金账户不受此美元下限限制。', example: '25U：1000U 账户填固定 5U → 实际目标 25U（避免大账户开 5U 碎片）；100U 账户仍可按 20% 比例；推荐 25U。' },
      { id: 'trendAlignEnabled', group: 'trend', path: ['trendAlign', 'enabled'], label: '阶段趋势对齐（上升→多 / 下降→空）', kind: 'select', bool: true, options: ['on', 'off'], rec: 'on',
        hint: '开启后覆盖 model_primary 的 12h 宏观方向：trendUp→做多、trendDown→做空（仍需经典净分 classicNet 同向且 ≥ 阈值）；趋势但经典未确认→观望；非趋势（shock/range/squeeze）默认观望。只影响新开，旧仓不自动反手。', example: '趋势上涨：若经典净分为正且≥0.08 → 做多（如 LDO +0.218、FLOKI +0.204）；不再因为 12h 模型空而显示/做空。趋势下跌：经典净分≤-0.08 → 做空（BTC -0.195、INJ -0.153）。推荐开启。' },
      { id: 'trendMinClassic', group: 'trend', path: ['trendAlign', 'minClassic'], label: '趋势对齐 · 经典净分门槛', unit: '|net|', min: 0, max: 0.5, step: 0.01, rec: 0.08,
        hint: '趋势方向 + 经典净分（classicNet）同向且绝对值 ≥ 此值，才给出趋势方向；低于此值 → 空仓观望（不逆势做空）。', example: '0.08：LDO +0.218/FLOKI +0.204/TAO +0.169 → 做多；BTC -0.195/INJ -0.153 → 做空；|classicNet| <0.08 → 观望。门槛越低方向越多、越激进；推荐 0.08。' },
      { id: 'trendFlatNonTrend', group: 'trend', path: ['trendAlign', 'flatNonTrend'], label: '非趋势阶段 · 观望（不逆势/不追震荡）', kind: 'select', bool: true, options: ['on', 'off'], rec: 'on',
        hint: 'on：shock/range/squeeze 阶段不给新方向（观望）；off：保留模型/经典原方向。趋势阶段不受此项影响。', example: 'on：EIGEN 处于 shock → 观望，不再显示做空；off：保留模型方向（可能仍空）。推荐 on。' },
      { id: 'trendStopAtrMult', group: 'trend', path: ['trendAlign', 'stopAtrMult'], label: '趋势对齐 · 止损 ATR 倍数', unit: '×ATR', min: 0.5, max: 3, step: 0.1, rec: 1.2,
        hint: '趋势对齐新开的止损距离 = ATR × 此值；目标按 R 倍数。', example: '1.2×ATR：常规给趋势回踩留空间；高波动可调 1.5；推荐 1.2。' },
      { id: 'trendTarget1R', group: 'trend', path: ['trendAlign', 'target1R'], label: '趋势对齐 · 目标1（R 倍数）', unit: 'R', min: 0.8, max: 4, step: 0.1, rec: 1.5,
        hint: '目标1 = 入场 ± 止损距离 × 此 R；目标2 另设。', example: '1.5R：止损 1.2×ATR → 目标1 1.8×ATR；推荐 1.5。' },
      { id: 'trendTarget2R', group: 'trend', path: ['trendAlign', 'target2R'], label: '趋势对齐 · 目标2（R 倍数）', unit: 'R', min: 0.8, max: 6, step: 0.1, rec: 2.2,
        hint: '目标2 = 入场 ± 止损距离 × 此 R；应 ≥ 目标1。', example: '2.2R：目标2 2.64×ATR；推荐 2.2。' },
      { id: 'forcedEntryEnabled', group: 'force', path: ['forcedEntry', 'enabled'], label: '强制开仓阀门（不再无限等待）', kind: 'select', bool: true, options: ['on', 'off'], rec: 'on',
        hint: '开启：会话运行且连续 afterMinutes 分钟未达 minPositions 仓 → 强制开 1 笔（选可负担的最佳候选，提升 conviction 到门槛之上，移除该标的的信号/均衡软拦截；硬闸门 maxPositions/热度/冻结/对账/recovery 仍生效）。不会伪造成交，仍受交易所手数/保证金/最小名义限制。', example: '权益 5.85U、空仓 15 分钟 → 强开 1 笔（约 20% 权益/1.17U 最小）；若一手就超 1.75× 目标会跳过该标的、换可负担的候选（如低价币）。推荐开启。' },
      { id: 'forceAfterMinutes', group: 'force', path: ['forcedEntry', 'afterMinutes'], label: '强制开仓 · 等待分钟', unit: '分钟', min: 1, max: 240, step: 1, rec: 15,
        hint: '连续无开仓（从本轮开始或最后一笔开仓算）超过此分钟且持仓 < forceMinPositions → 触发强制开仓。', example: '15：空仓 15 分钟就强开；调到 5 更快；调到 60 更耐心。推荐 15。' },
      { id: 'forceMinPositions', group: 'force', path: ['forcedEntry', 'minPositions'], label: '强制开仓 · 最少持仓数', unit: '个', min: 1, max: 10, step: 1, rec: 2,
        hint: '持仓少于这个数且超时 → 强制开 1 笔；达到后不再按超时强开。', example: '2：至少推到 2 仓（多空各 1 见下项）；推荐 2。' },
      { id: 'forceBothSides', group: 'force', path: ['forcedEntry', 'bothSides'], label: '多空都要有 · 一边倒时小仓对冲', kind: 'select', bool: true, options: ['on', 'off'], rec: 'on',
        hint: '开启：持仓 ≥ forceSideMinPositions 且全多/全空 → 强制加一笔反向“对冲腿”（优先原模型反向/超买超卖；小仓 hedgeSizePct，非趋势主仓）。另 trendAlign 也会生成最多 hedgeMax 个对冲腿。', example: '7 多 0 空 → 加 1 笔小仓空对冲（约 30% 目标、min 比例地板）；空一边倒 → 加小仓多对冲。推荐开启。' },
      { id: 'forceSideMinPositions', group: 'force', path: ['forcedEntry', 'sideMinPositions'], label: '对冲触发 · 最少同侧持仓', unit: '个', min: 1, max: 10, step: 1, rec: 1,
        hint: '持仓数达到此值且某方向为 0 → 触发反向对冲腿。', example: '1：只要有 1 个多仓且 0 空 → 立即强制加小仓空对冲（多空都有）；推荐 1。' },
      { id: 'forceHedgeSizePct', group: 'force', path: ['forcedEntry', 'hedgeSizePct'], label: '对冲腿仓位（相对目标）', unit: '%', min: 10, max: 100, step: 5, rec: 30,
        hint: '强制对冲腿的仓位乘数（再受单标的最小比例地板约束）；不是趋势主仓，建议小仓。', example: '30%：目标 30%×30%=9% → 小资金 20% 地板抬到 20% 权益；推荐 30%。' },
      { id: 'forceMaxPriceUsd', group: 'force', path: ['forcedEntry', 'maxPriceUsd'], label: '强制开仓 · 可负担价格上限', unit: 'U', min: 0.01, max: 1000, step: 1, rec: 50,
        hint: '强制开仓/对冲优先选 价格 ≤ 此值的标的，避免小资金被 BTC/高价股的一手最小合约（一手 > 目标 1.75×）卡住；不改变正常候选的价格限制。', example: '50：优先低价币/ETF；BTC(47k)/AVGO(390)/META(715) 不用于强开；FARTCOIN(0.07)/PUMP(0.0026)/LDO(0.21) 可。推荐 50。' },
    ]
    const riskDialRead = (obj, path) => path.reduce((o, k) => (o == null ? undefined : o[k]), obj)
    const riskDialWrite = (obj, path, value) => {
      let cur = obj
      for (let i = 0; i < path.length - 1; i++) { cur[path[i]] = cur[path[i]] && typeof cur[path[i]] === 'object' ? cur[path[i]] : {}; cur = cur[path[i]] }
      cur[path[path.length - 1]] = value
    }
    function RiskControlsPanel({ state }) {
      const snap = state.snapshot ?? {}
      const stats = snap.stats ?? {}
      const live = Boolean(snap.venue?.live)
      const eqNow = live ? Number(snap.reconcile?.equity ?? stats.equity ?? 0) : Number(stats.equity ?? 0)
      const totals = stats.book?.totals ?? {}
      // Live book.positions can be empty while real OKX positions are still open
      // (live state is remote-authoritative). Fall back to stats.openPositions /
      // reconcile.remotePositions so the control center shows real count + heat.
      const panelBook = Array.isArray(stats.book?.positions) && stats.book.positions.length ? stats.book.positions : (Array.isArray(stats.openPositions) ? stats.openPositions : [])
      const liveRemoteCount = live && Array.isArray(snap.reconcile?.remotePositions) ? snap.reconcile.remotePositions.length : 0
      const [controls, setControls] = React.useState(null)
      const [draft, setDraft] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState('')
      const [err, setErr] = React.useState('')
      const toDraft = (c) => {
        const d = {}
        for (const row of RISK_DIAL_ROWS) {
          const raw = riskDialRead(c ?? {}, row.path)
          if (row.kind === 'select') d[row.id] = row.bool ? (raw === true || raw === 'on' ? 'on' : 'off') : (raw ?? row.rec)
          else if (raw === undefined || raw === null || !Number.isFinite(Number(raw))) d[row.id] = row.rec
          else d[row.id] = Number((Number(raw) * row.scale).toFixed(row.step < 0.01 ? 4 : row.step < 0.1 ? 2 : row.step < 1 ? 2 : 1))
        }
        return d
      }
      React.useEffect(() => {
        let stop = false
        readJson(`${API}/controls`).then(next => { if (!stop && next?.ok) { setControls(next); setDraft(toDraft(next)); } })
          .catch(e => { if (!stop) setErr(String(e?.message ?? e)) })
        return () => { stop = true }
      }, [])
      if (!draft) return h('div', { 'data-risk-controls': 'true', style: { fontSize: 10, color: MUTED, padding: '8px 10px', border: `1px dashed ${LINE}`, borderRadius: 9 } }, err ? `风控拨盘加载失败：${err}` : '风控 & 仓位限制拨盘加载中…（不阻塞其它页签）')
      const maxHeat = Number(draft.maxHeatPct ?? 8)
      const computedHeat = panelBook.reduce((sum, p) => {
        const qty = Math.abs(Number(p.qty) || 0)
        const px = Number(p.price ?? p.mark ?? p.entry) || 0
        const stop = Number(p.stop)
        if (!(qty > 0 && px > 0 && stop > 0)) return sum
        return sum + Math.max(0, p.side === 'long' ? px - stop : stop - px) * qty
      }, 0)
      const heatPct = Number.isFinite(Number(totals.riskAtStopPct)) ? Number(totals.riskAtStopPct) : (eqNow > 0 ? computedHeat / eqNow * 100 : 0)
      const openCount = live ? Math.max(liveRemoteCount, panelBook.length) : panelBook.length
      const save = async () => {
        setBusy(true); setMsg(''); setErr('')
        try {
          const payload = { risk: {}, sizing: {} }
          for (const row of RISK_DIAL_ROWS) {
            const v = draft[row.id]
            const canonical = row.kind === 'select' ? (row.bool ? (v === 'on' || v === true) : v) : Number(v) / (row.scale || 1)
            if (row.path[0] === 'risk') riskDialWrite(payload.risk, row.path.slice(1), canonical)
            else if (row.path[0] === 'sizing') riskDialWrite(payload.sizing, row.path.slice(1), canonical)
            else riskDialWrite(payload, row.path, canonical)
          }
          const res = await postJson('controls/apply', payload, 20000)
          if (!res?.ok) throw new Error(res?.error ?? '保存失败')
          setControls(res); setDraft(toDraft(res))
          setMsg('已保存并热生效：下一 tick（≤约60秒）重新 loadConfig 后按新值计算；无需重启/重开仓；已有持仓不重算。')
        } catch (e) { setErr(String(e?.message ?? e)) } finally { setBusy(false) }
      }
      const resetRec = () => {
        const d = {}
        for (const row of RISK_DIAL_ROWS) d[row.id] = row.kind === 'select' ? row.rec : row.rec
        setDraft(d); setMsg('已填入推荐值（尚未保存；点“保存并热生效”才写入）。')
      }
      return h('details', { 'data-risk-controls': 'true', open: true, style: { marginTop: 2, border: `1px solid ${LINE}`, borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)', padding: '8px 10px' } },
        h('summary', { style: { cursor: 'pointer', fontSize: 11.5, fontWeight: 700, color: INK } }, '风控 & 仓位限制拨盘 — 全部可手动（推荐值 + 说明 + 例子；保存后下一 tick 热生效，无需重启）'),
        h('div', { style: { fontSize: 9.5, color: MUTED, lineHeight: 1.65, margin: '6px 0' } },
          `当前 ${live ? '实盘' : '纸面'}权益 ${fmtMoney(eqNow)} U · 持仓 ${openCount} / ${draft.maxPositions} · 组合止损热 ${heatPct.toFixed(2)}% / 上限 ${maxHeat}% · `,
          heatPct > maxHeat
            ? h('b', { 'data-heat-block': 'true', style: { color: UP } }, `超限 → 新开仓会被 portfolio_block 拦住；调到 >${heatPct.toFixed(2)}% 或先降低热度才可开新仓。`)
            : h('b', { 'data-heat-ok': 'true', style: { color: DOWN } }, '未超组合热度上限（仍可能受其它闸门/信号限制）。'),
          h('div', { style: { marginTop: 4 } }, '每一项都能手动改：滑块 / 数字框 → 保存并热生效。默认值/推荐值只是建议，不是强制；调大额度或调低阈值会更激进，自己决定。保存后引擎在下一 tick（≤约60秒）重新读取 config；不自动平仓/不加仓已有持仓；冻结/冷却从下次触发起用新时长（已开始的倒计时不追溯）。'),
          h('div', { style: { marginTop: 3 } }, '范围：组合闸门、风控触发/动作/冷却/冻结、单标的仓位与风险预算、逐仓杠杆、模型入场 conviction 阈值。模型自身高置信阈值（12h ≈0.1433，随模型/周期）来自模型报告，是另一回事；单标的 auto/手动目标仍用上方「仓位拨盘」。'),
        ),
        RISK_DIAL_GROUPS.map(g => h('div', { key: g.id, style: { marginTop: 8 } },
          h('div', { style: { fontSize: 10.5, fontWeight: 700, color: BRAND, padding: '3px 0' } }, g.title),
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', gap: 7 } },
            RISK_DIAL_ROWS.filter(r => r.group === g.id).map(row => h('div', { key: row.id, 'data-control-row': row.id, style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 4 } },
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
                h('span', { style: { fontSize: 10, fontWeight: 650, color: INK } }, row.label),
                h('span', { style: { fontSize: 8.5, color: MUTED } }, `推荐 ${row.rec}${row.unit ? ' ' + row.unit : ''}`),
                h('span', { style: { marginLeft: 'auto', fontSize: 8.5, color: MUTED } }, row.id)),
              row.kind === 'select'
                ? h('select', { 'data-control-input': row.id, value: draft[row.id] ?? row.rec, onChange: e => setDraft(p => ({ ...p, [row.id]: e.target.value })), style: { fontSize: 10, padding: '3px 5px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-base)', color: INK } },
                  (row.options ?? []).map(o => h('option', { key: o, value: o }, ({ derisk: 'derisk · 每次减半', freeze: 'freeze · 暂停新开', notify: 'notify · 仅提示', stop: 'stop · 停止本轮', lock: 'lock · 锁半仓利润', on: 'on · 开启自动锁盈', off: 'off · 关闭自动锁盈' })[o] ?? o)))
                : h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
                  h('input', { type: 'range', 'data-control-input': row.id, min: row.min, max: row.max, step: row.step, value: draft[row.id], onChange: e => setDraft(p => ({ ...p, [row.id]: Number(e.target.value) })), style: { flex: 1, minWidth: 80, accentColor: BRAND } }),
                  h('input', { type: 'number', 'data-control-number': row.id, min: row.min, max: row.max, step: row.step, value: draft[row.id], onChange: e => { const v = Number(e.target.value); if (Number.isFinite(v)) setDraft(p => ({ ...p, [row.id]: Math.max(row.min, Math.min(row.max, v)) })) }, style: { width: 58, fontSize: 10, textAlign: 'right', fontVariantNumeric: 'tabular-nums', padding: '2px 4px', borderRadius: 5, border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-base)', color: INK } }),
                  h('span', { style: { fontSize: 8.5, color: MUTED, minWidth: 26 } }, row.unit)),
              h('div', { style: { fontSize: 8.7, color: MUTED, lineHeight: 1.5 } }, `影响：${row.hint}`),
              h('div', { style: { fontSize: 8.7, color: MUTED, lineHeight: 1.5 } }, `例：${row.example}`),
            ))))),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 9 } },
          h('button', { type: 'button', 'data-risk-controls-save': 'true', disabled: busy, onClick: () => { void save() }, style: { fontSize: 10.5, fontWeight: 650, padding: '5px 13px', borderRadius: 7, border: `1px solid ${BRAND}`, background: busy ? MUTED : BRAND, color: '#fff', cursor: busy ? 'wait' : 'pointer' } }, busy ? '保存中…' : '保存并热生效'),
          h('button', { type: 'button', 'data-risk-controls-recommend': 'true', onClick: resetRec, style: { fontSize: 10, padding: '5px 10px', borderRadius: 7, border: `1px solid ${LINE}`, background: 'transparent', color: MUTED, cursor: 'pointer' } }, '填入推荐值（不自动保存）'),
          h('span', { style: { fontSize: 9, color: MUTED } }, `改动后实时生效 = 下一 tick 生效；当前已有 ${openCount} 个${live ? '实盘' : '纸面'}仓不会被重算/重开。`),
          msg ? h('span', { 'data-risk-controls-msg': 'true', style: { fontSize: 9.5, color: DOWN } }, msg) : null,
          err ? h('span', { 'data-risk-controls-err': 'true', style: { fontSize: 9.5, color: UP } }, `失败：${err}`) : null),
      )
    }

    function PlaybookPanel({ state }) {
      const snap = state.snapshot ?? {}
      const [fallback, setFallback] = React.useState(null)
      const [fallbackBalance, setFallbackBalance] = React.useState(null)
      React.useEffect(() => {
        if (snap.playbook) return undefined
        let stop = false
        readJson(`${API}/playbook`).then(r => { if (!stop && r?.ok) { setFallback(r.playbook); setFallbackBalance(r.balance ?? null) } }).catch(() => {})
        return () => { stop = true }
      }, [snap.ts, snap.playbook])
      const pb = snap.playbook ?? fallback
      if (!pb) return h('div', { 'data-playbook': 'true', style: { fontSize: 10, color: MUTED, padding: '7px 9px', border: `1px dashed ${LINE}`, borderRadius: 9 } }, '时段与形态辅助：等待下一 tick 快照…（不影响其它页签）')
      const adHoc = !snap.playbook
      const sessionNow = snap.session ?? {}
      const bal = snap.balance ?? fallbackBalance
      const us = pb.us ?? {}
      const wk = pb.weekend ?? {}
      const vol = pb.volume ?? {}
      const held = [...(snap.stats?.openPositions ?? []), ...(snap.reconcile?.remotePositions ?? [])].map(p => String(p.key ?? ''))
      const top = (snap.instruments ?? []).filter(i => i.signal?.direction && i.signal.direction !== 'flat').sort((a, b) => Number(b.signal?.conviction ?? 0) - Number(a.signal?.conviction ?? 0)).slice(0, 6).map(i => String(i.key ?? ''))
      const keys = [...new Set([...held, ...top])].filter(Boolean).slice(0, 10)
      const num = (v, d = '—') => v == null || v === '' || !Number.isFinite(Number(v)) ? d : v
      const cols = 'minmax(64px,1.1fr) 52px 70px 76px 104px 134px 150px'
      return h('div', { 'data-playbook': 'true', style: { marginTop: 2, border: `1px solid ${LINE}`, borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 6 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 11.5, fontWeight: 700, color: INK } }, '时段与形态辅助 — 美股盘前/开盘 V 反扫、周末高抛低吸、1h 放量回踩'),
          h('span', { style: { fontSize: 9, color: MUTED } }, '辅助层只影响新开仓；不覆盖模型方向/不替代风控/不动已有仓；下一 tick 生效'),
          adHoc ? h('span', { 'data-playbook-adhoc': 'true', style: { fontSize: 9, color: WARN, fontWeight: 650 } }, `会话 ${sessionNow.status ?? '—'}${sessionNow.stopReason ? '（' + sessionNow.stopReason + '）' : ''}：当前无新 tick，以下按最近快照+当前时间估算；重新启动 run 后才实际作用于新开仓。`) : null),
        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', fontSize: 9.5 } },
          h('span', { 'data-playbook-us': us.active ? 'active' : 'idle', style: { padding: '2px 7px', borderRadius: 6, border: `1px solid ${us.active ? WARN : LINE}`, color: us.active ? WARN : MUTED } }, `美股高波动窗口 ${us.window ?? '—'} · ${us.weekday ?? ''} ${us.localTime ?? ''} ET · ${us.active ? (us.phase === 'premarket' ? '盘前生效' : '开盘后生效') : '未激活'}`),
          h('span', { 'data-playbook-weekend': wk.active ? 'active' : 'idle', style: { padding: '2px 7px', borderRadius: 6, border: `1px solid ${wk.active ? BRAND : LINE}`, color: wk.active ? BRAND : MUTED } }, `周末区间 ${wk.active ? '生效' : '未激活'} · ${wk.weekday ?? ''} ${wk.localTime ?? ''} (${wk.zone ?? 'Asia/Shanghai'})`),
          h('span', { style: { padding: '2px 7px', borderRadius: 6, border: `1px solid ${LINE}`, color: MUTED } }, `1h 放量回踩 ${vol.enabled ? '开启' : '关闭'} · 量比≥${vol.spikeMult ?? '—'}× / 代理≥${vol.proxyAtr ?? '—'}×ATR`),
        ),
        h('div', { style: { fontSize: 9.2, color: MUTED, lineHeight: 1.6 } },
          h('div', null, us.note ?? '—'),
          h('div', null, wk.note ?? '—'),
          h('div', null, vol.note ?? '—'),
          h('div', { style: { marginTop: 2 } }, '生效规则：' + (us.active ? `美股窗口内 仓位×${us.sizeMult} / 门槛+${Number(us.thresholdAdd ?? 0).toFixed(2)} / 止损宽×${us.stopWidenMult} / 1h 振幅或延伸≥${us.chaseGuardAtr}×ATR 拦追单；` : '美股窗口未生效；') + (wk.active ? `周末 crypto 仓位×${wk.sizeMult}，RSI≤${wk.rsiLow} 偏多 / ≥${wk.rsiHigh} 偏空，反向追单拦；` : '') + (vol.enabled ? `放量回踩不破同向 +${Number(vol.boost ?? 0).toFixed(2)}、反向 −${Number(vol.boost ?? 0).toFixed(2)}，假回踩拦同向；` : '') + '已有仓按原止损/锁盈管理。'),
        ),
        bal ? h('div', { 'data-balance': 'true', style: { fontSize: 9.3, color: MUTED, lineHeight: 1.6, padding: '6px 8px', borderRadius: 8, border: `1px solid ${LINE}` } },
          h('b', { style: { color: INK } }, '多空均衡 / 对冲 / 市场权重：'),
          `多 ${bal.longCount} / 空 ${bal.shortCount} · 净${bal.netNotional >= 0 ? '多' : '空'} ${Math.abs(Number(bal.netExposurePct ?? 0)).toFixed(1)}%（上限 ${bal.maxNetExposurePct}%）· 同向占比 多${bal.sideSharePct?.long ?? 0}% / 空${bal.sideSharePct?.short ?? 0}%（上限 ${bal.maxSideSharePct}%，≥${bal.minBalancePositions} 仓生效）· 市场 crypto ${bal.marketCounts?.crypto ?? 0}/${bal.marketCaps?.crypto ?? '—'} · us ${bal.marketCounts?.us ?? 0}/${bal.marketCaps?.us ?? '—'} · other ${bal.marketCounts?.other ?? 0}/${bal.marketCaps?.other ?? '—'} · 权重 crypto ${bal.weights?.crypto} / us ${bal.weights?.us} / other ${bal.weights?.other} · 对冲 +${bal.hedgeBoostPct}/100 信心、仓位×${Number(bal.hedgeSizeMultPct ?? 100) / 100}。`,
          h('div', { style: { marginTop: 2 } }, bal.note ?? '')) : null,
        keys.length
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2, overflowX: 'auto' } },
            h('div', { style: { display: 'grid', gridTemplateColumns: cols, gap: 6, fontSize: 8.2, color: MUTED, padding: '2px 4px', borderBottom: `1px solid ${LINE}`, minWidth: 700 } },
              [['标的', 'left'], ['RSI', 'right'], ['1h量比/代理', 'right'], ['1h振幅/ATR', 'right'], ['周末回归', 'left'], ['放量回踩', 'left'], ['辅助动作', 'left']].map(([label, align]) => h('span', { key: label, style: { textAlign: align } }, label))),
            keys.map(key => {
              const row = pb.perSymbol?.[key] ?? {}
              const rev = row.reversion ? `${row.reversion.desired === 'long' ? '偏多' : '偏空'}·RSI ${row.reversion.rsi}` : '—'
              const ret = row.retest ? (row.retest.status === 'hold' ? `回踩不破→${row.retest.direction === 'long' ? '偏多' : '偏空'}` : `假回踩/未守住→不追${row.retest.direction === 'long' ? '多' : '空'}`) : '—'
              const app = row.applied
              const bapp = bal?.perSymbol?.[key]?.applied
              const btext = bapp ? `${bapp.blocked ? ` · 均衡拦(${bapp.blocked})` : ''}${bapp.convictionDelta ? ` · 对冲信心${bapp.convictionDelta > 0 ? '+' : ''}${bapp.convictionDelta}` : ''}${bapp.sizeMult && bapp.sizeMult !== 1 ? ` · 对冲仓×${bapp.sizeMult}` : ''}` : ''
              const act = (app ? `${app.block ? `拦截(${app.block})` : '放行'}${app.convictionDelta ? ` · 信心${app.convictionDelta > 0 ? '+' : ''}${app.convictionDelta}` : ''}${app.stopWidened ? ' · 止损放宽' : ''}` : '—') + btext
              return h('div', { key, style: { display: 'grid', gridTemplateColumns: cols, gap: 6, fontSize: 9, padding: '3px 4px', borderBottom: `1px solid ${LINE}`, minWidth: 700, alignItems: 'center' } },
                h('b', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, key),
                h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, num(row.rsi)),
                h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' }, title: row.spikeProxy ? '无量比历史，用振幅/ATR代理' : '' }, row.volumeRatio != null ? `${row.volumeRatio}×${row.spike ? ' 放量' : ''}` : (row.spike ? `代理 ${row.barRangeAtr}×` : num(row.barRangeAtr) + '×')),
                h('span', { style: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, num(row.barRangeAtr)),
                h('span', { style: { color: row.reversion ? BRAND : MUTED } }, rev),
                h('span', { style: { color: row.retest ? (row.retest.status === 'hold' ? DOWN : WARN) : MUTED } }, ret),
                h('span', { style: { color: app?.block ? UP : MUTED } }, act))
            }),
            h('div', { style: { fontSize: 8.5, color: MUTED, lineHeight: 1.5 } }, '辅助动作是“本 tick 实际作用”：拦截=该标的新开被拦（不拦已有仓/平仓）；信心±=conviction 调整；止损放宽=新开止损距离×美股窗口乘数。1h 量能历史不可得时以 1h 振幅/ATR 代理并标“代理”。'),
          )
          : null,
      )
    }

    function LimitStatusPanel({ state }) {
      const snap = state.snapshot ?? {}
      const [ctrl, setCtrl] = React.useState(null)
      const [play, setPlay] = React.useState(null)
      const [live, setLive] = React.useState(null)
      React.useEffect(() => {
        let stop = false
        const load = () => {
          Promise.all([
            readJson(`${API}/controls`).catch(() => null),
            readJson(`${API}/playbook`).catch(() => null),
            readJson(`${API}/live/account`).catch(() => null),
          ]).then(([c, p, a]) => { if (!stop) { if (c?.ok) setCtrl(c); if (p?.ok) setPlay(p); if (a?.ok) setLive(a) } })
        }
        void load()
        const timer = setInterval(load, 12000)
        return () => { stop = true; clearInterval(timer) }
      }, [])
      const c = ctrl ?? {}
      const risk = c.risk ?? snap.config?.risk ?? {}
      const bcfg = c.balance ?? snap.config?.balance ?? {}
      const siz = c.sizing ?? snap.config?.sizing ?? {}
      const positions = snap.stats?.openPositions?.length ? snap.stats.openPositions : (snap.stats?.book?.positions ?? [])
      const livePos = Array.isArray(live?.positions) ? live.positions : []
      const liveKnown = Boolean(live && Array.isArray(live.positions))
      // 实时持仓与旧均衡统计不一致时（如刚平光/重启、旧快照还是 6 笔），忽略旧
      // 多空统计，避免把“幽灵 6 仓”的 82.7%/crypto 6/1 当成当前限制。
      const balRaw = play?.balance ?? snap.balance
      const balStale = Boolean(balRaw && liveKnown && Number(balRaw.total ?? -1) !== livePos.length)
      const bal = balStale ? null : balRaw
      const posCount = liveKnown ? livePos.length : positions.length
      const equity = Number(live?.equity ?? snap.reconcile?.equity ?? snap.stats?.equity ?? 0)
      const livePx = Object.fromEntries(livePos.map(p => [String(p.key ?? ''), Number(p.price)]))
      const heat = liveKnown && livePos.length === 0 ? 0 : positions.reduce((sum, p) => {
        const qty = Math.abs(Number(p.qty) || 0)
        const px = Number(livePx[p.key] ?? p.price ?? p.entry) || 0
        const stop = Number(p.stop)
        if (!(qty > 0 && px > 0 && stop > 0)) return sum
        return sum + Math.max(0, p.side === 'long' ? px - stop : stop - px) * qty
      }, 0)
      const heatPct = equity > 0 ? (heat / equity) * 100 : 0
      const maxPositions = Math.max(1, Number(risk.maxPositions ?? 6))
      const maxHeat = Math.max(1, Number(risk.maxHeatPct ?? 8))
      const maxPerMarket = Math.max(1, Number(risk.maxPerMarket ?? 8))
      const maxSameSide = Math.max(1, Number(risk.maxSameSide ?? 10))
      const blockers = []
      const add = (id, label, current, limit, adjust, suggested, param) => blockers.push({ id, label, current, limit, adjust, suggested, param })
      if (posCount >= maxPositions) add('maxPositions', '最大同时持仓数', `${posCount} / ${maxPositions}`, String(maxPositions), `把「最大同时持仓数」调到 ≥${posCount + 1}，或先平掉/减掉一仓`, posCount + 1, 'risk.maxPositions')
      if (heatPct >= maxHeat) add('maxHeatPct', '组合止损热度', `${heatPct.toFixed(2)}%`, `${maxHeat}%`, `把「组合止损热度上限」调到 >${heatPct.toFixed(2)}%（当前 ${maxHeat}%），或先降低持仓热度`, Math.ceil(heatPct * 10) / 10 + 0.5, 'risk.maxHeatPct')
      if (bal?.enabled) {
        const netAbs = Math.abs(Number(bal.netExposurePct ?? 0))
        const maxNet = Number(bal.maxNetExposurePct ?? bcfg.maxNetExposurePct ?? 60)
        const total = Number(bal.total ?? posCount)
        const minBal = Number(bal.minBalancePositions ?? bcfg.minBalancePositions ?? 4)
        // Net cap is a "book is already built" guard: do NOT block a 1-position
        // book (a 30% manual position would always exceed a 10–60% cap).
        if (bal.dominantSide && total >= minBal && netAbs >= maxNet) add('balance_net_exposure', '净敞口上限', `${netAbs.toFixed(1)}%`, `${maxNet}%`, `把「净敞口上限」调到 ≥${Math.ceil(netAbs)}%（当前 ${maxNet}%），或先平/减主导方向仓，或等反向信号加对冲；当前 ${bal.dominantSide === 'short' ? '净空' : '净多'}`, Math.ceil(netAbs), 'balance.maxNetExposurePct')
        if (total >= minBal) {
          const share = Number(bal.dominantSide === 'short' ? bal.sideSharePct?.short : bal.dominantSide === 'long' ? bal.sideSharePct?.long : 0)
          const maxSide = Number(bal.maxSideSharePct ?? bcfg.maxSideSharePct ?? 70)
          if (share >= maxSide) add('balance_side_share', '单边持仓占比上限', `${share}%`, `${maxSide}%`, `把「单边持仓占比上限」调到 ≥${Math.ceil(share)}%（当前 ${maxSide}%），或关闭多空均衡，或平同向/等对冲`, Math.ceil(share), 'balance.maxSideSharePct')
        }
        for (const [mk, label] of [['crypto', '加密'], ['us', '美股/ETF'], ['other', '其它']]) {
          const cnt = Number(bal.marketCounts?.[mk] ?? 0)
          const cap = Number(bal.marketCaps?.[mk] ?? 1)
          if (cnt >= cap) {
            const needPct = Math.min(100, Math.ceil(((cnt + 1) / maxPositions) * 100))
            add('market_quota_' + mk, `${label}市场配额`, `${cnt} / ${cap}`, String(cap), `把「${label}·最大持仓占比」调到 ≥${needPct}%（让配额 ≥${cnt + 1}；当前配额 ${cap}），或平${label}仓；反向对冲豁免配额`, needPct, `balance.${mk}MaxSharePct`)
          }
        }
        const sameSidePos = livePos.filter(p => (p.side ?? 'short') === bal.dominantSide).length || (bal.dominantSide === 'short' ? bal.shortCount : bal.longCount) || 0
        if (sameSidePos >= maxSameSide) add('maxSameSide', '同方向最大持仓数', `${sameSidePos} / ${maxSameSide}`, String(maxSameSide), `把「同方向最大持仓数」调到 ≥${sameSidePos + 1}，或先平同向仓`, sameSidePos + 1, 'risk.maxSameSide')
        const marketCnt = Math.max(...Object.values(bal.marketCounts ?? { crypto: 0, us: 0, other: 0 }).map(Number))
        if (marketCnt >= maxPerMarket) add('maxPerMarket', '单市场最大持仓数', `${marketCnt} / ${maxPerMarket}`, String(maxPerMarket), `把「单市场最大持仓数」调到 ≥${marketCnt + 1}，或先平该市场仓`, marketCnt + 1, 'risk.maxPerMarket')
      }
      const prog = snap.progress ?? {}
      const inherited = Number(prog.inherited ?? 0)
      const opens = Number(prog.opens ?? state.session?.opens ?? 0)
      const maxNew = Math.max(0, maxPositions - posCount)
      const b = bal ?? {}
      const hedgeBoost = Number(b.hedgeBoostPct ?? bcfg.hedgeBoostPct ?? 5)
      const hedgeMult = Number(b.hedgeSizeMultPct ?? bcfg.hedgeSizeMultPct ?? 100)
      const w = b.weights ?? { crypto: bcfg.cryptoWeight, us: bcfg.usWeight, other: bcfg.otherWeight }
      const whyHead = posCount === 0 ? '为什么现在 0 笔（还没新开）' : `为什么还是 ${posCount} 笔`
      const whyBody = blockers.length
        ? `这 ${posCount} 笔里本轮新开 ${opens} 笔、继承上一轮 ${inherited} 笔；旧仓不自动平/反手。当前“同向新开”被上面限制拦住；反向（对冲）新开不拦净敞口/单边占比/市场配额，只要仓位 < 最大持仓且组合热度未超限、且有合格反向信号：最多还可开 ${maxNew} 笔对冲。`
        : (posCount === 0
          ? `当前持仓 0（本轮新开 ${opens} · 继承 ${inherited}）；没有触发最大限制（限额见上），不是被仓位/多空/市场配额拦住。0 笔通常是本轮尚无合格信号 / 新 run 首个 tick 还没完成 / 信号未达门槛，或冷却、风控、热度等其它闸门；等下一 tick 或看诊断。`
          : `这 ${posCount} 笔里本轮新开 ${opens} 笔、继承上一轮 ${inherited} 笔；旧仓不自动平/反手；当前没有触发最大限制，是否继续新开看信号与其它闸门。`)
      // 方向判定：模型原始方向 vs 阶段趋势对齐后的实际方向。
      const inst = snap.instruments ?? []
      const dc = { long: 0, short: 0, flat: 0, other: 0 }
      const rawDc = { long: 0, short: 0, flat: 0, other: 0 }
      let validModels = 0, noForecast = 0
      for (const i of inst) {
        const d = i.signal?.direction
        if (dc[d] !== undefined) dc[d] += 1; else dc.other += 1
        const rd = i.control?.originalModelDirection ?? i.control?.modelDirection ?? i.signal?.originalDirection ?? 'flat'
        if (rawDc[rd] !== undefined) rawDc[rd] += 1; else rawDc.other += 1
        if (i.yuanxi?.valid === true) validModels += 1
        else if (i.yuanxi?.covered === true || i.yuanxi?.reason === 'no_valid_forecast') noForecast += 1
      }
      const ta = snap.trendAlign ?? null
      const activeSignals = inst.filter(i => ['long', 'short'].includes(i.signal?.direction)).sort((x, y) => Number(y.signal?.conviction ?? 0) - Number(x.signal?.conviction ?? 0))
      const us = activeSignals[0]?.yuanxi ?? inst.find(i => i.yuanxi?.entryMs)?.yuanxi ?? {}
      const fmtBatch = ms => Number.isFinite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'
      const ctlMode = inst.find(i => i.control?.mode)?.control?.mode ?? 'model_primary'
      const rawConflicts = inst.filter(i => {
        const md = i.control?.originalModelDirection ?? i.control?.modelDirection ?? i.signal?.originalDirection
        return (md === 'short' && i.regime?.id === 'trendUp') || (md === 'long' && i.regime?.id === 'trendDown')
      })
      const proxyRate = inst.length ? Math.round((inst.filter(i => i.fastPath).length / inst.length) * 100) : 0
      return h('div', { 'data-limits': 'true', style: { marginTop: 2, border: `1px solid ${WARN}`, borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: 5 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 11.5, fontWeight: 700, color: INK } }, '当前限制 / 为什么没新开 / 要放开调什么'),
          h('span', { style: { fontSize: 9, color: MUTED } }, `持仓 ${posCount}（本轮新开 ${opens} · 继承上一轮 ${inherited}）· 可开余量 ${maxNew} 笔 · 实盘权益 ${fmtMoney(equity)}`),
          blockers.length
            ? h('span', { 'data-limit-status': 'blocked', style: { fontSize: 9.5, color: UP, fontWeight: 650, marginLeft: 'auto' } }, `当前同向新开被 ${blockers.length} 项限制拦住`)
            : h('span', { 'data-limit-status': 'ok', style: { fontSize: 9.5, color: DOWN, fontWeight: 650, marginLeft: 'auto' } }, '未触发最大限制（是否开还要看信号/其它闸门）')),
        balStale ? h('div', { 'data-limits-stale': 'true', style: { fontSize: 9.2, color: WARN, lineHeight: 1.55 } }, `多空统计同步中：实时持仓 ${livePos.length} 与旧均衡统计 ${balRaw.total} 不一致（旧快照），已忽略旧的多空/市场配额拦截，不再显示幽灵限制；下一 tick 或 /playbook 刷新后重算。`) : null,
        h('div', { 'data-direction': 'true', style: { fontSize: 9.2, color: MUTED, lineHeight: 1.6, padding: '5px 7px', borderRadius: 7, border: `1px solid ${LINE}` } },
          h('b', { style: { color: INK } }, `方向判定（阶段趋势对齐 ${ta?.enabled ? 'ON' : 'OFF'} · control=${ctlMode}）：`),
          `模型原始 ${validModels}/${inst.length} 有效：多 ${rawDc.long} / 空 ${rawDc.short} / 无有效 ${noForecast}（空仓）；趋势对齐后实际：多 ${dc.long} / 空 ${dc.short} / 空仓 ${dc.flat}${ta?.enabled ? `（覆盖模型 ${ta.overrides} 个）` : ''} · 预测批次 ${fmtBatch(us.entryMs)} → 有效至 ${fmtBatch(us.validUntilMs)}（12h）· fastPath ${proxyRate}%。`,
          h('div', { style: { marginTop: 2 } }, activeSignals.length
            ? `当前有效方向 Top：${activeSignals.slice(0, 8).map(i => { const t = i.trendAlign; if (t?.action === 'align') return `${i.key.replace('USDT', '')} ${t.direction === 'long' ? '多' : '空'} · 趋势对齐(经典净分 ${t.classicNet >= 0 ? '+' : ''}${t.classicNet} · ADX ${t.adx}) · ${t.regime} ret24 ${Number(t.ret24 ?? 0).toFixed(1)}%`; return `${i.key.replace('USDT', '')} ${i.signal.direction === 'short' ? '空' : '多'} ${i.yuanxi?.up != null ? `${(Number(i.yuanxi.up) * 100).toFixed(1)}%↑/${(Number(i.yuanxi.down) * 100).toFixed(1)}%↓` : ''} · 短线${i.regime?.id ?? '—'} ${Number(i.features?.ret24 ?? 0).toFixed(1)}%` }).join('；')}`
            : '当前没有多/空有效方向（全部观望/空仓）。'),
          ta?.enabled
            ? h('div', { style: { marginTop: 2 } }, `阶段规则：trendUp→做多、trendDown→做空（需经典净分同向且≥${ta.minClassic}）；趋势但经典未确认→观望；非趋势→${ta.flatNonTrend ? '观望' : '保留模型'}。模型原始 ${validModels} 个有效里 多 ${rawDc.long}/空 ${rawDc.short}，无有效预测 ${noForecast} 个→空仓；趋势对齐后：做多 ${dc.long} / 做空 ${dc.short} / 观望 ${dc.flat}。上升趋势不再显示做空，下降趋势显示做空；无同向确认/非趋势→空仓。旧仓不自动反手；playbook/balance 只拦/调仓，不改方向。`)
            : h('div', { style: { marginTop: 2 } }, `趋势对齐关闭：方向来自 control=${ctlMode} 的 12h 模型；有效 ${validModels} 个里 多 ${rawDc.long}/空 ${rawDc.short}，无有效预测 ${noForecast} 个→空仓；playbook/balance 不会改方向。`),
          rawConflicts.length ? h('div', { style: { marginTop: 2, color: WARN } }, `模型原始与短线冲突 ${rawConflicts.length} 个：${rawConflicts.slice(0, 10).map(i => i.key.replace('USDT', '')).join('、')}${rawConflicts.length > 10 ? '…' : ''}。${ta?.enabled ? `其中符合“阶段+经典净分”的已对齐为趋势方向（覆盖 ${ta.overrides} 个），其余观望；不再按 12h 空头逆势做空。` : '想按短线趋势请开启趋势对齐或切 blend/classic。'}【模型空≠趋势空：EIGEN 12h 空 67.3%↓，但短线 ret24 约 +7%、RSI≈69】`) : null,
        ),
        h('div', { style: { fontSize: 9.3, color: MUTED, lineHeight: 1.6 } },
          `限额一览：最大持仓 ${posCount}/${maxPositions} · 组合热度 ${heatPct.toFixed(2)}%/${maxHeat}% · 净敞口 ${Math.abs(Number(b.netExposurePct ?? 0)).toFixed(1)}%/${b.maxNetExposurePct ?? bcfg.maxNetExposurePct ?? '—'}% · 单边占比 ${b.sideSharePct ? `${b.sideSharePct.long ?? 0}%多 / ${b.sideSharePct.short ?? 0}%空` : '—'}/${b.maxSideSharePct ?? bcfg.maxSideSharePct ?? '—'}%（净敞口/单边均 ≥${b.minBalancePositions ?? bcfg.minBalancePositions ?? '—'} 仓后生效，建仓期不拦）· 市场 crypto ${b.marketCounts?.crypto ?? 0}/${b.marketCaps?.crypto ?? '—'} · us ${b.marketCounts?.us ?? 0}/${b.marketCaps?.us ?? '—'} · other ${b.marketCounts?.other ?? 0}/${b.marketCaps?.other ?? '—'} · 同向最大 ${maxSameSide} · 单市场最大 ${maxPerMarket} · 固定名义 ${Number(siz.manualNotionalUsd ?? 0) > 0 ? `${siz.manualNotionalUsd}U` : '关（按百分比）'} · 权重 crypto ${w.crypto ?? '—'} / us ${w.us ?? '—'} / other ${w.other ?? '—'} · 对冲 +${hedgeBoost}/100、仓位×${hedgeMult / 100}。`),
        blockers.length
          ? h('div', { 'data-limit-blockers': 'true', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            blockers.map(bl => h('div', { key: bl.id, 'data-limit-blocker': bl.id, style: { fontSize: 9.3, lineHeight: 1.55, padding: '4px 7px', borderRadius: 7, border: `1px solid ${LINE}`, background: 'rgba(226,164,74,0.06)' } },
              h('b', { style: { color: WARN } }, `${bl.label}：当前 ${bl.current}，上限 ${bl.limit}`),
              h('div', { style: { color: INK } }, `要放开：${bl.adjust}`),
              h('div', { style: { color: MUTED } }, `对应拨盘：${bl.param}（建议 ≥${bl.suggested}）；改完下一 tick 生效；已有 ${posCount} 仓不会自动平/重算。`))),
          )
          : null,
        h('div', { style: { fontSize: 9.2, color: MUTED, lineHeight: 1.6 } },
          `${whyHead}：${whyBody}`,
          `若当前没有合格多头/反向信号（例如快照中 BTC/AAPL conviction=0），均衡层不会凭空空开多；当前对冲相关拨盘是 hedgeBoostPct=${hedgeBoost}、hedgeSizeMultPct=${hedgeMult}、cryptoWeight=${w.crypto ?? '—'}、usWeight=${w.us ?? '—'}。若想更快形成对冲，建议把 hedgeBoostPct 调回 5、hedgeSizeMultPct 100、usWeight 1.1、cryptoWeight 1；若现在 0 仓，多空/配额限制本来就不应生效，等合格信号即可（权重会决定先开谁）。`),
      )
    }

    function DeskView({ state, t, running }) {
      const [tab, setTab] = useState('desk')
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', borderBottom: `1px solid ${LINE}`, paddingBottom: 6 } },
          h(Chip, { active: tab === 'desk', onClick: () => setTab('desk') }, '运行台'),
          h(Chip, { active: tab === 'training', onClick: () => setTab('training') }, '自动训练'),
          h(Chip, { active: tab === 'selfevo', onClick: () => setTab('selfevo') }, '自进化')),
        tab === 'training'
          ? h(TrainingView, { state, t, onBack: () => setTab('desk'), onOpenSelfEvolve: () => setTab('selfevo') })
          : tab === 'selfevo'
            ? h(SelfEvolutionView, { state, t })
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            h(TacticalPanel, { state, t, compact: true }),
            h(RiskStrip, { risk: state.snapshot?.risk, t }),
            // 1.0.111: paper shadow card moved to 自动训练; 运行台 renders live only.
            h(DualSessionsCard, { state, t, scope: 'live' }),
            h(RunCard, { state, t }),
            h(LimitStatusPanel, { state }),
            h(BrainCard, { state, t }),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 10, alignItems: 'start' } },
              h(AccountCard, { state, t }),
              state.review && !state.venue?.live ? h(ReviewCard, { review: state.review, t }) : h(SignalTable, { state, t })),
            // 1.0.113: in live mode the grid above already renders SignalTable;
            // a live stop leaves state.review set, which used to render a second
            // "阶段与信号" table. In paper-only mode the grid holds ReviewCard,
            // so the table below is only needed there.
            !state.venue?.live && state.review ? h(SignalTable, { state, t }) : null,
            h(PlaybookPanel, { state }),
            h(RiskControlsPanel, { state }),
            h('div', { style: { fontSize: 9.5, color: MUTED, border: `1px dashed ${LINE}`, borderRadius: 8, padding: '7px 9px' } }, '设置已移到右上角齿轮：菜单、专业/极简、AI 模型、交易所和交易参数都在那里。'),
            h(ExecutionTable, { state, t }),
            h(StrategyCard, { state, t })))
    }


    function TraceChart({ traces, activeId, onPick }) {
      const width = 1000
      const height = 210
      const pad = 24
      const rows = traces.map((trace, index) => ({ trace, index, pnl: Number(trace.pnl ?? 0) }))
      const values = rows.map(row => row.pnl)
      const min = Math.min(0, ...values)
      const max = Math.max(0, ...values)
      const span = Math.max(1, max - min)
      const x = index => pad + (rows.length <= 1 ? 0 : (index / (rows.length - 1)) * (width - pad * 2))
      const y = value => pad + ((max - value) / span) * (height - pad * 2)
      const path = rows.map((row, index) => `${index ? 'L' : 'M'} ${x(index).toFixed(1)} ${y(row.pnl).toFixed(1)}`).join(' ')
      const best = rows.reduce((a, b) => (b.pnl > a.pnl ? b : a), rows[0] ?? null)
      const worst = rows.reduce((a, b) => (b.pnl < a.pnl ? b : a), rows[0] ?? null)
      return h('svg', { viewBox: `0 0 ${width} ${height}`, style: { width: '100%', height: 230, display: 'block' } },
        h('line', { x1: pad, x2: width - pad, y1: y(0), y2: y(0), stroke: LINE, strokeDasharray: '3 4' }),
        path ? h('path', { d: path, fill: 'none', stroke: BRAND, strokeWidth: 2 }) : null,
        rows.map((row, index) => h('g', { key: row.trace.id, style: { cursor: 'pointer' }, onClick: () => onPick(row.trace) },
          h('circle', { cx: x(index), cy: y(row.pnl), r: activeId === row.trace.id ? 6 : 4, fill: row.pnl >= 0 ? UP : DOWN, stroke: activeId === row.trace.id ? INK : 'transparent', strokeWidth: 1.5 }),
          (best === row || worst === row) ? h('text', { x: x(index), y: y(row.pnl) - 10, textAnchor: 'middle', fontSize: 10, fill: row.pnl >= 0 ? UP : DOWN }, best === row ? '最高' : '最低') : null,
        )),
      )
    }

    function TrajectoryPage({ t }) {
      const [traces, setTraces] = useState(null)
      const [selectedId, setSelectedId] = useState(null)
      const [sort, setSort] = useState('time')
      const [showAll, setShowAll] = useState(false)
      const [message, setMessage] = useState(null)
      const [saving, setSaving] = useState(false)
      const load = async () => {
        try { setTraces(await readJson(`${API}/world/strategy/traces`)) } catch (error) { setMessage(String(error?.message ?? error)) }
      }
      useEffect(() => { void load() }, [])
      const saveTrace = async () => {
        setSaving(true)
        try {
          await postJson('world/strategy/trace', { reason: '手动保存当前参数与计划' })
          await load()
          setMessage('已保存当前权重 / 止损止盈 / 计划为新的策略轨迹')
        } catch (error) { setMessage(String(error?.message ?? error)) } finally { setSaving(false) }
      }
      const list = Array.isArray(traces) ? traces : []
      const sorted = sort === 'pnl' ? [...list].sort((a, b) => Number(b.pnl ?? 0) - Number(a.pnl ?? 0)) : list
      // 高频策略轨迹只渲染最近的 50 条（其余按需展开）；图表同样只取这段，避免全量 DOM/SVG 预算爆掉。
      const TRACE_LIMIT = 50
      const visible = showAll ? sorted : sorted.slice(0, TRACE_LIMIT)
      const selected = list.find(item => item.id === selectedId) ?? sorted[0] ?? null
      const best = list.length ? list.reduce((a, b) => Number(b.pnl ?? 0) > Number(a.pnl ?? 0) ? b : a) : null
      const worst = list.length ? list.reduce((a, b) => Number(b.pnl ?? 0) < Number(a.pnl ?? 0) ? b : a) : null
      const rollback = async () => {
        if (!selected) return
        try { await postJson('world/strategy/rollback', { id: selected.id }); setMessage('已回退到该轨迹，当前权重与 ATR 已恢复'); await load() } catch (error) { setMessage(String(error?.message ?? error)) }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h('div', { style: { fontSize: 15, fontWeight: 650 } }, '策略轨迹'),
          h('div', { style: { fontSize: 10.5, color: MUTED } }, '策略轨迹：在线自适应调权 / 经典晋级 / 自动回滚 / 手动保存时记录权重、止损止盈、行情与计划；普通 tick 不入轨迹。点圆点查看，满意就回退。'),
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
            h(Chip, { active: sort === 'time', onClick: () => setSort('time') }, '按时间'),
            h(Chip, { active: sort === 'pnl', onClick: () => setSort('pnl') }, '按盈亏'),
            h(Chip, { onClick: () => { void load() } }, '刷新'),
            h(Chip, { onClick: () => { void saveTrace() }, disabled: saving, 'data-save-strategy-trace': 'true' }, saving ? '保存中…' : '保存当前轨迹'),
          ),
        ),
        list.length ? h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 12, background: 'var(--dsw-alias-bg-layer-1)', padding: '8px 12px' } },
          h(TraceChart, { traces: [...visible].reverse(), activeId: selected?.id, onPick: trace => setSelectedId(trace.id) }),
        ) : h('div', { style: { padding: 28, textAlign: 'center', color: MUTED, border: `1px dashed ${LINE}`, borderRadius: 12 } }, '还没有策略轨迹。在线自适应/经典晋级/回滚发生时自动记录，或点右上角“保存当前轨迹”。'),
        list.length ? h('div', { 'data-trajectory-summary': 'true', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 9.5, color: MUTED } },
          h('span', null, `显示 ${visible.length} / 共 ${list.length} 条策略轨迹（默认最近 ${TRACE_LIMIT} 条；完整历史见保留/导出策略，不一次铺满页面）`),
          list.length > TRACE_LIMIT
            ? h(Chip, { onClick: () => setShowAll(prev => !prev) }, showAll ? `仅显示最近 ${TRACE_LIMIT} 条` : `显示全部 ${list.length} 条`)
            : null) : null,
        message ? h('div', { style: { fontSize: 10.5, color: BRAND } }, message) : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: '1.05fr .95fr', gap: 10 } },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 420, overflowY: 'auto' } },
            visible.map(trace => h('div', {
              key: trace.id,
              onClick: () => setSelectedId(trace.id),
              style: { padding: '8px 10px', borderRadius: 9, cursor: 'pointer', border: `1px solid ${selected?.id === trace.id ? BRAND : LINE}`, background: 'var(--dsw-alias-bg-layer-1)' },
            },
              h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
                h('span', { style: { fontSize: 11.5, fontWeight: 600 } }, trace.reason ?? '轨迹'),
                best?.id === trace.id ? h('span', { style: { fontSize: 9, color: UP, border: `1px solid ${UP}`, borderRadius: 8, padding: '0 5px' } }, '盈利最多') : null,
                worst?.id === trace.id ? h('span', { style: { fontSize: 9, color: DOWN, border: `1px solid ${DOWN}`, borderRadius: 8, padding: '0 5px' } }, '亏损最多') : null,
                h('span', { style: { marginLeft: 'auto', fontSize: 11, color: pctColor(trace.pnl), fontVariantNumeric: 'tabular-nums' } }, trace.pnl == null ? '—' : `${trace.pnl > 0 ? '+' : ''}${Number(trace.pnl).toFixed(2)}`),
              ),
              h('div', { style: { fontSize: 9.5, color: MUTED, marginTop: 2 } }, `${new Date(trace.at).toLocaleString('zh-CN', { hour12: false })} · ${trace.session?.label ?? trace.session?.phase ?? '未记录时段'} · ${trace.plans?.length ?? 0} 条计划`),
            )),
          ),
          selected ? h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('div', { style: { fontWeight: 650 } }, selected.reason ?? '轨迹详情'),
              h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
                h(Chip, { onClick: rollback }, '回退到这条'),
              ),
            ),
            h('div', { style: { fontSize: 10.5, color: MUTED } }, `世界分 ${selected.worldScore ?? '—'} · 季节 ${selected.calendarScore ?? '—'} · 联动 ${selected.linkageCorr ?? '—'} · 资金 ${selected.flow?.side ?? '—'}`),
            h('div', { style: { fontSize: 10.5 } }, `行情：${selected.session?.label ?? '—'}。${selected.session?.note ?? ''}`),
            selected.news?.length ? h('div', { style: { fontSize: 10, color: MUTED } }, `时事：${selected.news.map(item => item.length > 28 ? `${item.slice(0, 28)}…` : item).join('；')}`) : null,
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, Object.entries(selected.weights ?? {}).map(([id, value]) => h('span', { key: id, style: { fontSize: 10, border: `1px solid ${LINE}`, borderRadius: 8, padding: '2px 6px' } }, `${id} ×${Number(value).toFixed(2)}`))),
            h('div', { style: { fontSize: 10.5, color: MUTED } }, `ATR：止损 ${selected.tuning?.stopMultiple ?? '—'}× · 止盈 ${selected.tuning?.targetMultiple ?? '—'}× · 计划 ${selected.plans?.length ?? 0} 条`),
            h('div', { style: { fontSize: 10, color: MUTED, maxHeight: 160, overflowY: 'auto' } }, (selected.plans ?? []).slice(0, 6).map(plan => `${plan.label ?? plan.key} ${plan.side ?? ''} 净分 ${plan.net ?? '—'}`).join(' · ') || '这条轨迹没有计划快照'),
          ) : null,
        ),
      )
    }

    function ExperienceCloud({ t }) {
      const [data, setData] = useState(null)
      const [filter, setFilter] = useState('all')
      const [mode, setMode] = useState('threads')
      const [pickedId, setPickedId] = useState(null)
      const [error, setError] = useState(null)
      const load = useCallback(async () => {
        try { setData(await readJson(`${API}/experience-cloud`)); setError(null) } catch (err) { setError(String(err?.message ?? err)) }
      }, [])
      useEffect(() => { void load() }, [load])
      const kinds = [['all', '全部'], ['experience', '经验'], ['scenario', '剧本'], ['note', '笔记'], ['combination', '组合']]
      const raw = data?.items ?? []
      const items = raw.filter(item => filter === 'all' || item.kind === filter)
      const byId = new Map(raw.map(item => [item.id, item]))
      const picked = pickedId ? byId.get(pickedId) : null
      const graph = data?.graph ?? { nodes: [], edges: [], threads: [] }
      const labelOfKind = kind => kind === 'experience' ? '经验' : kind === 'scenario' ? '剧本' : kind === 'note' ? '笔记' : '组合'
      const outcomeText = outcome => outcome === 'right' ? '验证对' : outcome === 'wrong' ? '有偏差' : '待验证'
      const outcomeColor = outcome => outcome === 'right' ? UP : outcome === 'wrong' ? DOWN : MUTED
      const toneColor = tone => tone === 'good' ? UP : tone === 'bad' ? DOWN : MUTED
      const short = item => String(item.label ?? '').replace(/^复盘发现[：:]\s*/, '').replace(/\s+/g, ' ').slice(0, 48)
      const threads = (graph.threads ?? []).filter(thread => thread.items?.some(row => filter === 'all' || byId.get(row.id)?.kind === filter))
      const themeThreads = threads.slice(0, 10)
      const themes = themeThreads.map((thread, index) => {
        const angle = -Math.PI / 2 + (index / Math.max(1, themeThreads.length)) * Math.PI * 2
        const radius = 250
        return { ...thread, x: 400 + Math.cos(angle) * radius, y: 220 + Math.sin(angle) * 162, r: 11 + Math.min(14, Math.sqrt(thread.count) * 1.8) }
      })
      const themeEdges = []
      for (let i = 0; i < themes.length; i += 1) {
        for (let j = i + 1; j < themes.length; j += 1) {
          const left = new Set(themes[i].ids ?? [])
          const shared = (themes[j].ids ?? []).filter(id => left.has(id)).length
          if (shared > 0) themeEdges.push({ source: themes[i], target: themes[j], shared })
        }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' } },
          h('div', { style: { fontSize: 15, fontWeight: 650 } }, '经验脉络'),
          h('div', { style: { fontSize: 10.5, color: MUTED } }, '只看盘面怎么判断、后来对没对、错在哪；同标的/同人物自动串成脉络。'),
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
            h(Chip, { active: mode === 'threads', onClick: () => setMode('threads') }, '脉络'),
            h(Chip, { active: mode === 'graph', onClick: () => setMode('graph') }, '关系网'),
            h(Chip, { onClick: () => { void load() } }, '刷新')),
          h('div', { style: { fontSize: 10, color: MUTED } }, data ? `共 ${data.stats.total} 条 · 经验 ${data.stats.experience ?? 0} · 剧本 ${data.stats.scenario ?? 0} · 笔记 ${data.stats.note ?? 0}` : '读取中…')),
        h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, kinds.map(([id, label]) => h(Chip, { key: id, active: filter === id, onClick: () => setFilter(id) }, label))),
        error ? h('div', { style: { color: DOWN, fontSize: 11 } }, error) : null,
        mode === 'threads'
          ? (threads.length ? h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))', gap: 8 } },
            threads.map(thread => h('div', { key: thread.key, style: { border: `1px solid ${LINE}`, borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)', padding: '8px 10px', minHeight: 92 } },
              h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6 } },
                h('span', { style: { fontSize: 11.5, fontWeight: 650, color: toneColor(thread.tone) } }, thread.label),
                h('span', { style: { fontSize: 9, color: MUTED } }, `${thread.count} 条`),
                h('span', { style: { fontSize: 8, color: MUTED } }, `对 ${thread.outcomes?.right ?? 0} · 偏 ${thread.outcomes?.wrong ?? 0} · 待 ${thread.outcomes?.pending ?? 0}`),
                h('span', { style: { fontSize: 8.5, color: MUTED, marginLeft: 'auto' } }, '同一脉络')),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, marginTop: 5 } },
                thread.items.slice(0, 6).map(row => h('div', {
                  key: row.id,
                  onClick: () => setPickedId(row.id),
                  style: { display: 'flex', alignItems: 'center', gap: 5, fontSize: 9, cursor: 'pointer', padding: '2px 3px', borderRadius: 5, background: pickedId === row.id ? 'var(--dsw-alias-bg-layer-2)' : 'transparent' },
                },
                  h('span', { style: { width: 6, height: 6, borderRadius: 3, background: outcomeColor(row.outcome), flexShrink: 0 } }),
                  h('span', { style: { color: MUTED, flexShrink: 0 } }, labelOfKind(row.kind)),
                  h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, short(byId.get(row.id) ?? row)),
                  h('span', { style: { marginLeft: 'auto', color: outcomeColor(row.outcome), flexShrink: 0 } }, outcomeText(row.outcome))))))))
            : h('div', { style: { padding: 30, textAlign: 'center', color: MUTED, border: `1px dashed ${LINE}`, borderRadius: 12 } }, '还没有可串联的脉络；同一标的/人物的经验、剧本或笔记达到 2 条后出现。'))
          : h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 14, background: 'radial-gradient(circle at 50% 45%, color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent), transparent 62%), var(--dsw-alias-bg-layer-1)', overflow: 'hidden' } },
            themes.length ? h('svg', { viewBox: '0 0 800 440', style: { width: '100%', height: 440, display: 'block' } },
              themeEdges.map((edge, index) => h('line', { key: `e-${index}`, x1: edge.source.x, y1: edge.source.y, x2: edge.target.x, y2: edge.target.y, stroke: BRAND, strokeWidth: Math.min(4, 1 + edge.shared * 0.8), opacity: 0.35 })),
              themes.map(thread => h('g', { key: thread.key, onClick: () => setPickedId(thread.items?.[0]?.id), style: { cursor: 'pointer' } },
                h('circle', { cx: thread.x, cy: thread.y, r: pickedId && thread.items?.some(row => row.id === pickedId) ? thread.r + 4 : thread.r, fill: thread.tone === 'good' ? UP : thread.tone === 'bad' ? DOWN : BRAND, opacity: 0.88 }),
                h('text', { x: thread.x + thread.r + 6, y: thread.y + 3, fontSize: 10, fontWeight: 600, fill: INK }, String(thread.label).slice(0, 14)),
                h('text', { x: thread.x + thread.r + 6, y: thread.y + 15, fontSize: 8, fill: MUTED }, `${thread.count} 条 · 待 ${thread.outcomes?.pending ?? 0}`))))
              : h('div', { style: { height: 440, display: 'flex', alignItems: 'center', justifyContent: 'center', color: MUTED, fontSize: 11 } }, '还没有关系网。'),
            h('div', { style: { padding: '0 10px 8px', fontSize: 8.5, color: MUTED } }, '主题节点=同一标的/人物/行业的经验脉络；连线=共享标的或人物；点节点看该脉络的第一条。')),
        picked ? h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 12, padding: 12, display: 'flex', flexDirection: 'column', gap: 7, background: 'var(--dsw-alias-bg-layer-1)' } },
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
            h('div', { style: { fontWeight: 650, fontSize: 12 } }, short(picked)),
            h('span', { style: { fontSize: 9, color: MUTED } }, `${labelOfKind(picked.kind)} · ${picked.status ?? ''}`),
            h('span', { style: { fontSize: 9, color: outcomeColor(picked.outcome), border: `1px solid ${outcomeColor(picked.outcome)}`, borderRadius: 8, padding: '0 6px' } }, outcomeText(picked.outcome)),
            h('span', { style: { marginLeft: 'auto', fontSize: 9, color: MUTED } }, picked.at ? new Date(picked.at).toLocaleString('zh-CN', { hour12: false }) : '时间未记录')),
          h('div', { style: { fontSize: 10.5, lineHeight: 1.75, color: INK, borderLeft: `2px solid ${BRAND}`, paddingLeft: 8 } }, picked.market || picked.reasoning || '没有盘面叙事。'),
          h('div', { style: { fontSize: 10, lineHeight: 1.7, color: MUTED } }, `复盘：${picked.lesson || '还没有结论。'}`),
          picked.refs?.length ? h('div', { style: { fontSize: 9, color: MUTED } }, `关联交易/证据 ${picked.refs.length} 条：${picked.refs.slice(0, 6).join(' · ')}`) : null)
          : null,
      )
    }

    function ASharePanel({ state, t }) {
      const [data, setData] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const load = async (force = false) => {
        setBusy(true); setError(null)
        try {
          const body = await readJson(`${API}/ashare/screen${force ? '?force=1' : ''}`)
          if (!body?.ok) throw new Error(body?.error ?? '读取失败')
          setData(body)
        } catch (err) { setError(String(err?.message ?? err)) } finally { setBusy(false) }
      }
      useEffect(() => { void load(false) }, [])
      const stage = data?.stage
      const tone = stage?.tone === 'good' ? UP : stage?.tone === 'bad' ? DOWN : stage?.tone === 'warn' ? WARN : MUTED
      return h(Section, {
        title: 'A 股结构筛选',
        hint: '先判断市场阶段，再决定推荐方式：抱团、主线、退潮、空仓',
        right: h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h(HelpTip, { text: 'A 股不是照搬美股/币圈：先看指数与上涨家数，再看主线和换手。结构性熊市优先空仓；抱团阶段只做最强主线回踩；次日推荐会剔除换手过热和高位加速。' }),
          h(Chip, { onClick: () => { void load(true) } }, busy ? '刷新中…' : '刷新')),
      },
      error ? h('div', { style: { color: DOWN, fontSize: 10 } }, error) : null,
      !data ? h('div', { style: { fontSize: 10, color: MUTED, padding: 20, textAlign: 'center' } }, busy ? '读取 A 股行情…' : '暂无数据')
        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 10, padding: 10, background: 'var(--dsw-alias-bg-layer-1)' } },
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 15, fontWeight: 700, color: tone } }, stage?.label ?? '阶段未知'),
              h('span', { style: { fontSize: 9.5, color: MUTED } }, `${data.session} · 指数红盘 ${Math.round((data.breadth ?? 0) * 100)}% · 平均 ${Number(stage?.avg ?? 0).toFixed(2)}%`),
              data.noTrade ? h('span', { style: { marginLeft: 'auto', fontSize: 9.5, color: DOWN, border: `1px solid ${DOWN}`, borderRadius: 7, padding: '1px 7px' } }, '建议空仓/观望') : null),
            h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 4 } },
              (data.indexes ?? []).map(item => h(Stat, { key: item.key, label: item.label, value: item.pct == null ? '—' : `${item.pct >= 0 ? '+' : ''}${item.pct.toFixed(2)}%`, color: pctColor(item.pct ?? 0) }))),
            h('div', { style: { fontSize: 9.5, color: MUTED, marginTop: 4, lineHeight: 1.7 } }, data.note)),
          data.noTrade ? h('div', { style: { fontSize: 10, color: WARN, border: `1px dashed ${LINE}`, borderRadius: 8, padding: 10 } }, '今天不推荐新开仓。等指数止跌、红盘指数回到 2/3 以上，或主线放量再评估。')
            : h(Section, { title: '当前可跟踪', hint: '按结构分、资金和换手排序；不是买入指令' },
              h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(100px,1.4fr) 70px 62px 60px 60px 60px 80px', gap: 6, fontSize: 8.5, color: MUTED, padding: '2px 4px', borderBottom: `1px solid ${LINE}` } },
                h('span', null, '标的'), h('span', { style: { textAlign: 'right' } }, '价格'), h('span', { style: { textAlign: 'right' } }, '涨跌'), h('span', { style: { textAlign: 'right' } }, '换手'), h('span', { style: { textAlign: 'right' } }, '量比'), h('span', { style: { textAlign: 'right' } }, '主力%'), h('span', null, '行业')),
              (data.picks ?? []).map(row => h('div', { key: row.code, style: { display: 'grid', gridTemplateColumns: 'minmax(100px,1.4fr) 70px 62px 60px 60px 60px 80px', gap: 6, fontSize: 9.5, padding: '4px 4px', borderBottom: `1px solid ${LINE}` } },
                h('span', { style: { fontWeight: 600 } }, `${row.name} ${row.code}`, h('span', { style: { color: MUTED, fontWeight: 400 } }, ` · ${row.score.toFixed(2)}`)),
                h('span', { style: { textAlign: 'right' } }, fmtPrice(row.price)),
                h('span', { style: { textAlign: 'right', color: pctColor(row.pct) } }, `${row.pct >= 0 ? '+' : ''}${row.pct.toFixed(2)}%`),
                h('span', { style: { textAlign: 'right' } }, `${row.turnover.toFixed(1)}%`),
                h('span', { style: { textAlign: 'right' } }, row.volumeRatio.toFixed(2)),
                h('span', { style: { textAlign: 'right', color: pctColor(row.mainPct) } }, `${row.mainPct >= 0 ? '+' : ''}${row.mainPct.toFixed(2)}%`),
                h('span', { style: { color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.industry)))),
          (data.nextDay ?? []).length ? h(Section, { title: '次日候选', hint: '收盘后按换手不过热、主力净流入和结构分筛；开盘前再确认消息面' },
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, data.nextDay.map(row => h('span', { key: row.code, style: { fontSize: 9.5, border: `1px solid ${LINE}`, borderRadius: 7, padding: '3px 8px' } }, `${row.name} ${row.code} · 换手 ${row.turnover.toFixed(1)}%`)))) : null,
          (data.avoided ?? []).length ? h(Section, { title: '回避区', hint: '高位加速、换手过热或主力流出的标的，不碰' },
            h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, data.avoided.map(row => h('span', { key: row.code, style: { fontSize: 9, color: MUTED, border: `1px solid ${LINE}`, borderRadius: 7, padding: '2px 7px' } }, `${row.name} · ${row.pct.toFixed(1)}% · 换手 ${row.turnover.toFixed(1)}%`)))) : null,
        ))
    }

    function ResearchPanel({ state, t }) {
      const snap = state.snapshot ?? {}
      const flow = snap.market?.flow ?? {}
      const world = snap.market?.world ?? null
      const [flowReport, setFlowReport] = useState(null)
      const [report, setReport] = useState(null)
      const [loading, setLoading] = useState(false)
      const [symbol, setSymbol] = useState('BTCUSDT')
      const runStudy = async () => {
        setLoading(true)
        try { setReport(await readJson(`${API}/research/replay?key=${encodeURIComponent(symbol)}`, 60000)) }
        catch (err) { setReport({ ok: false, error: err.message }) }
        finally { setLoading(false) }
      }
      const cards = [
        ['世界分', world == null ? '未计算' : Number(world).toFixed(2), '风险偏好、流动性、市场宽度三项的合成，不是涨跌预测；只用来调风险预算和阈值。'],
        ['资金博弈', flow.side ?? '未知', `资金代理分 ${flow.score == null ? '未知' : Number(flow.score).toFixed(2)} · 宽度 ${flow.breadth == null ? '未知' : Math.round(flow.breadth * 100) + '%'} · 狙击风险 ${flow.sniperRisk ?? '未知'}。小资金跟着资金方向，但不在拥挤末端追。`],
        ['事件 vs 剧本', '两层', '剧本=谁可能做什么（人物/概率/触发/失效）；事件=具体动作、价格目标、时间窗口。事件自动确认打标，剧本自动建档，均可手删。'],
        ['经验校准', '按结果加权', '经验必须经过验证才进核心；样本不足显示待验证，不把一次运气当规律。经验云只讲盘面、对错和错在哪。'],
        ['A 股结构', '先阶段后选股', '先判断结构熊/结构牛/抱团/轮动，再决定空仓、等点位或做主线；不把美股/币圈阈值直接套用。'],
        ['策略组合', '9 条', '趋势/突破/均值回归/冲击反手/费率拥挤/事件漂移/缠论 + 资金跟随/反量化。权重和开关可手调，正常/反向/影子三种执行。'],
      ]
      return h(Section, { title: '方法与解释', hint: '每个指标先问“它回答什么问题、什么时候失效”，再看数值' },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('select', { value: symbol, disabled: loading, 'aria-label': '回放合约', onChange: e => { setSymbol(e.target.value); setReport(null); setFlowReport(null) } },
            ['BTCUSDT', 'ETHUSDT'].map(key => h('option', { key, value: key }, key))),
          h('button', { type: 'button', disabled: loading, onClick: runStudy }, loading ? '读取中…' : '比较公开小时线回放'),
          h('button', { type: 'button', disabled: loading, onClick: async () => {
            setLoading(true)
            try { setFlowReport(await readJson(`${API}/research/flow?key=${symbol}`, 60000)) }
            catch (err) { setFlowReport({ error: err.message }) }
            finally { setLoading(false) }
          } }, '查看主动买卖差额')),
        flowReport?.error ? h('p', { role: 'status' }, flowReport.error) : null,
        flowReport?.windows ? h('div', null,
          h('small', null, 'Binance · 已收盘小时线 · 主动买入额减主动卖出额（USDT）'),
          ...flowReport.windows.map(row => h('div', { key: row.hours },
            `${row.hours}h · 现货 ${row.spot ? Math.round(row.spot.cvd).toLocaleString() : '未知'} · 永续 ${row.perp ? Math.round(row.perp.cvd).toLocaleString() : '未知'} · 截至 ${evTime(row.spot?.at ?? row.perp?.at) || '未知'}`))) : null,
        report?.error ? h('p', { role: 'status' }, report.error) : null,
        report?.manifest ? h('div', null,
          h('p', null, `${report.manifest.source} · ${evTime(report.manifest.firstDecision)} — ${evTime(report.manifest.endExclusive)} · 共 ${report.manifest.bars} 根，预热 ${report.manifest.warmup} 根`),
          h('table', { style: { width: '100%', fontSize: 11 } },
            h('thead', null, h('tr', null, ...['成交假设', '方向', '平仓笔数', '净盈亏（USDT）', '最大回撤'].map(v => h('th', { key: v }, v)))),
            h('tbody', null, ...[...report.results, report.cash].map((row, i) => h('tr', { key: i, style: { textAlign: 'center' } },
              h('td', null, row.execution === 'next-open' ? '次根开盘' : row.execution ? '信号收盘' : '现金持有'),
              h('td', null, row.transformMode === 'reverse' ? '反向' : row.transformMode ? '正常' : '空仓'),
              h('td', null, row.trades), h('td', null, row.pnl), h('td', null, row.maxDrawdownPct + '%'))))),
          h('small', null, `单边手续费 ${report.manifest.fees.takerBps} bp · 滑点 ${report.manifest.fees.slippageBps} bp · 历史资金费和盘口未知`),
          h('a', { download: 'd01-replay-manifest.json', style: { marginLeft: 10 },
            href: 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(report.manifest, null, 2)) }, '下载数据清单')) : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', gap: 8 } },
          cards.map(([title, value, body]) => h('div', { key: title, style: { border: `1px solid ${LINE}`, borderRadius: 10, padding: 10, background: 'var(--dsw-alias-bg-layer-1)' } },
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6 } },
              h('span', { style: { fontSize: 11, fontWeight: 700 } }, title),
              h('span', { style: { fontSize: 10, color: BRAND, marginLeft: 'auto' } }, value),
              h(HelpTip, { text: body })),
            h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.75, marginTop: 4 } }, body)))),
        h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.8, borderTop: `1px dashed ${LINE}`, paddingTop: 6 } },
          '原则：先定阶段和风险预算，再选标的；短线当长线做（先看大逻辑），长线当短线做（用短风险触发复核）。任何层都不直接改止损/止盈，只改预算、阈值和方向倾斜。'))
    }

    function ManualAssistant({ state, t }) {
      const instruments = state.snapshot?.instruments ?? []
      const [key, setKey] = useState(instruments[0]?.key ?? 'BTCUSDT')
      const [horizon, setHorizon] = useState('swing')
      const [plan, setPlan] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const run = async () => {
        setBusy(true); setError(null)
        try {
          const data = await readJson(`${API}/manual/plan?key=${encodeURIComponent(key)}&horizon=${horizon}`)
          if (!data?.ok) throw new Error(data?.error ?? '没有生成计划')
          setPlan(data.plan)
        } catch (err) { setError(String(err?.message ?? err)) } finally { setBusy(false) }
      }
      const actionText = plan?.action === 'long' ? '偏多 · 等回踩分批' : plan?.action === 'short' ? '偏空 · 等反弹分批' : '等待 · 现在不动手'
      return h(Section, {
        title: '辅助开仓',
        hint: '把你的手动交易计划交给量化做二次检查：方向、入场区、止损、目标、仓位和失效条件',
        right: h(HelpTip, { text: '这是辅助，不是自动下单。适合手机另一账号的小中线/短线：先看量化净分和关键位，再决定是否手动开；默认不追突破。' }),
      },
      h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } },
        h('span', { style: { fontSize: 9.5, color: MUTED } }, '标的'),
        h('select', { value: key, onChange: event => setKey(event.target.value), style: { fontSize: 10, padding: '3px 6px', borderRadius: 6, border: `1px solid ${LINE}`, background: 'transparent', color: INK } },
          instruments.map(item => h('option', { key: item.key, value: item.key }, `${item.label ?? item.key} · ${item.market ?? ''}`))),
        h('span', { style: { fontSize: 9.5, color: MUTED } }, '周期'),
        h(Chip, { active: horizon === 'swing', onClick: () => setHorizon('swing') }, '小中线'),
        h(Chip, { active: horizon === 'short', onClick: () => setHorizon('short') }, '短线'),
        h(Chip, { onClick: () => { void run() } }, busy ? '计算中…' : '生成计划'),
        h(HelpTip, { text: '小中线按 1.8×ATR 止损、3R 目标；短线按 1.1×ATR 止损、1.6R 目标。仓位按当前风险预算反推，不会替你下单。' })),
      error ? h('div', { style: { color: DOWN, fontSize: 10 } }, error) : null,
      plan ? h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 10, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 16, fontWeight: 700, color: plan.action === 'long' ? UP : plan.action === 'short' ? DOWN : MUTED } }, actionText),
          h('span', { style: { fontSize: 10, color: MUTED } }, `${plan.label ?? plan.key} · 现价 ${fmtPrice(plan.price)} · 研究计划 · ${plan.evidence?.source ?? '来源未知'}`),
          plan.net != null ? h('span', { style: { fontSize: 9, color: MUTED, marginLeft: 'auto' } }, `净分 ${Number(plan.net).toFixed(3)} / 阈值 ${Number(plan.threshold).toFixed(2)}`) : null),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 6 } },
          h(Stat, { label: '建议入场区', value: fmtPrice(plan.entry), hint: '回踩/反弹分批，不追第一根' }),
          h(Stat, { label: '止损', value: fmtPrice(plan.stop), color: DOWN }),
          h(Stat, { label: '目标', value: fmtPrice(plan.target), color: UP }),
          h(Stat, { label: '建议仓位', value: plan.positionPct == null ? '未知' : `${Number(plan.positionPct).toFixed(2)}%`, hint: '按当前权益与单笔风险反推' }),
          h(Stat, { label: '名义金额', value: plan.notional == null ? '—' : fmtMoney(plan.notional) })),
        h('div', { style: { fontSize: 10, lineHeight: 1.7, color: INK } }, plan.note),
        h('div', { style: { fontSize: 9.5, color: MUTED } }, `量化依据：${(plan.reasons ?? []).join('；') || '暂无显著贡献'}`),
        h('div', { style: { fontSize: 9.5, color: WARN } }, `失效条件：${plan.invalidation}`),
        h('div', { style: { fontSize: 8.5, color: MUTED } }, '复制到手机下单前，请再确认盘口、滑点和事件；本工具不连接你的手动账户。'))
        : h('div', { style: { fontSize: 10, color: MUTED, padding: 16, textAlign: 'center', border: `1px dashed ${LINE}`, borderRadius: 10 } }, '选好标的和周期，点“生成计划”。'),
      )
    }

    function GearIcon() {
      return h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Z', stroke: 'currentColor', strokeWidth: 1.7 }),
        h('path', { d: 'M19.4 13.5a7.8 7.8 0 0 0 0-3l1.7-1.3-1.8-3.1-2 .8a7.8 7.8 0 0 0-2.6-1.5L14.4 3h-3.6l-.3 2.4a7.8 7.8 0 0 0-2.6 1.5l-2-.8-1.8 3.1 1.7 1.3a7.8 7.8 0 0 0 0 3l-1.7 1.3 1.8 3.1 2-.8a7.8 7.8 0 0 0 2.6 1.5l.3 2.4h3.6l.3-2.4a7.8 7.8 0 0 0 2.6-1.5l2 .8 1.8-3.1-1.7-1.3Z', stroke: 'currentColor', strokeWidth: 1.5, strokeLinejoin: 'round' }))
    }


    function CloudCard({ state, t }) {
      const [info, setInfo] = useState(null)
      const [storage, setStorage] = useState(null)
      const [storageBusy, setStorageBusy] = useState(null)
      const [retentionBusy, setRetentionBusy] = useState(false)
      const [coldFrom, setColdFrom] = useState(() => new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10))
      const [coldTo, setColdTo] = useState(() => new Date().toISOString().slice(0, 10))
      const [coldType, setColdType] = useState('')
      const [coldRows, setColdRows] = useState(null)
      const [coldBusy, setColdBusy] = useState(false)
      const [repoPath, setRepoPath] = useState('')
      const [auto, setAuto] = useState(false)
      const [busy, setBusy] = useState(null)
      const [notice, setNotice] = useState(null)
      const [error, setError] = useState(null)
      const load = async () => {
        try {
          const next = await readJson(`${API}/cloud/status`)
          setInfo(next)
          setRepoPath(next.repoPath ?? '')
          setAuto(Boolean(next.auto))
        } catch (err) { setError(String(err?.message ?? err)) }
      }
      const loadStorage = async () => { try { setStorage(await readJson(`${API}/storage/status`)) } catch { /* ignore */ } }
      useEffect(() => { void load(); void loadStorage() }, [])
      const maintain = async () => {
        setStorageBusy('maintain'); setError(null); setNotice(null)
        try {
          const result = await postJson('storage/maintain', { hotCapGb: 5, retentionDays: 90, snapshotRetentionDays: 14, vacuum: true }, 600000)
          setNotice(`已归档 ${result.archivedEvents} 条事件 / ${result.archivedFeatures} 条特征；热数据 ${fmtSize(result.after)}`)
          await loadStorage()
        } catch (err) { setError(String(err?.message ?? err)) } finally { setStorageBusy(null) }
      }
      const exportTrain = async () => {
        setStorageBusy('train'); setError(null); setNotice(null)
        try {
          const result = await postJson('storage/training/export', { limit: 100000 }, 600000)
          setNotice(result.ok ? `训练集已导出：${result.rows} 条，${result.path}` : (result.error ?? '导出失败'))
          await loadStorage()
        } catch (err) { setError(String(err?.message ?? err)) } finally { setStorageBusy(null) }
      }
      // task-49: 存储与保留 (data retention) — apply only via API (backup first; critical data never deleted)
      const runRetentionNow = async () => {
        setRetentionBusy(true); setError(null); setNotice(null)
        try {
          const result = await postJson('storage/retention/run', {}, 600000)
          const sm = result.summary ?? {}
          setNotice(result.ok
            ? `保留治理完成：gzip ${sm.compressedFiles ?? 0} 个文件，TTL ${sm.ttlDroppedFiles ?? 0} 个，快照归档 ${sm.memorySnapshotsArchived ?? 0} 行，归档 ${fmtSize(result.tiers?.archive ?? 0)}`
            : `保留治理部分失败：${(result.errors ?? []).slice(0, 2).join('；') || '见日志'}`)
          await loadStorage()
        } catch (err) { setError(String(err?.message ?? err)) } finally { setRetentionBusy(false) }
      }
      const save = async () => {
        setBusy('save'); setError(null)
        try {
          const next = await postJson('cloud/config', { repoPath, auto })
          setInfo(next); setNotice('云仓库设置已保存')
        } catch (err) { setError(String(err?.message ?? err)) } finally { setBusy(null) }
      }
      const sync = async () => {
        setBusy('sync'); setError(null); setNotice(null)
        try {
          const result = await postJson('cloud/export', { push: true }, 180000)
          setNotice(result.pushError ? `已导出到本机仓库，但推送失败：${result.pushError}` : '已导出并推送本月快照')
          await load()
        } catch (err) { setError(String(err?.message ?? err)) } finally { setBusy(null) }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, fontSize: 10, lineHeight: 1.7 } },
        h('div', { style: { fontSize: 10, color: MUTED } }, '把经验、笔记、训练、决策和模拟数据导出一个紧凑的 Git 数据仓库；整库原始行情和交易所密钥不进入云端。每月自动留一个不可变快照。'),
        h(Field, { label: '本地数据仓库路径（建议新建空目录）' },
          h('input', { value: repoPath, onChange: event => setRepoPath(event.target.value), placeholder: '~/D01-Cloud', style: { width: '100%', padding: '7px 9px', border: `1px solid ${LINE}`, borderRadius: 8, background: 'transparent', color: INK, fontSize: 10 } })),
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h('label', { style: { display: 'flex', gap: 5, alignItems: 'center' } }, h('input', { type: 'checkbox', checked: auto, onChange: event => setAuto(event.target.checked) }), '每月自动导出'),
          h(Chip, { onClick: () => { void save() }, disabled: busy === 'save' }, busy === 'save' ? '保存中…' : '保存路径'),
          h(Chip, { onClick: () => { void sync() }, disabled: busy === 'sync' }, busy === 'sync' ? '导出中…' : '立即同步到云'),
        ),
        storage ? h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 9, padding: 10, display: 'flex', flexDirection: 'column', gap: 5 } },
          h('div', { style: { fontWeight: 700, fontSize: 11 } }, '热数据 / 冷数据'),
          h('div', { style: { color: MUTED } }, '热数据是当前可查询的工作集（上限 5 GB）。行情快照保留 14 天；决策/轨迹/执行/复盘等结构事件保留 90 天，更早数据压缩进冷数据，查看时按时间范围加载。'),
          h('div', null, `热数据：${fmtSize(storage.hotBytes)} / 5 GB · 事件 ${storage.hotEvents} 条 · 可归档 ${storage.eligibleEvents} 条`),
          h('div', null, `冷数据：${fmtSize(storage.coldBytes)} · 归档事件 ${storage.cold.events} · 训练特征 ${storage.cold.features} · 训练集 ${storage.cold.training}`),
          h('div', { style: { color: MUTED, wordBreak: 'break-all' } }, `冷目录：${storage.coldDir}（设置 D01_COLD_DIR 可放外接盘）`),
          h('div', { style: { color: MUTED } }, `最近整理：${storage.lastMaintenance ? new Date(storage.lastMaintenance).toLocaleString() : '尚未整理'} · 结构事件 ${storage.retentionDays} 天 / 行情快照 ${storage.snapshotRetentionDays ?? 14} 天`),
          h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 } },
            h(Chip, { onClick: () => { void maintain() }, disabled: Boolean(storageBusy) }, storageBusy === 'maintain' ? '整理中…' : '整理热数据'),
            h(Chip, { onClick: () => { void exportTrain() }, disabled: Boolean(storageBusy) }, storageBusy === 'train' ? '导出中…' : '导出训练集'),
            h(Chip, { onClick: () => { void loadStorage() }, disabled: Boolean(storageBusy) }, '刷新')),
          storage.retention ? h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 9, padding: 10, display: 'flex', flexDirection: 'column', gap: 5, marginTop: 4 } },
            h('div', { style: { fontWeight: 700, fontSize: 11 } }, '存储与保留'),
            h('div', { style: { color: MUTED } }, '高频记录自动降频 / 归档 / 压缩：行情快照按 5 分钟或状态变化采样；旧明细按天 gzip + 日/小时 rollup；订单、成交、笔记、经验、演化、证据与当前预测 run 永不删除。'),
            h('div', null, `热 ${fmtSize(storage.retention.tiers.hot)} · 归档 ${fmtSize(storage.retention.tiers.archive)}（冷 ${fmtSize(storage.retention.tiers.cold)} / 备份 ${fmtSize(storage.retention.tiers.backup)}）· 模型 ${fmtSize(storage.retention.tiers.models)} · 缓存 ${fmtSize(storage.retention.tiers.cache)}`),
            h('div', { style: { color: MUTED } }, `最近整理：${storage.retention.lastRunAt ? new Date(storage.retention.lastRunAt).toLocaleString() : '尚未运行'} · 下次到期：${storage.retention.nextDueAt ? new Date(storage.retention.nextDueAt).toLocaleString() : '启动后'} · 自动：${storage.retention.enabled ? '开（每 6h 到期检查）' : '关'}`),
            h('div', { style: { color: MUTED } }, `策略：warm ${storage.retention.policy.warmDays} 天明文 → gzip；高频明细 TTL ${storage.retention.policy.coldDays} 天（有 rollup 才删）；快照热 ${storage.retention.policy.snapshotHotHours}h + 采样 ${storage.retention.policy.snapshotSampleMinutes}min；归档预算 ${storage.retention.policy.archiveBudgetMb}MB。仅展示摘要，不列出原始日志。`),
            storage.retention.lastError ? h('div', { style: { color: DOWN } }, `最近错误：${storage.retention.lastError}`) : null,
            h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 } },
              h(Chip, { onClick: () => { void runRetentionNow() }, disabled: retentionBusy }, retentionBusy ? '整理中…' : '立即整理（备份后压缩）'),
              h(Chip, { onClick: () => { void loadStorage() }, disabled: retentionBusy }, '刷新存储摘要')),
          ) : null,
          h('div', { style: { borderTop: `1px solid ${LINE}`, marginTop: 6, paddingTop: 7, display: 'flex', flexDirection: 'column', gap: 5 } },
            h('div', { style: { fontWeight: 700 } }, '冷数据按需查看（不加载进热库）'),
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
              h('input', { type: 'date', value: coldFrom, onChange: e => setColdFrom(e.target.value), style: { fontSize: 9, padding: '3px 5px', border: `1px solid ${LINE}`, borderRadius: 6, background: 'transparent', color: INK } }),
              h('span', { style: { color: MUTED } }, '→'),
              h('input', { type: 'date', value: coldTo, onChange: e => setColdTo(e.target.value), style: { fontSize: 9, padding: '3px 5px', border: `1px solid ${LINE}`, borderRadius: 6, background: 'transparent', color: INK } }),
              h('select', { value: coldType, onChange: e => setColdType(e.target.value), style: { fontSize: 9, padding: '3px 5px', border: `1px solid ${LINE}`, borderRadius: 6, background: 'transparent', color: INK } },
                h('option', { value: '' }, '全部类型'), ['decision', 'execution.order', 'market.snapshot', 'risk.action', 'review', 'brain.report'].map(type => h('option', { key: type, value: type }, type))),
              h(Chip, { onClick: () => { void loadCold() }, disabled: coldBusy }, coldBusy ? '加载中…' : '加载冷数据')),
            coldRows ? (coldRows.length ? h('div', { style: { maxHeight: 180, overflowY: 'auto', border: `1px solid ${LINE}`, borderRadius: 7 } },
              coldRows.map(row => h('div', { key: row.event_id, style: { padding: '4px 7px', borderBottom: `1px solid ${LINE}`, fontSize: 9 } },
                `${new Date(row.occurred_at).toLocaleString()} · ${row.type} · ${row.instrument ?? ''} · ${String(row.payload ?? '').slice(0, 120)}`))) : h('div', { style: { color: MUTED } }, '该时间范围没有冷数据。')) : null,
          ),
        ) : null,
        info ? h('div', { style: { border: `1px solid ${LINE}`, borderRadius: 9, padding: 10, display: 'flex', flexDirection: 'column', gap: 4 } },
          h('div', null, `仓库：${info.repoPath}${info.hasGit ? '' : '（首次同步会 git init）'}`),
          h('div', null, `远端：${info.remote || '未设置；只提交到本机，稍后可手动 git remote add + push'}`),
          h('div', null, `最近导出：${info.lastExportAt ? new Date(info.lastExportAt).toLocaleString() : '尚未导出'}`),
          h('div', null, `月度快照：${(info.snapshots ?? []).join('、') || '无'}`),
          h('div', { style: { color: MUTED } }, '恢复：关闭应用后运行 `node scripts/restore-data.mjs --repo <仓库路径>`；会先备份当前状态。'),
        ) : null,
        notice ? h('div', { style: { color: UP } }, notice) : null,
        error ? h('div', { style: { color: DOWN } }, error) : null,
      )
    }

    function SettingsModal({ state, t }) {
      const [tab, setTab] = useState('display')
      useEffect(() => {
        const onKey = event => { if (event.key === 'Escape') store.patch({ settingsModal: false }) }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [])
      const config = state.config ?? {}
      const ui = config.ui ?? {}
      const mode = ui.mode ?? 'pro'
      const chosen = Array.isArray(ui.tabs) && ui.tabs.length ? ui.tabs : ['desk', 'basis', 'world', 'events', 'traces', 'brain', 'coach', 'ashare', 'research', 'notes', 'rules', 'archive', 'tactical', 'evolution']
      const chosenTop = Array.isArray(ui.top) && ui.top.length
        ? (ui.menuV2 === true ? ui.top : [...new Set([...ui.top, 'yuanxi'])])
        : ['cockpit', 'market', 'quant', 'research', 'agent', 'yuanxi']
      const allTabs = [
        ['desk', '运行台'], ['basis', '决策依据'], ['world', '全球'], ['events', '事件'], ['traces', '轨迹'],
        ['brain', '经验云'], ['coach', '辅助开仓'], ['ashare', 'A股筛选'], ['research', '方法'],
        ['notes', '交易笔记'], ['rules', '策略库'], ['archive', '历史库'], ['tactical', '盘面策略'], ['evolution', '演化'],
      ]
      const allTop = [['cockpit', '驾驶舱'], ['market', '行情'], ['quant', '量化'], ['research', '研究'], ['agent', '智能体'], ['yuanxi', '元始']]
      const setMode = (next) => {
        if (next === 'custom') { void saveSettings({ uiMode: next, uiTabs: chosen.join(','), uiTop: chosenTop.join(','), uiMenuV2: '1' }); return }
        void saveSettings({ uiMode: next, uiTabs: allTabs.map(([id]) => id).join(','), uiTop: allTop.map(([id]) => id).join(','), uiMenuV2: '1' })
      }
      const toggleTab = (id) => {
        const next = chosen.includes(id) ? chosen.filter(item => item !== id) : [...chosen, id]
        if (!next.length) return
        void saveSettings({ uiMode: 'custom', uiTabs: next.join(','), uiTop: chosenTop.join(','), uiMenuV2: '1' })
      }
      const toggleTop = (id) => {
        const next = chosenTop.includes(id) ? chosenTop.filter(item => item !== id) : [...chosenTop, id]
        if (!next.length) return
        void saveSettings({ uiMode: 'custom', uiTabs: chosen.join(','), uiTop: next.join(','), uiMenuV2: '1' })
      }
      const menu = [['display', '显示与菜单'], ['trading', '交易与模型'], ['cloud', '数据与云'], ['security', '安全与说明']]
      return h('div', {
        style: { position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(10,12,18,.42)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 },
        onMouseDown: event => { if (event.target === event.currentTarget) store.patch({ settingsModal: false }) },
      },
      h('div', { style: { width: 'min(980px,96vw)', height: 'min(760px,92vh)', background: 'var(--dsw-alias-bg-layer-1, #fff)', border: `1px solid ${LINE}`, borderRadius: 16, boxShadow: '0 24px 70px rgba(0,0,0,.28)', display: 'flex', overflow: 'hidden' } },
        h('div', { style: { width: 184, flexShrink: 0, borderRight: `1px solid ${LINE}`, padding: '14px 10px', display: 'flex', flexDirection: 'column', gap: 4, background: 'var(--dsw-alias-bg-layer-2)' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 7, padding: '2px 8px 10px' } },
            h('span', { style: { width: 26, height: 26, borderRadius: 8, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: BRAND, color: '#fff' } }, h(GearIcon)),
            h('div', null, h('div', { style: { fontSize: 12, fontWeight: 750 } }, '设置'), h('div', { style: { fontSize: 8.5, color: MUTED } }, '整个插件前端'))),
          ...menu.map(([id, label]) => h('button', {
            key: id, type: 'button', onClick: () => setTab(id),
            style: { textAlign: 'left', padding: '8px 10px', borderRadius: 8, border: 'none', background: tab === id ? `${BRAND}16` : 'transparent', color: tab === id ? BRAND : INK, fontSize: 10.5, fontWeight: tab === id ? 700 : 500, cursor: 'pointer' },
          }, label)),
          h('div', { style: { marginTop: 'auto', fontSize: 8.5, color: MUTED, lineHeight: 1.6, padding: '8px 6px' } }, '快捷键：Esc 关闭。所有设置在保存时写入本机 config.json。')),
        h('div', { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', borderBottom: `1px solid ${LINE}` } },
            h('span', { style: { fontSize: 14, fontWeight: 750 } }, menu.find(([id]) => id === tab)?.[1] ?? '设置'),
            state.busy ? h('span', { style: { fontSize: 9, color: MUTED } }, '保存中…') : null,
            h('button', { type: 'button', onClick: () => store.patch({ settingsModal: false }), style: { marginLeft: 'auto', border: `1px solid ${LINE}`, background: 'transparent', color: MUTED, borderRadius: 8, padding: '4px 9px', cursor: 'pointer', fontSize: 10 } }, '关闭')),
          h('div', { style: { flex: 1, overflowY: 'auto', padding: 16 } },
            tab === 'display'
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
                h('div', { style: { fontSize: 10, color: MUTED, lineHeight: 1.7 } }, '专业/极简/自定义会同时作用于插件顶部菜单（驾驶舱/行情/量化/研究/智能体/元始）和内部页签。自定义可以逐项勾选；元始可在此隐藏/恢复（极简模式保留元始入口，避免找不到模型/接入）。'),
                h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 8 } },
                  [['pro', '专业', '全部菜单和诊断页'], ['simple', '极简', '只看盘、决策、经验与辅助'], ['custom', '自定义', '逐项选择顶部与内部页签']].map(([id, label, body]) => h('button', {
                    key: id, type: 'button', onClick: () => setMode(id),
                    style: { textAlign: 'left', padding: 12, borderRadius: 10, border: `1px solid ${mode === id ? BRAND : LINE}`, background: mode === id ? `${BRAND}0d` : 'transparent', cursor: 'pointer', color: INK },
                  }, h('div', { style: { fontSize: 11.5, fontWeight: 700, color: mode === id ? BRAND : INK } }, label), h('div', { style: { fontSize: 9, color: MUTED, marginTop: 3, lineHeight: 1.5 } }, body)))),
                h('div', null,
                  h('div', { style: { fontSize: 11, fontWeight: 700, marginBottom: 5 } }, '顶部菜单'),
                  h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, allTop.map(([id, label]) => h(Chip, { key: id, active: chosenTop.includes(id), onClick: () => toggleTop(id) }, label)))),
                h('div', null,
                  h('div', { style: { fontSize: 11, fontWeight: 700, marginBottom: 5 } }, '内部页签'),
                  h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, allTabs.map(([id, label]) => h(Chip, { key: id, active: chosen.includes(id), onClick: () => toggleTab(id) }, label)))),
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
                  h('button', { type: 'button', onClick: () => { void saveSettings({ uiMode: 'pro', uiTabs: allTabs.map(([id]) => id).join(','), uiTop: allTop.map(([id]) => id).join(','), uiMenuV2: '1' }) }, style: { fontSize: 9, border: `1px solid ${LINE}`, background: 'transparent', color: MUTED, borderRadius: 7, padding: '4px 8px', cursor: 'pointer' } }, '恢复默认菜单'),
                  h('span', { style: { fontSize: 9, color: MUTED } }, '取消“运行台”会阻止清空；隐藏当前页会自动切到第一个可见页。')))
              : tab === 'trading'
                ? h(SettingsCard, { state, t, embedded: true })
                : tab === 'cloud'
                  ? h(CloudCard, { state, t })
                  : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, fontSize: 10, lineHeight: 1.8, color: MUTED } },
                  h('div', { style: { fontSize: 13, fontWeight: 700, color: INK } }, '安全边界'),
                  h('div', null, '· 交易所密钥只存本机 quant/state/config.json，不写入 Git、不发给模型。'),
                  h('div', null, '· AI 模型只给盘面解释/研究，不直接改实盘仓位和杠杆；实盘下单仍受风控与模拟盘开关约束。'),
                  h('div', null, '· 设置里的“反向/影子”是执行模式，不是预测；影子只观察，不新开仓。'),
                  h('div', null, '· 所有改动都会记录到归档/审计；可随时切回专业或恢复默认菜单。'),
                  h('div', { style: { marginTop: 6, fontSize: 9 } }, '当前版本：见右上角版本号；配置文件：~/.dsh/d01-quant/state/config.json。'))),
        )),
      )
    }

/**
 * Per-tab boundary: an error in one quant sub-view (world load, basis, evolution…)
 * must never replace the whole D-01 panel/header/tab bar. The global PanelBoundary
 * in cockpit remains the last resort; this catches first and keeps the tabs usable.
 */
class ViewErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null } }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error, info) {
    console.error('[d01-quant] view render failed', { view: this.props.view, error, info })
  }
  render() {
    if (!this.state.error) return this.props.children
    const view = this.props.view ?? 'view'
    return h('div', { 'data-view-error': view, style: { margin: '10px 0', padding: '12px 14px', border: `1px solid ${WARN}`, borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1)', display: 'flex', flexDirection: 'column', gap: 7, fontSize: 11 } },
      h('div', { style: { fontWeight: 700, color: WARN } }, `“${view}”页签渲染出错，已在该页签内拦截；其他页签不受影响。`),
      h('div', { style: { color: MUTED, lineHeight: 1.65, wordBreak: 'break-word' } }, String(this.state.error?.message ?? this.state.error)),
      h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
        h('button', { type: 'button', 'data-view-retry': 'true', onClick: () => this.setState({ error: null }), style: { alignSelf: 'flex-start', padding: '4px 10px', borderRadius: 7, border: `1px solid ${LINE}`, background: 'transparent', color: INK, cursor: 'pointer', fontSize: 10.5 } }, '重试此页签'),
        h('button', { type: 'button', 'data-view-desk': 'true', onClick: () => this.props.onDesk?.(), style: { alignSelf: 'flex-start', padding: '4px 10px', borderRadius: 7, border: `1px solid ${LINE}`, background: 'transparent', color: MUTED, cursor: 'pointer', fontSize: 10.5 } }, '回到运行台')))
  }
}

function Panel({ t, locale }) {
      const state = useStore()
      const session = state.session ?? {}
      const running = session.status === 'running'
      useEffect(() => {
        const ui = state.config?.ui ?? {}
        if (ui.mode === 'pro') return
        const allowed = ui.mode === 'simple'
          ? ['desk', 'basis', 'world', 'brain', 'coach', 'ashare', 'research', 'notes']
          : (Array.isArray(ui.tabs) && ui.tabs.length ? ui.tabs : null)
        if (!allowed || allowed.includes(state.view)) return
        store.patch({ view: allowed[0] })
      }, [state.view, state.config])

      // 切页签 / 从隐藏恢复：立即拉一份最新快照（不 tick，读 lastGood + 当前 session），
      // 避免停留在旧 session 的权益/时长/仓位；之后由 armQuantPoll 按运行状态继续 5s 轮询。
      const lastViewRef = useRef(state.view)
      useEffect(() => {
        if (lastViewRef.current === state.view) return
        lastViewRef.current = state.view
        void loadAll({ tick: false })
      }, [state.view])

      useEffect(() => {
        const onView = event => {
          const view = event?.detail?.view
          if (view) store.patch({ view })
        }
        const onKey = event => {
          if ((event.metaKey || event.ctrlKey) && event.key === ',') {
            event.preventDefault()
            store.patch({ settingsModal: true })
          }
        }
        window.addEventListener('d01:view', onView)
        window.addEventListener('keydown', onKey)
        return () => {
          window.removeEventListener('d01:view', onView)
          window.removeEventListener('keydown', onKey)
        }
      }, [])
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, padding: '10px 12px 16px', overflowY: 'auto', height: '100%' } },
        h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } },
          h('span', { style: { fontSize: 9.5, color: MUTED } }, t('panel.subtitle')),
          running ? h('span', { style: { fontSize: 9.5, color: UP } }, `● ${t('status.running')}`) : null,
          h('div', { style: { marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' } },
            h(HelpTip, { text: '在“设置 → 显示与菜单”里切换专业/极简/自定义；可逐项选择顶部菜单和内部页签。' }),
            ...(() => {
              const ui = state.config?.ui ?? {}
              const mode = ui.mode ?? 'pro'
              const simpleList = ['desk', 'basis', 'world', 'brain', 'coach', 'ashare', 'research', 'notes']
              const customList = Array.isArray(ui.tabs) && ui.tabs.length ? ui.tabs : null
              const views = [
                { id: 'desk', label: t('view.desk') },
                { id: 'basis', label: '决策依据' },
                { id: 'world', label: '全球' },
                { id: 'events', label: '事件' },
                { id: 'traces', label: '轨迹' },
                { id: 'brain', label: '经验云' },
                { id: 'coach', label: '辅助开仓' },
                { id: 'ashare', label: 'A股筛选' },
                { id: 'research', label: '方法' },
                { id: 'notes', label: t('view.notes') },
                { id: 'rules', label: t('view.rules') },
                { id: 'archive', label: t('view.archive') },
                { id: 'tactical', label: '盘面策略' },
                { id: 'evolution', label: t('view.evolution') },
              ].filter(view => mode === 'pro' || (mode === 'simple' ? simpleList.includes(view.id) : (customList ? customList.includes(view.id) : true)))
              if (views.length && !views.some(view => view.id === state.view)) {
                return views.map(view => h(Chip, {
                  key: view.id, active: view.id === views[0].id,
                  onClick: () => {
                    store.patch({ view: view.id })
                    if (view.id === 'notes' && !store.get().notes) void loadNotes()
                    if (view.id === 'rules' && !store.get().rules) void loadRules()
                    if (view.id === 'archive' && !store.get().archive) void loadArchive()
                    if (view.id === 'evolution' && !store.get().evolution.graph) void loadEvolution()
                  },
                }, view.label))
              }
              return views.map(view => h(Chip, {
                key: view.id, active: state.view === view.id,
                onClick: () => {
                  store.patch({ view: view.id })
                  if (view.id === 'notes' && !store.get().notes) void loadNotes()
                  if (view.id === 'rules' && !store.get().rules) void loadRules()
                  if (view.id === 'archive' && !store.get().archive) void loadArchive()
                  if (view.id === 'evolution' && !store.get().evolution.graph) void loadEvolution()
                },
              }, view.label))
            })(),
            state.error ? h('span', { style: { fontSize: 9.5, color: DOWN, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, state.error) : null,
            h(InboxButton, { t }),
            h('button', {
              type: 'button',
              title: '设置（菜单、AI 模型、交易所、交易参数）',
              onClick: () => store.patch({ settingsModal: true }),
              style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 9, padding: '3px 8px', borderRadius: 7, border: `1px solid ${LINE}`, background: 'transparent', color: MUTED, cursor: 'pointer' },
            }, h(GearIcon), '设置'),
            h(Chip, { onClick: () => { void loadAll({ tick: running }) } }, t('panel.refresh'))),
        ),
        h(ViewErrorBoundary, { key: state.view, view: state.view, onDesk: () => store.patch({ view: 'desk' }) },
          state.view === 'world'
            ? h(WorldPanel, { t })
            : state.view === 'events'
            ? h(EventLens, { t })
            : state.view === 'traces'
            ? h(TrajectoryPage, { t })
            : state.view === 'brain'
            ? h(ExperienceCloud, { t })
            : state.view === 'coach'
            ? h(ManualAssistant, { state, t })
            : state.view === 'ashare'
            ? h(ASharePanel, { state, t })
            : state.view === 'research'
            ? h(ResearchPanel, { state, t })
            : state.view === 'basis'
            ? h(BasisPanel, { state, t })
            : state.view === 'tactical'
            ? h(TacticalPanel, { state, t })
            : state.view === 'evolution'
            ? h(EvolutionView, { state, t })
            : state.view === 'archive'
            ? h(ArchiveView, { state, t })
            : state.view === 'notes'
              ? h(NotesView, { state, t })
              : state.view === 'rules'
                ? h(LibraryView, { state, t })
                : h(DeskView, { state, t, running })),
        state.settingsModal ? h(SettingsModal, { state, t }) : null,
        h('button', {
          type: 'button',
          title: '设置（菜单、AI 模型、交易所、交易参数）',
          onClick: () => store.patch({ settingsModal: true }),
          style: { position: 'fixed', right: 22, bottom: 76, zIndex: 99999, width: 42, height: 42, borderRadius: '50%', border: '1px solid rgba(255,255,255,.25)', background: BRAND, color: '#fff', boxShadow: '0 8px 24px rgba(0,0,0,.25)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
        }, h(GearIcon)),
        h('div', { style: { fontSize: 9.5, color: MUTED, textAlign: 'center', paddingTop: 2 } }, t('panel.footer')),
        h(CoachPanel, { state, t }),
      )
    }

    /**
     * The coach's proposal, shown before anything is applied.
     *
     * It is deliberately a modal: you pressed start, the machine is asking you a
     * question, and the answer decides what the next run will look like.
     */
    function CoachPanel({ state, t }) {
      if (!state.coachOpen) return null
      const coach = state.coach
      const busy = state.coachBusy
      const digest = coach?.digest ?? null
      const rows = []
      const patch = coach?.patch ?? {}
      if (patch.riskNegativeAction) rows.push([t('coach.riskAction'), patch.riskNegativeAction])
      if (patch.onStop) rows.push([t('coach.onStop'), patch.onStop === 'close' ? t('coach.close') : t('coach.keep')])
      if (patch.trail) rows.push([t('coach.trail'), `${patch.trail.beAtR}R / ${patch.trail.trailAtR}R → ${patch.trail.trailR}R`])
      if (patch.maxTrades) rows.push([t('coach.maxTrades'), String(patch.maxTrades)])
      for (const [id, weight] of Object.entries(coach?.weights ?? {})) rows.push([`${t('coach.weight')} ${id}`, String(weight)])
      for (const id of coach?.disable ?? []) rows.push([t('coach.disable'), id])
      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(10,12,16,0.42)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
        },
      },
      h('div', {
        style: {
          width: 'min(560px, 100%)', maxHeight: '76vh', overflowY: 'auto', borderRadius: 12,
          border: `1px solid ${LINE}`, background: 'var(--dsw-alias-bg-base, #15181e)', padding: '14px 16px',
          display: 'flex', flexDirection: 'column', gap: 10, boxShadow: '0 18px 48px rgba(0,0,0,0.45)',
        },
      },
      h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
        h('span', { style: { fontSize: 13, fontWeight: 650, color: INK } }, t('coach.title')),
        digest
          ? h('span', { style: { fontSize: 9.5, color: MUTED } },
          t('coach.digest')
            .replace('{chars}', String(digest.chars ?? '—'))
            .replace('{runs}', String(digest.runs ?? '—'))
            .replace('{trades}', String(digest.trades ?? '—'))
            .replace('{notes}', String(digest.notes ?? '—')))
          : null,
        h('span', { style: { marginLeft: 'auto' } },
          h(Chip, { onClick: () => store.patch({ coachOpen: false, coachBusy: null }) }, t('coach.closeBtn'))),
      ),
      busy === 'ask'
        ? h('div', { style: { fontSize: 11, color: MUTED, padding: '10px 0' } }, t('coach.thinking'))
        : null,
      state.coachError
        ? h('div', { style: { fontSize: 10.5, color: WARN, lineHeight: 1.6 } }, state.coachError)
        : null,
      coach?.ok
        ? [
          coach.verdict
            ? h('div', { style: { fontSize: 11.5, color: INK, lineHeight: 1.65 } }, coach.verdict)
            : null,
          rows.length
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, borderTop: `1px solid ${LINE}`, paddingTop: 8 } },
              h('div', { style: { fontSize: 9.5, color: MUTED } }, t('coach.changes')),
              rows.map((row, index) => h('div', {
                key: `${row[0]}-${index}`,
                style: { display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 10.5 },
              },
              h('span', { style: { color: MUTED } }, row[0]),
              h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, row[1]))))
            : h('div', { style: { fontSize: 10, color: MUTED } }, t('coach.noChange')),
          (coach.journal ?? []).length
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3, borderTop: `1px solid ${LINE}`, paddingTop: 8 } },
              h('div', { style: { fontSize: 9.5, color: MUTED } }, t('coach.journal')),
              coach.journal.map((line, index) => h('div', { key: `j-${index}`, style: { fontSize: 10.5, color: INK, lineHeight: 1.6 } }, `· ${line}`)))
            : null,
          (coach.risks ?? []).length
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
              h('div', { style: { fontSize: 9.5, color: MUTED } }, t('coach.risks')),
              coach.risks.map((line, index) => h('div', { key: `r-${index}`, style: { fontSize: 10.5, color: WARN, lineHeight: 1.6 } }, `· ${line}`)))
            : null,
        ]
        : null,
      h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 2, flexWrap: 'wrap' } },
        coach?.ok
          ? h('button', {
            type: 'button',
            onClick: () => { void applyCoachAndStart() },
            disabled: busy === 'apply',
            style: {
              fontSize: 11.5, fontWeight: 650, padding: '7px 14px', borderRadius: 7,
              border: `1px solid ${UP}`, background: UP, color: '#fff', cursor: busy === 'apply' ? 'default' : 'pointer',
              opacity: busy === 'apply' ? 0.7 : 1,
            },
          }, busy === 'apply' ? t('coach.applying') : t('coach.applyStart'))
          : null,
        h(Chip, { onClick: () => { void startRun() } }, coach?.ok ? t('coach.skipStart') : t('coach.startAnyway')),
        busy === 'ask' ? null : h(Chip, { onClick: () => { void askCoach() } }, t('coach.again')),
      ),
      h('div', { style: { fontSize: 9, color: MUTED, lineHeight: 1.6 } }, t('coach.footnote')),
      ))
    }

    function PanelIcon({ size = 18, active }) {
      const color = active ? 'var(--dsw-alias-brand-primary)' : 'currentColor'
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true },
        h('circle', { cx: 12, cy: 12, r: 8.2, stroke: color, strokeWidth: 1.6, opacity: 0.75 }),
        h('circle', { cx: 12, cy: 12, r: 3.2, stroke: color, strokeWidth: 1.6 }),
        h('path', { d: 'M12 3.8v3M12 17.2v3M3.8 12h3M17.2 12h3', stroke: color, strokeWidth: 1.6, strokeLinecap: 'round' }),
      )
    }

    function PanelTrailing({ active, t }) {
      const state = useStore()
      const session = state.session ?? {}
      if (session.status !== 'running') return null
      const stats = state.snapshot?.stats ?? {}
      const liveAccount = state.venue?.live === true
      const equity = liveAccount ? (Number.isFinite(state.snapshot?.reconcile?.equity) ? state.snapshot.reconcile.equity : (Number.isFinite(state.snapshot?.reconcile?.available) ? state.snapshot.reconcile.available : (stats.equity ?? 0))) : (stats.equity ?? 0)
      const base = session.baselineEquity ?? equity
      const pct = base ? ((equity - base) / base) * 100 : 0
      return h('span', {
        title: t('status.running'),
        style: { fontSize: 9.5, color: active ? INK : MUTED, fontVariantNumeric: 'tabular-nums' },
      }, fmtPct(pct))
    }

    const ZH = {
      panel: 'D-01 量化',
      'panel.title': 'D-01 量化',
      'panel.subtitle': '阶段自适应 · 合约执行 · 全程留痕',
      'panel.refresh': '刷新',
      'suite.update': '更新',
      'suite.updating': '更新中…',
      'suite.done': '已更新',
      'suite.failed': '更新失败',
      'suite.local': '本地目录安装，改动直接生效',
      'view.desk': '运行台',
      'view.archive': '历史库',
      'view.evolution': '演化',
      'view.extreme': '极端模式',
      'run.extreme': '极端模式',
      'run.extremeTip': '极端模式下只有时间到才会停：盈亏边界、笔数上限、风险监控都不会把机器关掉（风险只冻结开新仓）。实盘也可以用，但它会一直交易到时间结束。',
      'run.extremeOn': '极端模式运行中',
      'run.extremeHint': '只有时间到才停 · 盈亏/笔数/风险不关机',
      'run.coach': '启动前 AI 复盘',
      'run.coachTip': '先把历史成交、复盘结论和你的笔记整理成摘要发给大模型，它给出参数与权重的调整建议，你确认后才生效。',
      'coach.title': '启动前 AI 复盘',
      'coach.digest': '摘要 {chars} 字 · {runs} 轮 · {trades} 笔 · {notes} 条笔记',
      'coach.thinking': '正在读取历史与笔记，请稍候（约 10-30 秒）…',
      'coach.changes': '它建议改这些',
      'coach.noChange': '这一轮它认为不用改参数，照现在的设置跑。',
      'coach.journal': '它写进笔记的复盘',
      'coach.risks': '它提醒的风险',
      'coach.riskAction': '负向风险动作',
      'coach.onStop': '停止时',
      'coach.close': '自动平仓',
      'coach.keep': '保留仓位',
      'coach.trail': '移动止损',
      'coach.maxTrades': '最多笔数',
      'coach.weight': '权重',
      'coach.disable': '关闭规则',
      'coach.applying': '应用中…',
      'coach.applyStart': '应用并启动',
      'coach.skipStart': '不应用，直接启动',
      'coach.startAnyway': '仍然启动',
      'coach.again': '让它再看一遍',
      'coach.closeBtn': '关闭',
      'coach.footnote': '模型只能改这几类参数：风险动作、停止时是否平仓、移动止损、最多笔数、规则权重与开关；它不能改仓位大小、杠杆与交易所设置。所有改动都会写进归档，随时可以对照。',
      'settings.notifyTitle': '成交通知',
      'settings.notifyTip': '止损、止盈、移动止损与整轮结束各推一条，走你自己的微信/Telegram 通道。',
      'settings.notifyTest': '发送测试',
      'settings.notifyHint': '企业微信群机器人只需要 webhook 地址；Server酱/PushPlus/Bark 需要各自的 sendkey；Telegram 需要 bot token、chat_id 和能访问 api.telegram.org 的网络。同一标的同类通知 90 秒内只发一次。',
      'settings.extremeTitle': '极端模式',
      'settings.extremeTip': '只为把训练样本跑完整：关掉一切非时间边界。',
      'settings.extremeOn': '默认开',
      'settings.extremeOff': '默认关',
      'settings.extremeDefault': '这是启动卡的默认值，单轮仍可临时改',
      'settings.extremeHint': '常规模式在触发止盈/止损/笔数上限或风险监控时会停机，实盘里这是保护；极端模式下这些边界只记录不停机，风险监控降级为「冻结开新仓 45 分钟」，持仓仍按各自止损与目标走，直到运行周期结束。它适合收集连续的训练数据，也可能连续亏损，实盘请先小仓位试。',
      'notify.kind.stop-loss': '止损',
      'notify.kind.take-profit': '止盈',
      'notify.kind.trail': '移动止损',
      'notify.kind.session-stop': '整轮结束',
      'notify.type.wecom': '企业微信',
      'notify.type.serverchan': 'Server酱',
      'notify.type.pushplus': 'PushPlus',
      'notify.type.bark': 'Bark',
      'notify.type.telegram': 'Telegram',
      'notify.type.webhook': '自定义',
      'notify.namePh': '名称',
      'notify.add': '添加通道',
      'notify.urlPh.wecom': 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…',
      'notify.urlPh.serverchan': 'https://sctapi.ftqq.com/…',
      'notify.urlPh.pushplus': 'https://www.pushplus.plus/send',
      'notify.urlPh.bark': 'https://api.day.app/…',
      'notify.urlPh.telegram': 'https://api.telegram.org',
      'notify.urlPh.webhook': 'https://your-endpoint',
      'view.notes': '交易笔记',
      'view.rules': '策略库',
      'notes.title': '交易笔记',
      'notes.hint': '碎片化记录：想法、计划、复盘、错误、观察。和成交、历史数据放在同一个归档目录，可整包导出。',
      'notes.total': '条数',
      'notes.months': '月份',
      'notes.dir': '目录',
      'notes.placeholder': '写点什么… 建议一句话说清：看到什么 → 我怎么做 → 凭什么',
      'notes.save': '记下',
      'notes.saving': '保存中…',
      'notes.enterHint': 'Enter 保存 · Shift+Enter 换行 · 标签用逗号分隔',
      'notes.search': '搜索文字或标的',
      'notes.tagsPlaceholder': '标签，逗号分隔',
      'notes.empty': '还没有笔记。想到一句就记一句，比事后补一条长的有用。',
      'notes.clearFilter': '清除筛选',
      'notes.export': '导出笔记',
      'notes.edit': '编辑',
      'notes.delete': '删除',
      'notes.confirmDelete': '确认删除',
      'notes.cancel': '取消',
      'notes.collapse': '收起',
      'notes.expand': '展开',
      'notes.kind.insight': '洞察',
      'notes.kind.plan': '计划',
      'notes.kind.review': '复盘',
      'notes.kind.mistake': '错误',
      'notes.kind.watch': '观察',
      'rules.title': '策略库',
      'rules.hint': '每一行是一条投票规则。关掉或调权重立刻影响下一轮，不用改代码；自己写的规则放在归档目录的 strategies/ 里。',
      'rules.reload': '重新读取',
      'rules.builtin': '内置',
      'rules.custom': '自定义',
      'rules.disabled': '已关闭',
      'rules.dir': '规则目录',
      'rules.errors': '有规则加载失败：',
      'rules.colName': '规则',
      'rules.colWeight': '权重',
      'rules.colVote': '投票',
      'rules.colState': '状态',
      'rules.on': '启用',
      'rules.off': '停用',
      'rules.delete': '删除',
      'rules.confirmDelete': '确认删除',
      'rules.add': '新建规则',
      'rules.zeroHint': '权重 0 表示这一轮不听它，1 是原样，2 是加倍。',
      'rules.addTitle': '新建或覆盖一条规则',
      'rules.addHint': '文件名用 my-idea.mjs 这种形式；保存时会真正 import 一次，报错就不写盘。',
      'rules.useTemplate': '填入模板',
      'rules.save': '保存并加载',
      'rules.saving': '校验中…',
      'rules.saved': '已加载',
      'rules.aiHint': '想让 AI 帮你写：把 docs/STRATEGY-AUTHORING.md 第 6 节那段指令连同你的想法一起发过去，拿到代码直接粘回上面的框。',
      'rules.customTag': '自定义',
      'export.run': '导出数据',
      'export.busy': '导出中…',
      'export.done': '已导出',
      'export.files': '个文件',
      'run.frozen': '负向信号偏多，已暂停开新仓（持仓按各自止损与目标管理）',
      'run.frozenResume': '恢复开仓',
      'review.stoppedBecause': '停止原因',
      'review.rulesVoted': '这一轮参与投票的规则',
      'archive.title': '历史库',
      'archive.hint': '每一轮的目标、权益曲线、成交与复盘都留在这里，可导出做策略演进。',
      'archive.reload': '重新读取',
      'archive.exportKinds': '导出包含（整包同一份 JSONL/CSV/Markdown）：',
      'archive.export': '导出全部',
      'archive.sessions': '会话数',
      'archive.size': '占用',
      'archive.keep': '保留',
      'archive.days': '天',
      'archive.forever': '永久',
      'archive.dir': '目录',
      'archive.empty': '还没有归档记录，启动一轮并跑几分钟就会生成。',
      'archive.colTime': '开始时间',
      'archive.colStatus': '状态',
      'archive.colPnl': '本轮盈亏',
      'archive.colTrades': '笔数',
      'archive.colWin': '胜率',
      'archive.colReview': '复盘结论',
      'archive.detail': '单轮详情',
      'archive.close': '收起',
      'archive.baseline': '起始权益',
      'archive.final': '结束权益',
      'archive.findings': '复盘发现',
      'archive.next': '下一轮建议',
      'archive.detailTrades': '当日成交',
      'archive.noTrades': '这一天没有成交记录。',
      'archive.noCurve': '这一轮没有留下权益曲线。',
      'archive.reason.profit': '止盈达标停止',
      'archive.reason.loss': '止损触发停止',
      'archive.reason.time': '周期结束停止',
      'archive.reason.trades': '笔数达标停止',
      'archive.reason.manual': '手动停止',
      'archive.reason.superseded': '已被新会话取代（历史记录自动收尾）',
      'archive.reason.autotrain-stop': '自动训练停止',
      'archive.reason.autotrain-restart': '训练盘重启',
      'archive.reason.risk-negative': '风险停止（负向）',
      'archive.reason.risk-positive': '风险停止（正向）',
      'archive.reason.session-stop-risk-negative': '风险停止（负向）',
      'archive.reason.session-stop-risk-positive': '风险停止（正向）',
      'panel.footer': '数据来自币安合约与现货；A 股仅用于分析与选股，不参与执行。',
      'run.title': '运行控制',
      'run.hint': '设定目标后启动：达到止盈、触达止损、周期结束或笔数上限会自动停止并写复盘。',
      'run.goalLine': '目标 止盈 {profit}% · 止损 {loss}% · 周期 {hours}h',
      'dual.title': '模拟盘 + 实盘（双轨）',
      'dual.live': '实盘主轨（live）',
      'dual.paper': '模拟盘（paper 影子）',
      'dual.running': '双轨运行中（live 主轨 + paper 影子）',
      'dual.onlyPaper': '当前仅模拟盘（paper）',
      'dual.onlyLive': '当前仅实盘（live）',
      'dual.idle': '当前没有运行中的会话',
      'dual.currentReal': '当前真实状态',
      'dual.singleNote': '后端双轨会话（sessions/dual）尚未启用/未返回：当前真实状态是单轨，界面不会假装双轨已跑。',
      'dual.livePending': 'live 未就绪（无密钥 / liveEnabled=false / simulated）：live 轨不会执行真实单。',
      'dual.autoOff': '默认不自动开 live；双轨需显式 target=both 并确认 liveEnabled/密钥/持仓。',
      'dual.shared': '同一模型 / loop / forecasts；两轨独立账本与风控，不串仓。',
      'dual.primary': '主轨',
      'dual.shadow': '影子',
      'dual.inactive': '未启用',
      'dual.equity': '权益',
      'dual.pnl': '本轮盈亏',
      'dual.elapsed': '已运行',
      'dual.trades': '已平仓',
      'dual.opens': '已开仓',
      'dual.positions': '持仓',
      'dual.loop': '共享 loop',
      'dual.sources': '账本',
      'dual.startBoth': '同时开启模拟盘（target=both）',
      'dual.startBothHint': '仅当后端 dual.liveReady 且无实盘持仓；会显式确认并切 live 主轨 + paper 影子（不绕过 liveEnabled/密钥/持仓检查，不静默平仓）。',
      'dual.stopTrack': '停止此轨',
      'run.start': '启动量化',
      'run.stop': '停止',
      'run.confirmStop': '确认停止',
      'run.confirmHint': '再点一次才真正停机',
      'run.cancel': '取消',
      'run.toProfit': '距止盈',
      'run.toLoss': '距止损',
      'run.lastStop': '上轮结束：',
      'form.profit': '止盈目标 %',
      'form.loss': '止损上限 %',
      'form.hours': '运行周期 h',
      'form.trades': '最多笔数',
      'status.idle': '未启动',
      'status.running': '运行中',
      'status.stopped': '已停止',
      'venue.paper': '模拟盘',
      'venue.live': '实盘',
      'venue.shadow': '影子模式',
      'venue.shadowHint': '实盘已选但没有币安 API 密钥，订单只记录不发送；配置后即真实下单。',
      'account.title': '账户与盈亏',
      'account.hint': '纸面账本累计（跨轮不清零）；本轮盈亏看右侧复盘',
      'account.elapsed': '已运行',
      'account.trades': '已平仓（含手动）',
      'account.tradesHint': '本轮完整平仓的来回数（含手动平仓）；开仓中与风险部分减仓不算；用于「最多笔数」上限',
      'account.elapsedHint': '按 session.startedAt 实时计算（每秒刷新），并用 snapshot 的服务器时间校准偏差',
      'account.opens': '已开仓',
      'account.opensHint': '本轮（这次点启动之后）累计开仓次数，只增不减；平掉之后也不回退。不含上一轮继承的仓位',
      'account.inherited': '含继承',
      'account.positionsHint': '此刻还开着的仓位数量，最多 6 个；包含上一轮停止时保留下来（设置里「停止时保留仓位」）的仓位，所以可能大于「已开仓」',
      'run.equity': '本轮权益',
      'run.runPnl': '本轮盈亏',
      'run.cumPnl': '累计盈亏',
      'run.cumPnlHint': '纸面账本累计（跨轮不清零）；本轮盈亏看上方权益旁的数字',
      'run.updatedAt': '更新于',
      'run.liveNow': '实时',
      'run.updatedHint': '运行中每 5 秒拉取最新快照（不触发 tick）；时钟按 snapshot 的服务器时间校准',
    'account.margin': '资金占用',
    'account.gross': '总敞口',
    'account.free': '可用资金',
    'account.riskStop': '全止损风险',
    'account.plan': '资金规划',
    'account.perSymbol': '单标的占用',
    'account.grossCap': '总敞口上限',
    'account.qty': '数量',
    'account.notional': '名义',
    'account.share': '占资金',
    'account.leverage': '杠杆',
    'account.stop': '止损',
    'account.takeProfit': '止盈',
    'account.liquidation': '强平',
    'account.trail': '追踪',
    'account.breakeven': '保本',
    'account.exportPlan': '导出规划',
    'account.importPlan': '导入规划',
    'account.exporting': '导出中…',
    'account.importing': '导入中…',
    'account.importPlanHint': '把导出的规划记录合并回来，重复的会自动跳过',
    'account.planTrace': '规划依据',
    'account.planOverride': '人工覆盖',
    'account.planBias': '人为/模型系数',
    'account.longs': '多',
    'account.shorts': '空',
      'account.positions': '持仓',
      'account.realised': '已实现',
      'account.unrealised': '浮动盈亏',
      'account.peak': '峰值权益',
      'account.drawdown': '最大回撤',
      'account.winRate': '胜率',
      'account.pf': '盈亏比',
      'account.flat': '还没有权益曲线，启动后每轮刷新一次。',
      'review.title': '本轮复盘',
      'review.pnl': '本轮盈亏',
      'review.pnlPct': '收益率',
      'review.goals': '目标',
      'review.next': '下一轮建议',
      'signals.title': '阶段与信号',
      'signals.hint': '净分为各策略按阶段加权后的合成值',
      'signals.name': '标的',
      'signals.regime': '阶段',
      'signals.net': '净分',
      'signals.side': '方向',
      'signals.entry': '入场',
      'signals.stop': '止损',
      'signals.target': '目标',
      'signals.latency': '本轮耗时',
      'signals.top': '最高净分',
      'signals.gate': '门槛',
      'exec.title': '执行流水',
      'exec.hint': '每次开平仓、观察与通道切换都留痕；条数跨轮累计，本轮从「启动」那行往下看',
      'exec.count': '共',
      'exec.time': '时间',
      'exec.name': '标的',
      'exec.action': '动作',
      'exec.detail': '明细',
      'exec.price': '价格',
      'exec.latency': '耗时',
      'exec.empty': '还没有执行记录，启动后第一笔动作会出现在这里。',
      'settings.fee': '成本',
      'settings.pool': '池',
      'settings.llm': '模型',
      'account.maxDD': '最大回撤',
      'panel.name': 'D-01 量化',
      'settings.title': '设置',
      'settings.hint': '所有改动即时保存，重启后仍生效',
      'settings.expand': '展开',
      'settings.collapse': '收起',
      'settings.saving': '保存中…',
      'settings.capitalTitle': '本金与仓位',
      'settings.capitalTip': '本金决定「1% 风险」到底是几块钱。跟交易所钱包，就不用手动改这个数。',
      'settings.capitalManual': '手动本金',
      'settings.capitalVenue': '跟交易所钱包',
      'settings.capitalManualUsd': '手动本金 U',
      'settings.capitalFraction': '用多少 %',
      'settings.capitalRefresh': '刷新余额',
      'settings.capitalNow': '本轮本金',
      'settings.capitalUnknown': '还没读到本金',
      'settings.capitalHint': '跟交易所钱包时，启动前会读一次 OKX 权益，按比例作为本轮本金；读不到就退回手动本金，不会用 10 万 U 假账本去下 7 U 的单。',
      'settings.defaultsTitle': '按历史习惯',
      'settings.defaultsTip': '从你以前的轮次里取中位数，只做建议，点一下才生效。',
      'settings.defaultsSuggest': '建议值',
      'settings.defaultsSample': '样本',
      'settings.defaultsActual': '实际平均',
      'settings.defaultsNotEnough': '干净的历史轮次还不够（要 ≥3 轮），先按默认值跑',
      'settings.defaultsApply': '采用建议值',
      'settings.defaultsReload': '重算',
      'settings.defaultsCurrent': '当前默认',
      'defaults.applied': '默认参数已更新',
      'defaults.failed': '没能更新默认参数',
      'settings.execTitle': '执行与仓位',
      'settings.exitLabel': '停止时',
      'settings.exitKeep': '保留仓位',
      'settings.exitClose': '自动平仓',
      'settings.margin': '保证金模式',
      'settings.isolated': '逐仓',
      'settings.cross': '全仓',
      'settings.leverage': '杠杆倍数',
      'settings.applyVenue': '下发到币安',
      'settings.marginHint': '逐仓把每个合约的风险隔开，单笔最多亏掉该仓保证金，适合这套多标的轮动策略；杠杆只影响保证金占用，不改变止损距离。',
      'settings.costTitle': '成本',
      'settings.taker': '手续费 bp',
      'settings.slippage': '滑点 bp',
      'settings.funding': '资金费',
      'settings.on': '计入',
      'settings.off': '不计',
      'settings.costHint': '开仓即扣一次进出手续费与滑点，持仓按小时累计资金费，平仓时一起结算，模拟盘与实盘用同一套成本。',
      'settings.keysTitle': '交易所密钥',
      'settings.applyVenue': '下发到交易所',
      'settings.venueName.okx': '欧易 OKX',
      'settings.venueName.binance': '币安 Binance',
      'settings.venueLabel': '交易通道',
      'settings.venueTip': '实盘下单走哪个交易所。欧易的股票永续合约更多，标普与纳指类 ETF 也更全。',
      'settings.okxKeyTip': '欧易 API Key。在欧易「账户 - API」创建，权限勾选「交易」，不要开「提现」。',
      'settings.okxSecretTip': '欧易 API Secret，创建时只显示一次，丢了只能重建。',
      'settings.okxPassTip': '欧易 API Passphrase，创建密钥时自己设置的口令，不是登录密码。',
      'settings.binanceKeyTip': '币安 API Key。在币安「API 管理」创建，只勾选合约交易权限。',
      'settings.binanceSecretTip': '币安 API Secret，创建时只显示一次。',
      'settings.simulated': '模拟盘',
      'settings.noKeys': '未配密钥，仅公共行情可达',
      'settings.publicOnly': '仅公共行情可达',
      'settings.saveTest': '保存并测试',
      'settings.testOnly': '只测连通',
      'settings.keysReady': '密钥已配置',
      'settings.keysMissing': '缺少字段',
      'settings.available': '可用',
      'settings.openPositions': '持仓',
      'settings.envSwitchedLive': '已自动切换为实盘：这把密钥属于实盘环境，模拟盘头会让 OKX 拒绝。',
      'settings.envSwitchedDemo': '已自动切换为模拟盘：这把密钥属于模拟盘环境。',
      'settings.keysHint': '只申请合约交易权限，不要开提现；测试网/模拟盘密钥与主网密钥互不通用。密钥只存在本机 quant/state/config.json。',
      'settings.testnet': '测试网',
      'settings.test': '测试连接',
      'settings.testing': '测试中…',
      'settings.ok': '已连通',
      'settings.llmTitle': '大模型决策',
      'settings.llmOn': '启用',
      'settings.llmModel': '模型',
      'settings.llmTest': '测试一次',
      'settings.llmCadence': '运行中每',
      'settings.llmCustom': '自定义',
      'settings.llmCap': '每小时最多',
      'settings.llmStyle': '风格',
      'settings.llmStyleBalanced': '平衡',
      'settings.llmStyleContrarian': '逆向',
      'settings.llmStyleTrend': '顺势',
      'settings.llmPower': '可动用的旋钮',
      'settings.llmGate': '调开仓门槛',
      'settings.llmFreeze': '暂停开仓',
      'settings.llmTrail': '调节移动止损',
      'brain.title': '盘面大脑',
      'brain.hint': '运行中被动触发：每 N 分钟读一次钱、筹码、情绪与事件，再决定要不要拧旋钮。',
      'brain.off': '未启用。开启后只在量化运行中自动判断，不做启动前的一次性建议。',
      'brain.noKey': '还没有配置模型密钥：设置 → 盘面大脑 → Key。',
      'brain.idle': '已就绪，等这一轮跑起来、或者点「现在问一次」。',
      'brain.ask': '现在问一次',
      'brain.asking': '思考中…',
      'brain.askTip': '额外花一次调用，不占用自动节奏',
      'brain.every': '节奏',
      'brain.minutes': '分钟',
      'brain.used': '本小时已用',
      'brain.lastAt': '上次判断',
      'brain.next': '下次约',
      'brain.stanceOn': '偏多',
      'brain.stanceOff': '偏空',
      'brain.stanceFlat': '中性',
      'brain.tape': '盘面性质',
      'brain.crowd': '谁在做错',
      'brain.edge': '我的优势',
      'brain.ifWrong': '反证',
      'brain.watch': '盯这些',
      'brain.veto': '回避',
      'brain.gate': '门槛',
      'brain.trailTight': '止损收紧',
      'brain.trailLoose': '止损放宽',
      'brain.freeze': '暂停开新仓',
      'brain.cautious': '降低仓位意愿',
      'brain.done': '已更新判断',
      'brain.failed': '判断失败，看上面的错误',
      'settings.auditOn': '记录大脑判断',
      'settings.auditKeep': '保留最近',
      'settings.auditStored': '已存',
      'settings.auditClear': '清空',
      'settings.auditHint': '每次判断（含输入简报）都会写到归档目录的 brain/ 里，可以导出、可以事后核对「当时它凭什么这么说」。',
      'import.title': '导入',
      'import.hint': '导入本插件导出的目录，格式与导出完全一致；合并只补充缺的，替换会覆盖同名文件。',
      'import.placeholder': '粘贴导出目录的完整路径，例如 D:\\dsh-data\\d01-archive\\exports\\20261129-005618',
      'import.check': '检查目录',
      'import.checking': '检查中…',
      'import.merge': '合并导入',
      'import.replace': '替换导入',
      'import.done': '已导入',
      'import.nothing': '没有新数据',
      'import.skipped': '跳过',
      'import.renamed': '改名',
      'import.missing': '缺',
      'import.none': '这一类没有数据',
      'import.noDir': '先填一个目录',
      'export.kind.sessions': '轮次',
      'export.kind.trades': '成交',
      'export.kind.equity': '权益',
      'export.kind.events': '事件',
      'export.kind.notes': '笔记',
      'export.kind.brain': '大脑判断',
      'export.kind.strategies': '策略',
      'backtest.applied': '按当前设置跑',
      'backtest.threshold': '门槛',
      'backtest.stride': '步长',
      'backtest.fees': '费用',
      'backtest.trail': '移动止损',
      'backtest.off': '关',
      'backtest.disabled': '已关规则',
      'backtest.weights': '调过权重',
      'backtest.disclaimer': '回放是单仓、无资金费、按 K 线极值成交的理想化版本；A 股 T+1 与涨跌停不建模，也没有盘面大脑的临时旋钮。它回答的是「这套规则在这段历史上大致什么形状」，不是实盘承诺。',
      'settings.llmHint': '开启后每隔设定分钟让模型看一遍盘面，只能微调净分或否决个别标的，不能改止损与仓位规则；模型失败或超时会自动退回纯量化。',
      'settings.riskTitle': '风险规则',
      'settings.poolTitle': '量化池',
      'settings.poolHint': '只对勾选的标的开仓；A 股标的仅做信号分析，不参与执行。',
      'settings.archiveTitle': '数据归档',
      'settings.archiveTip': '每轮的目标、权益曲线、成交、决策与复盘都会写进这里，可改目录、可长期保留，用来做策略迭代。',
      'settings.archiveDir': '目录',
      'settings.archiveDirTip': '留空用默认目录（插件内 quant/state/archive）；填绝对路径可放大盘或同步盘。',
      'settings.archiveKeep': '保留天数',
      'settings.archiveKeepTip': '0 表示永久保留；填 30 就只留最近 30 天的成交与权益明细（会话文件不删）。',
      'settings.archivePrune': '清理过期',
      'archive.unknown': '未知',
      'settings.poolTip': '这里决定引擎每轮要评估哪些标的。点名字切换开关，× 从池里移除，下面的输入框可以直接加任何币安/欧易合约符号。',
      'settings.poolRemove': '从量化池移除',
      'settings.poolAddHint': '输入合约符号回车添加，例如 SOLUSDT、NVDAUSDT、DOGEUSDT',
      'settings.poolSearch': '搜索标的（代码/名称）',
      'settings.poolExpand': '展开全部',
      'settings.poolCollapse': '收起',
      'settings.poolSelectFiltered': '全选当前列表',
      'settings.poolNoMatch': '没有匹配的标的',
      'settings.control.title': '经典 × 模型 协同控制',
      'settings.control.hint': '决定经典策略和量化模型如何共同决定方向/仓位；未启用时沿用旧 engine / primary / advisory 语义。',
      'settings.control.modeLabel': '协同模式',
      'settings.control.mode.legacy': '旧行为（不启用协同控制）',
      'settings.control.mode.classic_only': '仅经典（模型只观察）',
      'settings.control.mode.model_only': '仅模型（covered 由模型独占）',
      'settings.control.mode.model_primary': '模型为主（可回退经典）',
      'settings.control.mode.model_primary_classic_aux': '模型为主 + 经典辅助',
      'settings.control.mode.classic_primary_model_aux': '经典为主 + 模型辅助',
      'settings.control.mode.blend': '加权融合（blend）',
      'settings.control.mode.shadow_model': '影子模型（经典执行）',
      'settings.control.mode.shadow_classic': '影子经典（模型执行）',
      'settings.control.modeDesc.legacy': '未启用协同控制：沿用旧 engine / primary / advisory / autoFallback / stalePolicy 语义，行为逐字段不变。',
      'settings.control.modeDesc.classic_only': '经典策略决定全部标的；covered 的模型信号仅记录观察，不影响方向与仓位。',
      'settings.control.modeDesc.model_only': 'covered 标的只用模型（无效/低置信/stale → 空仓 + stalePolicy）；非 covered 默认仍走经典。',
      'settings.control.modeDesc.model_primary': '模型为主；模型无有效信号时按“模型无效回退”走经典或空仓。',
      'settings.control.modeDesc.model_primary_classic_aux': '模型为主；经典同向加成、强反向按冲突处理，经典无信号时模型照常。',
      'settings.control.modeDesc.classic_primary_model_aux': '经典为主；模型同向加成、强反向否决/减仓，经典无信号时默认不允许模型领跑。',
      'settings.control.modeDesc.blend': '按权重融合：模型签名分×权重 + 经典净分×权重；|score| 低于阈值时空仓，冲突可被权重压平。',
      'settings.control.modeDesc.shadow_model': '经典执行；模型只记录观察（影子对照），不参与方向与仓位。',
      'settings.control.modeDesc.shadow_classic': '模型执行（同“仅模型”）；经典只记录观察，不回退经典。',
      'settings.control.legacyNote': '未启用协同控制：沿用旧 engine / primary / advisory 语义。',
      'settings.control.shadowNote': '影子对照（不参与执行）',
      'settings.control.effective': '当前生效',
      'settings.control.weights': '权重（模型/经典）',
      'settings.control.modelWeight': '模型权重',
      'settings.control.classicWeight': '经典权重',
      'settings.control.blendThreshold': '融合阈值',
      'settings.control.agreeBoost': '一致加成',
      'settings.control.conflictAction': '冲突处理',
      'settings.control.conflictSize': '冲突减仓系数',
      'settings.control.classicVetoConviction': '经典否决阈值',
      'settings.control.modelVetoConfidence': '模型否决置信阈值',
      'settings.control.modelPrimaryFallback': '模型无效回退',
      'settings.control.auxPolicy': '辅助缺失处理',
      'settings.control.modelLeadOnClassicFlat': '经典空仓时允许模型领跑',
      'settings.control.uncoveredPolicy': '非 covered 标的',
      'settings.control.conflict.flat': '空仓观望',
      'settings.control.conflict.reduce': '减仓保留',
      'settings.control.conflict.model': '模型覆盖',
      'settings.control.conflict.classic': '经典覆盖',
      'settings.control.fallback.classic': '回退经典',
      'settings.control.fallback.flat': '空仓',
      'settings.control.aux.ignore': '忽略（经典不变）',
      'settings.control.aux.veto': '否决开仓',
      'settings.control.uncovered.classic': '经典',
      'settings.control.uncovered.flat': '空仓',
      'settings.control.on': '开启',
      'settings.control.off': '关闭',
      'settings.control.savedHint': '保存后下一 tick 生效。',
      'settings.execTip': '停止量化时是否顺手平掉仓位，以及保证金模式与杠杆：这两项会下发到交易所。',
      'settings.marginTip': '逐仓 = 每个合约独立保证金，最多亏掉这一仓；全仓 = 所有仓位共用保证金，抗回撤但可能被连环爆仓。',
      'settings.leverageTip': '杠杆决定占用多少保证金，不改变止损距离；止损由 ATR 决定，所以杠杆越大，同样风险对应的名义额越大。',
      'settings.costTip': '模拟盘与实盘共用同一套成本口径，回测里已经扣掉这些摩擦。',
      'settings.takerTip': '开仓与平仓各收一次手续费，单位是基点（bp，万分之一）。欧易永续 taker 约 5bp，币安约 4bp。',
      'settings.slippageTip': '市价单成交价与盘口的差，按 bp 估算；流动性差的股票合约要调大。',
      'settings.fundingTip': '永续合约每 8 小时收一次资金费，多头付给空头或反之；开启后按持仓小时数累加进盈亏。',
      'settings.llmIntervalTip': '大模型每隔多少分钟介入一次。间隔越短越灵敏，但也更贵；只在有持仓或接近开仓时才值得调小。',
      'settings.riskTip': '负向管亏钱，正向管利润回吐。触发后的动作只允许提示、减半、停机，监控层不会自己乱下单。',
      'settings.negativeTip': '亏钱方向的风险：触发后可选择只提示、砍掉一半仓位、或直接停掉本轮量化。',
      'settings.positiveTip': '赚钱方向的风险：利润回吐过多时提示、锁盈减半或停机，防止一波回调把浮盈还回去。',
      'settings.ddTip': '从本轮权益最高点回撤多少个百分点算风险，默认 2.5%。',
      'settings.velTip': '最近几个点位的下跌速度，跌太快即使总回撤不大也算风险，默认 1.2%。',
      'settings.givebackTip': '曾经赚到过锁盈起点后，从最高浮盈回吐多少就触发，默认 1.2%。',
      'settings.armTip': '本轮收益率达到多少才算「进入盈利保护」，默认 1.5%。',
      'risk.negative': '负向',
      'risk.positive': '正向',
      'risk.calm': '风险平稳',
      'risk.dd': '回撤阈值',
      'risk.vel': '下跌速度',
      'risk.giveback': '回吐阈值',
      'risk.arm': '锁盈起点',
      'risk.act.notify': '仅提示',
      'risk.act.derisk': '减半',
      'risk.act.lock': '锁盈减半',
      'risk.act.stop': '停止',
      'risk.act.off': '不动作',
      'risk.rule.drawdown': '权益回撤',
      'risk.rule.velocity': '急跌',
      'risk.rule.funding': '资金费过高',
      'risk.rule.basis': '基差偏离',
      'risk.rule.regimeFlip': '阶段反转',
      'risk.rule.giveback': '利润回吐',
      'risk.rule.exhaustion': '动能衰竭',
      'account.closeAll': '全部平仓',
      'account.closeOne': '平',
      'account.closing': '平仓中…',
      'strategy.title': '策略库',
      'strategy.hint': '七套规则，各写清它在赌什么',
      'backtest.title': '历史回放',
      'backtest.hint': '同一套规则在历史 K 线上的表现',
      'backtest.idle': '选一个标的跑一遍',
      'backtest.busy': '回放中…',
      'backtest.pnl': '总收益',
      'side.long': '做多',
      'side.short': '做空',
      'side.flat': '观望',
      'side.near': '临近',
      'market.crypto': '加密',
      'market.us': '美股合约',
      'market.cn': 'A股',
      'action.extreme-on': '开启极端模式',
      'action.extreme-off': '关闭极端模式',
      'action.add': '记笔记',
      'action.remove': '删除',
      'action.bundle': '安装插件',
      'action.decide': '模型判断',
      'action.freeze': '暂停开仓',
      'action.trail': '止损上移',
      'action.notify': '通知设置',
      'action.notify-test': '通知测试',
      'action.suggest': 'AI 复盘',
      'action.open': '开仓',
      'action.close': '平仓',
      'action.watch': '观察',
      'action.pick': '选股',
      'action.start': '启动',
      'action.stop': '停止',
      'action.switch': '切换',
      'action.reset': '重置',
      'action.keys': '密钥',
      'action.test': '连通测试',
      'action.apply': '下发参数',
      'action.closeAll': '全部平仓',
      'action.save': '保存设置',
      'note.universe': '量化池',
      'note.trading': '交易通道',
      'note.margin': '保证金与杠杆',
      'note.fees': '成本',
      'note.risk': '风险规则',
      'note.llm': '大模型',
      'note.exitPolicy': '停止策略',
      'note.config': '设置',
      'status.ok': '正常',
      'status.configured': '已保存',
      'status.cleared': '已清除',
      'status.filled': '已成交',
      'status.rejected': '被拒',
      'status.simulated': '模拟',
      'status.shadow': '影子',
      'status.near-threshold': '临近',
      'status.analysis-only': '仅分析',
      'status.running-order': '运行中',
      'status.manual': '手动',
      'status.paper': '模拟盘',
      'status.live': '实盘',
      'signals.reference': '观望标的显示的是「若触发」的参考位，仅作参考',
      'regime.trendUp': '上升趋势',
      'regime.trendDown': '下降趋势',
      'regime.range': '区间',
      'regime.squeeze': '收敛',
      'regime.shock': '冲击',
      'family.trend': '趋势',
      'family.momentum': '动量',
      'family.reversion': '回归',
      'family.event': '事件',
      'family.derivatives': '资金面',
      'family.structure': '结构',
      'family.custom': '我的规则',
      'point.buy1': '一买',
      'point.buy2': '二买',
      'point.buy3': '三买',
      'point.sell1': '一卖',
      'point.sell2': '二卖',
      'point.sell3': '三卖',
    }

    const EN = {
      panel: 'D-01 quant',
      'panel.title': 'D-01 quant',
      'panel.subtitle': 'Regime-adaptive · perp execution · fully traced',
      'panel.refresh': 'Refresh',
      'suite.update': 'Update',
      'suite.updating': 'Updating…',
      'suite.done': 'Updated',
      'suite.failed': 'Update failed',
      'suite.local': 'Local directory install: edits apply directly',
      'view.desk': 'Desk',
      'view.archive': 'Archive',
      'view.evolution': 'Evolution',
      'view.extreme': 'Extreme',
      'run.extreme': 'extreme mode',
      'run.extremeTip': 'In extreme mode only the clock stops the machine: profit/loss boundaries, the trade cap and risk monitoring never switch it off (risk only freezes new entries). Usable live, but it keeps trading until the window ends.',
      'run.extremeOn': 'extreme mode running',
      'run.extremeHint': 'stops on time only · P&L, trade cap and risk do not stop it',
      'run.coach': 'AI review before start',
      'run.coachTip': 'Sends a digest of past fills, reviews and your notes to the model, then shows proposed parameter and weight changes for you to confirm.',
      'coach.title': 'AI review before start',
      'coach.digest': '{chars} chars · {runs} runs · {trades} fills · {notes} notes',
      'coach.thinking': 'Reading history and notes… (10-30s)',
      'coach.changes': 'Proposed changes',
      'coach.noChange': 'Nothing to change this round — run it as configured.',
      'coach.journal': 'Journal it wrote',
      'coach.risks': 'Risks it flagged',
      'coach.riskAction': 'loss-side action',
      'coach.onStop': 'on stop',
      'coach.close': 'close all',
      'coach.keep': 'keep positions',
      'coach.trail': 'trailing stop',
      'coach.maxTrades': 'trade cap',
      'coach.weight': 'weight',
      'coach.disable': 'disable rule',
      'coach.applying': 'applying…',
      'coach.applyStart': 'Apply and start',
      'coach.skipStart': 'Start without applying',
      'coach.startAnyway': 'Start anyway',
      'coach.again': 'Ask again',
      'coach.closeBtn': 'Close',
      'coach.footnote': 'The model may only touch risk actions, exit-on-stop, trailing stops, the trade cap and rule weights/switches. It cannot change sizing, leverage or venue settings, and every change lands in the archive.',
      'settings.notifyTitle': 'Trade notifications',
      'settings.notifyTip': 'One push per stop, target, trailing stop and session end, over your own WeChat/Telegram channel.',
      'settings.notifyTest': 'send test',
      'settings.notifyHint': 'WeCom group bots only need the webhook URL; Server酱/PushPlus/Bark need their sendkey; Telegram needs a bot token, chat_id and network access to api.telegram.org. The same symbol and kind fires at most once per 90s.',
      'settings.extremeTitle': 'Extreme mode',
      'settings.extremeTip': 'For finishing training samples: drop every non-time boundary.',
      'settings.extremeOn': 'default on',
      'settings.extremeOff': 'default off',
      'settings.extremeDefault': 'default for the start card; a single run can still override',
      'settings.extremeHint': 'Normally a session stops on profit/loss/trade-cap or risk monitoring — that is protection live. In extreme mode those boundaries are logged instead, risk monitoring degrades to a 45-minute freeze on new entries, and open positions still follow their own stops and targets until the window ends. Good for continuous training data, and it can bleed steadily; size down before trying live.',
      'notify.kind.stop-loss': 'stop',
      'notify.kind.take-profit': 'target',
      'notify.kind.trail': 'trail',
      'notify.kind.session-stop': 'session end',
      'notify.type.wecom': 'WeCom',
      'notify.type.serverchan': 'ServerChan',
      'notify.type.pushplus': 'PushPlus',
      'notify.type.bark': 'Bark',
      'notify.type.telegram': 'Telegram',
      'notify.type.webhook': 'custom',
      'notify.namePh': 'name',
      'notify.add': 'add channel',
      'notify.urlPh.wecom': 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…',
      'notify.urlPh.serverchan': 'https://sctapi.ftqq.com/…',
      'notify.urlPh.pushplus': 'https://www.pushplus.plus/send',
      'notify.urlPh.bark': 'https://api.day.app/…',
      'notify.urlPh.telegram': 'https://api.telegram.org',
      'notify.urlPh.webhook': 'https://your-endpoint',
      'view.notes': 'Notes',
      'view.rules': 'Rules',
      'notes.title': 'Trading notes',
      'notes.hint': 'Fragmented jottings: ideas, plans, reviews, mistakes, watches. Stored next to trades and history in one archive folder, exportable as a bundle.',
      'notes.total': 'Notes',
      'notes.months': 'Months',
      'notes.dir': 'Folder',
      'notes.placeholder': 'Write it down… one line works: what I see, what I do, why',
      'notes.save': 'Save',
      'notes.saving': 'Saving…',
      'notes.enterHint': 'Enter saves · Shift+Enter newline · tags comma separated',
      'notes.search': 'Search text or symbol',
      'notes.tagsPlaceholder': 'tags, comma separated',
      'notes.empty': 'No notes yet. One line now beats a paragraph later.',
      'notes.clearFilter': 'Clear filter',
      'notes.export': 'Export notes',
      'notes.edit': 'Edit',
      'notes.delete': 'Delete',
      'notes.confirmDelete': 'Confirm',
      'notes.cancel': 'Cancel',
      'notes.collapse': 'Collapse',
      'notes.expand': 'Expand',
      'notes.kind.insight': 'Insight',
      'notes.kind.plan': 'Plan',
      'notes.kind.review': 'Review',
      'notes.kind.mistake': 'Mistake',
      'notes.kind.watch': 'Watch',
      'rules.title': 'Rule library',
      'rules.hint': 'Every row is one voting rule. Muting or re-weighting applies to the next round without touching code; your own rules live in strategies/ inside the archive folder.',
      'rules.reload': 'Reload',
      'rules.builtin': 'Built-in',
      'rules.custom': 'Custom',
      'rules.disabled': 'Muted',
      'rules.dir': 'Rule folder',
      'rules.errors': 'Some rules failed to load:',
      'rules.colName': 'Rule',
      'rules.colWeight': 'Weight',
      'rules.colVote': 'Vote',
      'rules.colState': 'State',
      'rules.on': 'On',
      'rules.off': 'Muted',
      'rules.delete': 'Delete',
      'rules.confirmDelete': 'Confirm',
      'rules.add': 'New rule',
      'rules.zeroHint': 'Weight 0 mutes it for this round, 1 keeps it as is, 2 doubles it.',
      'rules.addTitle': 'Create or overwrite a rule',
      'rules.addHint': 'Use a filename like my-idea.mjs. The file is imported once before saving, so a broken rule never lands on disk.',
      'rules.useTemplate': 'Use template',
      'rules.save': 'Save and load',
      'rules.saving': 'Checking…',
      'rules.saved': 'Loaded',
      'rules.aiHint': 'To have an AI write it: paste the prompt from section 6 of docs/STRATEGY-AUTHORING.md together with your idea, then paste the code back here.',
      'rules.customTag': 'custom',
      'export.run': 'Export data',
      'export.busy': 'Exporting…',
      'export.done': 'Exported',
      'export.files': 'files',
      'run.frozen': 'Negative signals clustered, new entries paused (open positions keep their own stop and target)',
      'run.frozenResume': 'resume entries at',
      'review.stoppedBecause': 'Stopped because',
      'review.rulesVoted': 'Rules that voted this round',
      'archive.title': 'Archive',
      'archive.hint': 'Every run keeps its goals, equity curve, fills and review so strategies can evolve from real data.',
      'archive.reload': 'Reload',
      'archive.exportKinds': 'The export carries (one bundle, JSONL/CSV/Markdown):',
      'archive.export': 'Export all',
      'archive.sessions': 'Sessions',
      'archive.size': 'Size',
      'archive.keep': 'Keep',
      'archive.days': 'days',
      'archive.forever': 'forever',
      'archive.dir': 'Directory',
      'archive.empty': 'Nothing archived yet — start a run for a few minutes and it will appear here.',
      'archive.colTime': 'Started',
      'archive.colStatus': 'Status',
      'archive.colPnl': 'P&L',
      'archive.colTrades': 'Trades',
      'archive.colWin': 'Win',
      'archive.colReview': 'Review',
      'archive.detail': 'Run detail',
      'archive.close': 'Close',
      'archive.baseline': 'Start equity',
      'archive.final': 'End equity',
      'archive.findings': 'Findings',
      'archive.next': 'Next round',
      'archive.detailTrades': 'Fills that day',
      'archive.noTrades': 'No fills recorded for that day.',
      'archive.noCurve': 'This run left no equity curve.',
      'archive.reason.profit': 'Stopped on profit target',
      'archive.reason.loss': 'Stopped on loss limit',
      'archive.reason.time': 'Stopped at period end',
      'archive.reason.trades': 'Stopped on trade cap',
      'archive.reason.manual': 'Manual stop',
      'archive.reason.superseded': 'Superseded by a newer session (auto-finalized archive entry)',
      'archive.reason.risk-negative': 'Stopped by risk (negative)',
      'archive.reason.risk-positive': 'Stopped by risk (positive)',
      'archive.reason.session-stop-risk-negative': 'Stopped by risk (negative)',
      'archive.reason.session-stop-risk-positive': 'Stopped by risk (positive)',
      'panel.footer': 'Data from Binance spot and perps; A-shares are analysis-only and never executed.',
      'run.title': 'Run control',
      'run.hint': 'Set goals, then start: profit target, loss limit, planned hours or trade cap stops the run and writes the review.',
      'run.goalLine': 'Goals: +{profit}% / -{loss}% / {hours}h',
      'dual.title': 'Paper + live (dual track)',
      'dual.live': 'Live primary',
      'dual.paper': 'Paper shadow',
      'dual.running': 'Dual track running (live primary + paper shadow)',
      'dual.onlyPaper': 'Paper only (current)',
      'dual.onlyLive': 'Live only (current)',
      'dual.idle': 'No running session',
      'dual.currentReal': 'Current real state',
      'dual.singleNote': 'Backend dual sessions (sessions/dual) are not enabled/returned yet: the real state is single-track and this UI will not pretend both are running.',
      'dual.livePending': 'Live not ready (no keys / liveEnabled=false / simulated): the live track will not execute real orders.',
      'dual.autoOff': 'Live never auto-starts; dual track requires explicit target=both and confirmation of liveEnabled / keys / positions.',
      'dual.shared': 'Same model / loop / forecasts; separate ledgers and risk per track, no cross-booking.',
      'dual.primary': 'primary',
      'dual.shadow': 'shadow',
      'dual.inactive': 'inactive',
      'dual.equity': 'Equity',
      'dual.pnl': 'Run P&L',
      'dual.elapsed': 'Elapsed',
      'dual.trades': 'Closed',
      'dual.opens': 'Opens',
      'dual.positions': 'Positions',
      'dual.loop': 'Shared loop',
      'dual.sources': 'Ledger',
      'dual.startBoth': 'Start paper alongside live (target=both)',
      'dual.startBothHint': 'Only when backend dual.liveReady and no real positions; explicit confirm switches to live primary + paper shadow (never bypasses liveEnabled / keys / position checks, never silently flattens).',
      'dual.stopTrack': 'Stop this track',
      'run.start': 'Start',
      'run.stop': 'Stop',
      'run.confirmStop': 'Confirm stop',
      'run.confirmHint': 'click again to stop',
      'run.cancel': 'Cancel',
      'run.toProfit': 'To target',
      'run.toLoss': 'To limit',
      'run.lastStop': 'Last run:',
      'form.profit': 'Profit target %',
      'form.loss': 'Loss limit %',
      'form.hours': 'Hours',
      'form.trades': 'Max trades',
      'status.idle': 'Idle',
      'status.running': 'Running',
      'status.stopped': 'Stopped',
      'venue.paper': 'Paper',
      'venue.live': 'Live',
      'venue.shadow': 'shadow',
      'venue.shadowHint': 'Live selected but no Binance keys: orders are logged, never sent.',
      'account.title': 'Account',
      'account.hint': 'Paper book, cumulative across runs — this run is in the review card',
      'account.elapsed': 'Elapsed',
      'account.trades': 'Closed (incl. manual)',
      'account.tradesHint': 'Completed round trips this run, including manual closes; open positions and partial risk reductions do not count — this is what the trade cap counts',
      'account.elapsedHint': 'Live from session.startedAt (ticks every second) and calibrated to the snapshot server clock',
      'account.opens': 'Opened',
      'account.opensHint': 'Entries opened since this run started; it only grows and excludes positions carried over from the previous run',
      'account.inherited': 'incl. carried',
      'account.positionsHint': 'Positions open right now, capped at 6; includes ones carried over from the previous run ("keep positions on stop"), so it can exceed Opened',
      'run.equity': 'Run equity',
      'run.runPnl': 'Run P&L',
      'run.cumPnl': 'Cumulative P&L',
      'run.cumPnlHint': 'Cumulative paper ledger across runs (not reset per run); run P&L is next to the equity number above',
      'run.updatedAt': 'Updated',
      'run.liveNow': 'live',
      'run.updatedHint': 'While running the snapshot refreshes every 5s (without ticking); the clock is calibrated to snapshot server time',
    'account.margin': 'Margin used',
    'account.gross': 'Gross exposure',
    'account.free': 'Free margin',
    'account.riskStop': 'Risk if all stop',
    'account.plan': 'Sizing plan',
    'account.perSymbol': 'per symbol',
    'account.grossCap': 'gross cap',
    'account.qty': 'Qty',
    'account.notional': 'Notional',
    'account.share': 'Of equity',
    'account.leverage': 'Leverage',
    'account.stop': 'Stop',
    'account.takeProfit': 'Target',
    'account.liquidation': 'Liq.',
    'account.trail': 'trail',
    'account.breakeven': 'breakeven',
    'account.exportPlan': 'Export plans',
    'account.importPlan': 'Import plans',
    'account.exporting': 'Exporting…',
    'account.importing': 'Importing…',
    'account.importPlanHint': 'Merge an exported plan ledger back; duplicates are skipped',
    'account.planTrace': 'Plan',
    'account.planOverride': 'manual override',
    'account.planBias': 'manual/model bias',
    'account.longs': 'long',
    'account.shorts': 'short',
      'account.positions': 'Positions',
      'account.realised': 'Realised',
      'account.unrealised': 'Open P&L',
      'account.peak': 'Peak equity',
      'account.drawdown': 'Max DD',
      'account.winRate': 'Win rate',
      'account.pf': 'Profit factor',
      'account.flat': 'No equity curve yet — it refreshes once the run starts.',
      'review.title': 'Run review',
      'review.pnl': 'P&L',
      'review.pnlPct': 'Return',
      'review.goals': 'Goals',
      'review.next': 'Next run',
      'signals.title': 'Regime and signals',
      'signals.hint': 'Net score is the regime-weighted blend of all rules',
      'signals.name': 'Instrument',
      'signals.regime': 'Regime',
      'signals.net': 'Net',
      'signals.side': 'Side',
      'signals.entry': 'Entry',
      'signals.stop': 'Stop',
      'signals.target': 'Target',
      'signals.latency': 'Pass',
      'signals.top': 'Top net',
      'signals.gate': 'gate',
      'exec.title': 'Execution trace',
      'exec.hint': 'Every open, close, watch and venue switch; the total spans runs — this run starts at its 启动 row',
      'exec.count': 'total',
      'exec.time': 'Time',
      'exec.name': 'Name',
      'exec.action': 'Action',
      'exec.detail': 'Detail',
      'exec.price': 'Price',
      'exec.latency': 'ms',
      'exec.empty': 'No execution yet — the first action appears here after start.',
      'settings.fee': 'cost',
      'settings.pool': 'pool',
      'settings.llm': 'model',
      'account.maxDD': 'max drawdown',
      'panel.name': 'D-01 Quant',
      'settings.title': 'Settings',
      'settings.hint': 'every change saves immediately and survives restarts',
      'settings.expand': 'Open',
      'settings.collapse': 'Close',
      'settings.saving': 'saving…',
      'settings.capitalTitle': 'Bankroll and sizing',
      'settings.capitalTip': 'The bankroll is what one percent risk is a percent of. Follow the venue wallet and you never edit it by hand.',
      'settings.capitalManual': 'Manual',
      'settings.capitalVenue': 'Follow venue wallet',
      'settings.capitalManualUsd': 'manual U',
      'settings.capitalFraction': 'use %',
      'settings.capitalRefresh': 'Refresh balance',
      'settings.capitalNow': 'This run',
      'settings.capitalUnknown': 'bankroll not read yet',
      'settings.capitalHint': 'With the venue wallet we read OKX equity before each start and size off that share. If it cannot be read we fall back to the manual number instead of trading a fake 100k book.',
      'settings.defaultsTitle': 'From your history',
      'settings.defaultsTip': 'Median of your past runs. A suggestion only — nothing changes until you click.',
      'settings.defaultsSuggest': 'Suggested',
      'settings.defaultsSample': 'Sample',
      'settings.defaultsActual': 'Actual',
      'settings.defaultsNotEnough': 'Not enough clean runs yet (need 3+)',
      'settings.defaultsApply': 'Use suggestion',
      'settings.defaultsReload': 'Recalculate',
      'settings.defaultsCurrent': 'current defaults',
      'defaults.applied': 'Start defaults updated',
      'defaults.failed': 'Could not update the defaults',
      'settings.execTitle': 'Execution and margin',
      'settings.exitLabel': 'on stop',
      'settings.exitKeep': 'keep positions',
      'settings.exitClose': 'close all',
      'settings.margin': 'margin mode',
      'settings.isolated': 'isolated',
      'settings.cross': 'cross',
      'settings.leverage': 'leverage',
      'settings.applyVenue': 'push to Binance',
      'settings.marginHint': 'Isolated keeps each contract risk separate — a single trade can only lose that position margin, which suits rotating multi-symbol flow. Leverage only changes margin usage, not stop distance.',
      'settings.costTitle': 'Costs',
      'settings.taker': 'taker bp',
      'settings.slippage': 'slippage bp',
      'settings.funding': 'funding',
      'settings.on': 'counted',
      'settings.off': 'ignored',
      'settings.costHint': 'Entry pays fees and slippage at once, open positions accrue funding hourly, and everything settles on close — paper and live share the same cost model.',
      'settings.keysTitle': 'Exchange keys',
      'settings.venueName.okx': 'OKX',
      'settings.venueName.binance': 'Binance',
      'settings.venueLabel': 'venue',
      'settings.venueTip': 'Which exchange receives live orders. OKX lists more equity perps plus SPY/QQQ style ETFs.',
      'settings.okxKeyTip': 'OKX API key: create under Account → API, grant trade permission only.',
      'settings.okxSecretTip': 'OKX API secret, shown once at creation.',
      'settings.okxPassTip': 'OKX API passphrase set when the key was created — not your login password.',
      'settings.binanceKeyTip': 'Binance API key with futures trading permission only.',
      'settings.binanceSecretTip': 'Binance API secret, shown once at creation.',
      'settings.simulated': 'demo',
      'settings.noKeys': 'no keys — public endpoints only',
      'settings.publicOnly': 'public endpoints only',
      'settings.saveTest': 'save & test',
      'settings.testOnly': 'test only',
      'settings.keysReady': 'keys configured',
      'settings.keysMissing': 'missing',
      'settings.available': 'available',
      'settings.openPositions': 'positions',
      'settings.envSwitchedLive': 'Switched to live: these keys belong to the live environment and OKX rejects the demo header.',
      'settings.envSwitchedDemo': 'Switched to demo: these keys belong to the demo environment.',
      'settings.keysHint': 'Grant futures trading only, never withdrawals; demo keys differ from production. Keys stay in the local quant/state/config.json.',
      'settings.testnet': 'testnet',
      'settings.test': 'check',
      'settings.testing': 'checking…',
      'settings.ok': 'connected',
      'settings.llmTitle': 'Model overlay',
      'settings.llmOn': 'enable',
      'settings.llmModel': 'model',
      'settings.llmTest': 'run once',
      'settings.llmCadence': 'during a run, every',
      'settings.llmCustom': 'custom',
      'settings.llmCap': 'max per hour',
      'settings.llmStyle': 'style',
      'settings.llmStyleBalanced': 'balanced',
      'settings.llmStyleContrarian': 'contrarian',
      'settings.llmStyleTrend': 'trend',
      'settings.llmPower': 'allowed knobs',
      'settings.llmGate': 'entry bar',
      'settings.llmFreeze': 'pause entries',
      'settings.llmTrail': 'trailing stop',
      'brain.title': 'Tape brain',
      'brain.hint': 'Passive, in-run: every N minutes it reads money, positioning, mood and events, then decides whether a knob should move.',
      'brain.off': 'Off. When enabled it only thinks while a run is live — no pre-run one-off advice.',
      'brain.noKey': 'No model key yet: Settings → Tape brain → Key.',
      'brain.idle': 'Ready — waiting for a live run, or press "think now".',
      'brain.ask': 'think now',
      'brain.asking': 'thinking…',
      'brain.askTip': 'one extra call outside the automatic cadence',
      'brain.every': 'cadence',
      'brain.minutes': 'min',
      'brain.used': 'used this hour',
      'brain.lastAt': 'last read',
      'brain.next': 'next ~',
      'brain.stanceOn': 'risk-on',
      'brain.stanceOff': 'risk-off',
      'brain.stanceFlat': 'neutral',
      'brain.tape': 'tape',
      'brain.crowd': 'who is wrong',
      'brain.edge': 'my edge',
      'brain.ifWrong': 'disproof',
      'brain.watch': 'watch',
      'brain.veto': 'avoid',
      'brain.gate': 'bar',
      'brain.trailTight': 'trail tighter',
      'brain.trailLoose': 'trail looser',
      'brain.freeze': 'entries paused',
      'brain.cautious': 'cautious',
      'brain.done': 'verdict updated',
      'brain.failed': 'call failed — see the error above',
      'settings.auditOn': 'Keep verdicts',
      'settings.auditKeep': 'Keep last',
      'settings.auditStored': 'stored',
      'settings.auditClear': 'clear',
      'settings.auditHint': 'Every verdict (with the brief it saw) lands in brain/ inside the archive, so you can export it and check later what it was looking at.',
      'import.title': 'Import',
      'import.hint': 'Import a folder this plugin exported — the format is identical both ways. Merge only adds what is missing; replace overwrites same-named files.',
      'import.placeholder': 'Paste the full export folder, e.g. D:\\dsh-data\\d01-archive\\exports\\20261129-005618',
      'import.check': 'Check folder',
      'import.checking': 'checking…',
      'import.merge': 'Merge in',
      'import.replace': 'Replace',
      'import.done': 'imported',
      'import.nothing': 'nothing new',
      'import.skipped': 'skipped',
      'import.renamed': 'renamed',
      'import.missing': 'missing',
      'import.none': 'no data of this kind',
      'import.noDir': 'Enter a folder first',
      'export.kind.sessions': 'runs',
      'export.kind.trades': 'trades',
      'export.kind.equity': 'equity',
      'export.kind.events': 'events',
      'export.kind.notes': 'notes',
      'export.kind.brain': 'verdicts',
      'export.kind.strategies': 'strategies',
      'backtest.applied': 'ran with',
      'backtest.threshold': 'gate',
      'backtest.stride': 'stride',
      'backtest.fees': 'fees',
      'backtest.trail': 'trail',
      'backtest.off': 'off',
      'backtest.disabled': 'rules off',
      'backtest.weights': 'weights tuned',
      'backtest.disclaimer': 'The replay is single-position, funding-free and fills at candle extremes; A-share T+1 and price limits are not modelled, and there are no tape-brain knobs. It describes the shape of these rules on this history — not a promise about live trading.',
      'settings.llmHint': 'When enabled the model reviews the tape at the chosen interval and may only nudge net scores or veto symbols; it cannot change stops or sizing, and falls back to pure quant on failure.',
      'settings.riskTitle': 'Risk rules',
      'settings.poolTitle': 'Quant pool',
      'settings.poolHint': 'Only ticked symbols are traded; A-shares stay analysis-only.',
      'settings.archiveTitle': 'Archive',
      'settings.archiveTip': 'Goals, equity curve, fills, decisions and reviews are written here for later strategy work.',
      'settings.archiveDir': 'Directory',
      'settings.archiveDirTip': 'Empty uses the plugin default (quant/state/archive); an absolute path works too.',
      'settings.archiveKeep': 'Keep days',
      'settings.archiveKeepTip': '0 keeps everything; 30 keeps only the last 30 days of fills and equity marks (session files stay).',
      'settings.archivePrune': 'Prune',
      'archive.unknown': 'unknown',
      'settings.poolTip': 'Pick what the engine evaluates each round. Click a name to toggle, × removes it, and the box below adds any Binance/OKX contract symbol.',
      'settings.poolRemove': 'remove from pool',
      'settings.poolAddHint': 'Type a contract symbol and press Enter, e.g. SOLUSDT, NVDAUSDT',
      'settings.poolSearch': 'Search symbols (key/name)',
      'settings.poolExpand': 'Show all',
      'settings.poolCollapse': 'Collapse',
      'settings.poolSelectFiltered': 'Select all shown',
      'settings.poolNoMatch': 'No matching symbols',
      'settings.control.title': 'Classic × model control',
      'settings.control.hint': 'How classic strategies and the quant model jointly decide direction/sizing. Legacy engine / primary / advisory semantics apply when off.',
      'settings.control.modeLabel': 'Control mode',
      'settings.control.mode.legacy': 'Legacy (off)',
      'settings.control.mode.classic_only': 'Classic only (model observes)',
      'settings.control.mode.model_only': 'Model only (covered)',
      'settings.control.mode.model_primary': 'Model primary (fallback)',
      'settings.control.mode.model_primary_classic_aux': 'Model primary + classic aux',
      'settings.control.mode.classic_primary_model_aux': 'Classic primary + model aux',
      'settings.control.mode.blend': 'Weighted blend',
      'settings.control.mode.shadow_model': 'Shadow model (classic executes)',
      'settings.control.mode.shadow_classic': 'Shadow classic (model executes)',
      'settings.control.modeDesc.legacy': 'Off: legacy engine / primary / advisory / autoFallback / stalePolicy semantics, unchanged field by field.',
      'settings.control.modeDesc.classic_only': 'Classic decides every symbol; covered model signals are observation only and never affect direction or size.',
      'settings.control.modeDesc.model_only': 'Covered symbols use the model only (invalid/low-confidence/stale → flat + stalePolicy); non-covered default to classic.',
      'settings.control.modeDesc.model_primary': 'Model first; with no valid model signal use the fallback (classic or flat).',
      'settings.control.modeDesc.model_primary_classic_aux': 'Model first; classic agrees → boost, strong opposite → conflict action; classic flat → model unchanged.',
      'settings.control.modeDesc.classic_primary_model_aux': 'Classic first; strong model agrees → boost, strong opposite → veto/reduce; model leads on classic flat only if enabled.',
      'settings.control.modeDesc.blend': 'Weighted score: model signed×weight + classic net×weight; |score| below threshold → flat; weights can resolve conflicts.',
      'settings.control.modeDesc.shadow_model': 'Classic executes; the model is recorded as a shadow observation only.',
      'settings.control.modeDesc.shadow_classic': 'Model executes (model-only semantics); classic is recorded as a shadow observation, no classic fallback.',
      'settings.control.legacyNote': 'Control off: legacy engine / primary / advisory semantics apply.',
      'settings.control.shadowNote': 'shadow observation only',
      'settings.control.effective': 'Effective now',
      'settings.control.weights': 'Weights (model/classic)',
      'settings.control.modelWeight': 'Model weight',
      'settings.control.classicWeight': 'Classic weight',
      'settings.control.blendThreshold': 'Blend threshold',
      'settings.control.agreeBoost': 'Agreement boost',
      'settings.control.conflictAction': 'Conflict action',
      'settings.control.conflictSize': 'Conflict size factor',
      'settings.control.classicVetoConviction': 'Classic veto conviction',
      'settings.control.modelVetoConfidence': 'Model veto confidence',
      'settings.control.modelPrimaryFallback': 'Model-missing fallback',
      'settings.control.auxPolicy': 'Aux unavailable',
      'settings.control.modelLeadOnClassicFlat': 'Let model lead on classic flat',
      'settings.control.uncoveredPolicy': 'Non-covered symbols',
      'settings.control.conflict.flat': 'Flat / no entry',
      'settings.control.conflict.reduce': 'Reduce size',
      'settings.control.conflict.model': 'Model overrides',
      'settings.control.conflict.classic': 'Classic overrides',
      'settings.control.fallback.classic': 'Classic',
      'settings.control.fallback.flat': 'Flat',
      'settings.control.aux.ignore': 'Ignore (classic unchanged)',
      'settings.control.aux.veto': 'Block new entries',
      'settings.control.uncovered.classic': 'Classic',
      'settings.control.uncovered.flat': 'Flat',
      'settings.control.on': 'on',
      'settings.control.off': 'off',
      'settings.control.savedHint': 'Takes effect on the next tick after saving.',
      'settings.execTip': 'Whether a stop also flattens positions, plus margin mode and leverage — the last two are pushed to the exchange.',
      'settings.marginTip': 'Isolated keeps each contract separate; cross shares margin across positions and survives deeper drawdowns but risks cascading liquidation.',
      'settings.leverageTip': 'Leverage sets margin usage, not stop distance; stops come from ATR, so higher leverage means bigger notional for the same risk.',
      'settings.costTip': 'Paper and live share one cost model, and the walk-forward backtest already pays it.',
      'settings.takerTip': 'Fees paid on entry and exit in basis points. OKX perps are ~5bp taker, Binance ~4bp.',
      'settings.slippageTip': 'Gap between market fill and quoted price, in bp; raise it for thin equity contracts.',
      'settings.fundingTip': 'Perps settle funding every 8 hours; when counted, it accrues by holding hours into PnL.',
      'settings.llmIntervalTip': 'How often the model may intervene. Shorter is more responsive but pricier.',
      'settings.riskTip': 'Downside guards losses, upside guards giving profits back. Actions are limited to notify, halve, and stop — the monitor never places orders on its own.',
      'settings.negativeTip': 'Loss-side triggers: notify only, cut half, or stop the session.',
      'settings.positiveTip': 'Profit-side triggers: notify, lock half, or stop before a pullback eats the gain.',
      'settings.ddTip': 'Equity drawdown from this session peak, default 2.5%.',
      'settings.velTip': 'How fast equity is falling, default 1.2% over a few ticks.',
      'settings.givebackTip': 'After arming, how much peak profit may be given back before the trigger fires, default 1.2%.',
      'settings.armTip': 'Session return that counts as "in profit protection", default 1.5%.',
      'risk.negative': 'downside',
      'risk.positive': 'upside',
      'risk.calm': 'risk calm',
      'risk.dd': 'drawdown',
      'risk.vel': 'velocity',
      'risk.giveback': 'giveback',
      'risk.arm': 'arm at',
      'risk.act.notify': 'notify',
      'risk.act.derisk': 'halve',
      'risk.act.lock': 'lock half',
      'risk.act.stop': 'stop',
      'risk.act.off': 'none',
      'risk.rule.drawdown': 'equity drawdown',
      'risk.rule.velocity': 'fast drop',
      'risk.rule.funding': 'funding heavy',
      'risk.rule.basis': 'basis stretch',
      'risk.rule.regimeFlip': 'regime flip',
      'risk.rule.giveback': 'profit giveback',
      'risk.rule.exhaustion': 'exhaustion',
      'account.closeAll': 'close all',
      'account.closeOne': 'close',
      'account.closing': 'closing…',
      'strategy.title': 'Strategy library',
      'strategy.hint': 'Seven rule sets, each with the bet it makes',
      'backtest.title': 'Replay',
      'backtest.hint': 'Same rules on historical bars',
      'backtest.idle': 'Pick an instrument',
      'backtest.busy': 'Replaying…',
      'backtest.pnl': 'Total',
      'side.long': 'Long',
      'side.short': 'Short',
      'side.flat': 'Wait',
      'side.near': 'Near',
      'market.crypto': 'Crypto',
      'market.us': 'US perp',
      'market.cn': 'A-share',
      'action.extreme-on': 'extreme on',
      'action.extreme-off': 'extreme off',
      'action.add': 'note',
      'action.remove': 'delete',
      'action.bundle': 'install plugin',
      'action.decide': 'model call',
      'action.freeze': 'freeze',
      'action.trail': 'stop moved',
      'action.notify': 'notify setup',
      'action.notify-test': 'notify test',
      'action.suggest': 'AI review',
      'action.open': 'open',
      'action.close': 'close',
      'action.watch': 'watch',
      'action.pick': 'pick',
      'action.start': 'start',
      'action.stop': 'stop',
      'action.switch': 'switch',
      'action.reset': 'reset',
      'action.keys': 'keys',
      'action.test': 'connection test',
      'action.apply': 'push settings',
      'action.closeAll': 'close all',
      'action.save': 'save settings',
      'note.universe': 'quant pool',
      'note.trading': 'venue',
      'note.margin': 'margin & leverage',
      'note.fees': 'costs',
      'note.risk': 'risk rules',
      'note.llm': 'model overlay',
      'note.exitPolicy': 'exit policy',
      'note.config': 'settings',
      'status.ok': 'ok',
      'status.configured': 'saved',
      'status.cleared': 'cleared',
      'status.filled': 'filled',
      'status.rejected': 'rejected',
      'status.simulated': 'sim',
      'status.shadow': 'shadow',
      'status.near-threshold': 'near',
      'status.analysis-only': 'analysis',
      'status.running-order': 'running',
      'status.manual': 'manual',
      'status.paper': 'paper',
      'status.live': 'live',
      'signals.reference': 'Reference levels for a flat signal',
      'regime.trendUp': 'Uptrend',
      'regime.trendDown': 'Downtrend',
      'regime.range': 'Range',
      'regime.squeeze': 'Squeeze',
      'regime.shock': 'Shock',
      'family.trend': 'Trend',
      'family.momentum': 'Momentum',
      'family.reversion': 'Revert',
      'family.event': 'Event',
      'family.derivatives': 'Flows',
      'family.structure': 'Structure',
      'family.custom': 'Mine',
      'point.buy1': 'B1',
      'point.buy2': 'B2',
      'point.buy3': 'B3',
      'point.sell1': 'S1',
      'point.sell2': 'S2',
      'point.sell3': 'S3',
    }

    return {
      inject: ['slots', 'locale'],
      // Exposed so the bundled cockpit (scripts/bundle-client.mjs) can compose
      // both panels side-by-side. Not used by this package's own slot mounts.
      panel: Panel,
      apply(ctx) {
        try {
          ctx.locale.register(NS, { zh: flattenKeys(ZH), en: flattenKeys(EN) })
        } catch (error) {
          // A stale duplicate install may already own this namespace. Mounting the
          // panel still beats dying here — the user would otherwise see no sidebar.
          console.warn(`[${NS}] locale namespace taken, mounting without it`, error)
        }
        const t = ctx.locale.bind(NS)
        const initialLocale = typeof navigator !== 'undefined' && navigator.language?.startsWith('en') ? 'en' : 'zh'

        // The cockpit is the single sidebar entry; this package only contributes
        // its main-view panel, which the cockpit mounts directly as a sub-panel.
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          priority: -1,
          locale: NS,
          inject: () => ({ t, locale: initialLocale }),
        }, Panel))

        void loadAll({ tick: false })
        void loadCatalog()

        // Deep link from the market board's candle markers (and from anywhere
        // else that can name a run): open the evolution trace for that run.
        try {
          window.addEventListener('d01-suite:evolution', event => {
            const detail = event?.detail ?? {}
            store.patch({ view: 'evolution' })
            const tab = detail.eventId ? 'trace' : 'graph'
            evPatch({ tab, note: detail.key ? `来自 ${detail.key} 的行情标注` : null })
            if (detail.runId) {
              void loadTrace(detail.runId)
            } else {
              void loadEvolution()
            }
          })
        } catch { /* no window */ }

        // The run loop follows the shared cadence preference (market board and
        // quant panel share one key): fixed seconds when the user picked one,
        // otherwise "auto" = quick while a run is live, quiet when idle.
        const readPollPref = () => {
          try {
            const n = Number(JSON.parse(localStorage.getItem('d01-suite.prefs') ?? '{}').pollMs ?? 0)
            return Number.isFinite(n) && n > 0 ? n : 0
          } catch { return 0 }
        }
        const armQuantPoll = () => {
          if (runtime.timer) clearTimeout(runtime.timer)
          const running = store.get().session?.status === 'running'
          // Silent flag for the market board's auto cadence: never fires the
          // prefs event, so the two panels cannot re-arm each other in a loop.
          try {
            const store0 = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}')
            if (store0.sessionRunning !== running) {
              localStorage.setItem(PREFS_KEY, JSON.stringify({ ...store0, sessionRunning: running }))
            }
          } catch { /* private mode */ }
          const pref = readPollPref()
          const wait = running ? (pref || 5000) : 300000
          runtime.timer = setTimeout(() => {
            if (typeof document === 'undefined' || !document.hidden) {
              const live = store.get().session?.status === 'running'
              // 运行中 5s 轮询只读快照（tick=false），不驱动引擎 tick；避免拖慢交易循环。
              if (live) void loadAll({ tick: false })
              else if (!runtime.lastIdle || Date.now() - runtime.lastIdle > 300000) {
                runtime.lastIdle = Date.now()
                void loadAll({ tick: false })
              }
            }
            armQuantPoll()
          }, wait)
        }
        rearmQuantPoll = armQuantPoll
        try { window.addEventListener('d01-suite:prefs', armQuantPoll) } catch { /* no window */ }
        try { window.addEventListener('d01:session', armQuantPoll) } catch { /* no window */ }
        try {
          const onWake = () => {
            if (typeof document === 'undefined' || !document.hidden) {
              void loadAll({ tick: false })
              armQuantPoll()
            }
          }
          document.addEventListener('visibilitychange', onWake)
          window.addEventListener('focus', onWake)
        } catch { /* no window */ }
        armQuantPoll()
      },
    }
  },
})
