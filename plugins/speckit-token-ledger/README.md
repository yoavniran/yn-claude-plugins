# speckit-token-ledger

A Claude Code plugin that records how many tokens (and roughly how many dollars) each spec-kit
feature cost. For every feature it writes `specs/<NNN-feature>/token-usage.json` next to `spec.md`,
with one line item per step run (`specify`, `clarify`, `plan`, `tasks`, `implement`, ...) per session,
and a `totals` object at the bottom.

No dependencies. It needs `node` (18+) and Claude Code 2.1.271 or later on the machine. The only setting is
[who to record](#account).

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

- Only spec work counts: `speckit-*` steps, and turns without a step on the spec's own branch, i.e. one
  that contains the spec's folder name (`042-user-login`, `feat/042-user-login-pr2`). The session must
  also reference a path under `specs/<NNN-name>/` in a repo that has `.specify/`.
- Fixes don't count. Once a spec is merged, work on a `fix/...` branch (or `main`, or any other branch) adds
  nothing to it, even if it reads or edits the spec's files. In a session that also ran speckit
  steps, counting stops when it leaves the spec's branch and resumes if it returns. A fix made on the spec's own
  branch still counts, and so does running a `speckit-*` step again.
- A run belongs to the first spec it writes, else to the spec of the branch, else to the first it reads.
- A new line item starts at every `speckit-*` skill run, whether you type `/speckit-plan` or Claude
  invokes the skill. Turns before the first command in a session ("continue implementing" on the
  spec's branch, or the lead-in to a step) continue the last step already recorded for that feature and
  are marked `"continued": true`. If there is none, they join the session's first step.
- Subagent usage (e.g. `speckit-worker` during implement) is included and charged to the step that
  was active when it ran.
- Each line item records `machine` (hostname), and `account` only if you [turn it on](#account).

## Account

By default the ledger doesn't say who did the work, because the file is committed. The choices are:

| `account_mode` | Recorded as `account` |
| --- | --- |
| `none` (also when not set) | nothing |
| `custom` | `account_name` and/or `account_email`, whichever you fill in |
| `claude` | the name and email of the logged-in Claude account; nothing if there is none (API key, Bedrock, ...) |

> **Privacy:** `claude` commits your Claude account's full name and login email. Anyone who can read the git remote
> sees them (everyone, if the repo is public), and they stay in the git history even if you switch back to `none`.
> Use `custom` to control exactly what is recorded.

`/plugin install` asks for it. Change it at any time:

- **For one project:** `/speckit-token-ledger:account`, or ask Claude ("record my name in the token ledger"). It covers
  the repo and its worktrees, applies from the next turn, and wins over the setting for all projects.
- **For all projects:** `/plugin configure speckit-token-ledger@yn-claude-plugins` or `/config`, then restart Claude Code.

The skill picks one project or all projects by the scope the plugin is installed in, unless you say which. The
answer given on install is always for all projects, because Claude Code stores plugin options per user.

`claude plugin install` in a shell doesn't ask. Pass the options instead:

```
claude plugin install speckit-token-ledger@yn-claude-plugins --config account_mode=custom --config account_name="Jane"
```

Both settings are yours alone, under `~/.claude`; collaborators make their own choice. A change applies to the
current and later sessions. Sessions already recorded keep their account, except that `none` also drops it from this
machine's usage the next time it is written to a ledger. It doesn't remove it from git history.

## The file

```jsonc
{
  "spec": "042-user-login",
  "note": "...",
  "entries": [
    {
      "id": "<session-id>#2",
      "step": "plan",
      "startedAt": "...", "endedAt": "...",
      "sessionId": "...",
      "machine": "work-mbp",
      "account": { "name": "...", "email": "..." }, // only if configured
      "models": { "claude-opus-5-5": { "input": 0, "output": 0, "cacheWrite5m": 0, "cacheWrite1h": 0, "cacheRead": 0, "costUSD": 0 } },
      "tokens": { "input": 0, "output": 0, "cacheWrite": 0, "cacheRead": 0, "total": 0 },
      "costUSD": 0
    }
  ],
  "totals": { "entries": 0, "sessions": 0, "tokens": {}, "costUSD": 0, "byStep": {}, "byModel": {}, "byMachine": {}, "byAccount": {} }
}
```

`byAccount` groups by email, or by name when there is no email, and puts entries without an account under
`unknown`. It is left out when no entry has an account.

`costUSD` is an estimate from the list prices in `scripts/pricing.json` (first-party API rates).
Models missing from that table get `costUSD: null` and are listed in `unpricedModels`; add them to
the table to price them.

## Asking about usage

Ask Claude in plain language. The `token-usage` skill picks the question up (or run
`/speckit-token-ledger:token-usage`):

- "how much did this spec cost so far?" (the spec of the current branch or worktree)
- "token usage for spec 42", "what did user-login cost per step?"
- "show token usage in the first 10 days of December"
- "show token usage on the last 3 specs"
- "who spent what on spec 42?" (if [accounts](#account) are recorded)

It runs `scripts/report.mjs`, which reads every `specs/*/token-usage.json` in the repo and its git
worktrees, plus this machine's usage that is not committed yet, so specs still in progress are included. You can run it directly too:

```
node scripts/report.mjs [--spec <number|name>]... [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--last N] [--all] [--cwd <dir>]
```

## How it works

The `Stop` and `SessionEnd` hooks run `scripts/ledger.mjs`. It re-reads the session transcript and
its subagent transcripts, and saves that session's line items in
`~/.claude/speckit-token-ledger/pending/<session-id>.json`. The repo is not touched. Running it again is
harmless. Errors never interrupt Claude Code; they go to `~/.claude/speckit-token-ledger.log`.

### Committing the ledger

When Claude runs `git commit` during spec work, a `PreToolUse` hook writes the pending usage of that spec,
from every session on the machine, to `token-usage.json` and `git add`s it. Claude is told what was
staged and why. Nothing changes in the checkout between commits, so it stays clean. Usage after a
session's last commit goes into the next commit on that spec from the same machine. If there is none,
it stays in the pending file, where only reports on that machine see it.

The ledger is written only in the checkout being committed. A command that commits in another one
(`git -C <other>`, `cd <other> && git commit`) is skipped, and the usage stays pending.

Commits that bypass Claude's Bash tool (your own terminal, scripts that call git internally) don't
include it. Neither does `git commit <paths>`, which commits only the named paths.

## Develop

```
pnpm test
```
