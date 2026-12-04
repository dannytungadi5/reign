// Send real testnet HBAR into the Hedera vault (payable receive()). Usage: KEYS=... AMOUNT=1 node scripts/deposit-hbar.mjs
import { ethers } from 'ethers';
import fs from 'fs';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const H = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url))).hederaTestnet;
const p = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
const w = new ethers.Wallet(keys.agent.privateKey, p);
const tx = await w.sendTransaction({ to: H.vault, value: ethers.parseEther(process.env.AMOUNT || '1'), gasLimit: 100000 });
const rc = await tx.wait();
console.log('deposit tx', tx.hash, 'status', rc.status, 'vault balance (HBAR)', ethers.formatEther(await p.getBalance(H.vault)));
