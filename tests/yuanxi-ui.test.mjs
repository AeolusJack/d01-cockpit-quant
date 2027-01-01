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
  has('可核查的输入、输出与归因记录，不包含生成式推理文本')
  has('没有可展示的注意力权重')
  has('不包含生成式推理文本')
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
  assert.ok(app.textOf(noAtt).includes('没有可展示的注意力权重') && app.textOf(noAtt).includes('输入摘要'), 'honest no-attention note')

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
  has('没有可展示的注意力权重')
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
  assert.ok(app.textOf(app.elementsOf('div').find((el) => el.props['data-trace-attribution-note'] === 'true')).includes('没有可展示的注意力权重'))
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
  assert.ok(text2.includes('证据') && (text2.includes('不包含生成式推理文本') || text2.includes('没有可展示的注意力权重')), 'fallback evidence/attribution notes')
  assert.ok(!text2.includes('undefined') && !text2.includes('NaN'), 'fallback plain text has no undefined/NaN')
})
