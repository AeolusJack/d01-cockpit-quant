/**
 * Shared vocabulary for model activation: control modes and the live-trading
 * gate. Kept dependency-free so both the read-only catalog and the activation
 * orchestrator can import it without pulling in config/session state.
 */

/** Arbitration modes owned by task-46 (classic × model control). We only write the
 *  configured value; the arbitration logic itself lives in quant/yuanxi/decision. */
export const CONTROL_MODES = Object.freeze([
  'classic_only',
  'model_only',
  'model_primary',
  'model_primary_classic_aux',
  'classic_primary_model_aux',
  'blend',
  'shadow_model',
  'shadow_classic',
])

export const DEFAULT_CONTROL_MODE = 'model_primary'

export function isValidControlMode(value) {
  return typeof value === 'string' && CONTROL_MODES.includes(value)
}

/**
 * Explicit control mode stored in task-46 config (`yuanxi.controlMode` flat or
 * `yuanxi.control.mode` object). Returns null when legacy/unset — the caller
 * decides whether to apply the activation default (`model_primary`).
 */
export function controlModeOf(config) {
  const yx = config?.yuanxi ?? {}
  const flat = typeof yx.controlMode === 'string' ? yx.controlMode.trim() : ''
  const nested = yx.control && typeof yx.control === 'object' && typeof yx.control.mode === 'string' ? yx.control.mode.trim() : ''
  const raw = flat || nested
  return raw && isValidControlMode(raw) ? raw : null
}

/** Mode that would be written when activation is called without controlMode. */
export function effectiveControlMode(config) {
  return controlModeOf(config) ?? DEFAULT_CONTROL_MODE
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== ''
}

/**
 * Is real-money trading armed? Mirrors the D-01 execution gate:
 *   trading.mode === 'live' && trading.liveEnabled === true && venue keys present
 *   && the venue is NOT a simulated/testnet environment.
 *
 * For target=live activation the mode check is skipped (we are about to set it),
 * but liveEnabled + keys + real (non-simulated) environment are mandatory.
 * For `armed` (what the current configuration is actually doing) all four hold.
 */
export function liveTradingReadiness(config = {}, env = process.env) {
  const trading = config?.trading ?? {}
  const venue = trading.venue === 'binance' ? 'binance' : 'okx'
  const liveEnabled = trading.liveEnabled === true
  const mode = trading.mode === 'live' ? 'live' : 'paper'
  const reasons = []
  let keysReady = false
  let simulated = true

  if (venue === 'okx') {
    const okx = trading.okx ?? {}
    const key = env?.D01_OKX_KEY || okx.apiKey || ''
    const secret = env?.D01_OKX_SECRET || okx.apiSecret || ''
    const passphrase = env?.D01_OKX_PASSPHRASE || okx.passphrase || ''
    const missing = []
    if (!nonEmpty(key)) missing.push('apiKey')
    if (!nonEmpty(secret)) missing.push('apiSecret')
    if (!nonEmpty(passphrase)) missing.push('passphrase')
    keysReady = missing.length === 0
    simulated = okx.simulated !== false
    if (!liveEnabled) reasons.push('逐笔实盘未启用：请先在「设置 → 交易与模型 → 实盘开关（liveEnabled）」开启 liveEnabled（本接口不会替你打开实盘开关）')
    if (!keysReady) reasons.push(`OKX 实盘 API key 不完整（缺少 ${missing.join(' / ')}）`)
    if (simulated) reasons.push('OKX 仍为模拟盘环境（trading.okx.simulated !== false）；实盘切换要求 simulated=false')
  } else {
    const key = env?.D01_BINANCE_KEY || env?.MARKET_RADAR_BINANCE_KEY || trading.apiKey || ''
    const secret = env?.D01_BINANCE_SECRET || env?.MARKET_RADAR_BINANCE_SECRET || trading.apiSecret || ''
    keysReady = nonEmpty(key) && nonEmpty(secret)
    simulated = trading.testnet !== false
    if (!liveEnabled) reasons.push('逐笔实盘未启用：请先在「设置 → 交易与模型 → 实盘开关（liveEnabled）」开启 liveEnabled（本接口不会替你打开实盘开关）')
    if (!keysReady) reasons.push('Binance 实盘 API key 不完整（缺少 apiKey / apiSecret）')
    if (simulated) reasons.push('Binance 仍为测试网（trading.testnet !== false）；实盘切换要求 testnet=false')
  }
  const armed = mode === 'live' && reasons.length === 0
  return {
    ok: reasons.length === 0,
    armed,
    venue,
    liveEnabled,
    mode,
    keysReady,
    simulated,
    reasons,
  }
}

/** Suggested human-readable label for a control mode (used in API docs / responses). */
export const CONTROL_MODE_NOTES = Object.freeze({
  classic_only: '经典为主，模型仅观察',
  model_only: '覆盖标的只用模型，不回退经典',
  model_primary: '模型为主，模型无有效信号时按 modelPrimaryFallback 回退',
  model_primary_classic_aux: '模型为主，经典仅作加成/否决辅助',
  classic_primary_model_aux: '经典为主，模型仅作加成/否决辅助',
  blend: '经典与模型按权重融合',
  shadow_model: '经典执行、模型观察',
  shadow_classic: '模型执行、经典观察',
})

export const TARGETS = Object.freeze(['paper', 'live'])

export function normalizeTarget(value) {
  const raw = String(value ?? '').trim().toLowerCase()
  return TARGETS.includes(raw) ? raw : null
}
