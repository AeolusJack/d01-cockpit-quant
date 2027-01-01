/**
 * Real config.js compatibility for activation/rollback (task-47 × task-46).
 *
 * Uses the ACTUAL quant/config.js saveConfig (with market-engine-dev's
 * control-mode normalisation: non-empty flat controlMode folds into control.mode;
 * empty flat keeps a non-empty nested mode; bare empty clears to legacy) in a
 * throw-away D01_STATE_DIR. No default state is touched.
 *
 * Pins:
 *   - fullmarket activation patch persists engine=macro, universe, trading.mode,
 *     autoFallback=false/flat, control.mode=model_primary,
 *     control.modelPrimaryFallback=flat, control.uncoveredPolicy=flat,
 *     and controlModeOf(loadConfig()) === 'model_primary' after folding;
 *   - direct old-macro activation patch persists autoFallback=true/rules and
 *     control.modelPrimaryFallback=classic;
 *   - rollback restoreConfigPatch of a previous fullmarket snapshot keeps
 *     model_primary + flat safety fields (empty flat + nested mode survives);
 *   - rollback restore of the old legacy snapshot clears both flat and nested
 *     control mode -> legacy primary/advisory + autoFallback semantics.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-model-config-compat-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch { /* best effort */ } })

const config = await import('../packages/d01-quant/quant/config.js')
const { controlModeOf, effectiveControlMode } = await import('../packages/d01-quant/quant/models/contracts.mjs')
const { extractConfigSnapshot, restoreConfigPatch } = await import('../packages/d01-quant/quant/models/activation.mjs')

const FOUR = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT']
const many = Array.from({ length: 172 }, (_, i) => (i === 0 ? 'OUSDT' : `TST${String(i).padStart(3, '0')}USDT`))

test('real saveConfig: simple legacy config starts with no control mode', () => {
  const cfg = config.loadConfig()
  assert.equal(controlModeOf(cfg), null)
  assert.equal(effectiveControlMode(cfg), 'model_primary')
  assert.equal(cfg.trading.mode, 'paper')
  assert.equal(cfg.trading.liveEnabled, false)
})

test('real saveConfig: fullmarket activation patch persists control.mode + flat safety defaults (flat controlMode may fold to empty)', () => {
  const before = config.loadConfig()
  const legacySnapshot = extractConfigSnapshot(before)
  config.saveConfig({
    universe: many,
    yuanxi: {
      enabled: true, engine: 'macro', mode: 'primary', timeframe: '12h', horizonBars: 1,
      autoFallback: false, fallbackEngine: 'flat', stalePolicy: 'flatten',
      controlMode: 'model_primary',
      control: { ...(before.yuanxi?.control ?? {}), mode: 'model_primary', modelPrimaryFallback: 'flat', uncoveredPolicy: 'flat' },
    },
    trading: { mode: 'paper', liveEnabled: false },
  })
  const cfg = config.loadConfig()
  // on-disk folded shape: flat controlMode may be '', nested control.mode is authoritative
  const disk = JSON.parse(readFileSync(join(ROOT, 'state', 'config.json'), 'utf8'))
  assert.equal(disk.yuanxi.control.mode, 'model_primary')
  assert.ok(disk.yuanxi.controlMode === '' || disk.yuanxi.controlMode === 'model_primary', 'flat alias folded or equal')
  assert.equal(controlModeOf(cfg), 'model_primary', 'controlModeOf reads the nested mode even after folding')
  assert.equal(cfg.yuanxi.control.mode, 'model_primary')
  assert.equal(cfg.yuanxi.control.modelPrimaryFallback, 'flat', 'fullmarket model_primary never silently falls back to classic')
  assert.equal(cfg.yuanxi.control.uncoveredPolicy, 'flat')
  assert.equal(cfg.yuanxi.engine, 'macro')
  assert.equal(cfg.yuanxi.enabled, true)
  assert.equal(cfg.yuanxi.autoFallback, false)
  assert.equal(cfg.yuanxi.fallbackEngine, 'flat')
  assert.equal(cfg.yuanxi.stalePolicy, 'flatten')
  assert.equal(cfg.universe.length, 172)
  assert.ok(cfg.universe.includes('OUSDT'))
  assert.equal(cfg.trading.mode, 'paper')
  assert.equal(cfg.trading.liveEnabled, false)

  // direct old-macro activation after fullmarket: classic fallback defaults restored
  config.saveConfig({
    universe: FOUR,
    yuanxi: {
      enabled: true, engine: 'macro', mode: 'primary', timeframe: '12h', horizonBars: 1,
      autoFallback: true, fallbackEngine: 'rules', stalePolicy: 'flatten',
      controlMode: 'model_primary',
      control: { ...cfg.yuanxi.control, mode: 'model_primary', modelPrimaryFallback: 'classic', uncoveredPolicy: 'classic' },
    },
    trading: { mode: 'paper', liveEnabled: false },
  })
  const macroCfg = config.loadConfig()
  assert.equal(controlModeOf(macroCfg), 'model_primary')
  assert.equal(macroCfg.yuanxi.control.mode, 'model_primary')
  assert.equal(macroCfg.yuanxi.control.modelPrimaryFallback, 'classic', 'old 4-coin model_primary falls back to classic')
  assert.equal(macroCfg.yuanxi.control.uncoveredPolicy, 'classic')
  assert.equal(macroCfg.yuanxi.autoFallback, true)
  assert.equal(macroCfg.yuanxi.fallbackEngine, 'rules')
  assert.deepEqual(macroCfg.universe, FOUR)
})

test('real saveConfig + restoreConfigPatch: rollback restores legacy (both cleared) and previous fullmarket (nested mode + flat safety kept)', () => {
  // current state after the previous test = direct old macro with model_primary
  const start = config.loadConfig()
  const legacySnapshot = extractConfigSnapshot({ ...start, yuanxi: { ...start.yuanxi, control: { ...(start.yuanxi.control ?? {}), mode: '' }, controlMode: undefined } })

  // 1) simulate rollback to the old legacy snapshot
  config.saveConfig(restoreConfigPatch(legacySnapshot))
  let cfg = config.loadConfig()
  assert.equal(controlModeOf(cfg), null, 'legacy rollback clears control mode')
  assert.equal(cfg.yuanxi.control.mode, '', 'nested control.mode is empty (legacy)')
  assert.equal(cfg.yuanxi.autoFallback, true)
  assert.equal(cfg.yuanxi.fallbackEngine, 'rules')
  assert.equal(cfg.yuanxi.stalePolicy, 'flatten')
  assert.deepEqual(cfg.universe, FOUR)

  // 2) now pretend a fullmarket activation happened and capture ITS snapshot
  config.saveConfig({
    universe: many,
    yuanxi: {
      enabled: true, engine: 'macro', mode: 'primary', timeframe: '12h', horizonBars: 1,
      autoFallback: false, fallbackEngine: 'flat', stalePolicy: 'flatten',
      controlMode: 'model_primary',
      control: { ...(config.loadConfig().yuanxi?.control ?? {}), mode: 'model_primary', modelPrimaryFallback: 'flat', uncoveredPolicy: 'flat' },
    },
    trading: { mode: 'paper', liveEnabled: false },
  })
  const fullmarketCfg = config.loadConfig()
  const fullSnapshot = extractConfigSnapshot(fullmarketCfg)
  assert.equal(controlModeOf(fullmarketCfg), 'model_primary')

  // switch to a legacy macro config (e.g. direct macro activation without control)
  config.saveConfig({ universe: FOUR, yuanxi: { autoFallback: true, fallbackEngine: 'rules', controlMode: '', control: '' }, trading: { mode: 'paper', liveEnabled: false } })
  assert.equal(controlModeOf(config.loadConfig()), null, 'legacy intermediate state')
  assert.equal(config.loadConfig().yuanxi.control.mode, '', 'bare empty control clears nested mode to legacy')
  assert.equal(config.loadConfig().yuanxi.autoFallback, true)

  // 3) rollback to the fullmarket snapshot: empty flat + nested model_primary must survive
  const restore = restoreConfigPatch(fullSnapshot)
  assert.equal(restore.yuanxi.controlMode, '', 'flat alias from the folded snapshot is empty')
  assert.equal(restore.yuanxi.control.mode, 'model_primary', 'nested mode carried in the restore control object')
  config.saveConfig(restore)
  cfg = config.loadConfig()
  assert.equal(controlModeOf(cfg), 'model_primary', 'real saveConfig keeps nested mode when flat is empty')
  assert.equal(cfg.yuanxi.control.mode, 'model_primary')
  assert.equal(cfg.yuanxi.control.modelPrimaryFallback, 'flat', 'flat safety survives the rollback restore')
  assert.equal(cfg.yuanxi.control.uncoveredPolicy, 'flat')
  assert.equal(cfg.yuanxi.autoFallback, false)
  assert.equal(cfg.yuanxi.stalePolicy, 'flatten')
  assert.equal(cfg.universe.length, 172)

  // 4) rollback to the legacy snapshot again -> legacy
  config.saveConfig(restoreConfigPatch(legacySnapshot))
  cfg = config.loadConfig()
  assert.equal(controlModeOf(cfg), null)
  assert.equal(cfg.yuanxi.control.mode, '')
  assert.ok(cfg.yuanxi.controlMode === '' || cfg.yuanxi.controlMode === null)
  assert.equal(cfg.yuanxi.autoFallback, true)
  assert.equal(cfg.yuanxi.fallbackEngine, 'rules')
})

test('real saveConfig: live activation patch only flips mode/liveEnabled, paper activation disarms liveEnabled', () => {
  // pre-existing live config with keys (not real secrets; temp state only)
  config.saveConfig({
    trading: { venue: 'okx', mode: 'live', liveEnabled: true, okx: { apiKey: 'k', apiSecret: 's', passphrase: 'p', simulated: false } },
  })
  let cfg = config.loadConfig()
  assert.equal(cfg.trading.mode, 'live')
  assert.equal(cfg.trading.liveEnabled, true)
  assert.equal(cfg.trading.okx.simulated, false)

  // switch to paper via the activation patch shape (paper explicitly disarms liveEnabled)
  config.saveConfig({ trading: { mode: 'paper', liveEnabled: false }, universe: FOUR, yuanxi: { enabled: true, engine: 'macro' } })
  cfg = config.loadConfig()
  assert.equal(cfg.trading.mode, 'paper')
  assert.equal(cfg.trading.liveEnabled, false)
  // secrets are untouched by activation patches (never included)
  assert.equal(cfg.trading.okx.apiKey, 'k')
  assert.equal(cfg.trading.okx.simulated, false)

  // switching back to live only sets mode/liveEnabled; keys/simulated were already required by preflight
  config.saveConfig({ trading: { mode: 'live', liveEnabled: true } })
  cfg = config.loadConfig()
  assert.equal(cfg.trading.mode, 'live')
  assert.equal(cfg.trading.liveEnabled, true)
  assert.equal(cfg.trading.okx.simulated, false)
  assert.equal(cfg.trading.okx.apiKey, 'k')
})
