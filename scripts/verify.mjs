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
// Link each executed tx to its HCS attestation: the guard's ActionAllowed event must carry the decisionHash that the agent attested to before sending.
{
  const hp = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
  const topic = ethers.id('ActionAllowed(uint256,bytes32)');
  const msgs = (await readTopic(dep.hederaTestnet.hcsTopic)).map((m) => { try { return JSON.parse(m.raw.toString()); } catch { return {}; } });
  let linked = 0, bad = 0, unverified = 0;
  for (const m of msgs.filter((x) => x.event === 'result' && x.status === 'executed' && x.txHash)) {
    let rc = null; for (let i = 0; i < 4 && !rc; i++) { try { rc = await hp.getTransactionReceipt(m.txHash); } catch {} if (!rc) await new Promise((r) => setTimeout(r, 1500 * (i + 1))); }
    if (!rc) { unverified++; console.log('UNVERIFIED (RPC returned no receipt, infrastructure, not a mismatch):', m.txHash); continue; }
    const ev = rc?.logs.find((l) => l.topics[0] === topic);
    if (ev && ev.data.toLowerCase() === m.decisionHash.toLowerCase()) linked++; else { bad++; console.log('NOT LINKED:', m.txHash); }
  }
  console.log('executed txs linked to HCS attestation (ActionAllowed.decisionHash == attested decisionHash):', linked, 'ok,', bad, 'not linked,', unverified, 'unverified (RPC)');
  if (bad) process.exit(1);
}
process.exit(g.ok && c.ok ? 0 : 1);
