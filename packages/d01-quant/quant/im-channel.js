/**
 * Bridge to `@xmanrui/dsh-im` (the IM robot plugin).
 *
 * When that plugin is installed and the operator has bound WeChat / Feishu /
 * Telegram, D-01 can push its notifications through the bot the operator already
 * reads, instead of asking them to configure yet another webhook. When it is not
 * installed, has no bound bot, or the send fails, callers fall back to the plain
 * channels in `notify.js` — this module never throws and always answers with a
 * verdict.
 *
 * The companion plugin publishes its service as `dshIm`:
 *
 *   ctx.get('dshIm') -> {
 *     send(botId, targetId, text, options?) ...
 *     sendChecked(botId, targetId, text, options?) ...
 *     listBots() -> [{ botId, channel }]
 *     listTargets(botId) -> { botId, channel, targets: [...] }
 *     listSuggestions(botId) -> [...]        // bound conversations, ready to save
 *     createTarget(botId, { targetId, kind, route }) -> target
 *   }
 *
 * Proactive delivery needs a saved target: a stable `{ botId, targetId }` pair.
 * If the operator never created one we adopt the first bound conversation as a
 * target named `d01-alerts`, so the feature works out of the box; the operator
 * can rename or delete it from the IM plugin's own settings.
 */
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const TARGET_LABEL = 'd01-alerts'
const TARGET_NAME = 'D-01 通知'
let runtime = null
let sendShape = null
let cachedTarget = null
let cachedAt = 0
const CACHE_MS = 60000

export function bindIm(ctx) {
  if (ctx) runtime = ctx
}

function service() {
  try {
    const svc = runtime?.get?.('dshIm')
    if (svc && typeof svc.send === 'function') return svc
  } catch { /* not installed, or still booting */ }
  return null
}

export function imAvailable() {
  return Boolean(service())
}

async function bots(svc) {
  try {
    const list = await svc.listBots()
    const rows = Array.isArray(list) ? list : list?.bots ?? []
    return rows.map(row => ({
      botId: String(row?.botId ?? row?.id ?? ''),
      channel: row?.channel ?? row?.platform ?? null,
    })).filter(row => row.botId)
  } catch {
    return []
  }
}

const problems = []
function note(where, issue) {
  const text = `${where}: ${String(issue?.message ?? issue)}`
  problems.push(text)
  if (problems.length > 12) problems.shift()
}

async function targetsOf(svc, botId) {
  try {
    const out = await svc.listTargets(botId)
    const rows = Array.isArray(out) ? out : out?.targets ?? []
    return rows.map(row => ({
      botId: String(row?.botId ?? botId),
      targetId: String(row?.targetId ?? ''),
      label: row?.label ?? row?.name ?? row?.kind ?? String(row?.targetId ?? ''),
      kind: row?.kind ?? null,
      route: row?.route ?? null,
      sessionSync: row?.sessionSync ?? null,
      created: false,
    })).filter(row => row.targetId)
  } catch (issue) {
    note(`listTargets(${botId})`, issue)
    return []
  }
}

async function suggestionsOf(svc, botId) {
  try {
    const out = await svc.listSuggestions(botId)
    const rows = Array.isArray(out) ? out : out?.suggestions ?? []
    return rows.filter(row => row && typeof row === 'object')
  } catch (issue) {
    note(`listSuggestions(${botId})`, issue)
    return []
  }
}

/**
 * The bound account's owner id. `dsh-im` never exposes the conversation list to
 * third parties, but the channel integrations do keep the owner id on disk, and
 * for WeChat that id is exactly `route.toUserId`.
 */
function ownerIdOf(botId) {
  const home = join(homedir(), '.dsh', 'integrations')
  const candidates = [
    join(home, 'dsh-weixin', 'config.json'),
    join(home, 'dsh-im', 'config.json'),
    join(home, 'dsh-feishu', 'config.json'),
  ]
  for (const file of candidates) {
    try {
      if (!existsSync(file)) continue
      const data = JSON.parse(readFileSync(file, 'utf8'))
      const accounts = Array.isArray(data?.accounts) ? data.accounts : []
      const hit = accounts.find(row => String(row?.botId ?? '') === botId)
      const owner = hit?.ownerUserId ?? hit?.ownerOpenId ?? hit?.ownerId ?? null
      if (owner) return { owner: String(owner), channel: hit?.channel ?? null, file }
    } catch (issue) {
      note(`ownerIdOf(${botId})`, issue)
    }
  }
  return null
}

async function adoptTarget(svc, botId, suggestion) {
  const draft = {
    targetId: TARGET_LABEL,
    name: TARGET_NAME,
    kind: suggestion.kind ?? 'user',
    route: suggestion.route ?? null,
  }
  if (!draft.route) return null
  try {
    const created = await svc.createTarget(botId, draft)
    return {
      botId,
      targetId: String(created?.targetId ?? draft.targetId),
      label: created?.label ?? draft.targetId,
      kind: draft.kind,
      route: draft.route,
      sessionSync: created?.sessionSync ?? null,
      created: true,
    }
  } catch (issue) {
    note(`createTarget(${botId})`, issue)
    return null
  }
}

/**
 * Resolve the target to send to. Bots with no saved target get one adopted from
 * their first bound conversation; the result is cached for a minute.
 */
export async function resolveTarget({ force = false } = {}) {
  const now = Date.now()
  if (!force && cachedTarget && now - cachedAt < CACHE_MS) return cachedTarget
  const svc = service()
  if (!svc) return { available: false, target: null, reason: 'im-unavailable', bots: [] }
  const rows = await bots(svc)
  for (const bot of rows) {
    const saved = await targetsOf(svc, bot.botId)
    if (saved.length) {
      cachedTarget = { available: true, target: saved[0], all: saved, reason: null, bots: rows }
      cachedAt = now
      return cachedTarget
    }
    const owner = ownerIdOf(bot.botId)
    if (owner) {
      const adopted = await adoptTarget(svc, bot.botId, {
        kind: 'user',
        route: owner.channel === 'feishu' ? { openId: owner.owner } : { toUserId: owner.owner },
      })
      if (adopted) {
        cachedTarget = { available: true, target: adopted, all: [adopted], reason: null, bots: rows }
        cachedAt = now
        return cachedTarget
      }
    }
    const suggestions = await suggestionsOf(svc, bot.botId)
    for (const suggestion of suggestions.slice(0, 4)) {
      const adopted = await adoptTarget(svc, bot.botId, suggestion)
      if (adopted) {
        cachedTarget = { available: true, target: adopted, all: [adopted], reason: null, bots: rows }
        cachedAt = now
        return cachedTarget
      }
    }
  }
  cachedTarget = { available: true, target: null, all: [], reason: rows.length ? 'im-no-target' : 'im-no-bot', bots: rows }
  cachedAt = now
  return cachedTarget
}

export async function describeIm() {
  const svc = service()
  if (!svc) return { available: false, targets: [], bots: [] }
  const resolved = await resolveTarget()
  return {
    available: true,
    targets: resolved.all ?? [],
    bots: resolved.bots ?? [],
    adopted: resolved.target?.created === true,
    reason: resolved.reason ?? null,
    problems: problems.slice(),
  }
}

async function attempt(shape, svc, target, text, format) {
  const options = { format }
  switch (shape) {
    case 'id-id-text':
      return svc.send(target.botId, target.targetId, text, options)
    case 'object-text':
      return svc.send({ botId: target.botId, targetId: target.targetId }, text, options)
    case 'object-only':
      return svc.send({ botId: target.botId, targetId: target.targetId, text, format })
    default:
      throw new Error(`unknown send shape ${shape}`)
  }
}

const SHAPES = ['id-id-text', 'object-text', 'object-only']

export async function sendIm({ text, targetId = null, format = 'plain' } = {}) {
  const svc = service()
  if (!svc) return { sent: false, reason: 'im-unavailable' }
  const body = String(text ?? '').trim()
  if (!body) return { sent: false, reason: 'empty-text' }
  const resolved = await resolveTarget()
  const all = resolved.all ?? []
  if (!all.length) return { sent: false, reason: resolved.reason ?? 'im-no-target' }
  const target = (targetId && all.find(item => item.targetId === targetId)) || all[0]
  const order = sendShape ? [sendShape, ...SHAPES.filter(shape => shape !== sendShape)] : SHAPES
  const failures = []
  for (const shape of order) {
    try {
      const receipt = await attempt(shape, svc, target, body, format)
      if (receipt && receipt.ok === false) {
        failures.push(`${shape}: ${receipt.error ?? receipt.reason ?? 'rejected'}`)
        continue
      }
      sendShape = shape
      return { sent: true, shape, target, receipt: receipt ?? null }
    } catch (issue) {
      failures.push(`${shape}: ${String(issue?.message ?? issue)}`)
    }
  }
  return { sent: false, reason: 'im-send-failed', target, failures }
}
