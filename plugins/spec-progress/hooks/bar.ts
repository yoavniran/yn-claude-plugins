import type { Segment, StyleName } from '../types'

type Rgb = readonly [number, number, number]
type Cell = readonly [glyph: string, color: Rgb]
type Spot = {
  /** 0..1 across the segment */
  u: number
  /** how much of this column is done, 0..1 */
  lit: number
  /** columns from here to the segment's fill edge, for a glow; Infinity where nothing is being filled */
  edge: number
  column: number
  row: number
}
type Style = { rows: number; ramp: readonly Rgb[]; cell: (spot: Spot, color: Rgb) => Cell; gap: string }

const DEFAULT_COLOR = 0x01000000 // the terminal's own background
const WHITE: Rgb = [255, 255, 255]
const TRACK: Rgb = [92, 97, 116] // legible on dark and light backgrounds
const EIGHTHS = ' ▁▂▃▄▅▆▇█'
const LEFT_EIGHTHS = ' ▏▎▍▌▋▊▉█'

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

function sample(ramp: readonly Rgb[], x: number): Rgb {
  const at = x * (ramp.length - 1)
  const i = Math.min(Math.floor(at), ramp.length - 2)
  return mix(ramp[i]!, ramp[i + 1]!, at - i)
}

/** Fixed pseudo-random 0..1, so a redraw never flickers. */
const noise = (n: number) => {
  const s = Math.sin(n * 127.1 + 11.7) * 43758.5453
  return s - Math.floor(s)
}

/** Whitens a color near the fill edge, so the front of the work glows. */
const glow = (color: Rgb, edge: number) => mix(color, WHITE, Math.max(0, 0.65 - edge * 0.2))

function braille(density: number, seed: number): string {
  let dots = 0
  for (let bit = 0; bit < 8; bit++) if (noise(seed * 8 + bit) < density) dots |= 1 << bit
  return String.fromCharCode(0x2800 + dots)
}

export const STYLES: Record<StyleName, Style> = {
  // every phase is a hill, smooth so its height never reads as data; finished ground catches the sunrise
  ridgeline: {
    rows: 2,
    ramp: [[72, 91, 255], [168, 85, 247], [244, 82, 142], [255, 176, 72]],
    gap: ' ',
    cell: ({ u, lit, edge, row }, color) => {
      const height = Math.round(3 + 13 * Math.sin(Math.PI * u))
      const level = Math.max(0, Math.min(8, row === 0 ? height - 8 : height))
      const shade = row === 0 ? mix(color, WHITE, 0.22) : color
      return [EIGHTHS[level]!, lit >= 0.5 ? glow(shade, edge) : TRACK]
    },
  },
  // a solid ribbon of light with sub-cell precision
  aurora: {
    rows: 1,
    ramp: [[0, 229, 180], [34, 193, 255], [124, 108, 255], [236, 92, 214]],
    gap: ' ',
    cell: ({ lit, edge }, color) => {
      const eighths = Math.floor(lit * 8)
      return eighths > 0 ? [LEFT_EIGHTHS[eighths]!, glow(color, edge)] : ['░', TRACK]
    },
  },
  // a hairline wire heating up, with a joint between phases
  filament: {
    rows: 1,
    ramp: [[196, 58, 32], [255, 122, 24], [255, 196, 64], [255, 240, 190]],
    gap: '╋',
    cell: ({ lit, edge }, color) => (lit >= 0.5 ? ['━', glow(color, edge)] : ['╌', TRACK]),
  },
  // scattered dust condensing into a solid band
  stardust: {
    rows: 2,
    ramp: [[94, 234, 212], [96, 165, 250], [192, 132, 252], [251, 207, 232]],
    gap: ' ',
    cell: ({ lit, edge, column, row }, color) => {
      const seed = column * 2 + row
      return lit >= 0.5
        ? [braille(0.55 + Math.min(edge, 9) * 0.05, seed), mix(glow(color, edge), WHITE, noise(seed + 0.5) * 0.3)]
        : [braille(0.14, seed), TRACK]
    },
  },
}

/** Column widths by task count, at least one each, filling `width` exactly. */
function widthsOf(totals: readonly number[], width: number): number[] {
  const sum = totals.reduce((a, b) => a + b, 0)
  const spare = width - totals.length
  let seen = 0
  return totals.map(total => {
    const from = Math.round((seen / sum) * spare)
    seen += total
    return 1 + Math.round((seen / sum) * spare) - from
  })
}

const pack = ([r, g, b]: Rgb) => (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)

/** The bar as `Raster` cells: `[codePoint, foreground, background]` triplets, row by row; `spans` are the segments as drawn. */
export function paintBar(segments: readonly Segment[], columns: number, name: StyleName) {
  const { rows, ramp, cell, gap } = STYLES[name]
  const sized = segments.filter(s => s.columns === undefined)
  const fixed = segments.reduce((sum, s) => sum + (s.columns ?? 0), 0)
  const isTight = columns < fixed + segments.length * 3 // no room to tell the phases apart: one segment for all
  const drawn: readonly Segment[] = isTight
    ? [sized.reduce((a, b) => ({ title: '', done: a.done + b.done, total: a.total + b.total }), { title: '', done: 0, total: 0 })]
    : segments
  const flexible = widthsOf((isTight ? drawn : sized).map(s => s.total), columns - (drawn.length - 1) - (isTight ? 0 : fixed))
  const widths = drawn.map(s => s.columns ?? flexible.shift()!)
  const words: number[] = []

  for (let row = 0; row < rows; row++) {
    let column = 0
    const put = ([glyph, color]: Cell) => {
      words.push(glyph.charCodeAt(0), pack(color), DEFAULT_COLOR)
      column += 1
    }
    const colorHere = () => sample(ramp, column / Math.max(1, columns - 1))

    drawn.forEach(({ done, total }, i) => {
      const width = widths[i]!
      const filled = (done / total) * width
      if (i > 0) {
        const before = drawn[i - 1]!
        put([gap, before.done === before.total ? colorHere() : TRACK])
      }
      for (let offset = 0; offset < width; offset++) {
        const isFilling = done > 0 && done < total
        put(cell({
          u: (offset + 0.5) / width,
          lit: Math.max(0, Math.min(1, filled - offset)),
          edge: isFilling ? Math.max(0, filled - offset - 1) : Infinity,
          column,
          row,
        }, colorHere()))
      }
    })
  }
  return { columns, rows, words, spans: drawn.map((segment, i) => ({ segment, width: widths[i]! })) }
}
