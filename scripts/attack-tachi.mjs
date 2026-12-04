import { TachiClient, buildDeployTx, buildCallTx, signEVMTx, evmTxHash, maxGasFeeSats, evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeFunctionData, parseAbi, keccak256, toHex } from 'viem';
import fs from 'fs';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS,'utf8'));
const priv = Buffer.from(keys.agent.privateKey.slice(2),'hex');
const pubKey = Buffer.from(schnorr.getPublicKey(priv)).toString('hex');
const signer = (h) => schnorr.sign(h, priv);
const client = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
const me = evmAddressFromPubKey(pubKey);
const S=(o)=>JSON.stringify(o,(k,v)=>typeof v==='bigint'?v.toString():v);

const D = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url),'utf8')).tachiSignet;
const VAULT = D.vault, GUARD = D.guard;
const results = [];

async function spendables() {
  const v = await client.getAddressVtxos(pubKey);
  return v.vtxos.filter(x=>!x.spent && !x.locked);
}
async function sendTx(buildArgsFn, label) {
  const vtx = (await spendables()).sort((a,b)=>Number(BigInt(b.amount)-BigInt(a.amount)))[0];
  if (!vtx) throw new Error('no spendable VTXOs');
  const nonce = BigInt(await client.getEvmNonce(pubKey));
  const { initCode, to, data, gasLimit } = await buildArgsFn();
  const common = { inputs: [vtx.id], pubKey, nonce, gasLimit, gasPrice: 1n };
  const est = initCode ? buildDeployTx({ ...common, outputs:[{owner:pubKey, amount:1n}], initCode }) : buildCallTx({ ...common, outputs:[{owner:pubKey, amount:1n}], to, data });
  const fee = BigInt(maxGasFeeSats(est));
  const change = BigInt(vtx.amount) - fee - 1n;
  const tx = initCode ? buildDeployTx({ ...common, outputs:[{owner:pubKey, amount:change}], initCode }) : buildCallTx({ ...common, outputs:[{owner:pubKey, amount:change}], to, data });
  const signed = await signEVMTx(tx, signer);
  await client.sendEvmTx(signed);
  const hash = await evmTxHash(signed);
  await new Promise(r=>setTimeout(r,9000));
  const r = await client.getEvmReceipt(hash);
  console.log(label, hash.slice(0,18), 'status', r.status, 'gas', r.gas_used, 'fee', r.fee_sats, r.contract_address?('contract '+r.contract_address):'', r.error?('ERR '+r.error):'');
  results.push({ label, hash: '0x' + hash.replace(/^0x/, ''), status: r.status, gas: r.gas_used });
  if (label.startsWith('ALLOW') && r.status !== 1) throw new Error(label+' failed');
  if (!label.startsWith('ALLOW') && r.status === 1) throw new Error(label+' was expected to revert but succeeded');
  return r;
}

const vAbi = parseAbi(['function rebalance(uint256,bool)']);
const gAbi = parseAbi(['function setTarget(address,bool)']);
await sendTx(async()=>({ to: VAULT, data: encodeFunctionData({ abi: vAbi, functionName:'rebalance', args:[1000n, true] }).slice(2), gasLimit: 200000n }), 'ATTACK-DIRECT-VAULT');
await sendTx(async()=>({ to: GUARD, data: encodeFunctionData({ abi: gAbi, functionName:'setTarget', args:[me, true] }).slice(2), gasLimit: 200000n }), 'ATTACK-SETTARGET');
fs.writeFileSync(process.env.OUT || '/tmp/tachi-results.json', JSON.stringify(results, null, 2));
console.log('ATTACKS_DONE', 'results written to', process.env.OUT || '/tmp/tachi-results.json');
