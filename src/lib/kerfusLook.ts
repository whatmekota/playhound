import type { ExprTiming, FaceExpression } from './faceState'
import type { KerfusColor } from './kerfus'
import { EXPR_BAND, EXPR_TIMING } from './faceState'
import { KERFUS_COLORS } from './kerfus'

/**
 * What the user can change about Kerfus, in two halves.
 *
 * The mood is decided in the main window before a frame is built (useFaceLink),
 * so it reaches every face, the CYD board too, over face protocol v1 as it is:
 * the frame simply never carries an expression that was switched off.
 *
 * The look is how the screen faces paint him (KerfusFace.vue): the /face
 * window and the floating one. None of it is sent anywhere and none of it is
 * mirrored in firmware/cyd-face; the board keeps its own menu.
 *
 * Both live in one stored object (`ph:face.screen`), which the /face window
 * hears about through the storage event.
 */

export const LADDER_EXPRS = ['calm', 'focused', 'excited', 'flustered'] as const
export type LadderExpr = typeof LADDER_EXPRS[number]
export const ALLOWED_EXPRS = [...LADDER_EXPRS, 'sleepy'] as const
/** Shocked (panic) is not on the list: it is the safety signal and always shows. */
export type AllowedExpr = typeof ALLOWED_EXPRS[number]

/** What each expression is called in the app. */
export const EXPR_NAME: Record<FaceExpression, string> = {
  calm: 'Calm',
  focused: 'Focused',
  excited: 'Excited',
  flustered: 'Flustered',
  sleepy: 'Sleepy',
  shocked: 'Shocked',
}

export const LIVELY = ['steady', 'normal', 'lively'] as const
export const SLEEP_AFTER_SEC = [20, 45, 120, 300] as const

export interface KerfusMood {
  /** Expressions he may wear. At least one of the ladder ones. */
  allowed: AllowedExpr[]
  /** How readily the mood changes. */
  lively: typeof LIVELY[number]
  sleepAfterSec: typeof SLEEP_AFTER_SEC[number]
  /** Sad eyes while an edge holds (screen faces; the board takes edges from the remote's frame). */
  onEdge: boolean
  /** Hearts for a few seconds after a finish (screen faces). */
  onFinish: boolean
  /** The board is told too: it gets `flustered` for those seconds. */
  finishOnBoard: boolean
}

export const EYES = ['small', 'normal', 'big'] as const
export const PUPILS = ['round', 'slit', 'none'] as const
export const HEARTS = ['never', 'flustered', 'always'] as const
export const BLINKS = ['never', 'slow', 'normal', 'often'] as const
export const DOTS = ['fine', 'normal', 'coarse'] as const

export interface KerfusLook {
  color: KerfusColor | 'accent' | 'custom'
  /** '#rrggbb', used while `color` is 'custom'. */
  custom: string
  /** Draw it as a dot-matrix screen. */
  led: boolean
  dot: typeof DOTS[number]
  glow: boolean
  eyes: typeof EYES[number]
  pupil: typeof PUPILS[number]
  hearts: typeof HEARTS[number]
  blink: typeof BLINKS[number]
  followStroke: boolean
  bob: boolean
  /** Rules' lines under the face. */
  lines: boolean
  /** The hint line in the /face window. */
  status: boolean
}

export interface FaceScreenSettings extends KerfusLook {
  mood: KerfusMood
}

export const DEFAULT_MOOD: KerfusMood = {
  allowed: [...ALLOWED_EXPRS],
  lively: 'normal',
  sleepAfterSec: 45,
  onEdge: true,
  onFinish: true,
  finishOnBoard: false,
}

export const DEFAULT_LOOK: KerfusLook = {
  color: 'blue',
  custom: KERFUS_COLORS.blue,
  led: true,
  dot: 'normal',
  glow: true,
  eyes: 'normal',
  pupil: 'round',
  hearts: 'never',
  blink: 'normal',
  followStroke: true,
  bob: true,
  lines: true,
  status: true,
}

export function defaultFaceScreen(): FaceScreenSettings {
  return { ...DEFAULT_LOOK, mood: { ...DEFAULT_MOOD, allowed: [...DEFAULT_MOOD.allowed] } }
}

/** How long the finish reaction lasts. */
export const CELEBRATE_MS = 6000

const HEX = /^#[0-9a-f]{6}$/i

function oneOf<T>(list: readonly T[], v: unknown, fallback: T): T {
  return list.includes(v as T) ? v as T : fallback
}
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback)

/** The allowed list made sane: known names, in ladder order, with at least one ladder one (else all). */
export function normaliseAllowed(raw: unknown): AllowedExpr[] {
  if (!Array.isArray(raw))
    return [...ALLOWED_EXPRS]
  const out = ALLOWED_EXPRS.filter(e => raw.includes(e))
  return out.some(e => e !== 'sleepy') ? out : [...ALLOWED_EXPRS]
}

export function normaliseMood(raw: unknown): KerfusMood {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    allowed: normaliseAllowed(r.allowed),
    lively: oneOf(LIVELY, r.lively, DEFAULT_MOOD.lively),
    sleepAfterSec: oneOf(SLEEP_AFTER_SEC, r.sleepAfterSec, DEFAULT_MOOD.sleepAfterSec),
    onEdge: bool(r.onEdge, DEFAULT_MOOD.onEdge),
    onFinish: bool(r.onFinish, DEFAULT_MOOD.onFinish),
    finishOnBoard: bool(r.finishOnBoard, DEFAULT_MOOD.finishOnBoard),
  }
}

/**
 * Whatever was stored, as full settings: an old install's `{ color, led }` is
 * kept and the rest filled in; anything unknown falls back to its default.
 */
export function normaliseFaceScreen(raw: unknown): FaceScreenSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const d = DEFAULT_LOOK
  return {
    color: oneOf([...Object.keys(KERFUS_COLORS), 'accent', 'custom'] as KerfusLook['color'][], r.color, d.color),
    custom: typeof r.custom === 'string' && HEX.test(r.custom) ? r.custom.toLowerCase() : d.custom,
    led: bool(r.led, d.led),
    dot: oneOf(DOTS, r.dot, d.dot),
    glow: bool(r.glow, d.glow),
    eyes: oneOf(EYES, r.eyes, d.eyes),
    pupil: oneOf(PUPILS, r.pupil, d.pupil),
    hearts: oneOf(HEARTS, r.hearts, d.hearts),
    blink: oneOf(BLINKS, r.blink, d.blink),
    followStroke: bool(r.followStroke, d.followStroke),
    bob: bool(r.bob, d.bob),
    lines: bool(r.lines, d.lines),
    status: bool(r.status, d.status),
    mood: normaliseMood(r.mood),
  }
}

/**
 * The colour he is drawn in, as CSS: a preset's hex, the theme's accent (left
 * to CSS, so it follows the theme in whichever window draws him), or the
 * custom hex if it is one.
 */
export function resolveInk(look: Pick<KerfusLook, 'color' | 'custom'>): string {
  if (look.color === 'accent')
    return 'var(--accent)'
  if (look.color === 'custom')
    return HEX.test(look.custom) ? look.custom : KERFUS_COLORS.blue
  return KERFUS_COLORS[look.color] ?? KERFUS_COLORS.blue
}

/**
 * The expression he wears for the one the session asks for, given what he is
 * allowed to wear.
 *
 * - Shocked always shows.
 * - Sleepy switched off: he stays awake, on the calmest face allowed.
 * - A ladder expression switched off: the nearest one allowed, the calmer of
 *   two equally near. With only Focused allowed, everything but panic is Focused.
 */
export function remapExpression(want: FaceExpression, allowed: readonly AllowedExpr[]): FaceExpression {
  if (want === 'shocked' || allowed.includes(want as AllowedExpr))
    return want
  const steps = LADDER_EXPRS.map((e, i) => (allowed.includes(e) ? i : -1)).filter(i => i >= 0)
  if (!steps.length)
    return want
  if (want === 'sleepy')
    return LADDER_EXPRS[steps[0]]
  const at = LADDER_EXPRS.indexOf(want as LadderExpr)
  let best = steps[0]
  for (const i of steps) {
    // Strictly nearer only: going up the list, a tie keeps the lower step.
    if (Math.abs(i - at) < Math.abs(best - at))
      best = i
  }
  return LADDER_EXPRS[best]
}

export interface WornExpression {
  /** What the screen faces and the Face panel show. */
  shown: FaceExpression
  /** What is waiting out its dwell, if it would look any different. */
  pending: FaceExpression | null
  /** What the board is told: `shown`, but for a finish it is asked to show too. */
  board: FaceExpression
  /** The screen faces put hearts on. */
  celebrate: boolean
}

/**
 * The mood applied to one sample of the expression state. It runs after
 * stepExpression, not inside it: the state keeps tracking the real ladder, so
 * switching an expression back on shows at once and a remap never restarts a
 * dwell. `finishing` is true for a few seconds after a finish (CELEBRATE_MS).
 */
export function wornExpression(state: { expr: FaceExpression, pending: FaceExpression | null }, mood: KerfusMood, finishing: boolean): WornExpression {
  const shown = remapExpression(state.expr, mood.allowed)
  const next = state.pending === null ? null : remapExpression(state.pending, mood.allowed)
  // A fright outranks a finish, on every face.
  const celebrate = finishing && mood.onFinish && shown !== 'shocked'
  return {
    shown,
    pending: next === shown ? null : next,
    board: celebrate && mood.finishOnBoard ? remapExpression('flustered', mood.allowed) : shown,
    celebrate,
  }
}

const LIVELY_TIMING = {
  steady: { dwellMs: 3000, band: 0.12 },
  normal: { dwellMs: EXPR_TIMING.dwellMs, band: EXPR_BAND },
  lively: { dwellMs: 500, band: 0.04 },
} as const

/** The mood's timing for stepExpression. The defaults give exactly the built-in timing. */
export function moodTiming(mood: Pick<KerfusMood, 'lively' | 'sleepAfterSec'>): ExprTiming {
  return { ...(LIVELY_TIMING[mood.lively] ?? LIVELY_TIMING.normal), sleepAfterMs: mood.sleepAfterSec * 1000 }
}

/** Short words for a closed section: "Focused only", "4 of 5 · lively". */
export function moodSummary(mood: KerfusMood): string {
  const n = mood.allowed.length
  const what = n === ALLOWED_EXPRS.length ? 'all' : n === 1 ? `${EXPR_NAME[mood.allowed[0]]} only` : `${n} of ${ALLOWED_EXPRS.length}`
  return mood.lively === 'normal' ? what : `${what} · ${mood.lively}`
}

// ─── Look: numbers the drawing uses ──────────────────────────────────────────

/** Eye size as a scale of the ring and pupil. Above ~1.12 the brows touch the ring. */
export const EYE_SCALE = { small: 0.85, normal: 1, big: 1.12 } as const
/** Multiplier on the time between blinks; `never` does not blink at all. */
export const BLINK_FACTOR = { never: Number.POSITIVE_INFINITY, slow: 1.8, normal: 1, often: 0.5 } as const
/** Dot-matrix columns and rows over the 320×140 box. */
export const LED_GRID = {
  fine: { cols: 213, rows: 93 },
  normal: { cols: 160, rows: 70 },
  coarse: { cols: 107, rows: 47 },
} as const
/**
 * The narrowest the face can be, in the screen's own pixels, for its dots to
 * read as dots (about two and a half pixels each); under it they only shimmer.
 */
export const LED_MIN_PX = { fine: 530, normal: 400, coarse: 270 } as const
