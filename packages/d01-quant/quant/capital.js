/**
 * Capital: how much this run is allowed to risk.
 *
 * The old model always started the paper book at a hard-coded 100,000 U, so
 * "风险 1%" meant 1,000 U on an account that might hold 7 U. That is how a
 * paper book can look brave while the real account cannot fill a single lot.
 *
 * Now the number comes from one of two places:
 * - manual: the operator types the bankroll (default, works offline);
 * - venue:  we read the wallet from the exchange the orders actually go to,
 *           and size off that. `useFraction` is the share of the wallet we are
 *           willing to treat as this run's bankroll (a 7 U account with 0.5
 *           means 3.5 U of risk capital, not 7).
 *
 * Reading the venue needs keys; without them we fall back to manual and say so
 * in `note` instead of silently inventing a number.
 */

import { loadConfig } from './config.js'
import { balance as okxBalance } from './venue-okx.js'

const CACHE_MS = 60000
let cached = { at: 0, value: null }

function capitalOf(config) {
  const raw = config?.capital ?? {}
  return {
    source: raw.source === 'venue' ? 'venue' : 'manual',
    venue: raw.venue === 'binance' ? 'binance' : 'okx',
    manualUsd: Number(raw.manualUsd) > 0 ? Number(raw.manualUsd) : 100000,
    useFraction: Math.min(1, Math.max(0.05, Number(raw.useFraction ?? 1) || 1)),
  }
}

/** Wallet reading, cached for a minute so the panel can poll it cheaply. */
export async function venueCapital({ force = false } = {}) {
  if (!force && cached.value && Date.now() - cached.at < CACHE_MS) return cached.value
  const config = loadConfig()
  const capital = capitalOf(config)
  const keys = config?.trading?.[capital.venue] ?? {}
  let value
  if (capital.venue === 'binance') {
    value = { venue: 'binance', ok: false, error: '币安账户读取还没有接入，请先用手动本金或 OKX' }
  } else if (!(keys.apiKey && keys.apiSecret && keys.passphrase)) {
    value = { venue: 'okx', ok: false, error: '没有配置 OKX 密钥，读不到账户权益' }
  } else {
    try {
      const wallet = await okxBalance()
      value = {
        venue: 'okx',
        ok: true,
        total: Number(wallet?.balance ?? 0),
        available: Number(wallet?.available ?? 0),
        unrealised: Number(wallet?.unrealised ?? 0),
        currency: wallet?.currency ?? 'USDT',
        simulated: Boolean(keys.simulated),
        at: Date.now(),
      }
    } catch (error) {
      value = { venue: 'okx', ok: false, error: String(error?.message ?? error) }
    }
  }
  cached = { at: Date.now(), value }
  return value
}

/** The bankroll one run should size against, plus why. */
export async function capitalPlan({ force = false } = {}) {
  const config = loadConfig()
  const capital = capitalOf(config)
  if (capital.source !== 'venue') {
    return {
      source: 'manual',
      equity: Number(capital.manualUsd.toFixed(2)),
      fraction: 1,
      venue: null,
      note: '手动本金',
    }
  }
  const wallet = await venueCapital({ force })
  if (!wallet?.ok) {
    return {
      source: 'manual-fallback',
      equity: Number(capital.manualUsd.toFixed(2)),
      fraction: 1,
      venue: wallet,
      note: `交易所权益读不到，退回手动本金（${wallet?.error ?? '原因未知'}）`,
    }
  }
  const equity = Number((wallet.total * capital.useFraction).toFixed(2))
  // 账户很小也照实说：小于 1 U 当作没有钱可分配，退回手动本金（并给出原因）。
  if (!(equity >= 1)) {
    return {
      source: 'manual-fallback',
      equity: Number(capital.manualUsd.toFixed(2)),
      fraction: 1,
      venue: wallet,
      note: `交易所权益 ${wallet.total} U 太小，按手动本金起步`,
    }
  }
  return {
    source: 'venue',
    equity,
    fraction: capital.useFraction,
    venue: wallet,
    note: `交易所权益 ${wallet.total} U × ${Math.round(capital.useFraction * 100)}%`,
  }
}

/** Forget the cached wallet (after a key change, or the panel's refresh button). */
export function forgetCapital() {
  cached = { at: 0, value: null }
}
