// Pulls gold-token data from the CoinGecko API and writes static JSON for the site.
// The API key is read from the COINGECKO_API_KEY environment variable only.
// It is never written to disk, logged, or sent anywhere except pro-api.coingecko.com.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { buildSnapshot, pickHistoryPool } from './lib/metrics.mjs';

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
  await sleep(250);
}

// 5. Seven days of hourly benchmark prices (PAX Gold, one troy ounce per token).
const bench = await safe('benchmark chart', () => cg('/coins/pax-gold/market_chart', { vs_currency: 'usd', days: 7 }), { prices: [] });

const snapshot = buildSnapshot(
  { rwa, markets, poolsByToken, ohlcvByToken, benchChart: bench.prices ?? [], fetchedAt: new Date().toISOString(), errors },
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
