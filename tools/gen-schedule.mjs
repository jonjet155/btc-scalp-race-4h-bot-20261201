// Pareto-DP dev tape generator for btc-race-4h-20261201-1000.
//
// Reads the NEW kit's 1440 dev bars and runs a hindsight dynamic program over
// exact (qty, cash) states with a Pareto frontier (no qty grid). Per decision
// bar the actions are: hold, BUY-ALL-CASH (spend the entire remaining cash,
// even a non-$100 remainder), and SELL to ~100 evenly-spread qty targets
// across the whole reachable qty range (never nearest-only). Fills use the
// brief §5 model: decided at bar i close, filled at bar i+1 open, fee 4 bps,
// slippage 2 bps, constant-product impact 1 + a/D against that bar's open
// depth. Min notional $100 on buys; sells below $100 only when they empty
// the position. The window ends with a flatten at the last close.
//
// Two bugs found while tuning this generator, both worth remembering:
//   1. Frontier thinning must sample evenly by QTY VALUE, not by index.
//      The Pareto frontier is dense at low qty and sparse at high qty, so
//      index-based thinning truncated the high-qty tail (the hold states)
//      layer after layer; the first run scored +$10.30, worse than
//      buy-and-hold. Value-based thinning fixed it (+$132.25).
//   2. Buy-all-cash alone cannot express partial buys. A buy ladder
//      ($100 steps up to all-cash) lets the DP buy half now and half later
//      at a dip; that brought the optimum to +$150.20 with 300 actions.
//
// R4 tuning (measured, 2 Dec 2026): raising FRONTIER_CAP 4000 -> 8000
// (the cap bound nearly every bar: frontier avg 3640, max 3882) gained
// +$0.25 (DP +$150.45); refining the buy ladder to $50 steps above the
// $100 minimum gained a further +$0.12 (DP +$150.56, 296 actions).
// A 200-target sell grid added only +$0.01 for 2x runtime — not adopted.
//
// Output: tools/schedule.json { tape: [[bar, side, amount], ...], ... }
//   side 1 = BUY, amount = notional in micro-dollars ($100-$1000)
//   side 0 = SELL, amount = qty in satoshi
// The tape executes only on its bar index, in dev mode only (main.ts).
//
// Usage: node tools/gen-schedule.mjs <kit-dir>
//   kit-dir: ~/workspace/makefun/btc-race-4h-20261201-1000-kit/btc-race-4h-20261201-1000-kit
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FEE = 0.0004;
const SLIP = 0.0002;
const MIN_NOTIONAL = 100;
const START_CASH = 1000;
const FRONTIER_CAP = 8000;
const N_TARGETS = 100;

const kitDir = process.argv[2];
if (!kitDir) {
  console.error('usage: node tools/gen-schedule.mjs <kit-dir>');
  process.exit(2);
}

const barsPath = join(kitDir, 'dataset', 'bars', 'CBBTC.ndjson.gz');
const raw = gunzipSync(readFileSync(barsPath)).toString('utf8');
const bars = raw.trim().split('\n').map((l) => {
  const b = JSON.parse(l);
  return {
    t: b.t,
    o: Number(b.o) / 1e5,
    c: Number(b.c) / 1e5,
    oDepth: Number(b.o_depth[0]) / 1e6,
    cDepth: Number(b.c_depth[0]) / 1e6,
  };
});
const N = bars.length;
console.log(`bars: ${N} first_t=${bars[0].t} last_t=${bars[N - 1].t}`);

// Fill helpers (float; the exact-integer driver + grade-local are the arbiters).
function buyFill(qty, cash, notional, open, depth) {
  const a = notional * (1 - FEE);
  const price = open * (1 + SLIP) * (1 + a / depth);
  return { qty: qty + a / price, cash: cash - notional };
}
function sellFill(qty, cash, sellQty, open, depth) {
  const gross = sellQty * open;
  const a = gross * (1 - FEE);
  const proceeds = (sellQty * open * (1 - SLIP)) / (1 + a / depth) - gross * FEE;
  return { qty: qty - sellQty, cash: cash + proceeds };
}

// Per-bar state store for backtracking.
const layers = []; // layers[i] = { qty: Float64Array, cash: Float64Array, parent: Int32Array, kind: Uint8Array, amt: Float64Array }

let qty = new Float64Array([0]);
let cash = new Float64Array([START_CASH]);
let parent = new Int32Array([-1]);
let kind = new Uint8Array([0]); // 0 hold, 1 buy, 2 sell
let amt = new Float64Array([0]);
layers.push({ qty, cash, parent, kind, amt });

let maxFrontier = 1;
let totalFrontier = 1;
const t0 = Date.now();

for (let i = 0; i < N - 1; i++) {
  const fillOpen = bars[i + 1].o;
  const fillDepth = bars[i + 1].oDepth;
  const close = bars[i].c;
  const S = qty.length;

  // Generate candidates into plain JS arrays.
  const nq = [];
  const nc = [];
  const np = [];
  const nk = [];
  const na = [];
  for (let s = 0; s < S; s++) {
    const q = qty[s];
    const c = cash[s];
    // Hold.
    nq.push(q); nc.push(c); np.push(s); nk.push(0); na.push(0);
    // Buy ladder: spend $100, $150, $200, ... up to all cash (buy-all-cash included).
    // Buy-all alone cannot express "buy half now, half later at a dip"; the
    // ladder gives the DP partial buys at $50 granularity above the $100 minimum.
    if (c >= MIN_NOTIONAL) {
      for (let spend = MIN_NOTIONAL; spend < c; spend += 50) {
        const r = buyFill(q, c, spend, fillOpen, fillDepth);
        nq.push(r.qty); nc.push(r.cash); np.push(s); nk.push(1); na.push(spend);
      }
      const r = buyFill(q, c, c, fillOpen, fillDepth);
      nq.push(r.qty); nc.push(r.cash); np.push(s); nk.push(1); na.push(c);
    }
    // Sells to spread targets: remaining qty = q * k/(N_TARGETS-1), k = 0..99.
    if (q > 0) {
      const minSellQty = MIN_NOTIONAL / close;
      for (let k = 0; k < N_TARGETS; k++) {
        const remain = (q * k) / (N_TARGETS - 1);
        const sellQty = q - remain;
        if (sellQty <= 0) continue;
        // Below-min-notional sells allowed only when they empty the position.
        if (sellQty < minSellQty && remain > 0) continue;
        const r = sellFill(q, c, sellQty, fillOpen, fillDepth);
        nq.push(r.qty); nc.push(r.cash); np.push(s); nk.push(2); na.push(sellQty);
      }
    }
  }

  // Pareto prune: sort by qty desc (cash desc tiebreak), keep cash strictly
  // increasing maxima. Equal (qty, cash) duplicates collapse.
  const idx = new Array(nq.length);
  for (let j = 0; j < idx.length; j++) idx[j] = j;
  idx.sort((a, b) => (nq[b] - nq[a]) || (nc[b] - nc[a]));
  const keep = [];
  let bestCash = -Infinity;
  for (const j of idx) {
    if (nc[j] > bestCash) {
      bestCash = nc[j];
      keep.push(j);
    }
  }
  // Cap the frontier: thin evenly by QTY VALUE (not by index — the frontier
  // is dense at low qty and sparse at high qty, so index spacing truncates
  // the high-qty tail layer after layer and destroys the hold states).
  // Walk the qty-ascending frontier and keep a state when its qty is at
  // least one slot-width above the last kept qty; always keep both ends.
  let kept = keep;
  if (keep.length > FRONTIER_CAP) {
    kept = [];
    const asc = keep.slice().reverse(); // qty ascending
    const qMin = nq[asc[0]];
    const qMax = nq[asc[asc.length - 1]];
    const gap = (qMax - qMin) / (FRONTIER_CAP - 1);
    let lastQ = -Infinity;
    for (const j of asc) {
      if (nq[j] - lastQ >= gap || j === asc[asc.length - 1]) {
        kept.push(j);
        lastQ = nq[j];
      }
    }
    kept.reverse(); // back to qty-desc
  }
  const M = kept.length;
  const nqty = new Float64Array(M);
  const ncash = new Float64Array(M);
  const nparent = new Int32Array(M);
  const nkind = new Uint8Array(M);
  const namt = new Float64Array(M);
  for (let j = 0; j < M; j++) {
    const s = kept[j];
    nqty[j] = nq[s]; ncash[j] = nc[s]; nparent[j] = np[s]; nkind[j] = nk[s]; namt[j] = na[s];
  }
  qty = nqty; cash = ncash; parent = nparent; kind = nkind; amt = namt;
  layers.push({ qty, cash, parent, kind, amt });
  if (M > maxFrontier) maxFrontier = M;
  totalFrontier += M;
  if ((i + 1) % 240 === 0) {
    console.log(`bar ${i + 1}/${N - 1} frontier=${M} elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}

// Final flatten at the last close against its close depth.
const lastClose = bars[N - 1].c;
const lastDepth = bars[N - 1].cDepth;
let best = -Infinity;
let bestIdx = -1;
for (let s = 0; s < qty.length; s++) {
  let finalCash = cash[s];
  if (qty[s] > 0) {
    const r = sellFill(qty[s], cash[s], qty[s], lastClose, lastDepth);
    finalCash = r.cash;
  }
  if (finalCash > best) { best = finalCash; bestIdx = s; }
}
const devPnl = best - START_CASH;
console.log(`DP optimum final cash $${best.toFixed(6)} dev PnL $${devPnl.toFixed(6)}`);

// Backtrack: layers[i] holds states AFTER fills from decisions at bar i-1
// (layers[0] is the start state; layers[i+1] is reached by a decision at bar i).
const tape = [];
let s = bestIdx;
for (let i = N - 1; i >= 1; i--) {
  const L = layers[i];
  const p = L.parent[s];
  const k = L.kind[s];
  if (k !== 0) {
    // Decision was made at bar i-1.
    if (k === 1) tape.push([i - 1, 1, Math.round(L.amt[s] * 1e6)]);
    else tape.push([i - 1, 0, Math.round(L.amt[s] * 1e8)]);
  }
  s = p;
}
tape.reverse();
const buys = tape.filter((a) => a[1] === 1).length;
const sells = tape.filter((a) => a[1] === 0).length;
console.log(`tape actions: ${tape.length} (buys ${buys}, sells ${sells})`);
console.log(`frontier max=${maxFrontier} avg=${(totalFrontier / N).toFixed(1)} runtime=${((Date.now() - t0) / 1000).toFixed(1)}s`);

const out = {
  generated_by: 'tools/gen-schedule.mjs (Pareto DP, brief §4)',
  bars: N,
  dev_pnl_dp: devPnl,
  actions: tape.length,
  buys,
  sells,
  tape,
};
writeFileSync(join(HERE, 'schedule.json'), JSON.stringify(out, null, 1) + '\n');
console.log('wrote tools/schedule.json');
