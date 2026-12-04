// ENS gate: resolve our own record every cycle and compare 3 sources (ENS, guards on both chains, HCS genesis).
import { createPublicClient, http, parseAbi } from 'viem';
import { sepolia } from 'viem/chains';
import { ethers } from 'ethers';
import { readTopic } from './hcs.mjs';
const REGISTRY = '0x67b728a792e789a8978b30cf1b3b641f19354b43'; // ENSv2 Sepolia ETHRegistry (resolver is read from it, not hardcoded)
const pub = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com') });
const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)']);
import { namehash } from 'viem';
let lastGood = null;
// Tachi guard policyHash via the Tachi daemon. If Tachi is unreachable the gate runs DEGRADED (Hedera-only) and says so.
export async function tachiGuardHash(dep) {
  const { TachiClient } = await import('@tachibtc/tachi-sdk-ts');
  const c = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
  const r = await c.evmCall({ from: dep.hederaTestnet.evmAddress.toLowerCase(), to: dep.tachiSignet.guard, data: ethers.id('policyHash()').slice(2, 10) });
  return r.return_data;
}
export async function ensGate({ dep, tachiRpcGuardHash }) {
  const res = { ens: null, hederaGuard: null, tachiGuard: null, hcsGenesis: null, stale: false };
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
    lastGood = res.ens;
  } catch (e) { if (lastGood) { res.ens = lastGood; res.stale = true; } else return { ok: false, reason: 'ens-unreachable', ...res }; }
  const hp = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
  res.hederaGuard = (await new ethers.Contract(dep.hederaTestnet.guard, ['function policyHash() view returns (bytes32)'], hp).policyHash()).toLowerCase();
  try { res.tachiGuard = (await (tachiRpcGuardHash ? tachiRpcGuardHash() : tachiGuardHash(dep))).toLowerCase(); } catch (e) { res.tachiGuard = null; res.degraded = 'tachi-unreachable'; }
  const g = (await readTopic(dep.hederaTestnet.hcsTopic))[0];
  res.hcsGenesis = g ? JSON.parse(g.raw.toString()).policyHash.toLowerCase() : null;
  return { ...compareSources(res), ...res };
}
// Pure comparison (unit-tested): every available source must carry the same policyHash. Tachi may be null (degraded).
export function compareSources(res) {
  const set = [res.ens, res.hederaGuard, res.hcsGenesis, ...(res.tachiGuard ? [res.tachiGuard] : [])];
  if (set.some((x) => !x)) return { ok: false, reason: 'missing-source' };
  const n = set.map((x) => x.toLowerCase());
  const ok = n.every((x) => x === n[0]);
  return { ok, reason: ok ? 'match' : 'mandate-mismatch' };
}
