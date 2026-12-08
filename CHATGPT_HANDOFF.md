# 给 ChatGPT 的项目交接说明

> 直接把本文件贴给 ChatGPT，或让它读取本文件。它是一个自包含的项目上下文 + 当前任务清单。

## 0. 给 ChatGPT 的起始指令（可直接粘贴）

你接手的是一个已经运行中的个人量化驾驶舱项目，不是从零开始的新项目。

请遵守：

1. 先读本文件、`README.md`、`ARCHITECTURE.md`、`docs/CORE-DESIGN.md`，不要重新设计一套系统。
2. 先跑 `npm test`，再改代码；改完后必须跑全量测试。
3. 不要删除或重写已有的记忆、事件、订单、训练和实盘逻辑来“简化”。
4. 不要把 `~/.dsh/d01-quant` 上传、打印或提交到 Git；里面可能有账户标识、密钥和真实交易记录。
5. 不要用模拟数据冒充真实 CVD、ETF、OI、清算数据；没有数据源就明确写“未知/不可用”。
6. 所有实盘相关改动默认保守：无法确认成交、对账不一致、订单状态未知时，宁可暂停开仓。
7. 所有中文界面文案保持现有风格；不要改成另一套视觉体系。
8. 当前最重要的不是加功能，而是完成订单状态机、真实数据口径和性能收口。

## 1. 项目定位

D-01 Cockpit 是一个个人使用的量化驾驶舱，运行形态有两套：

- DeepSeek Harness 插件：`packages/d01-quant` + `packages/cockpit`
- 独立 macOS 应用：`apps/desktop`（Electron + React + 复用同一套插件服务端）

它不是公开商业产品，不追求多租户、云服务或交易所托管。核心目标是：

- 记录每次盘面判断、策略贡献、执行和复盘；
- 让经验可验证、可追溯，而不是只展示一个收益率；
- 实盘下单前有明确闸门，出错时宁可不开仓；
- 能从小资金逐步验证策略，而不是一上来追求高频。

公开仓库：
https://github.com/AeolusJack/d01-cockpit-quant

分支：`private-evolution`

当前版本：**3.6.4**，桌面应用 **1.0.17**，测试 **264/264** 通过。

## 2. 本地位置

```text
源码：/Users/apple/Documents/d01-suite-private
桌面源码：/Users/apple/Documents/d01-suite-private/apps/desktop
已安装应用：/Applications/D-01 Cockpit.app
安装包：/Users/apple/Downloads/D-01 Cockpit-1.0.17-universal.dmg
运行数据：~/.dsh/d01-quant
```

运行数据绝对不要提交到公开仓库。它包含：

- `state/memory.db`：记忆与决策事件
- `state/config.json`：策略、交易、模型配置
- `state/autotrain.json`：训练状态
- `state/orders.json`：实盘订单账本
- `state/session.json`：运行会话
- `state/archive/`：笔记、策略、复盘
- `state/broker/`：交易所凭据相关文件

换机器时用私有方式迁移，不要通过 GitHub。

## 3. 快速运行与验证

```bash
cd /Users/apple/Documents/d01-suite-private
npm install
npm run check          # 构建并检查根 client.js
npm test               # 264 个测试
npm start              # 在 DSH 中开发
```

桌面应用：

```bash
cd /Users/apple/Documents/d01-suite-private/apps/desktop
npm install
npm start              # 开发模式（需要先有 electron）
node build.mjs         # 构建 shell + runtime
npm run package        # 生成 dist/D-01 Cockpit-darwin-universal
```

打 DMG：

```bash
# 先 package，再把 app 拖入临时目录，用 hdiutil 生成
```

当前本机已安装 `/Applications/D-01 Cockpit.app` 是 1.0.17。

## 4. 架构地图

### 4.1 DSH 插件入口

- `packages/d01-quant/index.js`
  - 注册所有 `/d01/api/*` 路由；
  - 启动 runtime lock、session、消息、世界模型等。
- `packages/d01-quant/client.js`
  - 整个面板 UI（很大，约 6k 行）；
  - 运行台、决策依据、全球、事件、轨迹、经验云、辅助开仓、A股筛选、方法、交易笔记、策略库、历史库、盘面策略、演化、设置。
- `packages/cockpit/client.js`
  - DSH 外壳、顶栏、`¥$` 入口、设置弹窗、全屏 Cockpit 容器。

### 4.2 交易主链路

- `packages/d01-quant/quant/engine.js`
  - 生成 snapshot；
  - 计算世界分、策略合成、组合风险、闸门；
  - 执行纸面/实盘开平仓；
  - 调用记忆、审计、训练、消息。
- `packages/d01-quant/quant/paper.js`
  - 纸面账本；
  - 开仓/平仓/止损/止盈/资金费。
- `packages/d01-quant/quant/risk.js`
  - 单笔风险、组合风险、相关性/集中度。
- `packages/d01-quant/quant/execution.js`
  - 订单账本 `orders.json`；
  - `recordOrder` / `updateOrder` / `pendingOrders` / `recoverStaleOrders`。
- `packages/d01-quant/quant/reconcile.js`
  - 实盘持仓对账。
- `packages/d01-quant/quant/venue.js` / `venue-okx.js`
  - Binance / OKX 合约接口。

### 4.3 世界模型与策略

- `quant/world/index.js`：全球行情、风险偏好、流动性、宽度、outlook、世界分。
- `quant/world/events.js`：事件、确认、事件偏置。
- `quant/world/scenarios.js`：世界剧本、自动确认、张力。
- `quant/world/flow.js`：资金流、ETF、稳定币、资金费、OI 证据。
- `quant/world/strategies.js`（或同目录策略模块）：策略候选/权重。
- `quant/world/strategy-evolve.js`：Champion–Challenger、候选、样本外验证。
- `quant/world/news.js` / `blockbeats.js`：新闻源。
- `quant/world/brain.js`：经验云/脉络。
- `quant/world/ashare.js`：A 股筛选。

### 4.4 记忆与演化

- `quant/memory/store.js`：SQLite / 事件表。
- `quant/memory/capture.js`：捕获决策与盘面。
- `quant/memory/query.js`：查询、时间长河、统计。
- `quant/memory/audit.js`：数据审计。
- `quant/memory/core.js`：核心资产闸门、质量检查。
- `quant/memory/contract.js`：契约字段与审计。
- `quant/memory/growth.js`：九级成长度 + 证据/验证双维。
- `quant/memory/experiences.js`：经验验证、反事实。
- `quant/memory/lineage.js`：血缘。
- `quant/knowledge.js`：六类知识核心只读索引。

### 4.5 桌面应用

- `apps/desktop/server/server.mjs`：独立 HTTP Host，复用 DSH 插件服务端。
- `apps/desktop/shell/`：React shell、DeepSeek 风格标题栏、加载根 client。
- `apps/desktop/electron/main.cjs`：Electron 窗口、启动/关闭 server。
- `apps/desktop/build.mjs`：构建 shell + 复制 runtime 包。
- 应用默认进入全宽量化，不再依赖市场插件路由。

## 5. 当前已实现的关键行为

### 实盘与风险

- 实盘开仓前检查：行情质量、核心闸门、世界闸门、组合风险、实盘对账、订单恢复闸门。
- 订单账本状态：`intent → sent → acked → filled/rejected/unknown`。
- 部分成交不再当作全成交：标记 `unknown`，暂停新开仓，等待对账。
- 启动时扫描超过 10 分钟的 `sent/acked` 订单，标记 `unknown` 并阻止新开仓。
- 实盘账户默认使用交易所实际权益；小账户（<100U）最小名义额放宽到 0.5U。
- 实盘页签以 `execution.venue` / 当前 venue 为准，不再被旧 snapshot 缓存带偏。

### 训练

- 自动训练是纸面模拟，不是实盘。
- 停止训练时清空 `state.openPositions`；训练页只在训练盘运行中显示训练持仓。
- 停止后训练页显示真实纸面/实盘账本，不显示历史缓存。
- 训练目标、周期、最大笔数在启动时写入 session goals。

### 演化

- 成长度：九级 + 记录与证据/验证与修正双维。
- 经验云：六类知识核心只读页签；图谱/时间河/审计分阶段加载。
- 策略演化：Champion–Challenger，20 笔生成候选，50 笔且 30% 样本外才自动晋级。
- 反事实：从原决策 K 线开始，窗口截止决策后 N 天，不使用未来 K 线。
- 回测：支持起始 bar、资金费假设。

### UI

- 待确认按钮直接弹出收件箱弹窗。
- 演化页先渲染指标/成长/核心/知识，图谱/时间河/审计后台加载。
- 设置弹窗支持专业/极简/自定义顶部与内部菜单。

## 6. 当前任务清单（按优先级）

### P0：正确性

1. **完整订单状态机**
   - `partially_filled` 的数量要落账，而不是只标 unknown；
   - 启动时按交易所订单/成交回放账本；
   - `rejected/canceled/expired` 后释放冻结/名义额；
   - 平仓部分成交时保留剩余仓位，不要整笔清掉。

2. **真实成交与账本一致性**
   - 用交易所 fills 作为唯一真相；
   - 订单账本、纸面账本、实盘持仓三者可核对；
   - 盘中断网/重启后的状态可恢复。

3. **实盘验收**
   - 在 5.64U 账户上只做最小额测试；
   - 开仓、止损、止盈、手动平仓、断网恢复各跑一遍；
   - 记录每笔交易所订单 ID 与本地 clientOrderId。

### P1：研究口径

4. **战略预测独立化**
   - 1–3 个月与 6–12 个月用不同特征、不同校准；
   - 不要都从同一个 worldScore 派生；
   - 估值/政策缺失时明确显示“未知”，不要补 0。

5. **真实资金数据**
   - 接入真实 CVD、ETF 净流、OI、基差、清算；
   - 现有 `flow.js` 的成交额加权只是代理，必须保留 observed/inferred 标识；
   - 无数据源时显示不可用。

6. **相关性风险**
   - 风险内核按相关性/同因子暴露扣减预算；
   - 避免“多标的但同一风险”。

### P2：结构与体验

7. **六类记忆独立存储**
   - 现在 `knowledge.js` 只是只读索引；
   - 目标：事实/认知/情景/程序/错误/演化独立表或独立文件；
   - 保留旧数据迁移脚本与回滚。

8. **大文件拆分**
   - `packages/d01-quant/client.js`、`index.js`、`quant/engine.js` 太大；
   - 按视图/路由/引擎阶段拆分，保持现有行为与测试。

9. **工程收口**
   - HTTP API 鉴权（目前仅监听 localhost）；
   - 跨平台 CI（macOS/Windows/Linux）；
   - 桌面应用签名/公证（当前 ad-hoc）。

## 7. 已知坑

- Git 全局代理不要写死 `127.0.0.1:7897`；本机曾因代理停止导致 push 假失败。需要时用命令行临时代理。
- 应用和 DSH 插件共用 `~/.dsh/d01-quant`；同时运行会争 runtime lock，后启动者只读。
- 应用打包时 `runtime/` 会复制包；改完 `packages/d01-quant` 必须重新 `node build.mjs` 再 package。
- `dist/`、`runtime/`、`electron-zip/`、`node_modules/` 不进 Git。
- 不要直接编辑 `state/*.json` 作为“修复”；优先改代码并写迁移。
- 不要把 `state/`、`broker/`、API key 贴到聊天或 issue。

## 8. 验收标准

任何改动至少满足：

```bash
npm run check
npm test     # 264+，不能减少
```

桌面改动还要：

```bash
cd apps/desktop
node build.mjs
# 启动应用，确认窗口能开、D01 面板不白屏
```

实盘改动额外要求：

- 先纸面验证；
- 再用最小额实盘；
- 有订单 ID、成交回报、对账结果；
- 失败时能回到只读/暂停开仓。
