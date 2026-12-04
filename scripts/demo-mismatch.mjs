// Demo scene (takes the same cycle lock as the agent): tamper with the ENS record -> the agent refuses on the next cycle and logs "mandate-mismatch" to HCS -> restore the record.
import { createPublicClient, createWalletClient, http, parseAbi, namehash } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import fs from 'fs';
import { acquire, release } from '../agent/src/lock.mjs';
import { runCycle } from '../agent/src/cycle.mjs';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url)));
const pol = JSON.parse(fs.readFileSync(new URL('../specs/policy.json', import.meta.url)));
const policy = { maxPerAction: pol.limits.maxPerActionUnits, maxPerDay: pol.limits.maxPerDayUnits, riskThreshold: pol.limits.riskThreshold };
const transport = http('https://ethereum-sepolia-rpc.publicnode.com');
const pub = createPublicClient({ chain: sepolia, transport });
const wal = createWalletClient({ account: privateKeyToAccount(keys.admin.privateKey), chain: sepolia, transport });
const abi = parseAbi(['function setText(bytes32,string,string)']);
const set = async (v) => { const h = await wal.writeContract({ address: dep.ensResolver, abi, functionName: 'setText', args: [namehash('reign-agent.eth'), 'reign.policyHash', v] }); await pub.waitForTransactionReceipt({ hash: h }); return h; };
// If this script is killed after step 1, restore the record by hand: node scripts/set-ens-records.mjs (re-writes reign.policyHash from deployments.json).
const token = acquire(); if (!token) { console.error('another cycle holds the lock; not tampering'); process.exit(2); }
console.log('1. tamper ENS record'); console.log(' tx', await set('0x' + 'de'.repeat(32)));
try { const r = await runCycle({ dep, keys, policy, tag: 'demo-mismatch' }); console.log('2. agent cycle ->', r.status, r.reason, 'hcs', JSON.stringify(r.hcs)); }
finally { console.log('3. restore ENS record'); console.log(' tx', await set(dep.policyHash)); release(token); }
