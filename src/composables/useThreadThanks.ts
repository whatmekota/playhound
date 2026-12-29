import type { LikeState } from '~/lib/likes'
import type { ThreadRef } from '~/lib/threadThanks'
import { reactive } from 'vue'
import { esApp, FORUM_BASE, forumLikes, forumRead, forumSignedIn } from '~/composables/useForumSession'
import { markLiked } from '~/composables/useTopicFilters'
import { firstPostLike } from '~/lib/likes'
import { threadEndPath, threadFacts, threadReadError } from '~/lib/threadThanks'

/**
 * Liking a video's thread and opening it to say thanks, from anywhere in the
 * app (a video's info, the Scripts panel, Stats' suggestions).
 *
 * What a thread says is read once per run, and only when something on screen
 * asks for it while the user is signed in: one forum read through the same
 * rate-limit pause as the EroScripts view's. The like itself is one forum
 * write per click (lib/eroscripts forumWrite), never sent by itself, never in
 * bulk; its state is the same one the EroScripts view shows.
 */

export interface ThreadState {
  id: number
  slug: string
  title: string | null
  /** Who started it, as the forum names them. */
  starter: string | null
  /** The first post, which a like goes to. */
  postId: number | null
  lastPost: number | null
  status: 'idle' | 'loading' | 'ready' | 'failed'
  error: string | null
}

const threads = reactive(new Map<number, ThreadState>())
const loading = new Map<number, Promise<ThreadState>>()

/** What is known of a thread so far, without making a placeholder (safe inside a computed). */
export function threadInfo(t: ThreadRef): ThreadState | undefined {
  return threads.get(t.id)
}

/** What is known of a thread so far; a placeholder until it is read. */
export function threadState(t: ThreadRef): ThreadState {
  let s = threads.get(t.id)
  if (!s) {
    threads.set(t.id, { id: t.id, slug: t.slug, title: null, starter: null, postId: null, lastPost: null, status: 'idle', error: null })
    s = threads.get(t.id)!
  }
  return s
}

/**
 * Reads the thread (its first post's like state, title and starter) unless it
 * was read already this run; `again` reads it even so, after a failure. Only
 * signed in: signed out there is no like to show, and Free Scripts threads
 * are hidden from visitors anyway.
 */
export function loadThread(t: ThreadRef, again = false): Promise<ThreadState> {
  const s = threadState(t)
  const pending = loading.get(t.id)
  if (pending)
    return pending
  if (!forumSignedIn.value || s.status === 'ready' || (s.status === 'failed' && !again))
    return Promise.resolve(s)
  s.status = 'loading'
  s.error = null
  const p = readThread(s).finally(() => loading.delete(t.id))
  loading.set(t.id, p)
  return p
}

async function readThread(s: ThreadState): Promise<ThreadState> {
  try {
    const res = await forumRead(`/t/${s.id}.json`)
    if (!res.ok) {
      const retry = Number(res.headers.get('retry-after'))
      s.error = threadReadError(res.status, { signedIn: forumSignedIn.value, retryAfter: Number.isFinite(retry) ? retry : null })
      s.status = 'failed'
      return s
    }
    const data = await res.json()
    const facts = threadFacts(data)
    s.title = facts.title
    s.slug = facts.slug ?? s.slug
    s.starter = facts.starter
    s.lastPost = facts.lastPost
    s.postId = forumLikes.remember(firstPostLike(data))?.postId ?? null
    s.status = 'ready'
  }
  catch (e) {
    s.error = e instanceof TypeError ? 'Could not reach EroScripts' : 'Could not read the thread'
    s.status = 'failed'
  }
  return s
}

/** The like state of a thread's first post, once read (or liked from the EroScripts view). */
export function threadLike(t: ThreadRef): LikeState | undefined {
  const id = threads.get(t.id)?.postId
  return id ? forumLikes.states.get(id) : undefined
}

export type LikeOutcome
  = | { ok: true, liked: boolean }
    | { ok: false, message: string, signIn?: boolean }

/**
 * One click on a thread's like: reads the thread first when that has not
 * happened yet (its first post's id comes with it), then gives or takes back
 * the like, which the forum allows for a while after giving it.
 */
export async function likeThread(t: ThreadRef): Promise<LikeOutcome> {
  if (!forumSignedIn.value)
    return { ok: false, message: 'Sign in to EroScripts to like it from here', signIn: true }
  let s = threadState(t)
  if (!s.postId)
    s = await loadThread(t, true)
  if (!s.postId)
    return { ok: false, message: s.error ?? 'Could not find the thread’s first post' }
  const message = await forumLikes.toggleLike(s.postId)
  if (message)
    return { ok: false, message }
  const liked = !!forumLikes.states.get(s.postId)?.liked
  markLiked(t.id, liked).catch(() => {})
  return { ok: true, liked }
}

/**
 * Opens the thread at its end to reply there: in the desktop app, in a window
 * of its own forum session (signed in as in playhound); elsewhere in the
 * browser. Resolves to where it opened.
 */
export async function sayThanks(t: ThreadRef): Promise<'app' | 'browser'> {
  const s = threads.get(t.id)
  const path = threadEndPath({ id: t.id, slug: s?.slug || t.slug }, s?.lastPost ?? null)
  if (esApp?.open) {
    try {
      await esApp.open(path)
      return 'app'
    }
    catch {}
  }
  window.open(`${FORUM_BASE}${path}`, '_blank', 'noopener')
  return 'browser'
}

/** Forgets what was read (tests). */
export function resetThreads() {
  threads.clear()
  loading.clear()
}
