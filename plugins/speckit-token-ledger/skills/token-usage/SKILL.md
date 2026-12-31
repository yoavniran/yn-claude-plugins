---
name: token-usage
description: Report how many tokens and estimated USD spec-kit features cost, from the token-usage.json ledgers in specs/. Use when the user asks what the current spec cost, what spec 042 cost, token usage between dates ("first 10 days of December", "last week"), for the last N specs, per step, per machine, per model or per person/account.
---

# Spec token usage

Run the report script from the repo (or any of its worktrees). It reads every
`specs/*/token-usage.json` in the repo and its git worktrees, plus this machine's usage that is not
committed yet, and prints JSON.

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/report.mjs" [flags]
```

Map the question to flags:

| Question | Flags |
| --- | --- |
| "this spec", "the current spec", no spec named | none (uses the spec of the current branch or worktree; all specs if there is none) |
| a spec by number or name ("spec 42", "user-login") | `--spec 42` / `--spec user-login` (repeatable) |
| a date range | `--since YYYY-MM-DD` and/or `--until YYYY-MM-DD` (inclusive, local dates) |
| "last 3 specs" | `--last 3` (highest spec numbers that have usage) |
| every spec | `--all` |

Flags combine (`--last 3 --since 2026-12-01`). Turn relative dates into absolute ones from
today's date: "first 10 days of December" is `--since 2026-12-01 --until 2026-12-10` in the
current year.

## Presenting the result

- Lead with the answer: total tokens and estimated cost (`totals`) for what was asked, and the
  date range covered.
- With several specs, show a table: spec, tokens, cost, first/last activity.
- Add a per-step breakdown (`totals.byStep`) for a single spec, and per-machine (`byMachine`),
  per-model (`byModel`) or per-account (`byAccount`) only when there is more than one, or when asked.
- `byAccount` is keyed by email, or name when there is no email; `unknown` is usage without an account. If it
  is missing, no account was recorded: `/speckit-token-ledger:account` turns it on for future usage.
- `scope` in the output says whether the current spec was used. If it fell back to all specs,
  say no current spec was detected.
- `costUSD` is an estimate from list prices. A `null` cost means a model is missing from
  `scripts/pricing.json`.
- If the output has `error`, report it. Ledgers only exist for specs worked on while the plugin
  was installed.
- Usage from the current session is recorded after each turn, so the current turn is not included.
