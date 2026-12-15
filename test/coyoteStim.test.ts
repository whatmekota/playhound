import type { StimInput, StimState } from '~/lib/coyoteStim'
import { describe, expect, it } from 'vitest'
import { FREQ_BYTE_MAX, FREQ_BYTE_MIN, hzToFreqByte, SILENT_WAVE } from '~/lib/coyote'
import {
  boxMoved,
  ENV_FALL_PER_SEC,
  ENV_RISE_PER_SEC,
  ENV_START_SEC,
  nextSpeedLevel,
  PULSE_HZ_BRISK,
  PULSE_HZ_CALM,
  shapeFor,
  STALL_SEC,
  stepStim,
  STIM_OFF,
  STRENGTH_RISE_PER_SEC,
  strengthsOf,
  swapWaves,
  TOGETHER_FLOOR,
  wavesFor,
  waveShare,
} from '~/lib/coyoteStim'

const DT = 0.1
const ON: StimInput = { armed: true, panicked: false, live: true, intensity: 1, maxA: 20, maxB: 20 }

function run(s: StimState, input: StimInput, seconds: number, dt = DT): StimState {
  for (let t = 0; t < seconds - 1e-9; t += dt)
    s = stepStim(s, input, dt)
  return s
}

describe('stepStim: off', () => {
  it('stays off until started', () => {
    expect(run(STIM_OFF, { ...ON, armed: false }, 10)).toEqual(STIM_OFF)
  })

  it('panic takes both strengths and the waveform to 0 in one step', () => {
    const full = run(STIM_OFF, ON, 20)
    expect(strengthsOf(full)).toEqual({ a: 20, b: 20 })
    expect(full.env).toBe(1)
    const p = stepStim(full, { ...ON, panicked: true }, DT)
    expect(strengthsOf(p)).toEqual({ a: 0, b: 0 })
    expect(p.env).toBe(0)
  })

  it('stop does the same, and the next start begins from 0 again', () => {
    const full = run(STIM_OFF, ON, 20)
    const off = stepStim(full, { ...ON, armed: false }, DT)
    expect(off).toEqual(STIM_OFF)
    const again = stepStim(off, ON, DT)
    expect(again.a.level).toBeCloseTo(STRENGTH_RISE_PER_SEC * DT, 9)
    expect(again.env).toBeCloseTo(DT / ENV_START_SEC, 9)
  })
})

describe('stepStim: channel strength', () => {
  it('starts at 0 and rises no faster than STRENGTH_RISE_PER_SEC to the max, then holds', () => {
    let s = STIM_OFF
    let prev = 0
    for (let i = 0; i < 100; i++) {
      s = stepStim(s, ON, DT)
      expect(s.a.level - prev).toBeLessThanOrEqual(STRENGTH_RISE_PER_SEC * DT + 1e-9)
      expect(s.a.level).toBeLessThanOrEqual(20)
      prev = s.a.level
    }
    expect(s.a.level).toBe(20)
    // 20 steps at 4 a second: five seconds, not sooner.
    expect(strengthsOf(run(STIM_OFF, ON, 4.9)).a).toBeLessThan(20)
    expect(strengthsOf(run(STIM_OFF, ON, 5.05)).a).toBe(20)
  })

  it('sends whole steps, rounded down, so a rise never runs ahead', () => {
    const s = run(STIM_OFF, ON, 0.3)
    expect(s.a.level).toBeCloseTo(1.2, 9)
    expect(strengthsOf(s).a).toBe(1)
  })

  it('a lower max applies at once; a higher one is climbed slowly', () => {
    const full = run(STIM_OFF, ON, 10)
    const lower = stepStim(full, { ...ON, maxA: 8 }, DT)
    expect(strengthsOf(lower)).toEqual({ a: 8, b: 20 })
    const higher = stepStim(lower, { ...ON, maxA: 30 }, DT)
    expect(higher.a.level).toBeCloseTo(8 + STRENGTH_RISE_PER_SEC * DT, 9)
    expect(strengthsOf(run(higher, { ...ON, maxA: 30 }, 6)).a).toBe(30)
  })

  it('never goes above the max, whatever it is given', () => {
    const s = run(STIM_OFF, { ...ON, maxA: 999, maxB: -4 }, 120)
    expect(strengthsOf(s)).toEqual({ a: 200, b: 0 })
    const nan = run(STIM_OFF, { ...ON, maxA: Number.NaN }, 5)
    expect(strengthsOf(nan).a).toBe(0)
  })

  it('never gets more than a step ahead of what the box confirmed', () => {
    // The box answering late, or not at all: the rise waits for it.
    let s = STIM_OFF
    for (let i = 0; i < 50; i++)
      s = stepStim(s, { ...ON, boxA: 3, boxB: null }, DT)
    expect(strengthsOf(s).a).toBe(4)
    expect(strengthsOf(s).b).toBe(20)
    // Once it answers, the rise goes on at its own pace, not in a jump.
    const next = stepStim(s, { ...ON, boxA: 4 }, DT)
    expect(next.a.level - s.a.level).toBeLessThanOrEqual(STRENGTH_RISE_PER_SEC * DT + 1e-9)
    // Going down never waits for the box.
    expect(strengthsOf(stepStim(run(STIM_OFF, ON, 10), { ...ON, maxA: 5, boxA: 20 }, DT)).a).toBe(5)
  })

  it('holds the strength through a pause: only the waveform goes quiet', () => {
    const full = run(STIM_OFF, ON, 10)
    const paused = run(full, { ...ON, live: false }, 2)
    expect(strengthsOf(paused)).toEqual({ a: 20, b: 20 })
    expect(paused.env).toBe(0)
  })
})

describe('stepStim: waveform level', () => {
  it('is silent unless the stroke moves', () => {
    const s = run(STIM_OFF, { ...ON, live: false }, 10)
    expect(s.env).toBe(0)
  })

  it('starts from silence over ENV_START_SEC, evenly', () => {
    let s = STIM_OFF
    s = run(s, ON, ENV_START_SEC / 2)
    expect(s.env).toBeCloseTo(0.5, 2)
    expect(s.starting).toBe(true)
    s = run(s, ON, ENV_START_SEC / 2 + DT)
    expect(s.env).toBe(1)
    expect(s.starting).toBe(false)
    // A quieter target still takes the whole start.
    expect(run(STIM_OFF, { ...ON, intensity: 0.4 }, ENV_START_SEC / 2).env).toBeCloseTo(0.2, 2)
  })

  it('falls fast: pause, an edge or the knob take it down within a fifth of a second', () => {
    const full = run(STIM_OFF, ON, 10)
    expect(run(full, { ...ON, live: false }, 1 / ENV_FALL_PER_SEC).env).toBe(0)
    const edge = run(full, { ...ON, intensity: 0.2 }, 0.2)
    expect(edge.env).toBeCloseTo(0.2, 9)
  })

  it('rises again no faster than ENV_RISE_PER_SEC (an edge easing off, the knob turned up)', () => {
    const full = run(STIM_OFF, ON, 10)
    let s = run(full, { ...ON, intensity: 0.2 }, 1)
    let prev = s.env
    for (let i = 0; i < 40; i++) {
      s = stepStim(s, ON, DT)
      expect(s.env - prev).toBeLessThanOrEqual(ENV_RISE_PER_SEC * DT + 1e-9)
      prev = s.env
    }
    expect(s.env).toBe(1)
  })

  it('starts again from silence after a stall', () => {
    const full = run(STIM_OFF, ON, 10)
    const after = stepStim(full, ON, STALL_SEC + 0.1)
    expect(after.env).toBe(0)
    // The strength is untouched by a stall.
    expect(strengthsOf(after)).toEqual({ a: 20, b: 20 })
    // A long-ish gap under the stall limit counts as a quarter second at most.
    const half = run(STIM_OFF, ON, ENV_START_SEC / 2)
    const gap = stepStim(half, ON, STALL_SEC)
    expect(gap.env - half.env).toBeLessThanOrEqual(0.25 / ENV_START_SEC + 1e-9)
  })

  it('scales with the intensity knob, and never goes above 1', () => {
    expect(run(STIM_OFF, { ...ON, intensity: 0.5 }, 20).env).toBeCloseTo(0.5, 9)
    expect(run(STIM_OFF, { ...ON, intensity: 4 }, 20).env).toBe(1)
    expect(run(STIM_OFF, { ...ON, intensity: Number.NaN }, 20).env).toBe(0)
  })
})

describe('boxMoved: the box\'s wheels', () => {
  it('turned down: that is the level, and the top until the slider moves', () => {
    let s = run(STIM_OFF, ON, 10)
    s = boxMoved(s, 'a', 12)
    expect(strengthsOf(s)).toEqual({ a: 12, b: 20 })
    s = run(s, ON, 10)
    expect(strengthsOf(s).a).toBe(12)
    // Moving the slider is asking again: up to the new max, slowly.
    s = stepStim(s, { ...ON, maxA: 25 }, DT)
    expect(s.a.cap).toBe(25)
    expect(strengthsOf(run(s, { ...ON, maxA: 25 }, 5)).a).toBe(25)
  })

  it('turned up while rising: taken, and the rise carries on to the max', () => {
    let s = run(STIM_OFF, ON, 1)
    expect(strengthsOf(s).a).toBe(4)
    s = boxMoved(s, 'a', 6)
    expect(strengthsOf(s).a).toBe(6)
    expect(s.a.cap).toBe(20)
    expect(strengthsOf(run(s, ON, 5)).a).toBe(20)
  })

  it('never above the max, and changes nothing while off', () => {
    const s = boxMoved(run(STIM_OFF, ON, 10), 'b', 150)
    expect(strengthsOf(s).b).toBe(20)
    expect(boxMoved(STIM_OFF, 'a', 30)).toBe(STIM_OFF)
  })
})

describe('the motion as waveforms', () => {
  it('is silence when the waveform level is 0', () => {
    const w = wavesFor('balance', [0, 0, 0, 0], 1, 0)
    expect(w.a).toBe(SILENT_WAVE)
    expect(w.b).toBe(SILENT_WAVE)
  })

  it('balance: A at the bottom, B at the top, even in the middle', () => {
    expect(shapeFor('balance', 0, 0)).toEqual({ a: 1, b: 0 })
    const top = shapeFor('balance', 1, 0)
    expect(top.a).toBeCloseTo(0, 9)
    expect(top.b).toBeCloseTo(1, 9)
    const mid = shapeFor('balance', 0.5, 0)
    expect(mid.a).toBeCloseTo(mid.b, 9)
    const w = wavesFor('balance', [0, 0.5, 1, 1], 0, 1)
    expect(w.a.intensity).toEqual([100, 71, 0, 0])
    expect(w.b.intensity).toEqual([0, 71, 100, 100])
  })

  it('together: both alike, strongest at the bottom, never quite off at the top', () => {
    expect(shapeFor('together', 0, 0)).toEqual({ a: 1, b: 1 })
    expect(shapeFor('together', 1, 0)).toEqual({ a: TOGETHER_FLOOR, b: TOGETHER_FLOOR })
  })

  it('stroke + speed: A follows the stroke, B how fast it goes', () => {
    expect(shapeFor('split', 0, 0.3)).toEqual({ a: 1, b: 0.3 })
    expect(shapeFor('split', 1, 0)).toEqual({ a: TOGETHER_FLOOR, b: 0 })
  })

  it('scales every intensity by the waveform level and keeps every byte valid', () => {
    const w = wavesFor('together', [0, 0, 0, 0], 0.5, 0.5)
    expect(w.a.intensity).toEqual([50, 50, 50, 50])
    for (const m of ['balance', 'together', 'split'] as const) {
      const x = wavesFor(m, [-1, 2, Number.NaN, 0.3], 7, 3)
      for (const ch of [x.a, x.b]) {
        expect(ch.freq.every(f => f >= FREQ_BYTE_MIN && f <= FREQ_BYTE_MAX)).toBe(true)
        expect(ch.intensity.every(i => i >= 0 && i <= 100 && Number.isInteger(i))).toBe(true)
      }
    }
  })

  it('pulses faster as the strokes do', () => {
    expect(wavesFor('balance', [0, 0, 0, 0], 0, 1).a.freq[0]).toBe(hzToFreqByte(PULSE_HZ_CALM))
    expect(wavesFor('balance', [0, 0, 0, 0], 1, 1).a.freq[0]).toBe(hzToFreqByte(PULSE_HZ_BRISK))
    // A shorter period is a smaller byte.
    expect(hzToFreqByte(PULSE_HZ_BRISK)).toBeLessThan(hzToFreqByte(PULSE_HZ_CALM))
  })

  it('reads the speed from the travel, and holds it through the turn', () => {
    expect(nextSpeedLevel(0, 0.5, [0.5, 0.5, 0.5, 0.5], 100)).toBe(0)
    let level = 0
    let last: number | null = null
    // Two strokes a second over the full range: brisk.
    for (let t = 0; t < 2000; t += 100) {
      const samples = [0, 25, 50, 75].map(o => 0.5 - 0.5 * Math.cos(((t + o) / 500) * Math.PI * 2))
      level = nextSpeedLevel(level, last, samples, 100)
      last = samples[3]!
    }
    expect(level).toBeGreaterThan(0.8)
    // Stopped: it eases off rather than dropping at once.
    const after = nextSpeedLevel(level, last, [last!, last!, last!, last!], 100)
    expect(after).toBeGreaterThan(0.5)
    expect(after).toBeLessThan(level)
  })

  it('has a meter of what is going out', () => {
    expect(waveShare(SILENT_WAVE)).toBe(0)
    expect(waveShare({ freq: [10, 10, 10, 10], intensity: [100, 100, 0, 0] })).toBe(0.5)
  })

  it('swaps A and B as a crossfade: each a blend of the two, never more than the stronger', () => {
    const w = wavesFor('balance', [0, 0, 0, 0], 0, 1)
    expect(swapWaves(w, 0)).toBe(w)
    const swapped = swapWaves(w, 1)
    expect(swapped.a).toEqual(w.b)
    expect(swapped.b).toEqual(w.a)
    for (const k of [0.1, 0.25, 0.5, 0.75, 0.9]) {
      const mid = swapWaves(w, k)
      for (let i = 0; i < 4; i++) {
        const top = Math.max(w.a.intensity[i]!, w.b.intensity[i]!)
        expect(mid.a.intensity[i]).toBeLessThanOrEqual(top)
        expect(mid.b.intensity[i]).toBeLessThanOrEqual(top)
        expect(mid.a.intensity[i]! + mid.b.intensity[i]!).toBeCloseTo(w.a.intensity[i]! + w.b.intensity[i]!, -0.5)
      }
    }
  })
})

describe('a whole session', () => {
  it('never rises faster than both ramps allow, and ends at 0 on panic', () => {
    let s = STIM_OFF
    let prev = 0
    // The strength's step (0.4 of 20) and the waveform's (0.02), together.
    const ds = (STRENGTH_RISE_PER_SEC * DT) / 20
    const de = DT / ENV_START_SEC
    for (let i = 0; i < 300; i++) {
      s = stepStim(s, ON, DT)
      const out = (s.a.level / 20) * s.env
      expect(out - prev).toBeLessThanOrEqual(ds + de + ds * de + 1e-9)
      prev = out
    }
    expect(stepStim(s, { ...ON, panicked: true }, DT)).toEqual(STIM_OFF)
  })
})
