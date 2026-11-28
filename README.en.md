# D-01 Markets & Quant — DeepSeek Harness plugin suite

![A-share board](docs/images/market-radar-cn.png)

Two [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) plugins that form one trading workflow:

| Package | Sidebar entry | Purpose |
| --- | --- | --- |
| [`packages/market-radar`](packages/market-radar) | **D-01 Markets** | *Read*: a three-tab board (A-shares / crypto / perps) with sector heat, single-name leaders, fund flows, market breadth, and a global-liquidity + event-calendar bias call — every block charted and explained. |
| [`packages/d01-quant`](packages/d01-quant) | **D-01 Quant** | *Act*: a contract execution panel with explicit take-profit / stop-loss / horizon goals, a regime-adaptive strategy mix, paper and live venues (OKX / Binance), a full execution trace, auto-review at stop, and an archive. |

One reads the tape, the other enforces discipline. They share one market feed (Binance TRADIFI perps + major-coin perps) and keep separate state directories, so leaving the board open never disturbs a running round.

- Node standard library only — **zero dependencies, zero build step**; every chart is hand-written SVG.
- All market data flows through anonymous read-only Host routes: no CORS in the browser, no request fingerprint leaked.
- Quant secrets stay on the local machine in `~/.dsh/d01-quant/state/config.json`; the panel only ever renders a mask.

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

The repository root **is** the bundle manifest (`dsh.bundle` in `package.json`), so pasting the repo URL installs both panels at once.

### From the GitHub URL (recommended)

DSH Web GUI → **Plugins** → **Add plugin**, paste:

```
https://github.com/AeolusJack/d01-suite
```

Or ask the agent to install `https://github.com/AeolusJack/d01-suite`. Both **D-01 Markets** and **D-01 Quant** show up in the left rail afterwards.

To install just one panel, use a git subdirectory spec: `git+https://github.com/AeolusJack/d01-suite.git#path:/packages/market-radar` (or `.../packages/d01-quant`).

### Post-install self-check (30 seconds)

1. Both **D-01 Markets** and **D-01 Quant** are in the left rail;
2. **D-01 Quant** shows four tabs: `Desk / Notes / Rules / Archive`;
3. A version badge (`v1.3.0`) sits in the panel header.

If step 1 fails the client entry did not mount. The usual cause is a **leftover single-package install** on the same machine (an old `@local/d01-quant` / `@local/market-radar` directory link): it owns the `d01-quant` locale name and the panel slot first, and the new bundle throws while mounting. This suite defends three ways — bundle-scoped locale namespaces (`d01-suite-quant` / `d01-suite-markets`), a failed locale register no longer aborts mounting, each panel mounts inside its own try/catch, and slots register at `priority: -1` to win over a stale entry — so the panels still appear. To be fully clean, remove the old single-package installs in the plugin manager and restart DSH once.

### Through Plugin Manager with a local directory

1. Open the DSH Web GUI → **Plugins** in the left rail → **Add plugin**;
2. Pick the package directory: `packages/market-radar` (board) and/or `packages/d01-quant` (quant);
3. Once enabled, **D-01 Markets** / **D-01 Quant** appear in the left rail.

DSH installs local directories as links, so source edits need no reinstall — recomposing the plugin row is enough.

### Through the agent

Ask the DSH agent:

> Install the two local plugin packages at `D:\path\to\d01-suite\packages\market-radar` and `D:\path\to\d01-suite\packages\d01-quant`.

The agent uses `plugin_manager` `install_bundle`, which installs and enables them.

### Requirements

- DSH 1.x with the Web GUI, Node 18+;
- No `pnpm install`: neither package declares npm dependencies;
- A local proxy if your network cannot reach Binance / East Money / Sina (see *Network & proxy*).

---

## Versions and updates

- The version lives in the root `package.json`; a release is a `vX.Y.Z` tag with notes, and the history is in [CHANGELOG.md](CHANGELOG.md).
- The badge in the panel header reads three facts: the installed version (from the shipped `package.json`), the newest commit on the default branch, and that commit's version. When the published one is newer, an **Update** button appears.
- **Update** hands the reinstall to the plugin manager's `updateBundle`, so a panel update and a manual update go through one code path. The reinstall restarts the plugin for a moment; the panel reconnects and treats a version change as success.
- About pinning: pasting the repository URL saves the dependency as the branch-following `github:AeolusJack/d01-suite`, and the plugin manager only updates a registry copy or a Git copy pinned to a full commit. So on the **first** update the panel runs the same remove → reinstall-at-commit → (restore the old spec on failure) sequence itself, which also pins the install; later updates take the fast path. A failure keeps the diagnostic in `last.error` of `/market-radar/api/update`, and the badge shows "Update failed".
- To roll back, pin the spec to that commit (`git+https://github.com/AeolusJack/d01-suite.git#<full 40-char commit>`); updating forward again works the same way.
- Three install shapes:
  - **GitHub install** (recommended for other people): the panel can update itself, and the first update pins the commit.
  - **Local directory install** (recommended for development): the badge says "local directory install — edits apply directly" and offers no update button, because editing files is faster than downloading.
  - **Single panel only**: `git+https://github.com/AeolusJack/d01-suite.git#path:/packages/market-radar` — a subdirectory plugin reads no root manifest, so it carries no version badge.

---

## First run

### D-01 Markets

- Three tabs — **A-shares**, **Crypto**, **Perps**. Data is fetched per tab and on symbol change; refreshes every 30 s and pauses while the page is hidden.
- A-shares: index cards, sector heat grid (each cell names that sector's leader), advance/decline distribution, main-fund flow bars, gainers and net-inflow boards, limit-up ladder, leading concepts, attribution.
- Crypto: major-coin cards, candles (15m/1h/4h/1d), fear & greed with market-cap structure, breadth, **market-cap top 20**, gainers/losers/turnover boards, attribution.
- Perps: an equally weighted composite of 14 core US-equity contracts against a SPY baseline, an outlook block, sector strength, the full contract board (with annualised funding), live anomaly monitoring (price / funding / basis / open interest / long-short ratio), a single-symbol forecast (entry, stop, two targets, reward-to-risk, size per 10k U), and the global liquidity + event block.
- The contract board falls back across three feeds — `Binance → OKX → Gate.io`. When Binance is unreachable from your network the panel switches to OKX automatically and says so in one line, including which data is missing (tokenised equities and open-interest history only exist on Binance); only when all three fail does the tab report an error.
- Click any row to point the forecast at that symbol; switch the candle interval on the right.

### D-01 Quant

1. **Settings → Exchange keys**: paste an OKX or Binance API key (OKX also needs a passphrase), then **Test connection** — latency, contract count and balance confirm it.
2. Choose **Paper** or **Live** (live without keys runs in shadow mode: decisions are logged, nothing is sent).
3. Set **take profit % / stop loss % / horizon h / max trades**, then **Start**.
4. While running the panel shows equity, distance to take-profit and stop-loss, marked-to-market positions, regimes and signals, and the execution trace.
5. The round stops itself on target, stop, horizon or trade count, and writes a review plus next-round advice. Manual stop needs a **second confirmation** click within 9 s.

Keys only need contract-trading permission — **never enable withdrawals**. The optional LLM overlay may nudge a net score (±0.3) or veto a symbol, but can never change stops or sizing; if it fails, the system falls back to pure quant immediately.

**Which rules voted is visible.** Every symbol row expands into the live votes of that tick (`trend 0.60 · breakout 0.75 · funding 0.55`), and the review lists which rules actually carried the round and how often each fired.

**The stop walks up** (on by default): at 1R the stop moves to break-even, after 1.6R it trails 0.8R behind. Getting stopped out is accepted — the trace records `stop-breakeven` / `stop-trail` — trading a little upside for no round trips. Configure or disable it in `exitPolicy.trail`.

### Trading notes (v1.3.0)

The second tab is **Notes**: fragmented insights, plans, reviews, mistakes and watch items, typed and tagged (plus an optional symbol), with search, filtering, inline edit and two-step delete. They live in `<archive dir>/notes/yyyy-mm.jsonl` — the **same archive directory** as the quant history and your custom strategies, so one setting moves all three.

**Export to disk**: the notes tab and the history tab write sessions / trades / equity / events / notes as JSONL + CSV + Markdown into `<archive dir>/exports/<timestamp>/` and show the path, ready to hand to a model or a spreadsheet.

### Strategy library (v1.3.0)

The fourth tab is **Library**: the seven built-ins plus any number of your own rules. Each rule can be toggled and weighted (0–2, where 0 means off); changes apply on the next tick without a restart. "New rule" accepts a `.mjs` file (or starts from a template) and **validates it on save, rolling back on failure**. One rule = one file in `<archive dir>/strategies/`, hot-reloaded by mtime, with per-file errors listed in the panel instead of breaking the engine. To have an AI write one, send it the prompt in [`docs/STRATEGY-AUTHORING.md`](docs/STRATEGY-AUTHORING.md) §6 together with your own trading logic.

### Pre-run AI review (v1.4.0)

Tick **AI review before start** next to the start button. The panel packs the last rounds, the trade tape and your notes into a **bounded** digest, asks the model what to change, and shows the proposal before anything runs: **Apply and start** or **Start without it**.

- Budget: 8 rounds, 12 notes, ≤ 11000 characters. Over budget, the oldest rounds go first, then the oldest notes — the modal always states what was sent (`3222 chars · 5 rounds · 60 trades · 2 notes`).
- The model may only touch: the negative-risk action (derisk / freeze / stop), close-on-stop, the three trailing-stop numbers, max trades, and **rule weights / on-off**. It can never touch sizing, leverage or exchange settings — that is a hard wall.
- Every proposal is stored in `<archive dir>/coach/<timestamp>.json`; applying it writes config and the strategy library, and its observations land in your notes tagged `AI复盘`, so the next review can see what it said last time.
- No key → a plain "no model key configured yet" message. Timeout or bad JSON → you can still start immediately.

The key goes in **Settings → Tape brain → Key** (defaults: `https://api.deepseek.com/v1`, `deepseek-chat`) and is shared with the in-run brain below.

### Tape brain (v1.5.0)

The in-run brain. It is **passive**: it only thinks while a round is live, every N minutes, and then decides whether a knob should move. It does not forecast prices or size positions — it answers "how much edge do I still have here, and should I keep playing with these parameters".

- **Cadence and budget**: Settings → Tape brain offers `5 / 15 / 30 / 60` minutes plus any custom value (min 3). "Max per hour" is a hard cap (default 6) so a long session cannot quietly burn tokens. The card header shows `cadence 10 min · used 2/6 this hour · last read 14:32 · next ~8 min`.
- **What it reads** — v1.5.0 replaced the old indicator list with four desks' worth of evidence:
  1. **Money**: stablecoin float and its one-week delta, total market cap and 24h change, BTC dominance, advance ratio and median move — fuel for the move;
  2. **Positioning**: the most crowded funding side, the symbols whose open interest is climbing, the top eight sectors, the 14-name tokenised-equity composite vs SPY, and the ready-made alerts — who is standing on the wrong side;
  3. **Weather**: Dow / Nasdaq / S&P / Hang Seng / Nikkei, gold and crude, plus high-impact events in the next 120 hours (ForexFactory calendar) — the outside world and its diary;
  4. **Yourself**: how long this round has run and how long it may still run, closed trades, win rate and profit factor, open P&L, risk state — plus your three latest notes and **its own previous verdict** (so it does not contradict itself every 15 minutes).
- **The output is auditable**: tape, who is wrong, my edge, disproof, and four knobs — entry bar (±20%), pause new entries (20 minutes), trailing-stop tightness (0.75–1.3×), per-symbol score nudge (±0.3). Sizing, leverage and exchange settings are out of reach.
- **It is allowed to say "no edge"**: that comes back as neutral with low conviction instead of a forced direction. Technical indicators are mostly harvested by someone, so they enter only as evidence of what others watch, never as a conclusion.
- Every call is stored in `<archive dir>/brain/<timestamp>.json` with the full brief, keeping the last 200 — you can always check what it actually saw.
- Style switches (balanced / contrarian / trend), and each knob can be revoked separately (e.g. allow the entry-bar nudge but forbid pausing entries).
- No key → the card says "the brain is not running: Settings → Tape brain, switch it on and paste a key". **Think now** triggers one extra call outside the cadence (still counted by the hourly cap).
- **Reasoning models (`deepseek-v4-pro` and friends) need a token budget**: they spend most tokens thinking, and a small budget returns a reasoning trace with no answer. The default is `max_tokens` 3000 with a 90s timeout; a truncated answer is retried once at double the budget (cap 8000). One real call takes 1–2 minutes and runs in the background, so stop-loss checks keep ticking and the verdict is applied on the next tick.

### Bankroll and sizing (v1.6.0)

"1% risk per trade" is only meaningful if the bankroll is real. It used to be a hard-coded 100k U, so a 7 U account still sized positions as if it had 1000 U to lose — sensible on paper, unfillable in practice.

**Settings → Bankroll and sizing**:

- **Manual** (default): type the bankroll for this run; works offline.
- **Follow venue wallet**: before each start we read OKX equity and take *use %* of it as this run's bankroll. If it cannot be read we fall back to the manual number and say why on the panel — never trade a fake book.
- The effective number is shown inline: `This run 2.9 U · venue 5.81 U × 50%`.
- If the paper book's bankroll differs from the plan by more than 2%, it is re-based at start (logged as `bankroll 100000 → 2.9 U`) so 1% risk, the per-order notional cap and max drawdown all use the real figure.

### Defaults from your history (v1.6.0)

Profit target / stop / cycle / trade cap are no longer fixed at 3% / 2% / 24h / 40.

- **Settings → From your history** takes the **median** of archived runs and shows it as a suggestion, together with the sample size and the *actual* average hours and closed trades (a better measure of your patience than the plan).
- It only suggests: nothing changes until you click **Use suggestion**, which writes `startGoals`; the start form follows it from then on, and you can recalculate anytime.
- With fewer than three clean runs it says so instead of inventing a number that looks like a default. Extreme-mode and experimental runs (target >12%, cap >200, cycle >48h) are excluded from the sample.

### Replay provenance (v1.7.0)

The backtest used to report a return with no indication of what it actually ran. The card now says it out loud:

`ran with · gate 0.24 · stride 1 · fees 4+2bp · trail 1R → 0.8R · rules off 1 · weights tuned 1`

- **Rules, weights, fees and trailing stops all come from the current settings.** A rule you disabled in the library is disabled in the replay, and a weight you tuned is the weight used (previously the replay quietly used defaults, which is why it never matched live behaviour).
- Stride defaults to 1 (every candle) instead of every other one, so a signal can no longer be skipped between samples.
- The trailing stop follows the same rules as live: breakeven at 1R, then 0.8R behind price after 1.6R; exits are labelled `stop / stop-breakeven / stop-trail / target / eod`.
- Known limits, printed on the card: single position, no funding, fills at candle extremes; A-share T+1 and price limits are not modelled; no tape-brain knobs. It describes the shape of these rules on this history — not a promise about live trading.

### Export and import (v1.7.0)

**Archive → Export all** now writes one bundle:

| File | Contents |
| --- | --- |
| `sessions.jsonl` / `sessions.md` | goal, outcome, stop reason and review notes per run |
| `trades.jsonl` / `trades.csv` | every fill, with fee, holding time and exit reason |
| `equity.jsonl` / `equity.csv` | equity-curve samples |
| `events.jsonl` | execution trace (watches, switches, risk actions) |
| `notes.jsonl` / `notes.md` | trading notes |
| `brain.jsonl` / `brain.md` | every tape-brain verdict (stance, conviction, knobs, tape read, counter-argument) |
| `strategies/*.mjs` + `strategies.jsonl` / `strategies.md` | strategy sources and metadata |
| `manifest.json` | `format: d01-suite-export`, version, origin, per-kind counts |

**Import uses the same shape**: at the bottom of the archive view, paste the export folder → **Check folder** (see what is importable and what is missing) → **Merge in** (adds only what is missing) or **Replace** (overwrites same-named files).

- Trades / equity / events are de-duplicated line by line before appending; notes merge by `id`, verdicts by timestamp; strategy sources are copied byte for byte, and a same-named file with different content is renamed to `-imported-<timestamp>.mjs` instead of silently overwriting your edit.
- Moving machines, backups, or merging a friend's history all go through this path.

### Keeping verdicts (v1.7.0)

**Settings → Tape brain → Keep verdicts**: on by default, keeps the most recent 200 (adjustable) with the current count next to it and a one-click **clear**. Each verdict is written to `<archive>/brain/` together with the brief it saw, so you can answer later what it was looking at. Turn it off and nothing is written — the judgement itself still happens.



### Trade notifications (v1.4.0)

**Settings → Notifications**: pick which events to push (stop loss / take profit / trailing stop / round end), then add channels by type:

| Type | Needs | Notes |
| --- | --- | --- |
| WeCom | webhook URL | group-robot URL, `msgtype: markdown` works too |
| ServerChan | SendKey | put it in the key field; the host builds `sctapi.ftqq.com` |
| PushPlus | token | same, builds `www.pushplus.plus` |
| Bark | `https://api.day.app/<device-key>` | device key alone also works |
| Telegram | bot token + chat_id | needs reachable `api.telegram.org` |
| Custom | any webhook URL | POSTs `{title, body, kind}` |

The same kind is sent at most once per 90 s (`notify.quietMs`) so a trailing stop does not spam you. **Send test** really sends one message; gateway errors such as `errcode 93000` are shown verbatim in the trace — WeCom and ServerChan answer HTTP 200 even on failure, so the body decides. Keys and webhook paths are masked in the UI, and saving with the mask left in place keeps the stored secret.

### Extreme mode (v1.4.0)

A mode for collecting data and stressing a strategy: **it keeps going until the clock runs out**. Take profit, stop loss and the trade cap do not end the round, and neither does the risk monitor (it degrades to "no new entries for 45 minutes").

- Tick **Extreme mode** next to the start button, or set the default in Settings → Extreme mode;
- Positions still open, close and get stopped out normally — only the round keeps running; it ends on the horizon and writes the review;
- Usable on live too, and that means "I accept continuous exposure for this window", so it is off by default and turns amber when enabled;
- Good for: collecting samples for the AI review, checking one rule set across regimes. Bad for: leaving on without a thesis.

---

## Design notes

**The board is ordered by reading order, not by data source**: sector strength → leader position → money direction → sentiment level → one attribution sentence. Three seconds to judge the tape, one layer down for detail. All blocks share one visual language (red up / green down, sector heat, horizontal flow bars, hand-written SVG) so no screen mixes two semantics.

**The attribution is actually computed.** The bias score is a weighted, clamped value (−100…100) built from the same snapshot that draws the charts, so the picture and the explanation cannot disagree. The full formulas for A-shares, crypto and perps — including the event penalty — live in [`packages/market-radar/docs/DETAIL.md`](packages/market-radar/docs/DETAIL.md).

**Quant turns "when must I switch off" into a product decision.** A round declares its exit before it starts, stops itself when reached, and marks open positions to market at that instant so the trace and the panel never disagree. Each of the seven strategies states what it is betting on, so a non-quant reader can still judge whether the logic matches their own view.

**Risk monitoring only stops a round when several bad signals agree** (since v1.3.0). Previously any single negative breach ended the round, which is why rounds appeared to stop "for no reason"; a single breach now only **freezes new entries for 45 minutes** (open positions keep their own stops and targets), and two or more distinct triggers are required to stop. The banner names the trigger.

**Data hygiene first.** The crypto boards drop stablecoins, wrapped assets (WBTC/WSTETH…), tokenised equities (NVDA/TSLA/SPY…) and leveraged tokens (3L/3S, SOXL family); the movers board only admits pairs with ≥ $20M turnover and |move| ≤ 45%, so micro-caps cannot hijack it. The composite index is aligned by timestamp before normalising, so it cannot invent fake swings. Upstream failures fall back to the previous usable snapshot; when East Money's quote cluster drops out entirely (only `push2*`, the website itself stays up) sectors, fund flow and the mover boards switch to equivalent Tencent + Sina sources, and the panel says so in one grey line instead of going blank. Each side of the movers board is filtered by sign before slicing to eight — on a broad rally it lists two real losers rather than padding with the smallest gainers.

---

## Network & proxy

Node's `fetch` ignores system proxy settings, so the plugins probe `MARKET_RADAR_PROXY` → `HTTPS_PROXY` → `ALL_PROXY` → `127.0.0.1:7897` / `7890` / `10809`, switch to a proxy when a direct call fails, and remember the choice per host for the process lifetime. `/market-radar/api/health` reports the current proxy state.

- `api.binance.com` answers 451 in some regions; market data uses the official mirror `data-api.binance.vision`.
- `fapi.binance.com` (perps) and CoinGecko usually need a proxy on restricted networks.
- **Works without a proxy (v1.6.0)**: previously any call marked `useProxy: true` skipped the direct attempt entirely and asked for a local proxy, so machines without one got `no proxy available` and the whole page 502'd. The order is now "proxy only if one is known", then **always a direct attempt**, then a final proxy try; failures report both legs. Perps data also has a Binance → OKX → Gate.io fallback chain.
- **Upstream hiccups no longer blank the page**: every successful `GET` is written to `~/.dsh/d01-market-radar/cache/<endpoint+query>.json` (kept 6 hours). A later failure for the same request returns **200 with the last payload** plus `stale: {at, ageMs, error}`, and the panel shows "Upstream unreachable — this is the last good payload: N min old".
- East Money (`push2.eastmoney.com`) requires `Referer: https://quote.eastmoney.com/`; Sina (`hq.sinajs.cn`) requires `Referer: https://finance.sina.com.cn/` and serves GB18030 — both handled Host-side.

See [`docs/DATA-SOURCES.md`](docs/DATA-SOURCES.md) for the full source list and measured availability.

---

## Layout

```
d01-suite/
├── README.md / README.en.md
├── LICENSE
├── docs/{ARCHITECTURE.md, DATA-SOURCES.md, images/}
└── packages/
    ├── market-radar/     # @local/market-radar  — "D-01 Markets"
    │   ├── index.js      #   Host: routes, caches, aggregation, attribution
    │   ├── client.js     #   Client: sidebar panel, all charts
    │   ├── equity.js     #   US TRADIFI perps + major-coin perps
    │   ├── macro.js      #   global liquidity + event bias
    │   ├── net.js        #   HTTP client with proxy probing
    │   ├── cordis.patch.yml, locale/, docs/DETAIL.md
    └── d01-quant/        # @local/d01-quant    — "D-01 Quant"
        ├── index.js      #   Host: /d01/api/* routes
        ├── client.js     #   Client: quant panel
        ├── quant/        #   regime, strategies, paper, engine, venues,
        │                 #   risk, archive, config, execution …
        └── cordis.patch.yml, locale/, docs/DETAIL.md
```

Runtime state lives **outside the plugin**, under the user home: `~/.dsh/d01-quant/state/` (`config.json`, `session.json`, `paper.json`, `execution.json`, and the default `archive/`), overridable with `D01_STATE_DIR`.

> Why this matters: a bundle is installed into the DSH profile's `node_modules`, and both `remove_bundle` and the panel's **Update** button delete that directory before installing the new version. The state used to live there, so **every upgrade wiped the keys, the paper book, the round in flight and the execution trace** (fixed in v1.4.1). It now follows the home directory, so upgrades and reinstalls leave it alone; the first run copies the old in-package folder over once and drops a `.migrated` marker.

---

## Development

- No build step: edit `index.js`, then recompose that plugin row in DSH; `client.js` changes reach open pages through Client HMR.
- Syntax check: `node --check packages/market-radar/client.js`.
- Read-only, anonymous debug routes: `/market-radar/api/health`, `/market-radar/api/cn|crypto|equity|macro|update`, `/d01/api/health|snapshot|session|execution|catalog|archive`.
- Release: bump `version` in the root `package.json`, add a `CHANGELOG.md` entry, commit, `git tag vX.Y.Z && git push --tags`, then write the release notes on GitHub (the panel update badge reads the newest commit on the default branch).

---

## Limits & disclaimer

- Market data is public and **read-only**; nothing reads an account, position or login state, and the board needs no API key.
- Live order placement uses your own exchange keys — risk and compliance remain yours.
- Attribution and forecasts are rule-based factor weighting, not statistical fitting; they carry no news or earnings input, and they are **not a promise of returns or investment advice**.
- Pre-IPO contracts (OPENAI / ANTHROPIC / OURA / MOONSHOT) have no public equity to price against, so basis and funding distort more easily.
- East Money's limit-up pool only has same-day data on trading days; on holidays it returns the previous session.

## License

[MIT](LICENSE) © 2026 AeolusJack
