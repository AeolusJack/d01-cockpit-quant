/**
 * Static guards for the one-click YUANSHI scripts. They are intentionally
 * lightweight (no processes spawned): the real start/stop path is exercised by
 * the manual smoke recorded in docs/YUANSHI-MULTI-TIMEFRAME.md.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const scripts = name => join(root, 'scripts', name)

test('one-click start/stop/status/train wrappers exist for PowerShell and POSIX shells', () => {
  for (const base of ['start-yuanshi', 'stop-yuanshi', 'status-yuanshi', 'start-yuanshi-paper', 'stop-yuanshi-paper', 'yuanshi-mtf-train', 'yuanshi-unified-train']) {
    assert.ok(existsSync(scripts(`${base}.ps1`)), `${base}.ps1 missing`)
    assert.ok(existsSync(scripts(`${base}.sh`)), `${base}.sh missing`)
  }
  for (const name of ['yuanshi-control.mjs', 'yuanshi-paper-runner.mjs', 'yuanshi-mtf-train.mjs', 'yuanshi-e2e.mjs', 'yuanshi-live-smoke.mjs']) {
    assert.ok(existsSync(scripts(name)), `${name} missing`)
  }
})

test('PowerShell wrappers carry a UTF-8 BOM so Windows PowerShell 5.1 parses Chinese messages', () => {
  for (const base of ['start-yuanshi', 'stop-yuanshi', 'status-yuanshi', 'start-yuanshi-paper', 'stop-yuanshi-paper', 'yuanshi-mtf-train', 'yuanshi-unified-train']) {
    const bytes = readFileSync(scripts(`${base}.ps1`))
    assert.deepEqual([...bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF], `${base}.ps1 must start with UTF-8 BOM`)
  }
})

test('paper scripts default to the Unified engine with automatic fastest-passing profile and never switch trading.mode to live', () => {
  const ps = readFileSync(scripts('start-yuanshi-paper.ps1'), 'utf8')
  assert.match(ps, /\$Timeframe\s*=\s*'auto'/)
  assert.match(ps, /\$Engine\s*=\s*'unified'/)
  const control = readFileSync(scripts('yuanshi-control.mjs'), 'utf8')
  assert.match(control, /trading\??\.mode === 'live'/)
  assert.match(control, /trading\.mode=live/)
  assert.match(control, /tradeUniverse/)
  assert.match(control, /refuses|拒绝|不会接管实盘/)
  const runner = readFileSync(scripts('yuanshi-paper-runner.mjs'), 'utf8')
  assert.match(runner, /trading\.mode === 'live'/)
  assert.match(runner, /process\.exit\(2\)/)
  // The scripts must never write a live mode/config.
  assert.equal(/mode\s*:\s*'live'/.test(control), false)
})

test('documented quickstart and multi-timeframe docs exist and cover stop commands', () => {
  const quick = readFileSync(join(root, 'docs', 'YUANSHI-QUICKSTART.md'), 'utf8')
  assert.match(quick, /start-yuanshi-paper\.ps1/)
  assert.match(quick, /stop-yuanshi-paper\.ps1/)
  assert.match(quick, /12h/)
  assert.match(quick, /rejected/)
  const mtf = readFileSync(join(root, 'docs', 'YUANSHI-MULTI-TIMEFRAME.md'), 'utf8')
  assert.match(mtf, /3m.*5m.*15m.*1h.*4h.*8h.*12h.*24h/)
  assert.match(mtf, /不保证收益|不是实盘准入证明|不构成/)
})
