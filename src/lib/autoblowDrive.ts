/**
 * What the motion makes an Autoblow device do (experimental: not tried on a
 * real device yet). Pure, so it can be tested against made-up position
 * streams; the link and the clock are composables/useAutoblow.ts.
 *
 * Both follow the positions sent toward the devices on L0 (addAxisListener):
 * scripts, the motion generator, moods, programmes, rules and plugins, after
 * the intensity knob, edges and plugins' filters. Neither can follow single
 * strokes: commands go through Autoblow's cloud (a few hundred ms, 160 a
 * minute at most), so both follow the pace instead.
 *
 * VacuGlide: speed only. There is no position, just a motor speed (0–100%),
 * a stop, and two air valves that set the stroke length. Autoblow's own
 * funscript player turns each move's velocity into motor speed with 600
 * position units a second as 100%; here the velocity is averaged over the
 * last 1.5 s (about two strokes), so cloud jitter and one fast stroke don't
 * make it jump, then scaled by the user's Max speed. A moving stroke never
 * drops below 5% (the motor stalls under that); held still for 1.5 s, the
 * motor stops. Changes go at most every 500 ms and only when they move 3% or
 * more. The valves are never moved from here.
 *
 * VacuPump: pressure, not positions. Autoblow's API holds a target vacuum
 * (manual mode) and lets it out when the target goes back to 0 (their own
 * example waits 3 s, then stops manual mode; stopping alone keeps the
 * vacuum). Its stroke mode is left alone: the docs don't say what its speed
 * means, whether a new config applies while it runs, or how to let the
 * vacuum out from it (its stop and pause keep it), and its pressure side
 * goes up to +60 kPa. So the vacuum here is a level: the pace and the
 * intensity knob, up to the user's Max vacuum, changed at most every 2 s,
 * rising at most 3 kPa a step, let out at once when the motion holds still
 * for 3 s, on pause, or on any stop.
 */

// ─── The pace ─────────────────────────────────────────────────────────────────

/** Autoblow's own funscript player: this many position units (0–100) a second is 100% speed. */
export const FULL_SPEED_UNITS_PER_SEC = 600
/** The velocity is averaged over this long: about two strokes. */
export const PACE_WINDOW_MS = 1500
/** Faster than this a stroke can't really go: a jump (a seek, homing) counts as this fast at most. */
const TOP_UNITS_PER_SEC = 1000
/** Moving less than this many units isn't moving (rounding, a plugin's jitter). */
const MOVE_UNITS = 1
/** No position for this long: playback stopped or paused (a hidden browser tab still gets one a second). */
export const LIVE_MS = 1200

export interface PaceMeter {
  /** A position (0–1) at `now`, ms. */
  add: (pos: number, now: number) => void
  /** Average speed over the window, position units (0–100) a second. */
  pace: (now: number) => number
  /** Since the stroke last moved, ms (Infinity before it ever has). */
  movedAgo: (now: number) => number
  /** Since the last position came, ms (Infinity before any). */
  heardAgo: (now: number) => number
  /** Forget everything: after a pause, the pace builds up again from 0. */
  reset: () => void
}

export function createPaceMeter(windowMs = PACE_WINDOW_MS): PaceMeter {
  /** Distance travelled so far, units, at each sample's time. */
  let samples: { t: number, path: number }[] = []
  let lastPos = Number.NaN
  let lastAt = Number.NEGATIVE_INFINITY
  let path = 0
  let anchor = Number.NaN
  let movedAt = Number.NEGATIVE_INFINITY

  function pathAt(t: number): number {
    // The newest sample at or before t; before the first, nothing travelled.
    for (let i = samples.length - 1; i >= 0; i--) {
      if (samples[i]!.t <= t)
        return samples[i]!.path
    }
    return samples[0]?.path ?? 0
  }

  return {
    add(pos, now) {
      const p = Math.max(0, Math.min(1, pos)) * 100
      if (!Number.isNaN(lastPos)) {
        const dt = Math.max(16, Math.min(250, now - lastAt))
        path += Math.min(Math.abs(p - lastPos), TOP_UNITS_PER_SEC * dt / 1000)
      }
      else {
        samples = [{ t: now, path }]
      }
      lastPos = p
      lastAt = now
      if (Number.isNaN(anchor) || Math.abs(p - anchor) >= MOVE_UNITS) {
        if (!Number.isNaN(anchor))
          movedAt = now
        anchor = p
      }
      samples.push({ t: now, path })
      // Keep one sample from before the window, for its start.
      while (samples.length > 2 && samples[1]!.t <= now - windowMs)
        samples.shift()
    },
    pace(now) {
      if (!samples.length)
        return 0
      // Always over the whole window: starting from still, the pace builds up
      // over 1.5 s instead of jumping to the first stroke's speed.
      return Math.max(0, path - pathAt(now - windowMs)) / (windowMs / 1000)
    },
    movedAgo: now => now - movedAt,
    heardAgo: now => now - lastAt,
    reset() {
      samples = []
      lastPos = Number.NaN
      lastAt = Number.NEGATIVE_INFINITY
      path = 0
      anchor = Number.NaN
      movedAt = Number.NEGATIVE_INFINITY
    },
  }
}

/** What every command waits after one that failed, so nothing retries in a tight loop. */
export const RETRY_MS = 1500

/** The last command that went (or tried to). `value` null: unknown, since the last one failed or nothing went yet. */
export interface Sent {
  value: number | null
  at: number
  ok: boolean
}

export const NOTHING_SENT: Sent = { value: null, at: Number.NEGATIVE_INFINITY, ok: true }

// ─── VacuGlide ────────────────────────────────────────────────────────────────

/** The motor stalls below about 4–5%: a moving stroke never gets less. */
export const STALL_FLOOR_PCT = 5
/** Held still this long, the motor stops. */
export const HOLD_STOP_MS = 1500
/** Speed changes go at most this often… */
export const GLIDE_MIN_GAP_MS = 500
/** …and only when they move this much. */
export const GLIDE_STEP_PCT = 3
export const GLIDE_MAX_SPEED = { min: 10, max: 100, default: 50 }
/** Test: this speed (or the max, if lower) for this long. */
export const GLIDE_TEST = { speed: 20, ms: 3000 }

export function clampMaxSpeed(v: unknown): number {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.max(GLIDE_MAX_SPEED.min, Math.min(GLIDE_MAX_SPEED.max, n)) : GLIDE_MAX_SPEED.default
}

/** Motor speed, %, for a pace (units a second): 600 is the max, never under the stall floor while it moves at all. */
export function glideSpeed(pace: number, maxSpeed: number): number {
  if (!(pace > 0))
    return 0
  const pct = Math.min(1, pace / FULL_SPEED_UNITS_PER_SEC) * clampMaxSpeed(maxSpeed)
  return Math.round(Math.max(STALL_FLOOR_PCT, pct))
}

export interface DriveInput {
  /** Started, and not stopped since. */
  armed: boolean
  /** Positions are coming in. */
  live: boolean
  /** Since the stroke last moved, ms. */
  movedAgoMs: number
  /** Units a second, averaged. */
  pace: number
}

/** The speed the glide should be at now; 0 is stopped. */
export function glideWant(input: DriveInput, maxSpeed: number): number {
  if (!input.armed || !input.live || input.movedAgoMs >= HOLD_STOP_MS)
    return 0
  return Math.max(STALL_FLOOR_PCT, glideSpeed(input.pace, maxSpeed))
}

export type GlideCommand = { kind: 'speed', speed: number } | { kind: 'stop' }

/**
 * What to send now, if anything. A stop goes at once (whenever the motor
 * might be turning); a speed only every GLIDE_MIN_GAP_MS and only when it
 * moves GLIDE_STEP_PCT. After a failure, everything waits RETRY_MS.
 */
export function stepGlide(sent: Sent, want: number, now: number): GlideCommand | null {
  if (!sent.ok && now - sent.at < RETRY_MS)
    return null
  if (want <= 0)
    return sent.value === 0 ? null : { kind: 'stop' }
  const speed = Math.max(0, Math.min(100, Math.round(want)))
  if (sent.value !== null && sent.value > 0 && Math.abs(speed - sent.value) < GLIDE_STEP_PCT)
    return null
  if (now - sent.at < GLIDE_MIN_GAP_MS)
    return null
  return { kind: 'speed', speed }
}

/** How long a valve stays open for one press: a nudge of the stroke length. */
export const VALVE_PULSE_MS = 300

// ─── VacuPump ─────────────────────────────────────────────────────────────────

/**
 * The deepest Max vacuum, kPa below the room's pressure. Autoblow's API takes
 * down to -60 kPa, but caps scripts made by others at -23.7 kPa (7 inHg) and
 * any capped script at -27 kPa: playhound stays under the first.
 */
export const PUMP_MAX_VACUUM = { min: 2, max: 23.5, default: 8, step: 0.5 }
/** Target changes go at most this often (the pump takes seconds to get there anyway)… */
export const PUMP_MIN_GAP_MS = 2000
/** …only when they move at least this much… */
export const PUMP_STEP_KPA = 1
/** …and never deeper by more than this a step: from 0 to 8 kPa takes three steps, 4 s or more. */
export const PUMP_RISE_KPA = 3
/** Held still this long, the vacuum goes back to 0. */
export const PUMP_HOLD_MS = 3000
/** The pace at which the vacuum reaches the max (with the knob up). */
export const PUMP_FULL_PACE = 400
/** Moving at all gets at least this share of the max. */
export const PUMP_FLOOR = 0.4
/** Letting the vacuum out: target 0, then this long before manual mode stops (Autoblow's own example). */
export const PUMP_VENT_MS = 3000
/** Test: this vacuum (or the max, if lower) for this long, then let out. */
export const PUMP_TEST = { kpa: 4, ms: 5000 }
/** kPa per inch of mercury. */
export const KPA_PER_INHG = 3.386

export function clampMaxVacuum(v: unknown): number {
  const n = Number(v)
  if (!Number.isFinite(n))
    return PUMP_MAX_VACUUM.default
  const stepped = Math.round(n / PUMP_MAX_VACUUM.step) * PUMP_MAX_VACUUM.step
  return Math.max(PUMP_MAX_VACUUM.min, Math.min(PUMP_MAX_VACUUM.max, stepped))
}

const round1 = (v: number) => Math.round(v * 10) / 10

/** 0–1 of the max: the pace, at least PUMP_FLOOR while it moves, times the knob and edges (never above 1). */
export function pumpLevel(pace: number, intensity: number): number {
  if (!(pace > 0))
    return 0
  const k = Math.max(0, Math.min(1, intensity))
  return k * (PUMP_FLOOR + (1 - PUMP_FLOOR) * Math.min(1, pace / PUMP_FULL_PACE))
}

/** The vacuum the pump should hold now, kPa below the room (0: none). */
export function pumpWant(input: DriveInput, intensity: number, maxKpa: number): number {
  if (!input.armed || !input.live || input.movedAgoMs >= PUMP_HOLD_MS)
    return 0
  return round1(pumpLevel(input.pace, intensity) * clampMaxVacuum(maxKpa))
}

/**
 * The next vacuum target to send, kPa below the room, if any. None (0) goes
 * at once; less every second at most; more every PUMP_MIN_GAP_MS at most,
 * never more than PUMP_RISE_KPA deeper than the last. Changes under
 * PUMP_STEP_KPA wait.
 */
export function stepPump(sent: Sent, want: number, now: number): number | null {
  if (!sent.ok && now - sent.at < RETRY_MS)
    return null
  const target = Math.max(0, round1(want))
  if (target === 0)
    return sent.value === 0 ? null : 0
  const since = now - sent.at
  // Unknown (the last one failed): start again from none, which is never deeper than it was.
  const from = sent.value ?? 0
  if (sent.value !== null && target < from)
    return from - target >= PUMP_STEP_KPA && since >= PUMP_MIN_GAP_MS / 2 ? target : null
  if (since < PUMP_MIN_GAP_MS)
    return null
  const next = round1(Math.min(target, from + PUMP_RISE_KPA))
  return next - from >= PUMP_STEP_KPA ? next : null
}

/** What the API takes: kPa, negative for vacuum, -60 to 0. */
export function wireKpa(kpa: number): number {
  const v = Math.max(0, Math.min(60, round1(kpa)))
  return v === 0 ? 0 : -v
}

export function inHg(kpa: number): number {
  return Math.round((kpa / KPA_PER_INHG) * 10) / 10
}
