// Pulls gold-token data from the CoinGecko API and writes static JSON for the site.
// The API key is read from the COINGECKO_API_KEY environment variable only.
// It is never written to disk, logged, or sent anywhere except pro-api.coingecko.com.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { buildSnapshot, pickHistoryPool, classifyPools } from './lib/metrics.mjs';

const BASE = 'https://pro-api.coingecko.com/api/v3';
const KEY = process.env.COINGECKO_API_KEY;
const OUT_DIR = new URL('../docs/data/', import.meta.url);
const HISTORY_MAX = 24 * 45; // hourly points kept (about 45 days)

if (!KEY) {
  console.error('COINGECKO_API_KEY is not set. Add it as a repository secret (see README).');
  process.exit(1);
}

const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cg(path, params = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(url, { headers: { 'x-cg-pro-api-key': KEY, accept: 'application/json' } });
    if (res.ok) return res.json();
    if (res.status === 429 || res.status >= 500) {
      await sleep(1500 * attempt);
      continue;
    }
    throw new Error(`${path} -> HTTP ${res.status}`);
  }
  throw new Error(`${path} -> gave up after retries`);
}

async function safe(label, fn, fallback) {
  try {
    return await fn();
  } catch (e) {
    errors.push(`${label}: ${e.message}`);
    return fallback;
  }
}

const units = JSON.parse(await readFile(new URL('../tokens.config.json', import.meta.url), 'utf8'));

// 1. Every tokenized form of gold that CoinGecko tracks, with contract addresses per chain.
const rwa = await cg('/rwas/gold', { tokens: true, tokenized_market_data: true });
const allTokens = rwa.tokens ?? [];
const solTokens = allTokens.filter((t) => t.platforms?.solana);

// 2. Global price and market cap for every gold token (includes the benchmark tokens).
const ids = [...new Set([...allTokens.map((t) => t.id), 'pax-gold', 'tether-gold'])];
const markets = await safe(
  'coins/markets',
  () => cg('/coins/markets', { vs_currency: 'usd', ids: ids.join(','), per_page: 250 }),
  []
);

// 3. Solana pools for each gold token.
const poolsByToken = {};
const ohlcvByToken = {};
const tradesByToken = {};
const TRADE_POOLS = 3; // most traded cash pools per token
const TRADE_PAGES = 4; // up to 300 trades per page, newest first
const BIG_TRADE_USD = 2500; // larger trades are also fetched on their own for the full week
for (const t of solTokens) {
  const addr = t.platforms.solana;
  const res = await safe(
    `pools ${t.id}`,
    () => cg(`/onchain/networks/solana/tokens/${addr}/pools`, { include: 'base_token,quote_token,dex', sort: 'h24_volume_usd_liquidity_desc' }),
    { data: [] }
  );
  const symbols = Object.fromEntries(
    (res.included ?? []).filter((x) => x.type === 'token').map((x) => [x.id, x.attributes?.symbol ?? null])
  );
  poolsByToken[t.id] = (res.data ?? []).map((p) => {
    const a = p.attributes ?? {};
    const baseId = p.relationships?.base_token?.data?.id ?? '';
    const quoteId = p.relationships?.quote_token?.data?.id ?? '';
    const baseIsToken = baseId.endsWith(addr);
    const price = Number(a.token_price_usd ?? (baseIsToken ? a.base_token_price_usd : a.quote_token_price_usd));
    return {
      address: a.address,
      name: a.name,
      dex: p.relationships?.dex?.data?.id ?? null,
      counterSymbol: symbols[baseIsToken ? quoteId : baseId] ?? null,
      priceUsd: price,
      reserveUsd: Number(a.reserve_in_usd) || 0,
      volume24hUsd: Number(a.volume_usd?.h24) || 0,
    };
  });

  // 4. Seven days of hourly prices from the deepest pool, priced for this token in USD.
  const best = pickHistoryPool(poolsByToken[t.id], allTokens.map((x) => x.symbol));
  if (best) {
    const o = await safe(
      `ohlcv ${t.id}`,
      () => cg(`/onchain/networks/solana/pools/${best.address}/ohlcv/hour`, { aggregate: 1, limit: 168, currency: 'usd', token: addr }),
      null
    );
    ohlcvByToken[t.id] = (o?.data?.attributes?.ohlcv_list ?? []).map((c) => [c[0], c[4]]);
  }
  // 4b. Real trades from the past 7 days in the most traded cash pools, used to measure
  // what sellers actually received against the pool's recent price.
  const goldSyms = allTokens.map((x) => x.symbol);
  const tradePools = classifyPools(poolsByToken[t.id], goldSyms)
    .filter((p) => p.live && p.kind === 'cash' && p.active)
    .sort((x, y) => y.volume24hUsd - x.volume24hUsd)
    .slice(0, TRADE_POOLS);
  tradesByToken[t.id] = [];
  const toTrade = (d) => {
    const a = d.attributes ?? {};
    return a.is_anomalous ? null : {
      ts: Math.floor(Date.parse(a.block_timestamp) / 1000),
      fromAddr: a.from_token_address,
      toAddr: a.to_token_address,
      fromAmt: Number(a.from_token_amount),
      toAmt: Number(a.to_token_amount),
      pFromUsd: Number(a.price_from_in_usd),
      pToUsd: Number(a.price_to_in_usd),
    };
  };
  for (const p of tradePools) {
    const list = [];
    let cursor = null;
    for (let page = 0; page < TRADE_PAGES; page++) {
      const params = { trading_period: '7d', per_page: 300, token: addr };
      if (cursor) params.cursor = cursor;
      const r = await safe(`trades ${t.id}`, () => cg(`/onchain/networks/solana/pools/${p.address}/trades`, params), null);
      if (!r) break;
      for (const d of r.data ?? []) { const x = toTrade(d); if (x) list.push(x); }
      cursor = r.meta?.next_cursor ?? null;
      if (!cursor) break;
    }
    // Larger trades across the whole week, plus this pool's hourly closes to price them against.
    const bigRes = await safe(
      `big trades ${t.id}`,
      () => cg(`/onchain/networks/solana/pools/${p.address}/trades`, { trading_period: '7d', per_page: 300, token: addr, trade_volume_in_usd_greater_than: BIG_TRADE_USD }),
      { data: [] }
    );
    const bigTrades = (bigRes.data ?? []).map(toTrade).filter(Boolean);
    let candles = [];
    if (bigTrades.length) {
      const o = await safe(
        `pool candles ${t.id}`,
        () => cg(`/onchain/networks/solana/pools/${p.address}/ohlcv/hour`, { aggregate: 1, limit: 200, currency: 'usd', token: addr }),
        null
      );
      candles = (o?.data?.attributes?.ohlcv_list ?? []).map((c) => [c[0], c[4]]);
    }
    tradesByToken[t.id].push({ trades: list, bigTrades, candles });
  }
  await sleep(250);
}

// 5. Seven days of hourly benchmark prices (PAX Gold, one troy ounce per token).
const bench = await safe('benchmark chart', () => cg('/coins/pax-gold/market_chart', { vs_currency: 'usd', days: 7 }), { prices: [] });

const snapshot = buildSnapshot(
  { rwa, markets, poolsByToken, ohlcvByToken, tradesByToken, benchChart: bench.prices ?? [], fetchedAt: new Date().toISOString(), errors },
  units
);

await mkdir(OUT_DIR, { recursive: true });
await writeFile(new URL('latest.json', OUT_DIR), JSON.stringify(snapshot, null, 1));

// Rolling history of one point per run, so the site can show trends beyond 7 days.
let history = [];
try {
  const prev = JSON.parse(await readFile(new URL('history.json', OUT_DIR), 'utf8'));
  if (Array.isArray(prev) && !prev.some((p) => p.sample)) history = prev;
} catch {}
history.push({
  t: snapshot.generatedAt,
  usdPerTroyOz: snapshot.benchmark.usdPerTroyOz,
  liquidityUsd: snapshot.totals.liquidityUsd,
  volume24hUsd: snapshot.totals.volume24hUsd,
  tokens: Object.fromEntries(
    snapshot.tokens.map((t) => [t.id, { p: t.solana.priceUsd, prem: t.solana.premiumPct, liq: t.solana.liquidityUsd }])
  ),
});
await writeFile(new URL('history.json', OUT_DIR), JSON.stringify(history.slice(-HISTORY_MAX)));

console.log(`Wrote snapshot: ${snapshot.tokens.length} gold tokens on Solana, ${errors.length} errors.`);
if (errors.length) console.log(errors.join('\n'));
