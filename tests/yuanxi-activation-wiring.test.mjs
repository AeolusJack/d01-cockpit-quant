/**
 * Regression for the 1.0.64/1.0.65 real "用于模拟盘" failure:
 * deps.deployFullmarket(entry, opts) dropped `entry` in the index.js wrapper, so
 * deployFullmarketModel saw entry=undefined and threw "Cannot read properties of
 * undefined (reading 'version')" AFTER stop-session/stop-loop/flatten.
 * Unit tests mocked deployFullmarket and never exercised this wrapper.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const index = readFileSync(join(HERE, '..', 'packages', 'd01-quant', 'index.js'), 'utf8')

test('activation dep wrapper passes entry into deployFullmarketModel', () => {
  const line = index.split(/\r?\n/).find(item => /deployFullmarket:\s*\(entry,\s*opts\)/.test(item))
  assert.ok(line, 'deployFullmarket wrapper must exist')
  assert.match(line, /deployFullmarketModel\(\{[^}]*\bentry\b[^}]*\}\)/, 'wrapper must forward entry into deployFullmarketModel options')
  assert.match(line, /deployFullmarketModel\(\{[^}]*\.\.\.opts[^}]*\}\)/)
})

test('activation orchestrator really calls deployFullmarket(entry, opts)', () => {
  const activation = readFileSync(join(HERE, '..', 'packages', 'd01-quant', 'quant', 'models', 'activation.mjs'), 'utf8')
  assert.match(activation, /deps\.deployFullmarket\(entry,\s*\{[^}]*target/)
})
