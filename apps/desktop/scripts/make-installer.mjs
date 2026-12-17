#!/usr/bin/env node
/**
 * Build the Windows NSIS installer (per-user) + latest.yml for in-app updates.
 *
 *   node scripts/make-installer.mjs
 *
 * The version comes from package.json. After building:
 *   dist-installer/D-01-Cockpit-Setup-<version>.exe
 *   dist-installer/D-01-Cockpit-Setup-<version>.exe.blockmap
 *   dist-installer/latest.yml
 * Upload all three to a GitHub Release (not draft/prerelease). Installed apps
 * then discover it through electron-updater's GitHub provider.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url)) + '/..'
const builder = join(root, 'node_modules', 'electron-builder', 'cli.js')
if (!existsSync(builder)) {
  console.error('electron-builder is not installed. Run pnpm install in apps/desktop first.')
  process.exit(1)
}
const env = { ...process.env }
if (!env.HTTPS_PROXY && !env.https_proxy) env.HTTPS_PROXY = 'http://127.0.0.1:7890'
if (!env.HTTP_PROXY && !env.http_proxy) env.HTTP_PROXY = 'http://127.0.0.1:7890'
env.ELECTRON_GET_USE_PROXY = env.ELECTRON_GET_USE_PROXY || 'true'
const result = spawnSync(process.execPath, [builder, '--win', 'nsis', '--x64', '--publish', 'never'], {
  cwd: root,
  stdio: 'inherit',
  env,
})
process.exit(result.status ?? 1)
