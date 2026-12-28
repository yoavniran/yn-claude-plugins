# spec-progress

A Claude Code mod that shows how the active spec-kit spec is progressing.

- **Above the prompt:** a progress bar, the phase names under it, then the spec name, the running speckit
  step, percent implemented, tasks done and the current phase. Before `tasks.md` exists, the bar shows the lifecycle stages instead
  (specify, clarify if it ran, plan, tasks, implement).
- **`/spec-progress`:** a pane with every phase and its task count, the folders that completed tasks name
  ("Where work was done"), the next open task, and the bar style buttons.

It only draws for you: the band and pane add nothing to the model's context, and no spec file is written.
(Running `/spec-progress` in the middle of a turn can leave its one-line reply in the context.)

## Reading the bar

- The short first stretch, `planned`, is the work before implementation: specify, clarify, plan, tasks.
- Each stretch after it is a phase of `tasks.md`, in order. A wider one has more tasks.
- Color is finished work, filling each phase from its left. Grey is work still to do.
- The percent counts tasks only, not the planning. In a narrow terminal the phases merge into one stretch.

## Bar styles

Pick one in the `/spec-progress` pane. The choice is kept across sessions.

| Style | Rows | Look |
| --- | --- | --- |
| `ridgeline` (default) | 2 | A smooth hill per phase; completed work is lit |
| `aurora` | 1 | A gradient ribbon, split by phase |
| `filament` | 1 | A thin glowing wire with a joint per phase |
| `stardust` | 2 | A braille particle field that fills with stars |

Styles need a truecolor terminal. The desktop app, VS Code and mobile draw their own standard bar.

## Install

```
/plugin marketplace add yoavniran/yn-claude-plugins
/plugin install spec-progress@yn-claude-plugins
```

To try it from a local checkout: `claude --plugin-dir /path/to/yn-claude-plugins/plugins/spec-progress`.

## Which spec is shown

1. The spec the git branch is named after (`069-x`, `feature/069-x`, `worktree-069-x`). A branch switch is
   noticed within 3 seconds, wherever it was made; on a branch with no spec, the bar goes away.
2. A spec whose files the session writes or edits.
3. On a speckit step or `/spec-progress` with no spec yet: the branch, then `.specify/feature.json`.

With none of these, nothing is drawn.

## Limits

- "Where work was done" comes from the first path in each checked task's text, not from git. A task that
  names no path, or a folder that doesn't exist, isn't listed.
- Changes made through Bash or outside the session show up at the end of the next turn.

## Development

```
claude plugin validate plugins/spec-progress
claude plugin test plugins/spec-progress
```
