// Decision: LLM sizes the move inside the cap; deterministic rules are the logged fallback. Never silent.
const LLM_URL = process.env.LLM_URL || 'https://text.pollinations.ai/openai';
const LLM_MODEL = process.env.LLM_MODEL || 'openai';
export function ruleDecision(risk, policy, portfolio) {
  const toB = risk.score < 45; // calm: lean to strategy B (higher yield); otherwise A (safe)
  let amount = Math.floor(policy.maxPerAction * Math.max(0.05, 1 - risk.score / 100));
  if (portfolio) { const src = BigInt(toB ? portfolio.A : portfolio.B); if (BigInt(amount) > src) amount = Number(src); } // never ask for more than the source leg holds (avoids a reverted tx)
  return { toB, amount, reasoning: `rule: risk ${risk.score} ${toB ? '<' : '>='} 45 so move to strategy ${toB ? 'B' : 'A'}; size scales with (1 - risk/100)`, model: 'rule-fallback', modelRequested: null };
}
export async function decide(risk, policy, portfolio) {
  const prompt = `You manage a vault with strategies A (safe) and B (higher yield). Policy: max ${policy.maxPerAction} per action, max ${policy.maxPerDay} per day, risk score must be below ${policy.riskThreshold}. Portfolio: ${JSON.stringify(portfolio)}. Risk: ${JSON.stringify(risk)}. Spent in the current 24h window: ${policy.spentToday ?? 0}. Your mandate is a smart DCA: while risk is below 60 you move one tranche from A to B each cycle (toB true) and you size the tranche from the risk components (smaller when vol, liq or mom is high, larger when calm), never above the per-action cap or what A holds. Hold (amount 0) only if risk is 60 or higher, A holds less than a useful tranche, or the daily budget is nearly used. If risk is 60 or higher and B holds funds, move a tranche back to A (toB false). Reply with JSON only: {"toB":boolean,"amount":integer,"reasoning":"one sentence"}.`;
  try {
    let r;
    for (let a = 0; a < 2; a++) {
      r = await fetch(LLM_URL, { method: 'POST', headers: { 'content-type': 'application/json', ...(process.env.LLM_KEY ? { authorization: 'Bearer ' + process.env.LLM_KEY } : {}) }, body: JSON.stringify({ model: LLM_MODEL, temperature: 0, messages: [{ role: 'user', content: prompt }] }), signal: AbortSignal.timeout(40000) });
      if (r.status !== 402 && r.status !== 429) break;
      await new Promise((x) => setTimeout(x, 47000)); // free tier: 1 reply / 45s per IP
    }
    if (!r.ok) throw new Error('llm http ' + r.status);
    const j = await r.json();
    const txt = j.choices[0].message.content; const o = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1));
    if (typeof o.toB !== 'boolean' || !Number.isSafeInteger(o.amount) || o.amount < 0) throw new Error('llm bad shape');
    return { toB: o.toB, amount: o.amount, reasoning: capBytes(String(o.reasoning || ''), 400), model: String(j.model || LLM_MODEL).replace(/[^\w.:\/-]/g, '').slice(0, 60) + '@temp0', modelRequested: LLM_MODEL };
  } catch (e) {
    console.warn('[LLM FAILED -> rule-fallback]', e.message);
    return { ...ruleDecision(risk, policy, portfolio), fallbackReason: String(e.message) };
  }
}
// ADVISORY dry run of the numeric rules only (risk, per-action cap, daily cap). It does not know the target allowlist or the paused flag; the guard onchain is the only enforcer.
export function simulate(decision, risk, policy, vaultAddr, spentToday) {
  if (decision.amount === 0) return { result: 'hold', rule: 'no-action' };
  if (risk.score >= policy.riskThreshold) return { result: 'deny', rule: 'risk' };
  if (decision.amount > policy.maxPerAction) return { result: 'deny', rule: 'limit' };
  if (spentToday + decision.amount > policy.maxPerDay) return { result: 'deny', rule: 'daily' };
  return { result: 'allow', rule: 'within-policy' };
}

// Cap by UTF-8 bytes (not characters) so a multibyte reply cannot push the HCS message over one chunk. Cut before hashing.
export function capBytes(s, n) { let b = Buffer.from(String(s), 'utf8'); if (b.length <= n) return String(s); b = b.subarray(0, n); let t = b.toString('utf8'); while (t.endsWith('\uFFFD')) t = t.slice(0, -1); return t; }
