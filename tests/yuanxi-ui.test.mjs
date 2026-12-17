// Static/build acceptance for the cockpit's「元始 / YUANSHI」view.
// Deliberately read-only: it never imports the browser bundle or touches the
// network, so it runs under the isolated (`scripts/isolated-check.mjs`) check too.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const source = read('packages/cockpit/client.js')
const bundle = read('client.js')
const pkg = JSON.parse(read('package.json'))
const zhLocale = JSON.parse(read('locale/zh.json'))
const enLocale = JSON.parse(read('locale/en.json'))

// Pull the inline ZH / EN dictionary literals out of the cockpit source.
function inlineKeys(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(start >= 0 && end > start, `cannot locate dictionary block: ${startMarker}`)
  const block = source.slice(start, end)
  return new Set([...block.matchAll(/^\s*'([^']+)':/gm)].map((match) => match[1]))
}
const zhKeys = inlineKeys('const ZH = {', 'const EN = {')
const enKeys = inlineKeys('const EN = {', 'function PanelIcon')
const isYuanxiKey = (key) => key === 'cockpit.view.yuanxi' || key.startsWith('cockpit.yuanxi.')

test('元始 view sits beside the existing nav tabs and is accepted by every view allowlist', () => {
  assert.match(source, /topAllowed\('yuanxi'\)\s*\?\s*navChip\('yuanxi',\s*t\('cockpit\.view\.yuanxi'\)\)/)
  assert.ok(source.includes("if (key === 'yuanxi') return true"), 'topAllowed must always allow the yuanxi tab (simple/custom menus only list the old five views)')
  assert.ok((source.match(/v === 'yuanxi'/g) ?? []).length >= 2, 'readPref initial state and d01:prefs sync must both accept yuanxi')
  assert.ok(zhKeys.has('cockpit.view.yuanxi') && enKeys.has('cockpit.view.yuanxi'), 'nav label must exist in both inline dictionaries')
  // The generated artifact must carry the same nav wiring.
  assert.ok(bundle.includes("navChip('yuanxi', t('cockpit.view.yuanxi'))"))
})

test('元始 status is read and every write goes through the yuanxi endpoints', () => {
  assert.match(source, /readJson\(`\$\{QUANT_API\}\/yuanxi\/status`\)/)
  assert.match(source, /postJson\(`\$\{QUANT_API\}\/yuanxi\/\$\{suffix\}`,\s*body \?\? \{\}\)/)
  const suffixes = new Set([...source.matchAll(/yxAct\(\s*(?:'[^']*'|`[^`]*`|[A-Za-z_$][\w$]*)\s*,\s*'(config|refresh|train|promote|reject)'/g)].map((match) => match[1]))
  assert.deepEqual([...suffixes].sort(), ['config', 'promote', 'refresh', 'reject', 'train'])
  // promote/reject body carries { version } exactly as the backend route expects.
  assert.match(source, /'promote',\s*\{\s*version:\s*versionRaw\s*\}/)
  assert.match(source, /'reject',\s*\{\s*version:\s*versionRaw\s*\}/)
  // config carries enabled / mode / baseUrl / stalePolicy.
  assert.match(source, /\{\s*enabled:\s*!enabled\s*\}/)
  assert.match(source, /\{\s*mode:\s*mode === 'advisory' \? 'primary' : 'advisory'\s*\}/)
  assert.match(source, /\{\s*baseUrl:\s*url\s*\}/)
  assert.match(source, /\{\s*stalePolicy:\s*yxStalePolicy === 'hold' \? 'hold' : 'flatten'\s*\}/)
})

test('元始 status rides the existing 15s poll and a failed read keeps the last good snapshot', () => {
  const pollStart = source.indexOf('const poll = () => {')
  const pollEnd = source.indexOf('const id = setInterval(poll, 15000)', pollStart)
  assert.ok(pollStart > 0 && pollEnd > pollStart, 'main 15s poll block not found')
  assert.ok(source.slice(pollStart, pollEnd).includes('loadYuanxi()'), 'the main poll should call loadYuanxi()')
  assert.doesNotMatch(source, /setInterval\([^)]*yuanxi[^)]*\)/i, 'no yuanxi-specific extra timer (and no per-second polling)')

  const loadStart = source.indexOf('const loadYuanxi = () => {')
  const loadEnd = source.indexOf('const yxAct = (key, suffix, body, okKey) => {', loadStart)
  assert.ok(loadStart > 0 && loadEnd > loadStart, 'loadYuanxi block not found')
  const loadBlock = source.slice(loadStart, loadEnd)
  assert.ok(loadBlock.includes('.catch('), 'status read failures must be caught')
  assert.ok(loadBlock.includes('setYxLoadError'), 'status read failures must surface the degraded state')
  assert.ok(!loadBlock.includes('setYuanxi(null)'), 'a failed status read must not clear the last good snapshot')

  // Write actions reload status immediately (`finally`) and surface errors inline rather than throwing.
  const actStart = source.indexOf('const yxAct = (key, suffix, body, okKey) => {')
  const actEnd = source.indexOf('useEffect(() => {', actStart)
  const actBlock = source.slice(actStart, actEnd)
  assert.ok(actBlock.includes('.catch('), 'write failures must be caught')
  assert.ok(actBlock.includes('setYxActionError'), 'write failures must surface inline')
  assert.ok(/\.finally\(\(\) => \{[\s\S]*?loadYuanxi\(\)[\s\S]*?\}\)/.test(actBlock), 'write actions must reload status after completion')
})

test('元始 view tolerates the live status shape (gatePassed/promotable, upcoming/no_forecast, error details)', () => {
  const has = (pattern, message) => assert.ok(pattern.test(source), message)
  // models: prefer the live gatePassed/promotable fields; keep gate/bootstrap fallbacks.
  has(/typeof m\?\.gatePassed === 'boolean'/, 'gatePassed should be read from the model summary')
  has(/m\??\.promotable === true/, 'promotable should gate the promote button')
  has(/typeof m\?\.promotable === 'boolean'/, 'promotable should be read from the model summary')
  // forecasts: the live backend returns placeholder rows (reason='no_forecast') and future entries
  // (upcoming / not_active); neither may be reported as expired.
  has(/reason === 'no_forecast'/, 'no_forecast placeholder rows should be recognised')
  has(/f\?\.upcoming === true/, 'upcoming forecasts should be recognised')
  has(/const hasForecastData = forecasts\.some/, 'all-placeholder forecasts should degrade to the pre-window empty state')
  has(/forecasts\.length && hasForecastData/, 'empty state should replace the table when there is no forecast data')
  // coverage.covered is [{key, symbol, venue}] in the live backend.
  has(/typeof k === 'object' && k \? \(k\.key \?\? k\.symbol/, 'coverage entries may be objects')
  // non-2xx bodies are captured so training '样本不足' details survive; HTTP-200 {ok:false} also shows details.
  has(/error\.payload = payload/, 'postJson should carry the error body')
  has(/payload\.details \?\? payload\.detail/, 'error details should be surfaced')
  has(/if \(res && res\.ok === false\)/, 'HTTP-200 {ok:false} responses should be treated as failures')
  // message-center actions dispatch d01:view; the promotion notice targets the yuanxi top-level view.
  has(/addEventListener\('d01:view', onView\)/, 'cockpit should listen for top-level d01:view switches')
  has(/target !== 'yuanxi'/, 'd01:view should accept the yuanxi view')
})

test('统一模型效果面板按 kind/profiles 检测、按周期×持有展示，只读复用现有数据/按钮/轮询', () => {
  const has = (pattern, message) => assert.ok(pattern.test(source), message)
  // Detection: kind==='unified' or profiles; never assume models[0]; prefer the active unified version.
  has(/m\.kind === 'unified' \|\| \(m\.profiles && typeof m\.profiles === 'object'\)/, 'unified models should be detected by kind or profiles')
  has(/const unifiedModels = models\.filter\(isUnifiedModel\)/, 'unified models should be filtered out of the mixed models list')
  has(/unifiedModels\.find\(\(m\) => m\.status === 'active'\) \?\? unifiedModels\[0\]/, 'prefer the active unified model, then the first unified one')
  assert.ok(!/const unified = models\[0\]/.test(source), 'unified must not assume models[0]')
  has(/else if \(unifiedEngine\)/, 'engine=yuanshi without a model should show the explicit empty state')
  has(/'cockpit\.yuanxi\.unified\.none'/, 'empty-state copy for unified without a model')

  // Timeframe table: default 3m..24h order, context_timeframes first, per-profile gate/reasons.
  has(/const YX_TF_ORDER = \['3m', '5m', '15m', '1h', '4h', '8h', '12h', '24h'\]/, 'default timeframe order')
  has(/unified\.context_timeframes/, 'context_timeframes should drive ordering/context display')
  has(/const passedProfiles = Array\.isArray\(uGate\.passed_profiles\)/, 'gate.passed_profiles')
  has(/const rejectedProfiles = Array\.isArray\(uGate\.rejected_profiles\)/, 'gate.rejected_profiles')
  has(/gateProfilesMap\[gateKey\]/, 'gate.profiles fallback for per-profile gate')
  has(/reasonsOf\(gateRaw\)/, 'reasons from profile.gate / gate.profiles')

  // Units confirmed by the backend: val_net_mean and cum_net are raw decimal returns -> ×10000 bp.
  // Negative net is red (UP), positive net uses DOWN; the curve draws a zero line + pure SVG polyline.
  has(/const bp = n \* 10000/, 'val_net_mean/cum_net ×10000 to bp')
  has(/n < 0 \? UP : n > 0 \? DOWN : MUTED/, 'negative net shown red, positive green')
  has(/zero && lo <= 0 && hi >= 0/, 'zero line when the curve spans zero')
  has(/h\('polyline'/, 'pure SVG polyline sparkline')
  has(/preserveAspectRatio: 'none'/, 'sparkline SVG scales to the card width')

  // Buckets.
  has(/selectedRow\.profile\.val_buckets/, 'val_buckets support')
  has(/rawBuckets\.low_vol \?\? rawBuckets\.lowVol \?\? rawBuckets\.low/, 'low_vol bucket')
  has(/rawBuckets\.high_vol \?\? rawBuckets\.highVol \?\? rawBuckets\.high/, 'high_vol bucket')

  // training_history: [{epoch, train_loss}] preferred; {train_loss:[...]}, val_loss overlay and model-level fallback.
  has(/selectedRow\.profile\.training_history/, 'profile-level training_history')
  has(/unified\.training_history/, 'model-level training_history fallback')
  has(/item\.train_loss \?\? item\.trainLoss \?\? item\.loss/, 'training_history array items (train_loss / loss)')
  has(/rawHistory\.train_loss/, 'training_history {train_loss:[...]} shape')
  has(/rawHistory\.val_loss/, 'optional val_loss overlay')

  // Header fields.
  has(/unified\.input_dim \?\? unified\.inputDim/, 'input_dim')
  has(/unified\.architecture \?\? unified\.arch/, 'architecture')
  has(/uTw\.duration_ms \?\? uTw\.durationMs/, 'training duration')
  has(/uTw\.peak_gpu_memory_mb/, 'peak GPU memory')
  has(/svc\.device/, 'status.service.device fallback')
  has(/isGpu \?[\s\S]{0,90}GPU · \$\{deviceRaw\.toUpperCase\(\)\}/, 'GPU/CUDA label')
  has(/\/\^cpu\/i\.test\(deviceRaw\) \? 'CPU'/, 'CPU label')

  // Read-only: no new request, action, timer or button code inside the unified block.
  const start = source.indexOf('// ── 统一模型（YuanShi-Unified）效果')
  const end = source.indexOf('// ── 运行提示 banner', start)
  assert.ok(start > 0 && end > start, 'unified block not found')
  const block = source.slice(start, end)
  assert.ok(!/postJson\(/.test(block), 'unified panel must not add write requests')
  assert.ok(!/yxAct\(/.test(block), 'unified panel must not add actions')
  assert.ok(!/setInterval\(/.test(block), 'unified panel must not add timers')
  assert.ok(!/fetch\(/.test(block), 'unified panel must not fetch directly')
})

test('引擎显示 yuanshi 去重：旧 unified 仅为别名；运行/回退提示与运行设置保存按新契约接线', () => {
  const has = (pattern, message) => assert.ok(pattern.test(source), message)
  // Engine display normalization: old 'unified' is an alias of 'yuanshi'; model family stays kind:'unified' / ys-unified-*.
  has(/const engineKind = engineRaw === 'unified' \? 'yuanshi' : engineRaw/, 'legacy unified engine alias normalizes to yuanshi for display')
  has(/const unifiedEngine = engineKind === 'yuanshi'/, 'unified model card detection accepts both yuanshi and legacy unified')
  has(/engineKind \? chip\(`\$\{t\('cockpit\.yuanxi\.unified\.engine'\)\} \$\{engineKind\}`/, 'engine chip shows normalized yuanshi')
  has(/chip\(`\$\{t\('cockpit\.yuanxi\.unified\.engine'\)\} \$\{engineKind \|\| 'yuanshi'\}`, BRAND\)/, 'empty state shows the actual normalized engine')
  assert.ok(!/引擎 unified/.test(source), 'no hard-coded 引擎 unified label')
  has(/m\.kind === 'unified' \|\| \(m\.profiles && typeof m\.profiles === 'object'\)/, 'model-family detection must stay unified/ys-unified-*')
  has(/'cockpit\.yuanxi\.run\.engine\.yuanshi'/, 'yuanshi engine option')
  has(/'cockpit\.yuanxi\.run\.engine\.rules'/, 'rules engine option')
  has(/'cockpit\.yuanxi\.run\.engineNote'/, 'engine/version-prefix explanation')

  // Banners: rules engine, fallback active (rules/flat), autoFallback off, CPU hints; service offline does not misreport.
  has(/if \(engineKind === 'rules'\) \{/, 'rules engine banner branch')
  has(/fb\.active === true/, 'fallback.active banner branch')
  has(/fbTo === 'flat'/, 'fallback to flat banner')
  has(/fbTo === 'rules' && fbReason !== 'rules_engine'/, 'fallback to rules banner (rules_engine covered by the rules banner)')
  has(/fb\.active === false && \(fb\.wouldFallback === true \|\| fbReason === 'fallback_disabled'\)/, 'autoFallback=false / wouldFallback banner')
  has(/cudaAvailable === false/, 'no-CUDA CPU banner')
  has(/cudaAvailable === true/, 'forced-CPU banner')
  has(/runIsCpu && svc\.ok !== false/, 'CPU hints require an explicit cpu device and not an offline service')
  has(/reasonLabel'\)\}\$\{runReasonText\(fbReason\)\}/, 'fallback reason is mapped to readable text')

  // Runtime settings: engine / fallbackEngine / autoFallback controls + save through the existing config endpoint.
  has(/const runCard = h\('div', \{ style: cardStyle \}/, 'runtime & fallback card')
  has(/yxAct\('run', 'config', \{ engine: yxEngineDraft, fallbackEngine: yxFallbackDraft, autoFallback: yxAutoFallbackDraft === true \}, 'cockpit\.yuanxi\.run\.saved'\)/, 'save body is exactly {engine, fallbackEngine, autoFallback} via existing config endpoint')
  const start = source.indexOf('// ── 运行与回退设置卡')
  const end = source.indexOf('const forecastCard = h(', start)
  assert.ok(start > 0 && end > start, 'runtime settings block not found')
  const runBlock = source.slice(start, end)
  assert.ok(!/setYuanxi\(/.test(runBlock), 'saving runtime settings must not clear the local model/status snapshot')
  assert.ok(!/setYxProfileKey\(/.test(runBlock), 'runtime settings must not reset model/profile data')
  for (const reason of ['rules_engine', 'service_unavailable', 'no_active_model', 'no_valid_forecast', 'no_valid_signal', 'fallback_disabled', 'model_error', 'disabled', 'unknown']) {
    assert.ok(zhKeys.has(`cockpit.yuanxi.run.reason.${reason}`), `missing zh reason key: ${reason}`)
    assert.ok(enKeys.has(`cockpit.yuanxi.run.reason.${reason}`), `missing en reason key: ${reason}`)
  }
})

test('元始 copy exists in both inline dictionaries, both locale files, and every literal key is defined', () => {
  const yxZh = [...zhKeys].filter(isYuanxiKey)
  const yxEn = [...enKeys].filter(isYuanxiKey)
  assert.ok(yxZh.length >= 20, 'expected a complete yuanxi inline dictionary')
  assert.deepEqual(yxEn.sort(), yxZh.sort(), 'zh/en inline dictionaries must expose the same yuanxi keys')

  const literal = new Set([...source.matchAll(/'((?:cockpit\.yuanxi\.[A-Za-z0-9_.]+)|(?:cockpit\.view\.yuanxi))'/g)].map((match) => match[1]))
  assert.ok(literal.size >= 20, 'expected the view code to reference many yuanxi keys')
  for (const key of literal) {
    assert.ok(zhKeys.has(key), `missing zh inline key: ${key}`)
    assert.ok(enKeys.has(key), `missing en inline key: ${key}`)
  }

  // Package locale files (consumed for the plugin listing) also carry the entry point.
  assert.equal(zhLocale['cockpit.view.yuanxi'], '元始')
  assert.equal(enLocale['cockpit.view.yuanxi'], 'Yuanshi')
  assert.equal(zhLocale['cockpit.yuanxi.title'], '元始模型')
  assert.equal(enLocale['cockpit.yuanxi.title'], 'YUANSHI model')
  assert.equal(zhLocale['cockpit.yuanxi.unified.title'], '统一模型效果')
  assert.equal(enLocale['cockpit.yuanxi.unified.title'], 'Unified model performance')
  assert.ok(String(zhLocale['cockpit.yuanxi.description'] ?? '').length > 0)
  assert.ok(String(enLocale['cockpit.yuanxi.description'] ?? '').length > 0)
  // The original listing metadata must remain intact.
  assert.equal(zhLocale.meta?.title, 'D-01 行情与量化')
  assert.equal(enLocale.meta?.title, 'D-01 markets and quant')
})

test('元始 UI adds no dependency and the generated client bundle is up to date', () => {
  assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0, 'no runtime dependencies may be added')
  const requires = [...source.matchAll(/require\((['"])([^'"]+)\1\)/g)].map((match) => match[2])
  assert.deepEqual(requires, ['react'], 'cockpit client may only require react')
  assert.doesNotMatch(source, /^\s*import\s/m, 'cockpit client source must not add ESM imports')
  assert.doesNotMatch(source, /\bimport\s*\(/, 'cockpit client source must not add dynamic imports')

  // client.js is a generated artifact: only bundle-client.mjs may change it.
  assert.match(bundle, /GENERATED by scripts\/bundle-client\.mjs; do not edit\./)
  assert.ok(bundle.includes('loadYuanxi'), 'generated client.js should include the yuanxi status loader')
  assert.ok(bundle.includes('/yuanxi/status') && bundle.includes("navChip('yuanxi'"), 'generated client.js should include the yuanxi view')

  const build = spawnSync(process.execPath, [join(root, 'scripts', 'bundle-client.mjs'), '--check'], { cwd: root, encoding: 'utf8' })
  assert.equal(build.error, undefined)
  assert.equal(build.status, 0, `bundle --check failed:\n${build.stdout ?? ''}\n${build.stderr ?? ''}`)
  const syntax = spawnSync(process.execPath, ['--check', join(root, 'client.js')], { cwd: root, encoding: 'utf8' })
  assert.equal(syntax.error, undefined)
  assert.equal(syntax.status, 0, `node --check client.js failed:\n${syntax.stderr ?? ''}`)
})

// ── Headless render harness (unified-model panel) ───────────────────────────
// The cockpit source is a browser bundle. To assert the unified panel's actual
// render output (not just source text) without a browser or any dependency, we
// evaluate it with a tiny fake React (hooks + effects) and a fake host/fetch.
// Everything is local, read-only and synchronous apart from microtasks; no network.

let cachedCockpitFactory = null
function cockpitFactory() {
  if (cachedCockpitFactory) return cachedCockpitFactory
  cachedCockpitFactory = new Function(
    'window', 'document', 'localStorage', 'navigator', 'fetch', 'setInterval', 'clearInterval',
    'setTimeout', 'clearTimeout', 'ResizeObserver', 'CustomEvent', 'console', 'require', 'markets', 'quant',
    source,
  )
  return cachedCockpitFactory
}

function createCockpitHarness() {
  const rt = { hooks: [], cursor: 0, pending: [], queued: false, rendering: false, errors: [] }
  let RootComponent = null
  let mainMeta = null
  let rootProps = null
  let tree = null
  let statusPayload = { ok: true }

  function scheduleRender() {
    if (rt.queued) return
    rt.queued = true
    queueMicrotask(() => {
      if (!rt.queued) return
      rt.queued = false
      if (!rt.rendering) renderNow()
    })
  }
  function useState(initial) {
    const i = rt.cursor++
    if (!(i in rt.hooks)) rt.hooks[i] = typeof initial === 'function' ? initial() : initial
    const set = (next) => {
      const prev = rt.hooks[i]
      const value = typeof next === 'function' ? next(prev) : next
      if (Object.is(prev, value)) return
      rt.hooks[i] = value
      scheduleRender()
    }
    return [rt.hooks[i], set]
  }
  function useRef(initial) {
    const i = rt.cursor++
    if (!(i in rt.hooks)) rt.hooks[i] = { current: initial }
    return rt.hooks[i]
  }
  function useEffect(fn, deps) {
    const i = rt.cursor++
    const prev = rt.hooks[i]
    const changed = !prev || !deps || deps.length !== (prev.deps?.length ?? -1) || deps.some((d, k) => !Object.is(d, prev.deps[k]))
    if (!changed) return
    if (prev?.cleanup) { try { prev.cleanup() } catch { /* ignore */ } }
    const entry = { deps: deps ?? null, cleanup: undefined, fn }
    rt.hooks[i] = entry
    rt.pending.push(entry)
  }
  class Component {
    constructor(props) { this.props = props; this.state = {} }
    setState() {}
  }
  Component.prototype.isReactComponent = true
  function createElement(type, props, ...children) {
    const flat = children.flat(Infinity).filter((c) => c != null && c !== false && c !== true)
    return { type, props: { ...(props ?? {}), children: flat.length === 1 ? flat[0] : flat }, children: flat }
  }
  const fakeReact = { createElement, useState, useEffect, useRef, Component }

  function renderNow() {
    if (!RootComponent) return
    rt.rendering = true
    try {
      for (let pass = 0; pass < 30; pass++) {
        rt.cursor = 0
        rt.pending = []
        tree = RootComponent(rootProps)
        const effects = rt.pending
        rt.pending = []
        for (const eff of effects) {
          try {
            const cleanup = eff.fn()
            if (typeof cleanup === 'function') eff.cleanup = cleanup
          } catch (error) { rt.errors.push(error) }
        }
        if (!rt.queued) break
        rt.queued = false
      }
    } catch (error) {
      rt.errors.push(error)
      throw error
    } finally { rt.rendering = false }
  }
  async function settle(rounds = 12) {
    for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  function walk(node, visit) {
    if (node == null || node === false || node === true) return
    if (Array.isArray(node)) { for (const child of node) walk(child, visit); return }
    if (typeof node === 'string' || typeof node === 'number') { visit({ kind: 'text', value: String(node) }); return }
    if (typeof node.type === 'function') {
      // PanelBoundary (class) is transparent while healthy; nested function components are irrelevant here.
      if (node.type.prototype && node.type.prototype.isReactComponent) walk(node.children, visit)
      return
    }
    visit({ kind: 'el', node })
    walk(node.children, visit)
  }
  function textOf(node) {
    const bits = []
    walk(node, (item) => { if (item.kind === 'text') bits.push(item.value) })
    return bits.join('')
  }
  function elementsOf(type) {
    const out = []
    walk(tree, (item) => { if (item.kind === 'el' && item.node.type === type) out.push(item.node) })
    return out
  }
  const pageText = () => textOf(tree)
  const buttons = () => elementsOf('button')
  function rowByKey(key) {
    const row = elementsOf('tr').find((tr) => tr.props['data-profile'] === key)
    assert.ok(row, `profile row not found: ${key}\n--- page ---\n${pageText().slice(0, 3000)}`)
    return row
  }

  // fake host
  const listeners = new Map()
  let loadedDef = null
  const windowObj = {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
    dispatchEvent(event) { for (const fn of listeners.get(event.type) ?? []) { try { fn(event) } catch { /* ignore */ } } return true },
    location: { href: 'http://localhost/', origin: 'http://localhost', host: 'localhost' },
    __ModuleLoader__: { load(def) { loadedDef = def } },
  }
  windowObj.window = windowObj
  const storage = new Map([['d01-cockpit', JSON.stringify({ view: 'yuanxi' })]])
  const localStorageObj = {
    getItem(k) { return storage.has(k) ? storage.get(k) : null },
    setItem(k, v) { storage.set(k, String(v)) },
    removeItem(k) { storage.delete(k) },
  }
  const documentObj = {
    addEventListener() {}, removeEventListener() {},
    body: { appendChild() {}, removeChild() {} },
    createElement() { return { style: {}, appendChild() {}, addEventListener() {}, remove() {}, querySelector() { return null } } },
    querySelector() { return null }, getElementById() { return null },
  }
  class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
  class FakeCustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail } }
  const intervals = []
  const requests = []
  const jsonResponse = (status, payload) => ({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Not Found',
    json: async () => payload,
  })
  async function fakeFetch(url, options = {}) {
    const route = String(url).replace(/^https?:\/\/[^/]+/, '')
    const method = String(options.method ?? 'GET').toUpperCase()
    let body = null
    try { body = options.body ? JSON.parse(options.body) : null } catch { body = options.body }
    requests.push({ route, method, body })
    if (route === '/d01/api/yuanxi/status') return jsonResponse(200, statusPayload)
    if (route === '/d01/api/yuanxi/config' && method === 'POST') return jsonResponse(200, { ok: true, config: statusPayload.config })
    if (route === '/d01/api/config') return jsonResponse(200, { config: { ui: { mode: 'pro' } } })
    if (route === '/d01/api/snapshot') return jsonResponse(200, { session: { status: 'running' }, venue: { mode: 'paper' }, instruments: [] })
    if (route === '/market-radar/api/health') return jsonResponse(200, { session: { state: 'open' }, sources: [] })
    if (route === '/d01/api/agent') return jsonResponse(200, { mode: 'native' })
    if (route.startsWith('/d01/api/yuanxi/')) return jsonResponse(200, { ok: true })
    return jsonResponse(404, { ok: false })
  }

  const factory = cockpitFactory()
  factory(
    windowObj, documentObj, localStorageObj, { language: 'zh-CN' }, fakeFetch,
    (fn, ms) => { intervals.push({ fn, ms }); return intervals.length }, () => {},
    setTimeout, clearTimeout, FakeResizeObserver, FakeCustomEvent, console,
    (name) => { if (name === 'react') return fakeReact; throw new Error(`unexpected require(${name})`) },
    { panel: () => null }, { panel: () => null },
  )
  assert.ok(loadedDef && typeof loadedDef.factory === 'function', 'window.__ModuleLoader__.load was not called')
  const plugin = loadedDef.factory((name) => { if (name === 'react') return fakeReact; throw new Error(`unexpected require(${name})`) })
  const localeStore = {}
  const locale = {
    register(ns, dicts) { localeStore[ns] = dicts },
    bind(ns) { return (key) => { const value = localeStore[ns]?.zh?.[key] ?? localeStore[ns]?.en?.[key]; return value == null ? key : value } },
  }
  const slots = {
    register(meta, component) {
      if (meta?.name === 'main' && meta?.key === 'd01-cockpit') { RootComponent = component; mainMeta = meta }
      return () => {}
    },
    inject(name, cb) { try { cb() } catch (error) { rt.errors.push(error) } return () => {} },
  }
  const ctx = {
    locale, slots,
    inject(deps, cb) { try { cb({ slots, locale, layout: {} }) } catch (error) { rt.errors.push(error) } },
    effect(fn) { try { fn() } catch (error) { rt.errors.push(error) } },
  }
  plugin.apply(ctx)
  assert.ok(RootComponent && mainMeta, 'Cockpit component was not registered on the main slot')
  rootProps = mainMeta.inject()

  async function boot() { renderNow(); await settle() }
  async function refresh() {
    const timer = intervals.find((item) => item.ms === 15000)
    assert.ok(timer, 'the main 15s poll interval should be registered')
    timer.fn()
    await settle()
  }
  return {
    rt, boot, refresh, settle, requests,
    setStatus(payload) { statusPayload = payload },
    pageText, textOf, elementsOf, buttons, rowByKey,
  }
}

function assertRenderClean(rt) {
  assert.deepEqual(rt.errors, [], `render threw:\n${rt.errors.map((error) => error?.stack ?? String(error)).join('\n')}`)
}

// ── Unified-model fixtures (shape from the provider contract) ────────────────
const U_T0 = Date.UTC(2026, 11, 18, 0, 0)
const U_MIN = 60000
const U_TFS = ['3m', '5m', '15m', '1h', '4h', '8h', '12h', '24h']
const uOldYs = () => ({ version: 'ys-perps-0.2.0', status: 'active', created_at: '2026-12-16T08:00:00.000Z', parent: 'ys-perps-0.1.9', gatePassed: true, promotable: false, gate: { passed: true, improvement: 0.0321 } })
const uOldMtf = () => ({ version: 'ys-mtf-20261217-12h', status: 'archived', created_at: '2026-12-17T00:00:00.000Z', parent: null, timeframe: '12h', horizon_bars: 1, gatePassed: true, promotable: true, gate: { passed: true } })
const uForecasts = () => [{ key: 'BTCUSDT', label: 'BTC/USDT', venue: 'binance', symbol: 'BTC', entryMs: U_T0, validUntilMs: U_T0 + 8 * 60 * U_MIN, madeAt: U_T0 - 12 * U_MIN, ageMin: 12, late: false, valid: true, modelVersion: 'ys-unified-20261218-a', direction: 'long', net: 0.0033, up: 0.0051, down: 0.0045, size: 0.14514, conviction: 0.8, upcoming: false, reason: null }]
const uProfile = (tf, index) => {
  const passed = tf === '12h'
  const curve = passed
    ? [{ entry_ms: U_T0, cum_net: 0 }, { entry_ms: U_T0 + U_MIN, cum_net: 0.0002 }, { entry_ms: U_T0 + 2 * U_MIN, cum_net: -0.0001 }, { entry_ms: U_T0 + 3 * U_MIN, cum_net: 0.0004 }, { entry_ms: U_T0 + 4 * U_MIN, cum_net: 0.0007 }]
    : [{ entry_ms: U_T0, cum_net: 0 }, { entry_ms: U_T0 + U_MIN, cum_net: -0.0001 }, { entry_ms: U_T0 + 2 * U_MIN, cum_net: -0.00028 }]
  return {
    timeframe: tf, horizon_bars: 1,
    gate: passed ? { passed: true, reasons: [] } : { passed: false, reasons: ['direction_accuracy_below_min: 0.471 < 0.50', 'val_net_mean_not_above_min'] },
    metrics: { direction_accuracy: passed ? 0.531 : 0.471 - index * 0.005, val_net_mean: passed ? 0.0000702 : -0.00012, val_loss: passed ? 0.4123 : 0.5 + index * 0.01, val_samples: 220, trades: 96, val_net_sum: 0.01544 },
    val_samples: 220, trades: 96,
    val_curve: curve,
    val_buckets: {
      low_vol: { direction_accuracy: passed ? 0.55 : 0.52, val_net_mean: passed ? 0.00014 : 0.00003, val_samples: 110 },
      high_vol: { direction_accuracy: passed ? 0.48 : 0.44, val_net_mean: passed ? -0.00005 : -0.00008, val_samples: 110 },
    },
    ...(passed ? { training_history: [{ epoch: 1, train_loss: 0.9 }, { epoch: 2, train_loss: 0.7 }, { epoch: 3, train_loss: 0.5 }, { epoch: 4, train_loss: 0.45 }, { epoch: 5, train_loss: 0.4321 }] } : {}),
  }
}
const uModelA = () => ({
  version: 'ys-unified-20261218-a', kind: 'unified', status: 'active', gatePassed: true, promotable: false,
  input_dim: 538, architecture: '538->384->192->3', context_timeframes: U_TFS, device: 'cuda',
  training: { duration_ms: 754000, epochs: 20, batch_size: 64, lr: 0.0002, weight_decay: 0.01, device: 'cuda', peak_gpu_memory_mb: 2048 },
  gate: {
    passed: true,
    passed_profiles: ['12h|1'],
    rejected_profiles: U_TFS.filter((tf) => tf !== '12h').map((tf) => `${tf}|1`),
    thresholds: { min_direction_accuracy: 0.5, min_val_net: 0.00001 },
    profiles: Object.fromEntries(U_TFS.map((tf) => [`${tf}|1`, { passed: tf === '12h', reasons: tf === '12h' ? [] : ['gate_profiles_reason'] }])),
  },
  metrics: { overall: { direction_accuracy: 0.512, val_net_mean: 0.0001, val_samples: 1600 }, val_samples: 1600, direction_accuracy: 0.512, val_net_mean: 0.0001 },
  profiles: Object.fromEntries(U_TFS.map((tf, index) => [`${tf}|1`, uProfile(tf, index)])),
})
const uModelArchived = () => ({
  version: 'ys-unified-20261217-old', kind: 'unified', status: 'archived', gatePassed: true, promotable: true,
  input_dim: 538, architecture: '538->384->192->3', context_timeframes: U_TFS, device: 'cuda',
  gate: { passed: true, passed_profiles: ['12h|1'], rejected_profiles: [] },
  profiles: { '12h|1': uProfile('12h', 0) },
  training: { duration_ms: 700000, epochs: 20, batch_size: 64, lr: 0.0002, peak_gpu_memory_mb: 2048 },
})
const uBaseConfig = () => ({ enabled: true, mode: 'primary', baseUrl: 'http://127.0.0.1:8787', venue: 'auto', stalePolicy: 'flatten', autoTrainEnabled: true, autoPromote: false, engine: 'yuanshi', fallbackEngine: 'rules', autoFallback: true, timeframe: '12h', horizonBars: 1 })
const uBaseStatus = (overrides = {}) => ({
  ok: true,
  engine: 'yuanshi',
  config: uBaseConfig(),
  service: { ok: true, error: null, activeVersion: 'ys-unified-20261218-a', nowMs: U_T0, device: 'cuda', cudaAvailable: true, gpuName: 'NVIDIA GeForce RTX' },
  coverage: { venue: 'binance', keys: ['BTCUSDT'], covered: [{ key: 'BTCUSDT', symbol: 'BTC', venue: 'binance' }] },
  forecasts: uForecasts(),
  models: [],
  jobs: [],
  lastRefresh: { at: U_T0, entryMs: U_T0, ok: true, saved: 1, expected: 1, errors: {} },
  lastError: null,
  fallback: null,
  ...overrides,
})

test('统一模型效果（渲染）：旧 ys/mtf 状态不显示面板且不崩；engine=unified 无模型时显示明确空态', async () => {
  const app = createCockpitHarness()
  app.setStatus(uBaseStatus({
    engine: 'mtf',
    config: { ...uBaseConfig(), engine: 'mtf' },
    service: { ok: true, error: null, activeVersion: 'ys-mtf-20261217-12h', nowMs: U_T0, device: 'cpu' },
    models: [uOldMtf(), uOldYs()],
  }))
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  assert.ok(!text.includes('统一模型效果'), 'old ys/mtf state must not show the unified panel')
  assert.ok(!text.includes('单模型 · 多周期'), 'old ys/mtf state must not show unified chips')
  assert.ok(text.includes('BTC/USDT'), 'old layout still renders the forecast table')
  assert.ok(text.includes('ys-perps-0.2.0'), 'old layout still renders old model versions')
  assert.ok(text.includes('ys-mtf-20261217-12h'), 'old layout still renders old mtf models')

  // engine=yuanshi but the service has not returned a unified model yet -> explicit empty state.
  app.setStatus(uBaseStatus({
    service: { ok: true, error: null, activeVersion: null, nowMs: U_T0, device: 'cuda' },
    models: [uOldYs(), uOldMtf()],
  }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('统一模型效果'), 'engine=yuanshi should show the unified card title')
  assert.ok(text.includes('尚无统一模型'), 'engine=yuanshi without a unified model should show the explicit empty state')
  assert.ok(text.includes('引擎 yuanshi'), 'empty state should show the normalized yuanshi engine')
  assert.ok(!/引擎\s*unified/.test(text), 'legacy unified engine must not be displayed as 引擎 unified')
  assert.ok(!text.includes('按周期效果'), 'empty unified state must not render a per-timeframe table')
  assert.ok(text.includes('ys-perps-0.2.0'), 'old models remain listed while waiting for a unified model')
})

test('统一模型效果（渲染）：混排旧模型时识别 active 统一模型，展示 GPU/架构/8 周期效应/曲线/分桶并支持行切换', async () => {
  const app = createCockpitHarness()
  // old ys first, archived unified before the active one -> proves detection does not rely on models[0].
  app.setStatus(uBaseStatus({ models: [uOldYs(), uModelArchived(), uModelA(), uOldMtf()] }))
  await app.boot()
  assertRenderClean(app.rt)
  const text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing text ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 5000)}`)
  has('统一模型效果')
  has('YuanShi-Unified')
  has('单模型 · 多周期')
  has('引擎 yuanshi')
  assert.ok(!text.includes('引擎 unified'), 'engine chip must not repeat unified (version prefix ys-unified-* stays)')
  has('GPU · CUDA 运行中')
  has('运行与回退')
  has('运行引擎')
  has('推理设备')
  has('保存运行设置')
  has('版本前缀 ys-unified-* 是模型家族/训练版本')
  has('8 个周期')
  has('active · 生效中')
  has('ys-unified-20261218-a')
  has('GPU · CUDA')
  has('538->384->192->3')
  has('538')
  has('12m 34s')
  has('2.0 GB')
  has('1600')
  has('通过 1')
  has('未过 7')
  has('整体方向准确率')
  has('51.2%')
  has('+1.0 bp')
  has('上下文周期: 3m · 5m · 15m · 1h · 4h · 8h · 12h · 24h')
  has('epochs 20 · batch 64 · lr 0.0002')
  has('按周期效果')
  has('持有 H')
  has('方向准确率')
  has('扣费后 val_net_mean')
  has('val_loss')
  has('交易数')
  has('验证门')
  has('53.1%')
  has('+0.70 bp')
  has('0.4123')
  has('96')
  has('-1.2 bp')
  has('direction_accuracy_below_min: 0.471 < 0.50')
  has('未通过')
  has('通过')

  // 8 rows, default order 3m..24h; default selection follows config.timeframe/horizonBars (12h|1).
  const rows = app.elementsOf('tr').filter((tr) => tr.props['data-profile'])
  assert.deepEqual(rows.map((tr) => tr.props['data-profile']), U_TFS.map((tf) => `${tf}|1`), '8 profiles in timeframe order')
  assert.equal(app.rowByKey('12h|1').props['data-selected'], 'true', '12h|1 should be selected by default')
  assert.equal(app.rowByKey('3m|1').props['data-selected'], 'false')
  has('选中周期: 12h · 持有 H 1')
  has('验证累计收益曲线')
  has('+7.0 bp')
  has('训练损失')
  has('0.4321')
  has('5 点')
  has('波动分桶（CIRL 视角）')
  has('低波动 low_vol')
  has('高波动 high_vol')
  has('55.0%')
  has('+1.4 bp')
  has('-0.50 bp')
  assert.equal(app.elementsOf('polyline').length, 2, 'expected val_curve + training-loss polylines')
  assert.ok(app.elementsOf('polyline').every((p) => typeof p.props.points === 'string' && p.props.points.split(' ').length >= 2), 'polylines carry point lists')
  assert.ok(app.elementsOf('line').length >= 1, 'val_curve draws a zero line')
  assert.ok(app.elementsOf('svg').some((svg) => svg.props.viewBox === '0 0 320 72'), 'pure SVG sparkline is rendered')
  assert.ok((text.match(/统一模型/g) ?? []).length >= 3, 'unified model appears in the panel title and as badges in the version list')
  assert.ok(text.includes('ys-unified-20261217-old'), 'archived unified version remains in the model list')
  assert.ok(text.includes('ys-mtf-20261217-12h'), 'old mtf version remains in the model list')
  assert.equal(app.buttons().filter((b) => app.textOf(b) === '回退' && b.props.disabled !== true).length, 2, 'archived promotable unified + mtf models keep their rollback buttons')

  // Click another row -> selected curves and buckets switch.
  await app.rowByKey('3m|1').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  assert.equal(app.rowByKey('3m|1').props['data-selected'], 'true', 'clicked row becomes selected')
  assert.equal(app.rowByKey('12h|1').props['data-selected'], 'false')
  const after = app.pageText()
  for (const needle of ['选中周期: 3m · 持有 H 1', '-2.8 bp', '52.0%', '+0.30 bp', '44.0%', '-0.80 bp']) {
    assert.ok(after.includes(needle), `missing text after row switch ${JSON.stringify(needle)}\n--- page ---\n${after.slice(0, 5000)}`)
  }
  assert.ok(!after.includes('0.4321'), '12h training loss is no longer shown after switching away')
})

test('统一模型效果（渲染）：缺字段/无 profiles/仅 rejected/模型级 history/对象 history 均降级不崩', async () => {
  const app = createCockpitHarness()

  // Minimal profile {}: no device/architecture/metrics/gate/curves/buckets/history; service.device='cpu' fallback.
  app.setStatus(uBaseStatus({
    service: { ok: true, error: null, activeVersion: 'ys-unified-min', nowMs: U_T0, device: 'cpu' },
    models: [{ version: 'ys-unified-min', kind: 'unified', status: 'active', profiles: { '12h|1': {} } }],
  }))
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  assert.ok(text.includes('统一模型效果'), 'minimal unified panel still renders')
  assert.ok(text.includes('CPU'), 'device falls back to status.service.device')
  assert.ok(text.includes('该周期暂无验证曲线与训练损失历史'), 'no-chart hint for an empty profile')
  assert.ok(text.includes('该周期暂无波动分桶数据'), 'no-bucket hint for an empty profile')
  assert.equal(app.rowByKey('12h|1').props['data-selected'], 'true', 'key-derived timeframe/horizon still selects the row')

  // kind:'unified' without any profiles.
  app.setStatus(uBaseStatus({ models: [{ version: 'ys-unified-empty', kind: 'unified', status: 'active' }] }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('统一模型效果'), 'panel renders without profiles')
  assert.ok(text.includes('统一模型尚未返回各周期效果数据'), 'no-profiles hint')
  assert.ok(!text.includes('选中周期:'), 'no selected-profile detail without profiles')

  // Only a rejected unified model (no active): first unified is used, reasons and negative net are shown.
  app.setStatus(uBaseStatus({
    service: { ok: true, error: null, activeVersion: null, nowMs: U_T0, device: 'cuda' },
    models: [{ version: 'ys-unified-rej', kind: 'unified', status: 'rejected', gatePassed: false, promotable: false, device: 'cuda', profiles: { '12h|1': { gate: { passed: false, reasons: ['val_net_mean_not_above_min'] }, metrics: { direction_accuracy: 0.44, val_net_mean: -0.0002, val_loss: 0.61, val_samples: 100, trades: 8 } } } }],
  }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  for (const needle of ['统一模型效果', 'rejected · 已拒绝', 'val_net_mean_not_above_min', '-2.0 bp', '未通过', '44.0%']) {
    assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)} for rejected-only unified state\n--- page ---\n${text.slice(0, 4000)}`)
  }

  // Model-level training_history + gate.profiles fallback. The device tile follows the
  // runtime /health device (cpu here); the model's training device stays in the tooltip.
  app.setStatus(uBaseStatus({
    service: { ok: true, error: null, activeVersion: 'ys-unified-b', nowMs: U_T0, device: 'cpu' },
    models: [{
      version: 'ys-unified-b', kind: 'unified', status: 'active', device: 'cuda:0',
      gate: { passed: true, profiles: { '12h|1': { passed: true, reasons: [] } } },
      metrics: { val_samples: 50 },
      training_history: [{ epoch: 1, train_loss: 0.8 }, { epoch: 2, train_loss: 0.6 }, { epoch: 3, train_loss: 0.5 }],
      profiles: { '12h|1': { timeframe: '12h', horizon_bars: 1, metrics: { direction_accuracy: 0.52, val_net_mean: 0.00005, val_loss: 0.48, val_samples: 50, trades: 20 }, val_curve: [{ entry_ms: U_T0, cum_net: 0 }, { entry_ms: U_T0 + U_MIN, cum_net: 0.00005 }, { entry_ms: U_T0 + 2 * U_MIN, cum_net: 0.0001 }] } },
    }],
  }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  for (const needle of ['CPU', '通过 1', '训练损失', '0.5', '+1.0 bp']) {
    assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)} for model-level history/gate fallback\n--- page ---\n${text.slice(0, 4000)}`)
  }

  // {train_loss:[...], val_loss:[...]} object shape + val loss overlay.
  app.setStatus(uBaseStatus({
    models: [{
      version: 'ys-unified-c', kind: 'unified', status: 'active',
      profiles: { '12h|1': {
        gate: { passed: true, reasons: [] },
        metrics: { direction_accuracy: 0.5, val_net_mean: 0, val_loss: 0.5, val_samples: 10, trades: 5 },
        training_history: { train_loss: [0.9, 0.7, 0.6], val_loss: [0.8, 0.75, 0.7] },
      } },
    }],
  }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('训练损失'), 'loss chart from {train_loss:[...]}')
  assert.ok(text.includes('3 点'), 'history point count')
  assert.ok(text.includes('训练 / 验证'), 'train/val legend')
  assert.equal(app.elementsOf('polyline').length, 2, 'train + val loss polylines')

  // Reasons may live only in unified gate.profiles[key] while profile.gate carries just {passed:false}.
  app.setStatus(uBaseStatus({
    models: [{
      version: 'ys-unified-d', kind: 'unified', status: 'rejected',
      gate: { passed: false, passed_profiles: [], rejected_profiles: ['12h|1'], profiles: { '12h|1': { passed: false, reasons: ['gate_profiles_only_reason'] } } },
      profiles: { '12h|1': { timeframe: '12h', horizon_bars: 1, gate: { passed: false }, metrics: { direction_accuracy: 0.41, val_net_mean: -0.0001, val_loss: 0.7, val_samples: 30, trades: 3 } } },
    }],
  }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('gate_profiles_only_reason'), 'reasons fall back to unified gate.profiles[key].reasons')
  assert.ok(text.includes('未通过'), 'failed gate from unified gate.profiles')
  assert.ok(text.includes('-1.0 bp'), 'negative net -0.0001 -> -1.0 bp')
  assertRenderClean(app.rt)
})

test('引擎命名（渲染）：显示 引擎 yuanshi + ys-unified-* 版本；旧 engine=unified 仍识别为统一模型卡片', async () => {
  const app = createCockpitHarness()
  app.setStatus(uBaseStatus({ models: [uOldYs(), uModelA()] }))
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  assert.ok(text.includes('引擎 yuanshi'), 'engine chip shows yuanshi')
  assert.ok(text.includes('ys-unified-20261218-a'), 'model version keeps the ys-unified-* family prefix')
  assert.ok(!/引擎\s*unified/.test(text), 'no 引擎 unified label')
  assert.ok(text.includes('统一模型效果'), 'unified panel shows for engine yuanshi')
  assert.ok(text.includes('版本前缀 ys-unified-* 是模型家族/训练版本'), 'engine/version relation is explained')

  // Legacy engine:'unified' alias -> same unified card, normalized engine label.
  app.setStatus(uBaseStatus({ engine: 'unified', config: { ...uBaseConfig(), engine: 'unified' }, models: [uOldYs(), uModelA()] }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('统一模型效果'), 'legacy engine=unified still renders the unified model card')
  assert.ok(text.includes('引擎 yuanshi'), 'legacy unified is displayed as yuanshi')
  assert.ok(!/引擎\s*unified/.test(text), 'legacy unified is never shown as 引擎 unified')
  assert.ok(text.includes('ys-unified-20261218-a'), 'legacy engine keeps ys-unified-* version display')

  // Legacy engine 'unified' without models -> same normalized empty state.
  app.setStatus(uBaseStatus({ engine: 'unified', config: { ...uBaseConfig(), engine: 'unified' }, models: [] }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('尚无统一模型'), 'legacy unified with no model shows the empty state')
  assert.ok(text.includes('引擎 yuanshi'), 'legacy unified empty state shows yuanshi')
  assert.ok(!/引擎\s*unified/.test(text))
})

test('运行提示（渲染）：无 CUDA / 强制 CPU / CUDA 未上报 / GPU 正常 / 服务离线不误报', async () => {
  const app = createCockpitHarness()
  const baseSvc = (extra) => ({ ok: true, error: null, activeVersion: 'ys-unified-20261218-a', nowMs: U_T0, device: 'cpu', ...extra })
  app.setStatus(uBaseStatus({ models: [uModelA()], service: baseSvc({ cudaAvailable: false }) }))
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  assert.ok(text.includes('未检测到可用 NVIDIA CUDA，统一模型正在 CPU 运行'), 'no-CUDA banner title')
  assert.ok(text.includes('requirements-gpu.txt'), 'CUDA PyTorch hint')
  assert.ok(text.includes('YUANSHI_DEVICE=auto'), 'auto device hint')
  assert.ok(text.includes('CPU（无 CUDA）'), 'device read-only label: CPU no CUDA')
  assert.ok(text.includes('推理设备: CPU（无 CUDA）'), 'device read-only line')
  assert.ok(text.includes('Windows 安装版仅支持 Windows'), 'Mac/Windows device note')
  assert.ok(!text.includes('GPU · CUDA 运行中'), 'no GPU-running strip on CPU')

  // cudaAvailable === true while device is cpu -> forced CPU hint.
  app.setStatus(uBaseStatus({ models: [uModelA()], service: baseSvc({ cudaAvailable: true }) }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('检测到 CUDA，但当前被强制使用 CPU'), 'forced-CPU banner title')
  assert.ok(text.includes('YUANSHI_DEVICE=cpu'), 'forced-CPU hint')
  assert.ok(text.includes('推理设备: CPU（已强制）'), 'device read-only label: CPU forced')
  assert.ok(!text.includes('未检测到可用 NVIDIA CUDA'), 'forced CPU must not claim CUDA is absent')

  // cudaAvailable == null -> CPU, CUDA status not reported.
  app.setStatus(uBaseStatus({ models: [uModelA()], service: baseSvc({ cudaAvailable: null }) }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('当前设备为 CPU（未上报 CUDA 状态）'), 'unknown-CUDA banner title')
  assert.ok(text.includes('推理设备: CPU（未上报 CUDA 状态）'), 'device read-only label: CPU unknown')
  assert.ok(!text.includes('未检测到可用 NVIDIA CUDA'), 'unknown CUDA must not be reported as no CUDA')

  // GPU normal -> light running strip, no CPU warnings.
  app.setStatus(uBaseStatus({ models: [uModelA()] }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('GPU · CUDA 运行中'), 'light GPU-running strip')
  assert.ok(text.includes('推理设备: GPU · CUDA'), 'device read-only label: GPU')
  assert.ok(!text.includes('未检测到可用 NVIDIA CUDA') && !text.includes('当前设备为 CPU'), 'no CPU warning on GPU')

  // Offline service + cpu device + missing cudaAvailable -> no CPU misreport based on undefined fields.
  app.setStatus(uBaseStatus({ models: [], service: { ok: false, error: 'connect ECONNREFUSED', activeVersion: null, nowMs: U_T0, device: 'cpu' } }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('服务错误'), 'existing service error remains')
  assert.ok(!text.includes('未检测到可用 NVIDIA CUDA') && !text.includes('当前设备为 CPU'), 'offline service must not produce CPU warnings from missing fields')
})

test('运行提示（渲染）：rules 引擎、fallback→rules/flat 原因映射、autoFallback 关闭提示', async () => {
  const app = createCockpitHarness()
  const gpuSvc = { ok: true, error: null, activeVersion: null, nowMs: U_T0, device: 'cuda', cudaAvailable: true }
  // rules engine: no unified card, no CPU warning, rules banner; rules_engine reason is not duplicated as a fallback banner.
  app.setStatus(uBaseStatus({
    engine: 'rules',
    config: { ...uBaseConfig(), engine: 'rules' },
    service: gpuSvc,
    forecasts: [], models: [], jobs: [],
    fallback: { active: true, from: 'rules', to: 'rules', reason: 'rules_engine' },
  }))
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  assert.ok(text.includes('当前为经典规则策略引擎（yuanxi.engine=rules）'), 'rules banner title')
  assert.ok(text.includes('YuanShi 模型不参与'), 'rules banner: model is not used')
  assert.ok(text.includes('切回 yuanshi（统一模型，默认）'), 'rules banner: how to switch back')
  assert.ok(!text.includes('统一模型效果'), 'rules engine must not show the unified model card')
  assert.ok(!text.includes('已自动回退到经典规则策略'), 'rules_engine must not duplicate the fallback banner')
  assert.ok(!text.includes('未检测到可用 NVIDIA CUDA'), 'rules engine must not show CPU warnings')
  assert.equal(app.elementsOf('select').find((s) => s.props['aria-label'] === '运行引擎')?.props.value, 'rules', 'engine draft synced to rules')

  // fallback to rules with mapped reasons.
  for (const [reason, label] of [['service_unavailable', '服务不可用'], ['no_active_model', '无 active 模型'], ['no_valid_forecast', '当前无有效预测'], ['model_error', '模型或预测刷新失败']]) {
    app.setStatus(uBaseStatus({
      models: [], forecasts: [], service: gpuSvc,
      fallback: { active: true, from: 'yuanshi', to: 'rules', reason },
    }))
    await app.refresh()
    assertRenderClean(app.rt)
    text = app.pageText()
    assert.ok(text.includes('当前没有可用模型信号，已自动回退到经典规则策略'), `fallback-rules banner for ${reason}`)
    assert.ok(text.includes(`原因：${label}`), `reason mapping for ${reason}`)
    assert.ok(text.includes('模型恢复后会自动切回'), 'fallback-rules recovery note')
  }

  // fallback to flat.
  app.setStatus(uBaseStatus({
    models: [], forecasts: [], service: gpuSvc,
    fallback: { active: true, from: 'yuanshi', to: 'flat', reason: 'no_valid_forecast' },
  }))
  await app.refresh()
  text = app.pageText()
  assert.ok(text.includes('当前没有可用模型信号，回退为不开新仓（flat）'), 'fallback-flat banner title')
  assert.ok(text.includes('已有仓位按退出规则管理'), 'fallback-flat body')
  assert.ok(text.includes('原因：当前无有效预测'), 'fallback-flat reason')

  // autoFallback=false + wouldFallback / fallback_disabled.
  app.setStatus(uBaseStatus({
    config: { ...uBaseConfig(), autoFallback: false },
    models: [], forecasts: [], service: gpuSvc,
    fallback: { active: false, from: 'yuanshi', to: 'rules', reason: 'fallback_disabled', wouldFallback: true },
  }))
  await app.refresh()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('模型暂无可用信号，且自动回退已关闭（autoFallback=false）'), 'autoFallback-off banner title')
  assert.ok(text.includes('当前不会开新仓'), 'autoFallback-off body')
  assert.ok(text.includes('把「模型不可用时」设为 rules'), 'autoFallback-off guidance')
  assert.ok(!text.includes('已自动回退到经典规则策略'), 'autoFallback off must not claim an automatic fallback happened')

  // autoFallback=false + specific no_valid_signal reason.
  app.setStatus(uBaseStatus({
    config: { ...uBaseConfig(), autoFallback: false },
    models: [], forecasts: [], service: gpuSvc,
    fallback: { active: false, from: 'yuanshi', to: 'rules', reason: 'no_valid_signal', wouldFallback: true },
  }))
  await app.refresh()
  text = app.pageText()
  assert.ok(text.includes('模型暂无可用信号，且自动回退已关闭（autoFallback=false）'), 'autoFallback-off banner for no_valid_signal')
  assert.ok(text.includes('原因：当前无有效信号'), 'autoFallback-off includes the specific reason')
})

test('运行设置（渲染）：保存 engine/fallbackEngine/autoFallback → POST config，刷新 status 并同步草稿；不清空模型', async () => {
  const app = createCockpitHarness()
  app.setStatus(uBaseStatus({ models: [uOldYs(), uModelA()] }))
  await app.boot()
  assertRenderClean(app.rt)
  const byAria = (type, label) => {
    const el = app.elementsOf(type).find((item) => item.props['aria-label'] === label)
    assert.ok(el, `missing ${type}[aria-label=${label}]\n--- page ---\n${app.pageText().slice(0, 3000)}`)
    return el
  }
  let engineSelect = byAria('select', '运行引擎')
  let fallbackSelect = byAria('select', '模型不可用时')
  let autoBox = byAria('input', '模型不可用时自动回退')
  assert.equal(engineSelect.props.value, 'yuanshi', 'engine draft defaults to yuanshi')
  assert.deepEqual(engineSelect.children.map((o) => o.props.value), ['yuanshi', 'mtf', 'ys', 'rules'], 'engine options')
  assert.deepEqual(fallbackSelect.children.map((o) => o.props.value), ['rules', 'flat'], 'fallbackEngine options')
  assert.equal(fallbackSelect.props.value, 'rules')
  assert.equal(autoBox.props.checked, true, 'autoFallback defaults to true')
  assert.ok(app.pageText().includes('保存后下一轮 tick 生效；修改引擎不会删除模型或状态'), 'save note')

  // edit controls, then save through the existing yuanxi config endpoint.
  engineSelect.props.onChange({ target: { value: 'rules' } })
  fallbackSelect.props.onChange({ target: { value: 'flat' } })
  autoBox.props.onChange({ target: { checked: false } })
  await app.settle()
  const before = app.requests.length
  const saveBtn = app.buttons().find((b) => app.textOf(b) === '保存运行设置')
  assert.ok(saveBtn, 'save runtime settings button')
  assert.equal(saveBtn.props.disabled === true, false, 'save button enabled')
  await saveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const after = app.requests.slice(before)
  const posts = after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/config')
  assert.equal(posts.length, 1, 'one config POST')
  assert.deepEqual(posts[0].body, { engine: 'rules', fallbackEngine: 'flat', autoFallback: false }, 'save body is exactly {engine, fallbackEngine, autoFallback}')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/status'), 'status is reloaded after save')
  assert.ok(app.pageText().includes('运行设置已保存'), 'saved notice')
  assert.ok(app.pageText().includes('统一模型效果'), 'saving engine settings does not clear the local model/status snapshot')

  // Server echoes the new config / status; drafts sync from status.config and the rules banner appears.
  app.setStatus(uBaseStatus({
    engine: 'rules',
    config: { ...uBaseConfig(), engine: 'rules', fallbackEngine: 'flat', autoFallback: false },
    forecasts: [], models: [], jobs: [],
    service: { ok: true, error: null, activeVersion: null, nowMs: U_T0, device: 'cuda', cudaAvailable: true },
    fallback: { active: true, from: 'rules', to: 'rules', reason: 'rules_engine' },
  }))
  await app.refresh()
  assertRenderClean(app.rt)
  engineSelect = byAria('select', '运行引擎')
  fallbackSelect = byAria('select', '模型不可用时')
  autoBox = byAria('input', '模型不可用时自动回退')
  assert.equal(engineSelect.props.value, 'rules', 'engine draft synced from status.config.engine')
  assert.equal(fallbackSelect.props.value, 'flat', 'fallbackEngine draft synced from status.config')
  assert.equal(autoBox.props.checked, false, 'autoFallback draft synced from status.config')
  assert.ok(app.pageText().includes('当前为经典规则策略引擎（yuanxi.engine=rules）'), 'rules banner after server switches engine')
})
