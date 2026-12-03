// Attack scenes on Hedera testnet: the AGENT key tries to bypass the guard. Both must revert onchain.
import { ethers } from 'ethers';
import fs from 'fs';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const D = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url)));
const H = D.hederaTestnet;
const w = new ethers.Wallet(keys.agent.privateKey, new ethers.JsonRpcProvider('https://testnet.hashio.io/api'));
const vault = new ethers.Contract(H.vault, ['function rebalance(uint256,bool)'], w);
const guard = new ethers.Contract(H.guard, ['function setTarget(address,bool)'], w);
const out = {};
for (const [label, fn] of [['ATTACK-DIRECT-VAULT', () => vault.rebalance(1000n, true, { gasLimit: 200000 })], ['ATTACK-SETTARGET', () => guard.setTarget(w.address, true, { gasLimit: 200000 })]]) {
  try { const tx = await fn(); const rc = await tx.wait().catch((e) => e.receipt); out[label] = { hash: tx.hash, status: rc?.status }; } catch (e) { out[label] = { error: String(e.shortMessage || e.message).slice(0, 100) }; }
  console.log(label, JSON.stringify(out[label]));
}
fs.writeFileSync(process.env.OUT || '/tmp/attack.json', JSON.stringify(out, null, 2));
