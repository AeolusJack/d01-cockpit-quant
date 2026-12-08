# 数据来源与可信度 · D-01 Suite

所有数据都来自**公开接口**，没有付费 Level-2、没有券商授权行情。这份文档记录每个源的地址、鉴权陷阱、缓存时长和可用性，方便判断「面板上的这个数字从哪来」。

## 1. A 股（D-01 行情 › A 股）

| 用途 | 源 | 关键参数 / 陷阱 | TTL |
| --- | --- | --- | --- |
| 指数快照、板块、个股列表 | `push2.eastmoney.com/api/qt/clist/get`、`ulist.np/get` | 必须带 `Referer: https://quote.eastmoney.com/`，否则被拒 | 指数 15s / 板块与龙头 20s |
| 指数分时 | `push2.eastmoney.com/api/qt/stock/trends2/get` | 同上；返回的是「按分钟累计」点，需要自己算增量 | 60s |
| 涨停梯队（连板数） | `push2ex.eastmoney.com/getTopic*` | 字段名与 push2 不同，`f12` 才是代码 | 60s |
| 日 K 兜底 | `money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData` | 东财 `push2his` 经常 `socket hang up`，所以 K 线默认走新浪 | 不缓存（按需） |
| 实时快照兜底 | `hq.sinajs.cn/list=sh000001,...` | 必须带 `Referer: https://finance.sina.com.cn/`；返回的是 GB18030 编码的 `var hq_str_sh000001="..."` 脚本，不是 JSON | 15s |

**口径**：

- 板块涨跌按东财行业/概念分类，不做二次聚类。
- 「龙头」= 该板块内涨幅第一且有成交额的个股，不是市值第一。
- 涨停梯队只统计主板与创业板（已剔除 ST 与科创板），5 板以上单列。
- 涨跌家数、中位涨幅、涨停/跌停家数都来自当日快照，不做历史平滑。

## 2. 币圈（D-01 行情 › 币圈）

| 用途 | 源 | 关键参数 / 陷阱 | TTL |
| --- | --- | --- | --- |
| 全市场涨跌、成交额、广度 | `data-api.binance.vision/api/v3/ticker/24hr` | 这是 Binance 的**公共镜像**，不需要 Key，国内直连可用（`api.binance.com` 常被墙） | 15s |
| K 线 | `data-api.binance.vision/api/v3/klines` | 蜡烛是数组 `[openTime, open, high, low, close, volume, ...]`，不是对象 | 不缓存 |
| 市值榜 TOP 20 | `api.coinlore.net/api/tickers/?start=0&limit=40` | 返回 `{ data: [...] }`（而 `/api/global/` 返回裸数组）；`rank` 保留原始排名，剔除稳定币后会跳号 | 600s |
| 全球市值 / BTC 占比 | `api.coinlore.net/api/global/` | 直连可用；CoinGecko `api/v3/global` 作兜底（常 429） | 120s |
| 恐慌贪婪指数 | `api.alternative.me/fng/?limit=8` | 免费无鉴权，一天一值 | 600s |
| 稳定币总量 | `stablecoins.llama.fi/stablecoins?includePrices=true` | 只要 `pegType === 'peggedUSD'` 的条目求和 | 900s |
| 链上 TVL | `api.llama.fi/v2/chains` | 取前若干条做集中度对比 | 900s |

**过滤规则**（这决定了「涨幅榜」里不会出现奇怪的东西）：

```js
STABLE_BASES    // USDT/USDC/DAI/TUSD/FDUSD/USDD/PYUSD/RLUSD/... 全部剔除
WRAPPED_BASES   // WBTC/WBETH/WSTETH/STETH/RETH/CBETH/... 只保留原币
TOKENIZED_BASES // NVDA/TSLA/AAPL/SPY/QQQ/COIN/MSTR/... 代币化股票剔除
LEVERAGED       // /(?:UP|DOWN|BULL|BEAR|[2-5]L|[2-5]S)USDT$/ 杠杆代币剔除
EXOTIC_BASES    // SOXLB/SOXSB/TQQQ/SQQQ/TSLL/CONL/MSTX/NVDL/... 单列剔除
```

- 参与统计的宇宙：24h 成交额 ≥ 500 万美元。
- 涨幅榜另有两条：成交额 ≥ 2000 万美元、|涨跌| ≤ 45%（微盘对 +300% 会被挡掉，那种数字对交易没有意义）。
- 涨幅榜 / 跌幅榜**按符号先过滤再取前 8**：普涨日真正的下跌标的可能只有两三个，用「跌幅最小的几个」凑满 8 行会让跌幅榜里出现 +0.8% 的绿字，看起来像排序 bug。
- 市值榜同样过一遍 `isCleanPair()`：STETH、WBTC、WETH 这类质押/封装币与原币同价，重复计数会把真龙头挤出 20 行。
- 市值榜的「占比」是**榜内占比**（分母是榜内合格样本的市值和），不是全市场占比。
- 市值榜的价格来自 CoinLore，涨跌幅榜来自 Binance，同一标的在两处的 24h 涨跌幅可能略有差异（不同的取样时点与交易所），不是数据错误。

## 3. 美股合约（D-01 行情 › 合约）

合约页的行情源是**三级兜底**：`Binance → OKX → Gate.io`。顺序可以用 `MARKET_RADAR_PERPS` 环境变量改写
（例如 `MARKET_RADAR_PERPS=okx,gate` 会把 OKX 提到最前）。每一级失败都会记下原因，全部失败才回 502，
并把三家的错误拼在报错里，便于判断是网络问题还是接口变更。

| 用途 | 源 | 关键参数 / 陷阱 | TTL |
| --- | --- | --- | --- |
| 主源：合约 24h 行情、资金费率、持仓量 | `fapi.binance.com/fapi/v1/ticker/24hr`、`premiumIndex`、`openInterestHist` | 需要代理；国内直连不通。**只有这一家提供代币化美股（TRADIFI）与持仓量历史** | 15s |
| 主源：合约元数据（产品类型） | `fapi.binance.com/fapi/v1/exchangeInfo` | 过滤 `status === 'TRADING'`，`TRADIFI` 系列是代币化股票 | 600s |
| 备源 1：永续行情 | `https://www.okx.com/api/v5/market/tickers?instType=SWAP` | `instId` 形如 `BTC-USDT-SWAP`；`volCcy24h` 才是成交额基数；无基差（`markPrice = last`）| 15s |
| 备源 1：持仓量与资金费率 | `/api/v5/public/open-interest?instType=SWAP`、`/api/v5/public/funding-rate?instId=` | 持仓量用 `oiUsd`（已是美元名义额）；资金费率必须逐合约请求 | 60s |
| 备源 2：永续行情 | `https://api.gateio.ws/api/v4/futures/usdt/tickers` | `change_percentage` 已是百分数；持仓量 = `last × quanto_multiplier × total_size`；`contract` 形如 `BTC_USDT` | 15s |
| K 线（三级） | Binance → OKX `/api/v5/market/candles` → Gate `/api/v4/futures/usdt/candles` | OKX 返回**最新一根在前**，必须按时间戳升序；Gate 的 `t` 是秒，要 ×1000 | 30s |
| 综合指数 K 线 | 同上的三级 K 线 | 只取公共接口，不签名 | 不缓存 |
| 全球资金与事件 | 新浪 `hq.sinajs.cn/list=int_dji,int_nasdaq,int_sp500,int_hangseng,int_nikkei,hf_GC,hf_CL` | 需要 `Referer: https://finance.sina.com.cn/`；指数取字段 0/1/2/3，商品取 0/7 | 60s |
| 经济事件日历 | `nfs.faireconomy.media/ff_calendar_thisweek.json`（＋`nextweek`） | 免费、无鉴权；本周不足 3 条时并入下周 | 900s |

**为什么以前整页 502**：合约数据全部走 `useProxy: true` 的代理链，`net.js` 在该模式下**跳过直连**；
没有配置代理的机器直接抛 `no proxy available`，路由统一 catch 成 502。现在每个源各自「先直连再代理」，
并且按顺序降级，缺数据时用一行小字说明当前用的是哪家、缺了什么，而不是整页报错。

**降级时缺什么**：切到 OKX / Gate 后，代币化美股（TRADIFI）板块、综合指数、持仓量历史三项没有数据源，
`equitySnapshot` 会在 `degraded` 里列出 `['stocks','fundingHistory']`，前端据此隐藏综合指数卡并解释原因。

**综合指数怎么算**：取 14 个核心美股合约的涨跌，按等权合成，再与 SPY 对比算相对强度。**必须先按时间戳对齐再合成**——早期版本直接按下标拼，会造出根本不存在的 ±5% 波动。

**定调公式**（`macro.js`）：

```
score = 资金流向 × 0.55
      + (合约池上涨占比 − 50) × 0.70
      + (币圈上涨占比 − 50) × 0.35
      + (恐慌贪婪 − 50) × 0.25
      − min(18, 高影响事件数 × 4 + (美元事件 ≥ 3 ? 6 : 0))

tone = score ≥ 22 ? 偏多 : score ≤ −22 ? 偏空 : 中性
```

资金流向 = 纳指 ×6 + 标普 ×5 + 道指 ×4 + 原油 ×2 − 黄金 ×3（黄金是避险资产，反向计分）。

事件窗口 120 小时：72 小时在周末和假期几乎永远是空的，会让「事件驱动」看起来像坏了。

防守板块**不用「跌幅最小」排序**（那会把最强的板块列进防守名单），改用白名单：医疗、消费、电力与资源、金融、商品、指数与 ETF、网络安全；不够才退回跌幅最小。

## 4. 交易通道（D-01 量化）

| 通道 | 地址 | 鉴权 | 备注 |
| --- | --- | --- | --- |
| OKX 永续 | `https://www.okx.com/api/v5/*` | `OK-ACCESS-KEY / SIGN / TIMESTAMP / PASSPHRASE`，HMAC-SHA256，签名串 `timestamp + method + path + body` | 必须走代理；实盘与模拟盘靠 `x-simulated-trading: 1` 区分 |
| Binance USDT-M | `https://fapi.binance.com/fapi/*` | `X-MBX-APIKEY` + `signature`（HMAC-SHA256，query 串） | 测试网 `https://testnet.binancefuture.com` |

**OKX 的两个必踩坑**：

- `50105` = passphrase 不正确。注意大小写，**也注意结尾的标点**——`Passw0rd` 和 `Passw0rd.` 是两个不同的 passphrase（真实密钥请只留在本机配置里，不要写进文档或截图）。
- `50101` = API Key 与当前环境不匹配。实盘 Key 带上 `x-simulated-trading: 1` 就会报这个。面板的「测试连通」遇到 50101 会自动用相反环境重试一次，成功后把正确环境写回配置并提示。

其余错误码（`50102` 时间戳偏差 > 30s、`50103` 缺 Key、`50111` 无效 Key、`50113` 签名错误、`51001` 交易对不存在、`51008` 余额不足、`51010` 账户模式不支持、`51121` 数量必须是张数整数倍、`51169` 交易对暂停）都在 `quant/venue-okx.js` 的 `ERROR_HINTS` 里有中文提示。

**密钥落盘**：只在 `d01-quant/quant/state/config.json`，不进仓库（`.gitignore` 已排除）。配置读接口只返回 `keyMask` 与 `has{apiKey,apiSecret,passphrase}`，秘密字段一律 `null`；写接口遇到空串或掩码字符串视为「不修改」，避免把 `***REMOVED***` 这种展示串存回去覆盖真 Key。

## 5. 缓存策略

| key | TTL | 说明 |
| --- | --- | --- |
| `cn.indices` | 15s | 指数报价 |
| `cn.trend` | 60s | 指数分时 |
| `cn.industries` / `cn.concepts` / `cn.leaders` | 20s | 板块与龙头 |
| `cn.pool` | 60s | 涨停梯队 |
| `crypto.board` | 15s | 币圈全市场 |
| `crypto.global` | 120s | 全球市值 |
| `crypto.fear` | 600s | 恐慌贪婪 |
| `crypto.stables` / `crypto.chains` | 900s | 稳定币 / TVL |
| `crypto.top` | 600s | 市值榜 |
| `equity.snapshot` | 5s | 合约行情（变化最快） |
| `equity.tradifi.meta` / `crypto.meta` | 600s | 合约元数据 |
| `fapi.ticker24` / `fapi.premium` | 15s | 24h 行情与资金费率 |
| `macro.snapshot` | 60s | 定调结果 |
| `macro.sina` | 60s | 全球指数快照 |
| `macro.calendar` | 900s | 事件日历 |

缓存是**模块级**的：插件重载会清空，页面刷新不会。所以「改了代码但数字没变」通常是没重载 bundle，而不是数据错了。

## 6. 可用性与失败兜底

| 源 | 直连 | 需要代理 | 失败时 |
| --- | --- | --- | --- |
| `data-api.binance.vision` | ✅ | — | 报错并显示在面板 |
| `api.coinlore.net` | ✅ | — | 全球市值退回 CoinGecko |
| `api.alternative.me` / `api.llama.fi` | ✅ | — | 对应卡片显示「—」 |
| 东财 `push2*` | ✅ | — | 指数退回新浪，板块/资金/榜单退回腾讯 + 新浪 |
| 新浪 `hq.sinajs.cn` | ✅ | — | 该行留空 |
| 腾讯 `proxy.finance.qq.com` | ✅ | — | 板块与资金流留空 |
| `fapi.binance.com` | ❌ | ✅ | 合约页顶部提示 |
| `www.okx.com` | ❌ | ✅ | 量化面板显示可读错误码 |

已知不可用（试过就放弃，别再加回来）：`stooq`（404）、`query1.finance.yahoo.com`（429/403）、新浪 `gb_$vix` / `gb_$tnx`（返回空串）。

### 6.1 东财 push2 中断时的两级兜底

东财的行情簇（`push2` / `push2delay` / `82.push2` / `push2his`）会被整段掐断：所有主机都 `socket hang up`，而 `quote.eastmoney.com`、`datacenter-web.eastmoney.com` 仍然 200。也就是说「东财挂了」不等于「东财全站挂了」，面板不能就此空掉。

`cnSnapshot()` 先看每个切片是否为空（东财失败时返回的是空数组而不是错误码），空了才补：

| 切片 | 主力源 | 兜底 | 口径差异 |
| --- | --- | --- | --- |
| 板块热度 / 龙头 | 东财 `fs=m:90+t:2` | 腾讯 `pt/getRank?board_type=hy` | 31 个申万一级，龙头来自每行的 `lzg`，口径一致 |
| 概念 | 东财 `fs=m:90+t:3` | 腾讯 `board_type=gn` | 概念数量多，取涨幅前 90 |
| 涨幅榜 | 东财 `fid=f3` | 新浪 `Market_Center.getHQNodeData?sort=changepercent` | 剔除 ST/新股/停牌与东财一致；**无主力净额**，显示「—」 |
| 主力净流入榜 | 东财 `fid=f62` | 腾讯 `getBoardRankList?sort_type=turnover`（取成交额前 200，按每行 `zljlr` 本地排序） | 近似值：极冷门个股可能落在 200 名外 |
| 涨停 / 跌停家数 | 东财 `push2ex` ZTPool/DTPool | 新浪涨幅/跌幅两端（≥ 9.7% / ≤ -9.7%） | 家数准确，**没有连板梯队**（`ladder: []`，UI 自动隐藏） |

两个单位陷阱（都已处理，改代码时别踩回去）：

- 腾讯板块的 `turnover`（成交额）与 `zljlr`（主力净额）单位是**万元**，东财是元，所以要 `× 1e4`。
- 腾讯板块的 `zgb` 是「**上涨家数 / 上市家数**」，不是「上涨 / 下跌」。第二项当跌家数会把全市场算成 9500 家，涨跌占比直接反了；正确写法是 `down = listed − up`（实测 4320 涨 / 903 跌 / 82.7%，与东财 4373/824/82.6% 对得上）。

切到兜底后 `payload.fallback` 会列出实际用了兜底的切片（`industries` / `concepts` / `leaders` / `pool`），面板顶部以一行浅灰说明代替黄条告警——只有连兜底都拿不到时才显示黄条。

## 7. 代理怎么找

`net.js` 的探测顺序：

```
MARKET_RADAR_PROXY  →  HTTPS_PROXY  →  ALL_PROXY  →  127.0.0.1:7897  →  7890  →  10809
```

- 直连优先，失败才走代理；失败的主机会被记住 5 分钟。
- 只支持 HTTP 代理（手写 `CONNECT` 隧道），不支持 SOCKS5。
- 首次请求可能慢 3–9 秒（在等直连超时），之后就快了。

## 8. 这份数据能做什么、不能做什么

**能**：判断今天钱在往哪个板块走、龙头是谁、市场情绪是进攻还是防守、某个标的处在什么阶段、纸面策略在一段历史里表现如何。

**不能**：当 tick 级行情用（15s–60s 缓存 + 一档盘口）、当权威公告用（事件日历来自 ForexFactory，不含 A 股公告）、当投资建议用（面板底部常驻免责声明）。

数据只用于观察与研究，不构成投资建议。真金白银的决策请自己复核。

## 开发分支的量化研究接口

| 接口 | 计量口径与缺口 |
| --- | --- |
| `GET /d01/api/research/flow?key=BTCUSDT` | BTC、ETH 现货与永续分别取 Binance 小时线的 USDT 主动买量和总成交额。1、4、24、168 小时各自要求同一来源的连续已收盘样本。现货回退不能填入永续列。 |
| `GET /d01/api/research/replay?key=BTCUSDT` | 同一合约数据比较正常、反向与现金基准。研究页可下载清单，包含已收盘数据哈希、策略哈希、预热长度、时间窗和成本假设。OHLC 无法还原盘中先后或排队成交。 |
| `GET /d01/api/execution` | 现有事件之外返回 orders 摘要。待确认优先，已确认成交量、均价、费用币种、偏差及预留额可查询。纸面成交继续出现在纸面流水。 |

BTC、ETH 量化快照以最近两次公开资金费结算推算周期，区分已观测费率与估算年化。账户实际资金费流水仍待接入。ETF 申赎、全市场清算及未授权的资金明细保持未知。60 日和 270 日战略判断分别冻结、到期、评分，历史统计以实际已有的到期样本为准。
