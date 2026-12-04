// Publish the Reign agent fleet in ENS (Sepolia, ENSv2 PermissionedResolver):
//  - subnames executor/risk/tachi.reign-agent.eth served by the parent's resolver (records written for each full name)
//  - ENSIP-26 agent-context + agent-endpoint[mcp|a2a|web], ENSIP-28 accounts[chain] with EIP-712 consent proofs, ENSIP-31 payment-preference
//  - Enhanced Access Control: each fleet agent may write ONLY its own `reign.status` text record; the mandate keys stay admin-only
// Usage: KEYS=/path/keys.json node scripts/ens-fleet.mjs
import { createPublicClient, createWalletClient, http, parseAbi, namehash, toHex, encodeFunctionData, encodeAbiParameters, concat, pad } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { packetToBytes } from 'viem/ens';
import { sepolia } from 'viem/chains';
import fs from 'fs';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url), 'utf8'));
const RESOLVER = dep.ensResolver || '0xC069a3f2eC6e910DC658d68D0Af669847318e241';
const ROOT = 'reign-agent.eth';
const transport = http(process.env.SEPOLIA_RPC || 'https://ethereum-sepolia-rpc.publicnode.com');
const pub = createPublicClient({ chain: sepolia, transport });
const admin = privateKeyToAccount(keys.admin.privateKey);
const wal = createWalletClient({ account: admin, chain: sepolia, transport });
const abi = parseAbi([
  'function setText(bytes32 node, string key, string value)', 'function setAddr(bytes32 node, address a)', 'function setAddr(bytes32 node, uint256 coinType, bytes a)',
  'function setData(bytes32 node, string key, bytes value)', 'function multicall(bytes[] calls) returns (bytes[])',
  'function authorizeTextRoles(bytes toName, string key, address account, bool grant) returns (bool)',
  'function text(bytes32 node, string key) view returns (string)', 'function data(bytes32 node, string key) view returns (bytes)']);
const MCP = 'https://reign-46bf.onrender.com/mcp', WEB = 'https://dannytungadi5.github.io/reign/dashboard/', CARD = WEB + 'agent-card.json', REPO = 'https://github.com/dannytungadi5/reign';
const HEDERA_CHAIN = 296n;
const fleet = [
  { label: 'executor', who: 'agent', role: 'executor', desc: 'Runs the decision cycle: gate, attest on HCS, send the guarded transaction, log the result.' },
  { label: 'risk', who: 'analyst', role: 'risk-analyst', desc: 'Signs the risk attestation that the executor must find on HCS before it may send.' },
  { label: 'tachi', who: 'agent', role: 'tachi-executor', desc: 'The same agent key on Bitcoin Signet (Tachi): guarded actions on the Tachi PolicyGuard.' },
];
const call = (fn, args) => encodeFunctionData({ abi, functionName: fn, args });
async function send(calls, label) {
  const hash = await wal.writeContract({ address: RESOLVER, abi, functionName: 'multicall', args: [calls] });
  const r = await pub.waitForTransactionReceipt({ hash }); console.log(label, hash, r.status); return hash;
}
// ERC-7930 interoperable chain identifier (native asset), EIP-155 chain type
const chainEntry = (id) => { const ref = id.toString(16).padStart(id.toString(16).length % 2 ? id.toString(16).length + 1 : id.toString(16).length, '0'); return '0x0001' + '0000' + (ref.length / 2).toString(16).padStart(2, '0') + ref + '00'; };
const consent = async (acct, key, node, chainId, expiresAt) => acct.signTypedData({
  domain: { name: 'ENS Name Owned Accounts', version: '1', chainId: sepolia.id },
  types: { Consent: [{ name: 'node', type: 'bytes32' }, { name: 'accountChainId', type: 'uint256' }, { name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' }] },
  primaryType: 'Consent', message: { node, accountChainId: chainId, account: acct.address, expiresAt } });
const signers = { agent: privateKeyToAccount(keys.agent.privateKey), analyst: privateKeyToAccount(keys.analyst.privateKey) };
const expiresAt = BigInt(Math.floor(Date.now() / 1000) + 180 * 86400);
const out = { fleet: {} };
for (const f of fleet) {
  const name = `${f.label}.${ROOT}`, node = namehash(name), acct = signers[f.who];
  const ctx = `# ${name}\n${f.desc}\nParent identity: ${ROOT}. Mandate: specs/policy.json, hash in ENS key reign.policyHash of ${ROOT}.\nThe fleet agent can write only its own reign.status record here; mandate records are admin-only (Enhanced Access Control).\nMCP: ${MCP}\nAgent card: ${CARD}\nRepo: ${REPO}`;
  const accounts = encodeAbiParameters([{ type: 'address' }], [acct.address]);
  const proofKey = `accounts[${HEDERA_CHAIN}][${acct.address.toLowerCase()}]`;
  const proof = encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], [expiresAt, await consent(acct, proofKey, node, HEDERA_CHAIN, expiresAt)]);
  const calls = [
    call('setAddr', [node, acct.address]),
    call('setText', [node, 'agent-context', ctx]), call('setText', [node, 'agent-endpoint[mcp]', MCP]), call('setText', [node, 'agent-endpoint[a2a]', CARD]), call('setText', [node, 'agent-endpoint[web]', WEB]),
    call('setText', [node, 'reign.role', f.role]), call('setText', [node, 'reign.parent', ROOT]), call('setText', [node, 'reign.hcsTopic', dep.hederaTestnet.hcsTopic]),
    call('setText', [node, 'reign.status', 'registered, no cycle yet']), call('setText', [node, 'description', f.desc]), call('setText', [node, 'url', REPO]),
    call('setData', [node, `accounts[${HEDERA_CHAIN}]`, accounts]), call('setData', [node, proofKey, proof]),
  ];
  await send(calls, name + ' records');
  const h = await wal.writeContract({ address: RESOLVER, abi, functionName: 'authorizeTextRoles', args: [toHex(packetToBytes(name)), 'reign.status', acct.address, true] });
  await pub.waitForTransactionReceipt({ hash: h }); console.log(name, 'EAC reign.status ->', acct.address, h);
  out.fleet[name] = { address: acct.address, role: f.role, eacStatusKey: 'reign.status' };
}
// Parent: fleet list, consent-backed account list (both fleet accounts), payment preference, endpoints
const rootNode = namehash(ROOT);
const rootCalls = [
  call('setText', [rootNode, 'agent-endpoint[mcp]', MCP]), call('setText', [rootNode, 'agent-endpoint[a2a]', CARD]), call('setText', [rootNode, 'agent-endpoint[web]', WEB]),
  call('setText', [rootNode, 'reign.fleet', fleet.map((f) => `${f.label}.${ROOT}`).join(',')]),
  call('setData', [rootNode, `accounts[${HEDERA_CHAIN}]`, encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [signers.agent.address, signers.analyst.address])]),
  call('setData', [rootNode, 'payment-preference', concat([chainEntry(HEDERA_CHAIN), chainEntry(BigInt(sepolia.id))])]),
];
for (const [k, acct] of Object.entries(signers)) {
  const key = `accounts[${HEDERA_CHAIN}][${acct.address.toLowerCase()}]`;
  rootCalls.push(call('setData', [rootNode, key, encodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], [expiresAt, await consent(acct, key, rootNode, HEDERA_CHAIN, expiresAt)])]));
}
await send(rootCalls, ROOT + ' fleet/accounts/payment records');
out.analyst = signers.analyst.address; out.consentExpiresAt = Number(expiresAt);
fs.writeFileSync(new URL('../evidence/ens-fleet.json', import.meta.url), JSON.stringify(out, null, 2) + '\n');
console.log('done');
