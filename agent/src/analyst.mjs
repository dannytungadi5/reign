// Second agent: the risk analyst (its own key, its own ENS name risk.reign-agent.eth). It scores the market data independently and signs the result.
// The executor must find a valid signature from the address ENS lists for risk.reign-agent.eth, and a score within 2 points of its own, before it may send.
import { ethers } from 'ethers';
import { computeRisk } from './risk.mjs';
import { urAddr } from './ensfleet.mjs';
export const ANALYST_NAME = 'risk.reign-agent.eth';
export const MAX_SCORE_GAP = 2;
const payloadOf = (r, fetchedAt) => JSON.stringify({ v: 1, score: r.score, components: r.components, dataAt: fetchedAt });
// Compact form stored in the HCS attestation (the payload is rebuilt from it): { score, c: [vol, liq, mom], dataAt, sig }
export const compact = (a, dataAt) => ({ score: a.score, c: [a.components.vol, a.components.liq, a.components.mom], dataAt, sig: a.signature });
export const payloadFromCompact = (x) => JSON.stringify({ v: 1, score: x.score, components: { vol: x.c[0], liq: x.c[1], mom: x.c[2] }, dataAt: x.dataAt });
export async function analystSign({ privateKey, data }) {
  const r = computeRisk(data); const payload = payloadOf(r, data.fetchedAt);
  return { payload, signature: await new ethers.Wallet(privateKey).signMessage(payload), score: r.score, components: r.components };
}
// Executor side. Returns { ok, reason?, signer, score, ensAddress }.
export async function checkAnalyst({ att, execRisk, ensAddress, dataAt }) {
  const ens = ensAddress ?? await urAddr(ANALYST_NAME);
  let signer; try { signer = ethers.verifyMessage(att.payload, att.signature); } catch { return { ok: false, reason: 'analyst-bad-signature', ensAddress: ens }; }
  if (signer.toLowerCase() !== String(ens).toLowerCase()) return { ok: false, reason: 'analyst-not-the-ens-listed-address', signer, ensAddress: ens };
  const p = JSON.parse(att.payload);
  if (dataAt !== undefined && p.dataAt !== dataAt) return { ok: false, reason: `analyst-data-mismatch ${p.dataAt} vs ${dataAt}`, signer, ensAddress: ens, score: p.score }; // the signed score must be about the same data fetch
  if (Math.abs(p.score - execRisk.score) > MAX_SCORE_GAP) return { ok: false, reason: `analyst-score-gap ${p.score} vs ${execRisk.score}`, signer, ensAddress: ens, score: p.score };
  return { ok: true, signer, ensAddress: ens, score: p.score };
}
