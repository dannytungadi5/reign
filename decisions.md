# Design decisions

1. **Revert on deny, on both chains.** One uniform denial style keeps the runtime bytecode identical, which makes the bytecode-match proof possible.
2. **No immutables in the guard.** Constructor values go to storage, so the runtime code does not depend on deploy arguments.
3. **Guard is the only path to the vault.** The agent key cannot call the vault or change the policy.
4. **policyHash = keccak256(exact file bytes).** No canonical JSON re-serialization to disagree about.
5. **Five-way check every cycle** when all sources are reachable (ENS, two guards, HCS genesis, local policy.json bytes). If only the Tachi guard is unreachable the agent runs in a logged degraded Hedera-only mode; `REIGN_REQUIRE_TACHI=1` makes that a refusal, not only at startup, so a mid-run change is caught.
6. **ENS failure is not pure fail-closed.** Retries across two RPCs, then refuse. A cached last-known-good value is used only with `ALLOW_STALE_ENS=1` (a looping process only; a one-shot has no cache), and is flagged stale. A down RPC must not kill a session. A real mismatch still refuses.
7. **Attest before acting.** The decision hash and risk score go to HCS before the transaction, so the commitment is public before the transaction is sent (the outcome is logged after).
8. **HCS prevHash hashes raw mirror-node bytes.** Makes the "verified" result deterministic.
9. **Hold is a valid decision** (amount 0). The LLM may decline to act; the log records why.
10. **HCS is evidence, not enforcement.** Enforcement lives in the guard.
11. **Tachi quirks handled in code**: sign Tachi transactions without chainId, minimum fee 1 sat, manual gas limit for denied transactions.
12. **Testnet scope.** The vault is a mock; amounts are accounting units (sats on Tachi, tinybars on Hedera).
