#!/usr/bin/env node
/**
 * Restore a D-01 Cockpit cloud snapshot into the current user's state dir.
 *
 *   node scripts/restore-data.mjs --repo ~/D01-Cloud
 *   node scripts/restore-data.mjs --repo ~/D01-Cloud --snapshot 2026-12
 *
 * Stop DSH / D-01 Cockpit first. The current state is copied to a timestamped
 * `restore-backup-*` folder under ~/.dsh/d01-quant/ before anything is replaced.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { restoreCloud } from '../packages/d01-quant/quant/cloud.js'

const args = process.argv.slice(2)
const arg = (name, fallback = null) => {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const repoArg = arg('--repo', join(homedir(), 'D01-Cloud'))
const repoPath = repoArg.startsWith('~') ? join(homedir(), repoArg.slice(1)) : repoArg
const snapshot = arg('--snapshot', 'latest')

try {
  const result = await restoreCloud({ repoPath, snapshot })
  console.log(`已恢复 ${result.source}`)
  console.log(`恢复前备份：${result.backup}`)
  console.log('现在重新启动 D-01 Cockpit / DSH，让记忆库重新打开。')
} catch (error) {
  console.error(`恢复失败：${error?.message ?? error}`)
  process.exit(1)
}
