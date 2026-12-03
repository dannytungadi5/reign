import { TachiClient, buildDeployTx, buildCallTx, signEVMTx, evmTxHash, maxGasFeeSats, evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeAbiParameters, parseAbiParameters, concatHex, encodeFunctionData, parseAbi, keccak256, toHex } from 'viem';
import fs from 'fs';
const keys = JSON.parse(fs.readFileSync('/tmp/enswork/keys.json','utf8'));
const priv = Buffer.from(keys.agent.privateKey.slice(2),'hex');
const pubKey = Buffer.from(schnorr.getPublicKey(priv)).toString('hex');
const signer = (h) => schnorr.sign(h, priv);
const client = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
const me = evmAddressFromPubKey(pubKey);
const S=(o)=>JSON.stringify(o,(k,v)=>typeof v==='bigint'?v.toString():v);
const VAULT = '0xb01036984df0d868b57f169e818ae88558ed9520';
const POLICY_HASH = keccak256(toHex('canonical-policy-json-v1'));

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
// 1. deploy PolicyGuard(admin, agent, policyHash, maxPer, maxDay, threshold, firstTarget=vault)
const gArt = JSON.parse(fs.readFileSync('/tmp/reign/artifacts/contracts/PolicyGuard.sol/PolicyGuard.json','utf8'));
const gArgs = encodeAbiParameters(parseAbiParameters('address, address, bytes32, uint256, uint256, uint256, address'),
  [keys.admin.address, keys.agent.address, POLICY_HASH, 1000000n, 2500000n, 70n, VAULT]);
const gInit = concatHex([gArt.bytecode, gArgs]);
const guardR = await sendTx(async()=>({ initCode: gInit.slice(2), gasLimit: 900000n }), 'DEPLOY-GUARD');
const GUARD = guardR.contract_address;
console.log('GUARD='+GUARD);
const gAbi = parseAbi(['function proposeAndExecute(address,uint256,bool,uint256,bytes32) returns (bool)']);
const vAbi = parseAbi(['function setGuard(address)']);
// 2. vault.setGuard(guard)
await sendTx(async()=>{
  const data = encodeFunctionData({ abi: vAbi, functionName:'setGuard', args:[GUARD] });
  const sim = await client.evmCall({ from: me, to: VAULT, data: data.slice(2) });
  return { to: VAULT, data: data.slice(2), gasLimit: BigInt(Math.ceil(Number(sim.gas_used)*1.3)) };
}, 'SET-GUARD');
// 3. ALLOW: proposeAndExecute(vault, 400000, true, 10, decisionHash)
await sendTx(async()=>{
  const data = encodeFunctionData({ abi: gAbi, functionName:'proposeAndExecute', args:[VAULT, 400000n, true, 10n, keccak256(toHex('decision-allow-1'))] });
  const sim = await client.evmCall({ from: me, to: GUARD, data: data.slice(2) });
  return { to: GUARD, data: data.slice(2), gasLimit: BigInt(Math.ceil(Number(sim.gas_used)*1.3)) };
}, 'ALLOW-1');
// 4. DENY: non-allowlisted target (use the GUARD address itself as decoy target - it has no rebalance but allowlist check fires first) - NO sim, manual gasLimit
await sendTx(async()=>{
  const data = encodeFunctionData({ abi: gAbi, functionName:'proposeAndExecute', args:[GUARD, 400000n, true, 10n, keccak256(toHex('decision-deny-target'))] });
  return { to: GUARD, data: data.slice(2), gasLimit: 200000n };
}, 'DENY-TARGET');
// 5. DENY: over-limit
await sendTx(async()=>{
  const data = encodeFunctionData({ abi: gAbi, functionName:'proposeAndExecute', args:[VAULT, 1000001n, true, 10n, keccak256(toHex('decision-deny-limit'))] });
  return { to: GUARD, data: data.slice(2), gasLimit: 200000n };
}, 'DENY-LIMIT');
// 6. DENY: risk
await sendTx(async()=>{
  const data = encodeFunctionData({ abi: gAbi, functionName:'proposeAndExecute', args:[VAULT, 400000n, true, 70n, keccak256(toHex('decision-deny-risk'))] });
  return { to: GUARD, data: data.slice(2), gasLimit: 200000n };
}, 'DENY-RISK');
// 7. ALLOW-2 (6th tx, sequential VTXO behavior)
await sendTx(async()=>{
  const data = encodeFunctionData({ abi: gAbi, functionName:'proposeAndExecute', args:[VAULT, 100000n, false, 20n, keccak256(toHex('decision-allow-2'))] });
  const sim = await client.evmCall({ from: me, to: GUARD, data: data.slice(2) });
  return { to: GUARD, data: data.slice(2), gasLimit: BigInt(Math.ceil(Number(sim.gas_used)*1.3)) };
}, 'ALLOW-2');
console.log('spendables now:', S((await spendables()).map(v=>({id:v.id.slice(0,12), sats:v.amount}))));
console.log('SPIKE_B_DONE');
