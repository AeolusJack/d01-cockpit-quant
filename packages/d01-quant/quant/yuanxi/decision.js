/**
 * Pure entry-decision composition shared by the engine and its tests.
 *
 * Classic mode keeps D-01's majority-vote + LLM nudge exactly as before. In
 * YUANSHI primary mode the model's direction/size win for covered symbols and
 * the LLM keeps only veto / freeze / trail powers. Keeping this a pure function
 * means the compatibility rules can be tested without fetching live bars.
 */
import { planFor } from '../strategies.js'
import { modelPlan } from './protocol.js'
import { arbitrate, controlModelExecutes, resolveControlConfig } from './arbitration.js'

export function composeEntryDecision({
  def,
  combined,
  threshold,
  overlay = null,
  marketSession = {},
  yx = null,
  features = {},
  planTuning = {},
  control = null,
} = {}) {
  const rawLlmAdjust = overlay?.adjust?.[def?.key] ?? 0
  const vetoed = Array.isArray(overlay?.veto) && overlay.veto.includes(def?.key)
  const yxCovered = Boolean(yx?.enabled && yx?.covered?.has?.(def?.key))
  const yxSignal = yxCovered && yx?.signals?.has?.(def?.key) ? yx.signals.get(def.key) : null
  const yxValid = Boolean(yxSignal)
  const yxPrimary = Boolean(yxCovered && yx?.mode === 'primary')
  const primary = yxPrimary && yxValid && !vetoed
  const base = { rawLlmAdjust, vetoed, yxCovered, yxSignal, yxValid, yxPrimary, primary }

  // New "classic × model" control modes: only when yuanxi.control.mode is set.
  // No controlMode => the original primary/advisory code below runs untouched.
  // Normalise here too so direct callers can pass a raw control object; invalid
  // modes fall back to the untouched legacy path.
  const controlCfg = control ? resolveControlConfig({ control }) : null
  if (controlCfg && controlCfg.mode) {
    return composeControlDecision({
      def, combined, threshold, overlay, marketSession, yx, features, planTuning, control: controlCfg,
      rawLlmAdjust, vetoed, yxCovered, yxSignal, yxValid,
    })
  }

  if (primary) {
    const net = Number(yxSignal.net)
    const direction = yxSignal.direction
    // Use the mapped direction rather than the raw declaration so a signal
    // downgraded to flat by minAbsSize can never produce a stop/target plan.
    const modelGeometry = modelPlan({ ...yxSignal.forecast, direction: yxSignal.direction }, features.price)
    const shaped = {
      ...combined,
      net,
      direction,
      baseNet: combined.net,
      llmAdjust: null,
      llmAdjustIgnored: rawLlmAdjust || null,
      vetoed,
      session: marketSession,
      engine: 'yuanxi',
      modelVersion: yxSignal.modelVersion ?? null,
      modelSize: Number(yxSignal.size),
      modelNet: Number(yxSignal.modelNet),
      contributions: [
        {
          id: 'yuanshi',
          family: 'model',
          direction: yxSignal.direction === 'long' ? 1 : yxSignal.direction === 'short' ? -1 : 0,
          strength: Number(Math.min(1, Math.abs(Number(yxSignal.size) || 0) / 0.6).toFixed(4)),
          weight: 1,
          score: Number(net.toFixed(4)),
          reason: `YUANSHI ${yxSignal.modelVersion ?? ''} size=${Number(yxSignal.size)} (${yxSignal.direction})`.trim(),
          note: '外部量化模型主决策；D-01 负责数据、风控与执行',
          custom: false,
          file: null,
          primary: true,
        },
        ...combined.contributions,
      ],
    }
    return {
      ...base,
      net,
      direction,
      conviction: Number(yxSignal.conviction),
      thresholdUsed: 0.24,
      llmAdjust: null,
      llmAdjustIgnored: rawLlmAdjust || null,
      engine: 'yuanxi',
      modelVersion: shaped.modelVersion,
      modelSize: shaped.modelSize,
      modelNet: shaped.modelNet,
      shaped,
      plan: modelGeometry,
      reference: modelGeometry,
    }
  }

  // Veto and primary-without-signal both land here: no new entry. The LLM's
  // per-symbol adjust is ignored in primary mode so it cannot silently size a
  // model signal; it keeps its classic nudge only when classic rules decide.
  const adjust = yxPrimary ? 0 : rawLlmAdjust
  const net = vetoed ? 0 : Number(((combined.net + adjust) * (marketSession.netMult ?? 1)).toFixed(4))
  const direction = vetoed ? 'flat' : net >= threshold ? 'long' : net <= -threshold ? 'short' : 'flat'
  const shaped = {
    ...combined,
    net,
    direction,
    baseNet: combined.net,
    llmAdjust: adjust || null,
    vetoed,
    session: marketSession,
    engine: yxPrimary ? 'yuanxi' : 'classic',
    ...(yxPrimary ? { modelVersion: null, modelSize: null, modelNet: null } : {}),
  }
  const plan = planFor(shaped, { price: features.price, atrValue: features.atr, targetMultiple: planTuning.targetMultiple, stopMultiple: planTuning.stopMultiple })
  const reference = plan ?? (Math.abs(net) >= 0.02
    ? planFor({ net, direction: net > 0 ? 'long' : 'short' }, { price: features.price, atrValue: features.atr, targetMultiple: planTuning.targetMultiple, stopMultiple: planTuning.stopMultiple })
    : null)
  return {
    ...base,
    net,
    direction,
    conviction: Math.abs(net),
    thresholdUsed: threshold,
    llmAdjust: adjust || null,
    llmAdjustIgnored: null,
    engine: shaped.engine,
    modelVersion: null,
    modelSize: null,
    modelNet: null,
    shaped,
    plan,
    reference,
  }
}

/**
 * Control-mode composition (classic × model). Called only when
 * `control.mode` is a valid mode; legacy primary/advisory never enters here.
 *
 * Only direction / size scale / whether to open are arbitrated. The chosen
 * plan is still a real D-01 plan: `modelPlan` (forecast up/down geometry) when
 * the model wins, or the classic ATR `planFor` when classic wins. Downstream
 * risk kernel / paper.step / stops / targets stay unchanged.
 */
function composeControlDecision({
  def, combined = {}, threshold = 0.24, overlay = null, marketSession = {}, yx = null,
  features = {}, planTuning = {}, control, rawLlmAdjust = 0, vetoed = false,
  yxCovered = false, yxSignal = null, yxValid = false,
} = {}) {
  const mode = control.mode
  // LLM per-symbol nudge belongs to the classic component. In model-only /
  // shadow_classic it is ignored (model signal is not nudged by the LLM).
  const usesClassicAdjust = mode !== 'model_only' && mode !== 'shadow_classic'
  const adjust = usesClassicAdjust ? rawLlmAdjust : 0
  const netMult = marketSession?.netMult ?? 1
  const classicNet = vetoed ? 0 : Number(((Number(combined?.net ?? 0) + adjust) * netMult).toFixed(4))
  const classicDirection = vetoed ? 'flat' : classicNet >= threshold ? 'long' : classicNet <= -threshold ? 'short' : 'flat'
  const classicConviction = Math.abs(classicNet)
  const arb = arbitrate({
    control,
    covered: yxCovered,
    modelSignal: yxSignal,
    modelValid: Boolean(yxCovered && yxValid && yxSignal),
    classicNet,
    classicDirection,
    classicConviction,
    classicThreshold: threshold,
    vetoed,
  })
  const { direction, net, conviction, engine, thresholdUsed } = arb

  const planOpts = {
    price: features.price,
    atrValue: features.atr,
    targetMultiple: planTuning?.targetMultiple,
    stopMultiple: planTuning?.stopMultiple,
  }
  let plan = null
  if (arb.planKind === 'model' && direction !== 'flat') {
    const forecast = yxSignal?.forecast ?? {}
    plan = modelPlan({
      ...forecast,
      direction,
      up: forecast.up ?? yxSignal?.up,
      down: forecast.down ?? yxSignal?.down,
    }, features.price)
  } else if (arb.planKind === 'classic') {
    plan = planFor({ net, direction }, planOpts)
  }
  const reference = plan ?? (Math.abs(net) >= 0.02 && direction !== 'flat'
    ? planFor({ net, direction: net > 0 ? 'long' : 'short' }, planOpts)
    : null)

  // Contributions: model row is shown when the model actually participates or
  // is an aux; classic_only / shadow_model keep only classic rows (the model is
  // recorded in control/audit + yuanxi info, never in the classic decision).
  const classicRows = Array.isArray(combined?.contributions) ? combined.contributions : []
  const modelDirection = yxSignal?.direction === 'long' || yxSignal?.direction === 'short' ? yxSignal.direction : 'flat'
  const modelRow = yxValid && yxSignal ? {
    id: 'yuanshi',
    family: 'model',
    direction: modelDirection === 'long' ? 1 : modelDirection === 'short' ? -1 : 0,
    strength: Number(Math.min(1, Math.abs(Number(yxSignal.size) || 0) / 0.6).toFixed(4)),
    weight: 1,
    score: Number((arb.modelSigned ?? 0).toFixed(4)),
    reason: `YUANSHI ${yxSignal.modelVersion ?? ''} ${arb.driver === 'model' ? '主决策' : '辅助/观察'} size=${Number(yxSignal.size)} (${yxSignal.direction}) · control=${mode}`,
    note: arb.driver === 'model' ? '外部量化模型主决策；D-01 负责数据、风控与执行' : `协同控制 ${mode}：模型观察/辅助，不单独决定方向`,
    custom: false,
    file: null,
    primary: arb.driver === 'model',
  } : null
  const showModelRow = Boolean(modelRow) && mode !== 'classic_only' && mode !== 'shadow_model'
  const contributions = showModelRow
    ? (arb.driver === 'classic' ? [...classicRows, modelRow] : [modelRow, ...classicRows])
    : [...classicRows]
  const classicUsed = arb.classicUsed === true
  const llmAdjust = classicUsed ? (rawLlmAdjust || null) : null
  const llmAdjustIgnored = !classicUsed && rawLlmAdjust ? rawLlmAdjust : null
  // classic_only / shadow_model: model is observation only → keep modelVersion /
  // modelNet out of the executing signal (they remain in control audit + yuanxi info).
  const modelVersion = yxValid && arb.modelUsed ? (yxSignal?.modelVersion ?? null) : null
  const modelNet = yxValid && yxSignal && arb.modelUsed
    ? (Number.isFinite(Number(yxSignal.modelNet)) ? Number(yxSignal.modelNet) : (Number.isFinite(Number(yxSignal.net)) ? Number(yxSignal.net) : null))
    : null
  const shaped = {
    ...combined,
    net,
    direction,
    baseNet: combined?.net ?? null,
    llmAdjust,
    llmAdjustIgnored,
    vetoed,
    session: marketSession,
    engine,
    modelVersion,
    modelSize: arb.effectiveSize ?? null,
    modelNet,
    contributions,
    weightedTotal: combined?.weightedTotal,
    weightTotal: combined?.weightTotal,
    affinity: combined?.affinity,
    control: arb.audit,
  }
  return {
    ...{
      rawLlmAdjust, vetoed, yxCovered, yxSignal, yxValid,
      yxPrimary: controlModelExecutes(control),
      primary: engine === 'yuanxi' && Boolean(yxValid) && !vetoed,
    },
    net,
    direction,
    conviction,
    thresholdUsed,
    llmAdjust,
    llmAdjustIgnored,
    engine,
    modelVersion,
    modelSize: shaped.modelSize,
    modelNet,
    shaped,
    plan,
    reference,
    control: arb.audit,
  }
}

/** Build the per-instrument `yuanxi` block exposed to the UI / brain. */
export function yuanxiInstrumentInfo({ yx, yxCovered, yxSignal, yxValid, yxPrimary, control = null } = {}) {
  if (!yxCovered) return null
  return {
    covered: true,
    valid: yxValid,
    primary: yxPrimary,
    direction: yxSignal?.direction ?? null,
    size: yxSignal?.size ?? null,
    conviction: yxSignal?.conviction ?? null,
    net: yxSignal?.modelNet ?? null,
    up: yxSignal?.forecast?.up ?? null,
    down: yxSignal?.forecast?.down ?? null,
    modelVersion: yxSignal?.modelVersion ?? null,
    predictionId: yxSignal?.predictionId ?? null,
    entryMs: yxSignal?.entryMs ?? null,
    validUntilMs: yxSignal?.validUntilMs ?? null,
    late: Boolean(yxSignal?.late),
    stalePolicy: yx?.status?.stalePolicy ?? 'flatten',
    reason: yxValid ? null : 'no_valid_forecast',
    // Only present when a control mode is active (legacy shape stays identical).
    ...(control ? { control } : {}),
  }
}

/**
 * Turn a composed signal into the single-instrument update `paper.step` sees.
 *
 * Keeping this pure lets tests pin the four cases that matter operationally:
 * a model flat target (close-only), a missing/stale forecast (close-only or
 * hold, never a new entry), the onboarding "never seen a forecast" grace, and
 * an LLM veto (block entries, keep the existing position under its stops).
 */
export function modelUpdatePolicy({
  info,
  signal,
  direction = null,
  hasPosition = false,
  neverSeen = false,
  stalePolicy = 'flatten',
  frozen = false,
} = {}) {
  let updateDirection = direction
  let closeOnly = false
  let closeReason = null
  if (signal?.engine === 'yuanxi') {
    if (!info?.valid) {
      // No tradable forecast: never open. Existing positions are flattened only
      // after the model has been seen before and policy says flatten.
      updateDirection = null
      if (hasPosition && !neverSeen && stalePolicy === 'flatten') {
        closeOnly = true
        closeReason = 'model-unavailable'
      }
    } else if (!signal.vetoed && info.direction === 'flat') {
      // Explicit target=0: flatten at the mark and stay flat.
      updateDirection = null
      if (hasPosition) {
        closeOnly = true
        closeReason = 'model-flat'
      }
    }
    // A veto leaves updateDirection null (no new entry) but does not force an
    // exit; the existing position keeps its stops/targets, as with legacy veto.
  }
  return { direction: frozen ? null : updateDirection, closeOnly, closeReason }
}
