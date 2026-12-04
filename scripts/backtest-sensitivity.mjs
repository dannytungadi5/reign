// Sensitivity check for the rule policy: fee on every moved amount, current 90-day window and the previous (out-of-sample) one, max drawdown.
// Same rules and the same simplifications as backtest.mjs (fixed 4% APY for A, B = HBAR, no slippage). A sanity check, not a performance claim.
import fs from 'fs';
import { computeRisk } from '../agent/src/risk.mjs';
import { ruleDecision, simulate } from '../agent/src/decide.mjs';
const pol = JSON.parse(fs.readFileSync(new URL('../specs/policy.json', import.meta.url)));
const policy = { maxPerAction: pol.limits.maxPerActionUnits, maxPerDay: pol.limits.maxPerDayUnits, riskThreshold: pol.limits.riskThreshold };
const j = await fetch('https://api.coingecko.com/api/v3/coins/hedera-hashgraph/market_chart?vs_currency=usd&days=365&interval=daily').then((r) => r.json());
const P = j.prices.map((x) => x[1]), V = j.total_volumes.map((x) => x[1]), T = j.prices.map((x) => x[0]);
const N = P.length;
function run(start, end, feeBps, apyA = 0.04) {
  let a = 5, b = 5, bhA = 5, bhB = 5, moves = 0, peak = 10, mdd = 0, bhPeak = 10, bhMdd = 0;
  for (let d = start; d < end; d++) {
    const risk = computeRisk({ prices: P.slice(d - 29, d + 1), volumes: V.slice(d - 29, d + 1) });
    const dec = ruleDecision(risk, policy), sim = simulate(dec, risk, policy, null, 0);
    if (sim.result === 'allow') { const x = Math.min(dec.amount / 1e6, dec.toB ? a : b); const fee = x * feeBps / 1e4; if (dec.toB) { a -= x; b += x - fee; } else { b -= x; a += x - fee; } moves++; }
    const r = P[d + 1] / P[d];
    a *= 1 + apyA / 365; b *= r; bhA *= 1 + apyA / 365; bhB *= r;
    const v = a + b, bv = bhA + bhB; peak = Math.max(peak, v); mdd = Math.max(mdd, 1 - v / peak); bhPeak = Math.max(bhPeak, bv); bhMdd = Math.max(bhMdd, 1 - bv / bhPeak);
  }
  return { final: +(a + b).toFixed(3), buyHold: +(bhA + bhB).toFixed(3), allB: +(10 * P[end] / P[start]).toFixed(3), moves, maxDrawdownPct: +(mdd * 100).toFixed(1), buyHoldMaxDrawdownPct: +(bhMdd * 100).toFixed(1) };
}
const iso = (i) => new Date(T[i]).toISOString().slice(0, 10);
const windows = [
  { name: 'current', start: N - 90, end: N - 1 },
  { name: 'previous (out-of-sample)', start: N - 180, end: N - 91 },
  { name: 'third (out-of-sample, older)', start: N - 270, end: N - 181 },
];
const out = { note: 'Start value is 10 units. Fee is charged on each moved amount. Rule policy only; in-sample thresholds; no slippage.', windows: windows.map((w) => ({ window: w.name, from: iso(w.start), to: iso(w.end), byFeeBps: Object.fromEntries([0, 5, 10, 30].map((f) => [f, run(w.start, w.end, f)])) })) };
out.byApyA = Object.fromEntries(windows.map((w) => [w.name, Object.fromEntries([0, 0.04, 0.08].map((y) => [(y * 100) + '%', run(w.start, w.end, 10, y)]))]));
out.note += ' byApyA: strategy A yield 0%, 4%, 8% at 10 bps fee (B is the HBAR price with no yield, so the lean-to-B rule is tested against an A that pays more or less).';
fs.writeFileSync(new URL('../specs/backtest-sensitivity.json', import.meta.url), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 1));
