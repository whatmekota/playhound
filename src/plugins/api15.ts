/**
 * Plugin API 15: a plugin's own floating window (ctx.ui.floating), shown in
 * the same frame as Kerfus (components/shell/FloatingPanel.vue). This file is
 * the pure part: what is kept of the plugin's definition. A bad size or
 * aspect falls back to the default rather than throwing, so a typo never
 * keeps a plugin from starting.
 */
import type { FloatingDef } from './types'

/** Smallest and biggest first size a plugin can ask for, CSS px. */
export const FLOATING_SIZE_MIN = 90
export const FLOATING_SIZE_MAX = 1600
/** Widest and tallest shapes it can keep. */
export const FLOATING_ASPECT_MIN = 0.2
export const FLOATING_ASPECT_MAX = 5

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
const within = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** A plugin's definition, cleaned: only what playhound uses, with sane numbers. */
export function floatingDef(def: FloatingDef): FloatingDef {
  const out: FloatingDef = { mount: def.mount }
  if (typeof def.title === 'string' && def.title.trim())
    out.title = def.title.trim().slice(0, 80)
  if (typeof def.icon === 'string' && def.icon.trim())
    out.icon = def.icon
  const w = num(def.size?.w)
  const h = num(def.size?.h)
  if (w && h)
    out.size = { w: within(Math.round(w), FLOATING_SIZE_MIN, FLOATING_SIZE_MAX), h: within(Math.round(h), FLOATING_SIZE_MIN, FLOATING_SIZE_MAX) }
  const a = num(def.aspect)
  if (a)
    out.aspect = within(a, FLOATING_ASPECT_MIN, FLOATING_ASPECT_MAX)
  return out
}
