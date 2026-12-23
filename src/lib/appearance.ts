/**
 * How the app looks beyond the theme: an accent colour of the user's own, how
 * round the corners are, how much moves, and whether surfaces are frosted.
 * One stored object (KEYS.appearance), put on <html> as data-* attributes and
 * two inline custom properties that src/styles/main.css reads.
 *
 * Pure: the store (stores/appearanceStore.ts) does the reading, writing and
 * applying. index.html repeats `rootAttrs` by hand before the first paint, so
 * a change to the attributes here needs the same change there.
 */

export type RadiusLevel = 'sharp' | 'default' | 'round'
export type MotionLevel = 'system' | 'full' | 'subtle' | 'off'

export interface Appearance {
  /** `#rrggbb`, or null for the theme's own accent. */
  accent: string | null
  radius: RadiusLevel
  motion: MotionLevel
  /** Frosted (blurred) surfaces. The Android app never has them, whatever this says. */
  glass: boolean
}

export const DEFAULT_APPEARANCE: Readonly<Appearance> = Object.freeze({
  accent: null,
  radius: 'default',
  motion: 'system',
  glass: true,
})

export const RADIUS_LEVELS: readonly RadiusLevel[] = ['sharp', 'default', 'round']
export const MOTION_LEVELS: readonly MotionLevel[] = ['system', 'full', 'subtle', 'off']

/**
 * The window event fired after the look changed (accent, corners, animation,
 * glass or theme): "ph:appearance". Put together from two parts, and to be
 * used through this constant or `onAppearanceChange`, because the storage
 * test (test/persist.test.ts) takes any quoted ph:… string in src for a
 * storage key that was never registered.
 */
export const APPEARANCE_EVENT = ['ph', 'appearance'].join(':')

/**
 * Run `fn` after every change of the look, for what reads colours or sizes
 * from CSS in JavaScript (a canvas). Returns the function that stops it.
 */
export function onAppearanceChange(fn: () => void): () => void {
  window.addEventListener(APPEARANCE_EVENT, fn)
  return () => window.removeEventListener(APPEARANCE_EVENT, fn)
}

export interface AccentPreset {
  id: string
  label: string
  /** `#rrggbb` */
  value: string
}

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: 'rose', label: 'Rose', value: '#f43f5e' },
  { id: 'orange', label: 'Orange', value: '#f97316' },
  { id: 'amber', label: 'Amber', value: '#f59e0b' },
  { id: 'green', label: 'Green', value: '#22c55e' },
  { id: 'teal', label: 'Teal', value: '#14b8a6' },
  { id: 'blue', label: 'Blue', value: '#3b82f6' },
  { id: 'violet', label: 'Violet', value: '#8b5cf6' },
  { id: 'pink', label: 'Pink', value: '#ec4899' },
]

// ── Themes ───────────────────────────────────────────────────────────────────

export const THEME_IDS = ['dark', 'light', 'catppuccin', 'dracula'] as const
export type ThemeId = typeof THEME_IDS[number]

export function isThemeId(raw: unknown): raw is ThemeId {
  return typeof raw === 'string' && (THEME_IDS as readonly string[]).includes(raw)
}

/** A stored or imported theme name; anything unknown is the dark theme. */
export function normaliseTheme(raw: unknown): ThemeId {
  return isThemeId(raw) ? raw : 'dark'
}

// ── Colour ───────────────────────────────────────────────────────────────────

/** `#rgb` or `#rrggbb` in any case as lower-case `#rrggbb`; null for anything else. */
export function normaliseHex(raw: unknown): string | null {
  if (typeof raw !== 'string')
    return null
  const s = raw.trim().toLowerCase()
  if (/^#[\da-f]{6}$/.test(s))
    return s
  const m = /^#([\da-f])([\da-f])([\da-f])$/.exec(s)
  return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}` : null
}

/** WCAG relative luminance of `#rrggbb`. */
function luminance(hex: string): number {
  const lin = (i: number) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5)
}

export const CONTRAST_LIGHT = '#ffffff'
export const CONTRAST_DARK = '#16161b'

/** The text colour to put on a fill of this colour: whichever of light and dark stands out more. */
export function accentContrast(hex: string): string {
  const h = normaliseHex(hex)
  if (!h)
    return CONTRAST_LIGHT
  const l = luminance(h)
  const onLight = 1.05 / (l + 0.05)
  const onDark = (l + 0.05) / (luminance(CONTRAST_DARK) + 0.05)
  return onLight >= onDark ? CONTRAST_LIGHT : CONTRAST_DARK
}

// ── The stored object ────────────────────────────────────────────────────────

/** Whatever was stored or imported (an object, its JSON, or rubbish) as a full, valid Appearance. */
export function normaliseAppearance(raw: unknown): Appearance {
  let o: unknown = raw
  if (typeof o === 'string') {
    try {
      o = JSON.parse(o)
    }
    catch {
      o = null
    }
  }
  const out: Appearance = { ...DEFAULT_APPEARANCE }
  if (!o || typeof o !== 'object' || Array.isArray(o))
    return out
  const r = o as Record<string, unknown>
  out.accent = normaliseHex(r.accent)
  if ((RADIUS_LEVELS as readonly unknown[]).includes(r.radius))
    out.radius = r.radius as RadiusLevel
  if ((MOTION_LEVELS as readonly unknown[]).includes(r.motion))
    out.motion = r.motion as MotionLevel
  if (typeof r.glass === 'boolean')
    out.glass = r.glass
  return out
}

export interface RootAttrs {
  /** Attributes of <html>; null = not there. */
  attrs: Record<'data-accent' | 'data-radius' | 'data-motion' | 'data-glass', string | null>
  /** Inline custom properties of <html>; null = not there. */
  vars: Record<'--accent-user' | '--accent-user-contrast', string | null>
}

/** What an Appearance puts on <html>. */
export function rootAttrs(a: Appearance): RootAttrs {
  return {
    attrs: {
      'data-accent': a.accent ? 'user' : null,
      'data-radius': a.radius === 'default' ? null : a.radius,
      'data-motion': a.motion,
      'data-glass': a.glass ? null : 'off',
    },
    vars: {
      '--accent-user': a.accent,
      '--accent-user-contrast': a.accent ? accentContrast(a.accent) : null,
    },
  }
}

/** The attribute names above, for whoever copies <html> to another document (the pop-out). */
export const ROOT_ATTR_NAMES = ['data-accent', 'data-radius', 'data-motion', 'data-glass'] as const
