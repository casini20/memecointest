# Automatic trading (`trader.js`)

**Warning:** this can lose all the money in the bot wallet. New meme coins can collapse in seconds, safety checks miss scams, and a bug can cost money. It has been tested only against stand-in services, never with a live Jupiter or Privy account. For your own wallet only.

It is a separate program. The dashboard and `runner.js` stay paper only, and the dashboard does not show these trades.

## 1. Practice first (no money)
1. Get an API key at https://developers.jup.ag/portal
2. In the `.env` file on your server: `JUPITER_API_KEY=...`
3. Run `node trader.js check`, then `node trader.js`

Practice uses live quotes, including price impact, plus an assumed network fee per side. It does **not** include failed transactions, or price movement between quote and trade, so real results will probably be worse.

Collect at least 100 closed trades (`node trader.js status`). With the default limit of 10 buys a day that takes 10 days or more; for practice you can set `MAX_BUYS_PER_DAY=100` and `DAILY_LOSS_SOL=1`. Remove those before going real. If practice loses money, do not go real.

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

## Limits (`.env`)
| Name | Default | Meaning |
|---|---|---|
| `TRADE_SOL` | 0.02 | SOL per buy |
| `DAILY_LOSS_SOL` | 0.05 | At this loss in a UTC day it sells open positions and stops buying |
| `MAX_OPEN` | 1 | Open positions |
| `MAX_BUYS_PER_DAY` | 10 | Buys per UTC day |
| `RESERVE_SOL` | 0.02 | Kept back for fees |
| `SLIPPAGE_BPS` | 500 | 500 = 5% |
| `SELL_MAX_SLIPPAGE_BPS` | 2500 | Sells widen up to this after failed attempts |
| `MAX_PRICE_IMPACT_PCT` | 5 | Skip a buy above this |
| `MAX_PRIORITY_FEE_LAMPORTS` | 1000000 | Priority fee cap (0.001 SOL) |
| `TAKE_PROFIT_PCT` / `STOP_LOSS_PCT` / `TRAILING_PCT` / `MAX_HOLD_MIN` | 40 / 15 / 10 / 30 | Exit rules |
| `SOLANA_RPC_URL` | public server | Use your own (for example Helius); the public one may refuse requests |

Each new coin needs a deposit of about 0.002 SOL. The bot tries to get it back after selling; for some coins that fails and it stays in the empty token account.

**No limit is a guarantee.** A stop loss only triggers when the bot next checks, and the price can fall far past it or the coin may become unsellable. The daily limit can be exceeded for the same reason. The most you can lose is what is in the wallet.
