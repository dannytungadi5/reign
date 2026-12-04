# Reign: likely judge questions and short answers

**What is Reign in one sentence?**
An AI agent manages a vault, and it can only act inside a public mandate that is enforced by a smart contract on two chains and logged in a hash chain anyone can verify.

**Why ENS for the mandate?**
ENS gives the agent a public name and a place to publish the mandate hash that anyone can resolve. The agent reads its own `reign-agent.eth` record before every cycle and compares it with both guard contracts and the HCS genesis message. If someone changes the record, the agent refuses to act and logs `mandate-mismatch`. So ENS is part of the control loop, not a profile page. Demo: `npm run demo:mismatch`.

**How does the guard hold the agent back?**
The agent key can only call `proposeAndExecute` on the guard. The guard checks target allowlist, risk threshold, per-action cap and a rolling daily cap, then builds the vault call itself. A violation reverts onchain. The agent key cannot call the vault directly and cannot change the policy; we show both attempts reverting.

**How does the agent decide?**
Live price and volume data (CoinGecko, cached) become a deterministic risk score (0.40 volatility, 0.30 liquidity, 0.30 momentum). An LLM at temperature 0 sizes the move, or holds. If the LLM fails, a deterministic rule runs and the log says `rule-fallback`. The LLM cannot override the guard.

**Why Hedera HCS?**
It gives a public, timestamped audit trail. We hash-chain messages (each carries the sha256 of the previous raw message), write the decision commitment before the transaction, and let anyone recompute the chain from mirror-node bytes (`npm run verify`, or the dashboard in your browser). HCS is evidence. Enforcement is the guard.

**Why Tachi?**
Tachi runs the same EVM contract on Bitcoin Signet. We deploy the identical artifact there and show an allowed action and rejected actions onchain, paid with Tachi VTXOs. Tachi and Hedera runtime bytecode is byte-identical (`npm run verify:bytecode`).

**What if the agent's data or LLM is wrong?**
The guard still bounds the damage: caps, allowlist, risk threshold. Stale data (older than 30 minutes) makes the agent refuse. LLM errors fall back to rules, logged.

**Who can change the mandate?**
The admin key, through `setPolicy`, which emits `PolicyChanged(old, new)`. The agent re-checks ENS, guards and HCS every cycle, so a change that is not published everywhere makes the agent stop. This is a trust assumption on the admin and we say so.

**What is real and what is mock?**
Real: contracts, transactions, ENS records, HCS messages, 1 real testnet HBAR in the Hedera vault, live market data, a live LLM call. Mock: the vault (two accounting balances, no live DeFi venue). Everything is on testnets.

**What did AI write?**
Most of the code was written by an AI coding agent under human direction. `AI-USAGE.md` lists it per file. The human set the idea, the mandate design and limits, and approved every account, key and deployment, and narrates the video.

**How do I verify it in a minute?**
`git clone https://github.com/dannytungadi5/reign && cd reign && npm i && npm run verify`. Expected: `MANDATE MATCH` and `HCS hash chain VERIFIED`. Live dashboard: https://dannytungadi5.github.io/reign/dashboard/. Hosted MCP: https://reign-46bf.onrender.com/mcp (free host, may take up to 50 seconds to wake).

**What would you do next?**
Mainnet ENS, a real venue (for example SaucerSwap on Hedera) behind the guard, multisig admin, ERC-8004 or HCS-14 identity, and a signed policy update flow with a timelock.
