/**
 * Optional LLM overlay: one call every N minutes turns the quant picture into a
 * small, bounded adjustment. It can never size a position or place an order —
 * it only nudges the combiner score and may veto instruments.
 *
 * Provider: any OpenAI-compatible `/chat/completions` endpoint (DeepSeek by
 * default). No key → the layer stays off and the engine runs pure quant.
 */
import { request as netRequest } from '../net.js'
import { loadConfig } from './config.js'

const SYSTEM = [
  '你是一名资深加密与美股合约交易员，负责给一套规则型量化系统做二次判断。',
  '你会收到当前行情快照：每个标的的阶段判定、量化净分、方向、RSI、ATR%、资金费率。',
  '你的任务只有三件事，且必须克制：',
  '1) 给出整体偏好 bias：risk-on / neutral / risk-off；',
  '2) 对个别标的给出 adjust（−1..1 之间的小幅修正，正数偏多、负数偏空），没把握就不要给；',
  '3) 对明显不该碰的标的给出 veto 列表（例如流动性差、处于极端事件中、与整体方向冲突）。',
  '不要解释过程，不要给出仓位大小或价格目标。',
  '只输出 JSON：{"bias":"neutral","adjust":{"BTCUSDT":0.1},"veto":[],"note":"一句中文，40 字内"}',
].join('\n')

function brief(instruments, summary, risk) {
  return {
    at: new Date().toISOString(),
    account: {
      equity: summary?.equity ?? null,
      pnlPct: summary?.pnlPct ?? null,
      openPositions: (summary?.openPositions ?? []).map(position => ({
        key: position.key,
        side: position.side,
        unrealised: position.unrealised,
        qty: position.qty,
        entry: position.entry,
      })),
    },
    risk: risk ? { group: risk.group, action: risk.action, triggers: risk.triggers.map(item => item.id) } : null,
    market: instruments.map(item => ({
      key: item.key,
      name: item.label,
      price: item.price,
      pct24: item.pct24,
      regime: item.regime?.id ?? null,
      regimeConfidence: item.regime?.confidence ?? null,
      quantNet: item.signal?.net ?? null,
      quantSide: item.signal?.direction ?? null,
      rsi: item.features?.rsi ?? null,
      adx: item.features?.adx ?? null,
      atrPct: item.features?.atrPct ?? null,
      fundingApr: item.extras?.fundingApr ?? null,
      premiumBps: item.extras?.premiumBps ?? null,
    })),
  }
}

export function llmReady(config = loadConfig()) {
  return Boolean(config.llm?.enabled && config.llm?.apiKey && config.llm?.baseUrl)
}

export function llmDue(state, intervalMin) {
  const minutes = Math.max(1, Number(intervalMin) || 10)
  if (!state.lastAt) return true
  return Date.now() - state.lastAt >= minutes * 60000
}

function clampAdjust(map, maxTweak) {
  const out = {}
  for (const [key, value] of Object.entries(map ?? {})) {
    const parsed = Number(value)
    if (!Number.isFinite(parsed)) continue
    out[key] = Number(Math.max(-maxTweak, Math.min(maxTweak, parsed)).toFixed(3))
  }
  return out
}

function parseJson(text) {
  const raw = String(text ?? '').trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型没有返回 JSON')
  return JSON.parse(raw.slice(start, end + 1))
}

/**
 * Ask the model for one bounded adjustment.
 * Never throws: on failure the caller keeps running the pure quant signal.
 */
export async function decide({ instruments, summary, risk, config = loadConfig() } = {}) {
  const startedAt = Date.now()
  if (!llmReady(config)) return { ok: false, error: '未启用或缺少密钥', latencyMs: 0 }
  const maxTweak = Number(config.llm.maxTweak ?? 0.3)
  const body = JSON.stringify({
    model: config.llm.model || 'deepseek-chat',
    temperature: 0.2,
    max_tokens: 500,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: JSON.stringify(brief(instruments, summary, risk)) },
    ],
  })
  try {
    const text = await netRequest(`${String(config.llm.baseUrl).replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.llm.apiKey}`,
      },
      body,
      timeout: Number(config.llm.timeoutMs ?? 25000),
      useProxy: true,
    })
    const payload = JSON.parse(String(text))
    const content = payload?.choices?.[0]?.message?.content ?? ''
    const parsed = parseJson(content)
    const bias = ['risk-on', 'neutral', 'risk-off'].includes(parsed.bias) ? parsed.bias : 'neutral'
    return {
      ok: true,
      at: Date.now(),
      latencyMs: Date.now() - startedAt,
      model: payload?.model ?? config.llm.model,
      bias,
      adjust: clampAdjust(parsed.adjust, maxTweak),
      veto: Array.isArray(parsed.veto) ? parsed.veto.filter(item => typeof item === 'string').slice(0, 8) : [],
      note: typeof parsed.note === 'string' ? parsed.note.slice(0, 120) : null,
      usage: payload?.usage ?? null,
    }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error), latencyMs: Date.now() - startedAt }
  }
}
