import test from 'node:test';
import assert from 'node:assert/strict';
import { revertedOrUnproven } from '../agent/src/ensfleet.mjs';
test('EAC proof: a contract revert counts as blocked', () => {
  assert.equal(revertedOrUnproven({ walk: (f) => (f({ name: 'ContractFunctionRevertedError' }) ? { name: 'ContractFunctionRevertedError' } : null), message: 'x' }), true);
  assert.equal(revertedOrUnproven({ message: 'execution reverted: AccessControl' }), true);
});
test('EAC proof: a network failure is unproven, never a pass', () => {
  assert.equal(revertedOrUnproven({ message: 'HTTP request failed. fetch failed' }), 'unproven');
  assert.equal(revertedOrUnproven(new Error('timeout')), 'unproven');
});
test('stale ENS cache is off by default in the gate source', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../agent/src/ens.mjs', import.meta.url), 'utf8');
  assert.match(src, /ALLOW_STALE_ENS === '1' && lastGood/);
});
