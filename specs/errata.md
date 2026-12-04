# Errata

Corrections to statements in the deployed sources, kept here because the hashed policy file and the deployed contracts are not edited.

- `specs/policy.json` labels the daily cap `rolling`. The deployed guard uses a fixed 24h window that starts at the first action after the previous window expires. Spending can reach 2x `maxPerDay` across a boundary. The label stays because the file is hashed into the genesis, ENS and both guards.
- Some comments in `PolicyGuard.sol` say "rolling", or that `decisionHash` "binds" the risk score. Neither is true of the code: the hash is an unchecked `bytes32`. The comments stay because editing them changes the compiler metadata and so the bytecode compared against the deployed contracts.
- The first two live executed transactions used a decisionHash formula without the `target` field. `npm run verify` accepts both formulas.
- Those two transactions were forced sends that reuse one attestation. The guard does not block reuse.
- The onchain `agent-context` ENS text says the agent resolves the record "before every action". The agent resolves it at the start of every cycle and re-checks right before sending. The record was not rewritten.
- A comment in `MockVault.sol` suggests the vault holds real HBAR in use. The HBAR is received and held; there is no withdraw function and the strategy balances are accounting units.

## Further notes moved from the README

- Sats vs tinybars: the same limit number means sats on Tachi and tinybars on Hedera.
- The `MockVault.sol` comment about real HBAR is inaccurate in tone: the HBAR is received and held, not used (see the first limit above and `specs/errata.md`).
- Policy events: an empty `PolicyChanged` log is reported as degraded (`policy-events-empty`), not refused, because the hash comparisons still run; a second event or a different hash refuses.
- Cancun support on Hedera is evidenced by a successful deployment and execution of the cancun-compiled contracts, not by a dedicated opcode test.
- The dashboard bundles ethers (v6.17.0, MIT) so it does not depend on a CDN, and reads the Tachi guard live from the Tachi daemon in your browser; if that read fails it says so and falls back to the recorded code hash.
