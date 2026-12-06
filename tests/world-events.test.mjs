import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.D01_STATE_DIR = mkdtempSync(join(tmpdir(), 'd01-events-'))
const { saveEvent, listEvents, eventTensions, eventView, removeEvent, extractNewsEvents, confirmEvents, eventBias } = await import('../packages/d01-quant/quant/world/events.js')

test('event requires actor, action and at least one asset', () => {
  assert.throws(() => saveEvent({ actor: '美联储', action: '降息' }), /标的/)
})

test('short shock plus long bull reads as manufactured panic', () => {
  const short = saveEvent({ layer: 'policy', horizon: 'intraday', actor: '美联储', action: '鹰派讲话', assets: ['BTC'], direction: 'bearish', probability: 0.9, confirmed: true })
  saveEvent({ layer: 'liquidity', horizon: '6-12m', actor: '美联储', action: '降息周期', assets: ['BTC'], direction: 'bullish', probability: 0.8, confirmed: true })
  const row = eventTensions().find(item => item.asset === 'BTC')
  assert.equal(row.divergence, '制造恐慌洗盘')
  assert.ok(row.horizons.intraday < 0)
  assert.ok(row.horizons['6-12m'] > 0)
  removeEvent(short.id)
  assert.equal(listEvents().length, 1)
})

test('event view counts only confirmed into tensions', () => {
  saveEvent({ layer: 'company', horizon: '1-3m', actor: '某公司', action: '回购', assets: ['NVDA'], direction: 'bullish', probability: 0.6, confirmed: false })
  const view = eventView()
  assert.equal(view.total, 2)
  assert.equal(view.confirmed, 1)
  assert.ok(view.explanation.includes('价格是目标'))
})


test('news extraction auto-confirms, tags and dedupes an event', () => {
  const first = extractNewsEvents([{ title: '英伟达宣布 500 亿美元回购计划', content: '公司批准回购，利好半导体。', source: 'jin10', at: '2026-12-06T10:00:00+08:00' }], { limit: 5 })
  assert.equal(first.created, 1)
  const item = first.items[0]
  assert.equal(item.actor, '英伟达')
  assert.equal(item.confirmed, true)
  assert.equal(item.confirmedBy, 'auto:rule')
  assert.ok(item.tags.includes('自动'))
  assert.ok(eventBias('NVDAUSDT').score > 0)
  const confirmed = confirmEvents([item.id])
  assert.equal(confirmed.confirmed, 0)
  const second = extractNewsEvents([{ title: '英伟达宣布 500 亿美元回购计划', content: '公司批准回购，利好半导体。', source: 'jin10', at: '2026-12-06T10:00:00+08:00' }], { limit: 5 })
  assert.equal(second.created, 0)
  removeEvent(item.id)
})
