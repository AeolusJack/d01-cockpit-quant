# D-01 · Markets & Quant Cockpit

> A DeepSeek Harness plugin suite — **one install: read the tape, trade with discipline, let an AI take the wheel.**

![A-share board](docs/images/market-radar-cn.png)

**D-01** puts "reading the market" and "trading the market" into one resizable two-pane cockpit, then adds an AI that can take the wheel.

- **Markets board** reads the tape — A-shares / crypto / perps tabs with sector strength, leaders, fund flows, sentiment, and attribution. Three seconds to judge the market;
- **Quant engine** enforces discipline — declare "take profit / stop loss / horizon / max trades" up front; it stops itself at the boundary and writes a review;
- **Tape brain** keeps you honest — turns knobs only, never touches positions, and is allowed to say "no edge";
- **MCP control plane** faces outward — 26 tools let an external AI watch, propose, backtest, and submit paper decisions — **but a human must approve**.

Everything runs locally, pure Node standard library, **zero third-party dependencies, zero build step**, keys and data never leave the machine.

---

## One install, four identities

| Identity | What it is | One-line pitch |
| --- | --- | --- |
| 🎛 **Cockpit** | Markets + quant in one pane, draggable split, switchable, single-pane | One pane to read, one to act — the layout remembers |
| 📈 **D-01 Markets** | A-shares / crypto / perps board | Sector strength, leaders, flows, sentiment, attribution |
| ⚔️ **D-01 Quant** | Goal-driven contract execution panel | Declare TP/SL/horizon up front; auto-stop + review |
| 🤖 **AI takeover** | 26-tool MCP + control lease | External AI reads, proposes, runs paper decisions — human approves |

---

## Why D-01

**① Two-pane cockpit (v2.0.0)** — markets 60% + quant 40%, draggable divider (28%–72%), a header that always shows the **run capsule** (round status + equity) and **data freshness** (stale-source count); narrow screens stack vertically, layout persists per device. The signal strip pins real open signals (▲/▼ + conviction) right above the board, so the tape and the decision are never a layer apart.

**② AI tape brain** — passive, fires only while a round is live, every N minutes, and answers "how much edge do I still have, and should I keep playing these parameters". It turns only four knobs (entry bar, pause new entries, trailing-stop tightness, per-symbol nudge) — **never position size, leverage, or exchange settings**. Every verdict is auditable, keeping the last 200.

**③ AI-takeover (MCP, 26 tools)** — one stdio MCP server exposes the engine's read face + control face to any external AI (Claude Code, DeepSeek Harness, …). The control lease runs a `native → pending approval → active → paused` state machine — **human approval is required**. Decisions pass a deterministic risk gate; `live` is always rejected; a model's self-reported confidence never buys risk budget.

**④ Discipline by construction** — a round declares four boundaries before it starts, stops itself when one is hit, and writes a review + next-round advice. The stop banner says **which** boundary fired. Risk monitoring only stops when **several** bad signals agree (a single breach just freezes new entries for 45 minutes).

**⑤ Trailing stop that walks itself up** — at 1R the stop moves to break-even, after 1.6R it trails 0.8R behind. Getting stopped out is accepted and logged — trading a little upside for no round trips.

**⑥ Pluggable strategy library** — seven built-ins + any number of your own `.mjs`, toggled and weighted (0–2) hot without restart, validated on save with instant rollback, per-file errors listed instead of breaking the engine.

**⑦ Research lab** — normal vs. reverse shadow comparison (one fetch, two runs — "does flipping this rule still pay?"), parameter sweeps (threshold by threshold with a stats table); replay and live share the same rules, fees, and trailing stops.

**⑧ Real costs** — every close records a fixed-point breakdown of round-trip fees, slippage, and funding, so the equity curve can't hide "looks profitable, fees ate it".

**⑨ Data trust first** — crypto falls back `Binance → OKX → Gate`, each source has its own circuit breaker, drops are replayed from the last snapshot and marked `stale`; movers boards filter micro-cap noise.

**⑩ Local-first, zero deps** — pure Node standard library, hand-written SVG; keys live only in `~/.dsh/d01-quant/state/config.json` (the panel only renders a mask); notes / strategies / history share one archive directory and can be exported/imported.

---

## Capability matrix

| Work package | Status | Notes |
| --- | --- | --- |
| Markets board | ✅ | A-shares (sectors/leaders/flows/sentiment/limit-up ladder), crypto (candles/F&G/market-cap top 20/movers), perps (composite index/funding/basis/OI/forecast) |
| Quant execution | ✅ | Goals/TP/SL/trailing/risk monitoring/auto-stop + review/extreme mode/trade notifications |
| Two-pane cockpit | ✅ | Draggable split + view switch + run capsule + data freshness + signal strip + layout persistence + narrow-screen + community entry |
| AI tape brain | ✅ | Four desks of evidence (money/positioning/weather/yourself) + auditable verdicts + knob whitelist + token budget |
| Research lab | ✅ | Same-caliber replay, normal/reverse shadow comparison, parameter sweep |
| Import/export | ✅ | `d01-suite-export` bundle (incl. brain verdicts + strategy sources); formula-injection/symlink/zip-bomb hardening |
| Data trust | ✅ | Multi-source fallback, per-source circuit breaker, stale detection, runtime single-writer lock (crash recovery) |
| MCP control plane | ✅ | 26 tools (read face + backtest/sweep + control lease + submit/read decisions + tasks/jobs + risk guard) |
| Agent takeover | ✅ | Lease state machine + SQLite persistence (10 tables, WAL) + web-panel human approval |
| Signal transform | ✅ | normal / reverse (`transform_mode`) wired into engine and replay |
| Cost engine | ✅ | Fixed-point PnL report + per-trade `costs` audit field in paper |
| Position lifecycle | 🔶 | State machine + exit arbitration ready, engine wiring pending |

> Full progress, acceptance matrix and commit history: [`docs/PROGRESS.md`](docs/PROGRESS.md) and [`docs/SPEC-GAPS.md`](docs/SPEC-GAPS.md).

---

## Screenshots

**A-shares: sector heat → leaders → flows → sentiment → attribution**

![A-share tab](docs/images/market-radar-cn.png)

**Crypto: majors, candles, sentiment, market-cap top 20, movers**

![Crypto tab](docs/images/market-radar-crypto.png)

**Perps: composite index, global liquidity & events, contract strength, forecast**

![Perp tab](docs/images/market-radar-equity.png)

**Quant: goal → run → auto-stop → review**

![Quant panel](docs/images/d01-quant.png)

---

## Install

The repository root **is** the bundle manifest (`dsh.bundle` in `package.json`), so pasting the repo URL installs everything at once.

### From the GitHub URL (recommended)

DSH Web GUI → **Plugins** → **Add plugin**, paste:

```
https://github.com/AeolusJack/d01-suite
```

Or ask the agent:

> Install the D-01 bundle from https://github.com/AeolusJack/d01-suite and enable it.

The left rail then shows **D-01 Cockpit**, **D-01 Markets**, and **D-01 Quant** — each row can be enabled/disabled independently.

### Post-install self-check (30 seconds)

1. The left rail has **D-01 Cockpit**, **D-01 Markets**, and **D-01 Quant**;
2. Open **D-01 Cockpit** — you should see the two-pane markets + quant view, a run capsule and data-freshness readout up top, a draggable divider, and a view switch for `Markets / Quant / Research / Agent`;
3. The version badge reads `v2.0.0`; click it to see if you are behind.

If step 1 fails, the client entries did not mount. The usual cause is a **leftover single-package install** (`@local/d01-quant` / `@local/market-radar` directory link) on the same machine. This suite defends three ways — bundle-scoped locale namespaces, a failed locale register no longer aborts mounting, and slots registering at `priority: -1` to win over a stale entry — so the panels still appear. To be fully clean, remove the old single-package installs in the plugin manager and restart DSH once.

> To install just one panel, use a git subdirectory spec: `git+https://github.com/AeolusJack/d01-suite.git#path:/packages/market-radar` (or `.../packages/d01-quant`).

### Local directory (for development)

Plugin manager → Add plugin → pick this repository root. DSH installs local directories as **links**, so source edits need no reinstall.

### Three plugin rows, one browser bundle

`cordis.patch.yml` inserts three rows, all required: `d01-suite` (mounts `host.js`, which puts `dsh.client` into the browser graph), `d01-suite/market-radar` (markets Host `/market-radar/api/*`), and `d01-suite/quant` (quant Host `/d01/api/*`). The browser bundle is generated from `packages/{market-radar,d01-quant,cockpit}/client.js`:

```bash
node scripts/bundle-client.mjs          # regenerate root client.js
node scripts/bundle-client.mjs --check  # check the committed client.js is up to date
```

**Do not edit the root `client.js` by hand.**

### Requirements

- DSH 1.x with the Web GUI, Node 18+ (the MCP control-plane tools need Node ≥ 22.5 for `node:sqlite`);
- No `pnpm install`: neither package declares npm dependencies;
- A local proxy if your network cannot reach Binance / East Money / Sina (see *Network & proxy*).

---

## Versions and updates

- The version lives in the root `package.json`; a release is a `vX.Y.Z` tag; history is in [CHANGELOG.md](CHANGELOG.md).
- The badge reads: installed version, the newest commit on the default branch, and that commit's version. When the published one is newer, an **Update** button appears.
- **Update** hands the reinstall to the plugin manager's `updateBundle`, the same path as a manual update. The first update pins the install from "follow branch" to a specific commit; later updates take the fast path.
- To roll back, pin the spec to that commit: `git+https://github.com/AeolusJack/d01-suite.git#<full 40-char commit>`.
- Three install shapes: **GitHub install** (self-updating), **local directory install** (edits apply directly, no badge), **single panel only** (no version badge).

---

## First run

### D-01 Cockpit

Five views: **Cockpit** (two-pane), **Markets**, **Quant**, **Research**, **Agent**.

- **Cockpit**: markets left, quant right; drag the divider; the header shows the run capsule (`running · equity X U`) and data freshness (`N stale sources`); the signal strip pins live open signals above the board.
- **Research**: pick a symbol → one fetch runs **normal / reverse** backtests side by side (trades, net PnL, win rate, drawdown, profit factor) — verify "does flipping this rule still hold".
- **Agent**: see control state (`native / pending / active / paused`), approve or reject an external AI's takeover request, read the audit log.

### D-01 Markets

Three tabs — **A-shares**, **Crypto**, **Perps**. Data is fetched per tab and on symbol change; refreshes every 30 s and pauses while the page is hidden.

- A-shares: index cards, sector heat grid (each cell names that sector's leader), advance/decline distribution, main-fund flow bars, gainers and net-inflow boards, limit-up ladder, leading concepts, attribution.
- Crypto: major-coin cards, candles (15m/1h/4h/1d), fear & greed with market-cap structure, breadth, **market-cap top 20**, gainers/losers/turnover boards, attribution.
- Perps: an equally weighted composite of 14 core US-equity contracts against a SPY baseline, an outlook block, sector strength, the full contract board (with annualised funding), live anomaly monitoring, a single-symbol forecast (entry, stop, targets, R:R, size per 10k U), and the global liquidity + event block.

### D-01 Quant

1. **Settings → Exchange keys**: paste an OKX or Binance API key (OKX also needs a passphrase), then **Test connection**.
2. Choose **Paper** or **Live** (live without keys runs in shadow mode).
3. Set **take profit % / stop loss % / horizon h / max trades**, then **Start**.
4. The round stops itself on target, stop, horizon or trade count, and writes a review plus next-round advice. Manual stop needs a second confirmation click.

Keys only need contract-trading permission — **never enable withdrawals**.

**Which rules voted is visible**: every symbol row expands into the live votes of that tick (`trend 0.60 · breakout 0.75 · funding 0.55`), and the review lists which rules actually carried the round.

**The stop walks up** (on by default): at 1R it moves to break-even, after 1.6R it trails 0.8R behind. Configure or disable it in `exitPolicy.trail`.

Everything else — trading notes, strategy library, pre-run AI review, tape brain, bankroll & sizing, defaults from history, replay provenance, export/import, keeping verdicts, trade notifications, extreme mode — is documented per version in [CHANGELOG.md](CHANGELOG.md).

### MCP (AI takeover)

Launch the stdio server:

```bash
node packages/d01-quant/mcp/server.js
```

Tools are exposed as `mcp__d01-quant__<tool>`. The 26 tools fall into four groups: **read face** (capabilities/status/snapshot/history/brain report/strategies/portfolio/risk budget/context/events), **pure compute** (backtest/parameter sweep/signal transform/cost estimate), **control plane** (request/renew/release control, submit brain report, submit/read decisions, claim/query tasks, query/cancel jobs), and **research notes**. Security boundaries: [`packages/d01-quant/mcp/README.md`](packages/d01-quant/mcp/README.md).

---

## Design notes

**The board is ordered by reading order, not by data source**: sector strength → leader position → money direction → sentiment level → one attribution sentence. All blocks share one visual language (red up / green down, sector heat, horizontal flow bars, hand-written SVG).

**The attribution is actually computed**: the bias score is a weighted, clamped value (−100…100) built from the same snapshot that draws the charts, so the picture and the explanation cannot disagree. Full formulas in [`packages/market-radar/docs/DETAIL.md`](packages/market-radar/docs/DETAIL.md).

**Quant turns "when must I switch off" into a product decision**: a round declares its exit before it starts, stops itself when reached, and marks open positions to market at that instant.

**Risk monitoring only stops when several bad signals agree**; a single breach only freezes new entries for 45 minutes. The banner names the trigger.

**Data hygiene first**: the crypto boards drop stablecoins, wrapped assets, tokenised equities and leveraged tokens; the movers board admits only pairs with ≥ $20M turnover and |move| ≤ 45%. Upstream failures fall back to the previous usable snapshot; East Money's quote cluster drops switch to Tencent + Sina equivalents.

---

## Network & proxy

Node's `fetch` ignores system proxy settings, so the plugins probe `MARKET_RADAR_PROXY` → `HTTPS_PROXY` → `ALL_PROXY` → `127.0.0.1:7897` / `7890` / `10809`, switch to a proxy when a direct call fails, and remember the choice. `/market-radar/api/health` reports the current proxy state.

- `api.binance.com` answers 451 in some regions; market data uses `data-api.binance.vision`.
- **Works without a proxy** (v1.6.0): "proxy only if known", then **always a direct attempt**, then a final proxy try; failures report both legs.
- **Upstream hiccups no longer blank the page**: every successful GET is cached to `~/.dsh/d01-market-radar/cache/` (6 h); a later failure returns 200 + `stale: {at, ageMs, error}`.
- East Money requires `Referer: https://quote.eastmoney.com/`; Sina requires `Referer: https://finance.sina.com.cn/` and serves GB18030 — both handled Host-side.

Full source list: [`docs/DATA-SOURCES.md`](docs/DATA-SOURCES.md).

---

## Layout

```
d01-suite/
├── package.json               # bundle manifest: dsh.bundle.patch + dsh.client
├── cordis.patch.yml           # three rows: d01-suite / market-radar / quant
├── host.js                    # bare-row host: puts dsh.client into the browser graph
├── client.js                  # browser bundle (generated)
├── scripts/bundle-client.mjs  # generator + --check
├── icon.svg  locale/{zh,en}.json
├── README.md / README.en.md / CHANGELOG.md / LICENSE
├── compatibility-matrix.json  # DSH/Node/upstream-commit compatibility matrix (spec 28.4)
├── docs/                      # ARCHITECTURE / DATA-SOURCES / STRATEGY-AUTHORING / PROGRESS / SPEC-GAPS
├── tests/                     # 161 regression tests (stop/import-export/transform/lifecycle/cost/lock/MCP/control/circuit/…)
└── packages/
    ├── cockpit/               # Cockpit Client source (two-pane + signal strip + research + agent views)
    ├── market-radar/          # "D-01 Markets"
    │   ├── index.js           #   Host: routes/cache/aggregation/attribution/circuit breakers
    │   ├── source-state.js    #   per-source circuit breaker (spec 15.4)
    │   ├── equity.js / macro.js / update.js / net.js
    │   └── client.js          #   Client source
    └── d01-quant/             # "D-01 Quant"
        ├── index.js           #   Host: /d01/api/* routes
        ├── client.js          #   Client source
        ├── mcp/               #   MCP stdio server (26 tools) + tools.js + server.js
        └── quant/             #   engine modules
            ├── engine.js / paper.js / risk.js / execution.js / archive.js
            ├── session.js / config.js / paths.js / runtime-lock.js
            ├── strategies.js / user.js / library.js / notes.js / export.js / importer.js
            ├── backtest.js / signal-transform.js / lifecycle.js / cost.js
            ├── control.js / agent-db.js / agent-control.js / dataset.js / providers.js
            └── venue.js / venue-okx.js / llm.js / context.js / ...
```

Runtime state lives **outside the plugin**, under the user home: `~/.dsh/d01-quant/state/` (overridable with `D01_STATE_DIR`), so upgrades and reinstalls never wipe keys, the paper book, the round in flight, or the execution trace. The archive directory (default `archive/` under the state dir) holds history, notes, strategy sources, and exports.

---

## Development

- Host side has no build: edit `packages/*/index.js`, then recompose the plugin row.
- Browser side shares one artifact: edit `packages/<pkg>/client.js` → `node scripts/bundle-client.mjs` → Client HMR updates.
- Self-check: `npm run check` (bundle --check + node --check ×4) and `npm test` (161 tests).
- Read-only, anonymous debug routes: `/market-radar/api/health|caps`, `/d01/api/health|snapshot|session|execution|catalog|archive|caps`.
- Release: bump `version` in the root `package.json`, add a `CHANGELOG.md` entry, commit, `git tag vX.Y.Z && git push --tags`, then write release notes on GitHub.

---

## Limits & disclaimer

- Market data is public and **read-only**; nothing reads an account, position or login state, and the board needs no API key.
- Live order placement uses your own exchange keys — risk and compliance remain yours; keys only need contract-trading permission, never withdrawals.
- Attribution and forecasts are rule-based factor weighting, not statistical fitting; they carry no news or earnings input, and are **not a promise of returns or investment advice**.
- Pre-IPO contracts (OPENAI / ANTHROPIC / OURA / MOONSHOT) have no public equity to price against, so basis and funding distort more easily.
- East Money's limit-up pool only has same-day data on trading days; on holidays it returns the previous session.

## License

[MIT](LICENSE) © 2026 AeolusJack
