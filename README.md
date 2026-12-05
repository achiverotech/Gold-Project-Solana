# Gold on Solana: fair price and exit cost

A live dashboard that answers two questions about every gold-backed token trading on Solana:

1. **Is it fairly priced?** Each token is converted to US dollars per gram of fine gold and compared with a gold benchmark.
2. **What does it cost to get out?** What real sales of about $1,000, $10,000 and $100,000 cost over the past week, measured from onchain trades, with a rough estimate where too few such sales happened.

Built for the Long Tail hackathon (CoinGecko API × Superteam), Analytics, Data & Media track. Built from scratch during the hackathon window.

## Why it exists

Gold tokens are not interchangeable. One token may represent a troy ounce, another a gram, another a share of a fund, so raw prices cannot be compared. And a token that tracks gold well is of little use if the pool is too shallow to sell into. This page puts every token on the same per-gram basis and shows the exit cost next to the price.

## How CoinGecko API is used

All data comes from the CoinGecko API. A scheduled job calls it hourly and writes static JSON; the browser never sees the API key.

| Endpoint | Used for |
|---|---|
| `/rwas/gold?tokens=true` | Every tokenized form of gold, its issuer, and its contract address per chain. Tokens with a Solana address are kept. |
| `/coins/markets` | Global price and market cap per gold token. PAX Gold and Tether Gold form the benchmark. |
| `/onchain/networks/solana/tokens/{address}/pools` | Each token's Solana DEX pools: price, reserves, 24h volume, DEX. |
| `/onchain/networks/solana/pools/{pool}/trades` | Seven days of real trades in the most traded cash pools, used to measure what sellers actually received. |
| `/onchain/networks/solana/pools/{pool}/ohlcv/hour` | Seven days of hourly prices from the most traded pool against dollars or SOL. |
| `/coins/pax-gold/market_chart` | Seven days of hourly benchmark prices. |

## How Solana is used

The product is built on Solana onchain data. For each gold token's Solana mint address it reads live DEX pool state (price, reserves, volume) and pool price history, and derives the Solana-specific price, premium, liquidity, turnover and exit cost from them. It is read-only: it does not connect a wallet or send transactions.

## Method

- **Benchmark:** median global price of PAX Gold and Tether Gold, each one fine troy ounce (31.1034768 g). It is a proxy for spot gold.
- **Like-for-like price:** Solana price ÷ grams of fine gold per token. Gold content per token is kept in `tokens.config.json` with a source link. Tokens whose gold content is not yet verified show no premium; the page shows the gold content their price implies instead.
- **Solana price:** volume-weighted average across pools against dollar tokens or SOL that traded in the last 24 hours (at least $1,000 in reserves, within 20% of the median). Gold-to-gold pools are used only when no such pool traded.
- **Tradable liquidity:** only reserves in pools against dollar tokens or SOL. A gold-to-gold pool is a swap, not an exit, and a pool against a thinly traded token can report reserves that cannot absorb a sale; both are listed but not counted.
- **Exit cost, observed:** from real trades in the three most traded cash pools over the past seven days. Each sale's cash value per token is compared with the median of up to ten earlier trades in the same pool within the previous hour. Sales above $2,500 are also collected for the whole week and compared with the pool's last completed hourly close. The figure for a size is the median across sales between one third and three times that size, shown only with at least five such sales. Includes pool fees.
- **Exit cost, estimated:** where fewer than five sales of that size were seen, a rough estimate from the constant-product formula on combined tradable reserves, `size / (reserves / 2 + size)`, marked "≈". It ignores fees and concentrated liquidity, so it can be well above or below the real cost.

Limits: the benchmark can itself drift from the bullion price; reserve figures are in USD and assume a balanced pool; routing across several pools is not modelled.

## Run it yourself

Requirements: Node.js 20 or newer. No dependencies to install.

```bash
# 1. Unit tests (no key needed)
node scripts/test.mjs

# 2. Fetch live data (needs a CoinGecko API key)
cp .env.example .env        # then put your key in .env
export $(cat .env | xargs)  # or set COINGECKO_API_KEY another way
node scripts/fetch.mjs

# 3. View the site
npx serve docs              # or any static file server
```

### Deploying on GitHub

1. Add the key as a repository secret named `COINGECKO_API_KEY` (Settings → Secrets and variables → Actions).
2. Enable GitHub Pages from the `docs/` folder on the main branch (Settings → Pages).
3. Run the "Update data" workflow once from the Actions tab. After that it runs hourly.

Never commit a real key. `.env` is git-ignored.

## Project layout

```
docs/                 static site served by GitHub Pages
  data/latest.json    snapshot written by the scheduled job
  data/history.json   one point per run
scripts/fetch.mjs     calls the CoinGecko API, writes the JSON
scripts/lib/metrics.mjs  all calculations (pure functions)
scripts/test.mjs      unit tests; --sample writes labelled sample data
tokens.config.json    grams of fine gold per token, with sources
.github/workflows/update-data.yml  hourly job
```

## Screenshots

Summary and table, with live data:

![Summary tiles and the start of the token table](docs/screenshots/overview.png)

Token table: like-for-like price, premium, tradable liquidity and exit cost:

![Token table](docs/screenshots/table.png)

Per-token reading with pools and seven-day premium:

![Token cards](docs/screenshots/cards.png)

## Live site

https://achiverotech.github.io/Gold-Project-Solana/

## Attribution and disclaimer

Market data provided by [CoinGecko](https://www.coingecko.com). On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com). Powered by [CoinGecko API](https://www.coingecko.com/en/api/).

This project is independent and is not affiliated with or endorsed by CoinGecko. It is information only and is not financial advice.
