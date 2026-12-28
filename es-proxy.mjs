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
import { onDnsChange } from './server/dns.mjs'
import { createDownloads, DownloadInputError } from './server/downloads.mjs'
import { isAllowedWrite } from './server/forumWrite.mjs'
import { resolve as resolveLink } from './server/hosts.mjs'
import { install as installIntiface, status as intifaceStatus, setBinDir as setIntifaceBinDir, start as startIntiface, stop as stopIntiface } from './server/intiface.mjs'
import { register, serveMedia, targetHash } from './server/media.mjs'
import { directHttpsAgent, httpsAgentFor, netFetch, onProxyChange, proxyAuthHeader, proxyInfo, setBrowserFetch, setProxy, tunnelAgentFor } from './server/net.mjs'
import { toProfiles } from './server/profiles.mjs'
import { attemptsText } from './server/routeChain.mjs'
import { chainFor, fullState, installSingbox, installXray, onRoutesChange, PROVIDERS, providersSummary, routeLabel, routesSummary, runTests, setEnginesBinDir, setRouteSettings, speedLimits, stopEngines } from './server/routes.mjs'
import { hasFfmpeg, sweepSaved } from './server/save.mjs'
import { fetchSubscription, parseProfileInput } from './server/singboxLinks.mjs'
import { checkTools, setToolInstallers, startToolChecks, stopToolChecks, toolsState, updateTool } from './server/tools.mjs'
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

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36'

/** How long a host gets to start answering a request the proxy forwards (the forum's ways have their own, routeChain.mjs). */
const ANSWER_MS = 30_000

/**
 * One request of the proxy's own, following a GET's redirects, resolving with
 * the answer once its headers are in: the caller decides what to do with it.
 * `proxy`: undefined for the general way (Settings → Network, else
 * HTTPS_PROXY), null for straight there, or a proxy address (one of the
 * routes, routes.mjs). `signal` stops it at any point, its body included.
 */
function upstream(hostname, path, reqHeaders, { method = 'GET', body, proxy, signal, depth = 0 } = {}) {
  return new Promise((resolve, reject) => {
    if (depth > 8)
      return reject(Object.assign(new Error('Too many redirects'), { status: 508 }))
    const to = hostname === TARGET ? forum : { hostname, port: 443, secure: true }
    const headers = {
      'Accept': '*/*',
      'User-Agent': BROWSER_UA,
      ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(body) }),
      ...reqHeaders,
    }
    let options
    if (to.secure) {
      options = { hostname: to.hostname, port: to.port, path, agent: proxy === undefined ? httpsAgentFor(hostname) : proxy ? tunnelAgentFor(proxy) : directHttpsAgent }
    }
    else if (proxy) {
      // A plain-http host through a proxy: the whole address goes to the
      // proxy. Only a test's stand-in forum is plain http.
      const p = new URL(proxy)
      options = { hostname: p.hostname, port: Number(p.port) || 80, path: `http://${to.hostname}:${to.port}${path}` }
      Object.assign(headers, proxyAuthHeader(proxy))
    }
    else {
      options = { hostname: to.hostname, port: to.port, path }
    }
    let req
    try {
      req = (to.secure ? https : http).request({ ...options, method, headers, signal }, (answer) => {
        const status = answer.statusCode
        // A write is never replayed at another address: the caller sees the redirect.
        if (method === 'GET' && [301, 302, 307, 308].includes(status) && answer.headers.location) {
          answer.resume() // drain the redirect's body
          const next = { method, proxy, signal, depth: depth + 1 }
          try {
            const loc = new URL(answer.headers.location)
            // Strip auth headers when crossing to a different host, but keep Range
            const range = reqHeaders.Range ?? reqHeaders.range
            const nextHeaders = loc.hostname !== hostname
              ? { 'Accept': '*/*', 'User-Agent': headers['User-Agent'], ...(range ? { Range: range } : {}) }
              : reqHeaders
            resolve(upstream(loc.hostname, loc.pathname + loc.search, nextHeaders, next))
          }
          catch {
            resolve(upstream(hostname, answer.headers.location, reqHeaders, next))
          }
          return
        }
        resolve(answer)
      })
    }
    catch (err) {
      return reject(err)
    }
    req.on('error', reject)
    req.end(body)
  })
}

/** Send an upstream answer on to the app, with the headers it may read. */
function sendUpstream(res, answer, { hostname, exposeCookies = false, route = null } = {}) {
  if (res.headersSent || res.destroyed) {
    answer.destroy?.()
    return
  }
  const skip = new Set(['access-control-allow-origin', 'x-frame-options', 'content-security-policy'])
  const exposed = `Content-Length, Content-Range, Accept-Ranges, Retry-After${route ? ', X-ES-Route' : ''}`
  const fwd = { 'Access-Control-Expose-Headers': exposeCookies ? `${exposed}, X-ES-Set-Cookie` : exposed }
  for (const [k, v] of Object.entries(answer.headers)) {
    if (!skip.has(k.toLowerCase()))
      fwd[k] = v
  }
  keepVaryOrigin(fwd)
  // The session cookies go to the app itself, not to a program or element that sends no Origin.
  if (exposeCookies && hostname === TARGET && answer.headers['set-cookie'])
    fwd['X-ES-Set-Cookie'] = setCookiePairs(answer.headers)
  if (route)
    fwd['X-ES-Route'] = route
  res.writeHead(answer.statusCode, fwd)
  answer.on?.('error', () => res.destroy())
  answer.pipe(res)
}

/**
 * Forward a request (Pixeldrain's routes) and stream the answer back. A host
 * that has not started answering after ANSWER_MS is given up on, and the
 * request upstream is stopped as soon as the app stops listening.
 */
function makeRequest(hostname, path, reqHeaders, res) {
  const stop = new AbortController()
  let timedOut = false
  res.on('close', () => stop.abort())
  const timer = setTimeout(() => {
    timedOut = true
    stop.abort()
  }, ANSWER_MS)
  upstream(hostname, path, reqHeaders, { signal: stop.signal }).then((answer) => {
    clearTimeout(timer)
    sendUpstream(res, answer, { hostname })
  }, (err) => {
    clearTimeout(timer)
    if (res.destroyed || res.headersSent)
      return
    const message = timedOut ? `${hostname} took too long to answer` : err.message
    console.error('[ES Proxy] Error:', message)
    res.writeHead(err.status ?? 502)
    res.end(JSON.stringify({ error: message }))
  })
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
  const isRoutes = url.pathname === '/routes' || url.pathname.startsWith('/routes/')
  const isDownloads = url.pathname === '/downloads' || url.pathname.startsWith('/downloads/')
  const isIntiface = url.pathname === '/intiface' || url.pathname.startsWith('/intiface/')
  const isUpdates = url.pathname === '/updates' || url.pathname.startsWith('/updates/')
  if (!isMedia && !isRoutes && !isDownloads && !isIntiface && !isUpdates && !['/resolve', '/ytdlp/status', '/ytdlp/install', '/config', '/register'].includes(url.pathname))
    return false
  // A foreign Origin was refused in handleProxy; these want one, /media aside.
  if (!req.headers.origin && !isMedia) {
    sendJson(res, 403, { error: 'Only playhound itself may use this' })
    return true
  }
  if (isMedia)
    return serveMedia(req, res)
  if (isDownloads) {
    await handleDownloads(req, res, url)
    return true
  }
  if (isIntiface) {
    await handleIntiface(req, res, url)
    return true
  }
  if (isUpdates) {
    await handleUpdates(req, res, url)
    return true
  }

  try {
    if (isRoutes) {
      await handleRoutes(req, res, url)
    }
    else if (url.pathname === '/config') {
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
        const key = register({ type: body.kind === 'hls' ? 'hls' : 'http', url: target.href, headers, name: path.basename(target.pathname) || 'x.mp4', provider: 'plugin' })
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
      // Each source keeps its provider, so its video goes the way that provider goes (routes.mjs).
      const provider = PROVIDERS.some(p => p.id === out.host) ? out.host : 'ytdlp'
      for (const item of out.items) {
        item.sources = item.sources.map(({ target, ...src }) => {
          const address = `http://localhost:${PORT}/media/${register({ provider, ...target })}`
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

// ─── Downloads in the backend (server/downloads.mjs) ─────────────────────────

/** Started with the proxy (startProxy): null where it was not, and the app downloads in the page. */
let downloads = null

/**
 * The same video from its link again, with a fresh /media key: the item by its
 * title, the source by its label and height. For a download whose address
 * expired (keys last a few hours, and are gone after a restart).
 */
/**
 * One look-up of a link for the downloads asking at the same time, kept a
 * minute: after a restart every download from one MEGA folder asks for it,
 * and MEGA turns a burst of folder reads down.
 */
const recentLookups = new Map()
function resolveShared(url) {
  const now = Date.now()
  for (const [u, e] of recentLookups) {
    if (now - e.at > 60_000)
      recentLookups.delete(u)
  }
  const hit = recentLookups.get(url)
  if (hit)
    return hit.promise
  const promise = resolveLink(url)
  recentLookups.set(url, { at: now, promise })
  // A failed look-up is not kept: the next one asks again.
  promise.catch(() => recentLookups.delete(url))
  return promise
}

/**
 * The item of a resolved link a download is of, or null when it is not there any more. By its title; where several
 * in a folder have that one (each subfolder's "video.mp4"), the one at its place, and none when that is another.
 */
export function sameItem(items, link) {
  const at = items[link.item ?? 0]
  if (!link.itemTitle)
    return at ?? items[0] ?? null
  if (at?.title === link.itemTitle)
    return at
  const named = items.filter(i => i.title === link.itemTitle)
  if (named.length)
    return named.length === 1 ? named[0] : null
  // A link of one video is that video, whatever it is called now.
  return items.length === 1 ? items[0] : null
}

async function freshMediaKey(link) {
  const out = await resolveShared(link.url)
  const provider = PROVIDERS.some(p => p.id === out.host) ? out.host : 'ytdlp'
  const item = sameItem(out.items, link)
  const src = item?.sources.find(s => s.label === link.sourceLabel && (link.height == null || s.height === link.height)) ?? item?.sources[0]
  return src ? { key: register({ provider, ...src.target }) } : null
}

const DOWNLOAD_ACTIONS = new Set(['pause', 'resume', 'restart', 'cancel', 'ack'])

/**
 * Videos downloaded by the backend, straight to disk (the Downloads page):
 *
 *   GET    /downloads              { jobs, prefs }
 *   POST   /downloads              a new one: { key, dir, name, size?, hls?, link?, files?, meta? } → it
 *   PUT    /downloads/prefs        { threads, maxActive, speedLimit, route, chunkSize, paused… } → { prefs }
 *   GET    /downloads/<id>         one
 *   POST   /downloads/<id>/pause | resume | restart | cancel | ack
 *   PUT    /downloads/<id>/route   { route: 'auto' | 'all' | 'via:<id>' | null } its own route, moved to now
 *   POST   /downloads/<id>/move    { to } its place in the queue, 0 first (a waiting one)
 *   DELETE /downloads/<id>         off the list (an unfinished one's files go)
 */
async function handleDownloads(req, res, url) {
  if (!downloads)
    return sendJson(res, 503, { error: 'Downloads in the background are not running here' })
  const [, id, action, extra] = url.pathname.split('/').filter(Boolean)
  try {
    if (!id) {
      if (req.method === 'GET')
        return sendJson(res, 200, downloads.list())
      if (req.method === 'POST')
        return sendJson(res, 200, await downloads.add(JSON.parse(await readBody(req, 256 * 1024) || '{}')))
      return sendJson(res, 405, { error: 'GET or POST' })
    }
    if (id === 'prefs' && !action) {
      if (req.method !== 'PUT' && req.method !== 'POST')
        return sendJson(res, 405, { error: 'PUT only' })
      return sendJson(res, 200, { prefs: downloads.setPrefs(JSON.parse(await readBody(req) || '{}')) })
    }
    if (!action && req.method === 'GET')
      return sendJson(res, 200, downloads.get(id))
    if (!action && req.method === 'DELETE')
      return sendJson(res, 200, await downloads.dismiss(id))
    if (action === 'move' && !extra && req.method === 'POST')
      return sendJson(res, 200, downloads.move(id, JSON.parse(await readBody(req) || '{}').to))
    if (action === 'route' && !extra && (req.method === 'PUT' || req.method === 'POST'))
      return sendJson(res, 200, downloads.setRoute(id, JSON.parse(await readBody(req) || '{}').route ?? null))
    if (action && !extra && req.method === 'POST' && DOWNLOAD_ACTIONS.has(action))
      return sendJson(res, 200, await downloads[action](id))
    return sendJson(res, 404, { error: 'No such download action' })
  }
  catch (err) {
    if (err instanceof DownloadInputError)
      return sendJson(res, err.status ?? 400, { error: err.message, ...(err.existing ? { duplicate: true, job: downloads.get(err.existing.id) } : {}) })
    if (err instanceof SyntaxError)
      return sendJson(res, 400, { error: 'That is not JSON' })
    return sendJson(res, 500, { error: err?.message ?? 'The download could not be changed' })
  }
}

/**
 * The routes (routes.mjs), for Settings → Network and the Downloads page:
 *
 *   GET  /routes             the live ways and how they did: { routes }
 *   GET  /routes/providers   the way each provider uses: { providers }
 *   GET  /routes/state       everything Settings shows
 *   POST /routes/config      the settings from the app (the ways, DNS)
 *   POST /routes/test        a speed test of every way, or { route } one
 *   POST /routes/parse       read pasted profiles ({ text }), fetching a subscription address
 *   POST /routes/singbox/install   get sing-box (on the user's say-so)
 *   POST /routes/xray/install      get Xray-core, for what only it runs (XHTTP…)
 */
async function handleRoutes(req, res, url) {
  const post = req.method === 'POST'
  const body = post ? JSON.parse(await readBody(req, 512 * 1024) || '{}') : {}
  switch (url.pathname) {
    case '/routes':
      return sendJson(res, 200, routesSummary())
    case '/routes/providers':
      return sendJson(res, 200, providersSummary())
    case '/routes/state':
      return sendJson(res, 200, await fullState())
  }
  if (!post)
    return sendJson(res, 405, { error: 'POST only' })
  switch (url.pathname) {
    case '/routes/config':
      try {
        return sendJson(res, 200, await setRouteSettings(body))
      }
      catch (err) {
        return sendJson(res, 400, { error: err.message, ...(await fullState()) })
      }
    case '/routes/test':
      await runTests({ route: typeof body.route === 'string' ? body.route : null })
      return sendJson(res, 200, await fullState())
    case '/routes/parse':
      return sendJson(res, 200, await parseProfiles(String(body.text ?? '')))
    case '/routes/singbox/install':
      try {
        await installSingbox()
        return sendJson(res, 200, await fullState())
      }
      catch (err) {
        return sendJson(res, 502, { error: err?.message ?? 'Could not get sing-box', ...(await fullState()) })
      }
    case '/routes/xray/install':
      try {
        await installXray()
        return sendJson(res, 200, await fullState())
      }
      catch (err) {
        return sendJson(res, 502, { error: err?.message ?? 'Could not get Xray', ...(await fullState()) })
      }
  }
  return sendJson(res, 404, { error: 'No such route setting' })
}

/**
 * playhound's own Intiface Engine (server/intiface.mjs), for Device → Intiface → Built in:
 *
 *   GET  /intiface           whether it's there, running, and where: status
 *   POST /intiface/install   download it (or a newer one)
 *   POST /intiface/start     start it with { bluetooth, serial, …, install } (install: download it first if missing)
 *   POST /intiface/stop      stop it, letting go of the toys
 */
/**
 * The programs playhound keeps beside itself and their updates (tools.mjs),
 * for the update icon beside Settings and Settings → Updates:
 *
 *   GET  /updates               each one: there, which version, the newest, an update?
 *   POST /updates/check         ask GitHub for the newest versions now
 *   POST /updates/<id>/install  get or update that one (singbox, xray, intiface, ytdlp)
 */
async function handleUpdates(req, res, url) {
  const [, id, action] = url.pathname.split('/').filter(Boolean)
  try {
    if (!id && req.method === 'GET')
      return sendJson(res, 200, await toolsState())
    if (req.method !== 'POST')
      return sendJson(res, 405, { error: 'POST only' })
    if (id === 'check' && !action) {
      await checkTools()
      return sendJson(res, 200, await toolsState())
    }
    if (id && action === 'install') {
      await updateTool(id)
      return sendJson(res, 200, await toolsState())
    }
    return sendJson(res, 404, { error: 'No such update request' })
  }
  catch (err) {
    return sendJson(res, err?.code === 'no-tool' ? 404 : 502, { error: err?.message ?? 'The update failed', ...(await toolsState().catch(() => ({}))) })
  }
}

async function handleIntiface(req, res, url) {
  try {
    if (url.pathname === '/intiface')
      return sendJson(res, 200, await intifaceStatus())
    if (req.method !== 'POST')
      return sendJson(res, 405, { error: 'POST only' })
    const body = JSON.parse(await readBody(req, 16 * 1024) || '{}')
    switch (url.pathname) {
      case '/intiface/install':
        await installIntiface()
        return sendJson(res, 200, await intifaceStatus())
      case '/intiface/start':
        return sendJson(res, 200, await startIntiface(body))
      case '/intiface/stop':
        await stopIntiface()
        return sendJson(res, 200, await intifaceStatus())
    }
    return sendJson(res, 404, { error: 'No such Intiface request' })
  }
  catch (err) {
    const code = err?.code ?? null
    return sendJson(res, code === 'needs-engine' ? 424 : 502, { error: err?.message ?? 'Intiface Engine failed', code, ...(await intifaceStatus().catch(() => ({}))) })
  }
}

/**
 * Profiles from what was pasted: proxy addresses, share links, sing-box
 * JSON, or a provider's subscription address (fetched, through the ways
 * the app already has). A plain http(s) proxy becomes a profile the proxy
 * uses itself; a link only Xray-core can run (XHTTP…), an Xray profile;
 * anything else, a sing-box profile.
 */
async function parseProfiles(text) {
  const read = parseProfileInput(text)
  const profiles = [...read.profiles]
  const errors = [...read.errors]
  if (read.subscriptions?.length) {
    for (const address of read.subscriptions) {
      const got = await fetchSubscription(address, (u, init) => netFetch(u, init))
      profiles.push(...got.profiles)
      errors.push(...got.errors)
    }
  }
  return { profiles: toProfiles({ profiles }), errors }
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
 * A forum path through the app's session, one way (`level`: a route,
 * routes.mjs; null for the session's own, the general way). Resolves with
 * the answer once it has started. The desktop app keeps a session per way
 * that shares the forum's cookies (desktop/main.mjs).
 */
function sessionAttempt(path, reqHeaders, { method = 'GET', body, extra = {}, level = null, signal }) {
  const headers = {
    'Accept': reqHeaders.accept ?? '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': 'https://discuss.eroscripts.com/',
  }
  if (reqHeaders.range)
    headers.Range = reqHeaders.range
  // A write's redirect is the answer, not something to replay.
  return esFetch(`https://${TARGET}${path}`, { method, body, headers: { ...headers, ...extra }, redirect: method === 'GET' ? 'follow' : 'manual', signal }, level ? { id: level.id, proxy: level.proxy } : undefined)
}

/** Send an answer of the app's session on: its body arrives decompressed, so the encoding and length headers go. */
function sendSessionAnswer(res, upstream, route) {
  if (res.headersSent || res.destroyed) {
    upstream.body?.cancel().catch(() => {})
    return
  }
  const skip = new Set(['access-control-allow-origin', 'x-frame-options', 'content-security-policy', 'set-cookie', 'content-encoding', 'content-length', 'transfer-encoding'])
  const fwd = { 'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Retry-After, X-ES-Route' }
  for (const [k, v] of upstream.headers) {
    if (!skip.has(k.toLowerCase()))
      fwd[k] = v
  }
  keepVaryOrigin(fwd)
  fwd['X-ES-Route'] = route
  res.writeHead(upstream.status, fwd)
  if (!upstream.body)
    return res.end()
  Readable.fromWeb(upstream.body).on('error', () => res.destroy()).pipe(res)
}

/**
 * A forum request, the first way that gets through (the forum's chain,
 * routes.mjs): through the app's own session when it has one and nothing was
 * pasted (Chromium keeps at most six connections to the forum, so a request
 * whose caller left is stopped), else a request of the proxy's own with the
 * pasted cookie. The answer says which way it went (X-ES-Route: direct, a
 * profile's id, or default with no profiles); when none got through, a 502
 * says why each failed: { error, attempts: [{ route, error }] }.
 */
async function toForum(req, res, { userCookie = '', method = 'GET', body, extra = {}, exposeCookies = false } = {}) {
  const caller = new AbortController()
  res.on('close', () => caller.abort())
  const session = !userCookie && esFetch
  const attempt = (level, signal) => session
    ? sessionAttempt(req.url, req.headers, { method, body, extra, level, signal })
    : upstream(TARGET, req.url, { ...forumHeaders(userCookie), ...extra }, { method, body, proxy: level ? level.proxy : undefined, signal })
  let out
  try {
    out = await chainFor('forum').run(attempt, { write: method !== 'GET' && method !== 'HEAD', signal: caller.signal })
  }
  catch (err) {
    if (caller.signal.aborted || res.destroyed)
      return
    out = { answer: null, route: null, attempts: [{ route: 'default', error: err?.message ?? 'the request failed' }] }
  }
  if (!out.answer) {
    const error = attemptsText(out.attempts, routeLabel)
    console.error('[ES Proxy] Could not reach EroScripts:', error)
    if (!res.headersSent && !res.destroyed)
      sendJson(res, 502, { error, attempts: out.attempts })
    return
  }
  if (session)
    sendSessionAnswer(res, out.answer, out.route)
  else
    sendUpstream(res, out.answer, { hostname: TARGET, exposeCookies, route: out.route })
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
  await toForum(req, res, { userCookie, method: req.method, body, extra, exposeCookies: true })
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
  // The app's own session when there is one and nothing was pasted (toForum).
  void toForum(req, res, { userCookie, exposeCookies: APP_ORIGIN.test(req.headers.origin ?? '') })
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
export function startProxy({ log = console, binDir, dataDir, browserFetch, onProxy, forumFetch, onRoutes, onDns } = {}) {
  // Downloads are kept with the app's data (desktop: beside bin/), else in ~/.playhound.
  downloads = createDownloads({
    dataDir: dataDir ?? (binDir ? path.dirname(binDir) : path.join(os.homedir(), '.playhound')),
    mediaBase: `http://127.0.0.1:${PORT}`,
    routes: () => routesSummary().routes,
    routeLabel,
    reresolve: freshMediaKey,
    hashOf: targetHash,
    log,
  })
  sweepSaved()
  if (forumFetch)
    esFetch = forumFetch
  if (binDir) {
    setBinDir(binDir)
    setIntifaceBinDir(binDir)
    // Updates from Settings → Updates: sing-box and Xray through the routes, which start their profiles again after.
    setToolInstallers({ singbox: installSingbox, xray: installXray, intiface: installIntiface, ytdlp: installYtdlp })
    startToolChecks()
    void setEnginesBinDir(binDir)
  }
  // Speed tests in the background, at most every half hour while the app is used (routes.mjs).
  speedLimits.background = true
  if (onRoutes)
    onRoutesChange(onRoutes)
  // A route added or switched on: a download waiting for a host's quota may have a way now.
  onRoutesChange(() => downloads?.routesChanged())
  if (onDns)
    onDnsChange(onDns)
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
        // What was running when playhound closed goes on, now that /media answers.
        downloads?.begin()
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
    downloads?.close()
    void stopEngines().catch(() => {})
    void stopIntiface().catch(() => {})
    stopToolChecks()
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
