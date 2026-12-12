/**
 * Say thanks suggestions: now and then, the stats point at a script someone
 * made that clearly worked for you, and offer a like on its thread, the thread
 * itself to reply in, or the creator's other scripts. A creator on EroScripts
 * asked for it (#125): people forget to go back to the thread after trying a
 * script, and a few words there mean a lot to whoever made it.
 *
 * Calm on purpose: one at a time, on Stats (and in the player once a video has
 * ended with nothing after it, never while one plays); each one, once put away
 * or acted on, never comes back; after one is put away the next waits
 * NUDGE_GAP_MS; and only videos whose info links a thread on the forum (or,
 * for "More by", names a creator) are ever suggested. Settings → Network turns
 * them off.
 *
 * Pure: the caller hands in the stats, what the library knows about a video,
 * and what was put away before.
 */

import type { SessionHistory } from './sessionLog'
import type { ThreadRef } from './threadThanks'
import type { VideoStat } from '~/stores/statsStore'
import { formatDuration } from './time'

const DAY = 86_400_000

/** After one is put away or acted on, how long until Stats offers the next. */
export const NUDGE_GAP_MS = 3 * DAY
/** The least time between two offers in the player after a video. */
export const AFTER_VIDEO_GAP_MS = DAY
/** Ids remembered at most, newest kept. */
export const MAX_DONE = 300

/** A video counts as much watched from this much time and two plays. */
export const MIN_WATCH_MS = 20 * 60_000
/** A session's edges on one video that make it stand out. */
export const MIN_EDGES = 3
/** A favourite creator: at least this many of their videos watched, this long in all. */
export const MIN_CREATOR_VIDEOS = 2
export const MIN_CREATOR_MS = 45 * 60_000
/** "Most watched" only reaches this far down the ranking. */
const TOP_N = 5

export type NudgeKind = 'most-watched' | 'edge-record' | 'favourite-creator' | 'after-video'

/** What the library knows about a video, for suggesting it. */
export interface NudgeVideo {
  name: string
  /** As shown: the file name without its extension. */
  title: string
  thread: ThreadRef | null
  /** Who made the script, as its info says; '' when nobody does. */
  creator: string
}

export interface Nudge {
  /** Remembered once put away or acted on, so it never comes back. */
  id: string
  kind: NudgeKind
  title: string
  text: string
  /** A second line: what it offers. */
  more: string
  /** The video it is about (all but favourite-creator), with its thread. */
  video: NudgeVideo | null
  /** Whose other scripts "More by" lists; null when nobody is named. */
  creator: string | null
  /** How many of the library's videos are theirs. */
  libraryCount: number
}

export interface NudgeMemory {
  /** Put away or acted on. */
  done: string[]
  /** When one was last put away or acted on, ms. */
  closedAt: number
  /** When the player last offered one after a video, ms. */
  afterAt: number
}

export function emptyMemory(): NudgeMemory {
  return { done: [], closedAt: 0, afterAt: 0 }
}

/** Whatever storage holds, as a memory that is safe to read. */
export function normaliseMemory(raw: unknown): NudgeMemory {
  const r = raw as Partial<NudgeMemory> | null
  if (!r || typeof r !== 'object')
    return emptyMemory()
  return {
    done: Array.isArray(r.done) ? r.done.filter((d): d is string => typeof d === 'string').slice(-MAX_DONE) : [],
    closedAt: Number.isFinite(r.closedAt) ? r.closedAt! : 0,
    afterAt: Number.isFinite(r.afterAt) ? r.afterAt! : 0,
  }
}

/** The memory once `id` is put away or acted on: it never shows again, and the next one waits. */
export function putAway(m: NudgeMemory, id: string, now: number): NudgeMemory {
  return { ...m, done: [...m.done.filter(d => d !== id), id].slice(-MAX_DONE), closedAt: now }
}

/** The memory once the player has offered `id` after a video: that video is not offered there again. */
export function offeredAfter(m: NudgeMemory, id: string, now: number): NudgeMemory {
  return { ...m, done: [...m.done.filter(d => d !== id), id].slice(-MAX_DONE), afterAt: now }
}

export interface NudgeInput {
  now: number
  videos: readonly VideoStat[]
  history: SessionHistory
  /** Library videos only; null for one that has left it. */
  lookup: (videoName: string) => NudgeVideo | null
  /** Videos in the library by this creator. */
  creatorVideos: (creator: string) => number
  memory: NudgeMemory
}

const plays = (n: number) => `${n} ${n === 1 ? 'play' : 'plays'}`
const creatorKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase()
const whoMade = (v: NudgeVideo) => v.creator || 'whoever made it'

function videoNudge(input: NudgeInput, kind: NudgeKind, v: NudgeVideo, title: string, text: string, more: string): Nudge {
  return { id: `${kind}:${v.name}`, kind, title, text, more, video: v, creator: v.creator || null, libraryCount: v.creator ? input.creatorVideos(v.creator) : 0 }
}

/** One of the most watched videos (by time, two plays or more) whose thread is known. */
function mostWatched(input: NudgeInput): Nudge[] {
  const ranked = input.videos.filter(s => s.totalWatchedMs > 0).sort((a, b) => b.totalWatchedMs - a.totalWatchedMs).slice(0, TOP_N)
  const out: Nudge[] = []
  ranked.forEach((s, i) => {
    const v = s.totalWatchedMs >= MIN_WATCH_MS && s.totalPlays >= 2 ? input.lookup(s.videoName) : null
    if (!v?.thread)
      return
    out.push(videoNudge(input, 'most-watched', v, i === 0 ? 'Your most watched' : 'One of your most watched', `You have watched ${v.title} for ${formatDuration(s.totalWatchedMs)} over ${plays(s.totalPlays)}.`, `A like or a few words in its thread let ${whoMade(v)} know it was worth the work.`))
  })
  return out
}

/** The most edges one video brought in a single session, best first. */
export function edgeRecords(history: SessionHistory): { video: string, edges: number, at: number }[] {
  const best = new Map<string, { video: string, edges: number, at: number }>()
  for (const s of history.sessions) {
    const counts = new Map<string, number>()
    for (const e of s.edges) {
      if (e.video)
        counts.set(e.video, (counts.get(e.video) ?? 0) + 1)
    }
    for (const [video, edges] of counts) {
      const was = best.get(video)
      if (!was || edges >= was.edges)
        best.set(video, { video, edges, at: s.start })
    }
  }
  return [...best.values()].sort((a, b) => b.edges - a.edges || b.at - a.at)
}

/** The video that kept you on the edge most in one session, whose thread is known. */
function edgeRecord(input: NudgeInput): Nudge[] {
  const out: Nudge[] = []
  edgeRecords(input.history).slice(0, 3).forEach((r, i) => {
    const v = r.edges >= MIN_EDGES ? input.lookup(r.video) : null
    if (!v?.thread)
      return
    const most = i === 0 ? ', more than any other video' : ''
    out.push(videoNudge(input, 'edge-record', v, 'Kept you on the edge', `${v.title} brought you to the edge ${r.edges} times in one session${most}.`, 'Tell the community how it went? A few words in its thread go a long way.'))
  })
  return out
}

/** The creator whose scripts you watch most, over two videos or more. */
function favouriteCreator(input: NudgeInput): Nudge[] {
  const by = new Map<string, { name: string, ms: number, videos: number }>()
  for (const s of input.videos) {
    const v = s.totalWatchedMs > 0 ? input.lookup(s.videoName) : null
    if (!v?.creator)
      continue
    const key = creatorKey(v.creator)
    const c = by.get(key) ?? { name: v.creator, ms: 0, videos: 0 }
    c.ms += s.totalWatchedMs
    c.videos++
    by.set(key, c)
  }
  const top = [...by.entries()].sort((a, b) => b[1].ms - a[1].ms)[0]
  if (!top || top[1].videos < MIN_CREATOR_VIDEOS || top[1].ms < MIN_CREATOR_MS)
    return []
  const [key, c] = top
  return [{
    id: `favourite-creator:${key}`,
    kind: 'favourite-creator',
    title: 'Your favourite scripter',
    text: `You watch ${c.name}’s scripts more than anyone else’s: ${c.videos} videos, ${formatDuration(c.ms)} in all.`,
    more: 'Want to see what else they have made?',
    video: null,
    creator: c.name,
    libraryCount: input.creatorVideos(c.name),
  }]
}

/** Every suggestion there is to make now, in the order to offer them, leaving out the ones put away. */
export function nudgeCandidates(input: NudgeInput): Nudge[] {
  const done = new Set(input.memory.done)
  return [...mostWatched(input), ...edgeRecord(input), ...favouriteCreator(input)].filter(n => !done.has(n.id))
}

/** The one suggestion Stats shows now, or null: none due yet, or nothing worth saying. */
export function nextNudge(input: NudgeInput): Nudge | null {
  if (input.now - input.memory.closedAt < NUDGE_GAP_MS)
    return null
  return nudgeCandidates(input)[0] ?? null
}

/**
 * What the player offers once `videoName` has ended with nothing after it, or
 * null. Only for a video that worked for you (two plays, twenty minutes, or
 * two edges in this session) with a known thread, at most once a day, once
 * per video, and not one already put away on Stats.
 */
export function afterVideoNudge(input: NudgeInput & { videoName: string, sessionEdges: number }): Nudge | null {
  if (input.now - input.memory.afterAt < AFTER_VIDEO_GAP_MS)
    return null
  const v = input.lookup(input.videoName)
  if (!v?.thread)
    return null
  const done = new Set(input.memory.done)
  if (['after-video', 'most-watched', 'edge-record'].some(k => done.has(`${k}:${v.name}`)))
    return null
  const s = input.videos.find(x => x.videoName === input.videoName)
  const worked = (s && (s.totalPlays >= 2 || s.totalWatchedMs >= MIN_WATCH_MS)) || input.sessionEdges >= 2
  if (!worked)
    return null
  return videoNudge(input, 'after-video', v, 'Enjoyed it?', v.creator ? `${v.creator} made the script for ${v.title}.` : `Someone made the script for ${v.title}.`, 'A like on its thread tells them it was worth it.')
}
