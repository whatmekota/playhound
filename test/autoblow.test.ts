import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AutoblowError,
  autoblowRequest,
  cleanToken,
  clusterBase,
  createRateBudget,
  discover,
  kindOf,
  RATE_BACKOFF,
  RATE_BUDGET,
} from '~/lib/autoblow'

/**
 * Autoblow's cloud API against a fake fetch: discovery, error mapping, the
 * request budget. The token must never show up in an error.
 */

const TOKEN = 'tok-SECRET-1234567890'
function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

function fakeFetch(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string, init: RequestInit }[] = []
  const fn = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init })
    return answer(url, init)
  })
  return { fn, calls }
}

async function errorOf(p: Promise<unknown>): Promise<AutoblowError> {
  try {
    await p
  }
  catch (e) {
    return e as AutoblowError
  }
  throw new Error('expected a rejection')
}

afterEach(() => {
  vi.useRealTimers()
})

describe('discover', () => {
  it('asks the latency host with the token in the header, then uses the cluster it names', async () => {
    const f = fakeFetch(() => json({ connected: true, cluster: 'eu-central-1.autoblowapi.com', deviceType: 'vacuglide' }))
    const link = await discover(TOKEN, f.fn)
    expect(link).toEqual({ base: 'https://eu-central-1.autoblowapi.com', deviceType: 'vacuglide' })
    expect(f.calls[0]!.url).toBe('https://latency.autoblowapi.com/autoblow/connected')
    expect((f.calls[0]!.init.headers as Record<string, string>)['x-device-token']).toBe(TOKEN)
    expect(f.calls[0]!.url).not.toContain(TOKEN)
  })

  it('asks the cluster for the type when discovery leaves it out', async () => {
    const f = fakeFetch(url => (url.includes('latency')
      ? json({ connected: true, cluster: 'https://us-east-1.autoblowapi.com/' })
      : json({ connected: true, cluster: 'us-east-1.autoblowapi.com', deviceType: 'vacupump' })))
    const link = await discover(TOKEN, f.fn)
    expect(link.deviceType).toBe('vacupump')
    expect(f.calls[1]!.url).toBe('https://us-east-1.autoblowapi.com/autoblow/connected')
  })

  it('says offline when nothing answers for the token', async () => {
    const f = fakeFetch(() => json({ connected: false }))
    const e = await errorOf(discover(TOKEN, f.fn))
    expect(e.kind).toBe('offline')
  })

  it('never sends the token to a cluster outside autoblowapi.com', async () => {
    const f = fakeFetch(() => json({ connected: true, cluster: 'evil.example.com', deviceType: 'vacuglide' }))
    const e = await errorOf(discover(TOKEN, f.fn))
    expect(e.kind).toBe('server')
    expect(f.calls).toHaveLength(1)
    expect(clusterBase('http://eu.autoblowapi.com')).toBeNull()
    expect(clusterBase('autoblowapi.com.evil.com')).toBeNull()
    expect(clusterBase('eu-central-1.autoblowapi.com')).toBe('https://eu-central-1.autoblowapi.com')
  })

  it('tells the devices apart, the Ultra included', () => {
    expect(kindOf('vacuglide')).toBe('vacuglide')
    expect(kindOf('vacupump')).toBe('vacupump')
    expect(kindOf('autoblow-ultra')).toBe('ultra')
    expect(kindOf('ultra2')).toBe('ultra')
    expect(kindOf('toaster')).toBeNull()
    expect(cleanToken('  abc def ')).toBeNull()
    expect(cleanToken(' abcdef ')).toBe('abcdef')
  })
})

describe('autoblowRequest errors', () => {
  const base = 'https://eu-central-1.autoblowapi.com'

  it('maps 429, 502, 504, 400 and a dead network, with the token in none of them', async () => {
    const cases: [Response | Error, string][] = [
      [json({}, 429, { 'retry-after': '20' }), 'rate'],
      [json({}, 502), 'offline'],
      [json({}, 504), 'timeout'],
      [json({}, 401), 'refused'],
      [json({ error: { message: `bad targetSpeed for ${TOKEN}` } }, 400), 'invalid'],
      [json({}, 500), 'server'],
      [new TypeError(`Failed to fetch ${TOKEN}`), 'network'],
    ]
    for (const [answer, kind] of cases) {
      const f = fakeFetch(() => {
        if (answer instanceof Error)
          throw answer
        return answer
      })
      const e = await errorOf(autoblowRequest(base, 'vacuglide/target-speed', TOKEN, { method: 'PUT', body: { targetSpeed: 10 }, fetch: f.fn }))
      expect(e).toBeInstanceOf(AutoblowError)
      expect(e.kind).toBe(kind)
      expect(e.message).not.toContain(TOKEN)
      expect(String(e.stack)).not.toContain(TOKEN)
      if (kind === 'rate')
        expect(e.retryAfterMs).toBe(20_000)
      if (kind === 'invalid')
        expect(e.message).toContain('bad targetSpeed')
    }
  })

  it('sends JSON with the token header, and times out after 5 s', async () => {
    vi.useFakeTimers()
    const f = fakeFetch((_url, init) => new Promise((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }))
    const p = errorOf(autoblowRequest(base, 'vacuglide/target-speed', TOKEN, { method: 'PUT', body: { targetSpeed: 30 }, fetch: f.fn }))
    await vi.advanceTimersByTimeAsync(5000)
    const e = await p
    expect(e.kind).toBe('timeout')
    const init = f.calls[0]!.init
    expect(init.method).toBe('PUT')
    expect(init.body).toBe('{"targetSpeed":30}')
    expect(init.headers).toMatchObject({ 'x-device-token': TOKEN, 'content-type': 'application/json' })
  })
})

describe('the request budget', () => {
  it('keeps chosen requests under the soft limit a minute, and always lets a stop through', () => {
    const b = createRateBudget()
    let t = 0
    let allowed = 0
    for (let i = 0; i < 200; i++, t += 100) {
      if (b.take(t))
        allowed++
    }
    expect(allowed).toBe(RATE_BUDGET.soft)
    expect(b.take(t)).toBe(false)
    expect(b.take(t, true)).toBe(true)
    // A minute after the first ones, room again (the stop counted too).
    expect(b.take(60_050)).toBe(false)
    expect(b.take(60_150)).toBe(true)
  })

  it('backs off after a 429, doubling to a minute, and only stops go meanwhile', () => {
    const b = createRateBudget()
    expect(b.limited(0)).toBe(RATE_BACKOFF.firstMs)
    expect(b.take(1000)).toBe(false)
    expect(b.take(1000, true)).toBe(true)
    expect(b.pausedFor(1000)).toBe(RATE_BACKOFF.firstMs - 1000)
    expect(b.take(RATE_BACKOFF.firstMs)).toBe(true)
    expect(b.limited(20_000)).toBe(RATE_BACKOFF.firstMs * 2)
    expect(b.limited(60_000)).toBe(RATE_BACKOFF.maxMs)
    expect(b.limited(200_000, 90_000)).toBe(RATE_BACKOFF.maxMs)
    b.ok()
    expect(b.limited(400_000)).toBe(RATE_BACKOFF.firstMs)
  })
})
