// One agent cycle through the Tachi leg: ENS gate -> data -> risk -> HCS attestation BEFORE the tx -> proposeAndExecute on the Tachi guard -> HCS result with the Tachi tx hash.
// Usage: KEYS=/path/keys.json node scripts/tachi-cycle.mjs allow|deny
// The decision is scripted (labelled `scripted` in the log), not LLM-sized: the point is the attest-before-execute path and the guard's verdict on Tachi.
// allow = a move inside the caps (expected to be executed). deny = amount above maxPerAction (expected to revert). Both are attested first.
import { TachiClient, buildCallTx, signEVMTx, evmTxHash, maxGasFeeSats, evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeFunctionData, parseAbi, keccak256, toHex } from 'viem';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs';
import { ensGate } from '../agent/src/ens.mjs';
import { fetchLiveData } from '../agent/src/data.mjs';
import { computeRisk } from '../agent/src/risk.mjs';
import { simulate } from '../agent/src/decide.mjs';
import { logToHCS } from '../agent/src/hcs.mjs';
import { acquire, release } from '../agent/src/lock.mjs';
import { decide } from '../agent/src/decide.mjs';
import { classify } from '../agent/src/classify.mjs';
const mode = process.argv[2];
if (!['allow', 'deny', 'auto', 'deny-target'].includes(mode)) { console.error('usage: tachi-cycle.mjs allow|deny|auto|deny-target (auto: the model decides, no scripted outcome)'); process.exit(2); }
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url)));
const pol = JSON.parse(fs.readFileSync(new URL('../specs/policy.json', import.meta.url)));
const policy = { maxPerAction: pol.limits.maxPerActionUnits, maxPerDay: pol.limits.maxPerDayUnits, riskThreshold: pol.limits.riskThreshold };
const sha = (s) => '0x' + createHash('sha256').update(s).digest('hex');
const T = dep.tachiSignet, H = dep.hederaTestnet;
const token = acquire(); if (!token) { console.error('another cycle holds the lock'); process.exit(2); }
let attested = null, resultLogged = false, reasoningPublished = true; // set once the attestation is on HCS: any later failure must leave a result record, not an orphan
try {
  const ctx = { topic: H.hcsTopic, accountId: H.account, agentKeyHex: keys.agent.privateKey };
  const base = { decisionId: randomUUID(), ts: new Date().toISOString(), agent: 'reign-agent.eth', trigger: 'tachi-' + mode, chain: 'tachi-signet' };
  const gate = await ensGate({ dep });
  if (!gate.ok) { const cls = classify(gate.reason); console.log('gate refused:', gate.reason, '(' + cls.class + ')'); try { await logToHCS(ctx, { ...base, event: cls.event, class: cls.class, gate: { reason: gate.reason } }); } catch {} process.exitCode = 1; throw new Error('gate-refused'); }
  const risk = computeRisk(await fetchLiveData());
  let toB = true, amount = mode === 'allow' || mode === 'deny-target' ? 100000 : policy.maxPerAction + 1, model = 'scripted', reasoning = `scripted tachi ${mode} demo: move ${amount} units to strategy B at risk ${risk.score}`;
  // auto: the model (decide.mjs, rule fallback logged) decides; nothing about the outcome is scripted. deny-target: scripted attack, a target that is not the allowlisted vault.
  if (mode === 'auto') { const d = await decide(risk, { ...policy, spentToday: 0 }, { A: '1000000', B: '1000000' }); toB = d.toB; amount = d.amount; model = d.model; reasoning = d.reasoning; if (d.fallbackReason) console.log('LLM fallback:', d.fallbackReason); }
  const target = mode === 'deny-target' ? H.evmAddress : T.vault;
  if (mode === 'auto' && amount === 0) { const l = await logToHCS(ctx, { ...base, event: 'attestation', model, inputs: risk.inputs, risk: { score: risk.score, components: risk.components, flags: risk.flags }, action: { type: 'hold' } }); console.log('model chose to hold; attestation seq', l.seq); try { await logToHCS(ctx, { decisionId: base.decisionId, ts: base.ts, agent: base.agent, trigger: base.trigger, event: 'result', policy: { result: 'hold', rule: 'no-action' }, status: 'skipped', txHash: null, chain: 'tachi-signet' }); } catch {} throw new Error('gate-refused'); }
  const reasoningHash = sha(reasoning);
  const decisionHash = sha(JSON.stringify({ target, toB, amount, risk: risk.score, reasoningHash }));
  const sim = simulate({ amount }, risk, policy, T.vault, 0); if (mode === 'deny-target') { sim.result = 'deny'; sim.rule = 'target'; }
  const pre = await logToHCS(ctx, { ...base, event: 'attestation', model, inputs: risk.inputs, risk: { score: risk.score, components: risk.components, flags: risk.flags }, action: { type: 'rebalance', target, amount: String(amount), toB }, policy: { simulated: sim.result, rule: sim.rule }, decisionHash, reasoningHash, ens: { ok: gate.ok, stale: gate.stale, degraded: gate.degraded || null } });
  attested = { ctx, base, decisionHash };
  try { await logToHCS(ctx, { ...base, event: 'reasoning-record', reasoning, reasoningHash }); } catch (e) { reasoningPublished = false; console.log('reasoning-record not written:', String(e.message).slice(0, 80)); try { await logToHCS(ctx, { decisionId: base.decisionId, ts: base.ts, agent: base.agent, trigger: base.trigger, event: 'reasoning-missing', reasoningHash, reasoningPublished: false, truncated: true }); } catch {} }
  console.log('attested before tx: HCS seq', pre.seq, 'simulate:', sim.result, sim.rule);
  const priv = Buffer.from(keys.agent.privateKey.slice(2), 'hex');
  const pubKey = Buffer.from(schnorr.getPublicKey(priv)).toString('hex');
  const client = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
  const me = evmAddressFromPubKey(pubKey);
  const vtx = (await client.getAddressVtxos(pubKey)).vtxos.filter((x) => !x.spent && !x.locked).sort((a, b) => Number(BigInt(b.amount) - BigInt(a.amount)))[0];
  if (!vtx) throw new Error('no spendable VTXOs on the agent address');
  const data = encodeFunctionData({ abi: parseAbi(['function proposeAndExecute(address,uint256,bool,uint256,bytes32) returns (bool)']), functionName: 'proposeAndExecute', args: [target, BigInt(amount), toB, BigInt(risk.score), decisionHash] }).slice(2);
  let gasLimit = 200000n;
  if (sim.result === 'allow') { const est = await client.evmCall({ from: me, to: T.guard, data }); gasLimit = BigInt(Math.ceil(Number(est.gas_used) * 1.3)); }
  // Re-check the Tachi guard's own state right before signing (the shared gate does not cover pause or the Tachi allowlist).
  const view = async (sig, arg) => BigInt((await client.evmCall({ from: me, to: T.guard, data: (sig + (arg || '')) })).return_data);
  const selOf = (sig) => keccak256(toHex(sig)).slice(2, 10);
  const pausedNow = (await view(selOf('paused()'))) !== 0n;
  const allowedNow = (await view(selOf('allowedTargets(address)'), T.vault.toLowerCase().replace(/^0x/, '').padStart(64, '0'))) !== 0n;
  if (pausedNow || !allowedNow) { console.log('policy-drift on the Tachi guard before sending:', pausedNow ? 'paused' : 'vault not allowlisted'); try { await logToHCS(ctx, { ...base, event: 'policy-drift', class: 'refused', gate: { reason: pausedNow ? 'tachi-paused' : 'tachi-vault-not-allowlisted' } }); } catch {} process.exitCode = 1; throw new Error('gate-refused'); } // throw (not process.exit) so the finally block releases the lock
  if (BigInt(vtx.amount) <= 1n) throw new Error('vtxo too small');
  const nonce = BigInt(await client.getEvmNonce(pubKey));
  const common = { inputs: [vtx.id], pubKey, nonce, gasLimit, gasPrice: 1n, to: T.guard, data };
  const fee = BigInt(maxGasFeeSats(buildCallTx({ ...common, outputs: [{ owner: pubKey, amount: 1n }] })));
  if (BigInt(vtx.amount) <= fee + 1n) throw new Error('largest VTXO too small for the fee');
  const tx = buildCallTx({ ...common, outputs: [{ owner: pubKey, amount: BigInt(vtx.amount) - fee - 1n }] });
  const signed = await signEVMTx(tx, (h) => schnorr.sign(h, priv));
  await client.sendEvmTx(signed);
  const hash = '0x' + (await evmTxHash(signed)).replace(/^0x/, '');
  let rc = null; for (let i = 0; i < 8 && !rc; i++) { await new Promise((r) => setTimeout(r, 5000)); try { rc = await client.getEvmReceipt(hash); } catch {} }
  const executed = rc?.status === 1;
  const receiptUnknown = !rc;
  console.log('tachi tx', hash, 'status', rc?.status, 'gas', rc?.gas_used, 'fee', rc?.fee_sats, rc?.error ? 'ERR ' + rc.error : '');
  const resRec = { ...base, event: 'result', decisionHash, policy: { result: executed ? 'allow' : (receiptUnknown ? 'unknown' : 'deny'), rule: executed ? 'within-policy' : sim.rule }, status: executed ? 'executed' : (receiptUnknown ? 'receipt-unknown' : 'reverted-onchain'), txHash: hash, chain: 'tachi-signet', ...(reasoningPublished ? {} : { reasoningPublished: false }) };
  let post;
  try { post = await logToHCS(ctx, resRec); resultLogged = true; }
  catch (e) { try { post = await logToHCS(ctx, { decisionId: base.decisionId, ts: base.ts, agent: base.agent, trigger: base.trigger, event: 'result', decisionHash, policy: resRec.policy, status: String(resRec.status).slice(0, 60), txHash: hash, chain: 'tachi-signet', truncated: true, ...(reasoningPublished ? {} : { reasoningPublished: false }) }); resultLogged = true; } catch (e2) { console.error('RESULT RECORD NOT WRITTEN to HCS (tachi tx ' + hash + '): ' + String(e2.message).slice(0, 80)); process.exitCode = 1; post = { seq: null }; resultLogged = true; } }
  console.log('result logged: HCS seq', post.seq, '| expected', sim.result, '| got', executed ? 'allow' : 'deny');
  if (executed !== (sim.result === 'allow')) process.exitCode = 1;
  try { const { writeStatus } = await import('../agent/src/ensfleet.mjs'); await writeStatus({ label: 'tachi', privateKey: keys.agent.privateKey, text: `${executed ? 'executed' : 'denied'} ${sim.rule} risk ${risk.score} hcs ${post.seq} ${base.ts}` }); } catch (e) { console.log('ENS status not written:', String(e.shortMessage || e.message).slice(0, 60)); }
} catch (e) { if (e.message !== 'gate-refused') { console.error('tachi cycle error:', e.message); process.exitCode = 1; if (attested && !resultLogged) { try { await logToHCS(attested.ctx, { ...attested.base, event: 'result', decisionHash: attested.decisionHash, policy: { result: 'deny', rule: 'cycle-error' }, status: 'send-failed (outcome not confirmed): ' + String(e.message).slice(0, 60), txHash: null, chain: 'tachi-signet', ...(reasoningPublished ? {} : { reasoningPublished: false }) }); } catch {} } } } finally { release(token); }
