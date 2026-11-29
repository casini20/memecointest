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

## If the address does not load: https through Cloudflare
Some hosts do not let web visitors reach your port. A Cloudflare "quick tunnel" can get around that and gives an encrypted `https://` address. First check that your host's rules allow it.

1. Add this line to `.env`:

       TUNNEL=cloudflare

2. Restart. The first start downloads Cloudflare's `cloudflared` program (about 40 MB) and checks that it is exactly the expected file.
3. The console shows `tunnel: YOUR DASHBOARD: https://....trycloudflare.com`. Open that address and enter your key.

- The address **changes at every restart**. Take the new one from the console.
- Anyone who has the address can open the page; the data and controls still need your key.
- Quick tunnels have no uptime guarantee and Cloudflare means them for testing. The program also uses some of your server's memory.
- If the tunnel fails, the bot keeps running. Remove the line to switch it off.

## Balance in money
Under **Balance** you can switch the dashboard's amounts between SOL, euros and dollars, and convert amounts either way. The bot's log lines and the CSV export stay in SOL. It uses the Coinbase price, refreshed every minute, so money values are approximate. The bot itself always works in SOL.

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
- Keep `.env`, `runner-state.json` and the `trader-*` files when updating.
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
| `feeds.js` | Market data from GeckoTerminal, DexScreener and RugCheck |
| `tunnel.js` | Optional https address through Cloudflare |
| `public/index.html` | The dashboard |

Never put a wallet private key, an app secret or `.env` in this repo, in the page, or in public environment variables.
