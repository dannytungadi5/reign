// Lists every PolicyChanged and Paused event of the Hedera guard (mirror node) and fails (exit 1) if the policy was changed after deployment.
// The agent runs the same check inside its gate on every cycle (agent/src/ens.mjs) and refuses; this script is the manual view.
import fs from 'fs';
import { ethers } from 'ethers';
import { policyEvents, judge } from '../agent/src/policywatch.mjs';
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url)));
const local = ethers.keccak256(fs.readFileSync(new URL('../specs/policy.json', import.meta.url))).toLowerCase();
const ev = await policyEvents(dep.hederaTestnet.guard);
for (const e of ev) console.log(e.ts, e.name, e.args.join(' -> '));
const j = judge(ev, local);
console.log(`PolicyChanged events: ${j.changes ?? ev.filter((e) => e.name === 'PolicyChanged').length}`);
if (!j.ok) { console.error('ALERT: ' + j.reason); process.exit(1); }
console.log('no policy change after deployment; latest hash equals specs/policy.json');
