import type { SessionHistory, SessionLog } from '../src/lib/sessionLog'
import { describe, expect, it } from 'vitest'
import {
  addRuleFired,
  addSample,
  compareSession,
  contextAt,
  contextSpans,
  createMotionMeter,
  dayMarks,
  daySummaries,
  emptyTrace,
  meterAdd,
  meterRead,
  monthWeeks,
  normaliseTrace,
  playSpans,
  sessionSpan,
  shadeLevel,
  shadeScale,
  toysDuring,
  toyTime,
  TRACE_MAX,
  TRACE_STEP_MS,
  traceFigures,
  traceSpans,
  traceUsage,
} from '../src/lib/sessionTrace'

const T = new Date(2026, 11, 16, 21, 0, 0).getTime()
const MIN = 60_000

function sample(at: number, over: Partial<Parameters<typeof addSample>[1]> = {}) {
  return { at, bpm: 90, knob: 1, hold: 0, video: 'a.mp4', pos: 10, spm: 60, speed: 150, ...over }
}

function session(start: number, over: Partial<SessionLog> = {}): SessionLog {
  return { start, end: start + 30 * MIN, plays: [], edges: [], finishes: [], played: 30 * MIN, ...over }
}

describe('samples', () => {
  it('keeps one column per figure, rounded, with videos by index', () => {
    const tr = emptyTrace(T)
    addSample(tr, sample(T + 5000, { bpm: 91.6, knob: 1.4, hold: 0.333, pos: 12.345 }))
    addSample(tr, sample(T + 10_000, { video: 'b.mp4', bpm: null }))
    addSample(tr, sample(T + 15_000, { video: null, pos: 99 }))
    addSample(tr, sample(T + 20_000))
    expect(tr.t).toEqual([5, 10, 15, 20])
    expect(tr.bpm).toEqual([92, null, 90, 90])
    expect(tr.knob).toEqual([140, 100, 100, 100])
    expect(tr.hold).toEqual([33, 0, 0, 0])
    expect(tr.videos).toEqual(['a.mp4', 'b.mp4'])
    expect(tr.vid).toEqual([0, 1, -1, 0])
    expect(tr.pos).toEqual([12.3, 10, null, 10])
  })

  it('keeps the latest samples past the cap', () => {
    const tr = emptyTrace(T)
    for (let i = 0; i <= TRACE_MAX + 2; i++)
      addSample(tr, sample(T + i * TRACE_STEP_MS))
    expect(tr.t).toHaveLength(TRACE_MAX)
    expect(tr.bpm).toHaveLength(TRACE_MAX)
    expect(tr.t[0]).toBe(3 * TRACE_STEP_MS / 1000)
  })

  it('reads back only a whole trace', () => {
    const tr = emptyTrace(T)
    addSample(tr, sample(T + 5000))
    expect(normaliseTrace(JSON.parse(JSON.stringify(tr)))).toEqual(tr)
    expect(normaliseTrace({ ...tr, bpm: [] })).toBeNull()
    expect(normaliseTrace(null)).toBeNull()
    expect(normaliseTrace({ start: 'x' })).toBeNull()
    // A video index past the list reads as nothing playing.
    expect(normaliseTrace({ ...tr, vid: [5] })!.vid).toEqual([-1])
  })
})

describe('motion meter', () => {
  it('counts strokes and travel, and ignores wobble', () => {
    const m = createMotionMeter()
    // Three full strokes in 6 s, sampled finely, with a little jitter.
    for (let i = 0; i <= 600; i++) {
      const phase = (i / 200) * Math.PI * 2
      meterAdd(m, 0.5 - 0.45 * Math.cos(phase) + (i % 2 ? 0.01 : -0.01))
    }
    const r = meterRead(m, 6000)
    // Six turns (bottom→top→bottom ×3, less the start) is about three strokes: 30 a minute.
    expect(r.spm).toBeGreaterThanOrEqual(25)
    expect(r.spm).toBeLessThanOrEqual(30)
    expect(r.moved).toBe(true)
    // 0.9 travel each way, six ways, over 6 s, plus jitter: about 90 units a second.
    expect(r.speed).toBeGreaterThan(85)
    // Read again with nothing new: still.
    expect(meterRead(m, 5000)).toEqual({ spm: 0, speed: 0, moved: false })
  })

  it('a hold is no stroke', () => {
    const m = createMotionMeter()
    for (let i = 0; i < 100; i++)
      meterAdd(m, 0.3 + (i % 2) * 0.02)
    expect(meterRead(m, 5000).spm).toBe(0)
  })
})

describe('what played', () => {
  it('joins runs of one video, and breaks at a gap or a change', () => {
    const tr = emptyTrace(T)
    for (const [s, v] of [[5, 'a'], [10, 'a'], [15, 'a'], [20, 'b'], [25, null], [30, 'b'], [100, 'b']] as const)
      addSample(tr, sample(T + s * 1000, { video: v }))
    expect(traceSpans(tr).map(s => [s.video, s.from, s.to])).toEqual([
      ['a', 5, 20],
      ['b', 20, 25],
      ['b', 30, 35],
      ['b', 100, 105],
    ])
  })

  it('from plays, for a session with no samples', () => {
    const s = session(T, { plays: [{ video: 'a', from: T + MIN, ms: 2 * MIN }] })
    expect(playSpans(s)).toEqual([{ video: 'a', from: 60, to: 180, pos: null }])
    expect(sessionSpan(s, null)).toBe(30 * 60)
  })
})

describe('device links', () => {
  const links = [
    { kind: 'tcode' as const, name: 'OSR', from: T, to: T + 60 * MIN },
    { kind: 'coyote' as const, name: 'Coyote 3', from: T + 30 * MIN, to: T + 90 * MIN },
    { kind: 'heart' as const, name: 'Polar', from: T, to: T + 120 * MIN },
  ]

  it('counts toys once when two are on at once, and leaves the heart monitor out', () => {
    expect(toyTime(links, T, T + 120 * MIN)).toEqual({ ms: 90 * MIN, first: T, last: T + 90 * MIN })
    expect(toyTime(links, T + 100 * MIN, T + 110 * MIN)).toBeNull()
    expect(toysDuring(links, T + 40 * MIN, T + 50 * MIN)).toEqual(['OSR', 'Coyote 3'])
  })
})

describe('calendar', () => {
  it('lays a month out in weeks from Monday or Sunday', () => {
    // December 2026 starts on a Tuesday.
    const mon = monthWeeks(2026, 11, 1)
    expect(mon[0].slice(0, 2)).toEqual([null, expect.objectContaining({ day: 1, key: '2026-12-01' })])
    expect(mon.flat().filter(Boolean)).toHaveLength(31)
    expect(mon.every(w => w.length === 7)).toBe(true)
    const sun = monthWeeks(2026, 11, 0)
    expect(sun[0][2]).toEqual(expect.objectContaining({ day: 1 }))
  })

  it('sums each day by when its sessions started, with marks for the special ones', () => {
    const h: SessionHistory = {
      since: T,
      sessions: [
        session(T, { finishes: [{ ts: T + MIN, video: 'a', at: 1 }, { ts: T + 2 * MIN, video: 'a', at: 2 }] }),
        session(T + 2 * 3600_000, { played: 50 * MIN, edges: Array.from({ length: 5 }, (_, i) => ({ ts: T + i, video: null, at: null })) }),
        session(T + 86_400_000, { heart: { min: 70, max: 120, mean: 90, n: 100 } }),
      ],
      links: [
        { kind: 'tcode', name: 'OSR', from: T, to: T + 10 * MIN },
        { kind: 'handy', name: 'The Handy', from: T + 5 * MIN, to: T + 10 * MIN },
      ],
    }
    const days = daySummaries(h)
    const d = days.get('2026-12-16')!
    expect(d).toMatchObject({ sessions: 2, ms: 80 * MIN, finishes: 2, edges: 5, mostFinishes: 2, mostToys: 2, longest: 50 * MIN })
    expect(dayMarks(d, 50 * MIN)).toEqual(['double', 'toys', 'edges', 'best'])
    expect(days.get('2026-12-17')!.heart).toBe(true)
    expect(dayMarks(days.get('2026-12-17')!, 50 * MIN)).toEqual([])
  })

  it('shades by the user\'s own days', () => {
    const days = [10, 20, 30, 40, 50, 60, 70, 80].map(m => ({ ms: m * MIN }) as never)
    const scale = shadeScale(days)
    expect(shadeLevel(0, scale)).toBe(0)
    expect(shadeLevel(10 * MIN, scale)).toBe(1)
    expect(shadeLevel(80 * MIN, scale)).toBe(4)
    // Too few days to go by: fixed steps.
    expect(shadeScale([])).toEqual([15 * MIN, 45 * MIN, 90 * MIN])
  })
})

describe('against the rest', () => {
  it('says nothing until there are enough others', () => {
    const s = session(T)
    expect(compareSession(s, [s, session(T + 86_400_000)])).toEqual([])
  })

  it('names the longest, a first finish sooner than usual, edges and the heart peak', () => {
    const others = [1, 2, 3, 4].map(d => session(T - d * 86_400_000, {
      played: 30 * MIN,
      finishes: [{ ts: T - d * 86_400_000 + 20 * MIN, video: 'a', at: 0, played: 20 * MIN }],
      edges: [{ ts: 0, video: null, at: null }],
      heart: { min: 70, max: 110, mean: 90, n: 10 },
    }))
    const s = session(T, {
      played: 60 * MIN,
      finishes: [{ ts: T + 10 * MIN, video: 'a', at: 0, played: 10 * MIN }],
      edges: Array.from({ length: 4 }, (_, i) => ({ ts: T + i, video: null, at: null })),
      heart: { min: 70, max: 130, mean: 95, n: 10 },
    })
    expect(compareSession(s, [...others, s])).toEqual([
      'Your longest session yet.',
      '30 min longer than your usual session (30 min).',
      'The first finish came 10 min sooner than usual.',
      '4 edges, your most in one session.',
      'The heart rate peaked at 130 bpm, 20 above your usual peak.',
    ])
  })
})

describe('figures from the samples', () => {
  it('averages pace while moving, and the knob while playing', () => {
    const tr = emptyTrace(T)
    addSample(tr, sample(T + 5000, { spm: 60, knob: 1, bpm: 80 }))
    addSample(tr, sample(T + 10_000, { spm: 0, knob: 0.5, video: null, bpm: null }))
    addSample(tr, sample(T + 15_000, { spm: 90, knob: 1.5, bpm: 120 }))
    expect(traceFigures(tr)).toEqual({ meanSpm: 75, peakSpm: 90, meanKnob: 125, maxKnob: 150, minBpm: 80, meanBpm: 100, maxBpm: 120 })
    expect(traceFigures(null).meanSpm).toBeNull()
  })
})

describe('what was going on (since 2.4.9)', () => {
  const ctx = (act: string[] = [], fx: string[] = []) => ({ act, fx, mod: [], steer: [], vmode: [] })

  it('a plain session stays as it was: no new columns until something is on', () => {
    const tr = emptyTrace(T)
    addSample(tr, sample(T + 5000, { vibe: null, ctx: ctx() }))
    expect(tr.vibe).toBeUndefined()
    expect(tr.act).toBeUndefined()
    expect(Object.keys(tr).sort()).toEqual(Object.keys(emptyTrace(T)).sort())
  })

  it('keeps labels by index, the samples before filled in as nothing', () => {
    const tr = emptyTrace(T)
    addSample(tr, sample(T + 5000))
    addSample(tr, sample(T + 10_000, { vibe: 0.426, ctx: ctx(['Programme: Tease'], ['Binaural beats', 'Hypno']) }))
    addSample(tr, sample(T + 15_000, { vibe: null, ctx: ctx(['Programme: Tease']) }))
    addSample(tr, sample(T + 20_000))
    expect(tr.vibe).toEqual([null, 43, null, null])
    expect(tr.sets).toEqual([['Programme: Tease'], ['Binaural beats', 'Hypno']])
    expect(tr.act).toEqual([-1, 0, 0, -1])
    expect(tr.fx).toEqual([-1, 1, -1, -1])
    expect(tr.mod).toEqual([-1, -1, -1, -1])
    expect(contextAt(tr, 'fx', 1)).toEqual(['Binaural beats', 'Hypno'])
    expect(contextAt(tr, 'fx', 0)).toEqual([])
  })

  it('trims every column together past the cap', () => {
    const tr = emptyTrace(T)
    for (let i = 0; i <= TRACE_MAX + 2; i++)
      addSample(tr, sample(T + i * TRACE_STEP_MS, { vibe: i % 2 ? 0.5 : 0, ctx: ctx(['Video']) }))
    addRuleFired(tr, T, 'Too early')
    addSample(tr, sample(T + (TRACE_MAX + 3) * TRACE_STEP_MS, { vibe: 0.5, ctx: ctx(['Video']) }))
    for (const c of ['vibe', 'act', 'fx', 'mod', 'steer', 'vmode'] as const)
      expect(tr[c]).toHaveLength(TRACE_MAX)
    expect(tr.rules).toEqual([])
  })

  it('reads back a trace from 2.4.8, and one carried on after the update', () => {
    const old = emptyTrace(T)
    addSample(old, sample(T + 5000))
    addSample(old, sample(T + 10_000))
    const raw = JSON.parse(JSON.stringify(old))
    expect(normaliseTrace(raw)).toEqual(old)
    // Its later columns began with the update: shorter than the rest.
    const carried = normaliseTrace({ ...raw, vibe: [50], act: [0], fx: [7], sets: [['Video']], rules: [{ t: 9, name: 'Cool down' }, { t: 'x' }] })!
    expect(carried.vibe).toEqual([null, 50])
    expect(carried.act).toEqual([-1, 0])
    // An index past the lists reads as nothing.
    expect(carried.fx).toEqual([-1, -1])
    expect(carried.mod).toBeUndefined()
    expect(carried.rules).toEqual([{ t: 9, name: 'Cool down' }])
  })

  it('makes runs for the strips, and sums what was on for the figures', () => {
    const tr = emptyTrace(T)
    const acts = [['Video'], ['Video'], ['Slideshow'], ['Slideshow'], ['Slideshow'], [], ['Video']]
    acts.forEach((a, i) => addSample(tr, sample(T + (i + 1) * TRACE_STEP_MS, { vibe: i < 2 ? 0.8 : 0.2, ctx: ctx(a, i >= 2 ? ['Hypno'] : []) })))
    addRuleFired(tr, T + 12_000, 'Cool down')
    addRuleFired(tr, T + 22_000, 'Cool down')
    addRuleFired(tr, T + 23_000, 'Tease')
    expect(contextSpans(tr, 'act').map(s => [s.labels.join(), s.from, s.to])).toEqual([['Video', 5, 15], ['Slideshow', 15, 30], ['Video', 35, 40]])
    const u = traceUsage(tr)
    // Longest first; a tie keeps the order they came in.
    expect(u.act).toEqual([{ label: 'Video', sec: 15 }, { label: 'Slideshow', sec: 15 }])
    expect(u.fx).toEqual([{ label: 'Hypno', sec: 25 }])
    expect(u.rules).toEqual([{ name: 'Cool down', count: 2 }, { name: 'Tease', count: 1 }])
    expect(u.vibeMean).toBe(37)
    expect(u.vibePeak).toBe(80)
    expect(traceUsage(null).act).toEqual([])
  })
})

describe('days with finishes added by hand and notes', () => {
  it('counts the finishes, not the session, and the notes', () => {
    const h: SessionHistory = {
      since: T,
      sessions: [
        session(T, { note: 'good one' }),
        { start: T + 2 * 3600_000, end: T + 2 * 3600_000, plays: [], edges: [], finishes: [{ ts: T + 2 * 3600_000, video: '', at: 0, manual: true }], played: 0, manual: true },
      ],
    }
    expect(daySummaries(h).get('2026-12-16')).toMatchObject({ sessions: 1, finishes: 1, manual: 1, notes: 1, ms: 30 * MIN })
    // Nothing to set a session of them against the rest with.
    expect(compareSession(h.sessions[1], [...h.sessions, session(T - 86_400_000), session(T - 2 * 86_400_000), session(T - 3 * 86_400_000)])).toEqual([])
  })
})
