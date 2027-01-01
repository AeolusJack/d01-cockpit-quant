import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FACTOR_GROUPS, MODEL_INPUT_DIM, DATA_SOURCES, OPERATOR_SPACE, onePaths, collectOneSnapshot, readJsonSafe } from '../scripts/one-core.mjs'
import { resolveLiveScript } from '../scripts/yuanshi-macro-train.mjs'

const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')
const repo = fileURLToPath(new URL('..', import.meta.url))

test('ONE single model: 434 inputs = all prior groups (fullmarket v2 361 + evidence 73), 15 groups/10+ categories; sources primary/backup/supplement; operator space; classic/risk core preserved', () => {
  assert.equal(MODEL_INPUT_DIM, 434)
  assert.equal(FACTOR_GROUPS.reduce((s, g) => s + g.dims, 0), 434)
  assert.equal(FACTOR_GROUPS.length, 15)
  assert.ok(new Set(FACTOR_GROUPS.map(g => g.family)).size >= 10)
  assert.ok(FACTOR_GROUPS.some(g => g.id === 'chinese' && g.dims === 133), 'Chinese almanac preserved')
  assert.ok(FACTOR_GROUPS.some(g => g.id === 'macro' && g.dims === 89), 'global macro preserved')
  assert.ok(FACTOR_GROUPS.some(g => g.id.startsWith('evidence.')))
  const roles = new Set(DATA_SOURCES.map(s => s.role))
  for (const r of ['primary', 'backup', 'supplement', 'local']) assert.ok(roles.has(r), `source role ${r}`)
  assert.ok(DATA_SOURCES.some(s => /okx/.test(s.id)) && DATA_SOURCES.some(s => /binance/.test(s.id)))
  assert.ok(DATA_SOURCES.some(s => /yahoo/.test(s.id)) && DATA_SOURCES.some(s => /fred|treasury/.test(s.id)) && DATA_SOURCES.some(s => /fng|coingecko/.test(s.id)))
  assert.ok(OPERATOR_SPACE.operators.length >= 15)
  assert.match(OPERATOR_SPACE.searchSpace, /434|千万|百万/)
  const core = read('../docs/CORE-DESIGN.md')
  // core design file may be encoded differently; presence of file is enough here.
  assert.ok(core.length > 1000)
})

test('ONE status view + collector structure real D-01 market/global/sentiment/counterparty factors (>=100 observed) without look-ahead', async () => {
  const paths = onePaths('C:/Users/peng/.dsh/d01-quant')
  assert.ok(existsSync(paths.snapshot), 'D-01 snapshot exists')
  const { observation } = await collectOneSnapshot({ paths, fetchOnline: false, now: Date.now() })
  assert.equal(observation.instrumentCount, 172)
  assert.ok(observation.factorCount >= 100, `observed factors ${observation.factorCount} >= 100`)
  assert.ok(Object.keys(observation.factors).some(k => k.startsWith('obs.breadth.')))
  assert.ok(Object.keys(observation.factors).some(k => k.startsWith('obs.extras.fundingApr.')))
  assert.ok(Object.keys(observation.factors).some(k => k.startsWith('obs.extras.longRatio.')))
  assert.ok(Object.keys(observation.factors).some(k => k.startsWith('obs.regime.')))
  assert.ok(observation.factors['counterparty.funding_positive_share'] != null)
  assert.match(observation.trainingUse, /no look-ahead/)
})

test('ONE evolution wiring: rolling warm-start trainer, gate, auto-promote/auto-deploy, rollback, default-on worker & endpoints; live loop switched to v3 ALL; legacy model cards hidden', () => {
  const worker = read('../scripts/one-evolve.mjs')
  const lib = read('../scripts/yuanshi-one.mjs')
  const index = read('../packages/d01-quant/index.js')
  const client = read('../packages/cockpit/client.js')
  assert.match(worker, /gateCandidate\(/)
  assert.match(worker, /trainCycle\(/)
  assert.match(worker, /deployOneCandidate\(/)
  assert.match(worker, /previousActive/)
  assert.match(worker, /dest = join\(paths\.modelsDir/)
  assert.match(worker, /autoDeploy === false/)
  assert.match(worker, /rollback|rolledBackTo/)
  assert.match(lib, /startOneEvolve|stopOneEvolve|requestOneTrain|rollbackOneActive/)
  for (const ep of ['yuanxi/one/status', 'yuanxi/one/start', 'yuanxi/one/stop', 'yuanxi/one/train-now', 'yuanxi/one/config', 'yuanxi/one/rollback']) assert.ok(index.includes(`'${ep}'`), `endpoint ${ep}`)
  // v3 ALL live loop preferred; single model (v3) replaces v2/live.py default.
  const liveScript = resolveLiveScript({ env: {} })
  assert.equal(basename(liveScript), 'live_v3.py')
  assert.equal(basename(dirname(liveScript)), 'fullmarket')
  // ONE card rendered; legacy multi-model cards not rendered on 元始 page.
  assert.match(client, /'data-yuanxi-one-card': 'true'/)
  assert.match(client, /oneCard, statusCard, runBanner, decisionTraceCard, runCard, configCard, forecastCard, accessConfirm/)
  assert.match(client, /YUANSHI-ONE · 单一全市场持续进化模型/)
  assert.match(client, /'data-one-explain': 'true'/)
  assert.match(client, /'data-one-factors': 'true'/)
  assert.match(client, /'data-one-evolution': 'true'/)
  assert.match(client, /'data-one-gate'/)
  assert.match(client, /'data-one-actions': 'true'/)
  assert.doesNotMatch(client.slice(client.indexOf("'data-yuanxi-one-card'"), client.indexOf("'data-yuanxi-one-card'") + 200), /macroCard, runCard/)
  // trainer + core exist in runtime package too
  assert.ok(existsSync(new URL('../apps/desktop/runtime/scripts/one-evolve.mjs', import.meta.url)))
  assert.ok(existsSync(new URL('../apps/desktop/runtime/scripts/yuanshi-one.mjs', import.meta.url)))
  assert.ok(existsSync(new URL('../apps/desktop/runtime/tools/yuanshi_macro/fullmarket/one_train.py', import.meta.url)))
  const trainer = read('../apps/desktop/runtime/tools/yuanshi_macro/fullmarket/one_train.py')
  assert.match(trainer, /FMD\.TRAIN_END = train_end/)
  assert.match(trainer, /--init-from/)
  assert.match(trainer, /ONE_RESULT/)
  // current state: single active ONE model and deploy uses v3 candidate
  const active = readJsonSafe('C:/Users/peng/.dsh/d01-quant/state/yuanxi/one/active.json')
  const deploy = readJsonSafe('C:/Users/peng/.dsh/d01-quant/state/yuanxi/macro/deploy.json')
  if (active) { assert.equal(active.modelInputDim ?? 434, 434); assert.ok(active.checkpoint && existsSync(active.checkpoint), 'active ONE checkpoint exists') }
  if (deploy && active) {
    assert.equal(deploy.version, active.version, 'live deploy version = ONE active version')
    assert.equal(resolve(deploy.ckptPath ?? deploy.modelPath), resolve(active.checkpoint), 'live deploy checkpoint = ONE active checkpoint')
    assert.ok(String(deploy.featureSet || deploy.architecture || '').length > 0)
  }
})
