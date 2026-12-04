// ENS fleet: read and verify the subnames, the ENSIP-28 consent proofs, and let a fleet agent write its own reign.status record.
import { createPublicClient, createWalletClient, http, parseAbi, namehash, decodeAbiParameters, recoverTypedDataAddress, getAddress, toHex, bytesToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import fs from 'fs';
const RESOLVER = JSON.parse(fs.readFileSync(new URL('../../deployments.json', import.meta.url), 'utf8')).ensResolver || '0xC069a3f2eC6e910DC658d68D0Af669847318e241'; // one source of truth: deployments.json
const RPCS = process.env.SEPOLIA_RPC ? process.env.SEPOLIA_RPC.split(',') : ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co'];
const abi = parseAbi(['function text(bytes32,string) view returns (string)', 'function addr(bytes32) view returns (address)', 'function data(bytes32,string) view returns (bytes)', 'function setText(bytes32,string,string)']);
export const ROOT = 'reign-agent.eth';
export const FLEET = ['executor', 'risk', 'tachi'].map((l) => `${l}.${ROOT}`);
// Official ENSv2 Sepolia UniversalResolverV2: proves the subnames resolve the way an app would resolve them.
const UR = '0x85edf8b6b7d4211e2b07aa687506b746357b92cf';
const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
export async function urText(name, key) {
  const { packetToBytes } = await import('viem/ens'); const { encodeFunctionData, decodeAbiParameters: dec } = await import('viem');
  const data = encodeFunctionData({ abi: parseAbi(['function text(bytes32,string) view returns (string)']), functionName: 'text', args: [namehash(name), key] });
  let err; for (const u of RPCS) { try { const [res] = await createPublicClient({ chain: sepolia, transport: http(u) }).readContract({ address: UR, abi: urAbi, functionName: 'resolve', args: [toHex(packetToBytes(name)), data] }); return dec([{ type: 'string' }], res)[0]; } catch (e) { err = e; } } throw err;
}
export async function urAddr(name) {
  const { packetToBytes } = await import('viem/ens'); const { encodeFunctionData, decodeAbiParameters: dec } = await import('viem');
  const data = encodeFunctionData({ abi: parseAbi(['function addr(bytes32) view returns (address)']), functionName: 'addr', args: [namehash(name)] });
  let err; for (const u of RPCS) { try { const [res] = await createPublicClient({ chain: sepolia, transport: http(u) }).readContract({ address: UR, abi: urAbi, functionName: 'resolve', args: [toHex(packetToBytes(name)), data] }); return dec([{ type: 'address' }], res)[0]; } catch (e) { err = e; } } throw err;
}
async function rd(fn, args) { let err; for (const u of RPCS) { try { return await createPublicClient({ chain: sepolia, transport: http(u) }).readContract({ address: RESOLVER, abi, functionName: fn, args }); } catch (e) { err = e; } } throw err; }
const verifyConsent = async (node, chainId, account) => {
  const raw = await rd('data', [node, `accounts[${chainId}][${account.toLowerCase()}]`]);
  if (!raw || raw === '0x') return false;
  const [expiresAt, signature] = decodeAbiParameters([{ type: 'uint256' }, { type: 'bytes' }], raw);
  if (expiresAt === 0n || BigInt(Math.floor(Date.now() / 1000)) >= expiresAt) return false;
  const rec = await recoverTypedDataAddress({ domain: { name: 'ENS Name Owned Accounts', version: '1', chainId: sepolia.id }, types: { Consent: [{ name: 'node', type: 'bytes32' }, { name: 'accountChainId', type: 'uint256' }, { name: 'account', type: 'address' }, { name: 'expiresAt', type: 'uint256' }] }, primaryType: 'Consent', message: { node, accountChainId: BigInt(chainId), account, expiresAt }, signature });
  return rec.toLowerCase() === account.toLowerCase();
};
// Returns [{name, addr, role, status, consent}] read live from ENS (nothing hard-coded except the three labels).
export async function readFleet() {
  const out = [];
  for (const name of FLEET) {
    const node = namehash(name);
    const [a, role, status, ctx] = await Promise.all([rd('addr', [node]), urText(name, 'reign.role'), urText(name, 'reign.status'), rd('text', [node, 'agent-context'])]);
    out.push({ name, addr: a, role, status, hasContext: ctx.length > 0, consent: await verifyConsent(node, 296, a) });
  }
  return out;
}
export async function rootAccounts() {
  const node = namehash(ROOT);
  const raw = await rd('data', [node, 'accounts[296]']);
  const hex = raw.slice(2); const list = [];
  for (let i = 0; i < hex.length; i += 64) list.push(getAddress('0x' + hex.slice(i + 24, i + 64)));
  const proven = []; for (const a of list) proven.push({ account: a, consent: await verifyConsent(node, 296, a) });
  return proven;
}
// A fleet agent writes ONLY its own status record. Best effort: never blocks a cycle.
export async function writeStatus({ label, privateKey, text }) {
  const acct = privateKeyToAccount(privateKey);
  const wal = createWalletClient({ account: acct, chain: sepolia, transport: http(RPCS[0]) });
  const pub = createPublicClient({ chain: sepolia, transport: http(RPCS[0]) });
  const hash = await wal.writeContract({ address: RESOLVER, abi, functionName: 'setText', args: [namehash(`${label}.${ROOT}`), 'reign.status', text.slice(0, 200)] });
  await pub.waitForTransactionReceipt({ hash, timeout: 60000 });
  return hash;
}
// A blocked write counts only when the node answered with a contract revert. A network or RPC failure is 'unproven', never a pass.
// The EAC denial is a custom error with this selector (observed live on the Sepolia resolver: selector 0x4b27a133, args (bytes32 node, address account)). Only that exact revert proves the block; any other revert (wrong ABI, bad name, paused resolver) or a network failure stays 'unproven'.
export const EAC_DENIED_SELECTOR = '0x4b27a133';
export function revertedOrUnproven(e) {
  const walked = typeof e?.walk === 'function' ? e.walk((x) => x?.name === 'ContractFunctionRevertedError') : null;
  const raw = String(walked?.raw ?? walked?.data?.raw ?? '').toLowerCase();
  const text = String(e?.shortMessage || '') + ' ' + String(e?.message || '');
  if (raw.startsWith(EAC_DENIED_SELECTOR)) return true;
  if (!walked && new RegExp(EAC_DENIED_SELECTOR, 'i').test(text) && !/HTTP request failed|fetch failed|timeout|ECONN|ENOTFOUND/i.test(text)) return true;
  return 'unproven' + (raw ? ' (reverted with a different error ' + raw.slice(0, 10) + ')' : '');
}

// Proof that EAC holds: the same agent key must NOT be able to write a mandate record.
export async function mandateWriteBlocked(privateKey) {
  const acct = privateKeyToAccount(privateKey);
  const pub = createPublicClient({ chain: sepolia, transport: http(RPCS[0]) });
  try { await pub.simulateContract({ address: RESOLVER, abi, functionName: 'setText', args: [namehash(ROOT), 'reign.policyHash', '0x' + '00'.repeat(32)], account: acct }); return false; } catch (e) { return revertedOrUnproven(e); }
}

// Proof that EAC is per name: the executor key must NOT be able to write another fleet name's status (here the risk analyst's).
export async function crossNameWriteBlocked(privateKey) {
  const acct = privateKeyToAccount(privateKey);
  const pub = createPublicClient({ chain: sepolia, transport: http(RPCS[0]) });
  try { await pub.simulateContract({ address: RESOLVER, abi, functionName: 'setText', args: [namehash(`risk.${ROOT}`), 'reign.status', 'x'], account: acct }); return false; } catch (e) { return revertedOrUnproven(e); }
}
