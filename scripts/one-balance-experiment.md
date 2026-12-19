# ONE 类别平衡实验复现（2026-12-19）

目标：只验证「3 类标签损失加入类别平衡」这一项，不碰 active / deploy / config / 自动训练 worker，不提交 git。
所有候选写到 `C:\deepseek-harness\repro\one-balance-20261219\`（隔离目录），不写 `state/yuanxi/one/candidates`。

## 0. 固定输入（只读）

| 项 | 值 |
|---|---|
| ONE 训练代码 | `C:\deepseek-harness\repos\Project-YUANSHI\tools\yuanshi_macro\fullmarket` |
| Python | `C:\deepseek-harness\.venv\Scripts\python.exe` |
| 训练数据 | `C:\deepseek-harness\fullmarket-live-data` |
| macro 状态 | `C:\deepseek-harness\fullmarket-state` |
| D-01 evidence state | `C:\Users\peng\.dsh\d01-quant\state` |
| 基线 checkpoint（active r4） | `C:\Users\peng\.dsh\d01-quant\state\yuanxi\one\models\ys-macro-one-r4-20261219-122317.pt` |
| r4 原报告 | `C:\Users\peng\.dsh\d01-quant\state\yuanxi\one\candidates\round-004\one-r4_report.json` |
| 候选 / 复评输出 | `C:\deepseek-harness\repro\one-balance-20261219\...` |

共同训练配置（与 r4 一致）：`epochs=1, max-train-blocks=100, val-groups=24, lr=2e-4, lr-min=2e-5, batch-blocks=8,
block-size=32, patience=1, max-hours=0.05, seeds=1, seed-base=41, device=cuda, init-from=<r4 ckpt>`。

> 数据窗口注意：`one_train.py` 里 `FMD.TRAIN_END` 等覆盖不会传给 `FMD.build_dataset`（默认参数在函数定义时已绑定），
> 因此 r4 与本实验实际都使用 `dataset.py` 默认切分：train ≤ 2026-09-30、val 2026-10-01..10-31、test ≥ 2026-11-01
> （test 样本 99,256，entry_ts 2026-11-01..2026-12-19）。本轮没有改这个 split 行为（属于另一项，改它会改变线上自动训练口径）。

## 1. 用新版 eval 复评 r4（不重训，仅补 regime / 配对增量 / 口径字段）

```powershell
cd C:\deepseek-harness\repos\d01-cockpit-quant
& 'C:\deepseek-harness\.venv\Scripts\python.exe' scripts\one-balance-reeval.py `
  --ckpt 'C:\Users\peng\.dsh\d01-quant\state\yuanxi\one\models\ys-macro-one-r4-20261219-122317.pt' `
  --out-dir 'C:\deepseek-harness\repro\one-balance-20261219\r4-reeval' --tag r4-reeval `
  --orig-report 'C:\Users\peng\.dsh\d01-quant\state\yuanxi\one\candidates\round-004\one-r4_report.json'
```

输出 `r4-reeval\r4-reeval_report.json`；脚本会把复评的 overall/highConf 与 r4 原报告逐项比对（`reeval.matchesOriginal` 应为 true）。
它只读 ckpt / 数据，只写 `--out-dir`。

## 2. 类别平衡候选（one_train.py 透传 v3_train）

新增参数（默认值 = 旧行为）：

```text
--class-balance none|class_weight|focal|class_weight_focal   (default none)
--class-weight-power 1.0    # w_c ∝ (N/(K*n_c))^power；0=均匀，0.5=sqrt，1=完全逆频率（截断后按 present 类均值归一）
--class-weight-max 0.0      # 权重上限（0=不截断）
--focal-gamma 2.0           # 仅 focal / class_weight_focal 生效
```

类别权重只从训练集 `ds.samples['train']['y3']` 的完整计数统计，不用 test/val，也不是只统计被抽样的 token。
损失只改 3 类头：`class_weight` = 加权 CE；`focal` = `-(1-p_t)^γ log p_t`；`class_weight_focal` = focal 再乘类别权重；
net 头 `SmoothL1` 与方向指标公式不变。`config.classBalance` 记录 mode / counts / shares / weights / power / gamma / 公式。

本轮扫的 9 组类别平衡配置（同一 r4 warm-start、同一超参，唯一变量是损失；另加 1 组 legacy 长训对照）：

| tag | 参数 |
|---|---|
| `bal-cw050` | `--class-balance class_weight --class-weight-power 0.5` |
| `bal-cw100` | `--class-balance class_weight --class-weight-power 1.0` |
| `bal-focal2` | `--class-balance focal --focal-gamma 2.0` |
| `bal-cwf050g2` | `--class-balance class_weight_focal --class-weight-power 0.5 --focal-gamma 2.0` |
| `bal-cwf100g2` | `--class-balance class_weight_focal --class-weight-power 1.0 --focal-gamma 2.0` |
| `bal-cw025` | `--class-balance class_weight --class-weight-power 0.25` |
| `bal-cw100cap12` | `--class-balance class_weight --class-weight-power 1.0 --class-weight-max 1.2` |
| `bal-focal1` | `--class-balance focal --focal-gamma 1.0` |
| `bal-cwf050g2-e3b300` | `--class-balance class_weight_focal --class-weight-power 0.5 --focal-gamma 2.0 --epochs 3 --max-train-blocks 300` |
| `ctrl-none-e3b300`（legacy 长训对照） | `--class-balance none --epochs 3 --max-train-blocks 300` |

单条命令模板：

```powershell
& 'C:\deepseek-harness\.venv\Scripts\python.exe' `
  'C:\deepseek-harness\repos\Project-YUANSHI\tools\yuanshi_macro\fullmarket\one_train.py' `
  --out-dir 'C:\deepseek-harness\repro\one-balance-20261219\candidates\bal-cw050' --tag bal-cw050 `
  --init-from 'C:\Users\peng\.dsh\d01-quant\state\yuanxi\one\models\ys-macro-one-r4-20261219-122317.pt' `
  --data-dir 'C:\deepseek-harness\fullmarket-live-data' --state-dir 'C:\deepseek-harness\fullmarket-state' `
  --evidence-state-dir 'C:\Users\peng\.dsh\d01-quant\state' `
  --epochs 1 --max-train-blocks 100 --val-groups 24 --max-hours 0.05 --lr 2e-4 --device cuda `
  --class-balance class_weight --class-weight-power 0.5
```

批量：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\deepseek-harness\repro\one-balance-20261219\run_candidates.ps1`
（等价于对上面 10 组分别执行 `one_train.py`；输出在 `candidates\<tag>\<tag>_report.json` / `_ckpt.pt` / `train.*.log`）。
只跑部分：追加 `-TagList 'bal-cw025,bal-cw050'`。

同期对照：自动训练 worker 在 20:53 本地（12:53Z）从 r4 warm-start 产生了 `r5`（legacy none，1 epoch/100 blocks），报告在
`C:\Users\peng\.dsh\d01-quant\state\yuanxi\one\candidates\round-005\one-r5_report.json`；该报告已带新版 eval 字段，
可只读引用。本实验没有触发或修改它，也没有改 active/deploy/config。

## 3. 读结果

- 每个候选的 `*_report.json` 里：`overall`、`confidence.tiers`、`baselines`、`edgeVsAlwaysDown`（overall / hc10 / hc20 / hc30，
  含 paired bootstrap 95% CI 与样本数）、`regimes`（trend4h / vol4h 代理）、`labelBasis`、`config.classBalance`。
- 共同 test 窗口：`baselines.testWindow` 与 `overall.samples`；`baselines.sameTestSamples` 应为 true。
- 汇总表与结论见 `docs/reports/one-class-balance-2026-12-19.md`。

## 4. 回滚 / 清理

本实验不改 active、deploy、config、state 指针，也不提交 git；候选 ckpt 全部在 `repro\one-balance-20261219\`。
需要清理时只删除该 repro 目录即可（`docs/reports/one-class-balance-2026-12-19.md` 与代码改动保留）。
