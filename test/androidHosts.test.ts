import { beforeEach, describe, expect, it, vi } from 'vitest'
import { metaTitle, resolveHere } from '~/lib/android/hosts'

// The hosts answer from `net.answer`; nothing goes on the network.
const net = vi.hoisted(() => ({
  asked: [] as string[],
  answer: (_url: string, _init: any): unknown => ({ name: 'clip.mp4', size: 9 }),
}))
vi.mock('~/lib/android/net', () => ({
  cookiesOf: () => '',
  registerMega: () => 'mega-id',
  registerStream: () => 'https://stream.invalid/1',
  nativeFetch: async (url: string, init: any) => {
    net.asked.push(url)
    return new Response(JSON.stringify(net.answer(url, init)), { headers: { 'content-type': 'application/json' } })
  },
}))

beforeEach(() => {
  net.asked.length = 0
})

describe('pixeldrain on Android', () => {
  it('an API file link is the same file as its page', async () => {
    const r = await resolveHere('https://pixeldrain.com/api/file/abc')
    expect(r.items[0].title).toBe('clip.mp4')
    expect(net.asked).toEqual(['https://pixeldrain.com/api/file/abc/info'])
  })

  it('a single file that is not a video says there is no video there', async () => {
    net.answer = () => ({ name: 'pack.zip', size: 9 })
    await expect(resolveHere('https://pixeldrain.com/u/abc')).rejects.toThrow('Pixeldrain: no video there')
  })
})

describe('gofile on Android', () => {
  it('two links that find the account lapsed at once make one new account between them', async () => {
    let made = 0
    net.answer = (url, init) => {
      if (url === 'https://api.gofile.io/accounts')
        return { data: { token: `t${++made}` } }
      const id = url.split('/').pop()
      return init.headers.Authorization === 'Bearer t1'
        ? { status: 'error-token' }
        : { status: 'ok', data: { children: { a: { type: 'file', name: `${id}.mp4`, link: 'https://store.invalid/f', size: 1 } } } }
    }
    const [one, two] = await Promise.all([resolveHere('https://gofile.io/d/one'), resolveHere('https://gofile.io/d/two')])
    expect([one.items[0].title, two.items[0].title]).toEqual(['one.mp4', 'two.mp4'])
    expect(made).toBe(2)
  })
})

describe('page titles on Android', () => {
  it('numbered characters are read, decimal and hex; one past Unicode stays as written', () => {
    expect(metaTitle('<title>Rock &#x27;n&#X27; roll &#39;s &amp; &quot;more&quot; &#99999999;</title>')).toBe('Rock \'n\' roll \'s & "more" &#99999999;')
  })
})
