// "Bytecode match" proof: Tachi getEvmCode vs Hedera eth_getCode for the same artifact.
import { TachiClient } from '@tachibtc/tachi-sdk-ts';
import { ethers } from 'ethers';
import fs from 'fs';
const T = JSON.parse(fs.readFileSync(process.env.TACHI, 'utf8')), H = JSON.parse(fs.readFileSync(process.env.HEDERA, 'utf8'));
const c = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
const p = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
const norm = (x) => (typeof x === 'string' ? x : x.code).toLowerCase().replace(/^0x/, '');
for (const k of ['guard', 'vault']) {
  const t = norm(await c.getEvmCode(T[k])), h = norm(await p.getCode(H[k]));
  console.log(k, 'bytes', t.length / 2, h.length / 2, 'MATCH', t === h, ethers.keccak256('0x' + h));
}
