import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLane, deadline, ForumTimeoutError, isAbort, routeLabel, routeOf, routeWorthShowing, triedEveryRoute, unreachableText, waitingText, waitWords } from '../src/lib/forumRequests'

afterEach(() => {
  vi.useRealTimers()
})

describe('deadline', () => {
  it('aborts with a ForumTimeoutError once the time is up, and says the time ran out', () => {
    vi.useFakeTimers()
    const d = deadline(1000)
    expect(d.signal.aborted).toBe(false)
    vi.advanceTimersByTime(999)
    expect(d.signal.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(d.signal.aborted).toBe(true)
    expect(d.timedOut()).toBe(true)
    expect(d.signal.reason).toBeInstanceOf(ForumTimeoutError)
  })

  it('follows the caller\'s signal, which is not a timeout', () => {
    vi.useFakeTimers()
    const outer = new AbortController()
    const d = deadline(1000, outer.signal)
    outer.abort()
    expect(d.signal.aborted).toBe(true)
    expect(d.timedOut()).toBe(false)
    vi.advanceTimersByTime(5000)
    expect(d.timedOut()).toBe(false)
  })

  it('starts aborted when the caller already stopped', () => {
    const outer = new AbortController()
    outer.abort()
    expect(deadline(1000, outer.signal).signal.aborted).toBe(true)
  })

  it('stops counting once cleared', () => {
    vi.useFakeTimers()
    const outer = new AbortController()
    const d = deadline(1000, outer.signal)
    d.clear()
    vi.advanceTimersByTime(5000)
    outer.abort()
    expect(d.signal.aborted).toBe(false)
  })

  it('sets no clock for 0', () => {
    vi.useFakeTimers()
    const d = deadline(0)
    vi.advanceTimersByTime(10 * 60_000)
    expect(d.signal.aborted).toBe(false)
  })
})

describe('the background lane', () => {
  /** A job that ends when told to. */
  function held() {
    let end!: (v: string) => void
    const p = new Promise<string>(resolve => (end = resolve))
    return { job: () => p, end }
  }

  it('runs at most its limit at once, the rest in turn', async () => {
    const lane = createLane(2)
    const a = held()
    const b = held()
    const c = held()
    const started: string[] = []
    const run = (name: string, h: ReturnType<typeof held>) => lane.run(() => {
      started.push(name)
      return h.job()
    })
    const pa = run('a', a)
    const pb = run('b', b)
    const pc = run('c', c)
    expect(started).toEqual(['a', 'b'])
    expect(lane.active()).toBe(2)
    expect(lane.waiting()).toBe(1)
    a.end('A')
    await expect(pa).resolves.toBe('A')
    await Promise.resolve()
    expect(started).toEqual(['a', 'b', 'c'])
    b.end('B')
    c.end('C')
    await expect(Promise.all([pb, pc])).resolves.toEqual(['B', 'C'])
    expect(lane.active()).toBe(0)
  })

  it('frees the place of a job that failed', async () => {
    const lane = createLane(1)
    await expect(lane.run(() => Promise.reject(new Error('no')))).rejects.toThrow('no')
    await expect(lane.run(async () => 'next')).resolves.toBe('next')
  })

  it('takes a job out of the queue when its signal aborts while it waits', async () => {
    const lane = createLane(1)
    const a = held()
    const pa = lane.run(a.job)
    const ctl = new AbortController()
    const job = vi.fn(async () => 'never')
    const pb = lane.run(job, ctl.signal)
    ctl.abort()
    await expect(pb).rejects.toSatisfy(isAbort)
    expect(lane.waiting()).toBe(0)
    a.end('A')
    await pa
    expect(job).not.toHaveBeenCalled()
  })

  it('refuses a job whose signal has already aborted', async () => {
    const ctl = new AbortController()
    ctl.abort()
    await expect(createLane(1).run(async () => 'x', ctl.signal)).rejects.toSatisfy(isAbort)
  })
})

describe('routes', () => {
  const res = (route?: string) => ({ headers: new Headers(route ? { 'X-ES-Route': route } : {}) })

  it('reads the route a proxy answer names, and nothing odd', () => {
    expect(routeOf(res('proxy2'))).toBe('proxy2')
    expect(routeOf(res())).toBeNull()
    expect(routeOf(res('<script>'))).toBeNull()
    expect(routeOf({ headers: new Headers({ 'X-PH-Route': 'home-vpn' }) }, 'x-ph-route')).toBe('home-vpn')
  })

  it('names routes in words, and shows only the ones that are not the plain way', () => {
    expect(routeLabel('direct')).toBe('Direct')
    expect(routeLabel('proxy3')).toBe('Proxy 3')
    expect(routeLabel('home-vpn')).toBe('home-vpn')
    expect(routeWorthShowing('direct')).toBe(false)
    expect(routeWorthShowing('default')).toBe(false)
    expect(routeWorthShowing(null)).toBe(false)
    expect(routeWorthShowing('proxy1')).toBe(true)
  })

  it('says what each route did when none got through', () => {
    const body = { error: 'Every route failed', attempts: [{ route: 'direct', error: 'timed out' }, { route: 'proxy1', error: 'connection refused' }, { route: 'proxy2' }] }
    expect(unreachableText(body)).toBe('tried Direct: timed out; Proxy 1: connection refused; Proxy 2: failed')
    expect(triedEveryRoute(body)).toBe(true)
    expect(unreachableText({ error: 'getaddrinfo ENOTFOUND' })).toBe('getaddrinfo ENOTFOUND')
    expect(triedEveryRoute({ error: 'x' })).toBe(false)
    expect(unreachableText(null)).toBeNull()
  })
})

describe('words', () => {
  it('says how long it waited', () => {
    expect(waitWords(60_000)).toBe('a minute')
    expect(waitWords(90_000)).toBe('90 seconds')
    expect(waitWords(120_000)).toBe('2 minutes')
    expect(waitingText(1000, 13_400)).toBe('Still waiting for EroScripts… 12 s')
    expect(new ForumTimeoutError(60_000).message).toMatch(/^EroScripts did not answer within a minute\..*Settings → Network$/)
  })

  it('counts a timeout and a cancel as aborts, other errors not', () => {
    expect(isAbort(new DOMException('x', 'AbortError'))).toBe(true)
    expect(isAbort(new ForumTimeoutError())).toBe(true)
    expect(isAbort(new TypeError('Failed to fetch'))).toBe(false)
  })
})
