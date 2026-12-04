// Binds a Tachi receipt to the attested action. The Tachi API exposes the receipt (to, status, logs) but not the tx input,
// so the guard's own events are the calldata proof for an allowed tx: ActionProposed(id, target, amount, riskScore) and
// ActionAllowed(id, decisionHash) must match the attestation. A reverted tx has no logs and its input is not readable,
// so for a revert only the destination (the Tachi guard) is checked. toB is covered by the decisionHash recompute.
import { ethers } from 'ethers';
export const TOPIC_PROPOSED = ethers.id('ActionProposed(uint256,address,uint256,uint256)');
export const TOPIC_ALLOWED = ethers.id('ActionAllowed(uint256,bytes32)');
const low = (x) => String(x ?? '').toLowerCase();
export function checkTachiReceipt(rc, att, m, guard) {
  const why = []; let logsBound = false, toBound = false;
  if (rc.to != null) { toBound = true; if (low(rc.to) !== low(guard)) why.push('tx not sent to the Tachi guard'); }
  if (rc.status === 1) {
    const logs = (rc.logs || []).filter((l) => low(l.address) === low(guard));
    const p = logs.filter((l) => low(l.topics?.[0]) === TOPIC_PROPOSED), a = logs.filter((l) => low(l.topics?.[0]) === TOPIC_ALLOWED);
    if (p.length !== 1 || a.length !== 1) why.push('allowed tx does not carry exactly one ActionProposed and one ActionAllowed from the guard');
    else {
      try {
        const [target, amount, score] = ethers.AbiCoder.defaultAbiCoder().decode(['address', 'uint256', 'uint256'], p[0].data);
        if (att?.action) {
          if (low(target) !== low(att.action.target) || String(amount) !== String(att.action.amount) || Number(score) !== Number(att.risk?.score)) why.push('guard ActionProposed event differs from the attested action');
        }
        if (low(a[0].data) !== low(m.decisionHash)) why.push('guard ActionAllowed event decisionHash differs');
        if (low(a[0].topics[1]) !== low(p[0].topics[1])) why.push('guard events carry different action ids');
        logsBound = !!att?.action;
      } catch { why.push('guard event data could not be decoded'); }
    }
  }
  return { why, logsBound, toBound };
}
