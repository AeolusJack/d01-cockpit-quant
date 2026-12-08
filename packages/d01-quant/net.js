// 网络层：直连优先，失败时自动改走本机 HTTP 代理（CONNECT 隧道）。
// 原因：Node 的 fetch 不读系统代理设置，本机走 Clash 时部分交易所域名直连会被墙。
import net from 'node:net'
import tls from 'node:tls'
import http from 'node:http'
import https from 'node:https'
import { execFileSync } from 'node:child_process'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

// Read the macOS system proxy each time, so changing the VPN/Clash port does
// not require restarting D-01. Falls back to common ports when scutil is absent.
function systemProxyCandidates() {
  const out = []
  try {
    const text = execFileSync('scutil', ['--proxy'], { encoding: 'utf8', timeout: 1200 })
    const host = (text.match(/HTTPProxy\s*:\s*(\S+)/) ?? text.match(/HTTPSProxy\s*:\s*(\S+)/) ?? [])[1]
    const httpPort = (text.match(/HTTPPort\s*:\s*(\d+)/) ?? [])[1]
    const httpsPort = (text.match(/HTTPSPort\s*:\s*(\d+)/) ?? [])[1]
    const socksPort = (text.match(/SOCKSPort\s*:\s*(\d+)/) ?? [])[1]
    if (host && httpPort) out.push(`http://${host}:${httpPort}`)
    if (host && httpsPort) out.push(`http://${host}:${httpsPort}`)
  } catch { /* scutil is macOS-only; ignore elsewhere */ }
  return out
}

function proxyCandidates() {
  return [...new Set([
    process.env.MARKET_RADAR_PROXY,
    process.env.HTTPS_PROXY,
    process.env.https_proxy,
    process.env.ALL_PROXY,
    ...systemProxyCandidates(),
    'http://127.0.0.1:7890',
    'http://127.0.0.1:7897',
    'http://127.0.0.1:10809',
  ].filter(Boolean))]
}

const state = {
  proxy: null,            // 已验证可用的代理
  probe: null,            // 进行中的探测
  proxyCheckedAt: 0,
  proxyAt: 0,
  hostDirectFailedAt: new Map(), // host -> ts，直连失败的域名，5 分钟内直接走代理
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

async function viaProxy(url, { timeout, method, headers, body, beforeSend }) {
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
    if (beforeSend && !beforeSend()) { socket.destroy(); reject(Object.assign(new Error('提交授权失效'), { code: 'D01_PRE_DISPATCH' })); return }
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
  if (state.proxy && Date.now() - state.proxyAt < 60000) return state.proxy
  if (state.proxy && Date.now() - state.proxyAt >= 60000) {
    state.proxy = null
    state.proxyCheckedAt = 0
  }
  if (state.probe) return state.probe
  if (Date.now() - state.proxyCheckedAt < 15000) return null
  state.proxyCheckedAt = Date.now()
  state.probe = (async () => {
    try {
      for (const candidate of proxyCandidates()) {
        try {
          const socket = await tunnel(candidate, 'fapi.binance.com', 443, 4000)
          socket.destroy()
          state.proxy = candidate
          state.proxyAt = Date.now()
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
  return { proxy: state.proxy ? new URL(state.proxy).origin : null, candidates: proxyCandidates().length }
}

// 原始请求：返回 { status, text }，不因 4xx/5xx 抛错。
// 用途：交易所私有接口的错误信息就藏在 4xx 响应体里（如 OKX 50105 passphrase 错误），
// 直接抛 "upstream 401" 会把唯一有用的线索丢掉。
export async function requestRaw(url, {
  timeout = 9000,
  headers = {},
  method = 'GET',
  body,
  useProxy = false,
  proxyOnly = false,
  retryTransport = true,
  beforeSend,
} = {}) {
  const target = new URL(url)
  const host = target.hostname
  const failedAt = state.hostDirectFailedAt.get(host) ?? 0
  const proxyKnown = state.proxy !== null
  const recentFailure = Date.now() - failedAt < 90000

  const viaDirect = async () => {
    if (beforeSend && !beforeSend()) throw Object.assign(new Error('提交授权失效'), { code: 'D01_PRE_DISPATCH' })
    const res = await fetch(url, {
      method,
      headers: { 'User-Agent': UA, Accept: '*/*', ...headers },
      body,
      signal: AbortSignal.timeout(timeout),
    })
    return { status: res.status, text: await res.text(), via: 'direct' }
  }

  const viaProxyCall = async () => {
    const proxy = await detectProxy()
    if (!proxy) throw new Error('no proxy available')
    const res = await viaProxy(url, {
      beforeSend, timeout,
      method,
      headers: { 'User-Agent': UA, Accept: '*/*', ...headers },
      body,
    })
    return { ...res, via: 'proxy' }
  }

  // 只有「已知有代理」才敢先走代理；否则一律先直连 —— 没装 VPN 的机器上
  // 先走代理只会得到「no proxy available」，而直连其实可能是通的。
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
  for (const how of retryTransport ? order : order.slice(0, 1)) {
    try {
      const res = how === 'direct' ? await viaDirect() : await viaProxyCall()
      if (how === 'direct') state.hostDirectFailedAt.delete(host)
      return res
    } catch (err) {
      if (err.code === 'D01_PRE_DISPATCH') throw err
      if (how === 'direct') state.hostDirectFailedAt.set(host, Date.now())
      if (how === 'proxy') {
        // A VPN port can disappear while the app is running. Force a fresh
        // discovery next time instead of pinning the dead proxy forever.
        state.proxy = null
        state.proxyCheckedAt = 0
        state.proxyAt = 0
      }
      errors.push(`${how}: ${err?.message ?? err}`)
    }
  }
  throw new Error(`network failed for ${target.origin}${target.pathname} (${errors.join(' | ')})`)
}

export async function request(url, options = {}) {
  const res = await requestRaw(url, options)
  if (res.status < 200 || res.status >= 300) {
    const snippet = String(res.text ?? '').replace(/\s+/g, ' ').slice(0, 200)
    throw new Error(`upstream ${res.status} for ${new URL(url).origin}${new URL(url).pathname}${snippet ? ` — ${snippet}` : ''}`)
  }
  return res.text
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
