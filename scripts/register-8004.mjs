// Register Reign in the ERC-8004 Identity Registry on Ethereum Sepolia (testnet). Usage: KEYS=... node scripts/register-8004.mjs
import { createPublicClient, createWalletClient, http, parseAbi, decodeEventLog } from 'viem';
import { sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import fs from 'fs';
const REG = '0x8004A818BFB912233c491871b3d84c89A494BD9e';
const URI = 'https://dannytungadi5.github.io/reign/dashboard/agent-registration.json';
const k = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8')); const acct = privateKeyToAccount(k.agent.privateKey);
const pub = createPublicClient({ chain: sepolia, transport: http('https://ethereum-sepolia-rpc.publicnode.com') });
const wal = createWalletClient({ account: acct, chain: sepolia, transport: http('https://ethereum-sepolia-rpc.publicnode.com') });
const abi = parseAbi(['function register(string agentURI) returns (uint256)', 'function tokenURI(uint256) view returns (string)', 'function ownerOf(uint256) view returns (address)', 'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)']);
const hash = await wal.writeContract({ address: REG, abi, functionName: 'register', args: [URI] });
const rc = await pub.waitForTransactionReceipt({ hash });
let id = null; for (const l of rc.logs) { try { const e = decodeEventLog({ abi, data: l.data, topics: l.topics }); if (e.eventName === 'Transfer') id = e.args.tokenId; } catch {} }
console.log('tx', hash, 'status', rc.status, 'agentId', id?.toString());
console.log('owner', await pub.readContract({ address: REG, abi, functionName: 'ownerOf', args: [id] }), 'tokenURI', await pub.readContract({ address: REG, abi, functionName: 'tokenURI', args: [id] }));
