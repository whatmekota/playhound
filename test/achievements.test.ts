import type { AchievementFacts } from '~/lib/achievements'
import type { SessionLog } from '~/lib/sessionLog'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useToast } from '~/composables/useToast'
import { ACHIEVEMENTS, countersSignature, dayFacts, maxToys, newlyEarned, progressOf, progressText, sessionFacts } from '~/lib/achievements'
import { readManifest } from '~/plugins/manifest'
import { cleanPluginAchievements, useAchievementStore } from '~/stores/achievementStore'

vi.mock('~/lib/idb', async (orig) => {
  const real = await orig<typeof import('~/lib/idb')>()
  const none = { get: async () => undefined, set: async () => {}, del: async () => {}, keys: async () => [], all: async () => ({}), getList: async () => undefined, setList: async () => {} }
  return { ...real, pluginDb: none, summaryDb: none, metaDb: none, handleDb: none, videoMetaDb: none }
})

function blank(): Omit<AchievementFacts, 'earned'> {
  return {
    watchMs: 0,
    plays: 0,
    videosPlayed: 0,
    mostPlays: 0,
    finishes: 0,
    videosFinished: 0,
    edges: 0,
    ...sessionFacts([]),
    maxToysInSession: 0,
    ...dayFacts([]),
    library: { videos: 0, scripted: 0, multiAxis: 0, starred: 0, tagged: 0 },
    playlists: 0,
    biggestPlaylist: 0,
    bookmarks: 0,
    patterns: 0,
    rules: 0,
    programmes: 0,
    moods: 0,
    plugins: 0,
    counters: {},
  }
}

describe('achievements', () => {
  it('has a lot of them, each with its own id, and a real icon name', () => {
    expect(ACHIEVEMENTS.length).toBeGreaterThanOrEqual(120)
    expect(new Set(ACHIEVEMENTS.map(a => a.id)).size).toBe(ACHIEVEMENTS.length)
    expect(ACHIEVEMENTS.every(a => a.icon.startsWith('i-carbon-') && a.target >= 1)).toBe(true)
  })

  it('earns nothing from nothing, and the right ones from a first evening', () => {
    expect(newlyEarned(blank(), new Set())).toEqual([])
    const f = { ...blank(), plays: 12, watchMs: 2 * 3_600_000, videosPlayed: 12, finishes: 1, edges: 3, counters: { panic: 1 } }
    const got = newlyEarned(f, new Set())
    expect(got).toEqual(expect.arrayContaining(['first-play', 'plays-10', 'hours-1', 'first-edge', 'first-finish', 'panic']))
    expect(got).not.toContain('plays-100')
  })

  it('counts achievements earned, in the same check', () => {
    const many = new Set(ACHIEVEMENTS.slice(1, 10).map(a => a.id))
    const got = newlyEarned({ ...blank(), plays: 1 }, many)
    expect(got).toContain('first-play')
    expect(got).toContain('earned-10')
  })

  it('shows progress capped at the target', () => {
    const a = ACHIEVEMENTS.find(x => x.id === 'plays-100')!
    expect(progressOf(a, { ...blank(), plays: 250, earned: 0 })).toEqual({ value: 100, done: true })
    expect(progressOf(a, { ...blank(), plays: 40, earned: 0 })).toEqual({ value: 40, done: false })
  })

  it('reads streaks, weekends and special days off the days played', () => {
    const d = dayFacts(['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-28', '2028-02-29', '2026-11-13'])
    expect(d.bestStreak).toBe(3)
    expect(d.daysActive).toBe(6)
    expect(d.specialDays).toEqual(expect.arrayContaining(['xmas', 'leap', 'friday13']))
    expect(d.weekendDays).toBeGreaterThan(0)
  })

  it('reads sessions: edges before a finish, how soon it came, hours of the day', () => {
    const start = new Date(2026, 10, 17, 3, 0).getTime()
    const s: SessionLog = {
      start,
      end: start + 40 * 60_000,
      plays: [{ video: 'a', from: start, ms: 0 }, { video: 'b', from: start + 60_000, ms: 0 }],
      edges: [1, 2, 3].map(i => ({ ts: start + i * 60_000, video: 'a', at: 0, source: i === 3 ? 'heart' : undefined })),
      finishes: [{ ts: start + 2 * 60_000 + 30_000, video: 'a', at: 0, spm: 260 }],
    }
    const f = sessionFacts([s])
    expect(f.edgesBeforeFinish).toBe(2)
    expect(f.fastestFinishMs).toBe(150_000)
    expect(f.hours[3]).toBe(2)
    expect(f.finishTopSpm).toBe(260)
    expect(f.edgeSources).toEqual({ key: 2, heart: 1 })
  })
})

describe('achievements from what the session log already holds', () => {
  const start = new Date(2026, 11, 20, 21, 0).getTime()
  const min = 60_000
  const session = (over: Partial<SessionLog> = {}): SessionLog => ({ start, end: start + 60 * min, plays: [{ video: 'a', from: start, ms: 0 }], edges: [], finishes: [], ...over })
  const earnedFrom = (sessions: SessionLog[], more: Partial<AchievementFacts> = {}) => newlyEarned({ ...blank(), ...sessionFacts(sessions), ...more }, new Set())

  it('counts notes and finishes added by hand over every session, the ones that never ran here too', () => {
    const f = sessionFacts([
      session({ note: 'A good one' }),
      session({ start: start + 100 * min, end: start + 160 * min, note: '   ', finishes: [{ ts: start + 150 * min, video: '', at: 0, manual: true }] }),
      { start: start - 500 * min, end: start - 500 * min, plays: [], edges: [], finishes: [{ ts: start - 500 * min, video: '', at: 0, manual: true }], note: 'Away', manual: true },
    ])
    expect(f.notedSessions).toBe(2)
    expect(f.manualFinishes).toBe(2)
    // Added by hand, they still earn nothing else.
    expect(f.sessions).toBe(2)
    expect(f.maxFinishesInSession).toBe(0)
    const got = earnedFrom([session({ note: 'x' }), { start, end: start, plays: [], edges: [], finishes: [{ ts: start, video: '', at: 0, manual: true }], manual: true }])
    expect(got).toEqual(expect.arrayContaining(['notes-1', 'by-hand']))
    expect(got).not.toContain('notes-25')
    expect(got).not.toContain('first-finish')
  })

  it('reads the heart rate at a finish and how late it came, leaving out the ones added by hand', () => {
    const f = sessionFacts([session({
      end: start + 200 * min,
      finishes: [
        { ts: start + 30 * min, video: 'a', at: 0, bpm: 128, peakBpm: 143, played: 25 * min },
        { ts: start + 190 * min, video: 'a', at: 0, bpm: 120, played: 130 * min },
        { ts: start + 195 * min, video: '', at: 0, manual: true, bpm: 190, played: 500 * min },
      ],
    })])
    expect(f.finishTopBpm).toBe(143)
    expect(f.latestFinishMs).toBe(130 * min)
    expect(earnedFrom([session({ finishes: [{ ts: start + min, video: 'a', at: 0, bpm: 139, played: 120 * min }] })])).not.toEqual(expect.arrayContaining(['heart-finish']))
    const got = earnedFrom([session({ finishes: [{ ts: start + min, video: 'a', at: 0, bpm: 140, played: 121 * min }] })])
    expect(got).toEqual(expect.arrayContaining(['heart-finish', 'long-game']))
  })

  it('earns "Not yet" from edges before the first finish, not from the ones after', () => {
    const edges = (ts: number[]) => ts.map(t => ({ ts: start + t * min, video: 'a', at: 0 }))
    const finishes = [{ ts: start + 10 * min, video: 'a', at: 0 }]
    expect(earnedFrom([session({ edges: edges([1, 2, 3, 4, 11, 12, 13]), finishes })])).not.toContain('denial')
    const got = earnedFrom([session({ edges: edges([1, 2, 3, 4, 5, 11]), finishes })])
    expect(got).toContain('denial')
    expect(got).not.toContain('denial-10')
    // With no finish at all there is nothing they came before.
    expect(earnedFrom([session({ edges: edges([1, 2, 3, 4, 5, 6]) })])).not.toContain('denial')
    expect(earnedFrom([session({ edges: edges([1, 2, 3, 4, 5, 6, 7, 8, 9, 9.5]), finishes })])).toContain('denial-10')
  })

  it('earns the edges a rule, a programme, the headset or the remote called', () => {
    const by = (sources: string[]) => session({ edges: sources.map((source, i) => ({ ts: start + i * min, video: 'a', at: 0, source })) })
    expect(earnedFrom([by(['rule'])])).toContain('rule-edge')
    expect(earnedFrom([by(['key', 'heart'])])).not.toEqual(expect.arrayContaining(['rule-edge', 'headset-edge']))
    expect(earnedFrom([by(['remote'])])).toContain('headset-edge')
    expect(earnedFrom([by(['headset'])])).toContain('headset-edge')
    expect(earnedFrom([by(Array.from({ length: 9 }, () => 'programme'))])).not.toContain('programme-edges-10')
    expect(earnedFrom([by(Array.from({ length: 6 }, () => 'programme')), by(Array.from({ length: 4 }, () => 'programme'))])).toContain('programme-edges-10')
  })

  it('finds the most toys connected during one session, the heart-rate monitor aside', () => {
    const link = (kind: 'intiface' | 'handy' | 'heart' | 'tcode', name: string, from: number, to: number) => ({ kind, name, from: start + from * min, to: start + to * min })
    const links = [link('tcode', 'OSR2', 0, 50), link('intiface', 'Lovense Hush', 5, 40), link('heart', 'Polar H10', 0, 60), link('handy', 'The Handy', 200, 260)]
    const sessions = [session(), session({ start: start + 190 * min, end: start + 270 * min })]
    expect(maxToys(sessions, links)).toBe(2)
    expect(maxToys(sessions, [...links, link('intiface', 'Lovense Edge', 20, 30)])).toBe(3)
    expect(maxToys(sessions, [])).toBe(0)
    // A session added by hand never ran, so nothing was connected "during" it.
    expect(maxToys([{ ...session(), manual: true }], links)).toBe(0)
    expect(newlyEarned({ ...blank(), maxToysInSession: 3 }, new Set())).toContain('toys-3')
    expect(newlyEarned({ ...blank(), maxToysInSession: 2 }, new Set())).not.toContain('toys-3')
  })

  it('earns a mood of your own', () => {
    expect(newlyEarned({ ...blank(), moods: 1 }, new Set())).toContain('own-mood')
  })
})

describe('achievements from time counted during sessions', () => {
  const earned = (counters: Record<string, number>) => newlyEarned({ ...blank(), counters }, new Set())

  it('earns the yes-or-no ones from one sample, and the hours ones from hours', () => {
    expect(earned({ 't:kerfus': 5, 't:mod': 5, 't:steer': 5, 't:kerfus-cyd': 5 })).toEqual(expect.arrayContaining(['kerfus-1', 'modifier-1', 'steer-1', 'kerfus-cyd']))
    expect(earned({ 't:kerfus': 0 })).toEqual([])
    const got = earned({ 't:kerfus': 36_000, 't:mod': 5 * 3600 - 5, 't:steer': 5 * 3600 })
    expect(got).toEqual(expect.arrayContaining(['kerfus-hours', 'steer-hours']))
    expect(got).not.toContain('modifier-hours')
    const a = ACHIEVEMENTS.find(x => x.id === 'kerfus-hours')!
    expect(progressText(a, progressOf(a, { ...blank(), counters: { 't:kerfus': 6.5 * 3600 }, earned: 0 }).value)).toBe('6.5 / 10 h')
  })

  it('counts a mood once it has run for a minute', () => {
    expect(earned({ 't:mood:balanced': 600, 't:mood:teasing': 60, 't:mood:edgy': 55 })).not.toContain('mood-3')
    expect(earned({ 't:mood:balanced': 600, 't:mood:teasing': 60, 't:mood:custom-1': 65 })).toContain('mood-3')
  })

  it('earns the counted ones: rules fired, reel clips, a backup, a finish marked earlier', () => {
    const got = earned({ 'rule-fired': 100, 'reel-clip': 1, 'backup': 1, 'finish-back': 1, 'device:coyote': 1, 'headset': 1, 'programme-playlists': 1 })
    expect(got).toEqual(expect.arrayContaining(['rules-fired-100', 'reel', 'backup', 'finish-back', 'coyote', 'headset', 'programme-playlists']))
    expect(got).not.toContain('rules-fired-1000')
    expect(got).not.toContain('reel-clips-500')
  })

  it('reads counted time to the minute, so a running session does not ask for a check with every sample', () => {
    const at = (kerfus: number, panic = 1) => countersSignature({ 't:kerfus': kerfus, panic })
    expect(at(65)).toBe(at(115))
    expect(at(115)).not.toBe(at(120))
    expect(at(65, 1)).not.toBe(at(65, 2))
    // The order they were first counted in makes no difference.
    expect(countersSignature({ 'a': 1, 't:b': 60 })).toBe(countersSignature({ 't:b': 60, 'a': 1 }))
  })
})

describe('telling the user', () => {
  const { toasts, dismiss } = useToast()
  const flush = async () => {
    await nextTick()
    await vi.advanceTimersByTimeAsync(400)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    setActivePinia(createPinia())
    for (const t of [...toasts])
      dismiss(t.id)
  })
  afterEach(() => vi.useRealTimers())

  it('shows one notice at a time, the next once the one showing has gone', async () => {
    const store = useAchievementStore()
    store.saved.seeded = true
    store.earn(['first-play', 'first-edge'])
    expect(toasts.map(t => t.message)).toEqual(['Press play'])
    // One earned meanwhile waits its turn too.
    store.earn(['first-finish'])
    expect(toasts).toHaveLength(1)
    dismiss(toasts[0].id)
    await flush()
    expect(toasts.map(t => t.message)).toEqual(['Brakes work'])
    // Left alone, it goes by itself and the last one follows.
    await vi.advanceTimersByTimeAsync(3000)
    await flush()
    expect(toasts.map(t => t.message)).toEqual(['The end'])
    await vi.advanceTimersByTimeAsync(3000)
    await flush()
    expect(toasts).toHaveLength(0)
  })

  it('makes one line of more than three waiting', async () => {
    const store = useAchievementStore()
    store.saved.seeded = true
    store.earn(['first-play', 'first-edge', 'first-finish', 'plays-10', 'hours-1'])
    expect(toasts).toHaveLength(1)
    expect(toasts[0].message).toBe('5 achievements earned')
    expect(toasts[0].detail).toBe('Press play, Brakes work, The end, Regular…')
    dismiss(toasts[0].id)
    await flush()
    expect(toasts).toHaveLength(0)
  })

  it('earns what was already there quietly, with one line', () => {
    const store = useAchievementStore()
    store.earn(['first-play', 'first-edge'])
    expect(toasts.map(t => t.message)).toEqual(['You\'ve already earned 2 achievements'])
    expect(Object.keys(store.saved.unlocked)).toHaveLength(2)
  })
})

describe('plugins\' achievements', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('keeps a declared list safe', () => {
    const out = cleanPluginAchievements([
      { id: 'first', title: 'First pull', description: 'Pull once', icon: '🎰', tier: 9 },
      { id: 'first', title: 'Again' },
      { id: 'Bad Id', title: 'x' },
      { id: 'many', title: 'Many', target: 100, hidden: true, tier: 3 },
      null,
    ])
    expect(out.map(a => a.id)).toEqual(['first', 'many'])
    expect(out[0].tier).toBe(1)
    expect(out[1]).toMatchObject({ target: 100, hidden: true, tier: 3 })
  })

  it('earns them through the plugin API, once, and on reaching a target', async () => {
    const { usePluginStore } = await import('~/stores/pluginStore')
    const { ctx, stop } = usePluginStore().contextFor(readManifest({ id: 'demo', name: 'Demo', version: '1.0.0', api: 7, permissions: [] }))
    ctx.achievements.define([{ id: 'one', title: 'One', description: 'Do it' }, { id: 'ten', title: 'Ten', description: 'Ten times', target: 10 }])
    expect(ctx.achievements.unlock('one')).toBe(true)
    expect(ctx.achievements.unlock('one')).toBe(false)
    expect(ctx.achievements.unlock('nope')).toBe(false)
    ctx.achievements.progress('ten', 4)
    expect(ctx.achievements.unlocked().ten).toBeUndefined()
    ctx.achievements.progress('ten', 10)
    expect(Object.keys(ctx.achievements.unlocked()).sort()).toEqual(['one', 'ten'])
    expect(useAchievementStore().pluginEarnedCount).toBe(2)
    stop()
  })
})
