// 60-second judge path: resolve ENS -> read policyHash -> compare with both guards, the HCS genesis and the local specs/policy.json bytes
// -> compare the guards' onchain limits with policy.json -> recompute the HCS hash chain.
import fs from 'fs';
import { ethers } from 'ethers';
import { ensGate } from '../agent/src/ens.mjs';
import { readTopic, verifyChain } from '../agent/src/hcs.mjs';
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url), 'utf8'));
const g = await ensGate({ dep });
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
console.log('MANDATE', g.ok ? 'MATCH (all available sources agree)' : 'MISMATCH (' + g.reason + (g.limitDiffs ? ': ' + g.limitDiffs.join(',') : '') + ')');
const c = verifyChain(await readTopic(dep.hederaTestnet.hcsTopic));
console.log('HCS hash chain', c.ok ? `VERIFIED (${c.length} messages; the last message has no successor, so it is not yet anchored)` : `BROKEN at seq ${c.brokenAt}`);
// Link each executed tx to its HCS attestation. Per executed result message:
//  1. an attestation with the SAME decisionHash and a LOWER sequence number exists,
//  2. its consensus time is before the tx block time,
//  3. the tx input decodes as proposeAndExecute(vault, amount, toB, risk, decisionHash) on the Hedera guard,
//  4. the ActionAllowed log was emitted by the guard address with the same decisionHash,
//  5. decisionHash == sha256(target, toB, amount, risk.score, reasoningHash) recomputed from the attestation.
// A missing receipt counts as NOT verified (it never counts as ok), however old the tx is.
let summary = { linked: 0, bad: 0, unverified: 0 };
const reuse = {};
{
  const { createHash } = await import('crypto');
  const hp = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
  const topic = ethers.id('ActionAllowed(uint256,bytes32)');
  const guardAddr = dep.hederaTestnet.guard.toLowerCase();
  const iface = new ethers.Interface(['function proposeAndExecute(address,uint256,bool,uint256,bytes32) returns (bool)']);
  const sha = (x) => '0x' + createHash('sha256').update(x).digest('hex');
  const raw = await readTopic(dep.hederaTestnet.hcsTopic);
  const msgs = raw.map((m) => { try { return { ...JSON.parse(m.raw.toString()), seq: Number(m.seq), cts: Number(m.ts) }; } catch { return { seq: Number(m.seq) }; } });
  for (const m of msgs.filter((x) => x.event === 'result' && x.status === 'executed' && x.txHash)) {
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
      const { target, ...legacy } = parts; // the first two live cycles (commit 620bdfd) hashed without `target`
      const re = sha(JSON.stringify(parts)), reLegacy = sha(JSON.stringify(legacy));
      if (re !== m.decisionHash && reLegacy !== m.decisionHash) why.push('decisionHash does not recompute from the attestation');
      else if (re !== m.decisionHash) console.log('note: legacy decisionHash formula (no target field) for', m.txHash);
    }
    reuse[m.decisionHash] = (reuse[m.decisionHash] || 0) + 1;
    if (why.length) { summary.bad++; console.log('NOT LINKED:', m.txHash, '|', why.join('; ')); } else summary.linked++;
  }
  console.log('executed txs fully linked (attestation seq/time, tx input, guard log, recomputed hash):', summary.linked, 'ok,', summary.bad, 'not linked,', summary.unverified, 'not verified (RPC)');
  for (const [h, n] of Object.entries(reuse)) if (n > 1) console.log('WARNING: decisionHash', h, 'was used by', n, 'executed txs (one attestation, several sends: replay is not blocked by the guard)');
  console.log('degraded cycles in the HCS log (attestations with an ens.degraded flag):', msgs.filter((x) => x.event === 'attestation' && x.ens?.degraded).length, 'of', msgs.filter((x) => x.event === 'attestation').length);
}
// Summary: what was checked, what ran degraded, what was not checked.
{
  const checked = ['ENS policyHash', 'Hedera guard hash', 'HCS genesis', 'local policy.json', 'Hedera limits + vault allowlisted', 'HCS chain', 'tx-to-attestation links'];
  const notChecked = [];
  let tachiAllow = null;
  if (g.tachiGuard) { try { const { TachiClient } = await import('@tachibtc/tachi-sdk-ts'); const tc = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' }); const r = await tc.evmCall({ from: dep.hederaTestnet.evmAddress.toLowerCase(), to: dep.tachiSignet.guard, data: ethers.id('allowedTargets(address)').slice(2, 10) + dep.tachiSignet.vault.toLowerCase().replace('0x', '').padStart(64, '0') }); tachiAllow = /1$/.test(String(r?.return_data ?? '')); console.log('Tachi vault allowlisted on the Tachi guard:', tachiAllow); } catch { tachiAllow = null; } }
  if (!g.tachiGuard) notChecked.push('Tachi guard (unreachable)'); else checked.push('Tachi guard hash' + (g.tachiLimits ? ' + limits' : ''));
  if (g.tachiGuard && !g.tachiLimits) notChecked.push('Tachi limits');
  if (g.tachiGuard && tachiAllow === null) notChecked.push('Tachi allowlist (allowedTargets)'); else if (g.tachiGuard) checked.push('Tachi allowlist (specific vault only)');
  console.log('SUMMARY checked:', checked.join(', '));
  console.log('SUMMARY degraded:', g.degraded || (g.stale ? 'ens-cache' : 'none'));
  console.log('SUMMARY not checked:', notChecked.join(', ') || 'none (the allowlist cannot be enumerated, only specific targets can be queried)');
  if (summary.bad) process.exit(1);
}
process.exit(g.ok && c.ok ? 0 : 1);
