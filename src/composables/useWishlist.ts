import type { BookmarkTopic, ForumSend } from '~/lib/eroscripts'
import type { Change, Op } from '~/lib/wishlistSync'
import { useLocalStorage } from '@vueuse/core'
import { computed, ref } from 'vue'
import { addSaved, savedPosts, setSync, toggleSaved } from '~/composables/useSavedPosts'
import { FORUM_WRITE_GAP_MS, forumWrite, ForumWriteError } from '~/lib/eroscripts'
import { KEYS } from '~/lib/persist'
import { planSync } from '~/lib/wishlistSync'

/**
 * Stars mirrored as forum bookmarks. lib/wishlistSync.ts decides what to
 * write; this runs it. A user action is one forum write: a star is one create,
 * an unstar one delete. Anything that fails waits in the queue until the user
 * presses Sync, which makes each queued write once and stops at the first
 * error. A star made while signed out stays local, so the one-time question
 * about bookmarking existing stars covers it.
 */

/** Changes the forum has not seen, and whether the one-time "bookmark my existing stars?" question was answered. */
export const wishlistState = useLocalStorage<{ queue: Change[], askedPush: boolean }>(KEYS.esWishlist.key, { queue: [], askedPush: false })

export interface WishlistDeps {
  send: ForumSend
  /** The pasted _t cookie; '' when the app has its own session. */
  cookie: () => string
  /** Signed in. Without it nothing goes to the forum and stars stay local. */
  canWrite: () => boolean
  /** The user's forum bookmarks (reads only); `complete` is false when the list was cut off. */
  listBookmarks: () => Promise<{ topics: BookmarkTopic[], complete: boolean }>
  /**
   * The forum's id of the user's bookmark on a topic, looked up when an
   * unstar doesn't know it (the create's answer went missing, or the
   * bookmark was made on the forum); null when there is none.
   */
  findBookmark?: (topicId: number) => Promise<number | null>
  sleep?: (ms: number) => Promise<void>
}

interface Star {
  id: number
  slug: string
  title: string
  image_url: string | null
  tags: (string | { name: string })[]
  created_at: string
  like_count?: number | null
  views?: number | null
  category_id: number
  creator?: string | null
}

function enqueue(c: Change) {
  wishlistState.value = { ...wishlistState.value, queue: [...wishlistState.value.queue.filter(x => x.id !== c.id), c] }
}

function dequeue(id: number, kind?: Change['kind']) {
  wishlistState.value = { ...wishlistState.value, queue: wishlistState.value.queue.filter(x => x.id !== id || (kind !== undefined && x.kind !== kind)) }
}

export function useWishlist(deps: WishlistDeps) {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const syncing = ref(false)
  /** Why the last write or sync stopped, for the user; '' when it did not. */
  const lastError = ref('')
  /** Local stars the forum lacks, as of the last sync. */
  const unpushed = ref(0)

  const pending = computed(() => wishlistState.value.queue.length)
  /** Show the one-time question: stars exist the forum lacks and it was never answered. */
  const askPush = computed(() => !wishlistState.value.askedPush && unpushed.value > 0)

  /** One forum request for one op. True when it is settled (done, or already so); false leaves it queued. */
  async function runOp(op: Op): Promise<boolean> {
    try {
      if (op.kind === 'create') {
        const res = await forumWrite(deps.send, 'POST', '/bookmarks.json', { bookmarkable_id: op.id, bookmarkable_type: 'Topic' }, deps.cookie())
        setSync(op.id, { bookmarkId: typeof res?.id === 'number' ? res.id : null, syncState: 'synced' })
      }
      else {
        await forumWrite(deps.send, 'DELETE', `/bookmarks/${op.bookmarkId}.json`, undefined, deps.cookie())
      }
    }
    catch (e) {
      // A 404 on a delete means the bookmark is already gone, which is what was asked.
      if (!(op.kind === 'delete' && e instanceof ForumWriteError && e.status === 404)) {
        if (e instanceof ForumWriteError) {
          lastError.value = e.message
        }
        else if (e instanceof TypeError) {
          // What fetch throws when the network is down.
          lastError.value = 'EroScripts could not be reached; the change is queued'
        }
        else {
          console.error('[wishlist] a forum write failed', e)
          lastError.value = 'The change could not be sent; it is queued'
        }
        return false
      }
    }
    dequeue(op.id, op.kind)
    return true
  }

  /**
   * Make the ops one after the other, `FORUM_WRITE_GAP_MS` apart, and stop at the first that fails.
   * An op whose change left the queue meanwhile (the user starred or unstarred again) is skipped.
   */
  async function runOps(ops: Op[]): Promise<boolean> {
    for (const [i, op] of ops.entries()) {
      if (i > 0)
        await sleep(FORUM_WRITE_GAP_MS)
      if (!wishlistState.value.queue.some(c => c.id === op.id && c.kind === op.kind))
        continue
      if (!await runOp(op))
        return false
    }
    return true
  }

  /**
   * Take a topic's bookmark off the forum. With no id known, it is looked up
   * first; one that can't be found yet stays queued for the next sync.
   */
  async function unbookmark(id: number, known: number | null): Promise<boolean> {
    let bookmarkId = known
    if (bookmarkId === null && deps.findBookmark) {
      try {
        bookmarkId = await deps.findBookmark(id)
      }
      catch {
        // Couldn't look: the delete stays queued for the next sync.
        return true
      }
      if (bookmarkId === null) {
        // The forum has none (a create that never went out): nothing to take off.
        dequeue(id, 'delete')
        return true
      }
      enqueue({ id, kind: 'delete', bookmarkId, at: Date.now() })
    }
    return bookmarkId === null ? true : runOp({ kind: 'delete', id, bookmarkId })
  }

  /**
   * Star or unstar, locally at once; `write` settles when the one forum request
   * for it has. Nothing is requested when signed out, or to delete a star the
   * forum never had; a change that cannot go out stays queued.
   *
   * `forum`: the topic is bookmarked on the forum (with that bookmark's id when
   * known). Such a topic shows starred even if it isn't saved here, so pressing
   * the star takes the forum bookmark away instead of saving it.
   */
  function star(t: Star, forum: { bookmarkId: number | null } | null = null): { saved: boolean, write: Promise<boolean> } {
    lastError.value = ''
    const had = savedPosts.value.find(p => p.id === t.id)
    const done = Promise.resolve(true)
    if (!had && forum) {
      if (!deps.canWrite())
        return { saved: false, write: done }
      enqueue({ id: t.id, kind: 'delete', bookmarkId: forum.bookmarkId, at: Date.now() })
      return { saved: false, write: unbookmark(t.id, forum.bookmarkId) }
    }
    const saved = toggleSaved(t)
    if (saved) {
      if (!deps.canWrite())
        return { saved, write: done }
      setSync(t.id, { bookmarkId: null, syncState: 'pending' })
      enqueue({ id: t.id, kind: 'create', bookmarkId: null, at: Date.now() })
      return { saved, write: runOp({ kind: 'create', id: t.id }) }
    }
    if ((had?.syncState ?? 'local') === 'local') {
      dequeue(t.id)
      return { saved, write: done }
    }
    const bookmarkId = had?.bookmarkId ?? forum?.bookmarkId ?? null
    enqueue({ id: t.id, kind: 'delete', bookmarkId, at: Date.now() })
    // With no id known it is looked up; a create still queued (never sent) has nothing to find, and the next sync settles it.
    return { saved, write: deps.canWrite() ? unbookmark(t.id, bookmarkId) : done }
  }

  /** The user pressed Sync: read the forum's bookmarks, reconcile, then make the queued writes once. */
  async function sync(): Promise<boolean> {
    if (syncing.value || !deps.canWrite())
      return false
    syncing.value = true
    lastError.value = ''
    try {
      let list
      try {
        list = await deps.listBookmarks()
      }
      catch (e: any) {
        lastError.value = e?.message ?? 'Your forum bookmarks could not be read'
        return false
      }
      const plan = planSync({ saved: savedPosts.value, forum: list.topics, queue: wishlistState.value.queue, complete: list.complete })
      for (const t of plan.add)
        addSaved(t, { bookmarkId: t.bookmarkId, syncState: 'synced' })
      for (const u of plan.updates)
        setSync(u.id, u)
      wishlistState.value = { ...wishlistState.value, queue: plan.queue }
      unpushed.value = plan.unpushed.length
      return await runOps(plan.ops)
    }
    finally {
      syncing.value = false
    }
  }

  /** The user said yes to the one-time question: queue a create for every local star, then sync, which sends them slowly. */
  async function pushExisting(): Promise<boolean> {
    wishlistState.value = { ...wishlistState.value, askedPush: true }
    const now = Date.now()
    const local = new Set(savedPosts.value.filter(x => (x.syncState ?? 'local') === 'local').map(x => x.id))
    savedPosts.value = savedPosts.value.map(x => (local.has(x.id) ? { ...x, bookmarkId: null, syncState: 'pending' as const } : x))
    wishlistState.value = {
      ...wishlistState.value,
      queue: [...wishlistState.value.queue.filter(c => !local.has(c.id)), ...[...local].map(id => ({ id, kind: 'create' as const, bookmarkId: null, at: now }))],
    }
    unpushed.value = 0
    return sync()
  }

  /** The user said no: the stars stay local and the question is not asked again. */
  function declinePush() {
    wishlistState.value = { ...wishlistState.value, askedPush: true }
  }

  return { star, sync, pushExisting, declinePush, syncing, lastError, pending, unpushed, askPush }
}
