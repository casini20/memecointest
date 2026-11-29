# Agent Desk (paper trading, live Solana data)

Static dashboard in `public/` plus small serverless functions in `api/` (Python, standard library only, no API keys).
Paper trading only: no wallet funds are ever used.

## Deploy
1. Push this folder to a GitHub repo.
2. On vercel.com choose **Add New, Project**, import the repo, set Framework Preset to **Other**, then Deploy.

If the `/api` functions are unreachable (for example when you open `public/index.html` directly) the page falls back to the simulation.

## Wallet
**Connect wallet** (Phantom, Solflare or Backpack) shows your address and SOL balance. It is view only: the page never asks to sign or send anything. Wallets only work over `https://` or on `localhost`, so not on a plain `http://IP:PORT` runner address.

## Real trading
`trader.js` is a separate, optional program that can trade your own wallet. It starts in practice mode. Read [REAL_TRADING.md](REAL_TRADING.md).

## Notes
- Never put a wallet private key in this repo, in the page, or in Vercel env vars for a public site.
- If you add an LLM key later (e.g. Groq), keep it in a Vercel environment variable and call it from a new function in `api/`.

## Run with your PC off (Wispbyte)
The dashboard in `public/` plus `runner.js` and `feeds.js` run on one always-on Node server. Vercel is not needed for this.

### 1. Server
1. Create a server with the **Node.js** image, version 18 or newer.
2. Get this repository onto the server with Wispbyte's GitHub integration (or upload the files by hand).
3. In Wispbyte's file manager, next to `runner.js`, create a file named `.env` containing one line:

       RUNNER_KEY=put-a-long-secret-of-at-least-16-characters-here

4. Set the startup file (`JS_FILE`) to `runner.js` and press **Start**.
5. The console should say `runner listening on port ...`.

### 2. Use it
1. Open `http://IP:PORT` using the server address shown in Wispbyte.
2. The badge at the top should read **paper · LIVE market data**.
3. Click **Away run**, enter your key and start. The address is filled in.
4. Close the browser, or turn the PC off.
5. Open the same address later in the same browser to see the summary, then click **Stop and bring results back**.

### Updating
Change files on GitHub, pull them on Wispbyte, and restart. Keep `.env` and `runner-state.json` on the server; do not reinstall over them while a run is active.

### Good to know
- Free servers can be stopped if you do not log in to the panel for a while (reported as about two weeks). Check the current rules, including whether this kind of app is allowed.
- The address is plain `http://`, so the connection is not encrypted. Use a key you use nowhere else.
- The runner copies your rules and active agents when a run starts.
- After the time limit it buys nothing new but keeps managing open positions until you stop the run.
- If the server or a data service is down, prices are not checked in that gap.
- The data logic in `feeds.js` mirrors the Python files in `api/`. If you change one, change the other.
- Optional: add `SOLANA_RPC_URL=...` to `.env` to turn on dev wallet age.
- A coin with incomplete RugCheck data is refused.
- Paper trading only. The runner never uses a wallet.
