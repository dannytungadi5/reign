import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'crypto';
import { compareSources } from '../agent/src/ens.mjs';
import { verifyChain } from '../agent/src/hcs.mjs';
import { computeRisk } from '../agent/src/risk.mjs';
import { simulate, ruleDecision } from '../agent/src/decide.mjs';
const H = '0x' + 'ab'.repeat(32);
test('all four sources agree -> match', () => assert.equal(compareSources({ ens: H, hederaGuard: H, tachiGuard: H, hcsGenesis: H }).ok, true));
test('ENS record changed -> mandate-mismatch (agent must refuse)', () => {
  const r = compareSources({ ens: '0x' + 'cd'.repeat(32), hederaGuard: H, tachiGuard: H, hcsGenesis: H });
  assert.equal(r.ok, false); assert.equal(r.reason, 'mandate-mismatch');
});
test('Tachi guard differs -> mismatch', () => assert.equal(compareSources({ ens: H, hederaGuard: H, tachiGuard: '0x' + '00'.repeat(32), hcsGenesis: H }).ok, false));
test('Tachi unreachable -> degraded Hedera-only still matches', () => assert.equal(compareSources({ ens: H, hederaGuard: H, tachiGuard: null, hcsGenesis: H }).ok, true));
test('missing ENS value -> refuse', () => assert.equal(compareSources({ ens: '', hederaGuard: H, tachiGuard: H, hcsGenesis: H }).ok, false));
const sha = (b) => '0x' + createHash('sha256').update(b).digest('hex');
test('hash chain verifies and detects tampering', () => {
  const g = Buffer.from('{"t":"genesis"}'), m1 = Buffer.from(JSON.stringify({ prevHash: sha(g), a: 1 })), m2 = Buffer.from(JSON.stringify({ prevHash: sha(m1), a: 2 }));
  const msgs = [g, m1, m2].map((raw, i) => ({ seq: i + 1, raw }));
  assert.equal(verifyChain(msgs).ok, true);
  msgs[1] = { seq: 2, raw: Buffer.from(JSON.stringify({ prevHash: sha(g), a: 999 })) };
  assert.deepEqual(verifyChain(msgs), { ok: false, brokenAt: 3, length: 3 });
});
test('simulate: risk at threshold is denied', () => assert.deepEqual(simulate({ amount: 1 }, { score: 70 }, { maxPerAction: 10, maxPerDay: 20, riskThreshold: 70 }, null, 0), { result: 'deny', rule: 'risk' }));
test('simulate: over per-action cap denied; within policy allowed', () => {
  const pol = { maxPerAction: 10, maxPerDay: 20, riskThreshold: 70 };
  assert.equal(simulate({ amount: 11 }, { score: 10 }, pol, null, 0).rule, 'limit');
  assert.equal(simulate({ amount: 5 }, { score: 10 }, pol, null, 0).result, 'allow');
});
test('risk score is deterministic and within 0-100', () => {
  const prices = Array.from({ length: 31 }, (_, i) => 0.06 + 0.001 * Math.sin(i)), volumes = Array.from({ length: 31 }, () => 1e8);
  const a = computeRisk({ prices, volumes }), b = computeRisk({ prices, volumes });
  assert.deepEqual(a, b); assert.ok(a.score >= 0 && a.score <= 100);
});
import fs from 'fs';
import { ethers } from 'ethers';
import { limitDiffs, localPolicy } from '../agent/src/ens.mjs';
test('local policy.json hash differs from the deployed hash -> mismatch (fifth source)', () => {
  const r = compareSources({ ens: H, hederaGuard: H, tachiGuard: H, hcsGenesis: H, local: '0x' + '00'.repeat(32) });
  assert.equal(r.ok, false); assert.equal(r.reason, 'mandate-mismatch');
});
test('local policy.json hash equals the hash recorded in deployments.json (file vs deployment)', () => {
  const dep = JSON.parse(fs.readFileSync(new URL('../deployments.json', import.meta.url)));
  const bytes = fs.readFileSync(new URL('../specs/policy.json', import.meta.url));
  assert.equal(ethers.keccak256(bytes).toLowerCase(), dep.policyHash.toLowerCase());
  assert.equal(localPolicy().hash, dep.policyHash.toLowerCase());
});
test('guard limits changed with the same hash are detected', () => {
  const exp = { maxPerAction: 10n, maxPerDay: 20n, riskThreshold: 70n };
  assert.deepEqual(limitDiffs({ maxPerAction: 10n, maxPerDay: 20n, riskThreshold: 70n }, exp), []);
  assert.deepEqual(limitDiffs({ maxPerAction: 11n, maxPerDay: 20n, riskThreshold: 99n }, exp), ['maxPerAction', 'riskThreshold']);
});
test('chain must start with a genesis message and be non-empty', () => {
  assert.equal(verifyChain([]).ok, false);
  assert.equal(verifyChain([{ seq: 1, raw: Buffer.from('{"t":"attestation"}') }]).ok, false);
});
test('risk: fewer than 20 prices throws instead of NaN', () => assert.throws(() => computeRisk({ prices: [1, 2, 3, 4, 5, 6, 7], volumes: [1, 1, 1, 1, 1, 1, 1] }), /insufficient-data/));
test('rule fallback: amount is clamped to the source leg balance', () => { const d = ruleDecision({ score: 10 }, { maxPerAction: 1000000 }, { A: '500', B: '9000000' }); assert.equal(d.toB, true); assert.equal(d.amount, 500); });

import { classify } from '../agent/src/classify.mjs';
test('classify: availability and RPC disagreement never read as tamper; a real mismatch does', () => {
  for (const r of ['gate-error: x', 'ens-unreachable', 'missing-source', 'recheck-failed: boom', 'tachi-required-but-unreachable']) assert.deepEqual(classify(r), { event: 'gate-refusal', class: 'availability' });
  for (const r of ['ens-rpc-disagree', 'hedera-rpc-disagree']) assert.deepEqual(classify(r), { event: 'gate-refusal', class: 'inconsistent' });
  for (const r of ['mismatch', 'limits-mismatch', 'policy-changed-after-deploy']) assert.equal(classify(r).class, 'tamper');
});

import { readTopic } from '../agent/src/hcs.mjs';
test('readTopic follows mirror-node pagination past 100 messages and keeps order', async () => {
  const mk = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => ({ sequence_number: a + i, message: Buffer.from('m' + (a + i)).toString('base64'), consensus_timestamp: '1.' + (a + i) }));
  const orig = globalThis.fetch; let calls = 0;
  globalThis.fetch = async (url) => { calls++; return { ok: true, json: async () => (String(url).includes('page2') ? { messages: mk(101, 130), links: { next: null } } : { messages: mk(1, 100), links: { next: '/api/v1/topics/0.0.1/messages?page2' } }) }; };
  try { const out = await readTopic('0.0.1'); assert.equal(out.length, 130); assert.equal(Number(out[129].seq), 130); assert.equal(calls, 2); } finally { globalThis.fetch = orig; }
});
import { effectiveSpent } from '../agent/src/ens.mjs';
test('spentToday counts as 0 once the guard window (lastReset + 24h) is over, not before', () => {
  assert.equal(effectiveSpent(2500000n, 1000, 1000 + 86400), 2500000n); // exactly at the boundary the guard still counts it (strict >)
  assert.equal(effectiveSpent(2500000n, 1000, 1000 + 86401), 0n);
  assert.equal(effectiveSpent('7', 1000, 1500), 7n);
});
