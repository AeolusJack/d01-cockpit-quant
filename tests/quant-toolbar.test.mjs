import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const quantSource = readFileSync(join(root, 'packages', 'd01-quant', 'client.js'), 'utf8')
const bundle = readFileSync(join(root, 'client.js'), 'utf8')

test('quant toolbar no longer renders the suite version badge next to settings', () => {
  // The old toolbar was: 设置 → SuiteVersion (v3.8.4) → 刷新. The version pill is
  // redundant now that app updates are handled by the shell title bar.
  assert.ok(!/h\(SuiteVersion\s*,\s*\{\s*t\s*\}\)/.test(quantSource), 'packages/d01-quant/client.js still mounts SuiteVersion')
  assert.ok(!/h\(SuiteVersion\s*,\s*\{\s*t\s*\}\)/.test(bundle), 'generated client.js still mounts SuiteVersion')
  assert.match(quantSource, /h\(Chip,\s*\{\s*onClick:\s*\(\)\s*=>\s*\{\s*void loadAll\(\{\s*tick:\s*running\s*\}\)\s*\}\s*\},\s*t\('panel\.refresh'\)\)\)/)
})
