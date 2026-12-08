/**
 * Regression tests for secret masking and configuration guards.
 *
 * Locks in the fix for the "configured keys look unconfigured" bug: a masked
 * value round-tripped through the panel must never overwrite the real secret,
 * and the public config must never echo a secret in full.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-config-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const config = await import('../packages/d01-quant/quant/config.js')

test('publicConfig never echoes a secret in full', () => {
  config.saveConfig({ llm: { apiKey: 'sk-1234567890abcdef' } })
  const pub = config.publicConfig()
  assert.equal(pub.llm.apiKey, null)
  assert.equal(pub.llm.hasKey, true)
  assert.equal(pub.llm.keyMask, 'sk-1••••cdef')
})

test('isMasked recognises both bullet masks and asterisk masks', () => {
  assert.equal(config.isMasked('********'), true)
  assert.equal(config.isMasked('****'), true)
  assert.equal(config.isMasked('sk-real'), false)
  assert.equal(config.isMasked(null), false)
})

test('saving a masked key preserves the real secret on disk', () => {
  config.saveConfig({ llm: { apiKey: 'sk-1234567890abcdef' } })
  config.saveConfig({ llm: { apiKey: 'sk-1••••cdef' } }) // panel round-trips the mask
  assert.equal(config.loadConfig().llm.apiKey, 'sk-1234567890abcdef')
})

test('saving an empty key preserves the real secret too', () => {
  config.saveConfig({ llm: { apiKey: 'sk-1234567890abcdef' } })
  config.saveConfig({ llm: { apiKey: '' } })
  assert.equal(config.loadConfig().llm.apiKey, 'sk-1234567890abcdef')
})

test('a fresh, genuinely-new secret is written through untouched', () => {
  config.clearSecrets('llmKey')
  config.saveConfig({ llm: { apiKey: 'sk-brand-new-secret' } })
  assert.equal(config.loadConfig().llm.apiKey, 'sk-brand-new-secret')
})

test('strategy_runtime defaults to normal transform (spec 25.1)', () => {
  config.resetConfig()
  const cfg = config.loadConfig()
  assert.equal(cfg.strategy_runtime.transform_mode, 'normal')
  assert.equal(cfg.strategy_runtime.shadow_enabled, false)
  assert.equal(cfg.strategy_runtime.adaptive_enabled, false)
  // Holding policy (spec 21.3): present but inert by default — no forced exits.
  assert.equal(cfg.strategy_runtime.holding_policy.mode, 'strategy')
  assert.equal(cfg.strategy_runtime.holding_policy.max_hold_ms, null)
  assert.equal(cfg.strategy_runtime.holding_policy.warn_before_ms, null)
})

test('public settings hide notification targets and replay hashes use the supplied revision', async () => {
  config.saveConfig({ notify: { channels: [{ id: 'test', key: 'fixture-notification-key', url: 'https://example.invalid/short-path?x=private-value' }] } })
  const view = JSON.stringify(config.publicConfig())
  assert.doesNotMatch(view, /fixture-notification-key|short-path|private-value/)
  const { configFingerprint } = await import('../packages/d01-quant/quant/memory/capture.js')
  assert.notEqual(configFingerprint({ model:'one' }),configFingerprint({ model:'two' }))
  assert.equal(configFingerprint({ model:'one', apiKey:'a' }),configFingerprint({ model:'one', apiKey:'b' }))
})
