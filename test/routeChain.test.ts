import { afterEach, describe, expect, it, vi } from 'vitest'
import { attemptsText, createRouteChain, describeError, fallsThrough, routeLimits } from '../server/routeChain.mjs'

// The order a request tries the ways in, what makes it try the next, and what it remembers.

interface Level { id: string, proxy: string | null }
const LEVELS: Level[] = [{ id: 'direct', proxy: null }, { id: 'p1', proxy: 'http://a:1' }, { id: 'p2', proxy: 'http://b:2' }]
const saved = { ...routeLimits }
afterEach(() => Object.assign(routeLimits, saved))

function chain(o: { levels?: Level[], on?: boolean } = {}) {
  let t = 1_000_000
  const c = createRouteChain({ levels: () => o.levels ?? LEVELS, on: () => o.on ?? true, now: () => t })
  return { c, tick: (ms: number) => (t += ms) }
}
const answer = (status: number, headers: Record<string, string> = {}) => ({ status, headers: new Headers(headers), body: null })
const refused = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), { code: 'ECONNREFUSED' })

/** An attempt that answers per way: a status, or an error to throw. */
function by(table: Record<string, number | Error>) {
  const tried: string[] = []
  const fn = async (level: Level | null) => {
    const id = level?.id ?? 'default'
    tried.push(id)
    const r = table[id] ?? 200
    if (r instanceof Error)
      throw r
    return answer(r)
  }
  return { fn, tried }
}

describe('what counts as a way not getting through', () => {
  it('falls through on gateway answers and Cloudflare\'s challenge only', () => {
    for (const s of [502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530])
      expect(fallsThrough(answer(s)), String(s)).toBe(true)
    expect(fallsThrough(answer(403, { 'cf-mitigated': 'challenge' }))).toBe(true)
    // Real answers from the site are the answer.
    for (const s of [200, 204, 301, 302, 304, 401, 403, 404, 429, 500])
      expect(fallsThrough(answer(s)), String(s)).toBe(false)
  })

  it('reads a Node answer (statusCode, lower-case headers) the same way', () => {
    expect(fallsThrough({ statusCode: 503, headers: {} })).toBe(true)
    expect(fallsThrough({ statusCode: 403, headers: { 'cf-mitigated': 'challenge' } })).toBe(true)
    expect(fallsThrough({ statusCode: 404, headers: {} })).toBe(false)
  })

  it('says network errors in words', () => {
    expect(describeError(refused())).toBe('the connection was refused')
    expect(describeError(new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) }))).toBe('the address could not be found')
    expect(describeError(new Error('net::ERR_CONNECTION_RESET'))).toBe('the connection was cut')
    expect(describeError(new Error('net::ERR_PROXY_CONNECTION_FAILED'))).toBe('the proxy could not be reached')
    expect(describeError(new Error('unable to verify the first certificate'))).toBe('the secure connection failed')
  })
})

describe('the chain', () => {
  it('goes Direct first and takes the first way that gets through', async () => {
    const { c } = chain()
    const { fn, tried } = by({ direct: refused(), p1: 502 })
    const out = await c.run(fn)
    expect(out.route).toBe('p2')
    expect(tried).toEqual(['direct', 'p1', 'p2'])
    expect(out.attempts).toEqual([
      { route: 'direct', error: 'the connection was refused' },
      { route: 'p1', error: 'answered 502 (a gateway, not the site)' },
    ])
  })

  it('stops at a real answer, even an unwelcome one', async () => {
    for (const s of [401, 403, 404, 429]) {
      const { c } = chain()
      const { fn, tried } = by({ direct: s })
      const out = await c.run(fn)
      expect(out.route).toBe('direct')
      expect(tried).toEqual(['direct'])
    }
  })

  it('gives each way its own time, then tries the next', async () => {
    const { c } = chain()
    const tried: string[] = []
    const out = await c.run((level, signal) => {
      tried.push(level!.id)
      if (level!.id === 'direct')
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      return Promise.resolve(answer(200))
    }, { levelMs: 40 })
    expect(out.route).toBe('p1')
    expect(out.attempts[0]).toEqual({ route: 'direct', error: 'no answer in 1 s' })
  })

  it('marks the ways Cloudflare\'s check turned away, so a page can be asked of a browser instead', async () => {
    const { c } = chain()
    const out = await c.run(async (level: Level | null) => (level?.id === 'p1' ? answer(502) : answer(403, { 'cf-mitigated': 'challenge' })))
    expect(out.answer).toBeNull()
    expect(out.attempts).toEqual([
      { route: 'direct', error: 'answered 403 (Cloudflare\'s check for a person)', challenge: true },
      { route: 'p1', error: 'answered 502 (a gateway, not the site)' },
      { route: 'p2', error: 'answered 403 (Cloudflare\'s check for a person)', challenge: true },
    ])
  })

  it('reports every way\'s failure when none gets through', async () => {
    const { c } = chain()
    const out = await c.run(by({ direct: refused(), p1: refused(), p2: 504 }).fn)
    expect(out.answer).toBeNull()
    expect(attemptsText(out.attempts, id => id.toUpperCase())).toBe('DIRECT: the connection was refused; P1: the connection was refused; P2: answered 504 (a gateway, not the site)')
  })

  it('starts from the way that worked, and goes back to the top after a few minutes', async () => {
    const { c, tick } = chain()
    await c.run(by({ direct: refused() }).fn)
    expect(c.state().route).toBe('p1')
    const again = by({})
    await c.run(again.fn)
    expect(again.tried).toEqual(['p1'])
    tick(routeLimits.stickyMs + 1)
    expect(c.state().route).toBeNull()
    const later = by({})
    await c.run(later.fn)
    expect(later.tried).toEqual(['direct'])
  })

  it('keeps the window from when a way took over, not from every request', async () => {
    const { c, tick } = chain()
    await c.run(by({ direct: refused() }).fn)
    const since = c.state().chosenAt
    tick(60_000)
    await c.run(by({}).fn)
    expect(c.state().chosenAt).toBe(since)
  })

  it('drops the way that worked as soon as it fails', async () => {
    const { c } = chain()
    await c.run(by({ direct: refused() }).fn)
    const next = by({ p1: refused() })
    const out = await c.run(next.fn)
    expect(next.tried).toEqual(['p1', 'direct'])
    expect(out.route).toBe('direct')
  })

  it('sends a write the first way only, and never again another way', async () => {
    const { c } = chain()
    await c.run(by({ direct: refused() }).fn)
    const w = by({ p1: refused() })
    const out = await c.run(w.fn, { write: true })
    expect(w.tried).toEqual(['p1'])
    expect(out.answer).toBeNull()
    // A gateway's answer to a write is passed on: the write may have been made.
    const g = by({ direct: 502 })
    const { c: fresh } = chain()
    const passed = await fresh.run(g.fn, { write: true })
    expect(g.tried).toEqual(['direct'])
    expect((passed.answer as any).status).toBe(502)
  })

  it('goes `via` one way only, and does not move the others there', async () => {
    const { c } = chain()
    const v = by({ p2: refused() })
    const out = await c.run(v.fn, { via: 'p2' })
    expect(v.tried).toEqual(['p2'])
    expect(out.answer).toBeNull()
    const ok = await c.run(by({}).fn, { via: 'p1' })
    expect(ok.route).toBe('p1')
    expect(c.state().route).toBeNull()
  })

  it('throws an error that is the site\'s answer rather than the way failing', async () => {
    const { c } = chain()
    const tried: string[] = []
    await expect(c.run(async (level) => {
      tried.push(level!.id)
      throw Object.assign(new Error('Unsupported URL'), { code: 'page' })
    }, { retryable: err => err.code !== 'page' })).rejects.toThrow('Unsupported URL')
    expect(tried).toEqual(['direct'])
  })

  it('with no profile, makes one request the default way, as before', async () => {
    const { c } = chain({ on: false })
    const d = by({ default: refused() })
    const out = await c.run(d.fn)
    expect(d.tried).toEqual(['default'])
    expect(attemptsText(out.attempts)).toBe('the connection was refused')
    expect(c.state().route).toBe('default')
  })

  it('says so when every way is switched off', async () => {
    const { c } = chain({ levels: [] })
    const out = await c.run(by({}).fn)
    expect(out.answer).toBeNull()
    expect(attemptsText(out.attempts)).toMatch(/switched off/)
  })

  it('stops at once when the caller leaves', async () => {
    const { c } = chain()
    const ctl = new AbortController()
    const p = c.run((_level, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))), { signal: ctl.signal })
    ctl.abort()
    await expect(p).rejects.toThrow()
  })
})

describe('a staggered read (a file host\'s page or API)', () => {
  /** An attempt per way: answers with a status after a delay, never answers (null), or fails at once (an Error). Notes when each started and whether it was stopped. */
  function timedBy(table: Record<string, { ms: number, status: number } | Error | null>) {
    const started: string[] = []
    const stopped: string[] = []
    const fn = (level: Level | null, signal: AbortSignal) => {
      const id = level?.id ?? 'default'
      started.push(id)
      const r = table[id]
      if (r instanceof Error)
        return Promise.reject(r)
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          stopped.push(id)
          reject(signal.reason)
        }, { once: true })
        if (r)
          setTimeout(() => resolve(answer(r.status)), r.ms)
      })
    }
    return { fn, started, stopped }
  }

  it('asks the next way as well when the first is slow, takes the first answer, and stops the rest', async () => {
    const { c } = chain()
    const a = timedBy({ direct: null, p1: { ms: 20, status: 200 }, p2: { ms: 10, status: 200 } })
    const t0 = Date.now()
    const out = await c.run(a.fn, { stagger: 40, levelMs: 5000 })
    expect(out.route).toBe('p1')
    // Direct never answered: P1 joined in after 40 ms and answered 20 ms later, long before Direct's 5 s were up.
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(a.started).toEqual(['direct', 'p1'])
    expect(a.stopped).toEqual(['direct'])
    // The way that worked goes first next time.
    expect(c.order()[0].id).toBe('p1')
  })

  it('keeps the first way when it answers before the next one does', async () => {
    const { c } = chain()
    const a = timedBy({ direct: { ms: 60, status: 200 }, p1: { ms: 200, status: 200 } })
    const out = await c.run(a.fn, { stagger: 30, levelMs: 5000 })
    expect(out.route).toBe('direct')
    expect(a.started).toEqual(['direct', 'p1'])
    expect(a.stopped).toEqual(['p1'])
  })

  it('asks the next at once when a way fails or a gateway answers, and says what each did when none gets through', async () => {
    const { c } = chain()
    const a = timedBy({ direct: refused(), p1: { ms: 5, status: 502 }, p2: refused() })
    const t0 = Date.now()
    const out = await c.run(a.fn, { stagger: 1000, levelMs: 5000 })
    expect(Date.now() - t0).toBeLessThan(500)
    expect(out.answer).toBeNull()
    expect(out.attempts.map(x => x.route)).toEqual(['direct', 'p1', 'p2'])
    expect(attemptsText(out.attempts)).toBe('direct: the connection was refused; p1: answered 502 (a gateway, not the site); p2: the connection was refused')
  })

  it('is not used for a write, nor with one way: those go one after another as before', async () => {
    const { c } = chain()
    const a = timedBy({ direct: { ms: 80, status: 200 } })
    expect((await c.run(a.fn, { stagger: 10, write: true })).route).toBe('direct')
    expect(a.started).toEqual(['direct'])
    const b = timedBy({ p1: { ms: 80, status: 200 } })
    expect((await c.run(b.fn, { stagger: 10, via: 'p1' })).route).toBe('p1')
    expect(b.started).toEqual(['p1'])
  })

  it('stops every way when the caller leaves', async () => {
    const { c } = chain()
    const a = timedBy({ direct: null, p1: null, p2: null })
    const ctl = new AbortController()
    const p = c.run(a.fn, { stagger: 10, levelMs: 5000, signal: ctl.signal })
    await vi.waitFor(() => expect(a.started).toHaveLength(3))
    ctl.abort()
    await expect(p).rejects.toBeTruthy()
    expect(a.stopped.sort()).toEqual(['direct', 'p1', 'p2'])
  })

  it('leaves the caller able to stop the answer that was taken', async () => {
    const { c } = chain()
    const ctl = new AbortController()
    let won: AbortSignal | undefined
    await c.run(async (_level, signal) => {
      won = signal
      return { status: 200 }
    }, { stagger: 10, signal: ctl.signal })
    expect(won!.aborted).toBe(false)
    ctl.abort()
    expect(won!.aborted).toBe(true)
  })
})
