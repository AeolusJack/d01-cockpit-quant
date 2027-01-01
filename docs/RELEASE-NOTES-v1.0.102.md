> **已被 1.0.103 取代（重复量化窗口根因：稳健性审计误开 GUI + 单实例锁）**

# D-01 Cockpit v1.0.102 — 自进化页 423 Locked + 「当前周期 12h|1 不在部署 profiles（4h）」修复

2026-12-20 · Windows x64 · **1.0.102 取代 1.0.101**。本版修两个独立问题：① 自进化页读取失败 **423 Locked**（只读视图没有在单写者锁交接时放行）；② 实盘宏观配置 12h 报「当前周期 12h|1 不在部署 profiles（4h）中」——**自动 live loop 在只有 4h 到期的边界把 deploy.json 的 profiles 从 4 个缩成了 ['4h']**；已修并把状态恢复为 4h/8h/12h/24h，12h 预测恢复、错误消失。

## 1. 423 Locked：怎么来的

- D-01 用 `runtime.lock` 做**单写者锁**：同一 state 目录只允许一个实例持有写锁；另一个实例（例如 DSH 内嵌的 D-01 或残留实例）只读；GET 路由只有 `readOnlyViews` 白名单内才放行，其余返回 `423`「另一实例持有写入锁」。
- 用户报错时（约 15:26:53 本地 = 07:26:53Z）当前请求落在一个**只读 host** 上：`runtime.lock` 在 07:26:57–07:27:07Z 刚被重新获取；而 `/evolution/self` 不在 `readOnlyViews` 中 → 自进化页 GET 被 423 拒绝，页面显示「读取自进化记录失败：423 Locked」。这不是自进化记录丢失/损坏；随后锁回到 writer（当前 PID 50268）后页面即可读取。
- 修复：`readOnlyViews` 增加 `evolution/self`、`yuanxi/one/status`（纯读取视图）；以后单写者交接/只读实例期间，自进化页与 ONE 状态可正常显示，写操作（训练立即执行、tick、rollback 等 POST）仍要求 writer 锁，不放松写保护。
- 说明：如果同时开 DSH 内嵌 D-01 与桌面 D-01，仍只有一个 writer；写操作被 423 是设计预期，请先停另一个/接管写入。现在只读页面不会再因此报错。

## 2. 「当前周期 12h|1 不在部署 profiles（4h）中」的根因

- 配置 `config.yuanxi.timeframe=12h, horizonBars=1`（12h|1），ONE r34 checkpoint 实际支持 `['4h|1','8h|1','12h|1','24h|1']`，one-evolve 部署时也写了 `profiles: ['4h','8h','12h','24h']`。
- 但 `live.py run_loop` 在每个 tick 只把**当前到期**的 profile 传给 `run_once_v3`：
  - 00:03Z 时 4h/8h/12h/24h 都到期 → 688 条预测、deploy 仍是 4 个 profile；
  - **04:03Z 只有 4h 到期** → `run_loop` 把 `args.profiles` 收窄成 `4h|1`；`live_v3.run_once_v3` 的 `build_deploy_v3` 用这个收窄后的 `profiles_all` 重写 `deploy.json` → **deploy.profiles 被覆盖成 ['4h']、profileKeys ['4h|1']**，只产出 172 条 4h 预测；status 的 `profiles` 又被心跳写回 4 个，但 `profileKeys` 仍是 ['4h|1']，形成不一致。
  - 之后宏引擎按 `12h|1` 校验 deploy.profiles 就报：`当前周期 12h|1 不在部署 profiles（4h）中；请改用已部署周期或重新部署`。
- 修复：
  - `live.py` 新增 `loop_sub_args(args, due_profiles, all_profiles)`：本次推理仍只对到期 profile 预测（省算力），但带着 `_all_profiles` = loop 的完整配置集；
  - `live_v3.run_once_v3` 用 `deploy_profiles = _all_profiles or profiles_all` 写 `deploy.json` 的 `profiles/profileKeys` 与 `status.profiles/profileKeys`；不再用到期子集覆盖部署范围。
  - 回归测试：`tests/test_one_live_profiles.py`（3 项：到期子集不缩小完整范围、deploy 记录保留 4 个 profile、live_v3 使用完整 scope）＋原有 9 项 Python 测试 = 12 项通过；全量 JS 756/755/1(Windows symlink skip)/0。

## 3. 修复后实测（07:31–07:34Z）

- 重装 1.0.102 后，把 deploy 的 profiles 恢复为 `['4h','8h','12h','24h']`（备份 deploy.json.bak-20261220-0733），通过 `/d01/api/yuanxi/macro/live/start` 重启 live loop（PID 48244/50824）。
- 07:31:50Z 首个 tick（refresh + 全量推断）结果：
  - deploy：`profiles ['4h','8h','12h','24h']`，`profileKeys ['4h|1','8h|1','12h|1','24h|1']`，`updatedAt 07:32:05Z`；
  - live status：`profiles` 4 个、`profileKeys` 4 个、`slots` 4 个、`forecasts **688**`、`highConf 238`、`lastError null`、`lastTickAt 07:33:35Z`；
  - `/d01/api/yuanxi/status`：engine=macro，timeframe=12h，horizonBars=1，profile=12h|1，profiles 4 个，liveState=running，loopRunning=true，validSignals=70，**error 字段已消失**；
  - `/d01/api/evolution/self`：HTTP **200**（423 修复生效）；`/d01/api/yuanxi/one/status`：HTTP 200。
  - 当前 app PID 50268；ONE worker 34920；live loop 48244（python 子进程 50824）；`runtime.lock` held by 50268；health ok；ONE active 仍 r34，rounds 50，下轮训练约 16:03；classic 仍 no_champion（12-19 16:34Z 的自动回滚记录保留）。

## 4. 资产 / 测试

- 全量 JS：**756 tests / 755 pass / 1 skipped（Windows 无 symlink 权限）/ 0 fail**（`C:\deepseek-harness\demo\full-tests13.out.txt`）；Python：12 tests OK（新增 `test_one_live_profiles` 3 项）；`py_compile live.py live_v3.py` 通过。
- 资产：exe **116,286,216** / SHA-256 `3C7E12A5E53ACBF8D13D2DEDDBA2CD9C9DF0DA7DF02D98209531F0AD68C86DC8`；blockmap 122,057 / `405214345324ADDEE7856A81F862E2EB1127D9BF2F7DBE6BFAF5B59E7D6D0F19`；latest `5829A43CD04B5F38E9984A1CF65C4D150502B622F469694FEE92689294B279E1`；sha512 `+gFypq3HP1Phnq+xUA8iNqqjJC4xDLFzDM8MX6Yz+R5S4CMNGdDiqe/M4FLVwX1RULxZXBsgYryLR9QUdQ4iHw==`；releaseDate `2026-12-20T07:30:09.305Z`；桌面/下载 1.0.102。
- 未改：止损/止盈执行逻辑（1.0.101 已修）、ONE 训练/门控；本版只动 live loop profile 范围与只读路由白名单。
