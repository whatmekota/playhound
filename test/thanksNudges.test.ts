import type { NudgeInput, NudgeVideo } from '~/lib/thanksNudges'
import type { VideoStat } from '~/stores/statsStore'
import { describe, expect, it } from 'vitest'
import { AFTER_VIDEO_GAP_MS, afterVideoNudge, edgeRecords, emptyMemory, MAX_DONE, nextNudge, normaliseMemory, NUDGE_GAP_MS, nudgeCandidates, offeredAfter, putAway } from '~/lib/thanksNudges'

const NOW = Date.parse('2026-12-12T20:00:00Z')
const MIN = 60_000

function stat(videoName: string, minutes: number, plays: number): VideoStat {
  return { videoName, totalPlays: plays, totalWatchedMs: minutes * MIN, finishEvents: [], lastPlayedAt: NOW - 3_600_000 }
}

/** The library: a thread for the names given one, a creator for all but "nobody". */
const LIBRARY: Record<string, NudgeVideo> = {
  'linked.mp4': { name: 'linked.mp4', title: 'linked', thread: { id: 1, slug: 'linked' }, creator: 'Scripter' },
  'other.mp4': { name: 'other.mp4', title: 'other', thread: { id: 2, slug: 'other' }, creator: 'scripter ' },
  'nothread.mp4': { name: 'nothread.mp4', title: 'nothread', thread: null, creator: 'Someone' },
  'nobody.mp4': { name: 'nobody.mp4', title: 'nobody', thread: { id: 3, slug: 'nobody' }, creator: '' },
}

function input(o: Partial<NudgeInput> = {}): NudgeInput {
  return {
    now: NOW,
    videos: [],
    history: { since: 0, sessions: [] },
    lookup: name => LIBRARY[name] ?? null,
    creatorVideos: name => (name.trim().toLowerCase() === 'scripter' ? 2 : 1),
    memory: emptyMemory(),
    ...o,
  }
}

function session(start: number, edges: (string | null)[]) {
  return { start, end: start + 3_600_000, plays: [], finishes: [], edges: edges.map((video, i) => ({ ts: start + i * 1000, video, at: 10 })) }
}

describe('say thanks suggestions', () => {
  it('suggests a much watched video only when its thread is known', () => {
    const n = nextNudge(input({ videos: [stat('nothread.mp4', 300, 9), stat('linked.mp4', 90, 3)] }))
    expect(n).toMatchObject({ id: 'most-watched:linked.mp4', kind: 'most-watched', title: 'One of your most watched', creator: 'Scripter', libraryCount: 2 })
    expect(n!.text).toBe('You have watched linked for 1h 30m over 3 plays.')
    expect(n!.video!.thread).toEqual({ id: 1, slug: 'linked' })
  })

  it('needs real use: twenty minutes and two plays', () => {
    expect(nextNudge(input({ videos: [stat('linked.mp4', 19, 5)] }))).toBeNull()
    expect(nextNudge(input({ videos: [stat('linked.mp4', 120, 1)] }))).toBeNull()
  })

  it('never suggests a video that has left the library', () => {
    expect(nextNudge(input({ videos: [stat('gone.mp4', 500, 10)] }))).toBeNull()
  })

  it('finds the most edges one video brought in a single session', () => {
    const history = { since: 0, sessions: [session(NOW - 86_400_000, ['linked.mp4', 'linked.mp4', 'other.mp4']), session(NOW - 7_200_000, ['other.mp4', 'other.mp4', 'other.mp4', 'other.mp4', null])] }
    expect(edgeRecords(history)[0]).toMatchObject({ video: 'other.mp4', edges: 4 })
    const n = nudgeCandidates(input({ history })).find(x => x.kind === 'edge-record')
    expect(n).toMatchObject({ id: 'edge-record:other.mp4', title: 'Kept you on the edge' })
    expect(n!.text).toBe('other brought you to the edge 4 times in one session, more than any other video.')
  })

  it('names the favourite creator over two videos, however their name is spelled', () => {
    const n = nudgeCandidates(input({ videos: [stat('linked.mp4', 30, 1), stat('other.mp4', 30, 1), stat('nothread.mp4', 50, 1)] })).find(x => x.kind === 'favourite-creator')
    expect(n).toMatchObject({ id: 'favourite-creator:scripter', creator: 'Scripter', video: null, libraryCount: 2 })
    expect(n!.text).toContain('2 videos, 1h 0m in all')
  })

  it('a suggestion put away never comes back, and the next one waits', () => {
    const videos = [stat('linked.mp4', 90, 3), stat('other.mp4', 60, 2)]
    const first = nextNudge(input({ videos }))!
    const memory = putAway(emptyMemory(), first.id, NOW)
    expect(nextNudge(input({ videos, memory }))).toBeNull()
    const later = nextNudge(input({ videos, memory, now: NOW + NUDGE_GAP_MS }))
    expect(later?.id).toBe('most-watched:other.mp4')
  })

  it('remembers a bounded number of them, and reads whatever storage holds', () => {
    let m = emptyMemory()
    for (let i = 0; i < MAX_DONE + 20; i++)
      m = putAway(m, `x:${i}`, NOW)
    expect(m.done).toHaveLength(MAX_DONE)
    expect(m.done.at(-1)).toBe(`x:${MAX_DONE + 19}`)
    expect(normaliseMemory('nonsense')).toEqual(emptyMemory())
    expect(normaliseMemory({ done: ['a', 3], closedAt: 'x', afterAt: 5 })).toEqual({ done: ['a'], closedAt: 0, afterAt: 5 })
  })
})

describe('after a video ends', () => {
  const videos = [stat('linked.mp4', 25, 2), stat('nobody.mp4', 5, 1)]

  it('offers a video that worked for you, with its thread', () => {
    const n = afterVideoNudge({ ...input({ videos }), videoName: 'linked.mp4', sessionEdges: 0 })
    expect(n).toMatchObject({ id: 'after-video:linked.mp4', title: 'Enjoyed it?' })
    expect(n!.text).toBe('Scripter made the script for linked.')
  })

  it('stays quiet for a first quick watch, unless it brought edges', () => {
    expect(afterVideoNudge({ ...input({ videos }), videoName: 'nobody.mp4', sessionEdges: 0 })).toBeNull()
    expect(afterVideoNudge({ ...input({ videos }), videoName: 'nobody.mp4', sessionEdges: 2 })?.text).toBe('Someone made the script for nobody.')
  })

  it('at most once a day, once per video, and not one put away on Stats', () => {
    const memory = offeredAfter(emptyMemory(), 'after-video:other.mp4', NOW)
    expect(afterVideoNudge({ ...input({ videos, memory }), videoName: 'linked.mp4', sessionEdges: 0 })).toBeNull()
    const tomorrow = NOW + AFTER_VIDEO_GAP_MS
    expect(afterVideoNudge({ ...input({ videos, memory, now: tomorrow }), videoName: 'linked.mp4', sessionEdges: 0 })).not.toBeNull()
    const again = offeredAfter(memory, 'after-video:linked.mp4', tomorrow)
    expect(afterVideoNudge({ ...input({ videos, memory: again, now: tomorrow + 2 * AFTER_VIDEO_GAP_MS }), videoName: 'linked.mp4', sessionEdges: 0 })).toBeNull()
    const awayOnStats = putAway(emptyMemory(), 'most-watched:linked.mp4', 0)
    expect(afterVideoNudge({ ...input({ videos, memory: awayOnStats }), videoName: 'linked.mp4', sessionEdges: 0 })).toBeNull()
  })

  it('never for a video without a thread', () => {
    expect(afterVideoNudge({ ...input({ videos: [stat('nothread.mp4', 200, 5)] }), videoName: 'nothread.mp4', sessionEdges: 3 })).toBeNull()
  })
})
