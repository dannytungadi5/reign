// 60-second judge path: resolve ENS -> read policyHash -> compare with both guards, the HCS genesis and the local specs/policy.json bytes
// -> compare the guards' onchain limits with policy.json -> recompute the HCS hash chain.
import fs from 'fs';
import { execSync } from 'child_process';
import { ethers } from 'ethers';
import { ensGate } from '../agent/src/ens.mjs';
import { readTopic, verifyChain } from '../agent/src/hcs.mjs';
import { classify } from '../agent/src/classify.mjs';
import { checkTachiReceipt } from '../agent/src/tachilink.mjs';
import { createHash as __ch } from 'crypto';
const sha256hex = (t) => '0x' + __ch('sha256').update(String(t ?? '')).digest('hex');
// --skip-live-gate is the clearer name; --evidence-only stays as an alias.
const EVIDENCE_ONLY = process.argv.includes('--evidence-only') || process.argv.includes('--skip-live-gate');
// --json-out=<file> writes a machine-readable summary of this run (evidence/verify-latest.json is what the dashboard shows).
const JSON_OUT = (process.argv.find((a) => a.startsWith('--json-out=')) || '').slice('--json-out='.length) || null;
globalThis.__ev = {};
if (JSON_OUT) { const __exit = process.exit.bind(process); process.exit = (code) => { try { const ev = globalThis.__ev; let parent = null; try { parent = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch {} fs.writeFileSync(JSON_OUT, JSON.stringify({ generatedAt: new Date().toISOString(), repoHead: parent, exitCode: code ?? 0, result: code === 0 ? 'VERIFIED' : code === 2 ? 'INCOMPLETE' : 'BROKEN', ...ev, note: 'Snapshot of one run. Re-run npm run verify for the current state; the HCS log keeps growing with every scheduled cycle.' }, null, 2) + '\n'); } catch {} __exit(code); }; }
for (const ev of ['uncaughtException', 'unhandledRejection']) process.on(ev, (e) => { console.log('COULD NOT VERIFY (availability: ' + String(e?.message ?? e).slice(0, 100) + '). Retry in a minute; this is not evidence of tampering.'); process.exit(2); });
let summary = { linked: 0, bad: 0, unverified: 0 }; // declared first: the ENS/EAC block below updates it
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url), 'utf8'));
let g;
for (let attempt = 0; attempt < 2 && !g; attempt++) { try { g = await ensGate({ dep }); } catch (e) { g = null; if (attempt === 0) await new Promise((r) => setTimeout(r, 4000)); else if (EVIDENCE_ONLY) { g = { ok: false, reason: 'gate-error: ' + String(e.message).slice(0, 100) }; } else { console.log('COULD NOT VERIFY (availability: the gate threw:', String(e.message).slice(0, 100) + '). Retry in a minute; this is not evidence of tampering.'); process.exit(2); } }
  if (g && !g.ok && /^(ens-unreachable|policy-events-unreadable|missing-source|gate-error)/.test(String(g.reason)) && attempt === 0) { await new Promise((r) => setTimeout(r, 4000)); g = null; } }
if (!g.ok && classify(g.reason).class !== 'tamper') { if (!EVIDENCE_ONLY) { console.log('COULD NOT VERIFY (' + classify(g.reason).class + ': ' + g.reason + '). Retry in a minute; this is not evidence of tampering. (npm run verify -- --evidence-only checks the recorded evidence without the live gate.)'); process.exit(2); } g.liveUnavailable = true; console.log('LIVE GATE RE-READ UNAVAILABLE (' + g.reason + '): --evidence-only, the recorded evidence is still verified below.'); }
console.log('ENS reign-agent.eth policyHash :', g.ens);
console.log('Hedera guard policyHash        :', g.hederaGuard);
console.log('Tachi guard policyHash         :', g.tachiGuard ?? '(Tachi unreachable, NOT checked)');
console.log('HCS genesis policyHash         :', g.hcsGenesis);
console.log('keccak256(specs/policy.json)   :', g.local);
if (g.hederaLimits) console.log('Hedera guard limits            :', Object.entries(g.hederaLimits).map(([k, v]) => k + '=' + v).join(' '));
if (g.tachiLimits) console.log('Tachi guard limits             :', Object.entries(g.tachiLimits).map(([k, v]) => k + '=' + v).join(' '));
{
  const hp = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
  const gc = new ethers.Contract(dep.hederaTestnet.guard, ['function admin() view returns (address)', 'function agent() view returns (address)', 'function paused() view returns (bool)'], hp);
  const [adm, agt, pz] = [await gc.admin(), await gc.agent(), await gc.paused()];
  { const vc = new ethers.Contract(dep.hederaTestnet.vault, ['function guard() view returns (address)'], hp); const vg = await vc.guard(); console.log('MockVault.guard() == deployed guard :', vg.toLowerCase() === dep.hederaTestnet.guard.toLowerCase() ? 'yes' : 'NO (' + vg + ')'); }
  console.log('Hedera guard admin / agent     :', adm, '/', agt, adm.toLowerCase() === agt.toLowerCase() ? '(SAME KEY, not separated)' : '(different keys)', '| paused:', pz);
}
if (g.stale) console.log('WARNING: ENS value came from a cache (RPC unreachable), not a live read. Treat this run as degraded, not as a full pass.');
console.log('stale ENS cache:', !!g.stale, '| degraded:', g.degraded ?? 'no');
console.log('MANDATE', g.ok ? (g.tachiGuard ? 'MATCH (all sources agree)' : 'MATCH (DEGRADED: Tachi guard not read; Hedera, ENS, HCS and local file agree)') : 'MISMATCH (' + g.reason + (g.limitDiffs ? ': ' + g.limitDiffs.join(',') : '') + ')');
const c = verifyChain(await readTopic(dep.hederaTestnet.hcsTopic));
console.log('HCS hash chain', c.ok ? `VERIFIED (${c.length} messages; the last message has no successor, so it is not yet anchored)` : `BROKEN at seq ${c.brokenAt}`);
// ENS identity records: the guard addresses and HCS topic published in ENS must equal deployments.json, and agent-context must name the same guards, vaults and topic.
{
  const { createPublicClient, http, parseAbi, namehash } = await import('viem');
  const { sepolia } = await import('viem/chains');
  const pcs = ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co'].map((u) => createPublicClient({ chain: sepolia, transport: http(u) }));
  const pc = { readContract: async (a) => { let err; for (const c of pcs) { try { return await c.readContract(a); } catch (e) { err = e; } } throw err; } }; // second RPC only as fallback
  const abi = parseAbi(['function text(bytes32,string) view returns (string)']);
  const t = (k) => pc.readContract({ address: g.resolver, abi, functionName: 'text', args: [namehash('reign-agent.eth'), k] });
  try {
    const H = dep.hederaTestnet, T = dep.tachiSignet;
    const [gh, gt, topicRec, ctx] = await Promise.all([t('reign.guard.hedera'), t('reign.guard.tachi'), t('reign.hcsTopic'), t('agent-context')]);
    const eq = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
    const checks = { 'reign.guard.hedera': eq(gh, H.guard), 'reign.guard.tachi': eq(gt, T.guard), 'reign.hcsTopic': eq(topicRec, H.hcsTopic), 'agent-context names Hedera guard+vault+topic': [H.guard, H.vault, H.hcsTopic].every((x) => ctx.toLowerCase().includes(x.toLowerCase())), 'agent-context names Tachi guard+vault': [T.guard, T.vault].every((x) => ctx.toLowerCase().includes(x.toLowerCase())) };
    for (const [k, v] of Object.entries(checks)) console.log('ENS record', k, v ? 'matches deployments.json' : 'DIFFERS from deployments.json');
    if (Object.values(checks).some((v) => !v)) { console.log('ENS identity records do not match the deployment'); process.exit(1); }
  } catch (e) { console.log('ENS identity records NOT VERIFIED (read failed):', String(e.message).slice(0, 80)); globalThis.__identityUnchecked = true; }
}
// ENS agent fleet: subnames resolved through the official ENSv2 Universal Resolver, with ENSIP-28 EIP-712 consent proofs recovered from the records.
{
  try {
    const { readFleet, rootAccounts, mandateWriteBlocked, crossNameWriteBlocked } = await import('../agent/src/ensfleet.mjs');
    const fl = await readFleet(), acc = await rootAccounts();
    for (const x of fl) console.log('ENS fleet', x.name.padEnd(26), x.role.padEnd(15), x.addr, '| consent proof:', x.consent ? 'valid' : 'MISSING/INVALID', '| status:', x.status);
    console.log('ENS reign-agent.eth lists', acc.length, 'accounts on Hedera testnet (chain 296):', acc.map((a) => a.account.slice(0, 8) + (a.consent ? ' proven' : ' UNPROVEN')).join(', '));
    const keysPath = process.env.KEYS; if (!(keysPath && fs.existsSync(keysPath))) { globalThis.__eacUnchecked = true; console.log('EAC checks skipped: set KEYS=<key file> to prove the write blocks (they need the agent key)'); } if (keysPath && fs.existsSync(keysPath)) { const k = JSON.parse(fs.readFileSync(keysPath, 'utf8')); const eacA = await mandateWriteBlocked(k.agent.privateKey), eacB = await crossNameWriteBlocked(k.agent.privateKey); globalThis.__eacRan = true; console.log('EAC: agent key blocked from writing the mandate record:', eacA, '| executor key blocked from writing risk.reign-agent.eth status:', eacB); for (const v of [eacA, eacB]) { if (v === false) { summary.bad++; console.log('EAC check FAILED: a write that must be blocked was not blocked'); } else if (v !== true) { summary.unverified++; console.log('EAC check unproven (could not establish the block):', String(v)); } } }
    { // ERC-8004: the Identity Registry token for this agent must be owned by the executor address ENS lists, and point at the registration file
      const { createPublicClient, http, parseAbi } = await import('viem'); const { sepolia } = await import('viem/chains');
      const pubc = createPublicClient({ chain: sepolia, transport: http('https://ethereum-sepolia-rpc.publicnode.com') });
      const a8 = parseAbi(['function ownerOf(uint256) view returns (address)', 'function tokenURI(uint256) view returns (string)']), R8 = '0x8004A818BFB912233c491871b3d84c89A494BD9e';
      const own = await pubc.readContract({ address: R8, abi: a8, functionName: 'ownerOf', args: [11575n] }), uri = await pubc.readContract({ address: R8, abi: a8, functionName: 'tokenURI', args: [11575n] });
      const ex = fl.find((x) => x.name.startsWith('executor.'));
      const EXPECT_URI = 'https://dannytungadi5.github.io/reign/dashboard/agent-registration.json';
      if (own.toLowerCase() !== String(ex?.addr).toLowerCase()) globalThis.__idBad = 'owner differs from the ENS executor address'; else if (String(uri).trim().replace(/\/+$/, '').replace(/^(https?:\/\/[^\/]+)/i, (h) => h.toLowerCase()) !== EXPECT_URI) globalThis.__idBad = 'tokenURI differs from the registration file URL';
      console.log('ERC-8004 (Sepolia Identity Registry, agentId 11575): owner', own, own.toLowerCase() === String(ex?.addr).toLowerCase() ? '= executor.reign-agent.eth address' : 'DIFFERS from the ENS executor address', '| tokenURI', uri, globalThis.__idBad ? '| MISMATCH' : '| matches registration file');
    }
    if (fl.some((x) => !x.consent) || acc.some((a) => !a.consent)) { console.log('ENS fleet consent proofs do not all verify'); process.exit(1); }
  } catch (e) { console.log('ENS fleet NOT VERIFIED (read failed):', String(e.message).slice(0, 80)); globalThis.__identityUnchecked = true; globalThis.__eacUnchecked = globalThis.__eacUnchecked || !globalThis.__eacRan; }
}
// Link each executed tx to its HCS attestation. Per executed result message:
//  1. an attestation with the SAME decisionHash and a LOWER sequence number exists,
//  2. its consensus time is before the tx block time,
//  3. the tx input decodes as proposeAndExecute(vault, amount, toB, risk, decisionHash) on the Hedera guard,
//  4. the ActionAllowed log was emitted by the guard address with the same decisionHash,
//  5. decisionHash == sha256(target, toB, amount, risk.score, reasoningHash) recomputed from the attestation.
// A missing receipt counts as NOT verified (it never counts as ok), however old the tx is.
const reuse = {};
const LEGACY_TXS = new Set(['0x943f797daaf35944dcf056ce462d7a841f933a8bd2e8abaab3cac0a5ddef0cf4', '0x8da69e6497a9604464bf651de095132c6f5301d9d8768b1339bc26751e8bfe3c']);
{
  const { createHash } = await import('crypto');
  const hp = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
  const topic = ethers.id('ActionAllowed(uint256,bytes32)');
  const guardAddr = dep.hederaTestnet.guard.toLowerCase();
  const iface = new ethers.Interface(['function proposeAndExecute(address,uint256,bool,uint256,bytes32) returns (bool)']);
  const sha = (x) => '0x' + createHash('sha256').update(x).digest('hex');
  const raw = await readTopic(dep.hederaTestnet.hcsTopic);
  const msgs = raw.map((m) => { try { return { ...JSON.parse(m.raw.toString()), seq: Number(m.seq), cts: Number(m.ts) }; } catch { return { seq: Number(m.seq) }; } });
  { const rs = msgs.filter((x) => x.event === 'result' && x.chain !== 'tachi-signet'); globalThis.__ev.hcs = { messages: msgs.length, firstSeq: msgs[0]?.seq ?? null, lastSeq: msgs[msgs.length - 1]?.seq ?? null, hederaResults: rs.length, hederaExecuted: rs.filter((x) => x.status === 'executed').length, hederaSkipped: rs.filter((x) => x.status !== 'executed').length }; }
  for (const m of msgs.filter((x) => x.event === 'result' && x.status === 'executed' && x.txHash && x.chain !== 'tachi-signet')) {
    let rc = null; for (let i = 0; i < 4 && !rc; i++) { try { rc = await hp.getTransactionReceipt(m.txHash); } catch {} if (!rc) await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
    if (!rc) { summary.unverified++; console.log('NOT VERIFIED (no receipt from RPC; counted as unverified, not ok):', m.txHash); continue; }
    const why = [];
    const att = msgs.filter((x) => x.event === 'attestation' && x.decisionHash === m.decisionHash && x.seq < m.seq).pop();
    if (!att) why.push('no attestation with same decisionHash and lower seq');
    try {
      const blk = await hp.getBlock(rc.blockNumber);
      if (att && !(att.cts < Number(blk.timestamp))) why.push('attestation consensus time not before tx block time');
      const tx = await hp.getTransaction(m.txHash);
      if (!tx || tx.to?.toLowerCase() !== guardAddr) why.push('tx not sent to the Hedera guard');
      else {
        const d = iface.parseTransaction({ data: tx.data });
        if (!d || d.args[4].toLowerCase() !== m.decisionHash.toLowerCase()) why.push('tx input decisionHash differs');
        if (d && att && (d.args[0].toLowerCase() !== att.action.target.toLowerCase() || String(d.args[1]) !== att.action.amount || d.args[2] !== att.action.toB || Number(d.args[3]) !== att.risk.score)) why.push('tx input differs from attested action');
      }
    } catch (e) { why.push('tx decode failed: ' + String(e.message).slice(0, 60)); }
    const ev = rc.logs.find((l) => l.address.toLowerCase() === guardAddr && l.topics[0] === topic);
    if (!ev || ev.data.toLowerCase() !== m.decisionHash.toLowerCase()) why.push('no ActionAllowed log from the guard with this decisionHash');
    if (att) {
      const parts = { target: att.action.target, toB: att.action.toB, amount: Number(att.action.amount), risk: att.risk.score, reasoningHash: att.reasoningHash };
      const { target, ...legacy } = parts; // the first two live cycles (commit 56a7548) hashed without `target`
      const re = sha(JSON.stringify(parts)), reLegacy = sha(JSON.stringify(legacy));
      if (re !== m.decisionHash && reLegacy !== m.decisionHash) why.push('decisionHash does not recompute from the attestation');
      else if (re !== m.decisionHash) { if (LEGACY_TXS.has(m.txHash.toLowerCase())) console.log('note: legacy decisionHash formula (no target field) for', m.txHash); else why.push('legacy formula is only accepted for the two first live txs'); }
    }
    reuse[m.decisionHash] = (reuse[m.decisionHash] || 0) + 1;
    if (why.length) { summary.bad++; console.log('NOT LINKED:', m.txHash, '|', why.join('; ')); } else summary.linked++;
  }
  { // Tachi leg: each Tachi result must follow an attestation (same decisionHash, lower seq, one result per attestation), the hash must recompute, and the Tachi receipt status must match the logged verdict.
    const T = dep.tachiSignet; let allow = 0, deny = 0, badT = 0, notV = 0, boundLogs = 0, boundTo = 0;
    try {
      const { TachiClient } = await import('@tachibtc/tachi-sdk-ts');
      const tc = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
      const results = msgs.filter((x) => x.event === 'result' && x.chain === 'tachi-signet' && x.txHash);
      const perAtt = {};
      for (const m of results) {
        const why = [];
        const att = msgs.filter((x) => x.event === 'attestation' && x.decisionHash === m.decisionHash && x.seq < m.seq).pop();
        if (!att) why.push('no attestation with same decisionHash and lower seq'); else {
          perAtt[att.seq] = (perAtt[att.seq] || 0) + 1; if (perAtt[att.seq] > 1) why.push('attestation reused (not 1:1)');
          if (att.action.target.toLowerCase() !== T.vault.toLowerCase() && m.status !== 'reverted-onchain') why.push('attested target is not the Tachi vault (only a reverted attack on another target may differ; the receipt check below confirms the revert)');
          const re = sha(JSON.stringify({ target: att.action.target, toB: att.action.toB, amount: Number(att.action.amount), risk: att.risk.score, reasoningHash: att.reasoningHash }));
          if (re !== m.decisionHash) why.push('decisionHash does not recompute');
        }
        let rc = null; for (let k = 0; k < 4 && !rc; k++) { try { rc = await tc.getEvmReceipt(m.txHash); } catch {} if (!rc) await new Promise((r) => setTimeout(r, 1500 * (k + 1))); }
        if (!rc) { notV++; console.log('Tachi tx NOT VERIFIED (no receipt):', m.txHash); continue; }
        const executed = rc.status === 1;
        if (executed !== (m.policy?.result === 'allow')) why.push('receipt status differs from the logged verdict');
        { const lk = checkTachiReceipt(rc, att, m, T.guard); why.push(...lk.why); if (lk.logsBound) boundLogs++; if (lk.toBound) boundTo++; }
        if (why.length) { badT++; console.log('TACHI NOT LINKED:', m.txHash, '|', why.join('; ')); } else if (executed) allow++; else deny++;
      }
    } catch (e) { console.log('Tachi attestation links NOT checked:', String(e.message).slice(0, 80)); globalThis.__tachiLinksUnchecked = true; }
    console.log('Tachi txs: attestation precedes the result in HCS order, same decisionHash, receipt status equals the logged verdict, tx sent to the Tachi guard (' + boundTo + ' receipts), and for allowed txs the guard\'s ActionProposed/ActionAllowed events equal the attested target, amount, risk score and decisionHash (' + boundLogs + ' txs). Time order is NOT checked on Tachi, and a reverted tx has no readable input:', allow, 'allow,', deny, 'deny,', badT, 'not linked,', notV, 'not verified');
    globalThis.__ev.tachi = { allow, deny, notLinked: badT, notVerified: notV, receiptsBoundToGuard: boundTo, allowedTxsBoundByGuardEvents: boundLogs };
    summary.bad += badT; summary.unverified += notV;
  }
  console.log('executed txs fully linked (attestation seq/time, tx input, guard log, recomputed hash):', summary.linked, 'ok,', summary.bad, 'not linked,', summary.unverified, 'not verified (RPC)');
  for (const [h, n] of Object.entries(reuse)) if (n > 1) console.log('WARNING: decisionHash', h, 'was used by', n, 'executed txs (KNOWN 1:many exception: the two forced live demo sends share one attestation; replay is not blocked by the guard, see README Honest limits)');
  { // replay of the risk score: score must equal round(0.4 vol + 0.3 liq + 0.3 mom) from the logged components, and flags must follow the >65 rule
    let ok = 0, off = 0;
    { // second agent: each analyst-attestation must recover to the address ENS lists for risk.reign-agent.eth, and the executor attestation must point to it with a score gap <= 2
      const { payloadFromCompact, ANALYST_NAME, MAX_SCORE_GAP } = await import('../agent/src/analyst.mjs'); const { urAddr } = await import('../agent/src/ensfleet.mjs');
      const aa = msgs.filter((x) => x.event === 'analyst-attestation' && x.analyst), atts = msgs.filter((x) => x.event === 'attestation'); let okA = 0, badA = 0, linked = 0, orphanA = 0;
      if (aa.length) { const ensA = (await urAddr(ANALYST_NAME)).toLowerCase();
        for (const x of aa) { let who = null; try { who = ethers.verifyMessage(payloadFromCompact(x.analyst), x.analyst.sig).toLowerCase(); } catch {} const att = atts.find((y) => y.analystSeq === x.seq && y.seq > x.seq);
          if (who === ensA && !att && !atts.some((y) => y.analystSeq === x.seq)) { orphanA++; console.log('analyst attestation at seq', x.seq, 'is correctly signed but no executor attestation points to it (' + (msgs.some((y) => y.event === 'gate-refusal' && y.decisionId === x.decisionId && y.seq > x.seq) ? 'aborted: a gate-refusal for the same decision follows' : 'the cycle stopped after the analyst step') + ')'); }
          else if (who === ensA && att && Math.abs(x.analyst.score - att.risk.score) <= MAX_SCORE_GAP) { okA++; linked++; } else { badA++; console.log('ANALYST ATTESTATION NOT VALID/LINKED at seq', x.seq); } } }
      console.log('risk analyst (risk.reign-agent.eth, separate key): signed attestations', okA, 'valid and linked to an executor attestation,', orphanA, 'valid but orphaned by an aborted cycle,', badA, 'invalid;', atts.length - atts.filter((y) => y.analystSeq).length, 'attestations without an analyst (before the analyst existed, or scripted Tachi scenes)');
      if (badA) summary.bad += badA;
    }
    for (const a of msgs.filter((x) => x.event === 'attestation' && x.risk?.components)) { const c = a.risk.components; const sc = Math.round(0.4 * c.vol + 0.3 * c.liq + 0.3 * c.mom); const fl = [c.vol > 65 && 'high-vol', c.liq > 65 && 'thin-liquidity', c.mom > 65 && 'drawdown'].filter(Boolean).join(','); if (Math.abs(sc - a.risk.score) <= 1 && fl === (a.risk.flags || []).join(',')) ok++; else { off++; console.log('RISK REPLAY MISMATCH at seq', a.seq, 'logged', a.risk.score, 'recomputed', sc); } }
    console.log('risk score replay from logged components (inputs are not stored, so the components themselves are not recomputed):', ok, 'consistent,', off, 'inconsistent');
    if (off) summary.bad++;
  }
  { // aborted cycles and duplicate writes
    const cls = {}; for (const x of msgs) if (x.event && x.event !== 'attestation' && x.event !== 'result' && x.event !== 'analyst-attestation' && x.event !== 'reasoning-record' && x.event !== 'reasoning-missing') cls[x.event] = (cls[x.event] || 0) + 1;
    console.log('aborted/refused cycle messages by type:', Object.keys(cls).length ? JSON.stringify(cls) : 'none');
    { // exact reasoning text: sha256(text) must equal reasoningHash, and the attestation of the same decision must carry the same hash
      let ok = 0, bad = 0;
      for (const x of msgs.filter((y) => y.event === 'reasoning-record')) { const a = msgs.find((y) => y.event === 'attestation' && y.decisionId === x.decisionId); if (a && a.reasoningHash === x.reasoningHash && sha256hex(x.reasoning) === x.reasoningHash) ok++; else { bad++; console.log('REASONING RECORD MISMATCH at seq', x.seq); } }
      const withHash = msgs.filter((y) => y.event === 'attestation' && y.reasoningHash).length;
      console.log('exact reasoning text published and matching its hash:', ok, 'of', withHash, 'attestations with a reasoningHash (older cycles published only the hash);', bad, 'mismatching');
      if (bad) summary.bad += bad;
      { const recSeqs = msgs.filter((y) => y.event === 'reasoning-record').map((y) => y.seq); const cut = recSeqs.length ? Math.min(...recSeqs) : Infinity; const miss = msgs.filter((y) => y.event === 'attestation' && y.reasoningHash && y.seq > cut && !msgs.some((z) => z.event === 'reasoning-record' && z.decisionId === y.decisionId));
        const nowS = Date.now() / 1000; const declared = [], inflight = [], real = [];
        for (const y of miss) { const r = msgs.find((z) => z.event === 'result' && z.decisionId === y.decisionId); if (r && r.reasoningPublished === false) declared.push(y.seq); else if (!r && nowS - y.cts < 600) inflight.push(y.seq); else real.push(y.seq); }
        if (declared.length) console.log('REASONING TEXT NOT PUBLISHED, DECLARED by the cycle itself (result.reasoningPublished=false) for attestation seq', declared.join(','), '(only the hash is on record; a warning, not a mismatch)');
        if (inflight.length) console.log('IN FLIGHT: attestation seq', inflight.join(','), 'is under 10 minutes old and has no result yet; run verify again in a few minutes');
        if (real.length) { summary.unverified += real.length; console.log('REASONING TEXT NOT PUBLISHED and not declared for attestation seq', real.join(','), '(after the first reasoning-record at seq ' + cut + '; exit 2, not a mismatch)'); }
        if (inflight.length) globalThis.__inflight = true; }
      console.log('largest HCS message in the log:', Math.max(...raw.map((m) => m.raw.length)), 'bytes (single-chunk limit 1024; hashed fields are never shortened, an oversize write is refused)');
    }
    const seen = {}; let dup = 0; for (const x of msgs) if (x.decisionId && x.event) { const k = x.decisionId + '|' + x.event; if (seen[k]) dup++; seen[k] = 1; }
    console.log('duplicate (decisionId, event) HCS writes:', dup); if (dup) summary.bad++;
  }
  console.log('degraded cycles in the HCS log (attestations with an ens.degraded flag):', msgs.filter((x) => x.event === 'attestation' && x.ens?.degraded).length, 'of', msgs.filter((x) => x.event === 'attestation').length);
}
// Summary: what was checked, what ran degraded, what was not checked.
{
  const checked = ['ENS policyHash', 'Hedera guard hash', 'HCS genesis', 'local policy.json', 'Hedera limits + vault allowlisted', 'HCS chain', 'tx-to-attestation links'];
  const notChecked = [];
  let tachiAllow = null;
  if (g.tachiGuard) { try { const { TachiClient } = await import('@tachibtc/tachi-sdk-ts'); const tc = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' }); const r = await tc.evmCall({ from: dep.hederaTestnet.evmAddress.toLowerCase(), to: dep.tachiSignet.guard, data: ethers.id('allowedTargets(address)').slice(2, 10) + dep.tachiSignet.vault.toLowerCase().replace('0x', '').padStart(64, '0') }); const rd = String(r?.return_data ?? ''); tachiAllow = /^(0x)?[0-9a-f]{64}$/i.test(rd) ? /1$/.test(rd) : null; console.log('Tachi vault allowlisted on the Tachi guard:', tachiAllow); } catch { tachiAllow = null; } }
  if (!g.tachiGuard) notChecked.push('Tachi guard (unreachable)'); else checked.push('Tachi guard hash' + (g.tachiLimits ? ' + limits' : ''));
  if (g.tachiGuard && !g.tachiLimits) notChecked.push('Tachi limits');
  if (g.tachiGuard && tachiAllow === false) { console.log('Tachi vault is NOT allowlisted on the Tachi guard'); summary.bad++; }
  if (globalThis.__idBad) { console.log('ERC-8004 identity check FAILED:', globalThis.__idBad); summary.bad++; }
  if (g.tachiGuard && tachiAllow === null) notChecked.push('Tachi allowlist (allowedTargets)'); else if (g.tachiGuard) checked.push('Tachi allowlist (specific vault only)');
  if (globalThis.__tachiLinksUnchecked) notChecked.push('Tachi attestation links (read failed)');
  if (globalThis.__identityUnchecked) notChecked.push('ENS identity records (read failed)');
  if (globalThis.__eacUnchecked) notChecked.push('EAC write blocks (no KEYS file)');
  if (summary.unverified) { const i = checked.indexOf('tx-to-attestation links'); if (i >= 0) checked.splice(i, 1); notChecked.push('some tx links (receipt not readable)'); }
  console.log('SUMMARY checked:', checked.join(', '));
  console.log('NOTE calldata: Hedera executed txs have their guard call input decoded and compared with the attested target, amount, direction, risk score and decisionHash. Tachi exposes only the receipt, so allowed Tachi txs are bound through the guard\'s own events and a reverted Tachi tx is bound only to the guard address. The v1 guard builds the inner vault call itself from the declared amount; that inner call is not separately decoded.');
  console.log('SUMMARY degraded:', g.degraded || (g.stale ? 'ens-cache' : 'none'));
  console.log('SUMMARY not checked:', notChecked.join(', ') || 'none (the allowlist cannot be enumerated, only specific targets can be queried)');
  if (summary.unverified) console.log('WARNING:', summary.unverified, 'executed tx link(s) not verified (RPC returned no receipt): treat this run as degraded, not as a full pass');
  if (summary.bad) { console.log('RESULT evidence (HCS chain, tx links, risk replay): BROKEN (see the lines above)'); process.exit(1); }
  if (EVIDENCE_ONLY && g.liveUnavailable) console.log('NOTE: live gate NOT re-read (--evidence-only was requested); exit code reflects the recorded evidence only, not a full pass.');
  if ((g.ok || g.liveUnavailable) && c.ok && (summary.unverified || globalThis.__inflight || globalThis.__tachiLinksUnchecked || globalThis.__identityUnchecked)) { console.log('RESULT: INCOMPLETE (some receipts or records could not be read; exit 2, retry later; not a mismatch)'); process.exit(2); }
}
const liveLabel = g.liveUnavailable ? 'UNAVAILABLE (skipped)' : !g.ok ? 'MISMATCH (' + g.reason + ')' : (g.degraded || g.stale || !g.tachiGuard) ? 'OK, DEGRADED (' + [g.degraded, g.stale && 'ens-cache', !g.tachiGuard && 'tachi-unreachable'].filter(Boolean).join(',') + ')' : 'OK';
globalThis.__ev.liveGate = liveLabel; globalThis.__ev.links = { ...summary };
console.log('RESULT evidence (HCS chain, tx links, risk replay):', c.ok && !summary.bad ? 'VERIFIED' : 'BROKEN');
console.log('RESULT live gate re-read now (ENS, guards, limits, file):', liveLabel);
process.exit(g.liveUnavailable ? (c.ok ? 0 : 1) : g.ok && c.ok ? 0 : 1);
