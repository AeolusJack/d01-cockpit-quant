/**
 * Full-market D-01 universe compatibility tests (offline, temp state dir).
 *
 * Covers the D-01 side of "the model must trade the whole OKX pool":
 *   - defOf/UNIVERSE classify OKX stocks/ETFs/commodities (RKLB/ORCL/SOXL/XAU…)
 *     while the legacy `*USDT` -> crypto default and A-share handling stay put;
 *   - the collector's universe.json is read dynamically (schema
 *     fullmarket.universe.v1), controls the defOf classification and the
 *     panel pool list (library), and a missing/corrupt file degrades cleanly;
 *   - config save keeps a 172-symbol pool and the settings/start helpers cap
 *     at 300 (no more silent 40-symbol truncation);
 *   - `start-paper` universe resolution: deploy.symbols wins, fullmarket config
 *     / universe.json are not overwritten with 4 coins, and an old 4-coin
 *     deploy without symbols keeps the exact legacy pool.
 *
 * No network, no real state dir, no running app/loop is touched.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-fullmarket-universe-'))
const UNIVERSE_FILE = join(ROOT, 'fullmarket-universe.json')
process.env.D01_STATE_DIR = ROOT
process.env.D01_FULLMARKET_UNIVERSE = UNIVERSE_FILE
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ } })

const market = await import('../packages/d01-quant/quant/yuanxi/market.js')
const engine = await import('../packages/d01-quant/quant/engine.js')
const config = await import('../packages/d01-quant/quant/config.js')

const writeJson = (file, value) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify(value, null, 2)) }
const LEGACY = ['BTC', 'ETH', 'SOL', 'BNB']

test('defOf: OKX stocks/ETFs/commodities are classified (market us/commodity + kind stock/etf/commodity); legacy defaults unchanged', () => {
  const expected = {
    RKLBUSDT: ['us', 'stock'],
    ORCLUSDT: ['us', 'stock'],
    CRCLUSDT: ['us', 'stock'],
    HOODUSDT: ['us', 'stock'],
    SNDKUSDT: ['us', 'stock'],
    SKHYNIXUSDT: ['us', 'stock'],
    ANTHROPICUSDT: ['us', 'stock'],
    SOXLUSDT: ['us', 'etf'],
    SOXSUSDT: ['us', 'etf'],
    XAUUSDT: ['commodity', 'commodity'],
    XAGUSDT: ['commodity', 'commodity'],
    CLUSDT: ['commodity', 'commodity'],
  }
  for (const [key, [marketName, kind]] of Object.entries(expected)) {
    const def = engine.defOf(key)
    assert.ok(def, `${key} resolves`)
    assert.equal(def.market, marketName, `${key} market`)
    assert.equal(def.kind, kind, `${key} kind`)
    assert.equal(def.symbol, key)
    assert.equal(def.key, key)
    assert.equal(def.label, key.slice(0, -4))
  }
  // lowercase / surrounding whitespace tolerated
  assert.equal(engine.defOf(' rklbusdt ').kind, 'stock')
  // The embedded sample is part of UNIVERSE so the curated list is not the old 22 only.
  for (const key of Object.keys(expected)) assert.ok(engine.UNIVERSE.some(def => def.key === key), `${key} in UNIVERSE`)
  // Legacy curated entries keep their exact old shape.
  assert.deepEqual(engine.defOf('BTCUSDT'), { key: 'BTCUSDT', label: 'BTC', zh: '比特币', market: 'crypto', kind: 'perp', symbol: 'BTCUSDT' })
  assert.deepEqual(engine.defOf('NVDAUSDT'), { key: 'NVDAUSDT', label: 'NVDA', zh: '英伟达', market: 'us', kind: 'perp', symbol: 'NVDAUSDT' })
  // Unknown *USDT keeps the old crypto/perp default (not silently mislabelled as a stock).
  assert.deepEqual(engine.defOf('DOGEUSDT'), { key: 'DOGEUSDT', label: 'DOGE', zh: 'DOGE', market: 'crypto', kind: 'perp', symbol: 'DOGEUSDT' })
  assert.deepEqual(engine.defOf('WIFUSDT'), { key: 'WIFUSDT', label: 'WIF', zh: 'WIF', market: 'crypto', kind: 'perp', symbol: 'WIFUSDT' })
  // A-shares still work and unknown/non-symbol input stays null.
  assert.equal(engine.defOf('600519').market, 'cn')
  assert.equal(engine.defOf('600519').kind, 'stock')
  assert.equal(engine.defOf('SH000001').kind, 'index')
  assert.equal(engine.defOf('NOT-A-SYMBOL'), null)
})

test('universe.json: dynamic classification + library merge; missing/corrupt file falls back to the embedded sample', () => {
  // No file yet -> static sample classifies RKLB; a custom base is still the legacy crypto default.
  assert.equal(engine.defOf('RKLBUSDT').kind, 'stock')
  assert.equal(engine.defOf('NEWCOUSDT').market, 'crypto')

  const symbols = [
    { key: 'RKLBUSDT', base: 'RKLB', kind: 'stock', venue: 'okx' },
    { key: 'ORCLUSDT', base: 'ORCL', kind: 'stock', venue: 'okx' },
    { key: 'SOXLUSDT', base: 'SOXL', kind: 'etf', venue: 'okx' },
    { key: 'XAUUSDT', base: 'XAU', kind: 'commodity', venue: 'okx' },
    { key: 'WIFUSDT', base: 'WIF', kind: 'crypto', venue: 'okx' },
    { key: 'NEWCOUSDT', base: 'NEWCO', kind: 'stock', venue: 'okx' },
    { key: 'NEWETFUSDT', base: 'NEWETF', kind: 'etf', venue: 'okx' },
    { key: 'NEWMETALUSDT', base: 'NEWMETAL', kind: 'commodity', venue: 'okx' },
  ]
  writeJson(UNIVERSE_FILE, { schema: 'fullmarket.universe.v1', symbols, universe: symbols })
  market.resetFullmarketCacheForTests()

  const newco = engine.defOf('NEWCOUSDT')
  assert.equal(newco.market, 'us')
  assert.equal(newco.kind, 'stock')
  assert.equal(newco.label, 'NEWCO')
  assert.equal(engine.defOf('NEWETFUSDT').kind, 'etf')
  assert.equal(engine.defOf('NEWETFUSDT').market, 'us')
  assert.equal(engine.defOf('NEWMETALUSDT').market, 'commodity')
  assert.equal(engine.defOf('NEWMETALUSDT').kind, 'commodity')
  // A crypto base from the file stays crypto/perp.
  assert.equal(engine.defOf('WIFUSDT').market, 'crypto')
  assert.equal(engine.defOf('WIFUSDT').kind, 'perp')

  // Library = curated UNIVERSE first, then dynamic fullmarket entries; no dupes.
  const library = engine.libraryDefinitions()
  const keys = library.map(def => def.key)
  assert.equal(new Set(keys).size, keys.length, 'library has no duplicate keys')
  assert.equal(keys[0], 'BTCUSDT', 'curated order preserved')
  assert.ok(keys.includes('RKLBUSDT') && keys.includes('NEWCOUSDT') && keys.includes('SOXLUSDT') && keys.includes('XAUUSDT'))
  assert.ok(keys.includes('600519') && keys.includes('SH000001'), 'curated A-shares still in library')
  assert.equal(library.find(def => def.key === 'BTCUSDT').label, 'BTC', 'curated entry wins over a dynamic duplicate')
  assert.equal(library.find(def => def.key === 'NEWCOUSDT').kind, 'stock')

  // Collector writes atomically-ish; a corrupt file must not throw and falls back to static/sample.
  writeFileSync(UNIVERSE_FILE, '{"schema": "fullmarket.universe.v1", "symbols": [')
  market.resetFullmarketCacheForTests()
  assert.equal(engine.defOf('RKLBUSDT').kind, 'stock', 'embedded sample still classifies RKLB')
  assert.equal(engine.defOf('NEWCOUSDT').market, 'crypto', 'unknown custom base falls back to legacy default')
  assert.ok(engine.libraryDefinitions().some(def => def.key === 'RKLBUSDT'))

  // File removed -> same degradation.
  rmSync(UNIVERSE_FILE, { force: true })
  market.resetFullmarketCacheForTests()
  assert.equal(engine.defOf('RKLBUSDT').kind, 'stock')
  assert.equal(engine.defOf('NEWCOUSDT').kind, 'perp')
})

test('universe.json parser tolerates the alternative shapes (raw array, {universe}, {items}, string rows, instId rows)', () => {
  // raw array
  writeJson(UNIVERSE_FILE, [{ key: 'RKLBUSDT', base: 'RKLB', kind: 'stock' }])
  market.resetFullmarketCacheForTests()
  assert.equal(engine.defOf('RKLBUSDT').kind, 'stock')

  // { universe: [...] } with instId + string rows
  writeJson(UNIVERSE_FILE, { universe: [{ instId: 'ORCL-USDT-SWAP', kind: 'stock' }, 'SOXLUSDT'] })
  market.resetFullmarketCacheForTests()
  assert.equal(engine.defOf('ORCLUSDT').kind, 'stock')
  assert.equal(engine.defOf('SOXLUSDT').kind, 'etf', 'string row classified from the embedded ETF list')

  // { items: [...] } alias
  writeJson(UNIVERSE_FILE, { items: [{ key: 'NEWCOUSDT', kind: 'stock' }] })
  market.resetFullmarketCacheForTests()
  assert.equal(engine.defOf('NEWCOUSDT').kind, 'stock')
  rmSync(UNIVERSE_FILE, { force: true })
  market.resetFullmarketCacheForTests()
})

test('config save keeps a 172-symbol full-market pool; the settings helper caps at 300 (no 40 truncation)', () => {
  config.resetConfig()
  const pool172 = ['BTCUSDT', 'ETHUSDT', ...Array.from({ length: 170 }, (_, i) => `SYM${String(i).padStart(3, '0')}USDT`)]
  assert.equal(pool172.length, 172)
  config.saveConfig({ universe: pool172 })
  const saved = config.loadConfig()
  assert.equal(saved.universe.length, 172, 'all 172 keys persisted')
  assert.deepEqual(saved.universe, pool172)
  assert.equal(config.universeOf(saved).length, 172)
  // New symbols are not dropped by any legacy 40/20 list filter.
  assert.ok(saved.universe.includes('SYM169USDT'))

  // normalizeUniverseKeys is what the settings route uses: dedupe + uppercase + 300 cap.
  assert.deepEqual(market.normalizeUniverseKeys('btcusdt,rklbusdt, RKLBUSDT,,orclusdt'), ['BTCUSDT', 'RKLBUSDT', 'ORCLUSDT'])
  const huge = Array.from({ length: 350 }, (_, i) => `K${i}USDT`)
  const capped = market.normalizeUniverseKeys(huge)
  assert.equal(capped.length, 300)
  assert.equal(market.MAX_UNIVERSE_KEYS, 300)
  assert.equal(capped[0], 'K0USDT')
  assert.equal(capped.at(-1), 'K299USDT')
  // 300 is a cap, not a target: 172 passes through unchanged.
  assert.deepEqual(market.normalizeUniverseKeys(pool172), pool172)

  // The settings route must use the shared helper (not slice(0, 40)).
  const indexSource = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')
  assert.match(indexSource, /patch\.universe = normalizeUniverseKeys\(list\)/)
  assert.doesNotMatch(indexSource, /patch\.universe = \[\.\.\.new Set\(list\)\]\.slice\(0, ?40\)/)
  // direct saveConfig of a 350-symbol pool is bounded by normalizeUniverseKeys only on the route;
  // saveConfig itself must not have a hidden lower cap.
  config.saveConfig({ universe: huge })
  assert.equal(config.loadConfig().universe.length, 350, 'config.js itself no longer truncates a direct save')
  config.resetConfig()
})

test('start-paper universe resolution: explicit > deploy.symbols > fullmarket pool > legacy 4 coins', () => {
  // old 4-coin deploy, no fullmarket signal -> exact legacy pool
  const legacy = market.resolveStartPaperUniverse({ engine: 'macro', deploy: { active: true, version: 'ys-macro-old' }, configUniverse: ['BTCUSDT', 'NVDAUSDT'], fullmarketKeys: null, legacyBases: LEGACY })
  assert.deepEqual(legacy, { universe: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'], source: 'legacy-mtf' })
  // The default 19-key pool contains curated SPY/QQQ/NVDA etc. and must NOT be
  // mistaken for a fullmarket pool: an old deploy with the default config keeps
  // the exact legacy 4-coin behaviour.
  const DEFAULT_POOL = ['BTCUSDT', 'ETHUSDT', 'NVDAUSDT', 'AAPLUSDT', 'MSFTUSDT', 'GOOGLUSDT', 'AMZNUSDT', 'METAUSDT', 'TSLAUSDT', 'AMDUSDT', 'AVGOUSDT', 'MUUSDT', 'PLTRUSDT', 'COINUSDT', 'MSTRUSDT', 'SPCXUSDT', 'SPYUSDT', 'QQQUSDT']
  assert.deepEqual(
    market.resolveStartPaperUniverse({ engine: 'macro', deploy: { active: true }, configUniverse: DEFAULT_POOL, fullmarketKeys: null, legacyBases: LEGACY }),
    { universe: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'], source: 'legacy-mtf' },
  )

  // deploy.symbols (fullmarket deploy) wins over config and universe.json
  const fromDeploy = market.resolveStartPaperUniverse({
    engine: 'macro',
    deploy: { active: true, symbols: ['RKLBUSDT', 'orcl', 'SOXL-USDT-SWAP', 'XAUUSDT', 'BTCUSDT'] },
    configUniverse: ['BTCUSDT'],
    fullmarketKeys: ['BTCUSDT', 'RKLBUSDT'],
    legacyBases: LEGACY,
  })
  assert.deepEqual(fromDeploy, { universe: ['RKLBUSDT', 'ORCLUSDT', 'SOXLUSDT', 'XAUUSDT', 'BTCUSDT'], source: 'macro-deploy' })
  // `deploy.universe` alias works too
  const fromUniverse = market.resolveStartPaperUniverse({ engine: 'macro', deploy: { active: true, universe: [{ key: 'RKLBUSDT' }, 'ORCL'] }, configUniverse: [], fullmarketKeys: null, legacyBases: LEGACY })
  assert.deepEqual(fromUniverse.universe, ['RKLBUSDT', 'ORCLUSDT'])

  // explicit --symbols wins over everything and accepts bases / keys / instIds
  const explicit = market.resolveStartPaperUniverse({ engine: 'macro', explicitBases: ['RKLB', 'ORCLUSDT', 'SOXL-USDT-SWAP'], deploy: { symbols: ['BTC'] }, configUniverse: ['BTCUSDT'], fullmarketKeys: ['BTCUSDT'], legacyBases: LEGACY })
  assert.deepEqual(explicit, { universe: ['RKLBUSDT', 'ORCLUSDT', 'SOXLUSDT'], source: 'explicit' })
  assert.equal(explicit.universe.includes('BTCUSDT'), false, 'explicit list is authoritative')

  // old deploy (no symbols) but the config already holds a fullmarket pool -> keep it, do not write 4 coins
  const keepConfig = market.resolveStartPaperUniverse({ engine: 'macro', deploy: { active: true }, configUniverse: ['BTCUSDT', 'RKLBUSDT', 'ORCLUSDT'], fullmarketKeys: null, legacyBases: LEGACY })
  assert.deepEqual(keepConfig, { universe: ['BTCUSDT', 'RKLBUSDT', 'ORCLUSDT'], source: 'config-fullmarket' })

  // old deploy (no symbols) + collector universe.json -> use the fullmarket pool
  const fullmarket = market.resolveStartPaperUniverse({ engine: 'macro', deploy: { active: true }, configUniverse: ['BTCUSDT', 'NVDAUSDT'], fullmarketKeys: ['BTCUSDT', 'RKLBUSDT', 'SOXLUSDT', 'XAUUSDT'], legacyBases: LEGACY })
  assert.deepEqual(fullmarket, { universe: ['BTCUSDT', 'RKLBUSDT', 'SOXLUSDT', 'XAUUSDT'], source: 'fullmarket' })
  // ...and with the default pool it still uses universe.json instead of treating SPY/QQQ as fullmarket.
  const fullmarketDefault = market.resolveStartPaperUniverse({ engine: 'macro', deploy: { active: true }, configUniverse: DEFAULT_POOL, fullmarketKeys: ['BTCUSDT', 'RKLBUSDT', 'SOXLUSDT'], legacyBases: LEGACY })
  assert.equal(fullmarketDefault.source, 'fullmarket')
  assert.deepEqual(fullmarketDefault.universe, ['BTCUSDT', 'RKLBUSDT', 'SOXLUSDT'])

  // non-macro engines: old 4-coin default stays when no --symbols is given (fullmarket pool is macro-only)
  const mtf = market.resolveStartPaperUniverse({ engine: 'mtf', configUniverse: ['BTCUSDT', 'RKLBUSDT'], fullmarketKeys: ['BTCUSDT', 'RKLBUSDT'], legacyBases: LEGACY })
  assert.deepEqual(mtf, { universe: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'], source: 'legacy-mtf' })
  // ...but an explicit --symbols list is no longer rejected for other engines either.
  const rules = market.resolveStartPaperUniverse({ engine: 'rules', explicitBases: ['RKLB'], configUniverse: [], fullmarketKeys: null, legacyBases: LEGACY })
  assert.deepEqual(rules, { universe: ['RKLBUSDT'], source: 'explicit' })

  // The control script is wired to this shared resolver (and no longer rejects
  // --symbols outside MTF_SYMBOLS or blindly writes the 4-coin pool for macro).
  const controlSource = readFileSync(new URL('../scripts/yuanshi-control.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(controlSource, /--symbols 只支持/)
  assert.match(controlSource, /resolveStartPaperUniverse\(/)
  assert.match(controlSource, /fullmarketUniverseKeys\(\)/)
  assert.match(controlSource, /stateRoot, 'state', 'yuanxi', 'macro', 'deploy\.json'/)
  assert.match(controlSource, /const tradeUniverse = resolvedUniverse\.universe/)
  assert.match(controlSource, /universeSource/)
})
