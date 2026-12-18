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
    has(/m\.kind === 'unified' \|\| \(m\.kind !== 'macro' && m\.profiles && typeof m\.profiles === 'object' && !Array\.isArray\(m\.profiles\)\)/, 'unified models should be detected by kind or non-array profiles (macro excluded)')
    has(/const unifiedModels = unifiedList\.filter\(isUnifiedModel\)/, 'unified models should be filtered out of the non-macro unifiedList')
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
    has(/m\.kind === 'unified' \|\| \(m\.kind !== 'macro' && m\.profiles && typeof m\.profiles === 'object' && !Array\.isArray\(m\.profiles\)\)/, 'model-family detection must stay unified/ys-unified-* with macro excluded')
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
  let SettingsComponent = null
  let settingsMeta = null
  let rootProps = null
  let settingsProps = null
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
  const timeouts = []
  const fakeSetTimeout = (fn, ms) => { const entry = { fn, ms, cleared: false }; timeouts.push(entry); return entry }
  const fakeClearTimeout = (entry) => { if (entry) entry.cleared = true }
  let macroPayload = { ok: true, running: false, pid: null, macro: { progress: null, report: null, online: null, run: null, logTail: [], logLines: 0 } }
  let macroFinetuneResponse = { ok: true, accepted: true, round: { accepted: true, reason: 'holdout improved' }, evolution: {} }
  let macroDeployResponse = { ok: true, pid: 4321 }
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
    if (route === '/d01/api/yuanxi/macro/status') return macroPayload ? jsonResponse(200, macroPayload) : jsonResponse(404, { ok: false, error: 'not found' })
    if (route === '/d01/api/yuanxi/macro/start' && method === 'POST') return jsonResponse(200, { ok: true, pid: 4321, startedAt: Date.now() })
    if (route === '/d01/api/yuanxi/macro/stop' && method === 'POST') return jsonResponse(200, { ok: true, stopped: true })
    if (route === '/d01/api/yuanxi/macro/finetune' && method === 'POST') return jsonResponse(200, macroFinetuneResponse)
    if (route === '/d01/api/yuanxi/macro/deploy' && method === 'POST') return jsonResponse(200, macroDeployResponse)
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
    fakeSetTimeout, fakeClearTimeout, FakeResizeObserver, FakeCustomEvent, console,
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
      if (meta?.name === 'plugins.bundle.config' && meta?.key === 'd01-suite') { SettingsComponent = component; settingsMeta = meta }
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
  settingsProps = settingsMeta && typeof settingsMeta.inject === 'function' ? settingsMeta.inject() : null

  async function boot() { renderNow(); await settle() }
  async function refresh() {
    const timer = intervals.find((item) => item.ms === 15000)
    assert.ok(timer, 'the main 15s poll interval should be registered')
    timer.fn()
    await settle()
  }
  async function macroPoll() {
    const timer = [...timeouts].reverse().find((item) => !item.cleared && (item.ms === 3000 || item.ms === 10000))
    assert.ok(timer, 'a macro poll timeout (3s running / 10s idle) should be scheduled')
    timer.cleared = true
    timer.fn()
    await settle()
  }
  function dispatchView(target) {
    windowObj.dispatchEvent({ type: 'd01:view', detail: { view: target } })
  }
  function dispatchEvent(type, detail) {
    windowObj.dispatchEvent({ type, detail })
  }
  // Render the host settings block (BundleSettings) with its own hook region so Cockpit's hook state is untouched.
  function renderSettings() {
    assert.ok(SettingsComponent, 'BundleSettings was not registered on plugins.bundle.config')
    const props = { ...(settingsProps && typeof settingsProps === 'object' ? settingsProps : {}), t: (key) => key }
    const savedCursor = rt.cursor
    rt.cursor = 5000
    try { return SettingsComponent(props) } finally { rt.cursor = savedCursor }
  }
  function elementsIn(node, type) {
    const out = []
    walk(node, (item) => { if (item.kind === 'el' && item.node.type === type) out.push(item.node) })
    return out
  }
  return {
    rt, boot, refresh, settle, requests, timeouts, macroPoll, dispatchView, dispatchEvent, renderSettings, elementsIn,
    setStatus(payload) { statusPayload = payload },
    setMacroStatus(payload) { macroPayload = payload },
    setMacroFinetuneResponse(payload) { macroFinetuneResponse = payload },
    setMacroDeployResponse(payload) { macroDeployResponse = payload },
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

// ── Macro training-room fixtures (/d01/api/yuanxi/macro/status) ──────────────
const uMacroIdle = () => ({ ok: true, running: false, pid: null, macro: { progress: null, report: null, online: null, run: null, logTail: [], logLines: 0 } })
const uMacroStatus = (macro, extra = {}) => ({ ok: true, running: false, pid: null, macro: { progress: null, report: null, online: null, run: null, logTail: [], logLines: 0, ...macro }, ...extra })
const uMacroRunning = () => ({
  ok: true, running: true, pid: 4321,
  macro: {
    progress: {
      ok: true, phase: 'training', message: 'epoch 3/10 训练中', pid: 4321, startedAt: U_T0, updatedAt: U_T0 + 90000, elapsedSec: 90, maxHours: 4,
      epoch: 3, totalEpochs: 10, seed: 1, seedsDone: 0,
      trainLoss: 0.4321, valAcc: 0.612, valNetMean: 0.0005, valHighConfAcc: 0.7, valHighConfCoverage: 0.25,
      bestEpoch: 3, bestValAcc: 0.62,
      testAcc: 0.605, testNetMean: 0.0004, testHighConfAcc: 0.69, testHighConfCoverage: 0.22,
      curves: { trainLoss: [0.9, 0.7, 0.4321], valAcc: [0.55, 0.58, 0.612], valHighConfAcc: [0.6, 0.65, 0.7] },
      data: { samples: 12345, features: 180, bars: 67890, dateRange: { start: '2026-01-01', end: '2026-12-01' }, profiles: 8 },
    },
    report: null, online: null, run: { id: 'run-1' },
    logTail: ['[12:00:00] fetching data', '{"ts": 1797000000000, "level": "info", "msg": "epoch 1/10 loss=0.9"}', 'epoch 3/10 loss=0.4321', 'validation acc=0.612'],
    logLines: 42,
  },
})
const uMacroReport = (over = {}) => ({
  ok: true, family: 'ys-macro', version: 'ys-macro-20261218-001', createdAt: U_T0, device: 'cuda', elapsedSec: 3600, epochs: 12,
  architecture: 'CNN-1D · 3 blocks', inputDim: 180, seqLen: 1440,
  data: { dateRange: { start: '2026-01-01', end: '2026-12-01' }, bars: 67890, samples: 12345, features: 180, symbols: ['BTCUSDT'], profiles: ['1h|1', '4h|1', '12h|1'] },
  overall: { acc: 0.612, netMean: 0.0004, highConfAcc: 0.688, highConfCoverage: 0.18, highConfSamples: 2222, samples: 12345 },
  confidence: { threshold: 0.7, coverage: 0.18, accuracy: 0.688, samples: 2222 },
  profiles: {
    '1h|1': { acc: 0.601, netMean: 0.0003, highConfAcc: 0.66, highConfCoverage: 0.15, highConfSamples: 600, samples: 4000 },
    '4h|1': { acc: 0.62, netMean: 0.0005, highConfAcc: 0.71, highConfCoverage: 0.2, highConfSamples: 1000, samples: 5000 },
    '12h|1': { acc: 0.63, netMean: -0.0001, highConfAcc: 0.58, highConfCoverage: 0.1, highConfSamples: 334, samples: 3345 },
  },
  online: { steps: 20, accepted: 12, rejected: 8, beforeAcc: 0.601, afterAcc: 0.628, streamRange: '2026-11-01 → 2026-12-01', notes: ['gated replay'] },
  sources: { binance: { rows: 60000 }, fred: { rows: 240 }, farside: { rows: 90 }, policy_docs: 'ok', dead_source: { ok: false } },
  notes: ['高置信度仅在覆盖样本上统计', '研究预览，不参与纸面决策'],
  limitations: ['非实盘反馈', '样本区间有限'],
  ...over,
})

// ── Deploy / 7-day paper loop / evolution / finetune fixtures ─────────────────
const uMacroDeploy = (over = {}) => ({
  active: true, version: 'ys-macro-20261218-001', modelPath: '/tmp/models/ys-macro-20261218-001.pt',
  profiles: ['4h', '8h', '12h', '24h'], threshold: 0.383, thresholdTier: '20', initialCapital: 100000,
  startedAt: U_T0, updatedAt: U_T0, days: 7, source: 'manual', ...over,
})
const uMacroLiveInfo = (over = {}) => ({
  running: true, state: 'running', pid: 4321,
  startedAt: Date.now() - 3600000,
  endsAt: Date.now() + 6 * 86400000 + 5 * 3600000 + 30 * 60000,
  days: 7, intervalSec: 60, lastTickAt: Date.now() - 30000, nextTickAt: Date.now() + 30000,
  ticks: 42, modelVersion: 'ys-macro-20261218-001', deployed: true,
  warmup: { forecasts: 120, outcomes: 80, trades: 30, from: U_T0 - 86400000, to: U_T0, done: true },
  forecasts: 150, outcomes: 100, trades: 40, closedTrades: 28, openPositions: 2,
  equity: 100250.5, initialCapital: 100000, returnPct: 0.25,
  accuracy: 0.61, highConfAccuracy: 0.688, highConfCoverage: 0.18, highConfSamples: 2222,
  experienceSamples: 80,
  evolution: { rounds: 4, accepted: 2, rejected: 2, lastAt: U_T0, lastAcceptedAt: U_T0 - 3600000 },
  lastFineTuneAt: U_T0, lastError: null, note: 'paper loop note', ...over,
})
const uMacroEvolution = (over = {}) => ({
  rounds: [
    { at: U_T0 - 4 * 3600000, versionBefore: 'ys-macro-001', versionAfter: 'ys-macro-002', samples: 80, holdoutSamples: 24, beforeAcc: 0.60, candidateAcc: 0.64, beforeNetMean: 0.0001, candidateNetMean: 0.0002, accepted: true, reason: 'holdout improved' },
    { at: U_T0 - 3 * 3600000, versionBefore: 'ys-macro-002', versionAfter: 'ys-macro-002', samples: 60, holdoutSamples: 20, beforeAcc: 0.64, candidateAcc: 0.62, beforeNetMean: 0.0002, candidateNetMean: 0.0001, accepted: false, reason: 'candidate did not beat holdout baseline' },
    { at: U_T0 - 2 * 3600000, versionBefore: 'ys-macro-002', versionAfter: 'ys-macro-003', samples: 90, holdoutSamples: 28, beforeAcc: 0.62, candidateAcc: 0.67, beforeNetMean: 0.0001, candidateNetMean: 0.0003, accepted: true, reason: 'holdout improved' },
    { at: U_T0 - 3600000, versionBefore: 'ys-macro-003', versionAfter: 'ys-macro-003', samples: 20, holdoutSamples: 6, beforeAcc: 0.66, candidateAcc: 0.65, beforeNetMean: 0.0002, candidateNetMean: 0.0002, accepted: false, reason: 'holdout samples below minimum' },
  ],
  accepted: 2, rejected: 2, lastAt: U_T0 - 3600000, lastAcceptedAt: U_T0 - 2 * 3600000, updatedAt: U_T0, ...over,
})
const uMacroLiveStatus = (over = {}) => uMacroStatus({
  report: uMacroReport(), deploy: uMacroDeploy(), live: uMacroLiveInfo(), evolution: uMacroEvolution(), liveRunning: true,
  ...over,
}, { running: false, pid: 4321 })
// Macro model versions as exposed by yuanxi.status: models[] with kind:'macro' (or yuanxi.macroModels).
const uMacroModels = () => [
  { version: 'ys-macro-20261217-191405', kind: 'macro', source: 'macro', status: 'archived', parent: null, created_at: '2026-12-17T19:14:05+08:00', modelPath: 'models/ys-macro-20261217-191405/model.pt', profiles: ['4h', '8h', '12h', '24h'], gate: { passed: true, note: 'macro deploy/fine-tune gate' }, active: false },
  { version: 'ys-macro-ft-20261217-191516', kind: 'macro', source: 'macro', status: 'archived', parent: 'ys-macro-20261217-191405', created_at: '2026-12-17T19:15:16+08:00', modelPath: 'models/ys-macro-ft-20261217-191516/model.pt', profiles: ['4h', '8h', '12h', '24h'], gate: { passed: true, note: 'macro deploy/fine-tune gate' }, active: false },
  { version: 'ys-macro-ft-20261218-064452', kind: 'macro', source: 'macro', status: 'active', parent: 'ys-macro-ft-20261217-191516', created_at: '2026-12-18T06:44:52+08:00', modelPath: 'models/ys-macro-ft-20261218-064452/model.pt', profiles: ['4h', '8h', '12h', '24h'], gate: { passed: true, note: 'macro deploy/fine-tune gate' }, active: true },
]
const uMacroEngineStatus = (over = {}) => uBaseStatus({
  engine: 'macro',
  config: { ...uBaseConfig(), engine: 'macro' },
  models: uMacroModels(),
  macroModels: uMacroModels(),
  service: { ...uBaseStatus().service, activeVersion: 'ys-macro-ft-20261218-064452' },
  ...over,
})
// Sidecar metadata (collector task-34): full-feature model with label/featureSet/paramCount/inputDim/threshold/metrics.
const uMacroFullVersion = 'ys-macro-20261218-081120'
const uMacroFullModel = (over = {}) => ({
  version: uMacroFullVersion, kind: 'macro', source: 'macro', status: 'archived', active: false,
  parent: 'ys-macro-ft-20261218-064452', created_at: '2026-12-18T08:11:20+08:00', modelPath: 'models/ys-macro-20261218-081120.pt',
  profiles: ['4h', '8h', '12h', '24h'], gate: { passed: true, note: 'macro deploy/fine-tune gate' },
  label: '全量模型 v2', featureSet: 'full', paramCount: 440354, inputDim: 341, threshold: 0.33975419,
  metrics: { overall_acc: 0.524, overall_net_mean: 0.0002, high_conf_acc: 0.531, high_conf_coverage: 0.268, high_conf_net_mean: 0.0003, tier10_acc: 0.49, tier10_coverage: 0.12 },
  ...over,
})
const uMacroFullModels = (fullActive) => {
  const base = uMacroModels().map((m) => ({ ...m, status: fullActive ? 'archived' : m.status, active: fullActive ? false : m.active }))
  const full = uMacroFullModel({ status: fullActive ? 'active' : 'archived', active: fullActive })
  return [full, ...base]
}
const uMacroFullEngineStatus = (fullActive = false) => uMacroEngineStatus({
  models: uMacroFullModels(fullActive),
  macroModels: uMacroFullModels(fullActive),
  service: { ...uBaseStatus().service, activeVersion: fullActive ? uMacroFullVersion : 'ys-macro-ft-20261218-064452' },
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
  assert.deepEqual(engineSelect.children.map((o) => o.props.value), ['yuanshi', 'macro', 'mtf', 'ys', 'rules'], 'engine options include macro')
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

test('元始训练室接线：独立 3s/10s 轮询、start/stop body、研究预览/65% 免责声明与只读边界', () => {
  const has = (pattern, message) => assert.ok(pattern.test(source), message)
  has(/\/yuanxi\/macro\/status`/, 'macro status endpoint')
  has(/`\$\{QUANT_API\}\/yuanxi\/macro\/\$\{suffix\}`/, 'macro start/stop endpoint')
  has(/credentials: 'same-origin'/, 'same-origin credentials on macro POSTs')
  has(/\{ maxHours: 4, quick: true, online: false \} : \{ maxHours: 4, quick: false, online: true \}/, 'start/quick bodies')
  has(/macroPollIsRunning\(data\) \? 3000 : 10000/, '3s running / 10s idle polling')
  has(/if \(view !== 'yuanxi'\) return/, 'macro poll only while on the yuanxi view')
  has(/if \(timer\) clearTimeout\(timer\)/, 'macro timer cleanup')
  has(/\[view, macroReload\]/, 'start/stop immediate reload')
  has(/if \(macroBusyRef\.current\) return/, 'busy guard against concurrent clicks')
  has(/'data-macro-card': 'true'/, 'data-macro-card attribute')
  has(/'data-macro-report': 'true'/, 'data-macro-report attribute')
  has(/'data-macro-live': 'true'/, 'data-macro-live attribute')
  has(/'data-macro-online': 'true'/, 'data-macro-online attribute')
  has(/'data-macro-logs': 'true'/, 'data-macro-logs attribute')
  has(/'data-macro-curves': 'true'/, 'data-macro-curves attribute')
  has(/'data-macro-goal': mGoal\.reached/, 'data-macro-goal attribute')
  has(/cockpit\.yuanxi\.macro\.goal\.reached/, '65% target reached key')
  has(/cockpit\.yuanxi\.macro\.goal\.missed/, '65% target missed key')
  has(/65% 是目标，不是保证/, '65% is a target, not a guarantee')
  has(/训练本身只写 state\/yuanxi\/macro\//, 'training itself only writes state/yuanxi/macro/')
  has(/engine=macro 的主纸面\/实盘都使用部署模型/, 'engine=macro main paper/live uses the deployed model')
  has(/\(acc <= 1 \? acc \* 100 : acc\) >= 65/, '65% threshold is a measured comparison, not an assumption')
  for (const phase of ['fetching', 'training', 'validating', 'online', 'done', 'stopped', 'error', 'idle', 'running']) {
    assert.ok(zhKeys.has(`cockpit.yuanxi.macro.phase.${phase}`), `missing zh macro phase key: ${phase}`)
    assert.ok(enKeys.has(`cockpit.yuanxi.macro.phase.${phase}`), `missing en macro phase key: ${phase}`)
  }
  // Macro actions use their own same-origin fetch, not postJson / yxAct; no new timer in the yuanxi 15s poll.
  assert.ok(!/postJson\([^)]*macro/.test(source), 'macro actions must not use postJson')
  assert.ok(!/yxAct\([^)]*macro/.test(source), 'macro actions must not reuse yxAct')
})

test('元始训练室（渲染）：空态含研究预览/65% 目标免责声明与开始按钮；长训/快速验证 POST body 正确并立即刷新', async () => {
  const app = createCockpitHarness()
  app.setMacroStatus(uMacroIdle())
  await app.boot()
  assertRenderClean(app.rt)
  const text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 4000)}`)
  has('元始训练室 · 宏观增强模型')
  has('研究预览')
  has('CNN + 多源宏观')
  has('开始 4 小时长训')
  has('快速验证')
  has('K 线 / 时间 / 油 / 美元')
  has('训练本身只写 state/yuanxi/macro/')
  has('上线后（deploy active）训练室 / 元始宏观模拟盘与主引擎 engine=macro 的主纸面/实盘都使用部署模型')
  has('65% 是目标，不是保证')
  assert.ok(!text.includes('停止训练'), 'no stop button in empty state')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-macro-card'] === 'true'), 'data-macro-card present')
  assert.ok(!app.elementsOf('div').some((el) => el.props['data-macro-report']), 'no report section in empty state')
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 10000), 'idle macro poll scheduled every 10s')

  // Start 4-hour training.
  const startBtn = app.buttons().find((b) => app.textOf(b) === '开始 4 小时长训')
  assert.ok(startBtn, 'start-4h button present')
  const before = app.requests.length
  await startBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const after = app.requests.slice(before)
  const startPosts = after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/start')
  assert.equal(startPosts.length, 1, 'one macro start POST')
  assert.deepEqual(startPosts[0].body, { maxHours: 4, quick: false, online: true }, '4h start body')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/macro/status'), 'macro status reloaded after start')
  assert.ok(app.pageText().includes('已开始 4 小时长训'), 'started notice')

  // Quick validation.
  const quickBtn = app.buttons().find((b) => app.textOf(b) === '快速验证')
  assert.ok(quickBtn, 'quick button present')
  const before2 = app.requests.length
  await quickBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const quickPosts = app.requests.slice(before2).filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/start')
  assert.equal(quickPosts.length, 1, 'one macro quick POST')
  assert.deepEqual(quickPosts[0].body, { maxHours: 4, quick: true, online: false }, 'quick validation body')
  assert.ok(app.pageText().includes('已开始快速验证'), 'quick notice')

  // The next macro poll picks up the running status and switches to the 3s cadence.
  app.setMacroStatus(uMacroRunning())
  await app.macroPoll()
  assertRenderClean(app.rt)
  assert.ok(app.pageText().includes('训练中'), 'poll updates to the running state')
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 3000), 'running macro poll scheduled every 3s')
})

test('元始训练室（渲染）：运行中显示阶段/epoch/耗时/进度/指标/三张实时曲线/日志/数据；停止 POST', async () => {
  const app = createCockpitHarness()
  app.setMacroStatus(uMacroRunning())
  await app.boot()
  assertRenderClean(app.rt)
  const text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 5000)}`)
  has('训练中')
  has('epoch 3 / 10')
  has('耗时 1m 30s / 4h')
  has('seed 1')
  has('已完成 seed 0')
  has('30%')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-macro-progress'] === 'determinate' && String(el.props.style?.width) === '30%'), 'determinate progress bar at 30%')
  has('train loss')
  has('0.4321')
  has('val acc')
  has('61.2%')
  has('val 高置信度 acc')
  has('70.0% · 覆盖 25.0%')
  has('val_net_mean')
  has('+5.0 bp')
  has('最佳 epoch / val acc')
  has('3 · 62.0%')
  has('test acc')
  has('60.5%')
  has('test net')
  has('+4.0 bp')
  has('test 高置信度 acc')
  has('69.0% · 覆盖 22.0%')
  has('训练损失（实时）')
  has('验证准确率（实时）')
  has('高置信度准确率（实时）')
  assert.equal(app.elementsOf('polyline').length, 3, 'three live curve polylines (loss / acc / high-conf acc)')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-macro-curves'] === 'true'), 'data-macro-curves present')
  has('训练日志')
  has('epoch 3/10 loss=0.4321')
  has('epoch 1/10 loss=0.9')
  has('[info]')
  has('最后 10 行 · 4/42 行')
  has('样本 12345')
  has('特征 180')
  has('K 线 67890')
  has('周期 8')
  has('区间 01-01')
  has('停止训练')
  assert.ok(!text.includes('开始 4 小时长训'), 'no start button while running')
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 3000), 'running state polls every 3s')

  const before = app.requests.length
  const stopBtn = app.buttons().find((b) => app.textOf(b) === '停止训练')
  assert.ok(stopBtn, 'stop button present')
  await stopBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const after = app.requests.slice(before)
  const stops = after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/stop')
  assert.equal(stops.length, 1, 'one macro stop POST')
  assert.deepEqual(stops[0].body, {}, 'stop body is {}')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/macro/status'), 'macro status reloaded after stop')
  assert.ok(app.pageText().includes('已请求停止训练'), 'stop notice')
})

test('元始训练室（渲染）：report 展示版本/整体/逐 profile 表/65% 真实标注/online/sources/notes；<65% 不写成达成', async () => {
  const app = createCockpitHarness()
  app.setMacroStatus(uMacroStatus({ report: uMacroReport() }))
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 6000)}`)
  has('训练结果')
  has('版本 ys-macro-20261218-001')
  has('设备 cuda')
  has('耗时 1h 0m')
  has('架构 CNN-1D · 3 blocks')
  has('输入维度 180')
  has('seqLen 1440')
  has('epochs 12')
  has('目标 65%：整体 / 高置信度实测见报告；未达到会如实显示。')
  has('达到 65% 目标（覆盖 18.0%，2222 样本；高置信度准确率 68.8%）')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-macro-goal'] === 'reached'), 'goal marked reached (68.8% >= 65%)')
  has('整体方向准确率')
  has('61.2%')
  has('整体 netMean')
  has('+4.0 bp')
  has('整体高置信度 acc')
  has('68.8% · 覆盖 18.0%')
  has('整体样本')
  has('12345')
  has('高置信度口径: 阈值 70.0% · 覆盖 18.0% · 准确率 68.8% · 样本 2222')
  const rows = app.elementsOf('tr').filter((tr) => tr.props['data-macro-profile'])
  assert.deepEqual(rows.map((tr) => tr.props['data-macro-profile']), ['1h|1', '4h|1', '12h|1'], 'profile rows sorted by timeframe')
  has('1h · H1')
  has('66.0% · 覆盖 15.0% · 600 样本')
  has('71.0% · 覆盖 20.0% · 1000 样本')
  has('58.0% · 覆盖 10.0% · 334 样本')
  has('+3.0 bp')
  has('+5.0 bp')
  has('-1.0 bp')
  has('4000')
  has('5000')
  has('3345')
  has('在线适应（历史回放 + 门控，非实盘反馈）')
  has('steps 20')
  has('accepted 12')
  has('rejected 8')
  has('before → after acc 60.1% → 62.8%')
  has('2026-11-01 → 2026-12-01')
  has('gated replay')
  has('数据来源')
  has('binance (60000)')
  has('fred (240)')
  has('farside (90)')
  has('policy_docs (ok)')
  has('dead_source (不可用)')
  has('高置信度仅在覆盖样本上统计')
  has('研究预览，不参与纸面决策')
  has('非实盘反馈')
  has('样本区间有限')
  assert.ok(app.buttons().some((b) => app.textOf(b) === '重新训练（4 小时）'), 'retrain button after report')
  assert.ok(app.buttons().some((b) => app.textOf(b) === '快速验证'), 'quick button after report')
  assert.ok(!app.buttons().some((b) => app.textOf(b) === '停止训练'), 'no stop button when idle with a report')

  // Below-65% report: honest miss, coverage/samples shown, no target-met claim; array profiles + online:null tolerated.
  app.setMacroStatus(uMacroStatus({
    report: uMacroReport({
      overall: { acc: 0.58, netMean: -0.0001, highConfAcc: 0.612, highConfCoverage: 0.3, highConfSamples: 600, samples: 800 },
      confidence: { threshold: 0.7, coverage: 0.3, accuracy: 0.612, samples: 600 },
      profiles: [{ profile: '12h|1', acc: 0.6, netMean: 0.0002, highConfAcc: 0.55, highConfCoverage: 0.2, samples: 500 }],
      online: null,
    }),
  }))
  await app.macroPoll()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('未达到 65% — 真实结果'), 'miss shown as the actual result')
  assert.ok(text.includes('高置信度准确率 61.2%'), 'miss details include high-confidence accuracy')
  assert.ok(text.includes('覆盖 30.0%'), 'miss details include coverage')
  assert.ok(text.includes('600 样本'), 'miss details include high-confidence sample count')
  assert.ok(!text.includes('达到 65% 目标'), 'below-65% report must not claim the target is met')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-macro-goal'] === 'missed'), 'goal marked missed')
  assert.ok(text.includes('尚未运行在线适应'), 'no online adaptation shown as not run')
  assert.ok(app.elementsOf('tr').some((tr) => tr.props['data-macro-profile'] === '12h|1'), 'array-shaped report.profiles tolerated')
  assert.ok(!text.includes('gated replay'), 'previous online data is replaced')

  // Running with a previous report: live progress and the last report are both kept visible.
  app.setMacroStatus(uMacroStatus({ progress: uMacroRunning().macro.progress, report: uMacroReport(), logTail: ['live log line'] }, { running: true, pid: 4321 }))
  await app.macroPoll()
  assertRenderClean(app.rt)
  const divs = app.elementsOf('div')
  assert.ok(divs.some((el) => el.props['data-macro-train-live'] === 'true'), 'training live section while running')
  assert.ok(divs.some((el) => el.props['data-macro-report'] === 'true'), 'previous report kept while running')
  assert.ok(app.pageText().includes('训练结果'), 'previous report content stays visible')
  assert.ok(app.pageText().includes('live log line'), 'live log is shown')
})

test('元始训练室（渲染）：轮询失败保留旧数据并显示轻量错误；切走视图清理计时器、切回重新拉取', async () => {
  const app = createCockpitHarness()
  app.setMacroStatus(uMacroStatus({ report: uMacroReport() }))
  await app.boot()
  assertRenderClean(app.rt)
  assert.ok(app.pageText().includes('训练结果'), 'report rendered')
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 10000), 'idle macro timer armed')

  // Leaving the yuanxi view clears macro timers and hides the card.
  app.dispatchView('market')
  await app.settle()
  assert.ok(!app.pageText().includes('元始训练室'), 'macro card hidden outside the yuanxi view')
  assert.ok(app.timeouts.every((t) => t.cleared), 'macro poll timers cleared when leaving the yuanxi view')

  // Coming back arms a fresh poll and renders the card again.
  app.dispatchView('yuanxi')
  await app.settle()
  assertRenderClean(app.rt)
  assert.ok(app.pageText().includes('元始训练室'), 'macro card returns with the yuanxi view')
  assert.ok(app.timeouts.some((t) => !t.cleared && (t.ms === 3000 || t.ms === 10000)), 'macro poll timer re-armed on return')

  // A failed poll shows a light error but keeps the previous report; polling falls back to 10s.
  app.setMacroStatus(null)
  await app.macroPoll()
  assertRenderClean(app.rt)
  const text = app.pageText()
  assert.ok(text.includes('训练室状态读取失败'), 'light status error shown')
  assert.ok(text.includes('404'), 'error detail shown')
  assert.ok(text.includes('训练结果'), 'previous report retained after a poll failure')
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 10000), 'failed poll retries at the idle 10s cadence')
})

test('上线与 7 天模拟盘（渲染）：旧 macro 无 deploy/live 字段兼容 + 未上线空态；上线按钮 POST deploy 并立即刷新', async () => {
  const app = createCockpitHarness()
  // Old macro shape: report only, no deploy/live/evolution fields -> must still render and show the "not deployed" state.
  app.setMacroStatus(uMacroStatus({ report: uMacroReport() }))
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 5000)}`)
  has('上线与 7 天模拟盘')
  has('当前未上线：deploy.active=false')
  has('主引擎若为 engine=macro 将无宏观信号（不会用宏观模型下单）')
  has('独立研究账户')
  has('上线模型并启动 7 天模拟盘')
  has('微调模型（经验回放 + 门控）')
  has('尚无微调记录；模拟盘积累到 min-experience 后会在后台/手动触发')
  has('元始宏观模拟盘是独立研究账户')
  has('主 D-01 在 engine=macro 时使用同一部署模型进行主纸面/实盘')
  has('交易模式 paper 为纸面，live 且启用密钥才实盘')
  has('warmup 是历史回放')
  has('不保证盈利')
  has('训练结果')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-macro-live'] === 'true' && el.props['data-macro-deploy'] === 'true'), 'data-macro-live section present on the old shape')
  assert.ok(!app.buttons().some((b) => app.textOf(b) === '下线并停止模拟盘'), 'no undeploy button when not deployed')
  assert.ok(!app.buttons().some((b) => app.textOf(b) === '启动 7 天模拟盘'), 'no live-start button when not deployed')
  assert.ok(!app.buttons().some((b) => app.textOf(b) === '停止模拟盘'), 'no live-stop button when not deployed')

  const before = app.requests.length
  const depBtn = app.buttons().find((b) => app.textOf(b) === '上线模型并启动 7 天模拟盘')
  assert.ok(depBtn, 'deploy & start button present')
  await depBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const after = app.requests.slice(before)
  const depPosts = after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/deploy')
  assert.equal(depPosts.length, 1, 'one macro deploy POST')
  assert.deepEqual(depPosts[0].body, { active: true, days: 7, startLive: true }, 'deploy body')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/macro/status'), 'status reloaded after deploy')
  assert.ok(app.pageText().includes('已上线并启动 7 天模拟盘'), 'deploy notice')

  // The mocked status now shows deploy.active/live running -> UI switches to live state and 3s polling.
  app.setMacroStatus(uMacroLiveStatus())
  await app.macroPoll()
  assertRenderClean(app.rt)
  text = app.pageText()
  has('已上线：ys-macro-20261218-001')
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 3000), 'deploy.active / liveRunning polls every 3s')
})

test('上线与 7 天模拟盘（渲染）：已上线+运行中展示版本/阈值/剩余/权益/准确率/高置信度/经验/evolution；停止与下线 POST', async () => {
  const app = createCockpitHarness()
  app.setMacroStatus(uMacroLiveStatus({ live: uMacroLiveInfo({ lastError: 'tick timeout (warn)' }) }))
  await app.boot()
  assertRenderClean(app.rt)
  const text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 7000)}`)
  has('上线与 7 天模拟盘')
  has('已上线：ys-macro-20261218-001')
  has('阈值 |p-0.5| ≥ 0.383')
  has('20% 高置信度档')
  has('周期 4h / 8h / 12h / 24h')
  has('上线时间 ')
  has('模拟盘: 运行中')
  has('运行窗口: ')
  has('剩余 6 天 5 小时')
  has('总时长: 7 天')
  has('ticks 42')
  has('预测 150')
  has('结果 100')
  has('模拟交易 40')
  has('持仓 2')
  has('权益（初始 100,000.00）')
  has('100,250.50')
  has('收益率')
  has('+0.25%')
  has('整体准确率')
  has('61.0%')
  has('高置信度 acc')
  has('68.8% · 覆盖 18.0% · 2222 样本')
  has('经验样本')
  has('已接受 2 · 已拒绝 2')
  has('已平仓')
  has('28')
  has('最近微调: ')
  has('最近晋升: ')
  has('最近错误: tick timeout (warn)')
  has('预热（历史回放，非实时） · 已完成')
  has('预测 120')
  has('paper loop note')
  has('自进化 rounds（经验回放 + 独立 holdout 门控）')
  has('ys-macro-001 → ys-macro-002')
  has('60.0% → 64.0%')
  has('holdout 24')
  has('80 样本')
  has('holdout improved')
  has('candidate did not beat holdout baseline')
  has('holdout samples below minimum')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-evo-round'] === 'accepted').length, 2, 'two accepted rounds')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-evo-round'] === 'rejected').length, 2, 'two rejected rounds')
  has('元始宏观模拟盘是独立研究账户')
  has('不保证盈利')
  assert.ok(app.buttons().some((b) => app.textOf(b) === '停止模拟盘'), 'stop paper loop button')
  assert.ok(app.buttons().some((b) => app.textOf(b) === '下线并停止模拟盘'), 'undeploy button')
  assert.ok(app.buttons().some((b) => app.textOf(b) === '微调模型（经验回放 + 门控）'), 'finetune button')
  assert.ok(!app.buttons().some((b) => app.textOf(b) === '启动 7 天模拟盘'), 'no start button while running')
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 3000), 'live running polls every 3s')

  // Stop the paper loop only (model stays deployed): POST macro/live/stop {}.
  const beforeStop = app.requests.length
  const stopBtn = app.buttons().find((b) => app.textOf(b) === '停止模拟盘')
  await stopBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const afterStop = app.requests.slice(beforeStop)
  const stopPosts = afterStop.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/live/stop')
  assert.equal(stopPosts.length, 1, 'one live/stop POST')
  assert.deepEqual(stopPosts[0].body, {}, 'live/stop body is {}')
  assert.ok(afterStop.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/macro/status'), 'status reloaded after live/stop')
  assert.ok(app.pageText().includes('已停止模拟盘（保持上线状态）'), 'live-stopped notice')

  // Undeploy & stop: POST macro/deploy {active:false}.
  const beforeOff = app.requests.length
  const offBtn = app.buttons().find((b) => app.textOf(b) === '下线并停止模拟盘')
  assert.ok(offBtn, 'undeploy button still available')
  await offBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const afterOff = app.requests.slice(beforeOff)
  const offPosts = afterOff.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/deploy')
  assert.equal(offPosts.length, 1, 'one undeploy POST')
  assert.deepEqual(offPosts[0].body, { active: false }, 'undeploy body is {active:false}')
  assert.ok(afterOff.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/macro/status'), 'status reloaded after undeploy')
  assert.ok(app.pageText().includes('已下线并停止模拟盘'), 'undeploy notice')
})

test('上线与 7 天模拟盘（渲染）：已上线未运行显示「启动 7 天模拟盘」→ POST live/start {days:7}；deploy.active 也 3s 轮询', async () => {
  const app = createCockpitHarness()
  app.setMacroStatus(uMacroStatus({
    report: uMacroReport(),
    deploy: uMacroDeploy(),
    live: uMacroLiveInfo({ running: false, state: 'stopped', ticks: 12, equity: 100100, lastError: null }),
    evolution: uMacroEvolution(),
    liveRunning: false,
  }))
  await app.boot()
  assertRenderClean(app.rt)
  const text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 5000)}`)
  has('已上线：ys-macro-20261218-001')
  has('模拟盘: 已停止')
  has('启动 7 天模拟盘')
  has('下线并停止模拟盘')
  assert.ok(!app.buttons().some((b) => app.textOf(b) === '停止模拟盘'), 'no live-stop button when stopped')
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 3000), 'deploy.active alone uses the 3s cadence')

  const before = app.requests.length
  const startBtn = app.buttons().find((b) => app.textOf(b) === '启动 7 天模拟盘')
  assert.ok(startBtn, 'live-start button present')
  await startBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const after = app.requests.slice(before)
  const startPosts = after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/live/start')
  assert.equal(startPosts.length, 1, 'one live/start POST')
  assert.deepEqual(startPosts[0].body, { days: 7 }, 'live/start body is {days:7}')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/macro/status'), 'status reloaded after live/start')
  assert.ok(app.pageText().includes('已启动 7 天模拟盘'), 'live-started notice')
})

test('上线与 7 天模拟盘（渲染）：微调 POST finetune {}，显示 accepted / 被拒绝+原因并刷新；错误显示且保留旧数据', async () => {
  const app = createCockpitHarness()
  app.setMacroStatus(uMacroLiveStatus())
  await app.boot()
  assertRenderClean(app.rt)

  // accepted
  app.setMacroFinetuneResponse({ ok: true, accepted: true, round: { accepted: true, reason: 'holdout improved', versionBefore: 'ys-macro-001', versionAfter: 'ys-macro-004', beforeAcc: 0.61, candidateAcc: 0.66 }, evolution: { accepted: 3, rejected: 2 } })
  let before = app.requests.length
  let ftBtn = app.buttons().find((b) => app.textOf(b) === '微调模型（经验回放 + 门控）')
  assert.ok(ftBtn, 'finetune button present')
  await ftBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  let after = app.requests.slice(before)
  const ftPosts = after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/finetune')
  assert.equal(ftPosts.length, 1, 'one finetune POST')
  assert.deepEqual(ftPosts[0].body, {}, 'finetune body is {}')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/macro/status'), 'status reloaded after finetune')
  let text = app.pageText()
  assert.ok(text.includes('微调已接受（accepted）'), 'accepted verdict shown')
  assert.ok(text.includes('holdout improved'), 'accepted reason shown')
  assert.ok(text.includes('微调完成'), 'finetune done notice')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-macro-ft-result'] === 'accepted'), 'ft result attr accepted')

  // rejected: current version kept, reason shown.
  app.setMacroFinetuneResponse({ ok: true, accepted: false, round: { accepted: false, reason: 'candidate did not beat holdout baseline' }, evolution: {} })
  before = app.requests.length
  ftBtn = app.buttons().find((b) => app.textOf(b) === '微调模型（经验回放 + 门控）')
  await ftBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  after = app.requests.slice(before)
  assert.equal(after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/finetune').length, 1, 'one rejected finetune POST')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/macro/status'), 'status reloaded after rejected finetune')
  text = app.pageText()
  assert.ok(text.includes('微调被拒绝，保留当前版本'), 'rejected verdict shown')
  assert.ok(text.includes('candidate did not beat holdout baseline'), 'rejected reason shown')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-macro-ft-result'] === 'rejected'), 'ft result attr rejected')

  // error: message shown, old status/report data retained, buttons usable again.
  app.setMacroFinetuneResponse({ ok: false, error: 'finetune busy' })
  ftBtn = app.buttons().find((b) => app.textOf(b) === '微调模型（经验回放 + 门控）')
  await ftBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('微调失败: finetune busy'), 'finetune error shown')
  assert.ok(text.includes('训练结果'), 'old report/status data retained after finetune error')
})

test('模型版本（渲染）：engine=macro 时宏观版本组显示 3 个 ys-macro 版本/当前部署/归档/父版本/创建时间/profiles/门控，无晋升/回退/拒绝按钮', async () => {
  const app = createCockpitHarness()
  app.setStatus(uMacroEngineStatus())
  await app.boot()
  assertRenderClean(app.rt)
  const text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 8000)}`)
  has('模型版本')
  has('宏观研究模型 · 主引擎当前部署')
  has('宏观研究模型')
  has('主 D-01 在 engine=macro 时使用当前部署版本进行主纸面 / 实盘')
  has('独立元始宏观模拟盘也使用同一部署模型')
  has('交易模式为 paper 时是纸面，live 且启用密钥才实盘')
  has('宏观版本可在此手动部署 / 回退')
  has('切换版本后，旧版本在本 slot 的 live 预测会被忽略')
  has('ys-macro-20261217-191405')
  has('ys-macro-ft-20261217-191516')
  has('ys-macro-ft-20261218-064452')
  has('active · 当前部署')
  has('archived · 归档')
  has('父版本 ys-macro-ft-20261217-191516')
  has('父版本 —')
  has('创建时间 ')
  has('profiles 4h / 8h / 12h / 24h')
  has('门控: macro deploy/fine-tune gate')
  const macroGroup = app.elementsOf('div').find((el) => el.props['data-macro-models'] === 'true')
  assert.ok(macroGroup, 'data-macro-models group present')
  assert.equal(macroGroup.props['data-macro-models-engine'], 'macro', 'macro group knows the active engine')
  const macroRows = app.elementsOf('div').filter((el) => el.props['data-macro-model-version'])
  assert.deepEqual(macroRows.map((r) => r.props['data-macro-model-version']), ['ys-macro-20261217-191405', 'ys-macro-ft-20261217-191516', 'ys-macro-ft-20261218-064452'], 'macro models rendered in order, deduped across macroModels + models')
  assert.equal(macroRows.length, 3, 'exactly three macro versions')
  assert.equal(macroRows[0].props['data-macro-model-status'], 'archived')
  assert.equal(macroRows[1].props['data-macro-model-status'], 'archived')
  assert.equal(macroRows[2].props['data-macro-model-status'], 'active')
  const deployButtons = app.buttons().filter((b) => b.props['data-macro-model-deploy'])
  assert.deepEqual(deployButtons.map((b) => b.props['data-macro-model-deploy']), ['ys-macro-20261217-191405', 'ys-macro-ft-20261217-191516'], 'archived macro rows get a manual deploy/rollback button; active row does not')
  assert.ok(deployButtons.every((b) => app.textOf(b) === '部署 / 回退到此版本'), 'deploy/rollback button label')
  for (const row of macroRows) {
    const rowText = app.textOf(row)
    if (row.props['data-macro-model-status'] === 'active') assert.ok(!rowText.includes('部署 / 回退到此版本'), 'active row has no deploy/rollback button')
    else assert.ok(rowText.includes('部署 / 回退到此版本'), 'archived row has a deploy/rollback button')
    assert.ok(!rowText.includes('晋升'), 'macro row has no unified promote action')
    assert.ok(!rowText.includes('拒绝'), 'macro row has no unified reject action')
  }
  const actionTexts = app.buttons().map((b) => app.textOf(b))
  assert.ok(!actionTexts.includes('回退'), 'no standalone unified rollback button for macro models')
  assert.ok(!actionTexts.includes('晋升'), 'no promote button for macro models')
  assert.ok(!actionTexts.includes('拒绝'), 'no reject button for macro models')
  assert.ok(!text.includes('统一模型效果'), 'unified effect card hidden for engine=macro')
  assert.ok(!text.includes('尚无统一模型'), 'no unified empty-state card for engine=macro')
  assert.ok(!text.includes('当前为经典规则策略引擎'), 'no rules banner for engine=macro')
  assert.ok(text.includes('ys-macro-ft-20261218-064452'), 'deployed macro version is visible')

  // Even if a residual unified model lingers in models[], engine=macro must not show the unified effect card.
  app.setStatus(uMacroEngineStatus({ models: [uModelA(), ...uMacroModels()], macroModels: [] }))
  await app.refresh()
  assertRenderClean(app.rt)
  assert.ok(!app.pageText().includes('统一模型效果'), 'unified effect stays hidden under engine=macro with a residual unified model')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-macro-model-version']).length, 3, 'macro rows still rendered')
})

test('模型版本（渲染）：yuanxi.macroModels 单独字段与 models[].kind=macro 合并去重；统一模型列表原逻辑不变，宏观项无操作按钮', async () => {
  const app = createCockpitHarness()
  app.setStatus(uBaseStatus({
    engine: 'yuanshi',
    models: [uOldYs(), uModelA(), ...uMacroModels().slice(-1)],
    macroModels: uMacroModels(),
  }))
  await app.boot()
  assertRenderClean(app.rt)
  const text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 8000)}`)
  has('统一模型效果')
  has('active · 生效中')
  has('ys-unified-20261218-a')
  has('ys-macro-20261217-191405')
  has('ys-macro-ft-20261217-191516')
  has('ys-macro-ft-20261218-064452')
  has('父版本 ys-macro-ft-20261217-191516')
  has('宏观研究模型')
  has('主 D-01 在 engine=macro 时使用当前部署版本进行主纸面 / 实盘')
  const macroRows = app.elementsOf('div').filter((el) => el.props['data-macro-model-version'])
  assert.equal(macroRows.length, 3, 'macroModels + models[kind=macro] merged and deduped to 3')
  for (const row of macroRows) {
    const rowText = app.textOf(row)
    assert.ok(!rowText.includes('晋升'), 'macro row has no unified promote action')
    assert.ok(!rowText.includes('拒绝'), 'macro row has no unified reject action')
  }
  const deployButtons = app.buttons().filter((b) => b.props['data-macro-model-deploy'])
  assert.deepEqual(deployButtons.map((b) => b.props['data-macro-model-deploy']), ['ys-macro-20261217-191405', 'ys-macro-ft-20261217-191516'], 'macroModels + models[kind=macro] archived rows get deploy buttons only once (deduped)')
  // Non-macro models still use the original unified list / actions logic.
  const unifiedRow = app.elementsOf('div').find((el) => !el.props['data-macro-model-version'] && app.textOf(el).includes('ys-unified-20261218-a') && app.textOf(el).includes('active · 生效中'))
  assert.ok(unifiedRow, 'unified model row still rendered by the original list logic')
})

test('引擎 macro（渲染）：下拉含 macro 选项与文案，切换并保存 POST engine=macro；同步草稿后统一模型卡隐藏、无 rules 误报', async () => {
  const app = createCockpitHarness()
  app.setStatus(uBaseStatus({ models: [uModelA()] }))
  await app.boot()
  assertRenderClean(app.rt)
  const byAria = (type, label) => {
    const el = app.elementsOf(type).find((item) => item.props['aria-label'] === label)
    assert.ok(el, `missing ${type}[aria-label=${label}]\n--- page ---\n${app.pageText().slice(0, 4000)}`)
    return el
  }
  let engineSelect = byAria('select', '运行引擎')
  assert.deepEqual(engineSelect.children.map((o) => o.props.value), ['yuanshi', 'macro', 'mtf', 'ys', 'rules'], 'engine options include macro')
  const macroOpt = engineSelect.children.find((o) => o.props.value === 'macro')
  assert.equal(app.textOf(macroOpt), 'macro · 元始宏观模型（当前部署）', 'macro engine option label')
  let text = app.pageText()
  assert.ok(text.includes('macro 使用元始训练室部署的 ys-macro-ft-*'), 'engine note explains macro deploy source')
  assert.ok(text.includes('与独立元始宏观模拟盘共用'), 'engine note explains shared deployed model')
  assert.ok(text.includes('不写入 unified registry'), 'engine note says macro is not in the unified registry')
  assert.ok(text.includes('统一模型效果'), 'starts on yuanshi with a unified model')

  engineSelect.props.onChange({ target: { value: 'macro' } })
  await app.settle()
  engineSelect = byAria('select', '运行引擎')
  assert.equal(engineSelect.props.value, 'macro', 'macro engine is accepted by draft normalization')
  const before = app.requests.length
  const saveBtn = app.buttons().find((b) => app.textOf(b) === '保存运行设置')
  assert.ok(saveBtn, 'save runtime settings button')
  await saveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const posts = app.requests.slice(before).filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/config')
  assert.equal(posts.length, 1, 'one config POST')
  assert.deepEqual(posts[0].body, { engine: 'macro', fallbackEngine: 'rules', autoFallback: true }, 'engine=macro saved through yuanxi config')

  // Server echoes engine=macro + macro model versions.
  app.setStatus(uMacroEngineStatus())
  await app.refresh()
  assertRenderClean(app.rt)
  engineSelect = byAria('select', '运行引擎')
  assert.equal(engineSelect.props.value, 'macro', 'engine draft synced to macro from status.config.engine')
  text = app.pageText()
  assert.ok(text.includes('引擎 macro'), 'status header engine chip shows macro')
  assert.ok(text.includes('active · 当前部署'), 'macro deploy version shown as active')
  assert.ok(text.includes('ys-macro-ft-20261218-064452'), 'deployed macro version visible')
  assert.ok(!text.includes('统一模型效果'), 'unified effect card hidden after switching to engine=macro')
  assert.ok(!text.includes('尚无统一模型'), 'no unified empty-state card for macro')
  assert.ok(!text.includes('当前为经典规则策略引擎'), 'no rules banner for macro')
})

test('设置入口（渲染）：BundleSettings 显示「元始模型 / 元始训练室」与「打开元始」，点击后切到元始页', async () => {
  assert.ok(source.includes("'data-open-yuanxi': 'true'"), 'settings entry has data-open-yuanxi')
  assert.ok(source.includes("addEventListener('d01-suite:open-yuanxi', onOpenYuanxi)"), 'cockpit listens for d01-suite:open-yuanxi')
  assert.ok(source.includes("removeEventListener('d01-suite:open-yuanxi', onOpenYuanxi)"), 'cockpit cleans up the open-yuanxi listener')
  const app = createCockpitHarness()
  await app.boot()
  app.dispatchView('market')
  await app.settle()
  assert.ok(!app.pageText().includes('元始训练室 · 宏观增强模型'), 'starts outside the yuanxi view')

  const settings = app.renderSettings()
  const settingsText = app.textOf(settings)
  assert.ok(settingsText.includes('元始模型 / 元始训练室'), 'settings shows the yuanxi section title')
  assert.ok(settingsText.includes('模型版本、手动部署 / 回退、7 天宏观模拟盘与自进化'), 'settings hint lists model versions / deploy / loop / evolution')
  assert.ok(settingsText.includes('主引擎 engine=macro 的主纸面 / 实盘'), 'settings hint explains engine=macro main paper/live')
  assert.ok(settingsText.includes('元始主菜单已在顶部导航'), 'settings hint points to the existing top-level YuanShi tab')
  assert.ok(settingsText.includes('不改变量化设置里的引擎'), 'settings hint says quant engine is not changed here')
  const openBtn = app.elementsIn(settings, 'button').find((b) => b.props['data-open-yuanxi'] === 'true')
  assert.ok(openBtn, 'data-open-yuanxi button present in settings')
  assert.equal(app.textOf(openBtn), '打开元始', 'settings entry button label')
  await openBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const text = app.pageText()
  assert.ok(text.includes('元始训练室 · 宏观增强模型'), 'clicking the settings entry switches to the yuanxi view')
  assert.ok(text.includes('模型版本'), 'model versions are visible after the shortcut')
  assert.ok(!text.includes('当前为经典规则策略引擎'), 'shortcut lands on yuanxi, not rules mode')
})

test('宏观模型手动部署/回退（渲染）：archived 行按钮 POST macro/deploy {active:true,version,days:7,startLive:true}；active 行无按钮；成功后切换/刷新；失败保留旧数据', async () => {
  const app = createCockpitHarness()
  const rollbackModels = (activeVersion) => uMacroModels().map((m) => ({ ...m, status: m.version === activeVersion ? 'active' : 'archived', active: m.version === activeVersion }))
  const rollbackStatus = (activeVersion) => uMacroEngineStatus({ models: rollbackModels(activeVersion), macroModels: rollbackModels(activeVersion), service: { ...uBaseStatus().service, activeVersion } })
  const target = 'ys-macro-ft-20261217-191516'
  app.setStatus(uMacroEngineStatus())
  app.setMacroStatus(uMacroLiveStatus())
  await app.boot()
  assertRenderClean(app.rt)
  let depBtns = app.buttons().filter((b) => b.props['data-macro-model-deploy'])
  assert.deepEqual(depBtns.map((b) => b.props['data-macro-model-deploy']), ['ys-macro-20261217-191405', 'ys-macro-ft-20261217-191516'], 'initially only archived rows have deploy/rollback buttons')
  assert.ok(!depBtns.some((b) => b.props['data-macro-model-deploy'] === 'ys-macro-ft-20261218-064452'), 'active row has no deploy/rollback button')

  // Server will echo the rolled-back deployment; update both mocks so the reloads pick it up.
  app.setStatus(rollbackStatus(target))
  app.setMacroStatus(uMacroLiveStatus({ deploy: uMacroDeploy({ version: target, startedAt: '2026-12-17T19:15:16+08:00' }), live: uMacroLiveInfo({ modelVersion: target }) }))
  const before = app.requests.length
  const targetBtn = depBtns.find((b) => b.props['data-macro-model-deploy'] === target)
  assert.ok(targetBtn, 'deploy button for the target archived version')
  assert.equal(app.textOf(targetBtn), '部署 / 回退到此版本', 'deploy/rollback button label')
  await targetBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const after = app.requests.slice(before)
  const posts = after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/deploy')
  assert.equal(posts.length, 1, 'one macro/deploy POST')
  assert.deepEqual(posts[0].body, { active: true, version: target, days: 7, startLive: true }, 'manual deploy/rollback body includes active/version/days/startLive')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/macro/status'), 'macro status reloaded after deploy/rollback')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/status'), 'yuanxi status (model versions) reloaded after deploy/rollback')
  let text = app.pageText()
  assert.ok(text.includes('已部署/回退到 ys-macro-ft-20261217-191516：主引擎下一 tick 使用；7 天 loop 下一 live 边界用新版本（已运行时不重启）'), 'rollback notice')
  assert.ok(text.includes('已上线：ys-macro-ft-20261217-191516'), 'deploy info reflects the new active version')
  const rows = app.elementsOf('div').filter((el) => el.props['data-macro-model-version'])
  const targetRow = rows.find((r) => r.props['data-macro-model-version'] === target)
  assert.equal(targetRow.props['data-macro-model-status'], 'active', 'target version becomes active')
  assert.ok(!app.textOf(targetRow).includes('部署 / 回退到此版本'), 'new active row has no deploy/rollback button')
  const oldActiveRow = rows.find((r) => r.props['data-macro-model-version'] === 'ys-macro-ft-20261218-064452')
  assert.equal(oldActiveRow.props['data-macro-model-status'], 'archived', 'old active version becomes archived')
  assert.ok(app.textOf(oldActiveRow).includes('部署 / 回退到此版本'), 'old active row now offers deploy/rollback')
  depBtns = app.buttons().filter((b) => b.props['data-macro-model-deploy'])
  assert.deepEqual(depBtns.map((b) => b.props['data-macro-model-deploy']).sort(), ['ys-macro-20261217-191405', 'ys-macro-ft-20261218-064452'].sort(), 'deploy buttons moved to archived versions')

  // Failure: error shown, previous deploy/model data retained, buttons still usable.
  app.setMacroDeployResponse({ ok: false, error: 'deploy busy' })
  const failBtn = app.buttons().find((b) => b.props['data-macro-model-deploy'] === 'ys-macro-20261217-191405')
  assert.ok(failBtn, 'another archived version still has a deploy button')
  await failBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  text = app.pageText()
  assert.ok(text.includes('上线失败: deploy busy'), 'deploy failure shown')
  assert.ok(text.includes('已上线：ys-macro-ft-20261217-191516'), 'previous deploy state retained after failure')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-macro-model-version']).length, 3, 'macro model rows retained after failure')
  assert.equal(app.buttons().filter((b) => b.props['data-macro-model-deploy']).length, 2, 'deploy buttons still present after failure')
})

test('预测状态（渲染）：低置信 / 等待 live / 版本切换 / 未上线 / 无 live 显示灰色非错误文案；真实 error 仍为错误', async () => {
  const row = (key, reason, extra = {}) => ({
    key, label: `${key.replace('USDT', '')}/USDT`, venue: 'binance', symbol: key.replace('USDT', ''),
    madeAt: U_T0 - 60000, entryMs: U_T0, validUntilMs: U_T0 + 3600000, valid: false, modelVersion: 'ys-macro-ft-20261218-064452',
    predictionId: `p-${key}`, direction: null, size: null, net: null, ...extra, reason,
  })
  const forecasts = [
    row('BTCUSDT', 'low_confidence'),
    row('ETHUSDT', 'awaiting_live'),
    row('SOLUSDT', 'version_mismatch'),
    row('BNBUSDT', 'deploy_inactive'),
    row('XRPUSDT', 'no_live_forecast', { madeAt: null, entryMs: null, predictionId: null }),
    row('ADAUSDT', 'no_forecast', { madeAt: null, entryMs: null, predictionId: null }),
    row('DOGEUSDT', 'validation_error', { error: 'bad forecast payload' }),
  ]
  const app = createCockpitHarness()
  app.setStatus(uBaseStatus({ engine: 'macro', config: { ...uBaseConfig(), engine: 'macro' }, forecasts, models: [] }))
  await app.boot()
  assertRenderClean(app.rt)
  const text = app.pageText()
  for (const label of ['低置信 · 不交易', '等待 live', '版本切换中 · 等待下一边界', '未上线', '等待 live 预测']) {
    assert.ok(text.includes(label), `missing forecast status label ${JSON.stringify(label)}`)
  }
  const rows = app.elementsOf('tr')
  const rowText = (key) => {
    const tr = rows.find((item) => app.textOf(item).includes(key))
    assert.ok(tr, `forecast row not found: ${key}`)
    return app.textOf(tr)
  }
  const expectBenign = (key, label) => {
    const t = rowText(key)
    assert.ok(t.includes(label), `${key} should show ${label}`)
    assert.ok(!t.includes('错误'), `${key} must not show a red error label`)
    assert.ok(!t.includes('no_live_forecast') && !t.includes('low_confidence') && !t.includes('awaiting_live') && !t.includes('version_mismatch') && !t.includes('deploy_inactive'), `${key} should not print the raw benign reason`)
  }
  expectBenign('BTCUSDT', '低置信 · 不交易')
  expectBenign('ETHUSDT', '等待 live')
  expectBenign('SOLUSDT', '版本切换中 · 等待下一边界')
  expectBenign('BNBUSDT', '未上线')
  expectBenign('XRPUSDT', '等待 live 预测')
  expectBenign('ADAUSDT', '等待 live 预测')
  const errText = rowText('DOGEUSDT')
  assert.ok(errText.includes('错误'), 'real error still shows the error label')
  assert.ok(errText.includes('bad forecast payload'), 'real error details still shown')
  assert.ok(source.includes("reason === 'low_confidence'") && source.includes("reason === 'version_mismatch'") && source.includes("reason === 'deploy_inactive'"), 'benign reason mappings present in source')
})

test('宏观模型 sidecar（渲染）：全量模型显示 label/featureSet/维度/参数/阈值/metrics；旧行保持原显示；active 行也显示阈值', async () => {
  const app = createCockpitHarness()
  app.setStatus(uMacroFullEngineStatus(false)) // full sidecar row is archived; old ft-064452 is active
  app.setMacroStatus(uMacroLiveStatus())
  await app.boot()
  assertRenderClean(app.rt)
  const rows = () => app.elementsOf('div').filter((el) => el.props['data-macro-model-version'])
  let fullRow = rows().find((r) => r.props['data-macro-model-version'] === uMacroFullVersion)
  assert.ok(fullRow, 'full model row present')
  assert.equal(fullRow.props['data-macro-model-label'], '全量模型 v2')
  assert.equal(fullRow.props['data-macro-model-feature-set'], 'full')
  assert.equal(fullRow.props['data-macro-model-threshold'], '0.33975419')
  assert.equal(fullRow.props['data-macro-model-status'], 'archived')
  let fullText = app.textOf(fullRow)
  for (const needle of ['全量模型 v2', '全量 · 含中国术数', '341 维 · 440,354 参数', '阈值 |p−0.5| ≥ 0.3398']) {
    assert.ok(fullText.includes(needle), `full row missing ${JSON.stringify(needle)}\n--- full row ---\n${fullText}`)
  }
  assert.ok(fullText.includes('overall 52.4% · hc20 53.1%@26.8%'), 'metrics summary: overall + hc20 with coverage')
  assert.ok(fullText.includes('tier10 49.0%@12.0%'), 'metrics summary: tier10')
  assert.ok(fullText.includes('net +2.0 bp'), 'metrics summary: net')
  assert.ok(fullText.includes('部署 / 回退到此版本'), 'archived full row has a deploy/rollback button')
  // Old rows without sidecar fields keep the legacy display (no label/feature/shape/threshold/metrics).
  const oldRows = rows().filter((r) => r.props['data-macro-model-version'] !== uMacroFullVersion)
  assert.equal(oldRows.length, 3)
  for (const row of oldRows) {
    const rt = app.textOf(row)
    assert.ok(!rt.includes('全量'), 'old row has no full/label chip')
    assert.ok(!rt.includes('阈值'), 'old row has no threshold text')
    assert.ok(!rt.includes('341 维') && !rt.includes('440,354'), 'old row has no sidecar shape')
    assert.ok(!rt.includes('overall '), 'old row has no metrics summary')
    assert.equal(row.props['data-macro-model-label'], undefined)
    assert.equal(row.props['data-macro-model-threshold'], undefined)
  }
  assert.ok(app.pageText().includes('active · 当前部署'))

  // Full model becomes active: keeps showing threshold/metrics and has no deploy button; old archived rows still have no threshold.
  app.setStatus(uMacroFullEngineStatus(true))
  app.setMacroStatus(uMacroLiveStatus({ deploy: uMacroDeploy({ version: uMacroFullVersion }), live: uMacroLiveInfo({ modelVersion: uMacroFullVersion }) }))
  await app.refresh()
  await app.macroPoll()
  assertRenderClean(app.rt)
  fullRow = rows().find((r) => r.props['data-macro-model-version'] === uMacroFullVersion)
  assert.equal(fullRow.props['data-macro-model-status'], 'active')
  fullText = app.textOf(fullRow)
  assert.ok(fullText.includes('阈值 |p−0.5| ≥ 0.3398'), 'active full row still shows its threshold')
  assert.ok(fullText.includes('341 维 · 440,354 参数'))
  assert.ok(fullText.includes('overall 52.4% · hc20 53.1%@26.8%'))
  assert.ok(!fullText.includes('部署 / 回退到此版本'), 'active full row has no deploy/rollback button')
  const archOld = rows().find((r) => r.props['data-macro-model-version'] === 'ys-macro-ft-20261218-064452')
  assert.equal(archOld.props['data-macro-model-status'], 'archived')
  assert.ok(app.textOf(archOld).includes('部署 / 回退到此版本'))
  assert.ok(!app.textOf(archOld).includes('阈值'), 'old archived row still has no threshold text')
  assert.ok(app.pageText().includes(`已上线：${uMacroFullVersion}`), 'macro deploy info reflects the active full model')
})

test('宏观模型手动部署（sidecar threshold）：全量归档行 POST 含 threshold 0.33975419，notice 带阈值；旧行无 threshold 仍不带', async () => {
  const app = createCockpitHarness()
  app.setStatus(uMacroFullEngineStatus(false))
  app.setMacroStatus(uMacroLiveStatus())
  await app.boot()
  assertRenderClean(app.rt)
  const fullBtn = app.buttons().find((b) => b.props['data-macro-model-deploy'] === uMacroFullVersion)
  assert.ok(fullBtn, 'archived full row deploy button')
  assert.ok(app.textOf(fullBtn).includes('部署 / 回退到此版本'))
  // Server echoes full model as the new active deployment.
  app.setStatus(uMacroFullEngineStatus(true))
  app.setMacroStatus(uMacroLiveStatus({ deploy: uMacroDeploy({ version: uMacroFullVersion }), live: uMacroLiveInfo({ modelVersion: uMacroFullVersion }) }))
  const before = app.requests.length
  await fullBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const after = app.requests.slice(before)
  const posts = after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/deploy')
  assert.equal(posts.length, 1, 'one macro/deploy POST')
  assert.deepEqual(posts[0].body, { active: true, version: uMacroFullVersion, days: 7, startLive: true, threshold: 0.33975419 }, 'full model deploy body includes the sidecar threshold')
  assert.equal(typeof posts[0].body.threshold, 'number', 'threshold is sent as a number')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/macro/status'), 'macro status reloaded')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/status'), 'yuanxi status reloaded')
  let text = app.pageText()
  assert.ok(text.includes(`已部署/回退到 ${uMacroFullVersion}：主引擎下一 tick 使用；7 天 loop 下一 live 边界用新版本（已运行时不重启）（阈值 0.3398）`), 'notice includes the threshold')
  assert.ok(text.includes(`已上线：${uMacroFullVersion}`), 'full model is now deployed')
  const fullRow = app.elementsOf('div').find((el) => el.props['data-macro-model-version'] === uMacroFullVersion)
  assert.equal(fullRow.props['data-macro-model-status'], 'active')
  assert.equal(fullRow.props['data-macro-model-threshold'], '0.33975419')
  assert.ok(app.textOf(fullRow).includes('阈值 |p−0.5| ≥ 0.3398'))
  assert.ok(!app.buttons().some((b) => b.props['data-macro-model-deploy'] === uMacroFullVersion), 'new active full row has no deploy button')

  // Old archived row (no threshold in its sidecar): the POST body must not carry threshold.
  const oldArchived = app.buttons().find((b) => b.props['data-macro-model-deploy'] === 'ys-macro-ft-20261218-064452')
  assert.ok(oldArchived, 'old archived row offers deploy/rollback')
  const before2 = app.requests.length
  await oldArchived.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const posts2 = app.requests.slice(before2).filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/macro/deploy')
  assert.equal(posts2.length, 1, 'one old-version deploy POST')
  assert.deepEqual(posts2[0].body, { active: true, version: 'ys-macro-ft-20261218-064452', days: 7, startLive: true }, 'old version without threshold omits threshold')
  assert.ok(!('threshold' in posts2[0].body), 'old row body has no threshold key')
})

// ── 全市场 172 标的：macro forecasts 分页/折叠（style-only，旧 4 币不变） ──────
const uFullMarketForecast = (i) => {
  const base = `SYM${String(i).padStart(3, '0')}`
  const valid = i < 30
  const long = i % 2 === 0
  return {
    key: `${base}USDT`, label: base, venue: 'binance', symbol: base,
    modelVersion: 'ys-macro-fullmarket-20261218-080000', version: 'ys-macro-fullmarket-20261218-080000',
    predictionId: `macro_4h_${U_T0}_${base}`, entryMs: U_T0, madeAt: U_T0 - 60_000,
    validUntilMs: U_T0 + 4 * 60 * U_MIN, late: false,
    direction: valid ? (long ? 'long' : 'short') : 'flat',
    size: valid ? (long ? 0.45 : -0.45) : null,
    net: valid ? (long ? 0.6 : -0.6) : null,
    up: valid ? (long ? 0.8 : 0.2) : null, down: valid ? (long ? 0.2 : 0.8) : null,
    conviction: valid ? 0.6 : null, confidence: valid ? 0.3 : null, prob: valid ? (long ? 0.8 : 0.2) : null,
    highConf: valid, threshold: 0.2, valid, upcoming: false,
    reason: valid ? null : 'awaiting_live', source: valid ? 'macro_live' : 'macro',
  }
}
const uFullMarketForecasts = () => Array.from({ length: 172 }, (_, i) => uFullMarketForecast(i))
const uFullMarketStatus = (forecasts = uFullMarketForecasts()) => uMacroEngineStatus({
  forecasts,
  coverage: { venue: 'binance', keys: forecasts.map((f) => f.key), covered: forecasts.map((f) => ({ key: f.key, symbol: f.symbol, venue: 'binance' })) },
  macro: { threshold: 0.2, validSignals: forecasts.filter((f) => f.valid).length, activeVersion: 'ys-macro-fullmarket-20261218-080000', deployed: true },
  service: { ...uBaseStatus().service, activeVersion: 'ys-macro-fullmarket-20261218-080000', threshold: 0.2 },
})

test('全市场 macro forecasts（渲染）：172 行按 25/页分页、summary 显示有效数/总数/版本/阈值、可折叠；≤25 行恢复旧渲染', async () => {
  const app = createCockpitHarness()
  app.setStatus(uFullMarketStatus())
  app.setMacroStatus(uMacroLiveStatus())
  await app.boot()
  assertRenderClean(app.rt)

  const forecastRows = () => app.elementsOf('tr').filter((el) => el.props['data-macro-forecast-row'])
  const rowKeys = () => forecastRows().map((el) => el.props['data-macro-forecast-row'])
  const firstPageKeys = Array.from({ length: 25 }, (_, i) => `SYM${String(i).padStart(3, '0')}USDT`)
  const nav = (name) => app.buttons().find((b) => b.props['data-macro-forecast-nav'] === name)
  const pageText = () => {
    const page = app.elementsOf('span').find((el) => el.props['data-macro-forecast-page'] != null)
    return page ? page.props['data-macro-forecast-page'] : ''
  }
  const forecastText = () => app.elementsOf('div').find((el) => el.props['data-macro-forecast-summary'] === 'true')

  // Page 1: only the first 25 rows are in the DOM, while the summary reports all 172.
  assert.equal(forecastRows().length, 25, 'first page renders exactly 25 rows')
  assert.deepEqual(rowKeys(), firstPageKeys, 'page 1 row keys are exactly SYM000..SYM024')
  let text = app.pageText()
  assert.ok(!rowKeys().includes('SYM025USDT'), 'rows beyond the first page are not rendered at boot')
  assert.ok(text.includes('有效 30 / 共 172 · 版本 ys-macro-fullmarket-20261218-080000 · 阈值 0.200'), 'summary shows valid/total/version/threshold')
  assert.ok(text.includes('第 1 / 7 页'), 'pager reports page 1 of 7')
  assert.ok(text.includes('显示 1–25 / 共 172'), 'range line reports 1-25 of 172')
  assert.ok(forecastText(), 'summary bar present for a paged pool')

  // Next page -> rows 26-50; the page indicator/range update.
  assert.ok(nav('next'), 'next button exists')
  await nav('next').props.onClick()
  await app.settle()
  assertRenderClean(app.rt)
  assert.equal(forecastRows().length, 25)
  assert.equal(rowKeys()[0], 'SYM025USDT', 'page 2 starts at SYM025USDT')
  assert.equal(rowKeys().at(-1), 'SYM049USDT', 'page 2 ends at SYM049USDT')
  text = app.pageText()
  assert.ok(!rowKeys().includes('SYM000USDT') && !rowKeys().includes('SYM050USDT'), 'page 1 rows are gone; page 3+ not rendered')
  assert.equal(pageText(), '2')
  assert.ok(text.includes('第 2 / 7 页') && text.includes('显示 26–50 / 共 172'))

  // Prev returns to page 1.
  await nav('prev').props.onClick()
  await app.settle()
  assert.equal(pageText(), '1')
  assert.equal(rowKeys()[0], 'SYM000USDT')

  // Jump to the last page: 172 = 6*25 + 22 rows; next is disabled there.
  for (let i = 0; i < 6; i += 1) { await nav('next').props.onClick(); await app.settle() }
  assertRenderClean(app.rt)
  assert.equal(pageText(), '7')
  assert.equal(forecastRows().length, 22, 'last page has the remaining 22 rows')
  assert.equal(rowKeys()[0], 'SYM150USDT')
  assert.equal(rowKeys().at(-1), 'SYM171USDT')
  text = app.pageText()
  assert.ok(text.includes('显示 151–172 / 共 172'))
  assert.equal(nav('next').props.disabled, true, 'next is disabled on the last page')
  assert.equal(nav('prev').props.disabled, false)

  // Collapse: table + pager disappear, summary stays; expand brings the same page back.
  const toggle = app.buttons().find((b) => b.props['data-macro-forecast-toggle'] === 'true')
  assert.ok(toggle, 'collapse toggle present')
  await toggle.props.onClick()
  await app.settle()
  assertRenderClean(app.rt)
  assert.equal(forecastRows().length, 0, 'collapsed table renders no forecast rows')
  assert.equal(app.buttons().filter((b) => b.props['data-macro-forecast-nav']).length, 0, 'pager hidden while collapsed')
  assert.ok(forecastText(), 'summary stays visible while collapsed')
  assert.ok(app.pageText().includes('展开'), 'toggle now offers expand')
  await app.buttons().find((b) => b.props['data-macro-forecast-toggle'] === 'true').props.onClick()
  await app.settle()
  assertRenderClean(app.rt)
  assert.equal(forecastRows().length, 22, 'expand returns to the same last page')
  assert.equal(pageText(), '7')

  // A smaller payload (legacy 4-coin, <=25 rows) clamps the page and renders the old
  // table with no pager/summary/toggle — exactly the pre-fullmarket layout.
  app.setStatus(uFullMarketStatus(uFullMarketForecasts().slice(0, 4)))
  await app.refresh()
  assertRenderClean(app.rt)
  assert.equal(forecastRows().length, 4, 'legacy 4-row pool renders all rows')
  assert.equal(app.buttons().filter((b) => b.props['data-macro-forecast-nav']).length, 0, 'no pager for <=25 rows')
  assert.equal(app.buttons().filter((b) => b.props['data-macro-forecast-toggle'] === 'true').length, 0, 'no collapse toggle for <=25 rows')
  assert.ok(!forecastText(), 'no paged summary for <=25 rows')
  assert.deepEqual(rowKeys(), ['SYM000USDT', 'SYM001USDT', 'SYM002USDT', 'SYM003USDT'])
})
