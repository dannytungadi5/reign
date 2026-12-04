// PolicyChanged events of the Hedera guard (mirror node). The constructor emits one; any later one means setPolicy was used after deployment.
import { ethers } from 'ethers';
const iface = new ethers.Interface(['event PolicyChanged(bytes32 oldHash, bytes32 newHash)', 'event Paused(bool paused)']);
export async function policyEvents(guard, mirror = 'https://testnet.mirrornode.hedera.com') {
  let url = `${mirror}/api/v1/contracts/${guard}/results/logs?order=asc&limit=100`; const out = [];
  while (url) {
    let j; for (let a = 0; a < 3; a++) { const r = await fetch(url, { signal: AbortSignal.timeout(20000) }); if (r.ok) { j = await r.json(); break; } if (a === 2) throw new Error('mirror node http ' + r.status); await new Promise((x) => setTimeout(x, 1500 * (a + 1))); }
    for (const l of j.logs || []) { try { const p = iface.parseLog({ topics: l.topics, data: l.data }); if (p) out.push({ ts: l.timestamp, name: p.name, args: p.args.map(String) }); } catch {} }
    url = j.links?.next ? mirror + j.links.next : null;
  }
  return out;
}
// Pure: evaluate the events against the local policy hash.
export function judge(events, localHash) {
  const changes = events.filter((e) => e.name === 'PolicyChanged');
  const last = changes.length ? changes[changes.length - 1].args[1].toLowerCase() : null;
  if (changes.length === 0) return { ok: false, reason: 'policy-events-missing' }; // the constructor always emits one; zero means the log is incomplete
  if (changes.length > 1) return { ok: false, reason: 'policy-changed-after-deploy' };
  if (last && last !== localHash.toLowerCase()) return { ok: false, reason: 'policy-event-hash-differs-from-file' };
  return { ok: true, changes: changes.length };
}
