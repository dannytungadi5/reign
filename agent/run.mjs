// Usage: KEYS=... node agent/run.mjs [--force-send] [--loop minutes]
import fs from 'fs';
import { runCycle } from './src/cycle.mjs';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url), 'utf8'));
const pol = JSON.parse(fs.readFileSync(new URL('../specs/policy.json', import.meta.url), 'utf8'));
const policy = { maxPerAction: pol.limits.maxPerActionUnits, maxPerDay: pol.limits.maxPerDayUnits, riskThreshold: pol.limits.riskThreshold };
const force = process.argv.includes('--force-send');
const li = process.argv.indexOf('--loop');
// One cycle at a time: HCS prevHash linking breaks if two processes write concurrently. Lock is a file with a 15 min expiry.
const LOCK = process.env.REIGN_LOCK || '/tmp/reign-cycle.lock';
function lock() { try { if (fs.existsSync(LOCK) && Date.now() - fs.statSync(LOCK).mtimeMs > 15 * 60 * 1000) fs.unlinkSync(LOCK); fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); return true; } catch { return false; } }
const unlock = () => { try { fs.unlinkSync(LOCK); } catch {} };
const once = async () => { if (!lock()) { console.error('another cycle is running (lock ' + LOCK + '); skipping'); return; } try { await onceInner(); } finally { unlock(); } };
const onceInner = async () => { const r = await runCycle({ dep, keys, policy, forceSend: force }); console.log(JSON.stringify(r, (k, v) => (typeof v === 'bigint' ? v.toString() : v))); };
if (li > 0) { const m = Number(process.argv[li + 1] || 30); for (;;) { try { await once(); } catch (e) { console.error('cycle error', e.message); } await new Promise((r) => setTimeout(r, m * 60000)); } } else await once();
