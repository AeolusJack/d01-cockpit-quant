/**
 * Market radar — browser half.
 *
 * A sidebar entry ("D-01 行情") plus a three-tab dashboard panel.
 *
 * - A-shares: index cards with an intraday sparkline, an industry heat grid,
 *   main-force flow bars, a breadth strip, leader tables and the limit-up ladder.
 * - Crypto: a candlestick chart, a Fear & Greed gauge, dominance, stablecoin
 *   supply and DeFi TVL.
 * - Perps: an equal-weight composite index of 14 leaders against SPY with a
 *   basket outlook strip, global flows and the event calendar, sector strength,
 *   the contract board (funding APR, OI, crypto perpetuals included), a live
 *   anomaly feed and a per-contract forecast (candles + driver weights + a sized
 *   long/short plan).
 *
 * Every tab ends with a rule-based attribution list that spells out the numbers
 * behind the current tone, so the reader sees *why* rather than just *what*.
 *
 * Every figure comes from this plugin's own Host routes; the browser never
 * talks to a third-party API. Charts are hand-drawn SVG, so the only runtime
 * dependency is React from the browser module table.
 */
window.__ModuleLoader__.load({
  id: '@local/market-radar',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    // Bundle-scoped namespace: a stale single-package install may already own the
    // plain name, and a failed register would render every label as a raw key.
    const NS = 'd01-suite-markets'

    // Refresh cadence lives in one shared preference so the quant panel and the
    // market board agree: 0 means "auto" (calm when idle, quick while a run lives).
    const PREFS_KEY = 'd01-suite.prefs'
    const POLL_CHOICES = [0, 3000, 5000, 10000, 30000]
    function readPrefs() {
      try { return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') } catch { return {} }
    }
    function writePrefs(patch) {
      try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...readPrefs(), ...patch })) } catch { /* private mode */ }
      try { window.dispatchEvent(new CustomEvent('d01-suite:prefs')) } catch { /* no window */ }
    }
    const PANEL_ID = 'market-radar'
    const API = '/market-radar/api'

    // ----------------------------------------------------------- constants
    const UP = '#e5484d' // A-share convention: red is up
    const DOWN = '#30a46c' // green is down
    const FLAT = '#8b8d98'
    const SUNK = 'var(--dsw-alias-bg-layer-2)'
    const LINE = 'var(--dsw-alias-border-l1)'
    const INK = 'var(--dsw-alias-label-primary)'
    const MUTED = 'var(--dsw-alias-label-secondary)'
    const BRAND = 'var(--dsw-alias-brand-primary)'
    const WARN = 'var(--dsw-alias-state-warn-primary)'

    const pctColor = value => (value > 0.0001 ? UP : value < -0.0001 ? DOWN : FLAT)
    const toneColor = tone => (tone === 'bull' ? UP : tone === 'bear' ? DOWN : tone === 'warn' ? WARN : MUTED)

    /** Sector tile background: 4% is full saturation. */
    function heatColor(pct) {
      const t = Math.max(-1, Math.min(1, pct / 4))
      const base = t >= 0 ? [229, 72, 77] : [48, 164, 108]
      const alpha = 0.1 + Math.abs(t) * 0.72
      return `rgba(${base[0]}, ${base[1]}, ${base[2]}, ${alpha.toFixed(3)})`
    }

    // ------------------------------------------------------------ formatting
    const fmtPct = value => `${(value ?? 0) > 0 ? '+' : ''}${Number(value ?? 0).toFixed(2)}%`
    // 把主题色（多为 #rrggbb）转成半透明底，用于标签块
    const withAlpha = (color, alpha) => {
      const hex = String(color).trim()
      const match = /^#([0-9a-f]{6})$/i.exec(hex)
      if (!match) return `color-mix(in srgb, ${hex} ${Math.round(alpha * 100)}%, transparent)`
      const int = parseInt(match[1], 16)
      return `rgba(${(int >> 16) & 255}, ${(int >> 8) & 255}, ${int & 255}, ${alpha})`
    }
    const fmtPrice = value => {
      if (value == null) return '—'
      if (value >= 1000) return value.toFixed(2)
      if (value >= 1) return value.toFixed(3)
      return value.toFixed(5)
    }

    /** Money with a magnitude suffix: 万/亿/万亿 for CNY, K/M/B/T otherwise. */
    function fmtMoney(value, locale) {
      if (value == null || !Number.isFinite(Number(value))) return '—'
      const abs = Math.abs(value ?? 0)
      const sign = (value ?? 0) < 0 ? '-' : ''
      if (locale === 'zh') {
        if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}万亿`
        if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(1)}亿`
        if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(0)}万`
        return `${sign}${abs.toFixed(0)}`
      }
      if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}T`
      if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`
      if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(1)}M`
      if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`
      return `${sign}${abs.toFixed(0)}`
    }

    const clock = ts => (ts ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts)) : '—')

    const round2 = value => Math.round(Number(value ?? 0) * 100) / 100

    /** `${name} ${pct}` joined with 、 for sector-rotation sentences. */
    function joinBoards(boards) {
      if (!Array.isArray(boards)) return '—'
      return boards.map(board => `${board.name} ${fmtPct(board.pct)}`).join('、')
    }

    /**
     * The locale service resolves flat keys only, so nested dictionaries are
     * joined with dots before registration: `heat.title` → "板块热度".
     */
    function flattenKeys(source, prefix = '', target = {}) {
      for (const [key, value] of Object.entries(source)) {
        const next = prefix ? `${prefix}.${key}` : key
        if (value && typeof value === 'object' && !Array.isArray(value)) flattenKeys(value, next, target)
        else target[next] = value
      }
      return target
    }

    /** Replace {{field}} holes; numbers get 2-decimal rounding. */
    function fill(template, data) {
      if (!template) return ''
      return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
        const value = data?.[key]
        if (value == null) return '—'
        if (Array.isArray(value)) return joinBoards(value)
        if (typeof value === 'number') return String(round2(value))
        return String(value)
      })
    }

    // ---------------------------------------------------------------- store
    /**
     * One shared store for the whole plugin: the sidebar tail and the panel both
     * read it, and a single poller keeps it warm. A patch replaces the state
     * object so useSyncExternalStore can compare by identity.
     */
    function createStore() {
      let state = {
        cn: null, crypto: null, equity: null, macro: null,
        cnError: null, cryptoError: null, equityError: null, macroError: null,
        loading: { cn: false, crypto: false, equity: false },
        interval: '1h', klines: null, klinesSymbol: 'BTCUSDT', klinesError: null,
        detailKey: 'NVDA', detail: null, detailError: null, detailInterval: '1h',
        update: null, updateBusy: false, updateNote: null,
      }
      const listeners = new Set()
      return {
        get: () => state,
        patch(next) {
          state = { ...state, ...next }
          for (const listener of [...listeners]) listener()
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      }
    }

    const store = createStore()
    const runtime = { timer: null, pending: {} }

    async function readJson(url) {
      const response = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body = await response.json()
      if (body?.error) throw new Error(body.error)
      return body
    }

    function detectLocale() {
      try {
        return String(navigator.language || 'zh').toLowerCase().startsWith('zh') ? 'zh' : 'en'
      } catch {
        return 'zh'
      }
    }

    async function loadMarket(market) {
      if (runtime.pending[market]) return
      runtime.pending[market] = true
      store.patch({ loading: { ...store.get().loading, [market]: true } })
      try {
        const data = await readJson(`${API}/${market}`)
        store.patch({ [market]: data, [`${market}Error`]: null, loading: { ...store.get().loading, [market]: false } })
      } catch (error) {
        store.patch({ [`${market}Error`]: String(error?.message ?? error), loading: { ...store.get().loading, [market]: false } })
      } finally {
        runtime.pending[market] = false
      }
    }

    async function loadKlines(interval) {
      const state = store.get()
      const next = interval ?? state.interval
      try {
        const data = await readJson(`${API}/klines?symbol=${state.klinesSymbol}&interval=${next}&limit=140`)
        store.patch({ klines: data, interval: data.interval, klinesSymbol: data.symbol, klinesError: null })
      } catch (error) {
        store.patch({ klinesError: String(error?.message ?? error) })
      }
    }

    async function loadEquity() {
      if (runtime.pending.equity) return
      runtime.pending.equity = true
      store.patch({ loading: { ...store.get().loading, equity: true } })
      try {
        const data = await readJson(`${API}/equity`)
        store.patch({ equity: data, equityError: null, loading: { ...store.get().loading, equity: false } })
      } catch (error) {
        store.patch({ equityError: String(error?.message ?? error), loading: { ...store.get().loading, equity: false } })
      } finally {
        runtime.pending.equity = false
      }
    }

    /** 宏观层：全球资金、事件日历与偏多偏空的定调。 */
    async function loadMacro() {
      if (runtime.pending.macro) return
      runtime.pending.macro = true
      try {
        const data = await readJson(`${API}/macro`)
        store.patch({ macro: data, macroError: null })
      } catch (error) {
        store.patch({ macroError: String(error?.message ?? error) })
      } finally {
        runtime.pending.macro = false
      }
    }

    /** Candles plus the forecast for one contract; both come from the Host. */
    async function loadDetail(key, interval) {
      const state = store.get()
      const nextKey = key ?? state.detailKey
      const nextInterval = interval ?? state.detailInterval
      if (runtime.pending.detail) return
      runtime.pending.detail = true
      store.patch({ detailKey: nextKey, detailInterval: nextInterval, detailError: null })
      try {
        const [klines, forecast] = await Promise.all([
          readJson(`${API}/equity/klines?key=${encodeURIComponent(nextKey)}&interval=${nextInterval}&limit=160`),
          readJson(`${API}/equity/forecast?key=${encodeURIComponent(nextKey)}&interval=${nextInterval}`),
        ])
        store.patch({ detail: { klines, forecast } })
      } catch (error) {
        store.patch({ detailError: String(error?.message ?? error) })
      } finally {
        runtime.pending.detail = false
      }
    }

    /** Version state of the installed bundle, refreshed far less often than quotes. */
    async function loadUpdate() {
      try {
        // `force` clears the server-side commit cache: the badge is checked once
        // on mount and once an hour, so asking GitHub for real is cheap and the
        // alternative is a stale "already latest" that never notices a release.
        store.patch({ update: await readJson(`${API}/update?force=1`) })
      } catch (error) {
        store.patch({ update: { current: null, latest: null, behind: false, error: String(error?.message ?? error) } })
      }
    }

    /**
     * Ask the Host to reinstall the bundle from the published commit.
     *
     * The reinstall disposes this panel, so success is observed rather than
     * returned: the poll below waits for the installed version to move.
     */
    async function applyUpdate() {
      if (runtime.pending.update) return
      const state = store.get()
      if (!state.update?.behind || state.updateBusy) return
      runtime.pending.update = true
      store.patch({ updateBusy: true, updateNote: null })
      try {
        const response = await fetch(`${API}/update/apply`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { accept: 'application/json' },
        })
        const body = await response.json().catch(() => ({}))
        if (!body?.ok) {
          store.patch({ updateBusy: false, updateNote: 'version.failed' })
          return
        }
        const from = body.from
        for (let attempt = 0; attempt < 40; attempt += 1) {
          await new Promise(resolve => { setTimeout(resolve, 3000) })
          try {
            const next = await readJson(`${API}/update`)
            store.patch({ update: next })
            if (next?.last?.state === 'failed') {
              store.patch({ updateBusy: false, updateNote: 'version.failed' })
              return
            }
            if (next?.current && from && next.current !== from) {
              store.patch({ updateBusy: false, updateNote: 'version.done' })
              return
            }
          } catch {
            /* the Host is restarting the plugin: keep waiting */
          }
        }
        store.patch({ updateBusy: false, updateNote: 'version.failed' })
      } catch (error) {
        store.patch({ updateBusy: false, updateNote: String(error?.message ?? error) })
      } finally {
        runtime.pending.update = false
      }
    }

    /** Intraday sparkline; the viewBox is stretched to the card width. */
    function Spark({ points, color, height = 26 }) {
      const box = { w: 130, h: height }
      if (!points || points.length < 2) return h('div', { style: { height: box.h } })
      const min = Math.min(...points)
      const span = Math.max(...points) - min || 1
      const step = box.w / (points.length - 1)
      const at = (value, index) => [index * step, box.h - 2 - ((value - min) / span) * (box.h - 5)]
      const line = points.map((value, index) => {
        const [x, y] = at(value, index)
        return `${index ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`
      }).join(' ')
      return h('svg', {
        viewBox: `0 0 ${box.w} ${box.h}`,
        preserveAspectRatio: 'none',
        width: '100%',
        height: box.h,
        style: { display: 'block', marginTop: 2 },
        'aria-hidden': true,
      },
        h('path', { d: `${line} L${box.w},${box.h} L0,${box.h} Z`, fill: color, opacity: 0.12 }),
        h('path', { d: line, fill: 'none', stroke: color, strokeWidth: 1.5, strokeLinejoin: 'round', strokeLinecap: 'round', vectorEffect: 'non-scaling-stroke' }),
      )
    }

    /** Candles with MA5/MA20, a volume strip, and the last-price marker.
     *
     * `markerKey` optionally asks the D-01 quant memory for real decision/execution
     * events on this instrument. The markers are evidence, not a fresh replay:
     * clicking one opens the evolution trace that produced it. */
    function Candles({ candles, height = 236, markerKey }) {
      const [markers, setMarkers] = React.useState([])
      React.useEffect(() => {
        if (!markerKey) return undefined
        let alive = true
        ;(async () => {
          try {
            const response = await fetch(`/d01/api/memory/markers?key=${encodeURIComponent(markerKey)}&limit=200`, { headers: { accept: 'application/json' } })
            if (!response.ok) throw new Error(String(response.status))
            const data = await response.json()
            if (alive) setMarkers(Array.isArray(data?.markers) ? data.markers : [])
          } catch {
            if (alive) setMarkers([])
          }
        })()
        return () => { alive = false }
      }, [markerKey])
      if (!candles || candles.length < 5) {
        return h('div', { style: { height, display: 'grid', placeItems: 'center', color: MUTED, fontSize: 12 } }, '—')
      }
      const W = 720
      const padLeft = 6, padRight = 58, padTop = 14
      const volumeH = 34, axisH = 14
      const priceH = height - volumeH - axisH - padTop
      const plotW = W - padLeft - padRight

      const highs = candles.map(c => c[2])
      const lows = candles.map(c => c[3])
      const closes = candles.map(c => c[4])
      const max = Math.max(...highs)
      const min = Math.min(...lows)
      const span = max - min || 1
      const step = plotW / candles.length
      const bodyW = Math.max(1.4, step * 0.62)
      const yOf = price => padTop + (1 - (price - min) / span) * priceH
      const maxVolume = Math.max(...candles.map(c => c[5])) || 1

      const ma = period => candles.map((_, index) => {
        if (index < period - 1) return null
        let sum = 0
        for (let k = index - period + 1; k <= index; k += 1) sum += closes[k]
        return sum / period
      })
      const lineOf = series => {
        const commands = []
        let started = false
        series.forEach((value, index) => {
          if (value == null) {
            started = false
            return
          }
          const x = (padLeft + index * step + step / 2).toFixed(1)
          commands.push(`${started ? 'L' : 'M'}${x},${yOf(value).toFixed(1)}`)
          started = true
        })
        return commands.join(' ')
      }

      const last = closes[closes.length - 1]
      const lastColor = pctColor(last - closes[0])
      const grid = [0, 0.25, 0.5, 0.75, 1].map(fraction => min + span * fraction)
      const stamp = ts => new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).format(new Date(ts))
      const firstTs = candles[0][0]
      const lastTs = candles[candles.length - 1][0]
      const barSpan = candles.length > 1 ? Math.max(1, candles[1][0] - candles[0][0]) : 1
      const markerIndex = marker => {
        if (!Number.isFinite(Number(marker?.at)) || marker.at < firstTs || marker.at > lastTs + barSpan) return -1
        return Math.min(candles.length - 1, Math.max(0, Math.floor((Number(marker.at) - firstTs) / barSpan)))
      }
      const markerGroups = new Map()
      for (const marker of markers) {
        const index = markerIndex(marker)
        if (index < 0) continue
        if (!markerGroups.has(index)) markerGroups.set(index, [])
        markerGroups.get(index).push(marker)
      }
      const openTrace = marker => {
        try {
          window.dispatchEvent(new CustomEvent('d01-suite:evolution', {
            detail: { runId: marker.runId, eventId: marker.eventId, key: markerKey },
          }))
        } catch { /* no window */ }
      }

      return h('svg', {
        viewBox: `0 0 ${W} ${height}`,
        width: '100%',
        height,
        preserveAspectRatio: 'xMidYMid meet',
        role: 'img',
        style: { display: 'block' },
      },
        grid.map(price => h('g', { key: `g${price}` },
          h('line', { x1: padLeft, x2: W - padRight, y1: yOf(price), y2: yOf(price), stroke: LINE, strokeWidth: 0.6, strokeDasharray: '3 4' }),
          h('text', { x: W - padRight + 6, y: yOf(price) + 3.5, fill: MUTED, fontSize: 10 }, fmtPrice(price)),
        )),
        candles.map((candle, index) => {
          const [at, open, high, low, close, volume] = candle
          const color = close >= open ? UP : DOWN
          const x = padLeft + index * step + (step - bodyW) / 2
          const barH = Math.max(0.8, (volume / maxVolume) * volumeH)
          return h('g', { key: at },
            h('line', { x1: x + bodyW / 2, x2: x + bodyW / 2, y1: yOf(high), y2: yOf(low), stroke: color, strokeWidth: 1 }),
            h('rect', { x, y: yOf(Math.max(open, close)), width: bodyW, height: Math.max(1, Math.abs(yOf(open) - yOf(close))), fill: color }),
            h('rect', { x, y: height - axisH - barH, width: bodyW, height: barH, fill: color, opacity: 0.25 }),
          )
        }),
        [...markerGroups.entries()].map(([index, group]) => {
          const candle = candles[index]
          const isDecision = group.some(marker => String(marker.type).startsWith('decision'))
          const tone = group.some(marker => marker.direction === 'long')
            ? UP
            : group.some(marker => marker.direction === 'short')
              ? DOWN
              : isDecision ? '#0ea5e9' : '#f97316'
          const x = padLeft + index * step + step / 2
          const y = Math.max(padTop + 4, yOf(candle[2]) - 8)
          const label = group.length > 1 ? String(group.length) : ''
          return h('g', { key: `mk${index}`, style: { cursor: 'pointer' }, onClick: () => openTrace(group[0]) },
            h('title', null, group.slice(0, 4).map(marker => `${new Date(marker.at).toLocaleString('zh-CN')} ${marker.type} ${marker.action ?? ''} ${marker.reason ?? ''}`).join('\n')),
            h('path', { d: `M${x},${y} l4,-7 l-8,0 Z`, fill: tone, opacity: 0.95 }),
            h('text', { x, y: y - 9, fill: tone, fontSize: 8, textAnchor: 'middle', fontWeight: 600 }, label),
          )
        }),
        h('path', { d: lineOf(ma(5)), fill: 'none', stroke: '#d9a636', strokeWidth: 1.2 }),
        h('path', { d: lineOf(ma(20)), fill: 'none', stroke: '#7b8cf0', strokeWidth: 1.2 }),
        h('line', { x1: padLeft, x2: W - padRight, y1: yOf(last), y2: yOf(last), stroke: lastColor, strokeWidth: 1, strokeDasharray: '5 4', opacity: 0.75 }),
        h('rect', { x: W - padRight + 1, y: yOf(last) - 7, width: padRight - 6, height: 14, rx: 3, fill: lastColor, opacity: 0.18 }),
        h('text', { x: W - padRight + 5, y: yOf(last) + 3.5, fill: lastColor, fontSize: 10, fontWeight: 600 }, fmtPrice(last)),
        h('text', { x: padLeft, y: height - 3, fill: '#d9a636', fontSize: 9.5 }, 'MA5'),
        h('text', { x: padLeft + 30, y: height - 3, fill: '#7b8cf0', fontSize: 9.5 }, 'MA20'),
        h('text', { x: W - padRight, y: height - 3, fill: MUTED, fontSize: 9.5, textAnchor: 'end' }, `${stamp(candles[0][0])} → ${stamp(candles[candles.length - 1][0])}`),
        markers.length
          ? h('text', { x: padLeft + 72, y: height - 3, fill: '#0ea5e9', fontSize: 9 }, `▲ ${markers.length} 个可回溯信号 · 点击跳转`)
          : null,
      )
    }

    /** Semicircular gauge for a 0-100 sentiment reading. */
    function Gauge({ value = 50, label }) {
      const width = 132, height = 82, cx = width / 2, cy = height - 12, radius = 50
      const clamped = Math.max(0, Math.min(100, value))
      const angle = 180 - (clamped / 100) * 180
      const at = (deg, r) => [cx + r * Math.cos((deg * Math.PI) / 180), cy - r * Math.sin((deg * Math.PI) / 180)]
      const [sx, sy] = at(180, radius)
      const [ex, ey] = at(angle, radius)
      const [bx, by] = at(0, radius)
      const [nx, ny] = at(angle, radius - 13)
      const color = clamped < 25 ? DOWN : clamped > 70 ? UP : WARN
      return h('div', { style: { display: 'grid', justifyItems: 'center', gap: 0 } },
        h('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': true },
          h('path', { d: `M${sx},${sy} A${radius},${radius} 0 0 1 ${bx},${by}`, fill: 'none', stroke: SUNK, strokeWidth: 9, strokeLinecap: 'round' }),
          h('path', { d: `M${sx},${sy} A${radius},${radius} 0 0 1 ${ex},${ey}`, fill: 'none', stroke: color, strokeWidth: 9, strokeLinecap: 'round' }),
          h('line', { x1: cx, y1: cy, x2: nx, y2: ny, stroke: color, strokeWidth: 2, strokeLinecap: 'round' }),
          h('circle', { cx, cy, r: 2.5, fill: color }),
        ),
        h('div', { style: { fontSize: 18, fontWeight: 700, color, lineHeight: 1, marginTop: -6 } }, Math.round(clamped)),
        label ? h('div', { style: { fontSize: 10.5, color: MUTED } }, label) : null,
      )
    }

    // ----------------------------------------------------------- primitives
    const card = {
      background: 'var(--dsw-alias-bg-layer-1)',
      border: `1px solid ${LINE}`,
      borderRadius: 10,
      padding: '10px 12px',
      minWidth: 0,
    }

    function Section({ title, hint, right, children, style }) {
      return h('section', { style: { ...card, display: 'flex', flexDirection: 'column', gap: 8, ...style } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
          h('h3', { style: { margin: 0, fontSize: 12.5, fontWeight: 650, color: INK, letterSpacing: 0.2 } }, title),
          hint ? h('span', { style: { fontSize: 10.5, color: MUTED } }, hint) : null,
          right ? h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 5, alignItems: 'center' } }, right) : null,
        ),
        children,
      )
    }

    function Chip({ children, active, onClick, title }) {
      return h('button', {
        type: 'button',
        title,
        onClick,
        style: {
          fontSize: 10.5,
          padding: '2px 8px',
          borderRadius: 999,
          cursor: 'pointer',
          border: `1px solid ${active ? BRAND : LINE}`,
          background: active ? SUNK : 'transparent',
          color: active ? BRAND : MUTED,
          fontWeight: active ? 650 : 500,
          lineHeight: 1.6,
        },
      }, children)
    }

    function Delta({ value, size = 12, bold }) {
      return h('span', { style: { color: pctColor(value), fontSize: size, fontWeight: bold ? 650 : 500, fontVariantNumeric: 'tabular-nums' } }, fmtPct(value))
    }

    function Legend({ t }) {
      const dot = color => h('i', { style: { width: 8, height: 8, borderRadius: 2, background: color, display: 'inline-block' } })
      return h('div', { style: { display: 'flex', gap: 10, fontSize: 10, color: MUTED, alignItems: 'center' } },
        h('span', { style: { display: 'inline-flex', gap: 3, alignItems: 'center' } }, dot(UP), t('up')),
        h('span', { style: { display: 'inline-flex', gap: 3, alignItems: 'center' } }, dot(DOWN), t('down')),
      )
    }

    /** One signed flow bar, stretched from the left edge. */
    function FlowRow({ name, value, max, locale }) {
      const ratio = max ? Math.min(1, Math.abs(value) / max) : 0
      const color = pctColor(value)
      return h('div', { style: { display: 'grid', gridTemplateColumns: '76px 1fr 58px', alignItems: 'center', gap: 6, fontSize: 11.5 } },
        h('span', { style: { color: INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, name),
        h('div', { style: { position: 'relative', height: 8, background: SUNK, borderRadius: 4, overflow: 'hidden' } },
          h('div', { style: { position: 'absolute', inset: 0, width: `${(ratio * 100).toFixed(1)}%`, background: color, opacity: 0.85, borderRadius: 4 } }),
        ),
        h('span', { style: { textAlign: 'right', color, fontVariantNumeric: 'tabular-nums' } }, fmtMoney(value, locale)),
      )
    }

    // ------------------------------------------------------------- A-share UI
    function IndexCard({ index, trend }) {
      const color = pctColor(index.pct)
      return h('div', { style: { ...card, padding: '8px 10px', display: 'grid', gap: 1 } },
        h('span', { style: { fontSize: 11, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, index.name),
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6 } },
          h('span', { style: { fontSize: 15.5, fontWeight: 700, color, fontVariantNumeric: 'tabular-nums' } }, index.price?.toFixed(2) ?? '—'),
          h(Delta, { value: index.pct, size: 11 }),
        ),
        index.key === 'SSE' && trend?.points?.length > 2
          ? h(Spark, { points: trend.points, color, height: 24 })
          : (index.up || index.down)
            ? h('span', { style: { fontSize: 9.5, color: MUTED } }, `${index.up ?? 0} / ${index.down ?? 0}`)
            : null,
      )
    }

    function HeatGrid({ boards, t, locale }) {
      if (!boards?.length) return h('div', { style: { fontSize: 11.5, color: MUTED } }, t('empty'))
      return h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(88px, 1fr))', gap: 4 } },
        boards.slice(0, 30).map(board => {
          const strong = Math.abs(board.pct) / 4 > 0.55
          return h('div', {
            key: board.code,
            title: `${board.name} ${fmtPct(board.pct)} · ${t('mainInflow')} ${fmtMoney(board.mainInflow, locale)}`,
            style: {
              background: heatColor(board.pct),
              border: `1px solid ${LINE}`,
              borderRadius: 6,
              padding: '5px 6px',
              minHeight: 50,
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
              justifyContent: 'center',
            },
          },
            h('span', { style: { fontSize: 10.5, fontWeight: 600, color: strong ? '#fff' : INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, board.name),
            h('span', { style: { fontSize: 12.5, fontWeight: 700, color: strong ? '#fff' : pctColor(board.pct), fontVariantNumeric: 'tabular-nums' } }, fmtPct(board.pct)),
            board.leader ? h('span', { style: { fontSize: 9, color: strong ? 'rgba(255,255,255,0.88)' : MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${board.leader.name} ${fmtPct(board.leader.pct)}`) : null,
          )
        }),
      )
    }

    function BreadthBar({ breadth, pool, t }) {
      const total = Math.max(1, (breadth.up ?? 0) + (breadth.down ?? 0) + (breadth.flat ?? 0))
      const parts = [
        { share: (breadth.up ?? 0) / total, color: UP, label: `${t('up')} ${breadth.up ?? 0}` },
        { share: (breadth.flat ?? 0) / total, color: FLAT, label: `${t('flat')} ${breadth.flat ?? 0}` },
        { share: (breadth.down ?? 0) / total, color: DOWN, label: `${t('down')} ${breadth.down ?? 0}` },
      ]
      return h('div', { style: { display: 'grid', gap: 5 } },
        h('div', { style: { display: 'flex', height: 11, borderRadius: 6, overflow: 'hidden', background: SUNK } },
          parts.map((part, index) => h('div', { key: index, style: { width: `${(part.share * 100).toFixed(2)}%`, background: part.color, opacity: 0.85 } })),
        ),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 10.5, fontVariantNumeric: 'tabular-nums' } },
          parts.map((part, index) => h('span', { key: index, style: { color: part.color } }, part.label)),
        ),
        h('div', { style: { display: 'flex', gap: 12, fontSize: 11, color: MUTED, flexWrap: 'wrap' } },
          h('span', null, `${t('limitUp')} `, h('b', { style: { color: UP } }, pool?.count ?? 0)),
          h('span', null, `${t('limitDown')} `, h('b', { style: { color: DOWN } }, pool?.downCount ?? 0)),
          pool?.ladder?.length ? h('span', { style: { marginLeft: 'auto' } }, pool.ladder.slice(0, 4).map(step => `${step.boards}板×${step.count}`).join(' · ')) : null,
        ),
      )
    }

    function StockTable({ rows, locale, t }) {
      if (!rows?.length) return h('div', { style: { fontSize: 11.5, color: MUTED } }, t('empty'))
      return h('div', { style: { display: 'grid', gap: 1 } },
        rows.map(row => h('div', {
          key: row.code,
          style: { display: 'grid', gridTemplateColumns: '1fr auto auto', gap: 8, alignItems: 'center', fontSize: 11.5, padding: '3px 0', borderBottom: `1px solid ${LINE}` },
        },
          h('div', { style: { display: 'grid', minWidth: 0 } },
            h('span', { style: { color: INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.name),
            h('span', { style: { fontSize: 9, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${row.code}${row.sector ? ` · ${row.sector}` : ''}`),
          ),
          h('span', { style: { fontSize: 10.5, color: pctColor(row.pct), fontVariantNumeric: 'tabular-nums' } }, fmtPct(row.pct)),
          h('span', { style: { fontSize: 10.5, color: (row.mainInflow ?? 0) >= 0 ? UP : DOWN, fontVariantNumeric: 'tabular-nums', minWidth: 50, textAlign: 'right' } }, fmtMoney(row.mainInflow, locale)),
        )),
      )
    }

    const SIGNALS = {
      breadth: 'signal.breadth',
      indexMove: 'signal.indexMove',
      limitPool: 'signal.limitPool',
      sectorRotation: 'signal.sectorRotation',
      mainFlow: 'signal.mainFlow',
      style: 'signal.style',
      leaderPulse: 'signal.leaderPulse',
      cryptoBreadth: 'signal.cryptoBreadth',
      btcLead: 'signal.btcLead',
      sentiment: 'signal.sentiment',
      stableSupply: 'signal.stableSupply',
      dominance: 'signal.dominance',
    }

    function SignalList({ signals, t }) {
      const known = (signals ?? []).filter(signal => SIGNALS[signal.id])
      if (!known.length) return h('div', { style: { fontSize: 11.5, color: MUTED } }, t('empty'))
      return h('div', { style: { display: 'grid', gap: 6 } },
        known.map(signal => h('div', { key: signal.id, style: { display: 'grid', gridTemplateColumns: '3px 1fr', gap: 8 } },
          h('i', { style: { background: toneColor(signal.tone), borderRadius: 2, display: 'block' } }),
          h('span', { style: { fontSize: 11.5, color: INK, lineHeight: 1.55 } },
            fill(t(SIGNALS[signal.id]), { ...signal.data, value: signal.value }),
          ),
        )),
      )
    }

    // -------------------------------------------------------------- crypto UI
    function CryptoCard({ ticker, locale }) {
      const color = pctColor(ticker.pct)
      return h('div', { style: { ...card, padding: '8px 10px', display: 'grid', gap: 1 } },
        h('span', { style: { fontSize: 10.5, color: MUTED, letterSpacing: 0.4 } }, `${ticker.base} / USDT`),
        h('span', { style: { fontSize: 15, fontWeight: 700, color, fontVariantNumeric: 'tabular-nums' } }, `$${fmtPrice(ticker.price)}`),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 4 } },
          h(Delta, { value: ticker.pct, size: 10.5 }),
          h('span', { style: { fontSize: 9.5, color: MUTED } }, fmtMoney(ticker.quoteVolume, locale)),
        ),
      )
    }

    function MoverList({ rows, locale, t }) {
      if (!rows?.length) return h('div', { style: { fontSize: 11.5, color: MUTED } }, t('empty'))
      return h('div', { style: { display: 'grid', gap: 1 } },
        rows.map(row => h('div', {
          key: row.symbol,
          style: { display: 'grid', gridTemplateColumns: '40px 1fr auto', gap: 6, fontSize: 11.5, alignItems: 'center', padding: '2.5px 0', borderBottom: `1px solid ${LINE}` },
        },
          h('b', { style: { color: INK, fontSize: 11, fontWeight: 600 } }, row.base),
          h('span', { style: { color: MUTED, fontSize: 9.5, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, `$${fmtPrice(row.price)} · ${fmtMoney(row.quoteVolume, locale)}`),
          h(Delta, { value: row.pct, size: 11, bold: true }),
        )),
      )
    }

    /**
     * Market-cap leader board. Rank + symbol + name, then price and 24h change,
     * with a bar showing each coin's share of the listed capital — the fastest
     * read of "who is the actual 龙头" and how concentrated the market is.
     */
    function McapList({ rows, locale, t }) {
      if (!rows?.length) return h('div', { style: { fontSize: 11.5, color: MUTED } }, t('empty'))
      const maxShare = Math.max(...rows.map(row => row.share ?? 0), 0.01)
      return h('div', { style: { display: 'grid', gap: 1 } },
        rows.map(row => h('div', {
          key: row.symbol,
          title: `${row.name} · ${t('top.mcap')} $${fmtMoney(row.mcap, locale)} · ${t('top.share')} ${round2((row.share ?? 0) * 100)}%`,
          style: { display: 'grid', gridTemplateColumns: '18px 56px minmax(0, 1fr) 72px 56px', gap: 6, fontSize: 11, alignItems: 'center', padding: '2.5px 0', borderBottom: `1px solid ${LINE}` },
        },
          h('span', { style: { color: MUTED, fontSize: 9.5, fontVariantNumeric: 'tabular-nums' } }, row.rank),
          h('b', { style: { color: INK, fontSize: 11, fontWeight: 600 } }, row.symbol),
          h('div', { style: { display: 'grid', gap: 2, minWidth: 0 } },
            h('span', { style: { color: MUTED, fontSize: 9.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, row.name),
            h('div', { style: { height: 3, borderRadius: 2, background: SUNK } },
              h('div', { style: { width: `${Math.max(2, ((row.share ?? 0) / maxShare) * 100)}%`, height: 3, borderRadius: 2, background: 'rgba(120,132,150,0.55)' } }),
            ),
          ),
          h('span', { style: { color: INK, fontSize: 10.5, textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }, `$${fmtPrice(row.price)}`),
          h(Delta, { value: row.pct, size: 11, bold: true }),
        )),
      )
    }

    // ----------------------------------------------------------------- panel
    function useStore() {
      return React.useSyncExternalStore(store.subscribe, store.get, store.get)
    }
    function BiasBadge({ bias, t }) {
      return h('span', {
        style: {
          fontSize: 10.5,
          padding: '1px 8px',
          borderRadius: 999,
          border: `1px solid ${toneColor(bias.tone)}`,
          color: toneColor(bias.tone),
          whiteSpace: 'nowrap',
        },
      }, `${t('bias')} ${bias.score > 0 ? '+' : ''}${bias.score} · ${t(`tone.${bias.tone}`)}`)
    }

    /**
     * Installed version, and the one-click update when a newer one is published.
     *
     * Three states, all in the same slot: up to date (`v1.2.0`), update ready
     * (`v1.3.0 可更新` + 更新), and a local directory install, which updates by
     * editing the directory instead of reinstalling.
     */
    function VersionChip({ update, busy, note, t, onApply }) {
      const current = update?.current
      if (!current) return null
      const behind = update?.behind === true
      const updatable = update?.install?.updatable === true
      const pending = behind && updatable
      const label = busy
        ? t('version.updating')
        : pending
          ? fill(t('version.new'), { version: update.latest })
          : fill(t('version.current'), { version: current })
      const hint = update?.install?.reason === 'local-install'
        ? t('version.local')
        : behind && !updatable
          ? (update?.install?.reason ?? '')
          : `${update?.repo ?? ''} · ${update?.commitShort ?? ''} ${update?.message ?? ''}`.trim()
      const color = pending ? BRAND : MUTED
      return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 } },
        h('span', {
          title: `${hint}${note ? `\n${t(note)}` : ''}`,
          style: {
            fontSize: 9.5,
            padding: '1px 6px',
            borderRadius: 999,
            border: `1px solid ${pending ? BRAND : LINE}`,
            color: note === 'version.failed' ? WARN : color,
            whiteSpace: 'nowrap',
            fontVariantNumeric: 'tabular-nums',
          },
        }, note ? t(note) : label),
        pending && !busy
          ? h('button', {
            type: 'button',
            onClick: onApply,
            title: t('version.update'),
            style: {
              fontSize: 9.5,
              padding: '1px 7px',
              borderRadius: 999,
              border: `1px solid ${BRAND}`,
              background: 'transparent',
              color: BRAND,
              cursor: 'pointer',
              font: 'inherit',
            },
          }, t('version.update'))
          : null,
      )
    }

    function MarketRadarPanel(props) {
      const { t, locale } = props
      const state = useStore()
      const [tab, setTab] = React.useState('cn')

      const active = tab === 'cn' ? state.cn : tab === 'crypto' ? state.crypto : state.equity
      const error = tab === 'cn' ? state.cnError : tab === 'crypto' ? state.cryptoError : state.equityError
      const busy = state.loading[tab]

      const refresh = () => {
        void loadMarket(tab)
        if (tab === 'crypto') void loadKlines()
        if (tab === 'equity') {
          void loadMacro()
          void loadDetail(state.detailKey, state.detailInterval)
        }
      }

      const selectEquity = key => {
        if (key === state.detailKey) return
        void loadDetail(key, state.detailInterval)
      }

      return h('div', { style: { height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--dsw-alias-bg-base)', color: INK, minWidth: 0 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 10, padding: '11px 16px 9px', borderBottom: `1px solid ${LINE}`, flexWrap: 'wrap' } },
          h('div', { style: { display: 'grid', gap: 2, minWidth: 0 } },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 14, fontWeight: 700, letterSpacing: 0.2 } }, t('panel')),
              tab === 'equity'
                ? h('span', { style: { fontSize: 9.5, padding: '0 5px', borderRadius: 999, border: `1px solid ${LINE}`, color: state.equity?.session?.state === 'open' ? UP : MUTED } }, t(`equity.session.${state.equity?.session?.label ?? 'closed'}`))
                : state.cn?.session
                  ? h('span', { style: { fontSize: 9.5, padding: '0 5px', borderRadius: 999, border: `1px solid ${LINE}`, color: state.cn.session.state === 'open' ? UP : MUTED } }, t(`session.${state.cn.session.label}`))
                  : null,
              tab === 'equity'
                ? (state.equity?.bias ? h(BiasBadge, { bias: state.equity.bias, t }) : null)
                : Array.isArray(state.cn?.indices) && state.cn.indices.length ? h(Delta, { value: state.cn.indices[0].pct, size: 11, bold: true }) : null,
            ),
            h('span', { style: { fontSize: 10, color: MUTED } }, `${t('updated')} ${clock(active?.ts)} · ${tab === 'equity' ? t('equity.sources') : t('sources')}`),
          ),
          h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 5, alignItems: 'center' } },
            h(Chip, { active: tab === 'cn', onClick: () => { setTab('cn'); void loadMarket('cn') } }, t('tab.cn')),
            h(Chip, { active: tab === 'crypto', onClick: () => { setTab('crypto'); void loadMarket('crypto'); if (!state.klines) void loadKlines() } }, t('tab.crypto')),
            h(Chip, {
              active: tab === 'equity',
              onClick: () => {
                setTab('equity')
                void loadEquity()
                void loadMacro()
                if (!state.detail) void loadDetail(state.detailKey, state.detailInterval)
              },
            }, t('tab.equity')),
            h('span', { style: { fontSize: 10, color: MUTED } }, t('cadence')),
            ...POLL_CHOICES.map((ms) => h(Chip, {
              key: `poll-${ms}`,
              active: Number(state.pollMs ?? readPrefs().pollMs ?? 0) === ms,
              title: ms === 0 ? t('cadence.autoHint') : '',
              onClick: () => {
                writePrefs({ pollMs: ms })
                store.patch({ pollMs: ms })
              },
            }, ms === 0 ? t('cadence.auto') : `${ms / 1000}s`)),
            h(Chip, { title: t('refresh'), onClick: refresh }, busy ? t('loading') : t('refresh')),
            h(VersionChip, {
              update: state.update,
              busy: state.updateBusy,
              note: state.updateNote,
              t,
              onApply: () => { void applyUpdate() },
            }),
          ),
        ),
        h('div', { style: { overflowY: 'auto', padding: '12px 16px 22px', display: 'grid', gap: 10, alignContent: 'start' } },
          error ? h('div', { style: { ...card, borderColor: 'var(--dsw-alias-state-error-primary)', color: 'var(--dsw-alias-state-error-primary)', fontSize: 11.5 } }, `${t('failed')}: ${error}`) : null,
          tab === 'cn'
            ? h(CNBody, { cn: state.cn, t, locale })
            : tab === 'crypto'
              ? h(CryptoBody, { crypto: state.crypto, klines: state.klines, interval: state.interval, t, locale, onInterval: interval => { void loadKlines(interval) } })
              : h(EquityBody, { state, t, locale, onSelect: selectEquity, onInterval: interval => { void loadDetail(state.detailKey, interval) } }),
          h('div', { style: { fontSize: 9.5, color: MUTED, textAlign: 'center' } }, t('footer')),
        ),
      )
    }

    // 上游整段连不上时，Host 会把上次成功的数据带上 `stale` 返回，这里把它说清楚。
    function StaleNote({ data, t }) {
      const stale = data?.stale
      if (!stale) return null
      const mins = Math.max(1, Math.round((stale.ageMs ?? 0) / 60000))
      return h('div', {
        style: {
          fontSize: 10, color: WARN, border: `1px solid ${LINE}`, borderRadius: 7,
          padding: '5px 9px', background: 'var(--dsw-alias-bg-layer-2)', display: 'flex', gap: 6, flexWrap: 'wrap',
        },
      }, [
        h('span', { key: 'a' }, t('staleNote')),
        h('span', { key: 'b', style: { color: MUTED } }, `${mins}${t('staleMinutes')} · ${String(stale.error ?? '').slice(0, 90)}`),
      ])
    }

    function CNBody({ cn, t, locale }) {      if (!cn) return h('div', { style: { ...card, fontSize: 12, color: MUTED } }, t('loading'))
      const flowMax = Math.max(1, ...cn.boards.flowIn.map(board => Math.abs(board.mainInflow ?? 0)))
      const outMax = Math.max(1, ...cn.boards.flowOut.map(board => Math.abs(board.mainInflow ?? 0)))
      const boardless = !cn.boards.industries.length
      const usingFallback = Array.isArray(cn.fallback) && cn.fallback.length > 0
      return h(React.Fragment, null,
        boardless
          ? h('div', {
            style: {
              fontSize: 10.5, color: WARN, border: `1px solid ${LINE}`, borderRadius: 7,
              padding: '5px 9px', background: 'var(--dsw-alias-bg-layer-2)',
            },
          }, t('cnDegraded'))
          : usingFallback
            ? h('div', { style: { fontSize: 9.5, color: MUTED } }, t('cnFallback'))
            : null,
        h(StaleNote, { data: cn, t }),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(122px, 1fr))', gap: 8 } },
          cn.indices.map(index => h(IndexCard, { key: index.key, index, trend: cn.trend })),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)', gap: 10, alignItems: 'start' } },
          h(Section, { title: t('heat.title'), hint: t('heat.hint'), right: h(Legend, { t }) },
            h(HeatGrid, { boards: cn.boards.industries, t, locale }),
            h('div', { style: { fontSize: 10, color: MUTED } }, `${t('medianBoard')} ${fmtPct(cn.boards.medianPct)} · ${t('mainInflowTotal')} ${fmtMoney(cn.boards.mainInflowTotal, locale)} · ${cn.boards.mainInflowPositive}/${cn.boards.industries.length} ${t('inflowBoards')}`),
          ),
          h('div', { style: { display: 'grid', gap: 10 } },
            h(Section, { title: t('breadth.title'), hint: `${t('breadth.ratio')} ${cn.breadth.ratio}%` },
              h(BreadthBar, { breadth: cn.breadth, pool: cn.pool, t }),
            ),
            h(Section, { title: t('flow.title'), hint: t('flow.hint') },
              h('div', { style: { display: 'grid', gap: 4 } },
                cn.boards.flowIn.slice(0, 6).map(board => h(FlowRow, { key: board.code, name: board.name, value: board.mainInflow, max: flowMax, locale })),
              ),
              h('div', { style: { display: 'grid', gap: 4, marginTop: 2 } },
                cn.boards.flowOut.slice(0, 4).map(board => h(FlowRow, { key: board.code, name: board.name, value: board.mainInflow, max: outMax, locale })),
              ),
            ),
          ),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10, alignItems: 'start' } },
          h(Section, { title: t('leaders.gainers'), hint: t('leaders.hint') }, h(StockTable, { rows: cn.leaders.gainers, locale, t })),
          h(Section, { title: t('leaders.inflow'), hint: t('leaders.hint') }, h(StockTable, { rows: cn.leaders.inflows, locale, t })),
          h(Section, { title: t('attribution.title'), hint: t('attribution.hint'), right: h(BiasBadge, { bias: cn.bias, t }) },
            h(SignalList, { signals: cn.signals, t }),
          ),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10, alignItems: 'start' } },
          h(Section, { title: t('pool.title'), hint: t('pool.hint') },
            cn.pool.ladder.length
              ? h('div', { style: { display: 'flex', gap: 6, alignItems: 'flex-end', height: 64 } },
                cn.pool.ladder.slice(0, 8).map(step => {
                  const maxCount = Math.max(...cn.pool.ladder.map(item => item.count), 1)
                  return h('div', { key: step.boards, style: { display: 'grid', justifyItems: 'center', gap: 2, flex: 1 } },
                    h('span', { style: { fontSize: 9.5, color: MUTED } }, step.count),
                    h('div', { style: { width: '100%', height: Math.max(4, (step.count / maxCount) * 36), background: step.boards >= 3 ? UP : 'rgba(229,72,77,0.42)', borderRadius: 3 } }),
                    h('span', { style: { fontSize: 9, color: MUTED } }, `${step.boards}板`),
                  )
                }))
              : h('div', { style: { fontSize: 11.5, color: MUTED } }, t('empty')),
          ),
          h(Section, { title: t('concepts.title'), hint: t('concepts.hint') },
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } },
              cn.boards.concepts.slice(0, 16).map(board => h('span', {
                key: board.code,
                style: { fontSize: 10.5, padding: '2px 7px', borderRadius: 6, background: heatColor(board.pct), border: `1px solid ${LINE}`, color: Math.abs(board.pct) / 4 > 0.55 ? '#fff' : INK, whiteSpace: 'nowrap' },
              }, `${board.name} ${fmtPct(board.pct)}`)),
            ),
          ),
        ),
      )
    }

    const fearLabel = (label, locale) => {
      if (locale !== 'zh') return label
      const map = { 'Extreme Fear': '极度恐慌', Fear: '恐慌', Neutral: '中性', Greed: '贪婪', 'Extreme Greed': '极度贪婪' }
      return map[label] ?? label
    }

    function CryptoBody({ crypto, klines, interval, t, locale, onInterval }) {
      if (!crypto) return h('div', { style: { ...card, fontSize: 12, color: MUTED } }, t('loading'))
      const intervals = ['15m', '1h', '4h', '1d']
      const stat = (label, value, extra) => h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 10.5 } },
        h('span', { style: { color: MUTED } }, label),
        h('span', { style: { color: INK, display: 'inline-flex', gap: 4, alignItems: 'baseline' } }, h('b', null, value), extra ?? null),
      )
      return h(React.Fragment, null,
        h(StaleNote, { data: crypto, t }),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(112px, 1fr))', gap: 8 } },
          crypto.majors.map(ticker => h(CryptoCard, { key: ticker.symbol, ticker, locale })),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1.65fr) minmax(0, 1fr)', gap: 10, alignItems: 'start' } },
          h(Section, {
            title: `${t('klines.title')} · ${klines?.symbol ?? 'BTCUSDT'}`,
            hint: t('klines.hint'),
            right: intervals.map(item => h(Chip, { key: item, active: interval === item, onClick: () => onInterval(item) }, item)),
          }, h(Candles, { candles: klines?.candles, height: 236, markerKey: klines?.symbol })),
          h('div', { style: { display: 'grid', gap: 10 } },
            h(Section, { title: t('sentiment.title'), hint: t('sentiment.hint') },
              h('div', { style: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 10, alignItems: 'center' } },
                h(Gauge, { value: crypto.fear?.value ?? 50, label: crypto.fear ? fearLabel(crypto.fear.label, locale) : '—' }),
                h('div', { style: { display: 'grid', gap: 4 } },
                  stat(t('dominance'), `${round2(crypto.global?.btcDominance ?? 0)}%`),
                  stat(t('totalMcap'), `$${fmtMoney(crypto.global?.totalMarketCap, locale)}`, crypto.global ? h(Delta, { value: crypto.global.mcapChange24h, size: 10 }) : null),
                  stat(t('stable'), `$${Math.round((crypto.stables?.total ?? 0) / 1e9)}B`, crypto.stables ? h(Delta, { value: crypto.stables.weekChangePct, size: 10 }) : null),
                  stat(t('chainTvl'), `$${fmtMoney(crypto.chains?.total, locale)}`),
                ),
              ),
            ),
            h(Section, { title: t('breadth.title'), hint: `${t('cryptoBreadthHint')} ${crypto.breadth.upRatio}%` },
              h('div', { style: { display: 'grid', gap: 5 } },
                h('div', { style: { display: 'flex', height: 11, borderRadius: 6, overflow: 'hidden', background: SUNK } },
                  h('div', { style: { width: `${crypto.breadth.upRatio}%`, background: UP, opacity: 0.85 } }),
                  h('div', { style: { width: `${100 - crypto.breadth.upRatio}%`, background: DOWN, opacity: 0.85 } }),
                ),
                h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 10.5 } },
                  h('span', { style: { color: UP } }, `${t('up')} ${crypto.breadth.upRatio}%`),
                  h('span', { style: { color: MUTED } }, `${crypto.breadth.universe} ${t('pairs')}`),
                  h('span', { style: { color: DOWN } }, `${t('down')} ${round2(100 - crypto.breadth.upRatio)}%`),
                ),
                h('div', { style: { fontSize: 10, color: MUTED } }, `${t('medianChange')} ${fmtPct(crypto.breadth.medianPct)} · ${t('volume24h')} $${fmtMoney(crypto.breadth.totalVolume, locale)}`),
              ),
            ),
          ),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)', gap: 10, alignItems: 'start' } },
          h(Section, { title: t('top.title'), hint: t('top.hint') }, h(McapList, { rows: crypto.top, locale, t })),
          h(Section, { title: t('attribution.title'), hint: t('attribution.hint'), right: h(BiasBadge, { bias: crypto.bias, t }) },
            h(SignalList, { signals: crypto.signals, t }),
          ),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10, alignItems: 'start' } },
          h(Section, { title: t('movers.gainers'), hint: t('movers.hint') }, h(MoverList, { rows: crypto.gainers, locale, t })),
          h(Section, { title: t('movers.losers'), hint: t('movers.hint') }, h(MoverList, { rows: crypto.losers, locale, t })),
          h(Section, { title: t('movers.volume'), hint: t('movers.volHint') }, h(MoverList, { rows: crypto.volume, locale, t })),
        ),
      )
    }

    // ------------------------------------------------------------- equity UI
    /** Normalised multi-series line chart (all series start at 0%). */
    function LineChart({ series, height = 156 }) {
      const list = (series ?? []).filter(item => item.points?.length > 1)
      if (!list.length) return h('div', { style: { height, display: 'grid', placeItems: 'center', color: MUTED, fontSize: 12 } }, '—')
      const W = 720
      const padLeft = 6, padRight = 46, padTop = 10, padBottom = 16
      const plotW = W - padLeft - padRight
      const plotH = height - padTop - padBottom
      const norm = list.map(item => {
        const base = item.points[0].v || 1
        return { ...item, values: item.points.map(point => ((point.v / base) - 1) * 100) }
      })
      const all = norm.flatMap(item => item.values)
      const max = Math.max(0.4, ...all)
      const min = Math.min(-0.4, ...all)
      const span = max - min || 1
      const yOf = value => padTop + (1 - (value - min) / span) * plotH
      const xOf = (index, count) => padLeft + (plotW * index) / Math.max(1, count - 1)
      const ticks = [max, (max + min) / 2, min]
      const stamp = ts => new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).format(new Date(ts))
      return h('svg', {
        viewBox: `0 0 ${W} ${height}`,
        width: '100%',
        height,
        preserveAspectRatio: 'none',
        role: 'img',
        style: { display: 'block' },
      },
        ticks.map(value => h('g', { key: `t${value}` },
          h('line', { x1: padLeft, x2: W - padRight, y1: yOf(value), y2: yOf(value), stroke: LINE, strokeWidth: value === 0 ? 0.9 : 0.6, strokeDasharray: value === 0 ? undefined : '3 4' }),
          h('text', { x: W - padRight + 5, y: yOf(value) + 3.5, fill: MUTED, fontSize: 10 }, `${value > 0 ? '+' : ''}${value.toFixed(1)}%`),
        )),
        norm.map(item => {
          const line = item.values.map((value, index) => `${index ? 'L' : 'M'}${xOf(index, item.values.length).toFixed(1)},${yOf(value).toFixed(1)}`).join(' ')
          return h('path', { key: item.name, d: line, fill: 'none', stroke: item.color, strokeWidth: item.width ?? 1.5, strokeDasharray: item.dashed ? '4 4' : undefined, strokeLinejoin: 'round', vectorEffect: 'non-scaling-stroke' })
        }),
        h('text', { x: padLeft, y: height - 4, fill: MUTED, fontSize: 9.5 }, stamp(norm[0].points[0].t)),
        h('text', { x: W - padRight, y: height - 4, fill: MUTED, fontSize: 9.5, textAnchor: 'end' }, stamp(norm[0].points[norm[0].points.length - 1].t)),
      )
    }

    /** Compact basket-level outlook: one score, three scenarios, two levels. */
    function OutlookStrip({ outlook, t }) {
      if (!outlook) return null
      const { score = 0, prob = {}, drivers = [], levels = {} } = outlook
      const color = score >= 12 ? UP : score <= -12 ? DOWN : WARN
      const top = [...drivers].sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)).slice(0, 3)
      const bar = [['bull', prob.bull], ['base', prob.base], ['bear', prob.bear]]
      return h('div', {
        style: {
          display: 'grid',
          gap: 5,
          borderTop: `1px solid ${LINE}`,
          paddingTop: 6,
          marginTop: 1,
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 10, color: MUTED } },
          h('span', { style: { color, fontWeight: 700, fontSize: 12.5 } }, `${t('equity.outlookTitle')} ${score > 0 ? '+' : ''}${score}`),
          h('div', { style: { display: 'flex', width: 132, height: 5, borderRadius: 3, overflow: 'hidden', background: SUNK } },
            bar.map(([id, value]) => h('div', {
              key: id,
              title: `${t(`equity.scenario.${id}`)} ${value ?? 0}%`,
              style: {
                width: `${value ?? 0}%`,
                background: id === 'bull' ? UP : id === 'bear' ? DOWN : WARN,
                opacity: id === 'base' ? 0.55 : 0.9,
              },
            })),
          ),
          h('span', null, `${t('equity.scenario.bull')} ${prob.bull ?? 0}% · ${t('equity.scenario.base')} ${prob.base ?? 0}% · ${t('equity.scenario.bear')} ${prob.bear ?? 0}%`),
          h('span', null, `${t('equity.support')} ${levels.support == null ? '—' : levels.support.toFixed(2)} / ${t('equity.resistance')} ${levels.resistance == null ? '—' : levels.resistance.toFixed(2)}`),
        ),
        top.length ? h('div', { style: { display: 'flex', gap: 4, flexWrap: 'wrap' } },
          top.map(item => h('span', {
            key: item.id,
            style: {
              fontSize: 10,
              padding: '1px 7px',
              borderRadius: 999,
              border: `1px solid ${LINE}`,
              color: item.impact === 'bull' ? UP : item.impact === 'bear' ? DOWN : MUTED,
            },
          }, `${t(`equity.driver.${item.id}`)} ${item.weight > 0 ? '+' : ''}${item.weight}`))) : null,
      )
    }

    function SectorHeat({ sectors, t, locale }) {
      if (!sectors?.length) return h('div', { style: { fontSize: 11.5, color: MUTED } }, t('empty'))
      return h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(92px, 1fr))', gap: 4 } },
        sectors.slice(0, 18).map(sector => {
          const strong = Math.abs(sector.medianPct ?? 0) / 3 > 0.55
          return h('div', {
            key: sector.sector,
            title: `${sector.sector} · ${fmtPct(sector.medianPct)} · ${sector.count} ${t('equity.contracts')} · $${fmtMoney(sector.volUsd, locale)}`,
            style: {
              background: heatColor(sector.medianPct ?? 0),
              border: `1px solid ${LINE}`,
              borderRadius: 6,
              padding: '5px 6px',
              minHeight: 48,
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
              justifyContent: 'center',
            },
          },
            h('span', { style: { fontSize: 10.5, fontWeight: 600, color: strong ? '#fff' : INK, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, sector.sector),
            h('span', { style: { fontSize: 12, fontWeight: 700, color: strong ? '#fff' : pctColor(sector.medianPct), fontVariantNumeric: 'tabular-nums' } }, fmtPct(sector.medianPct)),
            sector.leader ? h('span', { style: { fontSize: 9, color: strong ? 'rgba(255,255,255,0.88)' : MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${sector.leader.name} ${fmtPct(sector.leader.pct)}`) : null,
          )
        }),
      )
    }

    /** Compact funding/OI cell text. */
    const fmtBps = value => (value == null ? '—' : `${value > 0 ? '+' : ''}${Number(value).toFixed(1)}bp`)

    function EquityTable({ rows, detailKey, onSelect, t, locale }) {
      if (!rows?.length) return h('div', { style: { fontSize: 11.5, color: MUTED } }, t('empty'))
      return h('div', { style: { display: 'grid', gap: 1 } },
        rows.map(row => h('button', {
          key: row.key,
          type: 'button',
          onClick: () => onSelect(row.key),
          style: {
            display: 'grid',
            gridTemplateColumns: '1fr 74px 78px 70px',
            gap: 6,
            alignItems: 'center',
            fontSize: 11.5,
            padding: '4px 5px',
            border: 'none',
            borderBottom: `1px solid ${LINE}`,
            borderLeft: `2px solid ${row.key === detailKey ? BRAND : 'transparent'}`,
            background: row.key === detailKey ? SUNK : 'transparent',
            cursor: 'pointer',
            textAlign: 'left',
            color: INK,
          },
        },
          h('div', { style: { display: 'grid', minWidth: 0 } },
            h('span', { style: { display: 'flex', gap: 5, alignItems: 'baseline', minWidth: 0 } },
              h('b', { style: { fontSize: 11.5, fontWeight: 650 } }, row.name),
              h('span', { style: { fontSize: 9, color: MUTED, fontFamily: 'ui-monospace, monospace' } }, row.key),
              row.type !== 'US' ? h('span', { style: { fontSize: 8.5, color: MUTED, border: `1px solid ${LINE}`, borderRadius: 3, padding: '0 3px' } }, t(`equity.types.${row.type}`)) : null,
            ),
            h('span', { style: { fontSize: 9, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
              `${row.sector} · $${fmtMoney(row.volUsd, locale)}${row.oiUsd ? ` · OI $${fmtMoney(row.oiUsd, locale)}` : ''}`),
          ),
          h('span', { style: { fontSize: 11, textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: INK } }, fmtPrice(row.mark)),
          h(Delta, { key: 'pct', value: row.pct, size: 11.5, bold: true }),
          h('div', { style: { display: 'grid', justifyItems: 'end', gap: 0 } },
            h('span', { style: { fontSize: 9.5, fontVariantNumeric: 'tabular-nums', color: row.fundingApr == null ? MUTED : row.fundingApr >= 0 ? UP : DOWN } }, row.fundingApr == null ? '—' : `${row.fundingApr.toFixed(0)}%`),
            h('span', { style: { fontSize: 8.5, color: MUTED } }, t('equity.fundingShort')),
          ),
        )),
      )
    }

    function AlertList({ alerts, onSelect, t }) {
      if (!alerts?.length) return h('div', { style: { fontSize: 11.5, color: MUTED } }, t('empty'))
      return h('div', { style: { display: 'grid', gap: 5, maxHeight: 268, overflowY: 'auto' } },
        alerts.slice(0, 14).map((alert, index) => h('button', {
          key: `${alert.key}-${alert.kind}-${index}`,
          type: 'button',
          onClick: () => onSelect(alert.key),
          style: {
            display: 'grid',
            gridTemplateColumns: '3px 1fr auto',
            gap: 7,
            alignItems: 'center',
            background: 'transparent',
            border: 'none',
            borderBottom: `1px solid ${LINE}`,
            padding: '3px 2px',
            cursor: 'pointer',
            textAlign: 'left',
            color: INK,
          },
        },
          h('i', { style: { background: alert.level === 'high' ? 'var(--dsw-alias-state-error-primary)' : WARN, borderRadius: 2, display: 'block', alignSelf: 'stretch' } }),
          h('div', { style: { display: 'grid', minWidth: 0 } },
            h('span', { style: { fontSize: 10.5, fontWeight: 600 } }, `${alert.name} · ${t(`equity.alertKinds.${alert.kind}`)}`),
            h('span', { style: { fontSize: 9, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, alert.sector ?? ''),
          ),
          h('span', { style: { fontSize: 10.5, fontVariantNumeric: 'tabular-nums', color: alert.kind === 'move' ? pctColor(alert.value) : WARN } },
            alert.kind === 'move' ? fmtPct(alert.value)
              : alert.kind === 'crowding' ? `${(alert.value * 100).toFixed(0)}%`
                : alert.kind === 'basis' ? fmtBps(alert.value)
                  : alert.kind === 'funding' ? `${alert.value.toFixed(0)}%`
                    : `${alert.value > 0 ? '+' : ''}${alert.value.toFixed(1)}%`),
        )),
      )
    }

    function ForecastPanel({ forecast, t }) {
      if (!forecast) return h('div', { style: { fontSize: 11.5, color: MUTED } }, t('loading'))
      const { plan, tech, flow, scenarios, drivers, score, tone } = forecast
      const color = tone === 'bull' ? UP : tone === 'bear' ? DOWN : FLAT
      const stat = (label, value, extra) => h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 10.5 } },
        h('span', { style: { color: MUTED } }, label),
        h('span', { style: { color: INK, fontVariantNumeric: 'tabular-nums', display: 'inline-flex', gap: 4, alignItems: 'baseline' } }, h('b', { style: { fontWeight: 600 } }, value), extra ?? null),
      )
      const dirLabel = plan.direction === 'long' ? t('equity.plan.long') : plan.direction === 'short' ? t('equity.plan.short') : t('equity.plan.wait')
      const dirColor = plan.direction === 'long' ? UP : plan.direction === 'short' ? DOWN : MUTED
      return h('div', { style: { display: 'grid', gap: 8 } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 22, fontWeight: 750, color, fontVariantNumeric: 'tabular-nums', lineHeight: 1 } }, `${score > 0 ? '+' : ''}${score}`),
          h('span', { style: { fontSize: 10, color: MUTED } }, t('equity.score')),
          h('span', { style: { marginLeft: 'auto', fontSize: 11, fontWeight: 700, color: dirColor, border: `1px solid ${dirColor}`, borderRadius: 999, padding: '1px 9px' } }, dirLabel),
        ),
        h('div', { style: { display: 'grid', gap: 3 } },
          scenarios.map(item => h('div', { key: item.id, style: { display: 'grid', gridTemplateColumns: '42px 1fr 56px', gap: 6, alignItems: 'center', fontSize: 10 } },
            h('span', { style: { color: MUTED } }, t(`equity.scenario.${item.id}`)),
            h('div', { style: { height: 6, background: SUNK, borderRadius: 3, overflow: 'hidden' } },
              h('div', { style: { width: `${item.prob}%`, height: '100%', background: item.id === 'bull' ? UP : item.id === 'bear' ? DOWN : FLAT, opacity: 0.8 } }),
            ),
            h('span', { style: { textAlign: 'right', color: INK, fontVariantNumeric: 'tabular-nums' } }, `${item.prob}% · ${fmtPrice(item.target)}`),
          )),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 12px' } },
          stat(t('equity.plan.entry'), fmtPrice(plan.entry)),
          stat(t('equity.plan.stop'), fmtPrice(plan.stop)),
          stat(t('equity.plan.target1'), fmtPrice(plan.target1)),
          stat(t('equity.plan.target2'), fmtPrice(plan.target2)),
          stat(t('equity.plan.rr'), plan.riskReward ? plan.riskReward.toFixed(2) : '—'),
          stat(t('equity.plan.size'), plan.unitsPer10k ? `${plan.unitsPer10k}` : '—'),
        ),
        h('div', { style: { borderTop: `1px solid ${LINE}`, paddingTop: 6, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '2px 12px' } },
          stat(t('equity.tech'), `RSI ${tech.rsi14?.toFixed(0) ?? '—'}`),
          stat('ATR', tech.atrPct ? `${tech.atrPct.toFixed(2)}%` : '—'),
          stat(t('equity.funding'), flow.fundingApr == null ? '—' : `${flow.fundingApr.toFixed(0)}%`),
          stat(t('equity.premium'), fmtBps(flow.premiumBps)),
          stat(t('equity.oiChange'), flow.oiChange24hPct == null ? '—' : `${flow.oiChange24hPct > 0 ? '+' : ''}${flow.oiChange24hPct.toFixed(1)}%`),
          stat(t('equity.longRatio'), flow.longRatio == null ? '—' : `${(flow.longRatio * 100).toFixed(1)}%`),
        ),
        h('div', { style: { display: 'grid', gap: 3 } },
          h('span', { style: { fontSize: 10, color: MUTED } }, t('equity.drivers')),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } },
            drivers.slice(0, 6).map(driver => h('span', {
              key: driver.id,
              title: `${driver.impact} ${driver.weight}`,
              style: {
                fontSize: 9.5,
                padding: '1px 6px',
                borderRadius: 999,
                border: `1px solid ${toneColor(driver.impact)}`,
                color: toneColor(driver.impact),
              },
            }, `${t(`equity.driver.${driver.id}`)} ${driver.value == null ? '' : round2(driver.value)}`)),
          ),
        ),
      )
    }

    function EquityDetail({ state, t, locale, onInterval }) {
      const { detail, detailError, detailKey, detailInterval } = state
      const forecast = detail?.forecast
      const intervals = ['15m', '1h', '4h', '1d']
      return h(Section, {
        title: `${t('equity.detailTitle')} · ${forecast?.name ?? detailKey}`,
        hint: detail ? `${forecast?.symbol ?? ''} · ${t('equity.detailHint')}` : t('loading'),
        right: intervals.map(item => h(Chip, { key: item, active: detailInterval === item, onClick: () => onInterval(item) }, item)),
      },
        detailError ? h('div', { style: { fontSize: 10.5, color: 'var(--dsw-alias-state-error-primary)' } }, detailError) : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1.45fr) minmax(0, 1fr)', gap: 12, alignItems: 'start' } },
          h(Candles, { candles: detail?.klines?.candles, height: 226, markerKey: forecast?.symbol }),
          h(ForecastPanel, { forecast, t }),
        ),
      )
    }

    function MacroBlock({ macro, t }) {
      if (!macro) return null
      const outlook = macro.outlook ?? {}
      const tone = outlook.tone ?? 'neutral'
      const toneColor = tone === 'bull' ? UP : tone === 'bear' ? DOWN : FLAT
      const toneLabel = t(`macro.tone.${tone}`)
      const levelDot = level => level >= 3 ? UP : level === 2 ? WARN : MUTED
      const indices = macro.indices ?? []
      const events = macro.events?.upcoming ?? []
      return h(Section, {
        title: t('macro.title'),
        hint: t('macro.hint'),
        right: h('span', { style: { fontSize: 10, color: MUTED } }, `${t('macro.window')} ${macro.events?.windowHours ?? 0}h`),
      },
        h('div', { style: { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 6 } },
          h('span', {
            style: { fontSize: 11, fontWeight: 600, color: '#fff', background: toneColor, padding: '2px 8px', borderRadius: 9 },
          }, `${toneLabel} ${outlook.score ?? 0}`),
          h('span', { style: { fontSize: 11, color: INK } }, outlook.summary ?? ''),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(96px, 1fr))', gap: 6, marginBottom: 8 } },
          indices.map(item => h('div', {
            key: item.key,
            style: { border: `1px solid ${LINE}`, borderRadius: 8, padding: '5px 7px', display: 'flex', flexDirection: 'column', gap: 1 },
          },
            h('span', { style: { fontSize: 9.5, color: MUTED } }, item.label),
            h('span', { style: { fontSize: 11.5, fontWeight: 600, fontVariantNumeric: 'tabular-nums' } }, item.price == null ? '—' : Number(item.price).toLocaleString('en-US', { maximumFractionDigits: 2 })),
            h('span', { style: { fontSize: 10, color: pctColor(item.pct), fontVariantNumeric: 'tabular-nums' } }, item.pct == null ? '—' : fmtPct(item.pct)),
          )),
        ),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: 10 } },
          h('div', null,
            h('div', { style: { fontSize: 9.5, color: MUTED, marginBottom: 3 } }, `${t('macro.events')} · ${t('macro.high')} ${macro.events?.highCount ?? 0}`),
            events.length === 0
              ? h('div', { style: { fontSize: 10.5, color: MUTED } }, t('macro.noEvents'))
              : events.slice(0, 5).map(item => h('div', {
                key: `${item.label}-${item.title}`,
                style: { display: 'flex', gap: 5, alignItems: 'center', fontSize: 10, padding: '2px 0' },
              },
                h('span', { style: { width: 4, height: 4, borderRadius: 2, background: levelDot(item.level), flexShrink: 0 } }),
                h('span', { style: { color: MUTED, minWidth: 74, fontVariantNumeric: 'tabular-nums' } }, item.label),
                h('span', { style: { color: MUTED, minWidth: 34 } }, item.countryLabel),
                h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.title),
              )),
          ),
          h('div', null,
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 5 } },
              h('span', { style: { fontSize: 9.5, color: MUTED, width: '100%' } }, t('macro.attack')),
              (outlook.attack ?? []).map(item => h('span', {
                key: `atk-${item.name}`,
                style: { fontSize: 9.5, padding: '1px 6px', borderRadius: 8, background: withAlpha(UP, 0.14), color: UP },
              }, `${item.name} ${fmtPct(item.pct)}`)),
            ),
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 4 } },
              h('span', { style: { fontSize: 9.5, color: MUTED, width: '100%' } }, t('macro.defense')),
              (outlook.defense ?? []).map(item => h('span', {
                key: `def-${item.name}`,
                style: { fontSize: 9.5, padding: '1px 6px', borderRadius: 8, background: withAlpha(BRAND, 0.14), color: BRAND },
              }, `${item.name} ${fmtPct(item.pct)}`)),
            ),
          ),
        ),
      )
    }

    function EquityBody({ state, t, locale, onSelect, onInterval }) {
      const eq = state.equity
      if (!eq) return h('div', { style: { ...card, fontSize: 12, color: MUTED } }, t('loading'))
      const [filter, setFilter] = React.useState('')
      const rows = (eq.rows ?? []).filter(row => {
        if (!filter.trim()) return true
        const needle = filter.trim().toLowerCase()
        return row.key.toLowerCase().includes(needle) || String(row.name).toLowerCase().includes(needle) || String(row.sector).toLowerCase().includes(needle)
      })
      const comp = eq.composite
      const compStats = comp?.stats
      const degraded = Array.isArray(eq.degraded) ? eq.degraded : []
      const perpFallback = degraded.includes('stocks')
      return h(React.Fragment, null,
        h(StaleNote, { data: eq, t }),
        perpFallback ? h('div', {
          style: {
            ...card,
            padding: '7px 10px',
            fontSize: 11,
            lineHeight: 1.55,
            color: MUTED,
            border: `1px solid ${LINE}`,
            background: 'rgba(226,164,74,0.10)',
          },
        }, `${t('equityFallback')}${eq.sources?.label ? ` · ${eq.sources.label}` : ''}`) : null,
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1.55fr) minmax(0, 1fr)', gap: 10, alignItems: 'start' } },
          comp ? h(Section, {
            title: t('equity.compositeTitle'),
            hint: t('equity.compositeHint'),
            right: h('div', { style: { display: 'flex', gap: 8, fontSize: 10, alignItems: 'center' } },
              h('span', { style: { color: BRAND } }, `● ${t('equity.indexLabel')} ${fmtPct(compStats?.indexPct)}`),
              h('span', { style: { color: FLAT } }, `● ${t('equity.benchLabel')} ${compStats?.benchPct == null ? '—' : fmtPct(compStats.benchPct)}`),
            ),
          },
            h(LineChart, {
              series: [
                { name: 'index', points: comp.points, color: BRAND, width: 1.8 },
                ...(comp.bench ? [{ name: 'bench', points: comp.bench, color: FLAT, width: 1.2, dashed: true, t: comp.bench[0]?.t }] : []),
              ],
              height: 158,
            }),
            h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 10, color: MUTED } },
              h('span', null, `${t('equity.relStrength')} `, h('b', { style: { color: pctColor(compStats?.relStrength) } }, compStats?.relStrength == null ? '—' : fmtPct(compStats.relStrength))),
              h('span', null, `${t('equity.members')} ${compStats?.memberCount ?? 0}`),
              h('span', null, `${t('equity.since')} ${compStats?.hours ?? 0}h`),
              comp.members?.length ? h('span', { style: { marginLeft: 'auto' } },
                `${t('equity.leader')} ${comp.members[0].name} ${fmtPct(comp.members[0].pct)} · ${t('equity.laggard')} ${comp.members[comp.members.length - 1].name} ${fmtPct(comp.members[comp.members.length - 1].pct)}`) : null,
            ),
            comp.outlook ? h(OutlookStrip, { outlook: comp.outlook, t }) : null,
          ) : h(Section, { title: t('equity.compositeTitle'), hint: t('equity.compositeHint') },
            h('div', { style: { fontSize: 11, color: MUTED, lineHeight: 1.6, padding: '12px 2px' } }, t('equityCompositeOff')),
          ),
          h(Section, { title: t('equity.sectorsTitle'), hint: t('equity.sectorsHint') },
            h(SectorHeat, { sectors: eq.sectors, t, locale }),
          ),
        ),
        h(MacroBlock, { macro: state.macro, t }),
        h('div', { style: { display: 'grid', gridTemplateColumns: 'minmax(0, 1.55fr) minmax(0, 1fr)', gap: 10, alignItems: 'start' } },
          h(Section, {
            title: t('equity.watchTitle'),
            hint: `${t('equity.watchHint')} · ${rows.length}`,
            right: h('input', {
              value: filter,
              onChange: event => setFilter(event.target.value),
              placeholder: t('equity.search'),
              style: {
                fontSize: 10.5,
                padding: '2px 7px',
                width: 108,
                borderRadius: 999,
                border: `1px solid ${LINE}`,
                background: 'transparent',
                color: INK,
                outline: 'none',
              },
            }),
          },
            h('div', { style: { display: 'grid', gridTemplateColumns: '1fr 74px 78px 70px', gap: 6, fontSize: 9, color: MUTED, padding: '0 5px' } },
              h('span', null, t('equity.colName')),
              h('span', { style: { textAlign: 'right' } }, t('equity.colPrice')),
              h('span', { style: { textAlign: 'right' } }, '24h'),
              h('span', { style: { textAlign: 'right' } }, t('equity.fundingShort')),
            ),
            h('div', { style: { maxHeight: 330, overflowY: 'auto' } },
              h(EquityTable, { rows: rows.slice(0, 40), detailKey: state.detailKey, onSelect, t, locale }),
            ),
          ),
          h(Section, { title: t('equity.alertsTitle'), hint: t('equity.alertsHint') },
            h(AlertList, { alerts: eq.alerts, onSelect, t }),
          ),
        ),
        h(EquityDetail, { state, t, locale, onInterval }),
      )
    }

    function PanelIcon({ size = 18, active }) {
      const color = active ? BRAND : 'currentColor'
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true, style: { display: 'block' } },
        h('path', { d: 'M3 20h18', stroke: color, strokeWidth: 1.5, strokeLinecap: 'round', opacity: 0.5 }),
        h('path', { d: 'M4 15.4l4.1-4.7 3.4 2.7 3.7-5.4 4.8 3.2', stroke: color, strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('circle', { cx: 8.1, cy: 10.7, r: 1.35, fill: color }),
        h('circle', { cx: 15.2, cy: 8, r: 1.35, fill: color }),
      )
    }

    /** Sidebar row tail: the live SSE move, only when rows are wide enough. */
    function PanelTrailing({ wide }) {
      const state = useStore()
      const sse = state.cn?.indices?.[0]
      if (!wide || !sse) return null
      return h('span', { style: { fontSize: 10, color: pctColor(sse.pct), fontVariantNumeric: 'tabular-nums' } }, fmtPct(sse.pct))
    }

    // ------------------------------------------------------------ dictionary
    const ZH = {
      panel: 'D-01 行情',
      refresh: '刷新',
  cadence: '刷新频率',
  'cadence.auto': '自动',
  'cadence.autoHint': '跑量化时自动加快，空闲时放慢',
      loading: '加载中',
      updated: '更新于',
      version: {
        current: 'v{{version}}',
        new: 'v{{version}} 可更新',
        update: '更新',
        updating: '更新中…',
        done: '已更新，正在重载…',
        failed: '更新失败',
        local: '本地目录安装，改动直接生效',
        check: '检查更新',
        latest: '已是最新版本',
      },
      sources: '东方财富 · Binance · CoinGecko · DefiLlama',
      footer: '数据来自公开行情接口，仅供观察，不构成投资建议。',
      failed: '获取失败',
      empty: '暂无数据',
      cnDegraded: '板块与资金流暂时取不到（东方财富连接中断），下面只显示指数行情，稍后刷新重试。',
      cnFallback: '东方财富行情接口中断，板块与资金流已切到腾讯 / 新浪备用源，口径一致但个股明细略少。',
      staleNote: '上游暂时连不上，这是上次成功拿到的数据：',
      staleMinutes: ' 分钟前的快照',
      equityFallback: 'Binance 合约接口在本机不可达，已自动切到 OKX / Gate.io 的公开行情：主流币永续照常，代币化美股（TRADIFI）与持仓量历史暂时拿不到。',
      equityCompositeOff: '综合指数需要 14 只代币化美股合约，当前行情源拿不到这一组，已隐藏。',
      tab: { cn: 'A股', crypto: '币圈', equity: '合约' },
      session: { morning: '早盘', afternoon: '午盘', lunch: '午间休市', weekend: '周末休市', 'pre-open': '待开盘', 'after-close': '已收盘' },
      up: '上涨', down: '下跌', flat: '平盘',
      limitUp: '涨停', limitDown: '跌停',
      bias: '多空',
      tone: { bull: '偏多', bear: '偏空', neutral: '震荡', warn: '警戒' },
      mainInflow: '主力净额', inflowBoards: '个板块净流入',
      heat: { title: '板块热度', hint: '颜色=涨跌幅，标注=该板块龙头' },
      medianBoard: '板块中位涨幅', mainInflowTotal: '主力合计',
      breadth: { title: '涨跌分布', ratio: '上涨占比' },
      flow: { title: '主力资金流向', hint: '行业板块主力净额（上流入 / 下流出）' },
      leaders: { gainers: '涨幅榜', inflow: '主力净流入榜', hint: 'A 股全市场（含创业板/科创板），已剔除 ST 与新股' },
      attribution: { title: '涨跌归因', hint: '由当日指标推导，非预测' },
      pool: { title: '涨停梯队', hint: '按连板高度统计的家数' },
      concepts: { title: '领涨概念', hint: 'TOP 概念板块' },
      klines: { title: 'K线', hint: 'MA5 / MA20 + 成交量' },
      sentiment: { title: '情绪指标', hint: '恐慌贪婪指数 / 资金面' },
      dominance: 'BTC 市占', totalMcap: '总市值', stable: '稳定币供应', chainTvl: 'DeFi TVL',
      cryptoBreadthHint: '上涨占比', pairs: '交易对', medianChange: '中位涨幅', volume24h: '24h 成交额',
      movers: { gainers: '涨幅榜', losers: '跌幅榜', volume: '成交额榜', hint: '24 小时，成交额 ≥ 2000 万美元，已剔除稳定币 / 封装币 / 杠杆 ETF', volHint: '成交额最大的交易对' },
      top: { title: '市值榜 TOP 20', hint: '按流通市值排序，也就是币圈的“龙头股”；灰条是该币占榜内总市值的比例', mcap: '市值', share: '占比' },
      equity: {
        sources: 'Binance TRADIFI 永续 · 资金费率 / 持仓量 / 多空比',
        contracts: '个合约',
        compositeTitle: '合约综合指数',
        compositeHint: '14 只核心美股合约等权合成，对比 SPY 基准（近 96 小时）',
        indexLabel: '综合', benchLabel: 'SPY', relStrength: '相对强度', members: '成分', since: '区间',
        leader: '最强', laggard: '最弱',
        sectorsTitle: '板块强弱', sectorsHint: '板块中位涨幅（按合约聚合）',
        watchTitle: '合约行情', watchHint: '24h 成交额排序，点击查看预测', search: '搜索代码/名称',
        colName: '标的', colPrice: '最新', fundingShort: '资金年化',
        alertsTitle: '实时监测', alertsHint: '异动 · 资金费率 · 基差 · 拥挤度 · 持仓',
        alertKinds: { move: '价格异动', funding: '资金费率极端', basis: '基差偏离', crowding: '多空拥挤', openInterest: '持仓异动' },
        detailTitle: '走势预测', detailHint: '技术面 + 合约资金面推导',
        score: '多空分', scenario: { bull: '上行', base: '震荡', bear: '下行' },
        outlookTitle: '大盘展望', support: '支撑', resistance: '阻力',
        plan: { direction: '方向', entry: '入场', stop: '止损', target1: '目标一', target2: '目标二', rr: '盈亏比', size: '每万U手数', long: '做多', short: '做空', wait: '观望' },
        tech: '技术面', funding: '资金年化', premium: '期现基差', oiChange: '持仓24h', longRatio: '多头占比',
        drivers: '归因构成',
        driver: { emaTrend: '均线', rsi: 'RSI', momentum: '短动量', momentumDay: '日动量', funding: '费率', basis: '基差', crowding: '拥挤', openInterest: '持仓', meanReversion: '超买超卖', breadth: '广度', sectorMedian: '中位涨幅' },
        session: { 'pre-market': '盘前', regular: '盘中', 'after-hours': '盘后', closed: '休市', weekend: '周末' },
        types: { US: '美股', HK: '港股', KR: '韩股', CN: 'A股', PRE: 'Pre-IPO', CMD: '商品', FX: '外汇', CRYPTO: '永续' },
      },
      macro: {
        title: '全球资金与事件',
        hint: '风险资产与避险资产的当日胜负，叠加未来几天的事件不确定性',
        window: '事件窗口',
        events: '事件日历',
        high: '高影响',
        noEvents: '窗口内没有高影响事件，行情主要由资金与技术面驱动。',
        attack: '偏进攻的板块',
        defense: '偏防守的板块',
        tone: { bull: '偏多', bear: '偏空', neutral: '中性' },
      },
      'signal.breadth': '两市 {{up}} 家上涨、{{down}} 家下跌，上涨占比 {{value}}%。这是当日赚钱效应的底色——占比低于 35% 时，多数个股的操作难度明显上升。',
      'signal.indexMove': '主要指数平均 {{value}}%，上证 {{sse}}%、创业板 {{chinext}}%。权重与成长的分化，决定了场内资金是在防守还是在进攻。',
      'signal.limitPool': '涨停 {{up}} 家、跌停 {{down}} 家。两者之比是短线情绪的加速度，比值走阔说明接力资金还在场。',
      'signal.sectorRotation': '领涨 {{lead}}；领跌 {{lag}}。板块相对强弱的切换，说明资金正在向这些方向集中或撤离。',
      'signal.mainFlow': '行业主力资金合计 {{total}} 亿元，{{positive}}/{{count}} 个板块净流入。净流出放大时，反弹往往缺少承接盘。',
      'signal.style': '沪深300 {{large}}%、中证1000 {{small}}%。大小盘风格差是今天选股的第一道筛子。',
      'signal.leaderPulse': '龙头 {{name}} {{pct}}%，归属 {{sector}}。龙头的高度决定同板块的补涨空间。',
      'signal.cryptoBreadth': '{{universe}} 个活跃 USDT 交易对中，上涨占 {{upRatio}}%，中位涨幅 {{medianPct}}%。广度比 BTC 的单一价格更能反映真实风险偏好。',
      'signal.btcLead': 'BTC {{btc}}%，剔除 BTC/ETH 后的中位涨幅 {{alt}}%。这个差值就是资金在龙头与山寨之间的偏好。',
      'signal.sentiment': '恐慌贪婪指数 {{value}}（{{label}}）。情绪走向极端时，反向参考的意义大于顺势追价。',
      'signal.stableSupply': '稳定币总供应 {{total}} 十亿美元，一周变化 {{week}} 十亿美元。稳定币净增发是最直接的增量资金线索。',
      'signal.dominance': 'BTC 市占 {{btc}}%、ETH {{eth}}%，24 小时总市值变化 {{mcapChange}}%。市占抬升通常意味着资金向龙头收缩。',
    }

    const EN = {
      panel: 'D-01 Markets',
      refresh: 'Refresh',
  cadence: 'Refresh',
  'cadence.auto': 'Auto',
  'cadence.autoHint': 'Quick while a run is live, calm when idle',
      loading: 'Loading',
      updated: 'Updated',
      version: {
        current: 'v{{version}}',
        new: 'v{{version}} available',
        update: 'Update',
        updating: 'Updating…',
        done: 'Updated, reloading…',
        failed: 'Update failed',
        local: 'Local directory install — edits apply directly',
        check: 'Check for updates',
        latest: 'Up to date',
      },
      sources: 'Eastmoney · Binance · CoinGecko · DefiLlama',
      footer: 'Public market data for observation only — not investment advice.',
      failed: 'Request failed',
      empty: 'No data',
      cnDegraded: 'Sector and fund-flow data are unavailable right now (East Money connection dropped); only index quotes are shown. Refresh to retry.',
      cnFallback: 'East Money quotes dropped; sectors and fund flow fell back to Tencent / Sina. Same definitions, slightly fewer per-stock details.',
      staleNote: 'Upstream unreachable — this is the last good payload:',
      staleMinutes: ' min old',
      equityFallback: 'Binance perps are unreachable from this machine, so quotes fell back to OKX / Gate.io: major-coin perps still work, tokenised stocks (TRADIFI) and open-interest history do not.',
      equityCompositeOff: 'The composite index needs 14 tokenised US-stock contracts; the current provider has none, so the chart is hidden.',
      tab: { cn: 'A-shares', crypto: 'Crypto', equity: 'Perps' },
      session: { morning: 'Morning', afternoon: 'Afternoon', lunch: 'Lunch break', weekend: 'Weekend', 'pre-open': 'Pre-open', 'after-close': 'Closed' },
      up: 'Up', down: 'Down', flat: 'Flat',
      limitUp: 'Limit-up', limitDown: 'Limit-down',
      bias: 'Bias',
      tone: { bull: 'Bullish', bear: 'Bearish', neutral: 'Mixed', warn: 'Warning' },
      mainInflow: 'Net inflow', inflowBoards: 'boards with inflow',
      heat: { title: 'Sector heat', hint: 'Colour = move, label = board leader' },
      medianBoard: 'Median board move', mainInflowTotal: 'Total net inflow',
      breadth: { title: 'Breadth', ratio: 'Advancing share' },
      flow: { title: 'Main-force flow', hint: 'Industry net inflow / outflow' },
      leaders: { gainers: 'Top gainers', inflow: 'Top net inflow', hint: 'Whole A-share market, ST and new listings removed' },
      attribution: { title: 'Why it moved', hint: 'Derived from today\'s metrics, not a forecast' },
      pool: { title: 'Limit-up ladder', hint: 'Count by consecutive boards' },
      concepts: { title: 'Leading themes', hint: 'Top concept boards' },
      klines: { title: 'Candles', hint: 'MA5 / MA20 + volume' },
      sentiment: { title: 'Sentiment', hint: 'Fear & Greed / liquidity' },
      dominance: 'BTC dominance', totalMcap: 'Market cap', stable: 'Stablecoin supply', chainTvl: 'DeFi TVL',
      cryptoBreadthHint: 'Advancing', pairs: 'pairs', medianChange: 'Median move', volume24h: '24h volume',
      movers: { gainers: 'Gainers', losers: 'Losers', volume: 'Top volume', hint: '24h, ≥ $20M turnover, stables / wrapped / leveraged ETFs removed', volHint: 'Largest turnover pairs' },
      top: { title: 'Market cap top 20', hint: 'Ranked by circulating market cap — the crypto leaders; the bar is each coin\'s share of the listed total', mcap: 'Market cap', share: 'Share' },
      equity: {
        sources: 'Binance TRADIFI perps · funding / OI / long-short',
        contracts: 'contracts',
        compositeTitle: 'Perp composite index',
        compositeHint: 'Equal-weight 14 core US perps against SPY (last 96h)',
        indexLabel: 'Composite', benchLabel: 'SPY', relStrength: 'Rel. strength', members: 'Members', since: 'Window',
        leader: 'Best', laggard: 'Worst',
        sectorsTitle: 'Sector strength', sectorsHint: 'Median move per sector',
        watchTitle: 'Contracts', watchHint: 'Sorted by 24h turnover, click for forecast', search: 'Search',
        colName: 'Name', colPrice: 'Last', fundingShort: 'Funding APR',
        alertsTitle: 'Live monitor', alertsHint: 'Move · funding · basis · crowding · OI',
        alertKinds: { move: 'Price move', funding: 'Funding extreme', basis: 'Basis stretch', crowding: 'Crowded positioning', openInterest: 'OI shift' },
        detailTitle: 'Forecast', detailHint: 'Technicals plus perp flows',
        score: 'Score', scenario: { bull: 'Upside', base: 'Range', bear: 'Downside' },
        outlookTitle: 'Basket outlook', support: 'Support', resistance: 'Resistance',
        plan: { direction: 'Side', entry: 'Entry', stop: 'Stop', target1: 'Target 1', target2: 'Target 2', rr: 'R:R', size: 'Units per 10k', long: 'Long', short: 'Short', wait: 'Wait' },
        tech: 'Technicals', funding: 'Funding APR', premium: 'Basis', oiChange: 'OI 24h', longRatio: 'Long share',
        drivers: 'Drivers',
        driver: { emaTrend: 'Trend', rsi: 'RSI', momentum: 'Short momentum', momentumDay: 'Daily momentum', funding: 'Funding', basis: 'Basis', crowding: 'Crowding', openInterest: 'Open interest', meanReversion: 'Stretched', breadth: 'Breadth', sectorMedian: 'Median move' },
        session: { 'pre-market': 'Pre-market', regular: 'Regular', 'after-hours': 'After hours', closed: 'Closed', weekend: 'Weekend' },
        types: { US: 'US', HK: 'HK', KR: 'KR', CN: 'CN', PRE: 'Pre-IPO', CMD: 'Cmdty', FX: 'FX', CRYPTO: 'Perp' },
      },
      macro: {
        title: 'Global flows and events',
        hint: 'Risk assets versus havens today, plus the event risk of the coming days',
        window: 'Event window',
        events: 'Calendar',
        high: 'High impact',
        noEvents: 'No high-impact events in the window; flows and technicals dominate.',
        attack: 'Offensive sectors',
        defense: 'Defensive sectors',
        tone: { bull: 'Bullish', bear: 'Bearish', neutral: 'Neutral' },
      },
      'signal.breadth': '{{up}} advancing vs {{down}} declining, {{value}}% advancing — the base rate for making money today; below 35% most single names get hard.',
      'signal.indexMove': 'Indices average {{value}}%, with SSE {{sse}}% and ChiNext {{chinext}}%. The growth/value split shows whether money is defending or attacking.',
      'signal.limitPool': '{{up}} limit-ups against {{down}} limit-downs. The ratio is the acceleration of short-term sentiment.',
      'signal.sectorRotation': 'Leading {{lead}}; lagging {{lag}}. Rotation shows where money is concentrating or leaving.',
      'signal.mainFlow': 'Industries took in {{total}} (100M CNY net), with {{positive}}/{{count}} boards positive. Wider outflows leave rebounds without bids.',
      'signal.style': 'CSI300 {{large}}% vs CSI1000 {{small}}%. Size is the first screen for stock selection today.',
      'signal.leaderPulse': 'Leader {{name}} {{pct}}% in {{sector}}. Leader height sets the follow-through room for the sector.',
      'signal.cryptoBreadth': '{{upRatio}}% of {{universe}} liquid USDT pairs are up, median {{medianPct}}%. Breadth beats BTC price as a risk-appetite read.',
      'signal.btcLead': 'BTC {{btc}}% versus {{alt}}% median ex-BTC/ETH. That gap is the preference for majors over alts.',
      'signal.sentiment': 'Fear & Greed at {{value}} ({{label}}). At extremes, contrarian reads beat chasing.',
      'signal.stableSupply': 'Stablecoin supply {{total}}B USD, {{week}}B over the week. Net issuance is the cleanest fresh-liquidity clue.',
      'signal.dominance': 'BTC dominance {{btc}}%, ETH {{eth}}%, 24h market cap {{mcapChange}}%. Rising dominance means money crowding into majors.',
    }

    return {
      inject: ['slots', 'locale'],
      // Exposed so the bundled cockpit (scripts/bundle-client.mjs) can compose
      // both panels side-by-side. Not used by this package's own slot mounts.
      panel: MarketRadarPanel,
      apply(ctx) {
        if (runtime.timer) clearInterval(runtime.timer)
        if (runtime.updateTimer) clearInterval(runtime.updateTimer)
        try {
        ctx.locale.register(NS, { zh: flattenKeys(ZH), en: flattenKeys(EN) })
      } catch (error) {
        // A stale duplicate install may already own this namespace. Mounting the
        // panel still beats dying here — the user would otherwise see no sidebar.
        console.warn(`[${NS}] locale namespace taken, mounting without it`, error)
      }
        const t = ctx.locale.bind(NS)

        // One poller feeds the panel and the sidebar tail. It re-arms itself so a
        // cadence change lands without a reload, and rounds never overlap.
        const round = () => {
          try {
            if (document.hidden) return
          } catch {
            /* no document: keep polling */
          }
          void loadMarket('cn')
          const current = store.get()
          if (current.crypto) void loadMarket('crypto')
          // Perp monitoring only runs while the equity tab has been opened once.
          if (current.equity) {
            void loadEquity()
            void loadMacro()
            if (current.detail) void loadDetail(current.detailKey, current.detailInterval)
          }
        }
        const arm = () => {
          if (runtime.timer) clearTimeout(runtime.timer)
          const prefsNow = readPrefs()
          const pref = Number(prefsNow.pollMs ?? 0)
          const wait = Number.isFinite(pref) && pref > 0 ? pref : (prefsNow.sessionRunning ? 5000 : 30000)
          runtime.timer = setTimeout(() => {
            round()
            arm()
          }, wait)
        }
        try {
          window.addEventListener('d01-suite:prefs', arm)
        } catch { /* no window */ }
        arm()
        void loadMarket('cn')
        // Version checks are cheap but pointless every 30s: once now, then hourly.
        void loadUpdate()
        runtime.updateTimer = setInterval(() => { void loadUpdate() }, 3600000)

        // The cockpit is the single sidebar entry; this package only contributes
        // its main-view panel, which the cockpit mounts directly as a sub-panel.
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          priority: -1,
          locale: NS,
          inject: () => ({ t, locale: detectLocale() }),
        }, MarketRadarPanel))
      },
    }
  },
})
