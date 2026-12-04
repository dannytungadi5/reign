// Risk score 0-100: 0.40 volatility z-score + 0.30 liquidity + 0.30 momentum. Deterministic, no LLM.
const clamp = (x) => Math.max(0, Math.min(100, x));
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
export function computeRisk(data) {
  const p = data.prices, v = data.volumes;
  if (!Array.isArray(p) || p.length < 20 || !Array.isArray(v) || v.length < 3) throw new Error('insufficient-data: need at least 20 price points and 3 volume points');
  const rets = p.slice(1).map((x, i) => Math.log(x / p[i]));
  const recent = rets.slice(-7), base = rets.slice(0, -7);
  const volRecent = sd(recent), volBase = Math.max(sd(base), 1e-6);
  const z = (volRecent - mean(base.map((_, i) => sd(base.slice(Math.max(0, i - 6), i + 1))))) / volBase;
  const vol = clamp(50 + 25 * (volRecent / volBase - 1) + 10 * z);
  const vLast = mean(v.slice(-3)), vAvg = mean(v);
  if (!(vAvg > 0)) throw new Error('insufficient-data: zero or missing volume');
  const liq = clamp(50 - 40 * (vLast / vAvg - 1)); // thin volume vs 30d average = riskier
  const ret7 = p[p.length - 1] / p[p.length - 8] - 1;
  const mom = clamp(50 - 250 * ret7); // sharp drawdown = riskier
  const score = Math.round(0.4 * vol + 0.3 * liq + 0.3 * mom);
  const flags = [];
  if (vol > 65) flags.push('high-vol'); if (liq > 65) flags.push('thin-liquidity'); if (mom > 65) flags.push('drawdown');
  return { score, components: { vol: Math.round(vol), liq: Math.round(liq), mom: Math.round(mom) }, flags, inputs: { price: p[p.length - 1], ret7d: +ret7.toFixed(4), vol7d: +volRecent.toFixed(4), vol24h: Math.round(v[v.length - 1]) } };
}
