/**
 * A chain of ways to reach one provider (the EroScripts forum, MEGA, Gofile…):
 * Direct, then the proxy profiles from Settings → Network, in the order the
 * route registry (routes.mjs) ranks them for that provider.
 *
 * A request goes the first way. It moves to the next one when that way does
 * not get through: the connection fails (refused, cut, no such address, a
 * broken TLS handshake), nothing has started to come back after
 * `routeLimits.levelMs`, or what answers is a gateway or a block rather than
 * the provider (502, 503, 504, Cloudflare's 52x, a Cloudflare challenge a
 * request cannot pass). A real answer is the answer, whatever it says: a
 * page, a redirect, logged out, not found, or rate limited.
 *
 * The way that worked is tried first from then on, so a blocked Direct costs
 * its wait once, not on every request. After `routeLimits.stickyMs` the chain
 * starts from the top again, so it notices when Direct works again.
 *
 * A write (a like, a bookmark) goes one way only, the one a read would try
 * first, and is never sent again another way: the provider may have taken it.
 *
 * A read may be staggered (`stagger`, for a file host's page or API): when
 * a way has not started answering within that time, the next way is asked as
 * well, without dropping the first, and the first real answer is taken (the
 * others are stopped). A way that does not answer then costs `stagger`, not
 * `levelMs`, before another is tried. A way that fails asks the next at once.
 *
 * With no profile set up the chain is off, and requests go the `default`
 * way: the proxy from Settings → Network, else HTTPS_PROXY, else directly,
 * as they always did.
 *
 * No Node modules: the Android app's page (src/lib/android/net.ts) runs the
 * forum's chain with this too.
 */

/** How long things take. Tests make them small. */
export const routeLimits = {
  /** How long one way gets to start answering before the next one is tried. */
  levelMs: 12_000,
  /** How long the default way gets (the chain off): there is no other way to try. */
  singleMs: 30_000,
  /** How long the way that worked is tried first, before the chain starts from the top again. */
  stickyMs: 5 * 60_000,
  /** How long a staggered read waits for a way before it asks the next one as well. */
  staggerMs: 4000,
}

/**
 * @typedef {{ id: string, proxy: string | null }} Level
 *   A way: `proxy` null goes straight there, else through that http(s) proxy
 *   (a sing-box profile is its local http address).
 * @typedef {{ route: string, error: string }} Attempt
 * @typedef {{ ok: boolean, status?: number, error?: string, at: number }} LastResult
 */

/** A proxy address fit to show: its password hidden. */
export function maskProxy(url) {
  return String(url ?? '').replace(/\/\/([^:/@]*):[^@/]*@/, '//$1:•••@')
}

/** Statuses that come from a gateway or a block, not the forum. */
const GATEWAY = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530])

/** An answer's status: a fetch Response's `status`, a Node answer's `statusCode`. */
export function statusOf(answer) {
  return Number(answer?.status ?? answer?.statusCode ?? 0)
}

/** A header of a fetch Response, or of a Node answer (lower-case names). */
function headerOf(answer, name) {
  const h = answer?.headers
  if (!h)
    return null
  if (typeof h.get === 'function')
    return h.get(name)
  const v = h[name.toLowerCase()]
  return Array.isArray(v) ? v.join(', ') : (v ?? null)
}

/**
 * Whether an answer is a way not getting through rather than the forum
 * answering, so the next way should be tried.
 * @param {any} answer
 */
export function fallsThrough(answer) {
  const status = statusOf(answer)
  if (GATEWAY.has(status))
    return true
  // Cloudflare's challenge is a page for a person to pass; a request can't.
  return status === 403 && headerOf(answer, 'cf-mitigated') === 'challenge'
}

/** What a way that fell through (fallsThrough) says, for failed(): its text, its status, and whether it was Cloudflare's check. */
function turnedAway(answer) {
  const status = statusOf(answer)
  return GATEWAY.has(status)
    ? [`answered ${status} (a gateway, not the site)`, status, false]
    : [`answered ${status} (Cloudflare's check for a person)`, status, true]
}

/** Let an answer that is not used go, so its connection is freed. */
export function discard(answer) {
  try {
    if (answer?.body?.cancel)
      answer.body.cancel().catch(() => {})
    else if (typeof answer?.destroy === 'function')
      answer.destroy()
    else
      answer?.resume?.()
  }
  catch {}
}

const secs = ms => `${Math.max(1, Math.round(ms / 1000))} s`

/**
 * Why a way failed, in words: Node's and Chromium's error codes both.
 * @param {any} err
 */
export function describeError(err) {
  if (err?.code === 'ROUTE_TIMEOUT')
    return err.message
  const code = String(err?.code ?? err?.cause?.code ?? '')
  const text = `${err?.message ?? ''} ${err?.cause?.message ?? ''}`
  const has = (re, codes) => codes.includes(code) || re.test(text)
  if (has(/ERR_CONNECTION_REFUSED|ECONNREFUSED/, ['ECONNREFUSED']))
    return 'the connection was refused'
  if (has(/ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/, ['ENOTFOUND', 'EAI_AGAIN']))
    return 'the address could not be found'
  if (has(/ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ECONNRESET|socket hang up|ERR_EMPTY_RESPONSE/, ['ECONNRESET']))
    return 'the connection was cut'
  if (has(/ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT|ETIMEDOUT/, ['ETIMEDOUT']))
    return 'the connection timed out'
  if (has(/ERR_ADDRESS_UNREACHABLE|ERR_INTERNET_DISCONNECTED|EHOSTUNREACH|ENETUNREACH/, ['EHOSTUNREACH', 'ENETUNREACH']))
    return 'the network could not reach it'
  if (has(/ERR_PROXY_CONNECTION_FAILED|ERR_TUNNEL_CONNECTION_FAILED/, []))
    return 'the proxy could not be reached'
  if (/ERR_SSL|ERR_CERT|CERT_|certificate|TLS|SSL/i.test(`${code} ${text}`))
    return 'the secure connection failed'
  return String(err?.message || 'the request failed').trim()
}

/**
 * Every way's failure in one line, for an error message:
 * "Direct: no answer in 12 s; Proxy 1: the connection was refused". The
 * default way alone is just its reason, as before there were ways.
 * @param {Attempt[]} attempts
 * @param {(id: string) => string} [labelOf]
 */
export function attemptsText(attempts, labelOf = id => id) {
  if (!attempts.length)
    return 'every way there is switched off in Settings → Network'
  if (attempts.length === 1 && attempts[0].route === 'default')
    return attempts[0].error
  return attempts.map(a => `${labelOf(a.route)}: ${a.error}`).join('; ')
}

function abortError() {
  return Object.assign(new Error('The request was stopped'), { name: 'AbortError' })
}

/**
 * Run `fn` with a signal that fires after `ms`, or when `caller` does.
 * Resolves with what `fn` resolves (its answer has started: from then on
 * only the caller stops it); rejects with a ROUTE_TIMEOUT error when time
 * ran out first, or the caller's reason.
 */
export function timed(fn, ms, caller) {
  const ctl = new AbortController()
  const onCaller = () => ctl.abort(caller?.reason ?? abortError())
  if (caller?.aborted)
    onCaller()
  else
    caller?.addEventListener('abort', onCaller, { once: true })
  let timer
  const stopped = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = Object.assign(new Error(`no answer in ${secs(ms)}`), { code: 'ROUTE_TIMEOUT' })
      ctl.abort(err)
    }, ms)
    ctl.signal.addEventListener('abort', () => reject(ctl.signal.reason), { once: true })
  })
  stopped.catch(() => {})
  let late = false
  return Promise.race([
    Promise.resolve().then(() => fn(ctl.signal)).then((answer) => {
      // An answer that turned up after the time ran out goes unused.
      if (late)
        discard(answer)
      return answer
    }),
    stopped,
  ]).finally(() => {
    late = true
    clearTimeout(timer)
  })
}

/**
 * The chain for one provider, with what it remembers: which way worked last
 * and how each way did.
 *
 * `levels()` gives the ways in the order to try them (the registry's ranking);
 * `on()` says whether the chain is on at all. `attempt(level, signal)` makes
 * the request one way (level null: the chain is off, go the default way) and
 * resolves once its answer has started, with something carrying a status
 * (`status`, or `statusCode` for a Node answer) and headers. Anything else
 * (yt-dlp's result) counts as having got through.
 * @param {{ levels: () => Level[], on: () => boolean, now?: () => number }} o
 */
export function createRouteChain({ levels, on, now = Date.now }) {
  /** @type {{ id: string, at: number } | null} The way that worked, since when it took over. */
  let sticky = null
  /** @type {Map<string, LastResult>} */
  const last = new Map()

  const fresh = () => !!sticky && now() - sticky.at < routeLimits.stickyMs

  /** @returns {Level[]} The order to try them in now: the way that worked first. */
  function order() {
    const all = levels()
    if (!fresh())
      return all
    const i = all.findIndex(l => l.id === sticky?.id)
    return i > 0 ? [all[i], ...all.filter((_, j) => j !== i)] : all
  }

  function record(id, result) {
    last.set(id, { ...result, at: now() })
  }

  function failed(level, attempts, error, status, challenge = false) {
    attempts.push({ route: level.id, error, ...(challenge ? { challenge: true } : {}) })
    record(level.id, { ok: false, error, ...(status ? { status } : {}) })
    if (sticky?.id === level.id)
      sticky = null
  }

  /**
   * Send a request the first way that gets through.
   * @param {(level: Level | null, signal: AbortSignal) => Promise<any>} attempt
   * @param {{ write?: boolean, signal?: AbortSignal, levelMs?: number, singleMs?: number, retryable?: (err: any) => boolean, via?: string, stagger?: number }} [o]
   *   `retryable`: whether an error means the way failed (else it is the
   *   answer, and is thrown as it is). `via`: that one way only. `stagger`:
   *   ms before the next way is asked as well (a read only; 0: one after another).
   * @returns {Promise<{ answer: any, route: string | null, attempts: Attempt[] }>}
   *   `answer` null when no way got through; the caller leaving rejects.
   */
  async function run(attempt, { write = false, signal, levelMs = routeLimits.levelMs, singleMs = routeLimits.singleMs, retryable = () => true, via, stagger = 0 } = {}) {
    if (!via && !on()) {
      try {
        return { answer: await timed(sig => attempt(null, sig), singleMs, signal), route: 'default', attempts: [] }
      }
      catch (err) {
        if (signal?.aborted || !retryable(err))
          throw err
        return { answer: null, route: null, attempts: [{ route: 'default', error: describeError(err) }] }
      }
    }
    const tried = via ? levels().filter(l => l.id === via) : order()
    const startedFresh = fresh()
    if (!write && stagger > 0 && tried.length > 1)
      return staggered(attempt, tried, { signal, levelMs, retryable, stagger, startedFresh, via })
    /** @type {Attempt[]} */
    const attempts = []
    for (const level of write ? tried.slice(0, 1) : tried) {
      let answer
      try {
        answer = await timed(sig => attempt(level, sig), levelMs, signal)
      }
      catch (err) {
        if (signal?.aborted || !retryable(err))
          throw err
        failed(level, attempts, describeError(err))
        continue
      }
      // A gateway's answer to a write is passed on as it is: the write was sent.
      if (!write && fallsThrough(answer)) {
        discard(answer)
        failed(level, attempts, ...turnedAway(answer))
        continue
      }
      const through = !fallsThrough(answer)
      record(level.id, { ok: through, ...(statusOf(answer) ? { status: statusOf(answer) } : {}) })
      // The window starts when a way first takes over, not at every request.
      if (through && !via && !(startedFresh && sticky?.id === level.id))
        sticky = { id: level.id, at: now() }
      return { answer, route: level.id, attempts }
    }
    return { answer: null, route: null, attempts }
  }

  /** A way got through: remembered, and first from now on (the window starts when it first takes over). */
  function won(level, answer, startedFresh, via) {
    record(level.id, { ok: true, ...(statusOf(answer) ? { status: statusOf(answer) } : {}) })
    if (!via && !(startedFresh && sticky?.id === level.id))
      sticky = { id: level.id, at: now() }
  }

  /** run's staggered read: the ways in order, each `stagger` after the last unless one failed first, the first real answer taken. */
  function staggered(attempt, tried, { signal, levelMs, retryable, stagger, startedFresh, via }) {
    /** @type {Attempt[]} */
    const attempts = []
    const open = new Set()
    let next = 0
    let settled = false
    let timer = null
    return new Promise((resolve, reject) => {
      const finish = (fn) => {
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onCaller)
        for (const ctl of open)
          ctl.abort()
        open.clear()
        fn()
      }
      function onCaller() {
        finish(() => reject(signal.reason ?? abortError()))
      }
      if (signal?.aborted)
        return onCaller()
      signal?.addEventListener('abort', onCaller, { once: true })
      const ended = () => {
        if (!settled && !open.size && next >= tried.length)
          finish(() => resolve({ answer: null, route: null, attempts }))
      }
      const launch = () => {
        clearTimeout(timer)
        if (settled || next >= tried.length)
          return ended()
        const level = tried[next++]
        const ctl = new AbortController()
        open.add(ctl)
        timed(sig => attempt(level, sig), levelMs, ctl.signal).then((answer) => {
          open.delete(ctl)
          if (settled)
            return discard(answer)
          if (fallsThrough(answer)) {
            discard(answer)
            failed(level, attempts, ...turnedAway(answer))
            return launch()
          }
          won(level, answer, startedFresh, via)
          finish(() => resolve({ answer, route: level.id, attempts }))
          // The caller can still stop the answer while its body comes in (a video seeked away from).
          signal?.addEventListener('abort', () => ctl.abort(signal.reason), { once: true })
        }, (err) => {
          open.delete(ctl)
          if (settled)
            return
          if (!retryable(err))
            return finish(() => reject(err))
          failed(level, attempts, describeError(err))
          launch()
        })
        // Not answering yet: the next way joins in.
        if (next < tried.length)
          timer = setTimeout(launch, stagger)
      }
      launch()
    })
  }

  /** The way in use now (null: none has worked lately), since when, and how each way did last. */
  function state() {
    if (!on())
      return { route: 'default', chosenAt: null, last: Object.fromEntries(last) }
    return { route: fresh() ? sticky?.id ?? null : null, chosenAt: fresh() ? sticky?.at ?? null : null, last: Object.fromEntries(last) }
  }

  /** Forget the way that worked (the ranking changed), and, unless `keepLast`, how each way did (the ways changed). */
  function reset(keepLast = false) {
    sticky = null
    if (!keepLast)
      last.clear()
  }

  return { run, state, order, reset }
}
