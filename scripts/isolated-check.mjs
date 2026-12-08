// Run source acceptance or a built-runtime smoke in a disposable paper workspace.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const tmp = mkdtempSync(join(tmpdir(), 'd01-accept-'))
try {
  const state = join(tmp, 'book', 'state')
  mkdirSync(state, { recursive: true })
  const config = { configVersion: 9, universe: ['BTCUSDT','ETHUSDT'], trading: { venue: 'okx', mode: 'paper', liveEnabled: false, okx: { simulated: true } }, cloud: { enabled: false }, llm: { enabled: false } }
  writeFileSync(join(state, 'config.json'), JSON.stringify(config))
  // Preserve the OS runtime only. Exchange variables, proxy credentials and
  // profile-specific settings must never reach the child process.
  const env = { HOME: tmp, USERPROFILE: tmp, D01_STATE_DIR: join(tmp, 'book'), D01_CACHE_DIR: join(tmp, 'cache') }
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'TMP', 'TEMP', 'TMPDIR']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const files = readdirSync(join(root, 'tests')).filter(name => name.endsWith('.test.mjs')).map(name => join(root, 'tests', name))
  const soak = process.argv.find(arg => arg.startsWith('--soak-minutes='))
  const args = soak ? ['scripts/paper-soak.mjs', soak.slice('--soak-minutes='.length)] : process.argv.includes('--desktop') ? ['--input-type=module', '-e', `
    const { venueInfo } = await import('./apps/desktop/runtime/packages/d01-quant/quant/execution.js')
    const v = venueInfo()
    if (v.mode !== 'paper' || v.live || v.liveEnabled || v.configured || !v.simulated) throw Error('paper preflight failed')
    const { startServer } = await import('./apps/desktop/server/server.mjs')
    const server = await startServer()
    try {
      const url = server.url + '/d01/api/health'
      if ((await fetch(url)).status !== 403) throw Error('missing window restriction')
      const r = await fetch(url, {headers:{'x-d01-window': server.windowToken}})
      if (!r.ok || (await r.json()).venue.mode !== 'paper') throw Error('health failed')
      console.log('Isolated desktop runtime health passed')
    } finally { await server.close() }
  `] : ['--test', ...files]
  const child = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
  if (child.error) throw child.error
  assert.equal(child.status, 0, child.signal ?? 'acceptance failed')
} finally {
  rmSync(tmp, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
}
