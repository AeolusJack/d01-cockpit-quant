# D-01 · Market & Quant Cockpit

D-01 is a set of DeepSeek Harness quant plugins: market reading, disciplined execution, market brain, event and experience evolution, all in one cockpit. An MCP server opens the read side and the paper-trading decision flow to external AI.

Everything runs locally; the host side uses the Node standard library, and the browser side ships as one bundle. Keys, the paper ledger and review data stay on your machine.

Besides the DSH plugin, the repository also ships a **standalone macOS app** (`D-01 Cockpit.app`) that reuses the same host and UI. Core design and trading logic: [`docs/CORE-DESIGN.md`](docs/CORE-DESIGN.md); packaging: [`docs/DESKTOP-APP.md`](docs/DESKTOP-APP.md).

![Cockpit split screen](docs/images/market-radar-cn.png)

---

## Install

The repo root `package.json` is a bundle manifest (`dsh.bundle`), so you can point DSH's plugin manager straight at the repository.

**Option 1: GitHub URL (recommended)**

DSH → Plugins → Add plugin → paste:

```
https://github.com/AeolusJack/d01-suite
```

Or tell the Agent: install the D-01 bundle from `https://github.com/AeolusJack/d01-suite` and enable it.

After install you get one entry in the left sidebar, **D-01 Cockpit · 量化**. It opens to the market + quant split screen; the top bar switches between Cockpit / Market / Quant / Research / Agent.

**Self-check**

1. The left sidebar has exactly one entry: **D-01 Cockpit · 量化**;
2. It opens on Cockpit/Quant, the top bar switches five views, and run status / data freshness stay visible;
3. The version badge in the top-right shows the installed version and prompts when an update is available.

If you only want one panel, install the git sub-directory: `git+https://github.com/AeolusJack/d01-suite.git#path:/packages/market-radar` (or `packages/d01-quant`).

**Option 2: local directory**

Plugins → Add plugin → select this repository root. DSH installs it as a link, so source edits take effect without reinstalling.

**Environment**

- DSH 1.x (Web GUI)
- Node ≥ 22.5 (the SQLite memory host uses `node:sqlite`)
- No npm dependencies, no `pnpm install` needed
- A local proxy is required if Binance / Eastmoney / Sina are unreachable — see "Network and proxy" below

---

## Standalone macOS app

`apps/desktop/` is an Electron shell, not a second implementation:

- reuses the `packages/d01-quant/index.js` host routes, engine and memory;
- reuses the root `client.js` Cockpit UI;
- keeps using `~/.dsh/d01-quant/state`, shared with the DSH plugin;
- single-writer lock: while D-01 inside DSH is running, the app opens read-only.

```bash
cd apps/desktop
npm install
npm run start       # development
npm run dmg         # universal .app + DMG
```

Artifacts land in `apps/desktop/dist/`. Current version **1.0.6**, Intel + Apple Silicon,
ad-hoc signed and not notarized. Architecture, boot path, build pipeline, security
boundary and verification checklist: [`docs/DESKTOP-APP.md`](docs/DESKTOP-APP.md).

---

## What you get

### Cockpit

Cockpit puts market, quant, market brain, events and experience under one top navigation. The run desk keeps status, equity, data freshness and the live entry signal visible. The legacy draggable split view is retained as a compatible layout inside Cockpit.

### D-01 Market

Three tabs — A-shares, crypto, futures — loaded on demand, refreshed every 30 s, paused while the page is hidden.

- **A-shares**: index cards, sector heat (leaders inside each box), advance/decline distribution, main-force flow, gain/net-inflow rankings, limit-up ladder, leading concepts, attribution.
- **Crypto**: majors, K-line (15m/1h/4h/1d), fear & greed, market cap structure, breadth, market-cap top 20, movers.
- **Futures**: equal-weight index of 14 US-stock perpetuals, market outlook, sector strength, full contract board (with annualized funding), movement monitor, single-symbol forecast (entry / stop / target / R:R / size per 10k U).

### D-01 Quant

Declare four boundaries for the round first: take-profit %, stop-loss %, duration, max trades. Press Start and the engine runs; it stops itself at the boundary, writes a review and suggests the next round.

- **Execution**: target-driven contract trading. Positions, equity, progress, signals and fill history are all on the panel; the stop banner names which boundary fired.
- **Trailing stop**: at 1R the stop moves to breakeven, then trails at 0.8R after 1.6R. On by default, configurable.
- **Risk monitor**: stops only when several bad signals coincide; a single breach freezes new entries for 45 minutes.
- **Market brain**: triggered passively while running, at a set interval, adjusting only four knobs (entry threshold, pause new entries, trailing tightness, per-symbol net-score nudge). It cannot touch positions or leverage, and every judgment is persisted and auditable.
- **Holding lifecycle**: positions older than the configured maximum send an IM notification first (WeCom / Feishu / Telegram and other connected channels) to give you a window to intervene; without intervention, they are force-closed at the deadline.
- **Evolution & experience**: trajectory graph, time river, experience cloud, rules and blind spots, experience validation; events and scenarios are auto-extracted, auto-confirmed and manually deletable.
- **Research lab**: one data fetch, two backtests — normal and reversed — compared side by side; also supports threshold parameter sweeps.
- **Costs**: every close records the round-trip fee, slippage and funding at fixed-point precision.

### Optional YUANSHI model bridge

D-01 uses two model families through a separately running YUANSHI model service: `engine=ys` (the 43-factor, 1h-bar, 8h-horizon three-seed perps ensemble; matured outcomes flow back to train challengers) and `engine=mtf` (multi-timeframe `3m`–`24h` price/volume models with optional multi-interval context inputs, trained and activated per `(timeframe, horizonBars)`). The service only returns direction, expected return, upside/downside risk and relative size; accounts, risk, the paper ledger and execution stay in D-01.

- **Off by default**: `yuanxi.enabled=false`; `advisory` only records and displays forecasts, while `primary` lets the active model own direction for covered crypto perps (BTC/ETH/SOL/BNB). The market brain keeps veto / freeze / trail only and cannot flip the model.
- **Scripts**: `scripts/start-yuanshi.ps1` starts the service; `scripts/start-yuanshi-paper.ps1` starts the service and a headless paper runner (defaults: `mtf`, `12h`, 1-bar horizon) and never changes `trading.mode` to `live`. `stop` / `status` / `yuanshi-mtf-train` wrappers and their `.sh` counterparts are included; the runner refuses live mode and needs the runtime lock.
- **Current status**: on the 2026-12-17 default data with the default multi-interval contexts, only `12h|1` passed the validation gate; the other seven timeframes are `rejected` and are not tradable. `15m`/`5m`/`8h` direction accuracy improved over the no-context baseline, but their after-cost mean return is still negative. The no-context baseline also passed only `12h|1`; the old paper record comes from that baseline. The `ys` perps research result for Nov–Dec 2026 was negative. Auto-promotion and live trading are off by default; the gate is a single hold-out screen, not a return promise.

Usage: [YUANSHI quick start](docs/YUANSHI-QUICKSTART.md) (Chinese) · [`ys` data flow and contract](docs/YUANSHI-INTEGRATION.md) · [multi-timeframe](docs/YUANSHI-MULTI-TIMEFRAME.md).

### AI takeover (MCP)

`packages/d01-quant/mcp/server.js` is a stdio MCP server that exposes the quant engine's read, compute and control surfaces to external AI (Claude Code, DSH, etc.).

- **Read**: capabilities, status, snapshot, history, brain report, strategies, portfolio, risk guards, context, events
- **Compute**: backtest, parameter sweep, signal transform, cost estimate, paper replay
- **Control**: request / renew / release takeover, submit brain report, submit / read decision, claim task, get / cancel job
- **Notes**: append research notes

27 tools. Run it with:

```bash
node packages/d01-quant/mcp/server.js
```

Tools are named `mcp__d01-quant__<tool>`. Takeover follows a `native → pending approval → active → paused` lease state machine and always requires human approval; decisions pass a deterministic risk gate, `live` is always rejected, and a model's self-reported confidence never buys risk budget. See [`packages/d01-quant/mcp/README.md`](packages/d01-quant/mcp/README.md) for the safety boundary.

---

## Support & community

If this is useful to you, a Star is appreciated. Questions and strategy talk are welcome in the Feishu group.

- **GitHub**: https://github.com/AeolusJack/d01-suite
- **Feishu group** (scan to join):

![Feishu group](docs/images/feishu-group.png)

- **Sponsor** (USDT on-chain, BEP20, minimum 0.1 USDT):

```
Network: BNB Smart Chain (BEP20)
Address: 0xfE309e458bbd7227b41197Ea4Aa2E8BF8aEfb50F
```

![BiyaPay USDT](docs/images/biyapay-usdt.png)

---

## Screens

**A-shares: sector heat, leaders, flow, sentiment, attribution**

![A-shares tab](docs/images/market-radar-cn.png)

**Crypto: majors, K-line, sentiment, market-cap board, movers**

![Crypto tab](docs/images/market-radar-crypto.png)

**Futures: composite index, sector strength, funding, forecast**

![Futures tab](docs/images/market-radar-equity.png)

**Quant: target, run, auto-stop, review**

![Quant panel](docs/images/d01-quant.png)

---

## Version and updates

- The version lives in the root `package.json` (currently `3.4.5`); the macOS app version lives in `apps/desktop/package.json` (currently `1.0.6`). Releases are tagged `vX.Y.Z`, history in [CHANGELOG.md](CHANGELOG.md).
- The badge in the panel's top-right shows the locally installed version, the latest GitHub commit and that commit's `package.json` version. When behind, an Update button appears.
- Update goes through DSH's `updateBundle`, the same path as manual updates in the plugin manager. The first update pins the install from the branch to a specific commit.
- Roll back by pinning the spec to that commit: `git+https://github.com/AeolusJack/d01-suite.git#<full commit>`.

---

## Design notes

**The board is ordered by how you read the market, not by data source.** Sector strength → leader position → flow direction → sentiment → attribution. Every block shares one visual language (red-up/green-down, sector heat, horizontal flow bars, hand-written SVG).

**Attribution is computed.** The sentiment score is a weighted, clipped value (−100…100); every number comes from the same snapshot, so the chart and the explanation cannot contradict each other. Formula in [`packages/market-radar/docs/DETAIL.md`](packages/market-radar/docs/DETAIL.md).

**Quant is about knowing when to stop.** Each round declares four boundaries and stops itself at them, writing a review and next-round suggestions. The risk monitor stops only when several bad signals coincide.

**Data credibility first.** Crypto uses a three-level fallback (`Binance → OKX → Gate`) with an independent circuit breaker per source (5 consecutive failures → 60 s open), replays the last good snapshot and marks it `stale` on disconnect. The gainers board filters micro-cap noise; on broad up days it shows nothing rather than padding with the smallest losers.

---

## Network and proxy

Node's `fetch` ignores the system proxy, so the plugin probes: `MARKET_RADAR_PROXY` → `HTTPS_PROXY` → `ALL_PROXY` → `127.0.0.1:7897 / 7890 / 10809`. It falls back automatically and remembers the choice; `/market-radar/api/health` shows the proxy state.

- `api.binance.com` returns 451 in some regions; market data goes through `data-api.binance.vision`
- Works without a proxy too: try proxy first, then direct, and report both errors
- A short upstream outage does not blank the page: successful responses are cached for 6 hours and served as `200 + stale` with an age label
- Eastmoney needs `Referer`, Sina needs `Referer` + GB18030 — handled on the Host side

Full source list in [`docs/DATA-SOURCES.md`](docs/DATA-SOURCES.md).

---

## Layout

```
d01-suite/
├── package.json               # bundle manifest: dsh.bundle.patch + dsh.client
├── cordis.patch.yml           # three plugin rows: d01-suite / market-radar / quant
├── host.js                    # bare row host: lets dsh.client enter the browser graph
├── client.js                  # generated browser bundle (do not edit)
├── scripts/bundle-client.mjs  # generator + --check
├── scripts/yuanshi-*          # YUANSHI service / training / paper-runner wrappers + yuanshi-control.mjs
├── icon.svg  locale/{zh,en}.json
├── README.md / README.en.md / CHANGELOG.md / LICENSE
├── compatibility-matrix.json  # DSH/Node/upstream commit matrix
├── docs/                      # CORE-DESIGN / ARCHITECTURE / DATA-SOURCES / STRATEGY-AUTHORING / PROGRESS / SPEC-GAPS / YUANSHI-*
├── apps/desktop/              # standalone macOS app (Electron, reuses host/UI)
    ├── tests/                     # 396 regression tests
└── packages/
    ├── cockpit/               # cockpit client source (split screen, signal strip, research, agent, about)
    ├── market-radar/          # panel "D-01 Market"
    │   ├── index.js           #   host: routes/cache/aggregation/attribution/breakers
    │   ├── source-state.js    #   per-source circuit breaker
    │   ├── equity.js / macro.js / update.js / net.js
    │   └── client.js          #   client source
    └── d01-quant/             # panel "D-01 Quant"
        ├── index.js           #   host: /d01/api/* routes
        ├── assets/            #   Feishu group / sponsor QR codes
        ├── client.js          #   client source
        ├── mcp/               #   MCP stdio server (27 tools)
        └── quant/             #   engine modules
            ├── yuanxi/        #   YUANSHI bridge: ys 8h / mtf multi-timeframe; collect / protocol / cache / learning (off by default)
            ├── engine.js / paper.js / risk.js / execution.js / archive.js
            ├── session.js / config.js / paths.js / runtime-lock.js
            ├── strategies.js / user.js / library.js / notes.js / export.js / importer.js
            ├── backtest.js / paper-run.js / signal-transform.js / lifecycle.js / holding-policy.js
            ├── cost.js / control.js / agent-db.js / agent-control.js / decision.js
            ├── dataset.js / providers.js / venue.js / venue-okx.js / llm.js / context.js
            └── ...
```

Runtime state lives in the user home directory at `~/.dsh/d01-quant/state/` (override with `D01_STATE_DIR`), never in the plugin directory — upgrades and reinstalls do not lose keys, the paper ledger or a running round. The archive directory (default: `archive/` under the state directory) holds history, notes, strategy source and exports.

---

## Development

- Host side has no build: edit `packages/*/index.js`, reload the plugin row;
- The browser side is one artifact: edit `packages/<pkg>/client.js` → `node scripts/bundle-client.mjs` → wait for Client HMR;
- Checks: `npm run check` (bundle --check + node --check) + `npm test` (396 tests);
- Debug endpoints (read-only, anonymous): `/market-radar/api/health|caps`, `/d01/api/health|snapshot|session|execution|catalog|archive|about|caps`;
- Release: bump `package.json` `version`, update `CHANGELOG.md`, commit, `git tag vX.Y.Z && git push --tags`, write the GitHub release notes.

---

## Boundaries and disclaimer

- Market data comes from public endpoints, read-only. No account, position or login state is touched, and no API key is needed.
- Live ordering on the quant side uses your own exchange key; risk and compliance are your responsibility. The key only needs contract-trading permission — do not enable withdrawals.
- Attribution and forecasts are rule-based factor weighting, not statistical fitting and not news/fundamentals. They describe relative positioning and risk parameters, not a return promise, and are not investment advice.
- Pre-IPO contracts (OPENAI / ANTHROPIC / OURA / MOONSHOT) have no listed equity to compare against, so basis and funding are more prone to distortion.
- The eastmoney limit-up pool only has same-day data on trading days; on holidays it returns the previous trading day.

## License

[MIT](LICENSE) © 2026 AeolusJack

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
