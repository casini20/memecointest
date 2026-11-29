# Automatic trading (`trader.js`)

**Warning:** this can lose all the money in the bot wallet. New meme coins can collapse in seconds, safety checks miss scams, and a bug can cost money. It has been tested only against stand-in services, never with a live Jupiter or Privy account. For your own wallet only.

It is a separate program. The dashboard and `runner.js` stay paper only, and the dashboard does not show these trades.

## 1. Practice first (no money)
1. Get an API key at https://developers.jup.ag/portal
2. In the `.env` file on your server: `JUPITER_API_KEY=...`
3. Run `node trader.js check`, then `node trader.js`

Practice uses live quotes, including price impact, plus an assumed network fee per side. It does **not** include failed transactions, or price movement between quote and trade, so real results will probably be worse.

Collect at least 100 closed trades (`node trader.js status`). If practice loses money, do not go real. Practice starts with a pretend balance of 1 SOL (`PRACTICE_SOL`).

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
Run `node trader.js check`, then `node trader.js`. On a host with one start command, set the start file to `trader.js` (or use a second server for it). Keep its files on a disk that survives restarts.

## Stopping
- File named `STOP` next to `trader.js`: no new buys, open positions are still sold by the rules.
- File named `SELLALL`: sells everything, no new buys.
- Stopping the program **also stops stop losses**.

## Trading rules (set on the website)
1. Open the dashboard, press **Trading rules** and change what you want.
2. Under **Server trader**, press **Download file** (or Copy text).
3. Put `trader-settings.json` next to `trader.js` on your server.

The website cannot change the server by itself: repeat steps 2 and 3 after every change. The running trader picks the file up within seconds.

Without the file: 10% of equity per trade, 4 open positions, **no daily buy limit and no daily loss limit**, take profit 40%, stop loss 15%, trailing stop 10%, max hold 30 minutes. Both daily limits can be switched on in the website. Equity means wallet SOL plus what open positions would sell for. The daily loss limit stops new buys; open positions still follow the exit rules.

## Other settings (`.env`)
| Name | Default | Meaning |
|---|---|---|
| `PRACTICE_SOL` | 1 | Pretend balance in practice mode |
| `RESERVE_SOL` | 0.02 | Kept back for fees |
| `SLIPPAGE_BPS` | 500 | 500 = 5% |
| `SELL_MAX_SLIPPAGE_BPS` | 2500 | Sells widen up to this after failed attempts |
| `MAX_PRICE_IMPACT_PCT` | 5 | Skip a buy above this |
| `MAX_PRIORITY_FEE_LAMPORTS` | 1000000 | Priority fee cap (0.001 SOL) |
| `SOLANA_RPC_URL` | public server | Use your own (for example Helius); the public one may refuse requests |

Each new coin needs a deposit of about 0.002 SOL. The bot tries to get it back after selling; for some coins that fails and it stays in the empty token account.

**No limit is a guarantee.** A stop loss only triggers when the bot next checks, and the price can fall far past it or the coin may become unsellable. A daily loss limit, if switched on, can be exceeded for the same reason. The most you can lose is what is in the wallet.
