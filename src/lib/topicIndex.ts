import { originalPoster } from './eroscripts'
import { topicDb } from './idb'
import { classifyPost, classifyTitle } from './scriptProps'
import { detectStreamHost, firstStreamHost } from './streamHosts'

/**
 * What the EroScripts lists the user has already opened showed.
 * Kept locally so filters, hiding and "new" markers can work on it. Filled from list JSON the view loaded anyway: no request is made for it.
 */
export interface TopicRecord {
  id: number
  slug: string
  title: string
  tags: string[]
  /** The forum's category id. */
  category: number
  creator: string | null
  /** ISO times as the forum gave them; '' when the source did not say (a bookmark). */
  created: string
  lastPosted: string
  likeCount: number | null
  views: number | null
  image: string | null
  /** When the user first opened it (ms), null while unseen. The user's own mark; a list never overwrites it. */
  seenAt: number | null
  /** Hidden by hand. The user's own mark; a list never overwrites it. */
  hidden: boolean
  /** The title, tags and last post as they were when the user last opened it, to tell what changed since (wishlistView.ts). The user's own mark; a list never overwrites it. */
  lastSeen?: { title: string, tags: string[], lastPosted: string }
  /** Set in memory by the filters when the topic is on the wishlist; never stored. */
  wishlisted?: boolean
  /** What the classifier made of it: axes, format and duration, each with its confidence (see scriptProps.ts). */
  props: Record<string, unknown>
  /** Laid on by the view from the downloaded marks (see downloaded.ts) before filtering; never stored. */
  downloaded?: boolean
  /** The first post's id (a list's topic_post_id): what the streamable check reads (streamCheck.ts). Absent when no list said. */
  firstPostId?: number
  /** Whether the user liked it, as the forum's lists say to someone signed in, or as the app saw it liked. Absent when nothing said. */
  liked?: boolean
}

/** Where records live: IndexedDB in the app, a Map in tests. */
export interface TopicStore {
  getMany: (ids: readonly number[]) => Promise<(TopicRecord | undefined)[]>
  putMany: (records: readonly TopicRecord[]) => Promise<void>
  all: () => Promise<TopicRecord[]>
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

const PROPS = ['axes', 'format', 'duration'] as const
const confidence = (v: unknown) => (typeof (v as any)?.confidence === 'number' ? (v as any).confidence : -1)

/** Per property, the answer with the higher confidence; on a tie `fresh` wins. A title edited to a weaker answer keeps the old one. */
function mergeProps(old: Record<string, unknown>, fresh: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...old }
  for (const k of PROPS) {
    if (confidence(fresh[k]) >= confidence(old[k]))
      out[k] = fresh[k]
  }
  return out
}

const tagsOf = (t: any): string[] => (Array.isArray(t.tags) ? t.tags : []).map((x: any) => (typeof x === 'string' ? x : x?.name)).filter(Boolean)

/**
 * Whether the user liked a listed topic's first post. Signed out, the forum says "not liked" of every
 * post, so a no only counts when it knows the reader (`liked`, of the whole thread, is then not null).
 */
function likedOf(t: any): boolean | undefined {
  if (t.topic_post_liked === true)
    return true
  return typeof t.liked === 'boolean' ? t.topic_post_liked ?? t.liked : undefined
}

/**
 * A topic from a forum list (latest/top/category, search or a bookmark), as a
 * record. `creator` may already be on it (the view adds it); else the poster is
 * looked up in `users`. Null for anything that is not a titled topic.
 */
export function topicRecord(t: any, users: readonly { id: number, username: string }[] = []): TopicRecord | null {
  if (typeof t?.id !== 'number' || !t.title)
    return null
  return {
    id: t.id,
    slug: str(t.slug) || 'topic',
    title: String(t.title),
    tags: tagsOf(t),
    category: num(t.category_id) ?? 0,
    creator: typeof t.creator === 'string' ? t.creator : originalPoster(t, users),
    created: str(t.created_at),
    lastPosted: str(t.last_posted_at),
    likeCount: num(t.like_count),
    views: num(t.views),
    image: typeof t.image_url === 'string' ? t.image_url : null,
    seenAt: null,
    hidden: false,
    ...(num(t.topic_post_id) !== null && { firstPostId: num(t.topic_post_id)! }),
    ...(likedOf(t) !== undefined && { liked: likedOf(t) }),
    // The forum list carries a category id, not its name, so the classifier gets the title and tags only.
    props: { ...classifyTitle({ title: String(t.title), tags: tagsOf(t), category: '' }) },
  }
}

/** A fresh record laid over the stored one: the user's own fields stay, and a source that knows less (a bookmark) does not blank what a list said. */
export function mergeRecord(old: TopicRecord | undefined, fresh: TopicRecord): TopicRecord {
  if (!old)
    return fresh
  return {
    ...fresh,
    creator: fresh.creator ?? old.creator,
    created: fresh.created || old.created,
    lastPosted: fresh.lastPosted || old.lastPosted,
    likeCount: fresh.likeCount ?? old.likeCount,
    views: fresh.views ?? old.views,
    image: fresh.image ?? old.image,
    seenAt: old.seenAt,
    hidden: old.hidden,
    ...((fresh.firstPostId ?? old.firstPostId) !== undefined && { firstPostId: fresh.firstPostId ?? old.firstPostId }),
    ...((fresh.liked ?? old.liked) !== undefined && { liked: fresh.liked ?? old.liked }),
    ...(old.lastSeen && { lastSeen: old.lastSeen }),
    props: mergeProps(old.props, fresh.props),
  }
}

const queues = new WeakMap<TopicStore, Promise<unknown>>()

/** Writes read the stored record, merge and write it back. One at a time per store, so none lays what it read earlier over another's change. */
function inTurn<T>(store: TopicStore, job: () => Promise<T>): Promise<T> {
  const run = (queues.get(store) ?? Promise.resolve()).then(job)
  queues.set(store, run.catch(() => {}))
  return run
}

/** Put the topics of a list the user loaded into the index. No request, and nothing here can fail a list: the caller may ignore the promise. */
export async function indexTopics(topics: readonly any[], users: readonly { id: number, username: string }[] = [], store: TopicStore = topicDb): Promise<void> {
  const fresh = topics.map(t => topicRecord(t, users)).filter((r): r is TopicRecord => !!r)
  if (!fresh.length)
    return
  await inTurn(store, async () => {
    const old = await store.getMany(fresh.map(r => r.id))
    await store.putMany(fresh.map((r, i) => mergeRecord(old[i], r)))
  })
}

/** Change the user's own fields on one topic, adding it to the index when a list has not already. */
async function touch(topic: any, patch: (r: TopicRecord) => Partial<TopicRecord>, store: TopicStore): Promise<void> {
  const fresh = topicRecord(topic)
  if (!fresh)
    return
  await inTurn(store, async () => {
    const [old] = await store.getMany([fresh.id])
    const merged = mergeRecord(old, fresh)
    await store.putMany([{ ...merged, ...patch(merged) }])
  })
}

/** The user opened it. Only the first time sets `seenAt`; every open takes a new `lastSeen`, which clears "updated". */
export function markSeen(topic: any, store: TopicStore = topicDb, now = Date.now()) {
  return touch(topic, r => ({ seenAt: r.seenAt ?? now, lastSeen: { title: r.title, tags: r.tags, lastPosted: r.lastPosted } }), store)
}

/** The user's like on a topic the index holds, given or taken back; one it does not hold is left for a list to bring. */
export async function noteLiked(id: number, liked: boolean, store: TopicStore = topicDb): Promise<void> {
  await inTurn(store, async () => {
    const [old] = await store.getMany([id])
    if (old && old.liked !== liked)
      await store.putMany([{ ...old, liked }])
  })
}

/** Hide a topic by hand, or show it again. Nothing is deleted. */
export function setHidden(topic: any, hidden: boolean, store: TopicStore = topicDb) {
  return touch(topic, () => ({ hidden }), store)
}

/**
 * A first post the view already has: what its text says (a "Length:" line) adds to what the title said.
 * With `hrefs` (the post's links) it also records whether one is streamable: props.streamable is
 * { value: 'yes', host } or { value: 'no' }, absent until a post was opened. No request.
 */
export function indexPost(topic: any, text: string, store: TopicStore = topicDb, hrefs?: Iterable<string>) {
  const list = hrefs ? [...new Set(hrefs)] : null
  const host = list ? firstStreamHost(list) : undefined
  // How many video links: a post with several is one of the "Several videos" filter's (a folder counts once opened: noteVideoCount).
  const links = list ? list.filter(h => detectStreamHost(h)).length : 0
  return touch(topic, r => ({
    props: {
      ...mergeProps(r.props, classifyPost(text) as unknown as Record<string, unknown>),
      ...(list ? { streamable: host ? { value: 'yes', host: host.id, links } : { value: 'no', links: 0 } } : {}),
    },
  }), store)
}

/**
 * How many videos an opened post brings, once its links resolved (a folder is all its videos, replies' links
 * included): what the "Several videos" filter goes by from then on. Unchanged counts are not written again.
 */
/**
 * How many videos the open post's links hold, once some are known and none is being asked: the "Several videos"
 * filter goes by it. The same video posted again in a reply (a new upload of a dead one) counts once.
 */
export function postVideoCount(links: { state: string, items: { title: string }[], title?: string, originalUrl: string }[]): number | null {
  if (!links.length || links.some(v => v.state === 'resolving'))
    return null
  const ready = links.filter(v => v.state === 'ready')
  if (!ready.length)
    return null
  const seen = new Set<string>()
  for (const v of ready) {
    for (const it of v.items)
      seen.add((it.title || v.title || v.originalUrl).toLowerCase().replace(/\.[a-z\d]{2,4}$/, '').replace(/[^a-z\d]+/g, ' ').trim())
  }
  return seen.size
}

export function noteVideoCount(topic: any, count: number, store: TopicStore = topicDb) {
  return touch(topic, r => ((r.props.videoCount as { value?: unknown } | undefined)?.value === count ? {} : { props: { ...r.props, videoCount: { value: count } } }), store)
}

/** A record as the lists draw a topic (the forum's own field names). */
export function topicFromRecord(r: TopicRecord) {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    tags: r.tags,
    category_id: r.category,
    creator: r.creator,
    created_at: r.created,
    like_count: r.likeCount,
    views: r.views,
    image_url: r.image,
    ...(r.firstPostId !== undefined && { topic_post_id: r.firstPostId }),
  }
}
