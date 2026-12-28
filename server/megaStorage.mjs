/**
 * A MEGA file's bytes from its storage server, a range at a time, decrypted
 * here (media.mjs serves them on /media). It does not use megajs's own
 * download, which fetched four 1 MiB pieces at once, retried each one for up
 * to eight minutes in silence and never stopped them when nobody wanted them
 * any more, and said nothing about why no bytes came.
 *
 * - The storage server is asked without its name in the TLS handshake
 *   (net.mjs noSniAgentFor): some networks drop every handshake that names
 *   a server of userstorage.mega.co.nz, while the same server answers one
 *   that names nothing. Its certificate is still checked against the name.
 * - MEGA's answer is looked at before a byte is passed on. A 509 is its free
 *   transfer quota, used up for the address it came from; X-MEGA-Time-Left
 *   says in how many seconds it resets. That is a QuotaError.
 * - One request for the whole range, with a time limit for the answer, cut
 *   when the signal aborts.
 */

import { Buffer } from 'node:buffer'
import https from 'node:https'
import { Transform } from 'node:stream'
import { decrypt as megaDecrypt } from 'megajs'
import { noSniAgentFor, UA } from './net.mjs'

/** How long the storage server has to answer (connecting included): within the 30 s a download's connection waits. */
export const storageLimits = { answerMs: 20_000, urlTtlMs: 20 * 60_000 }

/** MEGA's free transfer quota is used up for the address a request came from. */
export class QuotaError extends Error {
  /** @param {number | null} seconds  until it resets, as MEGA said; null when it did not */
  constructor(seconds, route = null) {
    super(seconds ? `MEGA's free transfer quota is used up here: it resets in ${waitText(seconds * 1000)}` : 'MEGA\'s free transfer quota is used up here')
    this.seconds = seconds
    this.route = route
    this.quota = true
  }
}

/** "2 h 40 min", "12 min", "40 s". */
export function waitText(ms) {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60)
    return `${s} s`
  const m = Math.round(s / 60)
  if (m < 60)
    return `${m} min`
  const h = Math.floor(m / 60)
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
}

/** The 'g' request for a file: by node id inside a folder, else by its own link's id. */
function getRequest(file) {
  const req = { a: 'g', g: 1, ssl: 2 }
  if (file.nodeId) {
    req.n = file.nodeId
  }
  else if (Array.isArray(file.downloadId)) {
    req._querystring = { n: file.downloadId[0] }
    req.n = file.downloadId[1]
  }
  else {
    req.p = file.downloadId
  }
  return req
}

function fileId(file) {
  return String(file.nodeId ?? (Array.isArray(file.downloadId) ? file.downloadId.join('/') : file.downloadId))
}

/** Storage addresses handed out, per file and way: they last for hours, asked again after urlTtlMs. */
const urls = new Map()

/**
 * Where the file's bytes are: MEGA's API asked with `api` (the way's own).
 * EOVERQUOTA from the API is the quota too.
 */
export async function storageUrl(file, api, way, { fresh = false } = {}) {
  const key = `${fileId(file)}\n${way}`
  const hit = urls.get(key)
  if (!fresh && hit && Date.now() - hit.at < storageLimits.urlTtlMs)
    return hit.url
  const answer = await new Promise((resolve, reject) => {
    api.request(getRequest(file), (err, r) => (err ? reject(err) : resolve(r)))
  }).catch((err) => {
    if (/EOVERQUOTA|-17\b/.test(String(err?.message ?? err)))
      throw new QuotaError(null)
    throw err
  })
  if (typeof answer?.g !== 'string' || !/^https?:\/\//.test(answer.g))
    throw new Error('MEGA gave no address for the file (it may be busy, or limiting this address): try again later')
  // Old ones go when the list grows; one per file and way is all that is ever needed.
  if (urls.size > 2000)
    urls.clear()
  urls.set(key, { url: answer.g, at: Date.now() })
  return answer.g
}

/** Forget the addresses of a file (tests, and an address the server no longer knows). */
export function forgetStorageUrl(file, way) {
  urls.delete(`${fileId(file)}\n${way}`)
}

function abortError() {
  return Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
}

/** GET on the storage server without SNI, straight there or through `proxy`; resolves with the answer once it starts. */
export function storageGet(url, { proxy = null, signal, answerMs = storageLimits.answerMs } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted)
      return reject(abortError())
    const u = new URL(url)
    if (u.protocol !== 'https:')
      return reject(new Error('MEGA gave a plain http address for the file'))
    const req = https.request(u, { agent: noSniAgentFor(proxy), headers: { 'User-Agent': UA } }, (res) => {
      cleanup()
      resolve(res)
    })
    const stop = () => req.destroy(abortError())
    const timer = setTimeout(() => req.destroy(new Error(`MEGA's storage server ${u.hostname} did not answer in ${Math.round(answerMs / 1000)} s`)), answerMs)
    function cleanup() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
    }
    signal?.addEventListener('abort', stop, { once: true })
    req.on('error', (err) => {
      cleanup()
      reject(signal?.aborted ? abortError() : err)
    })
    req.end()
  })
}

/** What megaRange asks the storage server with: tests answer for it. */
export const internals = { get: storageGet }

/** Drops the first `n` bytes that pass. */
function skipBytes(n) {
  let left = n
  return new Transform({
    transform(chunk, _enc, cb) {
      if (left <= 0)
        return cb(null, chunk)
      if (chunk.length <= left) {
        left -= chunk.length
        return cb()
      }
      const rest = chunk.subarray(left)
      left = 0
      cb(null, rest)
    },
  })
}

/**
 * Bytes [start, end] of a MEGA file, decrypted, going `way` (the cache key
 * for its address: a route id, or 'default') through `proxy` (null: straight
 * there), with MEGA's API asked through `api`. Resolves with a readable
 * stream once the storage server has answered; rejects with a QuotaError for
 * a 509, or an Error that says what went wrong.
 */
export async function megaRange(file, { start, end, api, way = 'default', proxy = null, signal }) {
  if (!file.key)
    throw new Error('This MEGA link has no key: the whole link, with the part after #, is needed')
  // AES-CTR works in blocks of 16: from the block the range starts in, the bytes before it dropped.
  const from = start - (start % 16)
  let res = null
  for (let round = 0; round < 2; round++) {
    const url = await storageUrl(file, api, way, { fresh: round > 0 })
    res = await internals.get(`${url}/${from}-${end}`, { proxy, signal })
    if (res.statusCode === 509) {
      const left = Number(res.headers['x-mega-time-left'])
      res.resume()
      throw new QuotaError(Number.isFinite(left) && left > 0 ? left : null)
    }
    // An address the server no longer takes: a fresh one, once.
    if ((res.statusCode === 403 || res.statusCode === 404 || res.statusCode === 410) && round === 0) {
      res.resume()
      continue
    }
    break
  }
  if (res.statusCode !== 200 && res.statusCode !== 206) {
    res.resume()
    throw new Error(`MEGA's storage server answered HTTP ${res.statusCode}`)
  }
  const plain = megaDecrypt(Buffer.from(file.key), { start: from, disableVerification: true })
  const out = from === start ? plain : plain.pipe(skipBytes(start - from))
  // Nobody reading any more: the answer stops at once (and with it the connection to MEGA).
  const cut = () => res.destroy()
  out.once('close', cut)
  signal?.addEventListener('abort', () => {
    res.destroy()
    out.destroy()
  }, { once: true })
  res.on('error', err => out.destroy(err))
  plain.on('error', err => out.destroy(err))
  res.pipe(plain)
  return out
}
