# D-01 Cockpit for macOS

A standalone macOS app for the D-01 private cockpit. It keeps the same host
routes and the same React panel as the DSH plugin, but runs in its own Electron
window with a DeepSeek-style light shell.

## What it reuses

- `packages/d01-quant/index.js` — the exact DSH host half (routes, engine, memory)
- `packages/d01-quant/client.js` — the exact Quant panel
- `runtime/packages/` — copied at build time into the app bundle
- `~/.dsh/d01-quant/state` — the same local state directory as DSH

## Run in development

```bash
cd apps/desktop
npm install
npm run build:web
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron .
```

`ELECTRON_RUN_AS_NODE` is set by some DSH shell sessions; unsetting it is required
for Electron to start in GUI mode.

## Package the .app

The packaging script uses the local Electron zip in `electron-zip/` so it does
not depend on GitHub at package time:

```bash
cd apps/desktop
npm run package
open "dist/D-01 Cockpit-darwin-universal/D-01 Cockpit.app"
```

The default package is a universal app (x86_64 + arm64) for Intel and Apple
Silicon Macs. The app is ad-hoc signed and meant for local use. It is not notarized.

## State and single-writer lock

Both the DSH plugin and this app use `~/.dsh/d01-quant/state`. D-01 has a
single-writer lock: if the DSH plugin is already running, the standalone app
opens **read-only**. Quit/disable D-01 inside DSH, then relaunch the app to trade.
This prevents two processes from writing the same paper/live book.

## Layout

- `server/server.mjs` — standalone HTTP host; gives the DSH host half a minimal
  `ctx.webServer` / `effect` / `logger` context
- `shell/` — the DeepSeek-style window chrome and React mount
- `electron/main.cjs` — window + server lifecycle
- `build.mjs` — bundles the shell and copies the DSH host package into `runtime/`
