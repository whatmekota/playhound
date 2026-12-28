import { afterEach, describe, expect, it } from 'vitest'
import { getText, setBrowserFetch, setRouter } from '../server/net.mjs'

// A page every route met Cloudflare's check on (Iwara's API) is asked of the app's browser, which can pass it.
// Nothing here leaves this machine: the routes and the browser are stand-ins.

const URL_ = 'https://api.iwara.example/video/abc'
const failed = (attempts: object[]) => Object.assign(new TypeError('Could not reach Iwara'), { code: 'ROUTES_FAILED', attempts })
const check = { error: 'answered 403 (Cloudflare\'s check for a person)', challenge: true }

afterEach(() => {
  setRouter(null)
  setBrowserFetch(null)
})

describe('a page behind Cloudflare\'s check on every route', () => {
  it('is asked of the browser, with the same headers', async () => {
    setRouter(async () => {
      throw failed([{ route: 'direct', ...check }, { route: 'p1', ...check }])
    })
    const asked: [string, any][] = []
    setBrowserFetch(async (url: string, init: any) => {
      asked.push([url, init])
      return new Response('{"id":"abc"}', { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const out = await getText(URL_, { Accept: 'application/json' })
    expect(out.status).toBe(200)
    expect(out.text).toBe('{"id":"abc"}')
    expect(asked).toHaveLength(1)
    expect(asked[0]![0]).toBe(URL_)
    expect(asked[0]![1].headers.Accept).toBe('application/json')
  })

  it('is not, where a route failed some other way: that is the answer', async () => {
    setRouter(async () => {
      throw failed([{ route: 'direct', error: 'the connection was refused' }, { route: 'p1', ...check }])
    })
    let used = false
    setBrowserFetch(async () => {
      used = true
      return new Response('')
    })
    await expect(getText(URL_)).rejects.toMatchObject({ code: 'ROUTES_FAILED' })
    expect(used).toBe(false)
  })

  it('fails as it did where there is no browser (Android, the bare proxy)', async () => {
    setRouter(async () => {
      throw failed([{ route: 'direct', ...check }])
    })
    await expect(getText(URL_)).rejects.toMatchObject({ code: 'ROUTES_FAILED' })
  })

  it('leaves any other error alone', async () => {
    setRouter(async () => {
      throw new Error('boom')
    })
    setBrowserFetch(async () => new Response('x'))
    await expect(getText(URL_)).rejects.toThrow('boom')
  })
})
