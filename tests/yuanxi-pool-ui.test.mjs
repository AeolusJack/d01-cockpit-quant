/**
 * Static acceptance for the quant settings pool on a 172-symbol full-market
 * pool (the cockpit render harness lives in yuanxi-ui.test.mjs; the quant
 * panel has no render harness, so this pins the source-level wiring).
 *
 * Requirements: search, collapse (24 chips by default), "select all shown",
 * old <=24 pools unchanged, save logic (toggleUniverse/addSymbol) untouched.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const source = read('packages/d01-quant/client.js')
const bundle = read('client.js')

const has = (pattern, message) => assert.ok(pattern.test(source), message)

test('量化池（大池）：>24 标的时显示搜索/展开/全选；默认折叠 24 个；旧 20 池不显示这些控件、视觉不变', () => {
  has(/const POOL_COLLAPSED_COUNT = 24/, 'collapsed page size is 24')
  has(/const \[poolQuery, setPoolQuery\] = useState\(''\)/, 'pool search state')
  has(/const \[poolExpanded, setPoolExpanded\] = useState\(false\)/, 'pool expanded state')
  has(/const poolQueryNorm = String\(poolQuery \?\? ''\)\.trim\(\)\.toUpperCase\(\)/, 'query normalised to uppercase')
  has(/const poolLarge = allKeys\.length > POOL_COLLAPSED_COUNT/, 'controls only for >24 keys (legacy 4/20 pools unchanged)')
  has(/const poolVisible = poolLarge && !poolQueryNorm && !poolExpanded \? poolMatched\.slice\(0, POOL_COLLAPSED_COUNT\) : poolMatched/, 'default collapses to 24, search/expand shows all matches')
  // search matches key, base label and the Chinese/English instrument names
  has(/\[key, poolKeyLabel\(key\), item\?\.label, item\?\.zh\]\.some\(value => String\(value \?\? ''\)\.toUpperCase\(\)\.includes\(poolQueryNorm\)\)/, 'search matches key/base/label/zh')
  // render uses the filtered/collapsed list, never raw allKeys
  has(/poolVisible\.map\(key => \{/, 'chips render poolVisible')
  assert.ok(!/allKeys\.map\(key => \{/.test(source), 'chips must not render raw allKeys (172 chips at once)')
  // controls are gated on poolLarge so <=24 keeps the old layout
  has(/poolLarge \? h\('div', \{ 'data-pool-controls': 'true'/, 'pool controls only for large pools')
  has(/'data-pool-count': 'true'/, 'pool count shown')
  has(/h\(TextInput, \{\s*value: poolQuery,\s*onChange: value => setPoolQuery\(value\),\s*placeholder: t\('settings\.poolSearch'\)/, 'search input bound to poolQuery')
  has(/h\(Chip, \{ onClick: \(\) => setPoolExpanded\(value => !value\) \}, poolExpanded \? t\('settings\.poolCollapse'\) : t\('settings\.poolExpand'\)\)/, 'expand/collapse toggle')
  has(/h\(Chip, \{ onClick: selectPoolVisible \}, `\$\{t\('settings\.poolSelectFiltered'\)\} \(\$\{poolSelectable\.length\}\)`\)/, 'select-all shown/filtered control')
  has(/poolQueryNorm && !poolMatched\.length \? h\('span'[\s\S]{0,120}t\('settings\.poolNoMatch'\)\)/, 'empty search result message')
  // select-all only adds the currently shown/filtered keys; existing active keys kept; empty is a no-op
  has(/const poolSelectable = poolQueryNorm \? poolMatched : poolVisible/, 'select-all targets shown/filtered keys only')
  assert.ok(source.includes('const selectPoolVisible = () => {'), 'select-all helper present')
  assert.ok(source.includes('for (const key of poolSelectable) next.add(key)'), 'select-all adds currently shown/filtered keys')
  assert.ok(source.includes("void saveSettings({ universe: [...next].join(',') }, 'universe')"), 'select-all saves through the existing universe save path')
  // save semantics untouched
  has(/const toggleUniverse = key => \{\s*const next = new Set\(active\)/, 'toggleUniverse semantics unchanged')
  has(/const addSymbol = raw => \{/, 'addSymbol unchanged')
  has(/if \(!\/\^\[A-Z0-9\]\{2,20\}\$\/\.test\(code\)\) return/, 'manual add still accepts RKLB/ORCL etc.')
})

test('量化池 i18n keys exist in both inline dictionaries and are wired', () => {
  for (const [key, zh, en] of [
    ['settings.poolSearch', '搜索标的（代码/名称）', 'Search symbols (key/name)'],
    ['settings.poolExpand', '展开全部', 'Show all'],
    ['settings.poolCollapse', '收起', 'Collapse'],
    ['settings.poolSelectFiltered', '全选当前列表', 'Select all shown'],
    ['settings.poolNoMatch', '没有匹配的标的', 'No matching symbols'],
  ]) {
    assert.ok(source.includes(`'${key}': '${zh}'`), `zh key missing: ${key}`)
    assert.ok(source.includes(`'${key}': '${en}'`), `en key missing: ${key}`)
    assert.ok(source.includes(`t('${key}')`), `key not referenced: ${key}`)
  }
  // Root bundle (once rebuilt from packages) must carry the same pool wiring.
  assert.ok(bundle.includes('poolVisible.map(key => {'), 'root client bundle still has the old allKeys pool render — run node scripts/bundle-client.mjs')
  assert.ok(bundle.includes("'data-pool-controls': 'true'"), 'root client bundle must include the pool controls')
  assert.ok(bundle.includes('const POOL_COLLAPSED_COUNT = 24'), 'root client bundle must include the collapsed-page constant')
})
