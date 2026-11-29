# Agent Desk (paper trading, live Solana data)

The bot runs on your own server (below). The dashboard in `public/` can also run browser-only on Vercel, with small serverless functions in `api/` (Python, standard library only, no API keys).
Paper trading only: no wallet funds are ever used.

## Deploy
1. Push this folder to a GitHub repo.
2. On vercel.com choose **Add New, Project**, import the repo, set Framework Preset to **Other**, then Deploy.

If the `/api` functions are unreachable (for example when you open `public/index.html` directly) the page falls back to the simulation.

## Wallet
**Connect wallet** (Phantom, Solflare or Backpack) shows your address and SOL balance. It is view only: the page never asks to sign or send anything. Wallets only work over `https://` or on `localhost`, so not on a plain `http://IP:PORT` runner address.

## Real trading
The optional trader (`trader.js`) can trade your own wallet. The server starts it when `JUPITER_API_KEY` is set. It starts in practice mode. Read [REAL_TRADING.md](REAL_TRADING.md).

## Notes
- Never put a wallet private key in this repo, in the page, or in Vercel env vars for a public site.
- If you add an LLM key later (e.g. Groq), keep it in a Vercel environment variable and call it from a new function in `api/`.

## Run it all the time (Wispbyte)
`runner.js` runs the bot on an always-on Node server and serves the dashboard that controls it. Vercel cannot do this: on Vercel the bot only runs while the page is open, and it cannot control your server.

### Setup
1. Create a server with the **Node.js** image, version 18 or newer, and get this repository onto it.
2. Next to `runner.js`, create a file named `.env`:

       RUNNER_KEY=put-a-long-secret-of-at-least-16-characters-here
       JUPITER_API_KEY=optional-turns-on-the-trader

3. Set the startup file (`JS_FILE`) to `runner.js` and press **Start**.
4. Open `http://IP:PORT` (your server's address) and enter the key once.

### Controls
- The bot runs whether or not the page is open.
- **Pause:** no new buys. Open positions still follow the exit rules.
- **Stop:** sells all open positions and buys nothing until you press **Resume**.
- **Trading rules** and active agents are saved to the server automatically. The trader gets the rules automatically too (it always runs all safety checks and ignores the fee slider).
- **Reset** erases the server's paper account. The trader is not affected.

### Good to know
- The server keeps its own account. Accounts saved in a browser are not copied to it.
- The address is plain `http://`, so the connection is not encrypted and someone who intercepts it could read your key. Use a key you use nowhere else.
- Free servers can be stopped if you do not log in to the panel for a while. Check the current rules, including whether this kind of app is allowed.
- Keep `.env`, `runner-state.json` and the `trader-*` files when updating.
- If the server or a data service is down, prices are not checked in that gap.
- The data logic in `feeds.js` mirrors the Python files in `api/`. If you change one, change the other.
- Optional: add `SOLANA_RPC_URL=...` to `.env`.
- A coin with incomplete RugCheck data is refused.
- The paper bot never uses a wallet. Only `trader.js` can, in real mode.
