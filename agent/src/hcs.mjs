// HCS hash chain. prevHash = sha256 of the RAW bytes of the previous message as served by the mirror node (never re-serialized).
import { createHash } from 'crypto';
import { Client, PrivateKey, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const sha = (b) => '0x' + createHash('sha256').update(b).digest('hex');
export async function readTopic(topic) {
  const out = []; let url = `${MIRROR}/topics/${topic}/messages?limit=100&order=asc`;
  while (url) { const j = await fetch(url).then((r) => r.json()); for (const m of j.messages || []) out.push({ seq: m.sequence_number, raw: Buffer.from(m.message, 'base64'), ts: m.consensus_timestamp }); url = j.links?.next ? 'https://testnet.mirrornode.hedera.com' + j.links.next : null; }
  return out;
}
// Verify chain from raw bytes. Message 1 is the genesis (no prevHash); every later message must carry sha256(previous raw bytes).
export function verifyChain(msgs) {
  for (let i = 1; i < msgs.length; i++) {
    const o = JSON.parse(msgs[i].raw.toString());
    if (o.prevHash !== sha(msgs[i - 1].raw)) return { ok: false, brokenAt: msgs[i].seq, length: msgs.length };
  }
  return { ok: true, length: msgs.length };
}
let lock = Promise.resolve();
export function logToHCS({ topic, accountId, agentKeyHex }, body) {
  const run = async () => {
    let prev = null;
    for (let i = 0; i < 5 && !prev; i++) { const m = await readTopic(topic); if (m.length) prev = m[m.length - 1]; else await new Promise((r) => setTimeout(r, 2000)); }
    const msg = JSON.stringify({ prevHash: sha(prev.raw), ...body });
    const key = PrivateKey.fromStringECDSA(agentKeyHex.replace(/^0x/, ''));
    const client = Client.forTestnet().setOperator(accountId, key);
    const tx = await new TopicMessageSubmitTransaction().setTopicId(topic).setMessage(msg).execute(client);
    const rc = await tx.getReceipt(client); client.close();
    // wait for mirror visibility so the next write reads the right prev
    for (let i = 0; i < 8; i++) { const m = await readTopic(topic); if (m.length >= Number(rc.topicSequenceNumber)) break; await new Promise((r) => setTimeout(r, 1500)); }
    return { seq: Number(rc.topicSequenceNumber), tx: tx.transactionId.toString() };
  };
  const p = lock.then(run); lock = p.catch(() => {}); return p;
}
