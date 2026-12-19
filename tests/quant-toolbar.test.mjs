import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const quantSource = readFileSync(join(root, 'packages', 'd01-quant', 'client.js'), 'utf8')
const marketSource = readFileSync(join(root, 'packages', 'market-radar', 'client.js'), 'utf8')
const bundle = readFileSync(join(root, 'client.js'), 'utf8')

test('quant toolbar no longer renders the suite version badge next to settings', () => {
  // The old toolbar was: 设置 → SuiteVersion (v3.8.4) → 刷新. The version pill is
  // redundant now that app updates are handled by the shell title bar.
  assert.ok(!/h\(SuiteVersion\s*,\s*\{\s*t\s*\}\)/.test(quantSource), 'packages/d01-quant/client.js still mounts SuiteVersion')
  assert.ok(!/h\(SuiteVersion\s*,\s*\{\s*t\s*\}\)/.test(bundle), 'generated client.js still mounts SuiteVersion')
  assert.match(quantSource, /h\(Chip,\s*\{\s*onClick:\s*\(\)\s*=>\s*\{\s*void loadAll\(\{\s*tick:\s*running\s*\}\)\s*\}\s*\},\s*t\('panel\.refresh'\)\)\)/)
})

test('market-radar header no longer renders the extra bundle version chip (v3.8.4) on 行情/驾驶舱', () => {
  // 行情与驾驶舱共用 MarketRadarPanel：移除 header 的 VersionChip 渲染后两处都不再出现 v3.8.4。
  // VersionChip helper / update 逻辑可以保留（不再被引用），但任何地方都不得再挂载它。
  assert.ok(!/h\(VersionChip\s*,/.test(marketSource), 'packages/market-radar/client.js still mounts VersionChip in the header')
  assert.ok(!/h\(VersionChip\s*,/.test(bundle), 'generated client.js still mounts VersionChip')
  assert.ok(!/h\(SuiteVersion\s*,/.test(quantSource), 'packages/d01-quant/client.js still mounts SuiteVersion')
  assert.ok(!/h\(SuiteVersion\s*,/.test(bundle), 'generated client.js still mounts SuiteVersion')
  // The refresh chip stays in the market-radar header.
  assert.match(marketSource, /h\(Chip,\s*\{\s*title:\s*t\('refresh'\),\s*onClick:\s*refresh\s*\}/)
  // Application version is the top-bar v1.0.x pill; the root package version is not a UI badge here.
  assert.doesNotMatch(marketSource, /package\.json/)
})
