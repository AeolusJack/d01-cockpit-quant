import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SIGNAL_KINDS,
  ENTRY_KINDS,
  isEntryKind,
  reverseKind,
  reverseDirection,
  transformSignal,
  transformSignals,
} from '../packages/d01-quant/quant/signal-transform.js'

const signal = (overrides = {}) => ({
  signal_id: 'sig-1',
  strategy_run_id: 'run-1',
  strategy_version: '1.0.0',
  workspace_id: 'ws-1',
  environment: 'paper',
  instrument_id: 'BTCUSDT',
  snapshot_id: 'snap-1',
  kind: 'enter_long',
  produced_at: 1700000000000,
  ...overrides,
})

test('reverseKind flips entry kinds only', () => {
  assert.equal(reverseKind('enter_long'), 'enter_short')
  assert.equal(reverseKind('enter_short'), 'enter_long')
  for (const kind of ['exit_owned', 'hold', 'cancel', 'risk_reduce']) {
    assert.equal(reverseKind(kind), kind)
  }
})

test('isEntryKind identifies only entry kinds', () => {
  assert.equal(isEntryKind('enter_long'), true)
  assert.equal(isEntryKind('enter_short'), true)
  assert.equal(isEntryKind('exit_owned'), false)
  assert.equal(isEntryKind('hold'), false)
})

test('reverseDirection flips the engine vocabulary but leaves flat alone', () => {
  assert.equal(reverseDirection('long'), 'short')
  assert.equal(reverseDirection('short'), 'long')
  assert.equal(reverseDirection('flat'), 'flat')
  assert.equal(reverseDirection('nonsense'), 'nonsense')
})

test('normal mode passes through unchanged', () => {
  const input = signal()
  const result = transformSignal(input, { mode: 'normal', revision: 3 })
  assert.equal(result.ok, true)
  assert.equal(result.signals.length, 1)
  const out = result.signals[0]
  assert.equal(out.effective_kind, 'enter_long')
  assert.equal(out.reversed, false)
  assert.equal(out.original_signal_id, null)
  assert.equal(out.transform_revision, 3)
  assert.equal(out.transform_mode, 'normal')
})

test('reverse flips an entry signal and records its origin', () => {
  const result = transformSignal(signal({ kind: 'enter_long' }), { mode: 'reverse', revision: 1 })
  assert.equal(result.ok, true)
  assert.equal(result.signals.length, 1)
  const out = result.signals[0]
  assert.equal(out.effective_kind, 'enter_short')
  assert.equal(out.reversed, true)
  assert.equal(out.original_signal_id, 'sig-1')
})

test('reverse never reverses non-entry kinds', () => {
  for (const kind of ['exit_owned', 'hold', 'cancel', 'risk_reduce']) {
    const result = transformSignal(signal({ kind }), { mode: 'reverse' })
    assert.equal(result.ok, true)
    assert.equal(result.signals.length, 1)
    assert.equal(result.signals[0].effective_kind, kind)
    assert.equal(result.signals[0].reversed, false)
    assert.equal(result.signals[0].original_signal_id, null)
  }
})

test('shadow emits original plus reversed twin for entry kinds', () => {
  const result = transformSignal(signal({ kind: 'enter_short' }), { mode: 'shadow', revision: 2 })
  assert.equal(result.ok, true)
  assert.equal(result.signals.length, 2)
  const [original, twin] = result.signals
  assert.equal(original.effective_kind, 'enter_short')
  assert.equal(original.reversed, false)
  assert.equal(original.signal_id, 'sig-1')
  assert.equal(twin.effective_kind, 'enter_long')
  assert.equal(twin.reversed, true)
  assert.equal(twin.original_signal_id, 'sig-1')
  assert.equal(twin.signal_id, 'sig-1::rev')
})

test('shadow emits only the original for non-entry kinds', () => {
  const result = transformSignal(signal({ kind: 'exit_owned' }), { mode: 'shadow' })
  assert.equal(result.ok, true)
  assert.equal(result.signals.length, 1)
  assert.equal(result.signals[0].effective_kind, 'exit_owned')
  assert.equal(result.signals[0].reversed, false)
})

test('adaptive (P2) degrades to normal', () => {
  const result = transformSignal(signal({ kind: 'enter_long' }), { mode: 'adaptive' })
  assert.equal(result.ok, true)
  assert.equal(result.signals.length, 1)
  assert.equal(result.signals[0].effective_kind, 'enter_long')
  assert.equal(result.signals[0].reversed, false)
  assert.equal(result.signals[0].transform_mode, 'normal')
})

test('unknown mode degrades to normal', () => {
  const result = transformSignal(signal(), { mode: 'bogus' })
  assert.equal(result.ok, true)
  assert.equal(result.signals[0].transform_mode, 'normal')
})

test('invalid signals are rejected', () => {
  assert.equal(transformSignal(null).ok, false)
  assert.equal(transformSignal(null).error, 'INVALID_SIGNAL')
  assert.equal(transformSignal([]).ok, false)
  assert.equal(transformSignal({}).error, 'UNKNOWN_KIND:undefined')
  assert.equal(transformSignal({ kind: 'nonsense' }).error, 'UNKNOWN_KIND:nonsense')
})

test('transformSignals flattens outputs and collects errors', () => {
  const result = transformSignals([
    signal({ signal_id: 'a', kind: 'enter_long' }),
    signal({ signal_id: 'b', kind: 'exit_owned' }),
    { kind: 'nonsense' },
  ], { mode: 'shadow' })
  assert.equal(result.signals.length, 3) // long original+twin, exit original, nonsense skipped
  assert.deepEqual(result.errors, ['UNKNOWN_KIND:nonsense'])
})
