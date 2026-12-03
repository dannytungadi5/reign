import { TachiClient, buildDeployTx, buildCallTx, signEVMTx, evmTxHash, maxGasFeeSats, evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeAbiParameters, parseAbiParameters, concatHex, encodeFunctionData, parseAbi, keccak256, toHex } from 'viem';
import fs from 'fs';
import { concatHex as _c } from 'viem';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS,'utf8'));
const priv = Buffer.from(keys.agent.privateKey.slice(2),'hex');
const pubKey = Buffer.from(schnorr.getPublicKey(priv)).toString('hex');
const signer = (h) => schnorr.sign(h, priv);
const client = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
const me = evmAddressFromPubKey(pubKey);
const S=(o)=>JSON.stringify(o,(k,v)=>typeof v==='bigint'?v.toString():v);
const POLICY_HASH = keccak256(fs.readFileSync(new URL('../specs/policy.json', import.meta.url)));
const KEYS_PATH = process.env.KEYS;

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
  if (label.startsWith('ALLOW') && r.status !== 1) throw new Error(label+' failed');
  return r;
}

const art = (n) => JSON.parse(fs.readFileSync(new URL(`../artifacts/contracts/${n}.sol/${n}.json`, import.meta.url),'utf8'));
// 1. MockVault(seedA, seedB)
const vInit = concatHex([art('MockVault').bytecode, encodeAbiParameters(parseAbiParameters('uint256, uint256'), [5000000n, 5000000n])]);
const vr = await sendTx(async()=>({ initCode: vInit.slice(2), gasLimit: 700000n }), 'DEPLOY-VAULT');
const VAULT = vr.contract_address;
// 2. PolicyGuard(admin, agent, policyHash, maxPer, maxDay, threshold, firstTarget=vault)
const gInit = concatHex([art('PolicyGuard').bytecode, encodeAbiParameters(parseAbiParameters('address, address, bytes32, uint256, uint256, uint256, address'),
  [keys.admin.address, keys.agent.address, POLICY_HASH, 1000000n, 2500000n, 70n, VAULT])]);
const gr = await sendTx(async()=>({ initCode: gInit.slice(2), gasLimit: 900000n }), 'DEPLOY-GUARD');
const GUARD = gr.contract_address;
const vAbi = parseAbi(['function setGuard(address)']);
await sendTx(async()=>{
  const data = encodeFunctionData({ abi: vAbi, functionName:'setGuard', args:[GUARD] });
  const sim = await client.evmCall({ from: me, to: VAULT, data: data.slice(2) });
  return { to: VAULT, data: data.slice(2), gasLimit: BigInt(Math.ceil(Number(sim.gas_used)*1.3)) };
}, 'SET-GUARD');
fs.writeFileSync(process.env.OUT || '/tmp/tachi-deploy.json', JSON.stringify({ vault: VAULT, guard: GUARD, policyHash: POLICY_HASH }, null, 2));
console.log('VAULT='+VAULT, 'GUARD='+GUARD, 'policyHash='+POLICY_HASH);
