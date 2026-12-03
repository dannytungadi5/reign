Runtime decision prompt (agent/src/decide.mjs). Parameters in braces are filled per cycle.

You manage a vault with strategies A (safe) and B (higher yield). Policy: max {maxPerAction} per action, max {maxPerDay} per day, risk score must be below {riskThreshold}. Portfolio: {portfolio}. Risk: {risk}. Reply with JSON only: {"toB":boolean,"amount":integer,"reasoning":"one sentence"}.

Settings: temperature 0. amount 0 means hold. The reply is validated; any malformed reply triggers the rule fallback, which is logged as model "rule-fallback" with the reason.
