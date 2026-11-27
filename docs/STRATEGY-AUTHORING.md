# 自己写一条规则（给人和给 AI 的契约）

D-01 量化的策略库不是「一个模型」，而是**一组各自押注不同假设的规则**：趋势延续、区间突破、均值回归、冲击反手、费率拥挤、事件漂移、缠论买点。每个 tick，每条规则对每个标的投一票，合成器把票按「这条规则的假设和当下行情有多像」加权，得到净分。净分超过门限就开仓。

规则是可以插拔的：**一条规则 = 一个 `.mjs` 文件**。你可以增、删、改、停用，引擎不用重启，下一个 tick 就生效。面板「策略库」页里能直接写、能开关、能调权重；也可以直接把文件放到目录里。

---

## 1. 文件放哪里

```
<归档目录>/strategies/
    my-pullback.mjs
    funding-reversal.mjs
    _draft-不要的可以先下划线开头.mjs   ← 下划线开头的文件会被跳过
```

- 归档目录就是「历史库」用的那个目录（设置里可改，默认在插件目录下的 `quant/state/archive`）。面板「策略库」页顶部会显示当前实际路径。
- 一个文件可以 `export default` 一个规则对象，也可以 `export default [规则1, 规则2]`（也接受 `export const strategy` / `export const strategies`）。
- 文件改动按 mtime 热加载：改完保存，下一个 tick 生效；出错的文件会被跳过并在面板红字列出文件名与错误，**不会影响其它规则和引擎**。

---

## 2. 规则长什么样

```js
export default {
  id: 'my-pullback',                     // 必填，小写、唯一、别改（权重和开关都挂在这个 id 上）
  name: { zh: '我的回踩', en: 'My pullback' },
  explain: { zh: '只在上升趋势里回踩 20 日均线时做多。', en: 'Buy the 20-EMA pullback in an uptrend.' },
  family: 'custom',                      // trend | breakout | reversion | shock | funding | event | custom
  weight: 1,                             // 0..1，这条规则自带的可信度倍率
  affinity: { trendUp: 1, range: 0.2 },  // 可选：覆盖「阶段 → 信任度」
  score(ctx) {
    // 返回 { direction, strength, reason }，或 null 表示这轮不参与
    return { direction: 1, strength: 0.5, reason: 'ema20Pullback' }
  },
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | ✅ | 唯一标识。改名等于新规则，之前的权重/开关会失效。 |
| `score(ctx)` | ✅ | 返回 `{direction, strength, reason}` 或 `null`。允许抛错（会被 catch，当作没投票）。 |
| `name` / `explain` | 建议 | `{zh, en}`，面板和复盘里显示。 |
| `family` | 建议 | 分类，只影响展示与统计。 |
| `weight` | 否 | `0..1`，默认 `1`。乘在最终权重上。 |
| `affinity` | 否 | `{trendUp: 1, trendDown: 1, range: 0.2, squeeze: 0.3, shock: 0.1}`，按阶段覆盖信任度。 |
| `enabled` | 否 | 写 `false` 等价于面板里关掉它。 |

### `score` 的返回值

| 字段 | 含义 |
| --- | --- |
| `direction` | `1` 做多 · `-1` 做空 · `0` 有观察但不开仓 |
| `strength` | `0..1` 观点强度。`0.2` = 勉强，`0.8` = 很确定。 |
| `reason` | 一句话原因（英文小驼峰 key 或中文短句都行），面板「阶段与信号」和复盘里会显示。 |

**`direction: 0` 不是「弃权」，而是「我看了，但不同意开仓」**：它照样贡献一个 `strength` 的权重到分母里，从而**压低**其它规则的净分——这正是「趋势里不参与逆势反弹」的实现方式。真想完全消失就用 `return null`。

---

## 3. 票是怎么合成的（决定了你该怎么写 weight）

引擎每个 tick 对每个标的：

```
有效权重 = 阶段亲和(AFFINITY[当前阶段][family/id])      // 行情决定
         × 操作者倍率(面板「权重」, 0..2, 默认 1)        // 你手动调
         × 规则自带 weight(0..1, 默认 1)                 // 文件里写

净分 net = Σ(direction × strength × 有效权重) / Σ(有效权重)   // ∈ [-1, 1]
方向 = net ≥ 门限 ? 做多 : net ≤ -门限 ? 做空 : 观望
```

- 门限：币圈/美股合约 `0.24`，A 股 `0.18`（A 股波动小，同样的净分更难得）。
- 有效权重为 0 的规则被剔除（不算进分母）。所以 `weight: 0`、面板权重调到 0、或把规则关掉，三者等价。
- 默认阶段亲和（`quant/strategies.js` 的 `AFFINITY`）：

| 阶段 | trend | breakout | reversion | shock | funding | event | chan |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `trendUp` / `trendDown` | 1 | 0.75 | 0.15 | 0.3 | 0.55 | 0.5 | 0.85 |
| `range` | 0.25 | 0.45 | 1 | 0.2 | 0.5 | 0.4 | 0.7 |
| `squeeze` | 0.2 | 1 | 0.45 | 0.25 | 0.5 | 0.6 | 0.6 |
| `shock` | 0.35 | 0.3 | 0.3 | 1 | 0.7 | 0.85 | 0.5 |

**写新规则的实用结论**：
- 你的规则只在自己那一类行情里成立 → 用 `affinity` 把它在别的阶段压低（`range: 0.1`），而不是在 `score` 里写一堆 `if (regime !== ...) return null`（两者都行，但 `affinity` 更干净，也能被面板解释）。
- 你的规则是普遍成立的过滤器（比如「大盘同步才做多」）→ 不要在 `score` 里返回 `direction: 0` 之外的花样，直接老实投票即可。
- 想要「高确信就多下注」→ 让 `strength` 随证据强度连续变化，而不是二值 `0.5`。

---

## 4. `ctx` 里有什么

```js
ctx = {
  features: {
    price,                 // 最新价
    rsi,                   // 14 周期 RSI
    adx,                   // 趋势强度
    atr, atrPct,           // 真实波幅（绝对值 / 百分比）
    ema20, ema50,          // 均线
    slope,                 // 均线斜率（%）
    ret6, ret24,           // 6 / 24 根 K 线收益率（%）
    atrPctile, widthPctile,// ATR 与布林带宽的历史分位（0..100）
    bb: { mid, upper, lower, width },
    donchian: { high, low },// 20 根通道
  },
  candles,                 // 最近 400 根，[时间, 开, 高, 低, 收, 量]（老 → 新，最后一根是当前）
  regime: { id, tone },     // id: trendUp | trendDown | range | squeeze | shock
  extras,                  // 仅合约：{ fundingApr, longRatio, premiumBps, pricePct }
  chan,                    // 仅 A 股：缠论笔/中枢结构（没有则为 undefined）
}
```

约束（很重要）：

- **只读，不要联网、不要读写文件、不要 `console.log`**：`score` 每个 tick 对每个标的都会跑，慢一点就是全局慢。
- **不要用未来数据**：`candles` 最后一根就是「现在」，不要假设它已收盘。
- 允许 `import` 同目录下的兄弟 `.mjs`（`./shared.mjs`），**不要**引入 npm 依赖。
- 数值可能缺失（新上市标的、数据源降级）：先 `Number.isFinite` 再算，缺数据就 `return null`。

---

## 5. 自测与上线

1. 面板「策略库」→「新增规则」：填文件名（如 `my-pullback.mjs`），把代码贴进编辑器，点「保存并加载」。保存时会**立刻 import 验证**：语法错、没写 `export default`、没写 `score(`，都会当场报错并**回滚**（不会留下坏文件）。
2. 保存成功后 `GET /d01/api/strategies` 会列出它，`errors` 应为空。
3. 看 `GET /d01/api/snapshot` 里任一标的的 `signal.contributions`：应能看到 `{id:'my-pullback', weight: …, score: …, reason: …}`。这就是它在当前 tick 的真实投票。
4. 用 `GET /d01/api/backtest?...` 或面板「历史回顾」看这套规则在历史 K 线上的表现（同一套规则、同一套门限）。
5. 觉得它太吵（每次都被它拉低净分）→ 调低权重或关掉；觉得它该更强势 → 权重调到 1.5–2。

也可以完全绕开面板：直接把 `.mjs` 放进 `<归档目录>/strategies/`，引擎下一个 tick 就会加载。

---

## 6. 让 AI 帮你写：直接复制这段

> 你在为 D-01 量化写一条自定义规则，输出**一个 `.mjs` 文件的内容**，不要解释、不要代码围栏以外的文字。
>
> 契约（必须逐条满足）：
> 1. `export default { id, name:{zh,en}, explain:{zh,en}, family, weight, affinity?, score(ctx) }`。
> 2. `id` 用小写短语，和文件名一致；`family` 从 `trend|breakout|reversion|shock|funding|event|custom` 里选。
> 3. `score(ctx)` 只能返回 `{ direction: 1|-1|0, strength: 0..1, reason: '短标识' }` 或 `null`；不许抛异常、不许联网、不许读写文件、不许 `console.log`。
> 4. 只使用 `ctx.features`（price/rsi/adx/atr/atrPct/ema20/ema50/slope/ret6/ret24/atrPctile/widthPctile/bb/donchian）、`ctx.candles`（`[t,o,h,l,c,v]`，老→新，最后一根是当前）、`ctx.regime.id`（trendUp/trendDown/range/squeeze/shock）、`ctx.extras`（仅合约）。所有数值先 `Number.isFinite` 校验，缺失就 `return null`。
> 5. 代码要短（≤60 行），有 `clamp` 之类的本地小工具就写在文件内；允许 `import './shared.mjs'`，禁止 npm 依赖。
> 6. 用 `affinity` 表达「这条规则只在某些阶段可信」，不要靠一堆 if 堆条件。
>
> 我要的规则是：**（在这里用一句人话写清你的交易逻辑，例如：只在 4 小时级别上升趋势里，等 15 分钟 RSI 跌到 40 以下且价格踩到 EMA20 时做多；跌破前低就放弃）**。
>
> 另外告诉我：这条规则最适合哪个阶段（trendUp/range/…），以及 `weight` 建议给多少、为什么。

拿到文件后：面板「策略库」→「新增规则」→ 粘贴 → 保存并加载 → 看 `contributions` 里它投了什么票。不满意就再让 AI 改一版，或者直接把权重拧小。

---

## 7. 两个可以直接用的例子

### 例 1：只在 RSI 冷却时顺势做多（最朴素的过滤器）

```js
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export default {
  id: 'rsi-cool-trend',
  name: { zh: 'RSI 冷却顺势', en: 'RSI cool trend' },
  explain: { zh: '上升趋势里 RSI 回落到 45–60 才接力，避免追在过热处。', en: 'Join an uptrend only after RSI cools into 45–60.' },
  family: 'trend',
  weight: 0.8,
  affinity: { trendUp: 1, trendDown: 0.2, range: 0.15, squeeze: 0.3, shock: 0.2 },
  score(ctx) {
    const f = ctx.features ?? {}
    if (!Number.isFinite(f.rsi) || !Number.isFinite(f.price)) return null
    if (ctx.regime?.id !== 'trendUp') return { direction: 0, strength: 0.15, reason: 'notUptrend' }
    if (f.rsi > 60) return { direction: 0, strength: 0.25, reason: 'tooHot' }
    if (f.rsi < 45) return { direction: 0, strength: 0.3, reason: 'momentumLost' }
    return { direction: 1, strength: clamp(0.45 + (60 - f.rsi) / 40, 0.35, 0.8), reason: 'rsiCoolIn' }
  },
}
```

### 例 2：资金费率极端时反手（只在合约上生效）

```js
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export default {
  id: 'funding-extreme-fade',
  name: { zh: '费率极端反手', en: 'Funding extreme fade' },
  explain: { zh: '年化资金费率高到离谱时，说明多头在付钱养空头，接反向。', en: 'When funding APR is absurd, fade the side paying for it.' },
  family: 'funding',
  weight: 0.7,
  affinity: { trendUp: 0.5, trendDown: 0.5, range: 0.7, squeeze: 0.6, shock: 0.9 },
  score(ctx) {
    const extras = ctx.extras
    if (!extras || !Number.isFinite(extras.fundingApr)) return null   // A 股/美股没有这一项
    const apr = extras.fundingApr
    if (apr >= 120) return { direction: -1, strength: clamp(0.4 + (apr - 120) / 200, 0.4, 0.85), reason: 'longsPayingTooMuch' }
    if (apr <= -120) return { direction: 1, strength: clamp(0.4 + (-apr - 120) / 200, 0.4, 0.85), reason: 'shortsPayingTooMuch' }
    return { direction: 0, strength: 0.1, reason: 'fundingNormal' }
  },
}
```

---

## 8. 常见坑

| 现象 | 原因 |
| --- | --- |
| 面板红字「Unexpected token」 | 文件不是合法 ESM；漏了 `export default`，或用了 TypeScript 语法。 |
| 保存成功但列表里没有它 | `id` 重复（后加载的覆盖前面的），或 `score` 不是函数。 |
| 净分被它拉低成观望 | 它经常返回 `direction: 0` 且 `strength` 不小 —— 这是设计如此；想让它彻底消失就 `return null`。 |
| 改完没生效 | 归档目录找错了（面板顶部显示的是真实路径），或改的是插件目录里的另一份副本。 |
| 引擎变慢 | `score` 里做了 O(n²) 的循环或字符串拼接；只扫 `candles` 尾部几十根。 |
