# Trading with real money

**Warning:** this can lose all the money in the bot wallet. New meme coins can collapse in seconds, safety checks miss scams, and a bug can cost money. It has been tested only against stand-in services, never with a live Jupiter or Privy account. For your own wallet only.

The bot is `trader.js`. `runner.js` starts it (startup file: `runner.js`) and the dashboard shows its balance, charts and trades, and controls it. Set up the server first: [README.md](README.md).

## 1. Practice first (no money)
1. Get an API key at https://developers.jup.ag/portal
2. In the `.env` file on your server: `JUPITER_API_KEY=...`
3. Restart the server. The dashboard shows **PRACTICE · NO MONEY**.

Practice uses live quotes, including price impact, plus an assumed network fee per side. It does **not** include failed transactions, or price movement between quote and trade, so real results will probably be worse.

Collect at least 100 closed trades (shown on the dashboard). If practice loses money, do not go real. Practice starts with a pretend balance of 1 SOL (`PRACTICE_SOL`); **Reset** on the dashboard starts again with any amount.

## 2. Make the bot wallet
1. Create an app at https://dashboard.privy.io and check their terms and age requirements.
2. Add `PRIVY_APP_ID` and `PRIVY_APP_SECRET` to `.env`.
3. `node trader.js create-wallet` and copy the two printed lines into `.env`.
4. Send a **small** amount of SOL to that address: only what you can afford to lose.
5. Test getting money out before trading: `node trader.js withdraw <your Phantom address> 0.001 --yes`

Anyone with your app secret can empty the wallet. Never put `.env` in GitHub, a chat or a screenshot. A free shared host can read your files, so keep the balance small.

## 3. Switch on real trading
```
TRADER_MODE=real
REAL_TRADING_CONFIRM=I CAN LOSE THIS MONEY
```
Restart the server. The dashboard shows **REAL MONEY**. Real trades are kept apart from practice trades. Keep the server's files on a disk that survives restarts.

Real trading starts as soon as the server does, unless the dashboard was left on Pause or Stop.

### Web control with real money
The dashboard uses plain `http://`, which can be intercepted. So in real mode the web page can **only Pause and Stop**: rule changes, Resume and Reset are refused. After a Stop or Pause, set `ALLOW_WEB_CONTROL_REAL=yes` and restart to resume from the page, or delete `runner-state.json` and restart: the bot then runs again right away. Rules set during practice stay in use (they are in `trader-settings.json`).

To go back to practice, press **Stop**, wait until no positions are open, then remove `TRADER_MODE=real` and restart. Positions left open in real mode are not watched in practice mode.

`ALLOW_WEB_CONTROL_REAL=yes` unlocks rules and Resume from the web. Anyone who gets your key could then change how your money is traded (they cannot withdraw it). Only use it if you accept that, ideally behind https.

## Stopping
- **Pause** on the dashboard: no new buys, open positions are still sold by the rules.
- **Stop** on the dashboard: sells everything, no new buys.
- Files named `STOP` or `SELLALL` next to `trader.js` do the same without the dashboard.
- Switching the server off **also stops stop losses**.

## Trading rules
Change them on the dashboard under **Trading rules**; they reach the bot automatically (in real mode see "Web control with real money").

Defaults: 5% of equity per trade, 4 open positions, **no daily buy limit and no daily loss limit**, take profit 40%, stop loss 15%, trailing stop 10%, max hold 30 minutes. Equity means wallet SOL plus what open positions would sell for. The daily loss limit stops new buys; open positions still follow the exit rules.

Learning from rug pulls is on by default and also applies with real money. It can only make buying rules stricter. It cannot be reset from the web while real rules are locked: delete `trader-learned.json` and restart. See [README.md](README.md).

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
