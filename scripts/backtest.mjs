// Backtest over 89 daily steps (90 daily price points) of the deterministic rule policy under the mandate. Daily steps, HBAR/USD from CoinGecko.
// Strategy A = stable (APY 4%), strategy B = HBAR exposure. The guard blocks moves when risk >= threshold or caps are hit.
import fs from 'fs';
import { computeRisk } from '../agent/src/risk.mjs';
import { ruleDecision, simulate } from '../agent/src/decide.mjs';
const pol = JSON.parse(fs.readFileSync(new URL('../specs/policy.json', import.meta.url)));
const policy = { maxPerAction: pol.limits.maxPerActionUnits, maxPerDay: pol.limits.maxPerDayUnits, riskThreshold: pol.limits.riskThreshold };
const j = await fetch('https://api.coingecko.com/api/v3/coins/hedera-hashgraph/market_chart?vs_currency=usd&days=120&interval=daily').then((r) => r.json());
const P = j.prices.map((x) => x[1]), V = j.total_volumes.map((x) => x[1]);
const N = P.length, start = N - 90;
let a = 5, b = 5; // portfolio units (value in USD-equivalent "units")
let bhA = 5, bhB = 5;
const log = { days: 0, moves: 0, deniedRisk: 0, holds: 0 };
for (let d = start; d < N - 1; d++) {
  const win = { prices: P.slice(d - 29, d + 1), volumes: V.slice(d - 29, d + 1) };
  const risk = computeRisk(win);
  const dec = ruleDecision(risk, policy);
  const sim = simulate(dec, risk, policy, null, 0);
  const r = P[d + 1] / P[d];
  log.days++;
  if (sim.result === 'allow') { const x = Math.min(dec.amount / 1e6, dec.toB ? a : b); if (dec.toB) { a -= x; b += x; } else { b -= x; a += x; } log.moves++; }
  else if (sim.rule === 'risk') log.deniedRisk++; else log.holds++;
  a *= 1 + 0.04 / 365; b *= r; bhA *= 1 + 0.04 / 365; bhB *= r;
}
const out = { period: '89 daily steps (90 price points)', start: new Date(j.prices[start][0]).toISOString().slice(0, 10), end: new Date(j.prices[N - 1][0]).toISOString().slice(0, 10), reignFinal: +(a + b).toFixed(3), buyHoldFinal: +(bhA + bhB).toFixed(3), allB_final: +(10 * P[N - 1] / P[start]).toFixed(3), ...log, note: 'rule-based policy only; LLM sizing not backtested (non-deterministic). Not financial advice.' };
fs.writeFileSync(new URL('../specs/backtest-90d.json', import.meta.url), JSON.stringify(out, null, 2));
console.log(out);
