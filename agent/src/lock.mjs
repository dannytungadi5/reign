// One HCS writer at a time on this machine: the prevHash chain breaks if two processes write concurrently.
// The lock file holds a random owner token; release only deletes the file if the token is still ours. Expiry 45 min (a slow cycle with LLM backoff and mirror waits can run long).
// Scope: one machine. Run a single scheduler.
import fs from 'fs';
import { randomUUID } from 'crypto';
import os from 'os';
import path from 'path';
export const LOCK = process.env.REIGN_LOCK || path.join(os.tmpdir(), 'reign-cycle.lock');
export function acquire() {
  const token = randomUUID() + ':' + process.pid;
  try {
    if (fs.existsSync(LOCK) && Date.now() - fs.statSync(LOCK).mtimeMs > 45 * 60 * 1000) try { fs.unlinkSync(LOCK); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    fs.writeFileSync(LOCK, token, { flag: 'wx' });
    return token;
  } catch (e) { if (e.code === 'EEXIST') return null; throw e; } // only EEXIST means busy; any other error is a real failure and must be loud
}
export function release(token) {
  try { if (token && fs.readFileSync(LOCK, 'utf8') === token) fs.unlinkSync(LOCK); } catch {}
}
