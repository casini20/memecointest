# Trading with real money

**Warning:** this can lose all the money in the bot wallet. New meme coins can collapse in seconds, safety checks miss scams, and a bug can cost money. It has been tested only against stand-in services, never with real money on a live account. For your own wallet only.

The bot is `trader.js`. `runner.js` starts it (startup file: `runner.js`) and the dashboard shows its balance, charts and trades, and controls it. Set up the server first: [README.md](README.md).

## 1. Practice first (no money)
1. Get an API key at https://developers.jup.ag/portal
2. In the `.env` file on your server: `JUPITER_API_KEY=...`
3. Restart the server. The dashboard shows **PRACTICE · NO MONEY**.

Practice uses live quotes, including price impact, plus an assumed network fee per side. It does **not** include failed transactions, or price movement between quote and trade, so real results will probably be worse.

Collect at least 100 closed trades (shown on the dashboard). If practice loses money, do not go real. Practice starts with a pretend balance of 1 SOL (`PRACTICE_SOL`); **Reset** on the dashboard starts again with any amount.

## 2. Make the bot wallet
1. In Phantom, add a **new account** used only by the bot. Do not use your main account.
2. Copy that account's **private key** (account settings, Show Private Key). Not the recovery phrase: that opens all your accounts.
3. On your server, add to `.env`: `PHANTOM_PRIVATE_KEY=...`
4. Send a **small** amount of SOL to the new account: only what you can afford to lose.
5. Restart the server, then run `node trader.js check`. It shows the wallet address and balance.

**Anyone who can read your server's files can empty this account.** A free shared host can, so keep the balance small. Never put the key or `.env` in GitHub, a chat, a screenshot or the web page. To take money out, send it from Phantom (after Stop), or run `node trader.js withdraw <address> <SOL|all> --yes`.

A Privy wallet still works instead: set `PRIVY_APP_ID`, `PRIVY_APP_SECRET`, run `node trader.js create-wallet`, and leave `PHANTOM_PRIVATE_KEY` out.

## 3. Switch between practice and real money
The dashboard can hold several **sandboxes** (tabs above the sandbox, **+ Add** to make one). Each is its own bot with its own wallet, results, lessons and trading rules, and all of them trade at the same time. Open a sandbox's wallet menu (the wallet button in the top bar) and press **Use real money** on the Real money card. It shows the wallet and its balance and asks once. The Real money card is the Phantom account from `PHANTOM_PRIVATE_KEY`; **only one sandbox can use real money** at a time. Trading starts right away. The choice is remembered, so after a restart that sandbox **continues with real money**.

To go back, press **Stop**, wait until no positions are open, then choose Prop money in that sandbox's wallet menu. Real and practice trades are kept apart.

Running `node trader.js` without the dashboard uses `TRADER_MODE=real` in `.env`.

### Who can control it
Anyone with your `RUNNER_KEY` can switch to real money, resume, and change the rules, and so lose the money in the bot wallet. Use a long key you use nowhere else, and only open the dashboard over `https://` (see README.md): plain `http://` can be intercepted. **Reset** is for practice only.

## Stopping
- **Pause** on the dashboard: no new buys, open positions are still sold by the rules.
- **Stop** on the dashboard: sells everything, no new buys.
- Files named `STOP` or `SELLALL` next to `trader.js` do the same without the dashboard.
- Switching the server off **also stops stop losses**.

## Trading rules
Change them on the dashboard under **Trading rules**; they reach the bot automatically (in real mode see "Web control with real money").

Defaults: 5% of equity per trade, 4 open positions, **no daily buy limit and no daily loss limit**, take profit 40%, stop loss 15%, trailing stop 10%, max hold 30 minutes. Equity means wallet SOL plus what open positions would sell for. The daily loss limit stops new buys; open positions still follow the exit rules.

Learning from rug pulls is on by default and also applies with real money. It can only make buying rules stricter. See [README.md](README.md).

## Other settings (`.env`)
| Name | Default | Meaning |
|---|---|---|
| `PRACTICE_SOL` | 1 | Pretend balance when the practice account is first made |
| `RESERVE_SOL` | 0.02 | Kept back for fees |
| `SLIPPAGE_BPS` | 500 | 500 = 5% |
| `SELL_MAX_SLIPPAGE_BPS` | 2500 | Sells widen up to this after failed attempts |
| `MAX_PRICE_IMPACT_PCT` | 5 | Skip a buy above this |
| `MAX_PRIORITY_FEE_LAMPORTS` | 1000000 | Priority fee cap (0.001 SOL) |
| `SOLANA_RPC_URL` | public server | Use your own (for example Helius); the public one may refuse requests |

Each new coin needs a deposit of about 0.002 SOL. The bot tries to get it back after selling; for some coins that fails and it stays in the empty token account.

**No limit is a guarantee.** A stop loss only triggers when the bot next checks, and the price can fall far past it or the coin may become unsellable. A daily loss limit, if switched on, can be exceeded for the same reason. The most you can lose is what is in the wallet.
