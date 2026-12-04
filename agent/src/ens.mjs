// ENS gate: resolve our own record every cycle and compare the mandate across 5 sources (ENS, Hedera guard, Tachi guard, HCS genesis, the local specs/policy.json bytes),
// then check that the guards' onchain limits equal the limits in policy.json.
import fs from 'fs';
import { createPublicClient, http, parseAbi } from 'viem';
import { sepolia } from 'viem/chains';
import { ethers } from 'ethers';
import { readTopic, readMessage } from './hcs.mjs';
import { reconcile, askAll } from './quorum.mjs';
import { policyEvents, judge } from './policywatch.mjs';
const REGISTRY = '0x67b728a792e789a8978b30cf1b3b641f19354b43'; // ENSv2 Sepolia ETHRegistry (resolver is read from it, not hardcoded)
// Two independent Sepolia RPCs: both are asked, and they must agree. One failing = degraded (logged); disagreement = refuse.
const SEPOLIA_RPCS = (process.env.SEPOLIA_RPC ? process.env.SEPOLIA_RPC.split(',') : ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co']);
const pubs = SEPOLIA_RPCS.map((u) => createPublicClient({ chain: sepolia, transport: http(u) }));
const pub = pubs[0];
const MIRROR = 'https://testnet.mirrornode.hedera.com';
const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)']);
import { namehash } from 'viem';
let lastGood = null, lastGoodAt = 0;
const STALE_ENS_MAX_MS = Number(process.env.STALE_ENS_MAX_MS || 15 * 60 * 1000); // a cached ENS value older than this is not trusted (one-shot runs have no cache and fail closed)
// Tachi guard policyHash via the Tachi daemon. If Tachi is unreachable the gate runs DEGRADED (Hedera-only) and says so.
export async function tachiGuardHash(dep) {
  const { TachiClient } = await import('@tachibtc/tachi-sdk-ts');
  const c = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
  // `from` is the agent's EVM address: the same key (and the same address) is the agent on Hedera and on Tachi.
  const r = await c.evmCall({ from: dep.hederaTestnet.evmAddress.toLowerCase(), to: dep.tachiSignet.guard, data: ethers.id('policyHash()').slice(2, 10) });
  return r.return_data;
}
// keccak256 of the exact bytes of specs/policy.json (the fifth source: the file the repo claims is the mandate).
export function localPolicy() {
  const bytes = fs.readFileSync(new URL('../../specs/policy.json', import.meta.url));
  const o = JSON.parse(bytes.toString());
  return { hash: ethers.keccak256(bytes).toLowerCase(), limits: { maxPerAction: BigInt(o.limits.maxPerActionUnits), maxPerDay: BigInt(o.limits.maxPerDayUnits), riskThreshold: BigInt(o.limits.riskThreshold) } };
}
async function tachiUint(dep, sig) {
  const { TachiClient } = await import('@tachibtc/tachi-sdk-ts');
  const c = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
  const r = await c.evmCall({ from: dep.hederaTestnet.evmAddress.toLowerCase(), to: dep.tachiSignet.guard, data: ethers.id(sig).slice(2, 10) });
  return BigInt(r.return_data);
}
// Pure: compare a guard's onchain limits with the limits from policy.json. Returns [] when equal, else the names that differ.
export function limitDiffs(onchain, expected) {
  return ['maxPerAction', 'maxPerDay', 'riskThreshold'].filter((k) => onchain?.[k] === undefined || BigInt(onchain[k]) !== BigInt(expected[k]));
}
// Pure: the guard only zeroes spentToday inside proposeAndExecute once its 24h window is over, so a stale stored value counts as 0 (unit-tested).
export function effectiveSpent(spent, lastReset, nowTs) { return Number(nowTs) > Number(lastReset) + 86400 ? 0n : BigInt(spent); }
export async function ensGate({ dep, tachiRpcGuardHash, tachiReadUint }) {
  const res = { ens: null, hederaGuard: null, tachiGuard: null, hcsGenesis: null, local: null, stale: false };
  try {
    const readEns = async (c) => {
      const resolver = await c.readContract({ address: REGISTRY, abi: parseAbi(['function getResolver(string label) view returns (address)']), functionName: 'getResolver', args: ['reign-agent'] });
      const text = await c.readContract({ address: resolver, abi: textAbi, functionName: 'text', args: [namehash('reign-agent.eth'), 'reign.policyHash'] });
      return resolver + '|' + text;
    };
    let err;
    for (let i = 0; i < 3; i++) {
      const q = reconcile(await askAll(pubs.map((c) => () => readEns(c))));
      if (!q.ok && q.reason === 'disagree') return { ok: false, reason: 'ens-rpc-disagree', ...res };
      if (!q.ok) { err = new Error('all Sepolia RPCs failed'); continue; }
      [res.resolver, res.ens] = q.value.split('|');
      if (q.degraded) res.degraded = 'ens-single-rpc';
      err = null; break;
    }
    if (err) throw err;
    lastGood = res.ens; lastGoodAt = Date.now();
  } catch (e) { if (process.env.ALLOW_STALE_ENS === '1' && lastGood && Date.now() - lastGoodAt < STALE_ENS_MAX_MS) { res.ens = lastGood; res.stale = true; } else return { ok: false, reason: 'ens-unreachable', ...res }; }
  const hp = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
  // Hedera guard hash from two independent paths: Hashio JSON-RPC and the mirror node contract call. They must agree.
  const hq = reconcile(await askAll([
    async () => (await new ethers.Contract(dep.hederaTestnet.guard, ['function policyHash() view returns (bytes32)'], hp).policyHash()),
    async () => { const j = await (await fetch(MIRROR + '/api/v1/contracts/call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: dep.hederaTestnet.guard, data: ethers.id('policyHash()').slice(0, 10) }), signal: AbortSignal.timeout(15000) })).json(); if (!/^0x[0-9a-f]{64}$/i.test(j.result || '')) throw new Error('bad mirror result'); return j.result; },
  ].map((f) => f)));
  if (!hq.ok && hq.reason === 'disagree') return { ok: false, reason: 'hedera-rpc-disagree', ...res };
  if (!hq.ok) throw new Error('Hedera guard unreadable on both Hashio and the mirror node');
  res.hederaGuard = hq.value;
  if (hq.degraded) res.degraded = [res.degraded, 'hedera-single-path'].filter(Boolean).join(',');
  try { res.tachiGuard = (await (tachiRpcGuardHash ? tachiRpcGuardHash() : tachiGuardHash(dep))).toLowerCase(); } catch (e) { res.tachiGuard = null; res.degraded = [res.degraded, 'tachi-unreachable'].filter(Boolean).join(','); }
  const g = await readMessage(dep.hederaTestnet.hcsTopic, 1);
  const go = g ? JSON.parse(g.raw.toString()) : null;
  res.hcsGenesis = go && go.t === 'genesis' ? go.policyHash.toLowerCase() : null;
  const lp = localPolicy(); res.local = lp.hash;
  try { const pj = judge(await policyEvents(dep.hederaTestnet.guard, MIRROR), lp.hash); if (!pj.ok) return { ok: false, reason: pj.reason, ...res }; if (pj.degraded) res.degraded = [res.degraded, pj.degraded].filter(Boolean).join(','); } catch { return { ok: false, reason: 'policy-events-unreadable', ...res }; } // fail closed: the PolicyChanged check could not run
  const cmp = compareSources(res);
  if (!cmp.ok) return { ...cmp, ...res };
  // limits: the hash alone does not cover setPolicy(sameHash, newCaps), so compare the caps themselves.
  // Each Hedera read tries Hashio first and falls back to the mirror node, so one dead endpoint does not stop the cycle.
  // Both paths are asked; if both answer and differ the cycle refuses (hedera-rpc-disagree). One path alone is accepted and marked degraded.
  const hview = async (data) => {
    const [a, b] = await Promise.allSettled([
      hp.call({ to: dep.hederaTestnet.guard, data }),
      (async () => { const j = await (await fetch(MIRROR + '/api/v1/contracts/call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: dep.hederaTestnet.guard, data }), signal: AbortSignal.timeout(15000) })).json(); if (!/^0x[0-9a-f]{64}$/i.test(j.result || '')) throw new Error('bad mirror result'); return j.result; })(),
    ]);
    const va = a.status === 'fulfilled' && /^0x[0-9a-f]{64}$/i.test(a.value || '') ? a.value.toLowerCase() : null;
    const vb = b.status === 'fulfilled' ? b.value.toLowerCase() : null;
    if (va && vb && va !== vb) throw new Error('hedera-rpc-disagree (limits)');
    if (!va && !vb) throw new Error('Hedera limits unreadable on both Hashio and the mirror node');
    if (!va || !vb) res.degraded = [res.degraded, 'hedera-limits-single-path'].filter((x, i, arr) => x && arr.indexOf(x) === i).join(',');
    return va || vb;
  };
  const hu = async (sig) => BigInt(await hview(ethers.id(sig).slice(0, 10)));
  try {
  res.vaultAllowed = (await hview(ethers.id('allowedTargets(address)').slice(0, 10) + dep.hederaTestnet.vault.toLowerCase().replace(/^0x/, '').padStart(64, '0'))) !== '0x' + '00'.repeat(32); } catch (e) { if (/^hedera-rpc-disagree/.test(String(e.message))) return { ok: false, reason: 'hedera-rpc-disagree', ...res }; throw e; }
  try { res.hederaLimits = { maxPerAction: await hu('maxPerAction()'), maxPerDay: await hu('maxPerDay()'), riskThreshold: await hu('riskThreshold()') }; } catch (e) { if (/^hedera-rpc-disagree/.test(String(e.message))) return { ok: false, reason: 'hedera-rpc-disagree', ...res }; throw e; }
  const bad = limitDiffs(res.hederaLimits, lp.limits).map((k) => 'hedera:' + k);
  // Tachi limits are always read when the Tachi guard hash was read. A caller that injects the hash source must also inject the limit reader, otherwise the result is marked degraded (never silently skipped).
  if (res.tachiGuard && tachiRpcGuardHash && !tachiReadUint) res.degraded = [res.degraded, 'tachi-limits-unchecked'].filter(Boolean).join(',');
  if (res.tachiGuard && (!tachiRpcGuardHash || tachiReadUint)) {
    const rdU = tachiReadUint || ((sig) => tachiUint(dep, sig));
    try { res.tachiLimits = { maxPerAction: await rdU('maxPerAction()'), maxPerDay: await rdU('maxPerDay()'), riskThreshold: await rdU('riskThreshold()') }; bad.push(...limitDiffs(res.tachiLimits, lp.limits).map((k) => 'tachi:' + k)); } catch { res.degraded = [res.degraded, 'tachi-limits-unreadable'].filter(Boolean).join(','); }
  }
  if (!res.vaultAllowed) bad.push('hedera:vault-not-allowlisted');
  if (bad.length) return { ok: false, reason: 'limits-mismatch', limitDiffs: bad, ...res };
  return { ...cmp, ...res };
}
// Pure comparison (unit-tested): every available source must carry the same policyHash. Tachi may be null (degraded). `local` is optional (the policy.json hash).
export function compareSources(res) {
  const set = [res.ens, res.hederaGuard, res.hcsGenesis, ...(res.tachiGuard ? [res.tachiGuard] : []), ...(res.local !== undefined && res.local !== null ? [res.local] : [])];
  if (set.some((x) => !x)) return { ok: false, reason: 'missing-source' };
  const n = set.map((x) => x.toLowerCase());
  const ok = n.every((x) => x === n[0]);
  return { ok, reason: ok ? 'match' : 'mandate-mismatch' };
}
