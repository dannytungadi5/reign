# Errata

Corrections to statements in the deployed sources, kept here because the hashed policy file and the deployed contracts are not edited.

- `specs/policy.json` labels the daily cap `rolling`. The deployed guard uses a fixed 24h window that starts at the first action after the previous window expires. Spending can reach 2x `maxPerDay` across a boundary. The label stays because the file is hashed into the genesis, ENS and both guards.
- Some comments in `PolicyGuard.sol` say "rolling", or that `decisionHash` "binds" the risk score. Neither is true of the code: the hash is an unchecked `bytes32`. The comments stay because editing them changes the compiler metadata and so the bytecode compared against the deployed contracts.
- The first two live executed transactions used a decisionHash formula without the `target` field. `npm run verify` accepts both formulas.
- Those two transactions were forced sends that reuse one attestation. The guard does not block reuse.
- The onchain `agent-context` ENS text says the agent resolves the record "before every action". The agent resolves it at the start of every cycle and re-checks right before sending. The record was not rewritten.
- A comment in `MockVault.sol` suggests the vault holds real HBAR in use. The HBAR is received and held; there is no withdraw function and the strategy balances are accounting units.
