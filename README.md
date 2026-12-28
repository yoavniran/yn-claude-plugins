# yn-claude-plugins

A Claude Code plugin marketplace.

## Install

```
/plugin marketplace add yoavniran/yn-claude-plugins
/plugin install <plugin>@yn-claude-plugins
```

Update later with `/plugin marketplace update yn-claude-plugins`.

## Plugins

| Plugin | What it does |
| --- | --- |
| [speckit-token-ledger](plugins/speckit-token-ledger) | Records token usage and estimated cost per spec-kit step into `specs/<feature>/token-usage.json`. |
| [spec-progress](plugins/spec-progress) | Shows how the active spec is progressing: a styled progress bar above the prompt, and a pane with phases and where work was done. |

## Develop

CI runs these on every pull request:

```
claude plugin validate --strict .
claude plugin validate --strict plugins/<plugin>
node scripts/check-plugins.mjs
node --test "scripts/*.test.mjs" "plugins/*/test/*.test.mjs"
```
