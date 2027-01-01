#!/usr/bin/env node
/**
 * argv-compatible alias of `yuanshi-control.mjs train-unified`.
 *
 *   node scripts/yuanshi-unified-train.mjs --timeframes 3m,15m,1h,12h --horizon 1
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const result = spawnSync(process.execPath, [join(here, 'yuanshi-control.mjs'), 'train-unified', ...process.argv.slice(2)], {
  stdio: 'inherit',
})
process.exit(result.status ?? 1)
