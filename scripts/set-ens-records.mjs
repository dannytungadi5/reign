// Publish the mandate in ENS: agent-context + structured text records on reign-agent.eth (Sepolia, ENSv2 PermissionedResolver)
import { createPublicClient, createWalletClient, http, parseAbi, namehash } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import fs from 'fs';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const T = JSON.parse(fs.readFileSync(process.env.TACHI, 'utf8')), H = JSON.parse(fs.readFileSync(process.env.HEDERA, 'utf8'));
const RESOLVER = '0xC069a3f2eC6e910DC658d68D0Af669847318e241';
const transport = http('https://ethereum-sepolia-rpc.publicnode.com');
const pub = createPublicClient({ chain: sepolia, transport });
const wal = createWalletClient({ account: privateKeyToAccount(keys.admin.privateKey), chain: sepolia, transport });
const abi = parseAbi(['function setText(bytes32 node, string key, string value)', 'function text(bytes32 node, string key) view returns (string)']);
const node = namehash('reign-agent.eth');
const ctx = `# reign-agent.eth
Reign: an agent that manages a vault under a public mandate. The mandate reigns. The agent is reined in.

mandate.policyHash: ${T.policyHash}
mandate.spec: https://github.com/dannytungadi5/reign/blob/main/specs/policy.json
mandate.hash: keccak256 of the exact bytes of specs/policy.json
guard.hederaTestnet: ${H.guard}
guard.tachiSignet: ${T.guard}
vault.hederaTestnet: ${H.vault}
vault.tachiSignet: ${T.vault}
auditLog.hcsTopic: ${H.topicId} (Hedera testnet, submit key = agent key)
mcp: see README
repo: https://github.com/dannytungadi5/reign
Before every action the agent resolves this record and refuses to act if policyHash differs from the guard contracts.`;
const recs = { 'agent-context': ctx, 'reign.policyHash': T.policyHash, 'reign.guard.hedera': H.guard, 'reign.guard.tachi': T.guard, 'reign.hcsTopic': H.topicId, url: 'https://github.com/dannytungadi5/reign',
  description: 'Reign: an agent that reigns over its vault, but only within the public mandate written onchain. The mandate reigns. The agent is reined in.' };
for (const [k, v] of Object.entries(recs)) {
  const hash = await wal.writeContract({ address: RESOLVER, abi, functionName: 'setText', args: [node, k, v] });
  await pub.waitForTransactionReceipt({ hash });
  console.log(k, hash);
}
console.log('check', (await pub.readContract({ address: RESOLVER, abi, functionName: 'text', args: [node, 'reign.policyHash'] })));
