/**
 * The OSSM (KinkyMakers' open source machine) over Bluetooth: what its own
 * firmware takes, and how the stroke is turned into it. Written from the
 * firmware's source (github.com/KinkyMakers/OSSM-hardware, Software/), not
 * tried on a real machine yet.
 *
 * Commands are text on one characteristic: `go:streaming`, `go:menu`,
 * `set:speed:50`, `stream:<position>:<ms>`. In streaming mode a position is
 * 0–100 of the range its Depth and Stroke settings leave, 0 the deepest and
 * 100 all the way out, the way a funscript counts. It says what it is doing
 * as JSON on another.
 *
 * Three things about its streaming mode decide how moves are sent:
 *
 * - The same position twice in a row divides by zero in it (the direction is
 *   `distance / abs(distance)` on integers, and the ESP32 restarts on that),
 *   so a repeat is never sent. What it compares the first move with is not
 *   set, most likely 0, so the first move is never to 0 either.
 * - A move the other way waits until the one under way is done. A long slow
 *   one would go on for seconds after a pause, so long moves go in pieces
 *   (MAX_MOVE_MS) and a halt just stops sending them.
 * - Each move is planned to arrive on time, never faster than Speed allows:
 *   too short a time makes a shorter stroke, not a wilder one.
 *
 * Vue-free so it is unit tested directly; the link is composables/useOssm.ts.
 */

export const OSSM_SERVICE = '522b443a-4f53-534d-0001-420badbabe69'
export const OSSM_COMMAND = '522b443a-4f53-534d-1000-420badbabe69'
export const OSSM_KNOB = '522b443a-4f53-534d-1010-420badbabe69'
export const OSSM_LATENCY = '522b443a-4f53-534d-1030-420badbabe69'
export const OSSM_STATE = '522b443a-4f53-534d-2000-420badbabe69'
/** The XToys firmware (and OSSM-Flow, built on it) speaks another protocol: seen here only to say so. */
export const XTOYS_SERVICE = 'e5560000-6a2d-436f-a43d-82eab88dcefd'

/** A move longer than this goes in pieces, so stopping never waits longer for one. */
export const MAX_MOVE_MS = 1000
/** Shorter than this the firmware skips a move (10 ms) or can only twitch. */
export const MIN_MOVE_MS = 30
/** After a start, a pause or a jump, the machine can be anywhere: for this long, moves are kept slow. */
export const GENTLE_MS = 1000
/** How slow: the whole range takes at least this long. */
export const GENTLE_FULL_MS = 800

export interface OssmState {
  /** The firmware's state name: "menu.idle", "homing.forward", "streaming.idle". */
  state: string
  /** Its speed now, %: with the knob as a limit, the knob's share of the max. Null when not said. */
  speed: number | null
  /** A new one each time a mode is entered; null when not said (or cut off). */
  session: string | null
}

/** What it says about itself. The state name is read even from a message cut short by a small packet. */
export function parseOssmState(text: string): OssmState | null {
  const state = /"state"\s*:\s*"([^"]*)"/.exec(text)?.[1]
  if (!state)
    return null
  const speed = /"speed"\s*:\s*(\d+)\s*[,}]/.exec(text)?.[1]
  const session = /"sessionId"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? null
  return { state, speed: speed === undefined ? null : Number(speed), session }
}

/** The state's first part: "streaming" for "streaming.idle". */
export const ossmMode = (state: string) => state.split('.')[0]

const pct = (v: number) => Math.max(0, Math.min(100, Math.round(v)))

export interface OssmSettings {
  /** The fastest it goes, % of what the machine can. */
  maxSpeed: number
  /** How deep it goes at the bottom of the stroke, % of its travel. */
  depth: number
  /** How much of that depth the strokes use, %: 100 comes all the way out. */
  stroke: number
  /** The knob on the machine turns the speed down (its firmware's own default). Off: the app's max alone. */
  knobLimits: boolean
}

export const OSSM_DEFAULTS: OssmSettings = { maxSpeed: 50, depth: 50, stroke: 100, knobLimits: true }

/** The stored settings, checked: anything odd is the default. */
export function parseOssmSettings(raw: unknown): OssmSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof OssmSettings, unknown>>
  const num = (v: unknown, min: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(min, pct(v)) : d)
  return {
    maxSpeed: num(r.maxSpeed, 5, OSSM_DEFAULTS.maxSpeed),
    depth: num(r.depth, 5, OSSM_DEFAULTS.depth),
    stroke: num(r.stroke, 5, OSSM_DEFAULTS.stroke),
    knobLimits: typeof r.knobLimits === 'boolean' ? r.knobLimits : OSSM_DEFAULTS.knobLimits,
  }
}

/**
 * The settings as commands. Speed goes last: entering streaming mode sets it
 * to 0, so nothing moves before the range is right. `sensation` is how hard
 * it may accelerate there, and `buffer` how much it may shorten a move to
 * make up for one that came late (ms).
 */
export function settingCommands(s: OssmSettings): string[] {
  return [`set:depth:${pct(s.depth)}`, `set:stroke:${pct(s.stroke)}`, 'set:sensation:100', 'set:buffer:25', `set:speed:${pct(s.maxSpeed)}`]
}

export interface OssmMover {
  /** Go to `pos` (0–1, 1 out) over `ms`. */
  move: (pos: number, ms: number) => void
  /** Send nothing more: the piece under way is the last. The next moves start gently. */
  halt: () => void
  /** Streaming mode was entered afresh: the machine has no last move. */
  reset: () => void
}

/** Turns moves into `stream:` commands by the rules above. */
export function createOssmMover(send: (command: string) => void, now: () => number = () => performance.now()): OssmMover {
  /** The last position sent, 0–100; null right after reset(). */
  let last: number | null = null
  /** Where the machine should be about now: it starts at `from` when `at` passes and arrives `ms` later. */
  let leg = { from: 50, to: 50, at: 0, ms: 0 }
  let gentleUntil = Number.POSITIVE_INFINITY
  let timer: ReturnType<typeof setTimeout> | null = null

  function stopPieces() {
    if (timer !== null)
      clearTimeout(timer)
    timer = null
  }

  const whereNow = (t: number) => (leg.ms > 0 ? leg.from + (leg.to - leg.from) * Math.min(1, Math.max(0, (t - leg.at) / leg.ms)) : leg.to)

  function put(target: number, ms: number) {
    let p = pct(target)
    if (last === null && p === 0)
      p = 1
    if (p === last)
      return
    const t = now()
    leg = { from: whereNow(t), to: p, at: t, ms }
    last = p
    send(`stream:${p}:${Math.round(ms)}`)
  }

  function run(from: number, to: number, ms: number, startedAt: number) {
    const gone = now() - startedAt
    const left = ms - gone
    // The last piece, a little over the limit rather than a scrap after it.
    if (left <= MAX_MOVE_MS * 1.2) {
      put(to, Math.max(MIN_MOVE_MS, left))
      return
    }
    put(from + (to - from) * ((gone + MAX_MOVE_MS) / ms), MAX_MOVE_MS)
    timer = setTimeout(() => {
      timer = null
      run(from, to, ms, startedAt)
    }, MAX_MOVE_MS)
  }

  return {
    move(pos, ms) {
      if (!Number.isFinite(pos) || !Number.isFinite(ms))
        return
      stopPieces()
      const t = now()
      const to = Math.max(0, Math.min(1, pos)) * 100
      const from = last === null ? null : whereNow(t)
      let over = Math.max(MIN_MOVE_MS, ms)
      if (gentleUntil === Number.POSITIVE_INFINITY)
        gentleUntil = t + GENTLE_MS
      // Not known where it is: as if it had the whole way to go.
      if (t < gentleUntil)
        over = Math.max(over, GENTLE_FULL_MS * (from === null ? 1 : Math.abs(to - from) / 100))
      run(from ?? to, to, over, t)
    },
    halt() {
      stopPieces()
      gentleUntil = Number.POSITIVE_INFINITY
    },
    reset() {
      stopPieces()
      last = null
      leg = { from: 50, to: 50, at: 0, ms: 0 }
      gentleUntil = Number.POSITIVE_INFINITY
    },
  }
}
