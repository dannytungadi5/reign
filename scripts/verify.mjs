// 60-second judge path: resolve ENS -> read policyHash -> compare with both guards and the HCS genesis -> recompute the HCS hash chain.
import fs from 'fs';
import { ensGate } from '../agent/src/ens.mjs';
import { readTopic, verifyChain } from '../agent/src/hcs.mjs';
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url), 'utf8'));
const g = await ensGate({ dep });
console.log('ENS reign-agent.eth policyHash :', g.ens);
console.log('Hedera guard policyHash        :', g.hederaGuard);
console.log('Tachi guard policyHash         :', g.tachiGuard ?? '(Tachi unreachable, degraded)');
console.log('HCS genesis policyHash         :', g.hcsGenesis);
console.log('MANDATE', g.ok ? 'MATCH (all sources agree)' : 'MISMATCH');
const c = verifyChain(await readTopic(dep.hederaTestnet.hcsTopic));
console.log('HCS hash chain', c.ok ? `VERIFIED (${c.length} messages)` : `BROKEN at seq ${c.brokenAt}`);
process.exit(g.ok && c.ok ? 0 : 1);
