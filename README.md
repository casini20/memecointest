# Agent Desk (meme coin bot, live Solana data)

One bot (`trader.js`) screens new Solana coins and trades them through Jupiter. It starts in **practice mode**: real market quotes, no money. It can later trade your own wallet with real money, see [REAL_TRADING.md](REAL_TRADING.md).

The bot runs on your own server, all the time. The dashboard (served by that server) shows its trades in SOL and controls it.

## Run it (Wispbyte or any Node server)
1. Create a server with the **Node.js** image, version 18 or newer, and get this repository onto it.
2. Get a Jupiter API key at https://developers.jup.ag/portal
3. Next to `runner.js`, create a file named `.env`:

       RUNNER_KEY=put-a-long-secret-of-at-least-16-characters-here
       JUPITER_API_KEY=your-jupiter-key

4. Set the startup file (`JS_FILE`) to `runner.js` and press **Start**.
5. Open `http://IP:PORT` (your server's address) and enter the `RUNNER_KEY` once.

## A fixed https address: ngrok (free)
Wallets only work over `https://`, and some hosts do not let web visitors reach your port. A free ngrok account comes with one `https://` address of its own that **never changes**, and the bot can connect it to the dashboard.

1. Make a free account at https://ngrok.com
2. In the ngrok dashboard, copy your **authtoken** (Getting Started → Your Authtoken) and your address (Domains, something like `abc-def.ngrok-free.app`).
3. Add these lines to `.env`:

       TUNNEL=ngrok
       NGROK_AUTHTOKEN=your-authtoken
       NGROK_DOMAIN=abc-def.ngrok-free.app

4. Make sure `npm install` runs next to `runner.js`. It adds ngrok's official package (`@ngrok/ngrok`). Many Node hosts, Wispbyte included, do this at every start when `package.json` is there.
5. Restart. The console shows `tunnel: YOUR DASHBOARD: https://abc-def.ngrok-free.app (stays the same)`. Bookmark it and enter your key.

- The first time you open it, ngrok shows a warning page. Press **Visit Site**; ngrok remembers that for 7 days in that browser.
- The free plan allows about **20,000 requests a month**. So on the ngrok address the dashboard refreshes every 15 seconds instead of every second, and not at all while its tab is hidden. That is roughly 80 hours of an open dashboard a month. The bot itself keeps trading all the time; only the page refreshes less.
- Anyone who has the address can open the page; the data and controls still need your key.
- Keep your authtoken secret, like everything in `.env`.
- If the tunnel fails, the bot keeps running and tries again. Remove the lines to switch it off.

`TUNNEL=cloudflare` still works too: a Cloudflare "quick tunnel" with no account, but its address changes at every restart and Cloudflare means it for testing.

## Notifications on your phone
The server can send a notification to your phone, like any other app, when a bot buys or sells, also while the dashboard is closed. Example: **Sold BONK +12.3%** · *+0.00615 SOL (take profit) · today +0.0123 SOL · Sandbox 1 · practice*.

**iPhone / iPad** (iOS 16.4 or newer):
1. In Safari, open your **https** address (the ngrok one). Notifications do not work on `http://IP:PORT`.
2. If you added the dashboard to your home screen before this update, remove that icon first.
3. Tap **Share → Add to Home Screen**, then open **Agent Desk** from the home screen.
4. Tap the **bell** at the top, then **Turn on**, and allow notifications. A first message arrives straight away.

**Android / computer:** open the https address in Chrome, Edge or Firefox, tap the bell, **Turn on**.

- Turn it on once on every device you want messages on. **Only trades with real money** stops the practice sandboxes from messaging that device.
- No account or extra service is needed. Your server sends the messages through Apple's or Google's push service. They are encrypted for your device, so those services cannot read them.
- The server keeps its notification keys in `push-keys.json` and the devices in `push-subs.json`. Keep both when updating. If `push-keys.json` is lost, turn notifications on again on each device.
- Nothing arrives? Check that the server is running, then use **Send a test** under the bell. On an iPhone also check **Settings → Notifications → Agent Desk**, and Focus modes.

## Journal
The **Journal** tab (top right, next to Dashboard) shows a calendar with the result of every day: P&L, number of trades and win rate, with week totals. Click a day to see its trades. Below the calendar are this month's numbers and all-time stats: total result, win rate, profit factor, green days, day streak, drawdown by day, a running total and the result per weekday.

The bot keeps one small total per day in its state file, so the calendar and stats cover all your trades even after old trades leave the file (it keeps the last 500). Days follow UTC unless you set your time zone in `.env`:

    JOURNAL_TZ=Europe/Amsterdam

Changing the time zone later sorts only the trades still in the file into days again.

### Save every trade in Supabase (optional)
With Supabase the bot also saves every closed trade in your own database. The file on the server then keeps only the last 200 trades, and the journal shows the trades of any day, however old. It is free for this amount of data.

1. Make a project at https://supabase.com
2. Open **SQL Editor**, paste this and press **Run**:

       create table if not exists public.trades (
         id text primary key,
         sandbox text not null,
         mode text not null,
         run text not null,
         day date not null,
         at timestamptz not null,
         sym text,
         mint text,
         cost bigint,
         got bigint,
         pnl bigint,
         pnl_sol double precision,
         why text,
         dur_ms bigint,
         feat jsonb,
         created_at timestamptz not null default now()
       );
       create index if not exists trades_by_day on public.trades (sandbox, run, day);
       alter table public.trades enable row level security;

   Row level security with no rules means only your secret key can read or write the table.
3. In **Project Settings → API Keys**, copy the **Project URL** and a **secret key** (`sb_secret_...`, or the older `service_role` key).
4. Add to `.env` and restart:

       SUPABASE_URL=https://your-project.supabase.co
       SUPABASE_KEY=sb_secret_...

- The trades already in the file are sent on the first start, 100 every few seconds.
- If Supabase cannot be reached, trades stay in the file and are sent later; the journal header shows the problem.
- The secret key can read and change your database. Keep it in `.env` only, never in the web page or GitHub.
- `cost`, `got` and `pnl` are in lamports (1 SOL = 1,000,000,000); `pnl_sol` is the result in SOL. `sandbox` is the sandbox (`practice`, `p…` or `real`) and `run` changes when you reset a practice account.

## Balance in money
Under **Balance** you can switch the dashboard's amounts between SOL, euros and dollars, and convert amounts either way. The bot's log lines and the CSV export stay in SOL. It uses the Coinbase price, refreshed every minute, so money values are approximate. The bot itself always works in SOL.

## Rug protection
Before buying, the bot refuses a coin when, among other things, the biggest pool's liquidity is less than 90% locked or burned, one wallet holds over 10%, it has fewer than 100 holders or RugCheck gives more than 2 warnings. While holding, it sells when the pool's liquidity falls 30% below what it was just after the buy. All of these are under **Trading rules**.

**No filter stops every rug pull.** When liquidity is pulled in one transaction, selling afterwards is too late. Stricter rules also mean fewer buys.

If Jupiter cannot quote a held coin, the bot shows it as worth nothing and keeps trying. In practice mode, after 5 minutes without any quote it is closed as a total loss (**could not be sold**). With real money it stays open until it can be sold.

## Migrating coins (pump.fun)
When a pump.fun coin sells out its bonding curve, it moves (migrates) to its own pool. For a few minutes there is then no price, or a nonsense one, and the old pool empties. That looks like -100% or a rug pull, but it is not.

The bot checks this on the chain: right after buying it looks at the coin's bonding curve, and when a held coin later suddenly looks like -100% (no price, more than 80% gone in one look, or its pool shrinking) it looks again. If the curve was still open after the buy and is now complete, the coin is migrating. The bot then:
- holds: no stop loss, trailing stop, liquidity-drop or time-limit sale while it migrates. **Stop** (sell everything) still tries to sell.
- keeps showing the last real price, with a yellow **MIGRATING** label on the position.
- sends a phone notification if it is on.
- goes back to normal as soon as the coin trades on its new pool. If the real price is then below your stop loss, it sells right away.

After 15 minutes without a real price the normal rules apply again. Coins that are not from pump.fun, coins that had migrated before the bot bought them, and coins that crash while still on their curve are handled as before.

## Learning from rug pulls
A few minutes after every losing trade the bot looks at the coin again. It counts as a rug when RugCheck marks it rugged, the pool lost 60% or more, the price fell 70% or more, or the trade itself lost at least 30% (or twice your stop loss, if that is more). It then records what happened, blocks the creator wallet, and makes **at most one** rule stricter: preferably one that would have refused that coin while refusing few earlier winners. A rule is never made stricter when the profit of the earlier winners it would have refused is more than the rug losses it would have stopped (this rug plus any earlier rugs it also catches), because on the trades so far it would have ended with less money. Sometimes there is no sensible change, and the lesson says so.

- Lessons only make rules stricter than yours, never looser, and stop at fixed limits (see `learn.js`).
- The dashboard shows them under **Lessons from rug pulls**, where you can switch learning off or **Forget lessons**. Do that if the bot has become so strict that it barely buys.
- They are kept in `trader-learned.json`, shared by practice and real mode, and survive **Reset**.
- A handful of trades is little evidence. A lesson can be wrong.

## Controls
- The bot runs whether or not the page is open.
- **Pause:** no new buys. Open positions still follow the exit rules.
- **Stop:** sells all open positions and buys nothing until you press **Resume**.
- **Trading rules** are saved to the server and used by the bot automatically.
- **Active agents** (under Sandbox settings) can be switched off in practice mode. With real money every check always runs.
- **Reset** starts the practice account again with the SOL balance you enter. Not available with real money.

In real mode the web page is limited, see [REAL_TRADING.md](REAL_TRADING.md).

## Good to know
- The `http://IP:PORT` address is not encrypted, so someone who intercepts it could read your key. Use a key you use nowhere else.
- Free servers can be stopped if you do not log in to the panel for a while. Check the current rules, including whether this kind of app is allowed.
- Keep `.env`, `runner-state.json` and the `trader-*` files when updating. The first start after the rug-protection update raises older saved safety rules to the new defaults.
- Dollar results from the earlier paper bot are not carried over. Your pause/stop setting and trading rules are.
- While the server, Jupiter or a data service is down, prices are not checked and stop losses do not work.
- Speed is limited by the free services. The bot looks for new coins every 3 seconds (DexScreener) and 20 seconds (GeckoTerminal) and checks up to 5 at a time. If RugCheck says it is asked too often, the bot waits 30 seconds.
- Jupiter's free plan allows 1 request per second, shared by price checks and buys, so more open positions mean slower rounds. With a [paid plan](https://developers.jup.ag/docs/portal/rate-limits) that allows 10 per second, add `JUPITER_MIN_MS=110` to `.env`.
- A coin with incomplete RugCheck data is refused.
- Smart money and sentiment are proxies (unique buyers and buy ratio).
- Optional: add `SOLANA_RPC_URL=...` to `.env`.

## Wallet button
**Connect wallet** (Phantom, Solflare or Backpack) shows your address and SOL balance. It is view only and separate from the bot: the page never asks to sign or send anything. Wallets only work over `https://` or on `localhost`, so not on a plain `http://IP:PORT` server address.

## Vercel
A Vercel deployment (Framework Preset **Other**) only shows the dashboard and the view-only wallet button. It does not run a bot and cannot control your server. The functions in `api/` (Python, standard library only) serve its data; `feeds.js` mirrors them on your server. If you change one, change the other.

## Files
| File | What it does |
|---|---|
| `runner.js` | Server: starts the bot, serves the dashboard, takes the controls |
| `trader.js` | The bot: finds coins, buys and sells, keeps the records |
| `strategy.js` | Default rules and the screening agents |
| `learn.js` | Studies rug pulls and tightens the rules |
| `wallet.js` | Signs trades with the bot wallet's private key |
| `feeds.js` | Market data from GeckoTerminal, DexScreener and RugCheck |
| `journal.js` | Day totals for the Journal tab |
| `store.js` | Optional: saves trades in Supabase |
| `tunnel.js` | Optional https address: a fixed one through ngrok, or Cloudflare's quick tunnel |
| `push.js` | Phone notifications for buys and sells (Web Push) |
| `public/sw.js` | Shows those notifications on your device |
| `public/index.html` | The dashboard |

The only place for the bot wallet's private key is `.env` on your server (see REAL_TRADING.md). Never put a wallet private key, an app secret or `.env` in this repo, in the page, or in public environment variables.
