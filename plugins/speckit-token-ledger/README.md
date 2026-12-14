# speckit-token-ledger

A Claude Code plugin that records how many tokens (and roughly how many dollars) each spec-kit
feature cost. For every feature it writes `specs/<NNN-feature>/token-usage.json` next to `spec.md`,
with one line item per step run (`specify`, `clarify`, `plan`, `tasks`, `implement`, ...) per session,
and a `totals` object at the bottom.

No configuration and no dependencies. It needs `node` (18+) on the machine.

## Install (per machine)

Installed from the [yn-claude-plugins](../../README.md) marketplace:

```
/plugin marketplace add yoavniran/yn-claude-plugins
/plugin install speckit-token-ledger@yn-claude-plugins
```

For spec-kit repos, choose **project scope** ("install for all collaborators"): it adds the plugin to the
repo's `.claude/settings.json`, so sessions in other projects never load it. That file only takes effect
once it's committed to the default branch, so run the install from the main checkout, not from inside a
worktree, and commit the settings change. Otherwise the setting stays in that one worktree's uncommitted
file and disappears with it, and sessions in the main checkout and in other worktrees record nothing.

If the repo is private, `git` on that machine must be able to clone it (SSH key or `gh auth login`).
To try it from a local checkout instead: `claude --plugin-dir /path/to/yn-claude-plugins/plugins/speckit-token-ledger`.

Update later with `/plugin marketplace update yn-claude-plugins`.

## What gets counted

- A session is charged to a feature once one of its tool calls references a path under
  `specs/<NNN-name>/` in a repo that has `.specify/` (reading, writing or editing spec files, running
  a command on them). From then on the whole session counts, from its first message. Sessions in
  the same repo that never touch a spec folder are not counted.
- A new line item starts at every `speckit-*` skill run, whether you type `/speckit-plan` or Claude
  invokes the skill. Turns before the first command in a session ("continue implementing") continue
  the last step already recorded for that feature and are marked `"continued": true`. If there is
  none, they join the session's first step.
- Subagent usage (e.g. `speckit-worker` during implement) is included and charged to the step that
  was active when it ran.
- Each line item records `machine` (hostname) and `account` (Claude login email and organization from
  `~/.claude.json`, or the auth method when there is no login).

## The file

```jsonc
{
  "spec": "044-card-avatar",
  "note": "...",
  "entries": [
    {
      "id": "<session-id>#2",
      "step": "plan",
      "startedAt": "...", "endedAt": "...",
      "sessionId": "...",
      "machine": "work-mbp",
      "account": { "email": "...", "organization": "..." },
      "models": { "claude-opus-5-5": { "input": 0, "output": 0, "cacheWrite5m": 0, "cacheWrite1h": 0, "cacheRead": 0, "costUSD": 0 } },
      "tokens": { "input": 0, "output": 0, "cacheWrite": 0, "cacheRead": 0, "total": 0 },
      "costUSD": 0
    }
  ],
  "totals": { "entries": 0, "sessions": 0, "tokens": {}, "costUSD": 0, "byStep": {}, "byModel": {}, "byMachine": {} }
}
```

`costUSD` is an estimate from the list prices in `scripts/pricing.json` (first-party API rates).
Models missing from that table get `costUSD: null` and are listed in `unpricedModels`; add them to
the table to price them.

## Asking about usage

Ask Claude in plain language. The `token-usage` skill picks the question up (or run
`/speckit-token-ledger:token-usage`):

- "how much did this spec cost so far?" (the spec of the current branch or worktree)
- "token usage for spec 42", "what did card-avatar cost per step?"
- "show token usage in the first 10 days of December"
- "show token usage on the last 3 specs"

It runs `scripts/report.mjs`, which reads every `specs/*/token-usage.json` in the repo and its git
worktrees, so specs still in progress on a worktree are included. You can run it directly too:

```
node scripts/report.mjs [--spec <number|name>]... [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--last N] [--all] [--cwd <dir>]
```

## How it works

The `Stop` and `SessionEnd` hooks run `scripts/ledger.mjs`. It re-reads the session transcript and
its subagent transcripts, and replaces that session's line items in the ledger. Running it again is
harmless. Errors never interrupt Claude Code; they go to `~/.claude/speckit-token-ledger.log`.

### Committing the ledger

When Claude runs `git commit`, a `PreToolUse` hook refreshes the ledger first and `git add`s it, so
every commit Claude makes during spec work includes `token-usage.json`. Claude is told the file was
staged on purpose. The turn that makes the commit is still recorded afterwards, so a small change
to the file stays uncommitted at the end. The next commit picks it up.

Commits that bypass Claude's Bash tool (your own terminal, scripts that call git internally) don't
stage it. Neither does `git commit <paths>`, which commits only the named paths.

## Develop

```
pnpm test
```
