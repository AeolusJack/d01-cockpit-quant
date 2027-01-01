# D-01 Cockpit v1.0.71（已被 1.0.72 取代）

> 1.0.72 增加全部风控/仓位限制拨盘并修复对账平仓账本；1.0.71 的 live 拨盘恢复全部包含。见 RELEASE-NOTES-v1.0.72.md。

# D-01 Cockpit v1.0.71 — 实盘（live）模式恢复「单标的仓位：资金 / 流动性 / 成功率 / 手动拨盘」

2026-12-18 · Windows x64 · **1.0.71 取代 1.0.70（1.0.69/1.0.68/1.0.67/1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回）**；包含 1.0.70 全部修复。

## 1. live 后拨盘为什么消失

- `AccountCard` 在 `liveAccount`（`snapshot.venue.live===true` 或实盘数据）时**提前 return**，只渲染「实盘账户与持仓」表；1.0.69 新增的「仓位拨盘 · 单标的占权益」在 paper 分支的 return 里，位于 `if (liveAccount) { return ... }` 之后 → **live 时整段拨盘没被渲染**（同时 paper 的「账户与盈亏」/计划按钮也不在 live 显示）。不是策略/配置丢失：`config.sizing` 仍是 `positionMode=auto, singlePositionPct=0.15`；`/d01/api/plan` 可查。
- live 真实开仓**本来就走** `paper.step` → `sizeEntry` 的新 sizing 参数（`engine` 在两条 sizing 注入路径都调用 `applySizingPolicy`；live 的 `proposals` 用 `paper.step` 算出的 `qty`/notional），所以新仓位政策对 live 订单生效，只是 UI 没把拨盘显示出来。

## 2. 1.0.71 修复

- 把拨盘抽成一个 `sizingDial` 表达式（仍只有**一份**实现/一个 range/一个保存按钮，无重复）；在 `if (liveAccount)` **之前**声明，**paper 与 live 两个 return 都渲染**。
- live 的「实盘账户与持仓」表下方新增说明与拨盘：
  - 说明：`仓位拨盘对新的实盘开仓生效（按交易所真实权益 / 流动性 / 胜率；仍受风控、最小名义、交易所合约步长与确认约束）。已有实盘持仓不重开 / 不加仓；实际下单会按合约最小步长取整（例如目标 0.9U 可能落成 0.56U 的 1 张 DOT）。`
  - 拨盘权益改用**交易所真实权益**（`liveAccount ? equity : stats.equity`）；自动/手动、滑杆 5–40%、保存 `/plan/apply` 与 paper 相同。
- 顶部 `实盘账户与持仓` 表保留（标的/方向/数量/开仓价/现价/杠杆/保证金/浮动盈亏/盈亏%/强平价），下方 `账户与盈亏` 仍只在 paper 显示（live 不混用纸面账本）；拨盘是独立卡片，两模式都在。
- 实测（1.0.71，CDP 9277，当前确实是 live）：`实盘账户与持仓` → 交易所权益 5.98U / 可用 5.74U / 持仓 5 笔 → 说明 → `仓位拨盘 · 单标的占权益`：当前权益 5.98U · 10x · 自动范围 5%–30% · 手动上限 40%；自动建议 15% / 标的（≈0.90U 名义，10x 保证金 ≈0.09U）；自动/手动、保存按钮均可见；截图 `docs/demo/46-live-sizing-dial.png`。
- 回归测试：`tests/quant-view-isolation.test.mjs` 新增第 3 条 **live AccountCard keeps the same sizing dial**：`sizingDial` 声明在 `if (liveAccount)` 之前、live 段含 `sizingDial,` 与 `data-live-dial-note`、paper 段也用同一 `sizingDial`、只有一个 `data-sizing-dial-range`/`data-sizing-dial-save`（不重复定义）、live 用交易所权益；3/3 通过。全量 **696 tests / 695 pass / 1 fail**（唯一既有 Windows symlink）；bundle up to date（1,154,285 chars）。

## 3. 当前真实状态（1.0.71，21:52 本地；用户已亲自切到 live）

- `trading.mode=live`、`liveEnabled=true`、`venue.live=true`、OKX `simulated=false`、engine=macro、active fullmarket v2 `ys-macro-fullmarket-20261218-102343`、timeframe 12h、control=model_primary、172 标的；loop 6420/33888 未停；安装运行 1.0.71 PID 40956、CDP 9277。
- 真实 OKX 账户（不是 paper）：**权益 5.9834U、可用 5.743U、5 个真实持仓**（全部空）：DOT 1 张（开仓 0.5639，名义 0.56U，保证金 0.06U，10x）、EIGEN 8（0.07511，0.60U，0.06U）、ETHFI 1（0.3734，0.37U，0.04U）、FARTCOIN 5（0.067312，0.34U，0.03U）、ICP 0.39（1.438，0.56U，0.06U）；`grossNotional 2.43U（40.64% 权益）`、`usedMargin 0.25U（4.18%）`、`riskAtStop 0.49U（8.19%）`；session `opens=5, trades=0, partialCloses=1, positions=5`。
- 这些真实仓位是用户开启 live 后由 live 运行按既有风控/确认开的（**不是本次修复新开**）；我未平仓/未加仓/未改模型/未改周期；本次只安装重启应用（loop 未停）。仓位 0.34–0.60U 是 auto 15% 目标（≈0.90U 名义）被 **OKX 合约最小步长取整**后的结果（DOT 1 张≈0.56U 等），已从 1.0.68 的 0.01–0.02U 尘埃提升；不是“又变小”。UI 执行日志可见 risk partial floor：`部分减仓后名义 0.2810/0.2822 U 将低于保留下限 0.30 U，跳过本次部分减仓`；实际 real `partialCloses=1`。
- `sizing.positionMode=auto, singlePositionPct=0.15` 已存；拨盘现在 live 也可见，改手动/保存只影响**下一笔新开**实盘订单（仍受风控/冻结/最小名义/交易所合约步长/确认）；已有持仓不重开/不加仓。
- 未激活 v3/未开双轨/未开自动再训练；真实账户现在是 live 状态，不是此前 paper 空仓状态；v3 无 edge/65% 未达、`v3ft_smoke` 仅 smoke 不可接入等结论不变；不保证盈利。

## 4. 资产 / 测试

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.71.exe` | 116,098,939 | `AD8F376C0EED7FD694522A34D734C478F12A14795D5BB730ABE089D49E897105` |
| `D-01-Cockpit-Setup-1.0.71.exe.blockmap` | 121,843 | `F1A5E2C427E86C71E13AC6C4B9E972E8296882185B4A1E5A0CAB7D0331F9AE6A` |
| `latest.yml` | 356 | `192BF46752F768DF00740DBCBC204D9FC7E20F91CC3ED1BAA9CFEEF701F453D1` |

latest.yml sha512 `6th8srBci+Jc5AU/kg2LKFaZThVXc3kZkNRyDS/aSFALqWly3sKkVk8AqawE86dMOJxWTvFbwkc23DO0cMN9AQ==`，size 116098939，releaseDate `2026-12-18T13:52:52.538Z`；桌面/下载 1.0.71；1.0.70 及更早保留；1.0.64 撤回。
**限制**：本次仅恢复 live UI 拨盘 + 验证 live 现有仓位按 policy 取整；未替用户更改任何 live 仓位；未对 live 下单流程做新的端到端测试（已有仓位与 UI 数据为真实账户快照）；手工拨盘只对下一笔新开生效，已有持仓不 resize；真实小账户仍受 OKX 最小名义/合约步长/风控冻结限制；不保证盈利；v3/dual/auto 限制同前。
