# D-01 · 行情与量化驾驶舱

> DeepSeek Harness 插件套件 —— **一台装好：读懂今天、按纪律执行、让 AI 接管。**

![A股看板](docs/images/market-radar-cn.png)

**D-01** 把「看盘」和「做盘」装进一个可拖分的双屏驾驶舱，再配一个能接管旋钮的 AI。

- **行情看板**负责读盘 —— A股 / 币圈 / 合约三页签，板块强弱、龙头、资金、情绪、归因，三秒判断盘面；
- **量化引擎**负责执行 —— 先声明「赚多少收工、亏多少收工、跑多久、最多几笔」，到点自动停机、自动复盘；
- **盘面大脑**负责审时度势 —— 只拧旋钮、不动仓位，允许它说「没有优势」；
- **MCP 控制面**负责对外 —— 26 个工具，让外部 AI 能看盘、提议、跑回测、执行纸面决策，但**必须人类批准**。

全部本地运行、纯 Node 标准库、**零第三方依赖、零构建步骤**，密钥与数据不出本机。

---

## 一次安装，四个身份

| 身份 | 是什么 | 一句话卖点 |
| --- | --- | --- |
| 🎛 **驾驶舱** | 行情 + 量化双屏合一，可拖分屏、可切换、可单屏 | 一屏看、一屏做，布局记住了 |
| 📈 **D-01 行情** | A股 / 币圈 / 合约三页签看板 | 板块强弱、龙头、资金、情绪、归因 |
| ⚔️ **D-01 量化** | 目标驱动的合约执行面板 | 止盈止损周期自声明，到点自动停机 + 复盘 |
| 🤖 **AI 接管** | 26 工具 MCP + 控制租约 | 外部 AI 看盘、提议、跑纸面决策 —— 人类批准才生效 |

---

## 为什么是 D-01

**① 双屏驾驶舱（v2.0.0）** —— 行情 60% + 量化 40%，中缝可拖（28%–72%），顶部实时显示**运行胶囊**（本轮状态 + 权益）与**数据新鲜度**（陈旧源计数）；窄屏自动上下分屏，布局按设备持久化。信号条把当前真实开仓信号（▲/▼ + 信念度）直接顶在行情图上方，盘面与决策不再隔着一层。

**② AI 盘面大脑** —— 只在量化跑起来后被动触发，每 N 分钟读一次盘面，回答「现在这个位置，我的优势还剩多少，该不该继续按原参数打」。它只拧四个旋钮（开仓门槛、暂停开新仓、移动止损松紧、单标的净分微调），**碰不到仓位、杠杆、交易所设置**。每次判断落盘可审计，保留最近 200 份。

**③ AI 可接管（MCP 26 工具）** —— 一个 stdio MCP 服务器把量化引擎的读面 + 控制面暴露给外部 AI（Claude Code / DeepSeek Harness 等）。控制租约走 `native → 待批准 → 活跃 → 暂停` 状态机，**人类批准才生效**；决策提交经确定性风险门，`live` 环境一律拒绝，模型自报的信心永远换不来风险额度。

**④ 纪律执行** —— 一轮量化先声明四条边界，到点自动停机并写复盘 + 下一轮建议。停止横幅直接写出**是哪条边界触发的**，风险监控只在「多个坏信号同时出现」时才停机（单项越线改为冻结开新仓 45 分钟）。

**⑤ 移动止损自己走** —— 浮盈到 1R 抬到成本价（保本），到 1.6R 之后按 0.8R 跟随，被扫就认、理由写进流水 —— 用「少赚」换「不坐电梯」。

**⑥ 插拔式策略库** —— 内置 7 条 + 你的任意条 `.mjs`，开关 / 权重热更新不用重启，保存即时加载校验、语法错当场回滚，单文件失败不连坐其它规则。

**⑦ 研究实验室** —— 正向 / 反向影子对比回测（一次取数双跑，验证「反转这套规则还赚不赚」）、参数扫描（threshold 逐值出统计表），回放与实盘共用同一份规则、费用与移动止损。

**⑧ 真实成本** —— 每笔平仓记录往返手续费、滑点、资金费的定点分解，权益曲线不再「看着赚、实际被费用吃掉」。

**⑨ 数据可信度优先** —— 币圈 `Binance → OKX → Gate` 三级兜底、每源独立熔断器、断线回放上次快照并标 `stale`；涨跌幅榜过滤微盘噪音，普涨日宁可不列也不拿「跌最少的」凑数。

**⑩ 本地优先 + 零依赖** —— 纯 Node 标准库、手写 SVG 图表；密钥只存本机 `~/.dsh/d01-quant/state/config.json`（面板只显示掩码）；笔记 / 策略 / 历史一个归档目录、可导出导入。

---

## 能力矩阵

| 工作包 | 状态 | 说明 |
| --- | --- | --- |
| 行情看板 | ✅ | A股（板块/龙头/资金/情绪/涨停梯队）、币圈（K线/恐慌贪婪/市值榜/异动）、合约（综合指数/费率/基差/多空比） |
| 量化执行 | ✅ | 目标/止盈止损/移动止损/风险监控/自动停机+复盘/极端模式/成交通知 |
| 双屏驾驶舱 | ✅ | 可拖分屏 + 视图切换 + 运行胶囊 + 数据新鲜度 + 信号条 + 布局持久化 + 窄屏自适应 + 社区入口 |
| AI 盘面大脑 | ✅ | 四类证据（钱/筹码/时局/自己）+ 可审计判断 + 旋钮白名单 + token 预算 |
| 研究实验室 | ✅ | 回放同口径、正向/反向影子对比、参数扫描 |
| 导入导出 | ✅ | `d01-suite-export` 整包（含大脑判断 + 策略源码），公式注入/符号链接/压缩炸弹防护 |
| 数据可信度 | ✅ | 多源兜底、每源熔断、陈旧检测、runtime 单写者锁（崩溃恢复） |
| MCP 控制面 | ✅ | 26 工具（读面 + 回测/扫描 + 控制租约 + 提交/读取决策 + 任务/作业 + 风险护栏） |
| Agent 接管 | ✅ | 租约状态机 + SQLite 持久层（10 表 WAL）+ 网页面板人工批准 |
| 策略变换 | ✅ | 正向 / 反向（`transform_mode`）接入引擎与回放 |
| 成本引擎 | ✅ | 定点 PnL 报告 + 纸面逐笔 `costs` 审计字段 |
| 持仓生命周期 | 🔶 | 状态机 + 退出仲裁已就绪，接引擎待定 |

> 完整进展、验收矩阵与提交历史见 [`docs/PROGRESS.md`](docs/PROGRESS.md) 与 [`docs/SPEC-GAPS.md`](docs/SPEC-GAPS.md)。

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

装完左侧栏出现 **D-01 驾驶舱**、**D-01 行情** 与 **D-01 量化** 三个入口，各行插件可以分别启用 / 停用。

### 装完自检（30 秒）

1. 左侧栏是否同时有 **D-01 驾驶舱 / D-01 行情 / D-01 量化**；
2. 点开 **D-01 驾驶舱**，应看到行情 + 量化双屏，顶部有运行胶囊与数据新鲜度，可拖中缝、可切「行情 / 量化 / 研究 / 智能体」；
3. 右上角版本徽标显示 `v2.0.0`，点一下能看是否落后。

只要第 1 步不成立，就是客户端条目没挂上。最常见原因是同机器上还装着一份旧单包版本（如 `@local/d01-quant` / `@local/market-radar`）：本包已做三层防御——locale 命名空间改为 bundle 作用域、注册失败不中断挂载、`priority: -1` 抢占槽位——所以即使有残留也会显示；彻底干净请在插件管理器移除旧单包并重启 DSH。

> 只想装其中一个时，用 git 子目录 spec：`git+https://github.com/AeolusJack/d01-suite.git#path:/packages/market-radar`（量化换成 `packages/d01-quant`）。

### 方式二：本地目录（改代码用这个）

插件管理器 → 添加插件 → 选择本仓库根目录。DSH 以**链接**方式安装本地目录，改完源码不需要重装。

### 三个插件行，一份浏览器包

`cordis.patch.yml` 插入三行，缺一不可：`d01-suite`（挂 `host.js`，让 `dsh.client` 进入浏览器图谱）、`d01-suite/market-radar`（行情 Host `/market-radar/api/*`）、`d01-suite/quant`（量化 Host `/d01/api/*`）。浏览器包由 `packages/{market-radar,d01-quant,cockpit}/client.js` 生成根目录 `client.js`：

```bash
node scripts/bundle-client.mjs          # 生成根目录 client.js
node scripts/bundle-client.mjs --check  # 检查提交的 client.js 是否过期
```

**不要直接改根目录 `client.js`**。

### 环境要求

- DSH 1.x（Web GUI），Node 18+（MCP 控制面工具需 Node ≥ 22.5，因依赖 `node:sqlite`）；
- 无需 `pnpm install`：两个包都没有 npm 依赖；
- 若所在网络访问不到币安 / 东财 / 新浪，需要本机代理（见「网络与代理」）。

---

## 版本与更新

- 版本号写在仓库根 `package.json` 的 `version`，发布时打 `vX.Y.Z` 标签；历史见 [CHANGELOG.md](CHANGELOG.md)。
- 面板右上角徽标读取：本机安装版本、GitHub 默认分支最新提交、该提交的 `package.json` 版本。落后时出现 **更新** 按钮。
- 点 **更新** 走 DSH 插件管理器的 `updateBundle`，与插件管理器手动更新同一条路径。第一次更新会自动把安装从「跟随分支」钉到具体 commit，之后每次都是快速路径。
- 想回退：把 spec 钉到那个 commit 即可，如 `git+https://github.com/AeolusJack/d01-suite.git#<完整 40 位 commit>`。
- 三种安装形态：**GitHub 安装**（可一键更新）、**本地目录安装**（改动直接生效）、**只装单面板**（无版本徽标）。

---

## 首次使用

### D-01 驾驶舱

顶部五个视图：**驾驶舱**（双屏合一）、**行情**、**量化**、**研究**、**智能体**。

- **驾驶舱**：左行情右量化，拖中缝调比例，顶栏实时显示本轮状态（`运行中 · 权益 X U`）与数据新鲜度（`N 个源陈旧`）；信号条把当前有效开仓信号顶在图上。
- **研究**：选标的 → 一次取数跑**正向 / 反向**两遍回测，并排对比笔数、净盈亏、胜率、回撤、盈亏比 —— 验证「反转这套规则还成不成立」。
- **智能体**：看控制权状态（`native / 待批准 / 活跃 / 暂停`）、批准或拒绝外部 AI 的接管请求、查审计日志。

### D-01 行情

顶部三页签 **A股 / 币圈 / 合约**，切页才拉数据，每 30 秒自动刷新、页面隐藏时暂停。

- A股：指数卡片、板块热力（格子里是龙头）、涨跌分布、主力资金、涨幅/净流入榜、涨停梯队、领涨概念、涨跌归因。
- 币圈：主流币卡片、K 线（15m/1h/4h/1d）、恐慌贪婪与市值结构、市场广度、市值榜 TOP 20、三榜、归因。
- 合约：14 只美股合约等权综合指数（对 SPY 基准）、大盘展望、板块强弱、全市场合约行情（含资金费率年化）、实时异动监测、单标的走势预测（入场/止损/目标/盈亏比/每万 U 手数）、全球资金与事件。

### D-01 量化

1. **设置 → 交易所密钥** 填欧易或币安 API Key/Secret（欧易还要 Passphrase），点测试连接；
2. 选 **模拟盘 / 实盘**（实盘无密钥时是影子模式）；
3. 设定 **止盈 % / 止损 % / 周期 h / 最多笔数**，点 **启动**；
4. 运行中面板显示权益、距止盈/止损进度、持仓盯市、阶段与信号、执行流水（已平仓 / 已开仓分栏，口径见鼠标悬停）；
5. 到点自动停机并写复盘，也可手动停止（两步确认）。停止横幅写出**是哪条边界触发的**。

**这一轮在用什么规则，面板上看得到**：每个标的行能展开 `trend 0.60 · breakout 0.75 · funding 0.55` —— 当前 tick 真正参与投票的规则与有效权重；复盘单独列出「真正在投票的是哪几条」。

**止损自己往上走**（默认开启）：浮盈 1R 保本、1.6R 后 0.8R 跟随，可在 `exitPolicy.trail` 关或改倍数。

其它能力（笔记库、策略库、启动前 AI 复盘、盘面大脑、本金与仓位、按历史习惯默认参数、成交通知、极端模式、导出导入）见 [CHANGELOG.md](CHANGELOG.md) 逐版本说明。

### MCP（AI 接管）

启动 stdio 服务器：

```bash
node packages/d01-quant/mcp/server.js
```

工具暴露为 `mcp__d01-quant__<tool>`。26 个工具分四类：**读面**（能力/状态/快照/历史/大脑报告/策略/组合/风险护栏/上下文/事件）、**纯计算**（回测/参数扫描/信号变换/成本估算）、**控制面**（请求/续期/释放接管、提交大脑报告、提交/读取决策、认领/查询任务、查询/取消作业）、**研究笔记**。安全边界见 [`packages/d01-quant/mcp/README.md`](packages/d01-quant/mcp/README.md)。

---

## 设计要点

### 看板：按「读盘顺序」排布，而不是按数据源

板块强弱 → 龙头位置 → 资金方向 → 情绪水位 → 归因句子。所有区块共用一套视觉语言（涨红跌绿、板块热力、横向资金条、手写 SVG）。

### 归因是真的算出来的

多空倾向分是加权截断值（−100…100），每个数字出自同一份快照，图与解释不会打架。公式见 [`packages/market-radar/docs/DETAIL.md`](packages/market-radar/docs/DETAIL.md)。

### 量化：把「什么时候必须关机」写进产品

一轮量化先声明四条边界，到点自动停机并写复盘。停止那一刻按最新行情给未平仓位盯市。风险监控只在「多个坏信号同时出现」时才停机（v1.3.0 起），单项越线冻结开新仓 45 分钟。

### 数据可信度优先

- 币圈榜剔除稳定币/封装币/代币化股票/杠杆代币，涨幅榜只取成交额 ≥ 2000 万美元且 |涨跌| ≤ 45%；
- 综合指数按时间戳对齐后归一，不造假波动；
- 上游失败回上一份可用快照；东财行情簇断线自动切腾讯 + 新浪等价源；
- 每源独立熔断器：连续失败 5 次熔断 60 秒，cooldown 后半开探测。

---

## 网络与代理

Node `fetch` 不读系统代理，插件自带探测：`MARKET_RADAR_PROXY` → `HTTPS_PROXY` → `ALL_PROXY` → `127.0.0.1:7897 / 7890 / 10809`。直连失败自动改走代理并记住选择；`/market-radar/api/health` 显示代理状态。

- `api.binance.com` 部分地区 451，行情统一走 `data-api.binance.vision`；
- **没有代理也能用**（v1.6.0）：先代理后永远再试直连，失败信息同时带两条链路错误；
- **上游短暂挂掉不白屏**：成功后落盘缓存（6 小时），失败回 `200 + stale` 并标注年龄；
- 东财需 `Referer`、新浪需 `Referer` + GB18030 —— Host 侧已处理。

完整源清单见 [`docs/DATA-SOURCES.md`](docs/DATA-SOURCES.md)。

---

## 目录结构

```
d01-suite/
├── package.json               # 组合包清单：dsh.bundle.patch + dsh.client
├── cordis.patch.yml           # 三行插件：d01-suite / market-radar / quant
├── host.js                    # 裸行宿主：让 dsh.client 进入浏览器图谱
├── client.js                  # 浏览器包（生成物）
├── scripts/bundle-client.mjs  # 生成器 + --check
├── icon.svg  locale/{zh,en}.json
├── README.md / README.en.md / CHANGELOG.md / LICENSE
├── compatibility-matrix.json  # DSH/Node/上游 commit 兼容矩阵（spec 28.4）
├── docs/                      # ARCHITECTURE / DATA-SOURCES / STRATEGY-AUTHORING / PROGRESS / SPEC-GAPS
├── tests/                     # 161 项回归测试（stop/导入导出/变换/生命周期/成本/锁/MCP/控制/熔断/…）
└── packages/
    ├── cockpit/               # 驾驶舱 Client 源（双屏 + 信号条 + 研究 + 智能体页）
    ├── market-radar/          # 面板「D-01 行情」
    │   ├── index.js           #   Host：路由/缓存/聚合/归因/熔断
    │   ├── source-state.js    #   每源熔断器（spec 15.4）
    │   ├── equity.js / macro.js / update.js / net.js
    │   └── client.js          #   Client 源
    └── d01-quant/             # 面板「D-01 量化」
        ├── index.js           #   Host：/d01/api/* 路由
        ├── client.js          #   Client 源
        ├── mcp/               #   MCP stdio 服务器（26 工具）+ tools.js + server.js
        └── quant/             #   引擎模块
            ├── engine.js / paper.js / risk.js / execution.js / archive.js
            ├── session.js / config.js / paths.js / runtime-lock.js
            ├── strategies.js / user.js / library.js / notes.js / export.js / importer.js
            ├── backtest.js / signal-transform.js / lifecycle.js / cost.js
            ├── control.js / agent-db.js / agent-control.js / dataset.js / providers.js
            └── venue.js / venue-okx.js / llm.js / context.js / ...
```

运行时状态在**用户主目录** `~/.dsh/d01-quant/state/`（可用 `D01_STATE_DIR` 改），不在插件目录里 —— 升级/重装不丢密钥、纸面账本、正在跑的一轮与执行流水。归档目录（默认状态目录下 `archive/`）统一承载历史数据、笔记、策略源码与导出结果。

---

## 开发

- Host 侧无构建：改 `packages/*/index.js` 后重载插件行；
- 浏览器侧共用一个产物：改 `packages/<pkg>/client.js` → `node scripts/bundle-client.mjs` → Client HMR 更新；
- 自检：`npm run check`（bundle --check + node --check ×4）+ `npm test`（161 项）；
- 调试接口（只读、匿名）：`/market-radar/api/health|caps`、`/d01/api/health|snapshot|session|execution|catalog|archive|caps`；
- 发版：改根 `package.json` `version` + 写 `CHANGELOG.md` → 提交 → `git tag vX.Y.Z && git push --tags` → GitHub 按标签写发布说明。

---

## 边界与免责

- 行情来自公开接口，**只读**，不读取任何账号/持仓/登录态；行情侧不需要 API key。
- 量化侧实盘下单需要你自己的交易所密钥，风险与合规责任由使用者承担；密钥只需合约交易权限，**不要开提现**。
- 归因与预测是规则化因子加权，不做统计拟合、不含新闻财报；给出的是当下多空力量的相对位置与风控参数，**不是收益承诺，也不构成投资建议**。
- Pre-IPO 合约（OPENAI/ANTHROPIC/OURA/MOONSHOT）无公开股票对照，基差与费率更易失真。
- 东财涨停池只在交易日有当日数据，节假日返回上一交易日。

## License

[MIT](LICENSE) © 2026 AeolusJack
