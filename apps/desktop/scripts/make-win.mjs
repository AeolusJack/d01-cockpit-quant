#!/usr/bin/env node
/**
 * Build the Windows x64 portable package for D-01 Cockpit.
 *
 *   node scripts/make-win.mjs                 # build shell/runtime, package, zip
 *   node scripts/make-win.mjs --skip-build    # package the existing runtime/
 *   node scripts/make-win.mjs --skip-zip      # folder only (fast iteration)
 *
 * Output (apps/desktop/dist):
 *   D-01 Cockpit-win32-x64/                  portable folder, contains "D-01 Cockpit.exe"
 *   D-01 Cockpit-<version>-win32-x64.zip     the same folder + README-WINDOWS.txt
 *   README-WINDOWS.txt                       copy at dist root (zip top level)
 *   BUILD-INFO.json                          version / electron / timestamp / paths
 *
 * Why a script instead of an `electron-packager` one-liner: on this machine
 * `node`/`pnpm` are not on PATH, `ELECTRON_RUN_AS_NODE=1` is inherited from DSH,
 * and the win32-x64 Electron zip may already sit in the @electron/get cache. The
 * script runs the build with `process.execPath`, clears the Electron env quirk,
 * reuses a cached Electron zip when present, then zips with the built-in tar.
 */
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const packager = require('electron-packager')

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')
const APP_NAME = 'D-01 Cockpit'
const EXE_NAME = 'D-01 Cockpit.exe'
const APP_DIR_NAME = `${APP_NAME}-win32-x64`
const args = new Set(process.argv.slice(2))

if (args.has('--help') || args.has('-h')) {
  console.log('usage: node scripts/make-win.mjs [--skip-build] [--skip-zip]')
  process.exit(0)
}

const cleanEnv = { ...process.env }
delete cleanEnv.ELECTRON_RUN_AS_NODE

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const version = pkg.version

function run(command, commandArgs, options = {}) {
  console.log(`\n$ ${command} ${commandArgs.join(' ')}`)
  const result = spawnSync(command, commandArgs, {
    cwd: options.cwd ?? ROOT,
    env: options.env ?? cleanEnv,
    stdio: 'inherit',
    timeout: options.timeout,
    windowsHide: true,
  })
  if (result.error) throw new Error(`${options.label ?? command} 无法启动：${result.error.message}`)
  if (result.status !== 0) throw new Error(`${options.label ?? command} 退出码 ${result.status}`)
}

function dirSize(dir) {
  let bytes = 0
  let files = 0
  const stack = [dir]
  while (stack.length) {
    const current = stack.pop()
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile()) { bytes += statSync(full).size; files += 1 }
    }
  }
  return { bytes, files }
}

function readElectronVersion() {
  try {
    return JSON.parse(readFileSync(join(ROOT, 'node_modules', 'electron', 'package.json'), 'utf8')).version
  } catch {
    const range = String(pkg.devDependencies?.electron ?? '')
    const found = range.match(/\d+\.\d+\.\d+/)
    if (found) return found[0]
    throw new Error('无法确定 Electron 版本（node_modules/electron 不在或 devDependencies 未写版本）')
  }
}

/** Reuse the win32-x64 Electron zip from electron-zip/ or the @electron/get cache. */
function locateElectronZip(electronVersion) {
  const zipName = `electron-v${electronVersion}-win32-x64.zip`
  const zipDir = join(ROOT, 'electron-zip')
  const target = join(zipDir, zipName)
  if (existsSync(target)) return { zipDir, zipName, source: 'electron-zip/' }
  const cacheRoots = []
  if (process.env.LOCALAPPDATA) cacheRoots.push(join(process.env.LOCALAPPDATA, 'electron', 'Cache'))
  if (process.env.HOME) cacheRoots.push(join(process.env.HOME, '.cache', 'electron'))
  for (const cacheRoot of cacheRoots) {
    if (!existsSync(cacheRoot)) continue
    for (const entry of readdirSync(cacheRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const candidate = join(cacheRoot, entry.name, zipName)
      if (existsSync(candidate)) {
        mkdirSync(zipDir, { recursive: true })
        copyFileSync(candidate, target)
        return { zipDir, zipName, source: candidate }
      }
    }
  }
  return null
}

function writeLauncher(appOut) {
  // Windows GUI exe normally has no console; this launcher just clears the
  // ELECTRON_RUN_AS_NODE quirk inherited from DSH terminals and starts the exe.
  const lines = [
    '@echo off',
    'setlocal',
    'rem Clear ELECTRON_RUN_AS_NODE inherited from DSH / dev terminals.',
    'set "ELECTRON_RUN_AS_NODE="',
    'start "" "%~dp0D-01 Cockpit.exe" %*',
    'endlocal',
    '',
  ]
  writeFileSync(join(appOut, `${APP_NAME}.cmd`), lines.join('\r\n'), 'utf8')
}

function makeZip(appOut, zipPath) {
  const tarExe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  const readme = join(DIST, 'README-WINDOWS.txt')
  const entries = [APP_DIR_NAME]
  if (existsSync(readme)) entries.push('README-WINDOWS.txt')
  if (existsSync(tarExe)) {
    const result = spawnSync(tarExe, ['-a', '-c', '-f', zipPath, '-C', DIST, ...entries], {
      cwd: DIST,
      env: cleanEnv,
      stdio: 'inherit',
      timeout: 600_000,
      windowsHide: true,
    })
    if (result.status === 0 && existsSync(zipPath)) return 'tar.exe'
    console.warn('tar.exe 打包 zip 失败，回退到 Compress-Archive')
  }
  const quoted = [appOut, ...(existsSync(readme) ? [readme] : [])].map(p => `'${p.replace(/'/g, "''")}'`).join(',')
  const script = `Compress-Archive -LiteralPath @(${quoted}) -DestinationPath '${zipPath.replace(/'/g, "''")}' -CompressionLevel Optimal -Force`
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { label: 'Compress-Archive', timeout: 600_000 })
  return 'Compress-Archive'
}

async function main() {
  console.log(`D-01 Cockpit Windows packager — app ${version}, Electron ${readElectronVersion()}`)
  console.log(`app dir: ${ROOT}`)

  // 1. Always rebuild the shell + runtime copy first unless asked to reuse it.
  if (!args.has('--skip-build')) {
    run(process.execPath, [join(ROOT, 'build.mjs')], { label: 'build.mjs' })
  } else {
    console.log('\n[--skip-build] 复用现有 shell/dist 与 runtime/（UI 有改动时不要加这个参数）')
  }
  if (!existsSync(join(ROOT, 'runtime', 'yuanxi', 'yuanxi_service', '__main__.py'))) {
    throw new Error('runtime/yuanxi 不存在或不完整：请先运行 node build.mjs（需要同级 Project-YUANSHI 仓库）')
  }
  const iconPath = join(ROOT, 'build', 'icon.ico')
  if (!existsSync(iconPath)) {
    throw new Error('缺少 build/icon.ico：先运行 python scripts/make-win-icon.py（需要 Pillow）')
  }

  // 2. Resolve the Electron win32-x64 zip (cache first, download only as fallback).
  const electronVersion = readElectronVersion()
  const electronZip = locateElectronZip(electronVersion)
  if (electronZip) {
    console.log(`\nElectron zip: ${electronZip.zipName} (from ${electronZip.source})`)
  } else {
    console.log(`\nElectron zip: 本地未找到 electron-v${electronVersion}-win32-x64.zip，将由 @electron/get 下载（需要网络/代理）`)
    process.env.ELECTRON_GET_USE_PROXY ??= 'true'
  }

  // 3. electron-packager: win32-x64, no asar, no node_modules copied.
  //    The packaged app only needs Electron's built-in Node (server.mjs and the
  //   runtime host import node:* modules only), the bundled runtime/ and build/.
  await new Promise((resolvePack, rejectPack) => {
    packager({
      dir: ROOT,
      name: APP_NAME,
      executableName: APP_NAME,
      platform: 'win32',
      arch: 'x64',
      out: DIST,
      overwrite: true,
      icon: iconPath,
      appVersion: version,
      appCopyright: 'Copyright (c) 2026 D-01',
      electronVersion,
      ...(electronZip ? { electronZipDir: electronZip.zipDir } : {}),
      win32metadata: {
        CompanyName: 'D-01',
        FileDescription: 'D-01 Cockpit - Quant Cockpit',
        ProductName: APP_NAME,
        InternalName: APP_NAME,
        OriginalFilename: EXE_NAME,
      },
      asar: false,
      prune: true,
      junk: true,
      quiet: false,
      ignore: [
        /^\/dist($|\/)/,
        /^\/electron-zip($|\/)/,
        /^\/node_modules($|\/)/,
        /^\/scripts($|\/)/,
        /^\/build\/icon\.iconset($|\/)/,
        /^\/build\/icon\.png$/,
        /^\/build\/icon-1024\.png$/,
        /^\/README\.md$/,
        /^\/WINDOWS-README\.txt$/,
        /^\/package-lock\.json$/,
        /^\/pnpm-lock\.yaml$/,
        /^\/\.gitignore$/,
      ],
    }).then((outputs) => {
      resolvePack(outputs)
    }).catch(rejectPack)
  })

  const appOut = join(DIST, APP_DIR_NAME)
  const exePath = join(appOut, EXE_NAME)
  if (!existsSync(exePath)) throw new Error(`打包失败：找不到 ${exePath}`)

  // 4. Launcher, README copies, build info.
  writeLauncher(appOut)
  const readmeSource = join(ROOT, 'WINDOWS-README.txt')
  if (existsSync(readmeSource)) {
    copyFileSync(readmeSource, join(appOut, 'README-WINDOWS.txt'))
    copyFileSync(readmeSource, join(DIST, 'README-WINDOWS.txt'))
  }

  // 5. Zip the folder + README at zip root.
  let zipPath = null
  let zipTool = null
  if (!args.has('--skip-zip')) {
    zipPath = join(DIST, `${APP_NAME}-${version}-win32-x64.zip`)
    zipTool = makeZip(appOut, zipPath)
  }

  const folderSize = dirSize(appOut)
  const zipSize = zipPath && existsSync(zipPath) ? statSync(zipPath).size : 0
  const info = {
    app: APP_NAME,
    version,
    electronVersion,
    builtAt: new Date().toISOString(),
    platform: 'win32',
    arch: 'x64',
    outputDir: appOut,
    executable: exePath,
    zip: zipPath,
    zipTool,
    folderBytes: folderSize.bytes,
    zipBytes: zipSize,
    electronZipSource: electronZip ? electronZip.source : 'downloaded',
    builtFrom: ROOT,
  }
  writeFileSync(join(DIST, 'BUILD-INFO.json'), `${JSON.stringify(info, null, 2)}\n`, 'utf8')

  console.log('\n================ Windows package ready ================')
  console.log(`folder : ${appOut}`)
  console.log(`exe    : ${exePath}`)
  if (zipPath) console.log(`zip    : ${zipPath}`)
  console.log(`sizes  : folder ${(folderSize.bytes / 1048576).toFixed(1)} MB (${folderSize.files} files)`
    + (zipPath ? `, zip ${(zipSize / 1048576).toFixed(1)} MB` : ''))
  console.log('Run    : double-click "D-01 Cockpit.exe" (or "D-01 Cockpit.cmd" from a DSH terminal)')
  console.log('Rebuild after UI changes: node scripts/make-win.mjs   (rebuilds shell/runtime, packages, zips)')
}

main().catch((error) => {
  console.error('\n[make-win] FAILED:', error?.stack ?? error)
  process.exitCode = 1
})
