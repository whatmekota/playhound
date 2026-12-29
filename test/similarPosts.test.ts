import { describe, expect, it } from 'vitest'
import { similarPosts } from '~/lib/similarPosts'

const post = (id: number, title: string, tags: string[] = [], creator: string | null = null) => ({ id, title, tags, creator, likeCount: 0 })

describe('similarPosts', () => {
  const posts = [
    post(1, 'Jane Roe at the pool', ['vr', 'solo'], 'Ann'),
    post(2, 'Jane Roe again', ['vr'], 'Bob'),
    post(3, 'Beat meter pack', ['vr', 'pmv'], 'Cid'),
    post(4, 'Dance mix', ['pmv', 'music'], 'Dee'),
    post(5, 'Something else', ['vr'], 'Eve'),
    post(6, 'Unrelated', ['anime'], 'Fay'),
  ]

  it('puts what few posts share first, and differs from post to post', () => {
    expect(similarPosts(posts[0], posts)[0].id).toBe(2)
    expect(similarPosts(posts[3], posts).map(p => p.id)).toEqual([3])
  })

  it('leaves out the post itself and those with nothing in common', () => {
    const ids = similarPosts(posts[0], posts).map(p => p.id)
    expect(ids).not.toContain(1)
    expect(ids).not.toContain(6)
    expect(similarPosts(posts[5], posts)).toEqual([])
  })

  it('a post with every tag does not win on their number', () => {
    const many = post(7, 'Everything', ['vr', 'solo', 'pmv', 'music', 'anime', 'x1', 'x2', 'x3', 'x4', 'x5'])
    expect(similarPosts(posts[0], [...posts, many])[0].id).toBe(2)
  })
})
