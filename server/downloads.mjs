/**
 * Videos downloaded by the backend: straight to disk, never through the page.
 *
 * The app hands over a video it has resolved (its /media key on this proxy),
 * the folder (a path on disk) and the file's name, after writing the scripts
 * beside it itself. From there the download is the backend's:
 *
 * - Several connections at once, each fetching its own range of the file
 *   through the proxy's own /media (so http hosts, MEGA, HLS and the routes of
 *   Settings → Network all work as they do for playing). A connection that is
 *   done takes half of the slowest one's remaining range.
 * - Each piece is written where it belongs in "<name>.part" as it comes (no
 *   order to wait for), and the part is renamed once the file is all there,
 *   so the library never lists half a video.
 * - What is on disk is remembered (downloads.json in the data folder, never
 *   beside the video): a pause, a failure or closing playhound keeps it, and
 *   the download goes on from there. One that was running when playhound
 *   closed goes on by itself at the next start.
 * - A connection that fails tries again after 1, 2, 4, 8 and 15 s. An address
 *   that expired (the proxy keeps one a few hours) is asked for again from
 *   the post's link, once a run.
 * - As many at a time as the app's "At the same time" says, the others
 *   waiting their turn; one speed limit for all of them together.
 *
 * Before the part is renamed the file is checked (`verify`): every byte there
 * and the size right; small windows of each piece read from the source again
 * and compared with the disk; the host's checksum where it gives one
 * (Pixeldrain's SHA-256, Gofile's MD5); the inside of an MP4 or a Matroska
 * file walked to its end. A piece that differs is fetched again once and the
 * file checked again; a file that still fails is not renamed, and says why.
 *
 * A stream in pieces (HLS) is packaged by the proxy first (save.mjs) and then
 * saved on one connection: it can't go on from the middle, so a pause starts
 * it over.
 */

import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import process from 'node:process'

const MiB = 1024 * 1024
/** A connection's range is split for a free one when this much of it is left. */
const MIN_SPLIT = 2 * MiB
const RETRY_MS = [1000, 2000, 4000, 8000, 15000]
/** Answers that will not change by asking again: the address is gone or refused. */
const GONE = new Set([401, 403, 404, 410])
const HEADERS_MS = 30_000
const STALL_MS = 45_000
const SAVE_MS = 1000
const SPEED_WINDOW_MS = 3000
export const MAX_THREADS = 6
export const MAX_ACTIVE = 5
/** Chunk size bounds: the most one connection asks for at a time. */
export const MIN_CHUNK = 16 * MiB
export const MAX_CHUNK = 16 * 1024 * MiB
export const DEFAULT_PREFS = Object.freeze({ threads: 4, maxActive: 2, speedLimit: 0, route: 'auto', chunkSize: 500 * MiB, verify: true, vrNames: true, paused: false })
/** The piece of the file each route is asked for in the race that picks one (Route: automatic), and how long the race may take. */
const RACE_BYTES = 3 * MiB
const RACE_MS = 6000
/** A running connection's piece is split for a free one only when this much of it is left: a split closes its connection. */
const STEAL_MIN = 32 * MiB
const PHASES = new Set(['queued', 'video', 'paused', 'done', 'error'])
/** How long a way waits when a host says its free transfer quota is used up there but not for how long (MEGA's 509 without X-MEGA-Time-Left). */
const QUOTA_WAIT_MS = 60 * 60_000
/** Asking the post's link again for a fresh address, when the first try fails: after these waits. */
const REFRESH_RETRY_MS = [3000, 10_000]
/** Fresh addresses one run may ask for: more means the link itself no longer works. */
const REFRESH_MAX = 3
/**
 * A way whose quota is used up is tried again after this long, even before the reset the host named: MEGA's
 * quota is a rolling window, so its "time left" is when all of it is back, and a download often fits sooner.
 */
const QUOTA_RECHECK_MS = 20 * 60_000
/** A quota counted for the proxy's own choice of way (fewer than two routes on). */
const ANY_WAY = '*'

/** A request the app should not have made: a 400. */
export class DownloadInputError extends Error {}

/** The same video from the same link into the same folder is on the list already (waiting, running, paused, or saved and there): a 409 naming it. */
export class DuplicateDownload extends DownloadInputError {
  constructor(job) {
    super(job.phase === 'done' ? `Already downloaded as ${job.saved ?? job.name}` : `Already on the Downloads page: ${job.name}`)
    this.status = 409
    this.existing = job
  }
}
class HttpStatusError extends Error {
  constructor(status, detail = '') {
    super(`The video answered HTTP ${status}${detail ? `: ${detail}` : ''}`)
    this.status = status
  }
}
class DiskWriteError extends Error {}
/** Not enough room on the disk for the whole file: refused before a byte is written. */
class DiskSpaceError extends Error {}
class ChangedError extends Error {}
/** A connection moved to another route while it received: it asks for the rest there. */
class MovedError extends Error {}
/** The host's free transfer quota is used up on the way this connection asked by (a 509). */
class QuotaHit extends Error {}
/** The file came, but is not right: `repair` names the ranges to fetch again, where that can help. */
class IntegrityError extends Error {
  constructor(message, repair = null) {
    super(`Integrity check failed: ${message}`)
    this.repair = repair
  }
}

const GiB = 1024 * MiB
const fmtBytes = n => (n >= GiB ? `${(n / GiB).toFixed(1)} GB` : n >= MiB ? `${Math.round(n / MiB)} MB` : `${Math.round(n / 1024)} KB`)

const abortError = () => Object.assign(new Error('Cancelled'), { name: 'AbortError' })
const isAbort = e => e?.name === 'AbortError'

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted)
      return reject(abortError())
    let timer = null
    function stop() {
      clearTimeout(timer)
      reject(abortError())
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })
}

function whole(v, min, max, fallback) {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

/** Settings as the app sends them, made sound. */
export function cleanPrefs(raw) {
  const p = raw && typeof raw === 'object' ? raw : {}
  return {
    threads: whole(p.threads, 1, MAX_THREADS, DEFAULT_PREFS.threads),
    maxActive: whole(p.maxActive, 1, MAX_ACTIVE, DEFAULT_PREFS.maxActive),
    speedLimit: Math.max(0, whole(p.speedLimit, 0, Number.MAX_SAFE_INTEGER, 0)),
    route: cleanRoute(p.route),
    chunkSize: whole(p.chunkSize, MIN_CHUNK, MAX_CHUNK, DEFAULT_PREFS.chunkSize),
    // The check when a file has come (Downloads → Check each file); only off when turned off.
    verify: p.verify !== false,
    // A finished VR video named so headset players show it in VR (Downloads → Name VR videos for DeoVR).
    vrNames: p.vrNames !== false,
    // Downloads → Pause downloads: nothing downloads, and each keeps its own state for when they go on.
    paused: p.paused === true,
  }
}

/**
 * What is left of a file, as the pieces the connections take in turn: each
 * one contiguous range of min(chunk size, an even share of what is left), so
 * every connection has work from the start. 4 connections and 1.2 GB left:
 * 4 pieces of 300 MB; 3 GB at 500 MB chunks: 6 pieces; 10 GB at 5 GB chunks
 * with 4 connections: 4 pieces of 2.5 GB. A gap left by a resume is cut the
 * same way, starting from the byte reached, never from a piece's start.
 */
export function planPieces(gaps, threads, chunkSize) {
  const left = rangeBytes(gaps)
  if (!left)
    return []
  const size = Math.max(MiB, Math.min(chunkSize, Math.ceil(left / Math.max(1, threads))))
  const out = []
  for (const [a, b] of gaps) {
    for (let at = a; at < b; at += size)
      out.push([at, Math.min(b, at + size)])
  }
  return out
}

const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
const BAD_CHARS = /[<>:"/\\|?*]/

/** A plain file name, safe on every system: no folders, nothing Windows refuses. Throws otherwise. */
export function checkName(name) {
  const n = String(name ?? '')
  const control = [...n].some(c => c.charCodeAt(0) < 32)
  if (!n || n.length > 240 || n === '.' || n === '..' || control || BAD_CHARS.test(n) || /[. ]$/.test(n) || RESERVED.test(n))
    throw new DownloadInputError(`"${n}" can't be a file name`)
  return n
}

/** "Clip.mp4" when free in `dir`, else "Clip (2).mp4", "Clip (3).mp4"… */
async function freeName(dir, name) {
  const ext = path.extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${stem} (${n})${ext}`
    try {
      await fsp.access(path.join(dir, candidate))
    }
    catch (err) {
      // Only what is not there is free: a folder that can't be read says nothing.
      if (err?.code === 'ENOENT')
        return candidate
      throw err
    }
  }
}

/** Write all of `buf` at `at`: one write may take less than it was given. */
async function writeAll(fh, buf, at) {
  for (let done = 0; done < buf.length;) {
    const { bytesWritten } = await fh.write(buf, done, buf.length - done, at + done)
    if (!bytesWritten)
      throw new Error('the disk took nothing')
    done += bytesWritten
  }
}

/** What may be listed as written beside a video, and so goes when it is cancelled: scripts and subtitles, never a video. */
const COMPANION = /\.(?:funscript|json|srt|vtt|ass|ssa|sub|csv|txt)$/i

// ─── Ranges on disk ──────────────────────────────────────────────────────────

/** Add [s, e) to a sorted list of disjoint ranges, merging what touches. */
export function addRange(list, s, e) {
  if (e <= s)
    return list
  const out = []
  let placed = false
  for (const [a, b] of list) {
    if (b < s) {
      out.push([a, b])
    }
    else if (a > e) {
      if (!placed) {
        out.push([s, e])
        placed = true
      }
      out.push([a, b])
    }
    else {
      s = Math.min(s, a)
      e = Math.max(e, b)
    }
  }
  if (!placed)
    out.push([s, e])
  list.length = 0
  list.push(...out)
  return list
}

export function rangeBytes(list) {
  return list.reduce((n, [a, b]) => n + (b - a), 0)
}

/** Take [s, e) out of a sorted list of disjoint ranges. */
export function subtractRange(list, s, e) {
  const out = []
  for (const [a, b] of list) {
    if (b <= s || a >= e) {
      out.push([a, b])
      continue
    }
    if (a < s)
      out.push([a, s])
    if (b > e)
      out.push([e, b])
  }
  list.length = 0
  list.push(...out)
  return list
}

/** How much of [s, e) the list has already. */
export function overlapBytes(list, s, e) {
  let n = 0
  for (const [a, b] of list)
    n += Math.max(0, Math.min(b, e) - Math.max(a, s))
  return n
}

/** What of [0, total) is not in the list. */
export function gapsOf(list, total) {
  const out = []
  let at = 0
  for (const [a, b] of list) {
    if (a > at)
      out.push([at, Math.min(a, total)])
    at = Math.max(at, b)
  }
  if (at < total)
    out.push([at, total])
  return out.filter(([a, b]) => b > a)
}

// ─── Speed ───────────────────────────────────────────────────────────────────

export class RateLimiter {
  constructor(bps = 0) {
    this.setLimit(bps)
  }

  setLimit(bps) {
    this.rate = bps > 0 ? bps : 0
    this.burst = Math.max(64 * 1024, this.rate / 4)
    this.tokens = this.burst
    this.at = performance.now()
  }

  async take(bytes, signal) {
    for (;;) {
      if (!this.rate)
        return
      const now = performance.now()
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.at) * this.rate) / 1000)
      this.at = now
      const need = Math.min(bytes, this.burst)
      if (this.tokens >= need) {
        // A chunk bigger than the bucket is let through and paid off after.
        this.tokens -= bytes
        return
      }
      await sleep(Math.max(5, ((need - this.tokens) / this.rate) * 1000), signal)
    }
  }
}

class SpeedMeter {
  constructor() {
    this.samples = []
  }

  add(bytes) {
    const now = performance.now()
    this.samples.push([now, bytes])
    while (this.samples.length && now - this.samples[0][0] > SPEED_WINDOW_MS)
      this.samples.shift()
  }

  get speed() {
    const now = performance.now()
    while (this.samples.length && now - this.samples[0][0] > SPEED_WINDOW_MS)
      this.samples.shift()
    if (!this.samples.length)
      return 0
    const bytes = this.samples.reduce((n, [, b]) => n + b, 0)
    return (bytes / Math.max(1000, now - this.samples[0][0])) * 1000
  }
}

// ─── Routes (Downloads → Route) ──────────────────────────────────────────────

/**
 * Which way a download's connections go, over the proxy's own /media with
 * `?via=`:
 *
 * - auto: when the download starts, every route that is on is asked for the
 *   same small piece of the file at once (a race), and the one that brings it
 *   fastest carries all the connections. It stays for the whole download: it
 *   moves only when it fails (twice in a row), to the next best of the race.
 *   Nothing from earlier downloads, the forum or speed tests decides it.
 * - via:<id>: that route only (Direct, or a profile from Settings → Network).
 * - all: the connections spread over every route, so their speeds add up; one
 *   that fails twice in a row is left out.
 *
 * With fewer than two routes on (no proxy profile) there is nothing to choose:
 * the general way from Settings → Network, as before.
 */
const ROUTE_PICK = /^via:[\w-]{1,40}$/
/** A route choice made sound: auto, all or via:<id>; anything else (the old "default" and "fastest") is auto. */
export function cleanRoute(v) {
  return v === 'all' || (typeof v === 'string' && ROUTE_PICK.test(v)) ? v : 'auto'
}

const MAX_FAILS = 2
const defaultPlanner = { mode: null, pick: () => null, report: () => {}, describe: () => null, current: () => null }

const mbps = bps => (bps >= MiB ? `${(bps / MiB).toFixed(1)} MB/s` : `${Math.round(bps / 1024)} KB/s`)

/**
 * Auto: the race's winner for every connection, until it fails twice in a row.
 * @param {{ id: string, label: string }[]} routes
 * @param {{ id: string, bps: number | null, error?: string }[] | null} race  each route's result, as raced
 * @param {{ missing?: string | null }} [o]  a route chosen that is not on (said in describe)
 */
export function autoRoutes(routes, race = null, { missing = null, why: reason = null } = {}) {
  const result = new Map((race ?? []).map(r => [r.id, r]))
  const rank = r => (result.get(r.id)?.bps != null ? 0 : result.has(r.id) ? 2 : 1)
  const list = routes.map((r, i) => ({ id: r.id, label: r.label, i, fails: 0, out: false }))
  // Fastest first; those that did not answer last; Direct first among the rest.
  list.sort((a, b) => rank(a) - rank(b)
    || (result.get(b.id)?.bps ?? 0) - (result.get(a.id)?.bps ?? 0)
    || Number(b.id === 'direct') - Number(a.id === 'direct')
    || a.i - b.i)
  let best = list[0]
  let why = race ? 'won' : 'first'
  let left = null
  const listeners = new Set()
  function move() {
    const old = best
    old.out = true
    const next = list.find(r => !r.out)
    if (next) {
      best = next
    }
    else {
      // Every route failed: around again from the one after, the failures forgotten.
      for (const r of list) {
        r.out = false
        r.fails = 0
      }
      best = list[(list.indexOf(old) + 1) % list.length]
    }
    best.fails = 0
    left = old.label
    why = 'moved'
    for (const cb of listeners)
      cb(best.id)
  }
  return {
    mode: 'auto',
    pick: () => best?.id ?? null,
    /** An answer on the route for all: its failures so far were passing. */
    answered(route) {
      if (route === best?.id)
        best.fails = 0
    },
    report(route, outcome) {
      if (!best || route !== best.id)
        return
      if (outcome.ok) {
        best.fails = 0
        return
      }
      if (++best.fails >= MAX_FAILS && list.length > 1)
        move()
    },
    /** Whether a connection on `route` stays there: only the route for all does. */
    keep: route => route === (best?.id ?? null),
    current: () => best?.id ?? null,
    onChange(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    /** How the race went, for the page. */
    race: () => list.map(r => ({ id: r.id, label: r.label, bps: result.get(r.id)?.bps ?? null, error: result.get(r.id)?.error ?? null })),
    describe() {
      if (!best)
        return null
      const pre = reason ? `${reason}, so automatic: ` : missing ? `${missing} is not on, so automatic: ` : ''
      if (why === 'moved')
        return `${pre}${best.label} (${left} stopped working)`
      const won = result.get(best.id)
      if (why === 'won' && won?.bps != null) {
        const others = list.filter(r => r !== best && result.has(r.id))
          .map(r => `${r.label} ${result.get(r.id).bps != null ? mbps(result.get(r.id).bps) : 'no answer'}`)
        return `${pre}${best.label}, the fastest at the start (${mbps(won.bps)}${others.length ? `; ${others.join(', ')}` : ''})`
      }
      if (why === 'won')
        return `${pre}${best.label}: no route answered the race, trying them in turn`
      return `${pre}${best.label}`
    },
  }
}

/** One route for every connection, whatever happens: the one chosen. */
export function pinnedRoute(route, text = null) {
  return {
    mode: 'via',
    pick: () => route.id,
    report: () => {},
    keep: r => r === route.id,
    current: () => route.id,
    describe: () => text ?? `${route.label}, as chosen`,
  }
}

/** Every route at once: connection n on route n, round the ones that still work. */
export function allRoutes(routes) {
  const list = routes.map(r => ({ id: r.id, label: r.label, bytes: 0, fails: 0, out: false }))
  const live = () => list.filter(r => !r.out)
  return {
    mode: 'all',
    pick(thread) {
      const on = live()
      return (on.length ? on[thread % on.length] : list[0])?.id ?? null
    },
    report(route, outcome) {
      const s = list.find(r => r.id === route)
      if (!s)
        return
      if (outcome.ok) {
        s.bytes += outcome.bytes ?? 0
        s.fails = 0
        return
      }
      // Never every route out: the last one standing keeps being tried.
      if (++s.fails >= MAX_FAILS && list.some(r => r !== s && !r.out))
        s.out = true
    },
    /** The route that has brought the most, for reads outside the connections. */
    current() {
      return ([...live()].sort((a, b) => b.bytes - a.bytes)[0] ?? list[0])?.id ?? null
    },
    describe() {
      const on = live()
      return on.length > 1 ? `Spread over ${on.map(r => r.label).join(', ')}` : on[0] ? `Only ${on[0].label} works` : null
    },
  }
}

// ─── Fetching ────────────────────────────────────────────────────────────────

/** Connections to the proxy's own /media: as many as the downloads want, kept open between pieces. */
const loopAgent = new http.Agent({ keepAlive: true, maxSockets: Infinity })

/**
 * A GET answered as a Node response; aborted with `signal`, given up on when
 * no answer comes in 30 s. `agent` for a connection of its own (each thread
 * keeps one, downloads.mjs); `onSocket(reused)` says whether a kept
 * connection carried it.
 */
function request(url, { headers = {}, signal, method = 'GET', timeoutMs = HEADERS_MS, agent, onSocket } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted)
      return reject(abortError())
    const u = new URL(url)
    const lib = u.protocol === 'https:' ? https : http
    let timer = null
    const req = lib.request(u, { method, headers, agent: u.protocol === 'https:' ? undefined : (agent ?? loopAgent) }, (res) => {
      cleanup()
      resolve(res)
    })
    if (onSocket)
      req.once('socket', () => onSocket(!!req.reusedSocket))
    const stop = () => req.destroy(abortError())
    function cleanup() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
    }
    timer = setTimeout(() => req.destroy(new Error(`No answer in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs)
    signal?.addEventListener('abort', stop, { once: true })
    req.on('error', (err) => {
      cleanup()
      reject(signal?.aborted ? abortError() : err)
    })
    req.end()
  })
}

async function readText(res, limit = 2000) {
  let text = ''
  try {
    for await (const chunk of res) {
      text += chunk.toString('utf8')
      if (text.length > limit)
        break
    }
  }
  catch {}
  res.destroy()
  return text.slice(0, limit)
}

/** An answer's JSON body, or { error: its text }. */
async function answerJson(res) {
  const text = (await readText(res, 2000)).trim()
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' ? v : { error: text }
  }
  catch {
    return { error: text }
  }
}

/** The name of a host the page shows: MEGA for mega.nz. */
export function hostLabel(host) {
  return /^mega\./.test(host) ? 'MEGA' : host
}

/** The error text an answer carries, short: "This stream has expired; open the link again". */
async function answerText(res) {
  const text = (await readText(res, 600)).trim()
  try {
    return JSON.parse(text)?.error ?? text
  }
  catch {
    return text
  }
}

/** "bytes 0-99/1000" → { start: 0, end: 99, total: 1000 }; a 416's "bytes *" form too (start and end null). */
export function parseContentRange(v) {
  const m = /bytes\s+(?:(\d+)-(\d+)|\*)\/(\d+|\*)/i.exec(v ?? '')
  if (!m)
    return null
  return {
    start: m[1] !== undefined ? Number(m[1]) : null,
    end: m[2] !== undefined ? Number(m[2]) : null,
    total: m[3] === '*' ? null : Number(m[3]),
  }
}

// ─── Checking a finished file ────────────────────────────────────────────────

const SPOT = 64 * 1024
/** Pieces compared with the source at most: evenly chosen past that. */
const MAX_SPOT_PIECES = 32

/**
 * The windows of the file read again from the source: each piece's first and
 * last 64 KiB and one spot in between. A piece written at the wrong place, or
 * cut short, differs at its start or its end.
 */
export function spotWindows(pieces, total, random = Math.random) {
  let list = pieces.filter(([a, b]) => b > a && b <= total)
  if (!list.length)
    list = total > 0 ? [[0, total]] : []
  if (list.length > MAX_SPOT_PIECES) {
    const step = list.length / MAX_SPOT_PIECES
    list = Array.from({ length: MAX_SPOT_PIECES }, (_, i) => list[Math.floor(i * step)])
  }
  const out = []
  for (const [a, b] of list) {
    const len = b - a
    const w = Math.min(SPOT, len)
    out.push({ piece: [a, b], start: a, end: a + w })
    if (len > SPOT)
      out.push({ piece: [a, b], start: b - w, end: b })
    if (len > 3 * SPOT) {
      const at = a + SPOT + Math.floor(random() * (len - 3 * SPOT))
      out.push({ piece: [a, b], start: at, end: at + SPOT })
    }
  }
  return out
}

/** An ETag that is a plain MD5 ("9e107d9d372bb6826bd81d3542a419d6"); not a weak or multipart one. */
export function etagMd5(etag) {
  return /^"?([a-f\d]{32})"?$/i.exec(String(etag ?? '').trim())?.[1]?.toLowerCase() ?? null
}

const HASH_NAMES = { sha256: 'SHA-256', md5: 'MD5', sha1: 'SHA-1' }

async function readAt(fh, start, length) {
  const buf = Buffer.alloc(length)
  let got = 0
  while (got < length) {
    const { bytesRead } = await fh.read(buf, got, length - got, start + got)
    if (!bytesRead)
      break
    got += bytesRead
  }
  return buf.subarray(0, got)
}

/** The 1–8 byte length of an EBML number starting with `b`, or 0 for none. */
const vintLength = b => (b ? 8 - Math.floor(Math.log2(b)) : 0)

/**
 * What the inside of the file says. MP4/MOV: the top-level boxes must tile the
 * file exactly, with a moov (and an ftyp, but for an old .mov). Matroska/WebM:
 * the EBML header, and a Segment that fits in the file (an unknown size is
 * fine). Anything else is reported as unknown, never failed; a web page saved
 * in place of the video always is.
 * Resolves { container, problem?, note? }.
 */
export async function checkContainer(file, size, name, type = '') {
  const fh = await fsp.open(file, 'r')
  try {
    const head = await readAt(fh, 0, Math.min(64, size))
    const text = head.toString('latin1').trimStart().toLowerCase()
    if (text.startsWith('<!doctype') || text.startsWith('<html') || text.startsWith('<?xml') || text.startsWith('{"'))
      return { container: null, problem: 'the host sent a web page or an error, not the video' }
    const ext = path.extname(name).toLowerCase()
    const t = String(type ?? '').toLowerCase()
    if (['.mp4', '.m4v', '.mov', '.m4a', '.3gp'].includes(ext) || /mp4|quicktime/.test(t))
      return await walkBoxes(fh, size, ext === '.mov' ? 'mov' : 'mp4')
    if (['.mkv', '.webm', '.mka'].includes(ext) || /matroska|webm/.test(t))
      return await walkEbml(fh, size, ext === '.webm' || t.includes('webm') ? 'webm' : 'mkv')
    return { container: null, note: `${ext || 'this kind of file'} is not checked inside` }
  }
  finally {
    await fh.close()
  }
}

async function walkBoxes(fh, size, kind) {
  const label = kind === 'mov' ? 'MOV' : 'MP4'
  const first = (await readAt(fh, 4, 4)).toString('latin1')
  if (!/^[\w ©]{4}$/.test(first))
    return { container: null, note: `it does not look like an ${label} inside` }
  const seen = new Set()
  let pos = 0
  for (let n = 0; pos < size && n < 1_000_000; n++) {
    // Junk after the index (moov) keeps no player from it: `playable` says so.
    const playable = seen.has('moov')
    if (pos + 8 > size)
      return { container: kind, problem: `the ${label} ends inside a box header: the file is cut short`, playable }
    const h = await readAt(fh, pos, 16)
    let length = h.readUInt32BE(0)
    const box = h.toString('latin1', 4, 8)
    let header = 8
    if (length === 1) {
      if (h.length < 16)
        return { container: kind, problem: `the ${label} ends inside its ${box} box header`, playable }
      length = Number(h.readBigUInt64BE(8))
      header = 16
    }
    else if (length === 0) {
      length = size - pos
    }
    if (length < header)
      return { container: kind, problem: `the ${label}'s ${box} box has a broken size`, playable }
    if (pos + length > size)
      return { container: kind, problem: `the ${label} is cut short: its ${box} box runs ${fmtBytes(pos + length - size)} past the end`, playable }
    seen.add(box)
    pos += length
  }
  if (!seen.has('moov'))
    return { container: kind, problem: `the ${label} has no moov box: the file is incomplete` }
  if (!seen.has('ftyp') && kind !== 'mov')
    return { container: kind, problem: `the ${label} has no ftyp box: it is not a whole MP4` }
  return { container: kind }
}

async function walkEbml(fh, size, kind) {
  const label = kind === 'webm' ? 'WebM' : 'Matroska file'
  const head = await readAt(fh, 0, Math.min(size, 64 * 1024))
  if (head.length < 4 || head.readUInt32BE(0) !== 0x1A45DFA3)
    return { container: null, note: `it does not look like a ${label} inside` }
  const readVint = (at) => {
    const len = vintLength(head[at])
    if (!len || at + len > head.length)
      return null
    let value = head[at] & (0xFF >> len)
    let unknown = value === (0xFF >> len)
    for (let i = 1; i < len; i++) {
      value = value * 256 + head[at + i]
      unknown &&= head[at + i] === 0xFF
    }
    return { len, value, unknown }
  }
  const ebmlSize = readVint(4)
  if (!ebmlSize)
    return { container: kind, problem: `the ${label}'s header is broken` }
  const segAt = 4 + ebmlSize.len + ebmlSize.value
  if (segAt + 4 > head.length)
    return { container: kind, problem: `the ${label} ends after its header` }
  if (head.readUInt32BE(segAt) !== 0x18538067)
    return { container: kind, note: `the ${label} has no Segment where it should, not checked further` }
  const seg = readVint(segAt + 4)
  if (!seg)
    return { container: kind, problem: `the ${label}'s Segment size is broken` }
  const end = segAt + 4 + seg.len + seg.value
  if (!seg.unknown && end > size)
    return { container: kind, problem: `the ${label} is cut short: ${fmtBytes(end - size)} of it are missing` }
  return { container: kind }
}

/** "complete, 18 spots match the source, SHA-256 matches": a check that passed, in words. */
export function verifiedText(v) {
  if (!v)
    return ''
  if (v.skipped)
    return 'complete (the check after downloading is off)'
  return [
    v.coverage ? 'complete' : null,
    v.spots ? `${v.spots} spot${v.spots === 1 ? '' : 's'} match the source` : null,
    v.hash ? `${HASH_NAMES[v.hash] ?? v.hash} matches${v.hashFrom ? ` ${v.hashFrom}'s` : ''}` : null,
    v.container ? `a whole ${v.container === 'mov' ? 'MOV' : v.container === 'mp4' ? 'MP4' : v.container === 'webm' ? 'WebM' : 'Matroska file'}` : null,
  ].filter(Boolean).join(', ')
}

// ─── The manager ─────────────────────────────────────────────────────────────

const SAVED_FIELDS = ['id', 'key', 'dir', 'name', 'part', 'size', 'hls', 'link', 'meta', 'files', 'phase', 'total', 'etag', 'lastModified', 'type', 'ranges', 'done', 'chunks', 'hash', 'verified', 'saved', 'error', 'note', 'resumable', 'startedAt', 'endedAt', 'activeMs', 'handled', 'queuedAt', 'queueRank', 'verifyPrefix', 'routePick']
/** Pieces remembered for the check at the end, at most. */
const MAX_CHUNKS = 2000

/** Where a waiting one is in the queue: its place when one was set (Move to top, dragging), else when it was queued. */
const queueKey = j => j.queueRank ?? j.queuedAt

/**
 * The backend's downloads.
 *
 * - `dataDir`: where downloads.json is kept (desktop: the app's data folder).
 * - `mediaBase`: the proxy's own address, whose /media/<key> serves the videos.
 * - `routes()`: the ways a download can go ({ id, label, ok }), for Route.
 * - `routeLabel(id)`: a way's name, for the page.
 * - `reresolve(link)`: a fresh /media key for the same video, or null.
 * - `hashOf(key)`: the checksum the host gives for a key's file ({ algo, value, from }), or null.
 * - `timings`: { retryMs, stallMs, headersMs, raceBytes, raceMs, stealMin… }, for tests.
 */
// ─── VR names (as src/lib/vrNames.ts, for the backend) ───────────────────────

/** Words in a name that tell a headset player (DeoVR, HereSphere) the picture's shape. */
const VR_SHAPE_WORDS = new Set(['180', '180x180', 'vr180', '360', '360x180', '3dh', '3dv', 'mkx200', 'mkx220', 'vrca220', 'rf52', 'fisheye', 'fisheye180', 'fisheye190', 'fisheye200', 'fisheye220'])

/** Whether a file name already says its VR shape ("_180_LR", "_3dh", "_MKX200"). */
export function hasVrTag(name) {
  const stem = name.slice(0, name.length - path.extname(name).length)
  return stem.toLowerCase().split(/[^a-z0-9]+/).some(w => VR_SHAPE_WORDS.has(w))
}

/** DeoVR's tag for a frame of that shape: a big 2:1 one is 180° side by side, a big square one 360° top-bottom, a 1:2 one 180° top-bottom. Null for a flat one. */
export function vrTagForSize(w, h) {
  if (!(w > 0) || !(h > 0))
    return null
  const a = w / h
  if (w >= 3000 && a > 0.95 && a < 1.05)
    return '_360_TB'
  if (w >= 1900 && a > 0.48 && a < 0.52)
    return '_180_TB'
  if (w >= 3800 && a > 1.95 && a < 2.05)
    return '_180_LR'
  return null
}

function boxesOf(b, start, end) {
  const out = []
  let p = start
  while (p + 8 <= end) {
    let size = b.readUInt32BE(p)
    const type = b.toString('latin1', p + 4, p + 8)
    let head = 8
    if (size === 1 && p + 16 <= end) {
      size = Number(b.readBigUInt64BE(p + 8))
      head = 16
    }
    else if (size === 0) {
      size = end - p
    }
    if (size < head || p + size > end)
      break
    out.push({ type, start: p + head, end: p + size })
    p += size
  }
  return out
}

/** An MP4 / MOV's picture size, from its first video track's header; null when it has none this reads. */
export async function videoSizeOf(file) {
  const fh = await fsp.open(file, 'r')
  try {
    const { size } = await fh.stat()
    let p = 0
    let moov = null
    while (p + 8 <= size) {
      const h = await readAt(fh, p, 16)
      let n = h.readUInt32BE(0)
      const type = h.toString('latin1', 4, 8)
      if (n === 1 && h.length >= 16)
        n = Number(h.readBigUInt64BE(8))
      else if (n === 0)
        n = size - p
      if (n < 8)
        return null
      if (type === 'moov') {
        if (n > 64 * MiB)
          return null
        moov = await readAt(fh, p, n)
        break
      }
      p += n
    }
    if (!moov)
      return null
    for (const trak of boxesOf(moov, 8, moov.length).filter(b => b.type === 'trak')) {
      const inTrak = boxesOf(moov, trak.start, trak.end)
      const mdia = inTrak.find(b => b.type === 'mdia')
      const hdlr = mdia && boxesOf(moov, mdia.start, mdia.end).find(b => b.type === 'hdlr')
      if (!hdlr || moov.toString('latin1', hdlr.start + 8, hdlr.start + 12) !== 'vide')
        continue
      const tkhd = inTrak.find(b => b.type === 'tkhd')
      const at = tkhd && tkhd.start + (moov[tkhd.start] === 1 ? 88 : 76)
      if (tkhd && at + 8 <= tkhd.end) {
        const width = Math.round(moov.readUInt32BE(at) / 65536)
        const height = Math.round(moov.readUInt32BE(at + 4) / 65536)
        if (width && height)
          return { width, height }
      }
      return null
    }
    return null
  }
  finally {
    await fh.close()
  }
}

// ─── The part file ───────────────────────────────────────────────────────────

/** Windows' FILE_FLAG_NO_BUFFERING, as libuv takes it in open() flags. */
const NO_BUFFERING = 0x02000000
/** How much a connection gathers before it writes: one round trip to a network share per block, not per 64 KB. */
export const WRITE_BLOCK = 4 * MiB

/**
 * The part file, written at any offset by every connection. On Windows it is
 * opened unbuffered: on a network share Windows' cache otherwise fills the gap
 * before a write past the furthest byte written with zeros first (2.4 s for
 * 500 MB on a NAS), and every connection waits meanwhile. A disk that refuses
 * unbuffered writes at odd offsets (a local NTFS disk does) gets an ordinary
 * handle from its first refusal on, and the write is made again there.
 */
export async function openPartFile(file, mode, { platform = process.platform } = {}) {
  const flags = mode === 'r+' ? fs.constants.O_RDWR : fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC
  let direct = null
  if (platform === 'win32') {
    try {
      direct = await fsp.open(file, flags | NO_BUFFERING)
    }
    catch {}
  }
  // Ordinary handle beside it: for the size, the end, and every write once unbuffered is refused.
  const plain = await fsp.open(file, direct ? fs.constants.O_RDWR : (mode === 'r+' ? 'r+' : 'w+'))
  return {
    get unbuffered() {
      return !!direct
    },
    async write(buf, offset, length, position) {
      const d = direct
      if (d) {
        try {
          return await d.write(buf, offset, length, position)
        }
        catch (err) {
          if (err?.code !== 'EINVAL')
            throw err
          // The first refusal closes it (after the writes already under way); later ones just go on.
          if (direct === d) {
            direct = null
            d.close().catch(() => {})
          }
        }
      }
      return plain.write(buf, offset, length, position)
    },
    stat: () => plain.stat(),
    truncate: n => plain.truncate(n),
    async sync() {
      await direct?.sync().catch(() => {})
      await plain.sync()
    },
    async close() {
      await direct?.close().catch(() => {})
      await plain.close()
    },
  }
}

// ─── Connections a host allows ───────────────────────────────────────────────

/** The site a download comes from, for its connection budget: "gofile.io" from any of its servers. */
/** A refusal that means too many connections at once, not "not allowed": Gofile's, Pixeldrain's. */
const TOO_MANY_CONNECTIONS = /max_concurrent_downloads|connectionsLimit|too many (?:open )?(?:download )?connections|maximum number of open download connections/i

/** What a download that got a page instead of the video says. */
const WEB_PAGE = 'The host sent a web page instead of the video: the link may have expired, or the host wants a visit in a browser first. Retry asks for it again'

/** An answer that is a page or an API's words rather than a video's bytes. */
export function isWebPage(res) {
  return /^\s*(?:text\/html|application\/(?:xhtml\+xml|json|problem\+json))\b/i.test(String(res?.headers?.['content-type'] ?? ''))
}

/**
 * A file's kind by its first bytes: 'page' (HTML or JSON where a video should be), 'mkv' or 'webm' (Matroska),
 * 'mp4' (an ISO file: ftyp), or null when it can't be told (MPEG-TS, AVI…: left as named).
 */
export async function containerOf(file) {
  const fh = await fsp.open(file, 'r')
  try {
    const b = Buffer.alloc(64)
    const { bytesRead } = await fh.read(b, 0, 64, 0)
    const head = b.subarray(0, bytesRead)
    const text = head.toString('latin1').trimStart().toLowerCase()
    if (/^(?:<!doctype html|<html|<head|<body|<\?xml|\{\s*"|\[\s*\{)/.test(text))
      return 'page'
    if (head.length >= 4 && head.readUInt32BE(0) === 0x1A45DFA3)
      return head.includes(Buffer.from('webm')) ? 'webm' : 'mkv'
    if (head.length >= 8 && head.toString('latin1', 4, 8) === 'ftyp')
      return 'mp4'
    return null
  }
  finally {
    await fh.close()
  }
}

/** `name` with the extension its container has, unless it has one of that container's already (.m4v and .mov are ISO files too). */
export function withContainerExt(name, kind) {
  const ext = path.extname(name).toLowerCase()
  const fits = { mp4: ['.mp4', '.m4v', '.mov', '.3gp', '.m4a'], mkv: ['.mkv', '.webm', '.mka'], webm: ['.webm', '.mkv'] }[kind]
  if (!fits || fits.includes(ext))
    return name
  return `${ext ? name.slice(0, -ext.length) : name}.${kind}`
}

/** Hosts known by several names, kept as one: a quota or a connection limit is the provider's, whatever name a link used. */
const ONE_HOST = [[/(?:^|\.)mega\.(?:nz|io|co\.nz)$/, 'mega.nz'], [/(?:^|\.)pixeldrain\.(?:com|net)$/, 'pixeldrain.com']]
/** Second-level names under a country (co.nz, co.uk, com.au): the site's name is the label before. */
const UNDER_COUNTRY = /^(?:co|com|net|org|ac|gov)\.[a-z]{2}$/

export function hostKeyOf(job) {
  try {
    const host = new URL(job.link?.url ?? '').hostname.toLowerCase()
    const same = ONE_HOST.find(([re]) => re.test(host))
    if (same)
      return same[1]
    const labels = host.split('.').filter(Boolean)
    if (labels.length)
      return labels.slice(UNDER_COUNTRY.test(labels.slice(-2).join('.')) ? -3 : -2).join('.')
  }
  catch {}
  return `job:${job.id}`
}

/** How long a 429 asks to wait: its Retry-After in seconds or as a date, else null. */
export function retryAfterMs(header, now = Date.now()) {
  if (header == null || header === '')
    return null
  const n = Number(header)
  if (Number.isFinite(n))
    return Math.max(0, n * 1000)
  const at = Date.parse(header)
  return Number.isFinite(at) ? Math.max(0, at - now) : null
}

/**
 * How many connections each host lets this computer have at once, shared by
 * every download from it. Unknown (no cap) until the host refuses one with a
 * 429 (Gofile's "error-connectionsLimit") or Pixeldrain's 403
 * "max_concurrent_downloads"; then one less than were open, so
 * a third download from Gofile waits for a connection instead of failing.
 * After `probeMs` with connections waiting and no refusal, it tries one more.
 */
export function createHostGate({ probeMs = 120_000 } = {}) {
  const hosts = new Map()
  const of = (key) => {
    let h = hosts.get(key)
    if (!h)
      hosts.set(key, h = { limit: null, open: 0, queue: [], refusedAt: 0, probe: null })
    return h
  }
  const free = h => h.limit == null || h.open < h.limit
  function wake(h) {
    while (h.queue.length && free(h)) {
      h.open++
      h.queue.shift().go()
    }
  }
  function schedule(h) {
    if (h.probe || h.limit == null)
      return
    h.probe = setTimeout(() => {
      h.probe = null
      if (!h.queue.length)
        return
      if (Date.now() - h.refusedAt >= probeMs) {
        h.limit++
        wake(h)
      }
      schedule(h)
    }, probeMs)
    h.probe.unref?.()
  }
  return {
    /** A connection to `key`, waited for while the host has none to spare; resolves with its release (once is enough). */
    async take(key, signal, onWait) {
      const h = of(key)
      if (!h.queue.length && free(h)) {
        h.open++
      }
      else {
        onWait?.(h.limit)
        await new Promise((resolve, reject) => {
          const w = {
            go: () => {
              signal?.removeEventListener('abort', stop)
              resolve()
            },
          }
          function stop() {
            const i = h.queue.indexOf(w)
            if (i >= 0)
              h.queue.splice(i, 1)
            reject(abortError())
          }
          if (signal?.aborted)
            return stop()
          signal?.addEventListener('abort', stop, { once: true })
          h.queue.push(w)
          schedule(h)
        })
      }
      let released = false
      return () => {
        if (released)
          return
        released = true
        h.open--
        wake(h)
      }
    },
    /**
     * The host refused a connection while `open` were held, the refused one
     * among them: it allows one less. A refusal while more are open than the
     * limit (taken before it was known) says nothing new.
     */
    refused(key) {
      const h = of(key)
      h.refusedAt = Date.now()
      if (h.limit == null || h.open <= h.limit)
        h.limit = Math.max(1, h.open - 1)
      schedule(h)
      return h.limit
    },
    limitOf: key => hosts.get(key)?.limit ?? null,
  }
}

export function createDownloads({ dataDir, mediaBase = 'http://127.0.0.1:7071', routes = () => [], routeLabel = id => id, reresolve = null, hashOf = null, statfs = p => fsp.statfs(p), log = console, timings = {} } = {}) {
  const T = { retryMs: RETRY_MS, stallMs: STALL_MS, headersMs: HEADERS_MS, limitWaitMs: 3000, limitGiveUpMs: 10 * 60_000, limitProbeMs: 120_000, raceBytes: RACE_BYTES, raceMs: RACE_MS, stealMin: STEAL_MIN, quotaWaitMs: QUOTA_WAIT_MS, quotaRecheckMs: QUOTA_RECHECK_MS, refreshRetryMs: REFRESH_RETRY_MS, ...timings }
  /** Connections each host allows, shared by all downloads (createHostGate). */
  const gate = createHostGate({ probeMs: T.limitProbeMs })
  const file = dataDir ? path.join(dataDir, 'downloads.json') : null
  const jobs = new Map()
  let prefs = { ...DEFAULT_PREFS }
  const limiter = new RateLimiter()
  let saveTimer = null
  let saving = Promise.resolve()
  let closed = false
  const listeners = new Set()
  /**
   * Ways a host's free transfer quota is used up on (MEGA's 509), by host and
   * route id (ANY_WAY with fewer than two routes): { host, way, until, checkAt, message }.
   * `until`: the reset the host named; `checkAt`: when the way is tried again
   * anyway (QUOTA_RECHECK_MS). Kept between runs, so a restart does not ask
   * again what is known to fail.
   */
  const quotas = new Map()
  let quotaTimer = null

  // ── Kept between runs ──

  function stored() {
    return {
      version: 1,
      prefs,
      quotas: [...quotas.values()].filter(q => q.until > Date.now()),
      jobs: [...jobs.values()].map((j) => {
        const out = {}
        for (const k of SAVED_FIELDS)
          out[k] = j[k]
        return out
      }),
    }
  }

  function writeNow() {
    if (!file)
      return Promise.resolve()
    const text = JSON.stringify(stored())
    saving = saving.then(async () => {
      try {
        await fsp.mkdir(path.dirname(file), { recursive: true })
        const tmp = `${file}.${process.pid}.tmp`
        await fsp.writeFile(tmp, text)
        await fsp.rename(tmp, file)
      }
      catch (err) {
        log.warn?.('[downloads] could not keep the list', err?.message ?? err)
      }
    })
    return saving
  }

  /** Keep the list on disk: at once for a change of state, at most once a second for progress. */
  function save(urgent = false) {
    changed()
    if (urgent) {
      clearTimeout(saveTimer)
      saveTimer = null
      void writeNow()
      return
    }
    saveTimer ??= setTimeout(() => {
      saveTimer = null
      void writeNow()
    }, SAVE_MS)
  }

  function changed() {
    for (const fn of listeners) {
      try {
        fn()
      }
      catch {}
    }
  }

  function load() {
    if (!file)
      return
    let data
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'))
    }
    catch {
      return
    }
    prefs = cleanPrefs(data?.prefs)
    limiter.setLimit(prefs.speedLimit)
    for (const q of Array.isArray(data?.quotas) ? data.quotas : []) {
      if (q && typeof q.host === 'string' && typeof q.way === 'string' && Number.isFinite(q.until) && q.until > Date.now())
        quotas.set(`${q.host}\n${q.way}`, { host: q.host, way: q.way, until: q.until, checkAt: Math.min(q.until, Number.isFinite(q.checkAt) ? q.checkAt : Date.now()), message: typeof q.message === 'string' ? q.message : null })
    }
    for (const raw of Array.isArray(data?.jobs) ? data.jobs : []) {
      if (!raw || typeof raw.id !== 'string' || typeof raw.dir !== 'string' || typeof raw.name !== 'string' || !PHASES.has(raw.phase))
        continue
      const job = fresh({ ...raw, done: Array.isArray(raw.done) ? raw.done.filter(r => Array.isArray(r) && r.length === 2).map(([a, b]) => [Number(a), Number(b)]) : [] })
      // Running when playhound closed: on by itself, from where it was.
      if (job.phase === 'video')
        job.phase = 'queued'
      // Its /media key died with the proxy that made it: asked for again from the link before it connects.
      job.staleKey = true
      jobs.set(job.id, job)
    }
  }

  function fresh(data) {
    return {
      files: [],
      done: [],
      chunks: [],
      hash: null,
      verified: null,
      total: null,
      ranges: false,
      resumable: false,
      activeMs: 0,
      handled: false,
      ...data,
      // Not kept:
      run: null,
      workers: [],
      planner: defaultPlanner,
      planning: null,
      planTurn: 0,
      racing: 0,
      meter: new SpeedMeter(),
      packaging: false,
      packed: 0,
      resumedFrom: 0,
      verifying: false,
      verifyProgress: 0,
      verifyStep: null,
      finishing: null,
      staleKey: false,
    }
  }

  const running = () => [...jobs.values()].filter(j => j.run)

  // ── Quotas ──

  /**
   * Until when `way` is left out for `host` (its quota used up), or null: free to try. That is the reset the
   * host named, or sooner, when the way is tried again anyway (checkAt); a way that answers again is cleared.
   */
  function quotaUntil(host, way) {
    const key = `${host}\n${way}`
    const q = quotas.get(key)
    if (!q)
      return null
    const now = Date.now()
    if (q.until <= now) {
      quotas.delete(key)
      return null
    }
    return q.checkAt > now ? q.checkAt : null
  }

  /** A way answered for `host` again (its quota came back before the reset it named): no longer left out. */
  function quotaBack(host, way) {
    if (quotas.delete(`${host}\n${way}`)) {
      log.info?.(`[downloads] ${hostLabel(host)}: ${way === ANY_WAY ? 'the way out' : routeLabel(way)} has quota again`)
      save(true)
    }
  }

  /** Until when no way has quota left for this download's host (the soonest reset), or null while one has. */
  function waitFor(job) {
    const host = hostKeyOf(job)
    const all = routes()
    if (all.length < 2)
      return quotaUntil(host, ANY_WAY)
    const left = all.map(r => quotaUntil(host, r.id))
    return left.every(Boolean) ? Math.min(...left) : null
  }

  /**
   * The host said its quota is used up on `way` until `until`: every running
   * download from it moves off that way now (a new plan without it), or waits
   * for the soonest reset when no way is left. `except`: the one asking.
   */
  function markQuota(host, way, until, message = null, except = null) {
    const key = `${host}\n${way}`
    // The host's latest word is the one: its rolling window may have moved either way since.
    quotas.set(key, { host, way, until, checkAt: Math.min(until, Date.now() + T.quotaRecheckMs), message })
    log.warn?.(`[downloads] ${hostLabel(host)}: no quota left on ${way === ANY_WAY ? 'the way out' : routeLabel(way)} until ${new Date(until).toLocaleTimeString()}`)
    for (const job of running()) {
      if (job !== except && hostKeyOf(job) === host && job.workers.length)
        replan(job)
    }
    save(true)
    wakeAfterQuota()
  }

  /**
   * Which stop wins when a run is told to stop more than once before it has: Cancel over everything (the files go),
   * then closing, then Pause (kept, waits for Resume), then Pause downloads (kept, goes on by itself), then a quota.
   */
  const STOP_RANK = { cancel: 5, shutdown: 4, pause: 3, hold: 2, quota: 1 }
  /** Tell a run to stop for `why`, unless it already stops for a stronger reason (STOP_RANK). */
  function stopRun(job, why) {
    const run = job.run
    if (!run || (run.stop && STOP_RANK[run.stop] >= STOP_RANK[why]))
      return
    run.stop = why
    run.ctl.abort()
  }

  /** Stop a run because no way has quota left: back in the queue (failed), where it waits for the reset. */
  function stopForQuota(job) {
    stopRun(job, 'quota')
  }

  /** Look at the queue again when the next quota resets: a waiting download may go on then. */
  function wakeAfterQuota() {
    clearTimeout(quotaTimer)
    quotaTimer = null
    const now = Date.now()
    const next = Math.min(...[...quotas.values()].map(q => Math.min(q.until, q.checkAt)).filter(u => u > now))
    if (!Number.isFinite(next) || closed)
      return
    quotaTimer = setTimeout(() => {
      quotaTimer = null
      pump()
    }, Math.min(next - now + 1000, 2 ** 31 - 1))
    quotaTimer.unref?.()
  }

  function quotaList() {
    const now = Date.now()
    return [...quotas.values()].filter(q => q.until > now).map(q => ({
      host: q.host,
      label: hostLabel(q.host),
      way: q.way,
      wayLabel: q.way === ANY_WAY ? null : routeLabel(q.way),
      until: q.until,
      // When the way is tried again, before the reset (null: it is being tried now, or waits for the reset).
      checkAt: q.checkAt > now && q.checkAt < q.until ? q.checkAt : null,
      ...(q.message ? { message: q.message } : {}),
    }))
  }

  // ── Turns ──

  function pump() {
    if (closed)
      return
    // Held (Pause downloads): nothing starts until they go on.
    if (prefs.paused) {
      changed()
      return
    }
    // A download whose host has no quota left on any way waits for the reset (wakeAfterQuota), the others go first.
    const waiting = [...jobs.values()].filter(j => j.phase === 'queued' && !j.run && !waitFor(j)).sort((a, b) => queueKey(a) - queueKey(b))
    let free = prefs.maxActive - running().length
    for (const job of waiting) {
      if (free <= 0)
        break
      free--
      start(job)
    }
    wakeAfterQuota()
    changed()
  }

  function start(job) {
    const ctl = new AbortController()
    const run = { ctl, stop: null, began: Date.now(), refreshes: 0, refreshing: null }
    job.racing = 0
    job.run = run
    job.phase = 'video'
    job.error = undefined
    job.endedAt = undefined
    job.resumable = false
    job.startedAt ??= Date.now()
    save(true)
    void (async () => {
      try {
        if (job.staleKey) {
          job.staleKey = false
          await refreshKey(job, run)
        }
        await (job.hls ? saveHls(job, run) : saveRanged(job, run))
        try {
          await verify(job, run)
        }
        catch (err) {
          // Pieces that differ from the source (or never came): fetched again once, then checked again.
          if (!(err instanceof IntegrityError) || !err.repair?.length || job.hls || !job.ranges || run.repaired)
            throw err
          run.repaired = true
          log.warn?.(`[downloads] ${job.name}: ${err.message}; fetching that again`)
          for (const [a, b] of err.repair)
            subtractRange(job.done, a, b)
          job.note = `${err.message.replace(/^Integrity check failed: /, '')}: fetched again and checked again`
          await saveRanged(job, run)
          await verify(job, run)
        }
        await finish(job, run)
      }
      catch (err) {
        await failed(job, run, err)
      }
      finally {
        job.activeMs += Date.now() - run.began
        job.run = null
        job.workers = job.workers.map(t => ({ ...t, state: t.state === 'done' ? 'done' : 'idle', speed: 0 }))
        // Saved whether it stays or went (cancelled): a cancelled one must not come back after a crash.
        save(true)
        pump()
      }
    })()
  }

  /** Finished files get their names one at a time: two that end together must not pick the same free one. */
  let naming = Promise.resolve()
  const RENAME_CODES = ['EXDEV', 'EPERM', 'EBUSY', 'EACCES']

  /** Give the finished part a free name; `moved` false when it can't be renamed and has to be copied. */
  function takeName(job, run, name, from) {
    const mine = naming.then(async () => {
      for (let i = 0; ; i++) {
        if (run.ctl.signal.aborted)
          throw abortError()
        const final = await freeName(job.dir, name)
        try {
          // Same folder, same disk: instant.
          await fsp.rename(from, path.join(job.dir, final))
          return { final, moved: true }
        }
        catch (err) {
          if (!RENAME_CODES.includes(err?.code))
            throw err
          // Something reads it for a moment (an antivirus, a thumbnailer): it lets go soon.
          if (err.code === 'EXDEV' || i >= 3)
            return { final, moved: false }
          await sleep(150 * 2 ** i, run.ctl.signal)
        }
      }
    })
    naming = mine.catch(() => {})
    return mine
  }

  async function finish(job, run) {
    let name = job.name
    // What the file is, by its first bytes, whatever the host called it: a page is not a video, and a Matroska file
    // named .mp4 (or an MP4 named .mkv) gets its own extension, so players open it as what it is.
    if (!job.hls) {
      const kind = await containerOf(path.join(job.dir, job.part)).catch(() => null)
      if (kind === 'page')
        throw new IntegrityError(WEB_PAGE)
      if (kind)
        name = withContainerExt(name, kind)
    }
    // A VR video without a tag players read gets one, so DeoVR shows it in VR (Downloads → Name VR videos for DeoVR).
    if (prefs.vrNames && !job.hls && /\.(?:mp4|m4v|mov)$/i.test(name) && !hasVrTag(name)) {
      const size = await videoSizeOf(path.join(job.dir, job.part)).catch(() => null)
      const tag = size ? vrTagForSize(size.width, size.height) : null
      if (tag)
        name = name.slice(0, name.length - path.extname(name).length) + tag + path.extname(name)
    }
    const from = path.join(job.dir, job.part)
    const named = await takeName(job, run, name, from)
    let final = named.final
    if (!named.moved) {
      // The share or something holding the file won't rename it: copied under its name, with how far on the card.
      try {
        while (!await copyOver(job, run, from, path.join(job.dir, final)))
          final = await freeName(job.dir, name)
      }
      finally {
        job.finishing = null
      }
    }
    if (final !== job.name)
      await renameCompanions(job, final)
    job.saved = final
    job.phase = 'done'
    job.endedAt = Date.now()
    if (job.total == null)
      job.total = rangeBytes(job.done)
    job.done = [[0, job.total]]
  }

  /** The scripts written beside it, named for the name it finished under: "Clip.funscript" with "Clip_180_LR.mp4" is "Clip_180_LR.funscript". */
  async function renameCompanions(job, final) {
    const oldStem = job.name.slice(0, job.name.length - path.extname(job.name).length)
    const newStem = final.slice(0, final.length - path.extname(final).length)
    const renamed = new Map()
    for (const f of job.files ?? []) {
      if (!f.toLowerCase().startsWith(oldStem.toLowerCase()) || !/^[\s\-_.([{]/.test(f.slice(oldStem.length)))
        continue
      const to = newStem + f.slice(oldStem.length)
      try {
        await fsp.access(path.join(job.dir, to))
        continue
      }
      catch {}
      try {
        await fsp.rename(path.join(job.dir, f), path.join(job.dir, to))
        renamed.set(f, to)
      }
      catch {}
    }
    if (!renamed.size)
      return
    job.files = job.files.map(f => renamed.get(f) ?? f)
    if (Array.isArray(job.meta?.files))
      job.meta.files = job.meta.files.map(f => renamed.get(f) ?? f)
  }

  /** Copy the finished part to its name; false when something has that name by now. Never leaves half a copy. */
  async function copyOver(job, run, from, to) {
    const size = (await fsp.stat(from)).size
    let copied = 0
    job.finishing = { step: 'Copying the file to its name', progress: 0 }
    const { pipeline } = await import('node:stream/promises')
    const { Transform } = await import('node:stream')
    let out
    try {
      out = await fsp.open(to, 'wx')
    }
    catch (err) {
      if (err?.code === 'EEXIST')
        return false
      throw err
    }
    run.copyTo = to
    try {
      await pipeline(
        fs.createReadStream(from, { highWaterMark: MiB }),
        new Transform({
          transform(chunk, _enc, cb) {
            copied += chunk.length
            job.finishing = { step: 'Copying the file to its name', progress: size ? copied / size : 1 }
            cb(null, chunk)
          },
        }),
        out.createWriteStream(),
        { signal: run.ctl.signal },
      )
    }
    catch (err) {
      await out.close().catch(() => {})
      await fsp.rm(to, { force: true }).catch(() => {})
      throw run.ctl.signal.aborted ? abortError() : err
    }
    finally {
      run.copyTo = null
    }
    // The video is there; a part something still holds is only in the way.
    await fsp.rm(from, { force: true }).catch(err => log.warn?.(`[downloads] could not remove ${job.part}: ${err?.message ?? err}`))
    return true
  }

  async function removeFiles(job, { extra = true } = {}) {
    const names = [job.part, ...(extra ? job.files : [])]
    for (const n of names) {
      if (n)
        await fsp.rm(path.join(job.dir, n), { force: true }).catch(() => {})
    }
  }

  async function failed(job, run, err) {
    // Stopped by playhound closing, or by Pause downloads: back in the queue, where it was, to go on from what came.
    if (isAbort(err) && (run.stop === 'shutdown' || run.stop === 'hold')) {
      job.phase = 'queued'
      return
    }
    // No way has quota left for its host: back in the queue, where it waits for the reset, keeping what came.
    // (Stopped for it, or the quota error itself where that stop came first, as in checking a taken-over part.)
    if (run.stop === 'quota' && (isAbort(err) || err instanceof QuotaHit)) {
      job.phase = 'queued'
      return
    }
    if (isAbort(err) && run.stop === 'cancel') {
      await removeFiles(job)
      jobs.delete(job.id)
      return
    }
    // The files are seen to first, then the phase: whoever reads the list never sees one half done.
    if (isAbort(err) && run.stop === 'pause') {
      // A part file taken over from the page (verifyPrefix) is kept until it was checked: the host has not said yet
      // whether it serves ranges, and the bytes are the page's work.
      if (job.hls || (!job.ranges && !job.verifyPrefix)) {
        // Nothing to go on from: it starts over on Resume.
        await removeFiles(job, { extra: false })
        job.done = []
      }
      job.resumable = true
      job.endedAt = Date.now()
      job.phase = 'paused'
      return
    }
    // A file that came whole but is wrong is no use to go on from: Retry starts it over. After a write that failed
    // (a share that went away) what was written before it still counts.
    const keep = !job.hls && !!(job.ranges || job.verifyPrefix) && rangeBytes(job.done) > 0 && !(err instanceof IntegrityError)
    if (!keep) {
      await removeFiles(job, { extra: false })
      job.done = []
    }
    job.resumable = keep
    job.endedAt = Date.now()
    job.error = err?.message ?? 'The download failed'
    job.phase = 'error'
    log.warn?.(`[downloads] ${job.name}: ${job.error}`)
  }

  /** How long to wait after a host refused a connection: as it says, within reason, else a while. */
  function limitWait(res) {
    const said = retryAfterMs(res.headers['retry-after'])
    return said == null ? T.limitWaitMs * (1 + Math.random()) : Math.min(60_000, Math.max(1000, said))
  }

  // ── One file over several connections ──

  /**
   * The video on the proxy's /media: `route` that way only (else the proxy's
   * own choice), `conn` one of the download's connections, which the proxy
   * keeps one connection to the host for, piece after piece.
   */
  function mediaUrl(job, route, suffix = '', conn = null) {
    const q = new URLSearchParams()
    if (route)
      q.set('via', route)
    if (conn)
      q.set('conn', conn)
    const query = q.toString()
    return `${mediaBase}/media/${job.key}${suffix}${query ? `?${query}` : ''}`
  }

  /**
   * A fresh key from the post's link, for one that answered `stale` with 410
   * (keys last a few hours and die with a restart): shared by the connections
   * asking at the same time; true when there is one to ask with. A link that
   * does not resolve is tried again after REFRESH_RETRY_MS (MEGA's API turns
   * down a burst of folder reads); REFRESH_MAX fresh keys a run at most.
   */
  function refreshKey(job, run, stale = job.key) {
    if (!reresolve || !job.link?.url)
      return Promise.resolve(false)
    // Another connection got a fresh one meanwhile.
    if (job.key !== stale)
      return Promise.resolve(true)
    if (run.refreshing)
      return run.refreshing
    if ((run.refreshes ?? 0) >= REFRESH_MAX)
      return Promise.resolve(false)
    run.refreshes = (run.refreshes ?? 0) + 1
    const p = (async () => {
      for (let i = 0; ; i++) {
        try {
          const fresh = await reresolve(job.link)
          // The link resolved, without this video in it any more: asking again changes nothing.
          if (!fresh?.key)
            return false
          job.key = fresh.key
          job.hash ??= hashOf?.(fresh.key) ?? null
          save(true)
          return true
        }
        catch (err) {
          log.warn?.(`[downloads] could not resolve ${job.link.url} again`, err?.message ?? err)
          if (i >= T.refreshRetryMs.length || run.ctl.signal.aborted)
            return false
          try {
            await sleep(T.refreshRetryMs[i], run.ctl.signal)
          }
          catch {
            return false
          }
        }
      }
    })()
    run.refreshing = p.finally(() => {
      run.refreshing = null
    })
    return run.refreshing
  }

  // ── Which route ──

  /**
   * Ask every route for the same piece of the file at once (from `from`):
   * how fast each brought it, bytes a second with the wait for its answer
   * included, or why it did not. What comes is not kept.
   */
  async function race(job, run, offered, from) {
    const signal = run.ctl.signal
    const results = await Promise.all(offered.map(async (r) => {
      const ctl = new AbortController()
      const stop = () => ctl.abort()
      signal.addEventListener('abort', stop, { once: true })
      const timer = setTimeout(stop, T.raceMs)
      const t0 = performance.now()
      let got = 0
      try {
        const res = await request(mediaUrl(job, r.id), { headers: { Range: `bytes=${from}-${from + T.raceBytes - 1}` }, signal: ctl.signal, timeoutMs: T.raceMs })
        if (res.statusCode === 509) {
          const body = await answerJson(res)
          const ms = retryAfterMs(res.headers['retry-after']) ?? (Number(body.retryAfter) > 0 ? body.retryAfter * 1000 : null)
          markQuota(hostKeyOf(job), r.id, Date.now() + (ms ?? T.quotaWaitMs), body.error ?? null, job)
          return { id: r.id, bps: null, error: body.error || 'no quota left' }
        }
        if (res.statusCode !== 200 && res.statusCode !== 206) {
          res.destroy()
          return { id: r.id, bps: null, error: `answered ${res.statusCode}` }
        }
        // The time is up while it is still coming: what came by then is the measure.
        const cut = () => res.destroy(abortError())
        ctl.signal.addEventListener('abort', cut, { once: true })
        try {
          for await (const chunk of res) {
            got += chunk.length
            if (got >= T.raceBytes)
              break
          }
        }
        finally {
          ctl.signal.removeEventListener('abort', cut)
          res.destroy()
        }
      }
      catch (err) {
        if (!got)
          return { id: r.id, bps: null, error: ctl.signal.aborted && !signal.aborted ? `no answer in ${Math.round(T.raceMs / 1000)} s` : (err?.message ?? 'failed') }
      }
      finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
      }
      return { id: r.id, bps: Math.round(got / Math.max(0.001, (performance.now() - t0) / 1000)) }
    }))
    if (signal.aborted)
      throw abortError()
    return results
  }

  /**
   * Pick the route for a download's connections (its own choice, else
   * Downloads → Route) and move them there. A race, for automatic, takes a
   * few seconds; the one asked for last wins (job.planning is it).
   */
  function planRoute(job, run, from) {
    const turn = (job.planTurn = (job.planTurn ?? 0) + 1)
    // A race an older turn started is over for the list's purposes: only this turn's race (if any) shows.
    job.racing = 0
    job.planning = (async () => {
      const host = hostKeyOf(job)
      const all = routes()
      // The ways the host's quota is used up on are left out until it resets.
      const usable = () => all.filter(r => !quotaUntil(host, r.id))
      let offered = usable()
      const mode = job.routePick ?? prefs.route
      const noQuota = `${hostLabel(host)}'s quota is used up`
      let next
      if (all.length < 2) {
        next = defaultPlanner
      }
      else if (!offered.length) {
        // None left: it waits in the queue for the soonest reset.
        if (turn === job.planTurn && job.run === run)
          stopForQuota(job)
        return
      }
      else if (offered.length === 1 && offered.length < all.length) {
        next = pinnedRoute(offered[0], `${offered[0].label}: ${noQuota} on the others`)
      }
      else if (mode === 'all') {
        next = allRoutes(offered)
      }
      else {
        const id = mode.startsWith('via:') ? mode.slice(4) : null
        const chosen = id ? offered.find(r => r.id === id) : null
        if (chosen) {
          next = pinnedRoute(chosen)
        }
        else {
          const why = id && all.some(r => r.id === id) ? `${noQuota} on ${routeLabel(id)}` : null
          job.racing = offered.length
          changed()
          try {
            const raced = await race(job, run, offered, from)
            // A route the race found out of quota is not one to go by.
            offered = usable()
            if (!offered.length) {
              if (turn === job.planTurn && job.run === run)
                stopForQuota(job)
              return
            }
            next = autoRoutes(offered, raced.filter(r => offered.some(o => o.id === r.id)), { missing: id && !why ? routeLabel(id) : null, why })
          }
          finally {
            if (turn === job.planTurn)
              job.racing = 0
          }
        }
      }
      if (turn !== job.planTurn || job.run !== run)
        return
      job.planner = next
      next.onChange?.(() => {
        if (job.planner === next)
          moveConnections(job)
      })
      moveConnections(job)
      changed()
    })()
    return job.planning
  }

  /**
   * Every connection that is not on the route its download wants now asks
   * again there: one waiting for an answer at once, one receiving from where
   * it has got to.
   */
  function moveConnections(job) {
    if (job.planner === defaultPlanner)
      return
    for (const w of job.workers) {
      if (!w.route || w.route === job.planner.pick(w.id))
        continue
      w.reroute?.()
      w.move?.()
    }
  }

  /** A running download picks its route again (a new choice for it, or for all): from its first gap, while it goes on. */
  function replan(job) {
    if (!job.run || job.hls || !job.workers.length)
      return
    const gap = job.total != null ? gapsOf(job.done, job.total)[0]?.[0] : null
    void planRoute(job, job.run, gap ?? 0).catch(() => {})
  }

  /** Ask for [start, end] (end null: to the end), trying again as the rules say. Resolves with the answer. */
  async function connect(job, run, t, start, end) {
    const signal = run.ctl.signal
    const host = hostKeyOf(job)
    let refusedSince = 0
    for (let attempt = 0; ; attempt++) {
      // A run already stopped (paused while waiting for room, or for want of quota while planning) asks nothing more:
      // a listener added to an aborted signal would never fire.
      if (signal.aborted)
        throw abortError()
      const route = job.planner.pick(t.id)
      t.route = route
      // This try only: cut when the run stops, or when the download moves to another route before it is answered.
      const turn = new AbortController()
      const follow = () => turn.abort()
      signal.addEventListener('abort', follow, { once: true })
      t.reroute = follow
      const sig = turn.signal
      let answered = false
      try {
        // One of the connections the host allows, this connection's for the whole download: taken once,
        // not again for each piece, so another download can't take it between two pieces.
        if (!t.slot) {
          t.slot = await gate.take(host, sig, (limit) => {
            t.state = 'waiting'
            t.error = `${host} allows ${limit} at once`
          })
        }
        t.state = attempt ? 'retrying' : 'connecting'
        // HTTP/1.1, one kept-alive connection per thread for all its pieces (a piece read to its end hands it back),
        // and `conn`: the proxy keeps one connection to the host for it in turn.
        t.agent ??= new http.Agent({ keepAlive: true, maxSockets: 1, keepAliveMsecs: 30_000 })
        const askedKey = job.key
        const res = await request(mediaUrl(job, route, '', `${job.id}.${t.id}`), {
          headers: { Range: `bytes=${start}-${end ?? ''}` },
          signal: sig,
          timeoutMs: T.headersMs,
          agent: t.agent,
          onSocket: (reused) => {
            job.requests = (job.requests ?? 0) + 1
            if (reused) {
              t.carried = (t.carried ?? 0) + 1
            }
            else {
              t.carried = 1
              job.connections = (job.connections ?? 0) + 1
            }
          },
        })
        // Too many connections to this host: Gofile's 429, or Pixeldrain's 403 "max_concurrent_downloads" for a
        // free account. Any other 403 is the host's answer.
        const refused = res.statusCode === 429 || res.statusCode === 403 ? await answerText(res) : null
        if (res.statusCode === 403 && !TOO_MANY_CONNECTIONS.test(String(refused)))
          throw new HttpStatusError(403, refused)
        if (refused != null) {
          // It allows one less, and this one gives its place back and waits for a free one.
          const limit = gate.refused(host)
          const why = refused
          t.slot?.()
          t.slot = null
          refusedSince ||= Date.now()
          if (Date.now() - refusedSince > T.limitGiveUpMs)
            throw new HttpStatusError(429, `${why || 'too many connections'} (refused for ${Math.round(T.limitGiveUpMs / 60_000)} min)`)
          t.state = 'waiting'
          t.error = `${host} allows ${limit} at once`
          await sleep(limitWait(res), sig)
          attempt--
          continue
        }
        refusedSince = 0
        if (res.statusCode === 200 || res.statusCode === 206)
          quotaBack(host, job.planner === defaultPlanner || !route ? ANY_WAY : route)
        if (res.statusCode === 509) {
          // The host's free transfer quota is used up on this way (MEGA): every download from it leaves the way
          // until the reset it names (else QUOTA_WAIT_MS), and this connection asks again on one with quota left.
          const body = await answerJson(res)
          const ms = retryAfterMs(res.headers['retry-after']) ?? (Number(body.retryAfter) > 0 ? body.retryAfter * 1000 : null)
          t.slot?.()
          t.slot = null
          t.error = body.error || `${hostLabel(host)}'s quota is used up on this route`
          markQuota(host, job.planner === defaultPlanner || !route ? ANY_WAY : route, Date.now() + (ms ?? T.quotaWaitMs), body.error || null, job)
          throw new QuotaHit(t.error)
        }
        if (GONE.has(res.statusCode)) {
          const why = await answerText(res)
          if (await refreshKey(job, run, askedKey)) {
            attempt--
            continue
          }
          throw new HttpStatusError(res.statusCode, why)
        }
        if (res.statusCode >= 400 && res.statusCode !== 416)
          throw new HttpStatusError(res.statusCode, await answerText(res))
        job.planner.answered?.(route)
        if (job.planner.keep && !job.planner.keep(route)) {
          // Another route answered first and every connection is on that one now: this one too.
          res.destroy()
          throw abortError()
        }
        t.error = undefined
        t.reroute = null
        answered = true
        // Its link to the run lasts as long as the answer: not one listener more on the run for every piece.
        res.once('close', () => signal.removeEventListener('abort', follow))
        return { res, route }
      }
      catch (err) {
        t.reroute = null
        if (signal.aborted)
          throw abortError()
        if (err instanceof QuotaHit) {
          // No way left with quota: the download waits for the reset. Else asked again on the new plan's way.
          if (waitFor(job)) {
            stopForQuota(job)
            throw abortError()
          }
          replan(job)
          await job.planning?.catch(() => {})
          if (signal.aborted)
            throw abortError()
          t.state = 'connecting'
          attempt--
          continue
        }
        if (sig.aborted || (isAbort(err) && job.planner.keep && !job.planner.keep(route))) {
          // Moved to the route every other connection is on: asked again there at once, no try used up.
          job.planner.cancel?.(route)
          t.state = 'connecting'
          attempt--
          continue
        }
        if (err instanceof HttpStatusError && GONE.has(err.status))
          throw err
        job.planner.report(route, { ok: false, error: err?.message })
        if (attempt >= T.retryMs.length)
          throw err
        t.state = 'retrying'
        t.attempt = attempt + 1
        t.error = err?.message ?? 'failed'
        // A route found meanwhile cuts the wait short.
        const nap = new AbortController()
        const wake = () => nap.abort()
        signal.addEventListener('abort', wake, { once: true })
        t.reroute = wake
        try {
          await sleep(T.retryMs[attempt], nap.signal)
        }
        catch {
          if (signal.aborted)
            throw abortError()
        }
        finally {
          t.reroute = null
          signal.removeEventListener('abort', wake)
        }
      }
      finally {
        // The answer being read keeps its link to the run; a try that ended without one lets go.
        if (!answered)
          signal.removeEventListener('abort', follow)
      }
    }
  }

  /** The file is the one the part holds: same size, same version. */
  function sameFile(job, res, total) {
    const etag = res.headers.etag ?? null
    const modified = res.headers['last-modified'] ?? null
    if (job.total != null && total != null && job.total !== total)
      return false
    if (job.etag && etag && job.etag !== etag)
      return false
    if (job.lastModified && modified && job.lastModified !== modified)
      return false
    return true
  }

  async function openPart(job, keep) {
    const at = path.join(job.dir, job.part)
    let exists = false
    try {
      exists = (await fsp.stat(at)).isFile()
    }
    catch (err) {
      // Gone only when its folder is there without it: a drive not connected yet keeps what the list says.
      if (rangeBytes(job.done) > 0 && (err?.code !== 'ENOENT' || !await fsp.stat(job.dir).then(st => st.isDirectory(), () => false)))
        throw new DiskWriteError(`Can't reach ${job.dir}: Resume goes on once it is back`)
    }
    if (!exists && rangeBytes(job.done) > 0) {
      job.done = []
      job.chunks = []
      job.note = 'The part file was gone: started over'
    }
    if (!keep) {
      job.done = []
      job.chunks = []
    }
    return openPartFile(at, exists && keep ? 'r+' : 'w+')
  }

  /** Refuse at once when the disk has too little room for what is still to come. */
  async function roomFor(job, fh, total) {
    const have = (await fh.stat()).size
    const need = Math.max(0, total - Math.max(have, rangeBytes(job.done)))
    if (!need || have >= total)
      return
    let free = null
    try {
      const st = await statfs(job.dir)
      free = Number(st.bavail) * Number(st.bsize)
    }
    catch {}
    if (free != null && Number.isFinite(free) && free < need) {
      const root = path.parse(job.dir).root.replace(/[\\/]+$/, '') || job.dir
      throw new DiskSpaceError(`Not enough room: it needs ${fmtBytes(need)}, ${root} has ${fmtBytes(free)} free`)
    }
  }

  /** The part file at its full size (on NTFS the room is taken now; a Samba share keeps it sparse). Never shorter. */
  async function reserve(fh, total) {
    if ((await fh.stat()).size < total)
      await fh.truncate(total)
  }

  /**
   * A part file taken over from the page holds [0, N): its last MiB read
   * again from the source and compared. Different: the 1 MiB boundary up to
   * which it matches is found (halving), and only that counts.
   */
  async function checkPrefix(job, run) {
    const n = job.done[0]?.[0] === 0 ? job.done[0][1] : 0
    if (n > 0) {
      const fhr = await fsp.open(path.join(job.dir, job.part), 'r')
      try {
        const matches = async (end) => {
          const start = Math.max(0, end - MiB)
          const [src, disk] = await Promise.all([readSource(job, run, start, end), (async () => {
            const b = Buffer.alloc(end - start)
            await fhr.read(b, 0, b.length, start)
            return b
          })()])
          return src.equals(disk)
        }
        const same = await matches(n)
        // The host just sent a range of it: what came can be gone on from, whatever happens before the first answer.
        job.ranges = true
        if (!same) {
          let good = 0
          let lo = 1
          let hi = Math.ceil(n / MiB) - 1
          while (lo <= hi) {
            const mid = (lo + hi) >> 1
            if (await matches(mid * MiB)) {
              good = mid * MiB
              lo = mid + 1
            }
            else {
              hi = mid - 1
            }
          }
          subtractRange(job.done, good, n)
          job.chunks = good ? [[0, good]] : []
          job.note = good
            ? `The part file matched the source up to ${fmtBytes(good)}: went on from there`
            : 'The part file did not match the source: started over'
          log.warn?.(`[downloads] ${job.name}: the taken-over part matched up to ${good} of ${n} bytes`)
        }
      }
      finally {
        await fhr.close()
      }
    }
    job.verifyPrefix = false
    save(true)
  }

  async function saveRanged(job, run) {
    const signal = run.ctl.signal
    job.part ??= `${job.name}.part`
    // The proxy's own choice until the route is picked (planRoute), once it is known where the file goes on from.
    job.planner = defaultPlanner
    job.workers = []
    let fh = await openPart(job, true)
    try {
      job.resumedFrom = rangeBytes(job.done)
      const first = { id: 0, state: 'connecting', start: 0, end: null, pos: 0, received: 0, speed: 0, route: null, attempt: 0, error: undefined, meter: new SpeedMeter() }
      job.workers = [first]
      // A part file taken over from the page: its end checked against the source before it counts.
      if (job.verifyPrefix)
        await checkPrefix(job, run)
      // Where the first gap starts; with no size known yet, past what is on disk from the start.
      const from = job.total != null
        ? (gapsOf(job.done, job.total)[0]?.[0] ?? job.total)
        : (job.done[0]?.[0] === 0 ? job.done[0][1] : 0)
      if (job.total != null && from >= job.total)
        return
      job.connections = 0
      job.requests = 0
      // With the size known (a resume, or the size the page gave), the first piece is asked for whole,
      // so its connection goes on to the thread's next piece; with none, it asks to the end and finds out.
      const knownTotal = job.total ?? job.size ?? null
      // Room for all of it, before a byte comes.
      if (knownTotal != null)
        await roomFor(job, fh, knownTotal)
      const early = knownTotal != null ? planPieces(gapsOf(job.done, knownTotal), prefs.threads, prefs.chunkSize)[0] : null
      const firstEnd = early && early[0] === from ? early[1] - 1 : null
      // Which route its connections take: its own choice, else Downloads → Route (a race first, for automatic).
      void planRoute(job, run, from)
      for (let p = null; p !== job.planning;) {
        p = job.planning
        await p
      }
      let { res, route } = await connect(job, run, first, from, firstEnd)
      if (isWebPage(res)) {
        // A page where the video should be (Gofile's site, a login, an error as JSON): the address expired or the
        // host turned us away. Asked once more with a fresh address from the post's link; never saved as the video.
        res.destroy()
        if (await refreshKey(job, run).catch(() => false))
        ;({ res, route } = await connect(job, run, first, from, firstEnd))
        if (isWebPage(res)) {
          res.destroy()
          throw new HttpStatusError(res.statusCode, WEB_PAGE)
        }
      }
      let range = parseContentRange(res.headers['content-range'])
      if (res.statusCode === 416) {
        res.destroy()
        if (job.total != null && range?.total === job.total)
          return
        // Nothing past what is there: a part taken over from the page that already holds all of it.
        if (from > 0 && range?.total === from) {
          job.total = from
          job.ranges = true
          return
        }
        throw new HttpStatusError(416)
      }
      // Where the answer starts in the file.
      let askedAt = from
      if (res.statusCode === 206 && range && range.start !== from) {
        res.destroy()
        throw new Error('The host sent another part of the file than the one asked for')
      }
      const length = Number(res.headers['content-length'])
      let total = res.statusCode === 206 ? range?.total ?? null : (Number.isFinite(length) && res.headers['content-length'] ? length : null)
      if (!sameFile(job, res, total)) {
        // Another file behind the same address: what came is no use. Once, from the start.
        res.destroy()
        await fh.close()
        job.note = 'The file changed on the host: started over'
        job.total = null
        job.etag = null
        job.lastModified = null
        fh = await openPart(job, false)
        job.resumedFrom = 0
        askedAt = 0
        ;({ res, route } = await connect(job, run, first, 0, null))
        range = parseContentRange(res.headers['content-range'])
        total = res.statusCode === 206 ? range?.total ?? null : (res.headers['content-length'] ? Number(res.headers['content-length']) : null)
        if (res.statusCode !== 200 && res.statusCode !== 206)
          throw new ChangedError('The file changed on the host')
      }
      job.ranges = res.statusCode === 206
      job.total = total
      job.type = res.headers['content-type'] ?? job.type ?? null
      job.etag = res.headers.etag ?? job.etag ?? null
      job.lastModified = res.headers['last-modified'] ?? job.lastModified ?? null
      if (!job.ranges && rangeBytes(job.done) > 0) {
        // The host sends the whole file only: from its first byte.
        job.done = []
        job.chunks = []
        job.resumedFrom = 0
      }
      // One file, its full size from the start: every thread writes its pieces where they go in it.
      // What is on the disk is told by the ranges kept in the state file, not by its size.
      if (job.ranges && job.total != null) {
        try {
          await roomFor(job, fh, job.total)
        }
        catch (err) {
          res.destroy()
          throw err
        }
        await reserve(fh, job.total)
      }
      save(true)

      // Big contiguous pieces, one per connection to begin with (planPieces); the first starts at `from`.
      const askedFirst = job.ranges && job.total != null && firstEnd !== null && range?.start === from
        ? [from, Math.min(firstEnd + 1, job.total)]
        : null
      const rest = askedFirst ? job.done.map(r => [...r]) : job.done
      if (askedFirst)
        addRange(rest, askedFirst[0], askedFirst[1])
      const plan = !job.ranges || job.total == null
        ? [[job.ranges ? askedAt : 0, job.total ?? Infinity]]
        : askedFirst
          ? [askedFirst, ...planPieces(gapsOf(rest, job.total), prefs.threads, prefs.chunkSize)]
          : planPieces(gapsOf(job.done, job.total), prefs.threads, prefs.chunkSize)
      const firstRange = plan[0] ?? [from, job.total ?? Infinity]
      const pending = plan.slice(1)
      const live = []
      const assign = (t, s, e) => {
        const a = { start: s, pos: s, end: e }
        if (e !== Infinity && job.chunks.length < MAX_CHUNKS)
          job.chunks.push([s, e])
        t.a = a
        t.start = s
        t.pos = s
        live.push(a)
        return a
      }
      const claim = (t) => {
        const g = pending.shift()
        if (g)
          return assign(t, g[0], g[1])
        let victim = null
        for (const a of live) {
          if (a.end !== Infinity && a.end - a.pos >= T.stealMin && (!victim || a.end - a.pos > victim.end - victim.pos))
            victim = a
        }
        if (!victim)
          return null
        const mid = victim.pos + Math.floor((victim.end - victim.pos) / 2)
        const e = victim.end
        victim.end = mid
        return assign(t, mid, e)
      }

      const worker = async (t, given) => {
        let a = given ? t.a : claim(t)
        let answer = given
        while (a) {
          await fetchRange(job, run, fh, t, a, answer)
          answer = null
          live.splice(live.indexOf(a), 1)
          a = claim(t)
        }
        // Nothing left for it: its place with the host goes to whoever waits for one.
        t.slot?.()
        t.slot = null
        t.state = 'done'
        t.speed = 0
        t.route = t.route ?? null
      }

      assign(first, firstRange[0], firstRange[1])
      const multi = job.ranges && job.total != null && prefs.threads > 1 && job.total - rangeBytes(job.done) > MIN_SPLIT
      // One connection failing for good stops the others at once: what they brought is kept.
      let failure = null
      const watch = task => task.catch((err) => {
        if (!isAbort(err) && !failure) {
          failure = err
          run.ctl.abort()
        }
        throw err
      })
      const tasks = [watch(worker(first, { res, route, askedEnd: askedFirst ? askedFirst[1] - 1 : null }))]
      if (multi) {
        for (let i = 1; i < prefs.threads; i++) {
          const t = { id: i, state: 'waiting', start: 0, end: null, pos: 0, received: 0, speed: 0, route: null, attempt: 0, error: undefined, meter: new SpeedMeter() }
          job.workers.push(t)
          tasks.push(watch(worker(t, null)))
        }
      }
      await Promise.allSettled(tasks)
      if (failure)
        throw failure
      if (signal.aborted)
        throw abortError()
      if (job.total == null)
        job.total = rangeBytes(job.done)
      if (rangeBytes(job.done) < job.total)
        throw new Error('The download stopped short of the end')
      // On the disk itself before it is checked and renamed.
      await fh.sync().catch(() => {})
    }
    finally {
      await fh.close().catch(() => {})
      for (const w of job.workers) {
        w.agent?.destroy()
        w.agent = undefined
        w.slot?.()
        w.slot = null
        w.move = null
      }
      save()
    }
  }

  /** Bring one range in, connection `t`, to where `a.end` is (it may shrink while it runs: a split). */
  async function fetchRange(job, run, fh, t, a, given) {
    const signal = run.ctl.signal
    let fails = 0
    /** Where this range is on the disk up to, in the answer being read; null before one. */
    let written = null
    while (a.pos < a.end) {
      written = null
      let answer = given
      // The last byte asked for: a piece read to there hands its connection back for the next.
      let askedEnd = given?.askedEnd ?? null
      given = null
      let got = 0
      let connected = !!answer
      const at = performance.now()
      try {
        if (!answer) {
          const end = a.end === Infinity ? null : a.end - 1
          if (!job.ranges)
            a.pos = 0
          answer = await connect(job, run, t, a.pos, job.ranges ? end : null)
          askedEnd = job.ranges ? end : null
          connected = true
          const r = parseContentRange(answer.res.headers['content-range'])
          if (job.ranges && (answer.res.statusCode !== 206 || r?.start !== a.pos || (job.total != null && r?.total !== job.total))) {
            answer.res.destroy()
            throw new ChangedError('The host stopped sending parts of the file')
          }
        }
        const { res, route } = answer
        const taken = res.headers['x-ph-route']
        t.route = route ?? (taken && taken !== 'default' ? taken : null)
        t.state = 'receiving'
        t.error = undefined
        // Moved to another route (moveConnections): this answer ends here, and the rest is asked for there.
        t.move = () => res.destroy(new MovedError())
        let stall = null
        const restall = () => {
          clearTimeout(stall)
          stall = setTimeout(() => res.destroy(new Error(`Nothing came for ${Math.round(T.stallMs / 1000)} s`)), T.stallMs)
        }
        const stop = () => res.destroy(abortError())
        signal.addEventListener('abort', stop, { once: true })
        // Stopped while this answer was on its way (a given one, read later): not read through.
        if (signal.aborted)
          stop()
        restall()
        let ended = false
        // Gathered into blocks of WRITE_BLOCK, one block writing while the next fills.
        // a.pos is what came; `written` is what is on the disk, the only part that counts as done.
        let gathered = []
        let gatheredBytes = 0
        let blockAt = a.pos
        written = a.pos
        let writing = Promise.resolve()
        const flush = async () => {
          if (!gatheredBytes)
            return
          const block = gatheredBytes === gathered[0].length ? gathered[0] : Buffer.concat(gathered, gatheredBytes)
          const at = blockAt
          blockAt += gatheredBytes
          gathered = []
          gatheredBytes = 0
          await writing
          writing = (async () => {
            try {
              await writeAll(fh, block, at)
            }
            catch (err) {
              throw new DiskWriteError(`Could not write the video: ${err?.message ?? err}`)
            }
            if (overlapBytes(job.done, at, at + block.length))
              (run.overlaps ??= []).push([at, at + block.length])
            addRange(job.done, at, at + block.length)
            written = at + block.length
            // The address works: a long download may need a fresh one many times over.
            run.refreshes = 0
            save()
          })()
          // A write that fails is seen at the next flush or at the end, not left unhandled meanwhile.
          writing.catch(() => {})
        }
        try {
          try {
            for await (const chunk of res.iterator({ destroyOnReturn: false })) {
              restall()
              const room = a.end - a.pos
              if (room <= 0)
                break
              const buf = chunk.length > room ? chunk.subarray(0, room) : chunk
              await limiter.take(buf.length, signal)
              gathered.push(buf)
              gatheredBytes += buf.length
              a.pos += buf.length
              t.pos = a.pos
              t.received = a.pos - a.start
              got += buf.length
              t.meter.add(buf.length)
              job.meter.add(buf.length)
              fails = 0
              if (gatheredBytes >= WRITE_BLOCK)
                await flush()
              if (a.pos >= a.end)
                break
            }
            ended = a.pos < a.end
          }
          finally {
            // What came is written, also when the answer broke off, or on Pause, Pause downloads and playhound
            // closing (up to a block for each connection, not to be fetched again): only a cancel drops it.
            if (!signal.aborted || (run.stop && run.stop !== 'cancel'))
              await flush().catch(() => {})
            await writing.catch(() => {})
          }
          await writing
        }
        finally {
          clearTimeout(stall)
          t.move = null
          signal.removeEventListener('abort', stop)
          // Read to its end, or to the last byte asked: the connection goes back for this thread's next piece.
          // Cut short (a pause, a failure, a piece split while it ran): closed.
          if (!signal.aborted && (res.complete || (askedEnd !== null && a.pos === askedEnd + 1)))
            res.resume()
          else
            res.destroy()
        }
        if (signal.aborted)
          throw abortError()
        job.planner.report(t.route, { ok: true, bytes: got, ms: performance.now() - at })
        if (ended) {
          if (a.end === Infinity) {
            // No size given: the end of the answer is the end of the file.
            a.end = a.pos
            break
          }
          throw new Error('The connection ended early')
        }
      }
      catch (err) {
        // Asked again from what reached the disk: what came but was not written comes again.
        if (written !== null && written < a.pos) {
          a.pos = written
          t.pos = a.pos
          t.received = a.pos - a.start
        }
        if (signal.aborted || isAbort(err))
          throw abortError()
        if (err instanceof MovedError) {
          t.state = 'connecting'
          continue
        }
        // connect() has tried again already, as long as the rules say.
        if (!connected || err instanceof DiskWriteError || err instanceof ChangedError || (err instanceof HttpStatusError && GONE.has(err.status)))
          throw err
        if (got === 0)
          fails++
        if (fails > T.retryMs.length)
          throw err
        job.planner.report(t.route, { ok: false, error: err?.message })
        if (!job.ranges) {
          // The whole file again: what came is written over.
          job.done = []
          a.pos = 0
        }
        t.state = 'retrying'
        t.attempt = fails
        t.error = err?.message ?? 'failed'
        await sleep(T.retryMs[Math.min(Math.max(fails, 1), T.retryMs.length) - 1], signal)
      }
    }
  }

  // ── A stream in pieces ──

  async function saveHls(job, run) {
    const signal = run.ctl.signal
    job.part ??= `${job.name}.part`
    job.planner = defaultPlanner
    const t = { id: 0, state: 'connecting', start: 0, end: null, pos: 0, received: 0, speed: 0, route: null, attempt: 0, error: undefined, meter: new SpeedMeter() }
    job.workers = [t]
    job.ranges = false
    job.done = []
    job.resumedFrom = 0
    // With the key as it is now: a fresh one replaces it when the old one expired.
    const saveUrl = () => mediaUrl(job, null, '/save')
    let fh = null
    try {
      job.packaging = true
      for (;;) {
        const askedKey = job.key
        const res = await request(mediaUrl(job, null, '/save'), { signal, timeoutMs: T.headersMs })
        if (GONE.has(res.statusCode)) {
          const why = await answerText(res)
          if (await refreshKey(job, run, askedKey))
            continue
          throw new HttpStatusError(res.statusCode, why)
        }
        const status = res.statusCode === 200 ? JSON.parse(await readText(res, 64 * 1024) || '{}') : { state: 'error', error: `The proxy answered ${res.statusCode}` }
        if (status.state === 'error')
          throw new Error(status.error ?? 'The stream could not be saved')
        if (status.state === 'ready')
          break
        job.packed = Number(status.bytes) || 0
        changed()
        await sleep(1000, signal)
      }
      job.packaging = false
      const res = await request(`${saveUrl()}/file`, { signal, timeoutMs: T.headersMs })
      if (res.statusCode !== 200)
        throw new HttpStatusError(res.statusCode, await answerText(res))
      job.total = res.headers['content-length'] ? Number(res.headers['content-length']) : null
      job.type = res.headers['content-type'] ?? 'video/mp4'
      fh = await fsp.open(path.join(job.dir, job.part), 'w')
      t.state = 'receiving'
      const stop = () => res.destroy(abortError())
      signal.addEventListener('abort', stop, { once: true })
      try {
        for await (const chunk of res) {
          await limiter.take(chunk.length, signal)
          try {
            await writeAll(fh, chunk, t.pos)
          }
          catch (err) {
            throw new DiskWriteError(`Could not write the video: ${err?.message ?? err}`)
          }
          addRange(job.done, t.pos, t.pos + chunk.length)
          t.pos += chunk.length
          t.received = t.pos
          t.meter.add(chunk.length)
          job.meter.add(chunk.length)
        }
      }
      finally {
        signal.removeEventListener('abort', stop)
      }
      if (signal.aborted)
        throw abortError()
      job.total ??= t.pos
      t.state = 'done'
    }
    catch (err) {
      void request(saveUrl(), { method: 'DELETE' }).then(r => r.resume(), () => {})
      throw signal.aborted ? abortError() : err
    }
    finally {
      job.packaging = false
      await fh?.close().catch(() => {})
    }
  }

  // ── The check at the end ──

  /** [start, end) of the file read from the source again, byte for byte. */
  async function readSource(job, run, start, end) {
    const signal = run.ctl.signal
    const host = hostKeyOf(job)
    let refusedSince = 0
    for (let attempt = 0; ; attempt++) {
      let release = null
      try {
        release = await gate.take(host, signal)
        // By the route the download came by: a route the host blocks is not asked again.
        const askedKey = job.key
        const res = await request(mediaUrl(job, job.planner?.current?.() ?? null), { headers: { Range: `bytes=${start}-${end - 1}` }, signal, timeoutMs: T.headersMs })
        const done = release
        res.once('close', done)
        if (res.statusCode === 429) {
          gate.refused(host)
          const why = await answerText(res)
          done()
          release = null
          refusedSince ||= Date.now()
          if (Date.now() - refusedSince > T.limitGiveUpMs)
            throw new HttpStatusError(429, why)
          await sleep(limitWait(res), signal)
          attempt--
          continue
        }
        if (GONE.has(res.statusCode)) {
          const why = await answerText(res)
          if (await refreshKey(job, run, askedKey))
            continue
          throw new HttpStatusError(res.statusCode, why)
        }
        if (res.statusCode === 509) {
          // The host's quota is used up on this way (MEGA): as connect() does, the way is left, and with none left
          // the download waits for the reset, keeping what it has.
          const body = await answerJson(res)
          const ms = retryAfterMs(res.headers['retry-after']) ?? (Number(body.retryAfter) > 0 ? body.retryAfter * 1000 : null)
          const route = job.planner?.current?.() ?? null
          markQuota(host, job.planner === defaultPlanner || !route ? ANY_WAY : route, Date.now() + (ms ?? T.quotaWaitMs), body.error || null, job)
          if (waitFor(job))
            stopForQuota(job)
          throw new QuotaHit(body.error || `${hostLabel(host)}'s quota is used up on this route`)
        }
        const r = parseContentRange(res.headers['content-range'])
        if (res.statusCode !== 206 || r?.start !== start) {
          res.destroy()
          throw new Error('the source no longer answers for parts of the file')
        }
        const parts = []
        let n = 0
        for await (const c of res) {
          parts.push(c)
          n += c.length
          if (n >= end - start)
            break
        }
        res.destroy()
        return Buffer.concat(parts).subarray(0, end - start)
      }
      catch (err) {
        release?.()
        if (signal.aborted)
          throw abortError()
        if (attempt >= 2 || err instanceof HttpStatusError)
          throw err
        await sleep(T.retryMs[attempt] ?? 1000, signal)
      }
    }
  }

  function hashFile(file, algo, total, signal, onProgress) {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash(algo)
      const stream = fs.createReadStream(file, { highWaterMark: MiB })
      let n = 0
      let shown = 0
      const stop = () => stream.destroy(abortError())
      signal.addEventListener('abort', stop, { once: true })
      stream.on('data', (c) => {
        hash.update(c)
        n += c.length
        if (Date.now() - shown > 200) {
          shown = Date.now()
          onProgress(total ? n / total : 0)
        }
      })
      stream.on('error', (err) => {
        signal.removeEventListener('abort', stop)
        reject(signal.aborted ? abortError() : err)
      })
      stream.on('end', () => {
        signal.removeEventListener('abort', stop)
        resolve(hash.digest('hex'))
      })
    })
  }

  /**
   * Is the file right? Cheapest first: every byte there once and the size
   * right; windows of each piece compared with the source; the host's
   * checksum; the inside of the container. Throws an IntegrityError saying
   * what is wrong (with the ranges to fetch again, where that can help);
   * records what passed in `job.verified`.
   */
  async function verify(job, run) {
    const signal = run.ctl.signal
    const file = path.join(job.dir, job.part)
    const step = (text, progress) => {
      job.verifyStep = text
      job.verifyProgress = Math.min(1, Math.max(0, progress))
      changed()
    }
    job.verifying = true
    try {
      step('Checking every byte is there', 0)
      const total = job.total
      const result = { coverage: false, spots: 0, hash: null, hashFrom: null, container: null, notes: [] }
      const gaps = gapsOf(job.done, total)
      if (gaps.length)
        throw new IntegrityError(`bytes ${fmtBytes(gaps[0][0])}–${fmtBytes(gaps[0][1])} never came`, gaps)
      const twice = run.overlaps?.splice(0) ?? []
      if (twice.length)
        throw new IntegrityError(`bytes ${fmtBytes(twice[0][0])}–${fmtBytes(twice[0][1])} were written twice`, twice)
      let size = (await fsp.stat(file)).size
      if (size > total) {
        await fsp.truncate(file, total)
        size = total
        result.notes.push('bytes past the end were trimmed')
      }
      if (size < total)
        throw new IntegrityError(`the file on disk is ${fmtBytes(size)}, the host said ${fmtBytes(total)}`, [[size, total]])
      result.coverage = true
      // Turned off (Downloads → Check each file): every byte is there and that is all that is looked at.
      if (!prefs.verify) {
        result.skipped = true
        job.verified = result
        step('Checked', 1)
        return
      }

      const want = job.hash?.value ? job.hash : null
      const etag = want ? null : etagMd5(job.etag)
      const spotShare = want || etag ? 0.35 : 0.9
      if (job.ranges && !job.hls) {
        const windows = spotWindows(job.chunks, total)
        const fh = await fsp.open(file, 'r')
        const bad = []
        let looked = 0
        let unreachable = null
        try {
          let next = 0
          const compare = async () => {
            while (next < windows.length && !unreachable) {
              const w = windows[next++]
              let source
              try {
                source = await readSource(job, run, w.start, w.end)
              }
              catch (err) {
                if (signal.aborted || isAbort(err))
                  throw abortError()
                unreachable = err
                return
              }
              const disk = await readAt(fh, w.start, w.end - w.start)
              if (!source.equals(disk))
                bad.push(w)
              looked++
              step('Comparing pieces with the source', 0.02 + (spotShare * looked) / windows.length)
            }
          }
          await Promise.all([compare(), compare(), compare(), compare()])
        }
        finally {
          await fh.close()
        }
        if (bad.length) {
          bad.sort((x, y) => x.start - y.start)
          const pieces = [...new Map(bad.map(w => [w.piece.join('-'), w.piece])).values()]
          throw new IntegrityError(`bytes ${fmtBytes(pieces[0][0])}–${fmtBytes(pieces[0][1])} differ from the source`, pieces)
        }
        if (unreachable)
          result.notes.push(`not compared with the source: ${unreachable.message}`)
        else
          result.spots = looked
      }

      if (want || etag) {
        const algo = want?.algo ?? 'md5'
        const name = HASH_NAMES[algo] ?? algo
        step(`Working out the ${name}`, 0.02 + spotShare)
        const got = await hashFile(file, algo, total, signal, p => step(`Working out the ${name}`, 0.02 + spotShare + (0.93 - spotShare) * p))
        if (got === String(want?.value ?? etag).toLowerCase()) {
          result.hash = algo
          result.hashFrom = want?.from ?? null
        }
        else if (want) {
          throw new IntegrityError(`its ${name} does not match ${want.from ?? 'the host'}'s`)
        }
        else {
          // Many hosts' ETags look like an MD5 and are something else: no reason to throw a good file away.
          result.notes.push('the host\'s ETag is not an MD5 of the file, so it says nothing')
        }
      }

      step('Looking inside the file', 0.96)
      const inside = await checkContainer(file, total, job.name, job.type)
      // With its index there, and the pieces compared saying the copy is true, the source itself is like that:
      // players read it all the same, and fetching it again brings the same.
      if (inside.problem && !(inside.playable && (result.hash || result.spots)))
        throw new IntegrityError(inside.problem)
      if (inside.problem)
        result.notes.push(`as the host has it: ${inside.problem}`)
      result.container = inside.container
      if (inside.note)
        result.notes.push(inside.note)
      job.verified = result
      step('Checked', 1)
    }
    finally {
      job.verifying = false
    }
  }

  // ── What the app sees ──

  function pieces(job) {
    const total = job.total
    if (!total)
      return []
    const out = job.done.map(([a, b]) => ({ start: a, end: b - 1, received: b - a, state: 'written' }))
    const busy = (job.run ? job.workers : []).filter(t => t.a && t.a.pos < t.a.end && t.a.end !== Infinity).map(t => [t.a.pos, t.a.end]).sort((x, y) => x[0] - y[0])
    for (const [a, b] of gapsOf(job.done, total)) {
      let at = a
      for (const [s, e] of busy) {
        if (e <= at || s >= b)
          continue
        if (s > at)
          out.push({ start: at, end: s - 1, received: 0, state: 'pending' })
        out.push({ start: Math.max(s, at), end: Math.min(e, b) - 1, received: 0, state: 'active' })
        at = Math.min(e, b)
      }
      if (at < b)
        out.push({ start: at, end: b - 1, received: 0, state: 'pending' })
    }
    return out.sort((x, y) => x.start - y.start)
  }

  /** Each waiting download's place in the queue, 0 first. */
  function queuePlaces() {
    const queue = [...jobs.values()].filter(j => j.phase === 'queued' && !j.run).sort((a, b) => queueKey(a) - queueKey(b))
    return new Map(queue.map((j, i) => [j, i]))
  }

  /** A job as the list shows it. `places`: queuePlaces(), worked out once for a whole list. */
  function snapshot(job, places = queuePlaces()) {
    const written = rangeBytes(job.done)
    const place = places.get(job) ?? -1
    return {
      id: job.id,
      phase: job.phase,
      packaging: job.packaging,
      received: job.packaging ? job.packed : written,
      total: job.total ?? job.size ?? null,
      written,
      resumedFrom: job.resumedFrom,
      speed: job.run ? job.meter.speed : 0,
      threads: job.workers.map(t => ({
        id: t.id,
        state: t.state,
        start: t.a ? t.a.start : t.start,
        end: t.a && t.a.end !== Infinity ? t.a.end - 1 : null,
        received: t.received,
        speed: job.run && t.state === 'receiving' ? t.meter.speed : 0,
        route: t.route,
        routeLabel: t.route ? routeLabel(t.route) : null,
        attempt: t.attempt,
        // Pieces its connection has carried, one after another.
        carried: t.carried ?? 0,
        ...(t.error ? { error: t.error } : {}),
      })),
      // This run's connections, and the pieces they carried.
      connections: job.connections ?? 0,
      requests: job.requests ?? 0,
      pieces: pieces(job),
      ranges: job.ranges,
      // The route in words, the one all its connections are on (null: spread, or the proxy's own choice), and the download's own choice.
      route: job.run ? (job.racing ? `Finding the fastest of ${job.racing} routes…` : job.planner.describe?.() ?? null) : null,
      routeId: job.run && !job.racing && job.planner.mode !== 'all' ? job.planner.current?.() ?? null : null,
      routePick: job.routePick ?? null,
      ...(place >= 0 ? { queuePosition: place + 1 } : {}),
      // Waiting for its host's quota to reset on some way (no way has any left): when, and whose.
      ...(job.phase === 'queued' && !job.run && waitFor(job) ? { waitUntil: waitFor(job), waitFor: hostLabel(hostKeyOf(job)) } : {}),
      resumable: job.resumable,
      part: job.part ?? `${job.name}.part`,
      ...(job.error ? { error: job.error } : {}),
      ...(job.note ? { note: job.note } : {}),
      verifying: job.verifying,
      ...(job.verifying ? { verifyProgress: job.verifyProgress, verifyStep: job.verifyStep } : {}),
      finishing: job.finishing,
      ...(job.verified ? { verified: { ...job.verified, text: verifiedText(job.verified) } } : {}),
      ...(job.saved ? { saved: job.saved } : {}),
      name: job.name,
      dir: job.dir,
      startedAt: job.startedAt ?? null,
      ...(job.endedAt ? { endedAt: job.endedAt } : {}),
      activeMs: job.activeMs + (job.run ? Date.now() - job.run.began : 0),
      handled: job.handled,
      meta: job.meta ?? null,
    }
  }

  function need(id) {
    const job = jobs.get(id)
    if (!job)
      throw Object.assign(new DownloadInputError('There is no such download'), { status: 404 })
    return job
  }

  load()

  /** begin() was called: this proxy is the one that listens. */
  let begun = false
  /** Jobs whose files are being removed: left alone meanwhile. */
  const removing = new Set()

  /** Whether an unfinished download saves into this part file. */
  function partTaken(dir, part, but = null) {
    const at = path.resolve(dir, part).toLowerCase()
    return [...jobs.values()].some(o => o !== but && o.phase !== 'done' && path.resolve(o.dir, o.part ?? `${o.name}.part`).toLowerCase() === at)
  }

  return {
    /** Go on with what was running when playhound closed: call once the proxy listens. */
    begin: () => {
      begun = true
      pump()
    },
    list: () => {
      const places = queuePlaces()
      return { jobs: [...jobs.values()].map(j => snapshot(j, places)), prefs, quotas: quotaList() }
    },
    /** The routes changed (one added, switched on): a download waiting for a quota may have a way now. */
    routesChanged: () => {
      if (begun)
        pump()
    },
    get: id => snapshot(need(id)),

    /** A new download: validated, then queued. */
    async add(body) {
      if (closed)
        throw new DownloadInputError('Downloads are shutting down')
      const key = String(body?.key ?? '')
      if (!/^[\w-]+$/.test(key))
        throw new DownloadInputError('That is not a video on this proxy')
      const dir = String(body?.dir ?? '')
      if (!path.isAbsolute(dir))
        throw new DownloadInputError('The folder must be a full path')
      let stat
      try {
        stat = await fsp.stat(dir)
      }
      catch {
        throw new DownloadInputError(`There is no folder ${dir}`)
      }
      if (!stat.isDirectory())
        throw new DownloadInputError(`${dir} is not a folder`)
      const name = checkName(body?.name)
      // The same video (its link and item) into the same folder again, unless asked for ("Download anyway"): the one
      // there is the answer, not a second copy saved as "Name (2)".
      const clientKey = typeof body?.meta?.clientKey === 'string' ? body.meta.clientKey : null
      if (clientKey && body?.anyway !== true) {
        for (const other of jobs.values()) {
          if (other.meta?.clientKey !== clientKey || path.resolve(other.dir).toLowerCase() !== path.resolve(dir).toLowerCase())
            continue
          if (other.phase === 'queued' || other.phase === 'video' || other.phase === 'paused' || (other.phase === 'error' && other.resumable))
            throw new DuplicateDownload(other)
          if (other.phase === 'done' && other.saved && await fsp.stat(path.join(other.dir, other.saved)).then(st => st.isFile(), () => false))
            throw new DuplicateDownload(other)
        }
      }
      const files = Array.isArray(body?.files) ? body.files.map(checkName).filter(f => COMPANION.test(f)) : []
      const l = body?.link
      const link = l && typeof l.url === 'string' && /^https?:\/\//.test(l.url)
        ? { url: l.url, itemTitle: typeof l.itemTitle === 'string' ? l.itemTitle : null, sourceLabel: typeof l.sourceLabel === 'string' ? l.sourceLabel : null, height: Number.isFinite(l.height) ? l.height : null, item: Number.isInteger(l.item) ? l.item : null }
        : null
      const job = fresh({
        id: crypto.randomBytes(6).toString('base64url'),
        key,
        dir,
        name,
        part: `${name}.part`,
        size: Number.isFinite(body?.size) && body.size > 0 ? body.size : null,
        hls: !!body?.hls,
        link,
        meta: body?.meta && typeof body.meta === 'object' ? body.meta : null,
        files,
        hash: hashOf?.(key) ?? null,
        phase: 'queued',
        queuedAt: Date.now(),
        startedAt: Date.now(),
      })
      // Going on from a part file the page saved itself, taken over in place: it holds the file from its first
      // byte, in order (the page's engine wrote no other way). Its own part name; a ".keep" beside it that holds
      // more (what Chromium had in its .crswap, saved) takes its place. Checked against the source before it counts.
      if (body?.resumePart) {
        if (body.part != null)
          job.part = checkName(body.part)
        if (!/\.part$/i.test(job.part))
          throw new DownloadInputError(`"${job.part}" is not a part file`)
        if (partTaken(dir, job.part))
          throw Object.assign(new DownloadInputError('Another download is saving into that part file'), { status: 409 })
        const partPath = path.join(dir, job.part)
        const sizeOf = p => fsp.stat(p).then(st => (st.isFile() ? st.size : -1), () => -1)
        const [partSize, keepSize] = await Promise.all([sizeOf(partPath), sizeOf(`${partPath}.keep`)])
        if (keepSize > partSize)
          await fsp.rename(`${partPath}.keep`, partPath)
        // Chromium's swap file, when nothing writes it any more (the page says so).
        if (body.dropSwap)
          await fsp.rm(`${partPath}.crswap`, { force: true }).catch(() => {})
        const size = Math.max(partSize, keepSize, 0)
        const upTo = job.size ? Math.min(size, job.size) : size
        if (upTo > 0) {
          job.done = [[0, upTo]]
          job.chunks = [[0, upTo]]
          job.verifyPrefix = true
          job.note = `Went on from the ${fmtBytes(upTo)} the ${keepSize > partSize ? 'kept copy' : 'part file'} holds`
        }
      }
      // Another video of the same name on its way into this folder: a part file of its own (it ends as "Name (2)").
      if (partTaken(dir, job.part)) {
        if (job.verifyPrefix)
          throw Object.assign(new DownloadInputError('Another download is saving into that part file'), { status: 409 })
        job.part = `${name}.${job.id}.part`
      }
      jobs.set(job.id, job)
      save(true)
      pump()
      return snapshot(job)
    },

    pause(id) {
      const job = need(id)
      if (job.run) {
        stopRun(job, 'pause')
      }
      else if (job.phase === 'queued') {
        job.phase = 'paused'
        job.resumable = true
        save(true)
        pump()
      }
      return snapshot(job)
    },

    resume(id) {
      const job = need(id)
      if (!job.run && !removing.has(job) && (job.phase === 'paused' || (job.phase === 'error' && job.resumable))) {
        job.phase = 'queued'
        job.queuedAt = Date.now()
        job.queueRank = undefined
        job.error = undefined
        job.note = undefined
        save(true)
        pump()
      }
      return snapshot(job)
    },

    /** A failed one from the start: what it kept goes first. */
    async restart(id) {
      const job = need(id)
      if (job.run || job.phase === 'queued' || removing.has(job))
        return snapshot(job)
      removing.add(job)
      await removeFiles(job, { extra: false })
      removing.delete(job)
      Object.assign(job, { done: [], chunks: [], verified: null, total: null, etag: null, lastModified: null, ranges: false, error: undefined, note: undefined, resumable: false, saved: undefined, handled: false, phase: 'queued', queuedAt: Date.now(), queueRank: undefined })
      save(true)
      pump()
      return snapshot(job)
    },

    /** Stop it for good: the part and the files written beside it go. */
    async cancel(id) {
      const job = need(id)
      if (job.run) {
        stopRun(job, 'cancel')
        return { ok: true }
      }
      if (job.phase !== 'done') {
        // Not started meanwhile.
        if (job.phase === 'queued')
          job.phase = 'paused'
        removing.add(job)
        await removeFiles(job)
        removing.delete(job)
      }
      jobs.delete(id)
      save(true)
      pump()
      return { ok: true }
    },

    /** Off the list; an unfinished one's files go too. */
    async dismiss(id) {
      const job = need(id)
      if (job.run || job.phase === 'queued')
        throw Object.assign(new DownloadInputError('It is still running: cancel it instead'), { status: 409 })
      if (job.phase !== 'done') {
        removing.add(job)
        await removeFiles(job)
        removing.delete(job)
      }
      jobs.delete(id)
      save(true)
      return { ok: true }
    },

    /** The app has done what follows a finished download (marks, tags, rescan): not again after a restart. */
    ack(id) {
      const job = need(id)
      job.handled = true
      save(true)
      return snapshot(job)
    },

    setPrefs(raw) {
      const was = prefs.route
      const wasPaused = prefs.paused
      prefs = cleanPrefs({ ...prefs, ...raw })
      limiter.setLimit(prefs.speedLimit)
      // Pause downloads: the running ones stop where they are and wait at the front of the queue, in their order.
      if (prefs.paused && !wasPaused) {
        for (const [i, job] of running().sort((a, b) => queueKey(a) - queueKey(b)).entries()) {
          stopRun(job, 'hold')
          job.queueRank = -1e6 + i
        }
      }
      // A new route for all: the running ones without one of their own move to it now.
      if (prefs.route !== was) {
        for (const job of running()) {
          if (!job.routePick)
            replan(job)
        }
      }
      save(true)
      pump()
      return prefs
    },

    /** A waiting one to place `to` in the queue (0: next to start); the others keep their order around it. */
    move(id, to) {
      const job = need(id)
      if (job.phase !== 'queued' || job.run)
        throw Object.assign(new DownloadInputError('Only a download waiting its turn can be moved'), { status: 409 })
      const queue = [...jobs.values()].filter(j => j.phase === 'queued' && !j.run && j !== job).sort((a, b) => queueKey(a) - queueKey(b))
      const at = Math.max(0, Math.min(queue.length, Math.round(Number(to)) || 0))
      queue.splice(at, 0, job)
      queue.forEach((j, i) => {
        j.queueRank = i
      })
      save(true)
      changed()
      return snapshot(job)
    },

    /** One download's own route (auto, all, via:<id>), or null to go as Downloads → Route says. A running one moves to it now. */
    setRoute(id, raw) {
      const job = need(id)
      job.routePick = raw == null || raw === '' ? null : cleanRoute(raw)
      replan(job)
      save(true)
      return snapshot(job)
    },

    onChange(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },

    /** playhound is closing: the running ones stop and go on by themselves at the next start. */
    close() {
      closed = true
      clearTimeout(quotaTimer)
      for (const job of running()) {
        const half = job.run.copyTo
        stopRun(job, 'shutdown')
        job.phase = 'queued'
        // Half a copy under the video's own name must not stay behind: the part has it all.
        if (half) {
          try {
            fs.rmSync(half, { force: true })
          }
          catch {}
        }
      }
      clearTimeout(saveTimer)
      if (file) {
        try {
          fs.mkdirSync(path.dirname(file), { recursive: true })
          fs.writeFileSync(file, JSON.stringify(stored()))
        }
        catch {}
      }
    },

    /** Tests: the list written to disk. */
    flush: () => writeNow(),
    internals: { jobs, limiter },
  }
}
