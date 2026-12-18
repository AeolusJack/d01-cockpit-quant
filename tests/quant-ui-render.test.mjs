/**
 * Render harness for the D-01 quant panel (task-51).
 *
 * The quant panel had no render harness before (see yuanxi-pool-ui.test.mjs).
 * This file mounts the real `packages/d01-quant/client.js` Panel with a tiny
 * hooks-compatible React stand-in, a fake host (window/document/localStorage),
 * a controllable fake clock/timer queue and a scripted fetch, so the run
 * controls and the live decision-chain card can be exercised as rendered UI
 * (not just source regexes).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const quantSource = readFileSync(join(root, 'packages', 'd01-quant', 'client.js'), 'utf8')

let cachedQuantFactory = null
function quantFactory() {
  if (cachedQuantFactory) return cachedQuantFactory
  cachedQuantFactory = new Function(
    'window', 'document', 'localStorage', 'navigator', 'fetch', 'setInterval', 'clearInterval',
    'setTimeout', 'clearTimeout', 'ResizeObserver', 'CustomEvent', 'Date', 'Event', 'console',
    quantSource,
  )
  return cachedQuantFactory
}

const BASE_NOW = Date.UTC(2026, 11, 18, 12, 0, 0) // 2026-12-18 12:00:00Z
const STARTED_AT = '2026-12-18T10:30:00.000Z' // 1.5h before BASE_NOW

const iso = ms => new Date(ms).toISOString()
const jsonResponse = (status, payload) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: status === 200 ? 'OK' : 'Not Found',
  json: async () => payload,
})

function uSession(over = {}) {
  return {
    status: 'running', runId: 'run-ui-1', startedAt: STARTED_AT, label: 'run-ui-1',
    baselineEquity: 100000, goals: { profitPct: 3, lossPct: 2, hours: 24, maxTrades: 99999 },
    extreme: false, trades: 0, opens: 2, ...over,
  }
}

function uSnapshot(nowMs = BASE_NOW, over = {}) {
  const session = uSession(over.session)
  return {
    ok: true, ts: nowMs, asOf: iso(nowMs), serverNow: iso(nowMs),
    session,
    progress: {
      startedAt: session.startedAt, asOf: iso(nowMs), serverNow: iso(nowMs),
      elapsedHours: 1.46, changePct: 0.12, trades: 0, opens: 2, inherited: 0, positionsCount: 2,
      progressToProfit: 4, progressToLoss: 0, ...over.progress,
    },
    stats: {
      equity: 100120, pnl: 120, openPositions: [
        { key: 'BTCUSDT', label: 'BTC/USDT', side: 'long', qty: 0.01, entry: 100000, price: 100120, notional: 1001 },
        { key: 'ETHUSDT', label: 'ETH/USDT', side: 'short', qty: 0.1, entry: 3000, price: 2990, notional: 299 },
      ], curve: [], winRate: null, maxDrawdownPct: 0.5, ...over.stats,
    },
    venue: { live: false, shadow: false, paper: true, ...over.venue },
    reconcile: null, frozen: false, orders: [], execution: [], ...over,
  }
}

function createQuantHarness(options = {}) {
  const rt = { hooks: new Map(), pending: [], scheduled: false, rendering: false, errors: [] }
  let rootElement = null
  let rootTree = null
  let Component = null
  let componentProps = null
  let snapshotPayload = typeof options.snapshot === 'function' ? options.snapshot : () => (options.snapshot ?? uSnapshot(BASE_NOW))
  let tracePayload = options.trace ?? null
  let traceHolds = []
  const requests = []
  let now = BASE_NOW
  const timers = []

  class FakeDate extends Date {
    constructor(...args) { if (args.length === 0) super(now); else super(...args) }
    static now() { return now }
  }
  const fakeSetTimeout = (fn, ms) => {
    const entry = { id: timers.length + 1, fn, ms: Number(ms) || 0, due: now + (Number(ms) || 0), kind: 'timeout', cleared: false }
    timers.push(entry)
    return entry
  }
  const fakeClearTimeout = (entry) => { if (entry) entry.cleared = true }
  const fakeSetInterval = (fn, ms) => {
    const entry = { id: timers.length + 1, fn, ms: Number(ms) || 0, due: now + (Number(ms) || 0), kind: 'interval', cleared: false }
    timers.push(entry)
    return entry
  }
  const fakeClearInterval = (entry) => { if (entry) entry.cleared = true }

  // --- fake host ------------------------------------------------------------
  const listeners = new Map()
  const docListeners = new Map()
  const win = {
    innerWidth: 1280, location: { href: 'http://localhost/', origin: 'http://localhost' },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
    dispatchEvent(event) { for (const fn of listeners.get(event.type) ?? []) { try { fn(event) } catch { /* ignore */ } } return true },
    __ModuleLoader__: { load(def) { loadedDef = def } },
  }
  win.window = win
  let loadedDef = null
  const storage = new Map([['d01-suite.prefs', JSON.stringify({ pollMs: 0 })]])
  const localStorageObj = {
    getItem(k) { return storage.has(k) ? storage.get(k) : null },
    setItem(k, v) { storage.set(k, String(v)) },
    removeItem(k) { storage.delete(k) },
  }
  const documentObj = {
    hidden: false,
    addEventListener(type, fn) { if (!docListeners.has(type)) docListeners.set(type, new Set()); docListeners.get(type).add(fn) },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn) },
    dispatchEvent(event) { for (const fn of docListeners.get(event.type) ?? []) { try { fn(event) } catch { /* ignore */ } } return true },
    createElement() { return { style: {}, click() {}, remove() {}, setAttribute() {}, appendChild() {} } },
    body: { appendChild() {}, removeChild() {} },
    querySelector() { return null }, querySelectorAll() { return [] }, getElementById() { return null },
  }
  class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
  class FakeCustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } }
  const navigatorObj = { language: 'zh-CN', clipboard: { writeText: async () => {} } }

  async function fakeFetch(input, init = {}) {
    const url = String(input)
    const method = String(init.method ?? 'GET').toUpperCase()
    requests.push({ url, method, at: now })
    if (url.startsWith('/d01/api/snapshot')) {
      const hold = snapshotHolds.shift()
      if (hold) return hold.promise
      const snap = typeof snapshotPayload === 'function' ? snapshotPayload(now) : snapshotPayload
      return jsonResponse(200, snap)
    }
    if (url === '/d01/api/execution?limit=30') return jsonResponse(200, { ok: true, venue: { live: false, shadow: false, paper: true, venue: 'paper' }, events: [] })
    if (url.startsWith('/d01/api/execution')) return jsonResponse(200, { ok: true, events: [] })
    if (url === '/d01/api/notify') return jsonResponse(200, { ok: true, items: [] })
    if (url.startsWith('/d01/api/archive')) return jsonResponse(200, { ok: true, sessions: [], total: 0 })
    if (url.startsWith('/d01/api/capital')) return jsonResponse(200, { ok: true, equity: 100000, available: 100000, currency: 'USDT' })
    if (url.startsWith('/d01/api/defaults')) return jsonResponse(200, { ok: true, suggested: { profitPct: 3, lossPct: 2, hours: 24, trades: 40 }, startGoals: { profitPct: 3, lossPct: 2, hours: 24, trades: 40 } })
    if (url.startsWith('/d01/api/brain/audits')) return jsonResponse(200, { ok: true, audits: [] })
    if (url.startsWith('/d01/api/catalog')) return jsonResponse(200, { ok: true, keys: [], instruments: [] })
    if (url.startsWith('/d01/api/live/account')) return jsonResponse(200, { ok: true, paper: true, equity: 100000, available: 100000, positions: [] })
    if (url.startsWith('/d01/api/config')) return jsonResponse(200, { ok: true, config: {} })
    if (url.startsWith('/d01/api/start')) return jsonResponse(200, { ok: true, session: uSession({ startedAt: iso(now) }) })
    if (url.startsWith('/d01/api/stop')) return jsonResponse(200, { ok: true, session: uSession({ status: 'stopped', startedAt: STARTED_AT }) })
    if (url.startsWith('/d01/api/mode')) return jsonResponse(200, { ok: true })
    if (url.startsWith('/d01/api/yuanxi/decision-trace')) {
      const hold = traceHolds.shift()
      if (hold) return hold.promise
      return jsonResponse(200, tracePayload ?? { ok: false, error: 'no trace' })
    }
    if (url.startsWith('/market-radar/api/')) return jsonResponse(200, { ok: true })
    return jsonResponse(200, { ok: true })
  }
  const snapshotHolds = []
  function holdNextSnapshot() {
    let resolve
    const promise = new Promise((r) => { resolve = r })
    snapshotHolds.push({ promise, resolve })
    const entry = { promise, resolve: (payload) => resolve(jsonResponse(200, payload)) }
    snapshotHolds[snapshotHolds.length - 1] = entry
    return entry
  }
  function holdNextTrace() {
    let resolve
    const promise = new Promise((r) => { resolve = r })
    const entry = { promise, resolve: (payload) => resolve(jsonResponse(200, payload)) }
    traceHolds.push(entry)
    return entry
  }

  // --- tiny hooks-compatible React -----------------------------------------
  function createElement(type, props, ...children) {
    const flat = children.flat(Infinity).filter((c) => c != null && c !== false && c !== true)
    return { type, props: { ...(props ?? {}), children: flat.length === 1 ? flat[0] : flat }, children: flat }
  }
  let currentHookPath = ''
  let currentHookIndex = 0
  let currentHooks = null
  function schedule() {
    if (rt.scheduled) return
    rt.scheduled = true
    queueMicrotask(() => {
      rt.scheduled = false
      if (!rt.rendering) render()
    })
  }
  function stateHook(initial) {
    const i = currentHookIndex++
    if (!(i in currentHooks)) currentHooks[i] = { value: typeof initial === 'function' ? initial() : initial }
    const entry = currentHooks[i]
    const set = (next) => {
      const value = typeof next === 'function' ? next(entry.value) : next
      if (Object.is(entry.value, value)) return
      entry.value = value
      schedule()
    }
    return [entry.value, set]
  }
  function effectHook(fn, deps) {
    const i = currentHookIndex++
    const prev = currentHooks[i]
    const changed = !prev || !deps || deps.length !== (prev.deps?.length ?? -1) || deps.some((d, k) => !Object.is(d, prev.deps[k]))
    if (!changed) return
    const entry = { deps: deps ?? null, cleanup: prev?.cleanup, fn }
    currentHooks[i] = entry
    rt.pending.push(entry)
  }
  function refHook(initial) {
    const i = currentHookIndex++
    if (!(i in currentHooks)) currentHooks[i] = { current: initial }
    return currentHooks[i]
  }
  function memoHook(factory, deps) {
    const i = currentHookIndex++
    const prev = currentHooks[i]
    const changed = !prev || !deps || deps.length !== (prev.deps?.length ?? -1) || deps.some((d, k) => !Object.is(d, prev.deps[k]))
    if (changed) currentHooks[i] = { deps: deps ?? null, value: factory() }
    return currentHooks[i].value
  }
  function callbackHook(fn, deps) { return memoHook(() => fn, deps) }
  function externalStoreHook(subscribe, getSnapshot) {
    const i = currentHookIndex++
    if (!(i in currentHooks)) {
      const entry = { subscribed: true }
      currentHooks[i] = entry
      try { entry.unsubscribe = subscribe(() => schedule()) } catch { /* ignore */ }
    }
    return getSnapshot()
  }
  const Fragment = Symbol.for('quant.fragment')
  const fakeReact = {
    createElement, Fragment,
    useState: stateHook, useEffect: effectHook, useRef: refHook, useMemo: memoHook,
    useCallback: callbackHook, useSyncExternalStore: externalStoreHook,
    Component: class Component { constructor(props) { this.props = props; this.state = {} } setState() {} },
  }

  function renderNode(node, path) {
    if (node == null || node === false || node === true) return null
    if (Array.isArray(node)) return node.map((child, i) => renderNode(child, `${path}.${i}`))
    if (typeof node === 'string' || typeof node === 'number') return node
    if (node.type === Fragment) return node.children.map((child, i) => renderNode(child, `${path}.f${i}`))
    if (typeof node.type === 'function') return renderComponent(node, path)
    return { type: node.type, props: node.props, children: node.children.map((child, i) => renderNode(child, `${path}.${i}`)) }
  }
  function renderComponent(node, path) {
    const compPath = `${path}:${node.type.name || 'fn'}`
    const prevPath = currentHookPath
    const prevIndex = currentHookIndex
    const prevHooks = currentHooks
    if (!rt.hooks.has(compPath)) rt.hooks.set(compPath, [])
    currentHookPath = compPath
    currentHookIndex = 0
    currentHooks = rt.hooks.get(compPath)
    let output
    try {
      output = node.type(node.props)
    } finally {
      currentHookPath = prevPath
      currentHookIndex = prevIndex
      currentHooks = prevHooks
    }
    return renderNode(output, `${compPath}/out`)
  }
  function render() {
    if (!Component) return
    rt.rendering = true
    try {
      for (let pass = 0; pass < 12; pass++) {
        rt.pending = []
        rootTree = renderNode(createElement(Component, componentProps), 'root')
        const effects = rt.pending
        rt.pending = []
        for (const eff of effects) {
          try {
            if (typeof eff.cleanup === 'function') eff.cleanup()
            const cleanup = eff.fn()
            if (typeof cleanup === 'function') eff.cleanup = cleanup
          } catch (error) { rt.errors.push(error) }
        }
        if (!rt.scheduled) break
        rt.scheduled = false
      }
    } catch (error) {
      rt.errors.push(error)
      throw error
    } finally { rt.rendering = false }
  }
  async function settle(rounds = 20) {
    for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  function walk(node, visit) {
    if (node == null || node === false || node === true) return
    if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
    if (typeof node === 'string' || typeof node === 'number') { visit({ text: String(node) }); return }
    visit({ node })
    for (const child of node.children ?? []) walk(child, visit)
  }
  function textOf(node) {
    const bits = []
    walk(node, (item) => { if (item.text != null) bits.push(item.text) })
    return bits.join('')
  }
  function elementsOf(type) {
    const out = []
    walk(rootTree, (item) => { if (item.node && item.node.type === type) out.push(item.node) })
    return out
  }
  function elementsIn(node, type) {
    const out = []
    walk(node, (item) => { if (item.node && item.node.type === type) out.push(item.node) })
    return out
  }

  // --- boot the real quant module -------------------------------------------
  const documentObjForApply = documentObj
  quantFactory()(win, documentObjForApply, localStorageObj, navigatorObj, fakeFetch,
    fakeSetInterval, fakeClearInterval, fakeSetTimeout, fakeClearTimeout,
    FakeResizeObserver, FakeCustomEvent, FakeDate, Event, console)
  assert.ok(loadedDef && typeof loadedDef.factory === 'function', 'quant module did not call __ModuleLoader__.load')
  const plugin = loadedDef.factory((name) => {
    if (name === 'react') return fakeReact
    throw new Error(`unexpected require(${name})`)
  })
  const dicts = {}
  const locale = {
    register(ns, d) { dicts[ns] = d },
    bind(ns) {
      return (key, params) => {
        const raw = dicts[ns]?.zh?.[key] ?? dicts[ns]?.en?.[key] ?? key
        if (params && typeof params === 'object') return String(raw).replace(/\{(\w+)\}/g, (all, name) => (params[name] != null ? String(params[name]) : all))
        return raw
      }
    },
  }
  const slots = {
    register(meta, component) {
      if (meta?.name === 'main' && meta?.key === 'd01-quant') { Component = component; componentMeta = meta }
      return () => {}
    },
    inject(name, cb) { try { cb() } catch (error) { rt.errors.push(error) } return () => {} },
  }
  let componentMeta = null
  const ctx = {
    locale, slots,
    inject(deps, cb) { try { cb({ slots, locale, layout: {} }) } catch (error) { rt.errors.push(error) } },
    effect(fn) { try { fn() } catch (error) { rt.errors.push(error) } },
  }
  plugin.apply(ctx)
  assert.ok(Component && componentMeta, 'quant panel was not registered on the main slot')
  componentProps = componentMeta.inject()

  async function boot() {
    await settle(30)
    render()
    await settle()
  }
  async function advance(ms) {
    const target = now + ms
    let guard = 0
    for (;;) {
      const due = timers.filter((t) => !t.cleared && t.due <= target).sort((a, b) => a.due - b.due || a.id - b.id)[0]
      if (!due || guard++ > 200) break
      now = due.due
      if (due.kind === 'interval') due.due = now + Math.max(1, due.ms)
      else due.cleared = true
      try { due.fn() } catch (error) { rt.errors.push(error) }
      await settle(6)
    }
    now = target
    await settle()
  }
  async function refresh() {
    const btn = buttons().find((b) => textOf(b) === (dicts['d01-suite-quant']?.zh?.['panel.refresh'] ?? '刷新'))
    assert.ok(btn, 'refresh button not found')
    await btn.props.onClick({ preventDefault() {}, stopPropagation() {} })
    await settle()
  }
  function buttons() { return elementsOf('button') }

  return {
    rt, boot, settle, advance, refresh, buttons, elementsOf, elementsIn, textOf, requests, timers,
    pageText: () => textOf(rootTree),
    setSnapshot(payload) { snapshotPayload = typeof payload === 'function' ? payload : () => payload },
    setTrace(payload) { tracePayload = payload },
    holdNextSnapshot,
    snapshotRequests: () => requests.filter((r) => r.url.startsWith('/d01/api/snapshot')),
    tickRequests: () => requests.filter((r) => r.url.startsWith('/d01/api/snapshot') && /[?&]tick=1/.test(r.url)),
    advanceNow(ms) { now += ms },
    get now() { return now },
  }
}

test('量化运行控制（渲染）：占位符插值 + 帮助符不混入数值行 + 指标网格/等宽右对齐', async () => {
  const app = createQuantHarness({ snapshot: uSnapshot(BASE_NOW) })
  await app.boot()
  assert.deepEqual(app.rt.errors, [], `render errors:\n${app.rt.errors.map((e) => e?.stack ?? String(e)).join('\n')}`)
  const text = app.pageText()
  assert.ok(text.includes('运行控制'), 'run card title rendered')
  assert.ok(text.includes('目标 止盈 3% · 止损 2% · 周期 24h'), 'goalLine placeholders interpolated with single braces')
  assert.ok(!text.includes('{{profit}}') && !text.includes('{profit}'), 'no raw goalLine placeholder')
  assert.ok(!text.includes('{{loss}}') && !text.includes('{{hours}}'), 'no raw double-brace placeholders')
  assert.ok(text.includes('已平仓（含手动）'), 'closed label states it includes manual closes')

  const cells = app.elementsOf('div').filter((el) => el.props['data-run-metric'])
  assert.deepEqual(cells.map((c) => c.props['data-run-metric']), ['elapsed', 'trades', 'opens', 'positions', 'cumPnl'], 'metric grid cells')
  const grid = app.elementsOf('div').find((el) => el.props['data-run-metrics'] === 'true')
  assert.ok(grid, 'data-run-metrics grid present')
  assert.ok(String(grid.props.style.gridTemplateColumns).includes('repeat(auto-fit'), 'metrics use responsive auto-fit grid')
  for (const cell of cells) {
    const key = cell.props['data-run-metric']
    const valueRow = app.elementsOf('div').find((el) => el.props['data-run-metric-value'] === key)
    assert.ok(valueRow, `value row for ${key}`)
    assert.ok(!app.textOf(valueRow).includes('?'), `${key} value row must not contain the help '?'`)
    assert.equal(valueRow.props.style.textAlign, 'right', `${key} value is right-aligned`)
    assert.equal(valueRow.props.style.fontVariantNumeric, 'tabular-nums', `${key} value uses tabular numerals`)
    const labelRow = cell.children[0]
    assert.ok(app.elementsIn(labelRow, 'span').some((el) => el.props.role === 'note'), `${key} help icon lives in the label row`)
  }
  const tradesValue = app.elementsOf('div').find((el) => el.props['data-run-metric-value'] === 'trades')
  assert.equal(app.textOf(tradesValue), '0 / 99,999', 'maxTrades 99999 is formatted 0 / 99,999')
  assert.equal(app.textOf(app.elementsOf('div').find((el) => el.props['data-run-metric-value'] === 'opens')), '2', 'opens shown')
  assert.equal(app.textOf(app.elementsOf('div').find((el) => el.props['data-run-metric-value'] === 'positions')), '2', 'positions count shown')
  assert.ok(app.pageText().includes('本轮权益'), 'equity label present')
  assert.equal(app.textOf(app.elementsOf('span').find((el) => el.props['data-run-equity'] === 'true')), '100,120', 'equity uses latest snapshot')
  assert.ok(app.textOf(app.elementsOf('span').find((el) => el.props['data-run-pnl'] === 'true')).includes('+120.00'), 'run P&L shown')
  assert.ok(/更新于 \d{2}:\d{2}:\d{2}/.test(app.pageText()), 'updated-at clock shown')
})

test('量化运行控制（渲染）：elapsed 每秒实时、5s 无 tick 轮询、手动平仓后 trades/positions 更新、旧响应丢弃', async () => {
  const live = { trades: 0, opens: 2, positionsCount: 2, openPositionsCount: 2, equity: 100120 }
  const app = createQuantHarness({
    snapshot: (nowMs) => {
      const s = uSnapshot(nowMs, { session: uSession({ startedAt: STARTED_AT, trades: live.trades, opens: live.opens }) })
      s.progress.trades = live.trades
      s.progress.positionsCount = live.positionsCount
      s.stats.equity = live.equity
      s.stats.openPositions = s.stats.openPositions.slice(0, live.openPositionsCount)
      return s
    },
  })
  await app.boot()
  assert.deepEqual(app.rt.errors, [], `render errors:\n${app.rt.errors.map((e) => e?.stack ?? String(e)).join('\n')}`)
  const val = (key) => app.textOf(app.elementsOf('div').find((el) => el.props['data-run-metric-value'] === key))
  assert.equal(val('elapsed'), '1h 30m 00s / 24h', 'elapsed starts from session.startedAt (not the stale progress.elapsedHours=1.46)')
  assert.equal(val('trades'), '0 / 99,999')
  assert.equal(val('positions'), '2')
  assert.equal(app.snapshotRequests().length, 1, 'initial snapshot load')

  // The 1s local clock advances elapsed without any snapshot fetch.
  await app.advance(1000)
  assert.equal(val('elapsed'), '1h 30m 01s / 24h', 'elapsed ticks every second')
  assert.equal(app.snapshotRequests().length, 1, 'no snapshot fetch for the 1s clock')

  // 5s poll reads /snapshot (no ?tick=1); background refresh never drives an engine tick.
  await app.advance(4000)
  assert.equal(app.snapshotRequests().length, 2, '5s poll fetched a snapshot')
  assert.equal(app.tickRequests().length, 0, '5s poll does not pass tick=1')
  assert.equal(val('elapsed'), '1h 30m 05s / 24h')
  const updatedEl = () => app.elementsOf('span').find((el) => el.props['data-run-updated'] === 'true')
  const updatedBefore = app.textOf(updatedEl())
  assert.ok(/更新于 \d{2}:\d{2}:\d{2}/.test(updatedBefore), 'updated clock shown')

  // Manual close: backend now reports trades=1 (includes manual close), positionsCount=1; opens stays 2.
  live.trades = 1
  live.positionsCount = 1
  live.openPositionsCount = 1
  await app.advance(5000)
  assert.equal(val('trades'), '1 / 99,999', 'manual close increments closed trades')
  assert.equal(val('opens'), '2', 'opens stays 2')
  assert.equal(val('positions'), '1', 'positions drops to 1')
  assert.notEqual(app.textOf(updatedEl()), updatedBefore, 'updated-at advances with a fresh snapshot')

  // Out-of-order responses: an older held poll must not overwrite a newer manual refresh.
  const heldOld = app.holdNextSnapshot()
  await app.advance(5000) // poll request -> held
  const heldNew = app.holdNextSnapshot()
  await app.refresh() // manual refresh -> held (tick=1 allowed only for explicit refresh)
  const newer = uSnapshot(BASE_NOW + 20000, { session: uSession({ startedAt: STARTED_AT, trades: 2, opens: 2 }) })
  newer.progress.trades = 2
  newer.progress.positionsCount = 1
  newer.stats.equity = 100250
  newer.stats.openPositions = newer.stats.openPositions.slice(0, 1)
  heldNew.resolve(newer)
  await app.settle()
  assert.equal(app.textOf(app.elementsOf('span').find((el) => el.props['data-run-equity'] === 'true')), '100,250', 'newer response applied')
  assert.equal(val('trades'), '2 / 99,999', 'newer trades applied')
  const older = uSnapshot(BASE_NOW + 12000, { session: uSession({ startedAt: STARTED_AT, trades: 1, opens: 2 }) })
  older.stats.equity = 111111
  older.progress.trades = 1
  older.progress.positionsCount = 2
  heldOld.resolve(older)
  await app.settle()
  assert.equal(app.textOf(app.elementsOf('span').find((el) => el.props['data-run-equity'] === 'true')), '100,250', 'stale older response discarded')
  assert.equal(val('trades'), '2 / 99,999', 'stale trades not applied')
  assert.deepEqual(app.rt.errors, [])
})

test('量化运行控制（渲染）：mode 切换 / 停止 / 启动后立即刷新 snapshot，空闲不 5s 轮询', async () => {
  let snapshot = uSnapshot(BASE_NOW)
  const app = createQuantHarness({ snapshot: () => snapshot })
  await app.boot()
  assert.deepEqual(app.rt.errors, [], `render errors:\n${app.rt.errors.map((e) => e?.stack ?? String(e)).join('\n')}`)

  // mode switch (paper -> live chip): /mode then immediate snapshot fetch.
  let before = app.snapshotRequests().length
  const liveChip = app.buttons().find((b) => app.textOf(b) === '实盘')
  assert.ok(liveChip, 'venue chip present')
  await liveChip.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assert.ok(app.requests.some((r) => r.url === '/d01/api/mode?set=live'), 'mode request sent')
  assert.ok(app.snapshotRequests().length > before, 'snapshot refreshed immediately after mode switch')

  // Stop: two-step confirm; /stop then immediate snapshot fetch.
  before = app.snapshotRequests().length
  const stopBtn = app.buttons().find((b) => app.textOf(b) === '停止')
  assert.ok(stopBtn, 'stop button')
  await stopBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  snapshot = uSnapshot(BASE_NOW + 1000, { session: uSession({ status: 'stopped', startedAt: STARTED_AT, trades: 0, opens: 2 }) })
  const confirmBtn = app.buttons().find((b) => app.textOf(b) === '确认停止')
  assert.ok(confirmBtn, 'confirm-stop button')
  await confirmBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assert.ok(app.requests.some((r) => r.url.startsWith('/d01/api/stop?reason=manual')), 'stop request sent')
  assert.ok(app.snapshotRequests().length > before, 'snapshot refreshed immediately after stop')
  assert.ok(app.pageText().includes('启动量化'), 'idle controls return after stop')
  const afterStop = app.snapshotRequests().length
  await app.advance(5000)
  assert.equal(app.snapshotRequests().length, afterStop, 'idle session does not poll every 5s')

  // Start: /start then immediate snapshot fetch (+ a one-off tick kick); UI becomes running without reload.
  snapshot = uSnapshot(BASE_NOW + 7000, { session: uSession({ startedAt: iso(BASE_NOW + 5000), trades: 0, opens: 0 }) })
  snapshot.progress = { ...snapshot.progress, startedAt: iso(BASE_NOW + 5000), trades: 0, opens: 0, positionsCount: 0 }
  const startBtn = app.buttons().find((b) => app.textOf(b) === '启动量化')
  assert.ok(startBtn, 'start button')
  const beforeStart = app.snapshotRequests().length
  await startBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assert.ok(app.requests.some((r) => r.url.startsWith('/d01/api/start?')), 'start request sent')
  assert.ok(app.snapshotRequests().length > beforeStart + 1, 'snapshot refreshed immediately after start (fast snapshot + tick kick)')
  assert.ok(app.pageText().includes('运行中'), 'UI becomes running after start')
  assert.ok(app.pageText().includes('已平仓（含手动）'), 'running metrics shown after start')
  assert.deepEqual(app.rt.errors, [])
})

test('量化运行控制（渲染）：稀疏 snapshot（无 progress/stats）不出现 undefined/NaN；已运行用 session.startedAt 兜底', async () => {
  const sparse = {
    ok: true, ts: BASE_NOW, asOf: iso(BASE_NOW), serverNow: iso(BASE_NOW),
    session: uSession({ startedAt: STARTED_AT, trades: 0, opens: 2, baselineEquity: 100000 }),
    venue: { live: false, shadow: false, paper: true },
  }
  const app = createQuantHarness({ snapshot: sparse })
  await app.boot()
  assert.deepEqual(app.rt.errors, [], `render errors:\n${app.rt.errors.map((e) => e?.stack ?? String(e)).join('\n')}`)
  const val = (key) => app.textOf(app.elementsOf('div').find((el) => el.props['data-run-metric-value'] === key))
  assert.equal(val('elapsed'), '1h 30m 00s / 24h', 'elapsed falls back to session.startedAt when progress is missing')
  assert.equal(val('trades'), '0 / 99,999')
  assert.equal(val('opens'), '2')
  const pageText = app.pageText()
  assert.ok(!pageText.includes('undefined'), 'page must not render raw undefined')
  assert.ok(!pageText.includes('NaN'), 'page must not render raw NaN')
})

test('策略轨迹（静态）：默认只渲染最近 50 条 + 汇总，不全量铺满；可展开全部', () => {
  assert.match(quantSource, /const TRACE_LIMIT = 50/, 'strategy trajectory render cap')
  assert.match(quantSource, /const visible = showAll \? sorted : sorted\.slice\(0, TRACE_LIMIT\)/, 'default visible is the latest 50')
  assert.match(quantSource, /visible\.map\(trace =>/, 'renders only visible traces')
  assert.ok(!/sorted\.map\(trace =>/.test(quantSource), 'must not map all sorted traces into the list')
  assert.match(quantSource, /data-trajectory-summary/, 'summary with shown/total counts')
  assert.match(quantSource, /显示全部 \$\{list\.length\} 条/, 'explicit show-all control')
  // d01-quant/cockpit must not use market-radar's double-brace template placeholders outside its own helper.
  assert.ok(!/'\{\{[a-zA-Z_]+\}\}'/.test(quantSource), 'no double-brace placeholders left in quant dictionaries')
  const marketSource = readFileSync(join(root, 'packages', 'market-radar', 'client.js'), 'utf8')
  assert.ok(marketSource.includes('{{version}}'), 'market-radar keeps its own {{}} template system (untouched)')
})
