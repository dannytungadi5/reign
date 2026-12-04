# Guard v2 (experimental, parallel, not used by the agent)

`contracts/PolicyGuardV2.sol` is a separate contract deployed on Tachi Signet next to v1. v1 (`PolicyGuard.sol`, `deployments.json`) is the main evidence and is unchanged. The agent, README claims, dashboard and `npm run verify` still use v1 only. Addresses and tx hashes are in `deployments-v2.json`.

What v2 adds over v1: v1 builds the vault calldata itself, so it cannot be handed bad calldata but only supports one function shape. v2 accepts caller-supplied calldata for a generic venue and checks it onchain:

- target and 4-byte selector must both be admin-approved (`rules`),
- calldata length must match the approved length for that selector,
- the uint256 amount argument inside the calldata must equal the declared amount that the caps apply to,
- `decisionHash` is computed by the contract from guard address, chain id, target, calldata hash, amount, risk score, reasoning hash and deadline, and is emitted; replays are rejected,
- deadline (expiry) on each action.

Not changed: the risk score is still self-reported by the agent (v2 commits to it, it does not verify it). Policy hash and limits are the same mandate as v1. The admin can still change policy at any time. Denials revert, so they show as failed transactions.

Size note: Tachi caps a deploy at 1,000,000 gas, so v2 uses custom errors and drops some setter validation and events to fit (deploy used 952,102 gas).

Tests: `npx hardhat test test/PolicyGuardV2.test.ts`. Live: `KEYS=... node scripts/tachi-v2.mjs demo` ran one allow (matching amounts) and one deny (calldata amount 900000, declared 100000, reverted with `Deny_amount_binding`).

## Limits found in review (the deployed v2 is not changed)

- Amount binding is positional: it checks the one calldata word at the configured `amountArg`. It is exact for the configured `rebalance(uint256,bool)` rule. It does not prove that an arbitrary venue uses that word as the amount that moves value, so v2 is not a general guard for any venue without a per-venue rule review.
- Rules key on a 4-byte selector at an exact target address; the target's code is not pinned.
- `decisionHash` dedupes the exact tuple only; changing `deadline` or `reasoningHash` gives a new hash for the same call. The daily and per-action caps still apply.
- Calls to an allowlisted address with no code succeed and are counted; fund safety holds, accounting does not.
- The daily window is a fixed 24 hours from the last reset, as in v1 (a spend straddling the reset can reach about 2x the daily cap).
- No zero-address checks, no setter validation (a threshold of 0 blocks all actions), and no events for target, rule or pause changes.
