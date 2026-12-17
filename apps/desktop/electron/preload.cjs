'use strict'

/**
 * Minimal, context-isolated bridge for shell chrome that needs the main process:
 *   - platform: lets the renderer add the `platform-win` class for Windows
 *     title-bar padding (native Window Controls Overlay lives at the top right);
 *   - setTheme(theme): keeps the native Windows title-bar overlay colours in
 *     sync with the in-app light/dark toggle.
 *
 * No filesystem, shell or Node APIs are exposed.
 */
const { contextBridge, ipcRenderer } = require('electron')

const platform = process.platform

contextBridge.exposeInMainWorld('d01Desktop', {
  platform,
  setTheme(theme) {
    try {
      ipcRenderer.send('d01:theme', theme === 'dark' ? 'dark' : 'light')
    } catch { /* non-fatal */ }
  },
  update: {
    getState: () => ipcRenderer.invoke('d01:update:state'),
    check: () => ipcRenderer.invoke('d01:update:check'),
    download: () => ipcRenderer.invoke('d01:update:download'),
    install: () => ipcRenderer.invoke('d01:update:install'),
    onState(callback) {
      const listener = (_event, state) => { try { callback(state) } catch { /* ignore */ } }
      ipcRenderer.on('d01:update:state', listener)
      return () => { try { ipcRenderer.removeListener('d01:update:state', listener) } catch { /* ignore */ } }
    },
  },
})
