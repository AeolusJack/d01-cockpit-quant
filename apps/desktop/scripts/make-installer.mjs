#!/usr/bin/env node
/**
 * Build the Windows NSIS installer (per-user) + latest.yml for in-app updates.
 *
 *   node scripts/make-installer.mjs [--keep-app]
 *
 * 1.0.96 robustness:
 *  - D-01 Cockpit.exe holding files caused NSIS "Can't open output file" and a
 *    232 KB partial installer. We now detect running D-01 processes, stop them
 *    (unless --keep-app, which fails clearly), clean same-version partial
 *    artifacts + stale nsis payloads, then verify the final exe/blockmap/latest
 *    (size > 50 MB, blockmap > 10 KB, latest.yml version matches) so a partial
 *    build can never be published as a successful one.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url)) + '/..'
const repoRoot = join(root, '..', '..')
const dist = join(root, 'dist-installer')
const keepApp = process.argv.includes('--keep-app')
const builder = join(root, 'node_modules', 'electron-builder', 'cli.js')
if (!existsSync(builder)) {
  console.error('electron-builder is not installed. Run pnpm install in apps/desktop first.')
  process.exit(1)
}
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = String(pkg.version ?? '0.0.0')

function d01Pids() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-Process -Name 'D-01 Cockpit' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id"], { encoding: 'utf8' })
  return String(r.stdout ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
}
function sleepSync(ms) { spawnSync(process.execPath, ['-e', `setTimeout(()=>{},${Math.max(0, ms)})`]) }

// ---- stale process detection / cleanup ----
let pids = d01Pids()
if (pids.length && keepApp) {
  console.error(`D-01 Cockpit.exe 仍在运行（PID ${pids.join(', ')}）；--keep-app 不自动停止。请先退出应用再重试。`)
  process.exit(1)
}
if (pids.length) {
  console.log(`检测到 D-01 Cockpit.exe 占用（PID ${pids.join(', ')}）→ 先停止再打包`)
  spawnSync('taskkill.exe', ['/IM', 'D-01 Cockpit.exe', '/F'], { stdio: 'inherit' })
  for (let i = 0; i < 10; i++) { sleepSync(500); pids = d01Pids(); if (!pids.length) break }
  if (pids.length) {
    console.error(`旧 D-01 进程仍占用（PID ${pids.join(', ')}）；NSIS 可能无法写入，已中止。`)
    process.exit(1)
  }
  sleepSync(1000)
}
console.log(`D-01 进程检查：通过（无占用）`)

// ---- clean stale/partial outputs for this version ----
if (existsSync(dist)) {
  const names = [
    `D-01-Cockpit-Setup-${version}.exe`, `D-01-Cockpit-Setup-${version}.exe.blockmap`,
    `D-01-Cockpit-Setup-${version}.__uninstaller.exe`,
  ]
  const removed = []
  for (const name of names) {
    const f = join(dist, name)
    if (existsSync(f)) { rmSync(f, { force: true }); removed.push(name) }
  }
  for (const name of readdirSync(dist)) {
    if (/\.nsis\.7z$/i.test(name) || /\.blockmap\.tmp$/i.test(name)) { try { rmSync(join(dist, name), { force: true }); removed.push(name) } catch { /* ignore */ } }
  }
  console.log(`清理旧构建产物：${removed.length ? removed.join(', ') : '无'}`)
} else {
  console.log('清理旧构建产物：dist-installer 尚不存在')
}

const env = { ...process.env }
if (!env.HTTPS_PROXY && !env.https_proxy) env.HTTPS_PROXY = 'http://127.0.0.1:7890'
if (!env.HTTP_PROXY && !env.http_proxy) env.HTTP_PROXY = 'http://127.0.0.1:7890'
env.ELECTRON_GET_USE_PROXY = env.ELECTRON_GET_USE_PROXY || 'true'
const result = spawnSync(process.execPath, [builder, '--win', 'nsis', '--x64', '--publish', 'never'], {
  cwd: root, stdio: 'inherit', env,
})
if ((result.status ?? 1) !== 0) {
  console.error(`electron-builder 失败（exit ${result.status ?? '?'}）；不会验证/发布不完整产物。`)
  process.exit(result.status ?? 1)
}

// ---- verify final artifacts ----
const exe = join(dist, `D-01-Cockpit-Setup-${version}.exe`)
const block = exe + '.blockmap'
const latest = join(dist, 'latest.yml')
const problems = []
if (!existsSync(exe)) problems.push('exe 不存在')
else if (statSync(exe).size < 50 * 1024 * 1024) problems.push(`exe 过小（${statSync(exe).size} bytes < 50MB）— 很可能是之前 NSIS 写入失败的半成品`)
if (!existsSync(block)) problems.push('blockmap 不存在')
else if (statSync(block).size < 10 * 1024) problems.push(`blockmap 过小（${statSync(block).size} bytes）`)
if (!existsSync(latest)) problems.push('latest.yml 不存在')
else {
  const yml = readFileSync(latest, 'utf8')
  if (!yml.includes(`version: ${version}`) || !yml.includes(`D-01-Cockpit-Setup-${version}.exe`)) problems.push(`latest.yml 不是 ${version}（可能仍是旧版本）`)
}
if (problems.length) {
  console.error(`安装器构建校验失败：${problems.join('；')}`)
  process.exit(1)
}
console.log(`安装器构建校验通过：exe ${statSync(exe).size} bytes · blockmap ${statSync(block).size} bytes · latest.yml ${version}`)
