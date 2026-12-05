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
 * Pure, with randomness handed in, so it can be tested without a clock.
 * What it gives are targets only: the motion engine still ramps toward
 * them, applies the intensity knob and edges, caps the speed at the
 * ceiling, and the device's own range applies after that.
 */
import type { StrokeShape } from './motionMath'
import { clamp, lerp } from './motionMath'

export type MoodId = 'balanced' | 'relaxed' | 'playful' | 'intense' | 'tease'

export interface Mood {
  id: MoodId
  label: string
  /** One short line for the picker. */
  hint: string
  icon: string
}

export const MOODS: Mood[] = [
  { id: 'balanced', label: 'Balanced', hint: 'Steady strokes that follow the session, as before', icon: 'i-carbon-time-plot' },
  { id: 'relaxed', label: 'Relaxed', hint: 'Slow and deep, with long easy changes', icon: 'i-carbon-moon' },
  { id: 'playful', label: 'Playful', hint: 'Keeps changing it up: quick, slow, shallow, deep, little pauses', icon: 'i-carbon-face-wink' },
  { id: 'intense', label: 'Intense', hint: 'Fast and deep, climbing early, hardly a break', icon: 'i-carbon-fire' },
  { id: 'tease', label: 'Tease', hint: 'Builds you up, then backs right off. Over and over', icon: 'i-carbon-hourglass' },
]

export const isMoodId = (v: unknown): v is MoodId => MOODS.some(m => m.id === v)
export const moodById = (id: MoodId): Mood => MOODS.find(m => m.id === id) ?? MOODS[0]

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

export const MOOD_STYLES: Record<Exclude<MoodId, 'balanced'>, MoodStyle> = {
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
    /** This frame's targets for a mood; null for Balanced, which is the plain mapping. */
    step(mood: MoodId, dt: number, input: MoodInput): MoodFrame | null {
      if (mood === 'balanced') {
        lastMood = mood
        return null
      }
      const style = MOOD_STYLES[mood]
      t += Math.max(0, dt)
      // A new mood takes over at once, gliding in from wherever things are.
      if (mood !== lastMood) {
        lastMood = mood
        move = null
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
