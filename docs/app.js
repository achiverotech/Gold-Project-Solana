// Renders docs/data/latest.json. No API key is used in the browser: the page only reads
// the static JSON that the scheduled job wrote.
(function () {
  'use strict';

  var usd = function (n, d) {
    if (n === null || n === undefined || !isFinite(n)) return '–';
    return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  };
  var compact = function (n) {
    if (n === null || n === undefined || !isFinite(n)) return '–';
    return '$' + Number(n).toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  };
  var pct = function (n, d) {
    if (n === null || n === undefined || !isFinite(n)) return '–';
    return (n > 0 ? '+' : '') + n.toFixed(d) + '%';
  };
  var el = function (tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  var premiumClass = function (p) {
    if (p === null) return '';
    var a = Math.abs(p);
    return a < 0.5 ? 'good' : a < 2 ? 'mid' : 'bad';
  };
  var impactClass = function (p) {
    if (p === null) return '';
    return p < 0.5 ? 'good' : p < 2 ? 'mid' : 'bad';
  };
  var levelClass = { fair: 'good', easy: 'good', watch: 'mid', moderate: 'mid', off: 'bad', hard: 'bad', unknown: '' };

  function tile(k, v, s) {
    var t = el('div', 'tile');
    t.appendChild(el('div', 'k', k));
    t.appendChild(el('div', 'v', v));
    if (s) t.appendChild(el('div', 's', s));
    return t;
  }

  function sparkline(points, kind) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 300 70');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    if (!points || points.length < 2) return svg;
    var ys = points.map(function (p) { return p[1]; });
    var min = Math.min.apply(null, ys), max = Math.max.apply(null, ys);
    if (kind === 'premiumPct') { min = Math.min(min, 0); max = Math.max(max, 0); }
    var span = max - min || 1;
    var x = function (i) { return (i / (points.length - 1)) * 300; };
    var y = function (v) { return 64 - ((v - min) / span) * 58; };
    if (kind === 'premiumPct') {
      var zero = document.createElementNS(ns, 'line');
      zero.setAttribute('x1', 0); zero.setAttribute('x2', 300);
      zero.setAttribute('y1', y(0)); zero.setAttribute('y2', y(0));
      zero.setAttribute('stroke', '#c9c2b0'); zero.setAttribute('stroke-dasharray', '3 3');
      zero.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.appendChild(zero);
    }
    var d = points.map(function (p, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p[1]).toFixed(1); }).join(' ');
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', '#9a6b00');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.appendChild(path);
    var label = kind === 'premiumPct'
      ? 'Premium to benchmark over the last 7 days, from ' + pct(Math.min.apply(null, ys), 2) + ' to ' + pct(Math.max.apply(null, ys), 2)
      : 'Implied grams of gold per token over the last 7 days';
    svg.setAttribute('aria-label', label);
    return svg;
  }

  function unitText(t) {
    if (t.unit.grams) {
      var oz = t.unit.grams / 31.1034768;
      var txt = Math.abs(oz - 1) < 1e-6 ? '1 troy oz (31.10 g)' : t.unit.grams.toFixed(4).replace(/\.?0+$/, '') + ' g';
      return txt;
    }
    return t.solana.impliedGrams ? 'implied ' + t.solana.impliedGrams.toFixed(3) + ' g' : 'unknown';
  }

  function row(t) {
    var tr = document.createElement('tr');
    var c0 = document.createElement('td');
    c0.appendChild(el('span', 'sym', t.symbol));
    c0.appendChild(el('span', 'sub', t.name + (t.issuer ? ' · ' + t.issuer : '')));
    tr.appendChild(c0);
    var u = el('span', 'sub', unitText(t) + ' per token');
    if (!t.unit.verified) u.appendChild(el('span', 'tag', 'unverified'));
    c0.appendChild(u);
    var px = el('td', 'num', usd(t.solana.priceUsd, 2));
    if (t.solana.pricePerGramUsd) px.appendChild(el('span', 'sub', usd(t.solana.pricePerGramUsd, 2) + ' per gram'));
    tr.appendChild(px);
    tr.appendChild(el('td', 'num ' + premiumClass(t.solana.premiumPct), pct(t.solana.premiumPct, 2)));
    var liq = el('td', 'num', compact(t.solana.liquidityUsd));
    if (t.solana.reportedLiquidityUsd > t.solana.liquidityUsd * 1.5 + 1000) {
      liq.appendChild(el('span', 'sub', 'of ' + compact(t.solana.reportedLiquidityUsd) + ' reported'));
    }
    tr.appendChild(liq);
    tr.appendChild(el('td', 'num', compact(t.solana.volume24hUsd)));
    [1000, 10000, 100000].forEach(function (s) {
      var obs = t.solana.observedExit && t.solana.observedExit.bySize ? t.solana.observedExit.bySize[s] : null;
      var est = t.solana.exitImpactPct ? t.solana.exitImpactPct[s] : null;
      var td;
      if (obs && obs.medianPct !== null && obs.medianPct !== undefined) {
        var c = Math.max(0, obs.medianPct);
        td = el('td', 'num ' + impactClass(c), c < 0.1 ? 'under 0.1%' : c.toFixed(2) + '%');
        td.appendChild(el('span', 'sub', obs.n + ' real sales'));
      } else if (est !== null && est !== undefined) {
        td = el('td', 'num muted', '≈ ' + est.toFixed(est < 1 ? 2 : 1) + '%');
        td.appendChild(el('span', 'sub', obs && obs.n ? 'estimate · ' + obs.n + ' sales' : 'estimate · no sales'));
      } else {
        td = el('td', 'num', '–');
      }
      tr.appendChild(td);
    });
    return tr;
  }

  function card(t) {
    var c = el('article', 'card');
    c.appendChild(el('h3', null, t.symbol + ' · ' + t.name));
    c.appendChild(el('p', 'issuer', (t.issuer || 'Issuer not listed') + ' · ' + unitText(t)));
    var pills = el('div', 'pills');
    pills.appendChild(el('span', 'pill ' + levelClass[t.reading.price], 'Price: ' + t.reading.price));
    pills.appendChild(el('span', 'pill ' + levelClass[t.reading.exit], 'Exit: ' + t.reading.exit));
    if (t.solana.turnover24h !== null && isFinite(t.solana.turnover24h)) {
      pills.appendChild(el('span', 'pill', 'Daily turnover: ' + (t.solana.turnover24h * 100).toFixed(0) + '% of liquidity'));
    }
    c.appendChild(pills);
    c.appendChild(el('p', 'read', t.reading.text));
    var ob = t.solana.observedExit;
    if (ob && ob.trades) {
      var bits = [ob.trades + ' trades checked over ' + (ob.windowHours < 48 ? ob.windowHours.toFixed(0) + ' hours' : (ob.windowHours / 24).toFixed(1) + ' days')];
      if (ob.medianTradeUsd !== null && ob.medianTradeUsd !== undefined) bits.push('typical trade ' + (ob.medianTradeUsd < 1 ? 'under $1' : compact(ob.medianTradeUsd)));
      if (ob.typicalSmallTradeCostPct !== null) bits.push('small trades cost about ' + Math.max(0, ob.typicalSmallTradeCostPct).toFixed(2) + '%');
      if (ob.largestSell) bits.push('largest sale measured ' + compact(ob.largestSell.usd) + ' at ' + 'a cost of ' + Math.max(0, ob.largestSell.costPct).toFixed(2) + '%');
      c.appendChild(el('p', 'obs', bits.join(' · ')));
    }
    c.appendChild(sparkline(t.history, t.historyKind));
    var cap = el('div', 'cap');
    cap.appendChild(el('span', null, t.historyKind === 'premiumPct' ? 'Premium to benchmark, 7 days (dashed line = 0%)' : 'Implied grams of gold per token, 7 days'));
    cap.appendChild(el('span', null, t.solana.bestPool ? 'Deepest cash pool: ' + t.solana.bestPool.name : 'No pool'));
    c.appendChild(cap);
    if (t.solana.pools && t.solana.pools.length) {
      var ul = el('ul', 'pools');
      t.solana.pools.slice(0, 5).forEach(function (p) {
        var li = el('li');
        li.appendChild(el('span', 'pn', p.name + (p.dex ? ' · ' + p.dex : '')));
        li.appendChild(el('span', 'pv', compact(p.reserveUsd) + ' reserves · ' + compact(p.volume24hUsd) + ' 24h'));
        if (p.kind === 'gold') li.appendChild(el('span', 'tag', 'gold-to-gold'));
        if (p.kind === 'other') li.appendChild(el('span', 'tag', 'thin pair'));
        if (!p.active) li.appendChild(el('span', 'tag', 'no recent trades'));
        ul.appendChild(li);
      });
      c.appendChild(ul);
    }
    c.appendChild(el('div', 'addr', 'Solana mint: ' + t.solanaAddress));
    return c;
  }

  fetch('data/latest.json', { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(function (s) {
      document.getElementById('sample').hidden = !s.sample;
      var when = new Date(s.generatedAt);
      document.getElementById('stamp').textContent =
        (s.sample ? 'Sample generated ' : 'Updated ') + when.toUTCString() + ' · refreshed hourly';
      if (s.errors && s.errors.length) {
        var e = document.getElementById('errors');
        e.hidden = false;
        e.textContent = 'Some data could not be loaded in the last run: ' + s.errors.join('; ');
      }
      var tiles = document.getElementById('tiles');
      tiles.appendChild(tile('Gold benchmark', usd(s.benchmark.usdPerTroyOz, 2), 'per troy ounce · ' + usd(s.benchmark.usdPerGram, 2) + ' per gram'));
      tiles.appendChild(tile('Gold tokens on Solana', String(s.totals.tokensOnSolana), 'tracked by CoinGecko'));
      var rep = s.totals.reportedLiquidityUsd;
      if (rep === undefined) rep = s.tokens.reduce(function (a, t) { return a + (t.solana.reportedLiquidityUsd || 0); }, 0);
      tiles.appendChild(tile('Reported pool reserves', compact(rep), 'all Solana pools, as reported'));
      tiles.appendChild(tile('Tradable liquidity', compact(s.totals.liquidityUsd), 'against dollars or SOL only'));
      var turn = s.totals.liquidityUsd > 0 ? (s.totals.volume24hUsd / s.totals.liquidityUsd) * 100 : null;
      tiles.appendChild(tile('24h volume', compact(s.totals.volume24hUsd), turn === null ? '' : turn.toFixed(0) + '% of liquidity'));
      var tbody = document.querySelector('#table tbody');
      var cards = document.getElementById('cards');
      if (!s.tokens.length) {
        var tr = document.createElement('tr');
        var td = el('td', null, 'No gold tokens with a Solana address were returned.');
        td.colSpan = 8; tr.appendChild(td); tbody.appendChild(tr);
      }
      s.tokens.forEach(function (t) { tbody.appendChild(row(t)); cards.appendChild(card(t)); });
    })
    .catch(function (err) {
      document.getElementById('stamp').textContent = 'Could not load data (' + err.message + ').';
    });
})();
