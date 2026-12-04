// Unit tests (offline) for the RPC quorum and the policy-event judge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, askAll } from '../agent/src/quorum.mjs';
import { judge } from '../agent/src/policywatch.mjs';
const H = '0x' + 'ab'.repeat(32);
test('both agree: ok, not degraded', () => assert.deepEqual(reconcile([H, H.toUpperCase().replace('0X', '0x')]), { ok: true, value: H, degraded: false }));
test('one path fails: still ok, degraded', () => assert.deepEqual(reconcile([null, H]), { ok: true, value: H, degraded: true }));
test('paths disagree: refuse', () => assert.equal(reconcile([H, '0x' + 'cd'.repeat(32)]).reason, 'disagree'));
test('no answer: unreadable', () => assert.equal(reconcile([null, null]).reason, 'unreadable'));
test('a hung path times out instead of deadlocking', async () => {
  const t = Date.now();
  const r = await askAll([() => new Promise(() => {}), async () => H], 300);
  assert.deepEqual(r, [null, H]); assert.ok(Date.now() - t < 2000);
});
test('policy watch: only the constructor event is fine', () => assert.equal(judge([{ name: 'PolicyChanged', args: ['0x0', H] }], H).ok, true));
test('policy watch: a second PolicyChanged alerts', () => assert.equal(judge([{ name: 'PolicyChanged', args: ['0x0', H] }, { name: 'PolicyChanged', args: [H, H] }], H).reason, 'policy-changed-after-deploy'));
test('policy watch: event hash differs from file alerts', () => assert.equal(judge([{ name: 'PolicyChanged', args: ['0x0', H] }], '0x' + 'cd'.repeat(32)).reason, 'policy-event-hash-differs-from-file'));
test('policy watch: zero PolicyChanged events is ok but degraded', () => { const r = judge([], H); assert.equal(r.ok, true); assert.equal(r.degraded, 'policy-events-empty'); });
