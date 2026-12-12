/**
 * Moods for the session motion source: "let playhound move it". Without one
 * the source strokes one plain sine per phase of the session, at a speed
 * and depth set by the session's intensity. A mood is someone with a style
 * doing it instead:
 *
 * - its own band of speeds and depths inside the user's (Motion → Session
 *   mapping), and how soon it climbs that band as the session builds
 * - moves that last a while and then change: a little faster or slower,
 *   deeper or shallower, higher or lower on the axis, another stroke shape
 * - a slow sway within a move, so even a steady stretch breathes
 * - now and then a pause, a tease at the tip or a burst
 * - Tease builds over a minute or so and then backs right off, again and
 *   again: edging, on its own
 *
 * The session's phases still say how far along things are (a peak bursts
 * more, the wind-down calms). Balanced is no mood at all: the plain mapping
 * the session source has always had.
 *
 * The presets are fixed. People make their own too (a copy of a preset, or
 * from scratch): a custom mood is a name, an icon and a MoodStyle, kept
 * under KEYS.motionMoods and cleaned on every load (`cleanCustomMoods`), so
 * a hand-edited or half-written one can only ever be a mood within the
 * limits below, never a broken one. Anything that names a mood by id and
 * finds no such mood (one deleted since) gets the plain mapping, Balanced.
 *
 * Pure, with randomness handed in, so it can be tested without a clock.
 * What it gives are targets only: the motion engine still ramps toward
 * them, applies the intensity knob and edges, caps the speed at the
 * ceiling, and the device's own range applies after that.
 */
import type { StrokeShape } from './motionMath'
import { clamp, lerp } from './motionMath'

/** The moods that come with playhound. */
export type PresetMoodId = 'balanced' | 'relaxed' | 'playful' | 'intense' | 'tease'
/** A preset's id, or one of the user's own moods (`my-…`). */
export type MoodId = PresetMoodId | (string & {})

export interface Mood {
  id: MoodId
  label: string
  /** One short line for the picker. */
  hint: string
  icon: string
  /** One the user made: it can be changed and deleted. */
  custom?: boolean
}

export const MOODS: (Mood & { id: PresetMoodId })[] = [
  { id: 'balanced', label: 'Balanced', hint: 'Steady strokes that follow the session, as before', icon: 'i-carbon-time-plot' },
  { id: 'relaxed', label: 'Relaxed', hint: 'Slow and deep, with long easy changes', icon: 'i-carbon-moon' },
  { id: 'playful', label: 'Playful', hint: 'Keeps changing it up: quick, slow, shallow, deep, little pauses', icon: 'i-carbon-face-wink' },
  { id: 'intense', label: 'Intense', hint: 'Fast and deep, climbing early, hardly a break', icon: 'i-carbon-fire' },
  { id: 'tease', label: 'Tease', hint: 'Builds you up, then backs right off. Over and over', icon: 'i-carbon-hourglass' },
]

export const isPresetMood = (v: unknown): v is PresetMoodId => MOODS.some(m => m.id === v)

/** How a mood moves. Shares are of the user's own slowest–fastest and shallowest–deepest. */
export interface MoodStyle {
  /** Where the session's intensity, 0–1, lands in the speed band. */
  speed: [number, number]
  /** And in the depth band. */
  depth: [number, number]
  /** Over 1 it stays low for longer as the session builds; under 1 it climbs early. */
  curve: number
  /** How far a move strays from that level, either way, as a share of the band. */
  swing: number
  /** How far the middle of the stroke wanders from the centre, either way, as a share of the axis. */
  wander: number
  /** Stroke shapes it picks, by weight. */
  shapes: Partial<Record<StrokeShape, number>>
  /** How long a move lasts, seconds. */
  every: [number, number]
  /** Seconds to glide into the next move. */
  glide: number
  /** A slow swell in speed within a move (either way, a share of the band), and how long one takes, seconds. */
  sway: number
  swayPeriod: [number, number]
  /** Chances, after a move, of a pause, a tease at the tip or a burst. */
  pause: number
  pauseSec: [number, number]
  tease: number
  burst: number
  /** Builds toward the top of its band over this many seconds, then backs right off. */
  build?: [number, number]
}

export const MOOD_STYLES: Record<Exclude<PresetMoodId, 'balanced'>, MoodStyle> = {
  relaxed: {
    speed: [0.02, 0.42],
    depth: [0.5, 1],
    curve: 1.3,
    swing: 0.1,
    wander: 0.04,
    shapes: { ease: 3, sine: 2 },
    every: [20, 45],
    glide: 6,
    sway: 0.06,
    swayPeriod: [10, 18],
    pause: 0.1,
    pauseSec: [3, 6],
    tease: 0,
    burst: 0,
  },
  playful: {
    speed: [0.15, 0.8],
    depth: [0.1, 0.9],
    curve: 1,
    swing: 0.35,
    wander: 0.2,
    shapes: { sine: 3, pulse: 2, ease: 2, sharp: 1 },
    every: [5, 13],
    glide: 1.5,
    sway: 0.1,
    swayPeriod: [4, 9],
    pause: 0.12,
    pauseSec: [1.5, 4],
    tease: 0.18,
    burst: 0.12,
  },
  intense: {
    speed: [0.45, 1],
    depth: [0.6, 1],
    curve: 0.75,
    swing: 0.15,
    wander: 0.05,
    shapes: { sine: 3, sharp: 2, saw: 1 },
    every: [12, 28],
    glide: 2.5,
    sway: 0.08,
    swayPeriod: [6, 12],
    pause: 0.04,
    pauseSec: [1.5, 3],
    tease: 0,
    burst: 0.22,
  },
  tease: {
    speed: [0.08, 0.85],
    depth: [0.15, 0.85],
    curve: 1,
    swing: 0.12,
    wander: 0.15,
    shapes: { ease: 3, sine: 2, pulse: 1 },
    every: [6, 14],
    glide: 2,
    sway: 0.06,
    swayPeriod: [5, 10],
    pause: 0.12,
    pauseSec: [3, 8],
    tease: 0.3,
    burst: 0,
    build: [45, 100],
  },
}

// ─── The user's own moods ─────────────────────────────────────────────────────

/** A mood the user made: a name, an icon for the card, and how it moves. */
export interface CustomMood {
  id: string
  label: string
  icon: string
  style: MoodStyle
}

export const MAX_CUSTOM_MOODS = 30
export const MOOD_NAME_MAX = 24

/** Icons a custom mood can wear on the card (none of the presets' own). */
export const CUSTOM_MOOD_ICONS = [
  'i-carbon-favorite',
  'i-carbon-star',
  'i-carbon-lightning',
  'i-carbon-rocket',
  'i-carbon-sun',
  'i-carbon-snowflake',
  'i-carbon-rain-drop',
  'i-carbon-music',
  'i-carbon-mountain',
  'i-carbon-sprout',
] as const

/**
 * What a custom mood may hold, beyond the speed and depth bands (shares,
 * 0–1). The editor's sliders keep to these and so does every load, so even a
 * hand-edited mood moves like one the editor could have made. None of it
 * can reach past the user's own limits anyway: speeds and depths are shares
 * of the session mapping, and the motion engine still caps the speed and
 * applies the intensity knob after.
 */
export const MOOD_LIMITS = {
  curve: [0.5, 2],
  swing: [0, 0.5],
  wander: [0, 0.3],
  weight: [0, 5],
  every: [2, 120],
  glide: [0, 10],
  sway: [0, 0.25],
  swayPeriod: [2, 40],
  chance: [0, 0.5],
  pauseSec: [1, 30],
  build: [20, 300],
} as const satisfies Record<string, readonly [number, number]>

/**
 * Where a mood made from scratch starts: Balanced written out as a mood, the
 * session's intensity straight onto the whole band, one steady move after
 * another, nothing thrown in. Copying Balanced gives the same.
 */
export const PLAIN_STYLE: MoodStyle = {
  speed: [0, 1],
  depth: [0, 1],
  curve: 1,
  swing: 0,
  wander: 0,
  shapes: { sine: 1 },
  every: [15, 30],
  glide: 2,
  sway: 0,
  swayPeriod: [6, 12],
  pause: 0,
  pauseSec: [2, 5],
  tease: 0,
  burst: 0,
}

/** The stroke shapes a mood can pick from, in the Motion panel's order. */
export const MOOD_SHAPES: StrokeShape[] = ['sine', 'ease', 'pulse', 'saw', 'sharp']

/** How a build goes when it is switched on in the editor: Tease's. */
export const DEFAULT_BUILD: [number, number] = [45, 100]

/** How a mood moves: a preset's style, or null for Balanced and for an id no preset has. */
export function presetStyle(id: MoodId): MoodStyle | null {
  return (MOOD_STYLES as Record<string, MoodStyle>)[id] ?? null
}

/**
 * How the mood with this id moves: one of the user's, else a preset's. Null
 * means the plain mapping, for Balanced and for a mood that is gone (deleted,
 * or never on this device).
 */
export function styleOf(id: MoodId, custom: readonly CustomMood[]): MoodStyle | null {
  return custom.find(m => m.id === id)?.style ?? presetStyle(id)
}

/** A custom mood as the picker shows it, its line written from what it does. */
export function customAsMood(m: CustomMood): Mood {
  return { id: m.id, label: m.label, icon: m.icon, hint: describeMood(m.style), custom: true }
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function within(v: unknown, [lo, hi]: readonly [number, number], fallback: number): number {
  return clamp(finite(v) ? v : fallback, lo, hi)
}

/** A [low, high] pair inside `limits`, in order. */
function range(v: unknown, limits: readonly [number, number], fallback: readonly [number, number]): [number, number] {
  const pair = Array.isArray(v) ? v : []
  const a = within(pair[0], limits, fallback[0])
  const b = within(pair[1], limits, fallback[1])
  return [Math.min(a, b), Math.max(a, b)]
}

/**
 * Whatever storage holds, as a style that can be trusted: every number
 * finite and inside MOOD_LIMITS, bands in order, at least one stroke shape.
 * Missing parts come from `base`.
 */
export function cleanMoodStyle(raw: unknown, base: MoodStyle = PLAIN_STYLE): MoodStyle {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const shapesRaw = (r.shapes && typeof r.shapes === 'object' ? r.shapes : base.shapes) as Record<string, unknown>
  const shapes: MoodStyle['shapes'] = {}
  for (const shape of MOOD_SHAPES) {
    const w = within(shapesRaw[shape], MOOD_LIMITS.weight, 0)
    if (w > 0)
      shapes[shape] = w
  }
  if (!Object.keys(shapes).length)
    shapes.sine = 1
  const style: MoodStyle = {
    speed: range(r.speed, [0, 1], base.speed),
    depth: range(r.depth, [0, 1], base.depth),
    curve: within(r.curve, MOOD_LIMITS.curve, base.curve),
    swing: within(r.swing, MOOD_LIMITS.swing, base.swing),
    wander: within(r.wander, MOOD_LIMITS.wander, base.wander),
    shapes,
    every: range(r.every, MOOD_LIMITS.every, base.every),
    glide: within(r.glide, MOOD_LIMITS.glide, base.glide),
    sway: within(r.sway, MOOD_LIMITS.sway, base.sway),
    swayPeriod: range(r.swayPeriod, MOOD_LIMITS.swayPeriod, base.swayPeriod),
    pause: within(r.pause, MOOD_LIMITS.chance, base.pause),
    pauseSec: range(r.pauseSec, MOOD_LIMITS.pauseSec, base.pauseSec),
    tease: within(r.tease, MOOD_LIMITS.chance, base.tease),
    burst: within(r.burst, MOOD_LIMITS.chance, base.burst),
  }
  if (Array.isArray(r.build))
    style.build = range(r.build, MOOD_LIMITS.build, DEFAULT_BUILD)
  return style
}

/** A name for the card: one line, not too long, never empty. */
export function cleanMoodName(v: unknown): string {
  const name = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MOOD_NAME_MAX).trim() : ''
  return name || 'My mood'
}

/**
 * The user's moods as storage (or a backup) gives them back: broken entries
 * dropped, ids unique and never a preset's, names and icons tidied, every
 * style cleaned. Only these ever reach the motion engine.
 */
export function cleanCustomMoods(raw: unknown): CustomMood[] {
  const out: CustomMood[] = []
  const ids = new Set<string>()
  for (const m of Array.isArray(raw) ? raw : []) {
    if (out.length >= MAX_CUSTOM_MOODS)
      break
    if (!m || typeof m !== 'object')
      continue
    const r = m as Record<string, unknown>
    if (typeof r.id !== 'string' || !r.id || r.id.length > 64 || isPresetMood(r.id) || ids.has(r.id))
      continue
    ids.add(r.id)
    out.push({
      id: r.id,
      label: cleanMoodName(r.label),
      icon: (CUSTOM_MOOD_ICONS as readonly string[]).includes(r.icon as string) ? r.icon as string : CUSTOM_MOOD_ICONS[0],
      style: cleanMoodStyle(r.style),
    })
  }
  return out
}

/** `base`, or `base 2`, `base 3`… whichever no mood is called yet. */
export function uniqueMoodName(base: string, taken: readonly string[]): string {
  const lower = new Set(taken.map(t => t.toLowerCase()))
  const name = cleanMoodName(base)
  if (!lower.has(name.toLowerCase()))
    return name
  for (let n = 2; ; n++) {
    const tail = ` ${n}`
    const next = `${name.slice(0, MOOD_NAME_MAX - tail.length).trim()}${tail}`
    if (!lower.has(next.toLowerCase()))
      return next
  }
}

let idSeq = 0
/**
 * A new mood of the user's: a copy of `from` (a preset or one of theirs),
 * or from scratch (null, or Balanced, which has no style of its own: it
 * starts as PLAIN_STYLE). `taken` is every mood's name, so the new one's
 * differs.
 */
export function newCustomMood(from: { label: string, icon: string, style: MoodStyle | null, custom?: boolean } | null, taken: readonly string[]): CustomMood {
  idSeq = (idSeq + 1) % 1e6
  const base = from?.custom ? from.label : from?.style ? `My ${from.label.toLowerCase()}` : 'My mood'
  const icon = from?.custom && (CUSTOM_MOOD_ICONS as readonly string[]).includes(from.icon)
    ? from.icon
    : CUSTOM_MOOD_ICONS[(taken.length + idSeq) % CUSTOM_MOOD_ICONS.length]
  return {
    id: `my-${Date.now().toString(36)}${idSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    label: uniqueMoodName(base, taken),
    icon,
    // Cleaning builds fresh arrays, so the copy shares nothing with what it came from.
    style: cleanMoodStyle(from?.style ?? PLAIN_STYLE),
  }
}

const mid = ([lo, hi]: readonly [number, number]) => (lo + hi) / 2

function joinWords(words: string[]): string {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/** One short line on what a style does, in the presets' words, for a custom mood on the card. */
export function describeMood(s: MoodStyle): string {
  const speed = mid(s.speed) < 0.3 ? 'slow' : mid(s.speed) < 0.55 ? 'mid-speed' : 'fast'
  const depth = mid(s.depth) < 0.4 ? 'shallow' : mid(s.depth) < 0.7 ? 'mid-depth' : 'deep'
  // A wide band in both is the session's own climb, slow and shallow to fast and deep.
  const wide = s.speed[1] - s.speed[0] >= 0.7 && s.depth[1] - s.depth[0] >= 0.7
  const what = wide ? 'following the session' : `${speed} and ${depth}`
  const parts: string[] = []
  if (s.curve < 0.85)
    parts.push('climbing early')
  else if (s.curve > 1.15)
    parts.push('slow to climb')
  const every = mid(s.every)
  const steady = s.swing <= 0.03 && s.sway <= 0.02 && s.wander <= 0.02
  if (s.swing >= 0.25 || (every <= 10 && s.swing > 0.05))
    parts.push('keeps changing it up')
  else if (!steady && every >= 25)
    parts.push('long easy changes')
  const extras = [s.pause >= 0.03 && 'pauses', s.tease >= 0.03 && 'teases at the tip', s.burst >= 0.03 && 'bursts'].filter((w): w is string => !!w)
  if (extras.length)
    parts.push(`with ${joinWords(extras)}`)
  if (s.build)
    parts.push('builds you up, then backs right off')
  const lead = steady ? `Steady strokes, ${what}` : `${what[0].toUpperCase()}${what.slice(1)}`
  return [lead, ...parts].join(', ')
}

/**
 * What a mood is doing: a plain move (`build` while Tease climbs), a pause,
 * a tease at the tip, a burst, or backing off at the top of a build.
 */
export type MoveKind = 'move' | 'build' | 'pause' | 'tease' | 'burst' | 'backoff'

export const MOVE_TEXT: Record<MoveKind, string> = {
  move: 'Moving',
  build: 'Building',
  pause: 'Pausing',
  tease: 'Teasing',
  burst: 'Burst',
  backoff: 'Backing off',
}

/** The session's phase, as the session engine names it. */
export type SessionPhaseName = 'idle' | 'entry' | 'build' | 'peak' | 'descent'

export interface MoodInput {
  /** The session's intensity, 0–1. */
  intensity: number
  phase?: SessionPhaseName
  /** The user's session mapping (Motion panel): strokes per minute and depth, slowest to fastest. */
  minSpm: number
  maxSpm: number
  minDepth: number
  maxDepth: number
  /** The middle of the stroke, 0–1. */
  center: number
}

export interface MoodFrame {
  spm: number
  /** Share of the axis. */
  depth: number
  center: number
  doing: MoveKind
}

/** A small seeded random source (mulberry32), so a run can be replayed in a test. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function smooth(u: number) {
  const x = clamp(u, 0, 1)
  return x * x * (3 - 2 * x)
}

/** Where the session's intensity lands for a mood, 0–1 of its band. */
export function moodLevel(style: MoodStyle, intensity: number): number {
  return clamp(intensity, 0, 1) ** style.curve
}

/** How the session's phase leans on the chances: a peak bursts more and changes sooner, the wind-down calms. */
function phaseLean(phase: SessionPhaseName | undefined) {
  if (phase === 'peak')
    return { burst: 1.8, pause: 0.7, every: 0.85 }
  if (phase === 'descent')
    return { burst: 0, pause: 1.3, every: 1.2 }
  if (phase === 'entry')
    return { burst: 0.5, pause: 1, every: 1 }
  return { burst: 1, pause: 1, every: 1 }
}

interface Move {
  kind: MoveKind
  /** Off the mood's level, shares of the band. */
  dSpeed: number
  dDepth: number
  /** Depth outright, a share of the axis (pauses and teases), instead of from the band. */
  depthAbs: number | null
  /** Speed held at the bottom of the band (pauses). */
  still: boolean
  /** The middle of the stroke, off the centre. */
  offset: number
  shape: StrokeShape
  start: number
  end: number
  glide: number
  sway: number
  swayPeriod: number
  swayShift: number
}

interface Out { spm: number, depth: number, offset: number }

/**
 * One mood generator for the motion engine. `step` once a frame with the
 * time since the last; `shapeAt` with the stroke phase each time a position
 * is worked out, so the shape changes only where every shape is at the
 * bottom (the start of a stroke) and the stroke never jumps.
 */
export function createMoodGenerator(rand: () => number = Math.random) {
  let t = 0
  let move: Move | null = null
  let lastMood: MoodId | null = null
  let from: Out | null = null
  let last: Out | null = null
  let active: StrokeShape | null = null
  let pending: StrokeShape = 'sine'
  let lastPhase = 0
  /** Tease's climb: when it started and how long it takes. */
  let buildStart = 0
  let buildLen = 0

  const between = ([lo, hi]: [number, number]) => lo + (hi - lo) * rand()
  const either = () => rand() * 2 - 1

  function pickShape(weights: MoodStyle['shapes']): StrokeShape {
    const list = Object.entries(weights) as [StrokeShape, number][]
    const total = list.reduce((s, [, w]) => s + w, 0)
    let r = rand() * total
    for (const [shape, w] of list) {
      r -= w
      if (r <= 0)
        return shape
    }
    return list[list.length - 1]?.[0] ?? 'sine'
  }

  function startBuild(style: MoodStyle) {
    buildStart = t
    buildLen = style.build ? between(style.build) : 0
  }

  function nextMove(style: MoodStyle, phase: SessionPhaseName | undefined): Move {
    const lean = phaseLean(phase)
    const prev = move?.kind
    const afterEvent = prev === 'pause' || prev === 'tease' || prev === 'burst' || prev === 'backoff'
    const base = {
      dSpeed: 0,
      dDepth: 0,
      depthAbs: null,
      still: false,
      offset: 0,
      shape: pickShape(style.shapes),
      start: t,
      sway: 0,
      swayPeriod: 8,
      swayShift: 0,
    }

    // At the top of a build: back right off, then climb again from low.
    if (style.build && t - buildStart >= buildLen) {
      const len = between(style.pauseSec) * 1.5
      startBuild(style)
      return { ...base, kind: 'backoff', depthAbs: 0, still: true, end: t + len, glide: Math.min(3, len / 2) }
    }

    // One event at a time: what follows a pause, tease or burst is a plain move.
    if (!afterEvent && prev) {
      const pause = style.pause * lean.pause
      const tease = style.tease
      const burst = style.burst * lean.burst
      const r = rand()
      if (r < pause) {
        const len = between(style.pauseSec)
        return { ...base, kind: 'pause', depthAbs: 0, still: true, end: t + len, glide: Math.min(1.5, len / 2) }
      }
      if (r < pause + tease) {
        // Short quick strokes high on the axis: at the tip.
        const len = between([4, 9])
        return {
          ...base,
          kind: 'tease',
          dSpeed: 0.12 + 0.12 * rand(),
          depthAbs: 0.12 + 0.13 * rand(),
          offset: 0.2 + 0.12 * rand(),
          shape: rand() < 0.5 ? 'ease' : 'pulse',
          end: t + len,
          glide: Math.min(1.5, len / 3),
        }
      }
      if (r < pause + tease + burst) {
        const len = between([4, 10])
        return {
          ...base,
          kind: 'burst',
          dSpeed: 0.3 + 0.2 * rand(),
          dDepth: 0.25,
          shape: rand() < 0.6 ? 'sine' : 'sharp',
          end: t + len,
          glide: Math.min(2, len / 3),
        }
      }
    }

    const len = between(style.every) * lean.every
    return {
      ...base,
      kind: style.build ? 'build' : 'move',
      dSpeed: style.swing * either(),
      dDepth: style.swing * either(),
      offset: style.wander * either(),
      end: t + len,
      glide: Math.min(style.glide, len * 0.6),
      sway: style.sway,
      swayPeriod: between(style.swayPeriod),
      swayShift: rand() * Math.PI * 2,
    }
  }

  /** Where the move wants things now, before gliding in from the last one. */
  function target(m: Move, style: MoodStyle, input: MoodInput): Out {
    let level = moodLevel(style, input.intensity)
    if (style.build && buildLen > 0) {
      // Climbs from a third of the way to a little past the level it would be at, then backs off.
      level = clamp(level * (0.3 + 0.85 * smooth((t - buildStart) / buildLen)), 0, 1)
    }
    const since = t - m.start
    const sway = m.sway ? m.sway * Math.sin((since / m.swayPeriod) * Math.PI * 2 + m.swayShift) : 0
    const depthSway = m.sway ? m.sway * 0.5 * Math.sin((since / (m.swayPeriod * 1.6)) * Math.PI * 2 + m.swayShift + 1.3) : 0

    const speedShare = m.still ? 0 : clamp(lerp(style.speed[0], style.speed[1], clamp(level + m.dSpeed + sway, 0, 1)), 0, 1)
    const depthShare = clamp(lerp(style.depth[0], style.depth[1], clamp(level + m.dDepth + depthSway, 0, 1)), 0, 1)

    const spmLo = Math.min(input.minSpm, input.maxSpm)
    const spmHi = Math.max(input.minSpm, input.maxSpm)
    const spm = clamp(lerp(spmLo, spmHi, speedShare), spmLo, spmHi)
    const depth = clamp(m.depthAbs ?? lerp(input.minDepth, input.maxDepth, depthShare), 0, Math.max(0, Math.min(1, input.maxDepth)))
    return { spm, depth, offset: m.offset }
  }

  /** The stroke stays on the axis however it wanders (it keeps to where the plain centre puts it otherwise). */
  function placed(offset: number, depth: number, center: number): number {
    const lo = Math.min(0, depth / 2 - center)
    const hi = Math.max(0, 1 - depth / 2 - center)
    return clamp(center + clamp(offset, lo, hi), 0, 1)
  }

  return {
    /**
     * This frame's targets for a mood; null for Balanced, which is the plain
     * mapping. `style` is how the mood moves: a preset's own unless given
     * (one of the user's, see `styleOf`); null is the plain mapping too.
     * It is read afresh each frame, so a mood changed while it runs (the
     * editor's sliders) is felt straight away.
     */
    step(mood: MoodId, dt: number, input: MoodInput, style: MoodStyle | null = presetStyle(mood)): MoodFrame | null {
      if (!style) {
        lastMood = mood
        return null
      }
      t += Math.max(0, dt)
      // A new mood takes over at once, gliding in from wherever things are.
      if (mood !== lastMood) {
        lastMood = mood
        move = null
        startBuild(style)
      }
      // Building switched off while the mood runs, and on again: the first climb starts then.
      else if (!style.build) {
        buildLen = 0
      }
      else if (buildLen === 0) {
        startBuild(style)
      }
      if (!move || t >= move.end) {
        from = last
        move = nextMove(style, input.phase)
        pending = move.shape
      }
      const want = target(move, style, input)
      // From rest, the stroke's middle glides out from the centre rather than jumping there.
      from ??= { ...want, offset: 0 }
      const k = move.glide > 0 ? smooth((t - move.start) / move.glide) : 1
      const out: Out = { spm: lerp(from.spm, want.spm, k), depth: lerp(from.depth, want.depth, k), offset: lerp(from.offset, want.offset, k) }
      last = out
      return { spm: out.spm, depth: out.depth, center: placed(out.offset, out.depth, input.center), doing: move.kind }
    },

    /** The stroke shape for this stroke phase (radians): a new one only once the stroke starts over. */
    shapeAt(phase: number): StrokeShape {
      if (active === null || phase < lastPhase - Math.PI)
        active = pending
      lastPhase = phase
      return active
    },

    reset() {
      t = 0
      move = null
      lastMood = null
      from = null
      last = null
      active = null
      lastPhase = 0
      buildStart = 0
      buildLen = 0
    },
  }
}
