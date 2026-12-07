import { beforeEach, describe, expect, it, vi } from 'vitest'

// The hosts answer from `pages`; nothing goes on the network and every name is made up.
const pages = new Map<string, { status?: number, type?: string, body?: unknown, headers?: Record<string, string> }>()
const calls: { url: string, init: any }[] = []

vi.mock('../server/net.mjs', () => {
  const netFetch = async (url: string, init: any = {}) => {
    calls.push({ url, init })
    const page = pages.get(url)
    if (!page)
      return new Response('', { status: 404 })
    const body = typeof page.body === 'string' ? page.body : JSON.stringify(page.body ?? {})
    return new Response(body, { status: page.status ?? 200, headers: { 'content-type': page.type ?? 'text/html', ...page.headers } })
  }
  return { netFetch, getJson: async () => ({}), cookiesOf: () => '', UA: 'test' }
})
// A MEGA folder as megajs gives it: loadAttributes answers with the node the link points at.
const mega: { root: any, picked: any, opened: any[] } = { root: null, picked: null, opened: [] }
vi.mock('megajs', () => ({
  API: class {},
  File: {
    fromURL: (url: string, extra: any) => {
      mega.opened.push({ url, loadedFile: extra?.loadedFile })
      return { ...mega.root, loadAttributes: async () => mega.picked ?? mega.root }
    },
  },
}))
// Plain ES module outside the TypeScript project.
const resolve = async (url: string): Promise<any> => (await import('../server/hosts.mjs' as string)).resolve(url)

beforeEach(() => {
  vi.resetModules()
  mega.opened.length = 0
  mega.picked = null
  pages.clear()
  calls.length = 0
})

describe('page titles', () => {
  it('a character number that does not exist is left as written instead of breaking the link', async () => {
    pages.set('https://pmvhaven.com/video/x', { body: '<title>a &#99999999; b</title> "https://s3.invalid/videos/x.mp4"' })
    const r = await resolve('https://pmvhaven.com/video/x')
    expect(r.items[0].title).toBe('a &#99999999; b')
  })
})

describe('pixeldrain', () => {
  it('an API file link is the same file as its page', async () => {
    pages.set('https://pixeldrain.com/api/file/abc/info', { type: 'application/json', body: { name: 'clip.mp4', size: 9 } })
    const r = await resolve('https://pixeldrain.com/api/file/abc')
    expect(r.items[0].title).toBe('clip.mp4')
  })
})

describe('gofile', () => {
  const accounts = 'https://api.gofile.io/accounts'
  const json = (body: unknown) => ({ type: 'application/json', body })
  const folder = (id: string) => pages.set(`https://api.gofile.io/contents/${id}`, json({ status: 'ok', data: { children: { a: { type: 'file', name: `${id}.mp4`, link: 'https://store.invalid/f', size: 1 } } } }))

  it('one guest account serves every link', async () => {
    pages.set(accounts, json({ data: { token: 't1' } }))
    folder('one')
    folder('two')
    await Promise.all([resolve('https://gofile.io/d/one'), resolve('https://gofile.io/d/two')])
    await resolve('https://gofile.io/d/one')
    expect(calls.filter(c => c.url === accounts)).toHaveLength(1)
  })

  it('a rate limit is said plainly, and the next try asks again', async () => {
    pages.set(accounts, { status: 429, type: 'application/json', body: { status: 'error-rateLimit' } })
    folder('one')
    await expect(resolve('https://gofile.io/d/one')).rejects.toThrow('Try again in a few minutes')
    pages.set(accounts, json({ data: { token: 't1' } }))
    expect((await resolve('https://gofile.io/d/one')).items[0].title).toBe('one.mp4')
  })

  it('a link to a single file gives that file', async () => {
    pages.set(accounts, json({ data: { token: 't1' } }))
    pages.set('https://api.gofile.io/contents/one', json({ status: 'ok', data: { type: 'file', name: 'solo.mp4', link: 'https://store.invalid/f', size: 3 } }))
    const r = await resolve('https://gofile.io/d/one')
    expect(r.items.map((i: any) => i.title)).toEqual(['solo.mp4'])
  })

  it('a lapsed account is replaced once', async () => {
    pages.set(accounts, json({ data: { token: 't1' } }))
    pages.set('https://api.gofile.io/contents/one', json({ status: 'error-token' }))
    await expect(resolve('https://gofile.io/d/one')).rejects.toThrow('error-token')
    expect(calls.filter(c => c.url === accounts)).toHaveLength(2)
  })
})

describe('mega folders', () => {
  const file = (name: string) => ({ name, size: 1, directory: false })
  const dir = (children: any[]) => ({ directory: true, children })

  it('a link to one file inside a folder offers that file', async () => {
    mega.root = dir([file('a.mp4'), file('b.mp4')])
    mega.picked = file('b.mp4')
    const r = await resolve('https://mega.nz/folder/AbC#key/file/XyZ')
    expect(r.items.map((i: any) => i.title)).toEqual(['b.mp4'])
  })

  it('a link to a subfolder opens that subfolder', async () => {
    mega.root = dir([file('a.mp4')])
    mega.picked = dir([file('c.mp4')])
    const r = await resolve('https://mega.nz/folder/AbC#key/folder/XyZ')
    expect(mega.opened).toEqual([{ url: 'https://mega.nz/folder/AbC#key', loadedFile: 'XyZ' }])
    expect(r.items.map((i: any) => i.title)).toEqual(['c.mp4'])
  })

  it('a big folder keeps every video, in name order', async () => {
    mega.root = dir(Array.from({ length: 1500 }, (_, i) => file(`v${1500 - i}.mp4`)))
    const r = await resolve('https://mega.nz/folder/AbC#key')
    expect(r.items).toHaveLength(1500)
    expect(r.items.slice(0, 2).map((i: any) => i.title)).toEqual(['v1.mp4', 'v2.mp4'])
  })
})
