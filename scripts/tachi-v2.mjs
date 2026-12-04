// Guard v2 on Tachi Signet (parallel to v1; v1 entries in deployments.json are never touched). Records to deployments-v2.json.
// Usage: KEYS=/path/keys.json node scripts/tachi-v2.mjs deploy | demo
import { TachiClient, buildDeployTx, buildCallTx, signEVMTx, evmTxHash, maxGasFeeSats, evmAddressFromPubKey } from '@tachibtc/tachi-sdk-ts';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeAbiParameters, parseAbiParameters, concatHex, encodeFunctionData, parseAbi, keccak256, toHex, toFunctionSelector } from 'viem';
import fs from 'fs';
const mode = process.argv[2];
if (!['deploy', 'demo'].includes(mode)) { console.error('usage: tachi-v2.mjs deploy|demo'); process.exit(2); }
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const priv = Buffer.from(keys.agent.privateKey.slice(2), 'hex');
const pubKey = Buffer.from(schnorr.getPublicKey(priv)).toString('hex');
const signer = (h) => schnorr.sign(h, priv);
const client = new TachiClient({ baseUrl: 'https://rpc-signet.tachibtc.com' });
const me = evmAddressFromPubKey(pubKey);
const OUT = new URL('../deployments-v2.json', import.meta.url);
const rec = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { note: 'Guard v2 (experimental, parallel). v1 in deployments.json is the main evidence and is untouched.' };
const POLICY_HASH = keccak256(fs.readFileSync(new URL('../specs/policy.json', import.meta.url)));
const art = (n) => JSON.parse(fs.readFileSync(new URL(`../artifacts/contracts/${n}.sol/${n}.json`, import.meta.url), 'utf8'));
const save = () => fs.writeFileSync(OUT, JSON.stringify(rec, null, 2));

async function sendTx(buildArgsFn, label) {
  const vtx = (await client.getAddressVtxos(pubKey)).vtxos.filter((x) => !x.spent && !x.locked).sort((a, b) => Number(BigInt(b.amount) - BigInt(a.amount)))[0];
  if (!vtx) throw new Error('no spendable VTXOs');
  const nonce = BigInt(await client.getEvmNonce(pubKey));
  const { initCode, to, data, gasLimit } = await buildArgsFn();
  const common = { inputs: [vtx.id], pubKey, nonce, gasLimit, gasPrice: 1n };
  const mk = (amt) => initCode ? buildDeployTx({ ...common, outputs: [{ owner: pubKey, amount: amt }], initCode }) : buildCallTx({ ...common, outputs: [{ owner: pubKey, amount: amt }], to, data });
  const fee = BigInt(maxGasFeeSats(mk(1n)));
  if (BigInt(vtx.amount) <= fee + 1n) throw new Error('largest VTXO too small for fee');
  const signed = await signEVMTx(mk(BigInt(vtx.amount) - fee - 1n), signer);
  await client.sendEvmTx(signed);
  const hash = '0x' + (await evmTxHash(signed)).replace(/^0x/, '');
  let r = null; for (let i = 0; i < 10 && !r; i++) { await new Promise((x) => setTimeout(x, 5000)); try { r = await client.getEvmReceipt(hash); } catch {} }
  console.log(label, hash, 'status', r?.status, 'gas', r?.gas_used, 'fee', r?.fee_sats, r?.contract_address ? 'contract ' + r.contract_address : '', r?.error ? 'ERR ' + r.error : '');
  return { hash, r };
}

if (mode === 'deploy') {
  if (rec.guard) throw new Error('v2 already deployed: ' + rec.guard);
  const SEL = toFunctionSelector('rebalance(uint256,bool)');
  if (!rec.vault) { const v = await sendTx(async () => ({ initCode: concatHex([art('MockVault').bytecode, encodeAbiParameters(parseAbiParameters('uint256, uint256'), [5000000n, 5000000n])]).slice(2), gasLimit: 700000n }), 'V2-VAULT-DEPLOY');
  rec.vault = v.r.contract_address; rec.deployTxs = { 'V2-VAULT-DEPLOY': { hash: v.hash, status: v.r.status } }; save(); }
  const g = await sendTx(async () => ({ initCode: concatHex([art('PolicyGuardV2').bytecode, encodeAbiParameters(parseAbiParameters('address, address, bytes32, uint256, uint256, uint256, address, bytes4, uint8, uint16'),
    [keys.admin.address, keys.agent.address, POLICY_HASH, 1000000n, 2500000n, 70n, rec.vault, SEL, 0, 68])]).slice(2), gasLimit: 1000000n }), 'V2-GUARD-DEPLOY');
  rec.guard = g.r.contract_address; rec.deployTxs['V2-GUARD-DEPLOY'] = { hash: g.hash, status: g.r.status }; save();
  const sg = await sendTx(async () => { const data = encodeFunctionData({ abi: parseAbi(['function setGuard(address)']), functionName: 'setGuard', args: [rec.guard] }); const sim = await client.evmCall({ from: me, to: rec.vault, data: data.slice(2) }); return { to: rec.vault, data: data.slice(2), gasLimit: BigInt(Math.ceil(Number(sim.gas_used) * 1.3)) }; }, 'V2-VAULT-SETGUARD');
  rec.deployTxs['V2-VAULT-SETGUARD'] = { hash: sg.hash, status: sg.r.status }; rec.policyHash = POLICY_HASH; rec.guardCodeHash = keccak256(('0x' + ((await client.getEvmCode(rec.guard)).code ?? await client.getEvmCode(rec.guard)).replace(/^0x/, ''))); save();
  console.log(JSON.stringify(rec, null, 2));
} else {
  const abi = parseAbi(['function execute(address,bytes,uint256,uint256,bytes32,uint256) returns (bytes32)', 'function rebalance(uint256,bool)']);
  const reasoningHash = keccak256(toHex('scripted guard-v2 demo'));
  const run = async (label, inner, declared, risk, expectOk) => {
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
    const data = encodeFunctionData({ abi, functionName: 'execute', args: [rec.vault, encodeFunctionData({ abi, functionName: 'rebalance', args: [BigInt(inner), true] }), BigInt(declared), BigInt(risk), reasoningHash, deadline] });
    let gasLimit = 300000n;
    if (expectOk) { const est = await client.evmCall({ from: me, to: rec.guard, data: data.slice(2) }); gasLimit = BigInt(Math.ceil(Number(est.gas_used) * 1.3)); }
    const t = await sendTx(async () => ({ to: rec.guard, data: data.slice(2), gasLimit }), label);
    rec.demoTxs = rec.demoTxs || {}; rec.demoTxs[label] = { hash: t.hash, status: t.r?.status, inner, declared }; save();
    if ((t.r?.status === 1) !== expectOk) throw new Error(label + ' did not behave as expected');
  };
  await run('V2-ALLOW', 100000, 100000, 25, true);
  await run('V2-DENY-AMOUNT-BINDING', 900000, 100000, 25, false);
  console.log(JSON.stringify(rec.demoTxs, null, 2));
}
