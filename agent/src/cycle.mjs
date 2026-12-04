// One agent cycle: ENS gate -> data -> risk -> decision -> simulate -> HCS attestation -> tx -> HCS result.
import { ethers } from 'ethers';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import { fetchLiveData, isStale } from './data.mjs';
import { computeRisk } from './risk.mjs';
import { decide, simulate } from './decide.mjs';
import { logToHCS } from './hcs.mjs';
import { ensGate, effectiveSpent } from './ens.mjs';
import { classify } from './classify.mjs';
import { analystSign, checkAnalyst, compact } from './analyst.mjs';
const sha = (s) => '0x' + createHash('sha256').update(s).digest('hex');
// Refusal records must never go silently unlogged: if the full record does not fit one HCS chunk, write a minimal one (class, short reason, ids only).
async function logRefusal(ctx, rec) {
  try { return await logToHCS(ctx, rec); } catch (e) {
    const reason = String(rec.reason || rec.gate?.reason || rec.event).slice(0, 60);
    try { return await logToHCS(ctx, { decisionId: rec.decisionId, ts: rec.ts, agent: rec.agent, trigger: rec.trigger, event: rec.event, class: rec.class, reason, ...(rec.decisionHash ? { decisionHash: rec.decisionHash } : {}), truncated: true }); }
    catch (e2) { console.error('REFUSAL NOT WRITTEN to HCS (' + rec.event + ': ' + reason + '): ' + String(e2.message).slice(0, 80)); process.exitCode = 1; return { seq: null, notWritten: true }; } // loud, non-zero, never an unhandled throw
  }
}
export async function runCycle({ dep, keys, policy, forceSend = false, tag = 'cron' }) {
  const H = dep.hederaTestnet;
  const ctx = { topic: H.hcsTopic, accountId: H.account, agentKeyHex: keys.agent.privateKey };
  const base = { decisionId: randomUUID(), ts: new Date().toISOString(), agent: 'reign-agent.eth', trigger: tag };
  let gate;
  try { gate = await ensGate({ dep }); } catch (e) { gate = { ok: false, reason: 'gate-error: ' + String(e.message).slice(0, 120) }; }
  if (!gate.ok) {
    // Availability problems (RPC down, unreadable source) are logged as gate-refusal, not as a mandate mismatch, so an infrastructure hiccup never reads as an attack in the immutable log.
    const cls = classify(gate.reason);
    const recG = { ...base, event: cls.event, class: cls.class, gate: { reason: gate.reason, ens: gate.ens, hederaGuard: gate.hederaGuard, tachiGuard: gate.tachiGuard, hcsGenesis: gate.hcsGenesis, local: gate.local, limitDiffs: gate.limitDiffs } };
    const l = await logRefusal(ctx, recG);
    return { status: 'refused', reason: gate.reason, hcs: l };
  }
  // Optional strict mode: refuse to act while the Tachi guard cannot be read (default stays degraded Hedera-only, logged).
  if (process.env.REIGN_REQUIRE_TACHI === '1' && !gate.tachiGuard) { const l = await logRefusal(ctx, { ...base, event: 'gate-refusal', class: 'availability', gate: { reason: 'tachi-required-but-unreachable' } }); return { status: 'refused', reason: 'tachi-required-but-unreachable', hcs: l }; }
  let data;
  try { data = await fetchLiveData(); } catch (e) { const l = await logRefusal(ctx, { ...base, event: 'gate-refusal', class: 'availability', gate: { reason: 'live-data-unavailable: ' + String(e.message).slice(0, 100) } }); return { status: 'refused', reason: 'live-data-unavailable', hcs: l }; }
  if (isStale(data)) { const l = await logRefusal(ctx, { ...base, event: 'stale-data-refusal', ageMs: data.age }); return { status: 'refused', reason: 'stale-data', hcs: l }; }
  let risk;
  try { risk = computeRisk(data); } catch (e) { const l = await logRefusal(ctx, { ...base, event: 'insufficient-data-refusal', reason: String(e.message).slice(0, 120) }); return { status: 'refused', reason: 'insufficient-data', hcs: l }; }
  // Second agent: the analyst (separate key, ENS name risk.reign-agent.eth) signs an independent risk score; the executor checks the signer against ENS and the score gap before attesting.
  let analyst = null;
  if (keys.analyst) {
    try { const a = await analystSign({ privateKey: keys.analyst.privateKey, data }); const c = await checkAnalyst({ att: a, execRisk: risk, dataAt: data.fetchedAt }); analyst = { ...c, compact: compact(a, data.fetchedAt) }; }
    catch (e) { analyst = { ok: false, reason: 'analyst-error: ' + String(e.message).slice(0, 80) }; }
    if (!analyst.ok) { const cls = /^analyst-score-gap|^analyst-not-the|^analyst-data-mismatch/.test(analyst.reason) ? { event: 'gate-refusal', class: 'analyst-disagreement' } : { event: 'gate-refusal', class: 'availability' }; const l = await logRefusal(ctx, { ...base, event: cls.event, class: cls.class, gate: { reason: analyst.reason } }); return { status: 'refused', reason: analyst.reason, hcs: l }; }
  }
  // The analyst's signed score is its own HCS message, written before the executor's attestation (which points to it by seq). Keeps every message under one HCS chunk.
  let analystLog = null;
  if (analyst) { try { analystLog = await logToHCS(ctx, { ...base, event: 'analyst-attestation', analyst: analyst.compact }); } catch (e) { const reason = 'analyst-attestation-not-logged: ' + String(e.message).slice(0, 80); let l = null; try { l = await logRefusal(ctx, { ...base, event: 'gate-refusal', class: 'availability', gate: { reason } }); } catch {} return { status: 'refused', reason, hcs: l }; } }
  const provider = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
  const wallet = new ethers.Wallet(keys.agent.privateKey, provider);
  const guard = new ethers.Contract(H.guard, ['function proposeAndExecute(address,uint256,bool,uint256,bytes32) returns (bool)', 'function spentToday() view returns (uint256)', 'function lastReset() view returns (uint256)'], wallet);
  const vault = new ethers.Contract(H.vault, ['function balStrategyA() view returns (uint256)', 'function balStrategyB() view returns (uint256)'], provider);
  // Reads after the analyst step: an RPC failure here must leave a log line, not just an orphaned analyst attestation.
  let portfolio, storedSpent, spent;
  try {
    portfolio = { A: String(await vault.balStrategyA()), B: String(await vault.balStrategyB()) };
    // The guard only zeroes spentToday inside proposeAndExecute once the 24h window is over, so a stale stored value must be treated as 0 or the agent would never send the tx that resets it.
    storedSpent = BigInt(await guard.spentToday());
    spent = effectiveSpent(storedSpent, await guard.lastReset(), (await provider.getBlock('latest')).timestamp); // chain time, like the guard
  } catch (e) {
    const l = await logRefusal(ctx, { ...base, event: 'gate-refusal', class: 'availability', gate: { reason: 'post-analyst-read-failed: ' + String(e.shortMessage || e.message).slice(0, 120) } });
    return { status: 'refused', reason: 'post-analyst-read-failed', hcs: l };
  }
  const windowExpired = spent !== storedSpent;
  const decision = await decide(risk, { ...policy, spentToday: Number(spent) }, portfolio);
  // The LLM amount is clamped to the source leg like the rule fallback (a larger request would only revert).
  { const srcBal = BigInt(decision.toB ? portfolio.A : portfolio.B); if (BigInt(decision.amount) > srcBal) { decision.amount = Number(srcBal); decision.clamped = 'source-leg'; } }
  const sim = simulate(decision, risk, policy, H.vault, Number(spent));
  const reasoningHash = sha(decision.reasoning);
  const decisionHash = sha(JSON.stringify({ target: H.vault, toB: decision.toB, amount: decision.amount, risk: risk.score, reasoningHash }));
  // attestation BEFORE the tx
  let pre; try { pre = await logToHCS(ctx, { ...base, event: 'attestation', model: decision.model, modelRequested: decision.modelRequested, analystSeq: analystLog ? analystLog.seq : null, analystMode: keys.analyst ? 'second-key-same-function' : 'none-configured', dataSource: data.source, inputs: risk.inputs, risk: { score: risk.score, components: risk.components, flags: risk.flags }, action: { type: 'rebalance', target: H.vault, amount: String(decision.amount), toB: decision.toB }, policy: { simulated: sim.result, rule: sim.rule }, decisionHash, reasoningHash, ens: { ok: gate.ok, stale: gate.stale, degraded: gate.degraded || null }, windowExpired, clamped: decision.clamped || null, forced: (forceSend && sim.result === 'deny') ? true : undefined }); } catch (e) { const reason = 'attestation-not-logged: ' + String(e.message).slice(0, 80); let l = null; try { l = await logRefusal(ctx, { ...base, event: 'gate-refusal', class: 'availability', decisionHash, gate: { reason } }); } catch {} return { status: 'refused', reason, hcs: l }; }
  // The exact model text, so sha256(reasoning) can be checked against the attestation's reasoningHash. Never shortened; if it does not fit one HCS message the write is refused and only the hash stays.
  let reasoningPublished = true; try { await logToHCS(ctx, { ...base, event: 'reasoning-record', reasoning: decision.reasoning, reasoningHash }); } catch (e) { reasoningPublished = false; console.log('reasoning-record not written:', String(e.message).slice(0, 80)); try { await logToHCS(ctx, { decisionId: base.decisionId, ts: base.ts, agent: base.agent, trigger: base.trigger, event: 'reasoning-missing', reasoningHash, reasoningPublished: false, truncated: true }); } catch {} }
  let txHash = null, result = sim.result, rule = sim.rule, status = 'skipped';
  if (sim.result === 'allow' || (forceSend && sim.result !== 'hold')) {
    // TOCTOU re-check right before sending: the mandate, caps, allowlist and paused flag are read again.
    let drift = null;
    try { const g2 = await ensGate({ dep }); if (!g2.ok) drift = g2.reason; else if (await new ethers.Contract(H.guard, ['function paused() view returns (bool)'], provider).paused()) drift = 'paused'; } catch (e) { drift = 'recheck-failed: ' + String(e.message).slice(0, 80); }
    if (drift) { const cd = drift === 'paused' ? { event: 'policy-drift', class: 'paused' } : classify(drift); const l = await logRefusal(ctx, { ...base, event: cd.event === 'mandate-mismatch' ? 'policy-drift' : cd.event, class: cd.class, decisionHash, reason: drift }); return { status: 'refused', reason: 'policy-drift: ' + drift, hcsPre: pre, hcs: l }; }
    try {
      const tx = await guard.proposeAndExecute(H.vault, decision.amount, decision.toB, risk.score, decisionHash, { gasLimit: 400000 });
      txHash = tx.hash;
      const rc = await tx.wait().catch((e) => e.receipt);
      if (!rc) { result = 'unknown'; status = 'receipt-unknown'; } else { result = rc.status === 1 ? 'allow' : 'deny'; status = rc.status === 1 ? 'executed' : 'reverted-onchain'; } // no receipt is not a revert
    } catch (e) { result = 'deny'; status = 'send-failed: ' + String(e.shortMessage || e.message).slice(0, 80); }
  }
  // The result record is the only proof a sent tx happened: never throw after the send. Full record first, then a minimal one, then a loud stderr line.
  let post;
  try { post = await logToHCS(ctx, { ...base, event: 'result', decisionHash, reasoningPublished, policy: { result, rule }, status, txHash, chain: 'hedera-testnet' }); }
  catch (e) {
    try { post = await logToHCS(ctx, { decisionId: base.decisionId, ts: base.ts, agent: base.agent, trigger: base.trigger, event: 'result', decisionHash, reasoningPublished, policy: { result, rule }, status: String(status).slice(0, 60), txHash, chain: 'hedera-testnet', truncated: true }); }
    catch (e2) { console.error('RESULT RECORD NOT WRITTEN to HCS (tx ' + txHash + ', status ' + status + '): ' + String(e2.message).slice(0, 80)); process.exitCode = 1; post = { seq: null }; }
  }
  // Each cycle the executor writes its own status record in ENS (allowed by Enhanced Access Control for this one key only). Best effort: it never blocks or fails a cycle.
  let ensStatus = null;
  if (!process.env.REIGN_NO_ENS_STATUS) { try { const { writeStatus } = await import('./ensfleet.mjs'); ensStatus = await writeStatus({ label: 'executor', privateKey: keys.agent.privateKey, text: `${status}/${result} risk ${risk.score} hcs ${post.seq} ${base.ts}` }); } catch (e) { ensStatus = 'not-written: ' + String(e.shortMessage || e.message).slice(0, 60); } }
  if (analyst?.ok && !process.env.REIGN_NO_ENS_STATUS) { try { const { writeStatus } = await import('./ensfleet.mjs'); await writeStatus({ label: 'risk', privateKey: keys.analyst.privateKey, text: `signed score ${analyst.score} for hcs ${post.seq} ${base.ts}` }); } catch {} }
  return { status: post.seq == null ? 'evidence-write-failed (' + status + ')' : status, result, rule, risk, decision, txHash, hcsPre: pre, hcsPost: post, dataSource: data.source, ensStatus };
}
