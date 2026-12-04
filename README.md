# Reign

**The mandate reigns. The agent is reined in.**

Only the guard contracts enforce anything. ENS and the HCS log are checks the agent runs and evidence anyone can re-run; HCS is written by the agent key. This is a testnet reference implementation of the mandate mechanism. The vault is a mock (see Honest limits); what is real is the enforcement, the cross-checks and the evidence.

Last green run: `evidence/verify-20261204.txt`. **Verify in about a minute:** `npm i && npm run verify` (or `npm run judge`). It resolves ENS, reads both guards and the HCS genesis, compares the policy hash and limits, recomputes the HCS hash chain and links each executed transaction to its attestation. Or open the dashboard and run `npm run demo:mismatch` to watch the agent refuse a tampered ENS record.

Reign is an autonomous vault agent that can only act inside a public mandate. The mandate is one policy file. Its hash is published in four places (ENS, the Hedera guard, the Tachi guard, the HCS genesis message). The agent compares those four plus the local `specs/policy.json` (five sources) and both guards' onchain limits, at the start of every cycle (and again just before sending, see Honest limits):

1. the **ENS** record of `reign-agent.eth` (Sepolia, ENSv2)
2. the **PolicyGuard** contract on **Hedera testnet**
3. the **PolicyGuard** contract on **Tachi Signet** (Bitcoin-anchored EVM)
4. the genesis message of the **HCS audit topic**

"Reign" has two meanings: to rule under a mandate, and to rein in the agent. Same word, same thesis.

## Verify it (install about 40 s, then the verify itself about 6 s when the public RPCs answer quickly)

```bash
git clone https://github.com/dannytungadi5/reign && cd reign && npm i
npm run verify
```

This resolves `reign-agent.eth`, reads the policy hash, compares it with both guards, the HCS genesis and `keccak256(specs/policy.json)`, checks that both guards' onchain limits equal the limits in `policy.json`, and recomputes the HCS hash chain from raw mirror-node bytes. It prints whether the ENS cache was stale or Tachi was unreachable (degraded). Expected: `MANDATE MATCH` and `HCS hash chain VERIFIED`. `npm i` itself takes longer than the verify step.

`npm run verify -- --skip-live-gate` (alias: `--evidence-only`) checks the recorded evidence (HCS chain, tx links, risk replay) without the live gate, so a flaky RPC for the ENS or guard reads does not hide a good evidence trail; the output ends with two separate RESULT lines (evidence, live gate). With `--skip-live-gate` the live gate is not re-read when it is unavailable; the output says so and the exit code then reflects the recorded evidence only. It is not offline: tx links, ENS and ERC-8004 checks still read public RPCs. The single `mandate-mismatch` in the HCS log (seq 8) is the deliberate ENS tamper rehearsal (`npm run demo:mismatch`), not an incident.

**Exit codes of `npm run verify`**

| Exit | Meaning | What to do |
|---|---|---|
| 0 | Evidence verified and the live gate agrees (or, with `--skip-live-gate`, the live gate was skipped and the output says so) | Nothing. |
| 1 | Evidence is broken (hash chain, unlinked tx, mismatch) or the live mandate does not match | Read the lines above the RESULT lines. |
| 2 | Could not verify: a public RPC or mirror node did not answer, a receipt is missing, or evidence is unverified | Retry in a minute. This is not evidence of tampering. |

`npm run verify -- --json-out=evidence/verify-latest.json` also writes the result as JSON (message count and seq range, Hedera and Tachi counts, live gate label, repo HEAD at run time). The dashboard shows that file as section 6, labelled as a saved snapshot, not a live check. What `verify` binds to what: a Hedera executed tx has its guard call input decoded and compared with the attested target, amount, direction, risk score and decisionHash. Tachi exposes the receipt but not the tx input, so an allowed Tachi tx is bound to its attestation through the guard's own `ActionProposed` and `ActionAllowed` events (target, amount, risk score, decisionHash), every Tachi receipt is checked to be addressed to the Tachi guard, and a reverted Tachi tx (no events, no readable input) is bound by the receipt status and the decisionHash recompute only. The guard builds the inner vault call itself from the declared amount; that inner call is not separately decoded.

**What changed in the last round.** `verify` now decodes calldata on Hedera and event data on Tachi (above), writes a JSON snapshot, accepts `--skip-live-gate`, and exits 2 when the evidence cannot be verified. The cycle code writes a result record on every path after an attestation, marks a missing receipt as `unknown` (never as a revert), and records `dataSource` (`live` or `cache`) in each attestation. The Tachi cycle now declares a missing reasoning text the same way the Hedera cycle does. The dashboard has a daily-budget row, a fleet error state, and the snapshot panel.

Live dashboard (recomputes the chain in your browser): https://dannytungadi5.github.io/reign/dashboard/

## What is deployed

See `deployments.json`. Summary:

| | Hedera testnet | Tachi Signet |
|---|---|---|
| PolicyGuard | `0xD432B225cdEAD7C0CbA204b459220afA89B6CacF` | `0x562531cc84fb85104234893ecc5627cbfa5d92ad` |
| MockVault | `0xb01036984DF0d868B57F169E818ae88558ed9520` | `0xf2f855e15476302a340dff5e0ced291ddee30f94` |
| Agent account | `0.0.11716925` | same EVM address `0xC3505824726780130BF103809507a128863a768c` |
| Audit log | HCS topic `0.0.11716928` (submit key = agent key) | |

ENS (Sepolia): `reign-agent.eth` uses its own PermissionedResolver `0xC069a3f2eC6e910DC658d68D0Af669847318e241` (`ensResolver` in `deployments.json`).

**One key, three networks.** The agent key is secp256k1. Hedera uses it as an ECDSA key; Tachi signs with a Schnorr (x-only) signature from the same key, and its EVM address equals the standard Ethereum address (x-only key with even Y; true for this key, not a property of every secp256k1 key: with an odd-Y public key the Tachi address would be that of the negated key). So one identity works on Ethereum/ENS, Hedera and Tachi, with a different signature scheme on Tachi.

**Identical enforcement.** ("Byte-identical" means the deployed runtime bytecode, not the constructor input.) The same compiled artifact (solc 0.8.30, cancun, optimizer 200) is deployed on both chains. The guard has no immutables, so the runtime bytecode is byte-identical: `npm run verify:bytecode` (addresses from `deployments.json`) compares Tachi `getEvmCode` with Hedera `eth_getCode` (guard 2158 bytes, keccak `0x513a7829...b6f9`).

## How it works

```
every cycle:
  ENS gate     resolve own record; compare ENS, Hedera guard, Tachi guard, HCS genesis
               real mismatch -> refuse, log "mandate-mismatch" (class tamper) to HCS
               unreadable source or two RPCs disagree -> refuse, log "gate-refusal" (class availability / inconsistent)
               only an unreachable Tachi guard runs degraded (logged); REIGN_REQUIRE_TACHI=1 refuses instead
               ENS read via 2 Sepolia RPCs (must agree); all down -> 3 retries, then the cycle refuses (a cached value is used only when ALLOW_STALE_ENS=1 is set, never by default)
  data         CoinGecko (cached, refuses to act on stale data)
  risk         0.40 volatility + 0.30 liquidity + 0.30 momentum, 0-100 (agent/src/risk.mjs)
  decision     LLM sizes the move inside the cap (temperature 0 requested, model name logged with an `@temp0` suffix; that records the request, not a guarantee from the provider);
               on failure a deterministic rule fallback runs and is logged as "rule-fallback"
  simulate     against the policy
  attest       decision hash + risk score written to HCS BEFORE the transaction
  execute      guard.proposeAndExecute(...)   the guard is the only path to the vault
  log          result to HCS (hash-chained)
```

**Enforcement is onchain.** The guard reverts on a non-allowlisted target, an amount over the per-action cap, a daily cap breach, or a risk score at or above the threshold. The agent key cannot call the vault directly (`guard only`) and cannot change the policy (`not admin`). Denied attempts are sent with a manual gas limit so the reverted transaction really lands onchain.

**HCS is evidence, not enforcement.** Each message carries `prevHash = sha256(raw bytes of the previous message as served by the mirror node)`. The genesis message has no `prevHash` field (it carries a zero `prev`), so chain verification starts at message 2. The repo does not read or use Hedera's own per-topic running hash; the app-level chain is the only chain verified.

### policyHash

`policyHash = keccak256(exact bytes of specs/policy.json)`. No re-serialization. Current value `0x0f49297d319db17c40fe11c8b0fcdff54006e264db2bf7c420965676193d680d`.

## Evidence of enforcement

These are scripted demo scenes (`npm run demo:hedera`, `npm run demo:tachi`) sent with a manual gas limit so the reverts land onchain. In normal agent cycles the off-chain `simulate()` step stops a risk or limit breach before it is sent (advisory only; the guard is the enforcer).

Hedera testnet (`deployments.json`, `hederaTestnet.demoTxs`): ALLOW-1 and ALLOW-2 succeed, DENY-TARGET, DENY-LIMIT and DENY-RISK revert onchain.

Tachi Signet (`deployments.json`, `tachiSignet.deployTxs`, `demoTxs`, `attackTxs`): the same five attempts, plus the vault and guard deployments and two attack scenes. Every hash can be checked at `https://rpc-signet.tachibtc.com/tachi_evmReceipt?hash=<hash without 0x>` (status 1 allowed, 0 reverted). The dashboard lists them.

## Tests

- `npm test`: 20 contract tests (14 for the deployed v1 guard and mock vault, 6 for the unused v2 research contract). The v1 tests (PolicyGuard and MockVault: allow, each deny rule, daily window and its reset, pause, admin setters, guard-only vault). They use a dummy policy hash; the deployed mandate is covered by `npm run verify` and the agent tests.
- `npm run test:failover`: live test of the gate with one Sepolia RPC refusing connections, one hanging forever, and all dead (passes degraded, passes degraded without deadlock, refuses).
- `npm run test:agent`: 44 tests, including the RPC quorum rules and the policy-event check (ENS mandate-mismatch refusal logic, local policy file vs deployed hash, limit-change detection, degraded Tachi mode, HCS hash chain tamper and genesis checks, risk score, policy simulation).
- `npm run test:mcp`: 6 tests for the MCP server hardening (bad JSON returns 400, oversized body 413, exact `/mcp` path, dashboard feed escaping).
- `npm run test:dashboard`: headless Chrome (puppeteer-core, a dev dependency, needs a Chrome binary; it skips with a note when none is found) loads the dashboard from a local server with all external requests mocked or refused, and checks that there is no uncaught page error, all five sections render, and none is left on "loading...". It does not check live data.

## Attack scenes

The agent key itself tries to bypass the guard, on both chains: call the vault directly (reverts, `guard only`) and call `setTarget` (reverts, not admin). `npm run attack:hedera`, `npm run attack:tachi`. Hedera hashes are in `deployments.json` (`attackTxs`).

## Cost

Everything runs on free tiers. Hedera testnet, Tachi Signet and Sepolia use test tokens. Hosting: GitHub Pages (dashboard), Render free (MCP server), UptimeRobot free (uptime ping). LLM: a free endpoint (rate limited, see Honest limits). Total spent in money: 0.

## MCP server

Hosted (Render free tier, may take up to ~50s to wake): `https://reign-46bf.onrender.com/mcp` (health: `/health`). Locally `npm run mcp` serves streamable HTTP at `/mcp` with tools `getPolicy` (policy, guards, HCS topic, live ENS verification status, `gateCheckedAt` for the cache age), `getDecisionLog`, `getVault` (balances) and `verifyChain`.

Example (the endpoint answers streamable HTTP, JSON-RPC):

```bash
curl -s -X POST https://reign-46bf.onrender.com/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"getPolicy","arguments":{}}}'
```

Behind a proxy only: the rate limit keys on the last `X-Forwarded-For` entry; run it behind a proxy you control (Render does this), or the limit can be spoofed. Without a proxy set `REIGN_TRUST_PROXY=0`: the header is then ignored and the socket address is used.

## Backtest

Strategy A is the stable leg (fixed 4% APY), strategy B is the HBAR leg. (A comment in `MockVault.sol` labels them the other way round; the code and the backtest use this meaning.)

`npm run backtest` replays the deterministic rule policy over 89 daily steps (90 daily price points) of HBAR/USD data, in-sample, with a fixed 4% APY for the safe side and no fees or slippage. The daily cap is never reached in the replay. Output in `specs/backtest-90d.json`. It does not cover LLM sizing (not deterministic). The result is capital preservation, not profit: 10 units end at about 9.7 in a window where holding 50/50 ended near 8.1 and all-HBAR near 6.2. In the previous 90-day window (out of sample, a flat market) the same rules end at 9.87 against 9.98 for buy-and-hold, so they lose a little when nothing happens. `npm run backtest:sensitivity` adds fees of 0, 5, 10 and 30 bps on every moved amount (results in `specs/backtest-sensitivity.json`) and max drawdown. It also tests the yield of strategy A at 0%, 4% and 8% (at 10 bps) and a third, older window (March to June 2026): with the safe leg at 0% the rules still end at 9.57, 9.76 and 9.72 in the three windows (buy-and-hold: 8.06, 9.93, 9.31), so the result does not depend on the 4% assumption; in the flat middle window they trail buy-and-hold by about 0.17 at 0% and 0.09 at 8%. B has no yield in this model, so the test says nothing about a real high-yield venue. Maximum drawdown in the same replay (no fees): 8.8% for the rules against 35.1% for buy-and-hold in the current window. In the two older out-of-sample windows it was 2.0% against 10.6% and 4.8% against 10.0%. All of this is a rule-based replay with in-sample thresholds, no slippage and no real venue, so it shows that the rules limit drawdown in this data, not that an LLM-sized agent would. It is a sanity check, not financial advice.

## What would make this real

This is a reference implementation of the mandate mechanism, not a product. To make it real you would need: a live venue behind the vault instead of the mock (and a withdraw path), a timelock or multisig on `setPolicy`, replay protection and a binding between the decision hash and the executed call inside the guard, an always-on worker with its own monitoring instead of an external scheduler, an independent submit key for the audit log, and an audit of the contracts. In practice that means: put a timelock and a multisig in front of `setPolicy`, rotate the keys and publish the new addresses and a new mandate hash in ENS; when a real venue is allowlisted, deploy both guards again with a new genesis and start with small caps; and have the contracts reviewed independently before any real funds. None of these exist here, and the README does not claim them. The first number set in `specs/backtest-90d.json` was computed on the data of the day it was run; a re-run a day later shifts the window by one day.

## Prize mapping

- **ENS, "Best Integration of AI Agents with ENSv2"**: `reign-agent.eth` is registered on Sepolia (ENSv2) with its own PermissionedResolver. The name is the agent's public identity and publishes the mandate: `agent-context` plus `reign.*` text records (hash, guard addresses, HCS topic). The agent verifies the `reign.policyHash` record every cycle; `npm run verify` checks the other records. The agent resolves its own record every cycle and refuses to act on a mismatch (not a cosmetic record). Live demo: the dashboard resolves ENS in your browser, and `npm run demo:mismatch` shows the refusal. No hard-coded policy values at runtime.
  - **Agent fleet as a subtree.** `executor.reign-agent.eth`, `risk.reign-agent.eth` and `tachi.reign-agent.eth` resolve through the official ENSv2 Sepolia Universal Resolver (the parent's PermissionedResolver serves records for each full name). Each has an address, `agent-context`, `agent-endpoint[mcp|a2a|web]` (ENSIP-26) and `reign.role`. `risk` is a separate key from `executor`.
  - **Enhanced Access Control.** Each fleet key can write exactly one record, its own `reign.status`, on its own name; the same key is rejected on any other name and on the mandate records (`npm run verify` with `KEYS` set proves the mandate write is blocked). The executor writes `reign.status` after every cycle (tx hash in `evidence/ens-fleet.json`), so the record is live data, not a constant.
  - **Accounts with consent (ENSIP-28).** `reign-agent.eth` lists its two Hedera accounts (`accounts[296]`) and each has an EIP-712 consent proof signed by that account's key; `npm run verify` recovers the signers. The consent struct is implemented from the draft text as `Consent(bytes32 node, uint256 accountChainId, address account, uint256 expiresAt)`, domain `ENS Name Owned Accounts` v1 on Sepolia; the published draft page lost its struct listing, so this layout is our reading of it.
  - **Payment preference (ENSIP-31).** `payment-preference` lists native HBAR on Hedera testnet, then Sepolia ETH, as ERC-7930 chain identifiers.
  - **Two agents coordinating.** `risk.reign-agent.eth` is a second agent with its own key. Each cycle it scores the same data with the same deterministic function (so agreement proves key custody and the ENS binding, not independent data or logic) and signs the score with its own key (a second key, not an independent model) (an `analyst-attestation` message on HCS). The executor refuses to attest or send unless the signature recovers to the address ENS lists for `risk.reign-agent.eth` and its own score is within 2 points; the attestation then points to the analyst message by sequence number. `npm run verify` re-checks every analyst message against ENS. Honest limit: both keys run in one process on the same machine, so this separates keys and names, not trust domains, and the guard contract does not know the analyst (the check is off-chain).
  - Not done: Mainnet registration (Sepolia only).
- **Hedera, "Smartest DeFi Agent"**: an AI agent decides and executes vault rebalances on Hedera testnet through the guard. Limits first: the vault is a mock and rebalancing moves accounting units (see Honest limits). Extras covered: live data (CoinGecko), guardrails (onchain spending limits, allowlist, risk threshold), decision audit trail on HCS (hash-chained, attested before execution). How decisions are made: see "How it works" and `agent/src/`.
  - **Why most logged Hedera cycles are holds.** As of HCS seq 37, the Hedera results are 10 holds and 3 executed actions. The holds come from the first, more conservative prompt (the model held at risk 35 citing a drawdown flag) and, after the smart-DCA prompt, from the daily budget: with a 2,500,000 unit daily cap and tranches up to 1,000,000, the third cycle in a window finds the budget used and the model says so in its reasoning. Holds are real decisions and are logged the same way as actions.
  - **Natural decision-and-execute cycle (no forcing).** The decision prompt is a smart-DCA mandate (tranche toward strategy B while risk < 60, sized by the risk components; back to A at risk 60 or more; hold only on stated conditions). Cycle at 2026-12-04 03:43Z: model `gpt-6-luna-classic` at temperature 0 sized 840000 units, attestation HCS seq 29, tx `0x7eeb58882886643f620e1850d6cc9c2ec04524bd3f9b0ae6c6e0569095bff409`, result seq 30, linked 1:1 by `npm run verify`. Earlier cycles under a more conservative prompt held; those holds are in the HCS log too. The prompt change is in git history.
- **Tachi, "Best Agentic App on Bitcoin with Tachi"**: the "guarded agentic DeFi" idea. The same PolicyGuard runs on Tachi Signet, paid with Tachi VTXOs. One allowed and several rejected actions are onchain, including the agent key trying to bypass the guard.

  Tachi evidence map (HCS seq are on the Hedera topic; the tx is looked up at `https://rpc-signet.tachibtc.com/tachi_evmReceipt?hash=<hash without 0x>`):

  | What it shows | Attestation seq | Result seq | Tachi tx | Status |
  |---|---|---|---|---|
  | Scripted allow through the full agent path | 23 | 24 | `0xc925c1802a561c54367f2996ef4e5fb0c07ed4d0e34d975d9c38198353a673ce` | 1 |
  | Scripted deny, amount over the per-action cap | 25 | 26 | `0x50255ea6d4d3353426f716f04dbb470ac962b4507f9512e26faf65a621f2244d` | 0 |
  | Model-decided allow (25,000 units) | 31 | 32 | `0x3ad21aede33f746266ac1f23a81f9cf3a784f772526e6f9a144f4e4c99bc8dee` | 1 |
  | Scripted attack, target is not the allowlisted vault | 33 | 34 | `0xad0aec0c3fbceeb6109b68e27ddb462d599a9ec56227dc0c4b68830349d7a49e` | 0 |
  | Scripted deny, amount over the per-action cap | 38 | 39 | `0x78f336893f880a11b9d2c1e350967c2e17296e84fcf271d830c82508db4f4222` | 0 |

The agent is also registered in the ERC-8004 Identity Registry on Ethereum Sepolia (agentId 11575, registry `0x8004A818BFB912233c491871b3d84c89A494BD9e`, registration file `dashboard/agent-registration.json`). `npm run verify` checks that the token is owned by the executor address ENS lists. This is identity only; no reputation or validation entries exist.

## Path to mainnet (roadmap, not built)

1. Timelock and multisig on `setPolicy`, so a mandate change cannot be instant and single-key.
2. A real venue behind the vault, with a withdraw path, instead of the mock.
3. Key rotation for the agent and analyst keys, and an independent submit key for the audit log.
4. Binding the decision hash and the executed call inside the guard, and an event for `setTarget`.
5. Small caps on a mainnet deployment, then an always-on, monitored worker instead of an external scheduler.
6. An independent audit of the contracts.

## Honest limits

- Testnets only. The vault is a mock with two strategy balances, not a live DeFi venue. Real testnet HBAR was deposited into the Hedera vault (tx `0x5046d15b...ce3c4`, `npm run deposit:hbar`); the strategy balances are accounting units and rebalancing moves those units, not the HBAR. The vault has no withdraw function, so that 1 HBAR is held, not deployed. Comments in `MockVault.sol` that mention real money movement describe this deposit only.
- The daily cap is a fixed 24h window anchored at the first action after the previous window expires, not a sliding window. Spending can reach 2x `maxPerDay` across a window boundary. `specs/policy.json` calls it `rolling`; that label is part of the hashed file and was not changed. The comments in `PolicyGuard.sol` that say "rolling" or that `decisionHash` "binds" the score were written before deployment and are kept so the source still compiles to the deployed bytecode. Read them as: fixed window, and the hash is an attestation that is publicly detectable, not verified by the contract.
- `setPolicy` is instant and single-key (no timelock or multisig). The agent compares both guards' limits and the policy hash every cycle, so a silent change makes the agent refuse; that is detection by the agent, not prevention by the contract. `setPolicy` can also be given inconsistent values (for example a per-action cap above the daily cap). `setTarget` emits no event. `MockVault.setGuard` can be called by anyone until it is set once; both deployments set it in the same script run.
- The agent's HCS topic uses the agent key as submit key, so HCS is evidence independent of the admin, not of the agent. ENS and the guards are the sources the agent cannot rewrite.
- The risk analyst is optional: without a second key the cycle runs single-key and the attestation says `analystMode: none-configured`. It checks the same data with the same function, so it catches a bug or a wrong key, not a bad data source.
- Policy-change events (`setPolicy`) are watched on Hedera only; on Tachi the cycle relies on the live hash and limit reads.
- On Tachi, unreadable limits mark the cycle degraded; on Hedera they refuse. The onchain guard enforces the limits either way.
- The LLM endpoint is a third party. It only sizes the move; the caps, the deterministic fallback and the guard bound what it can do, and the model name is logged with every attestation.
- The mock vault accepts HBAR but has no withdraw function (deposits are one way), and the guards have no key rotation: a leaked agent key means redeploying. Both are v1 limits we did not change after deployment.
- Guard v2 (`specs/guard-v2.md`) is a parallel research contract on Tachi Signet, not part of the claims above.
- Cycles are started by an external scheduler every few hours. `npm run agent:loop` defaults to 30 minutes. There is no always-on worker; Render only hosts the read-only MCP. One cycle at a time per machine is enforced with an owner-checked lock file; if the ENS RPC is down, a one-shot cycle has no cached value and refuses, and a looping process trusts a cached value for at most 15 minutes.
- The risk gate is direction-blind: at or above the threshold every move is denied, including a move into the safe strategy. Treat it as a circuit breaker (freeze on extreme risk). An asymmetric gate would need a contract change. A `riskThreshold` above 100 would disable the risk gate (scores are 0 to 100); the agent compares the guard's threshold with `specs/policy.json` every cycle, but the contract itself does not forbid it.
- Two public RPCs (and the Hedera mirror node for Hedera reads) are asked per read and must agree, but they are public endpoints run by third parties; two of them agreeing is a consistency check, not proof against a shared upstream fault. The inner calldata the guard builds is not bound to the declared amount in v1 (the guard builds the call itself from the declared amount), and `npm run verify` does not check it.
- Three risk numbers, one mandate: 70 is the enforced circuit breaker (in the hashed policy and onchain). The model prompt holds above 60 and the rule fallback flips direction at 45; those are off-chain strategy bands, not part of the mandate.
- `setPolicy` takes effect immediately, including a higher cap in the middle of a 24h window. `PolicyChanged` logs only the hash, not the limits; the agent and `npm run verify` compare the limits themselves.
- `target` in an attestation is the destination of the guard call (the vault), declared by the agent; it is not proof of what the vault does internally. The Hedera gate reads the Hedera guard's allowlist every cycle; the Tachi guard's allowlist and paused flag are checked by `scripts/tachi-cycle.mjs` right before it sends and by `npm run verify`.
- If the exact reasoning text cannot be written to HCS, the cycle marks `reasoningPublished:false` on its result (and tries a minimal `reasoning-missing` record); `npm run verify` reports that as a declared warning, not a mismatch. An attestation younger than 10 minutes with no result yet is reported as in flight (exit 2, run again).
- When the Hedera daily budget is used up, scheduled cycles hold until the 24h window resets; the guard's `lastReset` plus 24 hours is the reset time.
- An `analyst-attestation` without an executor attestation (HCS seq 40 and 41) is an orphan: the analyst signed a score for a decision that has no executor attestation, so the cycle ended after the analyst step. The cause of those two is not recorded in the log (no refusal record follows them). `verify` counts and labels orphans; an orphan is a missing step, not evidence that anything was changed.
- The Hedera daily cap (2,500,000) is shared with the two scripted demo ALLOW sends (400,000 + 100,000, no HCS attestation of their own, `scripts/demo-hedera.mjs`). The HCS-attested executed amounts plus those 500,000 equal the guard's `spentToday` in the current window; so part of the budget behind the many holds was used by demos, not by agent decisions.
- The Tachi leg's simulation passes a daily spent of 0 to `simulate`; the Tachi guard enforces its daily cap onchain, and `npm run verify` compares each receipt with the logged verdict, so a mismatch shows up there.
- The allowlist cannot be enumerated: the guard only answers `allowedTargets(address)` for a specific address, and `setTarget` emits no event. `npm run verify` checks the known vaults only; an extra allowlisted target would not be seen.
- Replay: the guard accepts any `bytes32` decisionHash and does not block reuse. `npm run verify` prints a warning when one attestation backs several executed txs (the two live forced sends share one).
- Between the final re-check and the transaction there is still a short window; the agent re-reads the mandate (ENS, hashes, limits, allowlist) and the paused flag of the Hedera guard right before sending (the Tachi cycle script checks the Tachi hash and limits in its gate at the start, and right before sending re-reads only the Tachi guard's paused flag and the vault allowlist) and aborts with a `policy-drift` HCS log, but only the guard enforces at execution time.
- Mandate change = new deployment. Changing the policy is `setPolicy` plus ENS plus a new genesis; the agent and `npm run watch:policy` treat any `setPolicy` after deployment as a refusal, so the supported path for a changed mandate is a new deployment and new genesis, not an in-place edit.
- Demo scale: the caps (1,000,000 per action, 2,500,000 per day) are accounting units, not real value.
- Tachi has no log of its own; its attestations are on Hedera HCS. `npm run verify` checks, for each Tachi tx, the attestation order in HCS, the decisionHash and the receipt status against the logged verdict. It does not check time order or decode the Tachi calldata.
- The cycle lock is per machine (a file with an owner token); two machines running cycles would not see each other.
- A target allowlisted by mistake that is not the vault (for example an EOA) makes `target.call` succeed with no money moved, and `ActionAllowed` still fires; `npm run verify` pins the guard to the known vault. A zero policy hash at construction would emit no `PolicyChanged` event; the gate would report `policy-events-empty` and run degraded (hash and limit comparisons still apply); the deployed guards were built with the real hash.
- The agent treats a stored `spentToday` as 0 once the 24h window has ended, because the guard only resets it inside the next allowed action.
- Tachi outage: by default the agent keeps running Hedera-only and logs `degraded: tachi-unreachable`; set `REIGN_REQUIRE_TACHI=1` to refuse instead. `npm run verify` labels such a run `MATCH (DEGRADED ...)`.
- The free LLM endpoint is rate limited (1 reply per 45 seconds per IP) and its model name can change. The model name is logged per decision, and the rule fallback is always logged when used.

## Verification and evidence

- `npm run judge` is the quick path (same as `npm run verify`). `npm run preflight` runs tests, verify, the policy watch, the bytecode check and a health check in one command.
- ENS identity: `npm run verify` also reads `reign.guard.hedera`, `reign.guard.tachi`, `reign.hcsTopic` and `agent-context` from ENS and compares them with `deployments.json`. The agent itself only reads `reign.policyHash` in its gate.
- Risk arithmetic check: `npm run verify` checks that each attested score is within 1 point of the weighted sum (rounding) of its logged components; the raw inputs are not stored, so the components themselves are not recomputed.
- Tachi cycle evidence: `scripts/tachi-cycle.mjs allow|deny` runs the agent path on Tachi Signet (ENS gate, live data, risk, an HCS attestation BEFORE the Tachi transaction, then the transaction, then an HCS result with the Tachi tx hash). One allow (`CYCLE-ALLOW`, HCS seq 23 and 24) and one deny above the per-action cap (`CYCLE-DENY-LIMIT`, HCS seq 25 and 26) are recorded in `deployments.json`, and `npm run verify` links each Tachi tx to its attestation (same decisionHash, lower seq, one result per attestation, hash recomputed, receipt status equals the logged verdict). The decision in these two cycles is scripted (logged as model `scripted`), not LLM-sized. The attestation itself lives on Hedera HCS, not on Tachi: the Tachi guard has no log path, and adding one would need a new contract. Tachi is a signet with a mock vault.
- Model-decided Tachi cycle (`node scripts/tachi-cycle.mjs auto`, nothing scripted): model `gpt-6-luna-classic` sized the move, attestation HCS seq 31, Tachi tx `0x3ad21aede33f746266ac1f23a81f9cf3a784f772526e6f9a144f4e4c99bc8dee` (status 1), result seq 32. Attack scene `deny-target` (scripted, a target that is not the allowlisted vault): attestation seq 33, tx `0xad0aec0c3fbceeb6109b68e27ddb462d599a9ec56227dc0c4b68830349d7a49e` reverted (status 0), result seq 34. `npm run verify` links all five Tachi txs (2 allow, 3 deny; the fifth is the deny-limit cycle at attestation seq 38, result seq 39, tx `0x78f336893f880a11b9d2c1e350967c2e17296e84fcf271d830c82508db4f4222`, status 0). The Tachi vault state is a mock; the first Tachi cycles above are scripted and labelled so.

Further notes (units, Cancun evidence, dashboard dependencies, comment errata, policy-event degradation) are in `specs/errata.md`.

## Threat model in short

- Compromised agent key: it can only propose inside the caps (per action and per 24h window, up to 2x at a window boundary) to the allowlisted vault. It cannot change policy or call the vault. An honest agent attests every action to HCS before sending it; a compromised key need not attest, and the caps are then the only limit.
- Compromised admin key: it can change the policy and caps. The agent then sees a hash or limit mismatch and refuses, but an attacker who also controls the agent key is not stopped by the contract.
- RPC quorum is for availability, not trust: public RPCs are assumed honest. Partial redundancy: ENS is read through two Sepolia RPCs (they must agree; one down = logged degraded mode, disagreement = refuse) and the Hedera guard hash through Hashio and the mirror node (same rule). The HCS topic and the Tachi daemon are single sources.

The agent checks the Hedera guard's `PolicyChanged` events (mirror node) in its gate on every cycle and refuses if `setPolicy` was used after deployment (`policy-changed-after-deploy`, logged to HCS). `npm run watch:policy` is the same check as a manual command (exit 1 on a change). Nothing runs between cycles; there is no separate alerting service.

Full technical spec: `specs/architecture.md`.

See `AI-USAGE.md` for how AI was used, `decisions.md` for design decisions, `specs/` (including `specs/errata.md`) and `prompts/`.
