# AI usage

- **Code**: written with an AI coding agent (Instinct, an autonomous assistant acting for the team) under the team's direction. The contracts, deploy scripts, agent loop, MCP server and dashboard were generated, run and verified by that agent against live testnets. Tests and onchain transactions are the evidence, not the generation.
- **Design review**: the architecture and threat model were reviewed in several rounds with general-purpose LLM assistants before the build. Their suggestions that shaped the code: revert-style denial on both chains, `setPolicy` admin-only, HCS topic with a submit key, raw-byte hash chaining, ENS checked every cycle.
- **Runtime AI**: the agent calls a free LLM endpoint to size each move (temperature 0, model name recorded in every HCS attestation). A deterministic rule fallback runs if the LLM fails, and the fallback is logged, never silent. The LLM cannot override the guard.
- **Prompt**: `prompts/decision.md`.
- **Not AI**: the policy hash, the guard's checks, and the hash chain verification are deterministic code.
