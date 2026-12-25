'use strict'

/**
 * In-app updates for the installed Windows build.
 *
 * electron-builder's NSIS target writes `resources/app-update.yml`; the GitHub
 * provider in that file points at the public releases of
 * AeolusJack/d01-cockpit-quant. The user installs once, then later versions are
 * downloaded and installed from the bottom/top update pill in the shell.
 *
 * State machine: idle -> checking -> available -> downloading -> downloaded ->
 * installing; errors are recoverable (the current version keeps running).
 * A portable electron-packager folder has no app-update.yml and reports
 * "unsupported" instead of trying to replace itself.
 */
const { app, ipcMain, session } = require('electron')
const { autoUpdater } = require('electron-updater')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

autoUpdater.autoDownload = false
autoUpdater.autoInstallOnAppQuit = false
autoUpdater.allowPrerelease = false
autoUpdater.allowDowngrade = false
autoUpdater.disableWebInstaller = true

function stateRoot() {
  return (process.env.D01_STATE_DIR || '').trim() || path.join(os.homedir(), '.dsh', 'd01-quant')
}

function createUpdater({ getWindows, onBeforeInstall } = {}) {
  let state = {
    status: 'idle',
    currentVersion: app.getVersion(),
    latestVersion: null,
    progress: null,
    message: null,
    releaseName: null,
    releaseNotes: null,
    releaseDate: null,
  }
  let autoInstall = false
  let installTimer = null
  let logFile = null

  try {
    const dir = path.join(stateRoot(), 'state', 'yuanxi', 'run')
    fs.mkdirSync(dir, { recursive: true })
    logFile = path.join(dir, 'app-update.log')
  } catch { /* logging is best effort */ }

  function log(line) {
    const text = `[${new Date().toISOString()}] ${line}`
    try { if (logFile) fs.appendFileSync(logFile, `${text}\n`, 'utf8') } catch { /* ignore */ }
    console.log(`[d01-update] ${line}`)
  }

  autoUpdater.logger = {
    info: message => log(`info ${message}`),
    warn: message => log(`warn ${message}`),
    error: message => log(`error ${message}`),
    debug: message => log(`debug ${message}`),
  }

  function send() {
    const win = typeof getWindows === 'function' ? getWindows() : []
    for (const item of win ?? []) {
      try { if (item && !item.isDestroyed()) item.webContents.send('d01:update:state', state) } catch { /* ignore */ }
    }
  }

  function set(patch, writeLog = true) {
    state = { ...state, ...patch }
    if (writeLog) log(`state=${state.status}${state.latestVersion ? ` latest=${state.latestVersion}` : ''}${state.progress != null ? ` progress=${state.progress}` : ''}${state.message ? ` msg=${String(state.message).slice(0, 180)}` : ''}`)
    send()
    return state
  }

  function supported() {
    if (!app.isPackaged) return false
    try { return fs.existsSync(path.join(process.resourcesPath, 'app-update.yml')) } catch { return false }
  }

  function portOpen(port, timeoutMs = 350) {
    return new Promise(resolve => {
      const socket = net.connect({ host: '127.0.0.1', port })
      let done = false
      const finish = value => {
        if (done) return
        done = true
        try { socket.destroy() } catch { /* ignore */ }
        resolve(value)
      }
      socket.setTimeout(timeoutMs, () => finish(false))
      socket.once('connect', () => finish(true))
      socket.once('error', () => finish(false))
    })
  }

  // electron-updater uses its own session partition; it does not inherit the
  // browser session proxy. Honour explicit proxy env vars, and on this Windows
  // workstation also use the local Clash proxy when it is listening (the
  // GitHub release download host is otherwise unreachable here).
  async function configureProxy() {
    let proxy = (process.env.D01_UPDATE_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '').trim()
    if (!proxy && await portOpen(7890)) proxy = 'http://127.0.0.1:7890'
    if (!proxy) return null
    if (!/^https?:\/\//i.test(proxy)) proxy = `http://${proxy}`
    try {
      await session.fromPartition('electron-updater').setProxy({ proxyRules: proxy, proxyBypassRules: '<local>' })
      log(`proxy ${proxy}`)
    } catch (error) {
      log(`proxy setup failed: ${String(error?.message ?? error)}`)
    }
    return proxy
  }

  autoUpdater.on('checking-for-update', () => {
    set({ status: 'checking', message: null })
  })
  autoUpdater.on('update-available', info => {
    autoInstall = false
    set({
      status: 'available',
      latestVersion: String(info?.version ?? ''),
      releaseName: info?.releaseName ?? null,
      releaseNotes: typeof info?.releaseNotes === 'string' ? info.releaseNotes.slice(0, 2000) : null,
      releaseDate: info?.releaseDate ?? null,
      message: `发现新版本 v${info?.version ?? ''}`,
      progress: null,
    })
  })
  autoUpdater.on('update-not-available', () => {
    autoInstall = false
    set({ status: 'up-to-date', latestVersion: state.currentVersion, progress: null, message: '已是最新版本' })
  })
  autoUpdater.on('download-progress', progress => {
    set({
      status: 'downloading',
      progress: Math.max(0, Math.min(100, Math.round(Number(progress?.percent) || 0))),
      message: '正在下载更新',
    })
  })
  autoUpdater.on('update-downloaded', info => {
    set({
      status: 'downloaded',
      progress: 100,
      latestVersion: String(info?.version ?? state.latestVersion ?? ''),
      message: '下载完成，即将重启安装',
    })
    if (autoInstall) {
      autoInstall = false
      if (installTimer) clearTimeout(installTimer)
      installTimer = setTimeout(() => { install() }, 1200)
    }
  })
  autoUpdater.on('error', error => {
    autoInstall = false
    const message = String(error?.message ?? error ?? 'update error').replace(/\s+/g, ' ').slice(0, 320)
    set({ status: 'error', progress: null, message })
  })

  async function check() {
    if (!supported()) {
      return set({ status: 'unsupported', currentVersion: app.getVersion(), message: '仅安装版支持应用内更新' })
    }
    if (['checking', 'downloading', 'downloaded', 'installing'].includes(state.status)) return state
    await configureProxy()
    // GitHub's web /releases/latest response can stay cached on the updater
    // session for a few minutes after a release is published. Clear it before
    // each check so a manual "retry" finds a just-published latest.yml.
    try { await session.fromPartition('electron-updater').clearCache() } catch { /* best effort */ }
    set({ status: 'checking', message: null, progress: null })
    try {
      await autoUpdater.checkForUpdates()
    } catch (error) {
      if (state.status === 'checking') {
        set({ status: 'error', message: String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 320) })
      }
    }
    return state
  }

  async function download() {
    if (!supported()) return set({ status: 'unsupported', message: '仅安装版支持应用内更新' })
    if (state.status === 'downloaded') return install()
    if (state.status !== 'available' && state.status !== 'error') return state
    autoInstall = true
    set({ status: 'downloading', progress: 0, message: '正在下载更新' })
    try {
      await autoUpdater.downloadUpdate()
    } catch (error) {
      autoInstall = false
      set({ status: 'error', progress: null, message: String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 320) })
    }
    return state
  }

  function install() {
    if (state.status !== 'downloaded' && state.status !== 'available') return state
    if (state.status !== 'downloaded') return state
    set({ status: 'installing', message: '正在重启并安装更新' })
    try {
      if (typeof onBeforeInstall === 'function') onBeforeInstall()
    } catch (error) {
      log(`onBeforeInstall failed: ${String(error?.message ?? error)}`)
    }
    // Let the IPC/UI settle, then hand over to electron-updater's NSIS helper.
    installTimer = setTimeout(() => {
      try {
        autoUpdater.quitAndInstall(false, true)
      } catch (error) {
        set({ status: 'error', message: String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 320) })
      }
    }, 450)
    return state
  }

  function autoCheck(delayMs = 3500) {
    if (!supported()) return
    setTimeout(() => { void check() }, delayMs)
  }

  function init() {
    const current = app.getVersion()
    state = { ...state, currentVersion: current }
    ipcMain.handle('d01:update:state', () => state)
    ipcMain.handle('d01:update:check', async () => check())
    ipcMain.handle('d01:update:download', async () => download())
    ipcMain.handle('d01:update:install', async () => install())
    if (!supported()) {
      log(`updates unsupported (packaged=${app.isPackaged}, app-update.yml missing)`)
      state = { ...state, status: 'unsupported', message: '仅安装版支持应用内更新' }
    } else {
      log(`updater ready: current=${current}`)
    }
    return state
  }

  function pushState() { send() }

  return { init, check, download, install, autoCheck, pushState, getState: () => state, supported }
}

module.exports = { createUpdater }
