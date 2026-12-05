// Pure calculations. No network, no secrets. Everything here is unit-tested in scripts/test.mjs.

export const TROY_OZ_G = 31.1034768; // grams in one troy ounce (exact by definition)

export function median(xs) {
  const a = xs.filter((x) => Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// Benchmark = median USD price per gram of fine gold across the benchmark tokens'
// global CoinGecko prices. It is a proxy for spot gold, not spot itself.
export function benchmarkPerGram(markets, units, benchmarkIds) {
  const perGram = benchmarkIds
    .map((id) => {
      const m = markets.find((x) => x.id === id);
      const g = units[id]?.grams;
      return m && g ? m.current_price / g : NaN;
    });
  return median(perGram);
}

// Liquidity-weighted Solana price of one token across its pools.
// Pools below minReserveUsd are ignored as dust.
export function solanaPrice(pools, minReserveUsd = 1000) {
  let w = 0, s = 0;
  for (const p of pools) {
    if (!(p.reserveUsd >= minReserveUsd) || !Number.isFinite(p.priceUsd)) continue;
    w += p.reserveUsd;
    s += p.reserveUsd * p.priceUsd;
  }
  return w > 0 ? s / w : null;
}

export function premiumPct(pricePerGram, benchPerGram) {
  if (!Number.isFinite(pricePerGram) || !Number.isFinite(benchPerGram) || benchPerGram <= 0) return null;
  return (pricePerGram / benchPerGram - 1) * 100;
}

// Grams of fine gold one token would represent if it traded exactly at the benchmark.
export function impliedGrams(priceUsd, benchPerGram) {
  if (!Number.isFinite(priceUsd) || !Number.isFinite(benchPerGram) || benchPerGram <= 0) return null;
  return priceUsd / benchPerGram;
}

// Estimated price impact (%) of selling `sizeUsd` of the token into one pool,
// using the constant-product formula with half the reserve on each side.
// For concentrated-liquidity pools this is an approximation and usually an overestimate
// near the current price.
export function exitImpactPct(sizeUsd, reserveUsd) {
  if (!(reserveUsd > 0) || !(sizeUsd > 0)) return null;
  const side = reserveUsd / 2;
  return (sizeUsd / (side + sizeUsd)) * 100;
}

export function reading({ premium, impact10k, unitVerified }) {
  const notes = [];
  let price = 'unknown';
  if (premium !== null && unitVerified) {
    const a = Math.abs(premium);
    price = a < 0.5 ? 'fair' : a < 2 ? 'watch' : 'off';
    notes.push(
      price === 'fair'
        ? 'Trades within 0.5% of the gold benchmark.'
        : `Trades ${premium > 0 ? 'above' : 'below'} the gold benchmark by ${a.toFixed(2)}%.`
    );
  } else {
    notes.push('Gold content per token is not verified, so no premium is shown.');
  }
  let exit = 'unknown';
  if (impact10k !== null) {
    exit = impact10k < 0.5 ? 'easy' : impact10k < 2 ? 'moderate' : 'hard';
    notes.push(
      exit === 'easy'
        ? 'Selling $10,000 should move the price by under 0.5%.'
        : `Selling $10,000 is estimated to move the price by about ${impact10k.toFixed(1)}%.`
    );
  } else {
    notes.push('No Solana pool with meaningful liquidity was found.');
  }
  return { price, exit, text: notes.join(' ') };
}

// Align a pool's hourly closes with the benchmark's hourly prices.
// tokenSeries: [[unixSeconds, closeUsd]], benchSeries: [[unixMs, ouncePriceUsd]]
// Returns [[unixSeconds, ratio]] where ratio = token price / benchmark ounce price.
export function ratioSeries(tokenSeries, benchSeries) {
  if (!tokenSeries?.length || !benchSeries?.length) return [];
  const b = benchSeries.map(([ms, p]) => [Math.round(ms / 1000), p]).sort((x, y) => x[0] - y[0]);
  const out = [];
  let j = 0;
  for (const [t, close] of [...tokenSeries].sort((x, y) => x[0] - y[0])) {
    while (j + 1 < b.length && Math.abs(b[j + 1][0] - t) <= Math.abs(b[j][0] - t)) j++;
    if (Math.abs(b[j][0] - t) <= 2 * 3600 && b[j][1] > 0) out.push([t, close / b[j][1]]);
  }
  return out;
}

// raw = { rwa, markets, poolsByToken, ohlcvByToken, benchChart, fetchedAt, errors }
// units = tokens.config.json contents
export function buildSnapshot(raw, units, opts = {}) {
  const benchmarkIds = opts.benchmarkIds ?? ['pax-gold', 'tether-gold'];
  const sizes = opts.sizes ?? [1000, 10000, 100000];
  const benchG = benchmarkPerGram(raw.markets, units, benchmarkIds);
  const benchOz = benchG ? benchG * TROY_OZ_G : null;

  const tokens = (raw.rwa.tokens ?? [])
    .filter((t) => t.platforms?.solana)
    .map((t) => {
      const unit = units[t.id] ?? {};
      const m = raw.markets.find((x) => x.id === t.id);
      const pools = (raw.poolsByToken[t.id] ?? []).sort((a, b) => b.reserveUsd - a.reserveUsd);
      const live = pools.filter((p) => p.reserveUsd >= 1000);
      const price = solanaPrice(pools);
      const grams = unit.grams ?? null;
      const perGram = price && grams ? price / grams : null;
      const premium = premiumPct(perGram, benchG);
      const totalReserve = live.reduce((s, p) => s + p.reserveUsd, 0);
      const vol24 = live.reduce((s, p) => s + (p.volume24hUsd || 0), 0);
      const best = live[0] ?? null;
      const exit = Object.fromEntries(
        sizes.map((s) => [s, best ? exitImpactPct(s, best.reserveUsd) : null])
      );
      const ratios = ratioSeries(raw.ohlcvByToken[t.id] ?? [], raw.benchChart ?? []);
      const ozPerToken = grams ? grams / TROY_OZ_G : null;
      const history = ratios.map(([ts, r]) => [
        ts,
        ozPerToken ? (r / ozPerToken - 1) * 100 : r * TROY_OZ_G, // premium % if unit known, else implied grams
      ]);
      return {
        id: t.id,
        symbol: (t.symbol || '').toUpperCase(),
        name: t.name,
        issuer: t.issuer_details?.name ?? null,
        solanaAddress: t.platforms.solana,
        unit: {
          grams,
          verified: Boolean(unit.verified && grams),
          basis: unit.basis ?? null,
          source: unit.source ?? null,
        },
        globalPriceUsd: m?.current_price ?? null,
        globalMarketCapUsd: m?.market_cap ?? null,
        solana: {
          priceUsd: price,
          pricePerGramUsd: perGram,
          premiumPct: premium,
          impliedGrams: impliedGrams(price, benchG),
          liquidityUsd: totalReserve,
          volume24hUsd: vol24,
          turnover24h: totalReserve > 0 ? vol24 / totalReserve : null,
          poolCount: live.length,
          bestPool: best && { address: best.address, name: best.name, dex: best.dex, reserveUsd: best.reserveUsd },
          exitImpactPct: exit,
        },
        historyKind: ozPerToken ? 'premiumPct' : 'impliedGrams',
        history,
        reading: reading({
          premium,
          impact10k: exit[10000] ?? null,
          unitVerified: Boolean(unit.verified && grams),
        }),
      };
    })
    .sort((a, b) => (b.solana.liquidityUsd || 0) - (a.solana.liquidityUsd || 0));

  return {
    sample: Boolean(opts.sample),
    generatedAt: raw.fetchedAt,
    benchmark: {
      ids: benchmarkIds,
      usdPerGram: benchG,
      usdPerTroyOz: benchOz,
      note: 'Median global CoinGecko price of the benchmark tokens, per gram of fine gold. A proxy for spot gold.',
    },
    totals: {
      tokensOnSolana: tokens.length,
      liquidityUsd: tokens.reduce((s, t) => s + (t.solana.liquidityUsd || 0), 0),
      volume24hUsd: tokens.reduce((s, t) => s + (t.solana.volume24hUsd || 0), 0),
    },
    tokens,
    errors: raw.errors ?? [],
  };
}
