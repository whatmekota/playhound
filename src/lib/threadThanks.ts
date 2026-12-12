/**
 * Thanking a script's creator from a video: the thread its info links to,
 * what playhound needs from it, and where Say thanks opens it. Pure helpers;
 * the reads and the like go through composables/useThreadThanks.
 *
 * A like is the heart on the thread's first post (lib/likes), given as the
 * user from their own forum session, one click at a time. A thanks in words is
 * a reply the user writes on the forum's own page: playhound only opens the
 * thread at its end, where the forum's Reply button is.
 */

import { topicOfUrl } from './eroscripts'

export interface ThreadRef {
  id: number
  /** '' when the link had none. */
  slug: string
}

/** What a topic JSON (GET /t/{id}.json) says that Say thanks and the card use. */
export interface ThreadFacts {
  title: string | null
  slug: string | null
  /** Who started the thread: the forum's own name for the creator. */
  starter: string | null
  /** The last post's number: Say thanks opens the thread there. */
  lastPost: number | null
}

/** The thread a video's source link points to, or null when it is not an EroScripts thread. */
export function threadOfUrl(url: string | null | undefined): ThreadRef | null {
  return url ? topicOfUrl(url) : null
}

export function threadFacts(data: any): ThreadFacts {
  const last = Number(data?.highest_post_number)
  return {
    title: typeof data?.title === 'string' && data.title ? data.title : null,
    slug: typeof data?.slug === 'string' && data.slug ? data.slug : null,
    starter: data?.details?.created_by?.username ?? data?.post_stream?.posts?.[0]?.username ?? null,
    lastPost: Number.isSafeInteger(last) && last > 0 ? last : null,
  }
}

/** A thread's title as its slug spells it, until the forum says: "my-script-name" → "my script name". */
export function titleFromSlug(t: ThreadRef): string {
  return t.slug ? decodeURIComponent(t.slug).replace(/-/g, ' ') : `Thread ${t.id}`
}

/**
 * The forum path of the end of a thread, where the Reply button is: its last
 * post when known, else `/last`, which the forum takes to mean the same. A
 * wrong or missing slug is fine; the forum puts the right one in.
 */
export function threadEndPath(t: ThreadRef, lastPost: number | null = null): string {
  const slug = t.slug ? encodeURIComponent(t.slug) : 'topic'
  return `/t/${slug}/${t.id}/${lastPost ?? 'last'}`
}

/** A creator's page on the forum, for where playhound's own EroScripts browser is not there. */
export function profilePath(username: string): string {
  return `/u/${encodeURIComponent(username.trim())}`
}

/** What the user is told when the thread could not be read, by the answer's status. */
export function threadReadError(status: number, o: { signedIn: boolean, retryAfter?: number | null }): string {
  if (status === 429) {
    const s = o.retryAfter && o.retryAfter > 0 ? o.retryAfter : 60
    const wait = s >= 90 ? `${Math.ceil(s / 60)} min` : `${s} s`
    return `EroScripts asked playhound to slow down. Try again in ${wait}`
  }
  if (status === 403)
    return 'EroScripts treats you as signed out. Sign in again'
  if (status === 404)
    return o.signedIn ? 'This thread is gone, or hidden from your account' : 'Sign in to EroScripts to see this thread'
  if (status === 502 || status === 504 || status === 0)
    return 'Could not reach EroScripts'
  return `EroScripts answered ${status}`
}
