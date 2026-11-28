import { test } from 'node:test'
import assert from 'node:assert'
import {
  AMBIGUOUS_BAR_POLICY,
  REPLAY_CLOCK_MODE,
  REQUIRED_FIELDS,
  createDatasetManifest,
  validateDatasetManifest,
  checkNoLookahead,
  isProvisionalBar,
  filterReplayBars,
} from '../packages/d01-quant/quant/dataset.js'

const base = {
  datasetId: 'ds-001',
  source: 'binance-fapi',
  coverage: { start: 1_700_000_000_000, end: 1_700_086_400_000 },
  barResolution: '1h',
  contentHash: 'abcdef1234567890abcdef1234567890',
}

test('createDatasetManifest 补全默认值并按 content_hash 派生 revision', () => {
  const { ok, manifest, errors } = createDatasetManifest(base)
  assert.equal(ok, true)
  assert.deepEqual(errors, [])
  assert.equal(manifest.revision, 'abcdef123456')
  assert.equal(manifest.ambiguous_bar_policy, 'reject')
  assert.equal(manifest.replay_clock, 'virtual')
  assert.deepEqual(manifest.missing_ranges, [])
})

test('validateDatasetManifest 拒绝缺必填字段', () => {
  for (const field of REQUIRED_FIELDS) {
    const { ok, errors } = validateDatasetManifest({ ...createDatasetManifest(base).manifest, [field]: null })
    assert.equal(ok, false, `${field} 缺失应失败`)
    assert.ok(errors.some(error => error.includes(field)), `${field} 应出现在错误里`)
  }
})

test('validateDatasetManifest 拒绝 coverage.end 早于 start', () => {
  const { manifest } = createDatasetManifest({ ...base, coverage: { start: 200, end: 100 } })
  const { ok, errors } = validateDatasetManifest(manifest)
  assert.equal(ok, false)
  assert.ok(errors.some(error => error.includes('coverage.end')))
})

test('validateDatasetManifest 强制 ambiguous_bar_policy=reject', () => {
  const { manifest } = createDatasetManifest({ ...base, ambiguousBarPolicy: 'keep' })
  const { ok, errors } = validateDatasetManifest(manifest)
  assert.equal(ok, false)
  assert.ok(errors.some(error => error.includes('ambiguous_bar_policy')))
})

test('checkNoLookahead 拒绝覆盖未来数据的 manifest', () => {
  const { manifest } = createDatasetManifest(base)
  const asOf = base.coverage.end - 1
  const { ok, errors } = checkNoLookahead(manifest, { asOf })
  assert.equal(ok, false)
  assert.ok(errors.some(error => error.includes('未来数据')))
  // 边界：asOf 恰好等于 end 是允许的
  assert.equal(checkNoLookahead(manifest, { asOf: base.coverage.end }).ok, true)
})

test('isProvisionalBar 只识别 is_final=false 的 K 线', () => {
  assert.equal(isProvisionalBar({ is_final: false }), true)
  assert.equal(isProvisionalBar({ is_final: true }), false)
  assert.equal(isProvisionalBar({}), false)
})

test('filterReplayBars 在 reject 策略下剔除临时 K 线', () => {
  const bars = [
    { open_time: 1, is_final: true },
    { open_time: 2, is_final: false },
    { open_time: 3 },
    { open_time: 4, is_final: false },
  ]
  const { bars: kept, rejected, rejectedCount } = filterReplayBars(bars)
  assert.equal(kept.length, 2)
  assert.equal(rejectedCount, 2)
  assert.deepEqual(kept.map(bar => bar.open_time), [1, 3])
  assert.deepEqual(rejected.map(bar => bar.open_time), [2, 4])
})
