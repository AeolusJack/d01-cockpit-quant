import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')

test('RunCard live equity uses the same /live/account source as the live account card; inherited/open counts are explicit', () => {
  assert.match(client, /function RunCard\(\{ state, t \}\)/)
  // RunCard fetches /live/account and prefers its equity/open positions in live mode.
  const runStart = client.indexOf('function RunCard({ state, t })')
  const runEnd = client.indexOf('function BrainCard', runStart)
  const run = client.slice(runStart, runEnd > 0 ? runEnd : runStart + 30000)
  assert.match(run, /readJson\(`\$\{API\}\/live\/account`\)/)
  assert.match(run, /setLiveAcct/)
  assert.match(run, /Number\.isFinite\(Number\(liveAcct\?\.equity\)\)/)
  assert.match(run, /Array\.isArray\(liveAcct\?\.positions\)/)
  assert.match(run, /交易所权益 · 与实盘账户一致/)
  assert.match(run, /const changePct = liveAccount \? runPct :/)
  assert.match(run, /liveAccount \? liveProgressToProfit :/)
  assert.match(run, /liveAccount \? liveProgressToLoss :/)
})

test('LimitStatusPanel tells the current caps, binding blockers and exactly what dial to raise (or close/hedge) to release', () => {
  assert.match(client, /function LimitStatusPanel\(\{ state \}\)/)
  assert.match(client, /'data-limits': 'true'/)
  assert.match(client, /'data-limit-blockers': 'true'/)
  assert.match(client, /'data-limit-blocker': bl\.id/)
  assert.match(client, /当前同向新开被 \$\{blockers\.length\} 项限制拦住/)
  assert.match(client, /要放开：/)
  assert.match(client, /对应拨盘：\$\{bl\.param\}（建议 ≥\$\{bl\.suggested\}）/)
  assert.match(client, /为什么还是 \$\{posCount\} 笔/)
  assert.match(client, /本轮新开 \$\{opens\} 笔、继承上一轮 \$\{inherited\} 笔/)
  assert.match(client, /对冲相关拨盘是 hedgeBoostPct/)
  for (const id of ['balance_net_exposure', 'balance_side_share', 'market_quota_', 'maxPositions', 'maxHeatPct', 'maxSameSide', 'maxPerMarket']) assert.ok(client.includes(id), `missing blocker ${id}`)
  for (const param of ['risk.maxPositions', 'risk.maxHeatPct', 'balance.maxNetExposurePct', 'balance.maxSideSharePct']) assert.ok(client.includes(param), `missing param ${param}`)
  assert.match(client, /`balance\.\$\{mk\}MaxSharePct`/)
  assert.match(client, /h\(RunCard, \{ state, t \}\),\s*h\(LimitStatusPanel, \{ state \}\)/)
  assert.match(client, /当前“同向新开”被上面限制拦住；反向（对冲）新开不拦/)
})
