# D-01 Cockpit v1.0.87（已被 1.0.88 取代）

> 1.0.88 修复元始当前预测低置信行仓位/净收益/上行/下行显示为—，并改用netPred/probUp/probDown。见 RELEASE-NOTES-v1.0.88.md。

# D-01 Cockpit v1.0.87 — 修复元始训练室「上线与 7 天模拟盘」emb_profile 形状不匹配（due 子集仅 2 个 profile → 模型按 2 建、ckpt 是 4）+ 修复 7 天 loop 启动参数/脚本解析/Python/错误态重启

2026-12-19 · Windows x64 · **1.0.87 取代 1.0.86（1.0.85/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 你报的错：`RuntimeError: size mismatch for emb_profile.weight: checkpoint [4, 16] vs current model [2, 16]`

**根因**（`fullmarket/live.py` 的 loop 分支）：
- 7 天 loop 每次只在边界预测 **到期的 profile 子集**：`run_loop` 里 `sub.profiles = ",".join(due_profs)` 再调 `run_once`；
- `run_once` 用 `profiles` 子集 `build_dataset(...)` → `ds.profiles` 变成 **2 个**（例如 12h|1、24h|1），但 `predict_at_boundary` 建模型用 `n_profiles=len(ds.profiles)` → **当前模型 emb_profile = [2,16]**；
- checkpoint `fullmarket_ckpt.pt`（ys-macro-fullmarket-20261218-102343）是 4 个 profile 训练的 `emb_profile.weight=[4,16]` → `load_state_dict` 报 size mismatch；
- loop 失败时不给 `processed` 写该 slot → 同一 due 子集每轮重试、每轮报错；状态 `running:false / state:error`，UI「最近错误」一直显示。
- 旧 loop 在 10:14–10:45 反复报错（日志已验证）；旧版 `startLive/deploy` 还会把“进程还活着但 status=error”当 `already_running` 直接返回 → 点按钮无法恢复。

**1.0.87 修复**：
- `predict_at_boundary`：模型结构按 **checkpoint 的 profile 数量/顺序** 重建：
  - `ckpt_profiles = ckpt.get("profiles") or ds.profiles`；`n_prof_ckpt` 从 `state_dict["emb_profile.weight"].shape[0]` 推断（=4）；`n_kinds` 从 `emb_kind.weight` 推断；
  - `prof_idx = ckpt_profiles.index(profile)`（例如 12h|1→2、24h|1→3），再 clamp 到 [0, n_prof_ckpt-1]；
  - `build_model(..., n_kinds=n_kinds_ckpt, n_profiles=n_prof_ckpt)`，不再用 `len(ds.profiles)`。
- 用 due 子集 **12h|1,24h|1** 实测（ds.profiles=2）：172 assets × 两个 profile 各 172 行，无 size mismatch（见验证）。
- 同时修掉让“上线/启动 7 天模拟盘”按钮雪上加霜的启动链问题（`scripts/yuanshi-macro-train.mjs`）：
  1. **脚本解析错误**：`resolveLiveScript` 之前先选 `tools/yuanshi_macro/live.py`（旧版 `{run,status,smoke}` CLI），把 `--loop --ckpt --data-dir` 当未识别参数 → `live.py: error: unrecognized arguments`；现在 **优先 `tools/yuanshi_macro/fullmarket/live.py`**（现有部署是 FullMarketNet；v3 同目录）。
  2. **启动参数错误**：`liveRunArgs` 之前只传 `--days/--interval/--warmup-days/--evolve-every/--min-experience`（既无 `--loop`/`--ckpt`/`--data-dir`/`--refresh-cmd`，又有 live.py 不认的参数）；现在按 `run_loop`/`run_once` 实际参数生成：`--loop --state-dir --ckpt --data-dir [--refresh-cmd] [--threshold] --days --interval --grace --device`；ckpt/dataDir/threshold/grace 从 deploy.json 读；refresh-cmd 自动用 `refresh.py --once --out-dir <dataDir> --seed-dir <seedDir> --json`（旧部署 refreshCmd 为空时也能刷新）。
  3. **Python 解析**：安装版 `HARNESS_ROOT` 是 app runtime，`findPython` 落到裸 `python`（不在 PATH / 无 torch）→ 进程秒退；现在候选增加 `C:\deepseek-harness\.venv\Scripts\python.exe` 与 DSH runtime python。
  4. **错误态重启**：新增 `liveErrored(rt)`；`startLiveMacro` 与 `deployMacro` 遇到“pid 活着但 status.state=error / running=false / ok=false”会先 stop 旧进程再重启，不再返回 already_running 卡死。
- 补丁同步：`C:\deepseek-harness\repos\Project-YUANSHI\tools\yuanshi_macro\fullmarket\live.py`（实际被 loop 执行）、D-01 `apps/desktop/runtime/tools/.../live.py`（安装包携带）、D-01 `scripts/` 与 runtime `scripts/`、以及当前安装目录 runtime（验证用）。

## 2. 实测结果（约 18:49–18:51 本地）

- 重启 loop（`live.py` 由 `.venv` python 启动，cwd/脚本为 `Project-YUANSHI/tools/yuanshi_macro/fullmarket/live.py`）：
  - 日志：`2026-12-19T10:49:28Z tick forecasts=688 at=2026-12-19T10:49:16Z`（172 assets × 4 profiles；之前是每轮 30–60s 的 size mismatch error）；
  - `forecasts.jsonl` mtime 更新到 **10:49:28Z**（之前停在 00:04:02Z）；最后一条：`ZROUSDT profile=24h|1 direction=short confidence=0.1507 highConf=true`；
  - `status.json`：`ok:true, running:true, state:"running", lastError:null, ticks:1, profiles:["4h","8h","12h","24h"], nextTickAt:"2026-12-19T12:03:00Z", modelVersion:"ys-macro-fullmarket-20261218-102343"`；`stderr` 只剩 numpy RuntimeWarning，无 size mismatch；
  - 1.0.87 运行中 `/d01/api/yuanxi/macro/status`：`{ok:true, running:true, liveState:"running", pid:45304, deploy:{active:true, version:"ys-macro-fullmarket-20261218-102343", profiles:["4h","8h","12h","24h"]}}`，**无 lastError** → 元始训练室「最近错误」清空；
  - 7 天到期：`endsAt 2026-12-26T10:47Z` 左右（本次重启起 7 天）；`tick` 边界每 4h + 180s grace；下次 12:03Z。
- 说明：本次是在原 7 天 loop 出错状态下重启的（旧 37300 已停），部署版本/ckpt 未变；之前已产的 warmup/旧 forecast 保留；第一次 tick 后状态恢复 running。

## 3. 测试 / 资产

- 新增 `tests/fullmarket-profile-fix.test.mjs` **2/2**：
  - live.py 必须从 ckpt profile 数与 emb_profile.shape 推断 n_prof、prof_idx 用 ckpt 顺序、build_model 用 n_prof_ckpt、不得 `n_profiles=len(ds.profiles)`；Project-YUANSHI 实际脚本同样含补丁；
  - `resolveLiveScript({env:{}})` 返回路径父目录必须为 `fullmarket`；`liveRunArgs` 含 `--loop/--ckpt/--data-dir/--threshold/--refresh-cmd/...` 且不含 `--warmup-days`；`liveErrored`/stale respawn/ckpt/dataDir/refresh/python 候选断言。
- 另手工验证子集 `12h|1,24h|1` 的 `predict_at_boundary`：rows=172 each，error=None（未把该重推理加进自动测试，避免测试依赖完整 172 资产数据）。
- 本轮定向 2/2；之前 1.0.86 的 shadow-sync/progress/autotrain 12/12 与 force-hedge 4/4 未改动核心；全量上一版 729/727/2（未重跑全量）。
- 最终 1.0.87 资产：exe **116,169,156** / SHA-256 `DE4B759DF6869756FEE40BC8A57CBAE804AA5C8287A47FCC0501B6507E536ECB`；blockmap 121,908 / `3B1BE79B4D646BFAC60361B094DC7DF58A8EB43288942A46824E7AFF371715E9`；latest 356 / `791B827CAF7F81FFB3552D676C4A68B56043FFA0A9BC9861080D06128A014FCE`；sha512 `0Xs8mo8TkCYyu9gZXzzt6Obr/8lPjPaQsVph2GiLdKSdqfgwcHYVo5mV+P/0rUatdywI8NC8YjG+aEZBS/7jYg==`；releaseDate `2026-12-19T10:50:29.387Z`；桌面/下载 1.0.87；1.0.86 及更早保留；1.0.64 撤回。

## 4. 当前其它状态（未变）

- D-01 1.0.87 PID 39552 / CDP 9351；live 4 仓（TAO 空、GOOGL 空、COIN 多、DOT 多）；paper shadow 训练盘 500U / 7 仓（4 多 3 空）/ opens7 / trades0；autotrain trainingSource paper-shadow、trainingEquity≈499.4、progress 0；journal32 offset32；force/balance/trend 默认值；`tickError:null`。
- 提醒：7 天模拟盘按 7 天窗口运行；65% 是目标不是保证；本轮修复只保证 checkpoint/loop 正常运行、forecast 正常产出，不保证收益。
