// Live failover test (needs network): runs the real ENS/mandate gate in a child process with one Sepolia RPC dead or hung.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
const GOOD = 'https://ethereum-sepolia-rpc.publicnode.com';
const script = `import {ensGate} from './agent/src/ens.mjs';import fs from 'fs';const dep=JSON.parse(fs.readFileSync('deployments.json'));const r=await ensGate({dep});console.log(JSON.stringify({ok:r.ok,reason:r.reason,degraded:r.degraded||null}));process.exit(0)`;
const run = (rpc) => JSON.parse(execFileSync('node', ['--input-type=module', '-e', script], { env: { ...process.env, SEPOLIA_RPC: rpc }, cwd: new URL('..', import.meta.url).pathname, timeout: 110000 }).toString().trim().split('\n').pop());
test('one RPC refuses connections: gate still passes, degraded', () => { const r = run(`${GOOD},http://127.0.0.1:1`); assert.equal(r.ok, true); assert.equal(r.degraded, 'ens-single-rpc'); });
test('one RPC hangs forever: gate still passes, degraded, no deadlock', async () => {
  const srv = net.createServer(() => {}); await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { const t = Date.now(); const r = await new Promise((res, rej) => { try { res(run(`http://127.0.0.1:${srv.address().port},${GOOD}`)); } catch (e) { rej(e); } }); assert.equal(r.ok, true); assert.equal(r.degraded, 'ens-single-rpc'); assert.ok(Date.now() - t < 100000); } finally { srv.close(); }
});
test('all RPCs dead: gate refuses (fails closed)', () => { const r = run('http://127.0.0.1:1,http://127.0.0.1:2'); assert.equal(r.ok, false); assert.equal(r.reason, 'ens-unreachable'); });
test('both RPCs healthy: not degraded', () => { const r = run(''.concat(GOOD, ',https://sepolia.gateway.tenderly.co')); assert.equal(r.ok, true); assert.equal(r.degraded, null); });
