// Hedera testnet leg: HCS topic (submit key = agent), genesis message, deploy the SAME artifact, bytecode compare.
// Usage: KEYS=/path/keys.json node scripts/deploy-hedera.mjs   (keys never printed)
import { Client, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import { ethers } from 'ethers';
import fs from 'fs';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const ACCOUNT = process.env.HEDERA_ACCOUNT; // e.g. 0.0.11716925 (EVM-address account of the agent)
const RPC = 'https://testnet.hashio.io/api';
const policyText = fs.readFileSync(new URL('../specs/policy.json', import.meta.url), 'utf8');
const policyHash = ethers.keccak256(Buffer.from(policyText));
const out = { policyHash };

// 1. HCS topic + genesis
const agentKey = PrivateKey.fromStringECDSA(keys.agent.privateKey.replace(/^0x/, ''));
const client = Client.forTestnet().setOperator(ACCOUNT, agentKey);
let topicId = process.env.TOPIC_ID; // set to resume after a partial run
if (!topicId) {
  const topicTx = await new TopicCreateTransaction().setTopicMemo('reign-agent.eth decision log').setSubmitKey(agentKey.publicKey).execute(client);
  topicId = (await topicTx.getReceipt(client)).topicId.toString();
  const genesis = JSON.stringify({ t: 'genesis', v: 1, policyHash, policyUri: 'https://github.com/dannytungadi5/reign/blob/main/specs/policy.json', ens: 'reign-agent.eth', seq: 0, prev: '0x' + '00'.repeat(32) });
  const sub = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(genesis).execute(client);
  await sub.getReceipt(client);
  out.genesisTx = sub.transactionId.toString();
}
out.topicId = topicId;

// 2. deploy MockVault + PolicyGuard from the committed artifacts via JSON-RPC relay
const provider = new ethers.JsonRpcProvider(RPC);
const wallet = new ethers.Wallet(keys.agent.privateKey, provider);
const art = (n) => JSON.parse(fs.readFileSync(new URL(`../artifacts/contracts/${n}.sol/${n}.json`, import.meta.url), 'utf8'));
const vArt = art('MockVault'), gArt = art('PolicyGuard');
const vault = await new ethers.ContractFactory(vArt.abi, vArt.bytecode, wallet).deploy(5000000n, 5000000n);
await vault.waitForDeployment();
out.vault = await vault.getAddress();
const guard = await new ethers.ContractFactory(gArt.abi, gArt.bytecode, wallet)
  .deploy(keys.admin.address, keys.agent.address, policyHash, 1000000n, 2500000n, 70n, out.vault);
await guard.waitForDeployment();
out.guard = await guard.getAddress();
await (await vault.setGuard(out.guard)).wait();
out.runtimeCodeHash = ethers.keccak256(await provider.getCode(out.guard));
fs.writeFileSync(process.env.OUT || '/tmp/hedera-deploy.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
client.close();
