/**
 * "Classic strategies × quant model" arbitration — pure, no IO.
 *
 * The default (no `yuanxi.control.mode`) is the legacy contract and is NOT
 * handled here: `composeEntryDecision` keeps its original primary/advisory code
 * path byte-for-byte. Everything below only runs when a control mode is set.
 *
 * Modes (8):
 *   classic_only                 classic executes; model is observation only
 *   model_only                   covered: model only; invalid/stale -> flat + stalePolicy
 *   model_primary                model first; no valid model -> modelPrimaryFallback (classic|flat)
 *   model_primary_classic_aux    model first; classic aux: agree -> boost, strong opposite -> conflictAction
 *   classic_primary_model_aux    classic first; model aux: strong agree -> boost, strong opposite -> conflictAction;
 *                                classic flat only lets the model lead when modelLeadOnClassicFlat=true
 *   blend                        score = wm*modelSigned + wc*classicNet; |score| < blendThreshold -> flat
 *   shadow_model                 classic executes; model only observed
 *   shadow_classic               model executes (model_only semantics); classic only observed
 *
 * Config fields and defaults (see CONTROL_DEFAULTS). Invalid mode => legacy
 * (mode:null). Numeric fields are clamped; unknown enum values fall back to the
 * default. `yuanxi.control` object or flat `yuanxi.controlMode` are accepted.
 */

export const CONTROL_MODE_IDS = Object.freeze([
  'classic_only', 'model_only', 'model_primary', 'model_primary_classic_aux',
  'classic_primary_model_aux', 'blend', 'shadow_model', 'shadow_classic',
])

// Modes where the model is the execution owner (model risk bias / 0.24 entry
// bar / modelUpdatePolicy stale semantics apply).
export const MODEL_EXECUTION_MODES = Object.freeze(new Set([
  'model_only', 'model_primary', 'model_primary_classic_aux', 'shadow_classic',
]))

// Modes that always need the classic evaluation (net/plan/ATR) for at least
// some covered symbols, so the 1h-only model fast path must not run.
export const CLASSIC_NEEDED_MODES = Object.freeze(new Set([
  'classic_only', 'model_primary_classic_aux', 'classic_primary_model_aux', 'blend', 'shadow_model',
]))

export const CONTROL_DEFAULTS = Object.freeze({
  mode: null,
  // blend weights (normalised by their sum at decision time; 0/0 -> .5/.5)
  modelWeight: 0.5,
  classicWeight: 0.5,
  // how a strong opposing auxiliary signal is handled: flat | reduce | model | classic
  conflictAction: 'flat',
  // same-direction auxiliary boost on effective size / risk multiplier (1.0..1.5)
  agreeBoost: 1.0,
  // size multiplier when conflictAction='reduce' (0.05..1)
  conflictSize: 0.5,
  // a classic signal is "strong" (can veto/reduce/override a model primary) at |classicNet| >= this
  classicVetoConviction: 0.5,
  // a model signal is "strong" as classic primary's aux at confidence (or |net| when no confidence) >= this.
  // 0 (default) = any valid model signal; macro only emits high-confidence live rows anyway.
  modelVetoConfidence: 0,
  // model_primary / model_primary_classic_aux / blend: when the model has no valid signal
  modelPrimaryFallback: 'classic', // classic | flat
  // auxiliary side unavailable / weak: ignore (default) | veto (block new entries)
  auxPolicy: 'ignore',
  // blend minimum |score|; null => 0.24 (same as the default entry bar)
  blendThreshold: null,
  // classic_primary_model_aux: allow a valid model to lead when classic has no entry
  modelLeadOnClassicFlat: false,
  // non-covered symbols under any control mode: classic (default) | flat
  uncoveredPolicy: 'classic',
})

const MODE_SET = new Set(CONTROL_MODE_IDS)
const clamp = (value, min, max, fallback) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}
const asBool = (value, fallback) => {
  if (value === true || value === 1 || value === '1' || value === 'true' || value === 'on') return true
  if (value === false || value === 0 || value === '0' || value === 'false' || value === 'off') return false
  return fallback
}
const asEnum = (value, allowed, fallback) => {
  const s = String(value ?? '').trim().toLowerCase()
  return allowed.includes(s) ? s : fallback
}
const signOf = direction => (direction === 'long' ? 1 : direction === 'short' ? -1 : 0)
const dirOfSign = sign => (sign > 0 ? 'long' : sign < 0 ? 'short' : 'flat')

/**
 * Normalise `config.yuanxi` (or an already-extracted `yuanxi.control` object /
 * `{control, controlMode}`) into the control config. `mode:null` means legacy.
 * Always returns a complete object (defaults filled); never throws.
 */
export function resolveControlConfig(input = {}) {
  const root = input && typeof input === 'object' ? input : {}
  const source = root.yuanxi && typeof root.yuanxi === 'object' && root.control === undefined && root.controlMode === undefined ? root.yuanxi : root
  let raw = source?.control
  let flatMode = source?.controlMode ?? source?.control_mode
  if (typeof raw === 'string') {
    if (flatMode === undefined || flatMode === null || flatMode === '') flatMode = raw
    raw = {}
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {}
  const modeRaw = String(raw.mode ?? flatMode ?? '').trim().toLowerCase()
  const mode = MODE_SET.has(modeRaw) ? modeRaw : null
  const blendRaw = raw.blendThreshold
  return {
    mode,
    modelWeight: clamp(raw.modelWeight, 0, 1, CONTROL_DEFAULTS.modelWeight),
    classicWeight: clamp(raw.classicWeight, 0, 1, CONTROL_DEFAULTS.classicWeight),
    conflictAction: asEnum(raw.conflictAction === 'veto' ? 'flat' : raw.conflictAction, ['flat', 'reduce', 'model', 'classic'], CONTROL_DEFAULTS.conflictAction),
    agreeBoost: clamp(raw.agreeBoost, 1, 1.5, CONTROL_DEFAULTS.agreeBoost),
    conflictSize: clamp(raw.conflictSize, 0.05, 1, CONTROL_DEFAULTS.conflictSize),
    classicVetoConviction: clamp(raw.classicVetoConviction, 0, 1, CONTROL_DEFAULTS.classicVetoConviction),
    modelVetoConfidence: clamp(raw.modelVetoConfidence, 0, 1, CONTROL_DEFAULTS.modelVetoConfidence),
    modelPrimaryFallback: asEnum(raw.modelPrimaryFallback, ['classic', 'flat'], CONTROL_DEFAULTS.modelPrimaryFallback),
    auxPolicy: asEnum(raw.auxPolicy, ['ignore', 'veto'], CONTROL_DEFAULTS.auxPolicy),
    blendThreshold: blendRaw === null || blendRaw === undefined || blendRaw === '' ? null : clamp(blendRaw, 0.01, 1, null),
    modelLeadOnClassicFlat: asBool(raw.modelLeadOnClassicFlat, CONTROL_DEFAULTS.modelLeadOnClassicFlat),
    uncoveredPolicy: asEnum(raw.uncoveredPolicy, ['classic', 'flat'], CONTROL_DEFAULTS.uncoveredPolicy),
  }
}

/** Shape stored by the API/UI: legacy is `mode:''` (deepMerge cannot clear a key with null). */
export function toStoredControlConfig(input = {}) {
  const c = resolveControlConfig(input)
  return { ...c, mode: c.mode ?? '' }
}

/**
 * Does this control mode need the classic evaluation for covered symbols?
 * `hasModelSignal` only matters for model_primary with fallback=classic: symbols
 * with a valid model signal can use the 1h-only fast path, stale ones fall back
 * to classic. `null` means "no control mode configured" (legacy rules apply).
 */
export function controlNeedsClassic(control, { hasModelSignal = false } = {}) {
  const mode = control?.mode ?? null
  if (!mode) return null
  if (CLASSIC_NEEDED_MODES.has(mode)) return true
  if (mode === 'model_only' || mode === 'shadow_classic') return false
  if (mode === 'model_primary') {
    return (control.modelPrimaryFallback ?? 'classic') === 'classic' ? !hasModelSignal : false
  }
  return true
}

/** Entry threshold the engine/paper.step must use for the final conviction. */
export function controlEntryThreshold(control, classicThreshold = 0.24) {
  const mode = control?.mode ?? null
  if (!mode) return classicThreshold
  // Human-tunable model conviction bar (control center dial). Keep the
  // historical 0.24 when unset; blend keeps its own blendThreshold unless an
  // explicit entryThreshold is configured.
  const configured = Number(control?.entryThreshold)
  const entryThreshold = Number.isFinite(configured) && configured >= 0.05 && configured <= 0.9 ? configured : null
  if (mode === 'blend') return entryThreshold ?? control.blendThreshold ?? 0.24
  if (MODEL_EXECUTION_MODES.has(mode)) return entryThreshold ?? 0.24
  return classicThreshold
}

/** Does this control mode let the model own execution/risk sizing (yxPrimaryActive)? */
export function controlModelExecutes(control) {
  return Boolean(control?.mode && MODEL_EXECUTION_MODES.has(control.mode))
}

/**
 * Pure arbitration. Returns the final direction/conviction/net + the plan kind,
 * risk multiplier and an audit block. `composeEntryDecision` builds the actual
 * plan/contributions/shaped object from this.
 *
 * Inputs are already-derived primitives so this matrix is easy to unit test:
 *   modelValid/modelSignal: yx.covered.has(key) && yx.signals.has(key)
 *   classicNet: after LLM adjust + marketSession.netMult (for classic-driven modes)
 *   classicDirection/classicConviction: derived with the classic threshold
 *   vetoed: LLM overlay veto (global, always blocks a new entry)
 */
export function arbitrate({
  control,
  covered = false,
  modelSignal = null,
  modelValid = false,
  classicNet = 0,
  classicDirection = 'flat',
  classicConviction = 0,
  classicThreshold = 0.24,
  vetoed = false,
} = {}) {
  // Accept a raw control object too (clamp/enum idempotent); invalid mode => null.
  const c = resolveControlConfig({ control: control || {} })
  const mode = c.mode ?? null
  if (!mode) return null
  const cNet = Number.isFinite(Number(classicNet)) ? Number(classicNet) : 0
  const cDir = classicDirection === 'long' || classicDirection === 'short' ? classicDirection : 'flat'
  const cConv = clamp(classicConviction, 0, 1, Math.min(1, Math.abs(cNet)))
  const mDirRaw = modelSignal?.direction
  const mDir = modelValid && (mDirRaw === 'long' || mDirRaw === 'short' || mDirRaw === 'flat') ? mDirRaw : 'flat'
  const mConv = modelValid ? clamp(modelSignal?.conviction ?? Math.abs(Number(modelSignal?.net) || 0), 0, 1, 0) : 0
  const mSizeRaw = modelValid ? Number(modelSignal?.size) : NaN
  const mSizeAbs = modelValid
    ? clamp(Number.isFinite(mSizeRaw) ? Math.abs(mSizeRaw) : 0.6 * Math.max(mConv, 0.25), 0, 0.6, 0)
    : 0
  const mSign = signOf(mDir)
  const mConf = modelValid ? Number(modelSignal?.confidence) : NaN
  // Normalised signed model edge: the macro signal's modelNet is exactly
  // sign*2*confidence; for other engines confidence may be absent, then |net|
  // (the signed conviction from forecastToSignal) is used.
  const mStrength = modelValid && mDir !== 'flat'
    ? clamp(Number.isFinite(mConf) ? 2 * mConf : Math.abs(Number(modelSignal?.net) || mConv), 0, 1, 0)
    : 0
  const modelSigned = mSign * mStrength
  // "Strong" model when it acts as the classic primary's auxiliary. 0 = any
  // valid non-flat high-confidence model signal (macro provider only emits
  // high-confidence live rows).
  const modelConfidence = modelValid ? (Number.isFinite(mConf) ? mConf : mConv) : 0
  const strongModel = modelValid && mDir !== 'flat' && modelConfidence >= c.modelVetoConfidence
  const modelExec = MODEL_EXECUTION_MODES.has(mode)
  const leadRisk = clamp(mSizeAbs / 0.6, 0.05, 1, 0.05)

  const audit = extra => ({
    mode,
    driver: extra.driver,
    engine: extra.engine,
    modelValid: Boolean(modelValid),
    modelDirection: mDir,
    modelConviction: Number(mConv.toFixed(4)),
    modelSigned: Number(modelSigned.toFixed(4)),
    classicNet: Number(cNet.toFixed(4)),
    classicDirection: cDir,
    classicConviction: Number(cConv.toFixed(4)),
    conflict: extra.conflict ?? 'none',
    agree: extra.agree ?? null,
    score: extra.score ?? null,
    weights: extra.weights ?? null,
    riskMultiplier: Number((extra.riskMultiplier ?? 1).toFixed(4)),
    effectiveSize: extra.effectiveSize ?? null,
    entryThreshold: extra.entryThreshold ?? null,
    fallback: extra.fallback ?? null,
    modelLead: extra.modelLead === true,
    auxPolicy: c.auxPolicy,
    conflictAction: c.conflictAction,
    classicUsed: extra.classicUsed === true,
    modelUsed: extra.modelUsed === true,
    vetoed: Boolean(vetoed),
  })

  const thresholdUsed = controlEntryThreshold(c, classicThreshold)

  const flat = (engine, extra = {}) => ({
    mode, driver: 'flat', engine, direction: 'flat', conviction: 0, net: 0,
    planKind: null, riskMultiplier: extra.riskMultiplier ?? 1, effectiveSize: null,
    classicUsed: extra.classicUsed === true, modelUsed: false,
    thresholdUsed, modelSigned, classicNet: cNet, classicDirection: cDir, classicConviction: cConv,
    audit: audit({ driver: 'flat', engine, thresholdUsed, modelUsed: false, ...extra }),
  })
  const classic = (extra = {}) => {
    const direction = extra.direction ?? cDir
    const conviction = extra.conviction ?? cConv
    const net = extra.net ?? (direction === 'long' ? conviction : direction === 'short' ? -conviction : 0)
    return {
      mode, driver: direction === 'flat' ? 'flat' : 'classic', engine: 'classic', direction, conviction, net,
      planKind: direction === 'flat' ? null : 'classic',
      riskMultiplier: extra.riskMultiplier ?? 1, effectiveSize: extra.effectiveSize ?? null,
      classicUsed: true, modelUsed: extra.modelUsed === true,
      thresholdUsed, modelSigned, classicNet: cNet, classicDirection: cDir, classicConviction: cConv,
      audit: audit({ driver: direction === 'flat' ? 'flat' : 'classic', engine: 'classic', thresholdUsed, classicUsed: true, modelUsed: extra.modelUsed === true, ...extra }),
    }
  }
  const model = (extra = {}) => {
    const direction = extra.direction ?? mDir
    const conviction = direction === 'flat' ? 0 : clamp(extra.conviction ?? mConv, 0, 1, 0)
    const signed = signOf(direction)
    const net = signed ? signed * conviction : 0
    const sizeScale = extra.sizeScale ?? 1
    const effectiveSize = extra.effectiveSize !== undefined
      ? extra.effectiveSize
      : (signed ? signed * Math.min(0.6, mSizeAbs * sizeScale) : null)
    return {
      mode, driver: direction === 'flat' ? 'flat' : 'model', engine: 'yuanxi', direction, conviction, net,
      planKind: signed ? 'model' : null,
      riskMultiplier: extra.riskMultiplier ?? 1, effectiveSize,
      classicUsed: extra.classicUsed === true, modelUsed: true,
      thresholdUsed, modelSigned, classicNet: cNet, classicDirection: cDir, classicConviction: cConv,
      audit: audit({ driver: direction === 'flat' ? 'flat' : 'model', engine: 'yuanxi', thresholdUsed, modelUsed: true, ...extra }),
    }
  }
  const fallbackModelMissing = () => (
    (c.modelPrimaryFallback ?? 'classic') === 'flat'
      ? flat('yuanxi', { fallback: 'flat' })
      : classic({ fallback: 'classic' })
  )

  // Global LLM veto: no new entry on any mode. Model-driven modes keep engine
  // 'yuanxi' (model info/stale policy still apply); classic-driven ones 'classic'.
  if (vetoed) return flat(modelExec ? 'yuanxi' : 'classic', { conflict: 'veto' })

  // Non-covered symbols have no model signal at all.
  if (!covered) {
    if (c.uncoveredPolicy === 'flat') return flat('classic', { fallback: 'uncovered_flat' })
    return classic({ modelUsed: false })
  }

  switch (mode) {
    case 'classic_only':
    case 'shadow_model':
      return classic({ modelUsed: false })

    case 'shadow_classic':
      return modelValid ? model() : flat('yuanxi', { fallback: 'stale' })

    case 'model_only':
      return modelValid ? model() : flat('yuanxi', { fallback: 'stale' })

    case 'model_primary':
      if (modelValid) return model()
      return fallbackModelMissing()

    case 'model_primary_classic_aux': {
      if (!modelValid) return fallbackModelMissing()
      if (mDir === 'flat') return model({ direction: 'flat' })
      // Classic has no entry signal.
      if (cDir === 'flat') {
        if (c.auxPolicy === 'veto') return flat('yuanxi', { conflict: 'aux_unavailable' })
        return model({ classicUsed: false })
      }
      if (cDir === mDir) {
        // Same direction: boost effective size / risk multiplier and conviction.
        const boost = c.agreeBoost
        const conviction = clamp(mConv * boost, 0, 1, mConv)
        const effectiveSize = mSign * Math.min(0.6, mSizeAbs * boost)
        return model({ conviction, riskMultiplier: boost, effectiveSize, agree: 'agree', classicUsed: true })
      }
      // Opposite direction. Only a strong classic signal (>= classicVetoConviction) triggers conflictAction.
      if (cConv >= c.classicVetoConviction) {
        switch (c.conflictAction) {
          case 'classic':
            return classic({ conflict: 'strong', modelUsed: true })
          case 'model':
            return model({ conflict: 'strong', classicUsed: true })
          case 'reduce': {
            // Keep the model direction, shrink size/risk; conviction stays above
            // the 0.24 entry bar (min 0.25) so "reduce" does not silently become "block".
            const conviction = clamp(0.25 + Math.max(0, mConv - 0.25) * c.conflictSize, 0.25, 1, 0.25)
            const effectiveSize = mSign * Math.min(0.6, mSizeAbs * c.conflictSize)
            return model({ conviction, riskMultiplier: c.conflictSize, effectiveSize, conflict: 'strong', classicUsed: true })
          }
          case 'flat':
          default:
            return flat('yuanxi', { conflict: 'strong', classicUsed: true })
        }
      }
      // Weak opposite classic signal: ignore it (or veto if auxPolicy says so).
      if (c.auxPolicy === 'veto') return flat('yuanxi', { conflict: 'weak', classicUsed: true })
      return model({ conflict: 'weak', classicUsed: true })
    }

    case 'classic_primary_model_aux': {
      // Classic has an entry signal.
      if (cDir !== 'flat') {
        if (!modelValid || mDir === 'flat') {
          if (c.auxPolicy === 'veto') return flat('classic', { conflict: 'aux_unavailable', classicUsed: true })
          return classic({ modelUsed: false })
        }
        if (mDir === cDir) {
          if (!strongModel) return classic({ modelUsed: false })
          const boost = c.agreeBoost
          const conviction = clamp(cConv * boost, 0, 1, cConv)
          const net = signOf(cDir) * conviction
          return classic({ conviction, net, riskMultiplier: boost, agree: 'agree', modelUsed: true })
        }
        // Opposite model signal.
        if (!strongModel) return classic({ modelUsed: true, conflict: 'weak' })
        switch (c.conflictAction) {
          case 'model':
            // Model overrides classic for this symbol: model direction/plan,
            // risk scaled like a model position (no modelRiskBias because
            // yxPrimaryActive is false for classic-primary).
            return model({ riskMultiplier: leadRisk, effectiveSize: mSign * Math.min(0.6, mSizeAbs), conflict: 'strong', classicUsed: true })
          case 'reduce': {
            // Keep the reduced classic conviction at/above the classic entry bar
            // (default 0.24) so "reduce" does not silently become "block".
            const conviction = clamp(Math.max(classicThreshold, cConv * c.conflictSize), 0, 1, classicThreshold)
            const net = signOf(cDir) * conviction
            return classic({ conviction, net, riskMultiplier: c.conflictSize, conflict: 'strong', modelUsed: true })
          }
          case 'classic':
            return classic({ conflict: 'strong', modelUsed: true })
          case 'flat':
          default:
            // engine stays 'classic' so modelUpdatePolicy never flattens an
            // existing position just because of this aux veto; no new entry.
            return flat('classic', { conflict: 'strong', modelUsed: true, classicUsed: true })
        }
      }
      // Classic has no entry signal: can the model lead?
      if (c.modelLeadOnClassicFlat && modelValid && mDir !== 'flat') {
        return model({ riskMultiplier: leadRisk, effectiveSize: mSign * Math.min(0.6, mSizeAbs), agree: 'lead', classicUsed: true, modelLead: true })
      }
      return flat('classic', { modelUsed: false })
    }

    case 'blend': {
      if (!modelValid) return fallbackModelMissing()
      const wmRaw = clamp(c.modelWeight, 0, 1, 0.5)
      const wcRaw = clamp(c.classicWeight, 0, 1, 0.5)
      const sum = wmRaw + wcRaw
      const weights = sum > 0 ? { model: wmRaw / sum, classic: wcRaw / sum } : { model: 0.5, classic: 0.5 }
      const score = weights.model * modelSigned + weights.classic * cNet
      const bt = c.blendThreshold ?? 0.24
      if (mDir === 'flat' && cDir === 'flat') return flat('classic', { weights, score: Number(score.toFixed(4)) })
      if (Math.abs(score) < bt) return flat('classic', { weights, score: Number(score.toFixed(4)), conflict: 'below_threshold' })
      const direction = dirOfSign(score)
      const conviction = clamp(Math.abs(score), 0, 1, 0)
      const signed = signOf(direction)
      const net = signed * conviction
      const riskMultiplier = clamp(Math.abs(score) / 0.6, 0.05, 1, 0.05)
      const effectiveSize = signed * Math.min(0.6, Math.abs(score))
      const common = { direction, conviction, net, riskMultiplier, effectiveSize, score: Number(score.toFixed(4)), weights, classicUsed: cDir !== 'flat' || weights.classic > 0, classicNet: cNet }
      if (weights.model > 0 && mDir === direction) {
        // The model is on the winning side: model geometry + engine yuanxi.
        return { ...model(common), classicNet: cNet, classicDirection: cDir, classicConviction: cConv }
      }
      // Classic carries the winning side: classic geometry + engine classic.
      const out = classic({ ...common, direction, conviction, net, riskMultiplier, effectiveSize, score: Number(score.toFixed(4)), weights, modelUsed: true, classicUsed: true })
      out.classicNet = cNet
      return out
    }

    default:
      return flat('classic', { fallback: 'unknown_mode' })
  }
}

export default {
  CONTROL_MODE_IDS, MODEL_EXECUTION_MODES, CLASSIC_NEEDED_MODES, CONTROL_DEFAULTS,
  resolveControlConfig, toStoredControlConfig, controlNeedsClassic, controlEntryThreshold,
  controlModelExecutes, arbitrate,
}
