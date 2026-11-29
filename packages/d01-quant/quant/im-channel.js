/**
 * Bridge to `@xmanrui/dsh-im` (the IM robot plugin).
 *
 * When that plugin is installed and the operator has bound WeChat / Feishu /
 * Telegram targets, D-01 can push its notifications through the bot the operator
 * already reads, instead of asking them to configure yet another webhook. When
 * it is not installed, or the send fails, callers fall back to the plain
 * channels in `notify.js` — this module never throws and always answers with a
 * verdict.
 *
 * The companion plugin publishes its service as `dshIm`:
 *
 *   ctx.get('dshIm') -> {
 *     send(botId, targetId, text, options?) ...
 *     listTargets() -> { targets: [...] }
 *     listBots() -> [...]
 *   }
 *
 * The exact call shape of `send` is not documented for third parties, so the
 * shapes are probed in order and the first one that works is remembered for the
 * rest of the process.
 */
let runtime = null
let sendShape = null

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

function normaliseTarget(raw) {
  if (!raw || typeof raw !== 'object') return null
  const botId = raw.botId ?? raw.botID ?? raw.bot?.id ?? raw.bot?.botId ?? null
  const targetId = raw.targetId ?? raw.targetID ?? raw.id ?? null
  if (!botId || !targetId) return null
  return {
    botId: String(botId),
    targetId: String(targetId),
    label: raw.label ?? raw.name ?? raw.title ?? String(targetId),
    platform: raw.platform ?? raw.channel ?? raw.kind ?? raw.bot?.platform ?? null,
    sessionSync: raw.sessionSync ?? null,
  }
}

export async function describeIm() {
  const svc = service()
  if (!svc) return { available: false, targets: [], bots: [] }
  let targets = []
  let bots = []
  let error = null
  try {
    const list = typeof svc.listTargets === 'function' ? await svc.listTargets() : []
    targets = (Array.isArray(list) ? list : list?.targets ?? []).map(normaliseTarget).filter(Boolean)
  } catch (issue) {
    error = String(issue?.message ?? issue)
  }
  try {
    const list = typeof svc.listBots === 'function' ? await svc.listBots() : []
    bots = (Array.isArray(list) ? list : list?.bots ?? []).map(bot => ({
      id: String(bot?.id ?? bot?.botId ?? ''),
      label: bot?.label ?? bot?.name ?? bot?.platform ?? String(bot?.id ?? ''),
      platform: bot?.platform ?? null,
      running: bot?.running ?? bot?.status ?? null,
    })).filter(bot => bot.id)
  } catch { /* bots are nice to have only */ }
  return { available: true, targets, bots, error }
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
  const info = await describeIm()
  const targets = info.targets ?? []
  if (!targets.length) return { sent: false, reason: 'im-no-target', targets: [] }
  const target = (targetId && targets.find(item => item.targetId === targetId)) || targets[0]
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
