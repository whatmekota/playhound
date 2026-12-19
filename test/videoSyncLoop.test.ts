import type { FunscriptAction } from '../src/lib/funscriptParser'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The script player over a loop going round (Repeat one, an A–B loop), with
// the devices recorded: where the stroke axis is told it is, homing, the
// Handy's wants and stops, soft starts.

let now = 0
const sent: { t: number, reported: number }[] = []
const homed: number[] = []
const handy: { t: number, playing: boolean, at: number }[] = []
const halted: number[] = []

vi.mock('~/composables/useTCode', () => ({
  useTCode: () => ({
    sendPosition: (channel: string, pos: number, _interval: number, opts: { reported?: number } = {}) => {
      if (channel === 'L0')
        sent.push({ t: now, reported: opts.reported ?? pos })
    },
    homeAllAxes: () => void homed.push(now),
  }),
}))
vi.mock('~/composables/useButtplug', () => ({ useButtplug: () => ({ sendLinear: async () => {} }) }))
vi.mock('~/composables/useHandy', () => ({
  useHandy: () => ({
    follow: (w: { playing: boolean, at: number }) => void handy.push({ t: now, playing: w.playing, at: w.at }),
    halt: () => void halted.push(now),
    followingPath: { value: false },
  }),
}))
vi.mock('~/composables/useEstim', () => ({ estimTrack: () => {} }))
let frame: (() => void) | null = null
vi.mock('~/lib/frames', () => ({
  DEVICE_BACKSTOP_MS: 24,
  requestFrame: (cb: () => void) => {
    frame = cb
    return 1
  },
  cancelFrame: () => {
    frame = null
  },
}))
const scripts = { activeScripts: [] as unknown[], estimScripts: [] as unknown[] }
vi.mock('~/stores/scriptStore', () => ({ useScriptStore: () => scripts }))
const motion = { softStart: true, synthEnabled: false, handHeld: false, axisLinks: [], maxSpm: 600 }
vi.mock('~/stores/motionStore', () => ({ useMotionStore: () => motion }))

const { useDeviceLatency, useVideoSync } = await import('../src/composables/useVideoSync')
const { useSessionControlStore } = await import('../src/stores/sessionControlStore')
const { usePlayerStore } = await import('../src/stores/playerStore')

/**
 * A 10 s video whose script strokes bottom to top every 250 ms, from 0.1 s
 * to 9.85 s (at the top): round the loop, the last stroke down lands on the
 * first action 250 ms later, like every other.
 */
const DURATION_MS = 10_000
const actions: FunscriptAction[] = []
for (let at = 100, k = 0; at <= 9900; at += 250, k++)
  actions.push({ at, pos: k % 2 ? 1 : 0 })

const FRAME_MS = 16

function setup(seekMs = 50) {
  const video = { currentTime: 0, playbackRate: 1, paused: true, seeking: false, ended: false, readyState: 4, loop: false, duration: DURATION_MS / 1000 }
  const sync = useVideoSync()
  sync.attach(video)
  const control = useSessionControlStore()
  const softStart = vi.spyOn(control, 'softStart')
  /** When a seek lands, `seekMs` after it began. */
  let landsAt: number | null = null
  function run(ms: number) {
    for (let t = 0; t < ms; t += FRAME_MS) {
      now += FRAME_MS
      control.tick(now)
      if (landsAt !== null && now >= landsAt) {
        landsAt = null
        video.seeking = false
        sync.onSeeked()
      }
      else if (!video.paused && !video.seeking) {
        video.currentTime += FRAME_MS / 1000
      }
      frame?.()
    }
  }
  /** A seek while playing, as the browser makes one: the time moves at once, the landing comes later. */
  function seek(toSec: number) {
    video.currentTime = toSec
    video.seeking = true
    landsAt = now + seekMs
    sync.onSeeking()
  }
  function playFrom(sec: number) {
    video.currentTime = sec
    video.paused = false
    sync.start()
  }
  return { video, sync, softStart, run, seek, playFrom }
}

/** How far the stroke travelled (bottom to top is 1) in `ms` after `from`. */
function travel(from: number, ms: number) {
  const r = sent.filter(s => s.t > from && s.t <= from + ms).map(s => s.reported)
  return Math.max(...r) - Math.min(...r)
}

beforeEach(() => {
  setActivePinia(createPinia())
  now = 1000
  sent.length = 0
  homed.length = 0
  handy.length = 0
  halted.length = 0
  frame = null
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  scripts.activeScripts = [{ channel: 'L0', offsetMs: 0, parsed: { actions } }]
  motion.softStart = true
})
afterEach(() => {
  useDeviceLatency().value = 0
  vi.restoreAllMocks()
})

describe('repeat one: the video going round by itself', () => {
  it('strokes on from the end into the start, with nothing stopped, homed or eased in', () => {
    const { video, softStart, run, seek, playFrom } = setup()
    video.loop = true
    playFrom(8)
    run(2000)
    const turn = now
    softStart.mockClear()
    seek(0)
    run(1500)
    expect(homed).toEqual([])
    expect(halted).toEqual([])
    expect(softStart).not.toHaveBeenCalled()
    // Before the fix: a fifth of the stroke in the first half second, two thirds by 1.5 s.
    expect(travel(turn, 500)).toBeGreaterThan(0.9)
    expect(travel(turn + 500, 500)).toBeGreaterThan(0.9)
  })

  it('never tells the Handy to stop for the turn, and to play from the start once the video does', () => {
    const { video, run, seek, playFrom } = setup(400)
    video.loop = true
    playFrom(9)
    run(1000)
    const turn = now
    seek(0)
    run(1000)
    const after = handy.filter(h => h.t > turn)
    expect(after.every(h => h.playing)).toBe(true)
    // Nothing while the slow seek lands, then where the video plays on from.
    expect(after[0].t).toBeGreaterThanOrEqual(turn + 400)
    expect(after[0].at).toBeLessThan(100)
    // A slow seek holds the picture still, and the stroke with it; then it strokes fully.
    expect(travel(turn + 500, 500)).toBeGreaterThan(0.9)
  })

  it('carries the last stroke into the first, without a jump at the turn', () => {
    const { video, run, seek, playFrom } = setup()
    video.loop = true
    playFrom(9.5)
    run(500)
    const turn = now
    const last = sent.filter(s => s.t <= turn).at(-1)!.reported
    seek(0)
    run(200)
    const next = sent.filter(s => s.t > turn)[0].reported
    // Heading down from the top at 9.85 s to the bottom at 0.1 s: under way, not parked at the top.
    expect(last).toBeLessThan(0.6)
    expect(Math.abs(next - last)).toBeLessThan(0.15)
  })

  it('reads the start ahead of the end for a device that arrives late', () => {
    useDeviceLatency().value = 200
    const { video, run, playFrom } = setup()
    video.loop = true
    // Long enough for the soft start of pressing play to be over.
    playFrom(7.5)
    run(2400)
    // At 9.9 s the device is sent 10.1 s: the script's first action (the bottom), a turn ahead.
    expect(sent.at(-1)!.reported).toBeLessThan(0.1)
  })

  it('still eases in, and stops the Handy, for a seek that is not the loop going round', () => {
    const { video, softStart, run, seek, playFrom } = setup()
    video.loop = true
    playFrom(5)
    run(500)
    const at = now
    softStart.mockClear()
    seek(0)
    run(500)
    expect(softStart).toHaveBeenCalledTimes(1)
    expect(handy.some(h => h.t > at && !h.playing)).toBe(true)
  })
})

describe('an A–B loop going round', () => {
  it('jumps back from B to A with the stroke carrying on', () => {
    const player = usePlayerStore()
    player.setLoopStart(1)
    player.setLoopEnd(4)
    player.loopEnabled = true
    const { softStart, run, seek, playFrom } = setup()
    playFrom(1.5)
    run(2600)
    const turn = now
    softStart.mockClear()
    // A timeupdate a little past B jumps back to A.
    seek(1)
    run(1000)
    expect(softStart).not.toHaveBeenCalled()
    expect(handy.filter(h => h.t > turn).every(h => h.playing)).toBe(true)
    expect(travel(turn, 500)).toBeGreaterThan(0.9)
  })
})
