/**
 * Outgoing requests for the stream resolvers.
 *
 * Everything goes through the proxy from playhound's Settings → Network, or,
 * with none set there, the HTTP(S)_PROXY / NO_PROXY of the environment: some
 * of these hosts are only reachable through one. This computer and the local
 * network (a Stash server, a headset) always go direct. A few APIs
 * sit behind Cloudflare, which turns away Node's own TLS fingerprint; for those
 * `getText` falls back to a real browser stack (Electron's `net.fetch`, handed
 * in by the desktop app) or, when running from source, the system's curl.
 */

import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'
import process from 'node:process'
import tls from 'node:tls'
import { Agent, EnvHttpProxyAgent, ProxyAgent, fetch as undiciFetch } from 'undici'
import { lookup } from './dns.mjs'

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'

// The proxy agent is still marked experimental in undici 7; its warning is
// noise in the app's console, so swallow just that one.
const emitWarning = process.emitWarning
process.emitWarning = function (warning, ...rest) {
  if (String(warning?.message ?? warning).includes('EnvHttpProxyAgent'))
    return
  return emitWarning.call(process, warning, ...rest)
}
/**
 * How every connection out behaves: HTTP/1.1, and kept open between requests,
 * so a download's connections fetch piece after piece over the same sockets
 * instead of a new TCP and TLS handshake for each. HTTP/1.1 on purpose: HTTP/2
 * would carry all of a download's connections over one, and hosts throttle
 * each connection. 30 s idle (undici's own is 4 s) outlasts a pause between
 * pieces or a route check; a server that names a shorter timeout is believed.
 */
export const KEEP_ALIVE = Object.freeze({ allowH2: false, keepAliveTimeout: 30_000, keepAliveMaxTimeout: 10 * 60_000 })

// Names are looked up the way Settings → Network says (dns.mjs): the
// system's resolver, with DNS over HTTPS when it hides a site.
const envAgent = new EnvHttpProxyAgent({ ...KEEP_ALIVE, connect: { lookup } })
/** Straight there: for this computer and the local network, which no proxy can reach anyway. */
const directAgent = new Agent(KEEP_ALIVE)
/** Straight to a site on the internet, no proxy: names through dns.mjs. */
const internetAgent = new Agent({ ...KEEP_ALIVE, connect: { lookup } })
process.emitWarning = emitWarning

// ── Which proxy ──────────────────────────────────────────────────────────────

/** From the app's settings; empty follows the environment. */
let configured = ''
let configuredAgent = null
/** The CONNECT tunnel for node:https (see httpsAgentFor), rebuilt when the proxy changes. */
let tunnel = null
let tunnelFor = ''
const listeners = new Set()

function envProxyRaw() {
  return process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy || ''
}

/** `host:port` or a URL, as an http(s) proxy URL. Throws on anything else. */
export function normaliseProxy(raw) {
  const text = String(raw ?? '').trim()
  if (!text)
    return ''
  let url
  try {
    url = new URL(text.includes('://') ? text : `http://${text}`)
  }
  catch {
    throw new Error('That is not a proxy address. Try http://127.0.0.1:8080')
  }
  if (!['http:', 'https:'].includes(url.protocol))
    throw new Error(`${url.protocol.replace(':', '').toUpperCase()} proxies are not supported; use its HTTP port`)
  if (!url.port)
    throw new Error('The proxy needs a port, like http://127.0.0.1:8080')
  return `${url.protocol}//${url.username ? `${url.username}:${url.password}@` : ''}${url.host}`
}

/** What is set, what the environment says, and which one is in use. */
export function proxyInfo() {
  const env = envProxyRaw() || null
  return { configured: configured || null, env, effective: configured || env }
}

/** Use this proxy for everything, or '' to go back to the environment's. */
export function setProxy(raw) {
  const next = normaliseProxy(raw)
  if (next === configured)
    return proxyInfo()
  configured = next
  configuredAgent?.close().catch(() => {})
  configuredAgent = next ? new ProxyAgent({ ...KEEP_ALIVE, uri: next }) : null
  tunnel = null
  for (const fn of listeners)
    fn(proxyInfo().effective)
  return proxyInfo()
}

/** Called with the effective proxy URL (or null) whenever it changes. */
export function onProxyChange(fn) {
  listeners.add(fn)
}

/**
 * This computer or the local network: localhost, 127/8, ::1, the private
 * ranges (10/8, 172.16/12, 192.168/16, fc00::/7), link-local (169.254/16,
 * fe80::/10) and .local names. A proxy out on the internet can't reach these.
 */
export function isLocalHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
  if (!h)
    return false
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local'))
    return true
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  if (h.includes(':'))
    return h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h)
  return false
}

function hostOf(url) {
  try {
    return new URL(String(url)).hostname
  }
  catch {
    return ''
  }
}

let router = null

/** The general way out: the proxy from Settings → Network, else HTTPS_PROXY, else straight there. */
function generalDispatcher() {
  return configuredAgent ?? (envProxyRaw() ? envAgent : internetAgent)
}

/**
 * fetch through the user's proxy (never for local addresses), with a browser
 * User-Agent unless one is given. With proxy profiles set up, the route
 * registry (routes.mjs) takes it instead and picks the way for the site's
 * provider (setRouter).
 */
export function netFetch(url, init = {}) {
  if (router && !isLocalHost(hostOf(url))) {
    const routed = router(String(url), init)
    if (routed)
      return routed
  }
  return generalFetch(url, init)
}

/**
 * netFetch the way it was before routes: the general way, whatever the
 * provider. `conn`: one of a download's connections (connDispatcher).
 */
export function generalFetch(url, init = {}, { conn = null } = {}) {
  return undiciFetch(url, {
    redirect: 'follow',
    ...init,
    dispatcher: isLocalHost(hostOf(url)) ? directAgent : conn ? connDispatcher(conn, null, true) : generalDispatcher(),
    headers: { 'User-Agent': UA, ...init.headers },
  })
}

/**
 * Hand netFetch to the route registry: `fn(url, init)` answers a promise of
 * the response, or null to leave it to the general way. One router at most.
 */
export function setRouter(fn) {
  router = fn
}

/** One undici agent per proxy address, kept for as long as the address is in use. */
const routeAgents = new Map()

/** The undici dispatcher for one way: null straight there (names through dns.mjs), else through that http(s) proxy. */
export function dispatcherFor(proxyUrl) {
  if (!proxyUrl)
    return internetAgent
  let agent = routeAgents.get(proxyUrl)
  if (!agent) {
    agent = new ProxyAgent({ ...KEEP_ALIVE, uri: proxyUrl })
    routeAgents.set(proxyUrl, agent)
  }
  return agent
}

/** fetch one way: `proxyUrl` null for straight there, else that proxy; never the general one. `conn`: as generalFetch. */
export function fetchThrough(proxyUrl, url, init = {}, { conn = null } = {}) {
  return undiciFetch(url, {
    redirect: 'follow',
    ...init,
    dispatcher: isLocalHost(hostOf(url)) ? directAgent : conn ? connDispatcher(conn, proxyUrl) : dispatcherFor(proxyUrl),
    headers: { 'User-Agent': UA, ...init.headers },
  })
}

// ── node:https through the same proxy ─────────────────────────────────────────
// The EroScripts and Pixeldrain routes in es-proxy.mjs stream with node:https,
// which ignores HTTP(S)_PROXY. Where the forum is only reachable through one,
// that was a timeout and a 502, so they get an agent that tunnels with CONNECT.

function activeProxy() {
  const raw = configured || envProxyRaw()
  if (!raw)
    return null
  try {
    return new URL(raw.includes('://') ? raw : `http://${raw}`)
  }
  catch {
    return null
  }
}

/** Local addresses always; then NO_PROXY: `*`, or host suffixes such as `example.com` / `.example.com`, for the environment's proxy only. */
function bypassed(hostname) {
  if (isLocalHost(hostname))
    return true
  if (configured)
    return false
  const list = (process.env.NO_PROXY || process.env.no_proxy || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  const host = hostname.toLowerCase()
  return list.some(e => e === '*' || host === e.replace(/^\./, '') || host.endsWith(e.startsWith('.') ? e : `.${e}`))
}

/** Straight there: never a proxy, the environment's included; names through dns.mjs. */
export const directHttpsAgent = new https.Agent({ keepAlive: true, lookup })

class TunnelAgent extends https.Agent {
  constructor(proxy) {
    super({ keepAlive: true })
    this.proxy = proxy
  }

  createConnection(options, done) {
    const target = `${options.host}:${options.port || 443}`
    const auth = this.proxy.username ? { 'Proxy-Authorization': `Basic ${Buffer.from(`${decodeURIComponent(this.proxy.username)}:${decodeURIComponent(this.proxy.password)}`).toString('base64')}` } : {}
    const req = http.request({
      host: this.proxy.hostname,
      port: this.proxy.port || 80,
      lookup,
      method: 'CONNECT',
      path: target,
      headers: { Host: target, ...auth },
    })
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        done(new Error(`Proxy refused ${target}: HTTP ${res.statusCode}`))
        return
      }
      done(null, tls.connect({ socket, servername: options.servername || options.host }))
    })
    req.once('error', done)
    req.end()
  }
}

/** The agent for a node:https request to `hostname`: a proxy tunnel, or straight there (names through dns.mjs). */
export function httpsAgentFor(hostname) {
  const proxy = activeProxy()
  if (!proxy || bypassed(hostname))
    return isLocalHost(hostname) ? undefined : directHttpsAgent
  if (!tunnel || tunnelFor !== proxy.href) {
    tunnel = new TunnelAgent(proxy)
    tunnelFor = proxy.href
  }
  return tunnel
}

// ── Without the name in the handshake ────────────────────────────────────────
// Some networks drop every TLS handshake that names a host they block (the
// name travels in the clear, as SNI) while the same server answers one that
// names nothing: MEGA's storage servers (*.userstorage.mega.co.nz) on the
// user's own. A handshake without SNI gets the server's default certificate,
// which is still checked against the host asked for.

/** The general way's proxy (Settings → Network, else HTTPS_PROXY), or null for straight there. */
export function generalProxyUrl() {
  const raw = configured || envProxyRaw()
  if (!raw)
    return null
  try {
    return normaliseProxy(raw)
  }
  catch {
    return null
  }
}

/** More for those handshakes: tests give their own certificate authority (`ca`). */
export const noSniOptions = {}

class NoSniAgent extends https.Agent {
  constructor(proxy) {
    super({ keepAlive: true, keepAliveMsecs: 30_000, maxSockets: Infinity })
    this.proxy = proxy ? new URL(proxy) : null
  }

  createConnection(options, done) {
    const host = options.host
    const port = Number(options.port) || 443
    const secure = socket => tls.connect({
      ...(socket ? { socket } : { host, port, lookup }),
      servername: '',
      ALPNProtocols: ['http/1.1'],
      checkServerIdentity: (_name, cert) => tls.checkServerIdentity(host, cert),
      ...noSniOptions,
    })
    if (!this.proxy)
      return secure(null)
    const p = this.proxy
    const target = `${host}:${port}`
    const auth = p.username ? { 'Proxy-Authorization': `Basic ${Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64')}` } : {}
    const req = (p.protocol === 'https:' ? https : http).request({
      host: p.hostname,
      port: p.port || (p.protocol === 'https:' ? 443 : 80),
      lookup,
      method: 'CONNECT',
      path: target,
      headers: { Host: target, ...auth },
    })
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        done(new Error(`The proxy refused ${target}: HTTP ${res.statusCode}`))
        return
      }
      done(null, secure(socket))
    })
    req.once('error', done)
    req.end()
  }
}

/** One agent per way, kept: straight there (`proxyUrl` null) or through that http(s) proxy. */
const noSniAgents = new Map()
export function noSniAgentFor(proxyUrl = null) {
  const key = proxyUrl ?? ''
  let agent = noSniAgents.get(key)
  if (!agent) {
    agent = new NoSniAgent(proxyUrl)
    noSniAgents.set(key, agent)
  }
  return agent
}

// ── The EroScripts routes (forumRoutes.mjs) ──────────────────────────────────
// Each way to the forum has its own agent, whatever the general proxy is:
// Direct goes straight there, each proxy through its own CONNECT tunnel.

/** One tunnel per proxy address, kept: a route is tried again and again. */
const routeTunnels = new Map()

/** The agent for a node:https request through this proxy (a normaliseProxy address). */
export function tunnelAgentFor(proxyUrl) {
  let agent = routeTunnels.get(proxyUrl)
  if (!agent) {
    agent = new TunnelAgent(new URL(proxyUrl))
    routeTunnels.set(proxyUrl, agent)
  }
  return agent
}

// ── One connection of a download, end to end ─────────────────────────────────

/**
 * A download's connection (downloads.mjs) asks /media for piece after piece
 * with the same `conn` id. Each id gets an agent of its own that holds one
 * connection to each host, so all its pieces go over that one kept-alive
 * connection, not whichever socket of the shared pool is free, or a new one
 * when none is. Each way it goes (straight, a proxy, the general way) is its
 * own. Let go after a while unused; the least used go first past MAX.
 */
const connAgents = new Map()
export const connLimits = { idleMs: 10 * 60_000, max: 96 }
let connSweep = null

function newConnAgent(proxyUrl, general) {
  const opts = { ...KEEP_ALIVE, connections: 1 }
  if (general) {
    if (configured)
      return new ProxyAgent({ ...opts, uri: configured })
    if (envProxyRaw())
      return new EnvHttpProxyAgent({ ...opts, connect: { lookup } })
  }
  else if (proxyUrl) {
    return new ProxyAgent({ ...opts, uri: proxyUrl })
  }
  return new Agent({ ...opts, connect: { lookup } })
}

function dropConn(key) {
  const e = connAgents.get(key)
  connAgents.delete(key)
  e?.agent.close().catch(() => {})
}

/** The agent for one download connection going one way (`general`: the general way, else `proxyUrl`, null straight there). */
export function connDispatcher(conn, proxyUrl, general = false) {
  const way = general ? `general ${configured || envProxyRaw() || ''}` : (proxyUrl ?? 'direct')
  const key = `${conn}\n${way}`
  let e = connAgents.get(key)
  if (!e) {
    e = { agent: newConnAgent(proxyUrl, general), usedAt: 0, proxy: general ? null : proxyUrl }
    connAgents.set(key, e)
    if (connAgents.size > connLimits.max)
      dropConn([...connAgents.entries()].sort((a, b) => a[1].usedAt - b[1].usedAt)[0][0])
    connSweep ??= setInterval(() => {
      for (const [k, x] of connAgents) {
        if (Date.now() - x.usedAt > connLimits.idleMs)
          dropConn(k)
      }
      if (!connAgents.size) {
        clearInterval(connSweep)
        connSweep = null
      }
    }, 60_000)
    connSweep.unref?.()
  }
  e.usedAt = Date.now()
  return e.agent
}

/** How many download connections have an agent of their own now (tests). */
export const connAgentCount = () => connAgents.size

/** Forget the agents of addresses no longer in use (the routes changed). */
export function dropRouteAgentsExcept(keep) {
  for (const [k, e] of connAgents) {
    if (e.proxy && !keep.includes(e.proxy))
      dropConn(k)
  }
  for (const [url, agent] of noSniAgents) {
    if (url && !keep.includes(url)) {
      agent.destroy()
      noSniAgents.delete(url)
    }
  }
  for (const [url, agent] of routeTunnels) {
    if (!keep.includes(url)) {
      agent.destroy()
      routeTunnels.delete(url)
    }
  }
  for (const [url, agent] of routeAgents) {
    if (!keep.includes(url)) {
      agent.close().catch(() => {})
      routeAgents.delete(url)
    }
  }
}

/** The Proxy-Authorization header for a proxy address with a login, for a plain-http request through it. */
export function proxyAuthHeader(proxyUrl) {
  const u = new URL(proxyUrl)
  return u.username ? { 'Proxy-Authorization': `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}` } : {}
}

let browserFetch = null

/**
 * Hand in a fetch that runs on a real browser network stack (the desktop app
 * passes Electron's `net.fetch`). Used only when Cloudflare refuses Node.
 */
export function setBrowserFetch(fn) {
  browserFetch = fn
}

function isChallenge(res) {
  return res.status === 403 && (res.headers.get('cf-mitigated') === 'challenge' || /cloudflare/i.test(res.headers.get('server') ?? ''))
}

function curl(url, headers) {
  const args = ['-sS', '-L', '--max-time', '25', '-A', headers['User-Agent'] ?? UA, '-w', '\n%{http_code}']
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== 'user-agent')
      args.push('-H', `${k}: ${v}`)
  }
  // curl reads HTTP(S)_PROXY from the environment by itself; a proxy set in
  // the app has to be passed.
  if (configured)
    args.push('-x', configured)
  args.push(url)
  return new Promise((resolve, reject) => {
    execFile('curl', args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err)
        return reject(new Error(`curl: ${err.message}`))
      const cut = stdout.lastIndexOf('\n')
      resolve({ status: Number(stdout.slice(cut + 1)), text: stdout.slice(0, cut) })
    })
  })
}

/**
 * GET a page or an API answer as text, getting past a Cloudflare challenge if
 * there is one. Resolves to { status, text, headers? }.
 */
export async function getText(url, headers = {}) {
  let res
  try {
    res = await netFetch(url, { headers })
  }
  catch (err) {
    // Every route met Cloudflare's check (Iwara, SpankBang): the browser can pass it where a request can't.
    if (err?.code !== 'ROUTES_FAILED' || !err.attempts?.length || !err.attempts.every(a => a.challenge) || !browserFetch)
      throw err
    const b = await browserFetch(url, { headers: { 'User-Agent': UA, ...headers } })
    return { status: b.status, text: await b.text(), headers: b.headers }
  }
  if (!isChallenge(res))
    return { status: res.status, text: await res.text(), headers: res.headers }
  res.body?.cancel().catch(() => {})
  if (browserFetch) {
    const b = await browserFetch(url, { headers: { 'User-Agent': UA, ...headers } })
    return { status: b.status, text: await b.text(), headers: b.headers }
  }
  return curl(url, { 'User-Agent': UA, ...headers })
}

/** `getText`, parsed as JSON, with a readable error when it is not JSON. */
export async function getJson(url, headers = {}) {
  const { status, text } = await getText(url, { Accept: 'application/json', ...headers })
  try {
    return { status, data: JSON.parse(text) }
  }
  catch {
    throw new Error(`${new URL(url).hostname} answered ${status} with a page, not data`)
  }
}

/** Cookies a response set, as one Cookie header value. */
export function cookiesOf(res) {
  return (res.headers.getSetCookie?.() ?? []).map(c => c.split(';')[0]).join('; ')
}
