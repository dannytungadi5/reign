import test from 'node:test';
import assert from 'node:assert/strict';
import { revertedOrUnproven } from '../agent/src/ensfleet.mjs';
test('EAC proof: only the exact denial selector counts as blocked', () => {
  assert.equal(revertedOrUnproven({ walk: (f) => (f({ name: 'ContractFunctionRevertedError' }) ? { name: 'ContractFunctionRevertedError', raw: '0x4b27a133' + '00'.repeat(64) } : null), message: 'x' }), true);
  assert.notEqual(revertedOrUnproven({ message: 'execution reverted: AccessControl' }), true); // a generic revert text is not proof any more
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
test('capped multibyte text hashes to the same value as the text that is logged', async () => {
  const { capBytes } = await import('../agent/src/decide.mjs');
  const { createHash } = await import('crypto');
  const t = capBytes('日本語の理由'.repeat(200), 400);
  assert.ok(Buffer.byteLength(t) <= 400 && !t.includes('\uFFFD'));
  const logged = JSON.parse(JSON.stringify({ reasoning: t })).reasoning; // what HCS carries
  assert.equal(createHash('sha256').update(logged).digest('hex'), createHash('sha256').update(t).digest('hex'));
});
test('hash chain stays intact across a minimal (truncated) refusal record', async () => {
  const { verifyChain } = await import('../agent/src/hcs.mjs');
  const { createHash } = await import('crypto');
  const h = (b) => '0x' + createHash('sha256').update(b).digest('hex');
  const mk = (seq, o, prev) => ({ seq, raw: Buffer.from(JSON.stringify(prev ? { ...o, prevHash: h(prev.raw) } : o)) });
  const m1 = mk(1, { t: 'genesis' }), m2 = mk(2, { event: 'gate-refusal', class: 'availability', reason: 'x', truncated: true }, m1), m3 = mk(3, { event: 'attestation' }, m2);
  assert.equal(verifyChain([m1, m2, m3]).ok, true);
  assert.equal(verifyChain([m1, { ...m2, raw: Buffer.from('{"event":"tampered","prevHash":"' + h(m1.raw) + '"}') }, m3]).ok, false);
});
test('verify.mjs declares summary before its first use (no TDZ in the EAC block)', async () => {
  const fs = await import('fs'); const src = fs.readFileSync(new URL('../scripts/verify.mjs', import.meta.url), 'utf8');
  assert.ok(src.indexOf('let summary') < src.indexOf('summary.bad'));
});
test('checkAnalyst rejects a signed score about different data', async () => {
  const { ethers } = await import('ethers');
  const { checkAnalyst } = await import('../agent/src/analyst.mjs');
  const w = ethers.Wallet.createRandom();
  const payload = JSON.stringify({ v: 1, score: 40, components: { vol: 1, liq: 1, mom: 1 }, dataAt: 'T1' });
  const att = { payload, signature: await w.signMessage(payload), score: 40, components: { vol: 1, liq: 1, mom: 1 } };
  assert.equal((await checkAnalyst({ att, execRisk: { score: 41 }, ensAddress: w.address, dataAt: 'T1' })).ok, true);
  assert.match((await checkAnalyst({ att, execRisk: { score: 41 }, ensAddress: w.address, dataAt: 'T2' })).reason, /^analyst-data-mismatch/);
});
test('EAC proof only accepts the exact denial selector; any other failure stays unproven', async () => {
  const { revertedOrUnproven, EAC_DENIED_SELECTOR } = await import('../agent/src/ensfleet.mjs');
  const mk = (raw) => ({ walk: (f) => (f({ name: 'ContractFunctionRevertedError' }) ? { name: 'ContractFunctionRevertedError', raw } : null), message: 'x' });
  assert.equal(revertedOrUnproven(mk(EAC_DENIED_SELECTOR + '00'.repeat(64))), true);
  assert.match(String(revertedOrUnproven(mk('0xdeadbeef'))), /^unproven/);
  assert.match(String(revertedOrUnproven({ walk: () => null, message: 'HTTP request failed: timeout' })), /^unproven/);
  assert.match(String(revertedOrUnproven(new Error('execution reverted'))), /^unproven/);
});
test('dashboard esc() neutralises markup (extracted from index.html, run in isolation)', async () => {
  const fs = await import('fs'); const vm = await import('vm');
  const html = fs.readFileSync(new URL('../dashboard/index.html', import.meta.url), 'utf8');
  const m = html.match(/^const esc = (.+);$/m);
  assert.ok(m, 'esc() definition not found at module scope');
  const esc = vm.runInNewContext('(' + m[1] + ')');
  const out = esc('<img src=x onerror=alert(1)>"\'&');
  assert.ok(!/[<>"']/.test(out), 'unescaped characters left: ' + out);
  assert.match(out, /&lt;img/);
});
test('tachi-cycle marks the result as logged only after the write succeeds', async () => {
  const fs = await import('fs'); const src = fs.readFileSync(new URL('../scripts/tachi-cycle.mjs', import.meta.url), 'utf8');
  const w = src.indexOf('post = await logToHCS(ctx, resRec)'), f = src.indexOf('resultLogged = true', w);
  assert.ok(w > 0 && f > w && src.indexOf('resultLogged = true') === f, 'resultLogged must not be set before the result write');
});
