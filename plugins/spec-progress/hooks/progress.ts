import type { Area, Phase, Progress, Segment, Stage } from '../types'

const TASK_RE = /^\s*[-*]\s+\[([ xX])\]\s+(\**T\d{3,}.*)$/
const PATH_RE = /(?:[\w@.-]+\/)+[\w@.-]+/
const STEP_RE = /^(?:[\w-]+:)?speckit[-.]([\w.-]+)$/

/** `plan` for `speckit-plan`, `speckit.plan` or `plugin:speckit-plan`. */
export const stepOf = (command: string): string | null => command.match(STEP_RE)?.[1] ?? null

/** The spec folder that holds a file, e.g. `/repo/specs/069-x` for `/repo/specs/069-x/checklists/a.md`. */
export const specDirOf = (filePath: string): string | null => filePath.match(/^(.*\/specs\/[^/]+)\/./)?.[1] ?? null

/** `apps/web/src/a.ts` -> `apps/web`: the part of the codebase a task names first. */
function areaOf(task: string): string | null {
  const parts = task.match(PATH_RE)?.[0].split('/') ?? []
  if (parts.at(-1)?.includes('.')) parts.pop()
  return parts.slice(0, 2).join('/') || null
}

const cleanTitle = (heading: string) =>
  heading.replace(/^Phase\s+[\w.]+\s*[:–—-]\s*/i, '').replace(/\s*\((?:Priority|Blocking|Shared)\b.*$/i, '').trim()

export function parseTasks(markdown: string): { phases: Phase[]; areas: Area[]; nextTask: string | null } {
  const phases: Phase[] = []
  const areas = new Map<string, number>()
  let nextTask: string | null = null
  let phase: Phase = { title: 'Tasks', done: 0, total: 0 }
  phases.push(phase)

  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+)$/)?.[1]
    if (heading) {
      phase = { title: cleanTitle(heading), done: 0, total: 0 }
      phases.push(phase)
      continue
    }
    const [, mark, task] = line.match(TASK_RE) ?? []
    if (!mark || !task) continue
    phase.total += 1
    if (mark === ' ') {
      nextTask ??= task
      continue
    }
    phase.done += 1
    const area = areaOf(task)
    if (area) areas.set(area, (areas.get(area) ?? 0) + 1)
  }

  return {
    phases: phases.filter(p => p.total > 0), // drops `## Dependencies`, `## Notes` and the like
    areas: [...areas].map(([path, done]) => ({ path, done })).sort((a, b) => b.done - a.done),
    nextTask,
  }
}

/** `spec`, `tasks`: file contents, null while the file does not exist. */
export function buildProgress(dir: string, spec: string | null, hasPlan: boolean, tasks: string | null): Progress {
  const parsed = parseTasks(tasks ?? '')
  const { done, total } = countTasks(parsed.phases)
  const stages: Stage[] = [
    { name: 'specify', isDone: spec !== null },
    // clarify is optional: listed only once it has run
    ...(/^## Clarifications/m.test(spec ?? '') ? [{ name: 'clarify', isDone: true }] : []),
    { name: 'plan', isDone: hasPlan },
    { name: 'tasks', isDone: total > 0 },
    { name: 'implement', isDone: total > 0 && done === total },
  ]
  return { dir, name: dir.slice(dir.lastIndexOf('/') + 1), stages, ...parsed }
}

export const countTasks = (phases: readonly { done: number; total: number }[]) =>
  phases.reduce((sum, p) => ({ done: sum.done + p.done, total: sum.total + p.total }), { done: 0, total: 0 })

/** What the bar draws: the lifecycle stages until there are tasks, then one planning stretch and the task phases. */
export function segmentsOf({ phases, stages }: Progress): readonly Segment[] {
  if (phases.length === 0) return stages.map(s => ({ title: s.name, done: Number(s.isDone), total: 1 }))
  const planning = stages.filter(s => s.name !== 'implement')
  const done = planning.filter(s => s.isDone).length
  return [{ title: 'planned', done, total: planning.length, columns: '✓ planned'.length }, ...phases]
}

/** The phase being worked on: the first one started and unfinished, else the first unfinished. */
export const currentPhase = <T extends Phase>(phases: readonly T[]): T | undefined =>
  phases.find(p => p.done > 0 && p.done < p.total) ?? phases.find(p => p.done < p.total)
