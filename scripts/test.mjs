// Run with: node scripts/test.mjs          (unit tests only)
//           node scripts/test.mjs --sample (also writes the labelled sample page data)
import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import {
  TROY_OZ_G, median, solanaPrice, pickHistoryPool, classifyPools, premiumPct,
  normaliseTrades, tradeCosts, candleCosts, observedExit, impliedGrams, exitImpactPct, ratioSeries, buildSnapshot,
} from './lib/metrics.mjs';
import { mockRaw, mockUnits } from './mock.mjs';

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

// median
assert.equal(median([3, 1, 2]), 2);
assert.equal(median([4, 2]), 3);
assert.equal(median([NaN]), null);

// price: volume-weighted over active pools, dust and stale pools ignored
near(solanaPrice([
  { priceUsd: 100, reserveUsd: 3000, volume24hUsd: 3000 },
  { priceUsd: 200, reserveUsd: 1000, volume24hUsd: 1000 }, // >20% from median of [100,200]=150 -> both dropped? no: 100/150-1=-33%
]).price, 150); // both outside 20% band -> falls back to the median
near(solanaPrice([
  { priceUsd: 100, reserveUsd: 3000, volume24hUsd: 3000 },
  { priceUsd: 104, reserveUsd: 1000, volume24hUsd: 1000 },
  { priceUsd: 9999, reserveUsd: 10, volume24hUsd: 0 },      // dust
  { priceUsd: 150, reserveUsd: 5e6, volume24hUsd: 0 },      // deep but never trades -> ignored while others trade
]).price, 101);
// nothing traded: liquidity-weighted
near(solanaPrice([
  { priceUsd: 100, reserveUsd: 3000, volume24hUsd: 0 },
  { priceUsd: 104, reserveUsd: 1000, volume24hUsd: 0 },
]).price, 101);
assert.equal(solanaPrice([{ priceUsd: 100, reserveUsd: 10 }]).price, null);
// history pool: most traded wins over deepest
assert.equal(pickHistoryPool([
  { address: 'deep', priceUsd: 1, reserveUsd: 9e6, volume24hUsd: 0, counterSymbol: 'OBSCURE' },
  { address: 'busy', priceUsd: 1, reserveUsd: 5e4, volume24hUsd: 9e4, counterSymbol: 'USDC' },
]).address, 'busy');

// premium
near(premiumPct(101, 100), 1, 1e-9);
near(premiumPct(98, 100), -2, 1e-9);
assert.equal(premiumPct(NaN, 100), null);

// implied grams: a token at one ounce's price implies one troy ounce
near(impliedGrams(4450, 4450 / TROY_OZ_G), TROY_OZ_G, 1e-9);

// exit impact: selling an amount equal to one side of the pool moves price 50%
near(exitImpactPct(500, 1000), 50);
near(exitImpactPct(10_000, 6_000_000), (10_000 / 3_010_000) * 100);
assert.equal(exitImpactPct(1000, 0), null);

// ratio series aligns to the nearest benchmark hour and drops far-away points
const rs = ratioSeries([[3600, 50], [7200, 55], [999999, 1]], [[3600e3, 100], [7200e3, 110]]);
assert.deepEqual(rs, [[3600, 0.5], [7200, 0.5]]);

// full snapshot on mock inputs
const snap = buildSnapshot(mockRaw(), mockUnits, { sample: true });
assert.equal(snap.sample, true);
near(snap.benchmark.usdPerTroyOz, 4450, 1e-6); // median of 4452 and 4448
assert.equal(snap.tokens.length, 3); // tether-gold has no Solana address in the mock
const paxg = snap.tokens.find((t) => t.id === 'pax-gold');
near(paxg.solana.priceUsd, (4455 * 1.5e6 + 4461 * 3e5) / 1.8e6, 1e-6); // volume-weighted, both are cash pools
near(paxg.solana.exitImpactPct[10000], (10000 / (3.5e6 + 10000)) * 100, 1e-9); // combined 7M of cash reserves
near(paxg.solana.premiumPct, (paxg.solana.priceUsd / 4450 - 1) * 100, 1e-6);
assert.equal(paxg.solana.poolCount, 2);
assert.equal(paxg.reading.price, 'fair');
assert.equal(paxg.reading.exit, 'easy');
const gram = snap.tokens.find((t) => t.id === 'sample-gram-gold');
near(gram.solana.pricePerGramUsd, 143.9, 1e-9);
near(gram.solana.premiumPct, (143.9 / (4450 / TROY_OZ_G) - 1) * 100, 1e-6);
const thin = snap.tokens.find((t) => t.id === 'sample-thin-gold');
assert.equal(thin.unit.verified, false);
assert.equal(thin.solana.premiumPct, null);
assert.equal(thin.historyKind, 'impliedGrams');
assert.equal(thin.reading.exit, 'hard'); // 10k into the 60k USDC pool, not the 9M obscure pool
near(thin.solana.liquidityUsd, 60_000);
near(thin.solana.reportedLiquidityUsd, 9_060_000);
near(thin.solana.priceUsd, 4330); // the untraded obscure pool does not set the price
assert.ok(thin.reading.text.includes('thinly traded'));
// cash pools set the price even when a gold-to-gold pool trades more
near(solanaPrice(classifyPools([
  { priceUsd: 100, reserveUsd: 5e4, volume24hUsd: 1e4, counterSymbol: 'USDC' },
  { priceUsd: 103, reserveUsd: 5e4, volume24hUsd: 9e4, counterSymbol: 'XAUT0' },
], ['xaut0'])).price, 100);
assert.equal(classifyPools([{ counterSymbol: 'GLDx', reserveUsd: 1, priceUsd: 1 }])[0].kind, 'gold');
assert.ok(paxg.history.length > 100);

// observed exit cost from trades
{
  const G = 'GOLDMINT', C = 'USDCMINT';
  const sell = (ts, gold, price) => ({ ts, fromAddr: G, toAddr: C, fromAmt: gold, toAmt: gold * price, pFromUsd: price, pToUsd: 1 });
  const buy = (ts, gold, price) => ({ ts, fromAddr: C, toAddr: G, fromAmt: gold * price, toAmt: gold, pFromUsd: 1, pToUsd: price });
  const n = normaliseTrades([sell(10, 2, 100), buy(20, 1, 101), { ts: 30, fromAddr: 'X', toAddr: 'Y', fromAmt: 1, toAmt: 1, pFromUsd: 1, pToUsd: 1 }], G);
  assert.equal(n.length, 2);
  assert.equal(n[0].side, 'sell'); near(n[0].usd, 200); near(n[0].price, 100);
  assert.equal(n[1].side, 'buy'); near(n[1].usd, 101); near(n[1].price, 101);
  // three small trades at 100 set the recent price; a sale at 99 then costs 1%
  const c = tradeCosts(normaliseTrades([sell(0, 1, 100), buy(60, 1, 100), sell(120, 1, 100), sell(180, 100, 99)], G));
  assert.equal(c.length, 1); near(c[0].costPct, 1, 1e-9); near(c[0].usd, 9900);
  // a trade more than an hour after the earlier ones has no reference and is skipped
  assert.equal(tradeCosts(normaliseTrades([sell(0, 1, 100), sell(1, 1, 100), sell(2, 1, 100), sell(9000, 1, 90)], G)).length, 0);
  // five ~10k sales each 0.4% below the recent price -> median 0.4% in the 10k bucket only
  const raw = [];
  let ts = 0;
  for (let k = 0; k < 5; k++) {
    raw.push(buy(ts += 60, 0.1, 100), sell(ts += 60, 0.1, 100), buy(ts += 60, 0.1, 100));
    raw.push(sell(ts += 60, 100, 99.6));
  }
  const o = observedExit([raw], G);
  assert.equal(o.bySize[10000].n, 5); near(o.bySize[10000].medianPct, 0.4, 1e-9);
  assert.equal(o.bySize[100000].medianPct, null);
  near(o.largestSell.usd, 9960);
  assert.equal(observedExit([], G).trades, 0);
  // big sales priced against the last completed hourly candle
  const cc = candleCosts(normaliseTrades([sell(7300, 100, 99), sell(100000, 100, 99)], G), [[0, 101], [3600, 100]]);
  assert.equal(cc.length, 1); // 7300 uses the candle that closed at 7200; 100000 has no candle within 3h
  near(cc[0].costPct, 1, 1e-9);
  // merged: the same sale seen in both lists is counted once
  const dup = observedExit([{ trades: raw, bigTrades: raw.filter((x) => x.fromAmt === 100), candles: [[-3600, 100]] }], G);
  assert.equal(dup.bySize[10000].n, 5);
  near(dup.medianTradeUsd, 10, 1e-9);
}

console.log('All tests passed.');

if (process.argv.includes('--sample')) {
  const dir = new URL('../docs/data/', import.meta.url);
  await mkdir(dir, { recursive: true });
  await writeFile(new URL('latest.json', dir), JSON.stringify(snap, null, 1));
  await writeFile(new URL('history.json', dir), JSON.stringify([{ sample: true, t: snap.generatedAt }]));
  console.log('Wrote labelled sample data to docs/data/.');
}
