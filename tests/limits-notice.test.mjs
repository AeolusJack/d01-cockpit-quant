import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const client = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')
const index = readFileSync(new URL('../packages/d01-quant/index.js', import.meta.url), 'utf8')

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
  assert.match(client, /const whyHead = posCount === 0 \? '为什么现在 0 笔（还没新开）' : `为什么还是 \$\{posCount\} 笔`/)
  assert.match(client, /本轮新开 \$\{opens\} 笔、继承上一轮 \$\{inherited\} 笔/)
  assert.match(client, /对冲相关拨盘是 hedgeBoostPct/)
  for (const id of ['balance_net_exposure', 'balance_side_share', 'market_quota_', 'maxPositions', 'maxHeatPct', 'maxSameSide', 'maxPerMarket']) assert.ok(client.includes(id), `missing blocker ${id}`)
  for (const param of ['risk.maxPositions', 'risk.maxHeatPct', 'balance.maxNetExposurePct', 'balance.maxSideSharePct']) assert.ok(client.includes(param), `missing param ${param}`)
  assert.match(client, /`balance\.\$\{mk\}MaxSharePct`/)
  assert.match(client, /h\(RunCard, \{ state, t \}\),\s*h\(LimitStatusPanel, \{ state \}\)/)
  assert.match(client, /当前“同向新开”被上面限制拦住；反向（对冲）新开不拦/)
  assert.match(client, /当前没有触发最大限制，是否继续新开看信号与其它闸门/)
})

test('closed-all + restart: /playbook balance uses fresh exchange positions/equity, not the old 6-position snapshot; panel ignores stale balance and stops showing ghost limits', () => {
  // Backend: /playbook now queries live exchange account (okxBalance/okxPositions) for balance.
  assert.match(index, /const \[wallet, rows\] = info\.venue === 'okx'\s*\?\s*await Promise\.all\(\[okxBalance\(\), okxPositions\(\)\]\)/)
  assert.match(index, /liveNow = \{/)
  assert.match(index, /const openPositions = liveNow \? liveNow\.positions :/)
  assert.match(index, /const equityNow = liveNow && Number\.isFinite\(liveNow\.equity\)/)
  assert.match(index, /balanceSource: liveNow \? 'live' : 'snapshot'/)
  // Frontend: when live position count differs from balance.total → ignore stale balance, show syncing note.
  assert.match(client, /const balStale = Boolean\(balRaw && liveKnown && Number\(balRaw\.total \?\? -1\) !== livePos\.length\)/)
  assert.match(client, /const bal = balStale \? null : balRaw/)
  assert.match(client, /const posCount = liveKnown \? livePos\.length : positions\.length/)
  assert.match(client, /const heat = liveKnown && livePos\.length === 0 \? 0 : positions\.reduce/)
  assert.match(client, /'data-limits-stale': 'true'/)
  assert.match(client, /已忽略旧的多空\/市场配额拦截，不再显示幽灵限制/)
  // Direction diagnosis: distinguish model short/long/no-valid-forecast(flat) from balance/limits; 12h horizon & trend conflict.
  assert.match(client, /'data-direction': 'true'/)
  assert.match(client, /模型原始 \$\{validModels\}\/\$\{inst\.length\} 有效/)
  assert.match(client, /无有效 \$\{noForecast\}（空仓）/)
  assert.match(client, /no_valid_forecast/)
  assert.match(client, /阶段规则：trendUp→做多、trendDown→做空/)
  assert.match(client, /上升趋势不再显示做空，下降趋势显示做空/)
  assert.match(client, /模型原始与短线冲突/)
  assert.match(client, /趋势对齐后实际：多/)
  assert.match(client, /方向判定（阶段趋势对齐/)
  assert.match(client, /阶段趋势对齐/)
  assert.match(client, /净敞口\/单边均 ≥/)
})
