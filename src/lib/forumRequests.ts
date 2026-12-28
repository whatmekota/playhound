/**
 * How the EroScripts view's requests to the local proxy are bounded in time and in number.
 *
 * Chromium opens at most six connections to one host and port, and nearly everything the view
 * asks for goes to the same one (http://localhost:7071, or the Android app's loopback server):
 * the forum's lists, searches and posts, link resolving, the streamable check, the pages of
 * replies, tag suggestions, a playing video. A request that never answers keeps its connection,
 * and once six of them do, every later request waits in Chromium's own queue with nothing on
 * screen saying so: an opened post stayed on its grey placeholders and a search never came back.
 *
 * Two rules keep that from happening again:
 *
 * - every request has a deadline (`deadline`). Past it the request is aborted, which frees its
 *   connection, and the caller gets a ForumTimeoutError it can say in words, with a Retry;
 * - requests the user is not waiting on right now (resolving links nobody clicked yet, reading
 *   replies, the streamable check, tag suggestions, older pages for the index) go through a
 *   small lane (`backgroundLane`) that runs at most BACKGROUND_LIMIT of them at once, so
 *   whatever they do, connections are left over for the post, the search or the list.
 *
 * Pure apart from timers: tested in test/forumRequests.test.ts.
 */

/** How long one forum request may take, every route the proxy tries included, before it is given up. */
export const FORUM_READ_TIMEOUT_MS = 60_000
/** How long resolving a link may take: yt-dlp and big MEGA folders are slower than the forum. */
export const RESOLVE_TIMEOUT_MS = 90_000
/** After this long, a load the user is waiting on says it is still waiting, with Cancel and Retry. */
export const SLOW_AFTER_MS = 4500
/** Background requests running at once, at most: the other connections stay free for what is on screen. */
export const BACKGROUND_LIMIT = 2

/** A request that ran past its deadline: aborted, its connection freed. */
export class ForumTimeoutError extends Error {
  override readonly name = 'ForumTimeoutError'
  constructor(readonly ms: number = FORUM_READ_TIMEOUT_MS, what = 'EroScripts') {
    super(`${what} did not answer within ${waitWords(ms)}. The forum, or the way to it, may be slow or blocked right now: try again, or check the routes in Settings → Network`)
  }
}

/** "a minute", "90 seconds", "2 minutes": how long was waited, in words. */
export function waitWords(ms: number): string {
  const s = Math.round(ms / 1000)
  if (s === 60)
    return 'a minute'
  if (s >= 120 && s % 60 === 0)
    return `${s / 60} minutes`
  return `${s} seconds`
}

/** An abort, the caller's or a deadline's, as fetch and pause report it. */
export function isAbort(e: unknown): boolean {
  const name = (e as { name?: unknown } | null)?.name
  return name === 'AbortError' || name === 'ForumTimeoutError' || name === 'TimeoutError'
}

export interface Deadline {
  /** Aborts when the time is up or when the caller's signal does. */
  signal: AbortSignal
  /** The time ran out (rather than the caller stopping it). */
  timedOut: () => boolean
  /** Stop the clock: the request is over. */
  clear: () => void
}

/**
 * A signal for one request: aborted after `ms` (with a ForumTimeoutError as its reason), or as
 * soon as `outer` aborts. `ms` of 0 or less sets no clock. Built by hand rather than with
 * AbortSignal.any and AbortSignal.timeout, which older Android WebViews do not have.
 */
export function deadline(ms: number, outer?: AbortSignal, what?: string): Deadline {
  const ctl = new AbortController()
  let late = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const onOuter = () => {
    // The caller stopped it: the clock no longer matters.
    clearTimeout(timer)
    ctl.abort(outer?.reason)
  }
  const clear = () => {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onOuter)
  }
  if (outer?.aborted) {
    ctl.abort(outer.reason)
  }
  else {
    outer?.addEventListener('abort', onOuter, { once: true })
    if (ms > 0) {
      timer = setTimeout(() => {
        if (ctl.signal.aborted)
          return
        late = true
        outer?.removeEventListener('abort', onOuter)
        ctl.abort(new ForumTimeoutError(ms, what))
      }, ms)
    }
  }
  return { signal: ctl.signal, timedOut: () => late, clear }
}

/** What an aborted signal says, as an error to throw: its reason, else a plain AbortError. */
export function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('Cancelled', 'AbortError')
}

export interface Lane {
  /** Run `job` once a place is free; a `signal` that aborts while it waits takes it out of the queue. */
  run: <T>(job: () => Promise<T>, signal?: AbortSignal) => Promise<T>
  /** Jobs running now. */
  active: () => number
  /** Jobs waiting for a place. */
  waiting: () => number
}

/** At most `limit` jobs at once, the rest in the order they came. */
export function createLane(limit: number): Lane {
  let running = 0
  const queue: (() => void)[] = []
  const next = () => {
    if (running < limit)
      queue.shift()?.()
  }
  function run<T>(job: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortReason(signal))
        return
      }
      const start = () => {
        signal?.removeEventListener('abort', onAbort)
        running++
        let p: Promise<T>
        try {
          p = job()
        }
        catch (e) {
          p = Promise.reject(e)
        }
        p.then(resolve, reject).finally(() => {
          running--
          next()
        })
      }
      function onAbort() {
        const i = queue.indexOf(start)
        if (i >= 0)
          queue.splice(i, 1)
        reject(abortReason(signal!))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      queue.push(start)
      next()
    })
  }
  return { run, active: () => running, waiting: () => queue.length }
}

/** The one lane every background request to the local proxy shares (forum reads and link resolving alike). */
export const backgroundLane = createLane(BACKGROUND_LIMIT)

// ─── Which way the proxy got through ──────────────────────────────────────────
// The proxy may try the forum (or a file host) more than one way: straight, then
// through each proxy the user set up in Settings → Network. It says which one
// answered in X-ES-Route (forum) or X-PH-Route (streams): `direct`, `default`
// (the one proxy setting of old), `proxy1`…`proxy3`, or a proxy profile's own id.

const ROUTE_NAMES: Record<string, string> = { direct: 'Direct', proxy1: 'Proxy 1', proxy2: 'Proxy 2', proxy3: 'Proxy 3' }

/** The route a proxy answer names, or null when it names none (an older proxy, the Android app). */
export function routeOf(res: Pick<Response, 'headers'>, header = 'x-es-route'): string | null {
  const v = res.headers.get(header)?.trim()
  return v && /^[\w.:-]{1,64}$/.test(v) ? v : null
}

/** A route in words: "Direct", "Proxy 2", or the profile's id as the proxy gave it. */
export function routeLabel(route: string): string {
  return ROUTE_NAMES[route] ?? (route === 'default' ? 'the proxy setting' : route)
}

/** Worth saying on screen: anything but the plain ways (direct, or no choice made). */
export function routeWorthShowing(route: string | null | undefined): route is string {
  return !!route && route !== 'direct' && route !== 'default'
}

/**
 * What a proxy that could not get through any way said, in words: "Direct: timed out; Proxy 1:
 * connection refused". Its answer is `{ error, attempts: [{ route, error }] }`; anything else
 * gives its `error`, or null.
 */
export function unreachableText(body: unknown): string | null {
  const b = body as { error?: unknown, attempts?: unknown } | null
  const attempts = Array.isArray(b?.attempts)
    ? (b.attempts as { route?: unknown, error?: unknown }[]).filter(a => typeof a?.route === 'string')
    : []
  if (attempts.length) {
    const tried = attempts.map(a => `${routeLabel(a.route as string)}: ${typeof a.error === 'string' && a.error ? a.error : 'failed'}`)
    return `tried ${tried.join('; ')}`
  }
  return typeof b?.error === 'string' && b.error ? b.error : null
}

/** Whether the proxy's answer says it tried every way it has (so trying again at once would only repeat that). */
export function triedEveryRoute(body: unknown): boolean {
  return Array.isArray((body as { attempts?: unknown } | null)?.attempts) && (body as { attempts: unknown[] }).attempts.length > 0
}

/** "Still waiting for EroScripts… 12 s": what a slow load says, once SLOW_AFTER_MS have passed. */
export function waitingText(since: number, now: number, what = 'EroScripts'): string {
  return `Still waiting for ${what}… ${Math.max(0, Math.floor((now - since) / 1000))} s`
}
