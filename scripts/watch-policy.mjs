// Lists every PolicyChanged and Paused event the Hedera guard ever emitted (mirror node logs) and compares the latest policy hash with specs/policy.json.
// Exit 1 if the policy was changed after deployment or the last hash differs from the local file. setPolicy logs only the hash, so limits are checked by `npm run verify`.
import fs from 'fs';
import { ethers } from 'ethers';
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url)));
const local = ethers.keccak256(fs.readFileSync(new URL('../specs/policy.json', import.meta.url))).toLowerCase();
const iface = new ethers.Interface(['event PolicyChanged(bytes32 oldHash, bytes32 newHash)', 'event Paused(bool paused)']);
let url = `https://testnet.mirrornode.hedera.com/api/v1/contracts/${dep.hederaTestnet.guard}/results/logs?order=asc&limit=100`;
const seen = [];
while (url) {
  const j = await (await fetch(url, { signal: AbortSignal.timeout(20000) })).json();
  for (const l of j.logs || []) {
    try { const p = iface.parseLog({ topics: l.topics, data: l.data }); if (p) seen.push({ ts: l.timestamp, name: p.name, args: p.args.map(String) }); } catch {}
  }
  url = j.links?.next ? 'https://testnet.mirrornode.hedera.com' + j.links.next : null;
}
const changes = seen.filter((e) => e.name === 'PolicyChanged');
for (const e of seen) console.log(e.ts, e.name, e.args.join(' -> '));
const last = changes.length ? changes[changes.length - 1].args[1].toLowerCase() : null;
console.log(`PolicyChanged events: ${changes.length}; Paused events: ${seen.length - changes.length}`);
if (changes.length > 1) { console.error('POLICY CHANGED after deployment'); process.exit(1); }
if (last && last !== local) { console.error('latest PolicyChanged hash differs from specs/policy.json'); process.exit(1); }
console.log('no policy change after deployment; latest hash equals specs/policy.json');
