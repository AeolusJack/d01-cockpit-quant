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

test('paper scripts default to the yuanshi engine (legacy unified alias), select the profile automatically and never switch trading.mode to live', () => {
  const ps = readFileSync(scripts('start-yuanshi-paper.ps1'), 'utf8')
  assert.match(ps, /\$Timeframe\s*=\s*'auto'/)
  assert.match(ps, /\$Engine\s*=\s*'yuanshi'/, 'PowerShell default engine is the canonical yuanshi id')
  assert.match(ps, /ValidateSet\('yuanshi', 'unified', 'macro', 'mtf', 'ys', 'rules'\)/, 'legacy unified + macro + rules are accepted aliases/modes')
  const control = readFileSync(scripts('yuanshi-control.mjs'), 'utf8')
  assert.match(control, /opt\('engine', 'yuanshi'\)/, 'control script default engine is yuanshi')
  assert.match(control, /engineRaw === 'unified' \|\| engineRaw === 'yuanshi' \? 'yuanshi'/, 'legacy unified is an alias of yuanshi')
  assert.equal(/engine:\s*'unified'/.test(control), false, 'config is always written with engine=yuanshi, never the legacy unified id')
  assert.match(control, /engine: 'yuanshi', timeframe: tf/, 'train-unified configures engine=yuanshi')
  assert.match(control, /selectEngineClient = unifiedModule\[`\$\{engine\}Client`\]/, 'yuanshi selects its family client as ${engine}Client')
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

test('engine=rules is a classic D-01 path: no timeframe auto, no training, no service/model requirement', () => {
  const ps = readFileSync(scripts('start-yuanshi-paper.ps1'), 'utf8')
  // rules must not pass --timeframe auto / --horizon; symbols/history/force-train stay model-only
  assert.match(ps, /if \(\$Engine -ne 'rules'\) \{\s*\n\s*\$argsList \+= @\('--timeframe', \$Timeframe, '--horizon', "\$HorizonBars"\)\s*\n\}/)
  assert.match(ps, /if \(\$Engine -eq 'yuanshi' -or \$Engine -eq 'unified' -or \$Engine -eq 'mtf' -or \$Engine -eq 'macro'\) \{\s*\n\s*if \(\$Symbols\)/, 'symbols/history/force-train only for model engines')
  assert.equal(/--engine',?\s+['"]?unified/.test(ps), false)

  const control = readFileSync(scripts('yuanshi-control.mjs'), 'utf8')
  assert.match(control, /engineRaw === 'rules' \? 'rules'/, 'control accepts --engine rules')
  assert.match(control, /engine === 'rules' \? null : \(autoProfile \|\| timeframeOpt === 'auto' \? cfg\.timeframe : timeframeOpt\)/, 'rules needs no timeframe; auto falls back to the configured timeframe')
  assert.match(control, /if \(engine !== 'rules' && engine !== 'macro'\) await startService\(\)/, 'rules/macro do not start/require the model service')
  assert.match(control, /engine === 'rules'[\s\S]{0,300}engine: 'rules'/, 'rules saves a rules config')
  assert.match(control, /engine=rules（经典 D-01 规则策略；不调用模型、不训练、不要求 active 模型）/, 'rules path is explicit in the log')
  // the train-unified wrapper keeps its command name and never injects a legacy engine id
  const trainMjs = readFileSync(scripts('yuanshi-unified-train.mjs'), 'utf8')
  const trainPs = readFileSync(scripts('yuanshi-unified-train.ps1'), 'utf8')
  assert.match(trainMjs, /'train-unified'/)
  assert.equal(/--engine\s+unified|engine:\s*'unified'/.test(trainMjs + trainPs), false)
})

test('engine=macro: control accepts it, skips the local model service/training, and the paper runner ticks at 20s', () => {
  const control = readFileSync(scripts('yuanshi-control.mjs'), 'utf8')
  const ps = readFileSync(scripts('start-yuanshi-paper.ps1'), 'utf8')
  const runner = readFileSync(scripts('yuanshi-paper-runner.mjs'), 'utf8')
  // control: macro is a valid engine and is handled as its own branch; it never trains/refreshes
  assert.match(control, /engineRaw === 'macro' \? 'macro'/)
  assert.match(control, /if \(engine !== 'rules' && engine !== 'macro'\) await startService\(\)/, 'macro does not start/require the YUANSHI model service')
  assert.match(control, /engine === 'macro'\) \{[\s\S]{0,700}engine: 'macro', timeframe, horizonBars/, 'macro saves {engine:macro, timeframe, horizonBars} and universe')
  assert.match(control, /配置：engine=macro（元始宏观 live 预测/, 'macro branch logs its live-prediction contract')
  assert.equal(/trainMacro|trainUnifiedAction\(\{[\s\S]{0,80}macro/.test(control), false, 'macro start-paper never forces training')
  // PS1: macro accepted; force-train is never passed for macro
  assert.match(ps, /\[ValidateSet\('yuanshi', 'unified', 'macro', 'mtf', 'ys', 'rules'\)\]/)
  assert.match(ps, /\$ForceTrain -and \$Engine -ne 'macro'/, 'force-train excluded for macro')
  assert.match(ps, /\(Join-Path \$PSScriptRoot 'yuanshi-control\.mjs'\), 'start-paper'/)
  // runner: macro ticks every 20s and is not rejected as an unknown engine
  assert.match(runner, /if \(yx\.engine === 'macro'\) return 20/)
  assert.equal(/engine\s*===\s*'ys'.*return 60/.test(runner), false)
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
