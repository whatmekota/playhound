import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { sessionLength, toFirstFinish } from '../src/lib/sessionLog'
import { useSessionControlStore } from '../src/stores/sessionControlStore'
import { useStatsStore } from '../src/stores/statsStore'

describe('finish marks', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('records a mark and takes back only the one undone', () => {
    const stats = useStatsStore()
    stats.recordFinish('clip.mp4', 61.5)
    vi.advanceTimersByTime(1000)
    const second = stats.recordFinish('clip.mp4', 200)
    expect(stats.stats['clip.mp4'].finishEvents.map(f => f.at)).toEqual([61.5, 200])

    stats.removeFinish('clip.mp4', second.ts)
    expect(stats.stats['clip.mp4'].finishEvents.map(f => f.at)).toEqual([61.5])
  })

  it('ignores an undo for a video it never saw', () => {
    const stats = useStatsStore()
    expect(() => stats.removeFinish('nope.mp4', 1)).not.toThrow()
  })
})

describe('session log', () => {
  const MIN = 60_000
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 10, 9, 20, 0, 0))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps one record per session: plays, edges and finishes', async () => {
    const stats = useStatsStore()
    const control = useSessionControlStore()
    stats.startSession('a.mp4', true)
    vi.advanceTimersByTime(10 * MIN)
    control.edge('key', { videoTime: 600, videoName: 'a.mp4' })
    await nextTick()
    stats.recordFinish('a.mp4', 650, { spm: 151.4, moment: 0.876 })
    stats.startSession('b.mp4', true)
    vi.advanceTimersByTime(5 * MIN)
    stats.endSession()

    const [s] = stats.history.sessions
    expect(stats.history.sessions).toHaveLength(1)
    expect(s.plays.map(p => [p.video, p.ms])).toEqual([['a.mp4', 10 * MIN], ['b.mp4', 5 * MIN]])
    expect(s.edges).toMatchObject([{ video: 'a.mp4', at: 600, source: 'key' }])
    expect(s.finishes).toMatchObject([{ video: 'a.mp4', at: 650, spm: 151, moment: 0.88 }])
    expect(s.end - s.start).toBe(15 * MIN)
    expect(stats.finishSeq).toBe(1)
  })

  it('starts a new session after a quarter of an hour of nothing', () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4', true)
    vi.advanceTimersByTime(5 * MIN)
    stats.endSession()
    expect(stats.sessionStartedAt()).not.toBeNull()
    vi.advanceTimersByTime(16 * MIN)
    expect(stats.sessionStartedAt()).toBeNull()
    stats.startSession('b.mp4', true)
    expect(stats.history.sessions).toHaveLength(2)
    expect(stats.sessionStartedAt()).toBe(Date.now())
  })

  it('a video playing keeps its session going', async () => {
    const stats = useStatsStore()
    const control = useSessionControlStore()
    stats.startSession('long.mp4', true)
    const start = Date.now()
    vi.advanceTimersByTime(2 * 60 * MIN)
    expect(stats.sessionStartedAt()).toBe(start)
    control.edge('heart', { videoTime: 7000, videoName: 'long.mp4' })
    await nextTick()
    expect(stats.history.sessions).toHaveLength(1)
    expect(stats.history.sessions[0].edges).toHaveLength(1)
  })

  it('an undone finish leaves the session too', () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4', true)
    const f = stats.recordFinish('a.mp4', 10)
    stats.removeFinish('a.mp4', f.ts)
    expect(stats.history.sessions[0].finishes).toEqual([])
  })

  it('is written to storage and read back', async () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4', true)
    vi.advanceTimersByTime(MIN)
    stats.endSession()
    await nextTick()
    setActivePinia(createPinia())
    const again = useStatsStore()
    expect(again.history.sessions).toHaveLength(1)
    expect(again.history.sessions[0].plays[0].ms).toBe(MIN)
  })

  it('stamps when logging began on first use', () => {
    const stats = useStatsStore()
    expect(stats.history.since).toBe(Date.now())
    expect(JSON.parse(localStorage.getItem('ph:stats.sessions')!).since).toBe(Date.now())
  })

  it('counts only the time a video plays, as watched and as the session\'s length', () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4')
    vi.advanceTimersByTime(3 * MIN) // opened, not playing yet
    expect(stats.history.sessions).toHaveLength(0)
    stats.setPlaying(true)
    vi.advanceTimersByTime(5 * MIN)
    stats.setPlaying(false)
    vi.advanceTimersByTime(10 * MIN) // paused
    stats.setPlaying(true)
    vi.advanceTimersByTime(4 * MIN)
    const f = stats.recordFinish('a.mp4', 500)
    vi.advanceTimersByTime(MIN)
    stats.endSession()

    const [s] = stats.history.sessions
    expect(stats.history.sessions).toHaveLength(1)
    expect(stats.stats['a.mp4'].totalWatchedMs).toBe(10 * MIN)
    expect(stats.stats['a.mp4'].totalPlays).toBe(1)
    expect(s.plays.map(p => [p.video, p.ms])).toEqual([['a.mp4', 10 * MIN]])
    expect(sessionLength(s)).toBe(10 * MIN)
    expect(s.finishes[0]).toMatchObject({ ts: f.ts, played: 9 * MIN })
    expect(toFirstFinish(s)).toBe(9 * MIN)
  })

  it('a paused video lets its session end, and playing on starts a new one', () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4', true)
    vi.advanceTimersByTime(5 * MIN)
    stats.setPlaying(false)
    vi.advanceTimersByTime(14 * MIN)
    expect(stats.sessionStartedAt()).not.toBeNull()
    expect(stats.live).toBeNull()
    vi.advanceTimersByTime(2 * MIN)
    expect(stats.sessionStartedAt()).toBeNull()

    stats.setPlaying(true)
    expect(stats.live?.videoName).toBe('a.mp4')
    vi.advanceTimersByTime(2 * MIN)
    stats.endSession()
    expect(stats.history.sessions.map(s => s.plays.map(p => p.ms))).toEqual([[5 * MIN], [2 * MIN]])
    expect(stats.stats['a.mp4'].totalPlays).toBe(1)
  })

  it('rules count the session\'s minutes by playing time', () => {
    const stats = useStatsStore()
    expect(stats.sessionMinutes()).toBeNull()
    stats.startSession('a.mp4', true)
    vi.advanceTimersByTime(4 * MIN)
    expect(stats.sessionMinutes()).toBe(4)
    stats.setPlaying(false)
    vi.advanceTimersByTime(10 * MIN)
    expect(stats.sessionMinutes()).toBe(4)
    stats.setPlaying(true)
    vi.advanceTimersByTime(MIN)
    expect(stats.sessionMinutes()).toBe(5)
  })

  it('clearing stats clears the log', () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4', true)
    stats.clearAll()
    expect(stats.history.sessions).toEqual([])
  })
})

describe('session history', () => {
  const MIN = 60_000
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 16, 21, 0, 0))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('logs when a device connects and lets go, and closes one left open by a crash', () => {
    const stats = useStatsStore()
    const t0 = Date.now()
    stats.linkUp('tcode', 'OSR')
    stats.linkUp('tcode', 'OSR')
    vi.advanceTimersByTime(MIN)
    stats.linkTouch()
    stats.linkUp('heart', 'Polar')
    vi.advanceTimersByTime(MIN)
    stats.linkDown('tcode')
    expect(stats.history.links).toEqual([
      { kind: 'tcode', name: 'OSR', from: t0, to: t0 + 2 * MIN },
      { kind: 'heart', name: 'Polar', from: t0 + MIN, to: t0 + MIN, open: true },
    ])

    // The app closes with the monitor still connected; it let go when last written.
    localStorage.setItem('ph:stats.sessions', JSON.stringify(stats.history))
    setActivePinia(createPinia())
    expect(useStatsStore().history.links![1]).toEqual({ kind: 'heart', name: 'Polar', from: t0 + MIN, to: t0 + MIN })
  })

  it('deletes a session, but not the one still going', () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4', true)
    vi.advanceTimersByTime(10 * MIN)
    stats.endSession()
    vi.advanceTimersByTime(60 * MIN)
    stats.startSession('b.mp4', true)
    vi.advanceTimersByTime(MIN)
    const [first, second] = stats.history.sessions
    expect(stats.deleteSession(second.start)).toBe(false)
    expect(stats.deleteSession(first.start)).toBe(true)
    expect(stats.history.sessions.map(s => s.start)).toEqual([second.start])
    expect(stats.deleteSession(first.start)).toBe(false)
  })

  it('a finish marked late goes back by the setting: its time, playing time, and still undoes', () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4', true)
    vi.advanceTimersByTime(5 * MIN)
    stats.setPlaying(false)
    vi.advanceTimersByTime(5000) // paused for the last 5 s of the window
    stats.setPlaying(true)
    vi.advanceTimersByTime(10_000)
    const now = Date.now()
    const f = stats.recordFinish('a.mp4', 290, { back: 20 })
    expect(f.ts).toBe(now - 20_000)
    const [s] = stats.history.sessions
    // Played: 5 min before the pause and 10 s since; 15 s of that came after it happened.
    expect(s.finishes[0]).toMatchObject({ ts: now - 20_000, at: 290, played: 5 * MIN - 5000 })
    expect(stats.stats['a.mp4'].finishEvents).toEqual([{ at: 290, ts: now - 20_000 }])
    stats.removeFinish('a.mp4', f.ts)
    expect(s.finishes).toEqual([])
    expect(stats.stats['a.mp4'].finishEvents).toEqual([])
  })

  it('never puts a finish marked late before its session began', () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4', true)
    const start = Date.now()
    vi.advanceTimersByTime(10_000)
    expect(stats.recordFinish('a.mp4', 0, { back: 60 }).ts).toBe(start)
    expect(stats.history.sessions).toHaveLength(1)
  })

  it('a finish added by hand: in the history only, no rules told, and the next play starts its own session', () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4', true)
    vi.advanceTimersByTime(10 * MIN)
    stats.endSession()
    vi.advanceTimersByTime(60 * MIN)
    const byHand = stats.addManualFinish(Date.now() - MIN)
    expect(byHand.manual).toBe(true)
    expect(stats.history.sessions).toHaveLength(2)
    expect(stats.finishSeq).toBe(0)
    expect(stats.stats['a.mp4'].finishEvents).toEqual([])
    expect(stats.sessionStartedAt()).toBeNull()
    // Never later than now.
    expect(stats.addManualFinish(Date.now() + 60 * MIN).finishes.at(-1)!.ts).toBe(Date.now())

    vi.advanceTimersByTime(MIN)
    stats.startSession('b.mp4', true)
    expect(stats.history.sessions).toHaveLength(3)
    expect(stats.history.sessions.at(-1)!.plays[0].video).toBe('b.mp4')

    expect(stats.removeManualFinish(byHand.finishes[0].ts)).toBe(true)
    expect(stats.removeManualFinish(byHand.finishes[0].ts)).toBe(true)
    expect(stats.history.sessions.some(s => s.manual)).toBe(false)
  })

  it('keeps a note on a session, and drops an empty one', () => {
    const stats = useStatsStore()
    stats.startSession('a.mp4', true)
    const start = stats.history.sessions[0].start
    stats.setNote(start, 'slow build, worth it')
    expect(stats.history.sessions[0].note).toBe('slow build, worth it')
    stats.setNote(start, '   ')
    expect(stats.history.sessions[0].note).toBeUndefined()
  })
})
