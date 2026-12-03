// Reign MCP server (streamable HTTP, stateless). Tools: getPolicy, getDecisionLog, verifyChain.
import http from 'http';
import fs from 'fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { readTopic, verifyChain } from '../../agent/src/hcs.mjs';
import { ensGate } from '../../agent/src/ens.mjs';
const dep = JSON.parse(fs.readFileSync(new URL('../../deployments.json', import.meta.url), 'utf8'));
const policy = JSON.parse(fs.readFileSync(new URL('../../specs/policy.json', import.meta.url), 'utf8'));
const json = (o) => ({ content: [{ type: 'text', text: JSON.stringify(o, null, 2) }] });
function build() {
  const s = new McpServer({ name: 'reign', version: '1.0.0' });
  s.tool('getPolicy', 'The public mandate: policy hash, limits, guard addresses on both chains, HCS topic, and live ENS verification status (ENS vs guard vs HCS genesis).', {}, async () => {
    const gate = await ensGate({ dep }).catch((e) => ({ ok: false, reason: String(e.message) }));
    return json({ name: 'reign-agent.eth', policyHash: dep.policyHash, policy, guards: { hederaTestnet: dep.hederaTestnet.guard, tachiSignet: dep.tachiSignet.guard }, vaults: { hederaTestnet: dep.hederaTestnet.vault, tachiSignet: dep.tachiSignet.vault }, hcsTopic: dep.hederaTestnet.hcsTopic, ensVerification: { ok: gate.ok, reason: gate.reason, stale: gate.stale, ens: gate.ens, hederaGuard: gate.hederaGuard, hcsGenesis: gate.hcsGenesis } });
  });
  s.tool('getDecisionLog', 'Recent agent decisions read from the HCS audit log (newest last).', { limit: z.number().int().min(1).max(50).default(10) }, async ({ limit }) => {
    const m = await readTopic(dep.hederaTestnet.hcsTopic);
    return json(m.slice(-limit).map((x) => ({ seq: x.seq, consensusTs: x.ts, message: JSON.parse(x.raw.toString()) })));
  });
  s.tool('verifyChain', 'Recompute the HCS hash chain from raw mirror-node bytes.', {}, async () => {
    const m = await readTopic(dep.hederaTestnet.hcsTopic);
    return json({ topic: dep.hederaTestnet.hcsTopic, ...verifyChain(m) });
  });
  return s;
}
const PORT = Number(process.env.PORT || 8787);
http.createServer(async (req, res) => {
  if (req.url === '/health') { res.end('ok'); return; }
  if (!req.url.startsWith('/mcp')) { res.statusCode = 404; res.end(); return; }
  const server = build();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  let body = ''; for await (const c of req) body += c;
  await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
}).listen(PORT, () => console.log('reign mcp on :' + PORT + '/mcp'));
