import { beforeEach, describe, expect, it, vi } from 'vitest'

// The hosts answer from `pages`; nothing goes on the network and every name is made up.
interface Page { status?: number, type?: string, body?: unknown, headers?: Record<string, string> }
// A page, or what to answer to a request (by its headers, say).
const pages = new Map<string, Page | ((init: any) => Page)>()
const calls: { url: string, init: any }[] = []

vi.mock('../server/net.mjs', () => {
  const netFetch = async (url: string, init: any = {}) => {
    calls.push({ url, init })
    const entry = pages.get(url)
    const page = typeof entry === 'function' ? entry(init) : entry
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

  it('numbered characters are read in hex too', async () => {
    pages.set('https://pmvhaven.com/video/x', { body: '<title>Rock &#x27;n&#X27; roll &#39;s</title> "https://s3.invalid/videos/x.mp4"' })
    const r = await resolve('https://pmvhaven.com/video/x')
    expect(r.items[0].title).toBe('Rock \'n\' roll \'s')
  })
})

describe('pixeldrain', () => {
  it('an API file link is the same file as its page', async () => {
    pages.set('https://pixeldrain.com/api/file/abc/info', { type: 'application/json', body: { name: 'clip.mp4', size: 9 } })
    const r = await resolve('https://pixeldrain.com/api/file/abc')
    expect(r.items[0].title).toBe('clip.mp4')
  })

  it('a single file that is not a video says there is no video there', async () => {
    pages.set('https://pixeldrain.com/api/file/abc/info', { type: 'application/json', body: { name: 'pack.zip', size: 9 } })
    await expect(resolve('https://pixeldrain.com/u/abc')).rejects.toThrow('Pixeldrain: no video there')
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

  /** Guest accounts t1, t2, …, one per request for one. */
  function accountsInTurn() {
    let made = 0
    pages.set(accounts, () => json({ data: { token: `t${++made}` } }))
  }
  const accountCalls = () => calls.filter(c => c.url === accounts).length

  it('two links that find the account lapsed at once make one new account between them', async () => {
    accountsInTurn()
    for (const id of ['one', 'two']) {
      pages.set(`https://api.gofile.io/contents/${id}`, init => init.headers.Authorization === 'Bearer t1'
        ? json({ status: 'error-token' })
        : json({ status: 'ok', data: { children: { a: { type: 'file', name: `${id}.mp4`, link: 'https://store.invalid/f', size: 1 } } } }))
    }
    const [one, two] = await Promise.all([resolve('https://gofile.io/d/one'), resolve('https://gofile.io/d/two')])
    expect([one.items[0].title, two.items[0].title]).toEqual(['one.mp4', 'two.mp4'])
    expect(accountCalls()).toBe(2)
  })

  it('the guest account is renewed after a few hours, even if Gofile still takes it', async () => {
    accountsInTurn()
    folder('one')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      await resolve('https://gofile.io/d/one')
      clock.mockReturnValue(now + 60 * 60_000)
      await resolve('https://gofile.io/d/one')
      expect(accountCalls()).toBe(1)
      clock.mockReturnValue(now + 5 * 60 * 60_000)
      await resolve('https://gofile.io/d/one')
      expect(accountCalls()).toBe(2)
    }
    finally {
      clock.mockRestore()
    }
  })

  it('a rate limit on a folder, or a 429 page instead of data, is said plainly too', async () => {
    pages.set(accounts, json({ data: { token: 't1' } }))
    pages.set('https://api.gofile.io/contents/one', json({ status: 'error-rateLimit' }))
    await expect(resolve('https://gofile.io/d/one')).rejects.toThrow('Try again in a few minutes')
    pages.set('https://api.gofile.io/contents/one', { status: 429, body: '<html>Too Many Requests</html>' })
    await expect(resolve('https://gofile.io/d/one')).rejects.toThrow('Try again in a few minutes')
    pages.set('https://api.gofile.io/contents/one', { status: 200, body: '<html>Maintenance</html>' })
    await expect(resolve('https://gofile.io/d/one')).rejects.toThrow('Gofile answered 200 with a page, not data')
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
