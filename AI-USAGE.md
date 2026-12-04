# AI usage

Summary: AI-implemented, human-architected, owner review pending. AI tools were used heavily. The human owner set the idea, the mandate design, every product decision and the verification standard; an AI coding agent wrote most of the code under that direction.

## Where AI was used, by file

| Path | AI involvement |
|---|---|
| `contracts/` (PolicyGuard, MockVault, DecoyRebalancer) | Written by the AI coding agent from a human-approved spec (denial style, no immutables, guard-only path, fixed 24h-window daily cap). Compiled and tested against live chains. |
| `test/` | AI-written, run by the agent. |
| `scripts/` (deploy, demo, attack scenes, verify, ENS records, backtest) | AI-written, executed against live testnets by the agent; results are the onchain transactions in `deployments.json`. |
| `agent/` (ENS gate, data, risk, decision, HCS chain) | AI-written to the human-approved spec (`decisions.md`, `specs/`). |
| `mcp-server/`, `dashboard/` | AI-written. |
| `decisions.md` | AI-drafted, reviewed by the owner (2026-12-04). |
| `README.md` | AI-drafted. Final owner review pending (update this line after review). |
| Demo video narration | Human. |

## Human role

Project idea and name, choice of tracks and chains, the mandate design and limits, the decision to publish the policy hash in four places, account setup and approvals (faucets, accounts, keys), and the review of design options produced in several rounds with general-purpose LLM assistants before the build.

## Runtime AI

The agent calls a free LLM endpoint to size each move (temperature 0, model name recorded in every HCS attestation). A deterministic rule fallback runs if the LLM fails and is logged, never silent. The LLM cannot override the guard. Prompt: `prompts/decision.md`.

## Not AI

The policy hash, the guard's checks, and the hash chain verification are deterministic code.

## History

The git history was rewritten once on 2026-12-04 to unify committer names and emails to one noreply identity (`reign <reign@users.noreply.github.com>`). Three later commits (workflow edits made through the GitHub web editor) carry the owner's GitHub noreply identity, so the log now shows two identities. Commit order, count, dates, messages and every commit tree were not changed.
