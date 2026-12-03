import { createVault } from '@tachibtc/taurus-vault-core';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from '@bitcoinerlab/secp256k1';
import fs from 'fs';
bitcoin.initEccLib(ecc);
const keys = JSON.parse(fs.readFileSync('/tmp/enswork/keys.json','utf8'));
const priv = Buffer.from(keys.agent.privateKey.slice(2),'hex');
const net = bitcoin.networks.testnet; // signet
const FAUCET_TXID = 'bdde1eb26c9c3320aa07ba2a48cb3de4df91824989e2e97c5b25e070f66c37e4';

const vault = await createVault({
  network: 'signet',
  userPubkey: '55a4351fab706fcebb159075be8f730f23f30148809f1f8f4064fe48505dc6c5',
  validators: { endpoint: 'https://rpc-signet.tachibtc.com/tachi_validators' },
});
console.log('vault p2tr:', vault.p2tr.address);

const pub = Buffer.from(ecc.pointFromScalar(priv, true));
const p2wpkh = bitcoin.payments.p2wpkh({ pubkey: pub, network: net });
const psbt = new bitcoin.Psbt({ network: net });
psbt.addInput({
  hash: FAUCET_TXID, index: 0,
  witnessUtxo: { script: Uint8Array.from(p2wpkh.output), value: 500000n },
});
psbt.addOutput({ address: vault.p2tr.address, value: 497500n });
psbt.signInput(0, { publicKey: pub, sign: (h) => Buffer.from(ecc.sign(h, priv)), signSchnorr: (h) => Buffer.from(ecc.signSchnorr(h, priv)) });
psbt.finalizeAllInputs();
const txhex = psbt.extractTransaction().toHex();
console.log('funding tx hex len:', txhex.length);
const r = await fetch('https://rpc-signet.tachibtc.com/', { method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({jsonrpc:'1.0',method:'sendrawtransaction',params:[txhex]}) });
const j = await r.json();
console.log('broadcast result:', JSON.stringify(j));
