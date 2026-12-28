import { describe, expect, test } from 'claude-code/testing'

import { paintBar, STYLES } from '../hooks/bar'
import { buildProgress, currentPhase, parseTasks, segmentsOf, specDirOf, stepOf } from '../hooks/progress'
import type { StyleName } from '../types'

const TASKS = `# Tasks: Last checked
## Format: \`[ID] [P?] [Story] Description\`
- **[P]**: can run in parallel

## Phase 1: Setup (Shared Infrastructure)
- [X] T001 Column in packages/db/src/schema/items.ts
- [x] T002 [P] New packages/db/src/index.ts

## Phase 2: User Story 1 — Confirm a card (Priority: P1) 🎯 MVP
### Tests for User Story 1
-   [x] T003 [US1] [unit] apps/web: cards/Card.test.tsx
### Implementation
-   [ ] T004 [US1] The date in apps/web/src/cards/Card.tsx

## Dependencies & Execution Order
- Phase 1: T001 first
`

describe('parsing', () => {
  test('counts tasks per phase, through sub-headings and wide list markers', async () => {
    const { phases, areas, nextTask } = parseTasks(TASKS)
    expect(phases).toEqual([
      { title: 'Setup', done: 2, total: 2 },
      { title: 'User Story 1 — Confirm a card', done: 1, total: 2 },
    ])
    expect(areas).toEqual([{ path: 'packages/db', done: 2 }, { path: 'apps/web', done: 1 }])
    expect(nextTask).toBe('T004 [US1] The date in apps/web/src/cards/Card.tsx')
    expect(currentPhase(phases)?.title).toBe('User Story 1 — Confirm a card')
  })

  test('before tasks exist the bar shows the lifecycle, and clarify only once it ran', async () => {
    const early = buildProgress('/r/specs/MM-12-x', '# Spec', false, null)
    expect(early.name).toBe('MM-12-x')
    expect(early.stages.map(s => s.name)).toEqual(['specify', 'plan', 'tasks', 'implement'])
    expect(segmentsOf(early).map(s => s.done)).toEqual([1, 0, 0, 0])
    const clarified = buildProgress('/r/specs/MM-12-x', '# Spec\n## Clarifications\n', true, null)
    expect(clarified.stages[1]).toEqual({ name: 'clarify', isDone: true })
  })

  test('reads spec folders and speckit steps', async () => {
    expect(specDirOf('/r/specs/069-x/checklists/a.md')).toBe('/r/specs/069-x')
    expect(specDirOf('/r/specs/README.md')).toBe(null)
    expect(specDirOf('/r/src/a.ts')).toBe(null)
    expect(stepOf('speckit-plan')).toBe('plan')
    expect(stepOf('speckit.tasks')).toBe('tasks')
    expect(stepOf('spec-progress')).toBe(null)
  })
})

test('every style fills exactly its columns, at any width and segment count', async () => {
  const many = Array.from({ length: 14 }, (_, i) => ({ done: i % 3, total: 2 + (i % 5), title: `P${i}` }))
  const planned = { title: 'planned', done: 3, total: 3, columns: 9 }
  for (const name of Object.keys(STYLES) as StyleName[]) {
    for (const segments of [many, [planned, ...many], [planned, many[0]!], [{ title: 'a', done: 0, total: 4 }], [{ title: 'a', done: 4, total: 4 }]]) {
      for (const width of [1, 2, 7, 41, 42, 120, 512]) {
        const { columns, rows, words, spans } = paintBar(segments, width, name)
        expect(words.length).toBe(columns * rows * 3)
        expect(spans.reduce((sum, s) => sum + s.width, spans.length - 1)).toBe(columns) // labels line up
        expect(words.every(w => Number.isInteger(w) && w >= 0)).toBe(true)
      }
    }
  }
})
