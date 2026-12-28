import type { FetchRange } from '~/lib/segmentedDownload'
import { describe, expect, it } from 'vitest'
import { allRoutes, autoRoutes, cleanRouteMode, plannerFor, routeChoices } from '~/lib/downloadRoutes'
import { DownloadChangedError, MiB, parseContentRange, planPieceSize, RateLimiter, SegmentedDownload, Slots } from '~/lib/segmentedDownload'

const KiB = 1024

/** A file whose every byte says where it is, so any mix-up shows. */
function fileOf(size: number) {
  const out = new Uint8Array(size)
  for (let i = 0; i < size; i++)
    out[i] = (i * 31 + (i >> 8)) & 0xFF
  return out
}

/** Whether two byte runs are the same (toEqual on megabytes is far too slow). */
function same(a: Uint8Array, b: Uint8Array) {
  if (a.byteLength !== b.byteLength)
    return false
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i])
      return false
  }
  return true
}

interface ServerOptions {
  ranges?: boolean
  etag?: string
  /** Break the answer that reaches this byte, this many times. */
  breakAt?: { offset: number, times: number }
  chunk?: number
}

/**
 * A host in memory: answers ranges (or not), in chunks, a tick apart, and
 * counts how many answers are open at once.
 */
function server(data: Uint8Array, o: ServerOptions = {}) {
  const ranges = o.ranges ?? true
  const chunk = o.chunk ?? 64 * KiB
  const stats = { open: 0, maxOpen: 0, requests: [] as { start: number, end: number | null, route: string | null }[] }
  const fetchRange: FetchRange = async (r, signal) => {
    stats.requests.push(r)
    const from = ranges ? r.start : 0
    const to = ranges && r.end !== null ? Math.min(r.end, data.length - 1) : data.length - 1
    let at = from
    let closed = false
    stats.open++
    stats.maxOpen = Math.max(stats.maxOpen, stats.open)
    const close = () => {
      if (!closed) {
        closed = true
        stats.open--
      }
    }
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        signal.addEventListener('abort', () => {
          close()
          try {
            c.error(new DOMException('Aborted', 'AbortError'))
          }
          catch {}
        }, { once: true })
      },
      async pull(c) {
        await new Promise(resolve => setTimeout(resolve, 0))
        if (closed)
          return
        if (at > to) {
          close()
          c.close()
          return
        }
        const end = Math.min(to + 1, at + chunk)
        if (o.breakAt && o.breakAt.times > 0 && at <= o.breakAt.offset && o.breakAt.offset < end) {
          o.breakAt.times--
          // Up to the break, then the connection drops.
          if (o.breakAt.offset > at)
            c.enqueue(data.slice(at, o.breakAt.offset))
          close()
          c.error(new TypeError('network error'))
          return
        }
        c.enqueue(data.slice(at, end))
        at = end
      },
      cancel() {
        close()
      },
    })
    const headers: Record<string, string> = { 'content-type': 'video/mp4' }
    if (o.etag)
      headers.etag = o.etag
    if (ranges)
      headers['content-range'] = `bytes ${from}-${to}/${data.length}`
    headers['content-length'] = String(to - from + 1)
    return { status: ranges ? 206 : 200, ok: true, body, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null } } as unknown as Response
  }
  return { fetchRange, stats }
}

/** A disk in memory that checks every write lands right after the one before. */
function disk(startAt = 0, prefix?: Uint8Array) {
  const parts: Uint8Array[] = prefix ? [prefix.slice(0, startAt)] : []
  let size = startAt
  return {
    sink: { write: async (c: Uint8Array) => {
      parts.push(c.slice())
      size += c.byteLength
    } },
    get size() {
      return size
    },
    bytes() {
      const out = new Uint8Array(size)
      let at = 0
      for (const p of parts) {
        out.set(p, at)
        at += p.byteLength
      }
      return out
    },
  }
}

const small = { pieceSize: 256 * KiB, windowBytes: 1 * MiB }

describe('a download over several connections', () => {
  it('puts the file together exactly, over several connections at once', async () => {
    const data = fileOf(5 * MiB + 1234)
    const host = server(data)
    const engine = new SegmentedDownload(host.fetchRange, { threads: 4, signal: new AbortController().signal, ...small })
    const head = await engine.open()
    expect(head).toMatchObject({ total: data.length, ranges: true, type: 'video/mp4' })
    const out = disk()
    await engine.run(out.sink)
    expect(same(out.bytes(), data)).toBe(true)
    expect(engine.written).toBe(data.length)
    expect(host.stats.maxOpen).toBeGreaterThan(1)
    expect(host.stats.maxOpen).toBeLessThanOrEqual(4)
    const snap = engine.snapshot()
    expect(snap.pieces.every(p => p.state === 'written')).toBe(true)
    expect(snap.threads).toHaveLength(4)
  })

  it('never starts a piece far past what is on disk', async () => {
    const data = fileOf(6 * MiB)
    const host = server(data)
    let engine: SegmentedDownload | null = null
    const watched: FetchRange = async (r, s) => {
      if (engine && r.start > 0)
        expect(r.start).toBeLessThan(engine.written + small.windowBytes + small.pieceSize)
      return host.fetchRange(r, s)
    }
    engine = new SegmentedDownload(watched, { threads: 4, signal: new AbortController().signal, ...small })
    await engine.open()
    const out = disk()
    await engine.run(out.sink)
    expect(same(out.bytes(), data)).toBe(true)
  })

  it('asks for a broken piece again from where it stopped', async () => {
    const data = fileOf(3 * MiB)
    const host = server(data, { breakAt: { offset: 1 * MiB + 1000, times: 1 } })
    const engine = new SegmentedDownload(host.fetchRange, { threads: 3, signal: new AbortController().signal, ...small })
    await engine.open()
    const out = disk()
    await engine.run(out.sink)
    expect(same(out.bytes(), data)).toBe(true)
    // The retry starts where the break was, not at the piece's start.
    expect(host.stats.requests.some(r => r.start === 1 * MiB + 1000)).toBe(true)
  }, 10_000)

  it('keeps what came in order when it fails, and a resume finishes the same file', async () => {
    const data = fileOf(4 * MiB)
    const broken = server(data, { breakAt: { offset: 2 * MiB + 77, times: 99 } })
    const first = new SegmentedDownload(broken.fetchRange, { threads: 3, signal: new AbortController().signal, retries: 0, ...small })
    const head = await first.open()
    const out = disk()
    await expect(first.run(out.sink)).rejects.toThrow('network error')
    // What is on disk is the file's start, unbroken.
    expect(first.written).toBe(out.size)
    expect(first.written).toBeGreaterThan(0)
    expect(first.written).toBeLessThanOrEqual(2 * MiB + 77)
    expect(same(out.bytes(), data.slice(0, first.written))).toBe(true)

    const healthy = server(data)
    const again = new SegmentedDownload(healthy.fetchRange, { threads: 3, signal: new AbortController().signal, startAt: first.written, expect: head, ...small })
    await again.open()
    expect(healthy.stats.requests[0].start).toBe(first.written)
    await again.run(out.sink)
    expect(same(out.bytes(), data)).toBe(true)
  })

  it('a host without ranges gets one connection, and a resume skips what is there', async () => {
    const data = fileOf(3 * MiB)
    const host = server(data, { ranges: false })
    const engine = new SegmentedDownload(host.fetchRange, { threads: 4, signal: new AbortController().signal, startAt: 1 * MiB, ...small })
    const head = await engine.open()
    expect(head.ranges).toBe(false)
    const out = disk(1 * MiB, data)
    await engine.run(out.sink)
    expect(same(out.bytes(), data)).toBe(true)
    expect(host.stats.maxOpen).toBe(1)
  })

  it('will not put two different files together on a resume', async () => {
    const host = server(fileOf(3 * MiB), { etag: '"new"' })
    const engine = new SegmentedDownload(host.fetchRange, { threads: 2, signal: new AbortController().signal, startAt: MiB, expect: { total: 3 * MiB, etag: '"old"', lastModified: null } })
    await expect(engine.open()).rejects.toBeInstanceOf(DownloadChangedError)
    const sized = new SegmentedDownload(server(fileOf(2 * MiB)).fetchRange, { threads: 2, signal: new AbortController().signal, startAt: MiB, expect: { total: 3 * MiB, etag: null, lastModified: null } })
    await expect(sized.open()).rejects.toBeInstanceOf(DownloadChangedError)
  })

  it('stops when told, with what came in order written', async () => {
    const data = fileOf(4 * MiB)
    const host = server(data)
    const ctl = new AbortController()
    const engine = new SegmentedDownload(host.fetchRange, { threads: 3, signal: ctl.signal, ...small })
    await engine.open()
    const out = disk()
    const running = engine.run(out.sink)
    setTimeout(() => ctl.abort(), 15)
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    expect(same(out.bytes(), data.slice(0, engine.written))).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(host.stats.open).toBe(0)
  })

  it('shares the connections it is allowed between downloads', async () => {
    const slots = new Slots(3)
    const data = fileOf(3 * MiB)
    const host = server(data)
    const run = async () => {
      const e = new SegmentedDownload(host.fetchRange, { threads: 3, signal: new AbortController().signal, slots, ...small })
      await e.open()
      const out = disk()
      await e.run(out.sink)
      return out.bytes()
    }
    const [a, b] = await Promise.all([run(), run()])
    expect(same(a, data)).toBe(true)
    expect(same(b, data)).toBe(true)
    expect(host.stats.maxOpen).toBeLessThanOrEqual(3)
  })
})

describe('the pieces of the machinery', () => {
  it('reads Content-Range', () => {
    expect(parseContentRange('bytes 0-99/1000')).toEqual({ start: 0, end: 99, total: 1000 })
    expect(parseContentRange('bytes */1000')).toEqual({ start: null, end: null, total: 1000 })
    expect(parseContentRange('bytes 5-9/*')).toEqual({ start: 5, end: 9, total: null })
    expect(parseContentRange('nonsense')).toBeNull()
  })

  it('sizes pieces so a window holds one for every connection', () => {
    const { pieceSize, windowBytes } = planPieceSize(2 * 1024 * MiB, 4)
    expect(windowBytes).toBeLessThanOrEqual(48 * MiB)
    expect(pieceSize * 5).toBeLessThanOrEqual(windowBytes)
    expect(planPieceSize(3 * MiB, 4).pieceSize).toBe(MiB)
  })

  it('holds back to the speed limit', async () => {
    let now = 0
    const limiter = new RateLimiter(() => now)
    limiter.setLimit(100 * KiB)
    const t0 = performance.now()
    await limiter.take(64 * KiB)
    // The first burst passes; the next 64 KB is owed and waited for.
    await limiter.take(64 * KiB)
    expect(performance.now() - t0).toBeGreaterThan(200)
    limiter.setLimit(0)
    now += 1
    const t1 = performance.now()
    await limiter.take(10 * MiB)
    expect(performance.now() - t1).toBeLessThan(50)
  })

  it('gives slots in turn and takes back one that was waited for in vain', async () => {
    const slots = new Slots(1)
    const first = await slots.acquire()
    const ctl = new AbortController()
    const second = slots.acquire(ctl.signal)
    ctl.abort()
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    const third = slots.acquire()
    first()
    const release = await third
    expect(slots.inUse).toBe(1)
    release()
    expect(slots.inUse).toBe(0)
  })
})

describe('routes for a download', () => {
  const routes = [{ id: 'direct', label: 'Direct' }, { id: 'p1', label: 'Proxy 1' }, { id: 'p2', label: 'Proxy 2' }]

  it('keeps every connection on one route, slow or fast, and moves only after two failures in a row', () => {
    const plan = autoRoutes(routes)
    expect([0, 1, 2].map(t => plan.pick(t))).toEqual(['direct', 'direct', 'direct'])
    // Slow is no reason to move.
    plan.report('direct', { ok: true, bytes: 100 * 1024, ms: 10_000 })
    expect(plan.pick(1)).toBe('direct')
    // One failure between answers is not either.
    plan.report('direct', { ok: false, error: 'timeout' })
    plan.report('direct', { ok: true, bytes: MiB, ms: 1000 })
    plan.report('direct', { ok: false, error: 'timeout' })
    expect(plan.pick(0)).toBe('direct')
    plan.report('direct', { ok: false, error: 'timeout' })
    expect([0, 1, 2].map(t => plan.pick(t))).toEqual(['p1', 'p1', 'p1'])
    expect(plan.describe?.()).toBe('Proxy 1 (Direct stopped working)')
  })

  it('reads old route choices as automatic', () => {
    expect(cleanRouteMode('default')).toBe('auto')
    expect(cleanRouteMode('fastest')).toBe('auto')
    expect(cleanRouteMode('all')).toBe('all')
    expect(cleanRouteMode('via:p2')).toBe('via:p2')
    expect(cleanRouteMode('via:bad id')).toBe('auto')
  })

  it('pins one route when it is chosen, and falls back to automatic when it is not on', () => {
    expect([0, 1, 2].map(t => plannerFor('via:p2', routes).pick(t))).toEqual(['p2', 'p2', 'p2'])
    expect(plannerFor('via:gone', routes).pick(0)).toBe('direct')
    expect(routeChoices(routes, 'via:gone').map(o => o.value)).toEqual(['auto', 'via:direct', 'via:p1', 'via:p2', 'via:gone', 'all'])
  })

  it('spreads connections over every route, dropping one that keeps failing', () => {
    const plan = allRoutes(routes)
    expect([0, 1, 2].map(t => plan.pick(t))).toEqual(['direct', 'p1', 'p2'])
    plan.report('p1', { ok: false, error: 'refused' })
    plan.report('p1', { ok: false, error: 'refused' })
    expect([0, 1, 2, 3].map(t => plan.pick(t))).toEqual(['direct', 'p2', 'direct', 'p2'])
  })

  it('leaves the choice to the proxy without routes', () => {
    expect(plannerFor('auto', null).pick(0)).toBeNull()
    expect(plannerFor('all', [routes[0]]).pick(0)).toBeNull()
  })
})
