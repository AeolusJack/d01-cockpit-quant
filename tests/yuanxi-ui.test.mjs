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
