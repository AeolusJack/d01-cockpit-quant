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
      sandbox: false,
    },
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) return { action: 'allow' }
    shell.openExternal(url)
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
