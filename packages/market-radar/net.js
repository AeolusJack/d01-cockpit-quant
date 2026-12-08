// 网络层：直连优先，失败时自动改走本机 HTTP 代理（CONNECT 隧道）。
// 原因：Node 的 fetch 不读系统代理设置，本机走 Clash 时部分交易所域名直连会被墙。
import net from 'node:net'
import tls from 'node:tls'
import http from 'node:http'
import https from 'node:https'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

const PROXY_CANDIDATES = [
  process.env.MARKET_RADAR_PROXY,
  process.env.HTTPS_PROXY,
  process.env.https_proxy,
  process.env.ALL_PROXY,
  'http://127.0.0.1:7897',
  'http://127.0.0.1:7890',
  'http://127.0.0.1:10809',
].filter(Boolean)

const state = {
  proxy: null,            // 已验证可用的代理
  probe: null,            // 进行中的探测
  proxyCheckedAt: 0,
  hostDirectFailedAt: new Map(), // host -> ts：直连刚失败的域名，90 秒内若已知有代理就先走代理
}

function tunnel(proxyUrl, host, port, timeout) {
  return new Promise((resolve, reject) => {
    let proxy
    try {
      proxy = new URL(proxyUrl)
    } catch {
      reject(new Error(`bad proxy ${proxyUrl}`))
      return
    }
    const socket = net.connect(Number(proxy.port || 80), proxy.hostname, () => {
      const auth = proxy.username
        ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}\r\n`
        : ''
      socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}\r\n`)
    })
    let buffer = ''
    const onData = chunk => {
      buffer += chunk.toString('latin1')
      if (!buffer.includes('\r\n\r\n')) {
        if (buffer.length > 8192) { cleanup(); reject(new Error('proxy handshake overflow')) }
        return
      }
      cleanup()
      const status = Number(buffer.split(' ')[1])
      if (status !== 200) { socket.destroy(); reject(new Error(`proxy CONNECT ${status}`)); return }
      resolve(socket)
    }
    const cleanup = () => {
      socket.removeListener('data', onData)
      socket.setTimeout(0)
    }
    socket.on('data', onData)
    socket.once('error', err => { cleanup(); reject(err) })
    socket.setTimeout(timeout, () => { cleanup(); socket.destroy(); reject(new Error('proxy connect timeout')) })
  })
}

async function viaProxy(url, { timeout, method, headers, body }) {
  const target = new URL(url)
  const port = Number(target.port || (target.protocol === 'https:' ? 443 : 80))
  const raw = await tunnel(state.proxy, target.hostname, port, timeout)
  const socket = target.protocol === 'https:'
    ? tls.connect({ socket: raw, servername: target.hostname })
    : raw
  if (target.protocol === 'https:') {
    await new Promise((resolve, reject) => {
      socket.once('secureConnect', resolve)
      socket.once('error', reject)
    })
  }
  return await new Promise((resolve, reject) => {
    const mod = target.protocol === 'https:' ? https : http
    const req = mod.request({
      method,
      path: target.pathname + target.search,
      headers: { Host: target.hostname, 'Accept-Encoding': 'identity', ...headers },
      createConnection: () => socket,
      setHost: false,
    }, res => {
      const parts = []
      res.on('data', chunk => parts.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(parts).toString('utf8') }))
      res.on('error', reject)
    })
    req.setTimeout(timeout, () => req.destroy(new Error('request timeout')))
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

async function detectProxy() {
  if (state.proxy) return state.proxy
  if (state.probe) return state.probe
  if (Date.now() - state.proxyCheckedAt < 30000) return null
  state.proxyCheckedAt = Date.now()
  state.probe = (async () => {
    try {
      for (const candidate of PROXY_CANDIDATES) {
        try {
          const socket = await tunnel(candidate, 'fapi.binance.com', 443, 6000)
          socket.destroy()
          state.proxy = candidate
          return candidate
        } catch {
          // 试下一个
        }
      }
      return null
    } finally {
      state.probe = null
    }
  })()
  return state.probe
}

export function proxyInfo() {
  return { proxy: state.proxy ? new URL(state.proxy).origin : null, candidates: PROXY_CANDIDATES.length }
}

export async function request(url, {
  timeout = 9000,
  headers = {},
  method = 'GET',
  body,
  useProxy = false,
  proxyOnly = false,
} = {}) {
  const target = new URL(url)
  const host = target.hostname
  const failedAt = state.hostDirectFailedAt.get(host) ?? 0
  const proxyKnown = state.proxy !== null
  const recentFailure = Date.now() - failedAt < 90000

  const attempt = async runner => {
    const res = await runner()
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`upstream ${res.status} for ${url}`)
    }
    return res.text
  }

  const viaDirect = async () => {
    const res = await fetch(url, {
      method,
      headers: { 'User-Agent': UA, Accept: '*/*', ...headers },
      body,
      signal: AbortSignal.timeout(timeout),
    })
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`upstream ${res.status} for ${url}`)
    }
    return await res.text()
  }

  const viaProxyCall = async () => {
    const proxy = await detectProxy()
    if (!proxy) throw new Error(`no proxy available for ${url}`)
    return await attempt(() => viaProxy(url, {
      timeout,
      method,
      headers: { 'User-Agent': UA, Accept: '*/*', ...headers },
      body,
    }))
  }

  // 顺序很关键：只有在「已知有代理」时才敢先走代理；否则一律先试直连
  // —— 没装 VPN 的机器上，先走代理只会得到一句「no proxy available」。
  const order = []
  if (proxyOnly) {
    order.push('proxy')
  } else {
    if (useProxy && proxyKnown) order.push('proxy')
    else if (!useProxy && proxyKnown && recentFailure) order.push('proxy')
    order.push('direct')
    if (!order.includes('proxy')) order.push('proxy')
  }

  const errors = []
  for (const how of order) {
    try {
      const text = how === 'direct' ? await viaDirect() : await viaProxyCall()
      if (how === 'direct') state.hostDirectFailedAt.delete(host)
      return text
    } catch (err) {
      if (how === 'direct') state.hostDirectFailedAt.set(host, Date.now())
      errors.push(`${how}: ${err?.message ?? err}`)
    }
  }
  throw new Error(`network failed for ${url} (${errors.join(' | ')})`)
}

export async function json(url, options = {}) {
  return JSON.parse(await request(url, options))
}

export function emJson(url, options = {}) {
  return json(url, {
    ...options,
    headers: { Referer: 'https://quote.eastmoney.com/', Accept: '*/*', ...(options.headers ?? {}) },
  })
}

// 简单内存缓存，带失败回退旧值
const store = new Map()

export function cached(key, ttl, loader) {
  const entry = store.get(key) ?? { value: null, at: 0, pending: null }
  store.set(key, entry)
  const fresh = entry.value !== null && Date.now() - entry.at < ttl
  if (fresh) return Promise.resolve(entry.value)
  if (entry.pending) return entry.pending
  entry.pending = (async () => {
    try {
      const value = await loader()
      entry.value = value
      entry.at = Date.now()
      return value
    } catch (err) {
      if (entry.value !== null) return entry.value
      throw err
    } finally {
      entry.pending = null
    }
  })()
  return entry.pending
}

export function cacheKeys() {
  const now = Date.now()
  return [...store.entries()].map(([key, entry]) => ({
    key,
    age: entry.at ? now - entry.at : null,
    hasValue: entry.value !== null,
  }))
}
