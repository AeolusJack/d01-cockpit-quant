// 美股链上合约数据层（Binance USDⓈ-M TRADIFI 永续合约为主）
// 提供：快照（行情+资金费率+持仓量+多空比）、K 线、综合指数、走势预测与监测告警
import { cached, json } from './net.js'

const FAPI = 'https://fapi.binance.com'

// key|中文名|板块
const CURATED = `
NVDA|英伟达|AI芯片
AMD|超微半导体|AI芯片
AVGO|博通|AI芯片
TSM|台积电|AI芯片
MU|美光|AI芯片
ASML|阿斯麦|AI芯片
INTC|英特尔|AI芯片
ARM|安谋|AI芯片
MRVL|迈威尔|AI芯片
QCOM|高通|AI芯片
AMAT|应用材料|AI芯片
LRCX|泛林集团|AI芯片
KLAC|科磊|AI芯片
TER|泰瑞达|AI芯片
ALAB|Astera|AI芯片
CRDO|Credo|AI芯片
SNPS|新思科技|AI芯片
TXN|德州仪器|AI芯片
STM|意法半导体|AI芯片
SMCI|超微电脑|AI算力
DELL|戴尔|AI算力
HPE|慧与|AI算力
CRWV|CoreWeave|AI算力
NBIS|Nebius|AI算力
AAPL|苹果|科技巨头
MSFT|微软|科技巨头
GOOGL|谷歌|科技巨头
AMZN|亚马逊|科技巨头
META|Meta|科技巨头
ORCL|甲骨文|科技巨头
NFLX|奈飞|科技巨头
IBM|IBM|科技巨头
SONY|索尼|科技巨头
NOW|ServiceNow|AI软件
SNOW|Snowflake|AI软件
PLTR|Palantir|AI软件
APP|AppLovin|AI软件
NET|Cloudflare|AI软件
DDOG|Datadog|AI软件
MDB|MongoDB|AI软件
TEAM|Atlassian|AI软件
CRM|赛富时|AI软件
ADBE|Adobe|AI软件
SHOP|Shopify|AI软件
RDDT|Reddit|AI软件
TTWO|Take-Two|AI软件
ZM|Zoom|AI软件
PATH|UiPath|AI软件
GTLB|GitLab|AI软件
PANW|Palo Alto|网络安全
CRWD|CrowdStrike|网络安全
ZS|Zscaler|网络安全
AKAM|Akamai|网络安全
ANET|Arista|光通信
CIEN|Ciena|光通信
COHR|相干公司|光通信
LITE|Lumentum|光通信
AAOI|AAOI|光通信
GLW|康宁|光通信
FLEX|伟创力|光通信
COIN|Coinbase|加密概念
MSTR|微策略|加密概念
CRCL|Circle|加密概念
HOOD|Robinhood|加密概念
MARA|MARA|加密概念
HUT|Hut 8|加密概念
IREN|IREN|加密概念
APLD|Applied Digital|加密概念
BMNR|BitMine|加密概念
BNC|BNC|加密概念
TSLA|特斯拉|高波动
GME|游戏驿站|高波动
AMC|AMC院线|高波动
RIVN|Rivian|高波动
MRNA|Moderna|高波动
SOFI|SoFi|高波动
DKNG|DraftKings|高波动
CVNA|Carvana|高波动
GPRO|GoPro|高波动
RUM|Rumble|高波动
SPCX|SpaceX|太空与新经济
RKLB|Rocket Lab|太空与新经济
ASTS|AST SpaceMobile|太空与新经济
RDW|Redwire|太空与新经济
ONDS|Ondas|太空与新经济
OPENAI|OpenAI|Pre-IPO
ANTHROPIC|Anthropic|Pre-IPO
OURA|Oura|Pre-IPO
MOONSHOT|月之暗面|Pre-IPO
UNITREE|宇树科技|Pre-IPO
ZHIPU|智谱|Pre-IPO
MINIMAX|MiniMax|Pre-IPO
CXMT|长鑫存储|Pre-IPO
BABA|阿里巴巴|中概股
PDD|拼多多|中概股
NIO|蔚来|中概股
BIDU|百度|中概股
POPMART|泡泡玛特|中概股
KUAISHOU|快手|中概股
MEITUAN|美团|中概股
BYD|比亚迪|中概股
TENCENT|腾讯|中概股
HK0700|腾讯控股|中概股
HK1810|小米集团|中概股
HK0992|联想集团|中概股
HK0625|新华保险|中概股
SKHYNIX|SK海力士|韩股存储
SAMSUNG|三星电子|韩股存储
SAMSUNGEM|三星电机|韩股存储
HYUNDAI|现代汽车|韩股存储
NAVER|NAVER|韩股存储
HANMI|韩美半导体|韩股存储
LGELECTRONIC|LG电子|韩股存储
SNDK|闪迪|存储
WDC|西部数据|存储
DRAM|DRAM|存储
SPY|标普500ETF|指数与ETF
QQQ|纳指100ETF|指数与ETF
IWM|罗素2000ETF|指数与ETF
SMH|半导体ETF|指数与ETF
SOXX|半导体ETF|指数与ETF
XBI|生物科技ETF|指数与ETF
IGV|软件ETF|指数与ETF
IBIT|比特币ETF|指数与ETF
BITO|比特币期货ETF|指数与ETF
GDX|金矿ETF|指数与ETF
EWY|韩国ETF|指数与ETF
EWJ|日本ETF|指数与ETF
EWT|台湾ETF|指数与ETF
EWZ|巴西ETF|指数与ETF
EIDO|印尼ETF|指数与ETF
XLE|能源ETF|指数与ETF
URNM|铀矿ETF|指数与ETF
KODEX200|韩国200ETF|指数与ETF
SOXL|半导体3倍多|杠杆ETF
SOXS|半导体3倍空|杠杆ETF
TQQQ|纳指3倍多|杠杆ETF
SQQQ|纳指3倍空|杠杆ETF
TSLL|特斯拉2倍多|杠杆ETF
MSTU|微策略2倍多|杠杆ETF
MSTX|微策略2倍多|杠杆ETF
AMDL|AMD2倍多|杠杆ETF
NVDL|英伟达2倍多|杠杆ETF
NVD|英伟达2倍多|杠杆ETF
UVXY|恐慌1.5倍|杠杆ETF
TZA|小盘3倍空|杠杆ETF
TMF|美债3倍多|杠杆ETF
TBT|美债2倍空|杠杆ETF
KORU|韩国3倍多|杠杆ETF
LLY|礼来|医疗
UNH|联合健康|医疗
MRK|默沙东|医疗
JNJ|强生|医疗
ABBV|艾伯维|医疗
AMGN|安进|医疗
PFE|辉瑞|医疗
VKTX|Viking|医疗
TEM|Tempus|医疗
HIMS|Hims|医疗
MDT|美敦力|医疗
TWST|Twist|医疗
NVO|诺和诺德|医疗
JPM|摩根大通|金融
GS|高盛|金融
BAC|美国银行|金融
V|Visa|金融
BRKB|伯克希尔|金融
IBKR|盈透证券|金融
BX|黑石|金融
MELI|美客多|金融
FRHC|Freedom|金融
CAT|卡特彼勒|工业
GEV|GE Vernova|电力与资源
OKLO|Oklo|电力与资源
SMR|NuScale|电力与资源
CEG|Constellation|电力与资源
VST|Vistra|电力与资源
ETN|伊顿|电力与资源
FLNC|Fluence|电力与资源
CCJ|Cameco|电力与资源
MP|MP Materials|电力与资源
BE|Bloom Energy|电力与资源
XOM|埃克森美孚|电力与资源
OXY|西方石油|电力与资源
EQT|EQT|电力与资源
KO|可口可乐|消费
MCD|麦当劳|消费
HD|家得宝|消费
COST|好市多|消费
WMT|沃尔玛|消费
NKE|耐克|消费
DIS|迪士尼|消费
EBAY|eBay|消费
WEN|温蒂|消费
UBER|优步|消费
DJT|DJT|消费
XAU|黄金|商品
XAG|白银|商品
XPT|铂金|商品
XPD|钯金|商品
COPPER|铜|商品
CL|WTI原油|商品
BZ|布伦特原油|商品
NATGAS|天然气|商品
ANT|ANT|其他美股
SHAZ|SHAZ|其他美股
QNTX|QNTX|其他美股
STXX|STXX|其他美股
BWET|BWET|其他美股
RAM|RAM|其他美股
MUU|MUU|其他美股
MVLL|MVLL|其他美股
SKUU|SKUU|其他美股
SKDD|SKDD|其他美股
LYTE|LYTE|其他美股
SECZ|SECZ|其他美股
AGPU|AGPU|其他美股
KSTR|KSTR|其他美股
USDEX|USDEX|其他美股
CSOPSKHYNIX2|海力士2倍|其他美股
CSOPSAMSUNG2|三星2倍|其他美股
BOT|BOT|其他美股
BSP|BSP|其他美股
CYPH|CYPH|其他美股
PENG|PENG|其他美股
INTW|INTW|其他美股
STRC|STRC|其他美股
BBX|BBX|其他美股
FWDI|FWDI|其他美股
CBR$|CBRS|其他美股
CBRS|CBRS|其他美股
CRML|CRML|其他美股
USAR|USAR|其他美股
ARTY|ARTY|其他美股
FLNC|Fluence|电力与资源
`.trim()

const META = new Map()
for (const line of CURATED.split('\n')) {
  const [key, name, sector] = line.split('|')
  if (!key || !name || !sector) continue
  if (!META.has(key)) META.set(key, { name, sector })
}

const TYPE_SECTOR = {
  EQUITY: '其他美股',
  KR_EQUITY: '韩股存储',
  HK_EQUITY: '中概股',
  CN_EQUITY: 'Pre-IPO',
  PREMARKET: 'Pre-IPO',
  COMMODITY: '商品',
  FX: '商品',
}

const TYPE_ALIAS = {
  EQUITY: 'US',
  KR_EQUITY: 'KR',
  HK_EQUITY: 'HK',
  CN_EQUITY: 'CN',
  PREMARKET: 'PRE',
  COMMODITY: 'CMD',
  FX: 'FX',
}

// 综合指数成分（覆盖 AI/巨头/加密/太空/软件）
export const COMPOSITE = ['NVDA', 'AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'TSLA', 'AMD', 'SPCX', 'PLTR', 'COIN', 'MSTR', 'MU', 'AVGO']

const INTERVALS = new Set(['15m', '30m', '1h', '2h', '4h', '8h', '1d', '3d', '1w'])

function num(value, fallback = null) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function median(list) {
  const arr = list.filter(v => Number.isFinite(v)).sort((a, b) => a - b)
  if (!arr.length) return null
  const mid = Math.floor(arr.length / 2)
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2
}

function ema(values, span) {
  if (!values.length) return null
  const k = 2 / (span + 1)
  let out = values[0]
  for (let i = 1; i < values.length; i += 1) out = values[i] * k + out * (1 - k)
  return out
}

function rsi14(closes) {
  if (closes.length < 15) return null
  let gain = 0
  let loss = 0
  for (let i = closes.length - 14; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1]
    if (diff >= 0) gain += diff
    else loss -= diff
  }
  if (loss === 0) return 100
  const rs = gain / 14 / (loss / 14)
  return 100 - 100 / (1 + rs)
}

function atr14(candles) {
  if (candles.length < 15) return null
  let sum = 0
  for (let i = candles.length - 14; i < candles.length; i += 1) {
    const [, , high, low] = candles[i]
    const prevClose = candles[i - 1][4]
    sum += Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose))
  }
  return sum / 14
}

// 美股时段（用于解释合约 24/7 与现货时段的偏离）
function usSession() {
  const now = new Date()
  const et = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }))
  const day = et.getDay()
  const minutes = et.getHours() * 60 + et.getMinutes()
  const clock = `${String(et.getHours()).padStart(2, '0')}:${String(et.getMinutes()).padStart(2, '0')}`
  if (day === 0 || day === 6) return { state: 'closed', label: 'weekend', clock }
  if (minutes >= 4 * 60 && minutes < 9 * 60 + 30) return { state: 'pre', label: 'pre-market', clock }
  if (minutes >= 9 * 60 + 30 && minutes < 16 * 60) return { state: 'open', label: 'regular', clock }
  if (minutes >= 16 * 60 && minutes < 20 * 60) return { state: 'after', label: 'after-hours', clock }
  return { state: 'closed', label: 'closed', clock }
}

/*
 * 合约页的行情源不止 Binance 一家。TRADIFI（代币化美股）只有 Binance 提供，
 * 但 fapi 在国内网络经常整段不可达 —— 之前这里写死 `useProxy: true`，
 * 没有本地代理的机器会直接抛 "no proxy available"，整页 502。
 * 现在按 binance → OKX → Gate.io 依次探测，能拿到谁就用谁，
 * 并在 payload 的 sources 里写明实际来源，面板据此提示降级。
 */
const OKX = 'https://www.okx.com'
const GATE = 'https://api.gateio.ws'
const PROVIDER_LABEL = { binance: 'Binance', okx: 'OKX', gate: 'Gate.io' }
let lastFeed = null

const okxSwapId = symbol => `${String(symbol).replace(/USDT$/, '')}-USDT-SWAP`
const gateContract = symbol => `${String(symbol).replace(/USDT$/, '')}_USDT`

function cryptoMetaRow(symbol, pricePrecision = 4, minNotional = null) {
  const base = String(symbol).replace(/USDT$/, '')
  const [name, nameEn, sector] = CRYPTO_NAMES[symbol] ?? [base, base, '主流币']
  return { key: base, symbol, type: 'CRYPTO', typeAlias: 'CRYPTO', name, nameEn, sector, pricePrecision, minNotional }
}

function toMap(list, keyFn) {
  const map = new Map()
  for (const row of Array.isArray(list) ? list : []) {
    const key = keyFn(row)
    if (key) map.set(key, row)
  }
  return map
}

async function binanceFeed() {
  const [info, tickerList, premiumList] = await Promise.all([
    cached('fapi.exchangeInfo', 600000, () => json(`${FAPI}/fapi/v1/exchangeInfo`, { timeout: 20000 })),
    cached('fapi.ticker24', 15000, () => json(`${FAPI}/fapi/v1/ticker/24hr`, { timeout: 30000 })),
    cached('fapi.premium', 15000, () => json(`${FAPI}/fapi/v1/premiumIndex`, { timeout: 30000 })),
  ])
  const stocks = []
  const coins = []
  const seen = new Set()
  for (const item of info?.symbols ?? []) {
    if (item.status !== 'TRADING') continue
    if (item.contractType === 'TRADIFI_PERPETUAL') {
      const key = String(item.baseAsset ?? '').toUpperCase()
      if (!key || seen.has(key)) continue
      seen.add(key)
      const type = String(item.underlyingType ?? 'EQUITY')
      const meta = META.get(key)
      stocks.push({
        key,
        symbol: item.symbol,
        type,
        typeAlias: TYPE_ALIAS[type] ?? type,
        name: meta?.name ?? key,
        nameEn: key,
        sector: meta?.sector ?? TYPE_SECTOR[type] ?? '其他美股',
        pricePrecision: num(item.pricePrecision, 4),
        minNotional: num((item.filters ?? []).find(f => f.filterType === 'MIN_NOTIONAL')?.notional, null),
      })
      continue
    }
    if (!CRYPTO_KEYS.includes(item.symbol)) continue
    coins.push(cryptoMetaRow(
      item.symbol,
      num(item.pricePrecision, 4),
      num((item.filters ?? []).find(f => f.filterType === 'MIN_NOTIONAL')?.notional, null),
    ))
  }
  return {
    provider: 'binance',
    stocks,
    coins,
    tickers: toMap(tickerList, row => row?.symbol),
    premiums: toMap(premiumList, row => row?.symbol),
    oi: new Map(),
  }
}

/** OKX 公开接口不需要密钥：一条 tickers 就够把 12 个主流币永续的价量拿全。 */
async function okxFeed() {
  const [tickerBody, oiBody] = await Promise.all([
    cached('okx.swapTickers', 15000, () => json(`${OKX}/api/v5/market/tickers?instType=SWAP`, { timeout: 30000 })),
    cached('okx.openInterest', 60000, () => json(`${OKX}/api/v5/public/open-interest?instType=SWAP`, { timeout: 30000 }).catch(() => null)),
  ])
  const live = new Map()
  for (const item of Array.isArray(tickerBody?.data) ? tickerBody.data : []) {
    const instId = String(item?.instId ?? '')
    if (!instId.endsWith('-USDT-SWAP')) continue
    const symbol = `${instId.slice(0, instId.indexOf('-'))}USDT`
    if (!CRYPTO_KEYS.includes(symbol)) continue
    live.set(symbol, item)
  }
  if (!live.size) throw new Error('no USDT swaps in response')

  const fundingPairs = await Promise.all([...live.keys()].map(async symbol => {
    try {
      const body = await cached(`okx.funding.${symbol}`, 60000, () => json(`${OKX}/api/v5/public/funding-rate?instId=${okxSwapId(symbol)}`, { timeout: 9000 }))
      return [symbol, Array.isArray(body?.data) ? body.data[0] : null]
    } catch {
      return [symbol, null]
    }
  }))
  const fundingBy = new Map(fundingPairs)

  const tickers = new Map()
  const premiums = new Map()
  const coins = []
  for (const [symbol, item] of live) {
    const last = num(item.last)
    const open = num(item.open24h)
    const volBase = num(item.volCcy24h) ?? 0
    tickers.set(symbol, {
      symbol,
      lastPrice: last,
      priceChangePercent: last !== null && open ? ((last - open) / open) * 100 : null,
      highPrice: num(item.high24h),
      lowPrice: num(item.low24h),
      quoteVolume: last !== null ? volBase * last : volBase,
      count: null,
    })
    const fund = fundingBy.get(symbol)
    premiums.set(symbol, {
      symbol,
      markPrice: last,
      indexPrice: null,
      lastFundingRate: fund ? num(fund.fundingRate) : null,
      nextFundingTime: fund ? num(fund.nextFundingTime) : null,
    })
    coins.push(cryptoMetaRow(symbol))
  }

  const oi = new Map()
  for (const item of Array.isArray(oiBody?.data) ? oiBody.data : []) {
    const instId = String(item?.instId ?? '')
    if (!instId.endsWith('-USDT-SWAP')) continue
    const symbol = `${instId.slice(0, instId.indexOf('-'))}USDT`
    const value = num(item.oiUsd)
    if (value !== null) oi.set(symbol, { oiUsd: value, oiChangePct: null, oiChange24hPct: null, oiContracts: num(item.oi) })
  }
  return { provider: 'okx', stocks: [], coins, tickers, premiums, oi }
}

/** Gate.io 是第三顺位：它把资金费率、标记价、持仓量都放在同一条 tickers 里，字段最全。 */
async function gateFeed() {
  const list = await cached('gate.futuresTickers', 15000, () => json(`${GATE}/api/v4/futures/usdt/tickers`, { timeout: 30000 }))
  const rows = (Array.isArray(list) ? list : []).filter(row => String(row?.contract ?? '').endsWith('_USDT') && CRYPTO_KEYS.includes(String(row.contract).replace('_', '')))
  if (!rows.length) throw new Error('no USDT perps in response')
  const tickers = new Map()
  const premiums = new Map()
  const oi = new Map()
  const coins = []
  for (const row of rows) {
    const symbol = String(row.contract).replace('_', '')
    const last = num(row.last)
    const mark = num(row.mark_price)
    const multiplier = num(row.quanto_multiplier)
    const size = num(row.total_size)
    tickers.set(symbol, {
      symbol,
      lastPrice: last,
      priceChangePercent: num(row.change_percentage),
      highPrice: num(row.high_24h),
      lowPrice: num(row.low_24h),
      quoteVolume: num(row.volume_24h_quote),
      count: null,
    })
    premiums.set(symbol, {
      symbol,
      markPrice: mark ?? last,
      indexPrice: num(row.index_price),
      lastFundingRate: num(row.funding_rate),
      nextFundingTime: null,
    })
    if (last !== null && multiplier && size !== null) {
      oi.set(symbol, { oiUsd: last * multiplier * size, oiChangePct: null, oiChange24hPct: null, oiContracts: size })
    }
    coins.push(cryptoMetaRow(symbol))
  }
  return { provider: 'gate', stocks: [], coins, tickers, premiums, oi }
}

async function loadFeed() {
  const errors = []
  // MARKET_RADAR_PERPS=okx 可以强行指定行情源顺序，方便在受限网络里跳过被墙的那家。
  const pinned = String(process.env.MARKET_RADAR_PERPS ?? '').split(',').map(item => item.trim().toLowerCase()).filter(item => PROVIDER_LABEL[item])
  const order = pinned.length ? [...pinned, ...['binance', 'okx', 'gate'].filter(name => !pinned.includes(name))] : ['binance', 'okx', 'gate']
  const settle = async name => {
    const run = name === 'binance' ? binanceFeed : name === 'okx' ? okxFeed : gateFeed
    try {
      const feed = await Promise.race([
        run(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('provider timeout 30s')), 30000)),
      ])
      if (!feed.coins.length && !feed.stocks.length) throw new Error('empty universe')
      return { name, feed }
    } catch (error) {
      errors.push(`${PROVIDER_LABEL[name]}: ${String(error?.message ?? error).replace(/\s+/g, ' ').slice(0, 140)}`)
      return null
    }
  }
  // 并行探源：国内网络里 Binance 常整段不可达，顺序等待会把 502 拖到 20 秒。
  // 30s 上限是为了接住 25 秒才到的 Gate.io 慢源：晚到的成功结果仍会写入
  // last-good，下一次页面刷新就能直接命中。
  const results = await Promise.all(order.map(settle))
  const winner = results.find(Boolean)
  if (winner) return { ...winner.feed, errors: [...errors, `provider=${winner.name}`] }
  throw new Error(`合约行情源全部不可用（${errors.join(' / ')}）`)
}

async function perpsFeed() {
  const feed = await cached('perps.feed', 12000, loadFeed)
  lastFeed = feed
  return feed
}

/** 供 payload 使用：这一份快照到底走的是哪家行情、有没有拿到美股合约。 */
export function equitySources() {
  const provider = lastFeed?.provider ?? null
  return {
    perps: provider,
    label: provider ? PROVIDER_LABEL[provider] : null,
    stocks: (lastFeed?.stocks ?? []).length > 0,
    errors: lastFeed?.errors ?? [],
  }
}

async function tradifiMeta() {
  return (await perpsFeed()).stocks
}

async function cryptoMeta() {
  return (await perpsFeed()).coins
}

async function tickers() {
  return (await perpsFeed()).tickers
}

async function premiums() {
  return (await perpsFeed()).premiums
}

async function openInterest(symbol) {
  // 持仓量历史只有 Binance 提供；降级到 OKX/Gate 时用 feed 里的当前值，不再发单请求。
  if (lastFeed?.provider !== 'binance') return null
  return cached(`fapi.oi.${symbol}`, 60000, async () => {
    try {
      const hist = await json(`${FAPI}/futures/data/openInterestHist?symbol=${symbol}&period=1h&limit=25`, { timeout: 12000 })
      const list = Array.isArray(hist) ? hist : []
      if (!list.length) return null
      const last = list[list.length - 1]
      const hourAgo = list[Math.max(0, list.length - 2)]
      const dayAgo = list[0]
      const value = num(last.sumOpenInterestValue)
      const prev = num(hourAgo.sumOpenInterestValue)
      const day = num(dayAgo.sumOpenInterestValue)
      return {
        oiUsd: value,
        oiContracts: num(last.sumOpenInterest),
        oiChangePct: value && prev ? ((value - prev) / prev) * 100 : null,
        oiChange24hPct: value && day ? ((value - day) / day) * 100 : null,
      }
    } catch {
      return null
    }
  })
}

async function longShort(symbol) {
  if (lastFeed?.provider !== 'binance') return null
  return cached(`fapi.ls.${symbol}`, 120000, async () => {
    try {
      const ratio = await json(`${FAPI}/futures/data/globalLongShortAccountRatio?symbol=${symbol}&period=1h&limit=2`, { timeout: 12000 })
      const taker = await json(`${FAPI}/futures/data/takerlongshortRatio?symbol=${symbol}&period=1h&limit=2`, { timeout: 12000 })
      const lastRatio = Array.isArray(ratio) ? ratio[ratio.length - 1] : null
      const lastTaker = Array.isArray(taker) ? taker[taker.length - 1] : null
      return {
        longRatio: num(lastRatio?.longAccount),
        shortRatio: num(lastRatio?.shortAccount),
        longShortRatio: num(lastRatio?.longShortRatio),
        takerRatio: num(lastTaker?.buySellRatio),
      }
    } catch {
      return null
    }
  })
}

const DETAIL_LIMIT = 16

/**
 * 主流币永续：与美股合约放在同一个看板里，便于一起看风险偏好。
 * 只取固定白名单，避免把上千个山寨币灌进表格。
 */
const CRYPTO_KEYS = [
  'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT',
  'ADAUSDT', 'AVAXUSDT', 'LINKUSDT', 'SUIUSDT', 'LTCUSDT', 'PEPEUSDT',
]
const CRYPTO_NAMES = {
  BTCUSDT: ['比特币', 'BTC', '主流币'],
  ETHUSDT: ['以太坊', 'ETH', '主流币'],
  SOLUSDT: ['索拉纳', 'SOL', '主流币'],
  BNBUSDT: ['币安币', 'BNB', '主流币'],
  XRPUSDT: ['瑞波', 'XRP', '主流币'],
  DOGEUSDT: ['狗狗币', 'DOGE', '主流币'],
  ADAUSDT: ['艾达', 'ADA', '主流币'],
  AVAXUSDT: ['雪崩', 'AVAX', '主流币'],
  LINKUSDT: ['Chainlink', 'LINK', '主流币'],
  SUIUSDT: ['Sui', 'SUI', '主流币'],
  LTCUSDT: ['莱特币', 'LTC', '主流币'],
  PEPEUSDT: ['青蛙币', 'PEPE', '主流币'],
}

async function buildRows() {
  const feed = await perpsFeed()
  const metaRows = [...feed.stocks, ...feed.coins]
  const rows = []
  for (const meta of metaRows) {
    const tick = feed.tickers.get(meta.symbol)
    const prem = feed.premiums.get(meta.symbol)
    if (!tick && !prem) continue
    const mark = num(prem?.markPrice) ?? num(tick?.lastPrice)
    if (!mark) continue
    const index = num(prem?.indexPrice)
    const funding = num(prem?.lastFundingRate)
    const pct = num(tick?.priceChangePercent)
    const volUsd = num(tick?.quoteVolume, 0)
    rows.push({
      key: meta.key,
      symbol: meta.symbol,
      name: meta.name,
      nameEn: meta.nameEn,
      type: meta.typeAlias,
      sector: meta.sector,
      mark,
      index,
      pct,
      high: num(tick?.highPrice),
      low: num(tick?.lowPrice),
      volUsd,
      trades: num(tick?.count, 0),
      fundingPct: funding === null ? null : funding * 100,
      fundingApr: funding === null ? null : funding * 3 * 365 * 100,
      nextFundingMins: num(prem?.nextFundingTime) ? Math.max(0, Math.round((num(prem.nextFundingTime) - Date.now()) / 60000)) : null,
      premiumBps: mark && index ? ((mark - index) / index) * 10000 : null,
      pricePrecision: meta.pricePrecision,
      oiUsd: null,
      oiChangePct: null,
      oiChange24hPct: null,
      longRatio: null,
      takerRatio: null,
      longShortRatio: null,
    })
  }
  rows.sort((a, b) => (b.volUsd ?? 0) - (a.volUsd ?? 0))

  // 只对「成交额前列 + 综合成分」补充持仓量与多空数据，控制请求量
  const detailKeys = new Set(rows.slice(0, DETAIL_LIMIT).map(row => row.key))
  for (const key of COMPOSITE) detailKeys.add(key)
  const detailRows = rows.filter(row => detailKeys.has(row.key))
  await Promise.all(detailRows.map(async row => {
    const fromFeed = feed.oi.get(row.symbol)
    const [oi, ls] = await Promise.all([openInterest(row.symbol), longShort(row.symbol)])
    const merged = oi ?? fromFeed ?? null
    if (merged) {
      row.oiUsd = merged.oiUsd
      row.oiChangePct = merged.oiChangePct ?? null
      row.oiChange24hPct = merged.oiChange24hPct ?? null
      row.oiContracts = merged.oiContracts ?? null
    }
    if (ls) {
      row.longRatio = ls.longRatio
      row.shortRatio = ls.shortRatio
      row.longShortRatio = ls.longShortRatio
      row.takerRatio = ls.takerRatio
    }
  }))
  return rows
}

function summarize(rows) {
  const traded = rows.filter(row => (row.volUsd ?? 0) > 0 && row.pct !== null)
  const pcts = traded.map(row => row.pct)
  const up = pcts.filter(p => p > 0).length
  const down = pcts.filter(p => p < 0).length
  const flat = pcts.length - up - down
  const totalVolUsd = traded.reduce((sum, row) => sum + (row.volUsd ?? 0), 0)
  const totalOiUsd = rows.reduce((sum, row) => sum + (row.oiUsd ?? 0), 0)

  const bySector = new Map()
  for (const row of traded) {
    const bucket = bySector.get(row.sector) ?? { sector: row.sector, rows: [] }
    bucket.rows.push(row)
    bySector.set(row.sector, bucket)
  }
  const sectors = [...bySector.values()]
    .filter(bucket => bucket.rows.length >= 1)
    .map(bucket => {
      const sorted = [...bucket.rows].sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0))
      const vol = bucket.rows.reduce((sum, row) => sum + (row.volUsd ?? 0), 0)
      const oi = bucket.rows.reduce((sum, row) => sum + (row.oiUsd ?? 0), 0)
      return {
        sector: bucket.sector,
        count: bucket.rows.length,
        medianPct: median(bucket.rows.map(row => row.pct)),
        upRatio: (bucket.rows.filter(row => (row.pct ?? 0) > 0).length / bucket.rows.length) * 100,
        volUsd: vol,
        oiUsd: oi,
        leader: sorted[0] ? { key: sorted[0].key, name: sorted[0].name, pct: sorted[0].pct } : null,
        laggard: sorted.length > 1 ? { key: sorted[sorted.length - 1].key, name: sorted[sorted.length - 1].name, pct: sorted[sorted.length - 1].pct } : null,
      }
    })
    .sort((a, b) => (b.medianPct ?? 0) - (a.medianPct ?? 0))

  const gainers = [...traded].sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0)).slice(0, 8)
  const losers = [...traded].sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0)).slice(0, 8)
  const fundingRows = rows.filter(row => row.fundingApr !== null)
  const fundingTop = [...fundingRows].sort((a, b) => b.fundingApr - a.fundingApr).slice(0, 6)
  const fundingBottom = [...fundingRows].sort((a, b) => a.fundingApr - b.fundingApr).slice(0, 6)
  const oiRows = rows.filter(row => row.oiUsd !== null)
  const oiTop = [...oiRows].sort((a, b) => b.oiUsd - a.oiUsd).slice(0, 6)
  const oiRisers = [...oiRows].filter(row => row.oiChange24hPct !== null).sort((a, b) => b.oiChange24hPct - a.oiChange24hPct).slice(0, 6)

  const alerts = []
  for (const row of rows) {
    const liquid = (row.volUsd ?? 0) >= 5e6
    if (!liquid) continue
    if (row.pct !== null && Math.abs(row.pct) >= 4) {
      alerts.push({ key: row.key, name: row.name, sector: row.sector, kind: 'move', level: Math.abs(row.pct) >= 7 ? 'high' : 'medium', value: row.pct, volUsd: row.volUsd })
    }
    if (row.fundingApr !== null && Math.abs(row.fundingApr) >= 40) {
      alerts.push({ key: row.key, name: row.name, sector: row.sector, kind: 'funding', level: Math.abs(row.fundingApr) >= 120 ? 'high' : 'medium', value: row.fundingApr, volUsd: row.volUsd })
    }
    if (row.premiumBps !== null && Math.abs(row.premiumBps) >= 30) {
      alerts.push({ key: row.key, name: row.name, sector: row.sector, kind: 'basis', level: Math.abs(row.premiumBps) >= 80 ? 'high' : 'medium', value: row.premiumBps, volUsd: row.volUsd })
    }
    if (row.longRatio !== null && (row.longRatio >= 0.72 || row.longRatio <= 0.28)) {
      alerts.push({ key: row.key, name: row.name, sector: row.sector, kind: 'crowding', level: 'medium', value: row.longRatio, volUsd: row.volUsd })
    }
    if (row.oiChange24hPct !== null && Math.abs(row.oiChange24hPct) >= 12) {
      alerts.push({ key: row.key, name: row.name, sector: row.sector, kind: 'openInterest', level: Math.abs(row.oiChange24hPct) >= 25 ? 'high' : 'medium', value: row.oiChange24hPct, volUsd: row.volUsd })
    }
  }
  const levelWeight = { high: 2, medium: 1 }
  alerts.sort((a, b) => (levelWeight[b.level] - levelWeight[a.level]) || ((b.volUsd ?? 0) - (a.volUsd ?? 0)))

  const bias = Math.round(clamp(
    ((up / (up + down || 1)) - 0.5) * 110 + (median(pcts) ?? 0) * 9 + ((totalOiUsd ? 1 : 0) * 0),
    -100,
    100,
  ))

  return {
    breadth: { up, down, flat, upRatio: pcts.length ? (up / pcts.length) * 100 : null, medianPct: median(pcts), universe: pcts.length, totalVolUsd, totalOiUsd },
    sectors,
    gainers,
    losers,
    fundingTop,
    fundingBottom,
    oiTop,
    oiRisers,
    alerts: alerts.slice(0, 24),
    bias: { score: bias, tone: bias < -25 ? 'bear' : bias > 25 ? 'bull' : 'neutral' },
  }
}

const OKX_BAR = { '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D' }

/** K 线同样按源降级：Binance → OKX → Gate.io，统一成 [ts,o,h,l,c,v]。 */
async function klines(symbol, interval, limit) {
  const safeInterval = INTERVALS.has(interval) ? interval : '1h'
  const safeLimit = clamp(Math.round(limit ?? 200), 20, 400)
  return cached(`perp.klines.${symbol}.${safeInterval}.${safeLimit}`, 30000, async () => {
    const errors = []
    const attempts = [
      {
        name: 'Binance',
        run: async () => {
          const raw = await json(`${FAPI}/fapi/v1/klines?symbol=${symbol}&interval=${safeInterval}&limit=${safeLimit}`, { timeout: 30000 })
          return (Array.isArray(raw) ? raw : []).map(item => [num(item[0]), num(item[1]), num(item[2]), num(item[3]), num(item[4]), num(item[5])])
        },
      },
      {
        name: 'OKX',
        run: async () => {
          const body = await json(`${OKX}/api/v5/market/candles?instId=${okxSwapId(symbol)}&bar=${OKX_BAR[safeInterval] ?? '1H'}&limit=${safeLimit}`, { timeout: 30000 })
          return (Array.isArray(body?.data) ? body.data : [])
            .map(item => [num(item[0]), num(item[1]), num(item[2]), num(item[3]), num(item[4]), num(item[5])])
            .sort((a, b) => a[0] - b[0])
        },
      },
      {
        name: 'Gate.io',
        run: async () => {
          const raw = await json(`${GATE}/api/v4/futures/usdt/candles?contract=${gateContract(symbol)}&interval=${safeInterval}&limit=${safeLimit}`, { timeout: 30000 })
          return (Array.isArray(raw) ? raw : [])
            .map(item => [num(item.t) * 1000, num(item.o), num(item.h), num(item.l), num(item.c), num(item.v)])
            .sort((a, b) => a[0] - b[0])
        },
      },
    ]
    // 并行探源：K 线是走势预测的入口，顺序等待三家会把首次打开拖到 45 秒。
    return await new Promise((resolve, reject) => {
      let pending = attempts.length
      for (const attempt of attempts) {
        attempt.run().then(list => {
          if (list.length) resolve(list)
          else { errors.push(`${attempt.name}: empty`); pending -= 1; if (!pending) reject(new Error(`no candles for ${symbol} (${errors.join(' / ')})`)) }
        }).catch(error => {
          errors.push(`${attempt.name}: ${String(error?.message ?? error).slice(0, 80)}`)
          pending -= 1
          if (!pending) reject(new Error(`no candles for ${symbol} (${errors.join(' / ')})`))
        })
      }
    })
  })
}

/**
 * Whole-basket outlook. The equal-weight index level series is turned into
 * synthetic candles so the indicator stack used for single contracts can also
 * speak about the sector as a whole; breadth and median return then refine the
 * score, because a basket can drift on one leader while the bulk of names fall.
 */
function outlookFrom(points, rows) {
  const levels = points.map(point => point.v)
  if (levels.length < 24) return null
  const candles = points.map((point, index) => {
    const prev = index ? levels[index - 1] : point.v
    return [point.t, prev, Math.max(prev, point.v), Math.min(prev, point.v), point.v, 0]
  })
  const price = levels[levels.length - 1]
  const ema20 = ema(levels.slice(-60), 20)
  const ema60 = ema(levels, 60)
  const rsi = rsi14(levels)
  const atr = atr14(candles)
  const swing = swingLevels(candles)
  const changeOver = span => {
    const from = levels[Math.max(0, levels.length - 1 - span)]
    return from ? ((price - from) / from) * 100 : null
  }
  const momentum6 = changeOver(6)
  const momentum24 = changeOver(24)

  const live = rows.filter(row => typeof row.pct === 'number')
  const up = live.filter(row => row.pct > 0.05).length
  const down = live.filter(row => row.pct < -0.05).length
  const upRatio = live.length ? (up / live.length) * 100 : null
  const medianPct = live.length ? median(live.map(row => row.pct)) : null

  const drivers = []
  const push = (id, impact, weight, value) => drivers.push({ id, impact, weight: Math.round(weight), value })
  const emaGapPct = ema20 && ema60 ? ((ema20 - ema60) / ema60) * 100 : null
  if (emaGapPct !== null) push('emaTrend', emaGapPct > 0.3 ? 'bull' : emaGapPct < -0.3 ? 'bear' : 'neutral', clamp(emaGapPct * 8, -22, 22), emaGapPct)
  if (rsi !== null) push('rsi', rsi > 62 ? 'bull' : rsi < 38 ? 'bear' : 'neutral', clamp((rsi - 50) * 0.6, -14, 14), rsi)
  if (momentum6 !== null) push('momentum', momentum6 > 0.4 ? 'bull' : momentum6 < -0.4 ? 'bear' : 'neutral', clamp(momentum6 * 3.5, -18, 18), momentum6)
  if (momentum24 !== null) push('momentumDay', momentum24 > 0.8 ? 'bull' : momentum24 < -0.8 ? 'bear' : 'neutral', clamp(momentum24 * 1.6, -14, 14), momentum24)
  if (upRatio !== null) push('breadth', upRatio > 60 ? 'bull' : upRatio < 40 ? 'bear' : 'neutral', clamp((upRatio - 50) * 0.55, -18, 18), upRatio)
  if (medianPct !== null) push('sectorMedian', medianPct > 0.3 ? 'bull' : medianPct < -0.3 ? 'bear' : 'neutral', clamp(medianPct * 6, -14, 14), medianPct)
  if (rsi !== null && (rsi > 76 || rsi < 24)) push('meanReversion', rsi > 76 ? 'bear' : 'bull', rsi > 76 ? -10 : 10, rsi)

  const total = Math.round(clamp(drivers.reduce((sum, item) => sum + item.weight, 0), -100, 100))
  const bullProb = Math.round(clamp(34 + total / 2.6, 12, 78))
  const bearProb = Math.round(clamp(34 - total / 2.6, 12, 78))
  return {
    score: total,
    tone: total >= 12 ? 'bull' : total <= -12 ? 'bear' : 'neutral',
    prob: { bull: bullProb, base: Math.max(6, 100 - bullProb - bearProb), bear: bearProb },
    drivers,
    breadth: { up, down, upRatio, medianPct },
    levels: {
      support: swing.support,
      resistance: swing.resistance,
      atrPct: atr ? (atr / price) * 100 : null,
    },
  }
}

async function composite(rows) {
  const members = COMPOSITE.map(key => rows.find(row => row.key === key)).filter(Boolean)
  const seriesList = await Promise.all(members.map(async member => {
    try {
      const candles = await klines(member.symbol, '1h', 96)
      if (candles.length < 12) return null
      return { member, candles }
    } catch {
      return null
    }
  }))
  const valid = seriesList.filter(Boolean)
  if (!valid.length) return null
  /*
   * Members do not share an equally long history (a contract listed three weeks
   * ago has fewer candles), so the series are aligned on timestamps instead of
   * array positions: a position-based average silently mixes different hours
   * and produces fake swings in the composite line.
   */
  const stamps = [...new Set(valid.flatMap(item => item.candles.map(candle => candle[0])))].sort((a, b) => a - b)
  const window = stamps.slice(-96)
  const firstStamp = window[0]
  const tracks = valid.map(item => {
    const closes = new Map(item.candles.map(candle => [candle[0], candle[4]]))
    return { item, closes, base: null, last: null }
  })
  const points = []
  for (const stamp of window) {
    let sum = 0
    let count = 0
    for (const track of tracks) {
      const price = track.closes.get(stamp)
      if (price) {
        track.last = price
        if (track.base === null) track.base = price
      }
      if (track.base === null || track.last === null) continue
      sum += (track.last / track.base) * 100
      count += 1
    }
    if (!count) continue
    points.push({ t: stamp, v: sum / count })
  }
  if (points.length < 2) return null

  let bench = null
  try {
    const spy = await klines('SPYUSDT', '1h', 96)
    const lookup = new Map(spy.map(candle => [candle[0], candle[4]]))
    let base = null
    let last = null
    const aligned = []
    for (const point of points) {
      const price = lookup.get(point.t)
      if (price) {
        last = price
        if (base === null) base = price
      }
      if (base === null || last === null) continue
      aligned.push({ t: point.t, v: (last / base) * 100 })
    }
    bench = aligned.length >= 12 && firstStamp ? aligned : null
  } catch {
    bench = null
  }

  const first = points[0]?.v ?? 100
  const last = points[points.length - 1]?.v ?? 100
  const benchLast = bench?.length ? bench[bench.length - 1].v : null
  const contributions = valid.map(item => {
    const closes = tracks.find(track => track.item === item)
    const base = closes?.base ?? null
    const price = closes?.last ?? null
    return {
      key: item.member.key,
      name: item.member.name,
      sector: item.member.sector,
      pct: base && price ? ((price - base) / base) * 100 : null,
    }
  }).sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0))

  return {
    points,
    bench,
    members: contributions,
    outlook: outlookFrom(points, rows),
    stats: {
      indexPct: first ? ((last - first) / first) * 100 : null,
      benchPct: benchLast !== null && bench?.[0]?.v ? ((benchLast - bench[0].v) / bench[0].v) * 100 : null,
      relStrength: first && benchLast !== null && bench?.[0]?.v
        ? ((last - first) / first) * 100 - ((benchLast - bench[0].v) / bench[0].v) * 100
        : null,
      memberCount: valid.length,
      hours: points.length,
    },
  }
}

export async function equitySnapshot() {
  const rows = await buildRows()
  const [summary, comp] = await Promise.all([
    Promise.resolve(summarize(rows)),
    composite(rows).catch(() => null),
  ])
  const sources = equitySources()
  const degraded = []
  if (sources.perps && sources.perps !== 'binance') degraded.push('stocks', 'fundingHistory')
  return {
    ts: Date.now(),
    session: usSession(),
    rows,
    ...summary,
    composite: comp,
    compositeKeys: COMPOSITE,
    sources,
    degraded,
  }
}

/** 股票与主流币共用同一套查询：先找美股合约，再找主流币永续。 */
const CURATED_META = CURATED.trim().split('\n').map(line => {
  const [key, name, sector] = line.split('|')
  return { key, name, sector, symbol: `${key}USDT`, type: 'STOCK' }
})

async function metaOf(key) {
  const wanted = String(key).toUpperCase()
  const bare = wanted.endsWith('USDT') ? wanted.slice(0, -4) : wanted
  // 本地静态目录先命中：行情上游被墙时，预测至少还能用 K 线源继续，
  // 而不是连标的代码都解析不出来。
  const local = CURATED_META.find(row => row.key === wanted || row.symbol === wanted)
    ?? CURATED_META.find(row => row.key === bare || row.symbol === `${bare}USDT`)
  if (local) return local
  const [stockRows, coinRows] = await Promise.all([tradifiMeta(), cryptoMeta()])
  const all = [...stockRows, ...coinRows]
  return all.find(row => row.key === wanted || row.symbol === wanted)
    ?? all.find(row => row.key === bare || row.symbol === `${bare}USDT`)
    ?? null
}

export async function equityKlines(key, interval = '1h', limit = 200) {
  const meta = await metaOf(key)
  if (!meta) throw new Error(`unknown key ${key}`)
  const candles = await klines(meta.symbol, interval, limit)
  return { key: meta.key, name: meta.name, symbol: meta.symbol, sector: meta.sector, interval, candles }
}

function swingLevels(candles) {
  const window = candles.slice(-40)
  const highs = window.map(candle => candle[2])
  const lows = window.map(candle => candle[3])
  const resistance = Math.max(...highs)
  const support = Math.min(...lows)
  const recentHigh = Math.max(...candles.slice(-8).map(candle => candle[2]))
  const recentLow = Math.min(...candles.slice(-8).map(candle => candle[3]))
  return { support, resistance, recentHigh, recentLow }
}

export async function equityForecast(key, interval = '1h') {
  const meta = await metaOf(key)
  if (!meta) throw new Error(`unknown key ${key}`)
  const candles = await klines(meta.symbol, interval, 220)
  if (candles.length < 60) throw new Error(`not enough candles for ${key}`)

  const closes = candles.map(candle => candle[4])
  const price = closes[closes.length - 1]
  const ema20 = ema(closes.slice(-60), 20)
  const ema60 = ema(closes, 60)
  const rsi = rsi14(closes)
  const atr = atr14(candles)
  const atrPct = atr ? (atr / price) * 100 : null
  const levels = swingLevels(candles)

  const bbWindow = closes.slice(-20)
  const bbMid = bbWindow.reduce((sum, value) => sum + value, 0) / bbWindow.length
  const variance = bbWindow.reduce((sum, value) => sum + (value - bbMid) ** 2, 0) / bbWindow.length
  const bbSd = Math.sqrt(variance)
  const bbUpper = bbMid + bbSd * 2
  const bbLower = bbMid - bbSd * 2

  const momentum6 = closes.length > 6 ? ((price - closes[closes.length - 7]) / closes[closes.length - 7]) * 100 : null
  const momentum24 = closes.length > 24 ? ((price - closes[closes.length - 25]) / closes[closes.length - 25]) * 100 : null

  // 走势预测的核心是 K 线与技术指标；OI/多空比/合约 ticker 属于增强项，
  // 上游被墙时不能让整个预测 502。
  const [oi, ls, tickMap, premMap] = await Promise.all([
    openInterest(meta.symbol).catch(() => null),
    longShort(meta.symbol).catch(() => null),
    tickers().catch(() => new Map()),
    premiums().catch(() => new Map()),
  ])
  const tick = tickMap.get(meta.symbol)
  const prem = premMap.get(meta.symbol)
  const funding = num(prem?.lastFundingRate)
  const fundingApr = funding === null ? null : funding * 3 * 365 * 100
  const premiumBps = num(prem?.markPrice) && num(prem?.indexPrice)
    ? ((num(prem.markPrice) - num(prem.indexPrice)) / num(prem.indexPrice)) * 10000
    : null

  const drivers = []
  const push = (id, impact, weight, value) => drivers.push({ id, impact, weight: Math.round(weight), value })

  const emaGapPct = ema20 && ema60 ? ((ema20 - ema60) / ema60) * 100 : null
  if (emaGapPct !== null) push('emaTrend', emaGapPct > 0.3 ? 'bull' : emaGapPct < -0.3 ? 'bear' : 'neutral', clamp(emaGapPct * 8, -22, 22), emaGapPct)
  if (rsi !== null) push('rsi', rsi > 62 ? 'bull' : rsi < 38 ? 'bear' : 'neutral', clamp((rsi - 50) * 0.6, -14, 14), rsi)
  if (momentum6 !== null) push('momentum', momentum6 > 0.4 ? 'bull' : momentum6 < -0.4 ? 'bear' : 'neutral', clamp(momentum6 * 3.5, -18, 18), momentum6)
  if (momentum24 !== null) push('momentumDay', momentum24 > 0.8 ? 'bull' : momentum24 < -0.8 ? 'bear' : 'neutral', clamp(momentum24 * 1.6, -14, 14), momentum24)
  if (fundingApr !== null) push('funding', fundingApr < -3 ? 'bull' : fundingApr > 12 ? 'bear' : 'neutral', clamp(-fundingApr * 0.9, -16, 16), fundingApr)
  if (premiumBps !== null) push('basis', premiumBps < -12 ? 'bull' : premiumBps > 12 ? 'bear' : 'neutral', clamp(-premiumBps * 0.25, -12, 12), premiumBps)
  if (ls?.longRatio !== null && ls?.longRatio !== undefined) {
    const crowd = (ls.longRatio - 0.5) * 100
    push('crowding', crowd > 22 ? 'bear' : crowd < -22 ? 'bull' : 'neutral', clamp(-crowd * 0.5, -16, 16), ls.longRatio)
  }
  if (oi?.oiChange24hPct !== null && oi?.oiChange24hPct !== undefined && momentum24 !== null) {
    const same = Math.sign(oi.oiChange24hPct) === Math.sign(momentum24)
    push('openInterest', same ? (momentum24 > 0 ? 'bull' : 'bear') : 'neutral', clamp(oi.oiChange24hPct * 0.5 * (same ? 1 : -0.4), -14, 14), oi.oiChange24hPct)
  }
  const rsiExtreme = rsi !== null && (rsi > 76 || rsi < 24)
  if (rsiExtreme) push('meanReversion', rsi > 76 ? 'bear' : 'bull', rsi > 76 ? -10 : 10, rsi)

  const total = Math.round(clamp(drivers.reduce((sum, item) => sum + item.weight, 0), -100, 100))
  const bullProb = clamp(34 + total / 2.6, 12, 78)
  const bearProb = clamp(34 - total / 2.6, 12, 78)
  const baseProb = Math.max(6, 100 - bullProb - bearProb)

  const direction = total >= 12 ? 'long' : total <= -12 ? 'short' : 'wait'
  const stopDistance = atr ? atr * 1.35 : price * 0.015
  const entry = price
  const stop = direction === 'long' ? entry - stopDistance : entry + stopDistance
  const target1 = direction === 'long' ? entry + stopDistance * 2.1 : entry - stopDistance * 2.1
  const target2 = direction === 'long' ? entry + stopDistance * 3.6 : entry - stopDistance * 3.6
  const stopDistancePct = Math.abs((stop - entry) / entry) * 100
  const riskReward = stopDistancePct ? Math.abs((target1 - entry) / entry) * 100 / stopDistancePct : null

  return {
    ts: Date.now(),
    key: meta.key,
    name: meta.name,
    sector: meta.sector,
    symbol: meta.symbol,
    interval: INTERVALS.has(interval) ? interval : '1h',
    price,
    changePct: num(tick?.priceChangePercent),
    tech: {
      ema20,
      ema60,
      emaGapPct,
      rsi14: rsi,
      atr14: atr,
      atrPct,
      bbUpper,
      bbMid,
      bbLower,
      support: levels.support,
      resistance: levels.resistance,
      recentHigh: levels.recentHigh,
      recentLow: levels.recentLow,
      momentum6,
      momentum24,
    },
    flow: {
      fundingPct: funding === null ? null : funding * 100,
      fundingApr,
      premiumBps,
      oiUsd: oi?.oiUsd ?? null,
      oiChangePct: oi?.oiChangePct ?? null,
      oiChange24hPct: oi?.oiChange24hPct ?? null,
      longRatio: ls?.longRatio ?? null,
      takerRatio: ls?.takerRatio ?? null,
      nextFundingMins: num(prem?.nextFundingTime) ? Math.max(0, Math.round((num(prem.nextFundingTime) - Date.now()) / 60000)) : null,
    },
    score: total,
    tone: total >= 25 ? 'bull' : total <= -25 ? 'bear' : 'neutral',
    scenarios: [
      { id: 'bull', prob: Math.round(bullProb), target: levels.resistance, note: 'breakout' },
      { id: 'base', prob: Math.round(baseProb), target: price, note: 'range' },
      { id: 'bear', prob: Math.round(bearProb), target: levels.support, note: 'breakdown' },
    ],
    plan: {
      direction,
      entry,
      stop,
      target1,
      target2,
      riskReward,
      stopDistancePct,
      unitsPer10k: stopDistancePct ? Math.round(100 / stopDistancePct) : null,
      holdingHours: 8,
    },
    drivers: drivers.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)),
    warnings: [
      ...(rsiExtreme ? ['rsiExtreme'] : []),
      ...(premiumBps !== null && Math.abs(premiumBps) >= 40 ? ['basisStretch'] : []),
      ...(fundingApr !== null && Math.abs(fundingApr) >= 60 ? ['fundingStretch'] : []),
    ],
  }
}

export function equityMeta() {
  return { composite: COMPOSITE, detailLimit: DETAIL_LIMIT }
}
