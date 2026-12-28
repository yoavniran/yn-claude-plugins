import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const ROOT = '/repo'
const DIR = `${ROOT}/specs/069-last-checked`
const BAND = {
  plugin: 'spec-progress',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 9 },
    view: {},
  },
} as const
const PANE = {
  plugin: 'spec-progress',
  component: 'Pane',
  requestId: 'spec-progress',
  props: { title: 'Spec progress', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
} as const

/** A repository in memory, standing for the engine beneath the mod. */
function engine(on: On, files: Record<string, string>, branch: string) {
  const exists = (path: string) => Object.keys(files).some(f => f === path || f.startsWith(`${path}/`))
  const saved: unknown[] = []
  on('store.get', () => ({ value: undefined }))
  on('store.set', (_, e) => {
    saved.push(e.value)
    return { value: undefined }
  })
  on('command.register', () => ({ value: { command: 'spec-progress' } }))
  on('command.run', () => ({ text: '' }))
  on('session.root', () => ({ value: ROOT }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: `${branch}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.exists', (_, e) => ({ value: exists(e.path) }))
  on('fs.read', (_, e) => ({ value: files[e.path] ?? '' }))
  on('fs.list', () => ({ value: [{ name: '069-last-checked', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('tool.call', () => ({ result: {} }))
  return saved
}

const start = { cwd: ROOT, surface: 'terminal', isInteractive: true } as const
const spec = () => ({
  [`${DIR}/spec.md`]: '# Spec',
  [`${DIR}/plan.md`]: '# Plan',
  [`${DIR}/tasks.md`]: '## Phase 1: Setup\n- [x] T001 Add apps/web/src/a.ts\n- [ ] T002 Add and/or handling\n',
  [`${ROOT}/apps/web/src/a.ts`]: '',
})

test('a spec branch shows the bar on every surface', async ($, on) => {
  engine(on, spec(), 'worktree-069-last-checked')
  await $.session.start(start)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    // desktop and vscode expand Progress into text; mobile keeps the element
    const bar =
      surface === 'terminal'
        ? await ui.find({ type: 'Raster' })
        : ((await ui.find({ type: 'Progress' })) ?? (await ui.find({ type: 'Text', text: /^1 of 2$/ })))
    expect(bar).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /069-last-checked.*50%.*1\/2 tasks.*Setup 1\/2/ })).toBeDefined()
    if (surface === 'terminal') {
      expect(await ui.find({ type: 'Text', text: /^✓ planned$/ })).toBeDefined()
      expect(await ui.find({ type: 'Text', text: /^▸ Setup 1\/2$/ })).toBeDefined()
    }
    await ui.unmount()
  }
})

test('nothing is drawn away from a spec', async ($, on) => {
  engine(on, { ...spec(), [`${ROOT}/.specify/feature.json`]: '{"feature_directory":"specs/069-last-checked"}' }, 'main')
  await $.session.start(start)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()

  // a speckit step is what makes the feature pointer count
  await $.command.run({
    command: 'speckit-implement',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 80 },
  })
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /▸ implement/ })).toBeDefined()
  await ui.unmount()
})

test('ticking a task moves the bar; specify drops the previous spec', async ($, on) => {
  const files: Record<string, string> = spec()
  engine(on, files, '069-last-checked')
  await $.session.start(start)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })

  files[`${DIR}/tasks.md`] = files[`${DIR}/tasks.md`]!.replace('[ ]', '[x]')
  await $.tool.call({ tool: 'Edit', file_path: `${DIR}/tasks.md`, old_string: '[ ]', new_string: '[x]' })
  expect(await ui.find({ type: 'Text', text: /100%.*all phases complete/ })).toBeDefined()

  await $.tool.call({ tool: 'Skill', skill: 'speckit-specify' })
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
  await ui.unmount()
})

test('stories stay apart in short labels', async ($, on) => {
  const files: Record<string, string> = spec()
  files[`${DIR}/tasks.md`] += '## Phase 2: User Story 1 — Confirm a card\n- [ ] T003 x\n'
  engine(on, files, '069-last-checked')
  await $.session.start(start)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /^US1 Confirm a card$/ })).toBeDefined()
  await ui.unmount()
})

test('the pane lists phases and real folders, and switches the bar style', async ($, on) => {
  const files: Record<string, string> = spec()
  files[`${DIR}/tasks.md`] += '- [x] T003 Handle and/or\n'
  const saved = engine(on, files, '069-last-checked')
  await $.session.start(start)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /2\/3\s+Setup/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 task\s+apps\/web/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /tasks?\s+and\/or/ })).toBeUndefined()

  await ui.press({ key: 'aurora' })
  expect(saved).toEqual(['aurora'])
  expect((await ui.find({ key: 'aurora' }))?.text).toMatch(/✓ aurora/)
  await ui.unmount()
})
