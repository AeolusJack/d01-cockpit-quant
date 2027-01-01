/**
 * Human-readable model descriptions for the "模型说明" / model manager UI.
 *
 * Pure: derives everything from a catalog entry + its metrics. Honest by design
 * — every current model is "recommendedForLive:false": the 65% target is not
 * reached, test netMean is negative (no verified edge), v3 evidence coverage is
 * sparse and attention weights are not exported. Never claims profitability.
 */

const pct = v => {
  const n = Number(v)
  return v == null || !Number.isFinite(n) ? '—' : `${(n * 100).toFixed(1)}%`
}
const bp = v => {
  const n = Number(v)
  if (v == null || !Number.isFinite(n)) return '—'
  return `${n >= 0 ? '+' : ''}${(n * 10000).toFixed(1)}bp`
}
const num = v => {
  const n = Number(v)
  return v == null || !Number.isFinite(n) ? null : n
}

const REC_LABELS = {
  research: { zh: '研究 / 观察（不建议实盘）', en: 'Research / observe (not for live)' },
  paper: { zh: '模拟盘验证（不建议实盘）', en: 'Paper validation (not for live)' },
  'live-candidate': { zh: '小仓实盘候选（仍需人工确认与 flatten）', en: 'Small-size live candidate (manual confirm + flatten still required)' },
}

const LABEL_PREFIX = {
  macro: { zh: '旧版宏观模型', en: 'Legacy macro model' },
  fullmarket: { zh: '全市场统一模型 v2', en: 'Full-market unified model v2' },
  fullmarket_v3: { zh: '全市场 v3 全证据统一模型', en: 'Full-market v3 all-evidence unified model' },
}

function modelKindKey(entry) {
  if (entry.family === 'macro') return 'macro'
  if (entry.modelKind === 'fullmarket_v3' || entry.featureContract?.name === 'all') return 'fullmarket_v3'
  return 'fullmarket'
}

/** Build the bilingual `description` object for a catalog entry (after availability is known). */
export function buildModelDescription(entry) {
  const kind = modelKindKey(entry)
  const contract = entry.featureContract ?? {}
  const isV3 = kind === 'fullmarket_v3'
  const isMacro = kind === 'macro'
  const test = entry.metrics?.test ?? {}
  const acc = num(test.accuracy)
  const hc = num(test.highConfAccuracy)
  const cov = num(test.highConfCoverage)
  const net = num(test.netMean)
  const samples = num(test.samples)
  const profiles = Array.isArray(entry.profiles) ? entry.profiles : []
  const symbols = Array.isArray(entry.symbols) ? entry.symbols : []
  const symbolCount = num(entry.symbolsCount) ?? symbols.length
  const threshold = num(entry.threshold)
  const evidenceDim = num(contract.evidenceDim ?? entry.evidenceInfo?.dim)
  const attention = entry.attention?.enabled === true || contract.attention === true ? true : (entry.attention?.enabled === false || contract.attention === false ? false : null)
  const splits = entry.training?.splits ?? null
  const grid = entry.training?.gridRange ?? null
  const trainWindow = grid && Array.isArray(grid) && grid.length >= 2
    ? { from: grid[0], to: grid[1] }
    : (splits?.test?.dateRange ? { from: splits.test.dateRange[0] ?? null, to: splits.test.dateRange[1] ?? null } : null)
  const byKind = entry.metrics?.byKind && typeof entry.metrics.byKind === 'object'
    ? Object.fromEntries(Object.entries(entry.metrics.byKind).map(([k, v]) => [k, num(v?.assets) ?? null]))
    : null
  const evaluation = test.evaluation ?? (isMacro ? (samples != null ? 'macro-finetune-holdout' : null) : (samples != null ? 'test split (fixed 2026-11-01..12-18)' : null))

  const supports = {
    symbolsCount: symbolCount,
    symbolsSample: symbols.slice(0, 8),
    assetClasses: byKind,
    profiles,
    profilesDetail: Array.isArray(entry.profileKeys) ? entry.profileKeys : [],
    featureSet: entry.featureSet ?? null,
    featureContract: contract.name ?? null,
    featureContractVersion: contract.version ?? null,
    contractHash: contract.hash ?? null,
    evidenceDim,
    evidenceManifestHash: contract.evidenceManifestHash ?? entry.evidenceInfo?.manifestHash ?? null,
    attention,
    attentionType: entry.attention?.type ?? null,
    inputDim: num(entry.inputDim ?? contract.inputDim),
    paramCount: num(entry.paramCount),
    architecture: entry.architecture ?? null,
    threshold,
    trainingWindow: trainWindow,
    samples: { train: num(splits?.train?.n), val: num(splits?.val?.n), test: samples },
    evaluation,
    source: entry.source?.kind ?? null,
    parent: entry.parent ?? null,
    createdAt: entry.createdAt ?? null,
  }

  const smoke = entry.smoke === true
  const metaBitsZh = []
  if (symbolCount) metaBitsZh.push(`${symbolCount} 个标的`)
  if (profiles.length) metaBitsZh.push(`${profiles.join('/')} 周期`)
  if (contract.name) metaBitsZh.push(`${contract.name} 契约`)
  if (isV3 && evidenceDim != null) metaBitsZh.push(`evidence ${evidenceDim} 维`)
  if (threshold != null) metaBitsZh.push(`阈值 ${threshold.toFixed(4)}`)
  let summary, summaryEn
  if (isMacro) {
    const accPart = acc != null ? `test acc ${pct(acc)}${hc != null ? ` / 高置信 ${pct(hc)}@${pct(cov)}` : ''}；` : ''
    summary = `${smoke ? '试跑模型（不用于接入）；' : ''}旧版元始宏观模型（${metaBitsZh.join('、')}）${entry.label && entry.label !== entry.version ? `：${entry.label}` : ''}；${accPart}不保证盈利，建议先模拟盘验证。`
    summaryEn = `${smoke ? 'Smoke model (not for activation); ' : ''}Legacy yuan-shi macro model (${symbolCount} coins, ${profiles.join('/')} profiles, ${contract.name ?? 'base'} features, threshold ${threshold != null ? threshold.toFixed(4) : '—'})${acc != null ? `; test acc ${pct(acc)}${hc != null ? ` / high-conf ${pct(hc)}@${pct(cov)}` : ''}` : ''}; no profit guarantee — validate on paper first.`
  } else if (isV3) {
    const accPart = acc != null ? `test acc ${pct(acc)}${hc != null ? `，高置信 ${pct(hc)}@${pct(cov)}` : ''}；` : ''
    summary = `${smoke ? '试跑模型（不用于接入）；' : ''}全市场 v3 全证据统一模型（${metaBitsZh.join('、')}${attention ? ' · 跨资产 block attention' : attention === false ? ' · 无 attention 消融' : ''}）：${accPart}证据覆盖稀疏、无稳定 edge，建议研究/模拟盘验证，不推荐直接实盘。`
    summaryEn = `${smoke ? 'Smoke model (not for activation); ' : ''}Full-market v3 all-evidence model (${symbolCount} symbols, ${profiles.join('/')} profiles, evidence ${evidenceDim ?? 0} dims${attention ? ' + cross-asset block attention' : attention === false ? ', no-attention ablation' : ''}); ${acc != null ? `test acc ${pct(acc)}${hc != null ? `, high-conf ${pct(hc)}@${pct(cov)}` : ''}; ` : ''}evidence coverage is sparse and there is no verified edge — research/paper only.`
  } else {
    const accPart = acc != null ? `test acc ${pct(acc)}${hc != null ? `，高置信 ${pct(hc)}@${pct(cov)}` : ''}；` : ''
    summary = `${smoke ? '试跑模型（不用于接入）；' : ''}全市场统一模型 v2：覆盖 ${metaBitsZh.join('、')}；${accPart}不保证盈利，建议先模拟盘验证。`
    summaryEn = `${smoke ? 'Smoke model (not for activation); ' : ''}Full-market unified model v2: ${symbolCount} OKX symbols, ${profiles.join('/')} profiles, ${contract.name ?? 'market'} features${threshold != null ? `, threshold ${threshold.toFixed(4)}` : ''}; ${acc != null ? `test acc ${pct(acc)}${hc != null ? `, high-conf ${pct(hc)}@${pct(cov)}` : ''}; ` : ''}no profit guarantee — validate on paper first.`
  }

  // ---- limitations (honest, zh + en) --------------------------------------
  const limitations = []
  const limitationsEn = []
  if (smoke) {
    limitations.push('试跑（smoke）产物：仅用于验证链路，不满足接入条件。')
    limitationsEn.push('Smoke artifact: pipeline validation only; not eligible for activation.')
  }
  if (acc != null) {
    limitations.push(`65% 准确率目标未达成/未验证：当前 test acc ${pct(acc)}${hc != null ? `，高置信 ${pct(hc)}@覆盖率 ${pct(cov)}` : ''}。`)
    limitationsEn.push(`The 65% accuracy target is not reached/verified: test acc ${pct(acc)}${hc != null ? `, high-conf ${pct(hc)}@coverage ${pct(cov)}` : ''}.`)
  }
  if (net != null) {
    if (net <= 0) {
      limitations.push(`test 净收益为负（netMean ${bp(net)}）：没有可验证的稳定 edge，过去表现不代表未来。`)
      limitationsEn.push(`Negative test net return (netMean ${bp(net)}): no verified stable edge; past performance does not predict future results.`)
    } else {
      limitations.push(`test 净收益 ${bp(net)}，但历史回测/固定切分不代表未来。`)
      limitationsEn.push(`Test netMean ${bp(net)}, but historical/fixed-split results do not guarantee future returns.`)
    }
  }
  if (isV3) {
    limitations.push('evidence 训练期覆盖稀疏（train/val 多数为 0+mask）；live 当前 evidence 常为 zero-mask，不等于证据有效（看 status 的 evidenceMode/evidenceCoverage）。')
    limitationsEn.push('Evidence coverage in training is sparse (train/val mostly 0+mask); live evidence is often zero-mask, which is not the same as valid evidence (see status.evidenceMode/evidenceCoverage).')
    if (attention) {
      limitations.push('cross-asset attention 是同一 entry 的 block attention（非全 172 节点全局图），权重未导出、不可解释。')
      limitationsEn.push('Cross-asset attention is block attention over same-entry assets (not a global 172-node graph); weights are not exported/interpretable.')
    } else if (attention === false) {
      limitations.push('该模型是 no-attention 消融版本，不代表完整 v3 架构。')
      limitationsEn.push('No-attention ablation; not the full v3 architecture.')
    }
    if ((evidenceDim ?? 0) <= 0) limitations.push('evidence 维度为 0：ALL 契约不满足，不可接入。')
  }
  if (isMacro) {
    limitations.push(`旧版 macro 模型只覆盖 ${symbolCount} 个币（${symbols.slice(0, 4).join('/')}）；不含全市场股票/ETF/商品、v3 evidence 与 cross-asset attention。`)
    limitationsEn.push(`Legacy macro model covers only ${symbolCount} coins (${symbols.slice(0, 4).join('/')}); no full-market equities/ETFs/commodities, no v3 evidence or cross-asset attention.`)
  }
  if (entry.imported) {
    limitations.push('外部/独立训练产物：评估口径与训练数据未由本系统复核；来源与 sha256 见 source。')
    limitationsEn.push('External/standalone artifact: evaluation protocol and training data were not independently re-checked; see source/sha256.')
  }
  if (Array.isArray(entry.limitations) && entry.limitations.length) {
    limitations.push('报告原始限制：' + entry.limitations.slice(0, 3).join('；'))
    limitationsEn.push('Report limitations: ' + entry.limitations.slice(0, 3).join('; '))
  }
  if (entry.hidden === true) {
    limitations.push('该模型当前已隐藏（软移除）：默认目录不展示，文件与回滚不受影响；点「加载」可恢复。')
    limitationsEn.push('Currently hidden (soft-removed): omitted from the default list; files and rollback are unaffected. Load it to restore.')
  }

  // ---- recommendation ------------------------------------------------------
  let recommendedFor = 'paper'
  if (!entry.ready || smoke || (isV3 && (evidenceDim ?? 0) <= 0)) recommendedFor = 'research'
  else if (isV3) recommendedFor = 'research'
  else if (acc != null && hc != null && net != null && acc >= 0.55 && hc >= 0.55 && net > 0 && (cov == null || cov >= 0.1)) recommendedFor = 'live-candidate'
  // live candidate still requires explicit human confirmation; never auto-live.
  const recommendedForLive = recommendedFor === 'live-candidate'
  const recLabel = REC_LABELS[recommendedFor]

  const howToUse = [
    '先点「用于模拟盘」并确认：会停当前会话与旧 loop、写 deploy/config、起对应 loop 与会话并校验；任一步失败自动回滚上一版本。',
    '用于实盘必须满足：trading.liveEnabled=true + 对应交易所实盘 API key 完整 + OKX simulated=false；有 D-01 记录的持仓时必须勾选 flatten（先市价平仓）。本接口不会替你打开实盘开关。',
    `切换后 universe 设为模型 symbols（${symbolCount} 个）；controlMode 默认 model_primary（确认弹窗可改其它模式）；全市场默认 autoFallback=false + stalePolicy=flatten（不静默回退经典）。`,
    '训练/再训练不会自动激活或改 deploy（除非显式开启 autoPromote="paper" 且 gate 通过）；新模型需手动选择。',
    '可随时「回滚到上一版本」；隐藏（软移除）不删文件、不影响回滚，加载后恢复展示。',
  ]
  const howToUseEn = [
    'Click “Use for paper” and confirm: it stops the current session and old loop, writes deploy/config, starts the matching loop/session and verifies; any failure rolls back to the previous version.',
    'Live requires trading.liveEnabled=true + complete live API keys + OKX simulated=false; if D-01 tracks open positions you must tick flatten (market-close first). Activation never enables live for you.',
    `universe becomes the model symbols (${symbolCount}); controlMode defaults to model_primary (changeable in the confirm dialog); full-market defaults autoFallback=false + stalePolicy=flatten (no silent classic fallback).`,
    'Training/retraining never auto-activates or edits deploy (unless autoPromote="paper" is explicitly enabled and the gate passes); new models require a manual choice.',
    'You can always “Roll back to previous version”; hiding (soft-remove) keeps files and rollback intact and can be restored via Load.',
  ]
  if (isV3) howToUse.push('v3 需要 live_v3.py 与 evidence 在线构建；live 时看 status.evidenceMode/evidenceCoverage，zero-mask 不等于证据有效。')
  if (isMacro) howToUse.push('旧 4 币模型可作为安全回退基座；在训练室选它作为基座可继续微调（isolated，不覆盖基座）。')
  if (hiddenNote(entry)) howToUse.push('该模型当前隐藏：先在「已隐藏/搜索」里点「加载」恢复，才能用于再训练基座或出现在默认列表。')

  const tags = []
  tags.push(isMacro ? 'macro' : isV3 ? 'fullmarket-v3' : 'fullmarket-v2')
  if (isV3) tags.push('all-evidence', attention ? 'cross-asset-attention' : 'no-attention')
  if (entry.featureSet) tags.push(String(entry.featureSet))
  if (smoke) tags.push('smoke')
  if (entry.imported) tags.push('imported', entry.source?.origin === 'reference' ? 'standalone' : 'external')
  if (entry.active) tags.push('active')
  if (entry.previous) tags.push('previous')
  if (entry.hidden) tags.push('hidden')
  if (recommendedFor) tags.push(`recommended:${recommendedFor}`)

  return {
    summary,
    summaryEn,
    supports,
    availability: {
      paper: { ok: entry.canActivate?.paper?.ok === true, reasons: entry.canActivate?.paper?.reasons ?? [] },
      live: { ok: entry.canActivate?.live?.ok === true, reasons: entry.canActivate?.live?.reasons ?? [] },
      active: entry.active === true,
      previous: entry.previous === true,
      hidden: entry.hidden === true,
      gate: entry.gate ?? null,
      recommendedFor,
      recommendedForLabel: recLabel.zh,
      recommendedForLabelEn: recLabel.en,
    },
    howToUse,
    howToUseEn,
    limitations,
    limitationsEn,
    recommendedFor,
    recommendedForLive,
    recommendedForLabel: recLabel.zh,
    recommendedForLabelEn: recLabel.en,
    tags,
    generatedAt: new Date().toISOString(),
  }
}

function hiddenNote(entry) {
  return entry?.hidden === true
}
