import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../packages/d01-quant/client.js', import.meta.url), 'utf8')

test('quant BasisPanel: model-owned direction label is defined (dirText regression)', () => {
  // Regression: switching to 决策依据 while world was loading threw
  // "dirText is not defined" for model-owned (yuanxi fullmarket) signals.
  assert.match(src, /const dirText = dir => dir === 'long' \? '做多' : dir === 'short' \? '做空' : dir === 'flat' \? '观望' : String\(dir \?\? '—'\)/)
  assert.match(src, /net = 模型方向\(\$\{dirText\(signal\.direction\)\}\)/)
  const defs = src.match(/const dirText\b/g) ?? []
  assert.equal(defs.length, 1, 'single dirText definition, no shadowing/duplicate')
})

test('quant views: each tab is wrapped in its own ViewErrorBoundary keyed by view, so one tab cannot crash the global panel', () => {
  assert.match(src, /class ViewErrorBoundary extends React\.Component/)
  assert.match(src, /componentDidCatch\(error, info\) \{\s*console\.error\('\[d01-quant\] view render failed'/)
  assert.match(src, /h\(ViewErrorBoundary, \{ key: state\.view, view: state\.view, onDesk: \(\) => store\.patch\(\{ view: 'desk' \}\) \},/)
  assert.match(src, /“\$\{view\}”页签渲染出错，已在该页签内拦截；其他页签不受影响。/)
  assert.match(src, /data-view-error/)
  assert.match(src, /data-view-retry/)
  assert.match(src, /data-view-desk/)
  // The tab bar stays outside the boundary: world/basis switches remain clickable.
  assert.ok(src.indexOf("h(ViewErrorBoundary, { key: state.view") > src.indexOf("{ id: 'world'"), 'view boundary is rendered inside the tab bar area, after tab chips')
  assert.match(src, /state\.view === 'world'\s*\? h\(WorldPanel, \{ t \}\)/)
  assert.match(src, /state\.view === 'basis'\s*\? h\(BasisPanel, \{ state, t \}\)/)
})

test('live AccountCard keeps the same sizing dial (capital/liquidity/winrate/manual) as paper', () => {
  const decl = src.indexOf('const sizingDial = (() => {')
  const live = src.indexOf('if (liveAccount) {')
  assert.ok(decl > 0, 'sizingDial must be declared once')
  assert.ok(decl < live, 'sizingDial must be declared before the liveAccount early return')
  const liveStart = src.indexOf("title: '实盘账户与持仓'")
  assert.ok(liveStart > live)
  const liveSeg = src.slice(liveStart, liveStart + 9000)
  assert.match(liveSeg, /data-live-dial-note/)
  assert.match(liveSeg, /sizingDial,/)
  const paperStart = src.indexOf("h(Section, { title: t('account.title')")
  assert.ok(paperStart > liveStart)
  const paperSeg = src.slice(paperStart, paperStart + 5000)
  assert.match(paperSeg, /sizingDial,/)
  assert.match(src, /const eqNow = Number\(\(liveAccount \? equity : stats\.equity\) \?\? equity\) \|\| 0/)
  // One dial implementation only: no duplicated manual range/save controls.
  assert.equal((src.match(/data-sizing-dial-range/g) ?? []).length, 1)
  assert.equal((src.match(/data-sizing-dial-save/g) ?? []).length, 1)
})
