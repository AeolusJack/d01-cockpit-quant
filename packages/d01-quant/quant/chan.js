/**
 * 缠论结构识别（简化版）：分型 → 笔 → 中枢 → 买卖点。
 *
 * 纯函数，无第三方依赖，不读写文件、不联网。
 * 输入 bars 为升序 K 线数组，元素形如 [ts, open, high, low, close, volume]。
 */

const PERIOD_RSI = 14
const EPS = 1e-12

/** Wilder RSI，返回与收盘价等长的序列，前 period 位为 null。 */
function rsiSeries(closes, period = PERIOD_RSI) {
  const out = new Array(closes.length).fill(null)
  if (closes.length <= period) return out
  let gain = 0
  let loss = 0
  for (let i = 1; i <= period; i += 1) {
    const diff = closes[i] - closes[i - 1]
    if (diff > 0) gain += diff
    else loss -= diff
  }
  let avgGain = gain / period
  let avgLoss = loss / period
  const rsiOf = () => (avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss))
  out[period] = rsiOf()
  for (let i = period + 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1]
    avgGain = (avgGain * (period - 1) + Math.max(0, diff)) / period
    avgLoss = (avgLoss * (period - 1) + Math.max(0, -diff)) / period
    out[i] = rsiOf()
  }
  return out
}

/** 空结构：数据不足或全部无效时返回。 */
function emptyResult() {
  return { fractals: [], strokes: [], centers: [], points: [], trend: 'range' }
}

/** 清洗 K 线：丢掉非数组、字段非有限数、高低倒挂的行；保留原始下标。 */
function sanitize(bars) {
  const list = []
  if (!Array.isArray(bars)) return list
  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i]
    if (!Array.isArray(bar) || bar.length < 5) continue
    const open = bar[1]
    const high = bar[2]
    const low = bar[3]
    const close = bar[4]
    // NaN / Infinity / 非数字一律丢弃，避免污染极值与指标
    if (![open, high, low, close].every(value => typeof value === 'number' && Number.isFinite(value))) continue
    if (high < low) continue
    list.push({ pos: list.length, index: i, ts: bar[0], open, high, low, close })
  }
  return list
}

/** 极值严格比较（相等不构成分型）。 */
function isTop(list, p) {
  const prev = list[p - 1]
  const cur = list[p]
  const next = list[p + 1]
  return cur.high > prev.high + EPS && cur.high > next.high + EPS
}

function isBottom(list, p) {
  const prev = list[p - 1]
  const cur = list[p]
  const next = list[p + 1]
  return cur.low < prev.low - EPS && cur.low < next.low - EPS
}

/** 分型振幅：顶 = 中间高点减去左右高点较大者；底 = 左右低点较小者减去中间低点。 */
function amplitudeOf(list, p, kind) {
  const prev = list[p - 1]
  const cur = list[p]
  const next = list[p + 1]
  return kind === 'top'
    ? cur.high - Math.max(prev.high, next.high)
    : Math.min(prev.low, next.low) - cur.low
}

/** 顶/底同时成立时取振幅更大者；相等时按顶处理（约定）。 */
function pickKind(list, p) {
  const top = isTop(list, p)
  const bottom = isBottom(list, p)
  if (top && bottom) {
    return amplitudeOf(list, p, 'top') >= amplitudeOf(list, p, 'bottom') ? 'top' : 'bottom'
  }
  if (top) return 'top'
  if (bottom) return 'bottom'
  return null
}

/** 1) 三根 K 线找分型，2) 合并同类相邻分型，保证严格顶底交替。 */
function findFractals(list) {
  const raw = []
  for (let p = 1; p < list.length - 1; p += 1) {
    const kind = pickKind(list, p)
    if (!kind) continue
    const bar = list[p]
    raw.push({
      pos: p,
      index: bar.index,
      ts: bar.ts,
      price: kind === 'top' ? bar.high : bar.low,
      kind,
    })
  }
  const alt = []
  for (const fractal of raw) {
    const last = alt[alt.length - 1]
    if (!last) {
      alt.push(fractal)
      continue
    }
    if (last.kind === fractal.kind) {
      // 相邻同类：保留更极端的一个
      const stronger = fractal.kind === 'top' ? fractal.price > last.price : fractal.price < last.price
      if (stronger) alt[alt.length - 1] = fractal
    } else {
      alt.push(fractal)
    }
  }
  return alt
}

/**
 * 由交替分型生成笔：间隔 >= minGap 根 K 线且振幅 >= minAmpPct%。
 * 不合格的候选分型直接丢弃；它后面的同类分型若更极端则替换上一个节点（即“合并”）。
 */
function buildStrokeNodes(alt, list, minGap, minAmpPct) {
  const nodes = []
  for (const fractal of alt) {
    const last = nodes[nodes.length - 1]
    if (!last) {
      nodes.push(fractal)
      continue
    }
    if (fractal.kind === last.kind) {
      const stronger = fractal.kind === 'top' ? fractal.price > last.price : fractal.price < last.price
      if (stronger) nodes[nodes.length - 1] = fractal
      continue
    }
    // 结构有效性：底必须低于前一个顶、顶必须高于前一个底，否则不算真正折返
    const ordered = fractal.kind === 'top' ? fractal.price > last.price : fractal.price < last.price
    if (!ordered) continue
    const gap = fractal.pos - last.pos
    const base = Math.abs(last.price)
    const ampPct = base > 0 ? (Math.abs(fractal.price - last.price) / base) * 100 : Infinity
    if (gap >= minGap && ampPct >= minAmpPct) nodes.push(fractal)
    // 不合格：丢弃该分型，交给后续同类分型与 last 比较完成合并
  }
  return nodes
}

/** 由相邻分型节点生成笔，high/low 覆盖整段 K 线。 */
function buildStrokes(nodes, list) {
  const strokes = []
  const pairs = []
  for (let k = 1; k < nodes.length; k += 1) {
    const from = nodes[k - 1]
    const to = nodes[k]
    let high = Math.max(from.price, to.price)
    let low = Math.min(from.price, to.price)
    for (let p = from.pos; p <= to.pos; p += 1) {
      if (list[p].high > high) high = list[p].high
      if (list[p].low < low) low = list[p].low
    }
    strokes.push({
      from: { index: from.index, ts: from.ts, price: from.price },
      to: { index: to.index, ts: to.ts, price: to.price },
      direction: to.price > from.price ? 'up' : 'down',
      high,
      low,
    })
    pairs.push([from, to])
  }
  return { strokes, pairs }
}

/** 连续三笔区间取交集构成中枢，随后向后延伸直到重叠消失。 */
function buildCenters(strokes) {
  const centers = []
  const spans = []
  let i = 0
  while (i + 2 < strokes.length) {
    const trio = [strokes[i], strokes[i + 1], strokes[i + 2]]
    const zg = Math.min(...trio.map(stroke => stroke.high))
    const zd = Math.max(...trio.map(stroke => stroke.low))
    if (!(zg > zd)) {
      i += 1
      continue
    }
    let end = i + 2
    while (end + 1 < strokes.length) {
      const next = strokes[end + 1]
      // 与 [zd, zg] 仍有重叠即并入（ZG/ZD 保持首三笔的定义不变）
      if (next.high > zd && next.low < zg) end += 1
      else break
    }
    const first = strokes[i].from
    const last = strokes[end].to
    centers.push({
      startIndex: first.index,
      endIndex: last.index,
      from: { index: first.index, ts: first.ts, price: first.price },
      to: { index: last.index, ts: last.ts, price: last.price },
      zg,
      zd,
      strokes: end - i + 1,
    })
    spans.push([i, end])
    i = end + 1
  }
  return { centers, spans }
}

/** 底部之后 1~3 根内是否收阳或反弹。 */
function reboundAfter(list, pos) {
  for (let k = 1; k <= 3; k += 1) {
    const p = pos + k
    if (p >= list.length) break
    const bar = list[p]
    if (bar.close > bar.open || bar.close > list[p - 1].close) return true
  }
  return false
}

/** 顶部之后 1~3 根内是否收阴或回落。 */
function pullbackAfter(list, pos) {
  for (let k = 1; k <= 3; k += 1) {
    const p = pos + k
    if (p >= list.length) break
    const bar = list[p]
    if (bar.close < bar.open || bar.close < list[p - 1].close) return true
  }
  return false
}

/** 4) 买卖点识别；rsi 为按下标对齐的 RSI14 序列。 */
function buildPoints({ nodes, strokes, pairs, list, centers, spans, rsi }) {
  const marks = []
  const add = (type, node, note) => {
    marks.push({ type, index: node.index, ts: node.ts, price: node.price, note, pos: node.pos })
  }
  const bottoms = nodes.filter(node => node.kind === 'bottom')
  const tops = nodes.filter(node => node.kind === 'top')

  // 一买 / 一卖：相邻同向笔比较，价格新低（新高）而 RSI 反向（背离），且随后有确认
  for (let s = 2; s < strokes.length; s += 1) {
    const cur = pairs[s][1]
    const prev = pairs[s - 2][1]
    if (strokes[s].direction === 'down' && strokes[s - 2].direction === 'down') {
      if (!(cur.price < prev.price)) continue
      const rsiNow = rsi[cur.pos]
      const rsiPrev = rsi[prev.pos]
      if (!Number.isFinite(rsiNow) || !Number.isFinite(rsiPrev) || !(rsiNow > rsiPrev)) continue
      if (!reboundAfter(list, cur.pos)) continue
      add('buy1', cur, '下跌段创新低但 RSI 高于前低（底背离），随后收阳/反弹')
    } else if (strokes[s].direction === 'up' && strokes[s - 2].direction === 'up') {
      if (!(cur.price > prev.price)) continue
      const rsiNow = rsi[cur.pos]
      const rsiPrev = rsi[prev.pos]
      if (!Number.isFinite(rsiNow) || !Number.isFinite(rsiPrev) || !(rsiNow < rsiPrev)) continue
      if (!pullbackAfter(list, cur.pos)) continue
      add('sell1', cur, '上涨段创新高但 RSI 低于前高（顶背离），随后收阴/回落')
    }
  }

  // 二买：一买之后第一个回调低点不破一买低点（0.5% 容差）
  for (const b1 of marks.filter(mark => mark.type === 'buy1')) {
    const next = bottoms.find(node => node.pos > b1.pos)
    if (!next) continue
    if (next.price < b1.price * (1 - 0.005)) continue
    add('buy2', next, '一买后首个回调不破一买低点（容差 0.5%）')
  }

  // 二卖：一卖之后第一个反弹高点不破一卖高点（0.5% 容差）
  for (const s1 of marks.filter(mark => mark.type === 'sell1')) {
    const next = tops.find(node => node.pos > s1.pos)
    if (!next) continue
    if (next.price > s1.price * (1 + 0.005)) continue
    add('sell2', next, '一卖后首个反弹不破一卖高点（容差 0.5%）')
  }

  // 三买：收盘向上离开中枢，随后首个回调低点仍在中枢上沿之上
  for (let c = 0; c < centers.length; c += 1) {
    const endPos = spans[c][1]
    const center = centers[c]
    let breakout = -1
    for (let p = endPos + 1; p < list.length; p += 1) {
      if (list[p].close > center.zg) {
        breakout = p
        break
      }
    }
    if (breakout < 0) continue
    const nextBottom = bottoms.find(node => node.pos > breakout)
    if (!nextBottom) continue
    let lowest = Infinity
    for (let p = breakout + 1; p <= nextBottom.pos; p += 1) {
      if (list[p].low < lowest) lowest = list[p].low
    }
    // 回落到 zg 之下则视为重新进入中枢，三买不成立
    if (lowest > center.zg) add('buy3', nextBottom, '向上离开中枢后回踩不破中枢上沿 zg')
  }

  // 三卖：收盘向下跌破中枢，随后首个反弹高点仍在中枢下沿之下
  for (let c = 0; c < centers.length; c += 1) {
    const endPos = spans[c][1]
    const center = centers[c]
    let breakout = -1
    for (let p = endPos + 1; p < list.length; p += 1) {
      if (list[p].close < center.zd) {
        breakout = p
        break
      }
    }
    if (breakout < 0) continue
    const nextTop = tops.find(node => node.pos > breakout)
    if (!nextTop) continue
    let highest = -Infinity
    for (let p = breakout + 1; p <= nextTop.pos; p += 1) {
      if (list[p].high > highest) highest = list[p].high
    }
    if (highest < center.zd) add('sell3', nextTop, '向下跌破中枢后反抽不过中枢下沿 zd')
  }

  // 去重：同一位置只保留优先级最高的点，最终按 index 升序
  const priority = { buy1: 0, buy2: 1, buy3: 2, sell1: 3, sell2: 4, sell3: 5 }
  marks.sort((a, b) => a.index - b.index || priority[a.type] - priority[b.type])
  const seen = new Set()
  const points = []
  for (const mark of marks) {
    if (seen.has(mark.index)) continue
    seen.add(mark.index)
    points.push({ type: mark.type, index: mark.index, ts: mark.ts, price: mark.price, note: mark.note })
  }
  return points
}

/** 5) 趋势：比较最后两笔同向笔的低点与高点（笔严格交替，故取倒数第 1、3 笔）。 */
function detectTrend(strokes) {
  if (strokes.length < 3) return 'range'
  const prev = strokes[strokes.length - 3]
  const last = strokes[strokes.length - 1]
  if (prev.direction !== last.direction) return 'range'
  if (last.low > prev.low && last.high > prev.high) return 'up'
  if (last.low < prev.low && last.high < prev.high) return 'down'
  return 'range'
}

export function analyze(bars, options) {
  const opts = options || {}
  const minGap = Number.isFinite(opts.minGap) ? Math.max(1, Math.floor(opts.minGap)) : 4
  const minAmpPct = Number.isFinite(opts.minAmpPct) ? opts.minAmpPct : 0.8

  const list = sanitize(bars)
  // 数据不足 30 根：不识别任何结构
  if (list.length < 30) return emptyResult()

  const closes = list.map(bar => bar.close)
  const rsi = rsiSeries(closes, PERIOD_RSI)

  const alt = findFractals(list)
  const nodes = buildStrokeNodes(alt, list, minGap, minAmpPct)
  const { strokes, pairs } = buildStrokes(nodes, list)
  const { centers, spans } = buildCenters(strokes)
  const points = buildPoints({ nodes, strokes, pairs, list, centers, spans, rsi })

  // 输出的是有效分型（笔端点），与 strokes 一一对应
  return {
    fractals: nodes.map(node => ({ index: node.index, ts: node.ts, price: node.price, kind: node.kind })),
    strokes,
    centers,
    points,
    trend: detectTrend(strokes),
  }
}
