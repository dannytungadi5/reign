// Reign MCP server (streamable HTTP, stateless, read-only, public chain data). Tools: getPolicy, getDecisionLog, verifyChain, getVault.
import http from 'http';
import fs from 'fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { readTopic, verifyChain } from '../../agent/src/hcs.mjs';
import { ensGate } from '../../agent/src/ens.mjs';
import { ethers } from 'ethers';
const dep = JSON.parse(fs.readFileSync(new URL('../../deployments.json', import.meta.url), 'utf8'));
const policy = JSON.parse(fs.readFileSync(new URL('../../specs/policy.json', import.meta.url), 'utf8'));
const json = (o) => ({ content: [{ type: 'text', text: JSON.stringify(o, null, 2) }] });
// getPolicy runs a multi-RPC gate; cache it briefly so the endpoint cannot be used to hammer the public RPCs.
let gateCache = { at: 0, v: null };
async function cachedGate() {
  if (gateCache.v && Date.now() - gateCache.at < 45000) return gateCache.v;
  const v = await ensGate({ dep }).catch((e) => ({ ok: false, reason: String(e.message) }));
  gateCache = { at: Date.now(), v };
  return v;
}
const MAX_BODY = 16 * 1024;
const hits = new Map(); // ip -> [window start, count]
function limited(ip) {
  const now = Date.now(); const h = hits.get(ip);
  if (!h || now - h[0] > 60000) { hits.set(ip, [now, 1]); if (hits.size > 5000) for (const [k, v] of hits) if (now - v[0] > 60000) hits.delete(k); return false; }
  return ++h[1] > 120;
}
function build() {
  const s = new McpServer({ name: 'reign', version: '1.0.0' });
  s.tool('getPolicy', 'The public mandate: policy hash, limits, guard addresses on both chains, HCS topic, and live ENS verification status (ENS vs guard vs HCS genesis).', {}, async () => {
    const gate = await cachedGate();
    return json({ name: 'reign-agent.eth', gateCheckedAt: new Date(gateCache.at).toISOString(), policyHash: dep.policyHash, policy, guards: { hederaTestnet: dep.hederaTestnet.guard, tachiSignet: dep.tachiSignet.guard }, vaults: { hederaTestnet: dep.hederaTestnet.vault, tachiSignet: dep.tachiSignet.vault }, hcsTopic: dep.hederaTestnet.hcsTopic, ensVerification: { ok: gate.ok, reason: gate.reason, limitDiffs: gate.limitDiffs, stale: gate.stale, degraded: gate.degraded || null, ens: gate.ens, hederaGuard: gate.hederaGuard, tachiGuard: gate.tachiGuard, hcsGenesis: gate.hcsGenesis, localPolicyFile: gate.local } });
  });
  s.tool('getDecisionLog', 'Recent agent decisions read from the HCS audit log (newest last).', { limit: z.number().int().min(1).max(50).default(10), event: z.string().optional() }, async ({ limit, event }) => {
    const m = await readTopic(dep.hederaTestnet.hcsTopic);
    const parsed = m.map((x) => { try { return { seq: x.seq, consensusTs: x.ts, message: JSON.parse(x.raw.toString()) }; } catch { return { seq: x.seq, consensusTs: x.ts, message: null, error: 'unparseable message' }; } });
    return json(parsed.filter((x) => !event || x.message?.event === event || x.message?.t === event).slice(-limit));
  });
  s.tool('getVault', 'Live Hedera vault balances (accounting units A and B, plus the real HBAR held) and guard state (limits, spentToday, paused).', {}, async () => {
    const p = new ethers.JsonRpcProvider('https://testnet.hashio.io/api');
    const v = new ethers.Contract(dep.hederaTestnet.vault, ['function balStrategyA() view returns (uint256)', 'function balStrategyB() view returns (uint256)'], p);
    const g = new ethers.Contract(dep.hederaTestnet.guard, ['function maxPerAction() view returns (uint256)', 'function maxPerDay() view returns (uint256)', 'function riskThreshold() view returns (uint256)', 'function spentToday() view returns (uint256)', 'function lastReset() view returns (uint256)', 'function paused() view returns (bool)'], p);
    const S = (x) => String(x);
    return json({ chain: 'hedera-testnet', vault: dep.hederaTestnet.vault, balStrategyA: S(await v.balStrategyA()), balStrategyB: S(await v.balStrategyB()), realHbarHeldWei18: S(await p.getBalance(dep.hederaTestnet.vault)), note: 'strategy balances are accounting units; the vault is a mock venue', guard: { address: dep.hederaTestnet.guard, maxPerAction: S(await g.maxPerAction()), maxPerDay: S(await g.maxPerDay()), riskThreshold: S(await g.riskThreshold()), spentToday: S(await g.spentToday()), lastReset: S(await g.lastReset()), paused: await g.paused() } });
  });
  s.tool('verifyChain', 'Recompute the HCS hash chain from raw mirror-node bytes.', {}, async () => {
    const m = await readTopic(dep.hederaTestnet.hcsTopic);
    return json({ topic: dep.hederaTestnet.hcsTopic, ...verifyChain(m) });
  });
  return s;
}
const PORT = Number(process.env.PORT || 8787);
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e && e.message));
http.createServer(async (req, res) => {
  try {
    if (req.url === '/health') { res.end('ok'); return; }
    const path = req.url.split('?')[0];
    if (path !== '/mcp' && path !== '/mcp/') { res.statusCode = 404; res.end(); return; }
    const ip = String((process.env.REIGN_TRUST_PROXY !== '0' && req.headers['x-forwarded-for']) || req.socket.remoteAddress || '').split(',').pop().trim() // last hop is the one the platform proxy appended; the first can be client-supplied;
    if (limited(ip)) { res.statusCode = 429; res.end('rate limited'); return; }
    if (Number(req.headers['content-length'] || 0) > MAX_BODY) { res.statusCode = 413; res.end('body too large'); return; }
    let body = ''; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) { res.statusCode = 413; res.end('body too large'); return; } body += c; }
    let parsed;
    try { parsed = body ? JSON.parse(body) : undefined; } catch { res.statusCode = 400; res.end('bad json'); return; }
    const server = build();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, parsed);
  } catch (e) {
    console.error('request error', e && e.message);
    if (!res.headersSent) { res.statusCode = 500; res.end('error'); } else res.end();
  }
}).listen(PORT, () => console.log('reign mcp on :' + PORT + '/mcp'));
