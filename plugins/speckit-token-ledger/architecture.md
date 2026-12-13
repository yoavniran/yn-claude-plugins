# Architecture

## Pieces

- `hooks/hooks.json`: runs `scripts/ledger.mjs` on `Stop` (after every turn), `SessionEnd`, and
  `PreToolUse` for Bash (it acts only on `git commit`).
- `scripts/ledger.mjs`: reads the hook's stdin (`session_id`, `transcript_path`), analyzes the
  transcript, and writes `specs/<feature>/token-usage.json`.
- `scripts/pricing.json`: list prices used for the cost estimate.
- `skills/token-usage/SKILL.md` + `scripts/report.mjs`: read-only queries over the ledgers (current spec,
  spec number or name, date range, last N specs). The skill maps a question to flags; the script does the math.

## Data flow

1. Load `<session>.jsonl` plus `<session>/subagents/agent-*.jsonl` (subagent usage is only in those files).
2. Count each `assistant` line's `message.usage` once per `message.id`. Claude Code writes one line per
   content block, each with the same usage. `api-request-blob` and other line types are ignored.
3. Split the session into runs at every speckit invocation: a `Skill` tool_use with
   `input.skill = speckit-*`, or a typed `<command-name>/speckit-*</command-name>` user line.
   Subagent messages go to the run active at their timestamp.
4. Each run is assigned to the first spec it writes (Write/Edit/MultiEdit/NotebookEdit), else the first
   spec it references in a tool_use input (`specs/NNN-name/` under a root with `.specify/`, which also
   works in git worktrees). Writes win because `specify` reads an older spec as a template before
   creating the new one. Runs without a reference inherit from the previous run, and leading runs from the next.
5. For each spec touched, drop this session's old line items, add the new ones, and recompute `totals`.

## Decisions

- **Plugin hooks, not a skill or a spec-kit extension.** Only Claude Code hooks see the transcript
  and its token usage. A skill runs only when invoked. Spec-kit extensions live per repo and have
  no access to usage.
- **Spec from paths, not `.specify/feature.json`.** Not every spec-kit version or repo writes
  `feature.json`, and it stays set after work ends. Path references double as the "this session
  works on the spec" gate.
- **Recompute per session, never accumulate.** The hook runs after every turn. Replacing the
  session's items keeps that idempotent and counts the whole session from its start.
- **Line items per session.** They let each item carry its own machine and account. Per-step sums are
  in `totals.byStep`.
- **Only the current session is rewritten.** Old transcripts are purged by Claude Code, so other
  sessions' items are kept as recorded.
- **Queries read ledgers, not transcripts.** Transcripts get purged and may live on another machine; the
  ledgers are the record. The report reads every git worktree's `specs/`, because an in-progress spec's
  ledger lives on its worktree until merged. Copies of one ledger are merged by entry id, and the copy with
  the later `endedAt` wins.
- **Current spec from the branch or worktree name.** spec-kit names both `NNN-short-name`, and that works
  in a fresh session without reading any transcript.
- **Stage the ledger before Claude's commits rather than auto-committing.** The ledger changes after
  every turn, so it was always left dirty. A `PreToolUse` hook on `git commit` refreshes and stages it, so
  it lands in the commits Claude already makes. The commit turn's own usage stays uncommitted until the
  next commit. Amending or making ledger-only commits from a hook would rewrite or clutter history.
