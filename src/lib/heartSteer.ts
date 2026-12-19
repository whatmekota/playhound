/**
 * Heart rate steering the intensity knob: "Calm me down" (the knob falls as
 * arousal rises) or "Push me" (it rises with it).
 *
 * Arousal (lib/heartRate) is already smoothed, but still wanders a few
 * percent from beat to beat, and the knob must not. So the target is smoothed
 * once more, the knob only sets off once the target is a few percent away,
 * and it moves a few percent a second, quicker down than up. It never jumps.
 *
 * Other hands are on the knob too, and steering gives way to each of them,
 * with the same etiquette as a plugin that steers it (NeuroJack does it from
 * an EEG headband):
 * - Panic switches steering off, and it stays off until switched on again.
 *   (The app lock is a panic too; one that comes before steering ever took
 *   the knob, the lock at startup, leaves it waiting instead.)
 * - The user moving the knob (slider, keys, phone, gamepad, headset) switches
 *   it off: the knob is theirs again.
 * - A plugin holding the knob (session.intensity.set, until it restores)
 *   outranks it: steering waits.
 * - An edge owns the knob while it runs: steering waits and carries on after.
 * - A rule moving the knob wins for that moment: steering waits while the
 *   rule's ramp runs, then carries on from wherever the rule left the knob.
 *   So a rule's nudge lasts until steering has eased back to what arousal
 *   asks for; a rule is never blocked, and never switches steering off.
 * - With no heart rate it holds where it is, and after ten seconds it stops.
 *
 * It never touches the knob before the first reading with a resting rate
 * behind it: arousal means nothing until then.
 *
 * Pure: useHeartSteer owns the clock, the readings and the knob.
 */

export type SteerMode = 'off' | 'calm' | 'push'

/** The knob's span for a mode: calm goes from high to low, push from low to high. 0.1–2, like the knob. */
export interface SteerRange {
  low: number
  high: number
}

export interface HeartSteerSettings {
  mode: SteerMode
  calm: SteerRange
  push: SteerRange
  /**
   * How quickly the knob follows arousal, times the usual pace: 1 is the
   * pace below (STEER_UP_PER_SEC and the rest), 2 twice as quick.
   */
  speed: number
}

/** The knob's own range. */
export const STEER_MIN = 0.1
export const STEER_MAX = 2
/** Low and high keep this far apart. */
export const STEER_SPAN = 0.05

/** How slow and how quick steering may follow, times the usual pace. */
export const STEER_SPEED_MIN = 0.5
export const STEER_SPEED_MAX = 4

/** Calm: full at rest, down to the knob's floor at full arousal. Push: from 40% up to full. */
export function defaultSteer(): HeartSteerSettings {
  return { mode: 'off', calm: { low: 0.1, high: 1 }, push: { low: 0.4, high: 1 }, speed: 1 }
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const speedOf = (v: number | undefined) => (finite(v) ? clamp(v, STEER_SPEED_MIN, STEER_SPEED_MAX) : 1)

/** A range within the knob, low under high by STEER_SPAN at least; `fallback` for what is missing or nonsense. */
export function clampRange(r: Partial<SteerRange> | null | undefined, fallback: SteerRange): SteerRange {
  const low = clamp(finite(r?.low) ? r.low : fallback.low, STEER_MIN, STEER_MAX - STEER_SPAN)
  const high = clamp(finite(r?.high) ? r.high : fallback.high, low + STEER_SPAN, STEER_MAX)
  return { low: Math.round(low * 100) / 100, high: Math.round(high * 100) / 100 }
}

/** Settings as stored, made whole: a known mode and both ranges within the knob. */
export function normaliseSteer(v: unknown): HeartSteerSettings {
  const d = defaultSteer()
  const s = (v && typeof v === 'object' ? v : {}) as Partial<HeartSteerSettings>
  return {
    mode: s.mode === 'calm' || s.mode === 'push' ? s.mode : 'off',
    calm: clampRange(s.calm, d.calm),
    push: clampRange(s.push, d.push),
    speed: finite(s.speed) ? Math.round(clamp(s.speed, STEER_SPEED_MIN, STEER_SPEED_MAX) * 100) / 100 : d.speed,
  }
}

/**
 * Where the knob should be at this arousal (0–1). Calm: `high` at rest down
 * to `low` at full arousal. Push: `low` at rest up to `high`. Straight between;
 * arousal itself already eases in over the first few beats above resting.
 */
export function steerTarget(arousal: number, mode: 'calm' | 'push', range: SteerRange): number {
  const a = clamp(finite(arousal) ? arousal : 0, 0, 1)
  const { low, high } = clampRange(range, range)
  return mode === 'calm' ? high - (high - low) * a : low + (high - low) * a
}

// ─── Following ───────────────────────────────────────────────────────────────

/** Up: 3% a second, so 40% to 100% takes twenty seconds. */
export const STEER_UP_PER_SEC = 0.03
/** Down is the safe way, so quicker. */
export const STEER_DOWN_PER_SEC = 0.05
/** The target is smoothed over this many seconds on top of arousal's own smoothing. */
export const STEER_SMOOTH_SEC = 4
/** The knob only sets off once the target is this far away… */
export const STEER_DEADBAND = 0.03
/** …and stops once it is this close. */
export const STEER_SETTLE = 0.005
/** No reading for this long: hold where it is. */
export const STEER_HOLD_MS = 3000
/** No reading for this long: stop. */
export const STEER_LOST_MS = 10_000
/** A late tick (a throttled background window) still moves only this many seconds' worth. */
export const STEER_MAX_DT = 1
/** The knob is kept to the percent; our own write lands within this of what we meant. */
const KNOB_SLACK = 0.006

/** One step toward `to`, `dt` seconds on, at the steering rate times `speed`. */
export function steerSlew(from: number, to: number, dt: number, speed = 1): number {
  const up = to > from
  const most = (up ? STEER_UP_PER_SEC : STEER_DOWN_PER_SEC) * Math.max(0, dt) * speedOf(speed)
  return up ? Math.min(to, from + most) : Math.max(to, from - most)
}

/**
 * - off: switched off
 * - waiting: switched on, no reading with a resting rate yet (or the app is
 *   locked before it started); it moves nothing
 * - steering: following arousal
 * - plugin / edge / rule: has the knob, but waits while one of those does
 * - held: lost the heart rate; holds where it is until it comes back, or stops
 */
export type SteerStatus = 'off' | 'waiting' | 'steering' | 'plugin' | 'edge' | 'rule' | 'held'
export type SteerStop = 'panic' | 'manual' | 'lost'

export interface SteerState {
  status: SteerStatus
  /** Has had the knob since it was switched on; only then does a hand on the knob switch it off. */
  owned: boolean
  /** Where it means the knob to be, unrounded, so small steps add up. */
  pos: number | null
  /** The smoothed target; null before the first reading. */
  target: number | null
  /** On its way to the target (the deadband is behind it). */
  moving: boolean
  /** The last step, ms. */
  at: number | null
}

export function createSteerState(): SteerState {
  return { status: 'off', owned: false, pos: null, target: null, moving: false, at: null }
}

export interface SteerInputs {
  /** ms */
  now: number
  mode: SteerMode
  range: SteerRange
  /** The knob as it is now. */
  knob: number
  /** The latest arousal with a resting rate behind it, and when it came (ms); null before the first. */
  arousal: number | null
  readingAt: number | null
  /** Panic, and whose: someone pressing it, or the app lock. */
  panic: 'hand' | 'lock' | null
  /** The user moved the knob since the last step. */
  manual: boolean
  /** A plugin has the knob. */
  plugin: boolean
  /** An edge is running. */
  edge: boolean
  /** A rule is moving the knob. */
  rule: boolean
  /** How quickly to follow, times the usual pace (settings.speed); 1 when left out. */
  speed?: number
}

export interface SteerStep {
  state: SteerState
  /** Set the knob to this, or leave it (null). */
  write: number | null
  /** It switched itself off this step, and why; the mode goes back to off. */
  stop: SteerStop | null
  /** It took the knob this step, for the first time since it was switched on. */
  started: boolean
}

/** One step of steering. Call it a few times a second while a mode is on. */
export function stepSteer(s: SteerState, i: SteerInputs): SteerStep {
  const idle = (stop: SteerStop | null): SteerStep => ({ state: { ...createSteerState(), at: i.now }, write: null, stop, started: false })
  const wait = (status: SteerStatus, extra: Partial<SteerState> = {}): SteerStep =>
    ({ state: { ...s, status, moving: false, at: i.now, ...extra }, write: null, stop: null, started: false })

  if (i.mode === 'off')
    return idle(null)
  if (i.panic === 'hand' || (i.panic === 'lock' && s.owned))
    return idle('panic')
  if (i.panic)
    return wait('waiting')
  if (i.manual && s.owned)
    return idle('manual')

  const age = i.readingAt === null || i.arousal === null ? Number.POSITIVE_INFINITY : i.now - i.readingAt
  if (age > STEER_HOLD_MS) {
    if (!s.owned)
      return wait('waiting')
    return age > STEER_LOST_MS ? idle('lost') : wait('held')
  }

  const dt = s.at === null ? 0 : Math.min(STEER_MAX_DT, Math.max(0, (i.now - s.at) / 1000))
  const raw = steerTarget(i.arousal!, i.mode, i.range)
  // Quicker following also smooths over less time, or the target would lag behind the knob.
  const speed = speedOf(i.speed)
  const target = s.target === null ? raw : s.target + (raw - s.target) * (1 - Math.exp(-dt * speed / STEER_SMOOTH_SEC))

  // Someone who outranks it has the knob: keep up with arousal, move nothing.
  if (i.plugin)
    return wait('plugin', { target })
  if (i.edge)
    return wait('edge', { target })
  if (i.rule)
    return wait('rule', { target })

  // Carry on from wherever the knob is when someone else moved it since (a rule, a plugin handing back) or on the first step.
  let pos = s.pos !== null && Math.abs(i.knob - s.pos) <= KNOB_SLACK ? s.pos : i.knob
  let moving = s.moving || Math.abs(target - pos) >= STEER_DEADBAND
  if (moving) {
    pos = steerSlew(pos, target, dt, speed)
    if (Math.abs(target - pos) <= STEER_SETTLE)
      moving = false
  }
  return {
    state: { status: 'steering', owned: true, pos, target, moving, at: i.now },
    write: Math.abs(pos - i.knob) >= 0.005 ? pos : null,
    stop: null,
    started: !s.owned,
  }
}
