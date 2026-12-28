/**
 * One video downloaded over several connections at once, written to disk in
 * order.
 *
 * The file is cut into pieces of a few MB. Each connection ("thread") asks
 * for one piece with an HTTP Range request, and takes the next one when it is
 * through. The piece at the head of the file goes to disk as it arrives; a
 * piece further on waits in memory until everything before it is written. So
 * what is on disk is always the file's beginning, in one unbroken run: that
 * is what makes a failed download resumable (ask for the rest from where the
 * file ends), it needs nothing but plain sequential writes (the Android
 * app's folders can do no other), and the half-written file never has holes.
 *
 * Memory stays bounded: no piece starts more than a window of bytes past the
 * head, so a slow connection at the head can't make the others fill memory.
 * When a connection has nothing left to start, it takes over the back half of
 * the slowest unfinished piece instead (the piece's own connection stops where
 * the half begins), so one slow connection doesn't hold back the end.
 *
 * A piece that fails is asked for again from where it stopped, a few times
 * with a pause between, possibly through another route. A host that doesn't
 * do ranges gets one connection, the old way. A file that changed on the
 * host mid-way (another size, another ETag) stops the download rather than
 * putting two files together.
 *
 * Vue-free so it is unit tested directly; usePostDownload.ts drives it.
 */

import { pause } from './pause'

const KiB = 1024
export const MiB = 1024 * KiB

/** No piece is made smaller than this, by planning or by splitting. */
const MIN_PIECE = MiB
/** Nor bigger than this, so a window holds a piece for every connection. */
const MAX_PIECE = 16 * MiB
/** How far past the head pieces may start: what one download may hold in memory, at most. */
const WINDOW_CAP = 48 * MiB
/** The head piece goes to disk in writes of at least this much (each write has a cost of its own). */
const MIN_WRITE = 256 * KiB
/** Answers that waiting won't change: the address expired, or is refused. */
const GONE = [401, 403, 404, 410]
/** Pauses before asking for a failed piece again. */
const RETRY_MS = [1000, 2000, 4000, 8000, 15000]

// ─── Pieces of the machinery, shared by every download ───────────────────────

/** Bytes a second, from the bytes that passed in the last few seconds. */
export class SpeedMeter {
  private samples: { at: number, bytes: number }[] = []

  constructor(private windowMs = 3000, private now = () => performance.now()) {}

  add(bytes: number) {
    this.samples.push({ at: this.now(), bytes })
    this.trim()
  }

  get bps(): number {
    this.trim()
    if (!this.samples.length)
      return 0
    const span = Math.max(1000, this.now() - this.samples[0].at)
    let sum = 0
    for (const s of this.samples)
      sum += s.bytes
    return (sum / span) * 1000
  }

  private trim() {
    const from = this.now() - this.windowMs
    while (this.samples.length && this.samples[0].at < from)
      this.samples.shift()
  }
}

/**
 * The speed limit, for every download together: a token bucket. Each
 * connection asks for the bytes it has just received and waits as long as
 * that takes at the limit; waiting on a read is what slows the host down
 * (the connection's buffers fill and it stops sending). 0 is no limit.
 */
export class RateLimiter {
  private rate = 0
  private tokens = 0
  private at = 0

  constructor(private now = () => performance.now()) {}

  get limit() {
    return this.rate
  }

  setLimit(bytesPerSecond: number) {
    const next = Number.isFinite(bytesPerSecond) ? Math.max(0, Math.floor(bytesPerSecond)) : 0
    if (next === this.rate)
      return
    this.rate = next
    this.tokens = 0
    this.at = this.now()
  }

  async take(bytes: number, signal?: AbortSignal) {
    if (!this.rate)
      return
    const t = this.now()
    // A short burst is allowed, so the first read of a connection isn't held.
    const burst = Math.max(64 * KiB, this.rate / 4)
    this.tokens = Math.min(burst, this.tokens + ((t - this.at) * this.rate) / 1000)
    this.at = t
    this.tokens -= bytes
    if (this.tokens < 0)
      await pause((-this.tokens / this.rate) * 1000, signal)
  }
}

function abortError() {
  return new DOMException('Cancelled', 'AbortError')
}

/**
 * Connections, counted for every download together. The browser keeps at
 * most six open to one address and queues the rest without a word; past six,
 * a download's connections would wait on each other without showing it.
 * Asking here first means a connection that waits says so.
 */
export class Slots {
  private used = 0
  private waiting: { go: () => void, signal?: AbortSignal }[] = []

  constructor(private max: number) {}

  get size() {
    return this.max
  }

  get inUse() {
    return this.used
  }

  setMax(n: number) {
    this.max = Math.max(1, Math.floor(n))
    this.drain()
  }

  /** Resolves with the function that gives the slot back (call it once). */
  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted)
      return Promise.reject(abortError())
    return new Promise((resolve, reject) => {
      const entry: { go: () => void, signal?: AbortSignal } = { signal, go: () => {} }
      const onAbort = () => {
        const i = this.waiting.indexOf(entry)
        if (i >= 0)
          this.waiting.splice(i, 1)
        reject(abortError())
      }
      entry.go = () => {
        signal?.removeEventListener('abort', onAbort)
        this.used++
        let given = false
        resolve(() => {
          if (given)
            return
          given = true
          this.used--
          this.drain()
        })
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiting.push(entry)
      this.drain()
    })
  }

  private drain() {
    while (this.used < this.max && this.waiting.length)
      this.waiting.shift()!.go()
  }
}

// ─── Routes ──────────────────────────────────────────────────────────────────

/** How one request through a route went. */
export type RouteOutcome = { ok: true, bytes: number, ms: number } | { ok: false, error: string }

/**
 * Which route each request goes through: null is the proxy's own choice
 * (the Network settings), anything else names one (`direct`, a proxy
 * profile), see downloadRoutes.ts. Told how every request went, so it can
 * move away from a route that fails or is slow.
 */
export interface RoutePlanner {
  pick: (thread: number) => string | null
  report: (route: string | null, outcome: RouteOutcome) => void
  /** A line for the Downloads page: which route is used now, and why. */
  describe?: () => string | null
}

export const defaultRoute: RoutePlanner = { pick: () => null, report: () => {} }

// ─── The download ────────────────────────────────────────────────────────────

/** Asks for bytes `start` to `end` (inclusive; null for to the end) through `route`. */
export type FetchRange = (req: { start: number, end: number | null, route: string | null }, signal: AbortSignal) => Promise<Response>

/** What the first answer said about the file. */
export interface DownloadHead {
  /** In bytes, or null when the host didn't say. */
  total: number | null
  type: string | null
  /** The host answers range requests: several connections, and resuming without starting over. */
  ranges: boolean
  etag: string | null
  lastModified: string | null
}

export interface DownloadSink {
  write: (chunk: Uint8Array) => Promise<void>
}

export type ThreadState = 'waiting' | 'connecting' | 'receiving' | 'retrying' | 'idle' | 'done'

/** One connection, as the Downloads page shows it. */
export interface ThreadInfo {
  id: number
  state: ThreadState
  /** The piece it works on: first and last byte (null: to the end), and how much of it has come. */
  start: number
  end: number | null
  received: number
  speed: number
  route: string | null
  /** Tries at this piece: 1 the first time. */
  attempt: number
  error?: string
  /** Pieces its connection has carried one after another (the backend's engine, which keeps one per thread). */
  carried?: number
}

export type PieceState = 'pending' | 'active' | 'done' | 'written'

export interface PieceInfo {
  start: number
  end: number | null
  received: number
  state: PieceState
}

export interface DownloadSnapshot {
  total: number | null
  /** On disk, in order from the start: where a resume continues. */
  written: number
  /** Come in so far, held in memory included: what the progress bar shows. */
  received: number
  speed: number
  ranges: boolean
  threads: ThreadInfo[]
  pieces: PieceInfo[]
}

export interface SegmentedOptions {
  /** Connections at most (1 is the old single stream). */
  threads: number
  signal: AbortSignal
  /** Bytes already on disk from an earlier try: the download continues from here. */
  startAt?: number
  /** What the earlier try was downloading, to be sure a resume continues the same file. */
  expect?: Pick<DownloadHead, 'total' | 'etag' | 'lastModified'>
  /** Tries again per piece after the first (0 for a one-time address, a packaged stream's file). */
  retries?: number
  limiter?: RateLimiter
  slots?: Slots
  routes?: RoutePlanner
  /** For tests. */
  pieceSize?: number
  windowBytes?: number
}

/** The host sent another file than the one this download started with. */
export class DownloadChangedError extends Error {
  override name = 'DownloadChangedError'
}

/** Writing to the disk failed (full, gone, refused): the file can't be continued. */
export class DiskWriteError extends Error {
  override name = 'DiskWriteError'
  constructor(readonly cause: unknown) {
    super(`Could not write the file: ${(cause as Error | null)?.message ?? 'the disk refused'}`)
  }
}

/** A host's answer other than the bytes asked for. */
export class HttpStatusError extends Error {
  override name = 'HttpStatusError'
  constructor(readonly status: number) {
    super(`The video answered HTTP ${status}`)
  }
}

interface Piece {
  start: number
  /** Inclusive; Infinity while the size is unknown. A split moves it earlier. */
  end: number
  received: number
  state: PieceState
  buffer: Uint8Array[]
  buffered: number
}

interface ThreadRun extends ThreadInfo {
  meter: SpeedMeter
}

/** "bytes 0-99/1000" (or a star for the range, on a 416) as numbers; null for anything else. */
export function parseContentRange(header: string | null): { start: number | null, end: number | null, total: number | null } | null {
  const m = /^bytes\s+(?:(\d+)-(\d+)|\*)\/(\d+|\*)$/i.exec(header?.trim() ?? '')
  if (!m)
    return null
  return {
    start: m[1] === undefined ? null : Number(m[1]),
    end: m[2] === undefined ? null : Number(m[2]),
    total: m[3] === '*' ? null : Number(m[3]),
  }
}

/** Pieces for `bytes` over `threads` connections: about eight a connection, inside the limits. */
export function planPieceSize(bytes: number, threads: number): { pieceSize: number, windowBytes: number } {
  let pieceSize = Math.min(MAX_PIECE, Math.max(MIN_PIECE, Math.ceil(bytes / (threads * 8))))
  const windowBytes = Math.min(WINDOW_CAP, Math.max(8 * MiB, pieceSize * (threads + 2)))
  if (pieceSize * (threads + 1) > windowBytes)
    pieceSize = Math.max(MIN_PIECE, Math.floor(windowBytes / (threads + 1)))
  return { pieceSize, windowBytes }
}

function join(parts: Uint8Array[], size: number): Uint8Array {
  if (parts.length === 1)
    return parts[0]
  const out = new Uint8Array(size)
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}

/**
 * A request, given up when `signal` aborts even if the fetch behind it
 * doesn't listen (a native shim): a turn or a connection must never stay
 * taken by a request nobody waits for.
 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted)
    return Promise.reject(abortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (v) => {
        signal.removeEventListener('abort', onAbort)
        resolve(v)
      },
      (e) => {
        signal.removeEventListener('abort', onAbort)
        reject(e)
      },
    )
  })
}

/** A signal that aborts with `parent`, and on its own; `done` lets go of the parent. */
function childSignal(parent: AbortSignal) {
  const ctl = new AbortController()
  const on = () => ctl.abort(parent.reason)
  if (parent.aborted)
    on()
  else
    parent.addEventListener('abort', on, { once: true })
  return { ctl, done: () => parent.removeEventListener('abort', on) }
}

export class SegmentedDownload {
  head: DownloadHead | null = null
  /** On disk, in order from the start. */
  written: number
  private readonly startAt: number
  private readonly retries: number
  private readonly limiter: RateLimiter | null
  private readonly slots: Slots | null
  private readonly routes: RoutePlanner
  /** Stops everything: the caller's signal, or a failure here. */
  private readonly inner: { ctl: AbortController, done: () => void }
  private pieces: Piece[] = []
  private writeIndex = 0
  private threads: ThreadRun[] = []
  private first: { res: Response, release: () => void, route: string | null, at: number } | null = null
  private failure: unknown = null
  private waiters: (() => void)[] = []
  private pumping = false
  private dirty = false
  /** Once stopping: the head piece goes to disk to its last byte, whatever its size. */
  private flushing = false
  private sink: DownloadSink | null = null
  private windowBytes = WINDOW_CAP
  private sessionBytes = 0
  private meter = new SpeedMeter()

  constructor(private readonly fetchRange: FetchRange, private readonly opts: SegmentedOptions) {
    this.startAt = Math.max(0, opts.startAt ?? 0)
    this.written = this.startAt
    this.retries = opts.retries ?? RETRY_MS.length
    this.limiter = opts.limiter ?? null
    this.slots = opts.slots ?? null
    this.routes = opts.routes ?? defaultRoute
    this.inner = childSignal(opts.signal)
  }

  private get signal() {
    return this.inner.ctl.signal
  }

  private get stopped() {
    return this.signal.aborted
  }

  private async acquire(): Promise<() => void> {
    return this.slots ? this.slots.acquire(this.signal) : () => {}
  }

  /**
   * Ask for the file from where it is to go on, and say what it is. The
   * answer is kept as the first connection's first piece.
   */
  async open(): Promise<DownloadHead> {
    const route = this.routes.pick(0)
    const release = await this.acquire()
    const at = performance.now()
    let res: Response
    try {
      res = await untilAborted(this.fetchRange({ start: this.startAt, end: null, route }, this.signal), this.signal)
    }
    catch (e) {
      release()
      if (!this.stopped)
        this.routes.report(route, { ok: false, error: (e as Error)?.message ?? 'failed' })
      throw this.stopped ? abortError() : e
    }
    const drop = () => {
      res.body?.cancel().catch(() => {})
      release()
    }
    const header = (k: string) => res.headers.get(k)
    let total: number | null
    let ranges: boolean
    if (res.status === 206) {
      const cr = parseContentRange(header('content-range'))
      if (!cr || cr.start !== this.startAt) {
        drop()
        throw new Error('The host answered with another part of the file than the one asked for')
      }
      total = cr.total
      ranges = true
    }
    else if (res.status === 416 && this.startAt > 0 && parseContentRange(header('content-range'))?.total === this.startAt) {
      // A resume of a file that was all there already.
      drop()
      this.head = { total: this.startAt, type: null, ranges: true, etag: this.opts.expect?.etag ?? null, lastModified: this.opts.expect?.lastModified ?? null }
      return this.head
    }
    else if (res.ok && res.body) {
      ranges = false
      const length = Number(header('content-length'))
      total = length > 0 ? length : null
    }
    else {
      drop()
      this.routes.report(route, { ok: false, error: `HTTP ${res.status}` })
      throw new HttpStatusError(res.status)
    }
    const head: DownloadHead = { total, type: header('content-type'), ranges, etag: header('etag'), lastModified: header('last-modified') }
    const expect = this.opts.expect
    if (expect) {
      const changed = (expect.total !== null && head.total !== null && expect.total !== head.total)
        || (!!expect.etag && !!head.etag && expect.etag !== head.etag)
        || (!!expect.lastModified && !!head.lastModified && expect.lastModified !== head.lastModified)
      if (changed) {
        drop()
        throw new DownloadChangedError('The file on the host is not the one this download started with. Start it again from the beginning.')
      }
    }
    this.head = head
    this.first = { res, release, route, at }
    return head
  }

  /** Let go of what open() took, when run() will not follow. */
  close() {
    this.first?.res.body?.cancel().catch(() => {})
    this.first?.release()
    this.first = null
    this.inner.done()
  }

  /**
   * Download the rest into `sink`. Resolves once every byte is written;
   * rejects on failure or when stopped, with everything that came in order
   * written first (`written` says how far that is).
   */
  async run(sink: DownloadSink): Promise<void> {
    const head = this.head
    if (!head)
      throw new Error('open() first')
    this.sink = sink
    const end = head.total === null ? Infinity : head.total - 1
    if (!this.first || this.startAt > end) {
      this.first?.release()
      this.first = null
      return
    }
    const left = end - this.startAt + 1
    const multi = head.ranges && Number.isFinite(end) && this.opts.threads > 1 && left > 2 * MIN_PIECE
    if (!multi) {
      this.pieces = [{ start: this.startAt, end, received: 0, state: 'pending', buffer: [], buffered: 0 }]
    }
    else {
      const plan = planPieceSize(left, this.opts.threads)
      const pieceSize = this.opts.pieceSize ?? plan.pieceSize
      this.windowBytes = this.opts.windowBytes ?? plan.windowBytes
      for (let s = this.startAt; s <= end; s += pieceSize)
        this.pieces.push({ start: s, end: Math.min(end, s + pieceSize - 1), received: 0, state: 'pending', buffer: [], buffered: 0 })
    }
    const count = multi ? Math.min(this.opts.threads, this.pieces.length) : 1
    for (let id = 0; id < count; id++)
      this.threads.push({ id, state: 'waiting', start: 0, end: null, received: 0, speed: 0, route: null, attempt: 0, meter: new SpeedMeter() })

    await Promise.all(this.threads.map(t => this.loop(t)))
    if (!this.failure && !this.stopped)
      await this.drained()
    if (this.failure || this.stopped) {
      // Whatever came in order goes to disk before saying so: it is what a resume continues from.
      this.flushing = true
      this.pump()
      await this.drained(true)
      this.inner.done()
      throw this.failure ?? abortError()
    }
    this.inner.done()
  }

  /** How it stands, for the page (copied, so it can be kept). */
  snapshot(): DownloadSnapshot {
    const head = this.head
    return {
      total: head?.total ?? null,
      written: this.written,
      received: this.startAt + this.sessionBytes,
      speed: this.meter.bps,
      ranges: head?.ranges ?? false,
      threads: this.threads.map(t => ({
        id: t.id,
        state: t.state,
        start: t.start,
        end: t.end,
        received: t.received,
        speed: t.state === 'receiving' || t.state === 'connecting' ? t.meter.bps : 0,
        route: t.route,
        attempt: t.attempt,
        ...(t.error ? { error: t.error } : {}),
      })),
      pieces: this.pieces.map(p => ({ start: p.start, end: Number.isFinite(p.end) ? p.end : null, received: p.received, state: p.state })),
    }
  }

  // ─── Connections ───────────────────────────────────────────────────────────

  private fail(e: unknown) {
    if (!this.failure && !(this.stopped && (e as Error)?.name === 'AbortError'))
      this.failure = e
    if (!this.stopped)
      this.inner.ctl.abort()
    this.notify()
  }

  private notify() {
    const w = this.waiters
    this.waiters = []
    for (const go of w)
      go()
  }

  private changed(): Promise<void> {
    return new Promise(resolve => this.waiters.push(resolve))
  }

  private async loop(t: ThreadRun) {
    try {
      if (t.id === 0 && this.first) {
        const given = this.first
        this.first = null
        this.pieces[0].state = 'active'
        await this.fetchPiece(t, this.pieces[0], given)
      }
      for (;;) {
        if (this.stopped)
          return
        const next = this.claim()
        if (next === 'wait') {
          t.state = 'idle'
          t.error = undefined
          await this.changed()
          continue
        }
        if (!next) {
          t.state = 'done'
          return
        }
        await this.fetchPiece(t, next)
      }
    }
    catch (e) {
      this.fail(e)
    }
    finally {
      if (t.state !== 'done')
        t.state = this.failure || this.stopped ? 'idle' : 'done'
    }
  }

  /** The next piece for a connection with nothing to do; 'wait' while the window is full, null when there is nothing left. */
  private claim(): Piece | 'wait' | null {
    const headPiece = this.pieces[this.writeIndex]
    if (!headPiece)
      return null
    const limit = headPiece.start + this.windowBytes
    const pending = this.pieces.find(p => p.state === 'pending')
    if (pending && pending.start < limit) {
      pending.state = 'active'
      return pending
    }
    // Take over the back half of the piece with the most left, if that is worth a connection.
    let victim: Piece | null = null
    let most = 2 * MIN_PIECE - 1
    for (const p of this.pieces) {
      if (p.state !== 'active' || p.start >= limit || !Number.isFinite(p.end))
        continue
      const left = p.end - (p.start + p.received) + 1
      if (left > most) {
        most = left
        victim = p
      }
    }
    if (victim) {
      const from = victim.start + victim.received
      const mid = from + Math.floor(most / 2)
      const half: Piece = { start: mid, end: victim.end, received: 0, state: 'active', buffer: [], buffered: 0 }
      victim.end = mid - 1
      this.pieces.splice(this.pieces.indexOf(victim) + 1, 0, half)
      return half
    }
    return pending ? 'wait' : null
  }

  private async fetchPiece(t: ThreadRun, p: Piece, given?: { res: Response, release: () => void, route: string | null, at: number }) {
    const ranges = this.head!.ranges
    t.attempt = 0
    t.error = undefined
    for (;;) {
      if (this.stopped)
        throw abortError()
      const from = p.start + p.received
      if (from > p.end)
        break
      t.attempt++
      t.start = p.start
      t.end = Number.isFinite(p.end) ? p.end : null
      t.received = p.received
      let release: () => void = () => {}
      let route: string | null = null
      let res: Response | null = null
      let at = performance.now()
      if (given) {
        ({ res, release, route, at } = given)
        given = undefined
        t.route = route
      }
      const sub = childSignal(this.signal)
      let got = 0
      try {
        if (!res) {
          t.state = 'waiting'
          release = await this.acquire()
          route = this.routes.pick(t.id)
          t.route = route
          t.state = 'connecting'
          at = performance.now()
          // Without ranges, the file comes from its first byte every time: what is there already is skipped.
          res = await untilAborted(this.fetchRange({ start: ranges ? from : 0, end: ranges && Number.isFinite(p.end) ? p.end : null, route }, sub.ctl.signal), sub.ctl.signal)
          this.check(res, ranges ? from : 0)
        }
        let skip = ranges ? 0 : from
        // Left to the proxy: the way it took, where it says (X-PH-Route), for the page only.
        const taken = res.headers.get('X-PH-Route')
        t.route = route ?? (taken && taken !== 'default' ? taken : null)
        t.state = 'receiving'
        const reader = res.body!.getReader()
        let ended = false
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) {
              ended = true
              break
            }
            let chunk = value
            if (skip) {
              if (chunk.byteLength <= skip) {
                skip -= chunk.byteLength
                continue
              }
              chunk = chunk.subarray(skip)
              skip = 0
            }
            if (this.limiter)
              await this.limiter.take(chunk.byteLength, sub.ctl.signal)
            if (this.stopped)
              throw abortError()
            // A split while this waited can have moved the piece's end.
            const room = p.end - (p.start + p.received) + 1
            if (room <= 0)
              break
            if (chunk.byteLength > room)
              chunk = chunk.subarray(0, room)
            this.accept(t, p, chunk)
            got += chunk.byteLength
            if (p.start + p.received > p.end)
              break
          }
        }
        finally {
          if (!ended)
            reader.cancel().catch(() => {})
        }
        if (!Number.isFinite(p.end) && ended) {
          // The size was never said: the end of the answer is the end of the file.
          p.end = p.start + p.received - 1
          this.head!.total = p.end + 1
        }
        if (p.start + p.received <= p.end)
          throw new Error('The connection closed before the piece was all there')
        release()
        this.routes.report(route, { ok: true, bytes: got, ms: performance.now() - at })
        break
      }
      catch (e) {
        release()
        sub.ctl.abort()
        if (this.stopped)
          throw abortError()
        if (e instanceof DownloadChangedError || e instanceof DiskWriteError)
          throw e
        // An address that expired or is refused won't come back by waiting: say so now, and a resume asks for a new one.
        if (e instanceof HttpStatusError && GONE.includes(e.status))
          throw e
        const message = (e as Error | null)?.message ?? 'The connection failed'
        this.routes.report(route, { ok: false, error: message })
        // Without ranges there is nothing to continue from but the start; a one-time address has no second try.
        if (t.attempt > this.retries)
          throw e
        t.state = 'retrying'
        t.error = message
        await pause(RETRY_MS[Math.min(t.attempt - 1, RETRY_MS.length - 1)], this.signal)
      }
      finally {
        sub.done()
      }
    }
    p.state = 'done'
    t.received = p.received
    this.pump()
  }

  /** A later answer must be the part asked for, of the same file. */
  private check(res: Response, from: number) {
    const head = this.head!
    if (head.ranges) {
      if (res.status !== 206)
        throw res.ok ? new Error('The host stopped answering for parts of the file') : new HttpStatusError(res.status)
      const cr = parseContentRange(res.headers.get('content-range'))
      if (!cr || cr.start !== from)
        throw new Error('The host answered with another part of the file than the one asked for')
      if (head.total !== null && cr.total !== null && cr.total !== head.total)
        throw new DownloadChangedError('The file on the host changed size mid-way. Start it again from the beginning.')
    }
    else if (!res.ok || !res.body) {
      throw new HttpStatusError(res.status)
    }
    const etag = res.headers.get('etag')
    if (head.etag && etag && etag !== head.etag)
      throw new DownloadChangedError('The file on the host changed mid-way. Start it again from the beginning.')
  }

  private accept(t: ThreadRun, p: Piece, chunk: Uint8Array) {
    p.received += chunk.byteLength
    p.buffer.push(chunk)
    p.buffered += chunk.byteLength
    t.received = p.received
    t.meter.add(chunk.byteLength)
    this.meter.add(chunk.byteLength)
    this.sessionBytes += chunk.byteLength
    if (p === this.pieces[this.writeIndex])
      this.pump()
  }

  // ─── The disk ──────────────────────────────────────────────────────────────

  /** Write what can be written, in order; one writer at a time. */
  private pump() {
    this.dirty = true
    if (this.pumping)
      return
    this.pumping = true
    void this.pumpLoop()
  }

  private async pumpLoop() {
    for (;;) {
      this.dirty = false
      const p = this.pieces[this.writeIndex]
      if (!p)
        break
      const finished = p.state === 'done'
      if (p.buffered && (finished || this.flushing || p.buffered >= MIN_WRITE)) {
        const data = join(p.buffer, p.buffered)
        p.buffer = []
        p.buffered = 0
        try {
          await this.sink!.write(data)
        }
        catch (e) {
          this.pumping = false
          this.fail(new DiskWriteError(e))
          return
        }
        this.written += data.byteLength
        continue
      }
      if (finished && !p.buffered) {
        p.state = 'written'
        this.writeIndex++
        // The window moved: a connection waiting for it may start.
        this.notify()
        continue
      }
      if (!this.dirty)
        break
    }
    this.pumping = false
    this.notify()
  }

  /** Until everything that can go to disk has (all of it, or once stopping, the head's run). */
  private async drained(stopping = false) {
    for (;;) {
      const done = this.writeIndex >= this.pieces.length
      if (!this.pumping && (done || stopping || this.failure || this.stopped))
        return
      await this.changed()
    }
  }
}
