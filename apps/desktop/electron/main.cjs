const { app, BrowserWindow, shell, nativeTheme, globalShortcut, ipcMain } = require('electron')
const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createYuanxiSupervisor } = require('./yuanxi-service.cjs')
const { createUpdater } = require('./updater.cjs')

const IS_MAC = process.platform === 'darwin'
const IS_WINDOWS = process.platform === 'win32'

// Windows: hidden title bar + native Window Controls Overlay on the right. The
// overlay colour matches the solid Windows title-bar background in style.css
// (`.platform-win .titlebar`); the renderer asks for the dark palette when the
// in-app theme toggle flips. Height 44 matches the shell title bar.
const WIN_TITLEBAR_HEIGHT = 44
const WIN_OVERLAY = {
  light: { color: '#f2f4f7', symbolColor: '#1f2937' },
  dark: { color: '#0f1114', symbolColor: '#e8eaed' },
}
function windowsOverlay(theme) {
  const palette = theme === 'dark' ? WIN_OVERLAY.dark : WIN_OVERLAY.light
  return { ...palette, height: WIN_TITLEBAR_HEIGHT }
}

let serverHandle = null
let mainWindow = null
let booting = false
let yuanxi = null
let updater = null
let shutdownPromise = null
let quitting = false

// Optional automated smoke-test hook (off unless D01_SMOKE_CAPTURE is set).
// It drives only this app's own window through webContents and is used to
// verify a packaged build without taking over the user's desktop:
//   D01_SMOKE_CAPTURE=<png>       capture the window after D01_SMOKE_DELAY_MS
//   D01_SMOKE_CLICK_TEXT=<label>  click a nav chip / button by exact text first
//   D01_SMOKE_SCROLL_TEXT=<text>  after the first capture, scroll that heading
//                                 into view and capture *-scrolled.png
//   D01_SMOKE_EXIT=1              quit gracefully after the capture(s)
// A `<png>.log` (events) and `<png>.txt` (window innerText) are written too.
const SMOKE_CAPTURE = String(process.env.D01_SMOKE_CAPTURE ?? '').trim()
const SMOKE_DELAY_MS = Number(process.env.D01_SMOKE_DELAY_MS) > 0 ? Number(process.env.D01_SMOKE_DELAY_MS) : 12_000
const SMOKE_CLICK_TEXT = String(process.env.D01_SMOKE_CLICK_TEXT ?? '').trim()
const SMOKE_CLICK_DELAY_MS = Number(process.env.D01_SMOKE_CLICK_DELAY_MS) > 0 ? Number(process.env.D01_SMOKE_CLICK_DELAY_MS) : 4_000
const SMOKE_SCROLL_TEXT = String(process.env.D01_SMOKE_SCROLL_TEXT ?? '').trim()
const SMOKE_EXIT = ['1', 'true', 'yes'].includes(String(process.env.D01_SMOKE_EXIT ?? '').trim().toLowerCase())

function smokeLog(line) {
  if (!SMOKE_CAPTURE) return
  try { appendFileSync(`${SMOKE_CAPTURE}.log`, `[${new Date().toISOString()}] ${line}\n`, 'utf8') } catch { /* ignore */ }
  console.log(`[d01-smoke] ${line}`)
}

function smokeClickScript(text) {
  return `(() => {
    const target = ${JSON.stringify(text)};
    const nodes = Array.from(document.querySelectorAll('span,button,a,[role="tab"],[role="button"]'));
    const matches = nodes.filter(el => (el.textContent || '').trim() === target);
    const visible = matches.filter(el => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    });
    const clickable = visible.filter(el => {
      const s = getComputedStyle(el);
      return el.tagName === 'BUTTON' || el.tagName === 'A' || s.cursor === 'pointer' || el.getAttribute('role') === 'tab' || el.getAttribute('role') === 'button';
    });
    const el = clickable[0] || visible[0];
    if (!el) return { ok: false, matches: matches.length, visible: visible.length };
    el.scrollIntoView({ block: 'nearest' });
    el.click();
    return { ok: true, tag: el.tagName, matches: matches.length, visible: visible.length };
  })()`
}

function smokeScrollScript(text) {
  return `(() => {
    const target = ${JSON.stringify(text)};
    const nodes = Array.from(document.querySelectorAll('div,section,h1,h2,h3,h4,h5,span,p'));
    const matches = nodes.filter(el => (el.textContent || '').includes(target) && el.children.length <= 6);
    const visible = matches.filter(el => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    });
    visible.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
    const el = visible[0];
    if (!el) return { ok: false, matches: matches.length };
    el.scrollIntoView({ block: 'start', inline: 'nearest' });
    return { ok: true, tag: el.tagName, text: (el.textContent || '').slice(0, 120) };
  })()`
}

async function smokeCaptureTo(win, file) {
  const image = await win.webContents.capturePage()
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, image.toPNG())
  const size = image.getSize()
  let text = ''
  try { text = await win.webContents.executeJavaScript('document.body.innerText') } catch { /* best effort */ }
  if (text) writeFileSync(`${file}.txt`, text, 'utf8')
  smokeLog(`captured ${file} (${size.width}x${size.height}, text ${text.length} chars)`)
}

function scheduleSmokeCapture(win) {
  if (!SMOKE_CAPTURE) return
  if (SMOKE_CLICK_TEXT) {
    setTimeout(async () => {
      if (win.isDestroyed()) return
      try {
        const result = await win.webContents.executeJavaScript(smokeClickScript(SMOKE_CLICK_TEXT))
        smokeLog(`click ${JSON.stringify(SMOKE_CLICK_TEXT)} -> ${JSON.stringify(result)}`)
      } catch (error) {
        smokeLog(`click ${JSON.stringify(SMOKE_CLICK_TEXT)} failed: ${String(error?.message ?? error)}`)
      }
    }, SMOKE_CLICK_DELAY_MS)
  }
  setTimeout(async () => {
    try {
      if (win.isDestroyed()) return smokeLog('window was destroyed before capture')
      await smokeCaptureTo(win, SMOKE_CAPTURE)
      if (SMOKE_SCROLL_TEXT) {
        const scrolled = SMOKE_CAPTURE.replace(/\.png$/i, '') + '-scrolled.png'
        const result = await win.webContents.executeJavaScript(smokeScrollScript(SMOKE_SCROLL_TEXT))
        smokeLog(`scroll ${JSON.stringify(SMOKE_SCROLL_TEXT)} -> ${JSON.stringify(result)}`)
        if (result && result.ok) {
          await new Promise(resolve => setTimeout(resolve, 900))
          await smokeCaptureTo(win, scrolled)
        }
      }
      if (SMOKE_EXIT) {
        smokeLog('D01_SMOKE_EXIT=1 -> quitting')
        app.quit()
      }
    } catch (error) {
      smokeLog(`capture failed: ${String(error?.message ?? error)}`)
    }
  }, SMOKE_DELAY_MS)
}

function windowOptions() {
  const options = {
    width: 1560,
    height: 980,
    minWidth: 1180,
    minHeight: 760,
    title: 'D-01 Cockpit',
    show: false,
    backgroundColor: '#f2f4f7',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  }
  if (IS_MAC) {
    // macOS: inset traffic lights over a vibrancy title bar (unchanged).
    Object.assign(options, {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 18, y: 16 },
      vibrancy: 'under-window',
      visualEffectState: 'active',
    })
  } else if (IS_WINDOWS) {
    // Windows: native minimise / maximise / close buttons drawn by Electron in
    // the overlay; no macOS-only vibrancy/trafficLightPosition options.
    Object.assign(options, {
      titleBarStyle: 'hidden',
      titleBarOverlay: windowsOverlay('light'),
      icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    })
  }
  return options
}

function startYuanxi() {
  if (yuanxi || quitting) return
  if (!mainWindow || mainWindow.isDestroyed()) return
  try {
    yuanxi = createYuanxiSupervisor({ appRoot: app.getAppPath(), log: line => console.log(line) })
    void yuanxi.start().then((state) => {
      console.log(`[d01-desktop] YUANSHI auto-start: ${state.status}${state.reason ? ` (${state.reason})` : ''}${state.url ? ` -> ${state.url}` : ''}`)
    }).catch((error) => {
      console.error('[d01-desktop] YUANSHI auto-start failed:', error)
    })
  } catch (error) {
    console.error('[d01-desktop] YUANSHI supervisor could not be created:', error)
    yuanxi = null
  }
}

/** Close the local host and stop only the model-service process we spawned. */
function shutdown() {
  if (shutdownPromise) return shutdownPromise
  shutdownPromise = (async () => {
    try { await serverHandle?.close() } catch { /* already closed */ }
    serverHandle = null
    const service = yuanxi
    yuanxi = null
    if (service) {
      try { await service.stop() } catch (error) { console.error('[d01-desktop] stopping YUANSHI failed:', error) }
    }
  })().finally(() => { shutdownPromise = null })
  return shutdownPromise
}

async function boot() {
  if (booting) return
  booting = true
  try {
    const serverModule = path.join(__dirname, '..', 'server', 'server.mjs')
    const mod = await import(pathToFileURL(serverModule).href)
    if (!serverHandle) serverHandle = await mod.startServer({ port: 0 })
    nativeTheme.themeSource = 'light'
    const win = new BrowserWindow(windowOptions())
    const origin = serverHandle.url
    const webContentsId = win.webContents.id
    win.webContents.session.webRequest.onBeforeSendHeaders((details, callback) => {
      const headers = details.requestHeaders
      if (!win.isDestroyed() && details.webContentsId === webContentsId && new URL(details.url).origin === origin) {
        headers['x-d01-window'] = serverHandle.windowToken
      }
      callback({ requestHeaders: headers })
    })
    win.webContents.on('will-navigate', (event, url) => {
      if (new URL(url).origin !== origin) event.preventDefault()
    })
    win.webContents.setWindowOpenHandler(({ url }) => {
      const dest = new URL(url)
      if (['https:', 'http:'].includes(dest.protocol) && dest.origin !== origin) void shell.openExternal(url)
      return { action: 'deny' }
    })
    mainWindow = win
    win.once('ready-to-show', () => { if (!win.isDestroyed()) { win.show(); win.focus() } })
    win.on('closed', () => { if (mainWindow === win) mainWindow = null })
    win.webContents.on('did-finish-load', () => { try { updater?.pushState() } catch { /* ignore */ } })
    await win.loadURL(serverHandle.url)
    try { updater?.pushState() } catch { /* ignore */ }
    globalShortcut.register('CommandOrControl+Shift+D', () => {
      if (win.isDestroyed()) return
      win.webContents.executeJavaScript(`(() => { const d = document.documentElement; const next = d.dataset.theme === 'dark' ? 'light' : 'dark'; d.dataset.theme = next; try { localStorage.setItem('d01-theme', next) } catch {} })()`)
    })
    if (!win.isDestroyed()) { win.show(); win.focus() }
    app.focus({ steal: true })
    scheduleSmokeCapture(win)
    // The model service starts only after the shell is on screen. It probes,
    // spawns and polls in the background; a failure never blocks the window.
    setImmediate(() => startYuanxi())
  } finally {
    booting = false
  }
}

// Keep the native Windows overlay in sync with the in-app theme toggle.
ipcMain.on('d01:theme', (event, theme) => {
  if (!IS_WINDOWS) return
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return
  try { win.setTitleBarOverlay(windowsOverlay(theme)) } catch { /* older Electron: keep the static palette */ }
})

// 1.0.103: one desktop window per userData. Before this a second launch (or a
// leaked audit child) could open a second read-only window showing "接管写入",
// which looked like two quant apps fighting over the same state. The robustness
// audit is now headless (ELECTRON_RUN_AS_NODE=1), and an intentional second
// launch just focuses the existing window. Set D01_ALLOW_MULTI_INSTANCE=1 only
// for deliberate read-only/handoff demos with a separate D01_STATE_DIR.
const allowMultiInstance = process.env.D01_ALLOW_MULTI_INSTANCE === '1'
const singleInstance = allowMultiInstance ? true : app.requestSingleInstanceLock()
if (!singleInstance) {
  app.quit()
} else {
  if (!allowMultiInstance) app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })
  app.whenReady().then(async () => {
    // In-app updates for the installed NSIS build. A portable/dev folder lacks
    // resources/app-update.yml and reports unsupported instead of self-replacing.
    updater = createUpdater({
      getWindows: () => BrowserWindow.getAllWindows(),
      onBeforeInstall: () => {
        // electron-updater calls app.quit(); skip the async before-quit gate and
        // stop our model-service child synchronously so NSIS can replace files.
        quitting = true
        try { yuanxi?.killSync() } catch { /* ignore */ }
      },
    })
    updater.init()
    await boot()
    updater.autoCheck(3500)
  }).catch((error) => {
    console.error(error)
    booting = false
    app.quit()
  })
}

app.on('window-all-closed', async () => {
  await shutdown()
  if (!IS_MAC) app.quit()
})

// Async cleanup before quitting: only the YUANSHI child we spawned is stopped.
app.on('before-quit', (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  void shutdown().finally(() => { app.quit() })
})

app.on('will-quit', () => {
  try { globalShortcut.unregisterAll() } catch { /* ignore */ }
  try { yuanxi?.killSync() } catch { /* ignore */ }
})

// Last-resort synchronous cleanup for normal process exit paths.
process.on('exit', () => {
  try { yuanxi?.killSync() } catch { /* ignore */ }
})

app.on('activate', () => {
  if (!mainWindow && BrowserWindow.getAllWindows().length === 0) {
    void boot().catch((error) => console.error(error))
  }
})
