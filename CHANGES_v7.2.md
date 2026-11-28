# v7.2 (app m1.7): stale-quote fix and M16 strategy in the live bot

The pre-change file is `index.before-stale-fix.html`. All changes are in `index.html` and `sw.js`.

## 1. Stale-quote and out-of-order warnings

| Cause | Effect | Fix |
|---|---|---|
| Delta's 1-minute candle carries the coin's *last trade* time (30–100 s old for quiet coins) and overwrote the ticker's fresher time | Quiet coins flipped to STALE between tickers; BTC regime showed "UNAVAILABLE · BTC quote stale" | A candle never moves a price's source time backwards (`ingestBar`) |
| For busy coins the candle time was *newer* than the next ticker | The whole ticker was rejected (~200 "out-of-order" per minute), losing its bid/ask, funding and mark | An older update keeps its book/funding/mark fields and only skips the price (`ingest`) |
| Delta's candle endpoint returned a candle starting ~30 s after the local clock | A future source time made quotes "not fresh" at startup and every later REST ticker look out of order | `candleTs` never returns a future time; future candles are skipped |
| REST tickers fired at connect time landed after the stream's own tickers | 26–52 warnings at every start | The REST reply is dropped once the stream is live (`pollDeriv`) |
| Delta can silence the `v2/ticker` channel while candles and heartbeats keep the socket alive (seen with several tabs streaming) | Every quote went STALE with no error | Ticker watchdog: resubscribe after 15 s of silence, reconnect 15 s later if still silent |
| The mobile build re-dated ticker times to the receipt time | Hid real lag, against the app's own v4 rule | Removed; Delta's ticker lag is under 3 s, well inside the 15 s limit |

"Out-of-order" now counts only real ordering faults: a late REST reply, or one channel going backwards in time by more than the stream stale limit.

## 2. M16 (4h Donchian breakout) in the live bot

The validation engine (`CXVAL`) embedded in the app is byte-identical to the one that passed C1–C10 (SHA-256 `1e7faaad…`). The live bot did **not** run those rules. It fed Donchian entries into the 5-minute scanner's exits and limits:

| Rule | Validated M16 | Live bot before | Now |
|---|---|---|---|
| Max hold | 30 days | **180 minutes** (scanner `maxHold`) | 30 days |
| Daily exit | none | **23:45 UTC** (scanner `exitBy`) | none |
| Trailing stop update | each closed 1-hour bar | each 1-minute bar | each hour close (`donStep`) |
| Coins | BTC ETH SOL XRP ADA DOGE | first 25 listed | the 6 validated coins |
| ATR length | 14 | scanner `atrN` setting | 14 |
| Channel | 55 consecutive 4h candles, no gap | gaps allowed | no gap |
| Risk per trade | 0.5% of equity | 1–2.5% of fixed capital | 0.5% of capital + closed P&L |
| Exposure cap | 2× | 5× | 2× |
| Kill switch | 30% drawdown | 10% | 30% |
| Loss cooldown, sector cap, trades/day cap, high-vol size cut | none | applied | not applied |
| Open trades after reload / mode switch | n/a | **lost** (in memory only) | saved and restored (`donOpen`) |

Unchanged on purpose: the 3% daily loss stop (extra safety), the stale-quote block on new entries, paper-only mode, and the 30-trade forward test before real money.

The bot screen shows an M16 status line: the channel distance for each coin, open trades, the next 4h close and the rules.

## 2b. Why the 360 scanner never traded: candles closed late

Delta only sends a coin's next 1-minute candle when that coin next trades, and the app treated a candle as closed only when the next one arrived. For most coins that came seconds to minutes after the minute ended, so the 5-minute decision ran late and the "decision late" gate blocked it. On 21 Nov 11:45 UTC, all 4 coins that reached the score (BNB +70, AAVE +52, AVAX +47, …) were blocked this way. A minute with no trade at all could also skip the decision entirely.

Fix (`closeDueBars`, `ingestBar`):
- 2 s after each minute ends, every coin's finished bar is closed on the clock.
- While the stream is live, a minute with no trade becomes a flat zero-volume bar.
- A later update for an already-closed bar refreshes its data but never fires a second decision.
- Finished history bars from the backfill never fire a decision.

Result: at the 11:50 UTC close the bot decided 2 s after the close and opened 2 paper trades (BNB long, UNI long).

The coin list was also fixed:
- **M16 mode:** it shows M16's channel position, low/high levels and distance to a breakout, instead of "READY" next to a channel number.
- **360 mode:** a coin whose last decision was a no-trade shows **BLOCKED** with the reason, instead of "READY".

## 2c. Positions lost on reload, and other bookkeeping bugs

| Bug | Effect | Fix |
|---|---|---|
| 360 bot trades lived only in memory | After any reload the journal still held the open paper position (P&L kept moving) but nothing watched its stop: it could never close; the Bot tab showed "No open scanner positions" | All open bot trades are saved (`openSig`) and restored; any open bot position in the journal that no trade manages is adopted back under its own stop, with its holding time counted from entry |
| Bot switched itself off on every reload | On a phone it stopped trading whenever the app was reopened | A running paper bot resumes by itself after a reload (`autoRun`); Stop clears it |
| Bot log lost on reload | No record of what happened | Last 200 lines kept |
| Closing a bot position by hand left the bot's trade open | Shown as open in the Bot tab; blocked new signals on that coin until its stop or time exit | The hand close also ends the bot's trade |
| Account "available funds" used 1× margin for paper perps | Showed −$25,929 with two positions the risk engine sized for 5× | Paper perps use the Settings leverage, like the risk engine |
| Bot log printed the signal price as the fill | Log said 529.15 while the position entered at 529.41 (slippage) | Log shows the fill, the signal price, the risk and the position size |
| Reset paper left saved trades | Could restore stale trades after a reset | Reset clears them |

**Max position size (new setting, `risk.maxPosPct`, default 100):** one position is never bigger than this % of capital.

With the 1% risk budget and the 360 scanner's tight stops (~0.4%), a single trade was sized at about 2.5× the account (BNB $25,253 on $10,000). The cap applies in `checkPlan`, so it covers both bot and manual plans, and the warning shows the reduced risk.

Test: a BTC long at 58,207 with stop 57,975 is capped at 0.171 BTC ($9,953), risking $39.67 instead of $99.99. Change it under Settings → "Max size of one position".

**No trade-count limits (requested 21 Nov):**
- `risk.maxOpen`, `risk.maxTrades` and `risk.maxPerSector` now accept 0 = no limit, and 0 is the default. The loss cooldown (`sig.lossCool`) defaults to 0 (off).
- The backtest risk engine treats 0 the same way; before, 0 would have blocked every trade.
- M16 keeps its validated 3-trade limit.

Still in force: risk per trade, max position size, max total exposure (500% = 5× capital, about 5 positions of $10k), the 3% daily loss stop and the 10% kill switch.

**Related fixes:**
- **Untaken signals release their coin.** A signal the bot does not take now frees the coin at once. Before, it stayed "tracked" for up to 3 h and stopped that coin from signalling again.
- **Holding time comes from the clock.** Before, a reload reset it to 0, so the 30-minute time stop never fired and a +$100 BNB trade was never booked. It booked +$85.54 once fixed.
- **Each position shows its next exit** in the Bot tab: the profit-lock price, minutes to the time stop, and when it closes.

Test: at 12:35 UTC the bot opened a 4th position (AAVE long) with 3 already open.

**Take profit (requested 21 Nov):**
- New setting `sig.takeProfit`, default 1%. A 360 trade is booked when price reaches entry +1%: checked on every price tick, and on each bar in the pure `scanStep`, so backtests use the same rule. M16 is unchanged.
- **Book profits now** button (Bot tab): closes every open paper position that is in profit after charges, at the current price. The bot keeps running.
- First use, 12:42 UTC: BTC +$30.63, BCH +$20.04, BNB +$12.46, total +$63.13.
- The "locked" label now shows the protected gain after fees (about break-even), not before fees. Example: AAVE showed "+0.26%" but closed at −$14.70 when price fell through the lock level between two 5-second price updates.

**Plan update from the first 12 paper trades (21 Nov, 17:20–18:20 IST):**
- 7 closed: 4 wins, 3 losses, net +$72.11.
- Gross ≈ +$173, fees $101 (58% of gross).
- Stops were about 0.4% against 0.22% round-trip charges; one BNB stop-out lost $57.59 on $40 planned risk (−1.43R).
- BNB was re-bought 3 min after being booked and stopped out.
- NEAR $152, APT $1 and LDO $0 positions were opened when the 5× exposure limit was nearly full.

Changes:
1. **Wider minimum stop:** `sig.minStopPct` 0.3% → 0.6%, so the stop is about 3× the charges. With the 1% take profit that gives about 1.7:1 reward to risk.
2. **Fees inside the risk budget** (`checkPlan`): size = budget ÷ (stop distance + round-trip charges per unit), so a stop-out loses about the planned amount. The form shows the split.
3. **No dust positions:** when the exposure limit leaves room for less than half the planned size, the trade is skipped, not shrunk.
4. **Re-entry pause:** new setting `sig.reCool`, default 30 min. A coin whose trade just closed cannot be traded again for 30 min; it shows as BLOCKED with the reason.

Caveat: 7 trades prove nothing statistically. These changes follow the trade mechanics and the v6 12-month backtest (wider stops lost less), not today's results. Re-analyse after about 50 trades.

**24/7 scanner (requested 21 Nov):**
- **Cut-off and nightly close can be off.** `sig.cutoff` ("No new triggers after") and `sig.exitBy` ("Close all trades at") accept `off`. With `off` there's no 20:00 UTC entry cut-off and no 23:45 UTC forced close; trades end by stop, take profit, lock, trail, time stop or max hold (180 min).
- **No blind spot after midnight UTC.** The score used to need about 80 minutes of fresh candles after 00:00 UTC (05:30–06:50 IST dead zone). The last 300 one-minute bars of the previous day (`prevBars`) are now kept and placed in front of today's for the score inputs; VWAP stays the day's session.
- Tested in Node: the score is ready 10 minutes after midnight with yesterday's bars, and not ready without them.
- Engine set back to the 360 score with cut-off and close both off. At 19:45 IST it opened LTC short and AVAX short.
- The "Keep this app open on screen" limit still applies: a browser pauses a background tab.

**VWAP bug:** VWAP needed a trade in the first 2 minutes after 00:00 UTC. 15 of 25 coins had no Breakout/VWAP input (20% weight) and no chase gate all day. It now accepts up to 120 quiet minutes (minutes without trades carry no volume). Result: 0 coins missing.

**4h trend input (tested 21 Nov, kept OFF):**
- New score input `trend`: the last 4 h move over its normal noise, z/2 clamped to ±1. It uses yesterday's tail, so it's available all day; the backtest now also carries yesterday's tail between replayed days.
- Setting `sig.wTrend` (Weight: 4h trend), default 0.
- Same 30 days of Delta 1-minute data, 26 coins, current safe settings, kill switch and daily stop lifted for the test only:

| Run | Trades | Win | Expect. R | PF | Out-of-sample R | Net |
|---|---|---|---|---|---|---|
| A: trend weight 0 | 1,339 | 31.0% | −0.340 | 0.31 | −0.241 | −$39,830 |
| B: trend weight 25 | 1,184 | 31.8% | −0.314 | 0.35 | −0.245 | −$32,843 |

- It helped a little in-sample, made no difference on the unseen last 30% of days, and both versions lose heavily, so the weight stays 0.
- A structural finding from the same runs: the 1% take profit caps winners at about +0.55R while losers average −0.73R.

**Choppiness filter (tested 21 Nov, kept OFF):**
- New gate `sig.chopMax` (0 = off). It skips a signal when the coin's 14-bar Choppiness Index is above the setting; the Score flow shows it as a check.
- Same 30 days of Delta 1-minute data, current settings, limits lifted for the test only:

| Run | Trades | Win | Expect. R | Out-of-sample R |
|---|---|---|---|---|
| A: off | 1,046 | 30.6% | −0.343 | −0.245 |
| B: skip above 61.8 | 1,036 | 30.5% | −0.344 | −0.241 |
| C: skip above 50 | 906 | 30.4% | −0.353 | −0.253 |

- Momentum signals rarely fire in choppy markets, so the filter removes almost nothing at 61.8 and slightly worse trades at 50. The setting stays 0.
- An indicator survey on the same day (5-min BTC/ETH/SOL/XRP): Stochastic and Williams %R correlate 1.00; RSI and CCI correlate about 0.8 with the existing Momentum input. The Delta chart indicators mostly repeat what the score already contains.

**Memory on disk (22 Nov):** on 22 Nov the browser profile was reset between sessions and every paper trade and setting from 21 Nov was lost, because they lived only in localStorage.
- `serve_cx.py` (next to this folder) replaces `python -m http.server`. It serves the app on 127.0.0.1:8790 and adds `GET/POST /api/state`, which stores the app's values in `cx_data\state.json`. The write goes through a temp file and replace, and a daily copy is kept in `cx_data\backup` (last 30).
- POSTs are accepted only from the page's own origin, at most 8 MB, with whitelisted key names. Each value carries a save time and newer always wins.
- In the app, `DISK` reads the file once at startup (synchronously, before any setting is read) and restores every value the browser is missing or holds older. `store.set` then also queues the value to disk (batched about 1.5 s; retried if the server is down; flushed on page hide). On the first run it copies what the browser already has.
- On GitHub Pages or file:// `DISK` is null and nothing changes.
- The Bot tab note shows "💾 saved to disk HH:MM IST" (or the error).
- Test: wiped localStorage (10 keys → 0) and reloaded. All 10 keys came back, settings were exact, the bot resumed by itself and the log history was intact.
- Start: double-click `start_terminal.bat`, or let the Claude preview use `.claude\launch.json`, which now runs serve_cx.py.
- `ws.send` is now guarded with `readyState===1` in the ticker watchdog and on coin selection.

Checked and correct: slippage is charged only in fill prices, never again in fees; unrealised P&L matches by hand (UNI: −$26.5 price + −$12.5 round-trip fees ≈ −$39).

## 3. Score flow diagram (new panel under the network)

Tap a coin in the market-flow network (or the BITCOIN hub, or pick it from the list) and the page jumps to that coin's **Score flow** diagram. It updates live.

- **360 score view:**
  - The six inputs (momentum, volume, taker flow, order book, breakout/VWAP, funding), each shown with its value (−1…+1), its bar and the points it adds.
  - Animated threads run into the score ring; a thicker thread means a bigger push, green is the buy side and red the sell side.
  - The ring shows the total and a tick at the level needed (`scanMin`; 40 with loose filters).
  - Then every safety check in the bot's own order, with ✓, ✕ or – (skipped).
  - The decision at the bottom: WAITING (points short), BLOCKED (by which check) or LONG/SHORT WOULD TRIGGER.
- **M16 view:**
  - The 4h close, the 55-candle channel high and low, the ATR, and the stop and trail distances.
  - The ring shows where the price sits in its channel (−100 at the low, +100 at the high).
  - The M16 checks: breakout, validated coin, signal freshness, free slot, kill switch, daily loss room, fresh price, bot running.

The diagram calls the bot's own functions (`scanFeat`, `scanScore`, `scanMood`, `entryGates`, `riskState`, `donState`), so it shows exactly what the bot sees. It fits a 375 px phone screen.

## Tests

- `node tests/donstep_test.js`: 250 random price paths through `donStep` (1-minute bars) against the validated exit rules (1-hour bars). Result: 0 mismatches (85 trail exits, 155 stop exits, 10 time exits).
- In the browser:
  - Startup and 2 minutes of streaming showed no warnings.
  - The ticker watchdog resubscribed after a forced 16 s silence.
  - A planted open trade survived two reloads.
  - The paper bot started with M16 rules.
  - The live check ran on 180 days of Delta data: 57 trades, +0.20R per trade, profit factor 1.24, accounting reconciled.

## Not done

- The phone app's background limit is unchanged. Signals are checked every 5 minutes only while the app is on screen, so a breakout can be missed while the phone sleeps. A stop crossed while the app was closed is acted on at the first candle after it reopens.
- Funding in paper P&L is still the Settings estimate, not Delta's history.
- The `india/` app and the Dhan cloud bot were not touched.
