// One classifier for every place that logs or reports a gate failure, so an infrastructure hiccup never reads as an attack.
// availability: something could not be read. inconsistent: two read paths disagreed (often lag right after an update). tamper: a real mismatch.
const AVAIL = /^(gate-error|ens-unreachable|policy-events-unreadable|missing-source|hedera-guard-unreadable|recheck-failed|tachi-required-but-unreachable)/;
const INCONSISTENT = /^(ens-rpc-disagree|hedera-rpc-disagree)/;
export function classify(reason) {
  const r = String(reason);
  if (AVAIL.test(r)) return { event: 'gate-refusal', class: 'availability' };
  if (INCONSISTENT.test(r)) return { event: 'gate-refusal', class: 'inconsistent' };
  return { event: 'mandate-mismatch', class: 'tamper' };
}
