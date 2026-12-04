// 60-second judge path: resolve ENS -> read policyHash -> compare with both guards, the HCS genesis and the local specs/policy.json bytes
// -> compare the guards' onchain limits with policy.json -> recompute the HCS hash chain.
import fs from 'fs';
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
console.log('stale ENS cache:', !!g.stale, '| degraded:', g.degraded ?? 'no');
console.log('MANDATE', g.ok ? 'MATCH (all available sources agree)' : 'MISMATCH (' + g.reason + (g.limitDiffs ? ': ' + g.limitDiffs.join(',') : '') + ')');
const c = verifyChain(await readTopic(dep.hederaTestnet.hcsTopic));
console.log('HCS hash chain', c.ok ? `VERIFIED (${c.length} messages; the last message has no successor, so it is not yet anchored)` : `BROKEN at seq ${c.brokenAt}`);
process.exit(g.ok && c.ok ? 0 : 1);
