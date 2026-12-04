// Hosted MCP health check (Render free tier sleeps; the first request can take about 50 seconds).
const url = process.env.MCP_BASE || 'https://reign-46bf.onrender.com';
const r = await fetch(url + '/health', { signal: AbortSignal.timeout(90000) });
console.log('hosted MCP /health', r.status, await r.text());
process.exit(r.ok ? 0 : 1);
