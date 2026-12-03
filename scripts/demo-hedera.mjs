// ALLOW/DENY attempts against the Hedera PolicyGuard (deny = revert, mined with manual gasLimit so the failed tx lands onchain)
import { ethers } from 'ethers';
import fs from 'fs';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const D = JSON.parse(fs.readFileSync(process.env.DEPLOY, 'utf8'));
const provider = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
const w = new ethers.Wallet(keys.agent.privateKey, provider);
const g = new ethers.Contract(D.guard, ['function proposeAndExecute(address,uint256,bool,uint256,bytes32) returns (bool)'], w);
const id = (s) => ethers.keccak256(ethers.toUtf8Bytes(s));
const cases = [
  ['ALLOW-1', D.vault, 400000n, true, 10n],
  ['DENY-TARGET', D.guard, 400000n, true, 10n],
  ['DENY-LIMIT', D.vault, 1000001n, true, 10n],
  ['DENY-RISK', D.vault, 400000n, true, 70n],
  ['ALLOW-2', D.vault, 100000n, false, 20n],
];
const res = {};
for (const [label, t, a, f, r] of cases) {
  try {
    const tx = await g.proposeAndExecute(t, a, f, r, id('decision-' + label), { gasLimit: 400000 });
    const rc = await tx.wait().catch((e) => e.receipt);
    res[label] = { hash: tx.hash, status: rc?.status };
  } catch (e) { res[label] = { error: String(e.shortMessage || e.message).slice(0, 120) }; }
  console.log(label, JSON.stringify(res[label]));
}
fs.writeFileSync(process.env.OUT || '/tmp/hedera-demo.json', JSON.stringify(res, null, 2));
