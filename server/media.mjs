/**
 * Streams a resolved source to the <video> element, with seeking.
 *
 * A resolver describes how to fetch a video (a "target"); `register` files it
 * under a random key, and `/media/<key>` serves it:
 *
 *   http  forwarded with the headers or cookies the host wants, Range included
 *   mega  asked of MEGA's storage server and decrypted here (megaStorage.mjs);
 *         Range maps onto its start/end. A used-up transfer quota is a 509
 *         with { error, quota: true, retryAfter } and Retry-After
 *   hls   the playlist is rewritten so every segment and sub-playlist also
 *         comes through here, with the same headers
 *
 * `/media/<key>/save` packages an hls target into one file to download (save.mjs).
 *
 * Each target goes the way its provider goes (routes.mjs), or with
 * `?via=<route>` that one way only (a download spreading its connections
 * over the ways: Direct, a proxy profile). The answer says which way it
 * went in X-PH-Route (`default` when no profile is set up). A way that is
 * not on, or does not exist, is a 400.
 *
 * Keys live for a few hours: long enough to watch, short enough that signed
 * URLs behind them have not expired.
 */

import crypto from 'node:crypto'
import path from 'node:path'
import { Readable } from 'node:stream'
import { API } from 'megajs'
import { megaRange, QuotaError, waitText } from './megaStorage.mjs'
import { generalFetch, generalProxyUrl, netFetch } from './net.mjs'
import { chainOn, currentRoute, levelsFor, providerOfHost, routeById, routedFetch, routeLabel } from './routes.mjs'
import { dropSave, saveStatus, sendSaved } from './save.mjs'

const TTL_MS = 6 * 60 * 60 * 1000
const targets = new Map()
let sweptAt = 0

export function register(target) {
  const now = Date.now()
  // Expired keys go at most once a minute: a folder of 2000 videos registers
  // 2000 sources in one go, and needs one sweep, not 2000.
  if (now - sweptAt > 60_000) {
    sweptAt = now
    for (const [k, t] of targets) {
      if (now - t.at > TTL_MS)
        targets.delete(k)
    }
  }
  const key = crypto.randomBytes(9).toString('base64url')
  targets.set(key, { ...target, at: now })
  return key
}

/** The checksum the host gave for a key's file ({ algo, value, from }), for the check at the end of a download; null when none. */
export function targetHash(key) {
  return targets.get(key)?.hash ?? null
}

const TYPES = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.wav': 'audio/wav',
}

const PASS = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag', 'retry-after']
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, X-PH-Route' }

/** The provider a target belongs to: the one its resolver named, else its host's. */
function providerOf(t, url) {
  if (t.provider)
    return t.provider
  try {
    return providerOfHost(new URL(url).hostname) ?? 'plugin'
  }
  catch {
    return 'plugin'
  }
}

/**
 * Fetch for a target: `via` that one way, else its provider's way while
 * routes are on, else the general way as before. The answer's way is in
 * `phRoute` (absent: the general way).
 */
function mediaFetch(t, url, init, via, conn = null) {
  if (via || chainOn())
    return routedFetch(providerOf(t, url), url, init, { via, conn })
  return conn ? generalFetch(url, init, { conn }) : netFetch(url, init)
}

/** One megajs API per way, for a MEGA file asked for `?via=` that way. */
const megaApis = new Map()
function megaApiFor(via) {
  let api = megaApis.get(via)
  if (!api) {
    api = new API(false, { fetch: (url, init) => routedFetch('mega', url, init, { via }) })
    megaApis.set(via, api)
  }
  return api
}

function fail(res, status, message) {
  if (!res.headersSent) {
    res.writeHead(status, { 'Content-Type': 'text/plain', ...CORS })
    res.end(message)
  }
  else {
    res.destroy()
  }
}

async function serveHttp(req, res, t, via, conn = null) {
  const ctl = new AbortController()
  res.on('close', () => ctl.abort())
  const upstream = await mediaFetch(t, t.url, {
    headers: { ...t.headers, ...(req.headers.range ? { Range: req.headers.range } : {}) },
    signal: ctl.signal,
  }, via, conn)
  const headers = { ...CORS, 'X-PH-Route': upstream.phRoute ?? 'default' }
  for (const h of PASS) {
    const v = upstream.headers.get(h)
    if (v)
      headers[h] = v
  }
  // Some hosts label video as octet-stream, which <video> then refuses.
  if (!headers['content-type'] || /octet-stream|text\/plain/.test(headers['content-type']))
    headers['content-type'] = TYPES[path.extname(t.name ?? new URL(t.url).pathname).toLowerCase()] ?? 'video/mp4'
  res.writeHead(upstream.status, headers)
  if (!upstream.body)
    return res.end()
  Readable.fromWeb(upstream.body).on('error', () => res.destroy()).pipe(res)
}

/**
 * The ways a MEGA range may go, in order: `via` that one; else, with routes
 * on, MEGA's ways in the order its chain tries them (the one it uses first);
 * else the general way. Each with the API asked for the storage address.
 */
function megaWays(t, via) {
  if (via)
    return [{ way: via, proxy: routeById(via)?.proxy ?? null, api: megaApiFor(via) }]
  if (chainOn()) {
    const levels = levelsFor('mega')
    const now = currentRoute('mega')
    levels.sort((a, b) => Number(b.id === now) - Number(a.id === now))
    if (levels.length)
      return levels.map(l => ({ way: l.id, proxy: l.proxy, api: megaApiFor(l.id) }))
  }
  return [{ way: 'default', proxy: generalProxyUrl(), api: t.file.api }]
}

const wayName = way => (way === 'default' ? 'this connection' : routeLabel(way))

async function serveMega(req, res, t, via) {
  const size = t.file.size
  let start = 0
  let end = size - 1
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '')
  if (m) {
    if (m[1])
      start = Number(m[1])
    if (m[2])
      end = Math.min(Number(m[2]), size - 1)
    if (!m[1] && m[2]) {
      start = Math.max(0, size - Number(m[2]))
      end = size - 1
    }
  }
  if (start > end || start >= size) {
    res.writeHead(416, { 'Content-Range': `bytes */${size}`, ...CORS })
    return res.end()
  }
  const ctl = new AbortController()
  res.on('close', () => ctl.abort())
  // Each way in turn until one brings it. Nothing is sent before MEGA has answered, so a refusal is told as it is.
  const ways = megaWays(t, via)
  let stream = null
  let went = null
  let quota = null
  const failures = []
  for (const w of ways) {
    try {
      stream = await megaRange(t.file, { start, end, api: w.api, way: w.way, proxy: w.proxy, signal: ctl.signal })
      went = w.way
      break
    }
    catch (err) {
      if (ctl.signal.aborted)
        return
      if (err instanceof QuotaError) {
        // The soonest reset is the one that counts.
        if (!quota || (err.seconds ?? Infinity) < (quota.seconds ?? Infinity))
          quota = { seconds: err.seconds, way: w.way }
        failures.push(`${wayName(w.way)}: no MEGA quota left${err.seconds ? ` for ${waitText(err.seconds * 1000)}` : ''}`)
        continue
      }
      failures.push(ways.length > 1 ? `${wayName(w.way)}: ${err?.message ?? err}` : (err?.message ?? String(err)))
    }
  }
  if (!stream) {
    if (quota && failures.every(f => f.includes('no MEGA quota left'))) {
      const reset = quota.seconds ? `: it resets in ${waitText(quota.seconds * 1000)}` : ''
      res.writeHead(509, {
        ...CORS,
        'Content-Type': 'application/json',
        'X-PH-Route': via ?? quota.way,
        ...(quota.seconds ? { 'Retry-After': String(quota.seconds) } : {}),
      })
      return res.end(JSON.stringify({ error: `MEGA's free transfer quota is used up on ${ways.length > 1 ? 'every way' : wayName(quota.way)}${reset}`, quota: true, retryAfter: quota.seconds ?? null }))
    }
    throw new Error(failures.join('; ') || 'MEGA did not answer')
  }
  res.writeHead(m ? 206 : 200, {
    ...CORS,
    'X-PH-Route': via ?? (chainOn() ? went : 'default'),
    'Content-Type': TYPES[path.extname(t.file.name ?? '').toLowerCase()] ?? 'video/mp4',
    'Content-Length': end - start + 1,
    'Accept-Ranges': 'bytes',
    ...(m ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
  })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}

/** Rewrite every URI in a playlist to come back through /media/<key>/seg (and the same way, with `via`). */
function rewritePlaylist(text, base, key, route = null) {
  // ffmpeg (save.mjs) turns down segments whose address does not end like one.
  // Null for one that is no address at all: it is left as written, which
  // fetches nothing, rather than failing the whole playlist.
  const via = (u) => {
    let address
    try {
      address = new URL(u, base)
    }
    catch {
      return null
    }
    const ext = /\.\w{1,5}$/.exec(address.pathname)?.[0]
    const query = `u=${encodeURIComponent(address.href)}${route ? `&via=${encodeURIComponent(route)}` : ''}`
    return ext ? `/media/${key}/seg/s${ext}?${query}&x=${ext}` : `/media/${key}/seg?${query}`
  }
  // Lines end where ffmpeg ends them: at a lone CR too, and at a NUL. A line
  // read differently from ffmpeg could hide an address that is never
  // rewritten. An address may also be written without quotes: both are rewritten.
  return text.split(/\r\n|[\r\n\0]/).map((line) => {
    if (!line || line.startsWith('#')) {
      return line.replace(/\bURI=(?:"([^"]*)"?|([^",][^,]*))/g, (all, quoted, bare) => {
        const u = quoted ?? bare.trim()
        const address = u && via(u)
        return address ? `URI="${address}"` : all
      })
    }
    return via(line.trim()) ?? line
  }).join('\n')
}

async function serveHls(req, res, t, key, sub, via) {
  const url = sub ?? t.url
  const upstream = await mediaFetch(t, url, { headers: t.headers }, via)
  const type = upstream.headers.get('content-type') ?? ''
  const isPlaylist = /mpegurl/i.test(type) || /\.m3u8(?:$|\?)/.test(new URL(url).pathname)
  if (!isPlaylist) {
    // A segment, key or init section: pass it through as it is.
    upstream.body?.cancel().catch(() => {})
    return serveHttp(req, res, { url, headers: t.headers, name: new URL(url).pathname, provider: providerOf(t, t.url) }, via)
  }
  const text = await upstream.text()
  res.writeHead(upstream.status, { ...CORS, 'X-PH-Route': upstream.phRoute ?? 'default', 'Content-Type': 'application/vnd.apple.mpegurl' })
  res.end(rewritePlaylist(text, url, key, via))
}

/**
 * GET …/save: start packaging and report on it; DELETE: stop it;
 * GET …/save/file: the finished file.
 */
async function serveSave(req, res, t, key, wantsFile) {
  if (req.method === 'DELETE') {
    dropSave(key)
    res.writeHead(204, CORS)
    return res.end()
  }
  if (t.type !== 'hls')
    return fail(res, 400, 'Only a stream in pieces needs packaging')
  if (wantsFile) {
    if (!sendSaved(key, res, CORS))
      fail(res, 404, 'There is no finished file for this stream')
    return
  }
  const status = await saveStatus(key, `http://127.0.0.1:${req.socket.localPort}/media/${key}`)
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS })
  res.end(JSON.stringify(status))
}

/** Handle /media/<key>[/seg?u=…|/save[/file]]. Returns false when the path is not ours. */
export async function serveMedia(req, res) {
  const m = /^\/media\/([\w-]+)(\/seg|\/save\/file|\/save)?/.exec(req.url)
  if (!m)
    return false
  const t = targets.get(m[1])
  if (!t) {
    fail(res, 410, 'This stream has expired; open the link again')
    return true
  }
  const query = new URL(req.url, 'http://x').searchParams
  const via = query.get('via')
  // One of a download's connections: its pieces go over one connection to the host (net.mjs connDispatcher).
  const conn = /^[\w.-]{1,64}$/.test(query.get('conn') ?? '') ? query.get('conn') : null
  if (via !== null && !routeById(via)) {
    if (!res.headersSent) {
      res.writeHead(400, { 'Content-Type': 'application/json', ...CORS })
      res.end(JSON.stringify({ error: `There is no way called "${via}" that is switched on` }))
    }
    return true
  }
  try {
    if (m[2]?.startsWith('/save')) {
      await serveSave(req, res, t, m[1], m[2] === '/save/file')
      return true
    }
    if (t.type === 'mega')
      await serveMega(req, res, t, via)
    else if (t.type === 'hls')
      await serveHls(req, res, t, m[1], m[2] ? query.get('u') : null, via)
    else
      await serveHttp(req, res, t, via, conn)
  }
  catch (err) {
    if (err?.name !== 'AbortError')
      fail(res, 502, err?.message ?? 'Upstream failed')
  }
  return true
}
