import type { Chord } from '~/lib/hotkeys'
import { browserHas, keycaps } from '~/lib/hotkeys'

/**
 * Keyboard shortcuts for plugin commands.
 *
 * A plugin asks for a letter, a digit or F1–F12, with any of Ctrl, Alt and
 * Shift ("Shift+K", "Alt+2", "Ctrl+Shift+Y"). Keys are matched by position
 * (KeyboardEvent.code), like playhound's own, so they work on any layout.
 * A plugin can't take a key the browser or the window needs (copy, reload,
 * devtools…), one of playhound's (whatever the user set them to) or one
 * another plugin has; the plugin store checks those, as they change.
 *
 * The user can give a command a different key, or none, in Settings →
 * Keyboard, and that beats what the plugin asked for (lib/hotkeys, plugins).
 */

export type { Chord }
export { chordId, chordOf } from '~/lib/hotkeys'

const CODE_RE = /^(?:Key[A-Z]|Digit\d|F(?:[1-9]|1[0-2]))$/

/** "Ctrl+Shift+Y" → a chord; null if it isn't one a plugin can have. */
export function parseKbd(input: unknown): Chord | null {
  if (typeof input !== 'string')
    return null
  const parts = input.split('+').map(p => p.trim()).filter(Boolean)
  if (!parts.length)
    return null
  const key = parts.pop()!
  const c: Chord = { code: '', ctrl: false, alt: false, shift: false }
  for (const m of parts) {
    const k = m.toLowerCase()
    if (k === 'ctrl' || k === 'control' || k === 'cmd' || k === 'mod')
      c.ctrl = true
    else if (k === 'alt' || k === 'option')
      c.alt = true
    else if (k === 'shift')
      c.shift = true
    else
      return null
  }
  if (/^[a-z]$/i.test(key))
    c.code = `Key${key.toUpperCase()}`
  else if (/^\d$/.test(key))
    c.code = `Digit${key}`
  else if (/^f\d{1,2}$/i.test(key))
    c.code = key.toUpperCase()
  else
    return null
  return CODE_RE.test(c.code) ? c : null
}

/** The chord as keycaps: ['Ctrl', 'Shift', 'Y']; Cmd counts as Ctrl, so a Mac shows ⌘. */
export function kbdKeys(c: Chord): string[] {
  return keycaps(c)
}

/**
 * Who has this chord among the browser and the window; null if neither.
 * playhound's own keys change with the user's settings, so the plugin store
 * asks the hotkey store about those.
 */
export function reservedBy(c: Chord): string | null {
  return browserHas(c)
}
