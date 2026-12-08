# D-01 Cockpit 交接说明

这个文件给下一位开发者/Agent 用。仓库本身是标准 Node.js + Electron 工程，不依赖 DeepSeek Harness 运行。

## 本地位置

- 源码：`/Users/apple/Documents/d01-suite-private`
- 桌面应用源码：`/Users/apple/Documents/d01-suite-private/apps/desktop`
- 已安装应用：`/Applications/D-01 Cockpit.app`
- 安装包：`/Users/apple/Downloads/D-01 Cockpit-1.0.17-universal.dmg`
- 运行数据（不在仓库）：`~/.dsh/d01-quant/`

公开仓库：
https://github.com/AeolusJack/d01-cockpit-quant

当前版本：3.6.4 / 桌面 1.0.17。

## 快速验证

```bash
cd /Users/apple/Documents/d01-suite-private
npm install
npm test              # 264 个测试
npm run check         # bundle 语法/一致性
npm start             # DSH 插件开发入口
```

桌面应用：

```bash
cd apps/desktop
npm install
npm start
node build.mjs
npm run package       # 生成 dist/D-01 Cockpit-darwin-universal
```

## 运行数据

`~/.dsh/d01-quant/state/` 里有：

- `memory.db`、`config.json`、`runtime.lock`
- `autotrain.json`、`orders.json`、`session.json`
- `archive/`（笔记、策略、报告）
- `broker/`（交易所凭据相关文件）

**不要把这个目录提交到公开仓库。** 里面可能有账户标识、密钥或交易记录。换机器时用私有方式迁移。

## 当前重要行为

- 自动训练停止后训练持仓必须为 0；停止时清 `openPositions`。
- 实盘订单先写账本再发单；部分成交不当全成交；未确认订单会暂停新开仓。
- 实盘默认使用交易所实际权益；小账户最小名义额会放宽到 0.5U。
- OKX 可走 `127.0.0.1:7897` 代理（如果本机代理开启）；Git 的旧代理配置已删除。
- 演化页两阶段加载；待确认按钮直接打开收件箱弹窗。

## 主要文件

- `packages/d01-quant/client.js`：面板 UI（较大，后续优先拆分）
- `packages/d01-quant/index.js`：插件路由
- `packages/d01-quant/quant/engine.js`：快照、实盘执行、风险闸门
- `packages/d01-quant/quant/execution.js`：订单账本
- `packages/d01-quant/quant/memory/`：记忆、审计、成长
- `packages/d01-quant/quant/world/`：世界模型、事件、情景、策略演化
- `packages/cockpit/client.js`：DSH 外壳/顶栏
- `packages/market-radar/`：行情数据源

## ChatGPT 接管方式

ChatGPT 网页版不能直接读取这台 Mac 的路径；需要以下之一：

1. ChatGPT 桌面版/Codex 具备本地文件访问权限，打开 `/Users/apple/Documents/d01-suite-private`；
2. 先把仓库 clone 到它可访问的机器，再单独以安全方式提供 `~/.dsh/d01-quant/state`；
3. 由你贴出具体文件内容，让它只做代码修改建议。

只给 GitHub 仓库不包含真实交易数据、账户配置和历史记忆。

## 未完成项

- 完整订单状态机（部分成交数量落账、启动按交易所成交回放）
- 战略 1–3 月 / 6–12 月独立预测
- 真实 CVD / ETF 净流 / OI / 清算数据
- 六类记忆独立存储
- 大文件拆分、HTTP 鉴权、Windows/Linux 实机 CI
