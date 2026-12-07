/**
 * EroScripts proxy + phone-remote relay.
 * Forwards requests to discuss.eroscripts.com with the user's _t session cookie,
 * bypassing CORS entirely since the request is made server-side.
 *
 * Usage: node es-proxy.mjs (or pnpm dev:proxy) next to the Vite dev server.
 * The desktop app (desktop/main.mjs) imports startProxy() and runs both in-process.
 *   7071  EroScripts / Pixeldrain proxy, loopback only
 *   7072  remote-control relay (WebSocket), all interfaces
 */

import { Buffer } from 'node:buffer'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { WebSocketServer } from 'ws'
import { isAllowedWrite } from './server/forumWrite.mjs'
import { resolve as resolveLink } from './server/hosts.mjs'
import { register, serveMedia } from './server/media.mjs'
import { httpsAgentFor, onProxyChange, proxyInfo, setBrowserFetch, setProxy } from './server/net.mjs'
import { hasFfmpeg, sweepSaved } from './server/save.mjs'
import { install as installYtdlp, setBinDir, status as ytdlpStatus } from './server/ytdlp.mjs'

export const PORT = 7071
export const RC_PORT = 7072
const TARGET = 'discuss.eroscripts.com'

// Where TARGET really is. Only a test points it elsewhere (a local fake forum).
const LIVE_FORUM = { hostname: TARGET, port: 443, secure: true }
let forum = LIVE_FORUM
export function setForumTarget(t) {
  forum = t ?? LIVE_FORUM
}

/** A forwarded answer varies on Origin too (see handleProxy), whatever else the forum varies on. */
function keepVaryOrigin(headers) {
  if (headers.vary)
    headers.vary = `Origin, ${headers.vary}`
}

/** What a response set, as name=value pairs: a page cannot read Set-Cookie, but a write needs the forum's session cookie. */
function setCookiePairs(headers) {
  return (headers['set-cookie'] ?? []).map(c => c.split(';')[0]).join('; ')
}

function makeRequest(hostname, path, reqHeaders, res, depth = 0, method = 'GET', body, exposeCookies = false) {
  if (depth > 8) {
    if (!res.headersSent) { res.writeHead(508); res.end('Too many redirects') }
    return
  }

  const to = hostname === TARGET ? forum : { hostname, port: 443, secure: true }
  const options = {
    hostname: to.hostname,
    port: to.port,
    path,
    method,
    agent: to.secure ? httpsAgentFor(hostname) : undefined,
    headers: {
      'Accept': '*/*',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }),
      ...reqHeaders,
    },
  }

  const proxyReq = (to.secure ? https : http).request(options, (proxyRes) => {
    const status = proxyRes.statusCode

    // A write is never replayed at another address: the caller sees the redirect.
    if (method === 'GET' && [301, 302, 307, 308].includes(status) && proxyRes.headers.location) {
      proxyRes.resume() // drain redirect body
      try {
        const loc = new URL(proxyRes.headers.location)
        // Strip auth headers when crossing to a different host, but keep Range
        const range = reqHeaders.Range ?? reqHeaders.range
        const nextHeaders = loc.hostname !== hostname
          ? { 'Accept': '*/*', 'User-Agent': options.headers['User-Agent'], ...(range ? { Range: range } : {}) }
          : reqHeaders
        makeRequest(loc.hostname, loc.pathname + loc.search, nextHeaders, res, depth + 1, 'GET', undefined, exposeCookies)
      }
      catch {
        makeRequest(hostname, proxyRes.headers.location, reqHeaders, res, depth + 1, 'GET', undefined, exposeCookies)
      }
      return
    }

    if (res.headersSent) { proxyRes.resume(); return }

    const skip = new Set(['access-control-allow-origin', 'x-frame-options', 'content-security-policy'])
    const exposed = 'Content-Length, Content-Range, Accept-Ranges, Retry-After'
    const fwd = { 'Access-Control-Expose-Headers': exposeCookies ? `${exposed}, X-ES-Set-Cookie` : exposed }
    for (const [k, v] of Object.entries(proxyRes.headers)) {
      if (!skip.has(k.toLowerCase()))
        fwd[k] = v
    }
    keepVaryOrigin(fwd)
    // The session cookies go to the app itself, not to a program or element that sends no Origin.
    if (exposeCookies && hostname === TARGET && proxyRes.headers['set-cookie'])
      fwd['X-ES-Set-Cookie'] = setCookiePairs(proxyRes.headers)
    res.writeHead(status, fwd)
    proxyRes.pipe(res)
  })

  proxyReq.on('error', (err) => {
    console.error('[ES Proxy] Error:', err.message)
    if (!res.headersSent) { res.writeHead(502); res.end(JSON.stringify({ error: err.message })) }
  })
  proxyReq.end(body)
}

// The proxy is for the app alone (served from localhost): from a browser, no
// other page may use any route. The stream endpoints and writes also want the
// Origin to be there.
// A <video> element sends no Origin at all, which is fine for /media.
const APP_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/
// The names the proxy answers to.
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i

/** Whether a request comes from a page elsewhere: nothing is done or forwarded for one. */
function fromElsewhere(req) {
  const { host, origin, referer } = req.headers
  if (host && !LOOPBACK_HOST.test(host))
    return true
  if (origin !== undefined)
    return !APP_ORIGIN.test(origin)
  // No Origin: a program, a typed address, an element or a navigation. For the
  // last two a browser says whether another site asked. The app opened as
  // 127.0.0.1 is "cross-site" to localhost too; its Referer tells it apart.
  if (req.headers['sec-fetch-site'] !== 'cross-site' || req.url.startsWith('/media/'))
    return false
  return !(URL.canParse(referer) && APP_ORIGIN.test(new URL(referer).origin))
}

function sendJson(res, status, body) {
  if (!res.headersSent)
    res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function readBody(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let body = ''
    let size = 0
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      if (size > limit)
        return
      size += Buffer.byteLength(chunk)
      body += chunk
      if (size > limit) {
        // Keep the connection open (and drained) so the caller can still be answered.
        req.resume()
        reject(new Error('Body too large'))
      }
    })
    req.on('end', () => resolve(body))
    req.on('error', reject)
  })
}

/** /resolve, /media, /ytdlp and /config. Returns true when it handled the request. */
async function handleStreams(req, res) {
  const url = new URL(req.url, 'http://localhost')
  const isMedia = url.pathname.startsWith('/media/')
  if (!isMedia && !['/resolve', '/ytdlp/status', '/ytdlp/install', '/config', '/register'].includes(url.pathname))
    return false
  // A foreign Origin was refused in handleProxy; these want one, /media aside.
  if (!req.headers.origin && !isMedia) {
    sendJson(res, 403, { error: 'Only playhound itself may use this' })
    return true
  }
  if (isMedia)
    return serveMedia(req, res)

  try {
    if (url.pathname === '/config') {
      // The proxy from Settings → Network. GET reports, POST sets.
      if (req.method === 'POST') {
        const body = JSON.parse(await readBody(req) || '{}')
        try {
          sendJson(res, 200, setProxy(body.proxy ?? ''))
        }
        catch (err) {
          sendJson(res, 400, { error: err.message, ...proxyInfo() })
        }
      }
      else {
        sendJson(res, 200, proxyInfo())
      }
    }
    else if (url.pathname === '/register') {
      // A stream that needs headers (a video a plugin adds to the library):
      // played through here, so the <video> needn't send them.
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'POST only' })
      }
      else {
        const body = JSON.parse(await readBody(req) || '{}')
        const target = new URL(String(body.url ?? ''))
        if (target.protocol !== 'http:' && target.protocol !== 'https:')
          throw new Error('Only http(s) streams can be played through here')
        const headers = {}
        for (const [k, v] of Object.entries(body.headers ?? {})) {
          if (/^[\w-]+$/.test(k) && typeof v === 'string')
            headers[k] = v
        }
        const key = register({ type: body.kind === 'hls' ? 'hls' : 'http', url: target.href, headers, name: path.basename(target.pathname) || 'x.mp4' })
        sendJson(res, 200, { url: `http://localhost:${PORT}/media/${key}` })
      }
    }
    else if (url.pathname === '/ytdlp/status') {
      sendJson(res, 200, await ytdlpStatus())
    }
    else if (url.pathname === '/ytdlp/install') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'POST only' })
      }
      else {
        await installYtdlp()
        sendJson(res, 200, await ytdlpStatus())
      }
    }
    else {
      // /resolve?url=…: swap each source's target for a /media URL on this proxy.
      const out = await resolveLink(url.searchParams.get('url') ?? '')
      // HLS is saved by packaging it (server/save.mjs), where there is an ffmpeg.
      const canSave = out.items.some(i => i.sources.some(s => s.kind === 'hls')) && await hasFfmpeg()
      for (const item of out.items) {
        item.sources = item.sources.map(({ target, ...src }) => {
          const address = `http://localhost:${PORT}/media/${register(target)}`
          return { ...src, url: address, ...(canSave && src.kind === 'hls' ? { save: `${address}/save` } : {}) }
        })
      }
      sendJson(res, 200, out)
    }
  }
  catch (err) {
    sendJson(res, err?.code === 'needs-ytdlp' ? 424 : 502, { error: err?.message ?? 'Could not resolve', code: err?.code ?? null })
  }
  return true
}

export function handleProxy(req, res) {
  res.setHeader('Vary', 'Origin')
  // Nothing served here is a page of the app: opened as one, it gets no scripts and no origin.
  res.setHeader('Content-Security-Policy', 'sandbox')
  if (fromElsewhere(req)) {
    sendJson(res, 403, { error: 'Only playhound itself may use this' })
    return
  }
  // Never a wildcard: only the app's own origin may read an answer.
  if (req.headers.origin)
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type, X-ES-Cookie, X-CSRF-Token, X-Requested-With, Range')

  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }

  handleStreams(req, res).then((handled) => {
    if (!handled)
      handleEroScripts(req, res)
  }, (err) => {
    console.error('[ES Proxy] Stream error:', err?.message)
    if (!res.headersSent) { res.writeHead(500); res.end() }
  })
}

// The desktop app's own forum session (see desktop/main.mjs): a Chromium
// fetch that keeps its cookies, so Discourse's token rotation is handled the
// way a browser handles it. Null when running from source.
let esFetch = null
export function setForumFetch(fn) {
  esFetch = fn
}

/**
 * Fetch a forum path through the app's session and stream it back. The body
 * arrives decompressed, so the encoding and length headers are dropped.
 */
/** How long the forum gets to start answering before the request is given up. */
const FORUM_ANSWER_MS = 30_000

async function viaSession(path, reqHeaders, res, { method = 'GET', body, extra = {} } = {}) {
  // Chromium keeps at most six connections to the forum. A request whose
  // caller left (a closed post, a superseded search), or that the forum never
  // answers, would hold one for good, and enough of them stall everything
  // after: cancel it when the caller goes, and give up on a silent forum.
  const abort = new AbortController()
  res.on('close', () => abort.abort())
  const timer = setTimeout(() => abort.abort(new Error('EroScripts took too long to answer')), FORUM_ANSWER_MS)
  try {
    const headers = {
      'Accept': reqHeaders.accept ?? '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Referer': 'https://discuss.eroscripts.com/',
    }
    if (reqHeaders.range)
      headers.Range = reqHeaders.range
    // A write's redirect is the answer, not something to replay.
    const upstream = await esFetch(`https://${TARGET}${path}`, { method, body, headers: { ...headers, ...extra }, redirect: method === 'GET' ? 'follow' : 'manual', signal: abort.signal })
    clearTimeout(timer)
    const skip = new Set(['access-control-allow-origin', 'x-frame-options', 'content-security-policy', 'set-cookie', 'content-encoding', 'content-length', 'transfer-encoding'])
    const fwd = { 'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Retry-After' }
    for (const [k, v] of upstream.headers) {
      if (!skip.has(k.toLowerCase()))
        fwd[k] = v
    }
    keepVaryOrigin(fwd)
    res.writeHead(upstream.status, fwd)
    if (!upstream.body)
      return res.end()
    Readable.fromWeb(upstream.body).on('error', () => res.destroy()).pipe(res)
  }
  catch (err) {
    console.error('[ES Proxy] Session fetch failed:', err?.message)
    if (!res.headersSent) {
      res.writeHead(502)
      res.end(JSON.stringify({ error: err?.message ?? 'Could not reach EroScripts' }))
    }
  }
}

/** The headers the forum sees from the proxy: its own origin, plus the pasted cookie if any. */
function forumHeaders(userCookie) {
  return {
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': 'https://discuss.eroscripts.com/',
    'Origin': 'https://discuss.eroscripts.com',
    'Host': TARGET,
    ...(userCookie ? { Cookie: userCookie } : {}),
  }
}

/** The request headers a write carries on to the forum, as the forum spells them. */
const WRITE_HEADERS = { 'content-type': 'Content-Type', 'x-csrf-token': 'X-CSRF-Token', 'x-requested-with': 'X-Requested-With' }

/**
 * A like or a bookmark. Any other write is refused, and so is any caller that
 * does not say it is the app: the proxy holds the user's session.
 */
async function handleWrite(req, res, userCookie) {
  if (!APP_ORIGIN.test(req.headers.origin ?? '')) {
    sendJson(res, 403, { error: 'Only playhound itself may write to the forum' })
    return
  }
  if (!isAllowedWrite(req.method, req.url)) {
    sendJson(res, 403, { error: 'playhound does not make this write' })
    return
  }
  let body
  try {
    body = await readBody(req)
  }
  catch {
    sendJson(res, 413, { error: 'Body too large' })
    return
  }
  const extra = {}
  for (const [k, name] of Object.entries(WRITE_HEADERS)) {
    if (req.headers[k])
      extra[name] = req.headers[k]
  }
  if (!userCookie && esFetch)
    await viaSession(req.url, req.headers, res, { method: req.method, body, extra })
  else
    makeRequest(TARGET, req.url, { ...forumHeaders(userCookie), ...extra }, res, 0, req.method, body, true)
}

function handleEroScripts(req, res) {
  const userCookie = req.headers['x-es-cookie'] ?? ''

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    handleWrite(req, res, userCookie).catch((err) => {
      console.error('[ES Proxy] Write error:', err?.message)
      if (!res.headersSent) { res.writeHead(500); res.end() }
    })
    return
  }

  // ── Pixeldrain resolve: /pd-resolve/:fileId — returns {url} JSON ─────────
  const pdResolve = req.url.match(/^\/pd-resolve\/([A-Za-z0-9]+)/)
  if (pdResolve) {
    const fileId = pdResolve[1]
    // Follow redirect chain and return final URL as JSON — video element hits CDN directly
    function followRedirect(hostname, path, depth) {
      if (depth > 8) { res.writeHead(508); res.end(JSON.stringify({ error: 'Too many redirects' })); return }
      const options = {
        hostname,
        port: 443,
        path,
        method: 'HEAD',
        agent: httpsAgentFor(hostname),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Referer': 'https://pixeldrain.com/',
        },
      }
      const r = https.request(options, (pr) => {
        pr.resume()
        if ([301, 302, 307, 308].includes(pr.statusCode) && pr.headers.location) {
          try {
            const loc = new URL(pr.headers.location)
            followRedirect(loc.hostname, loc.pathname + loc.search, depth + 1)
          }
          catch { followRedirect(hostname, pr.headers.location, depth + 1) }
        }
        else {
          const finalUrl = `https://${hostname}${path}`
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ url: finalUrl, contentType: pr.headers['content-type'] }))
        }
      })
      r.on('error', (err) => { res.writeHead(502); res.end(JSON.stringify({ error: err.message })) })
      r.end()
    }
    followRedirect('pixeldrain.com', `/api/file/${fileId}`, 0)
    return
  }

  // ── Pixeldrain stream: /pd-stream/:fileId — for video element (no ?download) ─
  const pdStream = req.url.match(/^\/pd-stream\/([A-Za-z0-9]+)/)
  if (pdStream) {
    const fileId = pdStream[1]
    const headers = {
      'Host': 'pixeldrain.com',
      'Origin': 'https://pixeldrain.com',
      'Referer': 'https://pixeldrain.com/',
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Sec-Fetch-Dest': 'video',
      'Sec-Fetch-Mode': 'no-cors',
      'Sec-Fetch-Site': 'same-origin',
      ...(req.headers.range ? { Range: req.headers.range } : {}),
    }
    makeRequest('pixeldrain.com', `/api/file/${fileId}`, headers, res)
    return
  }

  // ── Pixeldrain download: /pd/:fileId — for script downloads (?download + close) ─
  const pdMatch = req.url.match(/^\/pd\/([A-Za-z0-9]+)/)
  if (pdMatch) {
    const fileId = pdMatch[1]
    const headers = {
      'Host': 'pixeldrain.com',
      'Origin': 'https://pixeldrain.com',
      'Referer': 'https://pixeldrain.com/',
      'Accept': '*/*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Connection': 'close',
      'Sec-Fetch-Dest': 'empty',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Site': 'same-origin',
      ...(req.headers.range ? { Range: req.headers.range } : {}),
    }
    makeRequest('pixeldrain.com', `/api/file/${fileId}?download`, headers, res)
    return
  }

  // ── EroScripts proxy: everything else ─────────────────────────────────────
  // No pasted cookie and the desktop app's own session available: use it.
  if (!userCookie && esFetch) {
    void viaSession(req.url, req.headers, res)
    return
  }
  makeRequest(TARGET, req.url, forumHeaders(userCookie), res, 0, 'GET', undefined, APP_ORIGIN.test(req.headers.origin ?? ''))
}

// ── Remote-control relay ─────────────────────────────────────────────────────
//
// Dumb room-based broadcast: whatever a client sends is forwarded to the other
// members of its room. Rooms are named by a random id the desktop generates and
// shows, so nothing secret has to reach this process out of band, and guessing a
// room is the only way in from the LAN.

function createRelay() {
  const rooms = new Map() // room -> Set<ws>

  const rcServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end('playhound remote relay')
  })

  const wss = new WebSocketServer({ server: rcServer, path: '/rc' })
  // ws re-emits the http server's errors; listen() below reports a busy port,
  // and without a listener here the same error would also crash the process.
  wss.on('error', () => {})

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost')
    const room = url.searchParams.get('room')
    const role = url.searchParams.get('role') === 'remote' ? 'remote' : 'host'

    if (!room || room.length < 6) {
      ws.close(1008, 'room required')
      return
    }

    if (!rooms.has(room))
      rooms.set(room, new Set())
    const peers = rooms.get(room)
    ws.__room = room
    ws.__role = role
    peers.add(ws)

    // Tell both sides who else is present, so the UI can show a real status.
    const announce = () => {
      const counts = { hosts: 0, remotes: 0 }
      for (const p of peers) {
        if (p.__role === 'host')
          counts.hosts++
        else counts.remotes++
      }
      const msg = JSON.stringify({ type: 'peers', ...counts })
      for (const p of peers) {
        if (p.readyState === 1)
          p.send(msg)
      }
    }
    announce()

    ws.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString()
      for (const p of peers) {
        if (p !== ws && p.readyState === 1)
          p.send(text)
      }
    })

    ws.on('close', () => {
      peers.delete(ws)
      if (peers.size === 0)
        rooms.delete(room)
      else announce()
    })
  })
  return { server: rcServer, wss }
}

function lanAddresses() {
  const out = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal)
        out.push(ni.address)
    }
  }
  return out
}

/**
 * Listen, but treat a busy port as "someone else already serves this" rather
 * than crashing: a second playhound, or `pnpm dev:proxy` left running next to
 * the desktop app, is the usual cause and both serve the same thing.
 */
function listen(server, port, host, name, log) {
  return new Promise((resolve) => {
    function onListening() {
      server.off('error', onError)
      resolve(true)
    }
    function onError(err) {
      server.off('listening', onListening)
      if (err.code === 'EADDRINUSE')
        log.warn(`[${name}] port ${port} is already in use; leaving it to whatever holds it`)
      else
        log.error(`[${name}] could not listen on ${port}:`, err.message)
      resolve(false)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })
}

/**
 * Start the EroScripts proxy and the remote relay.
 *
 * `ready` resolves once both have either bound or given up; `close()` stops
 * whichever did bind, dropping any connected phones.
 */
export function startProxy({ log = console, binDir, browserFetch, onProxy, forumFetch } = {}) {
  sweepSaved()
  if (forumFetch)
    esFetch = forumFetch
  if (binDir)
    setBinDir(binDir)
  if (browserFetch)
    setBrowserFetch(browserFetch)
  if (onProxy)
    onProxyChange(onProxy)
  const proxy = http.createServer(handleProxy)
  const relay = createRelay()

  // The EroScripts proxy forwards the user's session cookie, so it stays bound to
  // loopback. The remote-control relay is a separate server on its own port,
  // because that one genuinely has to be reachable from a phone on the LAN.
  const ready = Promise.all([
    listen(proxy, PORT, '127.0.0.1', 'ES Proxy', log).then((ok) => {
      if (ok) {
        log.log(`[ES Proxy] Running at http://localhost:${PORT}`)
        log.log(`[ES Proxy] EroScripts → https://${TARGET}`)
        log.log(`[ES Proxy] Pixeldrain → /pd/:id · streams → /resolve?url=…`)
      }
      return ok
    }),
    listen(relay.server, RC_PORT, '0.0.0.0', 'Remote', log).then((ok) => {
      if (ok) {
        log.log(`[Remote] Relay on ws://0.0.0.0:${RC_PORT}/rc`)
        for (const ip of lanAddresses())
          log.log(`[Remote]   reachable at ws://${ip}:${RC_PORT}/rc`)
        log.log('[Remote] Open the Remote panel on the desktop for the phone URL.')
      }
      return ok
    }),
  ]).then(([proxyUp, relayUp]) => ({ proxy: proxyUp, relay: relayUp }))

  function close() {
    for (const client of relay.wss.clients)
      client.terminate()
    relay.wss.close()
    relay.server.close()
    proxy.close()
  }

  return { ready, close }
}

// Run directly (`node es-proxy.mjs`): start straight away. Imported — by the
// desktop main process — the caller decides when.
const runDirectly = !process.versions.electron
  && !!process.argv[1]
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (runDirectly)
  startProxy()
