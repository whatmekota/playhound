import type { BookmarkTopic } from './eroscripts'

/**
 * What to do so starred posts and forum bookmarks agree. Pure: it reads the
 * local stars, the forum's bookmark list and the queue of changes the forum has
 * not seen, and says which writes to make and what to change locally. In short:
 * a bookmark only the forum has becomes a star here; a star is never removed
 * because the forum lacks it; a queued change goes out only when it still
 * matches the star list; and a forum list that was cut off proves nothing about
 * what is missing.
 */

/** `synced`: the forum has the bookmark. `pending`: a create is queued. `local`: starred here only (also when missing). */
export type SyncState = 'synced' | 'pending' | 'local'

export interface LocalStar {
  id: number
  bookmarkId?: number | null
  syncState?: SyncState
  savedAt: number
}

/** The newest thing the user did to a topic that the forum has not seen yet; one per topic. */
export interface Change {
  id: number
  kind: 'create' | 'delete'
  /** For a delete: the forum's id of the bookmark, when known. */
  bookmarkId: number | null
  /** When the user did it (ms). */
  at: number
}

export type Op = { kind: 'create', id: number } | { kind: 'delete', id: number, bookmarkId: number }

export interface Plan {
  /** Writes to make, one forum request each. */
  ops: Op[]
  /** Forum-only bookmarks, to be saved here as `synced`. */
  add: BookmarkTopic[]
  /** Where local stars stand now, only those that differ. */
  updates: { id: number, bookmarkId: number | null, syncState: SyncState }[]
  /** Changes still waiting after this plan (including the ones `ops` will try). */
  queue: Change[]
  /** Stars the forum does not have and nothing is queued for: what the one-time question is about. */
  unpushed: number[]
}

export interface PlanInput {
  saved: readonly LocalStar[]
  forum: readonly BookmarkTopic[]
  queue: readonly Change[]
  /** The forum list was read to its end. Without that, absence proves nothing. */
  complete: boolean
}

export function planSync({ saved, forum, queue, complete }: PlanInput): Plan {
  const star = new Map(saved.map(s => [s.id, s]))
  const onForum = new Map(forum.map(t => [t.id, t]))
  // One change per topic, the newest.
  const change = new Map<number, Change>()
  for (const c of queue) {
    const prev = change.get(c.id)
    if (!prev || prev.at <= c.at)
      change.set(c.id, c)
  }
  // A star marked pending with no queue entry still owes a create.
  for (const s of saved) {
    if (s.syncState === 'pending' && !change.has(s.id))
      change.set(s.id, { id: s.id, kind: 'create', bookmarkId: null, at: s.savedAt })
  }

  const plan: Plan = { ops: [], add: [], updates: [], queue: [], unpushed: [] }
  const setState = (s: LocalStar, bookmarkId: number | null, syncState: SyncState) => {
    if ((s.bookmarkId ?? null) !== bookmarkId || (s.syncState ?? 'local') !== syncState)
      plan.updates.push({ id: s.id, bookmarkId, syncState })
  }

  for (const id of new Set([...star.keys(), ...onForum.keys(), ...change.keys()])) {
    const s = star.get(id)
    const f = onForum.get(id)
    let c = change.get(id)
    // A change the star list contradicts is stale: the star list is the truth.
    if (c && (c.kind === 'create') !== !!s)
      c = undefined

    if (c?.kind === 'create' && s) {
      if (f) {
        setState(s, f.bookmarkId, 'synced')
        continue
      }
      setState(s, null, 'pending')
      plan.queue.push(c)
      if (complete)
        plan.ops.push({ kind: 'create', id })
      continue
    }

    if (c?.kind === 'delete') {
      if (!f) {
        if (!complete)
          plan.queue.push(c)
        continue
      }
      // Known limit: the forum's time and this device's clock are compared as they are.
      const bookmarked = Date.parse(f.bookmarkedAt)
      if (bookmarked > c.at) {
        // The bookmark is newer than the unstar: the forum change wins and the topic is saved again.
        plan.add.push(f)
        continue
      }
      plan.queue.push(c)
      const bookmarkId = f.bookmarkId ?? c.bookmarkId
      if (bookmarkId !== null)
        plan.ops.push({ kind: 'delete', id, bookmarkId })
      continue
    }

    if (s && f) {
      setState(s, f.bookmarkId, 'synced')
    }
    else if (!s && f) {
      plan.add.push(f)
    }
    else if (s && complete) {
      // A synced star the forum no longer has stays, marked local: never unstar for the user.
      if (s.syncState === 'synced')
        setState(s, null, 'local')
      plan.unpushed.push(id)
    }
  }
  return plan
}
