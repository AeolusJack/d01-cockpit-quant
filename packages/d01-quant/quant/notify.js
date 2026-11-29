/**
 * Out-of-band notifications.
 *
 * A stop-loss nobody hears about is just a surprise later, so every close that
 * matters can be pushed to WeChat (企业微信群机器人 / Server酱 / PushPlus) or to a
 * generic webhook, Bark or Telegram.
 *
 * Two rules that matter more than the feature itself:
 * 1. Notification failure must never affect trading — every send is fire-and-forget
 *    and its error is swallowed into the return value.
 * 2. No flooding: the same key + kind is sent at most once per `quietMs`
 *    (default 90s), so a burst of stops does not turn into twenty pushes.
 */
import { request } from '../net.js'
import { loadConfig } from './config.js'
import { describeIm, imAvailable, sendIm } from './im-channel.js'

export const CHANNEL_TYPES = ['im', 'wecom', 'serverchan', 'pushplus', 'bark', 'telegram', 'webhook']
export const NOTIFY_KINDS = ['stop-loss', 'take-profit', 'trail', 'session-stop', 'deadline-warning']

export const NOTIFY_DEFAULTS = {
  enabled: false,
  preferIm: true,
  on: ['stop-loss', 'take-profit', 'session-stop', 'deadline-warning'],
  quietMs: 90000,
  timeoutMs: 8000,
  channels: [],
}

const sent = new Map()

/** reason written by paper.js → which notification class it belongs to. */
export function kindOf(reason) {
  const value = String(reason ?? '')
  if (value.startsWith('stop-trail') || value.startsWith('stop-breakeven')) return 'trail'
  if (value.startsWith('stop')) return 'stop-loss'
  if (value === 'target') return 'take-profit'
  if (value.startsWith('session-stop')) return 'session-stop'
  return null
}

function notifyConfig(config = loadConfig()) {
  return { ...NOTIFY_DEFAULTS, ...(config.notify ?? {}) }
}

function url(channel, title, body) {
  const key = String(channel.key ?? '').trim()
  const target = String(channel.url ?? '').trim()
  const text = `${title}\n${body}`
  switch (channel.type) {
    case 'wecom':
      return target
        ? { url: target, body: JSON.stringify({ msgtype: 'text', text: { content: text } }) }
        : null
    case 'serverchan':
      return key
        ? {
          url: `https://sctapi.ftqq.com/${encodeURIComponent(key)}.send`,
          body: new URLSearchParams({ title, desp: body.replace(/\n/g, '\n\n') }).toString(),
          form: true,
        }
        : null
    case 'pushplus':
      return key
        ? {
          url: 'https://www.pushplus.plus/send',
          body: JSON.stringify({ token: key, title, content: body.replace(/\n/g, '<br/>'), template: 'html' }),
        }
        : null
    case 'bark':
      return key
        ? {
          url: `https://api.day.app/${encodeURIComponent(key)}/${encodeURIComponent(title)}/${encodeURIComponent(body)}`,
          body: null,
        }
        : null
    case 'telegram':
      return key && channel.chat
        ? {
          url: `https://api.telegram.org/bot${encodeURIComponent(key)}/sendMessage`,
          body: JSON.stringify({ chat_id: channel.chat, text }),
        }
        : null
    case 'webhook':
      return target
        ? { url: target, body: JSON.stringify({ title, body, text, at: Date.now() }) }
        : null
    default:
      return null
  }
}

/**
 * 企业微信 / Server酱 这类网关即使失败也回 HTTP 200，错误码在 body 里，
 * 所以必须读回执，不能把 200 当成发送成功。
 */
function repliedOk(text) {
  const raw = String(text ?? '').trim()
  if (!raw || raw[0] !== '{') return true
  try {
    const data = JSON.parse(raw)
    const code = data.errcode ?? data.code ?? data.status ?? 0
    if (Number(code) !== 0) return { ok: false, error: `${data.errcode ?? data.code} ${data.errmsg ?? data.message ?? ''}`.trim() }
    return true
  } catch {
    return true
  }
}

async function post(channel, title, body, config) {
  if (channel.type === 'im') {
    const out = await sendIm({ text: `${title}\n${body}`, targetId: channel.targetId ?? null, format: 'plain' })
    return out.sent
      ? { id: channel.id, type: 'im', ok: true, target: out.target?.label ?? null, shape: out.shape ?? null }
      : { id: channel.id, type: 'im', ok: false, error: out.reason, failures: out.failures ?? null }
  }
  const built = url(channel, title, body)
  if (!built) return { id: channel.id, type: channel.type, ok: false, error: '缺少 webhook 地址或密钥' }
  const headers = built.form
    ? { 'Content-Type': 'application/x-www-form-urlencoded' }
    : built.body
      ? { 'Content-Type': 'application/json' }
      : {}
  try {
    const text = await request(built.url, {
      method: 'POST',
      headers,
      body: built.body ?? undefined,
      timeout: Number(config.timeoutMs ?? 8000),
      useProxy: true,
    })
    const verdict = repliedOk(text)
    if (verdict !== true) {
      return { id: channel.id, type: channel.type, ok: false, error: verdict.error, reply: String(text ?? '').slice(0, 160) }
    }
    return { id: channel.id, type: channel.type, ok: true, reply: String(text ?? '').slice(0, 160) }
  } catch (error) {
    return { id: channel.id, type: channel.type, ok: false, error: String(error?.message ?? error) }
  }
}

/**
 * Send one notification to every enabled channel.
 * Returns immediately with a summary; never throws.
 */
export async function notify({ title, body, kind = null, key = null, config = loadConfig() } = {}) {
  const settings = notifyConfig(config)
  if (!settings.enabled) return { ok: false, skipped: 'disabled', sent: [] }
  if (kind && Array.isArray(settings.on) && settings.on.length && !settings.on.includes(kind)) {
    return { ok: false, skipped: `kind ${kind} not subscribed`, sent: [] }
  }
  const channels = (settings.channels ?? []).filter(channel => channel && channel.enabled !== false && CHANNEL_TYPES.includes(channel.type))
  if (settings.preferIm !== false && imAvailable() && !channels.some(channel => channel.type === 'im')) {
    channels.push({ id: 'im-auto', type: 'im', enabled: true, targetId: settings.imTargetId ?? null })
  }
  if (!channels.length) return { ok: false, skipped: 'no channel', sent: [] }
  const dedupe = `${kind ?? 'note'}:${key ?? title}`
  const now = Date.now()
  const last = sent.get(dedupe) ?? 0
  if (now - last < Number(settings.quietMs ?? 90000)) {
    return { ok: false, skipped: 'quiet window', sent: [] }
  }
  sent.set(dedupe, now)
  const results = await Promise.all(channels.map(channel => post(channel, title, body, settings)))
  return { ok: results.some(item => item.ok), sent: results }
}

/** Explicit test from the panel: bypasses the subscribe list, keeps the quiet window out of the way. */
export async function testNotify({ channelId = null, config = loadConfig() } = {}) {
  const settings = notifyConfig(config)
  const channels = (settings.channels ?? []).filter(channel => Boolean(channel))
    .filter(channel => (channelId ? channel.id === channelId : true))
  if (!channelId && settings.preferIm !== false && imAvailable() && !channels.some(channel => channel.type === 'im')) {
    channels.push({ id: 'im-auto', type: 'im', enabled: true, targetId: settings.imTargetId ?? null })
  }
  if (!channels.length) return { ok: false, error: '还没有配置通知渠道', sent: [] }
  const at = new Date().toLocaleString('zh-CN', { hour12: false })
  const results = await Promise.all(channels.map(channel => post(channel, 'D-01 通知测试', `这是一条测试消息 · ${at}`, settings)))
  return { ok: results.some(item => item.ok), sent: results }
}

/** Sanitised view for the panel: never echo a secret back in full. */
export function publicNotify(config = loadConfig()) {
  const settings = notifyConfig(config)
  const mask = value => (value ? `${String(value).slice(0, 3)}••••${String(value).slice(-3)}` : null)
  /**
   * webhook 的秘密可能在查询串里（企业微信 key=），也可能直接是路径段
   * （Bark 的 /<device-key>/），所以两处都要盖掉，否则面板会把它抄回去。
   */
  const maskUrl = value => {
    if (!value) return null
    try {
      const parsed = new URL(String(value))
      const segments = parsed.pathname.split('/').map(segment => (
        segment.length >= 16 && /^[A-Za-z0-9_-]+$/.test(segment) ? '••••' : segment
      ))
      for (const key of parsed.searchParams.keys()) parsed.searchParams.set(key, '••••')
      return `${parsed.origin}${segments.join('/')}${decodeURIComponent(parsed.search)}`
    } catch {
      return String(value).slice(0, 24) + '••••'
    }
  }
  return {
    ...settings,
    channels: (settings.channels ?? []).map(channel => ({
      ...channel,
      key: null,
      keyMask: mask(channel.key),
      hasKey: Boolean(channel.key),
      url: maskUrl(channel.url),
    })),
  }
}

/** What the panel shows next to the notify settings: is the IM bot usable? */
export async function imStatus() {
  return describeIm()
}
