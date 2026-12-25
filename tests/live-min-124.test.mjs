/** 1.0.124: remove the 5U (and >=1U) live minimum gate; allow funded sub-1U live accounts to size; optional positive minimum still works. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { liveEquityGate } from '../packages/d01-quant/quant/live-min.js'
import { PERP_DEFAULTS, sizeEntry } from '../packages/d01-quant/quant/portfolio.js'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-124-'))
process.env.D01_STATE_DIR = ROOT
mkdirSync(join(ROOT, 'state'), { recursive: true })
const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(join(repo, rel), 'utf8')

test('1.0.124 live equity gate: default 0 allows sub-1U; positive configured value remains optional; old 5U config migrates to 0', async () => {
  assert.equal(liveEquityGate(0.8, 0).blocked, false)
  assert.equal(liveEquityGate(0.8, 0).minLiveEquityUsd, 0)
  assert.equal(liveEquityGate(0.4, undefined).blocked, false, 'undefined config → 0 (no minimum)')
  assert.equal(liveEquityGate(4.37, 5).blocked, true, 'legacy 5 still blocks only if explicitly configured')
  assert.equal(liveEquityGate(5, 5).blocked, false)
  assert.match(liveEquityGate(4.37, 5).reason, /最低可执行 5U/)
  assert.match(liveEquityGate(4.37, 5).reason, /设为 0 可关闭/)
  assert.equal(liveEquityGate(0.4, 0.5).blocked, true, 'user opt-in 0.5U minimum still works')
  // loadConfig migration: legacy configVersion 10 + minLiveEquityUsd 5 → 0, version 11
  writeFileSync(join(ROOT, 'state', 'config.json'), JSON.stringify({ configVersion: 10, risk: { minLiveEquityUsd: 5 } }))
  const cfg = await import('../packages/d01-quant/quant/config.js')
  const migrated = cfg.loadConfig()
  assert.equal(migrated.risk.minLiveEquityUsd, 0, 'legacy 5U guard removed on upgrade')
  assert.equal(migrated.configVersion, 11)
  assert.equal(cfg.CONFIG_DEFAULTS.risk.minLiveEquityUsd, 0)
  // once migrated, an explicit positive value is respected on later loads
  const raw = JSON.parse(readFileSync(join(ROOT, 'state', 'config.json'), 'utf8'))
  raw.configVersion = 11; raw.risk = { ...(raw.risk ?? {}), minLiveEquityUsd: 0.7 }
  writeFileSync(join(ROOT, 'state', 'config.json'), JSON.stringify(raw))
  assert.equal(cfg.loadConfig().risk.minLiveEquityUsd, 0.7)
  // source wiring: index + engine must use the shared gate; no old Math.max(1)/5U default left
  const index = read('packages/d01-quant/index.js')
  const engine = read('packages/d01-quant/quant/engine.js')
  assert.match(index, /import \{ liveEquityGate \} from '\.\/quant\/live-min\.js'/)
  assert.match(engine, /import \{ liveEquityGate \} from '\.\/live-min\.js'/)
  assert.match(index, /const liveGate = liveEquityGate\(equity, loadConfig\(\)\.risk\?\.minLiveEquityUsd\)/)
  assert.match(index, /const liveGate = liveEquityGate\(liveEquity, loadConfig\(\)\.risk\?\.minLiveEquityUsd\)/)
  assert.match(engine, /const liveGate = liveEquityGate\(current\?\.equity, config\.risk\?\.minLiveEquityUsd\)/)
  assert.doesNotMatch(index, /Math\.max\(1, Number\(loadConfig\(\)\.risk\?\.minLiveEquityUsd/)
  assert.doesNotMatch(engine, /Math\.max\(1, Number\(config\.risk\?\.minLiveEquityUsd/)
  assert.doesNotMatch(engine, /minLiveEquityUsd \?\? 50/)
})

test('1.0.124 sub-1U sizing: app min-notional scales with equity so 0.2–0.99U books can express a position; larger books unchanged', () => {
  const perp = { ...PERP_DEFAULTS, maxSymbolPct: 0.2, maxGrossPct: 1.5, minNotional: 5, maxLeverage: 1.5, smallBookRiskPct: 0.115, riskHardCapMult: 2, smallBookUsd: 10, minSinglePositionPct: 0.05, minSinglePositionUsd: 0 }
  for (const eq of [0.2, 0.5, 0.8, 0.99]) {
    const r = sizeEntry({ equity: eq, price: 10, stopDistance: 0.5, leverage: 2, perp, positionMode: 'auto', liquidityUsd: 1e8, openCount: 0, grossUsed: 0, regime: 'trendUp' })
    assert.ok(Number(r.qty) > 0, `equity ${eq} should size (got ${JSON.stringify(r)})`)
    assert.notEqual(r.reason, 'below-min-notional')
    assert.ok(Number(r.notional) > 0 && Number(r.notional) <= eq * 0.3, `notional ${r.notional} within policy for equity ${eq}`)
  }
  // 0.8U: 5% minNotional = 0.04U; recommended target lands at 0.16U
  const r08 = sizeEntry({ equity: 0.8, price: 10, stopDistance: 0.5, leverage: 2, perp, positionMode: 'auto', liquidityUsd: 1e8, openCount: 0, grossUsed: 0, regime: 'trendUp' })
  assert.ok(r08.notional >= 0.15 && r08.notional <= 0.17, `notional ${r08.notional}`)
  // 5–20U keeps the old 0.25U gate: 20U target 4U unchanged
  const r20 = sizeEntry({ equity: 20, price: 10, stopDistance: 0.5, leverage: 2, perp, positionMode: 'auto', liquidityUsd: 1e8, openCount: 0, grossUsed: 0, regime: 'trendUp' })
  assert.equal(r20.notional, 4)
  assert.match(read('packages/d01-quant/quant/portfolio.js'), /const minNotional = eq < 5\s*\n\s*\? Math\.min\(configuredMin, Math\.max\(0\.005, eq \* 0\.05\)\)/)
})
