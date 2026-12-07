import type { AxisLimits, AxisRun } from '~/plugins/api13'
import { describe, expect, it } from 'vitest'
import { applyAxisTarget, axisSettled, cleanAxisTarget, HOME_MS, newAxisRun, parkAxisRun, stepAxis, stillAxisRun } from '~/plugins/api13'

const TAU = Math.PI * 2
const DT = 1 / 60

function limits(over: Partial<AxisLimits> = {}): AxisLimits {
  return {
    maxSpm: 600,
    spmRampPerSec: 1e6,
    depthRampPerSec: 1e6,
    depthFactor: 1,
    rateFactor: 1,
    home: 0.5,
    ...over,
  }
}

/** The radians a stroke at `spm` advances in one frame. */
const strokeStepAt = (spm: number) => TAU * (spm / 60) * DT

/** Step `frames` frames and return every position. */
function sim(run: AxisRun, lim: AxisLimits, frames: number, strokeStep = 0): number[] {
  const out: number[] = []
  for (let i = 0; i < frames; i++)
    out.push(stepAxis(run, lim, strokeStep, DT))
  return out
}

function maxDelta(xs: number[], from = 1) {
  let m = 0
  for (let i = from; i < xs.length; i++)
    m = Math.max(m, Math.abs(xs[i] - xs[i - 1]))
  return m
}

/** A run that already swings: applied, then stepped past its ramps. */
function running(target: Parameters<typeof applyAxisTarget>[1], lim = limits(), frames = 120): AxisRun {
  const run = newAxisRun(lim.home)
  applyAxisTarget(run, target)
  sim(run, lim, frames)
  return run
}

describe('plugin API 13: cleanAxisTarget', () => {
  it('keeps valid fields and clamps the rest', () => {
    expect(cleanAxisTarget({ spm: 40, ratio: 9, depth: 3, center: -1, shape: 'saw', phase: 1.25 }))
      .toEqual({ spm: 40, ratio: 4, depth: 1, center: 0, shape: 'saw', phase: 0.25 })
    expect(cleanAxisTarget({ phase: -0.25 }).phase).toBeCloseTo(0.75, 9)
    expect(cleanAxisTarget({ spm: -5 })).toEqual({ spm: 0 })
    expect(cleanAxisTarget({ spm: 1e300 })).toEqual({ spm: 1e300 })
  })

  it('drops NaN, Infinity, wrong types and unknown keys', () => {
    const bad = { spm: Number.NaN, ratio: Infinity, depth: '0.5', center: null, shape: 'zigzag', phase: -Infinity, extra: 1, __proto__: { spm: 5 } }
    expect(cleanAxisTarget(bad)).toEqual({})
    expect(cleanAxisTarget({ spm: 10, extra: 1, shape: 7 })).toEqual({ spm: 10 })
  })

  it('never throws, whatever it is given', () => {
    const hostile = new Proxy({}, { get() { throw new Error('boom') } })
    for (const raw of [null, undefined, 5, 'spm', [1, 2], [], () => 1, Symbol('s'), hostile, { get spm() { throw new Error('boom') } }])
      expect(() => cleanAxisTarget(raw)).not.toThrow()
    expect(cleanAxisTarget(null)).toEqual({})
    expect(cleanAxisTarget([{ spm: 5 }])).toEqual({})
    expect(cleanAxisTarget('spm')).toEqual({})
  })
})

describe('plugin API 13: starting', () => {
  it('a fresh run is still, at home, depth 0', () => {
    const run = newAxisRun(0.3)
    expect(run).toMatchObject({ mode: 'still', depth: 0, center: 0.3, spm: 0, cycles: 0, offset: 0, pos: null })
    expect(run.goal).toMatchObject({ spm: 0, ratio: null, depth: 0, center: 0.3, shape: 'sine', phase: 0 })
  })

  it('the first step starts at home without a jump, even for a target that wants a big swing', () => {
    const run = newAxisRun(0.3)
    applyAxisTarget(run, { spm: 90, depth: 1, center: 0.8, phase: 0.4, shape: 'pulse' })
    const lim = limits({ home: 0.3, depthRampPerSec: 0.5 })
    const first = stepAxis(run, lim, 0, DT)
    expect(Math.abs(first - 0.3)).toBeLessThan(0.02)
    expect(run.depth).toBeLessThanOrEqual(0.5 * DT + 1e-12)
  })

  it('starts from where the axis was last sent, not from home, so taking it over does not jump', () => {
    const run = newAxisRun(0.5, 0.85)
    expect(run).toMatchObject({ pos: 0.85, center: 0.85, depth: 0 })
    applyAxisTarget(run, { spm: 90, depth: 1, center: 0.5 }, 0.85)
    const lim = limits({ depthRampPerSec: 0.4 })
    const out = sim(run, lim, 60)
    expect(Math.abs(out[0] - 0.85)).toBeLessThan(0.02)
    expect(maxDelta([0.85, ...out], 1)).toBeLessThan(0.05)
    // Junk for "where it was" is home.
    expect(newAxisRun(0.4, Number.NaN as any)).toMatchObject({ pos: null, center: 0.4 })
  })

  it('a still run that starts again starts from where the channel was since sent (a script, a link)', () => {
    const run = newAxisRun(0.5)
    parkAxisRun(run, 0.5)
    applyAxisTarget(run, { spm: 60, depth: 0.5 }, 0.1)
    expect(run).toMatchObject({ mode: 'run', pos: 0.1, center: 0.1, depth: 0 })
    expect(Math.abs(stepAxis(run, limits({ depthRampPerSec: 0.4 }), 0, DT) - 0.1)).toBeLessThan(0.02)
    // A running axis is not moved by it.
    const on = running({ spm: 60, depth: 0.5 })
    const pos = on.pos
    applyAxisTarget(on, { depth: 0.4 }, 0.9)
    expect(on.pos).toBe(pos)
  })

  it('omitted fields keep their value; spm without ratio ends ratio mode, ratio starts it', () => {
    const run = newAxisRun(0.5)
    applyAxisTarget(run, { spm: 30, depth: 0.6, shape: 'ease' })
    applyAxisTarget(run, { ratio: 2 })
    expect(run.goal).toMatchObject({ spm: 30, ratio: 2, depth: 0.6, shape: 'ease', center: 0.5 })
    applyAxisTarget(run, { depth: 0.2 })
    expect(run.goal.ratio).toBe(2)
    applyAxisTarget(run, { spm: 45 })
    expect(run.goal).toMatchObject({ spm: 45, ratio: null, depth: 0.2 })
    expect(run.mode).toBe('run')
  })
})

describe('plugin API 13: the speed ceiling', () => {
  it('an absolute spm far above the ceiling never runs faster than it', () => {
    const lim = limits({ maxSpm: 120 })
    const run = running({ spm: 5000, depth: 1 }, lim, 5)
    let prev = run.cycles - run.offset
    let worst = 0
    const xs: number[] = []
    for (let i = 0; i < 1200; i++) {
      xs.push(stepAxis(run, lim, 0, DT))
      const now = run.cycles - run.offset
      worst = Math.max(worst, (now - prev) / DT * 60)
      prev = now
    }
    expect(worst).toBeLessThanOrEqual(120 + 1e-6)
    expect(worst).toBeGreaterThan(119)
    // Measured from the output too: rising crossings of the middle in 20 s at 120 cycles/min.
    let rises = 0
    for (let i = 1; i < xs.length; i++) {
      if (xs[i - 1] < 0.5 && xs[i] >= 0.5)
        rises++
    }
    expect(rises).toBeGreaterThanOrEqual(39)
    expect(rises).toBeLessThanOrEqual(41)
  })

  it('ratio times a fast stroke never runs faster than the ceiling either', () => {
    const lim = limits({ maxSpm: 90 })
    const run = running({ ratio: 4, depth: 1 }, lim, 2)
    const start = run.cycles - run.offset
    // A 300 strokes/min stroke at ratio 4 asks for 1200 cycles/min.
    sim(run, lim, 600, strokeStepAt(300))
    const rate = (run.cycles - run.offset - start) / 10 * 60
    expect(rate).toBeLessThanOrEqual(90 + 1e-6)
    expect(rate).toBeGreaterThan(89)
    expect(run.spm).toBeLessThanOrEqual(90 + 1e-6)
  })

  it('lowering the ceiling takes effect at once', () => {
    const run = running({ spm: 100, depth: 1 }, limits({ maxSpm: 600 }))
    stepAxis(run, limits({ maxSpm: 30 }), 0, DT)
    expect(run.spm).toBeLessThanOrEqual(30)
  })

  it('a phase change does not push the sum over the ceiling', () => {
    const lim = limits({ maxSpm: 60 })
    const run = running({ spm: 60, depth: 1, phase: 0 }, lim)
    applyAxisTarget(run, { phase: 0.5 })
    let prev = run.cycles - run.offset
    for (let i = 0; i < 120; i++) {
      stepAxis(run, lim, 0, DT)
      const now = run.cycles - run.offset
      expect(Math.abs(now - prev) / DT * 60).toBeLessThanOrEqual(60 + 1e-6)
      prev = now
    }
  })
})

describe('plugin API 13: ramps', () => {
  it('a depth jump never moves the position faster than the ramp allows', () => {
    const lim = limits({ depthRampPerSec: 0.5 })
    // spm 0: the phase stands at the bottom, so the position moves only with depth (by half of it).
    const run = running({ spm: 0, depth: 0.2 }, limits(), 10)
    applyAxisTarget(run, { depth: 1 })
    const xs = [run.pos!, ...sim(run, lim, 240)]
    expect(maxDelta(xs)).toBeLessThanOrEqual(0.5 * 0.5 * DT + 1e-9)
    expect(maxDelta(xs)).toBeGreaterThan(0)
    expect(run.depth).toBeCloseTo(1, 9)
    expect(xs.at(-1)).toBeCloseTo(0, 9)
  })

  it('the centre moves at a bounded rate', () => {
    const run = running({ spm: 0, depth: 0, center: 0.5 })
    applyAxisTarget(run, { center: 1 })
    const xs = [run.pos!, ...sim(run, limits(), 240)]
    expect(maxDelta(xs)).toBeLessThanOrEqual(0.5 * DT + 1e-9)
    expect(xs.at(-1)).toBeCloseTo(1, 9)
  })

  it('absolute speed ramps toward the goal', () => {
    const lim = limits({ spmRampPerSec: 30 })
    const run = newAxisRun(0.5)
    applyAxisTarget(run, { spm: 120, depth: 1 })
    sim(run, lim, 60)
    expect(run.spm).toBeCloseTo(30, 6)
  })

  it('the knob and hold scale depth and absolute speed', () => {
    const lim = limits({ depthFactor: 0.5, rateFactor: 0.5 })
    const run = running({ spm: 80, depth: 0.8 }, lim)
    expect(run.depth).toBeCloseTo(0.4, 9)
    expect(run.spm).toBeCloseTo(40, 9)
  })

  it('rateFactor is not applied again in ratio mode (the stroke step is already scaled)', () => {
    const lim = limits({ rateFactor: 0.5 })
    const run = running({ ratio: 2, depth: 1 }, lim, 2)
    const start = run.cycles
    sim(run, lim, 60, strokeStepAt(60))
    expect(run.cycles - start).toBeCloseTo(2, 6)
  })
})

describe('plugin API 13: ratio and the stroke', () => {
  for (const ratio of [0.3, 1, 1.7, 2.5]) {
    it(`ratio ${ratio} keeps its phase relation across many strokes without a jump`, () => {
      const lim = limits({ maxSpm: 1000 })
      const run = running({ ratio, depth: 1 }, lim, 3)
      const c0 = run.cycles
      const xs = sim(run, lim, 60 * 20, strokeStepAt(60))
      expect(run.cycles - c0).toBeCloseTo(ratio * 20, 6)
      // A sine of amplitude 0.5 moves at most pi * (cycles per frame) per frame.
      expect(maxDelta(xs)).toBeLessThanOrEqual(Math.PI * ratio / 60 * 1.001 + 1e-9)
    })
  }

  it('follows a stroke that speeds up and slows down', () => {
    const lim = limits({ maxSpm: 1000 })
    const run = running({ ratio: 1.7, depth: 1 }, lim, 3)
    const c0 = run.cycles
    let strokeCycles = 0
    for (let i = 0; i < 600; i++) {
      const step = strokeStepAt(20 + 100 * Math.abs(Math.sin(i / 90)))
      strokeCycles += step / TAU
      stepAxis(run, lim, step, DT)
    }
    expect(run.cycles - c0).toBeCloseTo(1.7 * strokeCycles, 6)
  })

  it('strokeStep 0 gives a ratio axis speed 0, while depth keeps ramping', () => {
    const lim = limits({ depthRampPerSec: 0.5 })
    const run = running({ ratio: 3, depth: 0.2 }, limits(), 3)
    const c0 = run.cycles
    applyAxisTarget(run, { depth: 0.9 })
    const xs = sim(run, lim, 60, 0)
    expect(run.cycles).toBe(c0)
    expect(run.spm).toBe(0)
    expect(run.depth).toBeCloseTo(0.7, 9)
    expect(maxDelta(xs)).toBeLessThanOrEqual(0.5 * DT * 0.5 + 1e-9)
  })
})

describe('plugin API 13: ratio speed ramp', () => {
  const ramped = () => limits({ maxSpm: 150, spmRampPerSec: 25 })
  /** Cycles per minute the axis made in one frame. */
  function speed(run: AxisRun, lim: AxisLimits, strokeStep: number) {
    const c = run.cycles
    stepAxis(run, lim, strokeStep, DT)
    return Math.abs(run.cycles - c) / DT * 60
  }

  it('a ratio jump is ramped', () => {
    const run = newAxisRun(0.5)
    applyAxisTarget(run, { ratio: 4, depth: 1 })
    let last = 0
    for (let i = 0; i < 600; i++) {
      const now = speed(run, ramped(), strokeStepAt(100))
      expect(now - last).toBeLessThanOrEqual(25 * DT + 1e-6)
      last = now
    }
    expect(last).toBeCloseTo(150, 6)
  })

  it('a ratio raised on a running axis is ramped, backwards too', () => {
    const run = running({ ratio: 1, depth: 1 }, ramped(), 3)
    for (let i = 0; i < 600; i++)
      stepAxis(run, ramped(), -strokeStepAt(30), DT)
    applyAxisTarget(run, { ratio: 4 })
    expect(speed(run, ramped(), -strokeStepAt(30))).toBeLessThanOrEqual(30 + 25 * DT + 1e-6)
  })

  it('one frame without stroke movement does not restart the ramp from zero', () => {
    const run = newAxisRun(0.5)
    applyAxisTarget(run, { ratio: 1, depth: 1 })
    sim(run, ramped(), 600, strokeStepAt(100))
    expect(speed(run, ramped(), 0)).toBe(0)
    expect(speed(run, ramped(), strokeStepAt(100))).toBeCloseTo(100, 6)
  })
})

describe('plugin API 13: parking an axis', () => {
  it('leaves it settled at home, so nothing more is sent', () => {
    const run = running({ spm: 60, depth: 1 })
    parkAxisRun(run, 0.3)
    expect(run).toMatchObject({ mode: 'still', depth: 0, spm: 0, pos: 0.3, center: 0.3 })
    expect(axisSettled(run, 0.3)).toBe(true)
  })
})

describe('plugin API 13: shape and phase changes', () => {
  for (const next of ['pulse', 'saw', 'sharp', 'ease'] as const) {
    it(`a change to ${next} does not jump`, () => {
      const lim = limits()
      const run = running({ spm: 60, depth: 1, shape: 'sine' }, lim, 130)
      const before = sim(run, lim, 60)
      applyAxisTarget(run, { shape: next })
      const xs = [run.pos!, ...sim(run, lim, 120)]
      expect(maxDelta(before)).toBeLessThan(0.06)
      expect(maxDelta(xs)).toBeLessThan(0.15)
      expect(run.shape).toBe(next)
    })
  }

  it('changes made during a fade wait for it, and still never jump', () => {
    const lim = limits()
    const run = running({ spm: 60, depth: 1, shape: 'sine' }, lim, 130)
    applyAxisTarget(run, { shape: 'sharp' })
    const xs = sim(run, lim, 5)
    applyAxisTarget(run, { shape: 'saw' })
    xs.push(...sim(run, lim, 120))
    expect(maxDelta(xs)).toBeLessThan(0.15)
    expect(run.shape).toBe('saw')
  })

  it('a phase change slews the offset and does not jump', () => {
    const lim = limits()
    const run = running({ spm: 60, depth: 1, phase: 0 }, lim, 130)
    applyAxisTarget(run, { phase: 0.5 })
    const xs = [run.pos!, ...sim(run, lim, 120)]
    // Own speed (60/min) plus the slew (1 cycle/s) at most.
    expect(maxDelta(xs)).toBeLessThan(Math.PI * 2 / 60 * 1.01)
    expect(((run.offset % 1) + 1) % 1).toBeCloseTo(0.5, 9)
  })

  it('a phase change takes the short way round', () => {
    const lim = limits()
    const run = running({ spm: 0, depth: 1, phase: 0.1 }, lim, 3)
    applyAxisTarget(run, { phase: 0.9 })
    sim(run, lim, 120)
    expect(run.offset).toBeCloseTo(-0.1, 9)
  })
})

describe('plugin API 13: still', () => {
  const swinging = (home = 0.5) => running({ spm: 120, depth: 1, center: home }, limits({ home }), 97)

  for (const home of [0.5, 0.2]) {
    it(`reaches home ${home} within HOME_MS and stays exactly there`, () => {
      const lim = limits({ home })
      const run = swinging(home)
      const startPos = run.pos!
      stillAxisRun(run)
      const frames = Math.round(HOME_MS / (1000 * DT))
      const xs = sim(run, lim, frames)
      expect(xs.at(-1)).toBe(home)
      expect(run.depth).toBe(0)
      const more = sim(run, lim, 300)
      expect(more.every(x => x === home)).toBe(true)
      expect(axisSettled(run, home)).toBe(true)
      expect(maxDelta([startPos, ...xs])).toBeLessThan(0.1)
    })
  }

  it('is not settled while it eases, and stillAxisRun repeated does not restart the ease', () => {
    const lim = limits()
    const run = swinging()
    stillAxisRun(run)
    sim(run, lim, 10)
    expect(axisSettled(run, 0.5)).toBe(false)
    stillAxisRun(run)
    sim(run, lim, 26)
    expect(run.pos).toBe(0.5)
  })

  it('applyAxisTarget after still runs again from home with depth growing from 0', () => {
    const lim = limits({ depthRampPerSec: 0.5 })
    const run = swinging()
    stillAxisRun(run)
    sim(run, lim, 60)
    expect(axisSettled(run, 0.5)).toBe(true)
    applyAxisTarget(run, { spm: 60, depth: 1 })
    const xs = sim(run, lim, 30)
    expect(run.mode).toBe('run')
    expect(axisSettled(run, 0.5)).toBe(false)
    expect(Math.abs(xs[0] - 0.5)).toBeLessThanOrEqual(0.5 * DT)
    expect(run.depth).toBeCloseTo(0.25, 9)
    expect(maxDelta([0.5, ...xs])).toBeLessThan(0.05)
  })

  it('a target arriving mid-ease carries on from where the axis is', () => {
    const lim = limits({ depthRampPerSec: 0.5 })
    const run = swinging()
    stillAxisRun(run)
    const xs = sim(run, lim, 12)
    applyAxisTarget(run, { spm: 90, depth: 1 })
    const ys = [xs.at(-1)!, ...sim(run, lim, 60)]
    expect(maxDelta(ys)).toBeLessThan(0.05)
  })

  it('a run that was never stepped is at home and settles at once', () => {
    const run = newAxisRun(0.4)
    expect(stepAxis(run, limits({ home: 0.4 }), 0, DT)).toBe(0.4)
    expect(axisSettled(run, 0.4)).toBe(true)
  })
})

describe('plugin API 13: odd frames', () => {
  it('a dt of 0, negative or NaN changes nothing and does not throw', () => {
    const lim = limits()
    const run = running({ spm: 80, depth: 0.7 }, lim)
    const snap = JSON.stringify(run)
    for (const dt of [0, -0.5, Number.NaN, Infinity, -Infinity]) {
      expect(() => stepAxis(run, lim, 1, dt)).not.toThrow()
      expect(JSON.stringify(run)).toBe(snap)
    }
  })

  it('a NaN stroke step or limit never produces a NaN position', () => {
    const run = running({ ratio: 2, depth: 1 })
    const out = stepAxis(run, limits({ maxSpm: Number.NaN, rateFactor: Number.NaN }), Number.NaN, DT)
    expect(Number.isFinite(out)).toBe(true)
  })

  it('stays within 0..1 for any shape, centre and depth', () => {
    for (const shape of ['sine', 'ease', 'pulse', 'saw', 'sharp'] as const) {
      for (const center of [0, 0.5, 1]) {
        const run = running({ spm: 200, depth: 1, center, shape })
        for (const x of sim(run, limits(), 120)) {
          expect(x).toBeGreaterThanOrEqual(0)
          expect(x).toBeLessThanOrEqual(1)
        }
      }
    }
  })
})
