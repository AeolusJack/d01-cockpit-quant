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
  let evolutionPayload = options.evolution ?? null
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
  const executionVenue = options.liveVenue === true
    ? { live: true, shadow: false, paper: false, venue: 'live' }
    : { live: false, shadow: false, paper: true, venue: 'paper' }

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
    if (url === '/d01/api/execution?limit=30') return jsonResponse(200, { ok: true, venue: executionVenue, events: [] })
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
    if (url.startsWith('/d01/api/memory/concept')) return jsonResponse(200, evolutionPayload ?? { ok: true, schema: 'd01.evolution.view.v2', concept: null, thirdPerson: null, rawLog: null })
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
    // Class components (e.g. the per-tab ViewErrorBoundary) are not hook
    // functions: instantiate them, render their current state/children. This
    // harness has no error replay, so the no-error branch is what matters here.
    if (node.type.prototype && node.type.prototype instanceof fakeReact.Component) {
      const inst = new node.type(node.props)
      if (!inst.state) inst.state = {}
      return renderNode(inst.render(), `${path}:${node.type.name || 'class'}`)
    }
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
    setEvolution(payload) { evolutionPayload = payload },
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

test('量化运行控制（渲染）：运行台 live-only（无模拟盘切换）/ 停止 / 启动后立即刷新 snapshot，空闲不 5s 轮询', async () => {
  let snapshot = uSnapshot(BASE_NOW)
  const app = createQuantHarness({ snapshot: () => snapshot })
  await app.boot()
  assert.deepEqual(app.rt.errors, [], `render errors:\n${app.rt.errors.map((e) => e?.stack ?? String(e)).join('\n')}`)

  // 1.0.111: 运行台 no longer offers a paper/live venue switch or paper data;
  // the paper shadow is owned by 自动训练.
  assert.ok(!app.buttons().some((b) => app.textOf(b) === '模拟盘'), 'no paper venue switch on 运行台')
  assert.ok(!app.buttons().some((b) => app.textOf(b) === '实盘'), 'no live venue switch chip either — 运行台 is live-only')
  assert.ok(app.pageText().includes('实盘 live · 运行台专属'), 'desk is explicitly live-only')
  let before = app.snapshotRequests().length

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

// ── task-58 B：paper + live 双轨渲染（schema 来自 task-54：snapshot.sessions/dual）────────────
const uDualPaperTrack = () => ({
  key: 'paper', active: true, running: true, primary: false, source: 'shadow', ledger: 'paper-parallel', equity: 100050, pnl: 50, opens: 3, trades: 1, closedTrades: 1, positionsCount: 1,
  startedAt: BASE_NOW - 2 * 3600000, endsAt: BASE_NOW + 22 * 3600000, goals: { hours: 24 }, maxTrades: 40,
  session: { status: 'running', runId: 'paper-1', baselineEquity: 100000, trades: 1, opens: 3, positionsCount: 1, goals: { hours: 24 } },
  progress: { elapsedHours: 2, trades: 1, opens: 3, positionsCount: 1 },
  stats: { equity: 100050, pnl: 50, openPositions: [{ key: 'AMZNUSDT' }] }, loop: { shared: true, running: true, liveState: 'running' }, note: 'paper shadow ledger',
})
const uDualLiveTrack = () => ({
  key: 'live', active: true, running: true, primary: true, source: 'primary', ledger: 'primary', equity: 5.98, pnl: -0.02, opens: 2, trades: 0, closedTrades: 0, positionsCount: 0,
  startedAt: BASE_NOW - 3600000, endsAt: BASE_NOW + 23 * 3600000, goals: { hours: 24 }, maxTrades: 99999,
  session: { status: 'running', runId: 'live-1', baselineEquity: 6, trades: 0, opens: 2, positionsCount: 0, goals: { hours: 24 } },
  progress: { elapsedHours: 1, trades: 0, opens: 2, positionsCount: 0 },
  stats: { equity: 5.98, pnl: -0.02, openPositions: [] }, loop: { shared: true, running: true, liveState: 'running' }, note: 'live primary ledger',
})
const uDualEnabled = () => ({ enabled: true, mode: 'live', primary: 'live', parallelPaper: true, liveReady: true, liveArmed: true, paperShadow: true, sharedLoop: true })
const uPaperOnlyDual = () => ({ enabled: false, mode: 'paper', primary: 'paper', parallelPaper: false, liveReady: false, liveArmed: false, paperShadow: false, sharedLoop: true })

test('1.0.111 IA 分离（渲染）：运行台只渲染实盘会话；模拟盘会话移到自动训练页签', async () => {
  const dualSnap = { ...uSnapshot(BASE_NOW), dual: uDualEnabled(), sessions: { paper: uDualPaperTrack(), live: uDualLiveTrack() } }
  const app = createQuantHarness({ snapshot: dualSnap })
  await app.boot()
  assert.deepEqual(app.rt.errors, [], `render errors:\n${app.rt.errors.map((e) => e?.stack ?? String(e)).join('\n')}`)
  // 运行台: live-only card, no paper track, no start-both / paper venue controls
  let scopes = app.elementsOf('div').filter((el) => el.props['data-session-scope'])
  assert.deepEqual(scopes.map((el) => el.props['data-session-scope']), ['live'], '运行台只渲染实盘会话')
  let tracks = app.elementsOf('div').filter((el) => el.props['data-session-track'])
  assert.deepEqual(tracks.map((el) => el.props['data-session-track']), ['live'], '运行台没有 paper track')
  assert.equal(tracks[0].props['data-session-track-running'], 'true')
  const liveCard = tracks[0]
  assert.ok(app.textOf(liveCard).includes('5.98'), 'live equity shown')
  assert.ok(app.textOf(liveCard).includes('live-1'), 'live runId shown')
  const deskText = app.pageText()
  assert.ok(!deskText.includes('100,050'), 'paper equity must not appear on 运行台')
  assert.ok(!deskText.includes('paper-parallel'), 'paper ledger must not appear on 运行台')
  assert.ok(!deskText.includes('paper-1'), 'paper runId must not appear on 运行台')
  assert.ok(!deskText.includes('双轨运行中'), 'no dual-running card on 运行台')
  assert.ok(!app.buttons().some((b) => b.props['data-start-both'] === 'true'), '运行台 no longer starts paper alongside live')
  assert.ok(!app.buttons().some((b) => app.textOf(b) === '模拟盘'), '运行台 no longer has a paper venue switch')

  // 自动训练: paper shadow card lives here; no live track
  const trainChip = app.buttons().find((b) => app.textOf(b) === '自动训练')
  assert.ok(trainChip, '自动训练 tab present')
  await trainChip.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assert.deepEqual(app.rt.errors, [])
  scopes = app.elementsOf('div').filter((el) => el.props['data-session-scope'])
  assert.deepEqual(scopes.map((el) => el.props['data-session-scope']), ['paper'], '自动训练只渲染 paper shadow 会话')
  tracks = app.elementsOf('div').filter((el) => el.props['data-session-track'])
  assert.deepEqual(tracks.map((el) => el.props['data-session-track']), ['paper'], 'training page owns the paper track')
  assert.equal(tracks[0].props['data-session-track-running'], 'true')
  assert.ok(app.textOf(tracks[0]).includes('100,050'), 'paper shadow equity from its own ledger')
  assert.ok(app.textOf(tracks[0]).includes('paper-parallel'), 'paper ledger id')
  assert.ok(app.textOf(tracks[0]).includes('paper-1'), 'paper shadow runId')
  const trainingText = app.pageText()
  assert.ok(trainingText.includes('训练盘会话（自动训练专属）'), 'training session card title')
  assert.ok(trainingText.includes('训练盘（模拟盘）只在本页'), 'explicit separation copy')
  assert.ok(!trainingText.includes('实盘主轨（live）'), 'no live track card inside 自动训练')

  // 1.0.112: 运行台实盘保留, EVEN WHEN live session is stopped. It must still
  // show the live account/session card (stopped) and never fall back to paper.
  const liveStoppedSnap = {
    ...dualSnap,
    session: uSession({ status: 'stopped', stopReason: 'manual' }),
    sessions: {
      paper: uDualPaperTrack(),
      live: { ...uDualLiveTrack(), running: false, session: { ...uDualLiveTrack().session, status: 'stopped' } },
    },
  }
  const appStopped = createQuantHarness({ snapshot: liveStoppedSnap })
  await appStopped.boot()
  assert.deepEqual(appStopped.rt.errors, [])
  scopes = appStopped.elementsOf('div').filter((el) => el.props['data-session-scope'])
  assert.deepEqual(scopes.map((el) => el.props['data-session-scope']), ['live'], '运行台实盘保留（即使实盘已停止）')
  tracks = appStopped.elementsOf('div').filter((el) => el.props['data-session-track'])
  assert.deepEqual(tracks.map((el) => el.props['data-session-track']), ['live'], '停止的实盘仍显示，不回退到 paper')
  assert.equal(tracks[0].props['data-session-track-running'], 'false', 'live stopped status truthful')
  const stoppedText = appStopped.pageText()
  assert.ok(!stoppedText.includes('100,050'), '运行台不显示 paper 权益')
  assert.ok(stoppedText.includes('实盘会话'), '运行台仍明确显示实盘会话')
  assert.ok(appStopped.buttons().some((b) => appStopped.textOf(b) === '启动量化'), 'live start control retained')

  // no sessions -> training page shows a waiting state, never fabricates a track
  const app2 = createQuantHarness({ snapshot: uSnapshot(BASE_NOW) })
  await app2.boot()
  const trainChip2 = app2.buttons().find((b) => app2.textOf(b) === '自动训练')
  await trainChip2.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app2.settle()
  assert.ok(!app2.elementsOf('div').some((el) => el.props['data-session-track']), 'no fabricated track without sessions')
  assert.ok(app2.pageText().includes('等待训练盘会话状态'), 'explicit waiting state')
})

test('1.0.113 实盘复盘存在时，运行台只渲染一个「阶段与信号」', async () => {
  const snap = uSnapshot(BASE_NOW, {
    venue: { live: true },
    review: { id: 'rev-113', at: iso(BASE_NOW), reason: 'manual', reasonText: '人工停止', pnlPct: 0.1, trades: 0 },
  })
  const app = createQuantHarness({ snapshot: snap, liveVenue: true })
  await app.boot()
  assert.deepEqual(app.rt.errors, [], `render errors:\n${app.rt.errors.map((e) => e?.stack ?? String(e)).join('\n')}`)
  const text = app.pageText()
  assert.equal((text.match(/阶段与信号/g) || []).length, 1, 'live desk renders exactly one 阶段与信号')
})

test('1.0.113 自动训练：候选开仓区显示做多/做空候选；无候选时显示观望/接近阈值原因与 tick 时间', async () => {
  const mk = (key, dir, conv, regime, ta, reason) => ({
    key, label: key.replace('USDT', '/USDT'), kind: 'crypto', market: 'crypto', price: 10,
    regime: { id: regime }, signal: { direction: dir, conviction: conv, net: dir === 'short' ? -conv : conv },
    trendAlign: ta, ensemble: { reason },
  })
  const instruments = [
    mk('AAVEUSDT', 'short', 0.64, 'trendDown', { action: 'align', direction: 'short', classicNet: -0.29 }, '经典/趋势 short'),
    mk('AAPLUSDT', 'long', 0.67, 'range', { action: 'flat', direction: 'flat', classicNet: 0.11 }, '元始模型 long'),
    mk('NEARUSDT', 'flat', 0.20, 'range', { action: 'flat', direction: 'flat', classicNet: 0.02 }, '观望'),
  ]
  const snap = uSnapshot(BASE_NOW, { dual: uDualEnabled(), sessions: { paper: uDualPaperTrack(), live: uDualLiveTrack() }, instruments, shadowTick: { lastAt: BASE_NOW - 30000 } })
  const app = createQuantHarness({ snapshot: snap })
  await app.boot()
  const chip = app.buttons().find((b) => app.textOf(b) === '自动训练')
  await chip.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assert.deepEqual(app.rt.errors, [])
  assert.ok(app.elementsOf('div').some((el) => el.props['data-training-candidates'] === 'true'), 'candidate section present')
  const rows = app.elementsOf('div').filter((el) => el.props['data-training-candidate-row'] === 'true')
  assert.equal(rows.length, 2, 'two directional candidates')
  const text = app.pageText()
  assert.ok(text.includes('候选开仓（训练盘）'), 'candidate title')
  assert.ok(text.includes('做多 1') && text.includes('做空 1') && text.includes('观望 1'), 'direction counts')
  assert.ok(text.includes('AAVE/USDT') && text.includes('AAPL/USDT'), 'candidate labels')
  assert.ok(text.includes('上次训练盘 tick'), 'tick time visible')
  assert.ok(!text.includes('正在等趋势；候选出现“做多/做空”才会开仓'), 'old misleading waiting copy removed')

  // no directional candidates -> explicit reason + near-threshold watchers + tick time
  const flatOnly = [
    mk('NEARUSDT', 'flat', 0.20, 'range', { action: 'flat', direction: 'flat', classicNet: 0.02 }, '观望'),
    mk('LOWUSDT', 'flat', 0.05, 'squeeze', { action: 'flat', direction: 'flat', classicNet: 0.0 }, '观望'),
  ]
  const app2 = createQuantHarness({ snapshot: { ...snap, instruments: flatOnly } })
  await app2.boot()
  const chip2 = app2.buttons().find((b) => app2.textOf(b) === '自动训练')
  await chip2.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app2.settle()
  assert.ok(app2.elementsOf('div').some((el) => el.props['data-training-no-candidates'] === 'true'), 'no-candidate explanation')
  const text2 = app2.pageText()
  assert.ok(text2.includes('当前没有做多/做空候选'), 'explicit no-candidate text')
  assert.ok(text2.includes('最接近阈值的观望'), 'near-threshold list')
  assert.ok(text2.includes('NEAR/USDT'), 'near-threshold symbol')
  assert.ok(text2.includes('上次训练盘 tick'), 'tick time still visible')
})

// ── task-58 D：演化 v2（concept v2 / thirdPerson）+ 训练与审计日志（rawLog 折叠/最近≤20/导出）──
const uEvolutionV2 = () => {
  const lanes = [
    ['models', '模型与接入', false, 3], ['control', '控制模式', false, 1], ['evidence', 'Evidence Fabric', false, 73], ['lifecycle', '数据生命周期', true, 0],
    ['decisionChain', '决策链', false, 262], ['dualTrack', '双轨', false, 1], ['market', '市场输入', false, 172], ['decision', '决策', false, 0],
    ['execution', '执行', false, 0], ['review', '复盘', false, 0], ['experience', '经验', false, 0], ['evolution', '演化', false, 3],
  ].map(([id, label, empty, count]) => ({ id, label, summary: id === 'lifecycle' ? '保留策略未运行/无数据' : `${label} 摘要`, empty, count }))
  const nodes = [
    { id: 'n:model:active', lane: 'models', kind: 'model', label: 'active 模型', count: 1, display: 'ys-macro-fullmarket-20261218-102343', unit: 'count', status: 'ok', empty: false, hint: '当前 active；family fullmarket' },
    { id: 'n:evidence:group:event', lane: 'evidence', kind: 'evidence', label: '事件证据组', count: 12, display: '12', unit: 'dims', status: 'warn', empty: false, hint: 'tail mask 5.2%' },
    { id: 'n:dual:paper', lane: 'dualTrack', kind: 'dual', label: 'paper 会话', count: 1, display: '1', unit: 'count', status: 'ok', empty: false, hint: 'running' },
    { id: 'n:dual:live', lane: 'dualTrack', kind: 'dual', label: 'live 会话', count: 0, display: '0', unit: 'count', status: 'empty', empty: true, hint: '未启用（liveReady=false）' },
    { id: 'n:life:hot', lane: 'lifecycle', kind: 'bytes', label: 'hot 数据', count: 0, display: '0', unit: 'bytes', status: 'empty', empty: true, hint: '未运行/无数据' },
  ]
  const edges = [
    { from: 'n:model:active', to: 'n:evidence:group:event', relation: 'based_on', label: '使用', count: 12 },
    { from: 'n:dual:paper', to: 'n:model:active', relation: 'governed_by', label: '共享模型', count: 1 },
  ]
  const layers = [
    ['data', '市场数据', 'warn', '行情降级 114 条，风控暂停新开仓'], ['models', '模型与接入', 'ok', 'active ys-macro-fullmarket-20261218-102343（fullmarket）'],
    ['control', '控制模式', 'ok', '当前 model_primary；autoFallback 待命'], ['evidence', 'Evidence Fabric', 'warn', '8 组 73 维；当前 active 未用 evidence'],
    ['memory', '记忆', 'ok', '经验/笔记累计'], ['evolution', '演化', 'warn', '3 轮 accepted 0 / rejected 3'],
    ['execution', '执行', 'ok', 'paper 运行中；live 未启用'], ['retention', '数据保留', 'empty', 'retention 摘要未运行/无数据'],
    ['trace', '决策链', 'warn', '300 条 ring；blocked 189'], ['trainingRoom', '训练室', 'off', '训练队列 0；autoTrain 默认关'],
  ].map(([id, title, status, headline]) => ({ id, title, role: 'role', status, headline, metrics: [{ label: '计数', value: status === 'empty' ? 0 : 1 }], empty: status === 'empty' || status === 'off', warnings: status === 'warn' ? ['真实警告'] : [], evidence: [{ label: 'source', value: id, source: 'state' }] }))
  const recent = Array.from({ length: 22 }, (_, i) => ({ id: `trc_${i}`, ts: BASE_NOW - i * 60000, key: 'AMZNUSDT', label: 'AMZN', action: i % 2 ? 'hold' : 'blocked', reasonCode: i % 2 ? 'position_open' : 'data_degraded', reason: `测试摘要 #${i}`, modelFamily: 'macro', modelVersion: 'ys-test', modelValid: false, direction: 'flat', confidence: 0.1 }))
  return {
    ok: true, schema: 'd01.evolution.view.v2', version: 'yuanshi.evolution.v2', generatedAt: BASE_NOW, lanes: [], nodes: [], edges: [],
    concept: { version: 'yuanshi.evolution.v2', lanes, nodes, edges, legacyEdges: [{ from: 'c:market', to: 'c:decision', label: '旧', count: 1 }], totals: { lanes: 12, nodes: 5, edges: 2, emptyNodes: 2 } },
    thirdPerson: {
      version: 'yuanshi.evolution.v2', generatedAt: BASE_NOW, summary: '系统由数据/模型/控制/证据/执行/保留/训练室等层组成；当前 paper-only，数据降级，v3 liveReady 但未激活。',
      currentState: { engine: 'yuanxi', controlMode: 'model_primary', effectiveControlMode: 'model_primary', tradingMode: 'paper', liveEnabled: false, liveReady: false, activeModel: { version: 'ys-macro-fullmarket-20261218-102343', family: 'fullmarket', paramCount: 123456, threshold: 0.0278 }, activeLoop: { alive: true, pid: 6420, kind: 'fullmarket', modelVersion: 'ys-macro-fullmarket-20261218-102343', target: 'paper', ticks: 1 }, paper: { equity: 5.98, positions: 0, trades: 2, opens: 0, sessionStatus: 'running' }, data: { universeCount: 172, degradedNotes: 114, blockedTraces: 189 }, evidence: { groups: 8, dims: 73, records: 1300, activeModelUsesEvidence: false }, evolution: { rounds: 3, accepted: 0, rejected: 3 }, trainingJobs: 0, v3: { liveReady: true, models: 5, reason: 'ready but not active' } },
      layers,
      whatToWatch: [{ id: 'data_degraded', severity: 'error', title: '数据降级', detail: '不是模型看空；风控暂停新开仓' }, { id: 'v3_live_ready_not_active', severity: 'info', title: 'v3 ready 未激活', detail: '当前 active 仍是 fullmarket v2' }],
      disclaimer: '只读真实 state；空/未启用如实显示，不伪造。',
    },
    rawLog: { available: true, kind: 'decision-traces.jsonl', count: 262, bytes: 180000, updatedAt: BASE_NOW - 60000, recentLimit: 20, recent, stats: { blocked: 189, hold: 73 }, export: { url: '/d01/api/memory/decision-log?format=jsonl&limit=500', defaultLimit: 100, maxLimit: 500 }, note: '原始轨迹默认只写日志用于训练/审计；尚未进入 v3 训练特征；不在普通页面全量铺开。' },
  }
}

test('演化 v2（渲染）：概念图 v2 lanes/空节点/真实边、第三视角 layers/whatToWatch、训练与审计日志默认折叠+最近≤20+导出', async () => {
  const app = createQuantHarness({ snapshot: uSnapshot(BASE_NOW), evolution: uEvolutionV2() })
  await app.boot()
  assert.deepEqual(app.rt.errors, [], `boot errors:\n${app.rt.errors.map((e) => e?.stack ?? String(e)).join('\n')}`)
  const nav = app.buttons().find((b) => app.textOf(b) === '演化')
  assert.ok(nav, 'evolution nav chip present')
  await nav.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle(40)
  assert.deepEqual(app.rt.errors, [], `evolution load errors:\n${app.rt.errors.map((e) => e?.stack ?? String(e)).join('\n')}`)
  assert.ok(app.requests.some((r) => r.url.startsWith('/d01/api/memory/concept')), 'concept v2 fetched from /memory/concept')
  const tab = (label) => app.buttons().find((b) => app.textOf(b) === label)
  // 概念图 v2
  const graphTab = tab('概念图'); assert.ok(graphTab, 'graph tab present')
  await graphTab.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  let text = app.pageText()
  assert.ok(app.elementsOf('div').some((el) => el.props['data-ev2-concept'] === 'true'), 'concept v2 section rendered')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-ev2-lane']).length, 12, 'all 12 real lanes rendered')
  const laneEmpty = app.elementsOf('div').find((el) => el.props['data-ev2-lane'] === 'lifecycle')
  assert.ok(laneEmpty && laneEmpty.props['data-ev2-lane-empty'] === 'true', 'empty lane shown as empty (not fabricated)')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-ev2-node']).length, 5, 'all nodes incl. empty ones rendered')
  assert.equal(app.elementsOf('div').find((el) => el.props['data-ev2-node'] === 'n:dual:live').props['data-ev2-node-status'], 'empty')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-ev2-edge']).length, 2, 'only real edges rendered')
  assert.ok(text.includes('模型与接入') && text.includes('Evidence Fabric') && text.includes('双轨'), 'new lanes visible')
  assert.ok(text.includes('12 维') && text.includes('active 模型'), 'node counts/units visible')
  assert.ok(text.includes('based_on') && text.includes('governed_by'), 'real edge relations visible')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-ev-legacy-graph'] === 'true'), 'legacy six-stage graph kept (compat)')
  // 第三视角 v2
  const sysTab = tab('第三视角'); assert.ok(sysTab, 'system tab present')
  await sysTab.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  text = app.pageText()
  assert.ok(app.elementsOf('div').some((el) => el.props['data-ev2-thirdperson'] === 'true'), 'thirdPerson v2 rendered')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-ev2-layer']).length, 10, 'all 10 layers rendered')
  const layerData = app.elementsOf('div').find((el) => el.props['data-ev2-layer'] === 'data')
  assert.equal(layerData.props['data-ev2-layer-status'], 'warn')
  assert.ok(app.textOf(layerData).includes('行情降级 114 条'), 'layer headline from real state')
  assert.ok(text.includes('ys-macro-fullmarket-20261218-102343'), 'currentState active model rendered')
  assert.ok(text.includes('equity 5.98') || text.includes('equity 5.97'), 'currentState paper equity')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-ev2-watch-row']).length, 2, 'whatToWatch rows rendered')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-ev2-watch-severity'] === 'error'), 'watch severity preserved')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-ev-legacy-system'] === 'true'), 'legacy system diagram kept (compat)')
  // 训练与审计日志（默认折叠，最近≤20，导出）
  const logTab = tab('训练与审计日志'); assert.ok(logTab, 'raw log tab present (renamed from 决策轨迹)')
  await logTab.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  text = app.pageText()
  const rawEl = app.elementsOf('div').find((el) => el.props['data-rawlog'] === 'true')
  assert.ok(rawEl, 'rawLog section rendered')
  assert.equal(rawEl.props['data-rawlog-open'], 'false', 'raw log collapsed by default')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-rawlog-row']).length, 0, 'no raw summaries rendered while collapsed')
  assert.ok(text.includes('262') && text.includes('KB'), 'count/bytes summary shown')
  assert.ok(text.includes('尚未进入 v3 训练特征'), 'honest note: trace not yet used as v3 training features')
  assert.ok(text.includes('不在普通页面全量铺开'), 'note: not spread out in normal pages')
  const exports = app.elementsOf('a').filter((a) => a.props['data-rawlog-export'])
  assert.equal(exports.length, 2, 'JSONL + JSON export links')
  assert.ok(exports[0].props.href.includes('/memory/decision-log') && exports[0].props.href.includes('format=jsonl'), 'JSONL export URL')
  assert.ok(exports[1].props.href.includes('format=json'), 'JSON export URL')
  const toggle = app.buttons().find((b) => b.props['data-rawlog-toggle'] === 'true')
  assert.ok(toggle, 'raw log toggle')
  await toggle.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-rawlog-row']).length, 20, 'only latest ≤20 summaries rendered after expand')
  const expandedText = app.pageText()
  assert.ok(expandedText.includes('测试摘要 #0') && expandedText.includes('测试摘要 #19'), 'recent rows shown')
  const shownIds = app.elementsOf('div').filter((el) => el.props['data-rawlog-row']).map((el) => el.props['data-rawlog-row'])
  assert.ok(shownIds.includes('trc_0') && shownIds.includes('trc_19'), 'latest 20 rows include #0..#19')
  assert.ok(!shownIds.includes('trc_20') && !shownIds.includes('trc_21'), 'older summaries beyond 20 not spread')
  assert.ok(!app.requests.some((r) => r.url.startsWith('/d01/api/memory/trace')), 'old /memory/trace full trace is not fetched by default')
})

test('演化 v2（兼容）：旧 payload 无 concept/thirdPerson/rawLog 时不崩；决策轨迹不再直接铺开，显示 rawLog 未就绪说明', async () => {
  const app = createQuantHarness({ snapshot: uSnapshot(BASE_NOW), evolution: { ok: true, lanes: [], nodes: [], edges: [], totals: {}, quality: {} } })
  await app.boot()
  const nav = app.buttons().find((b) => app.textOf(b) === '演化')
  await nav.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle(40)
  assert.deepEqual(app.rt.errors, [], `legacy evolution errors:\n${app.rt.errors.map((e) => e?.stack ?? String(e)).join('\n')}`)
  const tab = (label) => app.buttons().find((b) => app.textOf(b) === label)
  await tab('概念图').props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  assert.ok(!app.elementsOf('div').some((el) => el.props['data-ev2-concept'] === 'true'), 'no fake concept v2 when backend lacks it')
  await tab('训练与审计日志').props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  const rawEl = app.elementsOf('div').find((el) => el.props['data-rawlog'] === 'true')
  assert.ok(rawEl && rawEl.props['data-rawlog-available'] === 'false', 'rawLog unavailable state')
  assert.ok(app.pageText().includes('后端 rawLog 尚未就绪'), 'friendly unavailable note')
  assert.ok(!app.requests.some((r) => r.url.startsWith('/d01/api/memory/trace')), 'old full trace endpoint not called by default')
})
