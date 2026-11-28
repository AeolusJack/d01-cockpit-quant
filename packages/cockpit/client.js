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
    const NARROW_PX = 760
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
      )
    }

    function Cockpit({ t, locale, marketT, quantT, marketPanel, quantPanel }) {
      const [view, setViewState] = useState(() => {
        const v = readPref().view
        return v === 'market' || v === 'quant' || v === 'cockpit' ? v : 'cockpit'
      })
      const [split, setSplit] = useState(() => {
        const s = Number(readPref().split)
        return s >= 28 && s <= 72 ? s : 60
      })
      const [status, setStatus] = useState(null)
      const [market, setMarket] = useState(null)
      const [dragging, setDragging] = useState(false)
      const [narrow, setNarrow] = useState(false)
      const bodyRef = useRef(null)
      const shellRef = useRef(null)

      const setView = (v) => { setViewState(v); writePref({ view: v }) }

      useEffect(() => {
        let alive = true
        const poll = () => {
          void readJson(`${QUANT_API}/snapshot`).then((snap) => {
            if (!alive) return
            const signals = (snap?.instruments ?? [])
              .filter((it) => it?.signal && it.signal.direction && it.signal.direction !== 'flat' && !it.signal.vetoed)
              .map((it) => ({ key: it.key, label: it.label ?? it.key, direction: it.signal.direction, conviction: it.signal.conviction ?? null }))
              .slice(0, 6)
            setStatus({
              running: snap?.session?.status === 'running',
              equity: snap?.stats?.equity ?? snap?.session?.baselineEquity ?? null,
              signals,
            })
          }).catch(() => {})
          void readJson(`${MARKET_API}/health`).then((mh) => {
            if (!alive) return
            const sources = Array.isArray(mh?.sources) ? mh.sources : []
            const stale = sources.filter((s) => s?.state === 'stale').length
            setMarket({ session: mh?.session, stale, total: sources.length })
          }).catch(() => {})
        }
        poll()
        const id = setInterval(poll, 15000)
        return () => { alive = false; clearInterval(id) }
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
        h('span', { style: { fontSize: 13, fontWeight: 650, color: INK } }, t('panel.name')),
        h('span', {
          style: {
            fontSize: 9.5, fontWeight: 600, padding: '2px 8px', borderRadius: 999,
            color: running ? UP : MUTED,
            background: running ? 'rgba(229,72,77,0.12)' : 'var(--dsw-alias-bg-layer-2)',
            border: `1px solid ${running ? UP : LINE}`,
          },
        }, running ? `● ${t('cockpit.running')}` : `○ ${t('cockpit.idle')}`),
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
          navChip('cockpit', t('cockpit.view.cockpit')),
          navChip('market', t('cockpit.view.market')),
          navChip('quant', t('cockpit.view.quant'))),
      )

      let body
      if (view === 'market') {
        body = h('div', { style: { flex: 1, minHeight: 0, height: '100%', overflow: 'hidden' } },
          h(marketPanel, { t: marketT, locale }))
      } else if (view === 'quant') {
        body = h('div', { style: { flex: 1, minHeight: 0, height: '100%', overflow: 'hidden' } },
          h(quantPanel, { t: quantT, locale }))
      } else if (narrow) {
        // 窄屏：上下分屏（复用 split 作纵向比例），标签页可切单屏。
        body = h('div', { style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
          h('div', { style: { flex: `${split}%`, minHeight: 0, overflow: 'hidden', borderBottom: `1px solid ${LINE}` } },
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

      return h('div', {
        ref: shellRef,
        style: { display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' },
      },
        header,
        signalStrip,
        body)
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

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 10,
          priority: -1,
          label: () => t('panel.name'),
          locale: NS,
        }, PanelIcon))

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
