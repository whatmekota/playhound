import type { FunscriptAction } from '../src/lib/funscriptParser'
import { describe, expect, it } from 'vitest'
import { interpolatePosition, nextActionAt } from '../src/lib/funscriptParser'
import { isLoopWrap, LOOP_MARGIN_MS, loopAt, loopedActions, loopedView, loopSpanOf, shiftSpan } from '../src/lib/loopWrap'
import { localSpeed } from '../src/lib/vibeMap'

/** Strokes bottom to top every 250 ms from `from` to `to` ms. */
function strokes(from: number, to: number): FunscriptAction[] {
  const out: FunscriptAction[] = []
  for (let at = from, k = 0; at <= to; at += 250, k++)
    out.push({ at, pos: k % 2 ? 1 : 0 })
  return out
}

describe('loopSpanOf', () => {
  it('is the A–B loop when it is on, else the video looping by itself, else none', () => {
    const video = { loops: true, duration: 10 }
    expect(loopSpanOf({ on: true, start: 2, end: 4 }, video)).toEqual({ from: 2000, to: 4000 })
    expect(loopSpanOf({ on: false, start: 2, end: 4 }, video)).toEqual({ from: 0, to: 10_000 })
    expect(loopSpanOf({ on: false, start: null, end: null }, { loops: false, duration: 10 })).toBeNull()
    // Not known yet, or too short to be a loop.
    expect(loopSpanOf({ on: false, start: null, end: null }, { loops: true, duration: Number.NaN })).toBeNull()
    expect(loopSpanOf({ on: true, start: 2, end: 2.1 }, { loops: false, duration: 10 })).toBeNull()
  })
})

describe('loopAt', () => {
  const span = { from: 2000, to: 4000 }
  it('is the loop while the playhead is in it, or just past its end', () => {
    expect(loopAt(span, 3000)).toBe(span)
    expect(loopAt(span, 4200)).toBe(span)
    expect(loopAt(span, 1000)).toBeNull()
    expect(loopAt(null, 3000)).toBeNull()
  })
  it('moves with a script offset', () => {
    expect(shiftSpan(span, -100)).toEqual({ from: 1900, to: 3900 })
    expect(shiftSpan(span, 0)).toBe(span)
  })
})

describe('isLoopWrap', () => {
  const span = { from: 0, to: 10_000 }
  it('is a jump from near the end to the start', () => {
    expect(isLoopWrap(9990, 0, span)).toBe(true)
    expect(isLoopWrap(10_200, 0, span)).toBe(true)
  })
  it('is not a seek from elsewhere, nor one landing away from the start', () => {
    expect(isLoopWrap(5000, 0, span)).toBe(false)
    expect(isLoopWrap(9990, 3000, span)).toBe(false)
    expect(isLoopWrap(Number.NaN, 0, span)).toBe(false)
    expect(isLoopWrap(9990, 0, null)).toBe(false)
  })
  it('allows more at a faster rate', () => {
    expect(isLoopWrap(8500, 0, span, 2)).toBe(true)
    expect(isLoopWrap(8500, 0, span, 1)).toBe(false)
  })
})

describe('loopedActions', () => {
  const span = { from: 0, to: 10_000 }
  const actions = strokes(100, 9850)
  const looped = loopedActions(actions, span)

  it('lays the end before the start and the start after the end, in order', () => {
    for (let i = 1; i < looped.length; i++)
      expect(looped[i].at).toBeGreaterThan(looped[i - 1].at)
    expect(looped[0].at).toBeLessThan(-LOOP_MARGIN_MS)
    expect(looped.at(-1)!.at).toBeGreaterThan(10_000 + LOOP_MARGIN_MS)
    // The script itself is untouched inside the loop.
    expect(looped.filter(a => a.at >= 0 && a.at < 10_000)).toEqual(actions)
  })

  it('heads from the last action into the first across the turn', () => {
    // As written: parked at the top past 9.85 s, then the bottom from the start.
    expect(interpolatePosition(actions, 9950)).toBe(1)
    expect(nextActionAt(actions, 9950)).toBeNull()
    // Round the loop: on the way down, at the same place either side of the turn.
    expect(interpolatePosition(looped, 9950)).toBeCloseTo(0.6)
    expect(nextActionAt(looped, 9950)).toBe(10_100)
    expect(interpolatePosition(looped, 0)).toBeCloseTo(interpolatePosition(looped, 10_000))
  })

  it('keeps the speed up around the turn for a toy following it', () => {
    const mid = localSpeed(actions, 5000)
    // Nothing past the end: half the speed at the turn, as written.
    expect(localSpeed(actions, 9990)).toBeLessThan(mid * 0.6)
    expect(localSpeed(looped, 9990)).toBeCloseTo(mid, 0)
    expect(localSpeed(looped, 10)).toBeCloseTo(mid, 0)
  })

  it('leaves out what an A–B loop skips, and goes round short loops as often as the margin needs', () => {
    const ab = loopedActions(strokes(0, 10_000), { from: 2000, to: 3000 })
    // Inside 2–3 s, and copies of those every second either side: nothing of the script between.
    expect(ab.every(a => [0, 250, 500, 750].includes(((a.at % 1000) + 1000) % 1000))).toBe(true)
    expect(ab[0].at).toBeLessThan(2000 - LOOP_MARGIN_MS)
    expect(ab.at(-1)!.at).toBeGreaterThan(3000 + LOOP_MARGIN_MS)
  })

  it('leaves a script with under two actions in the loop as it is', () => {
    const few = [{ at: 100, pos: 0 }, { at: 9000, pos: 1 }]
    expect(loopedActions(few, { from: 2000, to: 3000 })).toBe(few)
  })

  it('is built once per loop', () => {
    expect(loopedView(actions, span)).toBe(loopedView(actions, span))
    expect(loopedView(actions, null)).toBe(actions)
    expect(loopedView(actions, { from: 0, to: 9000 })).not.toBe(loopedView(actions, span))
  })
})
