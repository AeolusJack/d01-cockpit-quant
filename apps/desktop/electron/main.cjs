const { app, BrowserWindow, shell, nativeTheme } = require('electron')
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
      sandbox: true,
    },
  })
  const { url: origin, token } = serverHandle
  const contents = win.webContents
  contents.session.webRequest.onBeforeSendHeaders({ urls: [origin + '/*'] }, (details, callback) => {
    if (details.webContentsId === contents.id && new URL(details.url).origin === origin) {
      details.requestHeaders['X-D01-Session'] = token
    }
    callback({ requestHeaders: details.requestHeaders })
  })
  contents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault()
  })
  contents.setWindowOpenHandler(({ url }) => {
    const target = new URL(url)
    if (target.origin === origin) void win.loadURL(url)
    else if (['http:', 'https:'].includes(target.protocol)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow = win
  win.once('ready-to-show', () => { win.show(); win.focus() })
  win.on('closed', () => { if (mainWindow === win) mainWindow = null })
  await win.loadURL(serverHandle.url)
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
