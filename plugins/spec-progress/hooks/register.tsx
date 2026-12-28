import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput } from 'claude-code'

import type { Progress, Segment, StyleName } from '../types'
import { paintBar, STYLES } from './bar'
import { buildProgress, countTasks, currentPhase, segmentsOf, specDirOf, stepOf } from './progress'

const PANE = 'spec-progress'
const BRANCH_CHECK_MS = 3000
const DEFAULT_STYLE: StyleName = 'ridgeline'
const STYLE_NAMES = Object.keys(STYLES) as StyleName[]

type BarSite = RenderInput<'AbovePrompt'> | RenderInput<'Pane'>

const progress = atom({ plugin: 'spec-progress', key: 'progress' } as const, null)
const step = atom({ plugin: 'spec-progress', key: 'step' } as const, null)
/** `<root>:<branch>` as last seen. */
const seenBranch = atom({ plugin: 'spec-progress', key: 'branch' } as const, null)
const style = atom({ plugin: 'spec-progress', key: 'style' } as const, DEFAULT_STYLE)

const readIfExists = async ($: EngineInterface, path: string) =>
  (await $.fs.exists(path)) ? $.fs.read(path) : null

/** Re-reads one spec folder; a folder without a spec-kit file leaves what is shown as it was. */
async function refresh($: EngineInterface, dir: string) {
  const [spec, hasPlan, tasks] = await Promise.all([
    readIfExists($, `${dir}/spec.md`),
    $.fs.exists(`${dir}/plan.md`),
    readIfExists($, `${dir}/tasks.md`),
  ])
  if (spec === null && !hasPlan && tasks === null) return
  const next = buildProgress(dir, spec, hasPlan, tasks)
  // a path-like phrase in a task ("and/or") is no folder
  const root = dir.slice(0, dir.lastIndexOf('/specs/'))
  const isReal = await Promise.all(next.areas.map(a => $.fs.exists(`${root}/${a.path}`)))
  next.areas = next.areas.filter((_, i) => isReal[i])
  await update($, progress, () => next)
}

async function refreshCurrent($: EngineInterface) {
  const current = await read($, progress)
  if (current) await refresh($, current.dir)
}

/** Empty on a detached HEAD (a rebase, say) or outside git. */
const branchOf = async ($: EngineInterface, root: string) =>
  (await $.process.run(['git', 'branch', '--show-current'], { cwd: root })).stdout.trim()

/** The spec a git branch is named after. */
async function specFromBranch($: EngineInterface, root: string, branch: string) {
  if (!branch || !(await $.fs.exists(`${root}/specs`))) return null
  const names = (await $.fs.list(`${root}/specs`)).filter(f => f.kind === 'dir').map(f => f.name)
  const name = names.find(n => branch === n || branch.endsWith(`/${n}`) || branch.endsWith(`-${n}`))
  return name ? `${root}/specs/${name}` : null
}

/** The spec spec-kit last pointed at. It stays set after the work ends, so only an explicit ask reads it. */
async function specFromFeatureFile($: EngineInterface, root: string) {
  const text = await readIfExists($, `${root}/.specify/feature.json`)
  const dir: unknown = text && JSON.parse(text).feature_directory
  if (typeof dir !== 'string') return null
  return (dir.startsWith('/') ? dir : `${root}/${dir}`).replace(/\/+$/, '')
}

async function findSpec($: EngineInterface) {
  const root = await $.session.root()
  const dir = (await specFromBranch($, root, await branchOf($, root))) ?? (await specFromFeatureFile($, root))
  if (dir) await refresh($, dir)
}

/** Moves to the new branch's spec when the branch changed, however it was switched. */
async function followBranch($: EngineInterface) {
  const root = await $.session.root()
  const branch = await branchOf($, root)
  if (!branch) return
  const before = await read($, seenBranch)
  const now = `${root}:${branch}`
  if (now === before) return
  await update($, seenBranch, () => now)
  const dir = await specFromBranch($, root, branch)
  if (dir) await refresh($, dir)
  // a running step may itself have made the branch, under a name of its own
  else if (before && !(await read($, step))) await update($, progress, () => null)
}

async function startStep($: EngineInterface, name: string) {
  await update($, step, () => name)
  // specify creates a new spec: drop the old one until the new spec.md is written
  if (name === 'specify') await update($, progress, () => null)
  else if (!(await read($, progress))) await findSpec($)
}

/** Progress is a display: a failure to read it is logged and never reaches the session's work. */
const quietly = async ($: EngineInterface, work: Promise<unknown>) => {
  try {
    await work
  } catch (error) {
    $.ui.log(`spec-progress: ${String(error)}`, { to: 'debug' })
  }
}

function summaryOf({ phases, stages }: Progress): string {
  const { done, total } = countTasks(phases)
  if (total === 0) return stages.map(s => `${s.isDone ? '✓' : '·'} ${s.name}`).join('  ')
  const phase = currentPhase(phases)
  const where = phase ? `${phase.title} ${phase.done}/${phase.total}` : 'all phases complete'
  return `${Math.floor((done / total) * 100)}% implemented  ${done}/${total} tasks  ${where}`
}

/** What stands under a stretch of the bar: `✓ Setup`, `▸ Core 1/3`, `Polish`. */
function labelOf({ title: full, done, total }: Segment, isActive: boolean): string {
  const title = full.replace(/^User Story (\d+)\s*[:–—-]?\s*/i, 'US$1 ').trim() // cut short, all stories would read the same
  if (done === total) return `✓ ${title}`
  return isActive ? `▸ ${title}${total > 1 ? ` ${done}/${total}` : ''}` : title
}

function drawBar($: EngineInterface, e: BarSite, current: Progress, name: StyleName) {
  const segments = segmentsOf(current)
  if (e.surface !== 'terminal') {
    const { Progress: Bar } = $.ui.resolve(e)
    const { done, total } = countTasks(current.phases.length > 0 ? current.phases : segments)
    return <Bar label={current.name} value={done} max={total} valueText={`${done} of ${total}`} />
  }
  const { Box, Raster, Text } = $.ui.resolve(e)
  const { columns, rows, words, spans } = paintBar(segments, Math.max(1, Math.min(512, e.props.bodyColumns)), name)
  const bytes = Array.from(new Uint8Array(Uint32Array.from(words).buffer), b => String.fromCharCode(b)).join('')
  const active = currentPhase(segments)
  return (
    <Box flexDirection="column">
      <Raster key="bar" columns={columns} rows={rows} cells={btoa(bytes)} />
      {spans.length > 1 && (
        <Box>
          {spans.map(({ segment, width }, i) => (
            <Box width={width} flexShrink={0} marginRight={i < spans.length - 1 ? 1 : 0}>
              <Text wrap="truncate-end" weight={segment === active ? 'bold' : undefined} dimColor={segment !== active}>
                {width < 4 ? ' ' : labelOf(segment, segment === active)}
              </Text>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  )
}

export const register: Register = on => {
  let tick: { cancel: () => void } | undefined

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'spec-progress',
      description: 'Show the progress of the active spec: phases, where work was done, bar style',
      immediate: true,
    })
    await quietly($, (async () => {
      const saved = await $.store.get('style')
      const known = STYLE_NAMES.find(n => n === saved)
      if (known) await update($, style, () => known)
      await followBranch($)
    })())
    // no event tells of a branch switch, and it may happen in another terminal
    tick?.cancel()
    if (e.isInteractive) tick = $.clock.every(BRANCH_CHECK_MS, () => quietly($, followBranch($)))
    return started
  })

  on('command.run', async ($, e, next) => {
    const name = stepOf(e.command)
    if (name) await quietly($, startStep($, name))
    return next(e)
  })

  on('command.run', { command: 'spec-progress' }, async $ => {
    await quietly($, (async () => ((await read($, progress)) ? refreshCurrent($) : findSpec($)))())
    const found = await read($, progress)
    if (!found) return { text: 'No active spec: not on a spec branch, and no spec was written in this session.', isTextDisplayOnly: true }
    await $.ui.open({ id: PANE, title: 'Spec progress' })
    return { text: `${found.name}: ${summaryOf(found)}`, isTextDisplayOnly: true }
  })

  on('tool.call', async ($, e, next) => {
    if (e.tool === 'Skill') {
      const name = stepOf(e.skill)
      if (name) await quietly($, startStep($, name))
    }
    const result = await next(e)
    if (e.tool === 'Write' || e.tool === 'Edit') {
      const dir = specDirOf(e.file_path)
      if (dir) await quietly($, refresh($, dir))
    }
    return result
  })

  // catches what Bash or a subagent changed
  on('turn.complete', async ($, e, next) => {
    await quietly($, refreshCurrent($))
    if (e.agentId === undefined) await update($, step, () => null)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const current = await read($, progress)
    if (!current || e.props.hasSurvey) return next(e)
    const running = await read($, step)
    const summary = summaryOf(current)
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        {drawBar($, e, current, await read($, style))}
        <Text wrap="truncate-end">
          <Text weight="bold">{current.name}</Text>
          {running && <Text color="claude">{`  ▸ ${running}`}</Text>}
          <Text dimColor>{`  ${summary}`}</Text>
        </Text>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const current = await read($, progress)
    if (!current) return <Text dimColor>No active spec.</Text>
    const chosen = await read($, style)
    const active = currentPhase(current.phases)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text weight="bold">{current.name}</Text>
          <Text dimColor>{current.stages.map(s => `${s.isDone ? '✓' : '·'} ${s.name}`).join('  ')}</Text>
          {drawBar($, e, current, chosen)}
        </Box>
        {current.phases.length > 0 && (
          <Box flexDirection="column">
            <Text weight="bold">Phases</Text>
            {current.phases.map(p => (
              <Text wrap="truncate-end" dimColor={p.done === 0 && p !== active}>
                {`${p.done === p.total ? '✓' : p === active ? '▸' : '·'} ${`${p.done}/${p.total}`.padStart(5)}  ${p.title}`}
              </Text>
            ))}
          </Box>
        )}
        {current.areas.length > 0 && (
          <Box flexDirection="column">
            <Text weight="bold">Where work was done</Text>
            {current.areas.slice(0, 8).map(a => (
              <Text wrap="truncate-end">{`${String(a.done).padStart(3)} ${a.done === 1 ? 'task ' : 'tasks'}  ${a.path}`}</Text>
            ))}
          </Box>
        )}
        {current.nextTask && (
          <Box flexDirection="column">
            <Text weight="bold">Next</Text>
            <Text maxLines={3}>{current.nextTask}</Text>
          </Box>
        )}
        {e.surface === 'terminal' && (
          <Box flexDirection="column">
            <Text weight="bold">Bar style</Text>
            <Box gap={1} flexWrap="wrap">
              {STYLE_NAMES.map(name => (
                <Button
                  key={name}
                  label={name === chosen ? `✓ ${name}` : name}
                  onPress={async () => {
                    await update($, style, () => name)
                    await $.store.set('style', name)
                  }}
                />
              ))}
            </Box>
          </Box>
        )}
      </Box>
    )
  })
}
