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
test('LLM model string from a third party is sanitized and capped before it reaches the HCS log', async () => {
  const { decide } = await import('../agent/src/decide.mjs');
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ model: '<img src=x onerror=alert(1)>' + 'A'.repeat(500), choices: [{ message: { content: '{"toB":true,"amount":10,"reasoning":"x"}' } }] }) });
  try {
    const d = await decide({ score: 30 }, { maxPerAction: 100, maxPerDay: 1000, riskThreshold: 60 }, { A: '100', B: '100' });
    assert.ok(d.model.length <= 66); assert.doesNotMatch(d.model, /[<>"' =()]/);
  } finally { globalThis.fetch = real; }
});
test('a 5 KB multibyte model reply is capped by bytes before hashing and fits one HCS chunk', async () => {
  const { decide, capBytes } = await import('../agent/src/decide.mjs');
  assert.ok(Buffer.byteLength(capBytes('é'.repeat(5000), 400)) <= 400);
  assert.ok(Buffer.byteLength(capBytes('日本'.repeat(3000), 400)) <= 400);
  assert.equal(capBytes('short', 400), 'short');
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ model: 'm', choices: [{ message: { content: JSON.stringify({ toB: true, amount: 10, reasoning: '日'.repeat(5000) }) } }] }) });
  try { const d = await decide({ score: 30 }, { maxPerAction: 100, maxPerDay: 1000, riskThreshold: 60 }, { A: '100', B: '100' }); assert.ok(Buffer.byteLength(d.reasoning) <= 400); } finally { globalThis.fetch = real; }
});
