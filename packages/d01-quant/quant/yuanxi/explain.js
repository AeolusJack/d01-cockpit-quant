/**
 * Decision-trace plain-language layer ("决策链人话翻译").
 *
 * Why this exists: the trace (trace.js) is an auditable input → model output →
 * arbitration → risk/plan → execution chain, written for engineers. It is full
 * of probabilities, net scores, thresholds and reason codes. Most people cannot
 * read that. This module turns the SAME numbers into ordinary language, while
 * keeping every statement traceable back to the raw trace fields (each step has
 * `refs`), and without inventing anything:
 *
 *  - Every number comes from the trace object. Missing values are omitted or
 *    shown as "—", never guessed. There is no LLM call here and no generated
 *    "inner monologue": this is deterministic template translation.
 *  - A model probability is a probability, not a promise. We say "上涨 44%"
 *    not "会涨"; high confidence only means "达到门槛", not "稳赚".
 *  - `data_degraded` / risk blocks / rejected orders / cooldowns are clearly
 *    explained as execution or data problems — "不是模型看空" when the model
 *    did not give a bearish view (or has no valid forecast at all).
 *  - Attention weights are NOT available. macro / fullmarket v2 have no
 *    attention; v3 has same-entry cross-asset attention inside the model, but
 *    live forecasts do not export weights. We never fabricate them.
 *  - Evidence attribution is honest: for the current v2/macro base models the
 *    Evidence Fabric 73 dimensions are not used at all; for v3/ALL we only
 *    state what the contract + persisted coverage say. If evidence is
 *    zero/mask or coverage is unknown we say so — "不能说事件/笔记在起作用".
 *
 * Maintenance: all copy lives in `TRANSLATION_RULES` (zh + en side by side) or
 * in the small sentence builders below. To add a new reason code, add an entry
 * to `TRANSLATION_RULES.reasonCodes` (and a matching `riskBlocks` entry if it
 * is a block code); unknown codes are humanised, never fabricated. To add a
 * factor, add `factorReasons` / `factorIds`. See docs/TRACE-LANGUAGE.md.
 *
 * Pure module: no fs, no state, no network, no side effects. Safe to unit-test.
 * Schema: d01.yuanxi.decision-explain.v1 · rules: trace-language.v1
 */

export const EXPLAIN_VERSION = 'trace-language.v1'
export const EXPLAIN_SCHEMA = 'd01.yuanxi.decision-explain.v1'
export const EXPLAIN_TRACE_SCHEMA = 'd01.yuanxi.decision-trace.v1'

// ---------------------------------------------------------------------------
// 1. Translation rules (single source of truth for copy)
// ---------------------------------------------------------------------------

const L = (zh, en) => Object.freeze({ zh, en })

export const TRANSLATION_RULES = Object.freeze({
  version: EXPLAIN_VERSION,
  updatedAt: '2026-12-18',
  rawTraceSchema: EXPLAIN_TRACE_SCHEMA,
  locales: ['zh', 'en'],
  // Tone: ok (clear/positive action), info (neutral/observing), warn (blocked / risk / data), bad (rejected / failure).
  actions: {
    open: { label: L('开仓', 'Opening'), tone: 'ok', plain: L('新开了一笔仓位；接下来由止损、目标和退出规则管理，风险预算已锁定。', 'A new position is being opened; it will be managed by stop, target and exit rules, with a fixed risk budget.') },
    hold: { label: L('继续持有', 'Hold'), tone: 'ok', plain: L('已有持仓，继续拿着；不加仓也不反手，除非触发止损、目标或退出规则。', 'An existing position stays open. No add-on and no reversal unless stop, target or an exit rule triggers.') },
    watch: { label: L('观望', 'Watch'), tone: 'info', plain: L('在看，但条件没到，先不动手。', 'Watching only: the entry conditions are not met yet.') },
    skip: { label: L('跳过', 'Skip'), tone: 'info', plain: L('这次不交易：条件不够或模型没有给出有效信号；不是看空。', 'No trade this time: conditions or model signal are not sufficient. This is not a bearish call.') },
    blocked: { label: L('暂不交易（风控/数据拦住）', 'Blocked (risk/data gate)'), tone: 'warn', plain: L('不是方向判断，而是规则、数据或风控不允许新开仓。', 'This is not a directional call: a rule, data-quality or risk gate is stopping new entries.') },
    close: { label: L('已平仓', 'Closed'), tone: 'info', plain: L('这笔仓位已经平掉，不再持有。', 'The position has been closed and is no longer held.') },
    rejected: { label: L('挂单被拒', 'Order rejected'), tone: 'bad', plain: L('下单被交易所拒绝，没有成交，也没有持仓变化。', 'The exchange rejected the order. Nothing filled and the position is unchanged.') },
    cooldown: { label: L('冷却中', 'Cooling down'), tone: 'warn', plain: L('之前挂单被拒后进入冷却，冷却结束前不再尝试；不是看空。', 'After a rejected order the system is cooling down and will not retry until it ends. This is not a bearish call.') },
    waiting: { label: L('等待', 'Waiting'), tone: 'info', plain: L('在等数据、预测、会话或订单回报，不是看多或看空。', 'Waiting for data, a forecast, the session or an order update. This is neither bullish nor bearish.') },
    unknown: { label: L('未知动作', 'Unknown action'), tone: 'info', plain: L('没有可解释的决策动作。', 'No explainable decision action.') },
  },

  // reasonCode → what it means. Keys cover every code emitted by trace.js plus
  // common block codes / aliases. Lookup is case-insensitive; unknown codes are
  // humanised ("foo_bar" → "foo bar") and labelled as unregistered.
  reasonCodes: {
    entry: { label: L('新开仓', 'New entry'), plain: L('条件达标，新开了一笔仓位。', 'Entry conditions were met and a new position was opened.') },
    position_open: { label: L('已有持仓', 'Position already open'), plain: L('已经持有这笔仓位，继续管理；不重复开仓。', 'A position is already open and stays managed; no duplicate entry.') },
    low_confidence: { label: L('模型把握不够', 'Model not confident enough'), plain: L('模型给出的把握分低于门槛，不够确定，所以不出手。', 'The model confidence is below the threshold, so it stays out.') },
    model_unavailable: { label: L('模型没有有效信号', 'No valid model signal'), plain: L('模型这次没有给出有效预测（可能没有预测行/低置信/过期/版本不符），没有可执行方向；不是看空。', 'The model has no valid forecast this time (missing, low-confidence, expired or version mismatch). No actionable direction; this is not bearish.') },
    no_forecast: { label: L('等待预测', 'No forecast row yet'), plain: L('这个标的暂时没有预测行，等待下一轮推理。', 'No forecast row exists for this symbol yet; waiting for the next inference round.') },
    awaiting_live: { label: L('等待预测落地', 'Waiting for forecast'), plain: L('这一轮的模型预测还没有写入，暂时没有可执行信号。', 'This round\u2019s live forecast has not landed yet; no actionable signal so far.') },
    model_expired: { label: L('预测已过期', 'Forecast expired'), plain: L('这轮预测已经过了有效期，不能拿来开仓。', 'The forecast is past its validity window and cannot be used for entry.') },
    version_mismatch: { label: L('版本不一致', 'Version mismatch'), plain: L('live 预测的版本和当前运行的模型版本不一致，旧信号不被采用；不是看空。', 'The live forecast version differs from the active model version, so the stale signal is not used. This is not bearish.') },
    model_flat: { label: L('模型看不清', 'Model is flat'), plain: L('模型输出“看不清/横盘”（flat），没有方向，所以空仓观望。', 'The model outputs flat — no directional view — so it stays flat.') },
    classic_flat: { label: L('经典无信号', 'No classic signal'), plain: L('经典策略没有给出入场信号，模型也不领跑，所以观望。', 'The classic strategies have no entry signal, and the model is not leading here, so it watches.') },
    below_threshold: { label: L('没到入场门槛', 'Below entry threshold'), plain: L('多空净分没有达到入场门槛，方向不够强，先观望。', 'The net score is below the entry threshold — not strong enough — so it watches.') },
    blend_below_threshold: { label: L('融合分不够', 'Blend score below threshold'), plain: L('模型和经典加权后的融合分低于阈值，冲突被权重压平，空仓观望。', 'The weighted blend of model and classic scores is below the threshold, so the conflict flattens out and it stays out.') },
    conflict_flat: { label: L('冲突/无方向 → 空仓', 'Conflict / no direction'), plain: L('模型和经典方向冲突，或融合后没有方向，按规则空仓观望。', 'Model and classic views conflict or the blend has no direction, so the rules keep it flat.') },
    not_executed: { label: L('信号达标但未成交', 'Signal qualified but not executed'), plain: L('信号已经达标，但本轮没有成交；原因见执行日志。', 'The signal qualified, but nothing was executed this round; see the execution log for why.') },
    not_opened: { label: L('信号达标但没开成', 'Qualified but no position'), plain: L('信号达标，但账本没有持仓/成交；可能是最小手数、敞口/仓位上限、待回放或可用资金不足。', 'The signal qualified, but there is no position or fill — possibly minimum size, exposure/position caps, pending replay or insufficient available funds.') },
    order_pending: { label: L('订单待成交/待回报', 'Order pending'), plain: L('订单已经报出，等待成交或回报；成交后下一轮更新。', 'The order has been sent and is waiting for a fill or acknowledgement; it updates on the next round.') },
    order_rejected: { label: L('挂单被交易所拒绝', 'Order rejected by exchange'), plain: L('最近一笔挂单被交易所拒绝，没有成交；通常是最小下单量、可用资金或交易所规则问题，不是看空。', 'The latest order was rejected by the exchange and nothing filled; usually a minimum-size, available-funds or venue-rule issue. Not a bearish call.') },
    cooldown: { label: L('拒单冷却中', 'Rejection cooldown'), plain: L('上一次挂单被拒后进入冷却，冷却结束前不再尝试开仓，避免连续被拒。', 'After the last rejected order the system cools down and will not retry until it ends, to avoid repeated rejections.') },
    session_not_running: { label: L('会话未运行', 'Session not running'), plain: L('当前交易会话没有在运行，只看不交易。', 'The trading session is not running; it only shows the latest view and does not trade.') },
    data_degraded: { label: L('行情数据降级', 'Market data degraded'), plain: L('交易用的行情数据被标记为降级（不完整/延迟或替代数据），风控暂停新开仓；不是模型看空。', 'Market data is marked degraded (incomplete, delayed or substitute data), so risk gates pause new entries. This is not a bearish model call.') },
    risk_frozen: { label: L('风控/大脑冻结', 'Risk freeze'), plain: L('风控或大脑冻结触发，暂停新开仓；已持仓仍由止损/目标管理。', 'Risk/brain freeze is active: new entries are paused; open positions are still managed by stop/target.') },
    world_block: { label: L('世界分闸门', 'World-score gate'), plain: L('世界分过弱，战略闸门暂缓新开仓；不是模型看空。', 'The world score is too weak, so the strategic gate pauses new entries. Not a model bearish call.') },
    portfolio_block: { label: L('组合风险限制', 'Portfolio risk limit'), plain: L('组合总敞口/持仓/同方向限制触发，暂停新开仓；不是模型看空。', 'Portfolio exposure / position / same-side limits are hit, so new entries are paused. Not a bearish call.') },
    manual_close: { label: L('手动平仓', 'Manual close'), plain: L('这笔仓位是手动平掉的。', 'This position was closed manually.') },
    closed_stop_loss: { label: L('止损触发', 'Stop-loss hit'), plain: L('价格触及止损位，仓位被平掉以控制亏损。', 'Price reached the stop and the position was closed to cap the loss.') },
    closed_take_profit: { label: L('止盈触发', 'Take-profit hit'), plain: L('价格触及目标位，仓位止盈平掉。', 'Price reached the target and the position was closed for profit.') },
    closed_trail: { label: L('移动止损', 'Trailing stop'), plain: L('移动止损触发，仓位被平掉。', 'The trailing stop triggered and the position was closed.') },
    closed_risk: { label: L('风险处置', 'Risk action'), plain: L('风控规则触发，仓位被减/平以控制风险。', 'A risk rule triggered and the position was reduced or closed.') },
    closed_flip: { label: L('反向翻转', 'Flip'), plain: L('信号反向，先平掉原仓位。', 'The signal flipped, so the old position was closed.') },
    closed_other: { label: L('模型/规则退出', 'Model/rule exit'), plain: L('模型或规则给出退出信号，仓位被平掉。', 'The model or a rule signalled an exit, so the position was closed.') },
    other: { label: L('其他原因', 'Other'), plain: L('见原始原因。', 'See the raw reason.') },
    // forecast staleReason values (trace.model.staleReason; also appear in reasons)
    no_valid_forecast: { label: L('没有可用预测', 'No usable forecast'), plain: L('这一轮没有可用的模型预测行（no_valid_forecast），所以模型没有方向/概率；不是看空。', 'There is no usable forecast row this round (no_valid_forecast), so the model has no direction/probability. This is not bearish.') },
    lowConf: { label: L('模型把握不够', 'Model not confident enough'), plain: L('模型给出的把握分低于门槛，不够确定，所以不出手。', 'The model confidence is below the threshold, so it stays out.') },
    expired: { label: L('预测已过期', 'Forecast expired'), plain: L('这轮预测已经过了有效期，不能拿来开仓。', 'The forecast is past its validity window and cannot be used for entry.') },
    upcoming: { label: L('等待预测落地', 'Waiting for forecast'), plain: L('这一轮的模型预测还没有写入，暂时没有可执行信号。', 'This round\u2019s live forecast has not landed yet; no actionable signal so far.') },
    deploy_inactive: { label: L('模型未部署', 'Deployment inactive'), plain: L('当前没有激活的模型部署，模型不可用；不是看空。', 'No deployment is active, so the model is unavailable. Not a bearish call.') },
    model_inactive: { label: L('模型未激活', 'Model inactive'), plain: L('模型当前未激活，模型不可用；不是看空。', 'The model is not active, so it is unavailable. Not a bearish call.') },
    unsupported: { label: L('运行环境不支持', 'Unsupported'), plain: L('当前运行环境不支持这个模型，模型不可用；不是看空。', 'The current runtime does not support this model. Not a bearish call.') },
    closed_stop_loss_alias: { label: L('止损触发', 'Stop-loss hit'), plain: L('价格触及止损位，仓位被平掉以控制亏损。', 'Price reached the stop and the position was closed to cap the loss.') },
  },

  controlModes: {
    legacy: {
      label: L('旧行为（模型/经典各管一部分）', 'Legacy (model and classic split the book)'),
      plain: L('旧行为：模型覆盖的标的由模型决定，其余交给经典策略；没有新的“谁为主/谁辅助/冲突怎么处理”规则。', 'Legacy behaviour: model-covered symbols are decided by the model, everything else by classic strategies. There are no new primary/aux/conflict rules.'),
      who: L('模型或经典单独决定，不协同', 'Model or classic decides alone; no coordination'),
    },
    classic_only: {
      label: L('仅经典（模型只观察）', 'Classic only (model observes)'),
      plain: L('交易只由经典策略决定；模型在后台观察、不参与下单。', 'Only classic strategies decide trades; the model observes and does not place orders.'),
      who: L('经典策略', 'Classic strategies'),
    },
    model_only: {
      label: L('仅模型（covered 由模型独占）', 'Model only'),
      plain: L('模型覆盖的标的只由模型决定；经典策略不参与投票。', 'For covered symbols only the model decides; classic strategies do not vote.'),
      who: L('模型', 'Model'),
    },
    model_primary: {
      label: L('模型为主（可回退经典）', 'Model primary (fallback)'),
      plain: L('模型是主决策者；模型没有有效信号时，按配置回退到经典或空仓。', 'The model is the primary decision-maker; when it has no valid signal the config falls back to classic or flat.'),
      who: L('模型', 'Model'),
    },
    model_primary_classic_aux: {
      label: L('模型为主 + 经典辅助', 'Model primary + classic auxiliary'),
      plain: L('模型是主决策者，经典策略只做辅助确认/加成；冲突时按规则处理。', 'The model leads; classic strategies only confirm or boost. Conflicts are handled by the rules.'),
      who: L('模型（经典辅助）', 'Model (classic auxiliary)'),
    },
    classic_primary_model_aux: {
      label: L('经典为主 + 模型辅助', 'Classic primary + model auxiliary'),
      plain: L('经典策略是主决策者，模型只做辅助；经典没有信号时模型默认不领跑（除非配置允许）。', 'Classic strategies lead and the model only assists; when classic is flat the model does not lead unless configured to.'),
      who: L('经典（模型辅助）', 'Classic (model auxiliary)'),
    },
    blend: {
      label: L('加权融合（blend）', 'Weighted blend'),
      plain: L('把模型分和经典分按权重加在一起，融合分过阈值才开仓；冲突会被权重压平。', 'Model and classic scores are weighted and summed; only a blend above the threshold opens a trade. Conflicts get diluted.'),
      who: L('模型 + 经典按权重', 'Model + classic weighted'),
    },
    shadow_model: {
      label: L('影子模型（经典执行）', 'Shadow model (classic executes)'),
      plain: L('模型只在后台“影子”跟随记录，实际下单仍由经典策略执行。', 'The model shadows in the background; classic strategies still execute.'),
      who: L('经典策略（模型只记录）', 'Classic (model records only)'),
    },
    shadow_classic: {
      label: L('影子经典（模型执行）', 'Shadow classic (model executes)'),
      plain: L('模型负责实际执行，经典策略在后台影子跟随记录。', 'The model executes; classic strategies shadow in the background.'),
      who: L('模型（经典只记录）', 'Model (classic records only)'),
    },
    unknown: { label: L('未知控制模式', 'Unknown control mode'), plain: L('没有可识别的控制模式，按原始 summary 理解。', 'Unrecognised control mode; see the raw summary.'), who: L('未知', 'Unknown') },
  },

  // factorReasons: classic contribution `reason` → everyday description. The
  // `side` comes from the contribution's direction, never from this table.
  factorReasons: {
    trendRiding: L('趋势跟随', 'Trend following'),
    pullbackToEma: L('趋势回踩均线', 'Trend pullback to EMA'),
    noTrend: L('趋势跟随（没趋势，不表态）', 'Trend following (no trend, stays out)'),
    pressureOnLow: L('突破指标（靠近低点承压）', 'Breakout (pressure near lows)'),
    pressureOnHigh: L('突破指标（靠近高点承压）', 'Breakout (pressure near highs)'),
    breakoutVolume: L('突破指标（放量突破）', 'Breakout (volume expansion)'),
    breakout: L('突破指标', 'Breakout'),
    insideRange: L('突破指标（区间内，不表态）', 'Breakout (inside range, stays out)'),
    followInflow: L('资金跟随（资金流入）', 'Capital follow (inflow)'),
    followOutflow: L('资金跟随（资金流出）', 'Capital follow (outflow)'),
    noFlow: L('资金跟随（资金不明显）', 'Capital follow (no clear flow)'),
    flowDivergent: L('资金跟随（分化）', 'Capital follow (divergent)'),
    calm: L('冲击/事件（平静）', 'Shock/event (calm)'),
    shockFollowThrough: L('冲击/事件（顺势延续）', 'Shock/event (follow-through)'),
    capitulationBounce: L('冲击/事件（恐慌后反弹）', 'Shock/event (capitulation bounce)'),
    confirmedEventBias: L('事件驱动（已确认事件偏向）', 'Event driven (confirmed-event bias)'),
    noEvent: L('事件驱动（没有相关事件）', 'Event driven (no matching event)'),
    longStopHuntReclaim: L('反量化（多头扫损后收回）', 'Anti-quant (long stop-hunt reclaim)'),
    shortStopHuntReclaim: L('反量化（空头扫损后收回）', 'Anti-quant (short stop-hunt reclaim)'),
    longTrapDistribution: L('反量化（多头陷阱派发）', 'Anti-quant (long trap distribution)'),
    shortSqueezeFade: L('反量化（空头挤压回落）', 'Anti-quant (short squeeze fade)'),
    blowoffFade: L('反量化（冲高回落）', 'Anti-quant (blow-off fade)'),
    overboughtFade: L('均值回归（超买回落）', 'Mean reversion (overbought fade)'),
    oversoldFade: L('均值回归（超卖反弹）', 'Mean reversion (oversold bounce)'),
    insideBands: L('均值回归（区间内，不表态）', 'Mean reversion (inside bands, stays out)'),
    rsiStretched: L('均值回归（RSI 过伸）', 'Mean reversion (RSI stretched)'),
    structureBroken: L('缠论结构（结构破坏）', 'Chan structure (structure broken)'),
    tooDeep: L('缠论结构（过深）', 'Chan structure (too deep)'),
    tooExtended: L('缠论结构（过度延伸）', 'Chan structure (too extended)'),
    trendIgnoresReversion: L('均值回归（趋势中不逆势）', 'Mean reversion (no counter-trend in trend)'),
    noChan: L('缠论结构（无结构）', 'Chan structure (no setup)'),
    noFreshPoint: L('缠论结构（无新买点）', 'Chan structure (no fresh entry)'),
    noHuntPattern: L('反量化（无扫损形态）', 'Anti-quant (no hunt pattern)'),
    balanced: L('资金/结构平衡（不表态）', 'Balanced (stays out)'),
    customScore: L('自定义规则', 'Custom rule'),
    noDerivatives: L('资金费率/拥挤度（无数据）', 'Funding/crowding (no data)'),
    longsPaying: L('资金费率（多头付费，偏空）', 'Funding (longs pay, bearish lean)'),
    shortsPaying: L('资金费率（空头付费，偏多）', 'Funding (shorts pay, bullish lean)'),
    openInterestSurge: L('持仓量激增（拥挤）', 'Open-interest surge (crowded)'),
    fundingCrowded: L('资金费率（拥挤）', 'Funding (crowded)'),
    momentum: L('动量', 'Momentum'),
    volatility: L('波动率', 'Volatility'),
    liquidity: L('流动性', 'Liquidity'),
  },
  // factorIds: fallback name when the reason string is missing/unknown.
  factorIds: {
    trend: L('趋势跟随', 'Trend following'),
    breakout: L('突破指标', 'Breakout'),
    reversion: L('均值回归', 'Mean reversion'),
    shock: L('冲击/事件', 'Shock/event'),
    funding: L('资金费率/拥挤度', 'Funding / crowding'),
    event: L('事件驱动', 'Event driven'),
    capital: L('资金跟随', 'Capital follow'),
    antiQuant: L('反量化', 'Anti-quant'),
    chan: L('缠论结构', 'Chan structure'),
    meanReversion: L('均值回归', 'Mean reversion'),
    momentum: L('动量', 'Momentum'),
    volatility: L('波动率', 'Volatility'),
    liquidity: L('流动性', 'Liquidity'),
  },

  // riskBlocks: blockReasons codes, cappedBy values and rejection/asset checks.
  riskBlocks: {
    data_degraded: { label: L('行情数据降级', 'Market data degraded'), plain: L('交易用的小时线不完整、延迟或用了替代数据；风控暂停新开仓（不影响已有持仓的止损/目标）。这不是模型看空。', 'The hourly bars needed for trading are incomplete, delayed or substituted; risk pauses new entries (existing stops/targets still apply). Not a bearish model view.') },
    risk_frozen: { label: L('风控/大脑冻结', 'Risk / brain freeze'), plain: L('风控或大脑冻结触发，暂停新开仓。', 'Risk or brain freeze is active; new entries are paused.') },
    world_block: { label: L('世界分闸门', 'World-score gate'), plain: L('世界分过弱，战略闸门暂缓新开仓。', 'The world score is too weak; the strategic gate pauses new entries.') },
    portfolio_block: { label: L('组合风险限制', 'Portfolio risk limit'), plain: L('组合总敞口、持仓数量或同方向仓位达到上限。', 'Portfolio exposure, position count or same-side limits are reached.') },
    order_pending: { label: L('订单待回放/对账', 'Order pending replay'), plain: L('有一笔订单待回放/对账，恢复前先不开新仓。', 'An order is awaiting replay/reconciliation; no new entries until recovery completes.') },
    riskMonitor: { label: L('风险监控触发', 'Risk monitor triggered'), plain: L('风险监控判定需要暂停/减仓。', 'The risk monitor says to pause or reduce.') },
    'gross-cap': { label: L('总敞口上限', 'Gross exposure cap'), plain: L('这笔仓位撞到了账户总敞口上限，所以名义金额被压到上限以内（cappedBy=gross-cap）。', 'This position hit the account gross-exposure cap, so its notional was trimmed to the limit (cappedBy=gross-cap).') },
    'symbol-cap': { label: L('单标的仓位上限', 'Per-symbol cap'), plain: L('这笔仓位撞到了单标的上限（cappedBy=symbol-cap）。', 'This position hit the per-symbol cap (cappedBy=symbol-cap).') },
    symbol: { label: L('单标的仓位上限', 'Per-symbol cap'), plain: L('这笔仓位受单标的上限约束（cappedBy=symbol）。', 'This position is constrained by the per-symbol cap (cappedBy=symbol).') },
    'min_notional': { label: L('最小下单量不足', 'Below minimum order size'), plain: L('按风险预算分到的仓位太小，低于交易所的最小下单量/最小名义金额。', 'The position size allowed by the risk budget is below the exchange minimum order size / notional.') },
    'min_lot': { label: L('最小下单量不足', 'Below minimum order size'), plain: L('按风险预算分到的仓位太小，低于交易所的最小下单量。', 'The position size allowed by the risk budget is below the exchange minimum order size.') },
    min_lot_insufficient: { label: L('最小下单量不足', 'Below minimum order size'), plain: L('按风险预算分到的仓位太小，低于交易所的最小下单量。', 'The position size allowed by the risk budget is below the exchange minimum order size.') },
    available: { label: L('可用资金不足', 'Insufficient available funds'), plain: L('账户可用资金/保证金不足，无法按计划开仓。', 'Available cash/margin is insufficient for the planned entry.') },
    insufficient_available: { label: L('可用资金不足', 'Insufficient available funds'), plain: L('账户可用资金/保证金不足，无法按计划开仓。', 'Available cash/margin is insufficient for the planned entry.') },
    unknown: { label: L('其他限制', 'Other restriction'), plain: L('被风险/执行规则限制，详见原始原因。', 'Restricted by a risk/execution rule; see the raw reason.') },
  },

  // Evidence Fabric groups (see tools/yuanshi_macro/evidence/EVIDENCE-FABRIC.md).
  // `coverageNote` reflects the audit on 2026-12-18; it is a static note, not a
  // live per-sample claim. Live per-sample coverage, when present, overrides it
  // in `evidenceNote`; absent that, we stay agnostic.
  evidenceGroups: {
    event: { label: L('事件', 'Events'), what: L('已确认的新闻/政策/地缘/公司事件的方向、概率、层级与期限', 'Confirmed news/policy/geopolitics/company events: direction, probability, layer and horizon'), coverageNote: L('仅 2026-12-17 20:00Z 起 4 个 4h 边界有值；其余为 0+缺省', 'Only 4 4h boundaries from 2026-12-17 20:00Z; otherwise 0+missing') },
    calibration: { label: L('命中率校准', 'Hit-rate calibration'), what: L('事件代理结果、官方剧本结果、宏观经验回放的命中率/Brier/样本数', 'Hit-rate/Brier/sample counts from event proxy outcomes, official scenario outcomes and macro-experience replay'), coverageNote: L('当前最连续：2026-12-04 20:00Z 起 82 个边界，来自 656 条 warmup 宏观经验', 'Most continuous today: 82 boundaries from 2026-12-04 20:00Z, from 656 warmup macro-experience rows') },
    global: { label: L('全球/大盘环境', 'Global backdrop'), what: L('世界分、风险开关、资金流、市场宽度；只有当前快照', 'World score, risk gate, capital flow and breadth; current snapshot only'), coverageNote: L('只有当前快照，历史 4h 网格全为 0', 'Current snapshot only; the historical 4h grid is all zero') },
    memory: { label: L('经验云/记忆/轨迹', 'Experience cloud / memory / traces'), what: L('memory_core 历史样本、经验、图关系、决策轨迹', 'memory_core samples, experiences, graph relations and decision traces'), coverageNote: L('4h 网格仅 4 个边界有轨迹/图值；core/经验在 4h 网格无值', 'Only 4 boundaries of trace/graph values on the 4h grid; core/experience have no values there') },
    narrative: { label: L('笔记/策略/教练', 'Notes / strategy library / coach'), what: L('交易笔记情绪与标签、策略开关/权重、自定义规则、辅助开仓记录', 'Notes sentiment/tags, strategy switches/weights, custom rules and coach records'), coverageNote: L('当前几乎全 0：笔记 0、自定义规则 0、教练 0；只有策略配置 2 维在 now 有值', 'Almost all zero today: 0 notes, 0 custom rules, 0 coach records; only 2 strategy-config dims exist at now') },
    history: { label: L('历史库', 'Archive history'), what: L('已平仓交易的胜率/盈亏、回撤、session 表现与标的级历史', 'Closed-trade win rate/PnL, drawdown, session performance and per-symbol history'), coverageNote: L('4h 网格 4 个边界；当前仅 2 笔已平仓', '4 boundaries on the 4h grid; only 2 closed trades today') },
    fills: { label: L('真实成交/滑点/手续费', 'Real fills / slippage / fees'), what: L('OKX 真实订单的手续费、滑点、拒单率与 paper 平仓', 'Fees, slippage, reject rate from real OKX orders and paper closes'), coverageNote: L('4h 网格全 0（最早成交 09:48Z 晚于网格末 08:00Z）；now 才有值', 'All zero on the 4h grid (first fill 09:48Z is after the grid end 08:00Z); values exist only at now') },
    evolution: { label: L('演化', 'Evolution'), what: L('宏观演化轮次/holdout、deploy、lineage、实验', 'Macro evolution rounds/holdout, deploy, lineage and experiments'), coverageNote: L('4h 网格 4 个边界，仅 7/9 维（lineage 等）', '4 boundaries on the 4h grid with 7/9 dims (lineage etc.)') },
  },
  evidenceGroupOrder: ['event', 'calibration', 'global', 'memory', 'narrative', 'history', 'fills', 'evolution'],

  modelFamilies: {
    macro: { label: L('宏观模型（旧 4 币）', 'Macro model (legacy 4 coins)'), plain: L('旧宏观模型：只覆盖 BTC/ETH/SOL/BNB（或少数标的），没有 Evidence Fabric 的 73 维；只输出涨/跌二分类概率。', 'Legacy macro model: covers only BTC/ETH/SOL/BNB (or a few symbols), has no Evidence Fabric dimensions and only outputs binary up/down probabilities.'), evidenceUsed: false, attention: false },
    fullmarket_v2: { label: L('全市场 v2 模型', 'Full-market v2 model'), plain: L('全市场 v2：172 个 OKX 标的，行情/横截面/市场状态/宏观/术数等特征；没有 Evidence Fabric 的 73 维；只输出涨/跌二分类概率。', 'Full-market v2: 172 OKX symbols with market/cross-sectional/macro/calendar features; no Evidence Fabric 73 dims; binary up/down probabilities only.'), evidenceUsed: false, attention: false },
    fullmarket_v3: { label: L('全证据 v3 模型', 'Full-evidence v3 model'), plain: L('全证据 v3：在全市场 v2 特征之上加入 Evidence Fabric 73 维（ALL 契约）；证据缺失按 0+mask 处理；输出可含涨/跌/横盘三分类；有 same-entry 跨资产 attention 但权重未导出。', 'Full-evidence v3: full-market v2 features plus the 73 Evidence Fabric dimensions (ALL contract); missing evidence is 0+mask; may output up/down/flat; same-entry cross-asset attention exists but weights are not exported.'), evidenceUsed: true, attention: 'not_exported' },
    mtf: { label: L('多周期模型（MTF）', 'Multi-timeframe model (MTF)'), plain: L('多周期模型：同一模型看多个时间周期，没有 Evidence Fabric 特征。', 'Multi-timeframe model: one model across several timeframes; no Evidence Fabric features.'), evidenceUsed: false, attention: false },
    unified: { label: L('统一模型（unified）', 'Unified model'), plain: L('统一模型：一个模型覆盖多周期；没有 Evidence Fabric 特征。', 'Unified model: one model across timeframes; no Evidence Fabric features.'), evidenceUsed: false, attention: false },
    unknown: { label: L('未知模型家族', 'Unknown model family'), plain: L('没有识别出模型家族；不推断它用了什么特征。', 'Model family not recognised; we do not assume which features it uses.'), evidenceUsed: false, attention: false },
  },

  glossary: {
    probability: { label: L('概率', 'Probability'), plain: L('模型对“接下来涨/跌/横盘”的估计，比如上涨 60% 意思是它认为十次里大约六次会涨——不是保证。', 'The model\u2019s estimate for up/down/flat, e.g. 60% up means about six times out of ten in its view — not a guarantee.'), technical: L('模型输出的 softmax 概率（macro/v2 为 up/down 二分类；v3 可三分类）', 'Softmax probability from the model (macro/v2 binary up/down; v3 may be 3-class)') },
    prob_up: { label: L('上涨概率', 'Probability up'), plain: L('模型估计价格往上走的概率。', 'The model\u2019s estimated chance that price rises.') },
    prob_down: { label: L('下跌概率', 'Probability down'), plain: L('模型估计价格往下走的概率。', 'The model\u2019s estimated chance that price falls.') },
    prob_flat: { label: L('横盘概率', 'Probability flat'), plain: L('三分类模型对“横着走”的估计；二分类模型没有这一项（显示为 null，不编造）。', 'Three-class models also estimate a sideways move; binary models do not have it (left null, never invented).') },
    confidence: { label: L('把握分', 'Confidence'), plain: L('模型有多确定，不是收益预测。界面用 0–100 分表示：例如 confidence 0.043 = 4.3 分。分数越高只代表方向更明确，不代表一定赚。', 'How decisive the model is, not an expected return. Shown on a 0–100 scale: confidence 0.043 = 4.3 points. Higher only means a clearer directional view, not profit.'), technical: L('confidence = |概率−50%|（或模型导出的同口径量），0–1；界面 ×100 成“分”', 'confidence = |probability − 50%| (or the model\u2019s equivalent), 0–1; UI multiplies by 100') },
    threshold: { label: L('门槛', 'Threshold'), plain: L('“把握分”要超过这条线才被当作高置信信号去交易；门槛来自当前部署的模型阈值（如 14.3 分）。', 'The confidence level a signal must clear to count as high-confidence. It comes from the deployed model threshold (e.g. 14.3 points).'), technical: L('deploy/report threshold，对 confidence（|p−0.5|）或 highConf 规则生效；本 trace 取 trace.model.threshold', 'deploy/report threshold applied to confidence (|p−0.5|) / highConf rule; trace uses trace.model.threshold') },
    high_conf: { label: L('高置信', 'High confidence'), plain: L('把握分达到门槛，才算“高置信信号”；达到门槛也仍可能看错，不是稳赚。', 'A signal whose confidence clears the threshold. Even high-confidence signals can be wrong; it is not a sure win.') },
    net: { label: L('多空净分', 'Net score'), plain: L('把各个经典策略的看多/看空票按权重加总后得到的一个数：正数偏多、负数偏空、接近 0 是分歧。', 'A weighted sum of the classic strategies\u2019 bullish/bearish votes: positive leans long, negative leans short, near zero is indecisive.'), technical: L('signal.baseNet / control.classicNet；单位与 conviction 相同，阈值通常 ~0.24', 'signal.baseNet / control.classicNet, same unit as conviction; entry threshold is usually ~0.24') },
    conviction: { label: L('把握程度（经典/最终）', 'Conviction'), plain: L('经典策略或最终决策对方向的确定程度，数值越大越“有把握”；不等于胜率。', 'How strongly the classic strategies or the final decision lean; a larger number means more conviction, not win rate.') },
    threshold_classic: { label: L('经典入场门槛', 'Classic entry threshold'), plain: L('经典策略净分的绝对值要超过这个数才考虑开仓；低于门槛就只是观望。', 'The absolute net score classic strategies must exceed to consider an entry; below it they just watch.') },
    world_score: { label: L('世界分', 'World score'), plain: L('把风险偏好、流动性和市场宽度合成的一个环境分（约 −1 到 +1）。它只用来调风险预算或暂停新开仓，不预测涨跌。', 'A composite of risk appetite, liquidity and breadth (about −1 to +1). It only tunes risk budget or pauses new entries; it does not forecast price.'), technical: L('snapshot.market.world / core.world；strategicScale: >0.15→1.15, <−0.15→0.6, <−0.6→block', 'snapshot.market.world / core.world; strategicScale: >0.15→1.15, <−0.15→0.6, <−0.6→block') },
    event_bias: { label: L('事件偏向', 'Event bias'), plain: L('经典规则把已确认事件按方向、概率、层级加权后的净偏向；正偏多、负偏空。它和 v3 证据层的事件特征是两回事。', 'A weighted net bias from confirmed events (direction, probability, layer) used by classic rules. Positive leans bullish. This is separate from the v3 evidence-layer event features.'), technical: L('world/events.js eventBias(key)；仅经典 event 策略/风控摘要使用，不是模型 attention', 'world/events.js eventBias(key); classic event rule / risk summary only, not model attention') },
    atr: { label: L('ATR（平均波动）', 'ATR (average true range)'), plain: L('最近一段时间价格平均波动多大；用来量“正常波动”和定止损距离。', 'How much price typically moves over a recent window; used to size stops and judge normal noise.'), technical: L('item.features.atr（价格单位）；atr/price 可转成百分比', 'item.features.atr (price units); atr/price gives a percentage') },
    stop_distance: { label: L('止损距离', 'Stop distance'), plain: L('入场价到止损价差多少；括号里是它占入场价的百分比。止损越近，越容易被日常波动扫掉。', 'The gap between entry and stop; the percentage is relative to entry. A tighter stop is easier to get hit by normal noise.') },
    r_multiple: { label: L('风险回报比（R 倍数）', 'Risk/reward (R multiple)'), plain: L('目标距离 ÷ 止损距离。比如 2.1 倍表示赚的目标是亏的风险的 2.1 倍；不是胜率，也不是保证。', 'Target distance divided by stop distance. 2.1x means the profit target is 2.1 times the risk; not a win rate or guarantee.'), technical: L('(target1 − entry) / (entry − stop)', '(target1 − entry) / (entry − stop)') },
    risk_budget: { label: L('风险预算', 'Risk budget'), plain: L('这笔交易最多打算亏多少钱（U 为单位），到止损就大致亏这么多；实际还会受滑点、手续费、跳空影响。', 'The most this trade is meant to lose (in U) if the stop holds; slippage, fees and gaps can make it worse.'), technical: L('position.riskBudget（仅持仓有真实值）或 risk.riskBudgetEstimate（估算）', 'position.riskBudget (actual, only with a position) or risk.riskBudgetEstimate (estimate)') },
    capped_by: { label: L('仓位被什么限制', 'What capped the size'), plain: L('这笔仓位最终下多少，被哪个上限卡住了：总敞口、单标的上限等。', 'Which limit trimmed the final position size: gross exposure, per-symbol cap, etc.') },
    leverage: { label: L('杠杆', 'Leverage'), plain: L('10 倍杠杆表示用 1 份保证金控制 10 份仓位；盈亏和风险都放大 10 倍。价格反向约 10% 理论上就会亏掉保证金（未计手续费/滑点），可能被强制平仓。', '10x leverage controls 10 units of position with 1 unit of margin: both gains and losses are magnified 10x. A roughly 10% adverse move can wipe out the margin (before fees/slippage) and trigger liquidation.'), technical: L('position.leverage / config.margin.leverage / risk.leverage', 'position.leverage / config.margin.leverage / risk.leverage') },
    evidence_mask: { label: L('证据 mask（有没有值）', 'Evidence mask'), plain: L('证据特征里，有数据的维度 mask=1、缺失的 mask=0 并把值填 0。mask=0 表示“这次没这条信息”，不是“中性/没影响”。', 'For each evidence feature, mask=1 means a value exists; missing ones are 0 with mask=0. mask=0 means "no such information this time", not "neutral / no effect".'), technical: L('EvidenceRecord.available_at ≤ entry 且 outcome resolved_at ≤ entry 才可见；缺失=0+mask0', 'Visible only when available_at ≤ entry and outcome resolved_at ≤ entry; missing = 0 + mask 0') },
    attention: { label: L('注意力权重', 'Attention weights'), plain: L('有些模型内部会给不同标的/特征分配“注意力”。本系统目前没有把权重导出来，所以这里看不到，也不会编造。', 'Some models assign internal attention weights across assets/features. This system does not export them, so none are shown and none are invented.'), technical: L('macro/v2 无 attention；v3 仅训练侧 same-entry cross-asset attention，live 未导出 → attention.available=false', 'macro/v2 have no attention; v3 only has same-entry cross-asset attention inside the model and live does not export it → attention.available=false') },
    data_degraded: { label: L('行情数据降级', 'Market data degraded'), plain: L('交易需要的 1 小时 K 线不完整、延迟或用了替代数据。此时风控会暂停新开仓；这是数据/风控问题，不是模型看空。', 'The hourly bars needed for trading are incomplete, delayed or substituted. Risk then pauses new entries. This is a data/risk issue, not a bearish model call.'), technical: L('item.dataQuality !== "live" → risk.blockReasons code data_degraded → action blocked', 'item.dataQuality !== "live" → risk.blockReasons code data_degraded → action blocked') },
    control_mode: { label: L('控制模式', 'Control mode'), plain: L('决定“模型和经典策略谁说了算”：模型为主、经典为主、加权融合、影子等；不同模式下同一组信号可能开出不同结果。', 'Who decides between the model and classic strategies: model-primary, classic-primary, blend, shadow, etc. The same signals can lead to different actions in different modes.') },
    legacy: { label: L('旧行为（legacy）', 'Legacy behaviour'), plain: L('没有启用新的协同规则：模型覆盖的标的由模型执行，其余交给经典策略。', 'The new coordination rules are off: model-covered symbols are executed by the model, the rest by classic strategies.') },
    factor: { label: L('经典因子', 'Classic factor'), plain: L('经典策略里的一条投票规则（趋势、突破、资金、事件等），每条给出一个方向和一个分数；把前几条列出来，方便看“为什么经典这么想”。', 'One voting rule inside the classic strategies (trend, breakout, capital, event…), each giving a direction and a score. The top few are listed so you can see why classic thinks so.'), technical: L('signal.contributions[].{id,reason,direction,score}（不含 yuanshi/model 自己）', 'signal.contributions[].{id,reason,direction,score} (excluding the yuanshi/model row itself)') },
    evidence_zero: { label: L('证据有效维度 0', 'Zero effective evidence'), plain: L('v3 的 73 维证据这次全按缺失（0+mask=0）处理，模型没有用到它们；不能据此说事件/笔记在起作用，也不代表模型看空。', 'All 73 evidence dimensions were treated as missing (0 + mask 0) this time, so the model did not use them. Do not claim events/notes are driving the call; this is not bearish.'), technical: L('evidenceMode=zero-mask / availableRows=0 / evidence coverage all 0；缺失=0+mask0', 'evidenceMode=zero-mask / availableRows=0 / evidence coverage all 0; missing = 0 + mask 0') },
    prob_not_certainty: { label: L('概率不是保证', 'Probabilities are not promises'), plain: L('模型给的是概率和规则结论，不是保证；即使把握分达到门槛，也可能看错、也可能亏钱。', 'The model gives probabilities and rule-based conclusions, not guarantees; even a high-confidence signal can be wrong or lose money.') },
    model_family: { label: L('模型家族', 'Model family'), plain: L('这一轮是哪种模型在判断：旧宏观、全市场 v2 还是全证据 v3。不同家族用的特征和概率类型不同。', 'Which model family is deciding: legacy macro, full-market v2 or full-evidence v3. Different families use different features and probability types.') },
  },
})

// ---------------------------------------------------------------------------
// 2. Small utilities
// ---------------------------------------------------------------------------

const EN_LOCALE = /^en/i
const isEn = locale => EN_LOCALE.test(String(locale ?? ''))
const normLocale = locale => (isEn(locale) ? 'en' : 'zh')
const tr = (entry, locale) => {
  if (entry == null) return ''
  if (typeof entry === 'string') return entry
  return entry[locale] ?? entry.zh ?? entry.en ?? ''
}
const isObj = v => v != null && typeof v === 'object' && !Array.isArray(v)
const numOrNull = v => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
const safeArr = v => (Array.isArray(v) ? v : [])
const asObj = v => (isObj(v) ? v : {})
const upper = v => String(v ?? '').trim().toUpperCase()
const stripUsdt = v => String(v ?? '').trim().toUpperCase().replace(/(?:-USDT-SWAP|\/USDT|_USDT|-USDT|USDT)$/, '')

/** Format a price with enough precision for both BTC (~44k) and JELLY (~0.068). */
export function fmtPrice(value) {
  const n = numOrNull(value)
  if (n === null) return '—'
  const abs = Math.abs(n)
  let s
  if (abs >= 1000) s = n.toFixed(2)
  else if (abs >= 1) s = n.toFixed(2)
  else if (abs >= 0.01) s = n.toFixed(4)
  else s = n.toFixed(6)
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '')
  if (abs >= 1 && !s.includes('.')) s += '.00'
  return s
}

/** Format a probability 0–1 as a percentage string ("44%" / "44.3%"). */
export function fmtProb(value) {
  const n = numOrNull(value)
  if (n === null) return '—'
  const pct = n * 100
  if (Math.abs(pct - Math.round(pct)) < 0.05) return `${Math.round(pct)}%`
  return `${pct.toFixed(1)}%`
}

/** confidence / threshold (0–1) → "4.3 分" (points out of 100). */
export function fmtPoints(value) {
  const n = numOrNull(value)
  if (n === null) return '—'
  return `${(n * 100).toFixed(1)} 分`
}

/** Percentage-of-price, e.g. stop distance 1.34 on 260.18 → "0.52%". */
export function fmtPct(value) {
  const n = numOrNull(value)
  if (n === null) return '—'
  return `${Math.abs(n).toFixed(Math.abs(n) < 1 ? 2 : 1)}%`
}

/** 2.1x style multiple. */
export function fmtX(value) {
  const n = numOrNull(value)
  if (n === null) return '—'
  return `${n.toFixed(2)}x`
}

const pad2 = n => String(n).padStart(2, '0')
/** Local HH:mm of an epoch-ms timestamp (runtime local timezone). */
export function fmtClock(ms) {
  const n = numOrNull(ms)
  if (n === null) return '—'
  const d = new Date(n)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function humaniseCode(code) {
  return String(code ?? '')
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .replace(/^./, c => c.toUpperCase())
}

function dirText(direction, locale, { position = false } = {}) {
  const d = String(direction ?? '').toLowerCase()
  const zh = position
    ? (d === 'long' ? '多单' : d === 'short' ? '空单' : '持仓')
    : (d === 'long' ? '偏多' : d === 'short' ? '偏空' : d === 'flat' ? '看不清/空仓' : '—')
  const en = position
    ? (d === 'long' ? 'long' : d === 'short' ? 'short' : 'position')
    : (d === 'long' ? 'bullish' : d === 'short' ? 'bearish' : d === 'flat' ? 'flat/neutral' : '—')
  return locale === 'en' ? en : zh
}

function sideWord(direction, locale) {
  const d = String(direction ?? '').toLowerCase()
  if (locale === 'en') return d === 'long' ? 'long' : d === 'short' ? 'short' : 'flat'
  return d === 'long' ? '做多' : d === 'short' ? '做空' : '空仓'
}

function qtyText(value) {
  const n = numOrNull(value)
  if (n === null) return '—'
  const s = String(Number(n.toFixed(6)))
  return s
}

function closeReasonKey(reason, code) {
  const s = String(reason ?? '')
  if (/manual/i.test(s)) return 'manual_close'
  if (/stop-loss|stoploss|stop_loss/i.test(s)) return 'closed_stop_loss'
  if (/take-profit|takeprofit|target/i.test(s)) return 'closed_take_profit'
  if (/trail/i.test(s)) return 'closed_trail'
  if (/session-stop/i.test(s)) return 'closed_other'
  if (/risk|lock|derisk/i.test(s)) return 'closed_risk'
  if (/flip/i.test(s)) return 'closed_flip'
  if (/model-flat|model-unavailable|model/i.test(s)) return 'closed_other'
  if (/deadline/i.test(s)) return 'closed_other'
  return ['manual_close', 'closed_stop_loss', 'closed_take_profit', 'closed_trail', 'closed_risk', 'closed_flip', 'closed_other'].includes(String(code)) ? String(code) : 'closed_other'
}

/** Classify an order error string (zh/en raw from exchange/risk layer). */
function orderErrorInfo(raw, locale) {
  const s = String(raw ?? '').trim()
  const low = s.toLowerCase()
  const has = (re) => re.test(s) || re.test(low)
  if (!s) {
    return locale === 'en'
      ? { code: 'other', short: 'the exchange rejected the order', detail: 'No error text was recorded.' }
      : { code: 'other', short: '被交易所拒绝', detail: '没有记录具体的拒绝原因。' }
  }
  if (has(/最小|min(?:imum)?\s*(?:order|size|qty|lot|notional)|min.?lot|lot size|张|contract/i)) {
    // include the raw min-size hint when it is short and readable
    const hint = s.length <= 120 ? s : `${s.slice(0, 117)}…`
    return locale === 'en'
      ? { code: 'min_lot', short: 'below the exchange minimum order size', detail: 'The position size allowed by the risk budget was too small for the exchange minimum lot.', raw: hint }
      : { code: 'min_lot', short: '最小下单量不足', detail: `按风险预算分到的仓位太小，低于交易所要求的最小下单量（${hint}）。`, raw: hint }
  }
  if (has(/available|insufficient|余额|可用|资金不足|margin|保证金/i)) {
    return locale === 'en'
      ? { code: 'available', short: 'insufficient available funds', detail: 'Available cash or margin was not enough for the planned order.' }
      : { code: 'available', short: '可用资金不足', detail: '账户可用资金/保证金不足以按计划下单。' }
  }
  if (has(/price|tick|precision|价格|精度|偏离|deviation/i)) {
    return locale === 'en'
      ? { code: 'price', short: 'price/price-precision rule rejected the order', detail: 'The exchange rejected the order because of price or tick-size rules.' }
      : { code: 'price', short: '价格/精度不符合交易所规则', detail: '交易所因价格、最小变动价位或精度规则拒绝了订单。' }
  }
  if (has(/reduce.?only|position|仓位|只减仓/i)) {
    return locale === 'en'
      ? { code: 'position', short: 'position/reduce-only rule rejected the order', detail: 'The exchange rejected the order because of a position or reduce-only rule.' }
      : { code: 'position', short: '仓位/只减仓规则冲突', detail: '交易所因仓位或只减仓规则拒绝了订单。' }
  }
  const hint = s.length <= 100 ? s : `${s.slice(0, 97)}…`
  return locale === 'en'
    ? { code: 'other', short: 'the exchange rejected the order', detail: 'The exchange did not give a more specific reason we can translate.' }
    : { code: 'other', short: '被交易所拒绝', detail: `交易所给出的原因：${hint}` }
}

// ---------------------------------------------------------------------------
// 3. Rule translators (public)
// ---------------------------------------------------------------------------

function lookupReason(code) {
  const key = String(code ?? '').trim()
  const table = TRANSLATION_RULES.reasonCodes
  if (key && table[key]) return { entry: table[key], known: true, code: key }
  const lower = key.toLowerCase()
  for (const k of Object.keys(table)) {
    if (k.toLowerCase() === lower) return { entry: table[k], known: true, code: k }
  }
  // aliases used by older callers / block codes
  const alias = {
    rejected: 'order_rejected',
    lowconf: 'low_confidence',
    low_conf: 'low_confidence',
    stale: 'model_unavailable',
    risk_blocked: 'risk_frozen',
    trading_disabled: 'risk_frozen',
    no_model: 'model_unavailable',
    session_stopped: 'session_not_running',
    session_stop: 'session_not_running',
    min_notional: 'order_rejected',
    min_lot: 'order_rejected',
    risk_frozen: 'risk_frozen',
    world_block: 'world_block',
    portfolio_block: 'portfolio_block',
  }
  if (alias[lower]) return { entry: table[alias[lower]], known: true, code: alias[lower] }
  return { entry: null, known: false, code: key || 'other' }
}

/** Translate a reasonCode → {code, known, label, plain}. Unknown codes are humanised, never invented. */
export function translateReasonCode(code, locale = 'zh') {
  const lc = normLocale(locale)
  const hit = lookupReason(code)
  if (hit.entry) return { code: hit.code, known: true, label: tr(hit.entry.label, lc), plain: tr(hit.entry.plain, lc) }
  const human = humaniseCode(code) || (lc === 'en' ? 'Unknown reason' : '未知原因')
  return {
    code: hit.code, known: false,
    label: human,
    plain: lc === 'en'
      ? `Unregistered reason code ${hit.code ? `"${hit.code}"` : ''}; showing it as "${human}" without inventing a meaning. See the raw trace reason.`
      : `未登记的 reason code${hit.code ? `「${hit.code}」` : ''}；这里只按字面显示为「${human}」，不编造含义，请对照原始 reason。`,
  }
}

/** Translate an action → {action, known, label, plain, tone}. */
export function translateAction(action, locale = 'zh') {
  const lc = normLocale(locale)
  const key = String(action ?? '').trim().toLowerCase()
  const entry = TRANSLATION_RULES.actions[key]
  if (entry) return { action: key, known: true, label: tr(entry.label, lc), plain: tr(entry.plain, lc), tone: entry.tone }
  const human = humaniseCode(key) || (lc === 'en' ? 'Unknown action' : '未知动作')
  return { action: key || 'unknown', known: false, label: human, plain: tr(TRANSLATION_RULES.actions.unknown.plain, lc), tone: 'info' }
}

/**
 * Translate a classic contribution (topContributions[]) into a phrase:
 *   zh: "趋势跟随说空（-0.70，最强）" / "冲击/事件（平静）（中性）"
 *   en: "Trend following leans short (-0.70, strongest)"
 * `contribution.reason` is the authoritative key; unknown reasons are humanised
 * and marked as unregistered (we never guess what an unknown factor means).
 */
export function translateFactor(contribution, locale = 'zh', opts = {}) {
  const lc = normLocale(locale)
  const c = isObj(contribution) ? contribution : {}
  const o = isObj(opts) ? opts : {}
  const id = String(c.id ?? '').trim()
  const reason = String(c.reason ?? '').trim()
  const reasonEntry = reason ? TRANSLATION_RULES.factorReasons[reason] : null
  const idEntry = id ? TRANSLATION_RULES.factorIds[id] : null
  const known = Boolean(reasonEntry || idEntry)
  let name
  if (reasonEntry) name = tr(reasonEntry, lc)
  else if (idEntry) name = tr(idEntry, lc)
  else if (reason) name = humaniseCode(reason)
  else if (id) name = humaniseCode(id)
  else name = lc === 'en' ? 'Unnamed factor' : '未命名因子'
  if (!known && (reason || id)) {
    name = lc === 'en' ? `${name} (unregistered factor)` : `${name}（未登记因子）`
  }
  const direction = numOrNull(c.direction)
  const side = c.side ?? (direction == null ? null : direction > 0 ? 'long' : direction < 0 ? 'short' : null)
  const score = numOrNull(c.score)
  const scoreTxt = score == null ? '' : (score > 0 ? `+${score.toFixed(2)}` : score.toFixed(2))
  if (lc === 'en') {
    if (side === 'long') return `${name} leans long${score == null ? '' : ` (${scoreTxt}${o.rank === 0 ? ', strongest' : ''})`}`
    if (side === 'short') return `${name} leans short${score == null ? '' : ` (${scoreTxt}${o.rank === 0 ? ', strongest' : ''})`}`
    return `${name} (neutral${score == null || score === 0 ? '' : `, ${scoreTxt}`})`
  }
  if (side === 'long') return `${name}说多${score == null ? '' : `（${scoreTxt}${o.rank === 0 ? '，最强' : ''}）`}`
  if (side === 'short') return `${name}说空${score == null ? '' : `（${scoreTxt}${o.rank === 0 ? '，最强' : ''}）`}`
  return `${name}（中性${score == null || score === 0 ? '' : `，${scoreTxt}`}）`
}

// ---------------------------------------------------------------------------
// 4. Trace field extraction + derived descriptions
// ---------------------------------------------------------------------------

const FAMILY_KEYS = ['fullmarket_v3', 'fullmarket_v2', 'macro', 'mtf', 'unified']

function resolveFamily(trace) {
  const model = asObj(trace?.model)
  const inputs = asObj(trace?.inputs)
  const ev = asObj(inputs.evidence)
  const fc = asObj(inputs.featureContract)
  const contractName = String(fc.name ?? fc.featureSet ?? '').toLowerCase()
  const familyRaw = String(model.family ?? '').toLowerCase()
  const evidenceDim = numOrNull(ev.evidenceDim) ?? numOrNull(fc.evidenceDim) ?? 0
  const allEvidence = ev.allEvidence === true || fc.allEvidence === true || contractName === 'all'
  let key
  if (familyRaw === 'fullmarket_v3' || allEvidence || evidenceDim > 0) key = 'fullmarket_v3'
  else if (familyRaw === 'macro' || familyRaw === 'ys-macro' || familyRaw.includes('macro')) key = 'macro'
  else if (familyRaw === 'mtf') key = 'mtf'
  else if (familyRaw === 'unified') key = 'unified'
  else if (familyRaw === 'fullmarket_v2' || familyRaw === 'fullmarket' || familyRaw === 'market' || familyRaw === '' && (contractName === 'market' || contractName === 'fullmarket')) key = 'fullmarket_v2'
  else if (FAMILY_KEYS.includes(familyRaw)) key = familyRaw
  else key = 'unknown'
  return { key, meta: TRANSLATION_RULES.modelFamilies[key] ?? TRANSLATION_RULES.modelFamilies.unknown, allEvidence, evidenceDim, contractName }
}

function evidenceSummary(trace, family) {
  const inputs = asObj(trace?.inputs)
  const ev = asObj(inputs.evidence)
  const traceModel = asObj(trace?.model)
  // coverage may be persisted on inputs.evidence.coverage, evidenceCoverage, or the model view;
  // evidenceMode may sit on inputs.evidence or model. Read only what exists.
  const cov = asObj(ev.coverage ?? ev.evidenceCoverage ?? traceModel.evidenceCoverage ?? null)
  const evidenceDim = numOrNull(ev.evidenceDim) ?? numOrNull(asObj(inputs.featureContract).evidenceDim)
  const groupKeys = TRANSLATION_RULES.evidenceGroupOrder
  const groupsCovRaw = cov.groups ?? cov.by_group ?? cov.evidenceGroups ?? cov.featureGroups ?? null
  const availableGroups = []
  if (isObj(groupsCovRaw)) {
    for (const [k, v] of Object.entries(groupsCovRaw)) {
      const n = isObj(v)
        ? (numOrNull(v.availableRows) ?? numOrNull(v.maskedCells) ?? numOrNull(v.available) ?? numOrNull(v.nonzero) ?? numOrNull(v.ratio))
        : numOrNull(v)
      if (n != null && n > 0) availableGroups.push(k)
    }
  }
  const modeRaw = String(ev.evidenceMode ?? traceModel.evidenceMode ?? cov.evidenceMode ?? cov.mode ?? cov.evidence_mode ?? '').toLowerCase()
  const availableRows = numOrNull(cov.availableRows ?? cov.effectiveRows ?? cov.rowsAvailable ?? cov.available_rows)
  const effectiveDims = numOrNull(cov.effectiveDims ?? cov.activeDims ?? cov.nonzeroDims ?? cov.nonzero ?? cov.availableDims)
  const zeroFlag = cov.zeroMask === true || cov.zero === true || cov.allZero === true || cov.zero_mask === true ||
    /zero/.test(modeRaw) || (availableRows != null && availableRows === 0) ||
    (effectiveDims != null && effectiveDims === 0) ||
    (isObj(groupsCovRaw) && Object.keys(groupsCovRaw).length > 0 && availableGroups.length === 0)
  const unknown = !zeroFlag && availableGroups.length === 0 && availableRows == null && effectiveDims == null
  const isV3Family = family?.key === 'fullmarket_v3' || family?.meta?.evidenceUsed === true || family?.evidenceUsed === true
  return {
    mode: isV3Family ? 'v3' : 'non_v3',
    evidenceDim: evidenceDim ?? (isV3Family ? 73 : null),
    hasCoverage: Object.keys(cov).length > 0,
    coverage: cov,
    availableGroups: groupKeys.filter(g => availableGroups.includes(g)).concat(availableGroups.filter(g => !groupKeys.includes(g))),
    zero: zeroFlag,
    unknown,
    availableRows,
    effectiveDims,
    modeRaw,
  }
}

function describeModel(trace, locale) {
  const m = asObj(trace?.model)
  const family = resolveFamily(trace)
  const covered = m.covered === true
  const present = m.present === true || covered || m.valid === true || m.version != null
  const valid = m.valid === true
  const direction = m.direction ?? null
  const up = numOrNull(m.probUp)
  const down = numOrNull(m.probDown)
  const flat = numOrNull(m.probFlat)
  const confidence = numOrNull(m.confidence)
  const threshold = numOrNull(m.threshold)
  const highConf = m.highConf === true ? true : (m.highConf === false ? false : null)
  const hasProbs = up != null || down != null || flat != null
  const probSource = m.probSource ?? (flat != null ? 'trinary' : (hasProbs ? 'binary_up_down' : null))

  const probsText = (() => {
    if (!hasProbs) return ''
    if (locale === 'en') {
      const parts = []
      if (up != null) parts.push(`${fmtProb(up)} up`)
      if (down != null) parts.push(`${fmtProb(down)} down`)
      if (flat != null) parts.push(`${fmtProb(flat)} flat`)
      return parts.join(', ')
    }
    const parts = []
    if (up != null) parts.push(`上涨 ${fmtProb(up)}`)
    if (down != null) parts.push(`下跌 ${fmtProb(down)}`)
    if (flat != null) parts.push(`横盘 ${fmtProb(flat)}`)
    return parts.join('、')
  })()
  const confText = (() => {
    if (confidence == null && threshold == null) return ''
    const c = confidence == null ? null : fmtPoints(confidence)
    const t = threshold == null ? null : fmtPoints(threshold)
    if (locale === 'en') {
      if (c && t) return `confidence ${c.replace(' 分', '')} vs threshold ${t.replace(' 分', '')}`
      if (c) return `confidence ${c.replace(' 分', '')}`
      return `threshold ${t.replace(' 分', '')}`
    }
    if (c && t) return `把握 ${c}，门槛 ${t}`
    if (c) return `把握 ${c}`
    return `门槛 ${t}`
  })()
  const staleReason = m.staleReason ?? null
  const staleMap = {
    low_confidence: { zh: '模型把握不够（low_confidence），不交易', en: 'model confidence is below the threshold (low_confidence)' },
    lowConf: { zh: '模型把握不够（lowConf），不交易', en: 'model confidence is below the threshold (lowConf)' },
    expired: { zh: '预测已过期（expired），不采用', en: 'the forecast expired (expired) and is not used' },
    version_mismatch: { zh: '预测版本与当前运行版本不一致（version_mismatch），不采用', en: 'the forecast version does not match the active model version (version_mismatch)' },
    awaiting_live: { zh: '这一轮 live 预测还没落地（awaiting_live）', en: 'this round\u2019s live forecast has not landed yet (awaiting_live)' },
    upcoming: { zh: '这一轮 live 预测还没落地（upcoming）', en: 'this round\u2019s live forecast has not landed yet (upcoming)' },
    no_forecast: { zh: '这个标的暂时没有预测行（no_forecast）', en: 'there is no forecast row for this symbol yet (no_forecast)' },
    deploy_inactive: { zh: '当前没有激活的部署（deploy_inactive）', en: 'no active deployment (deploy_inactive)' },
    model_inactive: { zh: '模型未激活（model_inactive）', en: 'the model is not active (model_inactive)' },
    unsupported: { zh: '当前运行环境不支持这个模型（unsupported）', en: 'the current runtime does not support this model (unsupported)' },
    no_valid_forecast: { zh: '这一轮没有可用的预测行（no_valid_forecast）', en: 'there is no usable forecast row this round (no_valid_forecast)' },
  }
  const staleText = staleReason
    ? (staleMap[staleReason]?.[locale] ?? (locale === 'en' ? `no valid forecast (${staleReason})` : `没有有效预测（${staleReason}）`))
    : (locale === 'en' ? 'no valid forecast this round' : '这一轮没有有效预测')

  let text = ''
  let tone = 'info'
  let short = ''
  if (present && covered) {
    if (valid) {
      const dirTxt = dirText(direction, locale)
      const confLine = confText ? (locale === 'en' ? `; ${confText}` : `；${confText}`) : ''
      const highTxt = highConf === true
        ? (locale === 'en' ? '. It clears the threshold and is flagged high-confidence.' : '，达到门槛，属于高置信信号。')
        : highConf === false
          ? (locale === 'en' ? '. It is below the threshold, so it is not a high-confidence signal.' : '，低于门槛，不算高置信信号。')
          : '.'
      const binaryNote = probSource === 'binary_up_down' && locale === 'en' ? ' (binary model: only up/down, no flat probability)' : probSource === 'binary_up_down' ? '（二分类：只有涨/跌，没有横盘概率）' : ''
      if (hasProbs) {
        text = locale === 'en'
          ? `The model (${family.meta.label.en}${m.version ? `, ${m.version}` : ''}) estimates ${probsText}; direction: ${dirTxt}${confLine}${highTxt}${binaryNote}`
          : `模型（${family.meta.label.zh}${m.version ? `，版本 ${m.version}` : ''}）认为${probsText}；方向：${dirTxt}${confLine}${highTxt}${binaryNote}`
        short = locale === 'en' ? `${probsText}; ${dirTxt}; ${confText}` : `认为${probsText}，${dirTxt}；${confText}`
      } else {
        text = locale === 'en'
          ? `The model (${family.meta.label.en}${m.version ? `, ${m.version}` : ''}) gives direction: ${dirTxt}${confLine}${highTxt} (no probability values were recorded in the trace).`
          : `模型（${family.meta.label.zh}${m.version ? `，版本 ${m.version}` : ''}）方向：${dirTxt}${confLine}${highTxt}（trace 没有记录概率值）。`
        short = locale === 'en' ? `${dirTxt}; ${confText}` : `${dirTxt}；${confText}`
      }
      tone = highConf === true ? 'ok' : 'warn'
    } else {
      // Only show "raw confidence" when a confidence value was actually recorded;
      // a threshold alone is not a raw confidence reading.
      const rawConf = confidence != null
        ? (locale === 'en' ? `(raw ${confText}) ` : `（原始 ${confText}）`)
        : (threshold != null ? (locale === 'en' ? `(threshold ${fmtPoints(threshold).replace(' 分', '')}) ` : `（门槛 ${fmtPoints(threshold)}）`) : '')
      text = locale === 'en'
        ? `The model has no valid forecast for ${trace?.label ?? trace?.key ?? 'this symbol'} this round: ${staleText}. ${rawConf}It gives no actionable direction — this is not a bearish call.`
        : `模型这次没有给出有效预测：${staleText}。${rawConf}所以没有可执行的方向——这不是看空。`
      short = locale === 'en' ? `no valid forecast (${staleReason ?? 'no_valid_forecast'}), not bearish` : `没有有效预测（${staleReason ?? 'no_valid_forecast'}），不是看空`
      tone = 'warn'
    }
  } else {
    text = locale === 'en'
      ? `${trace?.label ?? trace?.key ?? 'This symbol'} is not covered by the current model (${family.meta.label.en}). Under legacy/classic rules the classic strategies handle it; the model gives no view, so this is not a bearish call.`
      : `${trace?.label ?? trace?.key ?? '这只标的'}不在当前模型的覆盖范围（${family.meta.label.zh}）；旧行为下由经典策略来判断。模型这次没有给观点，所以不是看空。`
    short = locale === 'en' ? 'not covered by the model; classic handles it' : '不在模型覆盖内，由经典策略判断'
    tone = 'info'
  }
  return { text, tone, short, present, covered, valid, direction, up, down, flat, confidence, threshold, highConf, hasProbs, probsText, confText, probSource, staleReason, family, evidenceUsed: family.meta?.evidenceUsed === true }
}

const CLASSIC_DIR_WORD = { long: '偏多', short: '偏空', flat: '不表态', null: '—' }
// English regime labels (the trace's regimeLabel is Chinese-only; never leak it into en copy).
const REGIME_EN = { trendUp: 'uptrend', trendDown: 'downtrend', range: 'range-bound', breakUp: 'breakout up', breakDown: 'breakdown', volatile: 'high volatility', compression: 'compression', shock: 'shock' }

function describeClassic(trace, locale) {
  const inputs = asObj(trace?.inputs)
  const classic = asObj(inputs.classic)
  const rows = safeArr(classic.topContributions)
  const net = numOrNull(classic.net)
  const threshold = numOrNull(classic.threshold)
  const conviction = numOrNull(classic.conviction)
  const direction = classic.direction ?? null
  const hasClassic = net != null || conviction != null || direction != null || rows.length > 0
  const factors = rows.slice(0, 3).map((row, idx) => translateFactor(row, locale, { rank: idx }))
  const factorsText = factors.join(locale === 'en' ? '; ' : '；')
  let short = ''
  if (!hasClassic) {
    short = locale === 'en' ? 'classic strategies have no score here' : '经典策略这边没有分数'
  } else {
    const dirWord = locale === 'en'
      ? ({ long: 'bullish', short: 'bearish', flat: 'non-committal' }[direction] ?? '—')
      : (CLASSIC_DIR_WORD[direction] ?? '—')
    if (locale === 'en') {
      const bits = []
      if (net != null) bits.push(`classic net score ${net.toFixed(2)}`)
      if (threshold != null) bits.push(`threshold ${threshold.toFixed(2)}`)
      short = bits.join(' / ') || `classic is ${dirWord}`
      if (net != null && threshold != null) short += ` → ${Math.abs(net) >= threshold ? 'above' : 'below'} threshold`
    } else {
      const bits = []
      if (net != null) bits.push(`经典策略净分 ${net.toFixed(2)}`)
      if (threshold != null) bits.push(`门槛 ${threshold.toFixed(2)}`)
      short = bits.join(' / ') || `经典策略${dirWord}`
      if (net != null && threshold != null) short += ` → ${Math.abs(net) >= threshold ? '达到' : '没到'}门槛`
    }
  }
  return { text: short, short, hasClassic, net, threshold, conviction, direction, factors, factorsText }
}

function resolveControlMode(trace) {
  const arb = asObj(trace?.arbitration)
  const raw = String(arb.mode ?? (arb.legacy ? 'legacy' : '')).trim()
  const key = raw && TRANSLATION_RULES.controlModes[raw] ? raw : (arb.legacy ? 'legacy' : 'unknown')
  return { key, meta: TRANSLATION_RULES.controlModes[key] ?? TRANSLATION_RULES.controlModes.unknown, raw }
}

function orderErrorFrom(trace) {
  const exec = asObj(trace?.execution)
  const order = asObj(exec.order)
  return String(order.error ?? exec.cooldown?.error ?? '').trim()
}

function describeArbitration(trace, locale) {
  const arb = asObj(trace?.arbitration)
  const ctl = resolveControlMode(trace)
  const classic = describeClassic(trace, locale)
  const model = asObj(trace?.model)
  const legacy = arb.legacy === true || ctl.key === 'legacy'
  const driver = String(arb.driver ?? 'flat')
  const driverTxt = locale === 'en'
    ? (driver === 'model' ? 'the model leads' : driver === 'classic' ? 'classic strategies lead' : 'no side leads (stay flat)')
    : (driver === 'model' ? '由模型主导' : driver === 'classic' ? '由经典策略主导' : '两边都没有给出方向，空仓观望')
  const bits = []
  if (legacy) {
    bits.push(locale === 'en'
      ? `${ctl.meta.label.en}: ${ctl.meta.plain.en}`
      : `${ctl.meta.label.zh}：${ctl.meta.plain.zh}`)
    if (model.covered === true || model.present === true) {
      bits.push(locale === 'en' ? 'This symbol is in the model coverage, so the model executes it alone.' : '这只在模型覆盖内，由模型单独执行。')
    } else {
      bits.push(locale === 'en' ? 'This symbol is not model-covered, so classic strategies handle it.' : '这只不在模型覆盖内，由经典策略管理。')
    }
  } else {
    bits.push(locale === 'en'
      ? `Control mode: ${ctl.meta.label.en}. ${ctl.meta.plain.en}`
      : `控制模式：${ctl.meta.label.zh}。${ctl.meta.plain.zh}`)
    bits.push(driverTxt + (locale === 'en' ? '.' : '。'))
    if (arb.agree === 'agree') bits.push(locale === 'en' ? `Model and classic agree; risk multiplier ${fmtX(arb.riskMultiplier)} (boost).` : `模型和经典同向一致，风险乘数 ${fmtX(arb.riskMultiplier)}（加成）。`)
    else if (arb.agree === 'lead') bits.push(locale === 'en' ? `Classic is flat; the model leads with risk multiplier ${fmtX(arb.riskMultiplier)}.` : `经典没有信号，模型领跑，风险乘数 ${fmtX(arb.riskMultiplier)}。`)
    if (arb.conflict === 'strong') {
      const actionPlain = { flat: locale === 'en' ? 'stay flat' : '空仓观望', reduce: locale === 'en' ? 'reduce and keep' : '减仓保留', model: locale === 'en' ? 'the model overrides' : '模型覆盖', classic: locale === 'en' ? 'classic overrides' : '经典覆盖' }[arb.conflictAction] ?? String(arb.conflictAction ?? 'flat')
      bits.push(locale === 'en' ? `Strong opposite views → ${actionPlain}${arb.conflictAction === 'reduce' ? ` (risk ×${fmtX(arb.conflictSize)})` : ''}.` : `模型和经典强反向冲突 → ${actionPlain}${arb.conflictAction === 'reduce' ? `（风险 ×${fmtX(arb.conflictSize)}）` : ''}。`)
    } else if (arb.conflict === 'weak') bits.push(locale === 'en' ? 'One side is only weakly opposite; the rule ignores/handles it as auxiliary.' : '有一方只是弱反向信号，按规则忽略/作辅助处理。')
    else if (arb.conflict === 'below_threshold') bits.push(locale === 'en' ? 'The blended score is below the threshold, so the conflict flattens out.' : '融合分低于阈值，冲突被权重压平，空仓观望。')
    else if (arb.conflict === 'aux_unavailable') bits.push(locale === 'en' ? 'The auxiliary side has no signal; handled by auxPolicy.' : '辅助侧没有有效信号，按 auxPolicy 处理。')
    if (arb.fallback === 'classic') bits.push(locale === 'en' ? 'The model signal was invalid, so this round falls back to classic strategies.' : '模型信号无效，本次回退到经典策略。')
    else if (arb.fallback === 'flat' || arb.fallback === 'stale') bits.push(locale === 'en' ? 'The model signal was invalid, so the stale policy keeps it flat (no entry).' : '模型信号无效，按 stalePolicy 空仓（不新开）。')
    if (arb.vetoed === true) bits.push(locale === 'en' ? 'An LLM overlay vetoed the trade → stay flat.' : 'LLM 叠加层否决 → 空仓。')
  }
  if (classic.hasClassic) {
    bits.push(locale === 'en'
      ? `Classic: ${classic.short}.${classic.factorsText ? ` Top factors: ${classic.factorsText}.` : ''}`
      : `经典这边：${classic.short}。${classic.factorsText ? `因子前三：${classic.factorsText}。` : ''}`)
  } else if (model.covered === true && model.valid === true) {
    bits.push(locale === 'en' ? 'No classic score was computed for this symbol (model-only path).' : '这只没有经典分数（模型独占/快速路径）。')
  }
  const tone = (arb.conflict && !['none', null, undefined].includes(arb.conflict)) || arb.fallback || arb.vetoed ? 'warn' : (legacy ? 'info' : 'info')
  const short = legacy
    ? (locale === 'en' ? 'legacy: model and classic split the book' : '旧行为：模型/经典各管一部分')
    : `${ctl.meta.label[locale]}${locale === 'en' ? '' : ''}: ${driverTxt}`
  return { text: bits.join(' '), tone, short, legacy, driver, driverTxt, modeKey: ctl.key, modeMeta: ctl.meta, classic }
}

function riskBlockLabel(code, locale) {
  const meta = TRANSLATION_RULES.riskBlocks[code]
  if (meta) return { label: tr(meta.label, locale), plain: tr(meta.plain, locale), known: true }
  const human = humaniseCode(code) || (locale === 'en' ? 'Other restriction' : '其他限制')
  return {
    label: human, known: false,
    plain: locale === 'en'
      ? `Unregistered restriction ${code ? `"${code}"` : ''}; showing it as "${human}" without inventing a meaning.`
      : `未登记的限制项${code ? `「${code}」` : ''}；按字面显示为「${human}」，不编造含义。`,
  }
}

function positionNumbers(trace) {
  const pos = asObj(asObj(trace?.execution).position)
  const plan = asObj(trace?.plan)
  const risk = asObj(trace?.risk)
  const entry = numOrNull(pos.entry ?? plan.entry)
  const stop = numOrNull(pos.stop ?? plan.stop)
  const target1 = numOrNull(pos.target1 ?? plan.target1)
  const target2 = numOrNull(pos.target2 ?? plan.target2)
  const stopDistance = numOrNull(plan.stopDistance) ?? (entry != null && stop != null ? Math.abs(entry - stop) : null)
  const stopPct = entry != null && stop != null && entry > 0 ? Math.abs(entry - stop) / entry * 100 : null
  const rMultiple = entry != null && stop != null && target1 != null && entry !== stop ? Math.abs(target1 - entry) / Math.abs(entry - stop) : null
  return {
    pos, plan, risk, entry, stop, target1, target2, stopDistance, stopPct, rMultiple,
    qty: numOrNull(pos.qty),
    notional: numOrNull(pos.notional),
    margin: numOrNull(pos.margin),
    leverage: numOrNull(pos.leverage ?? plan.leverage ?? risk.leverage),
    riskBudget: numOrNull(risk.riskBudget ?? pos.riskBudget),
    riskBudgetEstimate: numOrNull(risk.riskBudgetEstimate),
    cappedBy: pos.cappedBy ?? risk.cappedBy ?? null,
    atr: numOrNull(plan.atr ?? risk.atr),
    unrealised: numOrNull(pos.unrealised ?? pos.pnl),
    mark: numOrNull(pos.mark ?? pos.lastPrice),
  }
}

function describeRisk(trace, locale) {
  const risk = asObj(trace?.risk)
  const inputs = asObj(trace?.inputs)
  const n = positionNumbers(trace)
  const blockReasons = safeArr(risk.blockReasons).filter(b => isObj(b) && b.code)
  const bits = []
  const blocks = []
  const seen = new Set()
  const pushBlock = (code, rawReason) => {
    const c = String(code ?? '').trim()
    if (!c || seen.has(c)) return
    seen.add(c)
    const info = riskBlockLabel(c, locale)
    blocks.push({ code: c, label: info.label, plain: info.plain, known: info.known, raw: rawReason ?? null })
  }
  for (const b of blockReasons) pushBlock(b.code, b.reason)
  const barsQuality = inputs.barsQuality ?? null
  if (barsQuality && barsQuality !== 'live' && !seen.has('data_degraded')) pushBlock('data_degraded', `dataQuality=${barsQuality}`)
  if (risk.frozen === true && !seen.has('risk_frozen')) pushBlock('risk_frozen')
  if (asObj(risk.world).block === true && !seen.has('world_block')) pushBlock('world_block')
  if (asObj(risk.portfolio).block === true && !seen.has('portfolio_block')) pushBlock('portfolio_block')

  if (blocks.length) {
    for (const b of blocks) {
      if (b.code === 'data_degraded') {
        bits.push(locale === 'en'
          ? `Risk gate — market data degraded: the hourly bars are incomplete/delayed or substituted; new entries are paused. This is a data problem, not a bearish call; existing stops/targets still apply.`
          : `风控拦截——行情数据降级：交易用的小时线不完整/延迟或用了替代数据，暂停新开仓。这是数据问题，不是模型看空；已有持仓的止损/目标照常管理。`)
      } else {
        bits.push(locale === 'en'
          ? `Risk gate — ${b.label}: ${b.plain}`
          : `风控拦截——${b.label}：${b.plain}`)
      }
    }
  }

  if (n.pos && Object.keys(n.pos).length > 0) {
    if (locale === 'en') {
      const parts = []
      parts.push(`Position: ${dirText(n.pos.side, 'en', { position: true })} ${qtyText(n.qty)} @ ${fmtPrice(n.entry)}; now ${fmtPrice(n.mark)}; unrealised PnL ≈ ${numOrNull(n.unrealised) == null ? '—' : `${n.unrealised.toFixed(2)} U`}.`)
      if (n.riskBudget != null) parts.push(`Risk budget ${n.riskBudget} U — that is roughly the most this trade is meant to lose if the stop holds.`)
      if (n.stop != null) parts.push(`Stop ${fmtPrice(n.stop)}${n.stopDistance != null ? ` (${fmtPrice(n.stopDistance)} from entry, about ${fmtPct(n.stopPct)})` : ''}.`)
      if (n.target1 != null) parts.push(`Target ${fmtPrice(n.target1)}${n.rMultiple != null ? ` (about ${fmtX(n.rMultiple)} the risk)` : ''}.`)
      if (n.notional != null) parts.push(`Notional ${n.notional.toFixed(2)} U${n.leverage != null ? ` at ${n.leverage}x leverage` : ''}.`)
      if (n.cappedBy) { const c = riskBlockLabel(n.cappedBy, 'en'); parts.push(`Size was capped by: ${c.label} (${n.cappedBy}).`) }
      bits.push(parts.join(' '))
    } else {
      const parts = []
      parts.push(`持仓：${dirText(n.pos.side, 'zh', { position: true })} ${qtyText(n.qty)} 个，入场 ${fmtPrice(n.entry)}，现价 ${fmtPrice(n.mark)}，浮动盈亏约 ${numOrNull(n.unrealised) == null ? '—' : `${n.unrealised.toFixed(2)} U`}。`)
      if (n.riskBudget != null) parts.push(`这笔按 ${n.riskBudget} U 的风险预算管理——到止损大致亏这么多（滑点/手续费/跳空可能更多）。`)
      if (n.stop != null) parts.push(`止损 ${fmtPrice(n.stop)}${n.stopDistance != null ? `（距入场 ${fmtPrice(n.stopDistance)}，约 ${fmtPct(n.stopPct)}）` : ''}。`)
      if (n.target1 != null) parts.push(`目标 ${fmtPrice(n.target1)}${n.rMultiple != null ? `（约 ${n.rMultiple.toFixed(2)} 倍风险回报）` : ''}。`)
      if (n.notional != null) parts.push(`名义 ${n.notional.toFixed(2)} U${n.leverage != null ? `，${n.leverage} 倍杠杆` : ''}。`)
      if (n.cappedBy) { const c = riskBlockLabel(n.cappedBy, 'zh'); parts.push(`仓位被「${c.label}」卡住（${n.cappedBy}）：${c.plain}`) }
      bits.push(parts.join(' '))
    }
  } else if (blocks.length) {
    bits.push(locale === 'en' ? 'No position was opened, so no risk budget is actually used.' : '没有开仓，所以没有实际占用风险预算/仓位。')
  } else {
    if (locale === 'en') {
      const parts = ['No position is open.']
      if (n.stop != null && n.entry != null) parts.push(`A plan exists: entry ${fmtPrice(n.entry)}, stop ${fmtPrice(n.stop)}${n.stopPct != null ? ` (about ${fmtPct(n.stopPct)} away)` : ''}${n.target1 != null ? `, target ${fmtPrice(n.target1)}` : ''}; risk budget and notional are only set after a fill, so they are not guessed here.`)
      else if (n.riskBudgetEstimate != null) parts.push(`If an entry were taken, the estimated per-trade risk would be about ${n.riskBudgetEstimate} U (estimate only; the real budget is set by risk after a fill).`)
      bits.push(parts.join(' '))
    } else {
      const parts = ['没有持仓。']
      if (n.stop != null && n.entry != null) parts.push(`计划入场 ${fmtPrice(n.entry)}，止损 ${fmtPrice(n.stop)}${n.stopPct != null ? `（距入场约 ${fmtPct(n.stopPct)}）` : ''}${n.target1 != null ? `，目标 ${fmtPrice(n.target1)}` : ''}；风险预算/名义要等成交后才定，这里不猜。`)
      else if (n.riskBudgetEstimate != null) parts.push(`如果开仓，按当前权益估算单笔风险约 ${n.riskBudgetEstimate} U（只是估算，实际以成交后风控为准）。`)
      bits.push(parts.join(' '))
    }
  }
  const rm = asObj(risk.riskMonitor)
  if (rm.summary && ['stop', 'freeze', 'derisk'].includes(String(rm.action ?? ''))) {
    bits.push(locale === 'en'
      ? `Risk monitor triggered (${String(rm.action ?? '')}): the risk monitor says to pause or reduce risk.`
      : `风险监控：${rm.summary}`)
  }
  const worldScore = numOrNull(asObj(inputs.market).worldScore)
  if (asObj(risk.world).block === true) {
    bits.push(locale === 'en' ? `World score ${worldScore == null ? '—' : worldScore.toFixed(2)} is weak enough to pause new entries.` : `世界分 ${worldScore == null ? '—' : worldScore.toFixed(2)} 偏弱，战略闸门暂缓新开仓。`)
  }
  if (n.atr != null && ((n.pos && Object.keys(n.pos).length > 0) || n.stop != null)) {
    const price = numOrNull(inputs.price)
    const atrPct = price && price > 0 ? n.atr / price * 100 : null
    bits.push(locale === 'en'
      ? `ATR (typical recent swing) is about ${fmtPrice(n.atr)}${atrPct != null ? ` (${atrPct.toFixed(2)}% of price)` : ''}; it is used to set stops.`
      : `ATR（近期平均波动）约 ${fmtPrice(n.atr)}${atrPct != null ? `（约价格的 ${atrPct.toFixed(2)}%）` : ''}，用来定止损距离。`)
  }
  const warnings = []
  const warnSeen = new Set()
  const addWarn = (code, severity, text) => {
    const c = `${code}|${severity}`
    if (warnSeen.has(c)) return
    warnSeen.add(c)
    warnings.push({ code, severity, text })
  }
  for (const b of blocks) {
    if (b.code === 'data_degraded') addWarn('data_degraded', 'warn', locale === 'en' ? 'Market data degraded: new entries are paused by risk. This is not a bearish model call.' : '行情数据降级：风控暂停新开仓；不是模型看空。')
    else addWarn(b.code, b.code === 'risk_frozen' || b.code === 'world_block' || b.code === 'portfolio_block' ? 'warn' : 'info', locale === 'en' ? `${b.label}: ${b.plain}` : `${b.label}：${b.plain}`)
  }
  if (n.leverage != null && n.leverage >= 5 && (n.pos && Object.keys(n.pos).length > 0)) {
    addWarn('leverage_risk', 'info', locale === 'en'
      ? `${n.leverage}x leverage magnifies both gains and losses: a roughly ${Math.round(100 / n.leverage)}% adverse move can wipe out the margin (before fees/slippage).`
      : `${n.leverage} 倍杠杆会同时放大盈亏：价格反向约 ${Math.round(100 / n.leverage)}% 就可能亏掉保证金（未计手续费/滑点），并可能被强制平仓。`)
  }
  const tone = blocks.length || asObj(risk.portfolio).block === true || risk.frozen === true ? 'warn' : 'info'
  return { text: bits.join(' '), tone, warnings, blocks, n }
}

function describeExecution(trace, locale) {
  const exec = asObj(trace?.execution)
  const position = asObj(exec.position)
  const order = asObj(exec.order)
  const cooldown = asObj(exec.cooldown)
  const lastTrade = asObj(exec.lastTrade)
  const session = asObj(exec.session)
  const action = String(trace?.action ?? '')
  const reasonCode = String(trace?.reasonCode ?? '')
  const bits = []
  const warnings = []
  const warnSeen = new Set()
  const addWarn = (code, severity, text) => {
    if (warnSeen.has(code)) return
    warnSeen.add(code)
    warnings.push({ code, severity, text })
  }
  const errInfo = orderErrorInfo(order.error ?? cooldown.error ?? '', locale)
  const countsTxt = session && (numOrNull(session.opens) != null || numOrNull(session.trades) != null)
    ? (locale === 'en'
      ? `This session: ${numOrNull(session.opens) ?? 0} opened, ${numOrNull(session.trades) ?? 0} closed, ${numOrNull(session.positionsCount) ?? 0} position(s) now.`
      : `本轮已开仓 ${numOrNull(session.opens) ?? 0} 笔、已平仓 ${numOrNull(session.trades) ?? 0} 笔、当前持仓 ${numOrNull(session.positionsCount) ?? 0} 个。`)
    : ''

  if (action === 'open') {
    const qty = numOrNull(order.filledQty) ?? numOrNull(position.qty)
    const price = numOrNull(order.avgPrice) ?? numOrNull(position.entry) ?? numOrNull(order.price)
    if (locale === 'en') {
      const parts = []
      if (order.clientOrderId || order.status) parts.push(`Entry order ${order.status ?? ''}${order.clientOrderId ? ` (${order.clientOrderId})` : ''}${qty != null ? `: ${qtyText(qty)} @ ${fmtPrice(price)}` : ''}.`)
      if (numOrNull(order.fee) != null) parts.push(`Fee ${order.fee} U${numOrNull(order.slippageBps) != null ? `, slippage ${order.slippageBps} bps` : ''}.`)
      if (!parts.length) parts.push('The ledger shows a new position; see the technical section for order details.')
      if (countsTxt) parts.push(countsTxt)
      bits.push(parts.join(' '))
    } else {
      const parts = []
      if (order.clientOrderId || order.status) parts.push(`开仓订单已提交：${order.status === 'filled' ? '已成交' : (order.status ?? '状态未知')}${order.clientOrderId ? `（订单 ${order.clientOrderId}）` : ''}${qty != null ? `，${qtyText(qty)} 个 @ ${fmtPrice(price)}` : ''}。`)
      if (numOrNull(order.fee) != null) parts.push(`手续费 ${order.fee} U${numOrNull(order.slippageBps) != null ? `，滑点约 ${order.slippageBps} bps` : ''}。`)
      if (!parts.length) parts.push('账本出现了新持仓；订单明细见技术区。')
      if (countsTxt) parts.push(countsTxt)
      bits.push(parts.join(''))
    }
    return { text: bits.join(' '), tone: 'ok', warnings, errInfo }
  }
  if (action === 'hold') {
    if (locale === 'en') {
      const parts = ['No new order this round; the existing position stays open.']
      if (position.side) parts.push(`Holding ${dirText(position.side, 'en', { position: true })} ${qtyText(position.qty)} @ ${fmtPrice(position.entry)}; mark ${fmtPrice(position.mark ?? position.lastPrice)}.`)
      if (countsTxt) parts.push(countsTxt)
      parts.push('It will be managed by the stop, target and existing exit rules.')
      bits.push(parts.join(' '))
    } else {
      const parts = ['本轮不下新单，持仓保持不动。']
      if (position.side) parts.push(`继续持有${dirText(position.side, 'zh', { position: true })} ${qtyText(position.qty)} 个，入场 ${fmtPrice(position.entry)}，现价 ${fmtPrice(position.mark ?? position.lastPrice)}。`)
      if (countsTxt) parts.push(countsTxt)
      parts.push('接下来由止损、目标和既有退出规则管理。')
      bits.push(parts.join(''))
    }
    return { text: bits.join(' '), tone: 'ok', warnings, errInfo }
  }
  if (action === 'close') {
    const pnl = numOrNull(lastTrade.pnl)
    const rawReason = String(lastTrade.reason ?? '')
    const key = closeReasonKey(rawReason, reasonCode)
    const label = tr(TRANSLATION_RULES.reasonCodes[key]?.label, locale)
    if (locale === 'en') {
      const parts = [`Closed: ${label}${lastTrade.side ? ` — ${sideWord(lastTrade.side, 'en')} ${qtyText(lastTrade.qty)} @ ${fmtPrice(lastTrade.price)}` : ''}${pnl != null ? `, realised PnL ${pnl.toFixed(2)} U` : ''}.`]
      parts.push('The position is no longer held.')
      if (countsTxt) parts.push(countsTxt)
      bits.push(parts.join(' '))
    } else {
      const parts = [`已平仓（${label}）${lastTrade.side ? `：${sideWord(lastTrade.side, 'zh')} ${qtyText(lastTrade.qty)} 个 @ ${fmtPrice(lastTrade.price)}` : ''}${pnl != null ? `，已实现盈亏 ${pnl.toFixed(2)} U` : ''}。`]
      parts.push('平仓后不再持有这笔仓位。')
      if (countsTxt) parts.push(countsTxt)
      bits.push(parts.join(''))
    }
    return { text: bits.join(' '), tone: 'info', warnings, errInfo }
  }
  if (action === 'rejected') {
    addWarn('order_rejected', 'warn', locale === 'en'
      ? `Order rejected by the exchange (${errInfo.short}); nothing filled. Not a bearish call.`
      : `挂单被交易所拒绝（${errInfo.short}）；没有成交，也不是模型看空。`)
    const cdTxt = cooldown.active === true
      ? (locale === 'en' ? ` The system will cool down until ${fmtClock(cooldown.until)} (${Math.ceil((numOrNull(cooldown.remainingMs) ?? 0) / 1000)}s left) before trying again.` : `随后进入冷却，到 ${fmtClock(cooldown.until)} 前不再尝试（还剩 ${Math.ceil((numOrNull(cooldown.remainingMs) ?? 0) / 1000)} 秒）。`)
      : ''
    if (locale === 'en') {
      bits.push(`The order was rejected by the exchange: ${errInfo.short}. ${errInfo.detail} Nothing filled, so the position is unchanged.${cdTxt}`)
      if (order.clientOrderId) bits.push(`Order id: ${order.clientOrderId}.`)
    } else {
      bits.push(`订单被交易所拒绝：${errInfo.short}。${errInfo.detail} 没有成交，持仓没有变化。${cdTxt}`)
      if (order.clientOrderId) bits.push(`订单号 ${order.clientOrderId}。`)
    }
    if (countsTxt) bits.push(countsTxt)
    return { text: bits.join(' '), tone: 'bad', warnings, errInfo }
  }
  if (action === 'cooldown') {
    addWarn('cooldown', 'warn', locale === 'en'
      ? `Cooling down after a rejected order: no new attempts until ${fmtClock(cooldown.until)} (${Math.ceil((numOrNull(cooldown.remainingMs) ?? 0) / 1000)}s left).`
      : `拒单冷却中：到 ${fmtClock(cooldown.until)} 前不再尝试开仓（还剩 ${Math.ceil((numOrNull(cooldown.remainingMs) ?? 0) / 1000)} 秒）。`)
    if (locale === 'en') {
      bits.push(`Cooling down: no new entry attempts until ${fmtClock(cooldown.until)} (${Math.ceil((numOrNull(cooldown.remainingMs) ?? 0) / 1000)}s left). Last rejection: ${errInfo.short}. This is not a bearish call.`)
    } else {
      bits.push(`冷却中：到 ${fmtClock(cooldown.until)} 前不再尝试开仓（还剩 ${Math.ceil((numOrNull(cooldown.remainingMs) ?? 0) / 1000)} 秒）。上次被拒原因：${errInfo.short}。这不是看空。`)
    }
    if (countsTxt) bits.push(countsTxt)
    return { text: bits.join(' '), tone: 'warn', warnings, errInfo }
  }
  if (action === 'waiting') {
    if (reasonCode === 'order_pending') {
      if (locale === 'en') bits.push(`An order (${order.status ?? 'pending'}) is out and waiting for a fill or acknowledgement${order.clientOrderId ? ` [${order.clientOrderId}]` : ''}; it updates on the next round.`)
      else bits.push(`订单已报出（${order.status ?? 'pending'}${order.clientOrderId ? `，订单 ${order.clientOrderId}` : ''}），等待成交/回报；成交后下一轮更新。`)
      if (countsTxt) bits.push(countsTxt)
      return { text: bits.join(' '), tone: 'info', warnings, errInfo }
    }
    if (locale === 'en') bits.push('No order was sent this round; nothing changed in the position.')
    else bits.push('本轮没有下单，持仓没有变化。')
    if (countsTxt) bits.push(countsTxt)
    return { text: bits.join(' '), tone: 'info', warnings, errInfo }
  }
  // blocked / skip / watch / unknown
  if (locale === 'en') {
    bits.push('No order was sent this round; the position is unchanged.')
    if (countsTxt) bits.push(countsTxt)
  } else {
    bits.push('本轮没有下单，持仓没有变化。')
    if (countsTxt) bits.push(countsTxt)
  }
  return { text: bits.join(' '), tone: action === 'blocked' ? 'warn' : 'info', warnings, errInfo }
}

// ---------------------------------------------------------------------------
// 5. Narrative builders: headline, summary, whyNot, evidenceNote, steps
// ---------------------------------------------------------------------------

function buildHeadline(trace, ctx) {
  const { locale, label, action, reasonCode, model, arb, risk, exec, n, classic } = ctx
  const Lb = label
  const isEnL = locale === 'en'
  const modelLine = (() => {
    if (!model.present || !model.covered) return ''
    if (model.valid && model.hasProbs) {
      if (isEnL) return `the model estimates ${model.probsText}`
      return `模型认为${model.probsText}`
    }
    if (model.valid && model.confText) return isEnL ? `model ${model.confText}` : `模型${model.confText}`
    if (model.staleReason === 'low_confidence' || model.staleReason === 'lowConf') {
      if (model.confText) return isEnL ? `model ${model.confText}` : `模型${model.confText}`
    }
    return ''
  })()
  const confBit = model.confText
    ? (isEnL ? `${model.confText}${model.highConf === true ? ' (clears the threshold)' : model.highConf === false ? ' (below the threshold)' : ''}` : `${model.confText}${model.highConf === true ? '（达到门槛）' : model.highConf === false ? '（低于门槛）' : ''}`)
    : ''
  const blockMain = safeArr(risk.blockReasons)[0]?.code ?? null

  if (action === 'hold') {
    const side = dirText(n.pos.side ?? 'long', locale, { position: true })
    const stop = n.stop != null ? (isEnL ? `stop ${fmtPrice(n.stop)}` : `止损 ${fmtPrice(n.stop)}`) : ''
    const tgt = n.target1 != null ? (isEnL ? `target ${fmtPrice(n.target1)}` : `目标 ${fmtPrice(n.target1)}`) : ''
    const tail = [stop, tgt].filter(Boolean).join(isEnL ? ', ' : '，')
    if (isEnL) return `${Lb} stays open: holding a ${side} position of ${qtyText(n.qty)}; no new opposite signal, so it keeps holding${tail ? ` (${tail})` : ''}.`
    return `${Lb} 继续持有：已持有${side} ${qtyText(n.qty)} 个，当前没有新的反向信号${tail ? `；${tail}` : ''}。`
  }
  if (action === 'open') {
    const side = sideWord(n.pos.side ?? model.direction ?? 'long', locale)
    const stop = n.stop != null ? (isEnL ? `, stop ${fmtPrice(n.stop)}${n.stopPct != null ? ` (about ${fmtPct(n.stopPct)} away)` : ''}` : `，止损 ${fmtPrice(n.stop)}${n.stopPct != null ? `（距入场约 ${fmtPct(n.stopPct)}）` : ''}`) : ''
    const tgt = n.target1 != null ? (isEnL ? `, target ${fmtPrice(n.target1)}${n.rMultiple != null ? ` (about ${fmtX(n.rMultiple)} the risk)` : ''}` : `，目标 ${fmtPrice(n.target1)}${n.rMultiple != null ? `（约 ${n.rMultiple.toFixed(2)} 倍风险回报）` : ''}`) : ''
    if (isEnL) return `${Lb} entry: ${side} ${qtyText(n.qty ?? trace?.outputs?.size)}${stop}${tgt}.`
    return `${Lb} 开仓：${side} ${qtyText(n.qty ?? trace?.outputs?.size)} 个${stop}${tgt}。`
  }
  if (action === 'close') {
    const lt = asObj(asObj(trace?.execution).lastTrade)
    const rawReason = String(lt.reason ?? '')
    const key = closeReasonKey(rawReason, reasonCode)
    const lbl = tr(TRANSLATION_RULES.reasonCodes[key]?.label, locale)
    const pnl = numOrNull(lt.pnl)
    if (isEnL) return `${Lb} closed (${lbl})${pnl != null ? `; realised PnL ${pnl.toFixed(2)} U` : ''}.`
    return `${Lb} 已平仓（${lbl}）${pnl != null ? `，已实现 ${pnl.toFixed(2)} U` : ''}。`
  }
  if (action === 'rejected') {
    const info = orderErrorInfo(orderErrorFrom(trace), locale)
    if (isEnL) return `${Lb} did not open: the latest order was rejected by the exchange (${info.short}).`
    return `${Lb} 这次没开成：最近一笔挂单被交易所拒绝（${info.short}）。`
  }
  if (action === 'cooldown') {
    const cd = asObj(asObj(trace?.execution).cooldown)
    const info = orderErrorInfo(cd.error ?? '', locale)
    const secs = Math.ceil((numOrNull(cd.remainingMs) ?? 0) / 1000)
    if (isEnL) return `${Lb} is not trading yet: the last order was rejected (${info.short}); cooling down until ${fmtClock(cd.until)} (${secs}s left).`
    return `${Lb} 暂时不交易：上次挂单被拒（${info.short}），冷却到 ${fmtClock(cd.until)}（还剩 ${secs} 秒），期间不再尝试。`
  }
  if (action === 'blocked') {
    if (reasonCode === 'data_degraded' || blockMain === 'data_degraded') {
      const q = asObj(ctx.inputs).barsQuality ?? 'degraded'
      if (isEnL) return `${Lb} is not trading this time: market data is degraded${q && q !== 'degraded' ? ` (${q})` : ''} and risk has paused new entries — this is NOT a bearish model call.`
      return `${Lb} 这次不交易：行情数据降级（${q}），风控暂停新开仓——不是模型看空。`
    }
    if (reasonCode === 'risk_frozen' || blockMain === 'risk_frozen') {
      if (isEnL) return `${Lb} is not trading this time: a risk/brain freeze has paused new entries — not a bearish model call.`
      return `${Lb} 这次不交易：风控/大脑冻结，暂停新开仓——不是模型看空。`
    }
    if (reasonCode === 'order_pending' || blockMain === 'order_pending') {
      if (isEnL) return `${Lb} is waiting: an order is pending replay/reconciliation before new entries.`
      return `${Lb} 暂时等待：有订单待回放/对账，先不开新仓。`
    }
    if (reasonCode === 'world_block' || blockMain === 'world_block') {
      const ws = numOrNull(asObj(ctx.inputs.market).worldScore)
      if (isEnL) return `${Lb} is not trading this time: the world score is weak (${ws == null ? '—' : ws.toFixed(2)}), so the strategic gate pauses new entries — not a bearish model call.`
      return `${Lb} 这次不交易：世界分偏弱（${ws == null ? '—' : ws.toFixed(2)}），风控暂缓新开仓——不是模型看空。`
    }
    if (reasonCode === 'portfolio_block' || blockMain === 'portfolio_block') {
      if (isEnL) return `${Lb} is not trading this time: portfolio exposure/position limits are full — not a bearish model call.`
      return `${Lb} 这次不交易：组合总敞口/持仓限制已满，暂停新开仓——不是模型看空。`
    }
    if (reasonCode === 'not_executed' || reasonCode === 'not_opened') {
      if (isEnL) return `${Lb} signal qualified but did not open: no fill / no position this round.`
      return `${Lb} 信号达标但没开成：本轮没有成交/持仓（原因见执行日志）。`
    }
    if (isEnL) return `${Lb} is not trading this time: ${translateReasonCode(reasonCode, 'en').plain}`
    return `${Lb} 这次不交易：${translateReasonCode(reasonCode, 'zh').plain}`
  }
  if (action === 'watch') {
    if (classic.net != null && classic.threshold != null) {
      const side = classic.net >= 0 ? (isEnL ? 'bullish' : '偏多') : (isEnL ? 'bearish' : '偏空')
      if (isEnL) return `${Lb} is watching: classic net score ${classic.net.toFixed(2)} is below the ${classic.threshold.toFixed(2)} entry threshold (${side} but not strong enough).`
      return `${Lb} 暂时观望：经典策略净分 ${classic.net.toFixed(2)}，没到 ${classic.threshold.toFixed(2)} 的入场门槛（${side}但不够强）。`
    }
    if (isEnL) return `${Lb} is watching: the entry conditions are not met yet.`
    return `${Lb} 暂时观望：入场条件还没到。`
  }
  if (action === 'skip') {
    if (reasonCode === 'low_confidence' || model.staleReason === 'low_confidence' || model.staleReason === 'lowConf') {
      const probBit = model.hasProbs ? (isEnL ? `the model estimates ${model.probsText}; ` : `模型认为${model.probsText}；`) : ''
      const confTail = model.confText || (isEnL ? 'confidence is below the threshold' : '把握分低于门槛')
      if (isEnL) return `${Lb} is not trading this time: ${probBit}${confTail}; confidence is not enough, so it stays out.`
      return `${Lb} 这次不交易：${probBit}${confTail}，把握不够，所以不出手。`
    }
    if (reasonCode === 'model_unavailable') {
      const stale = model.staleReason ?? 'no_valid_forecast'
      const info = translateReasonCode(stale, locale)
      if (isEnL) return `${Lb} is not trading this time: ${info.plain}`
      return `${Lb} 这次不交易：${info.plain}`
    }
    if (isEnL) return `${Lb} is not trading this time: ${translateReasonCode(reasonCode, 'en').plain}`
    return `${Lb} 这次不交易：${translateReasonCode(reasonCode, 'zh').plain}`
  }
  if (action === 'waiting') {
    if (reasonCode === 'session_not_running') {
      const st = asObj(exec.session).status ?? 'stopped'
      if (isEnL) return `${Lb} is only watching: the trading session is not running (${st}).`
      return `${Lb} 只看不交易：交易会话没有在运行（${st}）。`
    }
    if (isEnL) return `${Lb} is waiting: ${translateReasonCode(reasonCode, 'en').plain}`
    return `${Lb} 还在等：${translateReasonCode(reasonCode, 'zh').plain}`
  }
  if (isEnL) return `${Lb} — ${translateAction(action, 'en').label}.`
  return `${Lb} — ${translateAction(action, 'zh').label}。`
}

function buildSummary(trace, ctx) {
  const { locale, label, action, reasonCode, model, arb, risk, exec, n, classic } = ctx
  const isEnL = locale === 'en'
  const confBit = model.confText
    ? (isEnL ? `${model.confText}${model.highConf === true ? ' (clears the threshold)' : model.highConf === false ? ' (below the threshold)' : ''}` : `${model.confText}${model.highConf === true ? '（达到门槛）' : model.highConf === false ? '（低于门槛）' : ''}`)
    : ''
  const posBit = (() => {
    if (!n.pos || !Object.keys(n.pos).length) return isEnL ? 'No position is open right now.' : '现在没有持仓。'
    const pnl = n.unrealised == null ? '—' : `${n.unrealised.toFixed(2)} U`
    if (isEnL) return `A ${dirText(n.pos.side, 'en', { position: true })} position of ${qtyText(n.qty)} is open: entry ${fmtPrice(n.entry)}, mark ${fmtPrice(n.mark)}, unrealised PnL about ${pnl}.`
    return `当前持有${dirText(n.pos.side, 'zh', { position: true })} ${qtyText(n.qty)} 个：入场 ${fmtPrice(n.entry)}，现价 ${fmtPrice(n.mark)}，浮动盈亏约 ${pnl}。`
  })()
  const riskBit = (() => {
    if (action === 'hold' && n.pos && Object.keys(n.pos).length) {
      const stop = n.stop != null ? (isEnL ? `stop ${fmtPrice(n.stop)}${n.stopPct != null ? ` (about ${fmtPct(n.stopPct)} away)` : ''}` : `止损 ${fmtPrice(n.stop)}${n.stopPct != null ? `（距入场约 ${fmtPct(n.stopPct)}）` : ''}`) : ''
      const tgt = n.target1 != null ? (isEnL ? `target ${fmtPrice(n.target1)}${n.rMultiple != null ? ` (about ${fmtX(n.rMultiple)} the risk)` : ''}` : `目标 ${fmtPrice(n.target1)}${n.rMultiple != null ? `（约 ${n.rMultiple.toFixed(2)} 倍风险回报）` : ''}`) : ''
      const rb = n.riskBudget != null ? (isEnL ? `Risk budget ${n.riskBudget} U; ` : `风险预算 ${n.riskBudget} U；`) : ''
      const lev = n.leverage != null ? (isEnL ? `${n.leverage}x leverage. ` : `${n.leverage} 倍杠杆。`) : ''
      return isEnL ? `${rb}${lev}It is managed by ${[stop, tgt].filter(Boolean).join(' and ')}; no new signal is strong enough to add or reverse.` : `${rb}${lev}由${[stop, tgt].filter(Boolean).join('、')}管理；目前没有足够强的新信号去加仓或反手。`
    }
    if (action === 'blocked' && (reasonCode === 'data_degraded' || safeArr(risk.blockReasons).some(b => b.code === 'data_degraded'))) {
      return isEnL ? 'The reason is not a bearish view: market data is marked degraded, so risk pauses new entries. Existing stops/targets still apply.' : '原因不是看空：行情数据被标记为降级，风控暂停新开仓；已有持仓的止损/目标仍照常生效。'
    }
    return ''
  })()
  const modelBit = (() => {
    if (!model.present || !model.covered) {
      return isEnL
        ? 'This symbol is not covered by the current model; classic strategies handle it under the legacy split.'
        : '这只不在当前模型覆盖内，按旧行为由经典策略判断。'
    }
    if (model.valid && model.hasProbs) {
      return isEnL ? `The model estimates ${model.probsText}${confBit ? ` (${confBit})` : ''}.` : `模型认为${model.probsText}${confBit ? `（${confBit}）` : ''}。`
    }
    if (model.valid) return isEnL ? `The model gives direction ${dirText(model.direction, 'en')}${confBit ? ` (${confBit})` : ''}.` : `模型方向${dirText(model.direction, 'zh')}${confBit ? `（${confBit}）` : ''}。`
    return isEnL ? `The model has no valid forecast this round (${model.staleReason ?? 'no_valid_forecast'}); no actionable direction, and this is not a bearish call.` : `模型这次没有有效预测（${model.staleReason ?? 'no_valid_forecast'}），没有可执行方向，也不是看空。`
  })()
  const classicBit = classic.hasClassic
    ? (isEnL ? `Classic side: ${classic.short}.` : `经典这边：${classic.short}。`)
    : ''
  const head = buildHeadline(trace, ctx)

  if (action === 'hold') {
    if (isEnL) return `${head} ${posBit} ${modelBit} ${classicBit} ${riskBit}`.replace(/\s+/g, ' ').trim()
    return `${head}${posBit} ${modelBit} ${classicBit} ${riskBit}`.replace(/\s+/g, ' ').trim()
  }
  if (action === 'open') {
    if (isEnL) return `${head} ${posBit} ${modelBit} ${classicBit}`.replace(/\s+/g, ' ').trim()
    return `${head}${posBit} ${modelBit} ${classicBit}`.replace(/\s+/g, ' ').trim()
  }
  if (action === 'blocked') {
    const tail = isEnL ? 'Wait for the data/risk condition to clear before re-evaluating.' : '等数据/风控条件恢复后再重新评估。'
    // For data-degraded blocks the headline/model already say "not bearish"; skip the
    // duplicate risk sentence in the summary (the full risk step still carries it).
    const isDegraded = reasonCode === 'data_degraded' || safeArr(risk.blockReasons).some(b => b.code === 'data_degraded')
    const rBit = isDegraded ? '' : riskBit
    if (isEnL) return `${head} ${posBit} ${modelBit} ${classicBit} ${rBit} ${tail}`.replace(/\s+/g, ' ').trim()
    return `${head}${posBit} ${modelBit} ${classicBit} ${rBit} ${tail}`.replace(/\s+/g, ' ').trim()
  }
  if (action === 'rejected') {
    const info = orderErrorInfo(orderErrorFrom(trace), locale)
    if (isEnL) return `${head} ${info.detail} No fill means no position and no PnL from this attempt.` + (exec.warnings.some(w => w.code === 'data_degraded') ? ' Note: market data is currently degraded, so risk has also paused new entries.' : '')
    return `${head}${info.detail}没有成交就没有持仓，也不会产生盈亏。` + (exec.warnings.some(w => w.code === 'data_degraded') ? '另外当前行情数据降级，风控也已暂停新开仓。' : '')
  }
  if (action === 'cooldown') {
    const info = orderErrorInfo(asObj(asObj(trace?.execution).cooldown).error ?? '', locale)
    if (isEnL) return `${head} ${info.detail} The cooldown prevents repeated rejected attempts; it is not a bearish view.`
    return `${head}${info.detail}冷却期间不再重试，避免连续被拒；这不是看空。`
  }
  if (action === 'close') {
    return isEnL ? `${head} ${posBit} It will be re-evaluated from scratch on the next round.` : `${head}${posBit}下一轮会重新评估是否再入场。`
  }
  if (action === 'watch') {
    const factors = classic.factorsText ? (isEnL ? ` Top classic factors: ${classic.factorsText}.` : `经典因子前三：${classic.factorsText}。`) : ''
    if (isEnL) return `${head} ${posBit} ${modelBit} ${factors} The score is directionally leaning but not strong enough to open; it keeps watching.`.replace(/\s+/g, ' ').trim()
    return `${head}${posBit} ${modelBit} ${factors} 分数只是有点倾向、还没强到可以开仓，所以继续观察。`.replace(/\s+/g, ' ').trim()
  }
  if (action === 'skip') {
    if (reasonCode === 'low_confidence' || model.staleReason === 'low_confidence' || model.staleReason === 'lowConf') {
      const extra = model.staleReason && model.staleReason !== 'low_confidence' ? '' : ''
      if (isEnL) return `${head} ${posBit} A low-confidence reading is not a bearish view; the model simply is not sure enough to act.${extra}`
      return `${head}${posBit} 把握不够不等于看空，只是模型不够确定，所以先不出手。${extra}`
    }
    if (isEnL) return `${head} ${posBit} ${modelBit}`.replace(/\s+/g, ' ').trim()
    return `${head}${posBit} ${modelBit}`.replace(/\s+/g, ' ').trim()
  }
  if (action === 'waiting') {
    const why = reasonCode === 'session_not_running'
      ? (isEnL ? 'The session is not running, so the system only displays the latest assessment.' : '会话没有在运行，所以系统只展示最近判定、不会下单。')
      : (isEnL ? 'This is a waiting state, not a bullish or bearish call.' : '这是“等待”状态，不是看多或看空。')
    if (isEnL) return `${head} ${posBit} ${why}`.replace(/\s+/g, ' ').trim()
    return `${head}${posBit}${why}`
  }
  // Unknown/unlisted action: fall back to the action label + the reason meaning
  // (unknown codes are humanised by translateReasonCode; never invented).
  const rf = translateReasonCode(reasonCode, locale)
  const extra = TRANSLATION_RULES.actions[action] ? '' : ` ${rf.plain}`
  if (isEnL) return `${head} ${posBit}${extra}`.replace(/\s+/g, ' ').trim()
  return `${head}${posBit}${extra}`.trim()
}

function buildWhyNot(trace, ctx) {
  const { locale, action, reasonCode, model, risk, exec, n, classic, arb } = ctx
  const isEnL = locale === 'en'
  const out = []
  const rawExec = asObj(trace?.execution)
  const rawCd = asObj(rawExec.cooldown)
  const rawLt = asObj(rawExec.lastTrade)
  const blocks = safeArr(risk.blockReasons).filter(b => isObj(b) && b.code)
  const blockCodes = blocks.map(b => b.code)
  const pos = n.pos && Object.keys(n.pos).length ? n.pos : null
  const hasDataDegraded = blockCodes.includes('data_degraded') || (ctx.inputs?.barsQuality && ctx.inputs.barsQuality !== 'live')
  if (action === 'hold') {
    if (isEnL) {
      out.push(`Why not add: a ${dirText(pos?.side ?? 'long', 'en', { position: true })} position is already open; adding would increase risk without a fresh, strong same-direction signal.`)
      out.push(`Why not sell: neither the stop nor the target has been hit, and there is no opposite exit signal this round; the position stays managed by its stop/target.`)
    } else {
      out.push(`为什么不加仓：已经有${dirText(pos?.side ?? 'long', 'zh', { position: true })}持仓，再开一笔只会放大风险；本轮没有新的、足够强的同向入场信号。`)
      out.push('为什么不卖出：既没碰到止损也没到目标，也没有出现反向平仓信号；继续由止损/目标管理。')
    }
    return out
  }
  if (action === 'open') {
    if (isEnL) {
      const driver = arb.driver === 'model' ? 'the model led' : arb.driver === 'classic' ? 'classic strategies led' : 'the signal qualified'
      out.push(`Why now: ${driver} and the final direction/conviction cleared the entry threshold; the order filled and the risk budget is now committed.`)
    } else {
      const driver = arb.driver === 'model' ? '模型主导' : arb.driver === 'classic' ? '经典策略主导' : '信号达标'
      out.push(`为什么现在开：${driver}，最终方向和把握达到入场门槛；订单已成交，风险预算从现在起被占用。`)
    }
    return out
  }
  if (action === 'close') {
    const raw = String(rawLt.reason ?? '')
    const key = closeReasonKey(raw, reasonCode)
    out.push(isEnL
      ? `Why close: ${tr(TRANSLATION_RULES.reasonCodes[key]?.plain, 'en')}`
      : `为什么平仓：${tr(TRANSLATION_RULES.reasonCodes[key]?.plain, 'zh')}`)
    return out
  }
  if (action === 'rejected') {
    const info = orderErrorInfo(orderErrorFrom(trace), locale)
    if (isEnL) {
      out.push(`Why no position: the exchange rejected the order — ${info.short}. A rejected order never fills, so there is no position and no PnL from it.`)
      if (hasDataDegraded) out.push('Separately, market data is currently degraded and risk has paused new entries too — that is a data/risk issue, not a bearish model call.')
      if (rawCd.active === true) out.push(`A rejection cooldown is now active until ${fmtClock(rawCd.until)}; no retry before then.`)
    } else {
      out.push(`为什么没开成：订单被交易所拒绝——${info.short}。被拒的订单不会成交，所以没有持仓、也没有这笔盈亏。`)
      if (hasDataDegraded) out.push('另外当前行情数据降级，风控也已暂停新开仓——这是数据/风控问题，不是模型看空。')
      if (rawCd.active === true) out.push(`拒单后进入冷却，到 ${fmtClock(rawCd.until)} 前不会重试。`)
    }
    return out
  }
  if (action === 'cooldown') {
    const info = orderErrorInfo(rawCd.error ?? '', locale)
    const secs = Math.ceil((numOrNull(rawCd.remainingMs) ?? 0) / 1000)
    out.push(isEnL
      ? `Why not yet: the previous order was rejected (${info.short}) and a cooldown is active until ${fmtClock(rawCd.until)} (${secs}s left); retrying immediately would likely be rejected again. Not a bearish call.`
      : `为什么还没开：上一次挂单被拒（${info.short}），现在处于冷却期，到 ${fmtClock(rawCd.until)} 前不再尝试（还剩 ${secs} 秒）；立刻重试很可能还是被拒。这不是看空。`)
    return out
  }
  if (action === 'blocked') {
    if (hasDataDegraded || reasonCode === 'data_degraded') {
      if (isEnL) {
        out.push('Not a bearish model call: the model did not give a bearish direction' + (model.present && model.covered ? (model.valid ? ` (it actually says ${model.probsText || dirText(model.direction, 'en')})` : ` — it has no valid forecast (${model.staleReason ?? 'no_valid_forecast'})`) : '') + '. The real reason is that market data is marked degraded, so risk does not allow new entries.')
        out.push('Even if the model or classic strategies gave a direction, no new position is opened while data is degraded. Existing positions are still managed by their stops/targets.')
      } else {
        out.push(`不是模型看空：这次模型没有给出看空方向${model.present && model.covered ? (model.valid ? `（它给出的判断是${model.probsText || dirText(model.direction, 'zh')}）` : `——它根本没有有效预测（${model.staleReason ?? 'no_valid_forecast'}）`) : ''}。真正原因是行情数据被标记为降级，风控不允许开新仓。`)
        out.push('就算模型或经典策略给出了方向，数据降级期间也不会开新仓；已有持仓仍由止损/目标照常管理。')
      }
      if (blocks.some(b => b.code !== 'data_degraded')) {
        const other = blocks.find(b => b.code !== 'data_degraded')
        out.push(isEnL ? `There is also another risk gate: ${riskBlockLabel(other.code, 'en').label}.` : `另外还有一层风控：${riskBlockLabel(other.code, 'zh').label}。`)
      }
      return out
    }
    const first = blocks[0]
    if (first) {
      const info = riskBlockLabel(first.code, locale)
      if (isEnL) {
        out.push(`Why not open: the ${info.label} gate is active — ${info.plain} This is not a bearish model call.`)
      } else {
        out.push(`为什么不开：触发了「${info.label}」——${info.plain}这不是模型看空。`)
      }
    }
    if (reasonCode === 'not_executed') {
      out.push(isEnL ? 'The signal itself qualified; it just was not executed this round (see the execution log in the technical section).' : '信号本身是达标的，只是本轮没有成交（原因见技术区的执行日志）。')
    } else if (reasonCode === 'not_opened') {
      out.push(isEnL ? 'The signal qualified but the book shows no position or fill — likely a minimum-size, exposure/position-cap, pending-replay or available-funds limit; see the execution log.' : '信号达标但账本没有持仓/成交——可能是最小手数、敞口/仓位上限、待回放或可用资金不足，具体见执行日志。')
    }
    if (!out.length) out.push(isEnL ? `Why not open: ${translateReasonCode(reasonCode, 'en').plain}` : `为什么不开：${translateReasonCode(reasonCode, 'zh').plain}`)
    return out
  }
  if (action === 'watch') {
    if (classic.net != null && classic.threshold != null) {
      if (isEnL) {
        out.push(`Why not open: classic net score ${classic.net.toFixed(2)} is below the ${classic.threshold.toFixed(2)} entry threshold — there is a lean, but not enough conviction.`)
        if (classic.factorsText) out.push(`What the classic factors say: ${classic.factorsText}.`)
      } else {
        out.push(`为什么不开：经典策略净分 ${classic.net.toFixed(2)} 没到 ${classic.threshold.toFixed(2)} 的入场门槛——有倾向，但还不够有把握。`)
        if (classic.factorsText) out.push(`经典因子怎么想：${classic.factorsText}。`)
      }
    } else {
      out.push(isEnL ? `Why not open: ${translateReasonCode(reasonCode, 'en').plain}` : `为什么不开：${translateReasonCode(reasonCode, 'zh').plain}`)
    }
    return out
  }
  if (action === 'skip') {
    const rc = reasonCode
    if (rc === 'low_confidence' || model.staleReason === 'low_confidence' || model.staleReason === 'lowConf') {
      const conf = model.confText || (isEnL ? 'confidence is below the threshold' : '把握分低于门槛')
      if (isEnL) {
        out.push(`Why not open: ${conf}; confidence is below the threshold, so the model is not sure enough to trade. Not a bearish call.`)
        if (model.hasProbs) out.push(`What the model sees: ${model.probsText}; a low-confidence reading is not a direction to short.`)
      } else {
        out.push(`为什么不开：${conf}，把握分低于门槛，模型不够确定，所以不交易。这不是看空。`)
        if (model.hasProbs) out.push(`模型看到的是：${model.probsText}；把握不够不等于看空，更不是做空信号。`)
      }
      return out
    }
    if (rc === 'model_unavailable' || rc === 'no_forecast' || rc === 'model_expired' || rc === 'version_mismatch' || rc === 'awaiting_live') {
      const info = translateReasonCode(rc === 'model_unavailable' ? (model.staleReason ?? rc) : rc, locale)
      const stale = model.staleReason ?? rc
      if (isEnL) {
        out.push(`Why not open: the model has no usable signal this round (${stale}: ${info.plain}). Not a bearish call.`)
        if (classic.hasClassic && classic.net != null) out.push(`Classic strategies gave ${classic.net.toFixed(2)}${classic.threshold != null ? ` vs threshold ${classic.threshold.toFixed(2)}` : ''}; in this mode that is not enough / not used for entry.`)
      } else {
        out.push(`为什么不开：模型这次没有可用信号（${stale}：${info.plain}）。这不是看空。`)
        if (classic.hasClassic && classic.net != null) out.push(`经典策略这边净分 ${classic.net.toFixed(2)}${classic.threshold != null ? `，门槛 ${classic.threshold.toFixed(2)}` : ''}；当前模式下不够/不用于入场。`)
      }
      return out
    }
    if (isEnL) out.push(`Why not open: ${translateReasonCode(rc, 'en').plain}`)
    else out.push(`为什么不开：${translateReasonCode(rc, 'zh').plain}`)
    return out
  }
  if (action === 'waiting') {
    if (reasonCode === 'session_not_running') {
      out.push(isEnL ? 'Why not open: the trading session is not running, so the system only displays the latest assessment.' : '为什么不开：交易会话没有在运行，系统只展示最近判定，不会下单。')
    } else if (reasonCode === 'order_pending') {
      out.push(isEnL ? 'Why not open yet: the order is already out and waiting for a fill or acknowledgement; it updates on the next round.' : '为什么还没开：订单已经报出，正在等成交/回报；成交后下一轮更新。')
    } else {
      out.push(isEnL ? `Why not open yet: ${translateReasonCode(reasonCode, 'en').plain}` : `为什么还没开：${translateReasonCode(reasonCode, 'zh').plain}`)
    }
    return out
  }
  // Unknown/unlisted action: still state the reason in plain words (never invent a meaning).
  const rf = translateReasonCode(reasonCode, locale)
  out.push(isEnL ? `What happened: ${rf.plain}` : `为什么没有动作：${rf.plain}`)
  return out
}

function buildEvidenceNote(trace, ctx) {
  const { locale, model } = ctx
  const isEnL = locale === 'en'
  const ev = evidenceSummary(trace, model.family)
  const family = model.family
  const attribution = isEnL
    ? 'The model only outputs probabilities/directions; there are no visible attention weights. This is not an LLM inner monologue and there is no hidden generative reasoning text.'
    : '模型只输出概率/方向，没有可展示的注意力权重；这不是 LLM 的内心独白，也没有隐藏的生成式推理文本。'
  const groupPlain = (keys) => keys.map(k => {
    const g = TRANSLATION_RULES.evidenceGroups[k]
    return g ? `${tr(g.label, locale)}（${tr(g.what, locale)}）` : k
  }).join(isEnL ? '; ' : '；')
  let text
  if (ev.mode === 'v3') {
    const dim = ev.evidenceDim ?? 73
    if (ev.zero) {
      if (isEnL) {
        text = `Effective evidence dimensions this time: 0. The ${dim} Evidence Fabric dimensions (events, calibration, global backdrop, experience/memory, notes/strategy/coach, archive history, real fills, evolution) are all treated as missing (value 0, mask 0). The model did not use them, so we cannot say events or notes are having an effect; this is lack of accumulated evidence, not a bearish call. ${attribution}`
      } else {
        text = `这次证据层有效维度 0：事件、校准、全球环境、经验/记忆、笔记/策略/教练、历史库、真实成交、演化这 ${dim} 维全部按缺失处理（值 0、mask=0），模型没有用到它们。所以不能说事件/笔记在起作用；这是证据积累不足，不是模型看空。${attribution}`
      }
    } else if (ev.availableGroups.length || (ev.availableRows != null && ev.availableRows > 0) || (ev.effectiveDims != null && ev.effectiveDims > 0)) {
      const list = groupPlain(ev.availableGroups)
      const extra = ev.availableRows != null ? (isEnL ? ` Available rows: ${ev.availableRows}.` : `可用样本行：${ev.availableRows}。`) : ''
      if (isEnL) text = `Evidence is only partially available this time${list ? ` — groups with values: ${list}` : ''}.${extra} The remaining groups are treated as missing (0 + mask 0). The model only outputs probabilities/directions; no attention weights are exported, so we cannot claim which event or note drove the call. ${attribution}`
      else text = `这次证据层只有部分组有值${list ? `——有值的组：${list}` : ''}。${extra}其余组按缺失处理（0+mask=0）。模型只输出概率/方向，没有导出注意力权重，所以我们不能断言是哪条事件/笔记在起作用。${attribution}`
    } else {
      if (isEnL) text = `The model contract includes the ${dim} Evidence Fabric dimensions (ALL contract), but no per-sample evidence coverage was recorded at runtime, so we cannot confirm which groups had values this time. The model only outputs probabilities/directions; there are no visible attention weights, and we cannot attribute the call to events or notes. ${attribution}`
      else text = `这次模型的契约包含 Evidence Fabric 的 ${dim} 维（全证据 ALL），但运行时没有记录逐样本证据覆盖，无法确认本次哪些组真正有值。模型只输出概率/方向，没有可展示的注意力权重；不能把结果归因于事件或笔记。${attribution}`
    }
  } else if (family.key === 'unknown') {
    if (isEnL) {
      text = `The model family could not be identified from this trace (feature contract: ${family.contractName || 'unknown'}). We cannot confirm whether the 73 Evidence Fabric dimensions were part of this run, so we make no attribution claim about events/notes. ${attribution}`
    } else {
      text = `这次 trace 里没有识别出模型家族（特征契约：${family.contractName || '未知'}），无法确认 Evidence Fabric 的 73 维是否进入本次判断；因此不对“事件/笔记是否起作用”下结论。${attribution}`
    }
  } else {
    const famMeta = family.meta
    const evCount = numOrNull(asObj(ctx.inputs.worldEvents).count)
    const evScore = numOrNull(asObj(ctx.inputs.worldEvents).score)
    const worldScore = numOrNull(asObj(ctx.inputs.market).worldScore)
    if (isEnL) {
      text = `The current model is ${famMeta.label.en} (feature contract: ${family.contractName || family.key}). The 73 Evidence Fabric dimensions (events, calibration, global, experience/memory, notes/strategy/coach, archive history, real fills, evolution) are NOT part of this model\u2019s input in this run; it uses market/cross-sectional/macro/time features instead.`
      if (evCount != null && evCount > 0) {
        text += ` Classic rules do read an event-bias summary (${evCount} confirmed event(s), net bias ${evScore == null ? '—' : evScore.toFixed(2)}) and the world score (${worldScore == null ? '—' : worldScore.toFixed(2)}); that is rule input and/or risk gating, not something the model learned, and it is not the v3 evidence layer.`
      }
      text += ` ${attribution}`
    } else {
      text = `当前运行的是${famMeta.label.zh}（特征契约：${family.contractName || family.key}）：Evidence Fabric 的 73 维（事件、校准、全球、经验/记忆、笔记/策略/教练、历史、真实成交、演化）没有进入这次模型判断；模型用的是行情/横截面/宏观/时间等特征。`
      if (evCount != null && evCount > 0) {
        text += `经典规则确实会参考事件偏向（本次 ${evCount} 条已确认事件，净偏向 ${evScore == null ? '—' : evScore.toFixed(2)}）和世界分（${worldScore == null ? '—' : worldScore.toFixed(2)}）；但这是规则输入/风控参考，不是模型学到的，也不等于 v3 证据层在起作用。`
      }
      text += `${attribution}`
    }
  }
  return { text, meta: ev, attribution }
}

// glossary selection: which terms appear in this explanation
function selectGlossary(trace, ctx, evidence) {
  const keys = []
  const add = k => { if (TRANSLATION_RULES.glossary[k] && !keys.includes(k)) keys.push(k) }
  add('probability'); add('confidence'); add('threshold'); add('high_conf')
  add('net'); add('conviction'); add('threshold_classic')
  add('evidence_mask'); add('attention'); add('prob_not_certainty')
  add('control_mode')
  if (ctx.arb.legacy) add('legacy')
  if (ctx.model.hasProbs) { if (ctx.model.up != null) add('prob_up'); if (ctx.model.down != null) add('prob_down'); if (ctx.model.flat != null) add('prob_flat') }
  if (ctx.model.family.key === 'fullmarket_v3' || evidence.mode === 'v3') add('evidence_zero')
  if (numOrNull(asObj(ctx.inputs.market).worldScore) != null || numOrNull(asObj(ctx.inputs.worldEvents).count) > 0) add('world_score')
  if (numOrNull(asObj(ctx.inputs.worldEvents).count) > 0) add('event_bias')
  if (ctx.n.atr != null) add('atr')
  if (ctx.n.stop != null || ctx.n.stopDistance != null) add('stop_distance')
  if (ctx.n.rMultiple != null) add('r_multiple')
  if (ctx.n.riskBudget != null || ctx.n.riskBudgetEstimate != null) add('risk_budget')
  if (ctx.n.cappedBy) add('capped_by')
  if (ctx.n.leverage != null && ctx.n.leverage >= 5 && ctx.n.pos && Object.keys(ctx.n.pos).length) add('leverage')
  if (ctx.risk.blocks.some(b => b.code === 'data_degraded') || (ctx.inputs.barsQuality && ctx.inputs.barsQuality !== 'live')) add('data_degraded')
  if (safeArr(ctx.classic.factors).length) add('factor')
  add('model_family')
  return keys
}

// ---------------------------------------------------------------------------
// 6. Public entry point
// ---------------------------------------------------------------------------

/**
 * Explain one decision trace in plain language.
 *
 * @param {object} trace  raw trace from trace.js (current or ring entry)
 * @param {{locale?: 'zh'|'en', now?: number}} [opts]
 * @returns {object} explain object (schema d01.yuanxi.decision-explain.v1)
 */
export function explainTrace(trace, opts = {}) {
  const locale = normLocale(opts?.locale ?? 'zh')
  const now = numOrNull(opts?.now) ?? Date.now()
  const t = isObj(trace) ? trace : {}
  const inputs = asObj(t.inputs)
  const model = describeModel(t, locale)
  const family = model.family
  const ev = evidenceSummary(t, family)
  const classic = describeClassic(t, locale)
  const arb = describeArbitration(t, locale)
  const risk = describeRisk(t, locale)
  const exec = describeExecution(t, locale)
  const actionRaw = String(t.action ?? t.outputs?.action ?? 'unknown')
  const reasonCodeRaw = String(t.reasonCode ?? t.outputs?.reasonCode ?? 'other')
  const actionInfo = translateAction(actionRaw, locale)
  const reasonInfo = translateReasonCode(reasonCodeRaw, locale)
  const label = String(t.label ?? stripUsdt(t.key ?? '') ?? t.key ?? '—')
  const n = risk.n
  const ctx = { locale, label, action: actionRaw, reasonCode: reasonCodeRaw, model, family, ev, classic, arb, risk, exec, inputs, n, trace: t }

  // warnings: risk blocks first (data/risk), then model/execution caveats.
  const warnings = []
  const seenWarn = new Set()
  const addWarn = (code, severity, text) => {
    if (!code || seenWarn.has(code)) return
    seenWarn.add(code)
    warnings.push({ code, severity, text })
  }
  for (const w of [...risk.warnings, ...exec.warnings]) addWarn(w.code, w.severity, w.text)
  if (model.present && model.covered && !model.valid) {
    const stale = model.staleReason ?? 'no_valid_forecast'
    const isLow = stale === 'low_confidence' || stale === 'lowConf'
    if (isLow) {
      addWarn('low_confidence', 'info', locale === 'en'
        ? `The model is not confident enough${model.confText ? ` (${model.confText})` : ''}; it stays out. Not a bearish call.`
        : `模型把握不够${model.confText ? `（${model.confText}）` : ''}，所以不出手；不是看空。`)
    } else if (stale === 'version_mismatch') {
      addWarn('version_mismatch', 'warn', locale === 'en'
        ? 'The live forecast version does not match the active model version; this signal is not used. Not a bearish call.'
        : 'live 预测版本与当前运行版本不一致，这个信号不被采用；不是看空。')
    } else if (stale === 'expired') {
      addWarn('model_expired', 'warn', locale === 'en' ? 'The forecast is past its validity window; it is not used. Not a bearish call.' : '预测已过期，不被采用；不是看空。')
    } else if (stale === 'awaiting_live' || stale === 'upcoming') {
      addWarn('awaiting_live', 'info', locale === 'en' ? 'This round\u2019s live forecast has not landed yet; waiting.' : '这一轮的 live 预测还没落地，正在等待。')
    } else {
      addWarn('model_unavailable', 'info', locale === 'en'
        ? `The model has no valid forecast this round (${stale}); no actionable direction. This is not a bearish call.`
        : `模型这次没有有效预测（${stale}），没有可执行方向；这不是看空。`)
    }
  }
  if ((actionRaw === 'skip' || actionRaw === 'watch') && (reasonCodeRaw === 'low_confidence' || model.staleReason === 'low_confidence' || model.staleReason === 'lowConf')) {
    addWarn('low_confidence', 'info', locale === 'en'
      ? `The model is not confident enough${model.confText ? ` (${model.confText})` : ''}; it stays out. Not a bearish call.`
      : `模型把握不够${model.confText ? `（${model.confText}）` : ''}，所以不出手；不是看空。`)
  }
  if (actionRaw === 'rejected' || reasonCodeRaw === 'order_rejected') {
    const info = orderErrorInfo(orderErrorFrom(t), locale)
    addWarn('order_rejected', 'warn', locale === 'en'
      ? `Order rejected by the exchange (${info.short}); nothing filled. Not a bearish call.`
      : `挂单被交易所拒绝（${info.short}）；没有成交，也不是模型看空。`)
  }
  const rawExec = asObj(t.execution)
  if (actionRaw === 'cooldown' || asObj(rawExec.cooldown).active === true) {
    const cd = asObj(rawExec.cooldown)
    if (!warnings.some(w => w.code === 'cooldown')) {
      addWarn('cooldown', 'warn', locale === 'en'
        ? `Cooling down after a rejection until ${fmtClock(cd.until)}; no new entry attempts before then.`
        : `拒单冷却中，到 ${fmtClock(cd.until)} 前不再尝试开新仓。`)
    }
  }
  if (ev.mode === 'v3') {
    if (ev.zero) addWarn('evidence_zero', 'info', locale === 'en'
      ? 'Effective evidence dimensions: 0. All Evidence Fabric dimensions are missing (0 + mask 0); the model did not use events/notes, so do not attribute the call to them.'
      : '这次证据层有效维度 0：Evidence Fabric 全部按缺失处理（0+mask0），模型没有用到事件/笔记，不能把结果归因于它们。')
    else if (ev.unknown) addWarn('evidence_unverified', 'info', locale === 'en'
      ? 'The model contract includes evidence dimensions, but no per-sample coverage was recorded; we cannot confirm which evidence groups were active.'
      : '模型契约包含证据维度，但运行时没有记录逐样本覆盖；无法确认这次哪些证据组有效。')
  }
  if (n.leverage != null && n.leverage >= 5 && n.pos && Object.keys(n.pos).length && !warnings.some(w => w.code === 'leverage_risk')) {
    addWarn('leverage_risk', 'info', locale === 'en'
      ? `${n.leverage}x leverage magnifies gains and losses; a roughly ${Math.round(100 / n.leverage)}% adverse move can wipe out the margin.`
      : `${n.leverage} 倍杠杆会放大盈亏；价格反向约 ${Math.round(100 / n.leverage)}% 就可能亏掉保证金。`)
  }
  if (reasonCodeRaw === 'below_threshold' && classic.net != null && classic.threshold != null && classic.net < 0) {
    addWarn('classic_bearish_lean', 'info', locale === 'en'
      ? `Classic strategies lean bearish (net ${classic.net.toFixed(2)}), but still below the ${classic.threshold.toFixed(2)} threshold — that is a lean, not an entry signal.`
      : `经典策略略偏空（净分 ${classic.net.toFixed(2)}），但还没到 ${classic.threshold.toFixed(2)} 的入场门槛——只是倾向，不是做空信号。`)
  }

  const evidenceNote = buildEvidenceNote(t, { locale, model, inputs, ev })
  const attributionNote = locale === 'en'
    ? 'The model only outputs probabilities/directions; there are no visible attention weights. This is not an LLM inner monologue and there is no hidden generative reasoning text.'
    : '模型只输出概率/方向，没有可展示的注意力权重；这不是 LLM 的内心独白，也没有隐藏的生成式推理文本。'

  const headline = buildHeadline(t, ctx)
  const summary = buildSummary(t, ctx)
  const whyNot = buildWhyNot(t, ctx)
  const stepTitles = locale === 'en'
    ? { inputs: 'What it saw', model: 'What the model says', arbitration: 'Who decides', risk: 'Risk & sizing check', execution: 'What actually happened' }
    : { inputs: '看到了什么', model: '模型怎么判断', arbitration: '谁说了算', risk: '风险与仓位检查', execution: '最后做了什么' }
  const inputsText = buildInputsText(t, { locale, model, classic, arb, inputs })
  const steps = [
    { key: 'inputs', title: stepTitles.inputs, text: inputsText.text, tone: inputsText.tone, refs: ['inputs.price', 'inputs.lastBar', 'inputs.barsQuality', 'inputs.market.regime', 'inputs.market.worldScore', 'inputs.market.flow', 'inputs.worldEvents', 'inputs.memory', 'inputs.experiences', 'inputs.notes', 'inputs.classic', 'inputs.evidence'] },
    { key: 'model', title: stepTitles.model, text: model.text, tone: model.tone, refs: ['model.present', 'model.covered', 'model.valid', 'model.probUp', 'model.probDown', 'model.probFlat', 'model.probSource', 'model.confidence', 'model.threshold', 'model.highConf', 'model.direction', 'model.staleReason', 'model.family', 'model.version'] },
    { key: 'arbitration', title: stepTitles.arbitration, text: arb.text, tone: arb.tone, refs: ['arbitration.mode', 'arbitration.legacy', 'arbitration.driver', 'arbitration.agree', 'arbitration.conflict', 'arbitration.conflictAction', 'arbitration.riskMultiplier', 'arbitration.fallback', 'arbitration.vetoed', 'inputs.classic.topContributions'] },
    { key: 'risk', title: stepTitles.risk, text: risk.text, tone: risk.tone, refs: ['risk.blockReasons', 'risk.riskBudget', 'risk.riskBudgetEstimate', 'risk.cappedBy', 'risk.leverage', 'risk.atr', 'plan.entry', 'plan.stop', 'plan.target1', 'plan.stopDistance', 'execution.position'] },
    { key: 'execution', title: stepTitles.execution, text: exec.text, tone: exec.tone, refs: ['outputs.action', 'outputs.reasonCode', 'outputs.orderStatus', 'execution.position', 'execution.order', 'execution.cooldown', 'execution.lastTrade', 'execution.session', 'updates'] },
  ]

  const glossaryKeys = selectGlossary(t, { ...ctx, risk }, ev)
  const glossary = glossaryKeys.map(k => {
    const g = TRANSLATION_RULES.glossary[k]
    return { key: k, label: tr(g.label, locale), plain: tr(g.plain, locale), technical: tr(g.technical ?? g.plain, locale) }
  })

  const verdictTone = ['blocked', 'cooldown'].includes(actionRaw) ? 'warn' : actionRaw === 'rejected' ? 'bad' : actionRaw === 'open' || actionRaw === 'hold' ? 'ok' : 'info'
  const verdictLabel = actionRaw === 'blocked' && (reasonCodeRaw === 'data_degraded' || risk.blocks.some(b => b.code === 'data_degraded'))
    ? (locale === 'en' ? 'Paused (data degraded)' : '风控暂停（数据降级）')
    : actionInfo.label
  const verdictPlain = reasonCodeRaw === 'data_degraded' || (actionRaw === 'blocked' && risk.blocks.some(b => b.code === 'data_degraded'))
    ? (locale === 'en' ? 'No trade this time: data is degraded and risk paused new entries. Not a bearish call.' : '这次不交易：数据降级、风控暂停新开仓；不是模型看空。')
    : (reasonInfo.known ? reasonInfo.plain : actionInfo.plain)

  const barsQuality = inputs.barsQuality ?? null
  const dataDegraded = Boolean(barsQuality && barsQuality !== 'live') || risk.blocks.some(b => b.code === 'data_degraded')
  const dataQuality = {
    barsQuality,
    dataDegraded,
    note: dataDegraded
      ? (locale === 'en' ? 'Market data is marked degraded (incomplete/delayed or substitute data); risk pauses new entries. Not a bearish signal.' : '行情数据被标记为降级（不完整/延迟或替代数据）；风控暂停新开仓。这不是看空信号。')
      : barsQuality
        ? (locale === 'en' ? 'Market data is fresh (live).' : '行情数据正常（live）。')
        : (locale === 'en' ? 'No data-quality flag was recorded.' : '没有记录行情质量标记。'),
  }

  return {
    version: EXPLAIN_VERSION,
    schema: EXPLAIN_SCHEMA,
    locale,
    traceId: t.id ?? null,
    key: t.key ?? null,
    label,
    action: actionRaw,
    reasonCode: reasonCodeRaw,
    tone: verdictTone,
    headline,
    summary,
    plain: summary,
    steps,
    verdict: { action: actionRaw, label: verdictLabel, plain: verdictPlain, tone: verdictTone },
    whyNot,
    warnings,
    warningTexts: warnings.map(w => w.text),
    evidenceNote: evidenceNote.text,
    attributionNote,
    glossary,
    glossaryTerms: glossaryKeys,
    dataQuality,
    generatedAt: now,
    generatedAtIso: new Date(now).toISOString(),
    meta: {
      traceSchema: t.schema ?? null,
      traceTs: numOrNull(t.ts),
      live: t.live === true,
      controlMode: arb.modeKey,
      controlModeLabel: tr(arb.modeMeta.label, locale),
      modelFamily: family.key,
      modelFamilyLabel: tr(family.meta.label, locale),
      modelVersion: asObj(t.model).version ?? null,
      hasPosition: Boolean(n.pos && Object.keys(n.pos).length),
      reasonKnown: reasonInfo.known,
      evidenceMode: ev.mode,
      evidenceZero: ev.mode === 'v3' ? ev.zero : null,
      orderError: orderErrorFrom(t) || null,
    },
    attribution: { kind: 'auditable_io_chain_not_llm_cot', modelOutputOnly: true, attentionAvailable: false },
  }
}

function buildInputsText(trace, { locale, model, classic, arb, inputs }) {
  const isEnL = locale === 'en'
  const bits = []
  const price = numOrNull(inputs.price)
  const regime = asObj(inputs.market).regime
  const regimeLabel = isEnL ? (REGIME_EN[regime] ?? regime ?? '—') : (asObj(inputs.market).regimeLabel ?? regime)
  const q = inputs.barsQuality ?? null
  const worldScore = numOrNull(asObj(inputs.market).worldScore)
  const flow = asObj(asObj(inputs.market).flow)
  const ev = asObj(inputs.worldEvents)
  const mem = asObj(inputs.memory)
  const exp = asObj(inputs.experiences)
  const notes = asObj(inputs.notes)
  const barsTxt = q == null
    ? (isEnL ? 'data quality not recorded' : '行情质量未记录')
    : q === 'live'
      ? (isEnL ? 'market data live/normal' : '行情数据正常（live）')
      : (isEnL ? `market data DEGRADED (${q})` : `行情数据降级（${q}）`)
  if (isEnL) {
    bits.push(`Price ${fmtPrice(price)}; market phase: ${regimeLabel ?? '—'}${regime ? ` (${regime})` : ''}; ${barsTxt}.`)
    if (worldScore != null) bits.push(`World score ${worldScore.toFixed(2)}${asObj(inputs.market).worldBlock === true ? ' (gate: weak, new entries paused)' : ''}${flow.score != null ? `; capital flow ${Number(flow.score) >= 0 ? 'positive' : 'negative'} (score ${Number(flow.score).toFixed(2)}${flow.breadth != null ? `, breadth ${fmtProb(flow.breadth)}` : ''})` : ''}.`)
    else if (flow.score != null) bits.push(`Capital flow ${Number(flow.score) >= 0 ? 'positive' : 'negative'} (score ${Number(flow.score).toFixed(2)}${flow.breadth != null ? `, breadth ${fmtProb(flow.breadth)}` : ''}).`)
    if (Number(ev.count) > 0) bits.push(`Event bias (classic-rule view): ${ev.count} confirmed event(s), net bias ${ev.score == null ? '—' : Number(ev.score).toFixed(2)}.`)
    else bits.push('Event bias: no confirmed matching event in the classic-rule window.')
    if (mem.available === true) bits.push(`Memory: ${mem.samples ?? '—'} sample(s) for this symbol/regime${mem.winRate != null ? `, historical win rate ${fmtProb(mem.winRate)}` : ', win rate not available'} (quality ${mem.quality ?? 'unknown'}).`)
    else bits.push('Memory: no historical sample for this symbol yet.')
    if (Number(exp.total) > 0) bits.push(`Experience cloud: ${exp.total} experience item(s) total${safeArr(exp.recent).length ? ` (latest status: ${safeArr(exp.recent).map(r => r.status).join(', ')})` : ''}.`)
    if (Number(notes.matched) > 0 || Number(notes.total) > 0) bits.push(`Notes: ${Number(notes.matched) || 0} matching this symbol, ${Number(notes.total) || 0} total.`)
    if (inputs.fastPath === true) bits.push('Fast path for model-covered symbols: classic factors were not computed.')
  } else {
    bits.push(`现价 ${fmtPrice(price)}；市场阶段：${regimeLabel ?? '—'}${regime ? `（${regime}）` : ''}；${barsTxt}。`)
    if (worldScore != null) {
      const lean = worldScore > 0.15 ? '偏多' : worldScore < -0.15 ? '偏空' : '中性'
      bits.push(`世界分 ${worldScore.toFixed(2)}（${lean}）${asObj(inputs.market).worldBlock === true ? '，闸门偏弱、暂缓新开仓' : ''}${flow.score != null ? `；资金面：${flow.side ?? (flow.score >= 0 ? '偏多' : '偏空')}（分 ${Number(flow.score).toFixed(2)}${flow.breadth != null ? `，宽度 ${fmtProb(flow.breadth)}` : ''}）` : ''}。`)
    } else if (flow.score != null) {
      bits.push(`资金面：${flow.side ?? '—'}（分 ${Number(flow.score).toFixed(2)}${flow.breadth != null ? `，宽度 ${fmtProb(flow.breadth)}` : ''}）。`)
    }
    if (Number(ev.count) > 0) bits.push(`事件偏向（经典规则口径）：${ev.count} 条已确认事件，净偏向 ${ev.score == null ? '—' : Number(ev.score).toFixed(2)}${ev.top?.[0]?.title ? `；最相关：${String(ev.top[0].title).slice(0, 40)}` : ''}。`)
    else bits.push('事件偏向：当前没有已确认的相关事件。')
    if (mem.available === true) bits.push(`记忆：该标的/阶段有 ${mem.samples ?? '—'} 次历史样本${mem.winRate != null ? `，历史胜率 ${fmtProb(mem.winRate)}` : '，胜率暂无'}（质量 ${mem.quality ?? 'unknown'}）。`)
    else bits.push('记忆：该标的暂无历史样本。')
    if (Number(exp.total) > 0) bits.push(`经验云：全库 ${exp.total} 条经验${safeArr(exp.recent).length ? `（最近状态：${safeArr(exp.recent).map(r => r.status).join('、')}）` : ''}。`)
    if (Number(notes.matched) > 0 || Number(notes.total) > 0) bits.push(`笔记：匹配该标的 ${Number(notes.matched) || 0} 条，全库 ${Number(notes.total) || 0} 条。`)
    if (inputs.fastPath === true) bits.push('这是模型覆盖标的的快速路径：没有计算经典因子。')
  }
  const tone = q && q !== 'live' ? 'warn' : 'info'
  return { text: bits.join(' '), tone }
}

// ---------------------------------------------------------------------------
// 7. Convenience helpers for traceView / API / UI
// ---------------------------------------------------------------------------

/** Compact index entry for a list (top-level `explain.recent[]`). */
export function explainIndexRow(explain, locale = 'zh') {
  if (!isObj(explain)) return null
  return {
    id: explain.traceId, key: explain.key, label: explain.label,
    action: explain.action, actionLabel: explain.verdict?.label ?? null,
    reasonCode: explain.reasonCode, headline: explain.headline, tone: explain.tone,
  }
}

/**
 * Add `explain` to a traceView-shaped object (current + recent) and a compact
 * top-level index. Returns a new object; does not mutate the input traces.
 */
export function attachExplanations(view, { locale = 'zh', now = Date.now(), enabled = true } = {}) {
  if (!isObj(view)) return view
  const lc = normLocale(locale)
  if (!enabled) return { ...view, explain: null }
  const recent = safeArr(view.recent).map(row => (isObj(row) ? { ...row, explain: explainTrace(row, { locale: lc, now }) } : row))
  const current = isObj(view.current) ? { ...view.current, explain: explainTrace(view.current, { locale: lc, now }) } : view.current ?? null
  return {
    ...view,
    current,
    recent,
    explain: {
      version: EXPLAIN_VERSION,
      schema: EXPLAIN_SCHEMA,
      locale: lc,
      generatedAt: now,
      currentId: current?.explain?.traceId ?? current?.id ?? null,
      currentKey: current?.explain?.key ?? current?.key ?? null,
      recent: recent.map(row => explainIndexRow(row?.explain, lc)).filter(Boolean),
    },
  }
}

/** Minimal explain list response for `GET /d01/api/yuanxi/decision-explain`. */
export function explainView(view, { locale = 'zh', limit = 10, now = Date.now() } = {}) {
  const lc = normLocale(locale)
  const lim = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)))
  const recentFull = safeArr(view?.recent).slice(0, lim).map(row => {
    const ex = isObj(row?.explain) ? row.explain : explainTrace(row, { locale: lc, now })
    return {
      id: row?.id ?? null, key: row?.key ?? null, label: row?.label ?? null,
      action: row?.action ?? null, reasonCode: row?.reasonCode ?? null, ts: numOrNull(row?.ts),
      headline: ex?.headline ?? null,
      explain: ex,
    }
  })
  const currentEx = isObj(view?.current) ? (isObj(view.current.explain) ? view.current.explain : explainTrace(view.current, { locale: lc, now })) : null
  return {
    ok: view?.ok !== false,
    schema: EXPLAIN_SCHEMA,
    generatedAt: now,
    serverNow: now,
    locale: lc,
    selected: view?.selected ?? null,
    current: isObj(view?.current) ? {
      id: view.current.id ?? null, key: view.current.key ?? null, label: view.current.label ?? null,
      action: view.current.action ?? null, reasonCode: view.current.reasonCode ?? null, ts: numOrNull(view.current.ts),
      headline: currentEx?.headline ?? null,
      explain: currentEx,
    } : null,
    recent: recentFull,
    control: view?.control ?? null,
    model: view?.model ?? null,
    snapshot: view?.snapshot ?? null,
    limits: { limit: lim, returned: recentFull.length, recentAvailable: safeArr(view?.recent).length },
    errors: safeArr(view?.errors),
  }
}

export default {
  EXPLAIN_VERSION, EXPLAIN_SCHEMA, TRANSLATION_RULES,
  translateAction, translateReasonCode, translateFactor, explainTrace,
  explainIndexRow, attachExplanations, explainView,
  fmtPrice, fmtProb, fmtPoints, fmtPct, fmtX, fmtClock,
}
