const { app, BrowserWindow, shell, nativeTheme, globalShortcut } = require('electron')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

let serverHandle = null
let mainWindow = null
let booting = false

async function boot() {
  if (booting) return
  booting = true
  const serverModule = path.join(__dirname, '..', 'server', 'server.mjs')
  const mod = await import(pathToFileURL(serverModule).href)
  if (!serverHandle) serverHandle = await mod.startServer({ port: 0 })
  nativeTheme.themeSource = 'light'
  const win = new BrowserWindow({
    width: 1560,
    height: 980,
    minWidth: 1180,
    minHeight: 760,
    title: 'D-01 Cockpit',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 16 },
    backgroundColor: '#f2f4f7',
    vibrancy: 'under-window',
    visualEffectState: 'active',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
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
  win.once('ready-to-show', () => { win.show(); win.focus() })
  win.on('closed', () => { if (mainWindow === win) mainWindow = null })
  await win.loadURL(serverHandle.url)
  globalShortcut.register('CommandOrControl+Shift+D', () => {
    if (win.isDestroyed()) return
    win.webContents.executeJavaScript(`(() => { const d = document.documentElement; const next = d.dataset.theme === 'dark' ? 'light' : 'dark'; d.dataset.theme = next; try { localStorage.setItem('d01-theme', next) } catch {} })()`)
  })
  win.show()
  app.focus({ steal: true })
  booting = false
}

app.whenReady().then(boot).catch(error => {
  console.error(error)
  booting = false
  app.quit()
})

app.on('window-all-closed', async () => {
  try { await serverHandle?.close() } catch {}
  serverHandle = null
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (!mainWindow && BrowserWindow.getAllWindows().length === 0) void boot()
})
