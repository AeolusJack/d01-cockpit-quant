# D-01 行情与量化 · DeepSeek Harness 插件套件

![A股看板](docs/images/market-radar-cn.png)

一个仓库就是一个 DSH 组合包，装一次得到两个面板，一套交易工作流：

| 面板 | 侧栏入口 | 干什么 |
| --- | --- | --- |
| [`packages/market-radar`](packages/market-radar) | **D-01 行情** | 看：A股 / 币圈 / 合约 三个页签的行情看板，板块强弱、个股龙头、资金流、市场广度、全球资金与事件驱动的多空定调，全部带图表与「为什么」的归因。 |
| [`packages/d01-quant`](packages/d01-quant) | **D-01 量化** | 做：带目标与止盈止损的合约执行面板，阶段自适应多策略组合、模拟盘与实盘通道（欧易 / 币安）、执行流水、停止时自动复盘、历史库。 |

一个是「读懂今天」，一个是「按纪律执行」，共用同一份行情口径（币安 TRADIFI 永续 + 主流币永续），状态目录彼此独立：开着看板不影响正在跑的一轮量化。两个面板是同一个包里的两行插件，可以分别停用。

- 纯 Node 标准库，**零第三方依赖、零构建步骤**，图表是手写 SVG。
- 全部行情走 Host 侧匿名只读路由，浏览器不跨域、不暴露请求指纹。
- 量化侧密钥只存本机 `~/.dsh/d01-quant/state/config.json`，面板只显示掩码，永不回传明文。

---

## 截图

**A股：板块热度 → 龙头 → 资金 → 情绪 → 归因**

![A股页签](docs/images/market-radar-cn.png)

**币圈：主流币、K 线、情绪、市值榜 TOP 20、异动榜**

![币圈页签](docs/images/market-radar-crypto.png)

**合约：综合指数、全球资金与事件、合约强弱、走势预测**

![合约页签](docs/images/market-radar-equity.png)

**量化：目标 → 运行 → 自动停止 → 复盘**

![量化面板](docs/images/d01-quant.png)

---

## 安装

仓库根目录的 `package.json` 就是组合包清单（`dsh.bundle`），所以**直接贴仓库地址就能装**。

### 方式一：从 GitHub 地址（推荐）

DSH Web GUI → 左侧 **插件** → **添加插件**，粘贴：

```
https://github.com/AeolusJack/d01-suite
```

也可以直接对 Agent 说：

> 用 https://github.com/AeolusJack/d01-suite 这个地址安装 D-01 组合包并启用。

装完左侧栏出现 **D-01 行情** 与 **D-01 量化** 两个入口，两行插件可以分别启用 / 停用。

### 装完自检（30 秒）

1. 左侧栏是否同时有 **D-01 行情** 与 **D-01 量化**；
2. 点开 **D-01 量化**，顶部是否有 `运行台 / 交易笔记 / 策略库 / 历史库` 四枚页签；
3. 右上角是否有版本徽标（`v1.3.0`），点一下能看到是否落后。

只要第 1 步不成立，就是客户端条目没挂上。最常见的原因是**同机器上还装着一份旧的单包版本**（比如早期的 `@local/d01-quant` / `@local/market-radar` 目录链接）：旧条目会先占住 `d01-quant` 这个 locale 名字和面板槽位，让新包在挂载时抛错。本包已做三层防御——locale 命名空间改为 bundle 作用域（`d01-suite-quant` / `d01-suite-markets`）、注册失败不再中断挂载、两个面板各自 try/catch 隔离，且用 `priority: -1` 抢占槽位——所以即使机器上有残留也仍会显示出来；彻底干净则请在插件管理器里移除旧的单包安装并重启 DSH 一次。

> 早期版本把两个插件放在 `packages/` 子目录、仓库根目录没有 `package.json`，直接贴仓库地址会报「这个包没有声明组合包，不能作为插件管理」。现在根目录就是组合包清单，这条提示不会再出现。
> 只想装其中一个时，用 git 子目录 spec：`git+https://github.com/AeolusJack/d01-suite.git#path:/packages/market-radar`（量化换成 `packages/d01-quant`）。

### 方式二：本地目录（改代码用这个）

插件管理器 → 添加插件 → 选择本仓库根目录（或 `packages/market-radar`、`packages/d01-quant` 单独装）。

DSH 以**链接**方式安装本地目录，因此改完源码不需要重新安装：改 Host 代码后重载插件行，改浏览器代码由 Client HMR 推送。改了 `packages/*/client.js` 之后要重新生成浏览器包 —— 两个面板共用一个浏览器产物，见下一节。

### 三个插件行，一份浏览器包

`cordis.patch.yml` 插入三行，缺一不可：

| 行名 | 挂什么 | 作用 |
| --- | --- | --- |
| `d01-suite` | `host.js`（空插件） | 让本包的 `dsh.client` 进入浏览器图谱，从而加载 `./client.js` |
| `d01-suite/market-radar` | `packages/market-radar/index.js` | 行情 Host：`/market-radar/api/*` |
| `d01-suite/quant` | `packages/d01-quant/index.js` | 量化 Host：`/d01/api/*` |

DSH 只把**裸包名**的行当作客户端入口的载体（`resolveMeta` → `exactPackageSpecifier`，子路径返回 `undefined`），所以两行子路径插件本身不会带来任何浏览器产物 —— 这也是第一版装好后 Host 路由全通、侧栏却一个面板都没有的原因。又因为客户端入口按**包名**取产物（一个包一份），两个面板必须由同一个 `client.js` 注册：

```bash
node scripts/bundle-client.mjs          # 由 packages/*/client.js 生成根目录 client.js
node scripts/bundle-client.mjs --check  # 检查提交的 client.js 是否过期
```

两个面板的源码仍各自住在 `packages/<pkg>/client.js`，生成物只是把它们各自包进一个闭包（所以同名工具函数不会互相覆盖）。**不要直接改根目录的 `client.js`**。

### 环境要求

- DSH 1.x（Web GUI），Node 18+；
- 无需 `pnpm install`：两个包都没有 npm 依赖；
- 若所在网络访问不到币安 / 东财 / 新浪，需要本机代理（见「网络与代理」）。

---

## 版本与更新

- 版本号写在仓库根 `package.json` 的 `version`，发布时打 `vX.Y.Z` 标签并写发布说明；历史见 [CHANGELOG.md](CHANGELOG.md)。
- 面板右上角的徽标读取三个事实：本机安装版本（随包的 `package.json`）、GitHub 默认分支最新提交、
  以及该提交的 `package.json` 版本。落后时出现 **更新** 按钮。
- 点 **更新** 走的是 DSH 插件管理器的 `updateBundle`：把组合包重装到最新提交，因此和你在插件管理器里
  手动更新是同一条路径，不会出现「面板更新」与「管理器更新」两套逻辑。重装会短暂重启插件，页面自动重连；
  轮询确认版本号变化即视为成功。
- 关于「钉住 commit」：粘贴仓库地址安装时，依赖会记成跟随分支的 `github:AeolusJack/d01-suite`，而插件管理器
  只更新「注册表安装」或「钉到完整 commit 的 Git 安装」。所以**第一次**点更新时，面板会自己走
  移除 → 按当前提交重装 →（失败则装回原 spec）的流程 —— 这一步顺带把安装钉到具体 commit，之后每次都是快速路径。
  失败时诊断原文写在 `/market-radar/api/update` 的 `last.error` 里，面板显示「更新失败」。
- 想回退到旧版本：把 spec 钉到那个提交即可，例如
  `git+https://github.com/AeolusJack/d01-suite.git#<完整 40 位 commit>`，再点一次更新到较新的版本也能正常走。
- 三种安装形态的区别：
  - **GitHub 安装**（推荐给别人）：面板可一键更新，第一次更新会自动钉住 commit。
  - **本地目录安装**（推荐自己开发）：徽标显示「本地目录安装，改动直接生效」，不出现更新按钮 —— 改文件比重新下载更快。
  - **只装其中一个面板**：`git+https://github.com/AeolusJack/d01-suite.git#path:/packages/market-radar`，但这种装法没有版本徽标（它是子目录插件，不读根清单）。

---

## 首次使用

### D-01 行情

- 顶部三个页签：**A股** / **币圈** / **合约**，切页才拉数据；每 30 秒自动刷新，页面隐藏时暂停。
- 右上角有一个版本徽标：显示当前安装的版本，GitHub 上发布更新的版本时变成 `v1.2.0 可更新`，点 **更新** 就在面板内升级（见下面的「版本与更新」）。
- A股：指数卡片、板块热力（格子里是板块龙头）、涨跌分布、主力资金流向、涨幅榜与净流入榜、涨停梯队、领涨概念、涨跌归因。
- 币圈：主流币卡片、K 线（15m/1h/4h/1d）、恐慌贪婪与市值结构、市场广度、**市值榜 TOP 20**、涨幅/跌幅/成交额三榜、归因。
- 合约：14 只核心美股合约等权合成的综合指数（对 SPY 基准）、大盘展望、板块强弱、全市场合约行情（含资金费率年化）、实时监测（价格/费率/基差/持仓/多空比异动）、单标的走势预测（含入场、止损、目标、盈亏比、每万 U 手数）、全球资金与事件。
- 合约页的行情源是三级兜底：`Binance → OKX → Gate.io`。Binance 合约接口在你所在网络不可达时会自动切到 OKX，页面顶部用一行小字说明当前用的是哪个源、以及缺了哪部分数据（代币化美股与持仓量历史只有 Binance 提供）；三个都不通才会报错。
- 点表格任意一行即可把「走势预测」切到该标的；右侧可切换 K 线周期。

### D-01 量化

1. 在 **设置 → 交易所密钥** 里填欧易或币安的 API Key / Secret（欧易还要 Passphrase），点 **测试连接**，看到延迟、合约数与余额即为连通；
2. 选运行模式：**模拟盘** 或 **实盘**（实盘没有密钥时是影子模式，只记录不发单）；
3. 设定 **止盈 % / 止损 % / 周期 h / 最多笔数**，点 **启动**；
4. 运行中面板显示权益、距止盈与距止损进度、持仓盯市、阶段与信号、执行流水；计数分两栏——**已平仓**（只算平掉的来回，也是「最多笔数」卡的那个数）和**已开仓**（本轮开过几次），鼠标停在前者上会说明口径。
5. 到点自动停止（止盈 / 止损 / 周期到 / 笔数满），并写下本轮复盘与下一轮建议；也可以手动停止（**两步确认**，防误触）。停止横幅会直接写出**是哪一条边界触发的**：如果是风险监控而不是你设的那些边界，会明确说「风险监控停止」。

**这一轮在用什么规则，面板上是看得见的**：每个标的行都能展开看到 `trend 0.60 · breakout 0.75 · funding 0.55` 这样的一行 —— 那是当前 tick 真正参与投票的规则与有效权重；复盘里还会单独列出「这一轮真正在投票的是哪几条」，以及每条被命中多少次。

**止损会自己往上走**（默认开启）：浮盈到 1R 时止损抬到成本价（保本），到 1.6R 之后按 0.8R 跟随（移动止损）。被扫掉就认，理由写在流水里（`stop-breakeven` / `stop-trail`）——用「少赚」换「不坐电梯」。可在 `exitPolicy.trail` 里关掉或改倍数。

### 交易笔记（v1.3.0）

面板顶部第二个页签是 **笔记**：碎片化的心得、计划、复盘、错误、观察，随手记。

- 每条一个类型（心得 / 计划 / 复盘 / 错误 / 观察）+ 自由文本 + 标签 + 可选标的（如 `ETHUSDT`）；
- 支持搜索、按标签或类型筛选、行内编辑、两步确认删除；
- 存成 `<归档目录>/notes/yyyy-mm.jsonl`，**和量化历史数据、自定义策略共用一个归档目录**（设置里改一处，三样一起搬）；
- 「导出到本机」把笔记（或连同全部历史数据）写成 JSONL + Markdown，落到 `<归档目录>/exports/<时间戳>/`，面板上显示完整路径，可直接复制去喂给模型。

历史库页也有同样的导出按钮，可选 sessions / trades / equity / events / notes 五类：`sessions.md` 带每轮的停止原因与复盘正文，`trades.csv`/`equity.csv` 可以直接丢进 Excel 或 pandas。

### 策略库：插拔式规则（v1.3.0）

面板第四个页签是 **策略库**：内置 7 条 + 你自己的任意条。

- 每条都能**开 / 关**、能调**权重 0–2**（0 等于关闭），改动下一个 tick 生效，不用重启；
- 「新增规则」里直接写 `.mjs`，或用模板起步；保存时会立刻加载验证，语法错会当场报错并回滚；
- 一条规则 = 一个文件，放在 `<归档目录>/strategies/`，所以也可以直接把文件丢进目录；
- 加载失败的文件会在页面上红字列出文件名与错误，**不会影响其它规则**；
- 想请 AI 帮你写：把 [`docs/STRATEGY-AUTHORING.md`](docs/STRATEGY-AUTHORING.md) 第 6 节的那段话连同你的交易逻辑一起发给它，拿到文件贴进「新增规则」即可。

密钥只需要合约交易权限，**不要开提现**。大模型决策是可选项：填 Base URL / 模型 / Key 后可让模型微调净分（±0.3）或否决个别标的，但不能改止损与仓位；模型失败立刻退回纯量化。

### 启动前 AI 复盘（v1.4.0）

启动按钮旁边有个 **启动前 AI 复盘** 勾选。勾上再点启动，会先把「最近的轮次 + 成交明细 + 你的笔记」拼成一份**有上限**的摘要发给模型，让它给出这一轮的建议，你在弹层里看一眼可以选择**应用并启动**或**不应用，直接启动**。

- 摘要上限：最近 8 轮、最近 12 条笔记、总字符 ≤ 11000；超了就先丢最老的轮次，再丢最老的笔记，弹层上会写清「摘要 3222 字 · 5 轮 · 60 笔 · 2 条笔记」；
- 模型能改的只有这几类：风险动作（减半 / 冻结 / 停机）、停止时是否平仓、移动止损三档、最多笔数、**规则权重与开关**——它**不能**动仓位大小、杠杆、交易所设置，这是硬边界；
- 每条建议都落盘到 `<归档目录>/coach/<时间戳>.json`，应用时把它写进配置与策略库，同时把模型的「观察」写进你的笔记（标签 `AI复盘`），下次复盘它自己能看到上一次说了什么；
- 没配 Key 时会明确提示「还没有配置模型密钥」，不会静默失败；模型超时或返回不合法 JSON 时，按钮仍然让你直接启动。

Key 填在 **设置 → 大模型决策 → Key**（默认 `https://api.deepseek.com/v1` + `deepseek-chat`），和「大模型判断」共用同一个 Key。

### 成交通知（v1.4.0）

**设置 → 成交通知**：勾选要推的事件（止损 / 止盈 / 移动止损 / 轮次结束），下面按渠道类型加行：

| 类型 | 需要填 | 说明 |
| --- | --- | --- |
| 企业微信 | webhook 地址 | 群机器人地址，改 `msgtype: markdown` 也可直接用 |
| Server 酱 | SendKey | 填在 key 里，脚本自动拼 `sctapi.ftqq.com` |
| PushPlus | token | 同上，自动拼 `www.pushplus.plus` |
| Bark | `https://api.day.app/<device-key>` | 也可以只填 device-key |
| Telegram | bot token + chat_id | 需要能访问 `api.telegram.org` |
| 自定义 | 任意 webhook 地址 | POST JSON `{title, body, kind}` |

- 同类事件 90 秒内只推一次（`notify.quietMs`），避免移动止损连续触发时刷屏；
- 点 **发送测试** 是真发一条，返回 `errcode 93000` 这类网关错误会原样显示在流水里（企业微信/Server酱失败也回 HTTP 200，所以看的是响应体里的错误码）；
- 地址里的密钥在界面上是掩码，保存时空着或保持掩码不会覆盖磁盘上的真值。

### 极端模式（v1.4.0）

给「采集数据、把策略跑透」用的一种模式：**只要时间没到就一直做**，止盈 / 止损 / 笔数上限都不会停机，也不因风险监控停机（风险动作降级为「暂停开新仓 45 分钟」）。

- 启动按钮旁边勾 **极端模式**（或在 设置 → 极端模式 里设默认值）；
- 期间照常开仓、平仓、被扫止损，只是不停整轮；到时间才收工并写复盘；
- 实盘也能开，但含义是「我愿意在这段时间里持续暴露」，所以默认是关的，勾上会变琥珀色提示；
- 适合：给 AI 复盘攒样本、验证一套规则在不同阶段的稳定性。**不适合**：没想清楚就放着跑。

---

## 设计要点

### 看板：按「读盘顺序」排布，而不是按数据源排布

板块强弱 → 龙头位置 → 资金方向 → 情绪水位 → 归因句子。三秒能判断盘面状态，再往下一层才看到明细。所有区块共用一套视觉语言（涨红跌绿、板块热力、横向资金条、手写 SVG），所以同一屏里不会出现两套语义。

### 归因是真的算出来的

多空倾向分是加权截断值（−100…100），每个数字都出自同一份快照，因此卡片上的图与下面的解释不会互相打架。公式写在 [`packages/market-radar/docs/DETAIL.md`](packages/market-radar/docs/DETAIL.md)，包括 A股、币圈、合约三种口径与全球资金的事件扣分。

### 量化：把「什么时候必须关机」写进产品

一轮量化先声明「赚多少收工、亏多少收工、跑多久、最多几笔」，到点自动停机并写复盘。停止那一刻按最新行情给未平仓位盯市，所以流水里的权益和面板上的数字一致。七套策略各自标注「它在赌什么」，让非量化背景也能判断这套逻辑是否和自己的判断一致。

**风险监控只在「多个坏信号同时出现」时才停机**（v1.3.0 起）。之前只要任意单项负向越线就结束整轮，于是会出现「我没设边界，它自己停了」；现在单项越线改为**冻结开新仓 45 分钟**（持仓照常按止损/目标管理），两个及以上不同触发器同时越线才停机。这样「莫名其妙停下来」要么不会发生，要么在面板上写清是谁触发的。

**笔记与历史数据共用一套存储**：归档目录一个设置决定三件事 —— 量化历史（sessions / trades / equity / events）、你的交易笔记、你自己写的策略文件。换机器或换目录时一起搬，导出也一起走。

### 数据可信度优先

- 币圈榜剔除了稳定币、封装币（WBTC/WSTETH…）、代币化股票（NVDA/TSLA/SPY…）与杠杆代币（3L/3S、SOXL 系），涨幅榜只取成交额 ≥ 2000 万美元且 |涨跌| ≤ 45% 的标的，避免微盘噪音霸榜；
- 综合指数按时间戳对齐后归一，不会造出假波动；
- 上游失败退回上一份可用快照；东方财富行情簇整段断线时（只断 `push2*`，网站本身还活着），板块、资金流、涨跌幅榜自动切到腾讯 + 新浪的等价源，面板标一行浅灰说明，而不是整屏空掉；
- 涨跌幅榜按符号先过滤再取前 8：普涨日宁可只列两个真跌的，也不拿「跌得最少的」凑数。

---

## 网络与代理

Node 的 `fetch` 不读系统代理，插件自带代理探测：`MARKET_RADAR_PROXY` → `HTTPS_PROXY` → `ALL_PROXY` → `127.0.0.1:7897` / `7890` / `10809`。直连失败时自动改走代理，并在进程内记住该域名的选择；`/market-radar/api/health` 会显示当前代理状态。

- `api.binance.com` 在部分地区返回 451，行情统一走官方镜像 `data-api.binance.vision`。
- `fapi.binance.com`（合约）与 CoinGecko 在受限网络下需要代理。
- 东方财富（`push2.eastmoney.com`）需要 `Referer: https://quote.eastmoney.com/`；新浪（`hq.sinajs.cn`）需要 `Referer: https://finance.sina.com.cn/` 且是 GB18030 编码 —— 这些都在 Host 侧处理好，浏览器侧无感。

更完整的源清单与可用性实测见 [`docs/DATA-SOURCES.md`](docs/DATA-SOURCES.md)。

---

## 目录结构

```
d01-suite/
├── package.json               # 组合包清单：dsh.bundle.patch + dsh.client
├── cordis.patch.yml           # 三行插件：d01-suite（浏览器行）、d01-suite/market-radar、d01-suite/quant
├── host.js                    # 裸行宿主：空插件，只为让 dsh.client 进入图谱
├── client.js                  # 浏览器包（生成物）：两个面板共用一个产物
├── scripts/bundle-client.mjs  # 生成器 + --check
├── icon.svg  locale/{zh,en}.json
├── README.md                  # 本文件
├── README.en.md               # English
├── LICENSE                    # MIT
├── docs/
│   ├── ARCHITECTURE.md        # 两个插件的架构、数据链路、状态机
│   ├── DATA-SOURCES.md        # 数据源清单、鉴权怪癖、可用性实测
│   ├── STRATEGY-AUTHORING.md  # 自定义策略的契约（人看，也给 AI 看）
│   └── images/                # 截图
└── packages/
    ├── market-radar/          # 面板「D-01 行情」，行名 d01-suite/market-radar
    │   ├── index.js           #   Host：路由、缓存、行情聚合、归因
    │   ├── client.js          #   Client 源：侧栏面板与全部图表（手写 SVG）
    │   ├── equity.js          #   美股 TRADIFI 合约 + 主流币永续
    │   ├── macro.js           #   全球资金与事件驱动定调
    │   ├── update.js          #   版本检查与一键更新（Host 侧）
    │   ├── net.js             #   带代理探测的 HTTP 客户端
    │   ├── cordis.patch.yml   #   单独安装这个子目录时用的清单
    │   ├── locale/{zh,en}.json#   插件元信息
    │   └── docs/DETAIL.md     #   产品说明与全部算法
    └── d01-quant/             # 面板「D-01 量化」，行名 d01-suite/quant
        ├── index.js           #   Host：/d01/api/* 路由
        ├── client.js          #   Client 源：量化面板
        ├── net.js
        ├── quant/             #   引擎：阶段、策略、模拟盘、通道、风控、归档
        │   ├── regime.js      #     五态市场阶段
        │   ├── strategies.js  #     七套策略与合成（含权重与门限）
        │   ├── user.js        #     自定义策略目录加载器（热加载、逐文件报错）
        │   ├── library.js     #     策略库读写（开关/权重/模板/保存校验）
        │   ├── notes.js       #     交易笔记（<归档>/notes/*.jsonl）
        │   ├── export.js      #     导出（JSONL + CSV + Markdown）
        │   ├── paper.js       #     模拟盘撮合、盯市、保本与移动止损
        │   ├── engine.js      #     一轮一轮的调度与目标判定（含冻结开新仓）
        │   ├── execution.js   #     执行流水
        │   ├── venue.js       #     币安 USDⓈ-M 通道
        │   ├── venue-okx.js   #     欧易永续通道（含模拟盘）
        │   ├── risk.js        #     风险监控（单项冻结 / 多项停机）
        │   ├── archive.js     #     历史库（sessions / trades / equity / events）
        │   ├── config.js      #     配置与密钥保护（掩码/guardSecrets）
        │   └── ...
        ├── cordis.patch.yml
        ├── locale/{zh,en}.json
        └── docs/DETAIL.md
```

运行时状态放在**用户主目录**下，不在插件目录里：`~/.dsh/d01-quant/state/`（可用环境变量 `D01_STATE_DIR` 改）。里面有 `config.json`（含交易所密钥）、`session.json`、`paper.json`、`execution.json` 与默认的 `archive/`。

> 这一点很重要：插件是装在 DSH profile 的 `node_modules` 里的，而 `remove_bundle` 和面板里的「更新」都会先删掉那个目录再装新版。状态曾经就躺在插件目录里，于是**每次升级都会把密钥、纸面账本、正在跑的这一轮和执行流水一起删掉**（v1.4.1 修）。现在状态跟着用户主目录走，升级与重装都不受影响；第一次运行会自动把旧位置的数据搬过来（迁移完成后写 `.migrated` 标记，只搬一次）。老仓库里的 `packages/d01-quant/quant/state/` 因此只作为迁移来源，不再写入。

插件目录本身只保留代码与 `docs/`，`packages/d01-quant/quant/state/` 仍留在 `.gitignore` 里防误提交。

归档目录（默认是状态目录下的 `archive/`，可在设置里改成任意路径，例如 `D:\dsh-data\d01-archive`）现在有三样东西共用一套位置：

```
<归档目录>/
├── index.json  sessions/  trades/  equity/  events/   # 量化历史数据
├── notes/yyyy-mm.jsonl                                # 交易笔记
├── strategies/*.mjs                                   # 自定义策略（插拔）
└── exports/<时间戳>/                                   # 导出结果
```

---

## 开发

- Host 侧没有构建步骤：改 `packages/*/index.js` 后在 DSH 里重新启用该插件行即可重载；
- 浏览器侧共用一个产物：改 `packages/<pkg>/client.js` → `node scripts/bundle-client.mjs` → 页面由 Client HMR 更新；
- 自检：`node scripts/bundle-client.mjs --check && node --check client.js`；
- 调试接口（只读、匿名）：`/market-radar/api/health`、`/market-radar/api/cn|crypto|equity|macro|update`、`/d01/api/health|snapshot|session|execution|catalog|archive`；
- 发版：改根 `package.json` 的 `version` + 写 `CHANGELOG.md` → 提交 → `git tag vX.Y.Z && git push --tags` → 在 GitHub 上按标签写发布说明（面板的更新提示读的就是默认分支最新提交）；
- 全部接口清单见各包 `docs/DETAIL.md` 的「接口」一节。

---

## 边界与免责

- 行情来自公开接口，**只读**，不读取任何账号、持仓或登录态；行情侧不需要 API key。
- 量化侧的实盘下单需要你自己的交易所密钥，风险与合规责任由使用者承担。
- 归因与预测是规则化的因子加权，不做统计拟合、不含新闻与财报事件；给出的是当下多空力量的相对位置与风控参数，**不是收益承诺，也不构成投资建议**。
- Pre-IPO 类合约（OPENAI / ANTHROPIC / OURA / MOONSHOT）没有公开股票可对照，基差与费率更容易失真。
- 东方财富涨停池只在交易日有当日数据，节假日会返回上一交易日。

## License

[MIT](LICENSE) © 2026 AeolusJack
