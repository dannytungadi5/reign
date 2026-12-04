// HCS hash chain. prevHash = sha256 of the RAW bytes of the previous message as served by the mirror node (never re-serialized).
import { createHash } from 'crypto';
import { Client, PrivateKey, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
const sha = (b) => '0x' + createHash('sha256').update(b).digest('hex');
export async function readTopic(topic) {
  const out = []; let url = `${MIRROR}/topics/${topic}/messages?limit=100&order=asc`;
  while (url) { const r = await fetch(url, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw new Error('mirror node http ' + r.status); const j = await r.json(); for (const m of j.messages || []) out.push({ seq: m.sequence_number, raw: Buffer.from(m.message, 'base64'), ts: m.consensus_timestamp }); url = j.links?.next ? 'https://testnet.mirrornode.hedera.com' + j.links.next : null; }
  if (!out.length) throw new Error('mirror node returned no messages (treated as not checked, not as an empty log)');
  return out;
}
// Verify chain from raw bytes. Message 1 is the genesis (no prevHash); every later message must carry sha256(previous raw bytes).
export function verifyChain(msgs) {
  if (!msgs.length) return { ok: false, brokenAt: 0, length: 0 };
  let g0 = null; try { g0 = JSON.parse(msgs[0].raw.toString()); } catch {}
  if (!g0 || g0.t !== 'genesis') return { ok: false, brokenAt: msgs[0].seq, length: msgs.length };
  for (let i = 1; i < msgs.length; i++) {
    if (Number(msgs[i].seq) !== Number(msgs[i - 1].seq) + 1) return { ok: false, brokenAt: msgs[i].seq, length: msgs.length, reason: 'sequence gap' };
    let o; try { o = JSON.parse(msgs[i].raw.toString()); } catch { return { ok: false, brokenAt: msgs[i].seq, length: msgs.length, reason: 'not json' }; }
    if (o.prevHash !== sha(msgs[i - 1].raw)) return { ok: false, brokenAt: msgs[i].seq, length: msgs.length };
  }
  return { ok: true, length: msgs.length };
}
// Genesis = message 1, read directly (not the first element of a paged list).
export async function readMessage(topic, seq) {
  const r = await fetch(`${MIRROR}/topics/${topic}/messages/${seq}`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('mirror node http ' + r.status);
  const m = await r.json(); return { seq: m.sequence_number, raw: Buffer.from(m.message, 'base64'), ts: m.consensus_timestamp };
}
// Last message only (limit=1, newest first): cheap, no full paging.
export async function readLast(topic) {
  const r = await fetch(`${MIRROR}/topics/${topic}/messages?limit=1&order=desc`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('mirror node http ' + r.status);
  const m = (await r.json()).messages?.[0]; return m ? { seq: m.sequence_number, raw: Buffer.from(m.message, 'base64'), ts: m.consensus_timestamp } : null;
}
let lock = Promise.resolve();
export function logToHCS({ topic, accountId, agentKeyHex }, body) {
  const run = async () => {
    let prev = null;
    for (let i = 0; i < 5 && !prev; i++) { prev = await readLast(topic).catch(() => null); if (!prev) await new Promise((r) => setTimeout(r, 2000)); }
    if (!prev) throw new Error('HCS topic has no messages (no genesis); refusing to write');
    let msg = JSON.stringify({ ...body, prevHash: sha(prev.raw) });
    // One HCS message must stay a single chunk (the prevHash chain assumes one mirror message per write): shorten free text if needed, else refuse.
    if (Buffer.byteLength(msg) > 1000 && body.event !== 'reasoning-record') { const cut = (v) => (typeof v === 'string' && v.length > 80 ? v.slice(0, 80) + '...' : v); msg = JSON.stringify({ ...body, reason: cut(body.reason), reasoning: cut(body.reasoning), ...(body.gate ? { gate: { ...body.gate, reason: cut(body.gate.reason), limitDiffs: Array.isArray(body.gate.limitDiffs) ? body.gate.limitDiffs.slice(0, 4) : body.gate.limitDiffs } } : {}), prevHash: sha(prev.raw) }); }
    if (Buffer.byteLength(msg) > 1024) throw new Error('HCS message would exceed one 1 KB chunk (' + Buffer.byteLength(msg) + ' bytes); refusing so the hash chain stays single-chunk');
    const key = PrivateKey.fromStringECDSA(agentKeyHex.replace(/^0x/, ''));
    const client = Client.forTestnet().setOperator(accountId, key);
    let tx, rc;
    try { tx = await new TopicMessageSubmitTransaction().setTopicId(topic).setMessage(msg).execute(client); rc = await tx.getReceipt(client); } finally { client.close(); }
    // wait for mirror visibility so the next write reads the right prev
    let seen = false;
    for (let i = 0; i < 20 && !seen; i++) { const m = await readLast(topic).catch(() => null); if (m && m.seq >= Number(rc.topicSequenceNumber)) seen = true; else await new Promise((r) => setTimeout(r, 1500)); }
    if (!seen) throw new Error('mirror node has not shown HCS message ' + rc.topicSequenceNumber + ' after 30s; stopping so the next write cannot break prevHash');
    return { seq: Number(rc.topicSequenceNumber), tx: tx.transactionId.toString() };
  };
  const p = lock.then(run); lock = p.catch(() => {}); return p;
}
