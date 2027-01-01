/**
 * 172-symbol coverage contract for a fullmarket activation (task-47 + task-46).
 *
 * The real fullmarket report/universe contains `OUSDT` (base `O`, one char).
 * `macroTargets` must treat OUSDT as a covered target; otherwise the 172-symbol
 * deploy would leave it to classic/uncovered handling. This pins:
 *   - activate's deploy (deployFullmarketModel) lists all 172 symbols;
 *   - macroTargets() resolves all 172 D-01 defs as covered, including OUSDT.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeModelFixture, baseConfig, FULLMARKET_VERSION, fullmarketSymbols } from './model-fixtures.mjs'

const ISOLATED_ROOT = mkdtempSync(join(tmpdir(), 'd01-model-coverage-'))
process.env.D01_STATE_DIR = ISOLATED_ROOT
process.env.D01_FULLMARKET_UNIVERSE = join(ISOLATED_ROOT, 'no-such-universe.json')
process.on('exit', () => { try { rmSync(ISOLATED_ROOT, { recursive: true, force: true }) } catch { /* best effort */ } })

const { macroTargets } = await import('../packages/d01-quant/quant/yuanxi/macro.js')
const { buildModelCatalog } = await import('../packages/d01-quant/quant/models/catalog.mjs')
const loops = await import('../packages/d01-quant/quant/models/loops.mjs')

test('fullmarket deploy symbols (172, incl OUSDT) all resolve to covered macro targets', async () => {
  const fx = makeModelFixture()
  try {
    const catalog = buildModelCatalog({
      stateRoot: fx.stateRoot, env: {}, roots: fx.roots, config: baseConfig(),
      deploy: loops.readDeployRaw(fx.stateRoot), session: undefined, loop: loops.readLoopState(fx.stateRoot),
    })
    const entry = catalog.models.find(m => m.version === FULLMARKET_VERSION)
    assert.ok(entry, 'fullmarket v2 entry present')
    assert.equal(entry.symbolsCount, 172)
    assert.ok(entry.symbols.includes('OUSDT'))

    const deployed = loops.deployFullmarketModel({ stateRoot: fx.stateRoot, entry, target: 'paper', days: 7, env: {}, roots: fx.roots })
    assert.equal(deployed.ok, true, JSON.stringify(deployed))
    const deploy = loops.readDeployRaw(fx.stateRoot)
    assert.equal(deploy.active, true)
    assert.equal(deploy.version, FULLMARKET_VERSION)
    assert.equal(deploy.symbolsCount, 172)
    assert.equal(deploy.symbols.length, 172)
    assert.ok(deploy.symbols.includes('OUSDT'))

    // minimal D-01-style defs for every model symbol (D-01 defs carry the full
    // key in `symbol`, e.g. { key: 'BTCUSDT', symbol: 'BTCUSDT', ... }).
    const defs = entry.symbols.map(key => ({ key, symbol: key, kind: 'perp', market: 'crypto', label: key }))
    const targets = macroTargets(defs, { deploy })
    assert.equal(targets.length, 172, `all 172 symbols must be covered; got ${targets.length}: missing ${entry.symbols.filter(k => !targets.some(t => t.key === k)).join(', ')}`)
    const o = targets.find(t => t.key === 'OUSDT')
    assert.ok(o, 'OUSDT is a model-covered target (task-46 macro.js TARGET_SYMBOL_RE allows 1-char bases)')
    assert.equal(o.symbol, 'O', 'base is the 1-char O')
    assert.equal(new Set(targets.map(t => t.key)).size, 172, 'no duplicate target keys')
    assert.deepEqual([...new Set(fullmarketSymbols(172))].length, 172)
  } finally {
    fx.cleanup()
  }
})
