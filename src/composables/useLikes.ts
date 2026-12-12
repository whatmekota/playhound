import type { ForumSend } from '~/lib/eroscripts'
import type { LikeState } from '~/lib/likes'
import { reactive } from 'vue'
import { forumWrite, ForumWriteError } from '~/lib/eroscripts'
import { likeBlocked, likeFromAnswer, optimisticLike, toggleBlocked, toggleLikePath } from '~/lib/likes'

export interface LikesDeps {
  /** The transport the view already uses for the forum (the proxy, or the Android app's own). */
  send: ForumSend
  /** The pasted _t cookie to send; '' when the app has its own session. */
  cookie: () => string
  signedIn: () => boolean
}

/** What the user is told when a like did not go through. */
function said(e: unknown, signedIn: boolean): string {
  // fetch's own failure: nothing answered (no network, or the forum proxy is not running).
  if (e instanceof TypeError)
    return 'Could not reach EroScripts, so the like did not go through'
  if (!(e instanceof ForumWriteError))
    return e instanceof Error ? e.message : 'The like did not go through'
  // Only the forum's own 429 says "rate limiting"; the local pacing refusal has its own message.
  if (e.kind === 'rate-limited' && e.status === 429)
    return e.retryAfter ? `EroScripts is rate limiting likes; try again in ${e.retryAfter}s` : e.message
  // A 403 also answers a like on your own post, so a signed-in user is told both causes.
  if (e.kind === 'signed-out' && signedIn)
    return 'EroScripts did not take the like: it may be your own post, or your session has expired'
  return e.message
}

/** Like and unlike posts: one forum request per click, shown at once and rolled back on an error. */
export function useLikes(deps: LikesDeps) {
  const states = reactive(new Map<number, LikeState>())
  const busy = new Set<number>()

  function remember(s: LikeState | null) {
    if (s)
      states.set(s.postId, s)
    return s
  }

  /** Why likes cannot be sent now, or null. The post id is accepted for callers that pass it. */
  function blocked(): string | null {
    return likeBlocked(deps.signedIn())
  }

  /** Toggles the like; resolves to a message when it did not work, null when it did. */
  async function toggleLike(postId: number): Promise<string | null> {
    const before = states.get(postId)
    if (!before)
      return 'This post is not loaded yet'
    const why = blocked() ?? toggleBlocked(before)
    if (why)
      return why
    if (busy.has(postId))
      return null
    busy.add(postId)
    states.set(postId, optimisticLike(before))
    try {
      const answer = await forumWrite(deps.send, 'PUT', toggleLikePath(postId), undefined, deps.cookie())
      const after = likeFromAnswer(answer, before)
      if (after)
        states.set(postId, after)
      return null
    }
    catch (e) {
      states.set(postId, before)
      return said(e, deps.signedIn())
    }
    finally {
      busy.delete(postId)
    }
  }

  return { states, remember, blocked, toggleLike }
}
