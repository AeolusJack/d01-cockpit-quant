/**
 * The rule library as the operator sees it: built-in rules + pluggable files.
 *
 * Two kinds of rule live side by side:
 *   built-in   shipped with the plugin, toggled and weighted through config
 *   pluggable  one .mjs file per rule under `<archive dir>/strategies/`
 *
 * The panel never edits code in place — it writes a whole file, imports it once to
 * prove it works, and rolls the file back if the import throws. That is the same
 * contract an AI assistant is asked to satisfy, so "ask the model for a rule,
 * paste it, see it vote" works end to end.
 */
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { catalog } from './strategies.js'
import { userStrategies, userStrategyDir } from './user.js'
import { loadConfig, saveConfig } from './config.js'

const SAFE_NAME = /^[a-z0-9][a-z0-9-_]{0,40}\.mjs$/

function tuning() {
  const config = loadConfig()
  return {
    disabled: Array.isArray(config.strategies?.disabled) ? config.strategies.disabled : [],
    weights: config.strategies?.weights && typeof config.strategies.weights === 'object' ? config.strategies.weights : {},
  }
}

/** Built-in + pluggable rules, with the operator's current tuning applied. */
export async function strategyLibrary() {
  const { disabled, weights } = tuning()
  const user = await userStrategies()
  const off = new Set(disabled)
  return {
    dir: userStrategyDir(),
    builtin: catalog().map(rule => ({
      ...rule,
      enabled: !off.has(rule.id),
      weight: Number.isFinite(Number(weights[rule.id])) ? Number(weights[rule.id]) : null,
      custom: false,
    })),
    custom: user.list.map(rule => ({
      id: rule.id,
      family: rule.family,
      name: rule.name,
      explain: rule.explain,
      weight: rule.weight,
      enabled: rule.enabled !== false && !off.has(rule.id),
      file: rule.file ?? null,
      custom: true,
    })),
    disabled: [...off],
    weights,
    errors: user.errors ?? [],
    files: user.files ?? 0,
  }
}

/** Turn one rule on or off. Works for built-in ids and pluggable ids alike. */
export function toggleStrategy(id, enabled) {
  const wanted = String(id ?? '').trim()
  if (!wanted) return { ok: false, error: 'id is required' }
  const { disabled } = tuning()
  const off = new Set(disabled.filter(item => item !== wanted))
  if (enabled === false) off.add(wanted)
  saveConfig({ strategies: { disabled: [...off] } })
  return { ok: true, id: wanted, enabled: enabled !== false, disabled: [...off] }
}

/**
 * Nudge a rule's trust. `weight` is a multiplier on top of the regime affinity:
 * 1 keeps the default, 0.5 halves its vote, 0 is the same as disabling it.
 */
export function setStrategyWeight(id, weight) {
  const wanted = String(id ?? '').trim()
  if (!wanted) return { ok: false, error: 'id is required' }
  const parsed = Number(weight)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) return { ok: false, error: 'weight must be between 0 and 2' }
  const { weights } = tuning()
  const next = { ...weights }
  if (Math.abs(parsed - 1) < 1e-9) delete next[wanted]
  else next[wanted] = Number(parsed.toFixed(3))
  saveConfig({ strategies: { weights: next } })
  return { ok: true, id: wanted, weights: next }
}

/** A commented skeleton the panel (or an AI assistant) can start from. */
export function strategyTemplate() {
  return `/**
 * 一条自定义规则。文件名随意（小写字母数字，.mjs 结尾），例如 my-pullback.mjs。
 * 保存后引擎在下一个 tick 就会用它投票，不需要重启。
 *
 * 可选导出：
 *   id        唯一标识，小写，建议和文件名一致
 *   name      { zh, en } 面板显示名
 *   explain   { zh, en } 一句话说明它在赚什么钱
 *   family    trend | breakout | reversion | shock | funding | event | custom
 *   weight    0..1，规则自己的可信度倍率（默认 1）
 *   affinity  { trendUp: 1, range: 0.3, ... } 覆盖该规则在各阶段的权重
 *   score(ctx) 返回 { direction, strength, reason }
 *     direction  1 做多 · -1 做空 · 0 没有观点
 *     strength   0..1 观点强度（会乘以权重后参与合成）
 *     reason     一句话写清为什么，面板和复盘中会显示
 *
 * ctx 里可以拿到：
 *   ctx.features   { price, rsi, adx, atr, atrPct, ema20, ema50, ret6, ret24, widthPctile, atrPctile }
 *   ctx.candles    最近 400 根 K 线，[时间, 开, 高, 低, 收, 量]
 *   ctx.regime     { id: trendUp|trendDown|range|squeeze|shock, tone }
 *   ctx.extras     { fundingApr, longRatio, premiumBps, pricePct }（仅合约）
 */
const clamp = (value, low, high) => Math.min(high, Math.max(low, value))

export default {
  id: 'my-pullback',
  name: { zh: '我的回踩', en: 'My pullback' },
  explain: { zh: '只在上升趋势里，回踩 20 日均线且 RSI 不过热时做多。', en: 'Buy the 20-EMA pullback inside an uptrend.' },
  family: 'custom',
  weight: 1,
  score(ctx) {
    const f = ctx.features
    if (ctx.regime.id !== 'trendUp') return { direction: 0, strength: 0.2, reason: 'noTrend' }
    const distance = (f.price - f.ema20) / (f.atr || f.price * 0.01)
    if (Math.abs(distance) > 0.6) return { direction: 0, strength: 0.25, reason: 'farFromEma' }
    if (f.rsi > 68) return { direction: 0, strength: 0.2, reason: 'tooHot' }
    return { direction: 1, strength: clamp(0.45 + (68 - f.rsi) / 60, 0.3, 0.85), reason: 'ema20Pullback' }
  },
}
`
}

/**
 * Write one rule file and prove it loads. On any failure the file is removed (or
 * the previous content restored), so a typo can never leave a half-written rule
 * behind for the next tick.
 */
export async function saveStrategyFile({ filename, code, overwrite = true } = {}) {
  const name = String(filename ?? '').trim().toLowerCase()
  if (!SAFE_NAME.test(name)) return { ok: false, error: 'filename must look like my-rule.mjs (lowercase, .mjs)' }
  const source = String(code ?? '')
  if (!/export\s+default/.test(source)) return { ok: false, error: 'code must contain `export default { … }`' }
  if (!/score\s*[:(]/.test(source)) return { ok: false, error: 'code must define a score(ctx) function' }
  const dir = userStrategyDir()
  const file = join(dir, name)
  const previous = existsSync(file) ? readFileSync(file, 'utf8') : null
  if (previous !== null && overwrite === false) return { ok: false, error: `${name} already exists` }
  try {
    writeFileSync(file, source)
  } catch (error) {
    return { ok: false, error: `cannot write ${name}: ${String(error?.message ?? error)}` }
  }
  try {
    const module = await import(`${pathToFileURL(file).href}?v=${Date.now()}`)
    const raw = module.default ?? module.strategy ?? module.strategies
    const list = Array.isArray(raw) ? raw : [raw]
    const valid = list.filter(item => item && item.id && typeof item.score === 'function')
    if (!valid.length) throw new Error('no rule with an id and a score() function was exported')
    return { ok: true, file: name, dir, ids: valid.map(item => String(item.id)) }
  } catch (error) {
    try {
      if (previous !== null) writeFileSync(file, previous)
      else unlinkSync(file)
    } catch {
      /* best effort */
    }
    return { ok: false, error: `load failed: ${String(error?.message ?? error)}` }
  }
}

/** Delete one rule file. */
export function removeStrategyFile(filename) {
  const name = String(filename ?? '').trim().toLowerCase()
  if (!SAFE_NAME.test(name)) return { ok: false, error: 'filename must look like my-rule.mjs' }
  const file = join(userStrategyDir(), name)
  if (!existsSync(file)) return { ok: false, error: `${name} not found` }
  try {
    unlinkSync(file)
    return { ok: true, file: name }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

/** Names currently on disk, for the panel's file list. */
export function strategyFiles() {
  const dir = userStrategyDir()
  try {
    return readdirSync(dir).filter(name => name.endsWith('.mjs') && !name.startsWith('_')).sort()
  } catch {
    return []
  }
}
