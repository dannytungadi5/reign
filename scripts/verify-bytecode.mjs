// "Bytecode match" proof: Tachi getEvmCode vs Hedera eth_getCode for the same artifact.
// Addresses come from deployments.json (override with env TACHI / HEDERA = path to a JSON with {guard, vault}).
import { TachiClient } from '@tachibtc/tachi-sdk-ts';
import { ethers } from 'ethers';
import fs from 'fs';
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url), 'utf8'));
const T = process.env.TACHI ? JSON.parse(fs.readFileSync(process.env.TACHI, 'utf8')) : dep.tachiSignet;
const H = process.env.HEDERA ? JSON.parse(fs.readFileSync(process.env.HEDERA, 'utf8')) : dep.hederaTestnet;
const c = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
const p = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
const norm = (x) => (typeof x === 'string' ? x : x.code).toLowerCase().replace(/^0x/, '');
let allOk = true;
for (const k of ['guard', 'vault']) {
  const t = norm(await c.getEvmCode(T[k])), h = norm(await p.getCode(H[k]));
  const kh = ethers.keccak256('0x' + h), rec = dep.tachiSignet[k + 'CodeHash'];
  const ok = t === h && (!rec || rec === kh); allOk = allOk && ok;
  console.log(k, 'bytes', t.length / 2, h.length / 2, 'MATCH', t === h, kh, rec ? (rec === kh ? '(= recorded in deployments.json)' : '(DIFFERS from deployments.json)') : '');
}
process.exit(allOk ? 0 : 1);
