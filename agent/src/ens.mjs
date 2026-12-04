// ENS gate: resolve our own record every cycle and compare the mandate across 5 sources (ENS, Hedera guard, Tachi guard, HCS genesis, the local specs/policy.json bytes),
// then check that the guards' onchain limits equal the limits in policy.json.
import fs from 'fs';
import { createPublicClient, http, parseAbi } from 'viem';
import { sepolia } from 'viem/chains';
import { ethers } from 'ethers';
import { readTopic } from './hcs.mjs';
const REGISTRY = '0x67b728a792e789a8978b30cf1b3b641f19354b43'; // ENSv2 Sepolia ETHRegistry (resolver is read from it, not hardcoded)
const pub = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com') });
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
export async function ensGate({ dep, tachiRpcGuardHash }) {
  const res = { ens: null, hederaGuard: null, tachiGuard: null, hcsGenesis: null, local: null, stale: false };
  try {
    let err;
    for (let i = 0; i < 3; i++) {
      try {
        const resolver = await pub.readContract({ address: REGISTRY, abi: parseAbi(['function getResolver(string label) view returns (address)']), functionName: 'getResolver', args: ['reign-agent'] });
        res.resolver = resolver;
        res.ens = await pub.readContract({ address: resolver, abi: textAbi, functionName: 'text', args: [namehash('reign-agent.eth'), 'reign.policyHash'] });
        err = null; break;
      } catch (e) { err = e; }
    }
    if (err) throw err;
    lastGood = res.ens; lastGoodAt = Date.now();
  } catch (e) { if (lastGood && Date.now() - lastGoodAt < STALE_ENS_MAX_MS) { res.ens = lastGood; res.stale = true; } else return { ok: false, reason: 'ens-unreachable', ...res }; }
  const hp = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
  res.hederaGuard = (await new ethers.Contract(dep.hederaTestnet.guard, ['function policyHash() view returns (bytes32)'], hp).policyHash()).toLowerCase();
  try { res.tachiGuard = (await (tachiRpcGuardHash ? tachiRpcGuardHash() : tachiGuardHash(dep))).toLowerCase(); } catch (e) { res.tachiGuard = null; res.degraded = 'tachi-unreachable'; }
  const g = (await readTopic(dep.hederaTestnet.hcsTopic))[0];
  const go = g ? JSON.parse(g.raw.toString()) : null;
  res.hcsGenesis = go && go.t === 'genesis' ? go.policyHash.toLowerCase() : null;
  const lp = localPolicy(); res.local = lp.hash;
  const cmp = compareSources(res);
  if (!cmp.ok) return { ...cmp, ...res };
  // limits: the hash alone does not cover setPolicy(sameHash, newCaps), so compare the caps themselves.
  const hg = new ethers.Contract(dep.hederaTestnet.guard, ['function maxPerAction() view returns (uint256)', 'function maxPerDay() view returns (uint256)', 'function riskThreshold() view returns (uint256)'], hp);
  res.vaultAllowed = await new ethers.Contract(dep.hederaTestnet.guard, ['function allowedTargets(address) view returns (bool)'], hp).allowedTargets(dep.hederaTestnet.vault);
  res.hederaLimits = { maxPerAction: await hg.maxPerAction(), maxPerDay: await hg.maxPerDay(), riskThreshold: await hg.riskThreshold() };
  const bad = limitDiffs(res.hederaLimits, lp.limits).map((k) => 'hedera:' + k);
  if (res.tachiGuard && !tachiRpcGuardHash) {
    try { res.tachiLimits = { maxPerAction: await tachiUint(dep, 'maxPerAction()'), maxPerDay: await tachiUint(dep, 'maxPerDay()'), riskThreshold: await tachiUint(dep, 'riskThreshold()') }; bad.push(...limitDiffs(res.tachiLimits, lp.limits).map((k) => 'tachi:' + k)); } catch { res.degraded = 'tachi-limits-unreadable'; }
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
