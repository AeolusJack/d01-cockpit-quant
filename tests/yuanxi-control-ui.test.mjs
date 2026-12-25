/**
 * Static acceptance for the "经典 × 模型 协同控制" settings section and its
 * config routes. The quant panel has no render harness, so this pins the
 * source wiring + i18n + root bundle sync (the arbitration itself is covered
 * by yuanxi-control-modes.test.mjs).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (rel) => readFileSync(join(root, rel), 'utf8')
const quant = read('packages/d01-quant/client.js')
const index = read('packages/d01-quant/index.js')
const bundle = read('client.js')

const has = (pattern, message) => assert.ok(pattern.test(quant), message)

test('settings section: 8 modes + legacy, mode-dependent fields, effective summary, save via existing saveSettings; independent of model-version area', () => {
  has(/const CONTROL_UI_MODES = \['', 'classic_only', 'model_only', 'model_primary', 'model_primary_classic_aux', 'classic_primary_model_aux', 'blend', 'shadow_model', 'shadow_classic'\]/, 'all 8 control modes + legacy option in the UI')
  has(/'data-control-panel': 'true'/, 'independent control panel section')
  has(/'data-control-mode': controlMode \|\| 'legacy'/, 'effective mode marker')
  has(/'data-control-summary': controlMode \|\| 'legacy'/, 'effective summary marker')
  has(/t\('settings\.control\.title'\)/, 'section title')
  has(/controlSelect\('settings\.control\.modeLabel', controlMode, 'controlMode'/, 'mode select saves flat controlMode')
  // mode-dependent numeric/select controls
  for (const param of ['controlModelWeight', 'controlClassicWeight', 'controlBlendThreshold', 'controlAgreeBoost', 'controlConflictAction', 'controlConflictSize', 'controlClassicVetoConviction', 'controlModelVetoConfidence', 'controlModelPrimaryFallback', 'controlAuxPolicy', 'controlUncoveredPolicy', 'controlModelLeadOnClassicFlat']) {
    assert.ok(quant.includes(`'${param}'`) || quant.includes(`"${param}"`) || quant.includes(param), `control field wired: ${param}`)
  }
  has(/const saveControl = patch => \{ void saveSettings\(patch, 'control'\) \}/, 'saves through existing saveSettings')
  has(/controlMode === 'blend'[\s\S]{0,500}controlModelWeight[\s\S]{0,500}controlClassicWeight[\s\S]{0,500}controlBlendThreshold/, 'blend shows weights + threshold')
  has(/controlMode === 'model_primary_classic_aux'[\s\S]{0,700}controlAgreeBoost[\s\S]{0,900}controlConflictAction[\s\S]{0,900}controlClassicVetoConviction/, 'model-primary aux shows boost/conflict/classic veto')
  has(/controlMode === 'classic_primary_model_aux'[\s\S]{0,700}controlAgreeBoost[\s\S]{0,900}controlConflictAction[\s\S]{0,900}controlModelVetoConfidence/, 'classic-primary aux shows boost/conflict/model veto')
  has(/controlMode === 'classic_primary_model_aux'[\s\S]{0,1600}controlModelLeadOnClassicFlat/, 'classic-primary shows the modelLeadOnClassicFlat toggle')
  has(/const controlSummary = \(\(\) => \{[\s\S]{0,600}settings\.control\.mode\.\$\{controlMode\}[\s\S]{0,500}settings\.control\.agreeBoost[\s\S]{0,500}settings\.control\.conflictAction/, 'effective summary composes mode + boost + conflict')
  has(/const controlFields = \[\]/, 'fields list gated by mode')
  // The control panel is its own section inserted between the pool and archive;
  // it does not touch the model-version/registration area (task-47's scope).
  const panelAt = quant.indexOf("'data-control-panel': 'true'")
  const archiveAt = quant.indexOf('// ---- archive', panelAt)
  assert.ok(panelAt > 0 && archiveAt > panelAt, 'control section lives in the settings card (before archive)')
})

test('i18n: control copy exists in both ZH and EN inline dictionaries', () => {
  const keys = [
    'settings.control.title', 'settings.control.hint', 'settings.control.modeLabel', 'settings.control.effective',
    'settings.control.weights', 'settings.control.modelWeight', 'settings.control.classicWeight', 'settings.control.blendThreshold',
    'settings.control.agreeBoost', 'settings.control.conflictAction', 'settings.control.conflictSize',
    'settings.control.classicVetoConviction', 'settings.control.modelVetoConfidence', 'settings.control.modelPrimaryFallback',
    'settings.control.auxPolicy', 'settings.control.modelLeadOnClassicFlat', 'settings.control.uncoveredPolicy',
    'settings.control.conflict.flat', 'settings.control.conflict.reduce', 'settings.control.conflict.model', 'settings.control.conflict.classic',
    'settings.control.fallback.classic', 'settings.control.fallback.flat', 'settings.control.aux.ignore', 'settings.control.aux.veto',
    'settings.control.uncovered.classic', 'settings.control.uncovered.flat', 'settings.control.on', 'settings.control.off',
    'settings.control.legacyNote', 'settings.control.shadowNote', 'settings.control.savedHint',
  ]
  for (const mode of ['legacy', 'classic_only', 'model_only', 'model_primary', 'model_primary_classic_aux', 'classic_primary_model_aux', 'blend', 'shadow_model', 'shadow_classic']) {
    keys.push(`settings.control.mode.${mode}`, `settings.control.modeDesc.${mode}`)
  }
  for (const key of keys) {
    const count = quant.split(`'${key}':`).length - 1
    assert.ok(count >= 2, `missing zh/en dictionary entry for ${key} (found ${count})`)
  }
  assert.ok(quant.includes("'settings.control.title': '经典 × 模型 协同控制'"))
  assert.ok(quant.includes("'settings.control.title': 'Classic × model control'"))
})

test('index.js control routes: /config/save (flat control* params) and /yuanxi/config (control object or flat) normalize+clamp+persist via saveConfig', () => {
  assert.match(index, /import \{ resolveControlConfig, toStoredControlConfig \} from '\.\/quant\/yuanxi\/arbitration\.js'/)
  assert.match(index, /const CONTROL_PARAMS = Object\.freeze\(\{/)
  for (const [param, key] of [['controlMode', 'mode'], ['controlModelWeight', 'modelWeight'], ['controlClassicWeight', 'classicWeight'], ['controlConflictAction', 'conflictAction'], ['controlAgreeBoost', 'agreeBoost'], ['controlConflictSize', 'conflictSize'], ['controlClassicVetoConviction', 'classicVetoConviction'], ['controlModelVetoConfidence', 'modelVetoConfidence'], ['controlModelPrimaryFallback', 'modelPrimaryFallback'], ['controlAuxPolicy', 'auxPolicy'], ['controlBlendThreshold', 'blendThreshold'], ['controlModelLeadOnClassicFlat', 'modelLeadOnClassicFlat'], ['controlUncoveredPolicy', 'uncoveredPolicy']]) {
    assert.ok(index.includes(`${param}: '${key}'`), `CONTROL_PARAMS maps ${param} -> ${key}`)
  }
  assert.match(index, /function controlPatchFromParams\(params, current = \{\}\) \{[\s\S]{0,900}toStoredControlConfig\(\{ control: merged \}\)/)
  // settings(): /config/save path (the UI's saveSettings)
  assert.match(index, /if \(Object\.keys\(CONTROL_PARAMS\)\.some\(key => params\.has\(key\)\)\) \{[\s\S]{0,400}controlPatchFromParams\(params, loadConfig\(\)\.yuanxi \?\? \{\}\)[\s\S]{0,200}patch\.yuanxi = \{ \.\.\.\(patch\.yuanxi \?\? \{\}\), control \}/)
  // /yuanxi/config: object or flat control* fields, legacy '' allowed
  assert.match(index, /if \('control' in body \|\| Object\.keys\(CONTROL_PARAMS\)\.some\(key => key in body\)\) \{/)
  assert.ok(index.includes('patch.control = toStoredControlConfig({ control: merged })'), '/yuanxi/config normalises + stores control')
  assert.ok(index.includes('const merged = { ...resolveControlConfig(loadConfig().yuanxi ?? {}), ...incoming, ...flat }'), '/yuanxi/config merges resolved current (flat alias safe)')
  // task-47 (activation-dev) also edits index.js/client.js; the control blocks
  // must coexist without duplication. (Do not assert task-47 code is absent.)
  assert.equal((index.match(/const CONTROL_PARAMS = Object\.freeze/g) ?? []).length, 1, 'CONTROL_PARAMS defined once (no merge duplication)')
  assert.equal((index.match(/function controlPatchFromParams/g) ?? []).length, 1, 'controlPatchFromParams defined once')
})

test('root client bundle is rebuilt with the control section (run node scripts/bundle-client.mjs)', () => {
  assert.ok(bundle.includes("'data-control-panel': 'true'"), 'root bundle carries the control panel')
  assert.ok(bundle.includes("const CONTROL_UI_MODES = ['', 'classic_only', 'model_only', 'model_primary', 'model_primary_classic_aux', 'classic_primary_model_aux', 'blend', 'shadow_model', 'shadow_classic']"), 'root bundle carries all modes')
  assert.ok(bundle.includes("'settings.control.title': '经典 × 模型 协同控制'"), 'root bundle carries zh control copy')
  assert.ok(bundle.includes("'settings.control.title': 'Classic × model control'"), 'root bundle carries en control copy')
})
