# Architecture

## Pieces

- `hooks/register.tsx`: the hooks. Finds the active spec, refreshes its progress, draws the band and the pane.
- `hooks/progress.ts`: pure parsing of `spec.md` / `tasks.md` into stages, phases, areas and the next task.
- `hooks/bar.ts`: pure painting of the four styles into terminal cells.
- `types/index.d.ts`: the contract for the state the drawings read (`progress`, `step`, `style`).

## Data flow

1. `session.start`, a branch switch, a speckit step, a Write/Edit under `specs/<name>/`, or `/spec-progress` picks the spec.
2. `refresh` reads the spec folder and updates the `progress` state; the band and pane redraw from it.
3. `turn.complete` refreshes again, to catch changes made by Bash or subagents.

## Decisions

- **A mod, not a skill or status line script.** Only a mod can draw a multi-row colored band and a pane,
  and it costs no tokens.
- **`tasks.md` checkboxes are the source of truth.** Spec-kit already ticks them, so there is no second
  record to keep in sync.
- **`.specify/feature.json` is read only on an explicit ask.** It stays set after work ends, so reading it
  at session start would show stale specs in unrelated sessions.
- **The branch is polled, every 3 seconds.** The engine has no event for a branch switch, and one can happen
  in another terminal. It's one `git branch --show-current`, in interactive sessions only.
- **No animation.** The bar changes only when progress does.
- **Raster on the terminal, `Progress` elsewhere.** Raster is terminal-only.
- **Failures are logged to the debug log only.** A display must not interrupt the session's work.
