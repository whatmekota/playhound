import type { SettingField } from './types'

/** Pure parts of the plugin settings form (PluginSettingsForm.vue). */

type NumberField = Extract<SettingField, { type: 'number' }>
type Heading = Extract<SettingField, { type: 'heading' }>

/**
 * What a number field keeps from what was typed: the number, held inside the
 * field's `min` and `max`. `null` when it is no number at all (empty, "abc",
 * "-"), which the form ignores, so the stored value stays as it was.
 *
 * Only ever called on a change the user made: a stored value outside the range
 * (an older version's, or one the plugin set itself) is shown as it is and is
 * not rewritten until the user types another.
 */
export function typedNumber(raw: unknown, f: Pick<NumberField, 'min' | 'max'>): number | null {
  if (typeof raw === 'string' && !raw.trim())
    return null
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n))
    return null
  const min = Number.isFinite(f.min) ? f.min! : -Infinity
  const max = Number.isFinite(f.max) ? f.max! : Infinity
  // A plugin that got them the wrong way round gets no clamping, not a stuck field.
  if (min > max)
    return n
  return Math.min(max, Math.max(min, n))
}

/**
 * A key for each heading that stays the same while the form is open: its place
 * among all the headings (hidden ones too, so a `when` that hides one doesn't
 * renumber the rest) and its label. Two sections with the same label used to
 * share one key, so they opened and closed together.
 */
export function headingKeys(fields: readonly SettingField[]): Map<Heading, string> {
  const out = new Map<Heading, string>()
  let n = 0
  for (const f of fields) {
    if (f.type === 'heading')
      out.set(f, `${n++}:${f.label}`)
  }
  return out
}
