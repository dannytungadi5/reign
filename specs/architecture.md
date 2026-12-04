# Reign: technical specification

This is the technical spec the build followed. It matches the code in this repository.

## 1. Goal

An autonomous agent manages a vault. It may act only inside a public mandate. The mandate is published once as a hash and enforced onchain on two chains. Every decision leaves a public, hash-chained record.

## 2. Components

| Component | Where | Role |
|---|---|---|
| `PolicyGuard` | Hedera testnet, Tachi Signet | Only path to the vault. Enforces the mandate onchain (revert on deny); the agent's own checks are advisory pre-checks. |
| `MockVault` | both | Two strategy balances (A the stable leg, B the HBAR leg, higher yield and higher risk). `rebalance` callable only by the guard. Payable `receive()`. |
| ENS `reign-agent.eth` | Sepolia (ENSv2) | Agent identity and the published mandate (`agent-context`, `reign.*` records). |
| HCS topic | Hedera testnet | Hash-chained decision log. Submit key = agent key. |
| Agent | `agent/` | Cycle: gate, data, risk, decide, simulate, attest, execute, log. |
| MCP server | `mcp-server/` | `getPolicy`, `getDecisionLog`, `getVault`, `verifyChain`. |
| Dashboard | `dashboard/` | Read-only view: mandate, decisions, enforcement. |

## 3. PolicyGuard

State: `admin`, `agent`, `policyHash`, `maxPerAction`, `maxPerDay`, `riskThreshold`, `allowedTargets`, `spentToday`, `lastReset`, `paused`, `actionCounter`. No immutables, so runtime bytecode does not depend on constructor arguments and is identical on both chains.

`proposeAndExecute(target, amount, toB, riskScore, decisionHash)`, callable only by `agent`. It reverts with, in order:
`paused`, `deny:target` (target not allowlisted), `deny:risk` (riskScore >= riskThreshold), `deny:limit` (amount > maxPerAction), `deny:daily` (spentToday + amount > maxPerDay). The window is a fixed 24h window: `lastReset` moves to the current time only when an action arrives after `lastReset + 1 day`, so up to 2x `maxPerDay` can be spent across a boundary. `setPolicy` does not reset `spentToday`; lowering `maxPerDay` below it blocks the agent until the window resets. On success the guard builds the vault calldata itself, so there is nothing for the agent to mismatch.

Admin-only: `setTarget`, `setPolicy` (emits `PolicyChanged(old, new)`), `setPaused`. The agent key cannot call any of these and cannot call the vault directly.

Denial style is revert on both chains. Events roll back with a revert, so denials are read from transaction status plus the HCS log.

## 4. Mandate and policy hash

`specs/policy.json` holds limits, units, targets and deny style. `policyHash = keccak256(exact bytes of the file)`. No canonical re-serialization. The hash is published in four places: guard storage on both chains, the ENS `reign.policyHash` record, the HCS genesis message.

## 5. Agent cycle

1. **ENS gate.** Resolve the resolver from the ENSv2 registry, read `reign.policyHash` (the only ENS text record the agent reads; `agent-context` is informational). Compare with the Hedera guard, the Tachi guard (via the Tachi daemon), the HCS genesis and `keccak256(specs/policy.json)`, then compare each guard's `maxPerAction`, `maxPerDay` and `riskThreshold` with `policy.json` (a `setPolicy` with the same hash but new caps is caught here). Any mismatch: refuse and log `mandate-mismatch` to HCS. ENS RPC failure: 3 retries, then refuse; a cached last-known-good value is used only when `ALLOW_STALE_ENS=1` is set, and the result carries a `stale` flag. Tachi unreachable: degraded Hedera-only mode.
2. **Data.** CoinGecko public REST, 30 days daily, cached on disk. Data older than 30 minutes: refuse and log.
3. **Risk (0 to 100).** `0.40 * vol + 0.30 * liq + 0.30 * mom`. vol: recent 7d volatility vs the prior window. liq: 3-day volume vs 30-day average (thin volume = riskier). mom: 7-day return (sharp drawdown = riskier). Deterministic; see `agent/src/risk.mjs`.
4. **Decision.** An LLM (temperature 0) returns `{toB, amount, reasoning}`; amount 0 means hold. On any failure a deterministic rule runs and is logged as `rule-fallback` with the reason.
5. **Simulate** against the policy. Advisory: it checks risk, per-action cap and daily cap only, not the allowlist or the paused flag. The guard is the enforcer.
6. **Attest.** Log `decisionHash = sha256(JSON{target, toB, amount, risk, reasoningHash})` and the risk score to HCS before sending the transaction (the `target` field was added after the first live cycles, so older attestations omit it). The attestation carries only the reasoning hash; the exact reasoning text is written to a separate `reasoning-record` message right after it (a result carries `reasoningPublished`, false if that write failed). The guard accepts any `bytes32` as decisionHash; the link is checked by comparing the HCS attestation with the `ActionAllowed` event, not by the contract.
7. **Re-check, then execute.** Just before sending, the gate is re-run and `paused` is re-read; any drift aborts with a `policy-drift` HCS log. On the Tachi leg (`scripts/tachi-cycle.mjs`) the shared gate is re-run, and the Tachi guard's own `paused()` and `allowedTargets(vault)` are re-read before signing. Then `proposeAndExecute` with a manual gas limit so a denied transaction is mined and visible.
8. **Log** the result (`allow` or `deny`, rule, status, txHash).

## 6. HCS message format

Message 1 is the genesis: `{"t":"genesis","v":1,"policyHash","policyUri","ens","seq":0,"prev"}`. Every later message is JSON carrying `prevHash` (first field in the earliest messages, last in newer ones; verification does not depend on field order): `prevHash = sha256(raw bytes of the previous message as served by the mirror node)`. Events: `attestation`, `reasoning-record`, `analyst-attestation`, `result`, `mandate-mismatch`, `gate-refusal` (class `availability`: RPC or mirror unreadable), `stale-data-refusal`, `insufficient-data-refusal`, `policy-drift`. Messages are well under 1 KB and hold numbers and hashes, no keys and no prompts. Verification (`verifyChain`) hashes raw bytes and never re-serializes JSON. The chain cannot detect tampering with the last message (no successor yet), and the repo does not read Hedera's own running hash. Verification requires message 1 to be a genesis. HCS is evidence, not enforcement.

## 7. Identity

One secp256k1 key. Its Ethereum address is `0xC3505824...768c`. The Tachi EVM address derivation is the standard keccak of the public key (x-only key with even Y), so the same address works on Tachi. The Hedera account was created from that EVM address (ECDSA key with EVM address), so one key works on all three.

## 8. Cross-chain proof

`scripts/verify-bytecode.mjs` compares Tachi `getEvmCode` with Hedera `eth_getCode` for guard and vault. Compiler: solc 0.8.30, evmVersion cancun, optimizer 200.

## 9. Key roles

| Key | Address | Can | Cannot |
|---|---|---|---|
| admin | `0xD29796E7...f4B8` (Hedera guard `admin()`) | `setPolicy`, `setTarget`, `setPaused` | Call the vault directly |
| agent | `0xC3505824...768c` (guard `agent()`, HCS submit key, Tachi identity) | `proposeAndExecute` inside the caps, write HCS messages | Change policy, call the vault, change the allowlist |
| ENS name owner | The records of `reign-agent.eth` can be changed by the admin key `0xD29796E7...f4B8` (the guard `admin()`); the agent key is proven unable to write the mandate record (Enhanced Access Control check in `npm run verify` with KEYS). We do not claim a registry `ownerOf` lookup | Change the ENS records (hash, `agent-context`) | Move funds; the agent key does not own the name |
| anyone | | Read everything; call `MockVault.setGuard` only until it is set once | Act as agent or admin |

`npm run verify` prints `admin()` and `agent()` and says whether they are different keys.

## 10. Policy change protocol

A mandate change is a new deployment, not an in-place edit. The guards have no timelock, and the agent treats any `PolicyChanged` event after the constructor's as a refusal (`policy-changed-after-deploy`; zero events is reported as degraded (`policy-events-empty`)). To change the mandate: edit `specs/policy.json`, deploy new guards, set the new ENS `reign.policyHash`, and write a new HCS genesis topic. An in-place `setPolicy` is what a silent admin change looks like, so the agent refuses it. The guards' limits are compared with `policy.json` every cycle.

## 11. Out of scope

Mainnet deployment, a live DeFi venue (the vault is a mock), LLM backtesting, HTS venue contracts.
