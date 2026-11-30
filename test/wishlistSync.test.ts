import type { Change, LocalStar } from '~/lib/wishlistSync'
import { describe, expect, it } from 'vitest'
import { bookmarkTopics } from '~/lib/eroscripts'
import { planSync } from '~/lib/wishlistSync'
import page0 from './fixtures/forum/bookmarks-page-0.json'
import page1 from './fixtures/forum/bookmarks-page-1.json'

// The synthetic forum list: topics 900 (bookmark 1, Sep 10), 901 (bookmark 2, on a reply) and 906 (bookmark 3, Sep 12).
const forum = [...bookmarkTopics(page0), ...bookmarkTopics(page1)]
const star = (id: number, extra: Partial<LocalStar> = {}): LocalStar => ({ id, savedAt: Date.parse('2026-09-01T00:00:00Z'), ...extra })
function plan(saved: LocalStar[], queue: Change[] = [], o: { forum?: typeof forum, complete?: boolean } = {}) {
  return planSync({ saved, forum: o.forum ?? forum, queue, complete: o.complete ?? true })
}
const create = (id: number, at = 0): Change => ({ id, kind: 'create', bookmarkId: null, at })
const del = (id: number, bookmarkId: number | null, at: number): Change => ({ id, kind: 'delete', bookmarkId, at })

describe('wishlist sync planner', () => {
  it('reads the bookmark ids from the forum fixture', () => {
    expect(forum.map(t => [t.id, t.bookmarkId])).toEqual([[900, 1], [901, 2], [906, 3]])
  })

  it('creates a bookmark for a new star the forum lacks', () => {
    const p = plan([star(777, { syncState: 'pending' })], [create(777)])
    expect(p.ops).toEqual([{ kind: 'create', id: 777 }])
    expect(p.queue).toEqual([create(777)])
    expect(p.updates).toEqual([])
  })

  it('still owes a create to a pending star that lost its queue entry', () => {
    expect(plan([star(777, { syncState: 'pending' })]).ops).toEqual([{ kind: 'create', id: 777 }])
  })

  it('does not create a bookmark the forum already has, and links it', () => {
    const p = plan([star(900, { syncState: 'pending' })], [create(900)])
    expect(p.ops).toEqual([])
    expect(p.queue).toEqual([])
    expect(p.updates).toEqual([{ id: 900, bookmarkId: 1, syncState: 'synced' }])
  })

  it('deletes the bookmark of an unstarred post', () => {
    const p = plan([], [del(900, 1, Date.parse('2026-10-01T00:00:00Z'))])
    expect(p.ops).toEqual([{ kind: 'delete', id: 900, bookmarkId: 1 }])
    expect(p.add.map(t => t.id)).not.toContain(900)
    expect(p.queue).toHaveLength(1)
  })

  it('takes the forum bookmark id over a stale stored one when deleting', () => {
    expect(plan([], [del(900, 55, Date.parse('2026-10-01T00:00:00Z'))]).ops).toEqual([{ kind: 'delete', id: 900, bookmarkId: 1 }])
  })

  it('sends nothing for an unstar the forum already shows as gone', () => {
    const p = plan([], [del(777, 5, 1)], { forum: [] })
    expect(p).toMatchObject({ ops: [], queue: [], add: [] })
  })

  it('saves a forum-only bookmark on sync, as synced and without a write', () => {
    const p = plan([star(900, { bookmarkId: 1, syncState: 'synced' })])
    expect(p.add.map(t => t.id)).toEqual([901, 906])
    expect(p.ops).toEqual([])
    expect(p.updates).toEqual([])
  })

  it('replays offline changes: every queued create and delete is planned, in one pass', () => {
    const at = Date.parse('2026-10-01T00:00:00Z')
    const p = plan([star(777, { syncState: 'pending' }), star(888, { syncState: 'pending' })], [create(777), create(888), del(906, 3, at)])
    expect(p.ops).toEqual([{ kind: 'create', id: 777 }, { kind: 'create', id: 888 }, { kind: 'delete', id: 906, bookmarkId: 3 }])
    expect(p.queue.map(c => c.id).sort()).toEqual([777, 888, 906])
  })

  it('lets the newest change win: a later unstar replaces a queued create', () => {
    const p = plan([], [create(777, 10), del(777, null, 20)])
    expect(p.ops).toEqual([])
    expect(p.queue).toEqual([])
  })

  it('lets the newest change win: a forum bookmark made after the unstar keeps the post saved', () => {
    const p = plan([], [del(906, 3, Date.parse('2026-09-11T00:00:00Z'))])
    expect(p.ops).toEqual([])
    expect(p.queue).toEqual([])
    expect(p.add.map(t => t.id)).toContain(906)
  })

  it('does not delete a post silently: a star the forum lost stays, marked local', () => {
    const p = plan([star(555, { bookmarkId: 9, syncState: 'synced' })])
    expect(p.ops).toEqual([])
    expect(p.updates).toEqual([{ id: 555, bookmarkId: null, syncState: 'local' }])
    expect(p.unpushed).toEqual([555])
  })

  it('offers only local stars the forum lacks for the one-time question, never as writes', () => {
    const p = plan([star(900), star(555), star(556, { syncState: 'local' })])
    expect(p.unpushed).toEqual([555, 556])
    expect(p.ops).toEqual([])
  })

  it('draws no conclusion from a partial bookmark list', () => {
    const p = plan([star(555, { bookmarkId: 9, syncState: 'synced' }), star(777, { syncState: 'pending' })], [create(777), del(888, 4, 1)], { complete: false })
    expect(p.ops).toEqual([])
    expect(p.updates).toEqual([])
    expect(p.unpushed).toEqual([])
    expect(p.queue.map(c => c.id).sort()).toEqual([777, 888])
  })
})
