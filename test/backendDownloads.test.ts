// @vitest-environment node
import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sameItem } from '../es-proxy.mjs'
import { addRange, autoRoutes, checkContainer, checkName, cleanPrefs, cleanRoute, containerOf, createDownloads, createHostGate, etagMd5, gapsOf, hostKeyOf, isWebPage, openPartFile, parseContentRange, planPieces, retryAfterMs, spotWindows, subtractRange, withContainerExt } from '../server/downloads.mjs'

const MiB = 1024 * 1024
const FAST = { retryMs: [5, 5, 5], stallMs: 2000, headersMs: 2000, raceBytes: 256 * 1024, raceMs: 1500 }

interface Host {
  base: string
  /** Every Range asked for, in order. */
  asked: string[]
  /** The same, with the connection each came on: "<connection> <key> <range>". */
  onSocket: string[]
  /** 429s sent, and the most answers that were being sent at once. */
  stats: { refused: number, peak: number }
  vias: string[]
  served: string[]
  /** Each request's `conn` (one of a download's connections), in the order they came. */
  conns: string[]
  close: () => Promise<void>
  /** Change how it answers from now on. */
  set: (o: Partial<HostOptions>) => void
  /** Cut every open connection, as a network that drops. */
  drop: () => void
}
interface HostOptions {
  /** Keys it serves, and the bytes of each. */
  files: Record<string, Buffer>
  /** Answer with this status for every key (a dead host). */
  status?: number
  /** Answer 410 for these keys (expired). */
  gone?: string[]
  /** Send the whole file, ignoring Range. */
  noRanges?: boolean
  /** Send at most this many bytes a second on each connection. */
  bps?: number
  /** The same, for the requests that came by one route (`?via=`). */
  bpsVia?: Record<string, number>
  etag?: string
  /** Flip the byte at this offset in the first answer that carries it (a piece that came wrong once). */
  corruptOnce?: number
  /** Refuse with 429 "error-connectionsLimit" past this many answers at once, as Gofile does. */
  maxConnections?: number
  /** Refuse past maxConnections the way Pixeldrain does for a free account: 403 "max_concurrent_downloads". */
  limitAs403?: boolean
  /** The Content-Type for these keys (a web page where the video should be). */
  types?: Record<string, string>
  /** Never answer the n-th request (from 0) that came by this route (`?via=`): a route that hangs. */
  hang?: (via: string, n: number) => boolean
  /** Answer 509 for the requests by these routes ('' for none named), as /media does for MEGA's used-up quota: the seconds until it resets, or null. */
  quota?: Record<string, number | null>
}

/** A small whole MP4 whose video track says that picture size: ftyp, moov (mvhd, a video trak), mdat. */
function vrMp4(w: number, h: number): Buffer {
  const box = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts)
    const head = Buffer.alloc(8)
    head.writeUInt32BE(8 + body.length)
    head.write(type, 4, 'latin1')
    return Buffer.concat([head, body])
  }
  const tkhd = Buffer.alloc(84)
  tkhd.writeUInt32BE(w * 65536, 76)
  tkhd.writeUInt32BE(h * 65536, 80)
  const hdlr = Buffer.alloc(25)
  hdlr.write('vide', 8, 'latin1')
  const mvhd = Buffer.alloc(100)
  const ftyp = box('ftyp', Buffer.from('isom\0\0\x02\0', 'latin1'), Buffer.from('isomiso2mp41', 'latin1'))
  const moov = box('moov', box('mvhd', mvhd), box('trak', box('tkhd', tkhd), box('mdia', box('hdlr', hdlr))))
  return Buffer.concat([ftyp, moov, box('mdat', crypto.randomBytes(2 * MiB))])
}

/** A ranged file server standing in for the proxy's /media. */
async function host(opts: HostOptions): Promise<Host> {
  let o = { ...opts }
  const asked: string[] = []
  const onSocket: string[] = []
  const ids = new WeakMap<object, number>()
  let connections = 0
  let open = 0
  const stats = { refused: 0, peak: 0 }
  /** Each request's route in the order they came, and those whose answer was sent to its end. */
  const vias: string[] = []
  const served: string[] = []
  const conns: string[] = []
  const sockets = new Set<import('node:net').Socket>()
  const server = http.createServer(async (req, res) => {
    if (o.maxConnections && open >= o.maxConnections) {
      stats.refused++
      if (o.limitAs403) {
        res.writeHead(403, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify({ success: false, value: 'max_concurrent_downloads', message: 'You have reached the maximum number of open download connections for free/anonymous accounts.' }))
      }
      res.writeHead(429, { 'Content-Type': 'text/plain' })
      return res.end('error-connectionsLimit')
    }
    open++
    stats.peak = Math.max(stats.peak, open)
    res.once('close', () => open--)
    const via = new URL(req.url ?? '/', 'http://x').searchParams.get('via') ?? ''
    conns.push(new URL(req.url ?? '/', 'http://x').searchParams.get('conn') ?? '')
    const n = vias.length
    vias.push(via)
    res.once('finish', () => served.push(via))
    if (o.hang?.(via, n))
      return
    const m = /^\/media\/([\w-]+)/.exec(req.url ?? '')
    const key = m?.[1] ?? ''
    asked.push(`${key} ${req.headers.range ?? ''}`)
    if (!ids.has(req.socket))
      ids.set(req.socket, ++connections)
    onSocket.push(`${ids.get(req.socket)} ${key} ${req.headers.range ?? ''}`)
    if (o.status) {
      res.writeHead(o.status)
      return res.end('down')
    }
    if (o.quota && via in o.quota) {
      const secs = o.quota[via]
      res.writeHead(509, { 'Content-Type': 'application/json', ...(secs ? { 'Retry-After': String(secs) } : {}) })
      return res.end(JSON.stringify({ error: `MEGA's free transfer quota is used up on ${via || 'this connection'}`, quota: true, retryAfter: secs }))
    }
    if (o.gone?.includes(key) || !o.files[key]) {
      res.writeHead(410, { 'Content-Type': 'text/plain' })
      return res.end('This stream has expired; open the link again')
    }
    const data = o.files[key]
    const r = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '')
    let start = 0
    let end = data.length - 1
    const headers: Record<string, string | number> = { 'Content-Type': o.types?.[key] ?? 'video/mp4', 'Accept-Ranges': 'bytes', ...(o.etag ? { ETag: o.etag } : {}) }
    if (r && !o.noRanges) {
      start = Number(r[1])
      end = r[2] ? Math.min(Number(r[2]), data.length - 1) : data.length - 1
      if (start >= data.length) {
        res.writeHead(416, { 'Content-Range': `bytes */${data.length}` })
        return res.end()
      }
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${data.length}`, 'Content-Length': end - start + 1 })
    }
    else {
      res.writeHead(200, { ...headers, 'Content-Length': data.length })
    }
    const step = 64 * 1024
    for (let at = start; at <= end && !res.destroyed; at += step) {
      let chunk = data.subarray(at, Math.min(end + 1, at + step))
      const bad = o.corruptOnce
      if (bad !== undefined && bad >= at && bad < at + chunk.length) {
        chunk = Buffer.from(chunk)
        chunk[bad - at] ^= 0xFF
        o = { ...o, corruptOnce: undefined }
      }
      if (!res.write(chunk))
        await new Promise(resolve => res.once('drain', resolve))
      const bps = o.bpsVia?.[via] ?? o.bps
      if (bps)
        await new Promise(resolve => setTimeout(resolve, (chunk.length / bps) * 1000))
    }
    res.end()
  })
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}`,
    asked,
    onSocket,
    stats,
    vias,
    served,
    conns,
    set: (n) => { o = { ...o, ...n } },
    drop: () => {
      for (const s of sockets)
        s.destroy()
    },
    close: () => new Promise((resolve) => {
      for (const s of sockets)
        s.destroy()
      server.close(() => resolve())
    }),
  }
}

let dir: string
let data: string
const closers: (() => unknown)[] = []

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-dl-'))
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-dl-data-'))
})

afterEach(async () => {
  for (const c of closers.splice(0))
    await c()
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(data, { recursive: true, force: true })
})

async function until<T>(fn: () => T | undefined | null | false, ms = 15000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const v = fn()
    if (v)
      return v
    if (Date.now() > end)
      throw new Error('Timed out waiting')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

function manager(h: Host, extra: Record<string, unknown> = {}) {
  const m = createDownloads({ dataDir: data, mediaBase: h.base, log: { warn() {} }, timings: FAST, ...extra })
  closers.push(() => m.close())
  return m
}

/** n bytes that are a whole MP4 as far as its boxes go: ftyp, moov, then mdat with random bytes to the end. */
function random(n: number) {
  const buf = crypto.randomBytes(n)
  const box = (at: number, size: number, type: string) => {
    buf.writeUInt32BE(size, at)
    buf.write(type, at + 4, 'latin1')
  }
  box(0, 16, 'ftyp')
  buf.write('isom', 8, 'latin1')
  box(16, 16, 'moov')
  box(32, n - 32, 'mdat')
  return buf
}
/** Whether the download (not the check's small windows) asked for the file from its first byte. */
function fromZero(asked: string[]) {
  return asked.some((a) => {
    const m = / bytes=0-(\d*)$/.exec(a)
    return !!m && (m[1] === '' || Number(m[1]) >= 64 * 1024)
  })
}
function settled(m: ReturnType<typeof createDownloads>, id: string, phases = ['done', 'error', 'paused']) {
  return until(() => { const s = m.list().jobs.find((j: any) => j.id === id); return s && phases.includes(s.phase) ? s : null })
}

describe('downloads in the backend', () => {
  it('brings a file over several connections, byte for byte, into a part renamed at the end', async () => {
    const file = random(9 * MiB + 123)
    const h = await host({ files: { k: file } })
    closers.push(h.close)
    const m = manager(h)
    m.setPrefs({ threads: 4 })
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', files: [] })
    const end = await settled(m, job.id)
    expect(end.phase).toBe('done')
    expect(end.saved).toBe('Clip.mp4')
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'Clip.mp4.part'))).toBe(false)
    // The first open-ended ask, then the other three on their own ranges.
    const ranged = h.asked.filter(a => /bytes=\d+-\d+/.test(a))
    expect(ranged.length).toBeGreaterThanOrEqual(3)
    expect(end.threads.length).toBe(4)
  })

  it('names it "(2)" when the name was taken meanwhile', async () => {
    const h = await host({ files: { k: random(300 * 1024) } })
    closers.push(h.close)
    fs.writeFileSync(path.join(dir, 'Clip.mp4'), 'other')
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
    expect((await settled(m, job.id)).saved).toBe('Clip (2).mp4')
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4'), 'utf8')).toBe('other')
  })

  it('keeps what came when the host fails, and Resume goes on from there', async () => {
    // Big enough to be cut off halfway: what comes is written in 4 MB blocks.
    const file = random(32 * MiB)
    const h = await host({ files: { k: file }, bps: 4 * MiB })
    closers.push(h.close)
    const m = manager(h)
    m.setPrefs({ threads: 2 })
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
    await until(() => m.get(job.id).written > MiB)
    h.set({ status: 503 })
    h.drop()
    const failed = await settled(m, job.id)
    expect(failed.phase).toBe('error')
    expect(failed.resumable).toBe(true)
    expect(failed.written).toBeGreaterThan(MiB)
    expect(fs.existsSync(path.join(dir, 'Clip.mp4.part'))).toBe(true)
    h.set({ status: undefined, bps: undefined })
    h.asked.length = 0
    m.resume(job.id)
    const done = await settled(m, job.id, ['done', 'error'])
    expect(done.phase).toBe('done')
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
    // Nothing asked for again from the very start.
    expect(fromZero(h.asked)).toBe(false)
  })

  it('pauses and resumes', async () => {
    const file = random(4 * MiB)
    const h = await host({ files: { k: file }, bps: 2 * MiB })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
    await until(() => m.get(job.id).written > 256 * 1024)
    m.pause(job.id)
    const paused = await settled(m, job.id)
    expect(paused.phase).toBe('paused')
    h.set({ bps: undefined })
    m.resume(job.id)
    expect((await settled(m, job.id, ['done', 'error'])).phase).toBe('done')
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
  })

  it('goes on after playhound closes, from the list kept on disk', async () => {
    const file = random(5 * MiB)
    const h = await host({ files: { k: file }, bps: 2 * MiB })
    closers.push(h.close)
    const first = createDownloads({ dataDir: data, mediaBase: h.base, log: { warn() {} }, timings: FAST })
    const job = await first.add({ key: 'k', dir, name: 'Clip.mp4', meta: { clientKey: 'post#0', title: 'Clip' } })
    await until(() => first.get(job.id).written > MiB)
    first.close()
    await new Promise(resolve => setTimeout(resolve, 50))
    const kept = JSON.parse(fs.readFileSync(path.join(data, 'downloads.json'), 'utf8'))
    expect(kept.jobs[0].phase).toBe('queued')
    h.set({ bps: undefined })
    h.asked.length = 0
    const second = manager(h)
    expect(second.list().jobs[0].meta).toEqual({ clientKey: 'post#0', title: 'Clip' })
    second.begin()
    const done = await settled(second, job.id, ['done', 'error'])
    expect(done.phase).toBe('done')
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
    expect(fromZero(h.asked)).toBe(false)
  })

  it('brings back the whole list after a restart, each with its amount, and asks the link again for a dead key', async () => {
    const a = random(4 * MiB)
    const b = random(MiB)
    const h = await host({ files: { ka: a, kb: b }, bps: 2 * MiB })
    closers.push(h.close)
    const first = manager(h)
    const done = await settled(first, (await first.add({ key: 'kb', dir, name: 'Done.mp4' })).id, ['done', 'error'])
    expect(done.phase).toBe('done')
    const paused = await first.add({ key: 'ka', dir, name: 'Clip.mp4', link: { url: 'https://host.invalid/d/abc', item: 0 }, meta: { clientKey: 'https://host.invalid/d/abc#0' } })
    await until(() => first.get(paused.id).written > MiB)
    first.pause(paused.id)
    const was = await settled(first, paused.id)
    const failed = await first.add({ key: 'gone-key', dir, name: 'Gone.mp4' })
    await settled(first, failed.id, ['error'])
    first.close()

    // The new proxy knows none of the old keys; the link gives the video a new one.
    h.set({ files: { fresh: a }, bps: undefined })
    h.asked.length = 0
    const second = manager(h, { reresolve: async () => ({ key: 'fresh' }) })
    const list = second.list().jobs
    expect(list.map((j: any) => [j.name, j.phase]).sort()).toEqual([['Clip.mp4', 'paused'], ['Done.mp4', 'done'], ['Gone.mp4', 'error']])
    expect(second.get(paused.id)).toMatchObject({ phase: 'paused', resumable: true, written: was.written, total: a.length })
    expect(second.get(done.id)).toMatchObject({ saved: 'Done.mp4', total: b.length, verified: { coverage: true } })
    second.begin()
    second.resume(paused.id)
    const end = await settled(second, paused.id, ['done', 'error'])
    expect(end.phase).toBe('done')
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(a)).toBe(true)
    expect(h.asked.some(x => x.includes('/media/ka'))).toBe(false)
    expect(fromZero(h.asked)).toBe(false)
  })

  it('goes on from a part file the page saved, from what it holds on disk', async () => {
    const file = random(3 * MiB)
    fs.writeFileSync(path.join(dir, 'Clip.mp4.part'), file.subarray(0, MiB + 5))
    const h = await host({ files: { k: file } })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', size: file.length, resumePart: true })
    expect(job.written).toBe(MiB + 5)
    const end = await settled(m, job.id, ['done', 'error'])
    expect(end.phase).toBe('done')
    expect(end.note).toMatch(/Went on from the 1 MB the part file holds/)
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
    expect(fromZero(h.asked)).toBe(false)
  })

  it('gives two downloads of one name a part file each, and both videos come out whole', async () => {
    const a = random(3 * MiB)
    const b = random(2 * MiB)
    const h = await host({ files: { a, b }, bps: 8 * MiB })
    closers.push(h.close)
    const m = manager(h)
    m.setPrefs({ maxActive: 2 })
    const one = await m.add({ key: 'a', dir, name: 'Clip.mp4' })
    const two = await m.add({ key: 'b', dir, name: 'clip.mp4' })
    expect((await settled(m, one.id)).phase).toBe('done')
    expect((await settled(m, two.id)).phase).toBe('done')
    const saved = m.list().jobs.map((j: any) => fs.readFileSync(path.join(dir, j.saved)))
    expect(saved[0].equals(a)).toBe(true)
    expect(saved[1].equals(b)).toBe(true)
    expect(fs.readdirSync(dir)).toHaveLength(2)
  })

  it('keeps a taken-over part file through a pause before the first answer', async () => {
    const file = random(3 * MiB)
    fs.writeFileSync(path.join(dir, 'Clip.mp4.part'), file.subarray(0, 2 * MiB))
    // The check of its end is answered, the download itself not.
    const h = await host({ files: { k: file }, hang: (_via, n) => n > 0 })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', size: file.length, resumePart: true })
    await until(() => h.vias.length > 1)
    m.pause(job.id)
    expect((await settled(m, job.id)).written).toBe(2 * MiB)
    expect(fs.existsSync(path.join(dir, 'Clip.mp4.part'))).toBe(true)
  })

  it('finishes a taken-over part file that already holds all of it', async () => {
    const file = random(2 * MiB)
    fs.writeFileSync(path.join(dir, 'Clip.mp4.part'), file)
    const h = await host({ files: { k: file } })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', resumePart: true })
    expect((await settled(m, job.id)).phase).toBe('done')
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
  })

  it('keeps what came while its folder is away, and goes on once it is back', async () => {
    const file = random(3 * MiB)
    const h = await host({ files: { k: file }, bps: MiB })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
    await until(() => m.get(job.id).written > 512 * 1024)
    m.pause(job.id)
    const had = (await settled(m, job.id)).written
    fs.renameSync(dir, `${dir}-away`)
    m.resume(job.id)
    const lost = await settled(m, job.id, ['error', 'done'])
    fs.renameSync(`${dir}-away`, dir)
    expect(lost).toMatchObject({ phase: 'error', resumable: true, written: had })
    h.set({ bps: undefined })
    m.resume(job.id)
    expect((await settled(m, job.id, ['error', 'done'])).phase).toBe('done')
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
  })

  it('saves a video whose boxes do not add up when that is how the host has it', async () => {
    const file = Buffer.concat([random(2 * MiB), Buffer.from([1, 2, 3, 4, 5])])
    const h = await host({ files: { k: file } })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
    const end = await settled(m, job.id)
    expect(end.phase).toBe('done')
    expect(end.verified.notes.join()).toMatch(/as the host has it/)
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
  })

  it('never lists a video among the files that go with a cancelled download', async () => {
    fs.writeFileSync(path.join(dir, 'Mine.mp4'), 'mine')
    const h = await host({ files: { k: random(2 * MiB) }, bps: 256 * 1024 })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', files: ['Mine.mp4'] })
    await until(() => m.get(job.id).written > 0)
    await m.cancel(job.id)
    await until(() => !m.list().jobs.length)
    expect(fs.readdirSync(dir)).toEqual(['Mine.mp4'])
    await expect(m.add({ key: 'k', dir, name: 'Clip.mp4', resumePart: true, part: 'Mine.mp4' })).rejects.toThrow(/not a part file/)
  })

  it('finds a download\'s own video again in a folder where several share its title', () => {
    const items = [{ title: 'video.mp4', id: 1 }, { title: 'other.mp4', id: 2 }, { title: 'video.mp4', id: 3 }]
    expect(sameItem(items, { itemTitle: 'video.mp4', item: 2 })).toBe(items[2])
    expect(sameItem(items, { itemTitle: 'other.mp4', item: 0 })).toBe(items[1])
    expect(sameItem(items, { itemTitle: 'video.mp4', item: 1 })).toBeNull()
    expect(sameItem(items, { itemTitle: 'gone.mp4', item: 0 })).toBeNull()
    expect(sameItem([items[1]], { itemTitle: 'renamed.mp4', item: 0 })).toBe(items[1])
  })

  it('starts over, saying so, when the part file was removed meanwhile', async () => {
    const file = random(2 * MiB)
    const h = await host({ files: { k: file }, bps: MiB })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
    await until(() => m.get(job.id).written > 128 * 1024)
    m.pause(job.id)
    await settled(m, job.id)
    fs.rmSync(path.join(dir, 'Clip.mp4.part'))
    h.set({ bps: undefined })
    m.resume(job.id)
    const done = await settled(m, job.id, ['done', 'error'])
    expect(done.phase).toBe('done')
    expect(done.note).toMatch(/started over/)
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
  })

  it('keeps to the speed limit', async () => {
    const h = await host({ files: { k: random(1536 * 1024) } })
    closers.push(h.close)
    const m = manager(h)
    m.setPrefs({ speedLimit: MiB, threads: 3 })
    const began = Date.now()
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
    expect((await settled(m, job.id)).phase).toBe('done')
    expect(Date.now() - began).toBeGreaterThan(1000)
  })

  it('takes turns past the number at the same time', async () => {
    const h = await host({ files: { a: random(3 * MiB), b: random(MiB) }, bps: 512 * 1024 })
    closers.push(h.close)
    const m = manager(h)
    m.setPrefs({ maxActive: 1 })
    const a = await m.add({ key: 'a', dir, name: 'A.mp4' })
    const b = await m.add({ key: 'b', dir, name: 'B.mp4' })
    await until(() => m.get(a.id).phase === 'video')
    expect(m.get(b.id).phase).toBe('queued')
    expect(m.get(b.id).queuePosition).toBe(1)
    await m.cancel(a.id)
    await until(() => !m.list().jobs.some((j: any) => j.id === a.id))
    expect(fs.existsSync(path.join(dir, 'A.mp4.part'))).toBe(false)
    h.set({ bps: undefined })
    expect((await settled(m, b.id)).phase).toBe('done')
  })

  it('removes the part and the files written beside it when cancelled', async () => {
    const h = await host({ files: { k: random(2 * MiB) }, bps: 256 * 1024 })
    closers.push(h.close)
    fs.writeFileSync(path.join(dir, 'Clip.funscript'), '{}')
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', files: ['Clip.funscript'] })
    await until(() => m.get(job.id).written > 0)
    await m.cancel(job.id)
    await until(() => !m.list().jobs.length)
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('asks the link again for an address that expired, once', async () => {
    const file = random(MiB)
    const h = await host({ files: { fresh: file }, gone: ['old'] })
    closers.push(h.close)
    const links: unknown[] = []
    const m = manager(h, { reresolve: async (link: unknown) => { links.push(link); return { key: 'fresh' } } })
    const job = await m.add({ key: 'old', dir, name: 'Clip.mp4', link: { url: 'https://mega.nz/file/x#y', itemTitle: 'Clip.mp4', sourceLabel: 'Original', height: 0 } })
    expect((await settled(m, job.id)).phase).toBe('done')
    expect(links).toEqual([{ url: 'https://mega.nz/file/x#y', itemTitle: 'Clip.mp4', sourceLabel: 'Original', height: 0, item: null }])
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
  })

  it('asks the link again after a look-up that failed (MEGA turns a burst down), and goes on', async () => {
    const file = random(MiB)
    const h = await host({ files: { fresh: file }, gone: ['old'] })
    closers.push(h.close)
    let calls = 0
    const m = manager(h, {
      reresolve: async () => {
        if (++calls === 1)
          throw new Error('MEGA is busy')
        return { key: 'fresh' }
      },
      timings: { ...FAST, refreshRetryMs: [20, 20] },
    })
    const job = await m.add({ key: 'old', dir, name: 'Clip.mp4', link: { url: 'https://mega.nz/file/x#y' } })
    expect((await settled(m, job.id)).phase).toBe('done')
    expect(calls).toBe(2)
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
  })

  it('fails, keeping nothing, where the link is gone and cannot be asked again', async () => {
    const h = await host({ files: {}, gone: ['old'] })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'old', dir, name: 'Clip.mp4' })
    const end = await settled(m, job.id)
    expect(end.phase).toBe('error')
    expect(end.error).toMatch(/410.*expired/)
    expect(end.resumable).toBe(false)
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('saves from a host that sends the whole file only, on one connection', async () => {
    const file = random(3 * MiB)
    const h = await host({ files: { k: file }, noRanges: true })
    closers.push(h.close)
    const m = manager(h)
    m.setPrefs({ threads: 4 })
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
    const end = await settled(m, job.id)
    expect(end.phase).toBe('done')
    expect(end.ranges).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
  })

  it('refuses what it should not write', async () => {
    for (const bad of ['a/b.mp4', 'a\\b.mp4', '..', 'CON.mp4', 'x.', 'nul', ''])
      expect(() => checkName(bad), bad).toThrow()
    expect(checkName('Clip (soft).mp4')).toBe('Clip (soft).mp4')
    const h = await host({ files: {} })
    closers.push(h.close)
    const m = manager(h)
    await expect(m.add({ key: 'k', dir: 'relative/dir', name: 'a.mp4' })).rejects.toThrow(/full path/)
    await expect(m.add({ key: 'k', dir: path.join(dir, 'nope'), name: 'a.mp4' })).rejects.toThrow(/no folder/)
    await expect(m.add({ key: '../x', dir, name: 'a.mp4' })).rejects.toThrow()
    await expect(m.add({ key: 'k', dir, name: 'a.mp4', files: ['../evil'] })).rejects.toThrow()
  })

  it('reads ranges and settings soundly', () => {
    expect(parseContentRange('bytes 0-99/1000')).toEqual({ start: 0, end: 99, total: 1000 })
    expect(parseContentRange('bytes */1000')).toEqual({ start: null, end: null, total: 1000 })
    const list: [number, number][] = []
    addRange(list, 10, 20)
    addRange(list, 0, 5)
    addRange(list, 5, 10)
    addRange(list, 30, 40)
    expect(list).toEqual([[0, 20], [30, 40]])
    expect(gapsOf(list, 50)).toEqual([[20, 30], [40, 50]])
    expect(cleanPrefs({ threads: 99, maxActive: 0, speedLimit: -5, route: 'nope' })).toEqual({ threads: 6, maxActive: 1, speedLimit: 0, route: 'auto', chunkSize: 500 * MiB, verify: true, vrNames: true, paused: false })
  })

  it('takes over an old part file: the larger kept copy, checked, in one preallocated file, finished byte-identical', async () => {
    const file = random(12 * MiB)
    // The old engine's part (3 MB, in order) and the copy of what Chromium held (5 MB).
    fs.writeFileSync(path.join(dir, 'Clip (2).mp4.part'), file.subarray(0, 3 * MiB))
    fs.writeFileSync(path.join(dir, 'Clip (2).mp4.part.keep'), file.subarray(0, 5 * MiB))
    fs.writeFileSync(path.join(dir, 'Clip (2).mp4.part.crswap'), 'swap')
    fs.writeFileSync(path.join(dir, 'Other.mp4'), '')
    const h = await host({ files: { k: file }, bps: 8 * MiB })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip (2).mp4', part: 'Clip (2).mp4.part', size: file.length, resumePart: true, dropSwap: true })
    expect(job.written).toBe(5 * MiB)
    expect(fs.existsSync(path.join(dir, 'Clip (2).mp4.part.keep'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'Clip (2).mp4.part.crswap'))).toBe(false)
    // One file at its full size while it fills.
    await until(() => m.get(job.id).written > 5 * MiB)
    expect(fs.statSync(path.join(dir, 'Clip (2).mp4.part')).size).toBe(file.length)
    const end = await settled(m, job.id, ['done', 'error'])
    expect(end.phase).toBe('done')
    expect(end.saved).toBe('Clip (2).mp4')
    expect(fs.readFileSync(path.join(dir, 'Clip (2).mp4')).equals(file)).toBe(true)
    // Nothing asked from before 5 MB but the check of its last MiB (and the end check's small windows).
    const downloads = h.asked.filter((a) => {
      const r = / bytes=(\d+)-(\d*)$/.exec(a)
      return r && (r[2] === '' || Number(r[2]) - Number(r[1]) + 1 > MiB)
    })
    expect(downloads.every(a => Number(/ bytes=(\d+)-/.exec(a)![1]) >= 5 * MiB)).toBe(true)
    expect(h.asked).toContain(`k bytes=${4 * MiB}-${5 * MiB - 1}`)
    // Other files are left alone.
    expect(fs.existsSync(path.join(dir, 'Other.mp4'))).toBe(true)
  })

  it('counts only what matches the source in a taken-over part', async () => {
    const file = random(8 * MiB)
    const part = Buffer.from(file.subarray(0, 3 * MiB + 100))
    part[2 * MiB + 500_000] ^= 0xFF
    fs.writeFileSync(path.join(dir, 'Clip.mp4.part'), part)
    const h = await host({ files: { k: file } })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', size: file.length, resumePart: true })
    const end = await settled(m, job.id, ['done', 'error'])
    expect(end.phase).toBe('done')
    expect(end.note).toMatch(/matched the source up to 2 MB/)
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
  })

  it('refuses at once when the disk has too little room, before a byte is written', async () => {
    const file = random(4 * MiB)
    const h = await host({ files: { k: file } })
    closers.push(h.close)
    const m = manager(h, { statfs: async () => ({ bavail: 1, bsize: MiB }) })
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', size: file.length })
    const end = await settled(m, job.id, ['error'])
    expect(end.error).toMatch(/^Not enough room: it needs 4 MB, .+ has 1 MB free$/)
    expect(h.asked).toEqual([])
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('keeps one connection per thread: 3 pieces on 1 thread come over 1 socket', async () => {
    const file = random(48 * MiB)
    const h = await host({ files: { k: file } })
    closers.push(h.close)
    const m = manager(h)
    m.setPrefs({ threads: 1, chunkSize: 16 * MiB })
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', size: file.length })
    const end = await settled(m, job.id, ['done', 'error'])
    expect(end.phase).toBe('done')
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
    // The pieces (not the check's 64 KB windows): three, each asked for whole, all on the first connection.
    const pieces = h.onSocket.filter((x) => {
      const r = / bytes=(\d+)-(\d+)$/.exec(x)
      return r && Number(r[2]) - Number(r[1]) + 1 > 64 * 1024
    })
    expect(pieces.map(x => x.split(' ')[2])).toEqual([`bytes=0-${16 * MiB - 1}`, `bytes=${16 * MiB}-${32 * MiB - 1}`, `bytes=${32 * MiB}-${48 * MiB - 1}`])
    expect(new Set(pieces.map(x => x.split(' ')[0])).size).toBe(1)
  })

  it('waits for a connection when the host allows fewer: two downloads share what it allows, none fails', async () => {
    const a = random(6 * MiB)
    const b = random(6 * MiB + 77)
    const h = await host({ files: { a, b }, maxConnections: 3, bps: 4 * MiB })
    closers.push(h.close)
    const m = manager(h, { timings: { ...FAST, limitWaitMs: 20 } })
    m.setPrefs({ threads: 4, maxActive: 2, chunkSize: 16 * MiB })
    const link = { url: 'https://gofile.io/d/abc' }
    const one = await m.add({ key: 'a', dir, name: 'A.mp4', size: a.length, link: { ...link, item: 0 } })
    const two = await m.add({ key: 'b', dir, name: 'B.mp4', size: b.length, link: { ...link, item: 1 } })
    const [endA, endB] = await Promise.all([settled(m, one.id, ['done', 'error']), settled(m, two.id, ['done', 'error'])])
    expect([endA.phase, endB.phase, endA.error, endB.error]).toEqual(['done', 'done', undefined, undefined])
    expect(fs.readFileSync(path.join(dir, 'A.mp4')).equals(a)).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'B.mp4')).equals(b)).toBe(true)
    // It said no at least once, and was never asked for more than it allows plus the one it refused.
    expect(h.stats.refused).toBeGreaterThan(0)
    expect(h.stats.peak).toBeLessThanOrEqual(3)
  }, 30_000)

  it('waits for a connection where Pixeldrain says a free account has too many open (403 max_concurrent_downloads)', async () => {
    const a = random(6 * MiB)
    const b = random(6 * MiB + 31)
    const h = await host({ files: { a, b }, maxConnections: 2, limitAs403: true, bps: 4 * MiB })
    closers.push(h.close)
    const m = manager(h, { timings: { ...FAST, limitWaitMs: 20 } })
    m.setPrefs({ threads: 4, maxActive: 2, chunkSize: 16 * MiB })
    const one = await m.add({ key: 'a', dir, name: 'A.mp4', size: a.length, link: { url: 'https://pixeldrain.com/u/aaa' } })
    const two = await m.add({ key: 'b', dir, name: 'B.mp4', size: b.length, link: { url: 'https://pixeldrain.net/u/bbb' } })
    const [endA, endB] = await Promise.all([settled(m, one.id, ['done', 'error']), settled(m, two.id, ['done', 'error'])])
    expect([endA.phase, endB.phase, endA.error, endB.error]).toEqual(['done', 'done', undefined, undefined])
    expect(fs.readFileSync(path.join(dir, 'A.mp4')).equals(a)).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'B.mp4')).equals(b)).toBe(true)
    expect(h.stats.refused).toBeGreaterThan(0)
  }, 30_000)

  it('still fails on a 403 that is not about connections', async () => {
    const h = await host({ files: { a: random(1 * MiB) }, status: 403 })
    closers.push(h.close)
    const m = manager(h)
    const job = await m.add({ key: 'a', dir, name: 'A.mp4' })
    const end = await settled(m, job.id, ['done', 'error'])
    expect(end.phase).toBe('error')
    expect(end.error).toMatch(/403/)
  })

  it('never saves a web page as the video: asks for a fresh address once, then fails saying so', async () => {
    const page = Buffer.from('<!DOCTYPE html><html><head><title>Gofile</title></head><body>…</body></html>')
    const h = await host({ files: { old: page, fresh: page }, types: { old: 'text/html; charset=utf-8', fresh: 'text/html' } })
    closers.push(h.close)
    const asked: unknown[] = []
    const m = manager(h, { reresolve: async (link: unknown) => {
      asked.push(link)
      return { key: 'fresh' }
    } })
    const job = await m.add({ key: 'old', dir, name: 'Clip.mp4', link: { url: 'https://gofile.io/d/abc' } })
    const end = await settled(m, job.id, ['done', 'error'])
    expect(end.phase).toBe('error')
    expect(end.error).toMatch(/web page instead of the video/)
    expect(asked).toHaveLength(1)
    expect(fs.existsSync(path.join(dir, 'Clip.mp4'))).toBe(false)
  })

  it('takes the fresh address when the old one gave a page and the new one the video', async () => {
    const file = random(2 * MiB)
    const h = await host({ files: { old: Buffer.from('<html>expired</html>'), fresh: file }, types: { old: 'text/html' } })
    closers.push(h.close)
    const m = manager(h, { reresolve: async () => ({ key: 'fresh' }) })
    const job = await m.add({ key: 'old', dir, name: 'Clip.mp4', link: { url: 'https://gofile.io/d/abc' } })
    expect((await settled(m, job.id, ['done', 'error'])).phase).toBe('done')
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
  })

  it('refuses a page sent as a video by its first bytes, whatever its Content-Type said', async () => {
    const page = Buffer.alloc(200_000, 0x20)
    page.write('<!DOCTYPE html><html>', 0, 'latin1')
    const h = await host({ files: { a: page } })
    closers.push(h.close)
    const m = manager(h)
    m.setPrefs({ verify: false })
    const job = await m.add({ key: 'a', dir, name: 'Clip.mp4' })
    const end = await settled(m, job.id, ['done', 'error'])
    expect(end.phase).toBe('error')
    expect(end.error).toMatch(/web page/)
    expect(fs.existsSync(path.join(dir, 'Clip.mp4'))).toBe(false)
  })

  it('gives a Matroska file sent as .mp4 its own extension, its script with it', async () => {
    const mkv = crypto.randomBytes(300_000)
    mkv.writeUInt32BE(0x1A45DFA3, 0)
    mkv.write('matroska', 24, 'latin1')
    const h = await host({ files: { a: mkv } })
    closers.push(h.close)
    const m = manager(h)
    m.setPrefs({ verify: false })
    fs.writeFileSync(path.join(dir, 'Clip.funscript'), '{"actions":[]}')
    const job = await m.add({ key: 'a', dir, name: 'Clip.mp4', files: ['Clip.funscript'], meta: { files: ['Clip.funscript'] } })
    const end = await settled(m, job.id, ['done', 'error'])
    expect(end.phase).toBe('done')
    expect(end.saved).toBe('Clip.mkv')
    expect(fs.readFileSync(path.join(dir, 'Clip.mkv')).equals(mkv)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'Clip.funscript'))).toBe(true)
  })

  it('refuses the same video from the same link into the same folder twice, unless asked to (Download anyway)', async () => {
    const file = random(1 * MiB)
    const h = await host({ files: { a: file, b: file } })
    closers.push(h.close)
    const m = manager(h)
    const meta = { clientKey: 'https://pixeldrain.com/u/x#0' }
    const one = await m.add({ key: 'a', dir, name: 'Clip.mp4', meta })
    // Still on the list (waiting or saving): refused, naming it.
    await expect(m.add({ key: 'b', dir, name: 'Clip.mp4', meta })).rejects.toMatchObject({ status: 409, existing: { id: one.id } })
    expect((await settled(m, one.id, ['done', 'error'])).phase).toBe('done')
    // Saved and there: refused too.
    await expect(m.add({ key: 'b', dir, name: 'Clip.mp4', meta })).rejects.toThrow(/Already downloaded as Clip\.mp4/)
    // Another folder, or Download anyway: taken.
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-dl-other-'))
    closers.push(async () => fs.rmSync(other, { recursive: true, force: true }))
    await expect(m.add({ key: 'b', dir: other, name: 'Clip.mp4', meta })).resolves.toMatchObject({ name: 'Clip.mp4' })
    const again = await m.add({ key: 'b', dir, name: 'Clip.mp4', meta, anyway: true })
    expect((await settled(m, again.id, ['done', 'error'])).saved).toBe('Clip (2).mp4')
  })

  it('takes the same link again once the saved file is gone from the disk', async () => {
    const file = random(1 * MiB)
    const h = await host({ files: { a: file } })
    closers.push(h.close)
    const m = manager(h)
    const meta = { clientKey: 'https://gofile.io/d/x#0' }
    const one = await m.add({ key: 'a', dir, name: 'Clip.mp4', meta })
    expect((await settled(m, one.id, ['done', 'error'])).phase).toBe('done')
    fs.rmSync(path.join(dir, 'Clip.mp4'))
    await expect(m.add({ key: 'a', dir, name: 'Clip.mp4', meta })).resolves.toMatchObject({ name: 'Clip.mp4' })
  })

  it('names a finished VR video for DeoVR, its script with it, and leaves a flat one and a tagged one alone', async () => {
    const vr = vrMp4(8192, 4096)
    const flat = vrMp4(1920, 1080)
    const h = await host({ files: { vr, flat, tagged: vr } })
    closers.push(h.close)
    const m = manager(h)
    fs.writeFileSync(path.join(dir, 'Clip.funscript'), '{"actions":[]}')
    const a = await m.add({ key: 'vr', dir, name: 'Clip.mp4', files: ['Clip.funscript'], meta: { files: ['Clip.funscript'] } })
    const b = await m.add({ key: 'flat', dir, name: 'Flat.mp4' })
    const c = await m.add({ key: 'tagged', dir, name: 'Studio_8K_180_3dh.mp4' })
    const [ea, eb, ec] = await Promise.all([a, b, c].map(j => settled(m, j.id, ['done', 'error'])))
    expect([ea.phase, eb.phase, ec.phase]).toEqual(['done', 'done', 'done'])
    expect(ea.saved).toBe('Clip_180_LR.mp4')
    expect(fs.readFileSync(path.join(dir, 'Clip_180_LR.mp4')).equals(vr)).toBe(true)
    expect(fs.existsSync(path.join(dir, 'Clip_180_LR.funscript'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'Clip.funscript'))).toBe(false)
    expect(ea.meta.files).toEqual(['Clip_180_LR.funscript'])
    expect(eb.saved).toBe('Flat.mp4')
    expect(ec.saved).toBe('Studio_8K_180_3dh.mp4')
    // Turned off: the name stays.
    m.setPrefs({ vrNames: false })
    const d = await m.add({ key: 'vr', dir, name: 'Other.mp4' })
    expect((await settled(m, d.id, ['done', 'error'])).saved).toBe('Other.mp4')
  })

  it('skips the check after downloading when it is turned off, and says so', async () => {
    const file = random(3 * MiB)
    const h = await host({ files: { k: file } })
    closers.push(h.close)
    const m = manager(h)
    m.setPrefs({ threads: 2, verify: false })
    const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
    const end = await settled(m, job.id)
    expect(end.phase).toBe('done')
    expect(end.verified).toMatchObject({ coverage: true, skipped: true, text: 'complete (the check after downloading is off)' })
    expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
    // No spot re-reads: only the download's own pieces were asked for.
    expect(h.asked.filter(a => / bytes=\d+-\d+$/.test(a) && (() => { const r = / bytes=(\d+)-(\d+)$/.exec(a)!; return Number(r[2]) - Number(r[1]) + 1 <= 64 * 1024 })())).toEqual([])
  })

  it('writes the part unbuffered where the disk allows it, and falls back where it refuses odd offsets', async () => {
    const at = path.join(dir, 'odd.part')
    const bytes = crypto.randomBytes(MiB + 777)
    const f = await openPartFile(at, 'w+', { platform: 'win32' })
    await f.truncate(bytes.length)
    // Out of order, at odd offsets and sizes: a local NTFS disk refuses these unbuffered, a network share takes them.
    await f.write(bytes, 300_001, bytes.length - 300_001, 300_001)
    await f.write(bytes, 0, 300_001, 0)
    await f.sync()
    await f.close()
    expect(fs.readFileSync(at).equals(bytes)).toBe(true)
    // Elsewhere an ordinary handle, and the same bytes.
    const g = await openPartFile(at, 'r+', { platform: 'linux' })
    expect(g.unbuffered).toBe(false)
    await g.write(Buffer.from('xy'), 0, 2, 5)
    await g.close()
    expect(fs.readFileSync(at).subarray(5, 7).toString()).toBe('xy')
  })

  describe('the route a download takes (Downloads → Route)', () => {
    const R = [{ id: 'direct', label: 'Direct' }, { id: 'a', label: 'A' }, { id: 'b', label: 'B' }]
    const routes = () => R.map(r => ({ ...r, ok: true }))

    it('reads the old choices as automatic, and keeps the new ones', () => {
      expect(cleanRoute('default')).toBe('auto')
      expect(cleanRoute('fastest')).toBe('auto')
      expect(cleanRoute('all')).toBe('all')
      expect(cleanRoute('via:a')).toBe('via:a')
      expect(cleanRoute('via:no such')).toBe('auto')
    })

    it('takes the race\'s winner for every connection, and moves only after two failures in a row', () => {
      const p = autoRoutes(R, [{ id: 'direct', bps: 1 * MiB }, { id: 'a', bps: 5 * MiB }, { id: 'b', bps: null, error: 'no answer in 6 s' }])
      const moves: string[] = []
      p.onChange!((r: string) => moves.push(r))
      expect([0, 1, 2, 3].map(t => p.pick(t))).toEqual(['a', 'a', 'a', 'a'])
      expect(p.describe()).toBe('A, the fastest at the start (5.0 MB/s; Direct 1.0 MB/s, B no answer)')
      // A slow piece, one failure between answers: it stays.
      p.report('a', { ok: true, bytes: 1024, ms: 10_000 })
      p.report('a', { ok: false, error: 'stalled' })
      p.answered!('a')
      p.report('a', { ok: false, error: 'stalled' })
      expect(p.pick(0)).toBe('a')
      expect(moves).toEqual([])
      // Twice in a row: the next best of the race, for all.
      p.report('a', { ok: false, error: 'stalled' })
      expect([0, 1, 2].map(t => p.pick(t))).toEqual(['direct', 'direct', 'direct'])
      expect(moves).toEqual(['direct'])
      expect(p.keep!('a')).toBe(false)
      expect(p.describe()).toBe('Direct (A stopped working)')
      // A failure reported for a route it left is no reason to move again.
      p.report('a', { ok: false, error: 'stalled' })
      expect(p.pick(0)).toBe('direct')
    })

    it('races the routes when a download starts and puts every connection on the fastest', async () => {
      const file = random(8 * MiB)
      const h = await host({ files: { k: file }, bpsVia: { direct: 512 * 1024, a: 512 * 1024 } })
      closers.push(h.close)
      const m = manager(h, { routes, routeLabel: (id: string) => R.find(r => r.id === id)?.label ?? id })
      m.setPrefs({ threads: 4 })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
      const end = await settled(m, job.id, ['done', 'error'])
      expect(end.phase).toBe('done')
      expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
      // The race asked each route once, then every request of the download went by B.
      expect(h.vias.slice(0, 3).sort()).toEqual(['a', 'b', 'direct'])
      expect(new Set(h.vias.slice(3))).toEqual(new Set(['b']))
    })

    it('moves every connection to the next best when the route for all stops answering', async () => {
      const file = random(8 * MiB)
      // Direct wins the race (the others are slow), then hangs, as a route a host starts to block.
      let direct = 0
      const h = await host({ files: { k: file }, bpsVia: { a: 256 * 1024, b: 128 * 1024 }, hang: via => via === 'direct' && direct++ > 0 })
      closers.push(h.close)
      const m = manager(h, { routes })
      m.setPrefs({ threads: 4 })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
      // Once the race is over, A and B are as fast as Direct was.
      await until(() => m.get(job.id).routeId === 'direct')
      h.set({ bpsVia: {} })
      const end = await settled(m, job.id, ['done', 'error'])
      expect(end.phase).toBe('done')
      expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
      // After the race, every answer sent in full came by A, the race's second.
      expect(new Set(h.served.filter((_, i) => i >= 3))).toEqual(new Set(['a']))
    }, 20_000)

    it('keeps to the one route chosen, with no race', async () => {
      const file = random(6 * MiB)
      const h = await host({ files: { k: file } })
      closers.push(h.close)
      const m = manager(h, { routes })
      m.setPrefs({ threads: 3, route: 'via:a' })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
      expect((await settled(m, job.id, ['done', 'error'])).phase).toBe('done')
      expect(new Set(h.vias)).toEqual(new Set(['a']))
    })

    it('moves a running download to the route chosen for it, the connections receiving too', async () => {
      const file = random(8 * MiB)
      const h = await host({ files: { k: file }, bps: 2 * MiB })
      closers.push(h.close)
      const m = manager(h, { routes })
      m.setPrefs({ threads: 2, route: 'via:a' })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
      // Both connections receiving, well into their 4 MiB at 2 MiB/s (the count of what came moves only as
      // it is written, in big blocks: no use waiting on it).
      await until(() => m.get(job.id).threads.length === 2 && m.get(job.id).threads.every((t: any) => t.state === 'receiving'))
      await new Promise(resolve => setTimeout(resolve, 300))
      const s = m.setRoute(job.id, 'via:b')
      expect(s.routePick).toBe('via:b')
      // Every connection is on B at once, the receiving ones too: long before a 4 MiB piece at 2 MiB/s
      // could end by itself. (A request sent just before the change reaches the host after it, and is
      // cut and asked again by B: so the host's count is read from here.)
      const by = Date.now() + 1000
      await until(() => m.get(job.id).threads.every((t: any) => t.state === 'done' || t.route === 'b'))
      expect(Date.now()).toBeLessThan(by)
      const before = h.vias.length
      const end = await settled(m, job.id, ['done', 'error'])
      expect(end.phase).toBe('done')
      expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
      // Nothing went by A after that, and both connections asked again by B.
      expect(h.vias.slice(before).filter(v => v !== 'b')).toEqual([])
      expect(h.vias.filter(v => v === 'b').length).toBeGreaterThanOrEqual(2)
      // Its own choice is kept, also for the next start.
      expect(m.get(job.id).routePick).toBe('via:b')
    })

    it('leaves a route whose quota is used up (a 509) until it resets, goes on over the others, and remembers it after a restart', async () => {
      const file = random(8 * MiB)
      const h = await host({ files: { k: file }, quota: { a: 3600 } })
      closers.push(h.close)
      const label = (id: string) => R.find(r => r.id === id)?.label ?? id
      const m = manager(h, { routes, routeLabel: label })
      m.setPrefs({ threads: 3, route: 'all' })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', link: { url: 'https://mega.nz/file/x#y' } })
      const end = await settled(m, job.id, ['done', 'error'])
      expect(end.phase).toBe('done')
      expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
      const q = m.list().quotas
      expect(q).toHaveLength(1)
      expect(q[0]).toMatchObject({ host: 'mega.nz', label: 'MEGA', way: 'a', wayLabel: 'A' })
      expect(q[0].until).toBeGreaterThan(Date.now() + 3500_000)
      // A was asked once, by the connection that started on it, and never again.
      expect(h.vias.filter(v => v === 'a')).toHaveLength(1)
      m.close()
      const again = createDownloads({ dataDir: data, mediaBase: h.base, log: { warn() {} }, timings: FAST, routes, routeLabel: label })
      closers.push(() => again.close())
      expect(again.list().quotas.map((x: any) => x.way)).toEqual(['a'])
    })

    it('waits in the queue when every route has used the quota up, says until when, and goes on by itself after the reset', async () => {
      const file = random(4 * MiB)
      const h = await host({ files: { k: file }, quota: { direct: 1, a: 1, b: 2 } })
      closers.push(h.close)
      const m = manager(h, { routes })
      m.setPrefs({ threads: 2, route: 'all' })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', link: { url: 'https://mega.nz/file/x#y' } })
      const waiting = await until(() => {
        const s = m.get(job.id)
        return s.phase === 'queued' && s.waitUntil ? s : null
      })
      expect(waiting.waitFor).toBe('MEGA')
      expect(waiting.waitUntil).toBeGreaterThan(Date.now())
      expect(m.list().quotas.map((q: any) => q.way).sort()).toEqual(['a', 'b', 'direct'])
      h.set({ quota: undefined })
      const end = await settled(m, job.id, ['done', 'error'])
      expect(end.phase).toBe('done')
      expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
    })

    it('with one way out, a 509 makes the download wait for the reset (an hour when none is said), then it goes on', async () => {
      const file = random(2 * MiB)
      const h = await host({ files: { k: file }, quota: { '': 1 } })
      closers.push(h.close)
      const m = manager(h, { routes: () => [{ id: 'direct', label: 'Direct', ok: true }] })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', link: { url: 'https://mega.nz/file/x#y' } })
      await until(() => m.get(job.id).waitUntil)
      expect(m.list().quotas[0]).toMatchObject({ way: '*', wayLabel: null, label: 'MEGA' })
      h.set({ quota: undefined })
      expect((await settled(m, job.id, ['done', 'error'])).phase).toBe('done')
      // No time given: an hour.
      const h2 = await host({ files: { k: file }, quota: { '': null } })
      closers.push(h2.close)
      const m2 = createDownloads({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ph-dl-data-')), mediaBase: h2.base, log: { warn() {} }, timings: FAST, routes: () => [] })
      closers.push(() => m2.close())
      const j2 = await m2.add({ key: 'k', dir, name: 'Other.mp4', link: { url: 'https://mega.nz/file/z#w' } })
      const w = await until(() => m2.get(j2.id).waitUntil)
      expect(m2.list().quotas[0].until).toBeGreaterThan(Date.now() + 3500_000)
      // It tries again well before that: MEGA's quota comes back bit by bit.
      expect(w).toBeGreaterThan(Date.now() + 19 * 60_000)
      expect(w).toBeLessThan(Date.now() + 21 * 60_000)
      expect(m2.list().quotas[0].checkAt).toBe(w)
    })

    it('tries a route again before the reset MEGA named, goes on over it when it has quota again, and forgets that quota', async () => {
      const file = random(4 * MiB)
      const h = await host({ files: { k: file }, quota: { direct: 3 * 3600, a: 3 * 3600, b: 3 * 3600 } })
      closers.push(h.close)
      const m = manager(h, { routes, timings: { ...FAST, quotaRecheckMs: 300 } })
      m.setPrefs({ threads: 2, route: 'all' })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4', link: { url: 'https://mega.nz/file/x#y' } })
      const waiting = await until(() => {
        const s = m.get(job.id)
        return s.phase === 'queued' && s.waitUntil ? s : null
      })
      // Tried again in 300 ms, not in three hours.
      expect(waiting.waitUntil).toBeLessThan(Date.now() + 1000)
      expect(m.list().quotas.every((q: any) => q.until > Date.now() + 3 * 3500_000)).toBe(true)
      // Direct's window moved on: it answers again.
      h.set({ quota: { a: 3 * 3600, b: 3 * 3600 } })
      const end = await settled(m, job.id, ['done', 'error'])
      expect(end.phase).toBe('done')
      expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
      expect(m.list().quotas.map((q: any) => q.way)).not.toContain('direct')
    })

    it('goes the general way with one route on: nothing to choose', async () => {
      const file = random(4 * MiB)
      const h = await host({ files: { k: file } })
      closers.push(h.close)
      const m = manager(h, { routes: () => [{ id: 'direct', label: 'Direct', ok: true }] })
      m.setPrefs({ threads: 2 })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
      expect((await settled(m, job.id, ['done', 'error'])).phase).toBe('done')
      expect(new Set(h.vias)).toEqual(new Set(['']))
    })
  })

  describe('a download\'s own connections', () => {
    it('names each connection to the proxy, which keeps one connection to the host for it', async () => {
      const file = random(9 * MiB)
      const h = await host({ files: { k: file } })
      closers.push(h.close)
      const m = manager(h)
      m.setPrefs({ threads: 3 })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
      expect((await settled(m, job.id, ['done', 'error'])).phase).toBe('done')
      const named = h.conns.filter(Boolean)
      expect(new Set(named)).toEqual(new Set([`${job.id}.0`, `${job.id}.1`, `${job.id}.2`]))
    })

    it('two downloads from a host that allows two at once both finish: a connection gives its place back when it has no piece left', async () => {
      const a = random(6 * MiB)
      const b = random(2 * MiB)
      const h = await host({ files: { a, b }, bps: 3 * MiB })
      closers.push(h.close)
      const m = manager(h, { timings: { ...FAST, stealMin: 64 * MiB, limitWaitMs: 20 } })
      m.setPrefs({ threads: 2, maxActive: 2 })
      // The host allows two at once, and the first download holds both until it has no piece left.
      h.set({ maxConnections: 2 })
      const ja = await m.add({ key: 'a', dir, name: 'A.mp4' })
      await until(() => m.get(ja.id).received > 0)
      const jb = await m.add({ key: 'b', dir, name: 'B.mp4' })
      const [ea, eb] = await Promise.all([settled(m, ja.id, ['done', 'error']), settled(m, jb.id, ['done', 'error'])])
      expect(ea.phase).toBe('done')
      expect(eb.phase).toBe('done')
      expect(fs.readFileSync(path.join(dir, 'A.mp4')).equals(a)).toBe(true)
      expect(fs.readFileSync(path.join(dir, 'B.mp4')).equals(b)).toBe(true)
    }, 20_000)
  })

  describe('the queue: Pause downloads, and its order', () => {
    it('holds everything with Pause downloads, each keeping its state, and goes on as it was', async () => {
      const a = random(6 * MiB)
      const b = random(3 * MiB)
      const c = random(2 * MiB)
      const h = await host({ files: { a, b, c }, bps: 2 * MiB })
      closers.push(h.close)
      const m = manager(h)
      m.setPrefs({ threads: 2, maxActive: 1 })
      const ja = await m.add({ key: 'a', dir, name: 'A.mp4' })
      const jb = await m.add({ key: 'b', dir, name: 'B.mp4' })
      const jc = await m.add({ key: 'c', dir, name: 'C.mp4' })
      m.pause(jc.id)
      // A's connections well under way (what came is counted as it is written, in big blocks: no use waiting on it).
      await until(() => m.get(ja.id).threads.length > 0 && m.get(ja.id).threads.every((t: any) => t.state === 'receiving'))
      await new Promise(resolve => setTimeout(resolve, 300))
      m.setPrefs({ paused: true })
      // The running one waits at the front of the queue with what came; the paused one stays paused.
      await until(() => m.get(ja.id).phase === 'queued')
      const kept = m.get(ja.id).written
      expect(kept).toBeGreaterThan(0)
      expect(m.get(ja.id).queuePosition).toBe(1)
      expect(m.get(jb.id).queuePosition).toBe(2)
      expect(m.get(jc.id).phase).toBe('paused')
      expect(m.list().prefs.paused).toBe(true)
      // Nothing starts while it holds, a new one included.
      await new Promise(r => setTimeout(r, 300))
      expect(m.list().jobs.filter((j: any) => j.phase === 'video')).toEqual([])
      const asked = h.asked.length
      await new Promise(r => setTimeout(r, 200))
      expect(h.asked.length).toBe(asked)

      m.setPrefs({ paused: false })
      const ea = await settled(m, ja.id, ['done', 'error'])
      expect(ea.phase).toBe('done')
      expect(fs.readFileSync(path.join(dir, 'A.mp4')).equals(a)).toBe(true)
      expect((await settled(m, jb.id, ['done', 'error'])).phase).toBe('done')
      // Paused on its own: still paused.
      expect(m.get(jc.id).phase).toBe('paused')
    }, 20_000)

    it('moves a waiting one to the top, and it starts next', async () => {
      const files = { a: random(3 * MiB), b: random(MiB), c: random(MiB) }
      const h = await host({ files, bps: 3 * MiB })
      closers.push(h.close)
      const m = manager(h)
      m.setPrefs({ threads: 1, maxActive: 1 })
      const ja = await m.add({ key: 'a', dir, name: 'A.mp4' })
      const jb = await m.add({ key: 'b', dir, name: 'B.mp4' })
      const jc = await m.add({ key: 'c', dir, name: 'C.mp4' })
      expect([m.get(jb.id).queuePosition, m.get(jc.id).queuePosition]).toEqual([1, 2])
      const moved = m.move(jc.id, 0)
      expect(moved.queuePosition).toBe(1)
      expect(m.get(jb.id).queuePosition).toBe(2)
      // Only a waiting one moves.
      expect(() => m.move(ja.id, 0)).toThrow(/waiting/)
      await settled(m, ja.id, ['done', 'error'])
      await settled(m, jb.id, ['done', 'error'])
      // C came before B: its file was asked for first.
      const order = h.asked.map(x => x.split(' ')[0]).filter(k => k === 'b' || k === 'c')
      expect(order[0]).toBe('c')
    }, 20_000)
  })

  describe('the connections a host allows', () => {
    it('learns the limit from a refusal and makes the rest wait their turn', async () => {
      const gate = createHostGate({ probeMs: 60_000 })
      const held = await Promise.all([1, 2, 3, 4].map(() => gate.take('gofile.io')))
      expect(gate.limitOf('gofile.io')).toBe(null)
      // The fourth was refused: three is what it allows.
      expect(gate.refused('gofile.io')).toBe(3)
      held[3]()
      let fifth = false
      const waiting = gate.take('gofile.io', undefined, limit => expect(limit).toBe(3)).then((r) => {
        fifth = true
        return r
      })
      await new Promise(r => setTimeout(r, 10))
      expect(fifth).toBe(false)
      held[0]()
      const release = await waiting
      expect(fifth).toBe(true)
      release()
      release()
      // Another host is not held back.
      await gate.take('pixeldrain.com')
    })

    it('says nothing new about a refusal while more are open than the limit, and never goes under 1', () => {
      const gate = createHostGate()
      return (async () => {
        const held = await Promise.all([1, 2, 3, 4, 5].map(() => gate.take('h')))
        expect(gate.refused('h')).toBe(4)
        expect(gate.refused('h')).toBe(4)
        held.forEach(r => r())
        const one = await gate.take('h')
        expect(gate.refused('h')).toBe(1)
        one()
      })()
    })

    it('lets a waiting one go when its download stops', async () => {
      const gate = createHostGate()
      const held = await gate.take('h')
      gate.refused('h')
      const ctl = new AbortController()
      const waiting = gate.take('h', ctl.signal)
      ctl.abort()
      await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
      held()
      await gate.take('h')
    })

    it('tries one more after a quiet while with connections waiting', async () => {
      const gate = createHostGate({ probeMs: 30 })
      const held = await Promise.all([1, 2].map(() => gate.take('h')))
      // Two open, one refused: one allowed. The refused one closes.
      expect(gate.refused('h')).toBe(1)
      held[1]()
      const release = await gate.take('h')
      expect(gate.limitOf('h')).toBe(2)
      release()
      held[0]()
    })

    it('reads Retry-After and the site of a link', () => {
      expect(retryAfterMs('5')).toBe(5000)
      expect(retryAfterMs('Thu, 01 Jan 2026 00:00:10 GMT', Date.parse('Thu, 01 Jan 2026 00:00:00 GMT'))).toBe(10_000)
      expect(retryAfterMs(undefined)).toBe(null)
      expect(retryAfterMs('soon')).toBe(null)
      expect(hostKeyOf({ id: 'x', link: { url: 'https://store-eu-par-3.gofile.io/download/abc' } })).toBe('gofile.io')
      expect(hostKeyOf({ id: 'x', link: { url: 'https://gofile.io/d/abc' } })).toBe('gofile.io')
      expect(hostKeyOf({ id: 'x' })).toBe('job:x')
    })

    it('keeps one host by its several names: MEGA\'s, Pixeldrain\'s, and a site under a country\'s co.', () => {
      const key = (url: string) => hostKeyOf({ id: 'x', link: { url } })
      expect(key('https://mega.nz/file/a#b')).toBe('mega.nz')
      expect(key('https://mega.co.nz/#!a!b')).toBe('mega.nz')
      expect(key('https://gfs270n123.userstorage.mega.co.nz/dl/x')).toBe('mega.nz')
      expect(key('https://mega.io/file/a')).toBe('mega.nz')
      expect(key('https://pixeldrain.net/u/abc')).toBe('pixeldrain.com')
      expect(key('https://pixeldrain.com/api/file/abc')).toBe('pixeldrain.com')
      expect(key('https://www.example.co.uk/v.mp4')).toBe('example.co.uk')
      expect(key('https://cdn.site.com.au/v.mp4')).toBe('site.com.au')
    })

    it('tells a page from a video by its Content-Type', () => {
      const res = (type?: string) => ({ headers: type === undefined ? {} : { 'content-type': type } })
      expect(isWebPage(res('text/html; charset=utf-8'))).toBe(true)
      expect(isWebPage(res('application/json'))).toBe(true)
      expect(isWebPage(res('application/xhtml+xml'))).toBe(true)
      expect(isWebPage(res('video/mp4'))).toBe(false)
      expect(isWebPage(res('application/octet-stream'))).toBe(false)
      expect(isWebPage(res())).toBe(false)
    })

    it('tells a file\'s container by its first bytes, and names it to fit', async () => {
      const at = (name: string, b: Buffer) => {
        const p = path.join(dir, name)
        fs.writeFileSync(p, b)
        return p
      }
      const ebml = Buffer.alloc(64)
      ebml.writeUInt32BE(0x1A45DFA3, 0)
      ebml.write('matroska', 24, 'latin1')
      const webm = Buffer.from(ebml)
      webm.write('webm\0\0\0\0', 24, 'latin1')
      expect(await containerOf(at('a', ebml))).toBe('mkv')
      expect(await containerOf(at('b', webm))).toBe('webm')
      expect(await containerOf(at('c', random(4096)))).toBe('mp4')
      expect(await containerOf(at('d', Buffer.from('  <!doctype html><html>')))).toBe('page')
      expect(await containerOf(at('e', Buffer.from('{"error":"not found"}')))).toBe('page')
      expect(await containerOf(at('f', Buffer.from([0x47, 0x40, 0x00, 0x10])))).toBe(null)
      expect(await containerOf(at('g', Buffer.alloc(0)))).toBe(null)
      expect(withContainerExt('Clip.mp4', 'mkv')).toBe('Clip.mkv')
      expect(withContainerExt('Clip [AV1-10bit].mp4', 'mkv')).toBe('Clip [AV1-10bit].mkv')
      expect(withContainerExt('Clip.webm', 'mkv')).toBe('Clip.webm')
      expect(withContainerExt('Clip.mkv', 'mp4')).toBe('Clip.mp4')
      expect(withContainerExt('Clip.m4v', 'mp4')).toBe('Clip.m4v')
      expect(withContainerExt('Clip.mov', 'mp4')).toBe('Clip.mov')
      expect(withContainerExt('Clip', 'webm')).toBe('Clip.webm')
    })
  })

  describe('the check at the end', () => {
    it('catches a piece that came wrong, fetches it again, and passes', async () => {
      const file = random(3 * MiB)
      const h = await host({ files: { k: file }, corruptOnce: 100 })
      closers.push(h.close)
      const m = manager(h)
      m.setPrefs({ threads: 1 })
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
      const end = await settled(m, job.id)
      expect(end.phase).toBe('done')
      expect(end.note).toMatch(/differ from the source: fetched again and checked again/)
      expect(fs.readFileSync(path.join(dir, 'Clip.mp4')).equals(file)).toBe(true)
      expect(end.verified).toMatchObject({ coverage: true, container: 'mp4' })
      expect(end.verified.spots).toBeGreaterThan(0)
      expect(end.verified.text).toMatch(/^complete, \d+ spots match the source, a whole MP4$/)
    })

    it('fails a truncated MP4, keeping nothing, without renaming it', async () => {
      // ftyp, then an mdat that says it is 2 MiB long in a file that ends after 1 MiB of it.
      const file = Buffer.alloc(16 + 8 + MiB)
      file.writeUInt32BE(16, 0)
      file.write('ftypisom', 4, 'latin1')
      file.writeUInt32BE(8 + 2 * MiB, 16)
      file.write('mdat', 20, 'latin1')
      const h = await host({ files: { k: file } })
      closers.push(h.close)
      const m = manager(h)
      const job = await m.add({ key: 'k', dir, name: 'Clip.mp4' })
      const end = await settled(m, job.id)
      expect(end.phase).toBe('error')
      expect(end.error).toMatch(/^Integrity check failed: the MP4 is cut short: its mdat box runs 1 MB past the end/)
      expect(end.resumable).toBe(false)
      expect(fs.readdirSync(dir)).toEqual([])
    })

    it('fails an MP4 with no moov box', async () => {
      const file = Buffer.alloc(16 + 8 + 4096)
      file.writeUInt32BE(16, 0)
      file.write('ftypisom', 4, 'latin1')
      file.writeUInt32BE(8 + 4096, 16)
      file.write('mdat', 20, 'latin1')
      const h = await host({ files: { k: file } })
      closers.push(h.close)
      const m = manager(h)
      const end = await settled(m, (await m.add({ key: 'k', dir, name: 'Clip.mp4' })).id)
      expect(end.error).toMatch(/the MP4 has no moov box: the file is incomplete/)
    })

    it('fails a file whose SHA-256 does not match the host\'s, and passes one that does', async () => {
      const file = random(2 * MiB)
      const h = await host({ files: { bad: file, good: file } })
      closers.push(h.close)
      const sha = crypto.createHash('sha256').update(file).digest('hex')
      const m = manager(h, { hashOf: (key: string) => ({ algo: 'sha256', value: key === 'good' ? sha : '0'.repeat(64), from: 'Pixeldrain' }) })
      const bad = await settled(m, (await m.add({ key: 'bad', dir, name: 'Bad.mp4' })).id)
      expect(bad.phase).toBe('error')
      expect(bad.error).toBe('Integrity check failed: its SHA-256 does not match Pixeldrain\'s')
      expect(fs.existsSync(path.join(dir, 'Bad.mp4'))).toBe(false)
      const good = await settled(m, (await m.add({ key: 'good', dir, name: 'Good.mp4' })).id)
      expect(good.phase).toBe('done')
      expect(good.verified).toMatchObject({ hash: 'sha256', hashFrom: 'Pixeldrain' })
      expect(good.verified.text).toMatch(/SHA-256 matches Pixeldrain's/)
    })

    it('does not throw a good file away over an ETag that only looks like an MD5', async () => {
      const h = await host({ files: { k: random(MiB) }, etag: '"0123456789abcdef0123456789abcdef"' })
      closers.push(h.close)
      const m = manager(h)
      const end = await settled(m, (await m.add({ key: 'k', dir, name: 'Clip.mp4' })).id)
      expect(end.phase).toBe('done')
      expect(end.verified.hash).toBeNull()
      expect(end.verified.notes.join(' ')).toMatch(/ETag is not an MD5/)
    })

    it('fails a web page saved in place of the video', async () => {
      const h = await host({ files: { k: Buffer.from(`<!DOCTYPE html><html>${'x'.repeat(5000)}</html>`) } })
      closers.push(h.close)
      const m = manager(h)
      const end = await settled(m, (await m.add({ key: 'k', dir, name: 'Clip.mp4' })).id)
      expect(end.error).toMatch(/web page/)
    })

    it('walks Matroska: a Segment longer than the file is cut short; an unknown size is fine', async () => {
      const ebml = (segSize: Buffer, body: number) => Buffer.concat([
        Buffer.from([0x1A, 0x45, 0xDF, 0xA3, 0x84]),
        Buffer.from('webm'),
        Buffer.from([0x18, 0x53, 0x80, 0x67]),
        segSize,
        Buffer.alloc(body),
      ])
      const write = (b: Buffer) => {
        const f = path.join(dir, 'x.webm')
        fs.writeFileSync(f, b)
        return checkContainer(f, b.length, 'x.webm', 'video/webm')
      }
      // 8-byte size 0x01 + 4096, but only 1000 bytes follow.
      const cut = await write(ebml(Buffer.from([0x01, 0, 0, 0, 0, 0, 0x10, 0x00]), 1000))
      expect(cut.problem).toMatch(/WebM is cut short/)
      const unknown = await write(ebml(Buffer.from([0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]), 1000))
      expect(unknown).toEqual({ container: 'webm' })
      const whole = await write(ebml(Buffer.from([0x83, 0, 0, 0].slice(0, 1)), 3))
      expect(whole).toEqual({ container: 'webm' })
    })

    it('reads a plain MD5 ETag only, and plans its windows at each piece\'s ends', () => {
      expect(etagMd5('"9e107d9d372bb6826bd81d3542a419d6"')).toBe('9e107d9d372bb6826bd81d3542a419d6')
      expect(etagMd5('W/"9e107d9d372bb6826bd81d3542a419d6"')).toBeNull()
      expect(etagMd5('"9e107d9d372bb6826bd81d3542a419d6-3"')).toBeNull()
      const w = spotWindows([[0, MiB], [MiB, 2 * MiB]], 2 * MiB, () => 0.5)
      expect(w.map(x => x.start)).toEqual([0, MiB - 65536, 65536 + (MiB - 3 * 65536) / 2, MiB, 2 * MiB - 65536, MiB + 65536 + (MiB - 3 * 65536) / 2])
      const list: [number, number][] = [[0, 100]]
      expect(subtractRange(list, 10, 20)).toEqual([[0, 10], [20, 100]])
    })
  })

  describe('the piece plan', () => {
    const GiB = 1024 * MiB
    const sizes = (p: [number, number][]) => p.map(([a, b]) => b - a)

    it('gives 4 connections one big range each: 1.2 GB is 4 × 300 MB', () => {
      const plan = planPieces([[0, 1200 * MiB]], 4, 500 * MiB)
      expect(sizes(plan)).toEqual([300 * MiB, 300 * MiB, 300 * MiB, 300 * MiB])
      expect(plan[0][0]).toBe(0)
      expect(plan[3][1]).toBe(1200 * MiB)
    })

    it('caps a piece at the chunk size: 3 GB at 500 MB is 6 chunks, taken in turn', () => {
      expect(sizes(planPieces([[0, 3 * GiB]], 4, 512 * MiB))).toEqual(Array.from({ length: 6 }, () => 512 * MiB))
    })

    it('shrinks a chunk bigger than an even share: 10 GB at 5 GB with 4 connections is 4 × 2.5 GB', () => {
      expect(sizes(planPieces([[0, 10 * GiB]], 4, 5 * GiB))).toEqual([2.5 * GiB, 2.5 * GiB, 2.5 * GiB, 2.5 * GiB])
    })

    it('goes on from the byte reached inside a piece, never its start', () => {
      // 300 MB pieces; the first got to 100 MB, the third to 650 MB before the pause.
      const done: [number, number][] = []
      addRange(done, 0, 100 * MiB)
      addRange(done, 300 * MiB, 650 * MiB)
      const plan = planPieces(gapsOf(done, 1200 * MiB), 4, 500 * MiB)
      expect(plan[0][0]).toBe(100 * MiB)
      expect(plan.some(([a]) => a === 650 * MiB)).toBe(true)
      expect(plan.some(([a]) => a === 0 || a === 300 * MiB)).toBe(false)
      expect(sizes(plan).reduce((n, b) => n + b, 0)).toBe(1200 * MiB - 450 * MiB)
    })

    it('keeps the chunk size within bounds, 5 GB allowed', () => {
      expect(cleanPrefs({ chunkSize: 5 * GiB }).chunkSize).toBe(5 * GiB)
      expect(cleanPrefs({ chunkSize: 1 }).chunkSize).toBe(16 * MiB)
      expect(cleanPrefs({ chunkSize: 1e15 }).chunkSize).toBe(16 * GiB)
      expect(cleanPrefs({}).chunkSize).toBe(500 * MiB)
    })
  })
})
