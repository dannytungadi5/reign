import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const PORT = 18900 + Math.floor(Math.random() * 500);
let child;
const post = (path, body, headers = {}) => fetch(`http://127.0.0.1:${PORT}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body });

test('start', async () => {
  child = spawn('node', ['mcp-server/src/server.mjs'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/health`); if (r.ok) return; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  assert.fail('server did not start');
});
test('invalid JSON gets 400 and the process survives', async () => {
  const r = await post('/mcp', '{invalid json');
  assert.equal(r.status, 400);
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/health`)).status, 200);
});
test('oversized body gets 413', async () => {
  const r = await post('/mcp', 'x'.repeat(20 * 1024));
  assert.equal(r.status, 413);
});
test('loose path /mcpanything is 404, /mcp is accepted', async () => {
  assert.equal((await post('/mcpanything', '{}')).status, 404);
  assert.notEqual((await post('/mcp', '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')).status, 404);
});
test('dashboard feed escapes model/status fields', () => {
  const h = fs.readFileSync('dashboard/index.html', 'utf8');
  assert.match(h, /\$\{esc\(o\.model\)\}/);
  assert.match(h, /\$\{esc\(o\.status\)\}/);
  assert.doesNotMatch(h, /\$\{o\.(model|status)\}/);
});
test('stop', () => { child.kill(); });
