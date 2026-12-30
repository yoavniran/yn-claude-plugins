# Architecture

## Pieces

- `hooks/hooks.json`: runs `scripts/ledger.mjs` on `Stop` (after every turn), `SessionEnd`, and
  `PreToolUse` for Bash (it acts only on `git commit`).
- `scripts/ledger.mjs`: reads the hook's stdin (`session_id`, `transcript_path`), analyzes the
  transcript, and saves the usage in `~/.claude/speckit-token-ledger/pending/<session-id>.json`. On
  `git commit` it writes and stages `specs/<feature>/token-usage.json`.
- `skills/account/SKILL.md` + `scripts/account.mjs`: show or change who is recorded for a project.
- `scripts/pricing.json`: list prices used for the cost estimate.
- `skills/token-usage/SKILL.md` + `scripts/report.mjs`: read-only queries over the ledgers and the pending usage (current spec,
  spec number or name, date range, last N specs). The skill maps a question to flags; the script does the math.

## Data flow

1. Load `<session>.jsonl` plus `<session>/subagents/agent-*.jsonl` (subagent usage is only in those files).
2. Count each `assistant` line's `message.usage` once per `message.id`. Claude Code writes one line per
   content block, each with the same usage. `api-request-blob` and other line types are ignored.
3. Split the session into runs at every speckit invocation: a `Skill` tool_use with
   `input.skill = speckit-*`, or a typed `<command-name>/speckit-*</command-name>` user line.
   Subagent messages go to the run active at their timestamp.
4. Each run is assigned to the first spec it writes (Write/Edit/MultiEdit/NotebookEdit), else the first it
   references on that spec's branch, else the first it references in a tool_use input (`specs/NNN-name/`
   under a root with `.specify/`, which also works in git worktrees). Writes win because `specify` reads an
   older spec as a template before creating the new one. Steps without a reference inherit from the
   previous run, and the lead-in to the first step from that step.
5. Lines that are not spec work are dropped, by the transcript's `gitBranch`: a step's lines count until the
   session leaves the spec's branch, other lines only on that branch or as the lead-in to a step.
   Subagent lines follow the main session's branch at that time.
6. The session's line items replace its pending file, keyed by repo (the shared git dir) and spec.
7. On `git commit`, for the spec the session is working on: replace the pending sessions' items in the
   ledger of the checkout being committed, recompute `totals`, and stage it.

## Decisions

- **Plugin hooks, not a skill or a spec-kit extension.** Only Claude Code hooks see the transcript
  and its token usage. A skill runs only when invoked. Spec-kit extensions live per repo and have
  no access to usage.
- **Spec from paths, not `.specify/feature.json`.** Not every spec-kit version or repo writes
  `feature.json`, and it stays set after work ends.
- **Charge only on evidence of spec work: a speckit step or the spec's branch.** A path reference alone charged
  specs for fixes and unrelated sessions. Checking whether the spec is merged doesn't work: spec
  documents often merge before the implementation, multi-PR specs merge in parts, and `tasks.md` is rarely fully ticked.
- **Recompute per session, never accumulate.** The hook runs after every turn. Replacing the
  session's items keeps that idempotent and counts the whole session from its start.
- **Line items per session.** They let each item carry its own machine and optional account. Per-step sums are
  in `totals.byStep`.
- **Only the current session is rewritten.** Old transcripts are purged by Claude Code, so other
  sessions' items are kept as recorded.
- **Queries read ledgers, not transcripts.** Transcripts get purged and may live on another machine; the
  ledgers are the record. The report reads every git worktree's `specs/` and the pending usage, because an in-progress spec's
  ledger lives on its worktree until merged. Copies of one ledger are merged by entry id, and the copy with
  the later `endedAt` wins.
- **Current spec from the branch or worktree name.** spec-kit names both `NNN-short-name`, and that works
  in a fresh session without reading any transcript.
- **Write the ledger only at commit time.** Writing it after every turn left the checkout dirty after each
  commit, which blocked `git pull --ff-only`. Usage now waits outside the repo, and a `PreToolUse` hook on
  `git commit` adds it to the commits Claude already makes. Amending or making ledger-only commits from
  a hook would rewrite or clutter history. Pending files are kept after a commit, because the commit can still fail;
  merging them again changes nothing.
- **Write only in the checkout being committed.** Tool paths only name the spec. Writing where they point
  staged ledgers in the main checkout from worktree sessions.
- **No account in the ledger unless the user opts in.** It is committed, possibly to a public repo. The choice is a
  plugin `userConfig` option, because Claude Code then asks for it on install and passes it to the hooks as
  `CLAUDE_PLUGIN_OPTION_*`. It is `required` without a `default` because the install dialog opens only then.
- **Per-project account choices in `~/.claude/speckit-token-ledger/accounts.json`, keyed by repo.** Claude Code stores
  plugin options per user only. A file in the repo would let a cloned repo turn on recording someone's email, and an
  uncommitted one would be missing in worktrees. The account is saved with the pending usage, so
  each session keeps the login it ran under; with `none`, the commit hook strips it from all pending usage.
