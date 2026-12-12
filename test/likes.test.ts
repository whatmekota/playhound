import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLikes } from '~/composables/useLikes'
import { FORUM_WRITE_GAP_MS, resetForumWriteBudget } from '~/lib/eroscripts'
import { firstPostLike, likeBlocked, likeStateOf, optimisticLike, toggleBlocked, toggleLikePath } from '~/lib/likes'

const topic = {
  post_stream: {
    posts: [
      { id: 900, username: 'scripter', reactions: [{ id: 'heart', type: 'emoji', count: 12 }], current_user_reaction: null },
      { id: 901, username: 'other', reactions: [], current_user_reaction: null },
    ],
  },
}

/** What the forum answers to a toggle. */
function answer(liked: boolean, count: number) {
  return {
    id: 900,
    reactions: count ? [{ id: 'heart', type: 'emoji', count }] : [],
    current_user_reaction: liked ? { id: 'heart', type: 'emoji', can_undo: true } : null,
  }
}

/** A transport that answers the CSRF request, then the toggle, and records both. */
function fakeSend(write: Response) {
  const seen: { method: string, path: string }[] = []
  const send = vi.fn(async (method: string, path: string) => {
    seen.push({ method, path })
    return path === '/session/csrf.json' ? Response.json({ csrf: 'tok' }) : write
  })
  return { send, seen }
}

function setup(write: Response, opts: { signedIn?: boolean } = {}) {
  const { send, seen } = fakeSend(write)
  const likes = useLikes({ send, cookie: () => '', signedIn: () => opts.signedIn ?? true })
  likes.remember(firstPostLike(topic))
  return { likes, seen }
}

describe('reading likes', () => {
  it('takes the first post id, like state and count from the topic JSON', () => {
    expect(firstPostLike(topic)).toEqual({ postId: 900, liked: false, count: 12 })
    expect(firstPostLike({ post_stream: { posts: [] } })).toBeNull()
  })

  it('reads a liked post and an answer to a toggle', () => {
    expect(likeStateOf(answer(true, 13))).toMatchObject({ postId: 900, liked: true, count: 13 })
    expect(likeStateOf(answer(false, 0))).toMatchObject({ liked: false, count: 0 })
  })

  it('likes by the post id, not the topic id', () => {
    expect(toggleLikePath(900)).toBe('/discourse-reactions/posts/900/custom-reactions/heart/toggle.json')
  })

  it('never takes the count below zero', () => {
    expect(optimisticLike({ postId: 1, liked: true, count: 0 }).count).toBe(0)
  })

  it('reads whether a like can still be taken back, and the user’s own post', () => {
    const liked = { id: 5, reactions: [{ id: 'heart', count: 3 }], current_user_reaction: { id: 'heart', type: 'emoji', can_undo: false } }
    expect(likeStateOf(liked)).toEqual({ postId: 5, liked: true, count: 3, canUndo: false })
    // A plain like (not a reaction) says so with current_user_used_main_reaction and actions_summary.
    expect(likeStateOf({ id: 6, reactions: [], current_user_used_main_reaction: true, actions_summary: [{ id: 2, count: 1, acted: true, can_undo: true }] })).toMatchObject({ liked: true, canUndo: true })
    expect(likeStateOf({ id: 7, yours: true, reactions: [] })).toMatchObject({ own: true, liked: false })
    expect(toggleBlocked({ postId: 5, liked: true, count: 3, canUndo: false })).toContain('few minutes')
    expect(toggleBlocked({ postId: 7, liked: false, count: 0, own: true })).toContain('own post')
    expect(toggleBlocked({ postId: 5, liked: true, count: 3, canUndo: true })).toBeNull()
  })

  it('a like just given can be taken back', () => {
    expect(optimisticLike({ postId: 1, liked: false, count: 0 })).toEqual({ postId: 1, liked: true, count: 1, canUndo: true })
    expect(optimisticLike({ postId: 1, liked: true, count: 1, canUndo: true })).toEqual({ postId: 1, liked: false, count: 0 })
  })

  it('blocks a signed-out user', () => {
    expect(likeBlocked(false)).toContain('Sign in')
    expect(likeBlocked(true)).toBeNull()
  })
})

describe('useLikes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    resetForumWriteBudget()
  })
  afterEach(() => vi.useRealTimers())

  it('likes a post and bumps the count', async () => {
    const { likes, seen } = setup(Response.json(answer(true, 13)))
    const pending = likes.toggleLike(900)
    expect(likes.states.get(900)).toMatchObject({ liked: true, count: 13 })
    expect(await pending).toBeNull()
    expect(likes.states.get(900)).toMatchObject({ liked: true, count: 13 })
    expect(seen).toEqual([
      { method: 'GET', path: '/session/csrf.json' },
      { method: 'PUT', path: '/discourse-reactions/posts/900/custom-reactions/heart/toggle.json' },
    ])
  })

  it('rolls back on 429', async () => {
    const { likes } = setup(Response.json({ errors: ['slow down'] }, { status: 429, headers: { 'retry-after': '30' } }))
    const msg = await likes.toggleLike(900)
    expect(msg).toContain('30s')
    expect(likes.states.get(900)).toMatchObject({ liked: false, count: 12 })
  })

  it('a second click on a liked post sends the same toggle and unlikes it', async () => {
    const { send } = fakeSend(Response.json(answer(true, 13)))
    const likes = useLikes({ send, cookie: () => '', signedIn: () => true })
    likes.remember(firstPostLike(topic))
    await likes.toggleLike(900)
    vi.advanceTimersByTime(FORUM_WRITE_GAP_MS + 1)
    send.mockImplementation(async (_method, path) => (path === '/session/csrf.json' ? Response.json({ csrf: 'tok' }) : Response.json(answer(false, 12))))
    expect(await likes.toggleLike(900)).toBeNull()
    expect(likes.states.get(900)).toMatchObject({ liked: false, count: 12 })
    expect(send).toHaveBeenLastCalledWith('PUT', '/discourse-reactions/posts/900/custom-reactions/heart/toggle.json', expect.anything())
  })

  it('needs a session', async () => {
    const { likes, seen } = setup(Response.json(answer(true, 13)), { signedIn: false })
    expect(await likes.toggleLike(900)).toContain('Sign in')
    expect(likes.blocked(900)).toContain('Sign in')
    expect(seen).toEqual([])
    expect(likes.states.get(900)).toMatchObject({ liked: false, count: 12 })
  })

  it('tells a click inside the pacing gap apart from the forum rate limiting', async () => {
    const { likes } = setup(Response.json(answer(true, 13)))
    await likes.toggleLike(900)
    const msg = await likes.toggleLike(900)
    expect(msg).toBe('Slow down a little')
    expect(likes.states.get(900)).toMatchObject({ liked: true, count: 13 })
  })

  it('rolls back and says why when the forum answers 403', async () => {
    const { likes } = setup(Response.json({}, { status: 403 }))
    expect(await likes.toggleLike(900)).toContain('own post')
    expect(likes.states.get(900)).toMatchObject({ liked: false, count: 12 })
  })

  it('shows the forum text when it refuses a like', async () => {
    const { likes } = setup(Response.json({ errors: ['You have reached the limit of likes for today'] }, { status: 422 }))
    expect(await likes.toggleLike(900)).toBe('You have reached the limit of likes for today')
    expect(likes.states.get(900)).toMatchObject({ liked: false, count: 12 })
  })

  it('does not send an unlike the forum would refuse', async () => {
    const { send, seen } = fakeSend(Response.json(answer(false, 11)))
    const likes = useLikes({ send, cookie: () => '', signedIn: () => true })
    likes.remember({ postId: 900, liked: true, count: 12, canUndo: false })
    expect(await likes.toggleLike(900)).toContain('few minutes')
    expect(seen).toEqual([])
  })

  it('sends one request for a double click', async () => {
    const { likes, seen } = setup(Response.json(answer(true, 13)))
    await Promise.all([likes.toggleLike(900), likes.toggleLike(900)])
    expect(seen.filter(s => s.method === 'PUT')).toHaveLength(1)
  })
})
