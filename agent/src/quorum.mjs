// RPC quorum is for availability, not trust: public RPCs are assumed honest. Every path is asked; answers must agree.
// One path failing = degraded (the cycle still runs and logs it). Paths that disagree = refuse. No answer at all = unreadable.
export function reconcile(answers) {
  const ok = answers.filter((a) => a !== null && a !== undefined && a !== '').map((a) => String(a).toLowerCase());
  if (!ok.length) return { ok: false, reason: 'unreadable' };
  if (ok.some((a) => a !== ok[0])) return { ok: false, reason: 'disagree' };
  return { ok: true, value: ok[0], degraded: ok.length < answers.length };
}
// Ask all paths in parallel with a hard timeout each (no deadlock on a hung RPC).
export async function askAll(fns, timeoutMs = 15000) {
  return Promise.all(fns.map((f) => Promise.race([Promise.resolve().then(f), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs))]).catch(() => null)));
}
