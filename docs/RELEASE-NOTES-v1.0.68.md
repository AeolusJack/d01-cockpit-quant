# D-01 Cockpit v1.0.68（已被 1.0.69 取代）

> 1.0.69 增加单标的仓位拨盘/减仓保护并移除重复训练作业卡；1.0.68 的持仓明细修复包含。见 RELEASE-NOTES-v1.0.69.md。

# D-01 Cockpit v1.0.68 — 持仓明细修复（现价/开仓价/浮动盈亏/杠杆/保证金）+ v3 模型选择说明

2026-12-18 · Windows x64 · **1.0.68 取代 1.0.67（1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回）**；包含 1.0.67 全部修复。

## 1. 为什么之前看不到已持仓标的的现价/开仓价/盈亏/杠杆

- 根因：`AccountCard` 里
  `const open = livePositions ?? stats.book?.positions ?? stats.openPositions ?? []`
  而 `livePositions` 在 paper 模式下被初始化为 `[]`（不是 null），`??` 永远选到空数组 → paper 的 **6 笔持仓明细整段不渲染**；`RunCard` 也只用 `stats.openPositions`（实际纸面持仓在 `stats.book.positions`），所以只看到“持仓 6”计数，没有明细。
- 1.0.68：
  - `bookPositions = stats.book?.positions ?? stats.openPositions ?? []`；paper 模式 `open = bookPositions`；`RunCard` 的 `openPositions` 同样读 `bookPositions`；live 仍优先交易所真实持仓。
  - 账户「当前持仓」表重新显示，并按内容重排为：**标的 / 方向 / 数量 / 杠杆 / 保证金 / 开仓价 / 现价 / 浮动盈亏（金额 + 百分比）/ 止损 / 止盈 / 操作**。
  - 止损/止盈只显示价格（百分比在 hover title，避免列被截断）；市值与强平价从该窄表移除（仍保留在 book/planExplain 与强平风险数据中），确保 **开仓价/现价/浮动盈亏/杠杆/保证金** 在 750px 宽卡片内可见、不横向滚走。
  - 实盘交易所持仓表也补了 **杠杆 / 保证金 / 盈亏% / 强平价**（交易所字段优先，缺失用同 key 的 D-01 book 补）。
  - 实测截图 `docs/demo/43-positions-table.png`：6 笔 paper 空单（SUI/DOT/ETHFI/FARTCOIN/ICP/INJ）逐行显示 10x、保证金、开仓价、现价、浮动盈亏 `+0.00 (+0%)` 等；上方“已平仓 0 / 40、已开仓 6、持仓 6”与“风险部分减仓 31 次（不计入已平仓）”一致；累计已实现 0.00、浮动盈亏 0.00、全止损风险 0.19（1.67% 保证金占用）。
  - 注意：当前 paper 单笔名义仅 0.01–0.02U（部分减仓后很小），浮动盈亏四舍五入显示 0.00；价格/数量真实按 book 的 `price/entry/unrealised` 实时刷新（tick ~2.7s，UI 5s 轮询）。真实账户（live）表另显示 OKX 真实持仓；当前真实账户空仓。
- 测试：D-01 全量 **688 tests / 687 pass / 1 fail**（唯一既有 Windows symlink EPERM）；UI 65/65；bundle up to date（1,146,816 chars）。

## 2. `ys-macro-v3ft_smoke-20261218-121932` 是什么、是不是最新最全

详见新增 [V3-MODEL-CHOICE.md](V3-MODEL-CHOICE.md)。摘要：

- 它是**时间上最新的文件**，但只是 **v3_all 的 warm-start smoke 续训**（1 seed、3 epochs、1200 blocks、train 6.84s、3.0MB ckpt；parent=v3_all），不是完整训练、不是正式候选；catalog 标 `smoke`、**`canActivate.paper=false`（不用于接入）**。它与 v3_all 的架构/特征相同（ALL 434 维 = 361+73 evidence、same-entry cross-asset attention、765,780 参数）→ 若说“特征最全”，是 v3_all 家族；若说“正式训练最全”，是 `v3_all`（3 seeds、10 epochs、3000 blocks、126.87s）；当前**实际部署 active 仍是 fullmarket v2**（172 标的、361 维、无 evidence/attention）。
- 效果（同一 test 96,848）：
  - **v3ft_smoke**：acc **0.534921**、netMean **−0.000502**、hc20 **0.539984@37.08%**（阈值 0.03224；35,914 样本）；hc10 0.5413@22.17%、hc30 0.5392@49.83%；65% 未达。
  - **v3_all**：acc 0.530636、netMean −0.000563、hc20 0.536218@26.63%（阈值 0.02777）；65% 未达。
  - **active v2**：acc 0.505028、netMean −0.001937、hc20 0.518696@25.60%；65% 未达。
  - alwaysDown 0.528612/−0.000515；alwaysUp 0.471388；mom4 0.481156。
- **不能把 smoke 当“最强/最新最全可用模型”**：它的 acc/hc20 略高于 v3_all 只是单 seed、短续训、同一 test 快照上的差异（净收益仍负，仅比 alwaysDown 高 0.000013，噪声级）；没有 walk-forward 多窗口 OOS/gate 晋升；训练期 evidence 仅尾段、train/val mask0；test 期普跌、pred flat 仅 2.16%；`v3ft_smoke` 无任何模拟/实盘成绩；自进化 3 窗口仍 0 accepted/3 rejected（候选跨窗口 std 0.0333、最差 0.4722）。**无 edge / 65% 未达结论不变**。
- 建议：体验 ALL 用 `ys-macro-v3_all-20261218-104323` 先「用于模拟盘」（`canActivate.paper=true`，v3 live 已可用但 evidence 5–6/8 组、OOD、低阈值、无 edge）；`v3ft_smoke` 仅作“选基座继续训练/--init-from”链路证明，可在模型列表「移除」软隐藏（不删文件），需要时再「加载模型」恢复；不要切它做实盘。当前 active v2 也是弱模型，paper 仅验证，不保证盈利。

## 3. 当前状态（1.0.68，21:19 本地）

- 安装运行：1.0.68 PID 43628、CDP 9271；paper/liveEnabled=false/fullmarket v2/control=model_primary/universe 172/timeframe 12h/loop 6420。
- snapshot：instruments 172、dataNotes 0、quality live 172；paper 6 个空单；`trades=0 / opens=6 / partialCloses=31 / positionsCount=6`；真实 OKX 5.98U 空仓；无真实新开仓；未激活 v3/未开双轨/未开自动再训练。
- 说明：当前 paper 仓位很小（风险减仓后名义 0.01–0.02U），浮盈四舍五入可能显示 0.00；真实盈亏/保证金以 book 为准；paper 无真实资金影响。

## 4. 资产 / 测试

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.68.exe` | 116,091,968 | `33A72699C150787596973F065DC7481BA338B6DC8892F1885D9D2CCA21E9A2EC` |
| `D-01-Cockpit-Setup-1.0.68.exe.blockmap` | 121,894 | `21D18F889DCA5A82F40A13D07513D8EFFFF255602ED7153D205C42903024D439` |
| `latest.yml` | 356 | `02420E68A877B40F01A1BFAEE049481B655633680306B37EC29FAFD8F01E6AA3` |

latest.yml sha512 `sNxdk+ljlJT/xZ/1RvnmDyfqMySxVJeq7orgYGy0YNn+Z4En298r2jAi3g+m5Y+uclm785yAxBesP5Q/PnicEA==`，size 116091968，releaseDate `2026-12-18T13:19:04.049Z`；桌面/下载放 1.0.68；1.0.67/1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回。
**测试**：688/687/1（旧 Windows symlink）；UI 65/65；bundle up to date（1,146,816）。本轮仅改 client（持仓表与说明），无后端/默认 state 改动；paper 6 持仓状态延续 1.0.67。
**限制**：paper 部分减仓后仓位极小，盈亏显示 0.00；live 表字段依交易所返回 + book 补全，未真实切 live 验证；dual 仅 live 主+paper 影子；auto 未实跑；v3 无 edge/OOD/65% 未达；不保证盈利。
