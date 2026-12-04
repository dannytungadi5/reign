// Live market data (CoinGecko public REST) with a file cache and a hard staleness limit.
import fs from 'fs';
import os from 'os';
import path from 'path';
const CACHE = process.env.REIGN_CACHE || path.join(os.tmpdir(), 'reign-data-cache.json');
export const STALE_MAX_MS = Number(process.env.STALE_MAX_MS || 30 * 60 * 1000);
export async function fetchLiveData({ coin = 'hedera-hashgraph' } = {}) {
  try {
    const r = await fetch(`https://api.coingecko.com/api/v3/coins/${coin}/market_chart?vs_currency=usd&days=30&interval=daily`, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('coingecko ' + r.status);
    const j = await r.json();
    const m = await fetch(`https://api.coingecko.com/api/v3/simple/price?ids=${coin}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true`, { signal: AbortSignal.timeout(15000) }).then((x) => x.json()).catch(() => ({}));
    const d = { fetchedAt: Date.now(), prices: j.prices.map((p) => p[1]), volumes: j.total_volumes.map((p) => p[1]), spot: m[coin] || null };
    try { fs.writeFileSync(CACHE + '.tmp', JSON.stringify(d)); fs.renameSync(CACHE + '.tmp', CACHE); } catch { /* a failed cache write must not discard good live data */ } // atomic replace
    return { ...d, age: 0, source: 'live' };
  } catch (e) {
    if (!fs.existsSync(CACHE)) throw e;
    let d; try { d = JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { throw e; } // a truncated cache must not hide the original fetch error
    return { ...d, age: Date.now() - d.fetchedAt, source: 'cache', error: String(e.message) };
  }
}
export const isStale = (d) => d.age > STALE_MAX_MS;
