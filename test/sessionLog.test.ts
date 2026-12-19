import type { SessionHistory } from '../src/lib/sessionLog'
import { describe, expect, it } from 'vitest'
import {
  addHeart,
  addManualFinish,
  currentSessionStart,
  emptyHeartAcc,
  emptyHistory,
  finishMoment,
  foldHeart,
  heartAt,
  heartPeak,
  MAX_ITEMS,
  MAX_SESSIONS,
  normaliseHistory,
  NOTE_MAX,
  playedWithin,
  pushCapped,
  removeManualFinish,
  SESSION_GAP_MS,
  sessionAt,
  sessionLength,
  toFirstFinish,
} from '../src/lib/sessionLog'

const T = 1_700_000_000_000

describe('sessionAt', () => {
  it('joins what happens within the gap, and starts afresh after it', () => {
    const h = emptyHistory(T)
    const a = sessionAt(h, T, false)
    expect(sessionAt(h, T + SESSION_GAP_MS - 1, false)).toBe(a)
    expect(a.end).toBe(T + SESSION_GAP_MS - 1)
    const b = sessionAt(h, a.end + SESSION_GAP_MS, false)
    expect(b).not.toBe(a)
    expect(h.sessions).toHaveLength(2)
  })

  it('an open video holds the session however long it runs', () => {
    const h = emptyHistory(T)
    const a = sessionAt(h, T, false)
    expect(sessionAt(h, T + 5 * SESSION_GAP_MS, true)).toBe(a)
  })

  it('keeps the newest sessions', () => {
    const h = emptyHistory(T)
    for (let i = 0; i < MAX_SESSIONS + 5; i++)
      sessionAt(h, T + i * 2 * SESSION_GAP_MS, false)
    expect(h.sessions).toHaveLength(MAX_SESSIONS)
    expect(h.sessions[0].start).toBe(T + 5 * 2 * SESSION_GAP_MS)
  })
})

describe('currentSessionStart', () => {
  it('is null with no session or after the gap', () => {
    const h = emptyHistory(T)
    expect(currentSessionStart(h, T, false)).toBeNull()
    sessionAt(h, T, false)
    expect(currentSessionStart(h, T + 1000, false)).toBe(T)
    expect(currentSessionStart(h, T + SESSION_GAP_MS, false)).toBeNull()
    expect(currentSessionStart(h, T + SESSION_GAP_MS, true)).toBe(T)
  })
})

describe('heart summary', () => {
  it('folds readings in and merges with what was there', () => {
    const h = emptyHistory(T)
    const s = sessionAt(h, T, false)
    const acc = emptyHeartAcc()
    for (const b of [100, 110, 120])
      addHeart(acc, b)
    foldHeart(s, acc)
    expect(s.heart).toEqual({ min: 100, max: 120, mean: 110, n: 3 })
    expect(acc.n).toBe(0)
    addHeart(acc, 150)
    foldHeart(s, acc)
    expect(s.heart).toEqual({ min: 100, max: 150, mean: 120, n: 4 })
  })

  it('leaves a session without readings alone', () => {
    const s = sessionAt(emptyHistory(T), T, false)
    foldHeart(s, emptyHeartAcc())
    expect(s.heart).toBeUndefined()
  })
})

describe('storage', () => {
  it('drops what is not a session and keeps the stamp', () => {
    const raw = { since: 5, sessions: [{ start: 1, end: 2, plays: [], edges: [], finishes: [] }, { start: 'x' }, null] }
    const h = normaliseHistory(raw, T)
    expect(h.since).toBe(5)
    expect(h.sessions).toHaveLength(1)
  })

  it('starts empty from anything unreadable', () => {
    expect(normaliseHistory(null, T)).toEqual<SessionHistory>({ since: T, sessions: [] })
    expect(normaliseHistory({ sessions: 3 }, T)).toEqual<SessionHistory>({ since: T, sessions: [] })
  })

  it('caps a list', () => {
    const list: number[] = []
    for (let i = 0; i < MAX_ITEMS + 3; i++)
      pushCapped(list, i)
    expect(list).toHaveLength(MAX_ITEMS)
    expect(list[0]).toBe(3)
  })
})

describe('a finish marked late', () => {
  it('goes back by the setting, though not before the session began', () => {
    expect(finishMoment(T, 0, null)).toBe(T)
    expect(finishMoment(T, 15, null)).toBe(T - 15_000)
    expect(finishMoment(T, 15, T - 60_000)).toBe(T - 15_000)
    expect(finishMoment(T, 15, T - 5000)).toBe(T - 5000)
    // Past the setting's most, or nonsense, is held to it.
    expect(finishMoment(T, 600, null)).toBe(T - 60_000)
    expect(finishMoment(T, Number.NaN, null)).toBe(T)
  })

  it('knows how much played in the window', () => {
    const stretches = [{ from: T - 60_000, to: T - 30_000 }, { from: T - 10_000, to: T }]
    expect(playedWithin(stretches, T - 20_000, T)).toBe(10_000)
    expect(playedWithin(stretches, T - 40_000, T)).toBe(20_000)
    expect(playedWithin([], T - 40_000, T)).toBe(0)
  })

  it('reads the heart rate and its peak from then', () => {
    const points = [{ at: T - 130_000, bpm: 150 }, { at: T - 20_000, bpm: 120 }, { at: T - 16_000, bpm: 131.6 }, { at: T - 2000, bpm: 100 }]
    expect(heartAt(points, T - 15_000)).toBe(132)
    expect(heartAt(points, T - 40_000)).toBeNull()
    expect(heartPeak(points, T - 15_000 - 120_000, T - 15_000)).toBe(150)
    expect(heartPeak(points, T - 30_000, T - 15_000)).toBe(132)
    expect(heartPeak([], T - 30_000, T)).toBeNull()
  })
})

describe('finishes added by hand', () => {
  const MIN = 60_000

  it('go into the session that ran then, in time order', () => {
    const h = emptyHistory(T)
    const s = sessionAt(h, T, false)
    s.end = T + 30 * MIN
    s.finishes.push({ ts: T + 20 * MIN, video: 'a.mp4', at: 100 })
    expect(addManualFinish(h, T + 10 * MIN, T + 3 * 60 * MIN, null)).toBe(s)
    expect(s.finishes.map(f => [f.ts, !!f.manual, f.video])).toEqual([[T + 10 * MIN, true, ''], [T + 20 * MIN, false, 'a.mp4']])
    expect(h.sessions).toHaveLength(1)
  })

  it('the running session takes one up to now', () => {
    const h = emptyHistory(T)
    const s = sessionAt(h, T, true)
    const now = T + 40 * MIN
    expect(addManualFinish(h, now - MIN, now, T)).toBe(s)
    expect(s.end).toBe(now - MIN)
  })

  it('make a session of their own, in its place by time, that nothing joins later', () => {
    const h = emptyHistory(T)
    const a = sessionAt(h, T, false)
    const b = sessionAt(h, T + 3 * 60 * MIN, false)
    const byHand = addManualFinish(h, T + 60 * MIN, T + 4 * 60 * MIN, null)
    expect(h.sessions).toEqual([a, byHand, b])
    expect(byHand).toMatchObject({ manual: true, start: T + 60 * MIN, plays: [], played: 0 })
    expect(sessionLength(byHand)).toBe(0)
    expect(toFirstFinish(byHand)).toBeNull()

    // A newest one by hand: not the running session, and what plays next starts afresh.
    const now = T + 6 * 60 * MIN
    const last = addManualFinish(h, now - MIN, now, null)
    expect(h.sessions.at(-1)).toBe(last)
    expect(currentSessionStart(h, now, false)).toBeNull()
    const next = sessionAt(h, now, false)
    expect(next).not.toBe(last)
    expect(next.manual).toBeUndefined()
    expect(h.sessions.at(-1)).toBe(next)
  })

  it('one soon after another by hand joins it, each with a time of its own', () => {
    const h = emptyHistory(T)
    const s = addManualFinish(h, T, T + 60 * MIN, null)
    expect(addManualFinish(h, T + 10 * MIN, T + 60 * MIN, null)).toBe(s)
    expect(addManualFinish(h, T + 10 * MIN, T + 60 * MIN, null)).toBe(s)
    expect(s.finishes.map(f => f.ts)).toEqual([T, T + 10 * MIN, T + 10 * MIN + 1])
    expect(sessionLength(s)).toBe(0)
  })

  it('can be taken back; a session of them with nothing left goes too', () => {
    const h = emptyHistory(T)
    const real = sessionAt(h, T, false)
    real.end = T + 30 * MIN
    addManualFinish(h, T + 5 * MIN, T + 60 * MIN, null)
    const alone = addManualFinish(h, T + 2 * 60 * MIN, T + 3 * 60 * MIN, null)
    expect(removeManualFinish(h, T + 5 * MIN)).toBe(true)
    expect(real.finishes).toEqual([])
    expect(h.sessions).toContain(real)
    expect(removeManualFinish(h, T + 2 * 60 * MIN)).toBe(true)
    expect(h.sessions).not.toContain(alone)
    expect(removeManualFinish(h, T + 2 * 60 * MIN)).toBe(false)
  })

  it('leave how soon a session\'s first finish came to the ones marked in it', () => {
    const h = emptyHistory(T)
    const s = sessionAt(h, T, false)
    s.end = T + 30 * MIN
    s.finishes.push({ ts: T + 20 * MIN, video: 'a.mp4', at: 1, played: 18 * MIN })
    addManualFinish(h, T + MIN, T + 60 * MIN, null)
    expect(toFirstFinish(s)).toBe(18 * MIN)
  })
})

describe('notes and finishes by hand in storage', () => {
  it('keeps a note (capped) and the mark, and drops what isn\'t either', () => {
    const raw = {
      since: 5,
      sessions: [
        { start: 1, end: 2, plays: [], edges: [], finishes: [], note: 'x'.repeat(NOTE_MAX + 10), manual: true },
        { start: 3, end: 4, plays: [], edges: [], finishes: [], note: 42, manual: 'yes' },
      ],
    }
    const [a, b] = normaliseHistory(raw, T).sessions
    expect(a.note).toHaveLength(NOTE_MAX)
    expect(a.manual).toBe(true)
    expect(b.note).toBeUndefined()
    expect(b.manual).toBeUndefined()
  })
})
