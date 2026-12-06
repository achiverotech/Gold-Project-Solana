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

// "Cash" counter-assets: dollars-like tokens and SOL. Selling a gold token into one of
// these pools is an exit. A pool against another gold token is a swap between gold
// tokens, not an exit, and a pool against any other token can report large reserves
// that cannot absorb a sale. Only cash pools count toward tradable liquidity.
export const CASH_COUNTERS = ['USDC', 'USDT', 'USDG', 'PYUSD', 'USDS', 'USD1', 'FDUSD', 'EURC', 'SOL', 'WSOL'];
export const EXTRA_GOLD = ['GLDX']; // tokenized gold fund shares that are not in the gold token list
export const MIN_RESERVE_USD = 1000;
export const MIN_ACTIVE_VOLUME_USD = 500;

export function classifyPools(pools, goldSymbols = []) {
  const cash = new Set(CASH_COUNTERS);
  const gold = new Set([...goldSymbols, ...EXTRA_GOLD].map((x) => String(x).toUpperCase()));
  return pools.map((p) => {
    const c = String(p.counterSymbol ?? '').toUpperCase();
    const kind = cash.has(c) ? 'cash' : gold.has(c) ? 'gold' : 'other';
    return {
      ...p,
      kind,
      live: p.reserveUsd >= MIN_RESERVE_USD && Number.isFinite(p.priceUsd) && p.priceUsd > 0,
      active: (p.volume24hUsd || 0) >= MIN_ACTIVE_VOLUME_USD,
      trusted: kind === 'cash',
    };
  });
}

// Solana price of one token, in order of preference:
//  1. volume-weighted across cash pools that traded in the last 24h
//  2. volume-weighted across any pools that traded
//  3. liquidity-weighted across live pools
// Pools priced more than 20% from the median of the chosen set are dropped as stale.
// Prices in gold-to-gold pools depend on the other token's own USD valuation, so they
// are only used when no cash pool traded.
export function solanaPrice(pools) {
  const cls = pools[0] && 'live' in pools[0] ? pools : classifyPools(pools);
  const live = cls.filter((p) => p.live);
  if (!live.length) return { price: null, basis: 'none' };
  const act = live.filter((p) => p.active);
  const actCash = act.filter((p) => p.kind === 'cash');
  const pick = actCash.length ? actCash : act.length ? act : live;
  const basis = actCash.length
    ? 'volume-weighted, cash pools that traded'
    : act.length ? 'volume-weighted, pools that traded' : 'liquidity-weighted, no recent trades';
  const med = median(pick.map((p) => p.priceUsd));
  const sane = pick.filter((p) => Math.abs(p.priceUsd / med - 1) <= 0.2);
  const wKey = act.length ? 'volume24hUsd' : 'reserveUsd';
  let w = 0, sum = 0;
  for (const p of sane) { w += p[wKey]; sum += p[wKey] * p.priceUsd; }
  return w > 0 ? { price: sum / w, basis } : { price: med, basis: 'median' };
}

// Pool used for price history: the most traded cash pool, else the most traded pool,
// else the deepest cash pool, else the deepest pool.
export function pickHistoryPool(pools, goldSymbols = []) {
  const cls = classifyPools(pools, goldSymbols).filter((p) => p.live);
  if (!cls.length) return null;
  const byVol = (xs) => [...xs].sort((x, y) => (y.volume24hUsd || 0) - (x.volume24hUsd || 0));
  const byRes = (xs) => [...xs].sort((x, y) => y.reserveUsd - x.reserveUsd);
  const cash = cls.filter((p) => p.kind === 'cash');
  const activeCash = byVol(cash.filter((p) => p.active));
  if (activeCash.length) return activeCash[0];
  const active = byVol(cls.filter((p) => p.active));
  if (active.length) return active[0];
  return byRes(cash)[0] ?? byRes(cls)[0];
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

// Estimated price impact (%) of selling `sizeUsd` of the token, treating the combined
// cash-pool reserves as one constant-product pool with half the reserve on each side.
// For concentrated-liquidity pools this is an approximation and usually an overestimate
// near the current price.
export function exitImpactPct(sizeUsd, reserveUsd) {
  if (!(reserveUsd > 0) || !(sizeUsd > 0)) return null;
  const side = reserveUsd / 2;
  return (sizeUsd / (side + sizeUsd)) * 100;
}

// ---- Observed exit cost, from real trades -------------------------------------------
// A raw trade: { ts (unix s), fromAddr, toAddr, fromAmt, toAmt, pFromUsd, pToUsd }.
// Normalised to the gold token's point of view: what was the cash value per gold token
// actually paid or received, and how large was the trade.
export function normaliseTrades(rawTrades, mint) {
  const out = [];
  for (const t of rawTrades) {
    const sell = t.fromAddr === mint;
    const buy = t.toAddr === mint;
    if (sell === buy) continue; // not this token, or malformed
    const goldAmt = sell ? t.fromAmt : t.toAmt;
    const cashUsd = sell ? t.toAmt * t.pToUsd : t.fromAmt * t.pFromUsd;
    if (!(goldAmt > 0) || !(cashUsd > 0) || !Number.isFinite(t.ts)) continue;
    out.push({ ts: t.ts, side: sell ? 'sell' : 'buy', usd: cashUsd, price: cashUsd / goldAmt });
  }
  return out.sort((x, y) => x.ts - y.ts);
}

// Cost of each trade against the pool's own recent price: the median effective price of
// up to 10 earlier trades in the previous hour (needs at least 3). Positive = worse than
// that recent price (a seller received less, a buyer paid more). Includes pool fees.
export function tradeCosts(trades) {
  const out = [];
  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    const prev = [];
    for (let j = i - 1; j >= 0 && prev.length < 10; j--) {
      if (t.ts - trades[j].ts > 3600) break;
      if (trades[j].ts < t.ts) prev.push(trades[j].price);
    }
    if (prev.length < 3) continue;
    const mid = median(prev);
    const costPct = (t.side === 'sell' ? (mid - t.price) / mid : (t.price - mid) / mid) * 100;
    if (Math.abs(costPct) > 50) continue; // broken print
    out.push({ ...t, costPct });
  }
  return out;
}

// Larger sales fetched separately (so their neighbours are missing) are measured against
// the close of the last completed hourly candle of the same pool, if one exists within
// three hours. Noisier than the trade-to-trade reference, since gold itself can move
// within the hour, but it covers the full week for the sale sizes that matter most.
// candles: [[unixSeconds, closeUsd]] with unixSeconds = start of the hour.
export function candleCosts(trades, candles) {
  const cs = [...(candles ?? [])].sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const t of trades) {
    let ref = null;
    for (let i = cs.length - 1; i >= 0; i--) {
      if (cs[i][0] + 3600 <= t.ts) { if (t.ts - (cs[i][0] + 3600) <= 3 * 3600) ref = cs[i][1]; break; }
    }
    if (!(ref > 0)) continue;
    const costPct = (t.side === 'sell' ? (ref - t.price) / ref : (t.price - ref) / ref) * 100;
    if (Math.abs(costPct) > 50) continue;
    out.push({ ...t, costPct, ref: 'candle' });
  }
  return out;
}

// pools: [{ trades: rawTrade[], bigTrades?: rawTrade[], candles?: [[ts, close]] }]
// (a plain array of raw trades per pool is also accepted).
// For each sale size S, the median cost of real sales between S/3 and 3S, if at least
// `minN` such sales were seen.
export function observedExit(pools, mint, sizes = [1000, 10000, 100000], minN = 5) {
  let all = [];
  let n = 0, from = Infinity, to = -Infinity;
  const sizesSeen = [];
  for (const pool of pools) {
    const p = Array.isArray(pool) ? { trades: pool } : pool;
    const norm = normaliseTrades(p.trades ?? [], mint);
    n += norm.length;
    for (const t of norm) sizesSeen.push(t.usd);
    if (norm.length) { from = Math.min(from, norm[0].ts); to = Math.max(to, norm[norm.length - 1].ts); }
    const near = tradeCosts(norm);
    const seen = new Set(near.map((t) => t.ts + ':' + t.usd.toFixed(2)));
    const big = candleCosts(normaliseTrades(p.bigTrades ?? [], mint), p.candles)
      .filter((t) => !seen.has(t.ts + ':' + t.usd.toFixed(2)));
    all = all.concat(near, big);
  }
  const sells = all.filter((t) => t.side === 'sell');
  const bySize = {};
  for (const S of sizes) {
    const xs = sells.filter((t) => t.usd >= S / 3 && t.usd <= S * 3).map((t) => t.costPct);
    bySize[S] = xs.length >= minN ? { medianPct: median(xs), n: xs.length } : { medianPct: null, n: xs.length };
  }
  const largest = sells.reduce((m, t) => (!m || t.usd > m.usd ? t : m), null);
  const small = all.filter((t) => t.usd < 1000).map((t) => t.costPct);
  return {
    trades: n,
    measuredSells: sells.length,
    windowHours: n ? (to - from) / 3600 : 0,
    medianTradeUsd: median(sizesSeen),
    typicalSmallTradeCostPct: small.length >= minN ? median(small) : null,
    largestSell: largest && { usd: largest.usd, costPct: largest.costPct },
    bySize,
  };
}

export function reading({ premium, impact10k, observed10k, unitVerified, tradableShare }) {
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
  const level = (x) => (x < 0.5 ? 'easy' : x < 2 ? 'moderate' : 'hard');
  if (observed10k && observed10k.medianPct !== null) {
    const c = Math.max(0, observed10k.medianPct);
    exit = level(c);
    notes.push(`Real sales of around $10,000 in the past week cost ${c < 0.1 ? 'under 0.1%' : 'about ' + c.toFixed(2) + '%'} against the recent pool price (${observed10k.n} sales).`);
  } else if (impact10k !== null) {
    exit = level(impact10k);
    notes.push(`Fewer than five sales near $10,000 were seen in the past week, so the exit cost is only a rough estimate from pool reserves: about ${impact10k.toFixed(1)}%.`);
  } else {
    notes.push('No Solana pool against dollars or SOL was found, so no exit cost is estimated.');
  }
  if (tradableShare !== null && tradableShare !== undefined && tradableShare < 0.5) {
    notes.push(`Only ${(tradableShare * 100).toFixed(0)}% of the reported pool reserves sit against dollars or SOL; the rest is paired with other gold tokens or thinly traded tokens.`);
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
      const goldSymbols = (raw.rwa.tokens ?? []).map((x) => x.symbol);
      const pools = classifyPools(raw.poolsByToken[t.id] ?? [], goldSymbols).sort((a, b) => b.reserveUsd - a.reserveUsd);
      const live = pools.filter((p) => p.live);
      const tradable = live.filter((p) => p.trusted);
      const { price, basis: priceBasis } = solanaPrice(pools);
      const grams = unit.grams ?? null;
      const perGram = price && grams ? price / grams : null;
      const premium = premiumPct(perGram, benchG);
      const reportedReserve = live.reduce((s, p) => s + p.reserveUsd, 0);
      const totalReserve = tradable.reduce((s, p) => s + p.reserveUsd, 0);
      const vol24 = live.reduce((s, p) => s + (p.volume24hUsd || 0), 0);
      const best = tradable[0] ?? null;
      const exit = Object.fromEntries(
        sizes.map((s) => [s, totalReserve > 0 ? exitImpactPct(s, totalReserve) : null])
      );
      const observed = observedExit(raw.tradesByToken?.[t.id] ?? [], t.platforms.solana, sizes);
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
          priceBasis,
          pricePerGramUsd: perGram,
          premiumPct: premium,
          impliedGrams: impliedGrams(price, benchG),
          liquidityUsd: totalReserve,
          reportedLiquidityUsd: reportedReserve,
          volume24hUsd: vol24,
          turnover24h: totalReserve > 0 ? vol24 / totalReserve : null,
          poolCount: live.length,
          bestPool: best && { address: best.address, name: best.name, dex: best.dex, reserveUsd: best.reserveUsd },
          pools: live.slice(0, 8).map((p) => ({
            address: p.address, name: p.name, dex: p.dex, counter: p.counterSymbol,
            priceUsd: p.priceUsd, reserveUsd: p.reserveUsd, volume24hUsd: p.volume24hUsd,
            active: p.active, kind: p.kind,
          })),
          exitImpactPct: exit,
          observedExit: observed,
        },
        historyKind: ozPerToken ? 'premiumPct' : 'impliedGrams',
        history,
        reading: reading({
          premium,
          impact10k: exit[10000] ?? null,
          observed10k: observed.bySize[10000] ?? null,
          unitVerified: Boolean(unit.verified && grams),
          tradableShare: reportedReserve > 0 ? totalReserve / reportedReserve : null,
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
      reportedLiquidityUsd: tokens.reduce((s, t) => s + (t.solana.reportedLiquidityUsd || 0), 0),
      volume24hUsd: tokens.reduce((s, t) => s + (t.solana.volume24hUsd || 0), 0),
    },
    tokens,
    errors: raw.errors ?? [],
  };
}
