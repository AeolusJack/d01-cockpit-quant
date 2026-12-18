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
  // 新逻辑：专业/极简始终显示元始；自定义且 menuV2=true 时由 ui.top 控制元始可见性；
  // 旧版自定义（无 menuV2）仍放行，避免升级后入口消失。
  assert.ok(source.includes('uiConfig.menuV2 === true') && source.includes("uiConfig.top.includes('yuanxi')"), 'yuanxi visibility is controlled by custom menu (menuV2) while pro/simple/legacy custom remain visible')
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
  const emptyTrace = { ok: true, schema: 'd01.yuanxi.decision-trace.v1', empty: true, error: null, current: null, symbols: [], recent: [], selected: null, limits: { ringMax: 300, maxLimit: 200, limit: 50, returned: 0, symbols: 0, current: 0, ringStored: 0 }, retention: { ringMax: 300, maxAgeHours: 24, stored: 0 }, errors: [] }
  let tracePayload = emptyTrace
  const traceHolds = []
  // 模型与接入（task-47）fixtures：目录、activate/rollback 响应。默认空目录 + 成功响应。
  let modelsPayload = {
    ok: true, models: [], training: [], previous: null, active: null,
    current: {
      version: null, active: null, previous: null,
      session: { status: 'idle', runId: null }, loop: { alive: false, pid: null, kind: null },
      trading: { mode: 'paper', liveEnabled: false, armed: false, liveReady: false, reasons: ['逐笔实盘未启用'] },
      positions: { count: 0, keys: [] }, effectiveControlMode: 'model_primary', controlMode: null, universeCount: 0,
    },
    registry: { lastActivation: null }, limitations: [],
  }
  let modelActivateResponse = { ok: true, version: 'ys-macro-fullmarket-test', target: 'paper', loop: { pid: 6123, kind: 'fullmarket' }, session: { runId: 'run-model-new', status: 'running' }, warnings: [] }
  // task-58 A：模型管理/再训练/自动再训练（activation-dev task-53）。
  let modelsAllPayload = null
  let modelsHideResponse = { ok: true, version: 'ys-hidden', hidden: true, removed: true, filesKept: true }
  let modelsLoadResponse = { ok: true, loaded: true, version: 'ys-loaded', hidden: false, source: 'hidden' }
  let modelsRetrainResponse = { ok: true, job: { id: 'retrain-1', kind: 'retrain', family: 'macro', baseVersion: 'ys-macro-20261218-081830', childVersion: 'ys-macro-child-1', status: 'running', state: 'training', trigger: 'manual', progress: { epoch: 1, epochs: 3 } } }
  let autoSettingsPayload = null
  let autoStatePayload = null
  let autoSaveResponse = null
  let autoTickResponse = { ok: true, action: 'started', state: { runsToday: 1, lastCheckAt: U_T0 } }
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
    if (route === '/d01/api/yuanxi/models' && method === 'GET') return jsonResponse(200, modelsPayload ?? { ok: false, error: 'models not configured' })
    if (route.startsWith('/d01/api/yuanxi/models?') && method === 'GET') return jsonResponse(200, modelsAllPayload ?? modelsPayload ?? { ok: false, error: 'models not configured' })
    if (route.startsWith('/d01/api/yuanxi/models/retrain/status') && method === 'GET') return jsonResponse(200, { ok: true, active: null, jobs: [], last: null })
    if (route.startsWith('/d01/api/yuanxi/models/auto') && method === 'GET' && !route.includes('/tick')) return jsonResponse(200, { ok: true, settings: autoSettingsPayload, state: autoStatePayload })
    if (route.startsWith('/d01/api/yuanxi/models/hide') && method === 'POST') return jsonResponse(200, modelsHideResponse)
    if (route.startsWith('/d01/api/yuanxi/models/load') && method === 'POST') return jsonResponse(200, modelsLoadResponse)
    if (route.startsWith('/d01/api/yuanxi/models/retrain') && method === 'POST' && !route.includes('/cancel')) return jsonResponse(200, modelsRetrainResponse)
    if (route.startsWith('/d01/api/yuanxi/models/auto/tick') && method === 'POST') {
      if (autoTickResponse?.ok && autoTickResponse.state) autoStatePayload = autoTickResponse.state
      return jsonResponse(200, autoTickResponse)
    }
    if (route.startsWith('/d01/api/yuanxi/models/auto') && method === 'POST') {
      const resp = autoSaveResponse ?? { ok: true, settings: autoSettingsPayload, state: autoStatePayload }
      if (resp?.ok && resp.settings) autoSettingsPayload = resp.settings
      if (resp?.ok && resp.state) autoStatePayload = resp.state
      return jsonResponse(200, resp)
    }
    if (route === '/d01/api/yuanxi/models/activate' && method === 'POST') return jsonResponse(200, modelActivateResponse)
    if (route === '/d01/api/yuanxi/models/rollback' && method === 'POST') return jsonResponse(200, { ...modelActivateResponse, rollback: true })
    if (route.startsWith('/d01/api/yuanxi/decision-trace')) {
      const hold = traceHolds.shift()
      if (hold) return hold.promise
      return jsonResponse(200, typeof tracePayload === 'function' ? tracePayload(route) : tracePayload)
    }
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
  async function modelsPoll() {
    const timer = [...timeouts].reverse().find((item) => !item.cleared && (item.ms === 5000 || item.ms === 12000))
    assert.ok(timer, 'a models poll timeout (5s hot / 12s idle) should be scheduled')
    timer.cleared = true
    timer.fn()
    await settle()
  }
  async function tracePoll() {
    const timer = [...intervals].reverse().find((item) => item.ms === 5000)
    assert.ok(timer, 'a decision-trace poll interval (5s) should be registered')
    timer.fn()
    await settle()
  }
  function holdNextTrace() {
    let resolve
    const promise = new Promise((r) => { resolve = r })
    const entry = { promise, resolve: (payload) => resolve(jsonResponse(200, payload)) }
    traceHolds.push(entry)
    return entry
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
    rt, boot, refresh, settle, requests, timeouts, intervals, macroPoll, modelsPoll, tracePoll, holdNextTrace, dispatchView, dispatchEvent, renderSettings, elementsIn,
    setStatus(payload) { statusPayload = payload },
    setMacroStatus(payload) { macroPayload = payload },
    setMacroFinetuneResponse(payload) { macroFinetuneResponse = payload },
    setMacroDeployResponse(payload) { macroDeployResponse = payload },
    setModelsCatalog(payload) { modelsPayload = payload },
    setModelActivateResponse(payload) { modelActivateResponse = payload },
    setModelsAll(payload) { modelsAllPayload = payload },
    setModelsHideResponse(payload) { modelsHideResponse = payload },
    setModelsLoadResponse(payload) { modelsLoadResponse = payload },
    setModelsRetrainResponse(payload) { modelsRetrainResponse = payload },
    setAutoSettings(payload) { autoSettingsPayload = payload },
    setAutoState(payload) { autoStatePayload = payload },
    setAutoSaveResponse(payload) { autoSaveResponse = payload },
    setAutoTickResponse(payload) { autoTickResponse = payload },
    setTrace(payload) { tracePayload = payload ?? emptyTrace },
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

// ── 模型与接入（task-47）fixtures + 渲染测试 ──────────────────────────────────
const ACCESS_FM = 'ys-macro-fullmarket-20261218-102343'
const ACCESS_MACRO = 'ys-macro-20261218-081830'
const ACCESS_V3 = 'ys-macro-v3_all-20261218-104323'
const ACCESS_SMOKE = 'ys-macro-fmsmoke-20261218-101158'
const ACCESS_LIVE_REASONS = [
  '逐笔实盘未启用：请先在「设置 → 交易」开启 liveEnabled',
  'OKX 实盘 API key 不完整（缺少 apiKey / apiSecret / passphrase）',
  'OKX 仍为模拟盘环境（trading.okx.simulated !== false）',
]
const accessFm = (over = {}) => ({
  version: ACCESS_FM, family: 'fullmarket', familyLabel: 'fullmarket', modelKind: 'fullmarket',
  label: '全市场统一模型 · test', state: 'ready', ready: true, active: false, previous: false,
  symbolsCount: 172, threshold: 0.14326604, featureSet: 'market',
  featureContract: { name: 'market', hash: '067539ef', featureSet: 'market', evidenceDim: null },
  metrics: { test: { accuracy: 0.505028, netMean: -0.00193745, highConfAccuracy: 0.512081, highConfCoverage: 0.255978 } },
  ckptPath: 'C:\\deepseek-harness\\fullmarket-state\\research\\fullmarket_ckpt.pt', ckptBytes: 6259080, smoke: false, imported: false,
  source: { kind: 'fullmarket-research', dir: 'C:\\deepseek-harness\\fullmarket-state\\research', reportPath: 'C:\\deepseek-harness\\fullmarket-state\\research\\fullmarket_report.json', sha256: 'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789', origin: 'isolated-research' },
  canActivate: { paper: { ok: true, reasons: [] }, live: { ok: false, reasons: [...ACCESS_LIVE_REASONS] } },
  ...over,
})
const accessMacro = (over = {}) => ({
  version: ACCESS_MACRO, family: 'macro', familyLabel: 'macro', modelKind: 'macro',
  label: '全量模型 v2 · 含中国术数', state: 'ready', ready: true, active: true, previous: false,
  symbolsCount: 4, threshold: 0.20618413, featureSet: 'full',
  featureContract: { name: 'full' },
  metrics: { test: { accuracy: 0.519307, netMean: -0.00186361, highConfAccuracy: 0.540974, highConfCoverage: 0.287954 } },
  ckptPath: 'C:\\Users\\test\\.dsh\\d01-quant\\state\\yuanxi\\macro\\models\\ys-macro-20261218-081830.pt', ckptBytes: 5319970, smoke: false, imported: false,
  source: { kind: 'macro-sidecar', dir: 'C:\\Users\\test\\.dsh\\d01-quant\\state\\yuanxi\\macro\\models', path: 'ys-macro-20261218-081830.json', sha256: '1111111111111111111111111111111111111111111111111111111111111111' },
  canActivate: { paper: { ok: true, reasons: [] }, live: { ok: false, reasons: [...ACCESS_LIVE_REASONS] } },
  ...over,
})
const accessV3 = (over = {}) => ({
  version: ACCESS_V3, family: 'fullmarket', familyLabel: 'fullmarket_v3', modelKind: 'fullmarket_v3',
  label: `全市场 v3 统一模型 · ${ACCESS_V3}`, state: 'ready', ready: true, active: false, previous: false,
  symbolsCount: 172, threshold: 0.02777398, featureSet: 'market',
  featureContract: { name: 'all', hash: '76e5b8d1', evidenceDim: 73 },
  metrics: { test: { accuracy: 0.501, netMean: -0.0015, highConfAccuracy: 0.505, highConfCoverage: 0.25 } },
  ckptPath: 'C:\\deepseek-harness\\fullmarket-state\\research\\v3all_ckpt.pt', ckptBytes: 9000000, smoke: false, imported: false,
  source: { kind: 'fullmarket-research', dir: 'C:\\deepseek-harness\\fullmarket-state\\research', reportPath: 'C:\\deepseek-harness\\fullmarket-state\\research\\v3_all_report.json', sha256: '2222222222222222222222222222222222222222222222222222222222222222' },
  canActivate: {
    paper: { ok: false, reasons: ['v3 全证据模型的 live 推理循环未就绪：缺少 live_v3.py（当前 fullmarket/live.py 仅支持 v2 全市场 ckpt）'] },
    live: { ok: false, reasons: ['v3 全证据模型的 live 推理循环未就绪：缺少 live_v3.py（当前 fullmarket/live.py 仅支持 v2 全市场 ckpt）', ...ACCESS_LIVE_REASONS] },
  },
  ...over,
})
const accessSmoke = (over = {}) => ({
  version: ACCESS_SMOKE, family: 'fullmarket', familyLabel: 'fullmarket', modelKind: 'fullmarket',
  label: `全市场统一模型 · ${ACCESS_SMOKE}`, state: 'ready', ready: true, active: false, previous: false,
  symbolsCount: 43, threshold: 0.03946411, featureSet: 'market', featureContract: { name: 'market', hash: '067539ef' },
  metrics: { test: { accuracy: 0.483778, netMean: -0.00115928, highConfAccuracy: 0.492545, highConfCoverage: 0.316353 } },
  ckptPath: 'C:\\deepseek-harness\\fullmarket-state\\research\\fmsmoke_ckpt.pt', ckptBytes: 2088240, smoke: true, imported: false,
  source: { kind: 'fullmarket-research', dir: 'C:\\deepseek-harness\\fullmarket-state\\research', reportPath: 'C:\\deepseek-harness\\fullmarket-state\\research\\fmsmoke_report.json', sha256: '3333333333333333333333333333333333333333333333333333333333333333' },
  canActivate: {
    paper: { ok: false, reasons: ['试跑模型（smoke）不用于接入：symbols=43，全市场需要 172 个标的'] },
    live: { ok: false, reasons: ['试跑模型（smoke）不用于接入：symbols=43，全市场需要 172 个标的', ...ACCESS_LIVE_REASONS] },
  },
  ...over,
})
const accessTrainingJob = (over = {}) => ({
  id: 'macro:training', kind: 'macro', family: 'macro', label: '元始宏观训练', version: 'ys-macro-20261218-110000',
  state: 'training', status: 'training', running: true, switchable: false, canActivate: false,
  progress: { epoch: 12, totalEpochs: 80, percent: 15, loss: 0.4321, valAcc: 0.531, etaSec: 3600 },
  note: '训练中：不会自动激活、不会改 deploy；完成后新版本出现在模型列表，需手动确认「用于实盘/用于模拟盘」',
  error: null, ...over,
})
const accessCurrent = (over = {}) => ({
  version: ACCESS_MACRO, active: ACCESS_MACRO, previous: null,
  activeModel: { version: ACCESS_MACRO, family: 'macro', label: '全量模型 v2 · 含中国术数' },
  deploy: { exists: true, active: true, version: ACCESS_MACRO, symbolsCount: 4 },
  session: { status: 'running', runId: 'run-current-1234', goals: { profitPct: 3, lossPct: 2, hours: 168, maxTrades: 40 } },
  loop: { alive: true, pid: 40192, kind: 'macro', modelVersion: ACCESS_MACRO },
  trading: { mode: 'paper', liveEnabled: false, armed: false, liveReady: false, reasons: [...ACCESS_LIVE_REASONS] },
  engine: 'macro', controlMode: 'model_primary', effectiveControlMode: 'model_primary', universeCount: 4,
  positions: { count: 0, keys: [] },
  ...over,
})
const accessCatalog = (over = {}) => {
  const models = over.models ?? [accessMacro(), accessFm(), accessV3(), accessSmoke()]
  const current = over.current ?? accessCurrent()
  return {
    ok: true, catalogVersion: 1, active: current.version ?? null, previous: current.previous ?? null,
    models, catalog: models, training: over.training ?? [accessTrainingJob()], current,
    registry: { dir: 'C:\\Users\\test\\.dsh\\d01-quant\\state\\yuanxi\\model-registry', lastActivation: over.lastActivation ?? null },
    limitations: ['训练中的模型不会自动激活、不会改 deploy 或交易模式；只有你点「用于实盘 / 用于模拟盘」并确认后才会切换。', '全市场模型依赖 live.py + refresh.py + 种子数据 + checkpoint；缺任一项时 canActivate=false 并给出原因，接口不会假切。'],
    ...over,
  }
}
const accessBtn = (app, version, target) => app.buttons().find((b) => b.props['data-model-use'] === version && b.props['data-model-target'] === target)
const accessByData = (app, name, value) => app.elementsOf('div').find((el) => el.props[name] === value)

test('模型与接入（渲染）：训练中 + 已训练隔离模型 + 当前 active；不可用原因/172/空态；旧模型版本区保留', async () => {
  const app = createCockpitHarness()
  app.setModelsCatalog(accessCatalog())
  await app.boot()
  assertRenderClean(app.rt)
  const text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 7000)}`)
  has('模型与接入')
  has('当前接入')
  has('当前模型：ys-macro-20261218-081830')
  has('会话 运行中')
  has('推理 loop 运行中 · pid 40192')
  has('交易模式 模拟盘 paper')
  has('控制模式 model_primary')
  has('universe 4')
  has('实盘条件未满足：逐笔实盘未启用')
  // training in progress: progress/loss/val/ETA + explicit "never auto-activates / when switchable"
  has('训练中')
  has('元始宏观训练')
  has('epoch 12 / 80')
  has('loss 0.4321')
  has('val 53.1%')
  has('15%')
  has('剩余 1h 0m')
  has('何时可切')
  has('不会自动激活')
  // trained/isolated models: family, contract, symbols, threshold, test metrics, source, state badge
  has('已训练 / 隔离模型')
  has(ACCESS_FM)
  has('全市场统一模型 · test')
  has('172 symbols')
  has('阈值 0.1433')
  has('acc 50.5%')
  has('hc 51.2%@25.6%')
  has('契约 market')
  has('契约 all · ev 73')
  has('试跑')
  has('全市场 v3 统一模型')
  has('实盘不可用：逐笔实盘未启用')
  has('v3 全证据模型的 live 推理循环未就绪')
  has('试跑模型（smoke）不用于接入')
  has('fullmarket-state')
  has('sha256 abcdef012345')
  assert.ok(accessByData(app, 'data-model-row', ACCESS_FM), 'fullmarket row rendered')
  assert.ok(accessByData(app, 'data-model-row', ACCESS_MACRO), 'macro row rendered')
  assert.equal(accessByData(app, 'data-model-row', ACCESS_MACRO).props['data-model-active'], 'true')
  assert.equal(accessByData(app, 'data-model-row', ACCESS_V3).props['data-model-state'], 'ready')
  // ready model has both buttons; live disabled with reasons title; blocked v3/smoke disabled
  const fmPaper = accessBtn(app, ACCESS_FM, 'paper')
  const fmLive = accessBtn(app, ACCESS_FM, 'live')
  assert.ok(fmPaper && fmLive, 'fullmarket v2 has 用于实盘 + 用于模拟盘 buttons')
  assert.equal(fmPaper.props.disabled, false)
  assert.equal(fmLive.props.disabled, true)
  assert.match(fmLive.props.title, /liveEnabled/)
  assert.equal(accessBtn(app, ACCESS_MACRO, 'paper').props.disabled, false)
  assert.equal(accessBtn(app, ACCESS_MACRO, 'live').props.disabled, true)
  assert.equal(accessBtn(app, ACCESS_V3, 'paper').props.disabled, true)
  assert.equal(accessBtn(app, ACCESS_V3, 'live').props.disabled, true)
  assert.equal(accessBtn(app, ACCESS_SMOKE, 'paper').props.disabled, true)
  // no previous -> no rollback button
  assert.equal(app.buttons().filter((b) => b.props['data-model-rollback'] === 'true').length, 0)
  // old "模型版本" card (with legacy deploy button) is untouched and still rendered
  assert.ok(accessByData(app, 'data-macro-models', 'true'), 'legacy 模型版本/宏观模型区 preserved')
})

test('模型与接入（确认弹窗·模拟盘）：展示停会话/loop、universe、controlMode；改控制模式后 POST activate {confirm:true,flatten:false,controlMode}；成功提示并刷新', async () => {
  const app = createCockpitHarness()
  app.setModelsCatalog(accessCatalog())
  app.setModelActivateResponse({ ok: true, version: ACCESS_FM, target: 'paper', loop: { pid: 6123, kind: 'fullmarket' }, session: { runId: 'run-model-new', status: 'running' }, warnings: [] })
  await app.boot()
  assertRenderClean(app.rt)
  const paperBtn = accessBtn(app, ACCESS_FM, 'paper')
  assert.ok(paperBtn, 'paper button present')
  await paperBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  let text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 8000)}`)
  has('确认：用于模拟盘')
  has(`目标模型：${ACCESS_FM}（模拟盘）`)
  has('停止当前会话')
  has('旧推理 loop')
  has('写 deploy')
  has('controlMode=model_primary')
  has('universe=172 个 symbols')
  has('trading.mode=模拟盘')
  has('liveEnabled=false')
  has('启动对应推理 loop')
  has('启动新会话并校验')
  has('停止新 loop、恢复上一版本 deploy/config')
  has('模拟盘不需要交易所密钥')
  assert.ok(!text.includes('实盘风险'), 'paper confirmation must not show the live risk block')
  assert.equal(app.elementsOf('input').filter((el) => el.props['data-model-confirm-flatten'] === 'true').length, 0, 'no flatten checkbox when there are no positions')
  assert.ok(accessByData(app, 'data-model-confirm', 'activate'), 'activate confirm dialog open')
  assert.equal(accessByData(app, 'data-model-confirm', 'activate').props['data-model-confirm-target'], 'paper')

  // change control mode -> the config step text updates and the POST body carries it
  const modeSelect = app.elementsOf('select').find((el) => el.props['data-model-confirm-mode'] === 'true')
  assert.ok(modeSelect, 'control-mode select present')
  assert.equal(modeSelect.props.value, 'model_primary')
  assert.equal(modeSelect.props.children.length, 8, 'all 8 task-46 control modes offered')
  modeSelect.props.onChange({ target: { value: 'blend' } })
  await app.settle()
  assertRenderClean(app.rt)
  text = app.pageText()
  has('controlMode=blend')

  const before = app.requests.length
  const submit = app.buttons().find((b) => b.props['data-model-confirm-submit'] === 'true')
  assert.ok(submit, 'confirm submit button present')
  assert.equal(submit.props.disabled, false)
  await submit.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const after = app.requests.slice(before)
  const posts = after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/models/activate')
  assert.equal(posts.length, 1, 'one activate POST')
  assert.deepEqual(posts[0].body, { version: ACCESS_FM, target: 'paper', confirm: true, flatten: false, controlMode: 'blend' }, 'activate body: confirm + flatten + chosen controlMode')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/models'), 'catalog reloaded after activation')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/status'), 'yuanxi status reloaded after activation')
  assert.ok(!accessByData(app, 'data-model-confirm', 'activate'), 'dialog closes on success')
  text = app.pageText()
  has(`已接入 ${ACCESS_FM} → 模拟盘`)
  has('pid 6123')
  assert.ok(accessByData(app, 'data-model-notice', 'true'), 'success notice shown')
})

test('模型与接入（确认弹窗·实盘/持仓）：live 显示风险；有持仓时 flatten 勾选锁定并发送 flatten:true；实盘→模拟盘同样要求平仓', async () => {
  const app = createCockpitHarness()
  const armedCurrent = accessCurrent({
    version: ACCESS_FM, active: ACCESS_FM, previous: ACCESS_MACRO,
    activeModel: { version: ACCESS_FM, family: 'fullmarket', label: '全市场统一模型 · test' },
    trading: { mode: 'live', liveEnabled: true, armed: true, liveReady: true, reasons: [] },
    positions: { count: 2, keys: ['AMZNUSDT', 'BTCUSDT'] }, universeCount: 172,
  })
  const fm = accessFm({ canActivate: { paper: { ok: true, reasons: [] }, live: { ok: true, reasons: [] } } })
  const macro = accessMacro({ active: false, canActivate: { paper: { ok: true, reasons: [] }, live: { ok: true, reasons: [] } } })
  app.setModelsCatalog(accessCatalog({ models: [fm, macro], current: armedCurrent, active: ACCESS_FM, previous: ACCESS_MACRO, lastActivation: { version: ACCESS_FM, previousVersion: ACCESS_MACRO, target: 'live', previousTarget: 'paper' } }))
  app.setModelActivateResponse({ ok: true, version: ACCESS_FM, target: 'live', loop: { pid: 6123, kind: 'fullmarket' }, session: { runId: 'run-live-new' }, warnings: [] })
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 8000)}`)
  has('当前持仓')
  // --- live target, 2 positions: flatten required, locked on ---
  const liveBtn = accessBtn(app, ACCESS_FM, 'live')
  assert.ok(liveBtn && liveBtn.props.disabled === false, 'live button enabled when gate is ok')
  await liveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  text = app.pageText()
  has('确认：用于实盘')
  has('实盘风险')
  has('要求 trading.liveEnabled=true')
  has('OKX simulated=false')
  has('本操作不会替你打开实盘开关')
  has('当前持仓：2（AMZNUSDT, BTCUSDT）')
  has('必须先平仓')
  has('确认先停止并市价平掉当前 2 个持仓')
  assert.ok(accessByData(app, 'data-model-risk', 'true'), 'live risk block rendered')
  const flatten = app.elementsOf('input').find((el) => el.props['data-model-confirm-flatten'] === 'true')
  assert.ok(flatten, 'flatten checkbox present')
  assert.equal(flatten.props.checked, true, 'flatten checked by default for live with positions')
  assert.equal(flatten.props.disabled, true, 'flatten locked on (cannot uncheck) when required')
  const submit = app.buttons().find((b) => b.props['data-model-confirm-submit'] === 'true')
  assert.equal(submit.props.disabled, false)
  let before = app.requests.length
  await submit.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  let posts = app.requests.slice(before).filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/models/activate')
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].body, { version: ACCESS_FM, target: 'live', confirm: true, flatten: true, controlMode: 'model_primary' })
  text = app.pageText()
  has(`已接入 ${ACCESS_FM} → 实盘`)
  assert.ok(!accessByData(app, 'data-model-confirm', 'activate'), 'dialog closed after live activation')

  // --- paper target from an armed-live session with positions: flatten still required ---
  text = app.pageText()
  assert.ok(text.includes('已接入'), 'notice still shown')
  const paperBtn = accessBtn(app, ACCESS_FM, 'paper')
  assert.ok(paperBtn)
  await paperBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  text = app.pageText()
  has('确认：用于模拟盘')
  has('必须先平仓')
  has('模拟盘不需要交易所密钥')
  assert.ok(!accessByData(app, 'data-model-risk', 'true'), 'paper target has no live risk block even when flipping from live')
  const flattenPaper = app.elementsOf('input').find((el) => el.props['data-model-confirm-flatten'] === 'true')
  assert.equal(flattenPaper.props.checked, true)
  assert.equal(flattenPaper.props.disabled, true, 'live→paper with live positions requires flatten (no orphaned exchange position)')
  before = app.requests.length
  await app.buttons().find((b) => b.props['data-model-confirm-submit'] === 'true').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  posts = app.requests.slice(before).filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/models/activate')
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].body, { version: ACCESS_FM, target: 'paper', confirm: true, flatten: true, controlMode: 'model_primary' })
})

test('模型与接入（确认弹窗·paper 持仓可留可平）：默认不勾选 flatten；勾选后发送 flatten:true', async () => {
  const app = createCockpitHarness()
  const paperCurrent = accessCurrent({
    version: ACCESS_FM, active: ACCESS_FM, previous: null,
    activeModel: { version: ACCESS_FM, family: 'fullmarket', label: '全市场统一模型 · test' },
    trading: { mode: 'paper', liveEnabled: false, armed: false, liveReady: false, reasons: [...ACCESS_LIVE_REASONS] },
    positions: { count: 1, keys: ['BTCUSDT'] }, universeCount: 172,
  })
  const fm = accessFm({ active: true, canActivate: { paper: { ok: true, reasons: [] }, live: { ok: false, reasons: [...ACCESS_LIVE_REASONS] } } })
  app.setModelsCatalog(accessCatalog({ models: [fm], current: paperCurrent, active: ACCESS_FM }))
  app.setModelActivateResponse({ ok: true, version: ACCESS_FM, target: 'paper', loop: { pid: 6123, kind: 'fullmarket' }, session: { runId: 'run-new' }, warnings: ['保留现有 1 个持仓（BTCUSDT），新会话继续管理'] })
  await app.boot()
  assertRenderClean(app.rt)
  await accessBtn(app, ACCESS_FM, 'paper').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  let text = app.pageText()
  assert.ok(text.includes('当前持仓：1（BTCUSDT）'))
  assert.ok(text.includes('可保留现有 paper 持仓'))
  let flatten = app.elementsOf('input').find((el) => el.props['data-model-confirm-flatten'] === 'true')
  assert.equal(flatten.props.checked, false, 'paper positions kept by default')
  assert.equal(flatten.props.disabled, false, 'paper flatten is optional')
  // submit without flatten -> flatten:false
  let before = app.requests.length
  await app.buttons().find((b) => b.props['data-model-confirm-submit'] === 'true').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  let posts = app.requests.slice(before).filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/models/activate')
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].body, { version: ACCESS_FM, target: 'paper', confirm: true, flatten: false, controlMode: 'model_primary' })
  text = app.pageText()
  assert.ok(text.includes('1 条提示'), 'warnings from the API are surfaced')

  // reopen, tick flatten -> flatten:true
  await accessBtn(app, ACCESS_FM, 'paper').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  flatten = app.elementsOf('input').find((el) => el.props['data-model-confirm-flatten'] === 'true')
  flatten.props.onChange({ target: { checked: true } })
  await app.settle()
  assertRenderClean(app.rt)
  assert.ok(app.pageText().includes('先市价平掉当前持仓'), 'step text switches to flatten when ticked')
  before = app.requests.length
  await app.buttons().find((b) => b.props['data-model-confirm-submit'] === 'true').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  posts = app.requests.slice(before).filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/models/activate')
  assert.equal(posts.length, 1)
  assert.equal(posts[0].body.flatten, true)
})

test('模型与接入（回滚 + 实盘不可用）：live 按钮禁用并显示原因；上一版本存在时显示回滚按钮 → 确认弹窗 → POST rollback（实盘目标带风险）', async () => {
  const app = createCockpitHarness()
  const fmActive = accessFm({ active: true })
  const macroPrev = accessMacro({ active: false, previous: true, state: 'ready' })
  const current = accessCurrent({
    version: ACCESS_FM, active: ACCESS_FM, previous: ACCESS_MACRO,
    activeModel: { version: ACCESS_FM, family: 'fullmarket', label: '全市场统一模型 · test' },
    trading: { mode: 'paper', liveEnabled: false, armed: false, liveReady: false, reasons: [...ACCESS_LIVE_REASONS] },
    universeCount: 172,
  })
  app.setModelsCatalog(accessCatalog({
    models: [fmActive, macroPrev], current, active: ACCESS_FM, previous: ACCESS_MACRO,
    lastActivation: { version: ACCESS_FM, previousVersion: ACCESS_MACRO, target: 'paper', previousTarget: 'live' },
  }))
  app.setModelActivateResponse({ ok: true, version: ACCESS_MACRO, target: 'live', rollback: true, loop: { pid: 7007, kind: 'macro' }, warnings: ['保留现有 0 个持仓'] })
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 8000)}`)
  has('实盘不可用：逐笔实盘未启用')
  const fmLive = accessBtn(app, ACCESS_FM, 'live')
  assert.equal(fmLive.props.disabled, true)
  assert.match(fmLive.props.title, /liveEnabled/)
  const rollbackBtn = app.buttons().find((b) => b.props['data-model-rollback'] === 'true')
  assert.ok(rollbackBtn, 'rollback button shown when previous exists')
  assert.equal(rollbackBtn.props.title.includes('回滚'), true)
  await rollbackBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  text = app.pageText()
  has('确认：回滚到上一版本')
  has(`目标模型：${ACCESS_MACRO}（实盘）`)
  has('实盘风险')
  has('回滚将重新接入上一版本')
  has('autoFallback / fallbackEngine / stalePolicy')
  assert.equal(accessByData(app, 'data-model-confirm', 'rollback').props['data-model-confirm-target'], 'live')
  // the dialog still shows the current effective control mode; changing it would be sent explicitly
  const rbMode = app.elementsOf('select').find((el) => el.props['data-model-confirm-mode'] === 'true')
  assert.ok(rbMode && rbMode.props.value === 'model_primary', 'control mode shown in rollback dialog')
  const before = app.requests.length
  await app.buttons().find((b) => b.props['data-model-confirm-submit'] === 'true').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const after = app.requests.slice(before)
  const posts = after.filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/models/rollback')
  assert.equal(posts.length, 1, 'one rollback POST')
  // Untouched control mode is omitted on rollback so the server restores the
  // previous activation's control object/mode (legacy old-macro included).
  assert.deepEqual(posts[0].body, { version: ACCESS_MACRO, target: 'live', confirm: true, flatten: false })
  assert.equal(app.elementsOf('select').some((el) => el.props['data-model-confirm-mode'] === 'true'), false, 'dialog closed')
  assert.ok(after.some((r) => r.method === 'GET' && r.route === '/d01/api/yuanxi/models'), 'catalog reloaded after rollback')
  text = app.pageText()
  has(`已接入 ${ACCESS_MACRO} → 实盘`)
  has('pid 7007')
  has('1 条提示')
  assert.ok(!accessByData(app, 'data-model-confirm', 'rollback'), 'dialog closed after rollback')
})

test('模型与接入（空态/读取失败/轮询清理）：无训练无模型空态；失败保留上一份目录；离开元始视图清理 timer', async () => {
  const app = createCockpitHarness()
  app.setModelsCatalog(accessCatalog({
    models: [], training: [], active: null, previous: null,
    current: accessCurrent({
      version: null, active: null, previous: null, activeModel: null,
      session: { status: 'idle', runId: null }, loop: { alive: false, pid: null, kind: null },
      trading: { mode: 'paper', liveEnabled: false, armed: false, liveReady: false, reasons: ['逐笔实盘未启用'] },
      universeCount: 0, positions: { count: 0, keys: [] },
    }),
  }))
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 7000)}`)
  has('当前没有训练中的任务')
  has('还没有可接入的模型')
  has('未接入任何模型（deploy 未激活）')
  has('何时可切')
  assert.equal(app.buttons().filter((b) => b.props['data-model-use']).length, 0, 'no use buttons when no models')
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 12000), 'idle catalog polls every 12s')

  // failed read: show error, keep the previous catalog (no blank state)
  app.setModelsCatalog(null)
  await app.modelsPoll()
  assertRenderClean(app.rt)
  text = app.pageText()
  has('模型目录读取失败')
  has('当前没有训练中的任务')
  has('还没有可接入的模型')
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 12000), 'failed catalog poll retries at 12s')

  // leaving the view clears the catalog timer too; no more requests while away
  app.dispatchView('market')
  await app.settle()
  assert.ok(app.timeouts.every((t) => t.cleared), 'all poll timers (macro + models) cleared when leaving yuanxi')
  const before = app.requests.length
  await app.settle()
  assert.ok(!app.requests.slice(before).some((r) => r.route === '/d01/api/yuanxi/models'), 'no catalog requests while outside yuanxi')
  app.dispatchView('yuanxi')
  await app.settle()
  assertRenderClean(app.rt)
  assert.ok(app.timeouts.some((t) => !t.cleared && (t.ms === 5000 || t.ms === 12000)), 'catalog timer re-armed on return')
  // restore a good payload and verify hot cadence (running session/loop -> 5s)
  app.setModelsCatalog(accessCatalog())
  await app.modelsPoll()
  assertRenderClean(app.rt)
  assert.ok(app.timeouts.some((t) => !t.cleared && t.ms === 5000), 'running session/loop polls the catalog every 5s')
})

test('模型与接入（动作失败）：API ok:false → 弹窗保留并显示错误，不显示成功提示', async () => {
  const app = createCockpitHarness()
  app.setModelsCatalog(accessCatalog())
  app.setModelActivateResponse({ ok: false, code: 'model_unavailable', error: '模型当前不能用于模拟盘：mock refusal from API', reasons: ['mock refusal from API'] })
  await app.boot()
  assertRenderClean(app.rt)
  await accessBtn(app, ACCESS_FM, 'paper').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  const before = app.requests.length
  await app.buttons().find((b) => b.props['data-model-confirm-submit'] === 'true').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const posts = app.requests.slice(before).filter((r) => r.method === 'POST' && r.route === '/d01/api/yuanxi/models/activate')
  assert.equal(posts.length, 1)
  const text = app.pageText()
  assert.ok(text.includes('mock refusal from API'), `API error surfaced:\n${text.slice(0, 6000)}`)
  assert.ok(accessByData(app, 'data-model-confirm', 'activate'), 'dialog stays open on failure')
  assert.ok(accessByData(app, 'data-model-error', 'true'), 'inline error shown in dialog')
  assert.ok(!text.includes('已接入 '), 'no success notice on failure')
  const submit = app.buttons().find((b) => b.props['data-model-confirm-submit'] === 'true')
  assert.equal(submit.props.disabled, false, 'submit re-enabled after failure')
  // cancel closes the dialog
  await app.buttons().find((b) => b.props['data-model-confirm-cancel'] === 'true').props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  assert.ok(!accessByData(app, 'data-model-confirm', 'activate'), 'cancel closes the dialog')
})

// ── Decision-trace fixtures (task-50 schema: d01.yuanxi.decision-trace.v1) ─────
const TR_LONG_NOTE = '财报后动能延续，'.repeat(60)
const TR_LONG_PLAN = '入场 260.18，止损 255.0（ATR×2.5）；风险预算 1234.56，单笔风险 1%，杠杆 10x，目标 270 / 280。'.repeat(4)
const TR_ACTIONS = ['open', 'hold', 'watch', 'skip', 'blocked', 'close', 'rejected', 'cooldown', 'waiting']
const TR_REASON_BY_ACTION = {
  open: 'entry', hold: 'position_open', watch: null, skip: 'low_confidence', blocked: 'risk_frozen',
  close: 'manual_close', rejected: 'order_rejected', cooldown: 'cooldown', waiting: 'awaiting_live',
}
const uTraceSymbols = () => [
  { key: 'AMZNUSDT', label: 'AMZN', action: 'open', direction: 'long', driver: 'model', engine: 'macro', ts: U_T0 + 1000, slotMs: U_T0, reasonCode: 'entry', reason: '模型高置信做多', hasPosition: true, positionSide: 'long', confidence: 0.61, threshold: 0.33975419, controlMode: 'model_primary' },
  { key: 'BTCUSDT', label: 'BTC', action: 'skip', direction: 'flat', driver: 'flat', engine: 'macro', ts: U_T0 + 1000, slotMs: U_T0, reasonCode: 'low_confidence', reason: '低置信', hasPosition: false, confidence: 0.1, threshold: 0.33975419, controlMode: 'model_primary' },
  { key: 'ETHUSDT', label: 'ETH', action: 'cooldown', direction: 'long', driver: 'model', engine: 'macro', ts: U_T0 + 1000, slotMs: U_T0, reasonCode: 'cooldown', reason: '拒单冷却', hasPosition: false, confidence: 0.55, threshold: 0.33975419, controlMode: 'model_primary' },
  { key: 'SOLUSDT', label: 'SOL', action: 'waiting', direction: 'flat', driver: 'flat', engine: 'macro', ts: U_T0 + 1000, slotMs: U_T0, reasonCode: 'awaiting_live', reason: '等待 live', hasPosition: false, confidence: null, threshold: 0.33975419, controlMode: 'model_primary' },
]
const uTraceRecentFor = (key = 'AMZNUSDT') => Array.from({ length: 22 }, (_, i) => {
  const action = TR_ACTIONS[i % TR_ACTIONS.length]
  const rc = TR_REASON_BY_ACTION[action]
  return {
    id: `trc_ring_${key}_${i}`, key, label: key.replace('USDT', ''), ts: U_T0 - i * 60000, slotMs: U_T0 - i * 3600000,
    profile: '12h|1', action, reasonCode: rc, reason: `${action} · ring #${i}`, direction: (action === 'open' || action === 'hold') ? 'long' : 'flat', confidence: Math.max(0, 0.6 - i * 0.01),
  }
})
const uTraceCurrent = (over = {}) => ({
  schema: 'd01.yuanxi.decision-trace.v1', id: 'trc_amzn_open', ts: U_T0 + 1000, asOf: U_T0 + 1000, slotMs: U_T0, profile: '12h|1',
  key: 'AMZNUSDT', label: 'AMZN', market: 'us', kind: 'perp', action: 'open', reasonCode: 'entry', reason: '模型高置信做多（全量模型 v2）', live: true,
  inputs: {
    price: 260.18, lastBar: { ts: U_T0 - 60000, open: 259.8, high: 260.5, low: 259.6, close: 260.18, volume: 123456 }, barsQuality: 'live',
    market: { regime: 'trendUp', regimeLabel: '上涨趋势', worldScore: 0.12, worldScale: 1, worldBlock: false, session: { session: 'us', riskMult: 1 }, flow: { score: 0.3, breadth: 0.62, side: 'long', sniperRisk: null }, breadth: 0.62 },
    worldEvents: { score: -0.2, count: 1, confirmed: 1, top: [{ id: 'ev1', title: '美联储讲话', layer: 'macro', direction: 'neutral', probability: 0.6, horizon: '1d', confirmed: true }] },
    memory: { available: true, regime: 'trendUp', exact: true, samples: 12, winRate: 0.58, expectancy: 0.002, quality: 'ok', constraints: [] },
    experiences: { total: 3, recent: [{ id: 'exp1', title: '类似突破', status: 'accepted', updatedAt: U_T0 - 3600000 }] },
    notes: { matched: 1, total: 20, recent: [{ id: 'n1', ts: U_T0 - 7200000, text: TR_LONG_NOTE, tags: ['earnings'] }] },
    evidence: { available: true, source: 'model_report', featureGroups: ['market', 'macro', 'chinese', 'evidence'], evidenceDim: 73, allEvidence: true, coverage: null, coverageNote: 'per-sample coverage not persisted' },
    featureContract: { name: 'macro-full', featureSet: 'full', hash: 'abc123def4567890', version: 'v1', inputDim: 341, evidenceDim: 73, featureGroups: ['market', 'macro', 'chinese', 'evidence'], allEvidence: true },
    classic: { direction: 'long', conviction: 0.6, net: 0.6, threshold: 0.24, regime: 'trendUp', topContributions: [{ id: 'c1', family: 'momentum', direction: 'long', score: 0.4, weight: 0.3 }] },
    fastPath: false, llm: { enabled: false, vetoed: false, adjust: null, adjustIgnored: null, apiKey: 'sk-secret-test-123' },
  },
  model: {
    present: true, valid: true, covered: true, version: 'ys-macro-ft-20261218-064452', family: 'macro', predictionId: 'macro_1',
    direction: 'long', conviction: 0.61, net: 0.61, size: 0.45, modelNet: 0.61, confidence: 0.61, threshold: 0.33975419, highConf: true,
    probUp: 0.805, probDown: 0.195, probFlat: null, probSource: 'binary_up_down', entryMs: U_T0, validUntilMs: U_T0 + 4 * 3600000,
    stale: false, staleReason: null, attention: { available: false, weights: null, reason: 'not_supported_for_family' }, attribution: 'model_output_only',
    note: '模型输出+输入摘要，不是 LLM 内心独白；attention 未导出，不伪造',
  },
  arbitration: {
    mode: 'model_primary', legacy: false, engine: 'yuanxi', driver: 'model', classic: { direction: 'long', conviction: 0.6, net: 0.6, threshold: 0.24 }, model: { direction: 'long', conviction: 0.61, signed: 0.61, modelNet: 0.61 },
    agree: 'agree', conflict: 'none', conflictAction: null, agreeBoost: 1.2, conflictSize: null, classicVetoConviction: null, modelVetoConfidence: null,
    riskMultiplier: 1.1, effectiveSize: 0.495, fallback: null, modelLead: true, vetoed: false, llmAdjust: null, llmAdjustIgnored: null,
    summary: '模型为主 + 经典辅助：同向加成 ×1.20；driver=model',
  },
  risk: {
    riskBudget: 1234.56, riskBudgetSource: 'position', riskBudgetEstimate: null, riskPerTradePct: 1, bias: 1.1, riskMultiplier: 1.1, effectiveBias: 1.21,
    cappedBy: 'symbol', atr: 2.1, leverage: 10, portfolio: { ok: true, block: false, scale: 1, notional: 1000, notionalPct: 12.5, heat: 0.2, heatPct: 20, limits: {}, reasons: [] },
    world: { score: 0.12, scale: 1, block: false }, frozen: false, frozenBy: null, sessionRisk: 1, sniperRisk: null, blockReasons: [],
  },
  plan: {
    present: true, entry: 260.18, stop: 255.0, target1: 270.0, target2: 280.0, stopDistance: 5.18, atr: 2.1, direction: 'long', leverage: 10,
    planId: 'plan_1', decisionId: 'dec_1', planSource: 'auto', explain: null, planExplain: [TR_LONG_PLAN], note: '',
  },
  execution: {
    session: { runId: 'run-50', status: 'running', startedAt: '2026-12-18T00:00:00.000Z', trades: 1, opens: 2, positionsCount: 2, maxTrades: 99999 },
    position: { side: 'long', qty: 0.03, entry: 260.18, lastPrice: 260.4, mark: 260.4, unrealised: 0.66, stop: 255.0, target1: 270.0, leverage: 10, openedAt: U_T0 - 60000, riskBudget: 1234.56, cappedBy: 'symbol', planExplain: null, bias: 1.1 },
    positionSource: 'this-run',
    order: { clientOrderId: 'cid-1', status: 'filled', side: 'buy', qty: 0.03, filledQty: 0.03, avgPrice: 260.18, price: 260.18, fees: { total: 0.08 }, fee: 0.08, slippageBps: 1.2, deviationUsd: 0.03, error: null, reason: null, reduceOnly: false, venue: 'paper', updatedAt: U_T0, fills: [{ qty: 0.03, price: 260.18, fee: 0.08 }] },
    events: [
      { ts: U_T0, kind: 'order', action: 'open', status: 'filled', price: 260.18, qty: 0.03, pnl: null, fee: 0.08, reason: 'entry', note: '开仓成交' },
      { ts: U_T0 - 60000, kind: 'decision', action: 'entry', status: 'ok', price: 260.18, qty: 0, pnl: null, fee: null, reason: 'entry', note: '模型判定入场' },
    ],
    cooldown: null,
    lastTrade: { ts: U_T0 - 3600000, action: 'close', side: 'long', qty: 0.02, price: 258.0, pnl: 1.5, fee: 0.05, reason: 'manual_close', status: 'filled' },
    counts: { opens: 2, trades: 1, closedTrades: 1, maxTrades: 99999, positionsCount: 2 }, note: '',
  },
  outputs: { action: 'open', direction: 'long', size: 0.495, open: true, orderStatus: 'filled', reasonCode: 'entry', reason: '模型高置信做多（全量模型 v2）' },
  updates: { positionBefore: 'flat', positionAfter: 'long', opensDelta: 1, tradesDelta: 0, equityDelta: null, note: 'updates 仅当能从上一 tick/事件确认；否则 delta=null 不猜' },
  attribution: { kind: 'auditable_io_chain_not_llm_cot', modelOutputOnly: true, attentionAvailable: false },
  ...over,
})
const uTraceBtcCurrent = () => ({
  schema: 'd01.yuanxi.decision-trace.v1', id: 'trc_btc_skip', ts: U_T0 + 2000, asOf: U_T0 + 2000, slotMs: U_T0, profile: '12h|1', key: 'BTCUSDT', label: 'BTC', action: 'skip', reasonCode: 'low_confidence', reason: '低置信，不交易', live: true,
  inputs: { price: 95000, barsQuality: 'live', market: { regime: 'range', worldScore: 0.05, worldBlock: false }, featureContract: { name: 'macro-full', inputDim: 341 }, classic: null, fastPath: true },
  model: { version: 'ys-macro-ft-20261218-064452', family: 'macro', direction: 'flat', probUp: 0.55, probDown: 0.45, probFlat: null, probSource: 'binary_up_down', confidence: 0.05, threshold: 0.33975419, highConf: false, staleReason: 'low_confidence' },
  arbitration: { mode: 'model_primary', driver: 'flat', summary: '低置信 → 不交易' },
  risk: {}, plan: { present: false },
  execution: { counts: { opens: 2, trades: 1, positionsCount: 1 }, note: '' },
  outputs: { action: 'skip', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'low_confidence', reason: '低置信，不交易' },
  attribution: { kind: 'auditable_io_chain_not_llm_cot', modelOutputOnly: true, attentionAvailable: false },
})
const uTracePayload = (over = {}) => {
  const symbols = over.symbols ?? uTraceSymbols()
  const recent = over.recent ?? uTraceRecentFor('AMZNUSDT')
  return {
    ok: true, schema: 'd01.yuanxi.decision-trace.v1', generatedAt: U_T0 + 5000, serverNow: U_T0 + 5000, empty: false,
    control: { mode: 'model_primary', legacy: false, label: '模型为主', labelEn: 'Model primary', engine: 'macro', modelOwned: true },
    model: { activeVersion: 'ys-macro-ft-20261218-064452', family: 'macro', featureSet: 'full', featureContract: { name: 'macro-full', featureSet: 'full', hash: 'abc123def4567890', version: 'v1', inputDim: 341, evidenceDim: 73, featureGroups: ['market', 'macro', 'chinese', 'evidence'], allEvidence: true }, threshold: 0.33975419, coveredCount: 4, signalsCount: 2, stalePolicy: 'flatten', attention: { available: false, weights: null, reason: 'not_exported_in_live_forecasts' }, attribution: 'model_output_only' },
    attribution: { kind: 'auditable_io_chain_not_llm_cot', modelOutputOnly: true, attentionAvailable: false, notes: ['auditable I/O chain; not an LLM inner monologue'] },
    selected: 'AMZNUSDT', snapshot: { ts: U_T0 + 5000, ageMs: 1000, stale: false },
    current: over.current !== undefined ? over.current : uTraceCurrent(),
    symbols, recent,
    limits: { ringMax: 300, maxLimit: 200, limit: 50, returned: recent.length, symbols: symbols.length, current: 1, ringStored: recent.length },
    retention: { ringPath: 'yuanxi/decision-traces.jsonl', ringMax: 300, maxAgeHours: 24, stored: recent.length, oldestAt: U_T0 - 3600000, newestAt: U_T0 + 1000, note: 'hot ring' },
    errors: [], ...over,
  }
}

test('模型决策链（渲染）：五段链/无 attention 标注/动作+原因/最近 20 条 ring/多标的/只读 JSON 截断脱敏', async () => {
  const app = createCockpitHarness()
  app.setTrace(uTracePayload())
  await app.boot()
  assertRenderClean(app.rt)
  let text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 9000)}`)
  has('模型决策链 · 实时思维链')
  has('可核查的输入/输出/归因链，不是 LLM 内心独白')
  has('无 attention 权重')
  has('不是 LLM 内心独白')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-trace-panel'] === 'true'), 'data-trace-panel present')
  assert.ok(app.textOf(app.elementsOf('div').find((el) => el.props['data-trace-panel'] === 'true')).length > 300, 'trace card has content')
  // task-58 C：默认人话，技术五段/JSON 折叠在「技术细节」里（默认不显示）。
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-trace-stage']).length, 0, 'technical five-stage chain is collapsed by default')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-trace-plain'] === 'true'), 'plain-language explanation is shown by default')
  const techBtn = app.buttons().find((b) => b.props['data-trace-tech-toggle'] === 'true')
  assert.ok(techBtn, 'technical details toggle present')
  await techBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  text = app.pageText()
  const stages = app.elementsOf('div').filter((el) => el.props['data-trace-stage'])
  assert.deepEqual(stages.map((s) => s.props['data-trace-stage']), ['inputs', 'model', 'arbitration', 'risk', 'execution'], 'five stages in order: inputs → model → arbitration → risk/plan → execution')
  for (const title of ['输入', '模型', '仲裁', '风控 / 计划', '执行 / 输出']) has(title)
  // inputs
  has('260.18'); has('0.805'); has('0.195'); has('0.61'); has('0.339754'); has('binary_up_down')
  has('上涨趋势'); has('World 分数'); has('0.58'); has('特征契约'); has('macro-full'); has('341 维')
  has('类似突破'); has('已匹配 1 / 20'); has('财报后动能延续')
  // model / arbitration / risk / plan / execution key values
  has('模型净分'); has('高置信'); has('控制模式'); has('model_primary'); has('驱动'); has('同向加成'); has('1.2'); has('摘要'); has('模型为主 + 经典辅助')
  has('风险预算'); has('1234.56'); has('封顶来源'); has('symbol'); has('入场'); has('止损'); has('目标 1'); has('计划说明')
  has('已平仓 1'); has('已开仓 2'); has('持仓 2'); has('filled'); has('成交'); has('滑点 bps')
  has('入场信号'); has('模型高置信做多（全量模型 v2）')
  const noAtt = app.elementsOf('div').find((el) => el.props['data-trace-no-attention'] === 'true')
  assert.ok(noAtt, 'data-trace-no-attention present')
  assert.ok(app.textOf(noAtt).includes('无 attention 权重') && app.textOf(noAtt).includes('不是 LLM 内心独白'), 'honest no-attention note')

  // Ring: 22 AMZN entries, latest 20 shown by default; all action labels mapped.
  let ringBtns = app.elementsOf('button').filter((b) => b.props['data-trace-recent'])
  assert.equal(ringBtns.length, 20, 'ring shows latest 20 by default')
  has('显示 20 / 22 条')
  for (const label of ['开仓', '持有', '观察', '跳过', '阻止', '平仓', '拒单', '冷却中', '等待']) assert.ok(text.includes(label), `ring action label ${JSON.stringify(label)}`)
  const showAllBtn = app.buttons().find((b) => b.props['data-trace-show-all'] === 'true')
  assert.ok(showAllBtn, 'show-all button for >20 ring entries')
  await showAllBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  ringBtns = app.elementsOf('button').filter((b) => b.props['data-trace-recent'])
  assert.equal(ringBtns.length, 22, 'show all shows 22 ring entries')
  assert.ok(app.pageText().includes('显示 22 / 22 条'))

  // Read-only JSON: collapsed by default; expanded shows attribution, redacts secrets, truncates long strings.
  assert.ok(!app.elementsOf('pre').some((el) => el.props['data-trace-json'] === 'true'), 'JSON collapsed by default')
  const jsonBtn = app.buttons().find((b) => b.props['data-trace-json-toggle'] === 'true')
  assert.ok(jsonBtn, 'JSON toggle button')
  await jsonBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  const pre = app.elementsOf('pre').find((el) => el.props['data-trace-json'] === 'true')
  assert.ok(pre, 'read-only JSON expanded')
  const jsonText = app.textOf(pre)
  assert.ok(jsonText.includes('auditable_io_chain_not_llm_cot'), 'JSON includes attribution kind')
  assert.ok(jsonText.includes('[redacted]'), 'secret-like keys redacted')
  assert.ok(!jsonText.includes('sk-secret-test-123'), 'API key not exposed in JSON')
  assert.ok(!jsonText.includes(TR_LONG_NOTE), 'very long strings truncated in JSON')
  assert.ok(jsonText.includes('…'), 'JSON contains truncation ellipsis')
  assert.ok(!app.pageText().includes(TR_LONG_PLAN), 'long planExplain not rendered in full in stage rows (truncated with title tooltip)')
  assert.ok(app.pageText().includes('…'), 'stage row shows truncation ellipsis')

  // Switch symbol: new fetch with ?symbol=BTCUSDT, skip/low-confidence chain shown.
  app.setTrace(uTracePayload({ selected: 'BTCUSDT', current: uTraceBtcCurrent(), recent: uTraceRecentFor('BTCUSDT').slice(0, 2) }))
  const select = app.elementsOf('select').find((el) => el.props['data-trace-symbol-select'] === 'true')
  assert.ok(select, 'symbol selector present')
  assert.equal(select.props.value, 'AMZNUSDT')
  assert.deepEqual(select.children.map((o) => o.props.value), ['AMZNUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT'], 'symbol selector lists all current symbols')
  await select.props.onChange({ target: { value: 'BTCUSDT' } })
  await app.settle()
  assertRenderClean(app.rt)
  assert.ok(app.requests.some((r) => r.method === 'GET' && r.route.startsWith('/d01/api/yuanxi/decision-trace') && r.route.includes('symbol=BTCUSDT')), 'switching symbol requests the trace with ?symbol=BTCUSDT')
  text = app.pageText()
  has('BTC · BTCUSDT')
  has('低置信 · 不交易')
  has('低置信，不交易')
  has('跳过')
  const head = app.elementsOf('div').find((el) => el.props['data-trace-chain-head'] === 'true')
  assert.ok(head && app.textOf(head).includes('BTC') && !app.textOf(head).includes('AMZN'), 'chain head switched to BTC')
  assert.equal(app.elementsOf('button').filter((b) => b.props['data-trace-recent']).length, 2, 'ring narrowed to BTC entries')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-trace-stage']).length, 5, 'switching keeps the five-stage chain')
})

test('模型决策链（渲染）：5s 轮询刷新、切标的后旧响应丢弃、失败保留旧数据+提示、空态友好', async () => {
  const app = createCockpitHarness()
  app.setTrace(uTracePayload())
  await app.boot()
  assertRenderClean(app.rt)
  const chainHead = () => app.elementsOf('div').find((el) => el.props['data-trace-chain-head'] === 'true')
  assert.ok(app.textOf(chainHead()).includes('AMZN · AMZNUSDT'))
  assert.ok(app.pageText().includes('入场信号'))
  const traceReqs = () => app.requests.filter((r) => r.route.startsWith('/d01/api/yuanxi/decision-trace'))
  const initialReqs = traceReqs().length
  assert.ok(initialReqs >= 1, 'initial trace fetch on entering the yuanxi view')

  // 5s poll picks up a new action/reason on the same symbol.
  app.setTrace(uTracePayload({ current: uTraceCurrent({ action: 'close', reasonCode: 'manual_close', reason: '手动平仓', outputs: { action: 'close', direction: 'flat', size: null, open: false, orderStatus: 'filled', reasonCode: 'manual_close', reason: '手动平仓' } }) }))
  await app.tracePoll()
  assertRenderClean(app.rt)
  assert.ok(traceReqs().length > initialReqs, '5s poll fetched decision-trace again')
  assert.ok(app.textOf(chainHead()).includes('平仓'), 'new action rendered after poll')
  assert.ok(app.pageText().includes('手动平仓'), 'new reason rendered after poll')
  assert.ok(app.pageText().includes('手动平仓'), 'human reason shown')

  // Stale response: hold an AMZN poll, switch to BTC (fresh response applies), then resolve the old AMZN response -> must be ignored.
  const heldOld = app.holdNextTrace()
  await app.tracePoll()
  app.setTrace(uTracePayload({ selected: 'BTCUSDT', current: uTraceBtcCurrent(), recent: uTraceRecentFor('BTCUSDT').slice(0, 2) }))
  const select = app.elementsOf('select').find((el) => el.props['data-trace-symbol-select'] === 'true')
  await select.props.onChange({ target: { value: 'BTCUSDT' } })
  await app.settle()
  assertRenderClean(app.rt)
  assert.ok(app.textOf(chainHead()).includes('BTC · BTCUSDT'), 'BTC chain shown')
  assert.ok(app.pageText().includes('低置信 · 不交易'))
  heldOld.resolve(uTracePayload()) // old AMZN payload resolves late
  await app.settle()
  assertRenderClean(app.rt)
  assert.ok(app.textOf(chainHead()).includes('BTC · BTCUSDT'), 'stale AMZN response must not overwrite the BTC chain')
  assert.ok(!app.textOf(chainHead()).includes('AMZN'), 'stale response discarded')

  // Failure: error message shown, old BTC chain retained, retry note shown.
  app.setTrace({ ok: false, error: 'trace backend temporarily down', code: 'trace_unavailable', generatedAt: U_T0 + 9000, serverNow: U_T0 + 9000, control: null, model: null, selected: null, current: null, symbols: [], recent: [], limits: { ringMax: 300, limit: 50 }, retention: {}, errors: [] })
  await app.tracePoll()
  assertRenderClean(app.rt)
  const errEl = app.elementsOf('div').find((el) => el.props['data-trace-error'] === 'true')
  assert.ok(errEl, 'error line shown')
  assert.ok(app.textOf(errEl).includes('trace backend temporarily down'), 'error text shown')
  assert.ok(app.textOf(errEl).includes('保留上次结果'), 'retry/keep-old note shown')
  assert.ok(app.textOf(chainHead()).includes('BTC · BTCUSDT'), 'old BTC chain retained on failure')
  assert.ok(app.pageText().includes('低置信 · 不交易'), 'old chain content retained on failure')

  // Empty: friendly empty state, error cleared, no stale current chain.
  app.setTrace({ ok: true, empty: true, error: null, schema: 'd01.yuanxi.decision-trace.v1', generatedAt: U_T0 + 12000, serverNow: U_T0 + 12000, selected: null, current: null, symbols: [], recent: [], limits: { ringMax: 300, limit: 50 }, retention: {}, message: '还没有盘面快照，等待下一次 tick 生成判定。', errors: [] })
  await app.tracePoll()
  assertRenderClean(app.rt)
  assert.ok(app.pageText().includes('还没有盘面快照，等待下一次 tick 生成判定。'), 'friendly empty message')
  assert.ok(!app.elementsOf('div').some((el) => el.props['data-trace-current'] === 'true'), 'no current chain in empty state')
  assert.ok(!app.elementsOf('div').some((el) => el.props['data-trace-error'] === 'true'), 'error cleared on empty ok response')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-trace-empty'] === 'true'), 'data-trace-empty shown')
})

// Real default-state probe shape (legacy control, AMZN hold, model not covered, ring not written yet).
const uTraceLegacyCurrent = () => ({
  schema: 'd01.yuanxi.decision-trace.v1', id: 'trc_amzn_hold', ts: U_T0 + 1000, asOf: U_T0 + 1000, slotMs: U_T0, profile: '12h|1', key: 'AMZNUSDT', label: 'AMZN', market: 'us', kind: 'perp',
  action: 'hold', reasonCode: 'position_open', reason: '已有多持仓（0.0300 @ 260.18），继续持有；止损 258.84 / 目标 263.00；信号方向=flat；未触发退出阈值，继续持有', live: true,
  inputs: {
    price: 260.4, barsQuality: 'live', market: { regime: 'trendUp', worldScore: 0.05, breadth: 0.4, worldBlock: false }, worldEvents: { count: 0 },
    memory: { available: false }, experiences: { total: 0, recent: [] }, notes: { matched: 0, total: 20, recent: [] }, evidence: { available: false, source: 'none' },
    featureContract: { name: 'ys-macro-baseline', inputDim: 180 }, classic: { direction: 'flat', conviction: 0.2, net: 0.243, threshold: 0.24, regime: 'trendUp' }, fastPath: false, llm: { enabled: false, vetoed: false },
  },
  model: { present: false, valid: false, covered: false, version: null, family: null, direction: null, probUp: null, probDown: null, probFlat: null, confidence: null, threshold: null, highConf: null, attention: { available: false, weights: null, reason: 'not_supported_for_family' }, attribution: 'model_output_only', note: '模型未覆盖该标的 / legacy 模式' },
  arbitration: { mode: 'legacy', legacy: true, engine: 'classic', driver: 'flat', classic: { direction: 'flat', conviction: 0.2, net: 0.243, threshold: 0.24 }, model: null, agree: null, conflict: null, summary: 'legacy 行为：经典规则主导，模型未参与；driver=flat' },
  risk: { riskBudget: null, riskBudgetSource: 'unavailable', riskBudgetEstimate: null, cappedBy: null, frozen: false, blockReasons: [] },
  plan: { present: false, note: '未开仓，无 plan' },
  execution: {
    session: { runId: 'run-live', status: 'running', startedAt: '2026-12-18T16:35:56+08:00', opens: 2, trades: 0, positionsCount: 1, maxTrades: 99999 },
    position: { side: 'long', qty: 0.03, entry: 260.18, lastPrice: 260.4, unrealised: 0.66, stop: 258.84, target1: 263.0, leverage: 10 }, positionSource: 'this-run',
    order: { clientOrderId: 'hist-1', status: 'filled', side: 'buy', qty: 0.03444669, filledQty: 0.03444669, avgPrice: 260.18 }, events: [], cooldown: null,
    lastTrade: { ts: U_T0 - 3600000, action: 'open', side: 'long', qty: 0.03444669, price: 260.18, pnl: null, reason: 'entry', status: 'filled' },
    counts: { opens: 2, trades: 0, closedTrades: 0, maxTrades: 99999, positionsCount: 1 },
    note: 'orderStatus: filled/pending/none/rejected；无订单=未成交，看 action/reason；order 为该 key 最新订单（可能为历史单）',
  },
  outputs: { action: 'hold', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'position_open', reason: '已有多持仓（0.0300 @ 260.18），继续持有；止损 258.84 / 目标 263.00；信号方向=flat；未触发退出阈值，继续持有' },
  updates: { positionBefore: 'long', positionAfter: 'long', opensDelta: null, tradesDelta: null, equityDelta: null },
  attribution: { kind: 'auditable_io_chain_not_llm_cot', modelOutputOnly: true, attentionAvailable: false },
})
const uTraceLegacyPayload = () => {
  const legacySymbols = [{ key: 'AMZNUSDT', label: 'AMZN', action: 'hold', direction: 'flat', driver: 'flat', engine: 'classic', ts: U_T0 + 1000, slotMs: U_T0, reasonCode: 'position_open', reason: '已有多持仓，继续持有', hasPosition: true, positionSide: 'long', confidence: null, threshold: null, controlMode: 'legacy' }]
  return uTracePayload({
    selected: 'AMZNUSDT', current: uTraceLegacyCurrent(), symbols: legacySymbols, recent: [],
    control: { mode: 'legacy', legacy: true, label: '旧行为（primary/advisory）', engine: 'classic', modelOwned: false },
    model: { activeVersion: null, family: null, featureSet: null, featureContract: null, threshold: null, coveredCount: 0, signalsCount: 0, stalePolicy: null, attention: { available: false, weights: null, reason: 'unknown' }, attribution: 'model_output_only' },
    limits: { ringMax: 300, maxLimit: 200, limit: 50, returned: 0, symbols: 1, current: 1, ringStored: 0 },
    retention: { ringPath: 'yuanxi/decision-traces.jsonl', ringMax: 300, maxAgeHours: 24, stored: 0, trackKey: 'tracks.decisionTraces', trackRetention: 'hot-only; never trimmed or compressed by data-retention' },
  })
}

test('模型决策链（渲染）：真实默认态 legacy / 模型未覆盖 / 无 ring 也能读懂；无 undefined/NaN、不伪造概率', async () => {
  const app = createCockpitHarness()
  app.setTrace(uTraceLegacyPayload())
  await app.boot()
  assertRenderClean(app.rt)
  const legacyTechBtn = app.buttons().find((b) => b.props['data-trace-tech-toggle'] === 'true')
  assert.ok(legacyTechBtn, 'technical toggle present for legacy probe')
  await legacyTechBtn.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await app.settle()
  assertRenderClean(app.rt)
  let text = app.pageText()
  const has = (needle) => assert.ok(text.includes(needle), `missing ${JSON.stringify(needle)}\n--- page ---\n${text.slice(0, 9000)}`)
  has('持有')
  has('已有持仓')
  has('已有多持仓（0.0300 @ 260.18），继续持有')
  has('legacy')
  has('旧行为（primary/advisory）')
  has('否（未覆盖 / 未参与）')
  has('经典信号')
  has('flat')
  has('0.243')
  has('已平仓 0')
  has('已开仓 2')
  has('持仓 1')
  has('最近订单（可能为历史单）')
  has('该标的暂无 ring 记录（仅显示当前判定）')
  has('无 attention 权重')
  has('legacy 行为：经典规则主导，模型未参与')
  assert.ok(!text.includes('undefined'), 'real legacy probe must not render undefined')
  assert.ok(!text.includes('NaN'), 'real legacy probe must not render NaN')
  const modelStage = app.elementsOf('div').find((el) => el.props['data-trace-stage'] === 'model')
  assert.ok(modelStage, 'model stage still present for a legacy / uncovered symbol')
  const modelText = app.textOf(modelStage)
  assert.ok(modelText.includes('否（未覆盖 / 未参与）'), 'model presence is shown honestly as no')
  for (const fabricated of ['涨概率', '跌概率', '横盘概率', 'probUp', 'probDown', '0.805']) assert.ok(!modelText.includes(fabricated), `must not fabricate model probability: ${fabricated}`)
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-trace-stage']).length, 5, 'still a five-stage chain')
  assert.ok(app.elementsOf('button').filter((b) => b.props['data-trace-recent']).length === 0, 'no ring entries yet (ring not written)')
})

// ── task-58 A：模型管理（移除/加载/说明）+ 基座再训练 + 自动再训练/门控 ─────────────────────────
test('模型管理（渲染）：说明 catalog/fallback、移除确认（active 禁用/后端拒绝）、加载面板（搜索/筛选/隐藏恢复/外部）、基座再训练、自动设置保存/失败/门控', async () => {
  const hiddenVersion = 'ys-macro-hidden-20261217'
  const extVersion = 'ys-external-20261218-x'
  const described = accessMacro({
    description: {
      summary: '面向 4 币的宏观模型说明（真实）', summaryEn: 'Macro model description (real)',
      supports: { symbolsCount: 4, profiles: ['4h', '8h', '12h', '24h'], featureSet: 'full', featureContract: 'full', evidenceDim: 0, attention: false, inputDim: 180, paramCount: 123456, threshold: 0.2062, samples: { train: 1000, val: 200, test: 100 } },
      availability: { paper: { ok: true, reasons: [] }, live: { ok: false, reasons: ['live 未就绪'] }, recommendedForLabel: '模拟盘验证（不建议实盘）', recommendedFor: 'paper' },
      howToUse: ['先用于模拟盘。'], limitations: ['65% 未达（acc 51.9%）', 'evidence train/val=0'], recommendedForLabel: '模拟盘验证（不建议实盘）', recommendedForLive: false,
    },
  })
  const hiddenModel = accessMacro({ version: hiddenVersion, label: '旧宏观（已移除）', active: false, hidden: true, removed: true, hiddenAt: U_T0, sourceClass: 'hidden', description: null })
  const extModel = accessFm({ version: extVersion, label: '外部独立模型', family: 'macro', familyLabel: 'macro', modelKind: 'macro', external: true, standalone: true, sourceClass: 'external', imported: true, active: false, ckptPath: 'C:\\models\\external-x.ckpt', featureContract: { name: 'full' }, threshold: 0.2, symbolsCount: 4 })
  const baseModels = [described, accessFm(), accessV3()]
  const app = createCockpitHarness()
  app.setStatus(uBaseStatus())
  app.setModelsCatalog(accessCatalog({ models: baseModels, training: [] }))
  app.setModelsAll(accessCatalog({ models: [...baseModels, hiddenModel, extModel], training: [], counts: { total: 5, visible: 3, hidden: 1, external: 1, standalone: 1, loaded: 4, active: 1 } }))
  app.setModelsRetrainResponse({ ok: true, job: { id: 'retrain-ui-1', kind: 'retrain', family: 'fullmarket_v3', baseVersion: ACCESS_V3, childVersion: 'ys-macro-v3-child-1', state: 'training', trigger: 'manual' } })
  app.setAutoSettings({ enabled: false, autoPromote: 'off', baseVersion: null, triggers: { intervalMin: 0, newDataBoundaries: 0, newTrades: 0, newNotes: 0, newExperience: 0, manualWeightChange: false }, epochs: 2, seeds: 1, maxHours: 1 })
  app.setAutoState({ lastCheckAt: U_T0 - 60000, runsToday: 0, lastGate: { jobId: 'retrain-old', childVersion: 'ys-child-old', baseVersion: ACCESS_MACRO, passed: true, evaluatedAt: U_T0 - 3600000, improvedMetrics: ['accuracy'], checks: [{ id: 'minAccuracy', ok: true }] }, lastPromotion: { status: 'promoted', target: 'paper', previousVersion: ACCESS_MACRO } })
  app.setAutoSaveResponse({ ok: true, settings: { enabled: true, autoPromote: 'paper', triggers: { intervalMin: 0, newDataBoundaries: 0, newTrades: 3, newNotes: 0, newExperience: 0, manualWeightChange: false }, epochs: 2, seeds: 1, maxHours: 1 }, state: { runsToday: 0, lastCheckAt: U_T0 } })
  await app.boot()
  assertRenderClean(app.rt)
  assert.ok(app.elementsOf('div').some((el) => el.props['data-model-lifecycle'] === 'true'), 'retrain/auto card present')
  // active model: hide disabled with prompt; description from catalog
  const activeHide = app.elementsOf('button').find((b) => b.props['data-model-hide'] === ACCESS_MACRO)
  assert.ok(activeHide, 'hide button present on active row')
  assert.equal(activeHide.props.disabled, true, 'active model hide is disabled (backend also rejects)')
  assert.equal(activeHide.props['data-model-hide-disabled'], 'true')
  assert.ok(String(activeHide.props.title ?? '').includes('仅隐藏') && String(activeHide.props.title ?? '').includes('active'), 'active hide explained')
  const aboutBtn = app.elementsOf('button').find((b) => b.props['data-model-about-toggle'] === ACCESS_MACRO)
  await aboutBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  let about = app.elementsOf('div').find((el) => el.props['data-model-about'] === ACCESS_MACRO)
  assert.ok(about, 'about block expanded')
  let aboutText = app.textOf(about)
  for (const needle of ['面向 4 币的宏观模型说明（真实）', '模拟盘验证（不建议实盘）', '65% 未达（acc 51.9%）', 'evidence train/val=0', '先用于模拟盘', '无 attention 权重（不伪造）', '123,456 参数', '来自模型目录 description']) assert.ok(aboutText.includes(needle), `about missing ${JSON.stringify(needle)}`)
  const fmAboutBtn = app.elementsOf('button').find((b) => b.props['data-model-about-toggle'] === ACCESS_FM)
  await fmAboutBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  about = app.elementsOf('div').find((el) => el.props['data-model-about'] === ACCESS_FM)
  aboutText = app.textOf(about)
  assert.ok(aboutText.includes('后端 description 未就绪'), 'fallback description explicitly labelled')
  assert.ok(aboutText.includes('65% 是目标不是保证'), 'fallback includes honest 65% limitation')
  assertRenderClean(app.rt)

  // Hide: confirm only (no file delete), POST {version, confirm:true}; backend rejection shows error.
  const fmHide = app.elementsOf('button').find((b) => b.props['data-model-hide'] === ACCESS_FM)
  assert.equal(fmHide.props.disabled, false, 'non-active model can be hidden')
  await fmHide.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  assert.ok(app.elementsOf('div').some((el) => el.props['data-model-hide-confirm'] === ACCESS_FM), 'hide confirm shown')
  assert.ok(!app.requests.some((r) => r.route.includes('/models/hide')), 'no hide request before confirm')
  const hideSubmit = app.elementsOf('button').find((b) => b.props['data-model-hide-confirm-submit'] === 'true')
  await hideSubmit.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  assertRenderClean(app.rt)
  const hideReq = app.requests.filter((r) => r.route === '/d01/api/yuanxi/models/hide').pop()
  assert.ok(hideReq && hideReq.method === 'POST', 'hide POST sent')
  assert.deepEqual(hideReq.body, { version: ACCESS_FM, confirm: true }, 'hide body carries version + confirm')
  assert.ok(app.pageText().includes('已从列表隐藏'), 'hide notice says hidden from list (files kept)')
  assert.ok(app.pageText().includes('文件与 lineage 未删除'), 'hide notice explains files/lineage kept')
  // backend rejection (training_base) is surfaced, not swallowed
  app.setModelsHideResponse({ ok: false, code: 'training_base', error: '当前训练基座不能移除，请先结束训练' })
  const v3Hide = app.elementsOf('button').find((b) => b.props['data-model-hide'] === ACCESS_V3)
  await v3Hide.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  await app.elementsOf('button').find((b) => b.props['data-model-hide-confirm-submit'] === 'true').props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  assertRenderClean(app.rt)
  assert.ok(app.pageText().includes('当前训练基座不能移除'), 'backend hide rejection error shown')
  app.setModelsHideResponse({ ok: true, version: ACCESS_FM, hidden: true, removed: true, filesKept: true })

  // Load panel: search / filters / restore hidden / load external / manual external path.
  const openLoad = app.elementsOf('button').find((b) => b.props['data-model-load-open'] === 'true')
  await openLoad.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  assertRenderClean(app.rt)
  assert.ok(app.requests.some((r) => r.method === 'GET' && r.route.startsWith('/d01/api/yuanxi/models?') && r.route.includes('includeHidden=1')), 'load panel requests includeHidden catalog')
  let panel = app.elementsOf('div').find((el) => el.props['data-model-load-panel'] === 'true')
  assert.ok(panel, 'load panel open')
  let panelRows = app.elementsOf('div').filter((el) => el.props['data-model-panel-row'])
  assert.equal(panelRows.length, 5, 'panel lists visible + hidden + external (deduped)')
  assert.ok(panelRows.some((r) => r.props['data-model-panel-row'] === hiddenVersion && r.props['data-model-panel-state'] === 'hidden'), 'hidden model listed')
  assert.ok(panelRows.some((r) => r.props['data-model-panel-row'] === extVersion && r.props['data-model-panel-state'] === 'external'), 'external model listed')
  const search = app.elementsOf('input').find((el) => el.props['data-model-search'] === 'true')
  await search.props.onChange({ target: { value: 'external' } }); await app.settle()
  panelRows = app.elementsOf('div').filter((el) => el.props['data-model-panel-row'])
  assert.deepEqual(panelRows.map((r) => r.props['data-model-panel-row']), [extVersion], 'search filters by version/name/source')
  await search.props.onChange({ target: { value: '' } }); await app.settle()
  const hiddenFilter = app.elementsOf('button').find((b) => b.props['data-model-filter'] === 'hidden')
  await hiddenFilter.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  panelRows = app.elementsOf('div').filter((el) => el.props['data-model-panel-row'])
  assert.deepEqual(panelRows.map((r) => r.props['data-model-panel-row']), [hiddenVersion], 'hidden filter shows only hidden models')
  const loadHiddenBtn = app.elementsOf('button').find((b) => b.props['data-model-load'] === hiddenVersion)
  assert.ok(loadHiddenBtn, 'load button for hidden model')
  await loadHiddenBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle(30)
  const loadReq = app.requests.filter((r) => r.route === '/d01/api/yuanxi/models/load').pop()
  assert.ok(loadReq && loadReq.method === 'POST', 'load POST sent')
  assert.deepEqual(loadReq.body, { version: hiddenVersion }, 'restore hidden sends {version}')
  assert.ok(app.pageText().includes('已加载'), 'load notice shown')
  app.setModelsLoadResponse({ ok: true, loaded: true, imported: true, version: extVersion, origin: 'copy', sourceClass: 'external' })
  const extFilter = app.elementsOf('button').find((b) => b.props['data-model-filter'] === 'external')
  await extFilter.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle(30)
  const loadExtBtn = app.elementsOf('button').find((b) => b.props['data-model-load'] === extVersion)
  assert.ok(loadExtBtn, 'load button for external model')
  await loadExtBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle(30)
  const extReq = app.requests.filter((r) => r.route === '/d01/api/yuanxi/models/load').pop()
  assert.ok(extReq && extReq.body.version === extVersion && String(extReq.body.path ?? '').includes('external-x.ckpt'), 'external load sends version + path')
  // manual external path form
  const extPathInput = app.elementsOf('input').find((el) => el.props['data-model-external-path'] === 'true')
  const extVersionInput = app.elementsOf('input').find((el) => el.props['data-model-external-version'] === 'true')
  await extPathInput.props.onChange({ target: { value: 'C:\\models\\manual.ckpt' } }); await app.settle()
  await extVersionInput.props.onChange({ target: { value: 'ys-manual-ext' } }); await app.settle()
  const loadManualBtn = app.elementsOf('button').find((b) => b.props['data-model-load-external'] === 'true')
  await loadManualBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle(30)
  const manualReq = app.requests.filter((r) => r.route === '/d01/api/yuanxi/models/load').pop()
  assert.ok(manualReq && manualReq.body.path === 'C:\\models\\manual.ckpt' && manualReq.body.version === 'ys-manual-ext', 'manual external load sends path + version')
  assertRenderClean(app.rt)

  // Retrain from a selected loaded base (v3): confirm first, then POST exact body; base not overwritten; job shown.
  const baseSelect = app.elementsOf('select').find((el) => el.props['data-retrain-base'] === 'true')
  assert.ok(baseSelect, 'base selector present')
  assert.ok(baseSelect.children.some((o) => o.props.value === ACCESS_MACRO) && baseSelect.children.some((o) => o.props.value === ACCESS_V3), 'base selector lists loaded models (macro/v3)')
  await baseSelect.props.onChange({ target: { value: ACCESS_V3 } }); await app.settle()
  const epochsInput = app.elementsOf('input').find((el) => el.props['data-retrain-epochs'] === 'true')
  const seedsInput = app.elementsOf('input').find((el) => el.props['data-retrain-seeds'] === 'true')
  const notesInput = app.elementsOf('input').find((el) => el.props['data-retrain-notes'] === 'true')
  await epochsInput.props.onChange({ target: { value: '3' } }); await app.settle()
  await seedsInput.props.onChange({ target: { value: '2' } }); await app.settle()
  await notesInput.props.onChange({ target: { value: '加入最近 7 天成交与笔记' } }); await app.settle()
  const retrainBtn = app.elementsOf('button').find((b) => b.props['data-retrain-submit'] === 'true')
  await retrainBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  assert.ok(app.elementsOf('div').some((el) => el.props['data-retrain-confirm-panel'] === 'true'), 'retrain confirm panel appears before submit')
  assert.ok(!app.requests.some((r) => r.route === '/d01/api/yuanxi/models/retrain'), 'no retrain POST before confirm')
  const confirmBody = app.textOf(app.elementsOf('div').find((el) => el.props['data-retrain-confirm-panel'] === 'true'))
  assert.ok(confirmBody.includes(ACCESS_V3) && confirmBody.includes('不覆盖基座') && confirmBody.includes('不保证提升'), 'confirm explains base kept / no improvement guarantee')
  const retrainConfirm = app.elementsOf('button').find((b) => b.props['data-retrain-confirm-submit'] === 'true')
  await retrainConfirm.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle(30)
  assertRenderClean(app.rt)
  const retrainReq = app.requests.filter((r) => r.route === '/d01/api/yuanxi/models/retrain').pop()
  assert.ok(retrainReq && retrainReq.method === 'POST', 'retrain POST sent after confirm')
  assert.deepEqual(retrainReq.body, { baseVersion: ACCESS_V3, confirm: true, family: 'auto', mode: 'continue', initFromBase: true, epochs: 3, seeds: 2, dataDays: 30, notes: '加入最近 7 天成交与笔记', autoPromote: false }, 'retrain body sends selected base + config, never overwrites base')
  assert.ok(app.pageText().includes('已提交再训练'), 'retrain notice shown')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-retrain-job'] === 'retrain-ui-1'), 'retrain job row shown (running)')
  assert.ok(/training|训练中/i.test(app.textOf(app.elementsOf('div').find((el) => el.props['data-retrain-job'] === 'retrain-ui-1'))), 'job state shown')

  // Auto-retrain/gate settings: loaded state, gate result display, save, error (draft only), tick.
  assert.ok(app.pageText().includes('后端已保存'), 'auto settings marked saved on backend')
  assert.ok(app.pageText().includes('接受') && app.pageText().includes('promotion promoted → paper'), 'last gate/promotion result shown')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-auto-last-gate'] === 'true'), 'last gate element present')
  const autoEnable = app.elementsOf('input').find((el) => el.props['data-auto-enabled'] === 'true')
  assert.equal(autoEnable.props.checked, false, 'auto retrain default off')
  await autoEnable.props.onChange({ target: { checked: true } }); await app.settle()
  const autoPromote = app.elementsOf('select').find((el) => el.props['data-auto-promote'] === 'true')
  assert.ok(!autoPromote.children.some((o) => o.props.value === 'live'), 'no live option in autoPromote (live never auto)')
  await autoPromote.props.onChange({ target: { value: 'paper' } }); await app.settle()
  const newTrades = app.elementsOf('input').find((el) => el.props['data-auto-trigger'] === 'newTrades')
  await newTrades.props.onChange({ target: { value: '3' } }); await app.settle()
  assert.ok(app.pageText().includes('仅本机草稿（未生效）'), 'edited draft marked local draft only until saved')
  const autoSaveBtn = app.elementsOf('button').find((b) => b.props['data-auto-save'] === 'true')
  await autoSaveBtn.props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle(30)
  assertRenderClean(app.rt)
  const autoReq = app.requests.filter((r) => r.route === '/d01/api/yuanxi/models/auto' && r.method === 'POST').pop()
  assert.ok(autoReq, 'auto settings POST sent')
  assert.equal(autoReq.body.enabled, true)
  assert.equal(autoReq.body.autoPromote, 'paper', 'autoPromote only off/paper')
  assert.equal(autoReq.body.triggers.newTrades, 3, 'trigger threshold sent')
  assert.ok(autoReq.body.triggers && 'manualWeightChange' in autoReq.body.triggers && 'intervalMin' in autoReq.body.triggers, 'all trigger keys sent')
  assert.ok(app.pageText().includes('自动再训练设置已保存'), 'auto save notice shown')
  // failure -> draft kept, explicitly not active (not pretending)
  app.setAutoSaveResponse({ ok: false, error: 'auto api not ready' })
  const autoEnable2 = app.elementsOf('input').find((el) => el.props['data-auto-enabled'] === 'true')
  await autoEnable2.props.onChange({ target: { checked: false } }); await app.settle()
  await app.elementsOf('button').find((b) => b.props['data-auto-save'] === 'true').props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle(30)
  assertRenderClean(app.rt)
  const autoErr = app.textOf(app.elementsOf('div').find((el) => el.props['data-auto-error'] === 'true'))
  assert.ok(autoErr.includes('auto api not ready') && autoErr.includes('autoTrain API 尚未就绪'), 'auto save failure explains draft-only / not active')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-auto-error'] === 'true'), 'auto error rendered')
  assert.ok(app.pageText().includes('仅本机草稿（未生效）'), 'failed save stays marked as draft only')
  // tick now (explicit force+confirm)
  app.setAutoSaveResponse(null)
  await app.elementsOf('button').find((b) => b.props['data-auto-tick'] === 'true').props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle(30)
  assertRenderClean(app.rt)
  const tickReq = app.requests.filter((r) => r.route === '/d01/api/yuanxi/models/auto/tick').pop()
  assert.ok(tickReq && tickReq.body.force === true && tickReq.body.confirm === true, 'auto tick sends force+confirm')
  assert.ok(app.textOf(app.elementsOf('div').find((el) => el.props['data-auto-notice'] === 'true')).includes('started'), 'tick action shown')
  // safety copy: live never auto + no guarantee + rollback
  const text = app.pageText()
  assert.ok(text.includes('live 永不自动升级') && text.includes('不保证提升') && text.includes('可回滚'), 'safety/limits copy present')
})

// ── task-58 C：决策链人话（explain-ready 优先 + fallback；data_degraded 醒目且不是看空）────────────────
test('模型决策链（人话）：explain-ready 优先（headline/steps/verdict/warnings/glossary）+ 技术折叠；data_degraded fallback 醒目且不称看空', async () => {
  const backendExplain = {
    version: 'trace-language.v1', schema: 'd01.yuanxi.decision-explain.v1', locale: 'zh', tone: 'warn',
    headline: 'BTC 这次不交易：行情数据降级（degraded），风控暂停新开仓——不是模型看空。',
    summary: '行情数据不合格，风控先暂停新开仓；这不是方向判断。',
    steps: [
      { key: 'inputs', title: '看到了什么', text: 'K 线质量 degraded；世界分正常。', tone: 'warn' },
      { key: 'model', title: '模型怎么判断', text: '这次模型没有给出有效方向（no_valid_forecast）。', tone: 'info' },
      { key: 'arbitration', title: '谁说了算', text: '控制模式 model_primary，但数据阻断优先。', tone: 'info' },
      { key: 'risk', title: '风险与仓位检查', text: 'data_degraded：风控暂停新开仓，不是模型看空。', tone: 'warn' },
      { key: 'execution', title: '最后做了什么', text: '没有下单；继续观察。', tone: 'info' },
    ],
    verdict: { action: 'blocked', label: '风控暂停（数据降级）', plain: '这轮不操作，等数据恢复。', tone: 'warn' },
    whyNot: ['不是模型看空：这次模型没有给出有效方向，真正原因是行情数据不合格。'],
    warnings: [{ code: 'data_degraded', severity: 'warn', text: '行情数据降级（degraded）：风控暂停新开仓；不是模型看空。' }],
    warningTexts: ['行情数据降级（degraded）：风控暂停新开仓；不是模型看空。'],
    evidenceNote: '证据层本次不可用；这是证据积累不足，不是模型看空。模型只输出概率/方向，没有注意力权重。',
    attributionNote: '模型只输出概率/方向，没有可展示的注意力权重；这不是 LLM 的内心独白。',
    glossary: [{ key: 'data_degraded', label: '数据降级', plain: '行情数据不完整；风控暂停新开仓，不是看空。', technical: 'barsQuality: degraded' }],
    glossaryTerms: ['data_degraded'],
  }
  const blockedCurrent = uTraceCurrent({
    key: 'BTCUSDT', label: 'BTC', action: 'blocked', reasonCode: 'data_degraded', reason: '行情数据降级，风控暂停新开仓',
    inputs: { ...uTraceCurrent().inputs, barsQuality: 'degraded', price: 95000 },
    risk: { ...uTraceCurrent().risk, blockReasons: ['data_degraded'], frozen: false },
    plan: { present: false },
    outputs: { action: 'blocked', direction: 'flat', size: null, open: false, orderStatus: 'none', reasonCode: 'data_degraded', reason: '行情数据降级，风控暂停新开仓' },
    explain: backendExplain,
  })
  const app = createCockpitHarness()
  app.setTrace(uTracePayload({ selected: 'BTCUSDT', current: blockedCurrent, recent: [] }))
  await app.boot()
  assertRenderClean(app.rt)
  const text = app.pageText()
  const plain = app.elementsOf('div').find((el) => el.props['data-trace-plain'] === 'true')
  assert.ok(plain, 'plain block present')
  assert.equal(plain.props['data-trace-plain-source'], 'backend', 'backend explain preferred when ready')
  assert.ok(text.includes('BTC 这次不交易：行情数据降级（degraded），风控暂停新开仓——不是模型看空。'), 'backend headline rendered')
  assert.ok(!app.elementsOf('div').some((el) => el.props['data-trace-plain-source'] === 'fallback'), 'no fallback when backend explain present')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-trace-step']).length, 5, '5 human steps')
  assert.deepEqual(app.elementsOf('div').filter((el) => el.props['data-trace-step']).map((el) => el.props['data-trace-step']), ['inputs', 'model', 'arbitration', 'risk', 'execution'], 'steps follow chain order')
  assert.ok(app.textOf(app.elementsOf('span').find((el) => el.props['data-trace-verdict'] === 'true')).includes('风控暂停（数据降级）'), 'verdict label shown')
  assert.ok(app.elementsOf('div').some((el) => el.props['data-trace-data-issue'] === 'true'), 'data_degraded highlighted as data issue (not bearish)')
  assert.ok(app.textOf(app.elementsOf('div').find((el) => el.props['data-trace-data-issue'] === 'true')).includes('数据问题 ≠ 模型看空'))
  assert.ok(app.elementsOf('div').some((el) => el.props['data-trace-warning'] === 'data_degraded'), 'warn code data_degraded')
  assert.ok(app.textOf(app.elementsOf('div').find((el) => el.props['data-trace-why-not'] === 'true')).includes('不是模型看空'))
  assert.ok(app.textOf(app.elementsOf('div').find((el) => el.props['data-trace-evidence-note'] === 'true')).includes('证据积累不足'))
  assert.ok(app.textOf(app.elementsOf('div').find((el) => el.props['data-trace-attribution-note'] === 'true')).includes('不是 LLM 的内心独白'))
  assert.ok(app.elementsOf('span').some((el) => el.props['data-trace-glossary'] === 'data_degraded'), 'glossary chip from backend')
  assert.ok(String(app.elementsOf('span').find((el) => el.props['data-trace-glossary'] === 'data_degraded').props.title).includes('不是看空'), 'glossary tooltip plain meaning')
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-trace-stage']).length, 0, 'technical five-stage chain collapsed by default')
  assert.ok(!app.elementsOf('button').some((b) => b.props['data-trace-json-toggle'] === 'true'), 'read-only JSON not shown before tech expand')
  await app.elementsOf('button').find((b) => b.props['data-trace-tech-toggle'] === 'true').props.onClick({ preventDefault() {}, stopPropagation() {} }); await app.settle()
  assert.equal(app.elementsOf('div').filter((el) => el.props['data-trace-stage']).length, 5, 'tech five stages available after expand')
  assert.ok(app.elementsOf('button').some((b) => b.props['data-trace-json-toggle'] === 'true'), 'JSON toggle available inside tech details')

  // fallback path: no explain in trace; local rule generates plain language and highlights data_degraded.
  const fallbackCurrent = { ...blockedCurrent }; delete fallbackCurrent.explain
  const app2 = createCockpitHarness()
  app2.setTrace(uTracePayload({ selected: 'BTCUSDT', current: fallbackCurrent, recent: [] }))
  await app2.boot()
  assertRenderClean(app2.rt)
  const plain2 = app2.elementsOf('div').find((el) => el.props['data-trace-plain'] === 'true')
  assert.equal(plain2.props['data-trace-plain-source'], 'fallback', 'local fallback used when backend explain absent')
  const text2 = app2.pageText()
  assert.ok(text2.includes('不是模型看空'), 'fallback headline explicitly says data issue is not bearish')
  assert.ok(text2.includes('数据问题 ≠ 模型看空'), 'fallback data issue banner')
  assert.ok(app2.elementsOf('div').some((el) => el.props['data-trace-warning'] === 'data_degraded'), 'fallback warning data_degraded')
  assert.ok(app2.elementsOf('div').filter((el) => el.props['data-trace-step']).length === 5, 'fallback still renders 5 human steps')
  assert.ok(app2.elementsOf('div').some((el) => el.props['data-trace-why-not'] === 'true'), 'fallback whyNot')
  assert.ok(text2.includes('证据') && text2.includes('不是 LLM'), 'fallback evidence/attribution notes')
  assert.ok(!text2.includes('undefined') && !text2.includes('NaN'), 'fallback plain text has no undefined/NaN')
})
