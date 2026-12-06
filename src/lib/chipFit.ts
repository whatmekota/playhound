/**
 * How many tag chips fit on one line, whole, with room left for a "+N"
 * after them when some don't: a narrow library card shows those and counts
 * the rest, rather than squeezing every chip down to a letter or two.
 *
 * Vue-free so it is unit tested directly.
 */

/** Space between chips, px (gap-1). */
export const CHIP_GAP = 4
/** Room a "+N" takes, px. */
export const MORE_W = 20
/** A chip's padding and border either side of its text, px (TagPill: 6 + 1 each side). */
const CHIP_PAD = 14

/**
 * How many of the chips, in order, to show in `avail` px. The first always
 * shows, even when it has to be cut short to leave room for "+N": a card
 * with tags never shows none.
 */
export function fitChips(widths: readonly number[], avail: number, gap = CHIP_GAP, more = MORE_W): number {
  let used = 0
  for (let i = 0; i < widths.length; i++) {
    used += (i ? gap : 0) + widths[i]
    const left = widths.length - i - 1
    if (used + (left ? gap + more : 0) > avail)
      return Math.max(1, i)
  }
  return widths.length
}

let ctx: CanvasRenderingContext2D | null | undefined
let font = ''
const widthCache = new Map<string, number>()

/** Is the pill's web font loaded? Measuring before it is reads a fallback's widths. */
function fontReady(): boolean {
  try {
    return !document.fonts || document.fonts.check(font)
  }
  catch {
    return true
  }
}

/**
 * A TagPill's width for this tag, from its text at the pill's 11 px.
 * Measured once per tag, once the font has loaded; until then (and without
 * a canvas, as in tests) a generous 6.5 px a letter.
 */
export function chipWidth(tag: string): number {
  let w = widthCache.get(tag)
  if (w === undefined) {
    if (ctx === undefined) {
      try {
        font = `11px ${getComputedStyle(document.body).fontFamily || 'sans-serif'}`
        ctx = document.createElement('canvas').getContext('2d')
        if (ctx)
          ctx.font = font
      }
      catch {
        ctx = null
      }
    }
    // A pixel either way of the real thing is better over than under: a chip
    // counted as fitting that doesn't would be cut short again.
    const c = fontReady() ? ctx : null
    w = Math.ceil((c ? c.measureText(tag).width : tag.length * 6.5) + CHIP_PAD + 1)
    if (c)
      widthCache.set(tag, w)
  }
  return w
}
