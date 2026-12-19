import type { SteerInputs, SteerState, SteerStep } from '../src/lib/heartSteer'
import { describe, expect, it } from 'vitest'
import {
  clampRange,
  createSteerState,
  defaultSteer,
  normaliseSteer,
  STEER_DOWN_PER_SEC,
  STEER_SPEED_MAX,
  STEER_SPEED_MIN,
  STEER_UP_PER_SEC,
  steerSlew,
  steerTarget,
  stepSteer,
} from '../src/lib/heartSteer'

describe('the mapping', () => {
  const range = { low: 0.1, high: 1 }

  it('calms: the top at rest, down to the floor at full arousal', () => {
    expect(steerTarget(0, 'calm', range)).toBeCloseTo(1)
    expect(steerTarget(1, 'calm', range)).toBeCloseTo(0.1)
    expect(steerTarget(0.5, 'calm', range)).toBeCloseTo(0.55)
  })

  it('pushes: the floor at rest, up to the top at full arousal, as far as 200%', () => {
    expect(steerTarget(0, 'push', { low: 0.4, high: 2 })).toBeCloseTo(0.4)
    expect(steerTarget(1, 'push', { low: 0.4, high: 2 })).toBeCloseTo(2)
    expect(steerTarget(0.25, 'push', { low: 0.4, high: 1 })).toBeCloseTo(0.55)
  })

  it('keeps arousal and ranges within bounds', () => {
    expect(steerTarget(1.5, 'calm', range)).toBeCloseTo(0.1)
    expect(steerTarget(-1, 'push', range)).toBeCloseTo(0.1)
    expect(steerTarget(Number.NaN, 'calm', range)).toBeCloseTo(1)
    expect(clampRange({ low: 0, high: 5 }, range)).toEqual({ low: 0.1, high: 2 })
    expect(clampRange({ low: 0.8, high: 0.5 }, range)).toEqual({ low: 0.8, high: 0.85 })
    expect(clampRange({ low: Number.NaN }, range)).toEqual(range)
  })

  it('makes stored settings whole, off unless a known mode was saved', () => {
    expect(normaliseSteer(null)).toEqual(defaultSteer())
    expect(normaliseSteer({ mode: 'wild', calm: { low: 0.2 } })).toEqual({ ...defaultSteer(), calm: { low: 0.2, high: 1 } })
    expect(normaliseSteer({ mode: 'push' }).mode).toBe('push')
  })
})

describe('the slew', () => {
  it('moves a few percent a second, quicker down than up, and stops on the target', () => {
    expect(steerSlew(0.5, 1, 1)).toBeCloseTo(0.5 + STEER_UP_PER_SEC)
    expect(steerSlew(0.5, 0.1, 1)).toBeCloseTo(0.5 - STEER_DOWN_PER_SEC)
    expect(steerSlew(0.5, 0.51, 1)).toBe(0.51)
    expect(STEER_UP_PER_SEC).toBeLessThan(STEER_DOWN_PER_SEC)
  })

  it('follows quicker or slower by the speed setting, within its bounds', () => {
    expect(steerSlew(0.5, 1, 1, 2)).toBeCloseTo(0.5 + 2 * STEER_UP_PER_SEC)
    expect(steerSlew(0.5, 0.1, 1, 0.5)).toBeCloseTo(0.5 - 0.5 * STEER_DOWN_PER_SEC)
    expect(steerSlew(0.5, 1, 1, 100)).toBeCloseTo(0.5 + STEER_SPEED_MAX * STEER_UP_PER_SEC)
  })

  it('keeps a stored speed within its bounds, and 1 when missing', () => {
    expect(normaliseSteer({}).speed).toBe(1)
    expect(normaliseSteer({ speed: 9 }).speed).toBe(STEER_SPEED_MAX)
    expect(normaliseSteer({ speed: 0 }).speed).toBe(STEER_SPEED_MIN)
    expect(normaliseSteer({ speed: 2.5 }).speed).toBe(2.5)
  })
})

/** A few seconds of steering at four ticks a second, the knob kept to the percent as the store keeps it. */
function sim(start: Partial<SteerInputs> & { knob: number }) {
  let state: SteerState = createSteerState()
  let now = 0
  const sim = {
    knob: start.knob,
    inputs: { mode: 'calm', range: { low: 0.1, high: 1 }, arousal: null, readingAt: null, panic: null, manual: false, plugin: false, edge: false, rule: false, ...start } as Omit<SteerInputs, 'now' | 'knob'>,
    get state() {
      return state
    },
    /** Readings stay fresh unless `fresh` is false. */
    run(ms: number, patch: Partial<SteerInputs> = {}, fresh = true) {
      const steps: SteerStep[] = []
      for (let t = 0; t < ms; t += 250) {
        now += 250
        if (fresh && sim.inputs.arousal !== null)
          sim.inputs.readingAt = now
        const step = stepSteer(state, { ...sim.inputs, ...patch, now, knob: sim.knob })
        state = step.state
        if (step.write !== null)
          sim.knob = Math.round(step.write * 100) / 100
        steps.push(step)
      }
      return steps
    },
  }
  return sim
}

describe('steering and its hand-over', () => {
  it('moves nothing before the first reading, then takes the knob from where it is, never jumping', () => {
    const s = sim({ knob: 0.5 })
    // Calm at rest would mean 100%, but there is no reading yet.
    expect(s.run(5000).every(st => st.write === null && st.state.status === 'waiting')).toBe(true)
    expect(s.knob).toBe(0.5)

    s.inputs.arousal = 0
    const steps = s.run(1000)
    expect(steps.filter(st => st.started)).toHaveLength(1)
    expect(steps.at(-1)!.state.status).toBe('steering')
    // A second's worth at most.
    expect(s.knob).toBeGreaterThan(0.5)
    expect(s.knob).toBeLessThanOrEqual(0.5 + STEER_UP_PER_SEC + 0.01)
    s.run(30_000)
    expect(s.knob).toBeCloseTo(1, 2)
  })

  it('follows arousal down at a limited rate and ignores wobble', () => {
    const s = sim({ knob: 1, arousal: 0 })
    s.run(2000)
    expect(s.knob).toBe(1)
    // Arousal wobbles a little around nothing: the knob stays put.
    for (let i = 0; i < 20; i++)
      expect(s.run(500, { arousal: i % 2 ? 0.02 : 0 }).every(st => st.write === null)).toBe(true)
    // A real climb: down, at no more than the down rate.
    const before = s.knob
    s.run(4000, { arousal: 1 })
    expect(s.knob).toBeLessThan(before)
    expect(before - s.knob).toBeLessThanOrEqual(STEER_DOWN_PER_SEC * 4 + 0.01)
  })

  it('waits through an edge and carries on after it', () => {
    const s = sim({ knob: 0.4, arousal: 0 })
    s.run(1000)
    const at = s.knob
    const during = s.run(5000, { edge: true })
    expect(during.every(st => st.state.status === 'edge' && st.write === null)).toBe(true)
    expect(s.knob).toBe(at)
    s.run(1000)
    expect(s.state.status).toBe('steering')
    expect(s.knob).toBeGreaterThan(at)
  })

  it('waits while a plugin holds the knob', () => {
    const s = sim({ knob: 0.4, arousal: 0 })
    s.run(1000)
    s.knob = 0.7 // the plugin's
    expect(s.run(3000, { plugin: true }).every(st => st.state.status === 'plugin' && st.write === null)).toBe(true)
    expect(s.knob).toBe(0.7)
  })

  it('lets a rule win for that moment, then carries on from where it left the knob', () => {
    const s = sim({ knob: 0.5, arousal: 0.5 }) // calm 10–100%: aims at 55%
    s.run(3000)
    expect(s.knob).toBeCloseTo(0.55, 2)
    // The rule's ramp takes it to 80%; steering keeps its hands off meanwhile.
    for (const v of [0.6, 0.7, 0.8]) {
      s.knob = v
      expect(s.run(250, { rule: true })[0].state.status).toBe('rule')
    }
    // Then back down from 80%, not from where it was before the rule.
    const steps = s.run(500)
    expect(steps[0].write).not.toBeNull()
    expect(steps[0].write!).toBeLessThan(0.8)
    expect(steps[0].write!).toBeGreaterThan(0.78)
    expect(steps.every(st => st.stop === null)).toBe(true)
  })

  it('switches off on a hand on the knob, once it has the knob', () => {
    const waiting = sim({ knob: 0.5 })
    expect(waiting.run(500, { manual: true }).every(st => st.stop === null)).toBe(true)

    const s = sim({ knob: 0.5, arousal: 0 })
    s.run(1000)
    const [step] = s.run(250, { manual: true })
    expect(step.stop).toBe('manual')
    expect(step.write).toBeNull()
    expect(step.state.status).toBe('off')
  })

  it('switches off on panic, but the lock at startup leaves it waiting', () => {
    const waiting = sim({ knob: 0.5 })
    expect(waiting.run(250, { panic: 'hand' })[0].stop).toBe('panic')
    expect(waiting.run(1000, { panic: 'lock' }).every(st => st.stop === null && st.state.status === 'waiting')).toBe(true)

    const s = sim({ knob: 0.5, arousal: 0 })
    s.run(1000)
    expect(s.run(250, { panic: 'lock' })[0].stop).toBe('panic')
  })

  it('holds when the heart rate drops out, picks up if it comes back, and stops after ten seconds', () => {
    const s = sim({ knob: 0.5, arousal: 0 })
    s.run(1000)
    // Readings come about once a second; past three seconds without one it holds still.
    let steps = s.run(3000, {}, false)
    expect(steps.at(-1)!.state.status).toBe('steering')
    const at = s.knob
    steps = s.run(5000, {}, false)
    expect(steps.every(st => st.state.status === 'held' && st.write === null && st.stop === null)).toBe(true)
    expect(s.knob).toBe(at)
    s.run(500)
    expect(s.state.status).toBe('steering')

    steps = s.run(12_000, {}, false)
    const stop = steps.findIndex(st => st.stop !== null)
    expect(steps[stop].stop).toBe('lost')
    // At ten seconds, give or take a tick.
    expect((stop + 1) * 250).toBeGreaterThan(10_000)
    expect((stop + 1) * 250).toBeLessThanOrEqual(10_500)
  })

  it('does nothing with the mode off', () => {
    const s = sim({ knob: 0.5, arousal: 0, mode: 'off' })
    expect(s.run(2000).every(st => st.write === null && st.state.status === 'off' && !st.stop)).toBe(true)
  })
})
