# D-01 Cockpit v1.0.70（已被 1.0.71 取代）

> 1.0.71 恢复 live 模式的仓位拨盘；1.0.70 的 dirText/页签级错误隔离全部包含。见 RELEASE-NOTES-v1.0.71.md。

# D-01 Cockpit v1.0.70 — 修复 `dirText is not defined`（决策依据/模型主决策）+ 页签级渲染错误隔离（单页签加载/报错不再拖垮全局）

2026-12-18 · Windows x64 · **1.0.70 取代 1.0.69（1.0.68/1.0.67/1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回）**；包含 1.0.69 全部功能。

## 1. 报错/根因

- 用户复现：量化页签里「全球」数据仍在 loading/转圈时，点了其他页签（决策依据）→ 全局错误「D-01 面板渲染出错，已拦截，不再白屏 / **dirText is not defined**」。
- **根因不是世界数据/加载本身**：
  1. `packages/d01-quant/client.js` 的 `BasisPanel`（决策依据）在 **模型主决策** 分支使用 `dirText(signal.direction)` 显示“模型方向(做多/做空)”，但该 helper **从未定义**（只在 cockpit 的元始页有同名局部函数，作用域不同）。1.0.66 起 fullmarket v2 + model_primary 让 `modelOwned=true`，这个分支才被走到；以前经典策略分支不会触发，所以以前没暴露。世界页 loading 只是巧合（切换页签才渲染 BasisPanel）。
  2. `PanelBoundary` 在 `packages/cockpit/client.js` **只包了整个 D-01 面板**；任何单个 quant 子页签（世界/Basis/演化等）渲染抛错 → 整个 D-01 被“面板渲染出错”替换，页签导航一起消失。所以即使是一个页签的问题，也会影响全局。
- 1.0.70 修复：
  - 定义 `dirText`：`long→做多 / short→做空 / flat→观望 / 其他→原值`；BasisPanel 模型分支正常渲染（实测：`net = 模型方向(做空) × conviction = -0.754`，`模型 ys-macro-fullmarket-20261218-102343 · size -0.403568208 B · modelNet -0.345 · 阈值 0.240 → 做空`）；不再抛 ReferenceError。
  - 新增 quant **页签级 `ViewErrorBoundary`**（`class extends React.Component`，`getDerivedStateFromError`/`componentDidCatch` 记 `[d01-quant] view render failed`）：包住所有 `state.view` 子页签，`key={state.view}`，一页签报错只在该页签区域内显示“`“view”页签渲染出错，已在该页签内拦截；其他页签不受影响。`” + 错误信息 + **重试此页签** + **回到运行台**；顶部页签/刷新/设置/元始导航仍在，切换页签会重置边界。全局 `PanelBoundary` 仍是最后防线（仅 header 等外围出错才用）。
  - 世界数据异步 loading 仍在 `WorldPanel` 自身；切换页签即卸载该页签，不会阻塞/替换其他页签；不再因单页签加载/渲染拖垮全局。
- 实测（1.0.70 / CDP 9275）：量化 → 全球 → 120ms 内快速点 事件→演化→方法→盘面策略→全球→决策依据；结果 `globalError:false, viewError:false, hasBasis:true`，BasisPanel 正常显示模型方向/conviction；截图 `docs/demo/45-basis-model-owned-fixed.png`。
- 回归测试：新增 `tests/quant-view-isolation.test.mjs` 2/2（`dirText` 定义唯一、模型分支使用；`ViewErrorBoundary` 类、按 `state.view` 加 key 包裹、`data-view-error`/`data-view-retry`/`data-view-desk`、页签条在边界之外）；`quant-ui-render` 测试 harness 支持 class 组件实例化（用于渲染 `ViewErrorBoundary` 的 no-error 分支）；全量 **695 tests / 694 pass / 1 fail**（唯一既有 Windows symlink EPERM）；bundle up to date（1,153,953 chars）。

## 2. 当前状态（保持 1.0.69 交易态）

- 安装运行 1.0.70：PID 34752、CDP 9275；**未改交易**：paper、liveEnabled=false、fullmarket v2 `ys-macro-fullmarket-20261218-102343`、control=model_primary、172 标的、timeframe 12h；loop 6420/33888；instruments 172、dataNotes 0。
- paper 6 个空单（SUI/DOT/ETHFI/FARTCOIN/ICP/INJ）保持原状（0.01–0.02U 残留，未重开/加仓）；`trades=0 / opens=6 / positions=6 / partialCloses=36` 稳定；当前仍 risk_frozen 冻结新开；仓位拨盘已保存 auto/0.15（1.0.69，新开仓生效，存量不动）；真实 OKX 5.98U 空仓；未激活 v3/未开双轨/未开自动再训练。
- 1.0.69 的仓位政策（auto 5–30%、手动 5–40%、资金×流动性×胜率、流动性上限0.05%跳过、减仓保留下限）+ 移除重复「训练作业」卡全部包含；v3ft_smoke 仍 smoke 不可接入、v3 无 edge/65% 未达不变。

## 3. 资产 / 测试

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.70.exe` | 116,098,674 | `2CC464377A1C48B8687367ADD689DD3276D38BCD9ADE30739F08F9B2DD024D68` |
| `D-01-Cockpit-Setup-1.0.70.exe.blockmap` | 121,854 | `103DEFE57E4285D18B6BB5ABE7A2B9A5DB6095C932FD1854A685F306731E7F79` |
| `latest.yml` | 356 | `4A351E57059143D4CDAB0CD8611EDBAC73C2C50637552AE2BA332871ACFD2C60` |

latest.yml sha512 `bsg31pRSe5Fq7u6XWpHf95+myzu9Wlrvf3cLQdzfJtqXi9lWiNN//S5K5oQmUg3wrw3Yy2pAt4ysoah0JiPvhg==`，size 116098674，releaseDate `2026-12-18T13:37:39.055Z`；桌面/下载 1.0.70；1.0.69/1.0.68/1.0.67/1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回。
**限制**：`ViewErrorBoundary` 捕获的是**渲染阶段**错误；事件回调/异步 Promise 内抛错仍走各自 catch（世界数据请求已有 loading/error 状态）；本次只验证量化页签切换与 BasisPanel 路径，未对每个子页签逐一注入故障；`dirText` 仅量化 BasisPanel 使用；不保证无其它未触发的未定义变量（后续可继续加静态检查）；v3/dual/auto/真实 live 限制同前。
