export type Stage = { name: string; isDone: boolean }
export type Phase = { title: string; done: number; total: number }
/** One stretch of the bar; `columns` fixes its width, else it is sized by `total`. */
export type Segment = Phase & { columns?: number }
export type Area = { path: string; done: number }
export type Progress = {
  dir: string
  name: string
  stages: Stage[]
  phases: Phase[]
  areas: Area[]
  nextTask: string | null
}
export type StyleName = 'ridgeline' | 'aurora' | 'filament' | 'stardust'

declare module 'claude-code' {
  interface PluginState {
    'spec-progress': { progress: Progress | null; step: string | null; branch: string | null; style: StyleName }
  }
}
