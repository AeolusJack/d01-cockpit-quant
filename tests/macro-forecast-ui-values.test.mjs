import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('macro forecast table: low-confidence rows show raw model direction/size/net/up/down instead of all “—”, with explicit non-tradable note', () => {
  const client = read('../packages/cockpit/client.js')
  const macro = read('../packages/d01-quant/quant/yuanxi/macro.js')
  // Backend: raw fields carried into low-confidence rows; valid rows use raw netPred/probUp/probDown.
  assert.match(macro, /netPred: Number\.isFinite\(Number\(row\.netPred\)\) \? Number\(row\.netPred\) : null/)
  assert.match(macro, /predDirection: low\?\.direction \?\? null/)
  assert.match(macro, /net: low && Number\.isFinite\(Number\(low\.netPred\)\) \? Number\(low\.netPred\) : null/)
  assert.match(macro, /up: low && Number\.isFinite\(Number\(low\.probUp\)\)/)
  assert.match(macro, /down: low && Number\.isFinite\(Number\(low\.probDown\)\)/)
  assert.match(macro, /net: Number\.isFinite\(Number\(detail\.raw\?\.netPred\)\) \? Number\(detail\.raw\.netPred\) : signal\.net/)
  // UI: display direction uses predDirection/lowConfDirection for low-confidence rows.
  assert.match(client, /const dispDir = f\?\.predDirection \?\? \(f\?\.lowConfidence \? f\?\.lowConfDirection : null\) \?\? f\?\.direction/)
  assert.match(client, /const lowTag = f\?\.lowConfidence === true \? \(f\?\.calibrated \? '低置信：横截面相对校准参考（仅展示，不交易）' : '低置信：模型原始预测（仅展示，不交易）'\) : undefined/)
  assert.match(client, /data-macro-forecast-note/)
  assert.match(client, /当前无高置信可交易信号（全部为低置信）/)
  assert.match(client, /表中方向、仓位、净收益、上行\/下行展示的是模型原始预测值/)
  assert.match(client, /td\(h\('span', \{ title: lowTag \}, fmtSize\(f\?\.size\)\)\)/)
})
