import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('macro forecast direction calibration: full live cross-section uses relative ranks (balanced long/short high-conf), raw absolute values kept; small fixtures unchanged', () => {
  const macro = read('../packages/d01-quant/quant/yuanxi/macro.js')
  assert.match(macro, /const CAL_THRESHOLD = 0\.30/)
  assert.match(macro, /const CAL = calRows\.length >= 50/)
  assert.match(macro, /const pct = n > 1 \? \(n - 1 - i\) \/ \(n - 1\) : 0\.5/)
  assert.match(macro, /const dir = pct > 0\.5 \? 'long' : pct < 0\.5 \? 'short' : 'flat'/)
  assert.match(macro, /const high = conf >= CAL_THRESHOLD/)
  assert.match(macro, /row\.rawDirection = cal\.rawDirection/)
  assert.match(macro, /row\.rawProb = cal\.rawProb/)
  assert.match(macro, /row\.rawNetPred = cal\.rawNetPred/)
  assert.match(macro, /row\.predDirection = cal\.dir/)
  assert.match(macro, /mode: 'cross_section_relative'/)
  assert.match(macro, /绝对概率存在做空偏置/)
  assert.match(macro, /calibration,/)
})
test('UI explains cross-sectional calibration and still marks low-confidence as non-tradable', () => {
  const client = read('../packages/cockpit/client.js')
  assert.match(client, /方向校准（横截面）：模型绝对概率有做空偏置/)
  assert.match(client, /前20%高置信偏多、后20%高置信偏空、中间低置信参考/)
  assert.match(client, /上行\/下行为相对强度分位（%），净收益为相对市场的预期净收益/)
  assert.match(client, /低置信：横截面相对校准参考（仅展示，不交易）/)
  assert.match(client, /raw\* 字段保留原始绝对预测/)
})
