---
name: account
description: Show or change who the speckit token ledger records as "account" in token-usage.json (nothing, a custom name/email, or the Claude account), for this project or for all projects. Use when the user asks to set, change or remove the name, email or account in the token ledger.
---

# Token ledger account

The ledger is committed to the repo, so never pick an identity for the user. Take the choice from their
request, or ask:

1. **Nothing** (`none`)
2. **Custom** (`custom`): a name, an email, or both. Ask for the values.
3. **Claude account** (`claude`): the name and email of the logged-in Claude account

## Warn before recording an identity

Before you set `claude` or `custom`, tell the user what will be committed: with `claude`, the full name and login
email of their Claude account; with `custom`, the values they gave. Anyone who can read the git remote will see it
(everyone, if the repo is public), and once pushed it stays in the git history even after going back to `none`. For
`claude`, set it only after they confirm, even if they asked for it by name, and offer `custom` as the alternative.
When you ask which choice they want, put this warning in the `claude` option's description; picking it then confirms it.

## Where it applies

Follow the user if they say so. Otherwise follow how the plugin is installed: find
`speckit-token-ledger@...` in `claude plugin list --json`. With `scope` `project` or `local` for this
project, change this project. With `user`, change all projects.

**This project** (all its worktrees, only this user on this machine). Run from the repo:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/account.mjs"                    # show
node "${CLAUDE_PLUGIN_ROOT}/scripts/account.mjs" none
node "${CLAUDE_PLUGIN_ROOT}/scripts/account.mjs" custom --name "Jane" --email "jane@example.com"
node "${CLAUDE_PLUGIN_ROOT}/scripts/account.mjs" claude
node "${CLAUDE_PLUGIN_ROOT}/scripts/account.mjs" default            # drop the project's choice, follow all projects
```

It applies from the next turn.

**All projects** without their own choice, with the plugin id from the list. `--json` shows the current values:

```
claude plugin configure <id> --json
echo '{"account_mode":"custom","account_name":"Jane","account_email":""}' | claude plugin configure <id> --values-stdin
```

It applies after Claude Code restarts. If this project has its own choice, say that it still wins here.

Finish by telling the user what is recorded now and where it applies. Sessions already recorded keep their
account, except that `none` drops it from this machine's usage when a ledger is next written.
