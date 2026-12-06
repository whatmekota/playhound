/**
 * The EroScripts forum (Discourse) as the EroScripts view reads it: the paths
 * it asks for and what it takes out of the answers. The one thing here that
 * writes is forumWrite() (likes and bookmarks, one per user action).
 *
 * Checked against the live forum: topic lists take `tags[]` (with
 * `match_all_tags=true` for all of them) and, for Top, `period`; search pages
 * from 1 and says `more_full_page_results` while there is more; tag search is
 * `/tags/filter/search.json`. Free Scripts itself only answers a signed-in
 * member; search and tag search answer anyone.
 */

import { isAllowedWrite } from '../../server/forumWrite.mjs'

export interface ForumTag { id: number, name: string, slug: string }

export type ListSort = 'latest' | 'top' | 'hot'
/** The periods Top offers here (the forum has `quarterly` too). */
export type TopPeriod = 'daily' | 'weekly' | 'monthly' | 'yearly' | 'all'
export type SearchOrder = 'relevance' | 'newest' | 'likes' | 'views'

/** `tags[]`, encoded: some native HTTP clients refuse bare brackets in a query. */
const TAGS_PARAM = 'tags%5B%5D'

/** A page of a topic list, by tags (all of them must match) and, for Top, a period. Pages count from 0. */
export function topicListPath(base: string, o: { sort: ListSort, tags?: readonly string[], period?: TopPeriod, page?: number }): string {
  const params: string[] = []
  if (o.sort === 'top' && o.period)
    params.push(`period=${o.period}`)
  for (const t of o.tags ?? [])
    params.push(`${TAGS_PARAM}=${encodeURIComponent(t)}`)
  if ((o.tags?.length ?? 0) > 1)
    params.push('match_all_tags=true')
  if (o.page)
    params.push(`page=${o.page}`)
  return `${base}/${o.sort}.json${params.length ? `?${params.join('&')}` : ''}`
}

/** Whether a topic list answer has another page after it. */
export function listHasMore(data: any): boolean {
  return !!data?.topic_list?.more_topics_url && (data.topic_list.topics?.length ?? 0) > 0
}

const ORDER: Record<SearchOrder, string | null> = {
  relevance: null,
  // `latest` would order by the newest post, replies included.
  newest: 'latest_topic',
  likes: 'likes',
  views: 'views',
}

/**
 * What to search for, in the forum's own search syntax: the words, then the
 * filters. A creator's posts are the topics they started (`in:first`), not
 * every reply they wrote.
 */
export function searchQuery(o: { text?: string, tags?: readonly string[], creator?: string | null, order?: SearchOrder }): string {
  const parts = [o.text?.trim().replace(/\s+/g, ' ') ?? '']
  if (o.creator)
    parts.push(`@${o.creator}`, 'in:first')
  if (o.tags?.length)
    parts.push(`tags:${o.tags.join('+')}`)
  const order = ORDER[o.order ?? 'relevance']
  if (order)
    parts.push(`order:${order}`)
  return parts.filter(Boolean).join(' ')
}

/** A page of search results from the scripts categories. Pages count from 1. */
export function searchPath(q: string, page = 1): string {
  return `/search.json?q=${encodeURIComponent(q)}&category=scripts${page > 1 ? `&page=${page}` : ''}`
}

/** Whether a search answer has another page after it. */
export function searchHasMore(data: any): boolean {
  return !!data?.grouped_search_result?.more_full_page_results
}

/** The forum's tag search: every tag, not only the top ones a list carries. */
export function tagSearchPath(term: string, limit = 20): string {
  return `/tags/filter/search.json?q=${encodeURIComponent(term.trim())}&limit=${limit}`
}

/** Tags from a tag search answer. */
export function foundTags(data: any): ForumTag[] {
  return (Array.isArray(data?.results) ? data.results : [])
    .filter((r: any) => typeof r?.name === 'string' && r.name)
    .map((r: any) => ({ id: typeof r.id === 'number' ? r.id : -1, name: r.name, slug: r.slug || r.name }))
}

/**
 * Tags in the order to offer them for what was typed: the exact name, then
 * names starting with it, then a word in them starting with it, then the
 * rest (the forum ranks by use, and counts only public topics, so a script
 * tag can come last). Repeats and the tags already picked are left out.
 */
export function rankTags<T extends { name: string }>(tags: readonly T[], typed: string, exclude: readonly string[] = []): T[] {
  const q = typed.trim().toLowerCase()
  const skip = new Set(exclude.map(n => n.toLowerCase()))
  const seen = new Set<string>()
  const rank = (name: string) => (name === q ? 0 : name.startsWith(q) ? 1 : name.split(/[-_\s]/).some(w => w.startsWith(q)) ? 2 : 3)
  return tags
    .filter((t) => {
      const n = t.name.toLowerCase()
      if (skip.has(n) || seen.has(n))
        return false
      seen.add(n)
      return true
    })
    .map((t, i) => ({ t, i, r: rank(t.name.toLowerCase()) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(x => x.t)
}

interface Poster { description?: string, user_id?: number, user?: { username?: string } }

/**
 * Who started a topic: the poster marked Original Poster (the first one,
 * failing that). Topic lists name them by id, with the users alongside;
 * suggested topics carry the user inline.
 */
export function originalPoster(topic: { posters?: Poster[] | null }, users: readonly { id: number, username: string }[] = []): string | null {
  const posters = topic.posters ?? []
  const op = posters.find(p => /original poster/i.test(p.description ?? '')) ?? posters[0]
  if (!op)
    return null
  return op.user?.username ?? users.find(u => u.id === op.user_id)?.username ?? null
}

/** Who started each topic a search found. Only a hit on a topic's first post says; a reply's author may be anyone. */
export function searchStarters(posts: unknown): Map<number, string> {
  const out = new Map<number, string>()
  for (const p of Array.isArray(posts) ? posts : []) {
    if (p?.post_number === 1 && typeof p.username === 'string' && typeof p.topic_id === 'number')
      out.set(p.topic_id, p.username)
  }
  return out
}

/** Pages put together: a topic already listed is not listed again (the forum's lists move as people post). */
export function mergeById<T extends { id: number }>(have: readonly T[], more: readonly T[]): T[] {
  const ids = new Set(have.map(t => t.id))
  return [...have, ...more.filter(t => !ids.has(t.id) && ids.add(t.id))]
}

/** The topics the forum offers with a post: related ones first, then suggested ones; never the post itself, nor twice. */
export function similarTopics(data: any, selfId: number): any[] {
  const all = [...(Array.isArray(data?.related_topics) ? data.related_topics : []), ...(Array.isArray(data?.suggested_topics) ? data.suggested_topics : [])]
  return mergeById([], all.filter(t => typeof t?.id === 'number' && t.id !== selfId && t.title))
}

/** A forum bookmark, as the lists draw a topic. The forum does not say when the topic was posted, so that waits until it is opened. */
export interface BookmarkTopic {
  id: number
  slug: string
  title: string
  tags: string[]
  category_id: number
  created_at: string
  image_url: null
  views: null
  like_count: null
  creator: string | null
  /** The forum's id for the bookmark, which deleting it needs; a Topic bookmark is preferred over one on a reply. */
  bookmarkId: number | null
  /** When it was bookmarked (ISO), or ''. */
  bookmarkedAt: string
}

/**
 * The topics of a page of someone's forum bookmarks (`/u/<name>/bookmarks.json`),
 * one per topic, in the forum's order. A bookmark on a reply says who wrote
 * the reply, so the starter is only taken from one on the topic or its first post.
 */
export function bookmarkTopics(data: any): BookmarkTopic[] {
  const list = data?.user_bookmark_list?.bookmarks ?? data?.bookmarks
  const byId = new Map<number, BookmarkTopic>()
  const own = new Set<number>()
  for (const b of Array.isArray(list) ? list : []) {
    const id = typeof b?.topic_id === 'number' ? b.topic_id : b?.bookmarkable_type === 'Topic' ? b.bookmarkable_id : null
    if (typeof id !== 'number' || !b.title)
      continue
    const firstPost = b.bookmarkable_type === 'Topic' || b.linked_post_number === 1
    const topic: BookmarkTopic = {
      id,
      slug: typeof b.slug === 'string' && b.slug ? b.slug : 'topic',
      title: String(b.title),
      tags: (Array.isArray(b.tags) ? b.tags : []).map((t: any) => (typeof t === 'string' ? t : t?.name)).filter(Boolean),
      category_id: typeof b.category_id === 'number' ? b.category_id : 0,
      created_at: '',
      image_url: null,
      views: null,
      like_count: null,
      creator: firstPost ? (b.user?.username ?? null) : null,
      bookmarkId: typeof b.id === 'number' ? b.id : null,
      bookmarkedAt: typeof b.created_at === 'string' ? b.created_at : '',
    }
    const kept = byId.get(id)
    if (!kept) {
      byId.set(id, topic)
    }
    else {
      // The topic's own bookmark is the one a star mirrors, so it wins over one on a reply.
      if (b.bookmarkable_type === 'Topic' && !own.has(id) && topic.bookmarkId !== null)
        Object.assign(kept, { bookmarkId: topic.bookmarkId, bookmarkedAt: topic.bookmarkedAt })
      kept.creator ??= topic.creator
    }
    if (b.bookmarkable_type === 'Topic')
      own.add(id)
  }
  return [...byId.values()]
}

/** Whether a topic was posted after `since` (ms). Never without a time to compare: a first visit has nothing new. */
export function isNewSince(createdAt: string | null | undefined, since: number | null): boolean {
  if (!since || !createdAt)
    return false
  const at = Date.parse(createdAt)
  return Number.isFinite(at) && at > since
}

// ─── Reads ───────────────────────────────────────────────────────────────────

/** The forum read budget, in one place. */
export const FORUM_READ_BUDGET = {
  /** The least time between two reads of one click's batch (streamable check, older topics, authors). */
  gapMs: 1500,
  /** The most topics one streamable check looks at. */
  streamCheckMax: 60,
  /** The most list pages one "Load older topics" click reads. */
  indexPagesMax: 5,
  /** The most pages of 50 an author pick reads. */
  authorPages: 10,
  /** After a 429 no forum read goes out: a minute, doubling up to an hour; a longer Retry-After wins. */
  pause: { firstMs: 60_000, maxMs: 3_600_000 },
}
export const FORUM_READ_GAP_MS = FORUM_READ_BUDGET.gapMs
export const STREAM_CHECK_MAX = FORUM_READ_BUDGET.streamCheckMax
export const INDEX_PAGES_MAX = FORUM_READ_BUDGET.indexPagesMax

// ─── Writes ──────────────────────────────────────────────────────────────────

/** The write budget, in one place: the least time between two writes to the forum. */
export const FORUM_WRITE_GAP_MS = 1500

/** A request in whichever transport is in use (the local proxy, or the Android app's own). */
export type ForumSend = (method: string, path: string, init: { headers: Record<string, string>, body?: string }) => Promise<Response>

export type ForumWriteErrorKind = 'blocked' | 'signed-out' | 'rate-limited' | 'refused' | 'failed'

export class ForumWriteError extends Error {
  constructor(
    readonly kind: ForumWriteErrorKind,
    readonly status: number,
    message: string,
    /** Seconds until the forum (or the budget) allows another write. */
    readonly retryAfter: number | null = null,
  ) {
    super(message)
    this.name = 'ForumWriteError'
  }
}

let lastWriteAt = 0
let blockedUntil = 0

export function resetForumWriteBudget() {
  lastWriteAt = 0
  blockedUntil = 0
}

/** The name=value pairs a response set: the proxy's X-ES-Set-Cookie, or the app's setCookies. */
function cookiesSet(res: Response): string {
  const fromProxy = res.headers.get('x-es-set-cookie')
  if (fromProxy)
    return fromProxy
  return ((res as { setCookies?: string[] }).setCookies ?? []).map(c => c.split(';')[0]).join('; ')
}

/** `cookie` with the pairs of `fresh` on top: a cookie the forum just rotated replaces the old value of the same name. */
function mergeCookies(cookie: string, fresh: string): string {
  const pairs = new Map<string, string>()
  for (const pair of `${cookie}; ${fresh}`.split(';')) {
    const at = pair.indexOf('=')
    if (at > 0)
      pairs.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim())
  }
  return [...pairs].map(([name, value]) => `${name}=${value}`).join('; ')
}

async function failure(res: Response): Promise<ForumWriteError> {
  // A write answered with a redirect (the session was lost) is never followed, so it arrives as a redirect or as status 0.
  if (res.type === 'opaqueredirect' || res.status === 0 || (res.status >= 300 && res.status < 400))
    return new ForumWriteError('signed-out', res.status, 'EroScripts redirected this write: you are probably signed out')
  const data = await res.json().catch(() => null)
  const said = Array.isArray(data?.errors) ? data.errors.join(' ') : (typeof data?.error === 'string' ? data.error : '')
  if (res.status === 403)
    return new ForumWriteError('signed-out', 403, 'EroScripts says you are signed out or not allowed to do this')
  if (res.status === 429) {
    const header = Number(res.headers.get('retry-after'))
    const wait = header > 0 ? header : Number(data?.extras?.wait_seconds)
    const retryAfter = wait > 0 ? Math.ceil(wait) : 60
    blockedUntil = Date.now() + retryAfter * 1000
    return new ForumWriteError('rate-limited', 429, `EroScripts is rate limiting you; try again in ${retryAfter}s`, retryAfter)
  }
  if (res.status === 422)
    return new ForumWriteError('refused', 422, said || 'EroScripts refused this')
  return new ForumWriteError('failed', res.status, said || `EroScripts answered ${res.status}`)
}

/**
 * One forum write for one user action: a CSRF token (GET /session/csrf.json),
 * then the write itself, never retried. Only the allow-listed likes and
 * bookmarks go out; writes are spaced by FORUM_WRITE_GAP_MS and stop for as
 * long as a 429 says. `cookie` is a pasted _t cookie; leave it out when the app
 * has its own session. Resolves to the forum's JSON, or null for an empty answer.
 */
export async function forumWrite(
  send: ForumSend,
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: Record<string, string | number | boolean>,
  cookie = '',
): Promise<any> {
  if (!isAllowedWrite(method, path))
    throw new ForumWriteError('blocked', 0, `${method} ${path} is not a write playhound makes`)
  const now = Date.now()
  if (now < blockedUntil)
    throw new ForumWriteError('rate-limited', 429, 'EroScripts is still rate limiting you', Math.ceil((blockedUntil - now) / 1000))
  if (now - lastWriteAt < FORUM_WRITE_GAP_MS)
    throw new ForumWriteError('rate-limited', 0, 'Slow down a little', Math.ceil((lastWriteAt + FORUM_WRITE_GAP_MS - now) / 1000))
  lastWriteAt = now

  const cookieHeader = (c: string): Record<string, string> => (c ? { 'X-ES-Cookie': c } : {})
  const tokenRes = await send('GET', '/session/csrf.json', { headers: { Accept: 'application/json', ...cookieHeader(cookie) } })
  if (!tokenRes.ok)
    throw await failure(tokenRes)
  const token = (await tokenRes.json().catch(() => null))?.csrf
  if (typeof token !== 'string' || !token)
    throw new ForumWriteError('failed', tokenRes.status, 'EroScripts gave no CSRF token')
  const session = cookiesSet(tokenRes)

  const res = await send(method, path, {
    headers: {
      'Accept': 'application/json',
      'X-CSRF-Token': token,
      'X-Requested-With': 'XMLHttpRequest',
      ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' } : {}),
      ...cookieHeader(cookie && session ? mergeCookies(cookie, session) : cookie),
    },
    body: body ? new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)])).toString() : undefined,
  })
  if (!res.ok)
    throw await failure(res)
  const text = await res.text()
  if (!text)
    return null
  try {
    return JSON.parse(text)
  }
  catch {
    throw new ForumWriteError('failed', res.status, 'EroScripts sent an unexpected answer')
  }
}

// ─── Links ───────────────────────────────────────────────────────────────────

/**
 * The post an EroScripts link points to: `/t/slug/123`, `/t/slug/123/4` (a
 * reply in it) or `/t/123`, on the forum's own address. Null for anything else.
 */
export function topicOfUrl(url: string): { id: number, slug: string } | null {
  let u: URL
  try {
    u = new URL(url.trim())
  }
  catch {
    return null
  }
  if (!/^(?:www\.)?discuss\.eroscripts\.com$/i.test(u.hostname))
    return null
  const m = u.pathname.match(/^\/t\/(?:([^/]+)\/)?(\d+)(?:\/\d+)?\/?$/)
  if (!m)
    return null
  const id = Number(m[2])
  return Number.isSafeInteger(id) && id > 0 ? { id, slug: m[1] ? decodeURIComponent(m[1]) : '' } : null
}
