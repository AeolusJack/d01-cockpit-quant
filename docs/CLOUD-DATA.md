# 云数据与换机恢复

D-01 的运行数据默认只在本机；需要跨电脑时，用独立的私有数据仓库同步。代码仓库和数据仓库分开：

- 代码：`AeolusJack/d01-cockpit-quant`（private）；
- 数据：`AeolusJack/d01-cockpit-data`（private，单独创建）。

## 导出什么

`Settings → 数据与云` 或 `POST /d01/api/cloud/export` 会生成：

| 内容 | 说明 |
|---|---|
| `memory.db.gz` | 紧凑记忆库：经验、实验、决策、委托、复盘、核心、审计、图谱；剔除 `market.snapshot`、`core.guard`、`memory_lineage` 等大表 |
| `archive.tar.gz` | `notes/`、`trades/`、`sessions/`、`equity/`、`brain/`、`strategies/` |
| `autotrain.json` | 自动训练结果 |
| `paper.json`、`session.json`、`execution.json`、`messages.json` | 模拟账本、会话、执行、消息 |
| `world-*.json`、`strategy-*.json`、`last-snapshot.json` | 世界/事件/剧本/策略轨迹/最近盘面 |
| `manifest.json` | 文件哈希、行数、排除项、版本 |

**不会导出**：`config.json`、`blockbeats-key.json`、`runtime.lock`、WAL/SHM、交易所 API Key。新电脑需要重新填一次 API Key。

## 目录与版本

```
D01-Cloud/
  latest/                 # 最近一次导出（会更新）
  snapshots/2026-12/      # 当月不可变快照
  snapshots/2027-01/
```

Git 历史本身就是版本；每月首次导出创建 `snapshots/YYYY-MM/` 并打 `data-YYYY-MM` 标签，之后只更新 `latest/`。`auto: true` 时，应用启动/每 6 小时检查一次，当月没有快照就自动导出。

## 首次配置

1. 在 GitHub 新建 **private** 仓库（例如 `d01-cockpit-data`），不要勾选 README 也可以；
2. 本机克隆到 `~/D01-Cloud`，或让应用在空目录 `git init`；
3. 应用 `Settings → 数据与云`：
   - 本地数据仓库路径：`~/D01-Cloud`
   - 保存路径；
   - 勾选“每月自动导出”；
   - 点“立即同步到云”（需要该目录已配置 git remote 和推送凭据）。

默认 remote：`git@github.com:AeolusJack/d01-cockpit-data.git`。如果换 GitHub 账号，改成自己的仓库。

## 换机恢复

先关闭 D-01 Cockpit / DSH（避免数据库被占用），在新电脑：

```bash
git clone git@github.com:AeolusJack/d01-cockpit-data.git ~/D01-Cloud
cd d01-cockpit-quant
node scripts/restore-data.mjs --repo ~/D01-Cloud
# 或恢复指定月份
node scripts/restore-data.mjs --repo ~/D01-Cloud --snapshot 2026-12
```

恢复会先把当前 `~/.dsh/d01-quant/` 备份到 `restore-backup-*`，然后解压 `memory.db.gz`、`archive.tar.gz` 并覆盖 JSON。恢复后重新启动应用，在设置里重新填交易所 API Key。

## 安全边界

- 数据仓库必须 private；不要 fork 到公开账号。
- 数据包含交易记录和笔记，按个人隐私处理。
- 月度快照只追加，不修改历史；需要清理旧版本时手动删 `snapshots/` 并 commit。
- `latest/` 每次同步会覆盖并产生一个新 commit；如果只想每月一版，可关闭自动同步、每月手动点一次。

## OKX 实盘联调记录（2026-12-08）

- 实盘账户约 5.64 USDT，读取正常。
- 限价买入 1 张 APE-USDT-SWAP 挂单成功，随后撤销。
- 市价买入 1 张 APE 开仓成功，持仓 1 张；随后市价 reduceOnly 平仓，持仓归零。
- 结论：当前 Key 的读取、下单、撤单、平仓权限均正常；不涉及提现。
