// Usage: KEYS=... node agent/run.mjs [--force-send] [--loop minutes]
import fs from 'fs';
import { acquire, release, LOCK } from './src/lock.mjs';
import { runCycle } from './src/cycle.mjs';
const keys = JSON.parse(fs.readFileSync(process.env.KEYS, 'utf8'));
const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url), 'utf8'));
const pol = JSON.parse(fs.readFileSync(new URL('../specs/policy.json', import.meta.url), 'utf8'));
const policy = { maxPerAction: pol.limits.maxPerActionUnits, maxPerDay: pol.limits.maxPerDayUnits, riskThreshold: pol.limits.riskThreshold };
const force = process.argv.includes('--force-send');
const li = process.argv.indexOf('--loop');
// One cycle at a time (owner-checked lock, see agent/src/lock.mjs).
const once = async () => { const t = acquire(); if (!t) { console.error('another cycle is running (lock ' + LOCK + '); skipping'); return; } try { await onceInner(); } finally { release(t); } };
const onceInner = async () => { const r = await runCycle({ dep, keys, policy, forceSend: force }); console.log(JSON.stringify(r, (k, v) => (typeof v === 'bigint' ? v.toString() : v))); };
if (li > 0) { const m = Number(process.argv[li + 1] || 30); for (;;) { try { await once(); } catch (e) { console.error('cycle error', e.message); } await new Promise((r) => setTimeout(r, m * 60000)); } } else { try { await once(); } catch (e) { console.error('cycle failed (nothing could be logged to HCS?):', String(e.message).slice(0, 160)); process.exitCode = 1; } }
