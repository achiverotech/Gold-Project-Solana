// Invented inputs shaped like the API responses, used ONLY for tests and for the
// clearly labelled sample page shown before the first live run. Not real market data.

export function mockRaw(now = Date.UTC(2026, 11, 5, 12, 0, 0)) {
  const oz = 4450;
  const hours = Array.from({ length: 168 }, (_, i) => now - (167 - i) * 3600e3);
  const wave = (i, amp, period) => Math.sin((i / period) * 2 * Math.PI) * amp;
  const benchChart = hours.map((ms, i) => [ms, oz + wave(i, 25, 48)]);
  const series = (mult, amp) => hours.map((ms, i) => [Math.round(ms / 1000), (oz + wave(i, 25, 48)) * mult * (1 + wave(i, amp, 24))]);
  return {
    fetchedAt: new Date(now).toISOString(),
    errors: [],
    rwa: {
      id: 'gold',
      tokens: [
        { id: 'pax-gold', symbol: 'paxg', name: 'PAX Gold', issuer_details: { name: 'Paxos' }, platforms: { ethereum: '0xSAMPLE', solana: 'SAMPLEpaxg1111111111111111111111111111111' } },
        { id: 'tether-gold', symbol: 'xaut', name: 'Tether Gold', issuer_details: { name: 'Tether' }, platforms: { ethereum: '0xSAMPLE' } },
        { id: 'sample-gram-gold', symbol: 'sgg', name: 'Sample Gram Gold', issuer_details: { name: 'Sample Issuer' }, platforms: { solana: 'SAMPLEgram1111111111111111111111111111111' } },
        { id: 'sample-thin-gold', symbol: 'stg', name: 'Sample Thin Gold', issuer_details: { name: 'Sample Issuer B' }, platforms: { solana: 'SAMPLEthin1111111111111111111111111111111' } },
      ],
    },
    markets: [
      { id: 'pax-gold', current_price: 4452, market_cap: 1.9e9 },
      { id: 'tether-gold', current_price: 4448, market_cap: 2.7e9 },
      { id: 'sample-gram-gold', current_price: 143.2, market_cap: 3.4e7 },
      { id: 'sample-thin-gold', current_price: 4390, market_cap: 5e6 },
    ],
    poolsByToken: {
      'pax-gold': [
        { address: 'POOLa', name: 'PAXG / USDC', dex: 'sample-dex', counterSymbol: 'USDC', priceUsd: 4455, reserveUsd: 6_000_000, volume24hUsd: 1_500_000 },
        { address: 'POOLb', name: 'PAXG / SOL', dex: 'sample-dex', counterSymbol: 'SOL', priceUsd: 4461, reserveUsd: 1_000_000, volume24hUsd: 300_000 },
        { address: 'POOLdust', name: 'PAXG / X', dex: 'sample-dex', counterSymbol: 'X', priceUsd: 9999, reserveUsd: 50, volume24hUsd: 0 },
      ],
      'sample-gram-gold': [
        { address: 'POOLc', name: 'SGG / USDC', dex: 'sample-dex', counterSymbol: 'USDC', priceUsd: 143.9, reserveUsd: 400_000, volume24hUsd: 90_000 },
      ],
      'sample-thin-gold': [
        { address: 'POOLe', name: 'STG / OBSCURE', dex: 'sample-dex', counterSymbol: 'OBSCURE', priceUsd: 4600, reserveUsd: 9_000_000, volume24hUsd: 0 },
        { address: 'POOLd', name: 'STG / USDC', dex: 'sample-dex', counterSymbol: 'USDC', priceUsd: 4330, reserveUsd: 60_000, volume24hUsd: 4_000 },
      ],
    },
    ohlcvByToken: {
      'pax-gold': series(1.0008, 0.001),
      'sample-gram-gold': series(1 / 31.1034768 * 1.004, 0.002),
      'sample-thin-gold': series(0.974, 0.006),
    },
    benchChart,
  };
}

export const mockUnits = {
  'pax-gold': { grams: 31.1034768, basis: '1 token = 1 fine troy ounce', verified: true },
  'tether-gold': { grams: 31.1034768, basis: '1 token = 1 fine troy ounce', verified: true },
  'sample-gram-gold': { grams: 1, basis: '1 token = 1 gram (sample)', verified: true },
  // sample-thin-gold deliberately has no unit entry, to exercise the "unverified" path
};
