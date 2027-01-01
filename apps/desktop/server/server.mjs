/**
 * Standalone D-01 desktop host.
 *
 * Reuses the exact DSH host half (packages/d01-quant/index.js) by giving it the
 * tiny slice of the plugin context it actually uses: effect(), logger, get()
 * and webServer.register(). Routes keep the same /d01/api/* contract as the
 * in-DSH panel, so the browser half runs unchanged.
 */
import { randomUUID } from 'node:crypto'
import { allowsDesktopRequest } from './access.mjs'
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const APP = resolve(HERE, '..')
const ROOT = resolve(APP, '..', '..')
const RUNTIME = join(APP, 'runtime')
const PACKAGE_DIR = join(RUNTIME, 'packages', 'd01-quant')
const MARKET_DIR = join(RUNTIME, 'packages', 'market-radar')

async function firstExisting(paths) {
  for (const path of paths) {
    try { await stat(path); return path } catch { /* next */ }
  }
  return null
}

const hostEntry = await firstExisting([
  join(PACKAGE_DIR, 'index.js'),
  join(ROOT, 'packages', 'd01-quant', 'index.js'),
])
if (!hostEntry) throw new Error('D-01 host entry not found')
const clientEntry = await firstExisting([
  join(RUNTIME, 'client.js'),
  join(PACKAGE_DIR, 'client.js'),
  join(ROOT, 'packages', 'd01-quant', 'client.js'),
])

const routes = new Map()
const disposers = []
const fakeCtx = {
  effect(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
  },
  logger: console,
  get() { return undefined },
  webServer: {
    register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  },
}

const marketEntry = await firstExisting([
  join(MARKET_DIR, 'index.js'),
  join(ROOT, 'packages', 'market-radar', 'index.js'),
])
if (marketEntry) {
  const market = await import(pathToFileURL(marketEntry).href)
  market.apply(fakeCtx)
}

const host = await import(pathToFileURL(hostEntry).href)
host.apply(fakeCtx)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}

async function sendFile(res, path) {
  const body = await readFile(path)
  res.statusCode = 200
  res.setHeader('content-type', MIME[extname(path)] ?? 'application/octet-stream')
  res.setHeader('cache-control', 'no-cache')
  res.end(body)
}

function safeJoin(base, requestPath) {
  const clean = normalize(requestPath).replace(/^(\.\.[/\\])+/, '')
  const full = join(base, clean)
  return full.startsWith(base) ? full : null
}

export async function startServer({ port = 0, hostname = '127.0.0.1' } = {}) {
  if (hostname !== '127.0.0.1') throw new Error('Desktop host requires loopback')
  const windowToken = randomUUID()
  const server = createServer(async (req, res) => {
    try {
      const host = hostname + ':' + server.address().port
      res.setHeader('X-Frame-Options', 'DENY')
      if (!allowsDesktopRequest(req.headers, host, windowToken)) {
        res.writeHead(403).end()
        return
      }
      const url = new URL(req.url ?? '/', `http://${hostname}`)
      const route = routes.get(url.pathname)
      if (route) {
        await route.handler(req, res)
        return
      }
      if (url.pathname === '/' || url.pathname === '/index.html') {
        await sendFile(res, join(APP, 'shell', 'index.html'))
        return
      }
      if (url.pathname === '/assets/bundle.js') {
        await sendFile(res, join(APP, 'shell', 'dist', 'bundle.js'))
        return
      }
      if (url.pathname === '/assets/bundle.css') {
        await sendFile(res, join(APP, 'shell', 'dist', 'bundle.css'))
        return
      }
      if (url.pathname === '/d01-client.js') {
        await sendFile(res, clientEntry)
        return
      }
      if (url.pathname === '/icon.svg') {
        await sendFile(res, join(APP, 'build', 'icon.svg'))
        return
      }
      res.statusCode = 404
      res.setHeader('content-type', 'text/plain; charset=utf-8')
      res.end('not found')
    } catch (error) {
      res.statusCode = 500
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
    }
  })
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, hostname, () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  return {
    url: `http://${hostname}:${actualPort}`,
    port: actualPort,
    windowToken,
    close: async () => {
      for (const dispose of disposers.splice(0)) { try { dispose() } catch { /* noop */ } }
      await new Promise((resolveClose) => {
        let settled = false
        const done = () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolveClose()
        }
        // While a window is still open (app.quit() -> before-quit -> shutdown),
        // the renderer's keep-alive sockets would otherwise keep server.close()
        // waiting forever and the app would never finish quitting. Stop
        // accepting, then drop every remaining connection; the timer is only a
        // last-resort guard.
        const timer = setTimeout(done, 1500)
        if (typeof timer.unref === 'function') timer.unref()
        server.close(done)
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
        else if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections()
      })
    },
  }
}
