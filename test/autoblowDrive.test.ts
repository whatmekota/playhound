import type { Sent } from '~/lib/autoblowDrive'
import { describe, expect, it } from 'vitest'
import { createRateBudget, RATE_BUDGET } from '~/lib/autoblow'
import {
  clampMaxVacuum,
  createPaceMeter,
  GLIDE_MIN_GAP_MS,
  glideSpeed,
  glideWant,
  HOLD_STOP_MS,
  NOTHING_SENT,
  PUMP_MAX_VACUUM,
  PUMP_MIN_GAP_MS,
  PUMP_RISE_KPA,
  pumpLevel,
  pumpWant,
  RETRY_MS,
  STALL_FLOOR_PCT,
  stepGlide,
  stepPump,
  wireKpa,
} from '~/lib/autoblowDrive'

/**
 * What the motion makes a VacuGlide or a VacuPump do, against made-up
 * position streams: the speed mapping, the averaging, holds, the throttle.
 */

/** Full-range strokes, `hz` up-and-downs a second, sampled every `stepMs` from `from` for `ms`. */
function strokes(meter: ReturnType<typeof createPaceMeter>, hz: number, ms: number, from = 0, stepMs = 16) {
  for (let t = from; t <= from + ms; t += stepMs)
    meter.add(0.5 - 0.5 * Math.cos(2 * Math.PI * hz * t / 1000), t)
  return from + ms
}

describe('vacuGlide speed', () => {
  it('maps 600 units a second to the max, never below the stall floor while moving', () => {
    expect(glideSpeed(600, 100)).toBe(100)
    expect(glideSpeed(300, 100)).toBe(50)
    expect(glideSpeed(300, 60)).toBe(30)
    expect(glideSpeed(1200, 60)).toBe(60)
    expect(glideSpeed(3, 100)).toBe(STALL_FLOOR_PCT)
    expect(glideSpeed(0, 100)).toBe(0)
  })

  it('averages the pace over about two strokes, building up from still instead of jumping', () => {
    const m = createPaceMeter()
    // One stroke a second over the full range: 200 units a second.
    strokes(m, 1, 120)
    expect(m.pace(120)).toBeLessThan(40)
    const end = strokes(m, 1, 3000, 136)
    expect(m.pace(end)).toBeGreaterThan(170)
    expect(m.pace(end)).toBeLessThan(230)
  })

  it('does not jump for one fast stroke among slow ones', () => {
    const m = createPaceMeter()
    let t = strokes(m, 0.5, 4000)
    const before = m.pace(t)
    // One quick stroke, the whole range in 80 ms, then slow again.
    for (let i = 1; i <= 5; i++)
      m.add(i % 2 ? 1 : 0, t + i * 16)
    t += 80
    const bump = m.pace(t) - before
    // A stroke ten times faster than the rest moves the average by a fraction of it.
    expect(bump).toBeLessThan(400)
    expect(glideSpeed(m.pace(t), 100) - glideSpeed(before, 100)).toBeLessThan(60)
    // A seek's jump counts as a fast move at most, never as an endless one.
    m.add(0, t + 16)
    m.add(1, t + 32)
    expect(m.pace(t + 32)).toBeLessThan(before + 500)
  })

  it('holds the floor while moving, stops once the stroke holds still 1.5 s', () => {
    const m = createPaceMeter()
    const end = strokes(m, 1, 3000)
    const live = (t: number) => ({ armed: true, live: m.heardAgo(t) <= 1200, movedAgoMs: m.movedAgo(t), pace: m.pace(t) })
    expect(glideWant(live(end), 50)).toBeGreaterThan(STALL_FLOOR_PCT)
    // Still: the same position keeps coming.
    for (let t = end + 16; t < end + HOLD_STOP_MS + 200; t += 16)
      m.add(0.5, t)
    const held = end + HOLD_STOP_MS + 200
    expect(glideWant(live(held), 50)).toBe(0)
    // A little way into the hold, still the floor at least.
    expect(glideWant({ ...live(held), movedAgoMs: 900, pace: 1 }, 50)).toBe(STALL_FLOOR_PCT)
    // Positions stop coming (paused) or not started: stopped.
    expect(glideWant({ armed: true, live: false, movedAgoMs: 0, pace: 300 }, 50)).toBe(0)
    expect(glideWant({ armed: false, live: true, movedAgoMs: 0, pace: 300 }, 50)).toBe(0)
  })

  it('throttles: twice a second at most, only for 3% or more; a stop goes at once', () => {
    const at = (value: number | null, t: number, ok = true): Sent => ({ value, at: t, ok })
    expect(stepGlide(NOTHING_SENT, 30, 0)).toEqual({ kind: 'speed', speed: 30 })
    expect(stepGlide(at(30, 0), 40, GLIDE_MIN_GAP_MS - 1)).toBeNull()
    expect(stepGlide(at(30, 0), 40, GLIDE_MIN_GAP_MS)).toEqual({ kind: 'speed', speed: 40 })
    expect(stepGlide(at(30, 0), 32, 5000)).toBeNull()
    expect(stepGlide(at(30, 0), 0, 10)).toEqual({ kind: 'stop' })
    expect(stepGlide(at(0, 0), 0, 10)).toBeNull()
    // Unknown (connected to a running one, or the last failed): a stop goes.
    expect(stepGlide(at(null, 0), 0, 10)).toEqual({ kind: 'stop' })
    // After a failure, nothing for RETRY_MS, a stop included: never a tight loop.
    expect(stepGlide(at(null, 0, false), 0, RETRY_MS - 1)).toBeNull()
    expect(stepGlide(at(null, 0, false), 0, RETRY_MS)).toEqual({ kind: 'stop' })
  })

  it('keeps a minute of a fast, jittery script well under the budget', () => {
    const m = createPaceMeter()
    const budget = createRateBudget()
    let sent: Sent = NOTHING_SENT
    let commands = 0
    let top = 0
    let seed = 7
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    // Fast strokes whose pace wanders: 2.5 to 4 strokes a second, ranges from 40 to 100.
    let pos = 0
    let dir = 1
    let legEnd = 0
    let legFrom = 0
    let legTo = 1
    for (let t = 0; t < 60_000; t += 16) {
      if (t >= legEnd) {
        legFrom = pos
        legTo = dir > 0 ? 0.5 + rnd() * 0.5 : rnd() * 0.5
        dir = -dir
        legEnd = t + 125 + rnd() * 75
      }
      const k = 1 - Math.max(0, (legEnd - t) / 200)
      pos = legFrom + (legTo - legFrom) * Math.min(1, k)
      m.add(pos, t)
      if (t % 96 === 0) {
        const want = glideWant({ armed: true, live: true, movedAgoMs: m.movedAgo(t), pace: m.pace(t) }, 80)
        const cmd = stepGlide(sent, want, t)
        if (cmd?.kind === 'speed' && budget.take(t)) {
          sent = { value: cmd.speed, at: t, ok: true }
          commands++
          top = Math.max(top, cmd.speed)
        }
      }
    }
    expect(top).toBeLessThanOrEqual(80)
    expect(commands).toBeLessThanOrEqual(RATE_BUDGET.soft)
    expect(commands).toBeGreaterThan(3)
  })
})

describe('vacuPump vacuum', () => {
  it('follows the pace and the knob, at least 40% of the max while moving, never past the max', () => {
    expect(pumpLevel(0, 1)).toBe(0)
    expect(pumpLevel(10, 1)).toBeCloseTo(0.415, 2)
    expect(pumpLevel(400, 1)).toBe(1)
    expect(pumpLevel(4000, 2)).toBe(1)
    expect(pumpLevel(400, 0.5)).toBe(0.5)
    expect(pumpWant({ armed: true, live: true, movedAgoMs: 0, pace: 400 }, 1, 10)).toBe(10)
    expect(pumpWant({ armed: true, live: true, movedAgoMs: 3000, pace: 400 }, 1, 10)).toBe(0)
    expect(pumpWant({ armed: true, live: false, movedAgoMs: 0, pace: 400 }, 1, 10)).toBe(0)
    expect(clampMaxVacuum(80)).toBe(PUMP_MAX_VACUUM.max)
    expect(clampMaxVacuum(-5)).toBe(PUMP_MAX_VACUUM.min)
    expect(wireKpa(8)).toBe(-8)
    expect(wireKpa(0)).toBe(0)
    expect(wireKpa(99)).toBe(-60)
  })

  it('deepens 3 kPa a step every 2 s at most, lets go at once', () => {
    let sent: Sent = { value: 0, at: 0, ok: true }
    const targets: number[] = []
    for (let t = 0; t <= 12_000; t += 100) {
      const next = stepPump(sent, 10, t)
      if (next !== null) {
        targets.push(next)
        sent = { value: next, at: t, ok: true }
      }
    }
    expect(targets).toEqual([3, 6, 9, 10])
    // Steps at least PUMP_MIN_GAP_MS apart, each at most PUMP_RISE_KPA deeper.
    expect(Math.max(...targets.map((v, i) => v - (targets[i - 1] ?? 0)))).toBeLessThanOrEqual(PUMP_RISE_KPA)
    expect(stepPump(sent, 0, sent.at + 10)).toBe(0)
    expect(stepPump(sent, 9.6, sent.at + PUMP_MIN_GAP_MS)).toBeNull()
    expect(stepPump(sent, 5, sent.at + PUMP_MIN_GAP_MS / 2)).toBe(5)
    expect(stepPump({ value: 0, at: 0, ok: true }, 0, 1)).toBeNull()
    // Unknown after a failure: waits, then starts again from none.
    expect(stepPump({ value: null, at: 0, ok: false }, 10, RETRY_MS - 1)).toBeNull()
    expect(stepPump({ value: null, at: 0, ok: false }, 10, PUMP_MIN_GAP_MS)).toBe(3)
  })
})
