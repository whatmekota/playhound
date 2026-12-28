/**
 * The ways out to the internet, and which one each provider uses.
 *
 * Settings → Network lists the ways: Direct, and any number of proxy
 * profiles. A profile is an http(s) proxy, used as it is, or anything
 * sing-box speaks (SOCKS, VLESS, VMess, Trojan, Shadowsocks, Hysteria 2,
 * TUIC, WireGuard, a sing-box outbound), which sing-box (singbox.mjs) runs
 * as a local http proxy of its own. Every way that is on is live at once.
 *
 * Each provider (the forum, MEGA, Gofile, Pixeldrain, Iwara, Rule34Video,
 * PMVHaven, Soundgasm, yt-dlp's sites, plugins' streams) picks its own way
 * with a chain of its own (routeChain.mjs): Direct first, then the profiles,
 * fastest first by the last speed test, so one provider can go through one
 * profile while another goes Direct. A way that fails moves that provider to
 * the next; the one that works is kept for a few minutes, then Direct is
 * tried again.
 *
 * Speed tests measure each way: the time to a first byte from a neutral host
 * and from each provider's own host, and how fast a few MB come down from
 * Cloudflare's speed test. They run when asked, and in the background at most
 * every half hour while the app is being used.
 *
 * With no profile set up, nothing here takes part: everything goes the
 * general way (the proxy from Settings → Network, else HTTPS_PROXY), as it
 * always did.
 */

import { DNS_MODES, dnsMode, setDnsMode } from './dns.mjs'
import { dropRouteAgentsExcept, fetchThrough, generalFetch, normaliseProxy, setRouter } from './net.mjs'
import { attemptsText, createRouteChain, describeError, discard, fallsThrough, maskProxy, routeLimits, statusOf, timed } from './routeChain.mjs'
import { PROXY_TYPES } from './singboxLinks.mjs'

// ── Providers ────────────────────────────────────────────────────────────────

/**
 * Who a request is for. `hosts`: the names its traffic goes to, so a
 * resolver's request finds its provider by itself; `probe`: an address of
 * its own, for the speed test.
 */
export const PROVIDERS = [
  { id: 'forum', label: 'EroScripts', hosts: /(?:^|\.)discuss\.eroscripts\.com$/, probe: 'https://discuss.eroscripts.com/srv/status' },
  // The API host, mega.nz and the storage servers (gfs….userstorage.mega.co.nz) alike.
  { id: 'mega', label: 'MEGA', hosts: /(?:^|\.)mega\.(?:nz|io|co\.nz)$/, probe: 'https://g.api.mega.co.nz/' },
  { id: 'gofile', label: 'Gofile', hosts: /(?:^|\.)gofile\.io$/, probe: 'https://api.gofile.io/' },
  { id: 'pixeldrain', label: 'Pixeldrain', hosts: /(?:^|\.)pixeldrain\.(?:com|net)$/, probe: 'https://pixeldrain.com/api/' },
  { id: 'iwara', label: 'Iwara', hosts: /(?:^|\.)iwara\.tv$/, probe: 'https://api.iwara.tv/' },
  { id: 'rule34video', label: 'Rule34Video', hosts: /(?:^|\.)rule34video\.com$/, probe: 'https://rule34video.com/' },
  { id: 'pmvhaven', label: 'PMVHaven', hosts: /(?:^|\.)pmvhaven\.com$/, probe: 'https://pmvhaven.com/' },
  { id: 'soundgasm', label: 'Soundgasm', hosts: /(?:^|\.)soundgasm\.net$/, probe: 'https://soundgasm.net/' },
  { id: 'ytdlp', label: 'yt-dlp sites', hosts: null, probe: null },
  { id: 'plugin', label: 'Plugins', hosts: null, probe: null },
]

const PROVIDER_IDS = new Set(PROVIDERS.map(p => p.id))

/** One chain per provider (its levels are ranked when it runs: levelsFor). */
const chains = new Map(PROVIDERS.map(p => [p.id, createRouteChain({ levels: () => levelsFor(p.id), on: chainOn })]))

/** The provider a host name belongs to, or null. */
export function providerOfHost(hostname) {
  const h = String(hostname ?? '').toLowerCase()
  return PROVIDERS.find(p => p.hosts?.test(h))?.id ?? null
}

// ── Settings ─────────────────────────────────────────────────────────────────

/**
 * @typedef {{ id: string, name: string, enabled: boolean, kind: 'http' | 'singbox' | 'xray', protocol: string, url?: string, outbound?: any }} Profile
 * @typedef {{ direct: boolean, dns: 'system' | 'fallback' | 'doh', profiles: Profile[] }} RouteSettings
 */

/** @type {RouteSettings} */
let settings = { direct: true, dns: 'fallback', profiles: [] }

/** Protocols as people know them. */
const PROTOCOL_LABELS = {
  http: 'HTTP',
  https: 'HTTPS',
  socks: 'SOCKS',
  shadowsocks: 'Shadowsocks',
  vless: 'VLESS',
  vmess: 'VMess',
  trojan: 'Trojan',
  hysteria: 'Hysteria',
  hysteria2: 'Hysteria 2',
  tuic: 'TUIC',
  wireguard: 'WireGuard',
  anytls: 'AnyTLS',
  ssh: 'SSH',
  tor: 'Tor',
}

export const protocolLabel = p => PROTOCOL_LABELS[p] ?? String(p ?? '').toUpperCase()

/**
 * Settings as the app sends them, checked. Throws (naming the profile) on an
 * http(s) address that can't be used; a profile without an address is left
 * out, as an empty slot.
 * @returns {RouteSettings} The settings to use.
 */
export function tidySettings(raw) {
  const out = { direct: raw?.direct !== false, dns: DNS_MODES.includes(raw?.dns) ? raw.dns : 'fallback', profiles: [] }
  const seen = new Set()
  for (const [i, p] of (Array.isArray(raw?.profiles) ? raw.profiles : []).slice(0, 64).entries()) {
    const id = typeof p?.id === 'string' && /^[\w-]{1,40}$/.test(p.id) ? p.id : null
    const name = (typeof p?.name === 'string' && p.name.trim().slice(0, 80)) || `Proxy ${i + 1}`
    if (!id || id === 'direct' || id === 'default' || seen.has(id))
      throw new Error(`${name}: this profile has no usable id`)
    seen.add(id)
    const enabled = p.enabled !== false
    if (p.kind === 'singbox') {
      if (!p.outbound || typeof p.outbound !== 'object' || typeof p.outbound.type !== 'string')
        throw new Error(`${name}: there is no sing-box outbound in this profile`)
      // The same kinds pasting takes: others do more than carry traffic ("tor" starts a program by its path).
      if (!PROXY_TYPES.has(p.outbound.type))
        throw new Error(`${name}: the ${p.outbound.type} outbound is not a proxy playhound can use`)
      out.profiles.push({ id, name, enabled, kind: 'singbox', protocol: String(p.protocol || p.outbound.type), outbound: p.outbound })
      continue
    }
    if (p.kind === 'xray') {
      if (!p.outbound || typeof p.outbound !== 'object' || typeof p.outbound.protocol !== 'string')
        throw new Error(`${name}: there is no Xray outbound in this profile`)
      out.profiles.push({ id, name, enabled, kind: 'xray', protocol: String(p.protocol || p.outbound.protocol), outbound: p.outbound })
      continue
    }
    let url
    try {
      url = normaliseProxy(p.url ?? '')
    }
    catch (err) {
      throw new Error(`${name}: ${err.message}`)
    }
    if (url)
      out.profiles.push({ id, name, enabled, kind: 'http', protocol: url.startsWith('https:') ? 'https' : 'http', url })
  }
  return out
}

// ── sing-box ─────────────────────────────────────────────────────────────────

let singboxMod = null
/** singbox.mjs, or null when this build has none. */
export async function singbox() {
  singboxMod ??= import('./singbox.mjs').catch(() => false)
  return (await singboxMod) || null
}

let xrayMod = null
/** xray.mjs, or null when this build has none. */
export async function xray() {
  xrayMod ??= import('./xray.mjs').catch(() => false)
  return (await xrayMod) || null
}

/**
 * The programs that run profiles playhound's own agents can't: sing-box for
 * most, Xray-core for what only it can do (XHTTP…). Each running profile's
 * local http address, and what went wrong last.
 */
const ENGINES = {
  singbox: { label: 'sing-box', load: singbox, ports: {}, error: null },
  xray: { label: 'Xray', load: xray, ports: {}, error: null },
}
let applying = Promise.resolve()

/** Start, change or stop one engine for its profiles that are on. */
async function applyEngine(kind) {
  const engine = ENGINES[kind]
  const wanted = settings.profiles.filter(p => p.enabled && p.kind === kind)
  const mod = await engine.load()
  if (!wanted.length) {
    engine.ports = {}
    engine.error = null
    await mod?.stop?.()?.catch?.(() => {})
    return
  }
  if (!mod) {
    engine.ports = {}
    engine.error = `This build of playhound has no ${engine.label} support.`
    return
  }
  try {
    const st = await mod.status()
    if (!st?.installed) {
      engine.ports = {}
      engine.error = `${engine.label} is not installed yet. Get it here, then these profiles start.`
      return
    }
    engine.ports = await mod.apply(wanted.map(p => ({ id: p.id, outbound: p.outbound }))) ?? {}
    engine.error = null
  }
  catch (err) {
    engine.ports = {}
    engine.error = err?.message ?? `${engine.label} would not start`
  }
}

/** Start, change or stop sing-box and Xray for the profiles that are on. One at a time. */
function applySingbox() {
  applying = applying.then(async () => {
    await Promise.all(Object.keys(ENGINES).map(applyEngine))
    for (const c of chains.values())
      c.reset()
  }).catch(() => {})
  return applying
}

async function installEngine(kind) {
  const engine = ENGINES[kind]
  const mod = await engine.load()
  if (!mod)
    throw new Error(`This build of playhound has no ${engine.label} support.`)
  await mod.install()
  await applySingbox()
  return mod.status()
}

/** Install sing-box (on the user's say-so), then start the profiles that wait for it. */
export function installSingbox() {
  return installEngine('singbox')
}

/** Install Xray-core (on the user's say-so), then start the profiles that wait for it. */
export function installXray() {
  return installEngine('xray')
}

/** Stop both programs (the proxy is closing). */
export async function stopEngines() {
  await Promise.all(Object.values(ENGINES).map(async e => (await e.load())?.stop?.()?.catch?.(() => {})))
}

/** Where both programs are kept. */
export async function setEnginesBinDir(dir) {
  await Promise.all(Object.values(ENGINES).map(async e => (await e.load())?.setBinDir?.(dir)))
}

// ── Routes ───────────────────────────────────────────────────────────────────

/**
 * @typedef {{ id: string, label: string, protocol: string, proxy: string | null, enabled: boolean, available: boolean, why: string | null }} Route
 */

function profileProxy(p) {
  return p.kind === 'http' ? p.url : (ENGINES[p.kind]?.ports[p.id] ?? null)
}

/** Whether routing is on at all: a profile is set up. */
export function chainOn() {
  return settings.profiles.length > 0
}

/** @returns {Route[]} Direct and every profile, on or off, usable or not. */
export function allRoutes() {
  return [
    { id: 'direct', label: 'Direct', protocol: 'direct', proxy: null, enabled: settings.direct, available: true, why: null },
    ...settings.profiles.map((p) => {
      const proxy = profileProxy(p)
      return {
        id: p.id,
        label: p.name,
        protocol: p.protocol,
        proxy,
        enabled: p.enabled,
        available: !!proxy,
        why: proxy ? null : (ENGINES[p.kind]?.error ?? `${ENGINES[p.kind]?.label ?? 'sing-box'} has not started this profile yet`),
      }
    }),
  ]
}

/** The ways that are on and usable now. */
export function liveRoutes() {
  return allRoutes().filter(r => r.enabled && r.available)
}

/** A live way by id, or null. */
export function routeById(id) {
  return liveRoutes().find(r => r.id === id) ?? null
}

/** A way's name on screen: "Direct", "Proxy 2 · VLESS". */
export function routeLabel(id) {
  if (id === 'default')
    return 'Settings → Network'
  const r = allRoutes().find(x => x.id === id)
  if (!r)
    return id
  return r.id === 'direct' ? r.label : `${r.label} · ${protocolLabel(r.protocol)}`
}

// ── Speed tests ──────────────────────────────────────────────────────────────

/** How the tests run. Tests make them small; startProxy() switches background tests on. */
export const speedLimits = {
  /** What a test asked for brings down at most, and what one in the background does. */
  bytes: 8_000_000,
  backgroundBytes: 2_000_000,
  /** How long the download part of a test may take. */
  ms: 8000,
  /** How long one probe waits for a first byte. */
  probeMs: 8000,
  /** Ways tested at once. */
  concurrency: 2,
  /** Background tests, at most this often, and only while requests are being made. */
  background: false,
  backgroundEveryMs: 30 * 60_000,
  /** A neutral host for the time to a first byte, and the download (Cloudflare's speed test; tests use their own). */
  host: 'https://speed.cloudflare.com',
}

export const SPEED_HOST = speedLimits.host
const neutralUrl = () => `${speedLimits.host}/__down?bytes=0`
const downloadUrl = n => `${speedLimits.host}/__down?bytes=${n}`

/**
 * @typedef {{ ok: boolean, latencyMs?: number, error?: string }} ProviderResult
 * @typedef {{ ok: boolean, testedAt: number, latencyMs?: number, speedBps?: number, error?: string, speedError?: string, providers: Record<string, ProviderResult> }} TestResult
 */

/** @type {Map<string, TestResult>} The last test of each way. */
const results = new Map()
let testing = null
let lastTestAt = 0

function fetchVia(route, url, init) {
  return fetchThrough(route.proxy, url, init)
}

/** The time to a first byte of `url` one way; the answer itself is let go. */
async function probe(route, url) {
  const t0 = performance.now()
  const res = await timed(signal => fetchVia(route, url, { signal }), speedLimits.probeMs)
  const latencyMs = Math.round(performance.now() - t0)
  discard(res)
  return { ok: !fallsThrough(res), status: statusOf(res), latencyMs }
}

/** Bytes a second one way, from a download of `bytes` cut off after `ms`. */
async function throughput(route, bytes, ms) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), ms)
  const t0 = performance.now()
  let got = 0
  try {
    const res = await fetchVia(route, downloadUrl(bytes), { signal: ctl.signal })
    if (!res.ok || !res.body)
      throw new Error(`the speed test answered ${res.status}`)
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done)
        break
      got += value.byteLength
    }
  }
  catch (err) {
    // Cut off at the time limit: what came down by then is the measure.
    if (!ctl.signal.aborted || !got)
      throw err
  }
  finally {
    clearTimeout(timer)
  }
  return Math.round(got / Math.max(0.001, (performance.now() - t0) / 1000))
}

async function testRoute(route, bytes) {
  /** @type {TestResult} */
  const out = { ok: false, testedAt: Date.now(), providers: {} }
  const [neutral] = await Promise.all([
    probe(route, neutralUrl()).catch(err => ({ ok: false, error: describeError(err) })),
    ...PROVIDERS.filter(p => p.probe).map(p => probe(route, p.probe).then(
      r => (out.providers[p.id] = { ok: r.ok, latencyMs: r.latencyMs }),
      err => (out.providers[p.id] = { ok: false, error: describeError(err) }),
    )),
  ])
  if (neutral.ok)
    out.latencyMs = neutral.latencyMs
  else
    out.error = neutral.error ?? `answered ${neutral.status}`
  // A way that reaches a provider works, even where the neutral host is blocked.
  out.ok = neutral.ok || Object.values(out.providers).some(p => p.ok)
  if (neutral.ok && bytes) {
    try {
      out.speedBps = await throughput(route, bytes, speedLimits.ms)
    }
    catch (err) {
      out.speedError = describeError(err)
    }
  }
  results.set(route.id, out)
  return out
}

/** Test every live way (or one), a few at a time. A test already running is joined. */
export function runTests({ route: only = null, background = false } = {}) {
  if (testing)
    return testing
  const queue = liveRoutes().filter(r => !only || r.id === only)
  const bytes = background ? speedLimits.backgroundBytes : speedLimits.bytes
  testing = (async () => {
    await Promise.all(Array.from({ length: Math.min(speedLimits.concurrency, queue.length) }, async () => {
      while (queue.length)
        await testRoute(/** @type {Route} */ (queue.shift()), bytes)
    }))
    if (!only)
      lastTestAt = Date.now()
    // Each provider looks at the new ranking: the way it kept may no longer be the best.
    for (const c of chains.values())
      c.reset(true)
  })().finally(() => {
    testing = null
  })
  return testing
}

/** Requests are being made: a background test, if one is due. */
function noteActivity() {
  if (!speedLimits.background || testing || !chainOn() || liveRoutes().length < 2)
    return
  if (Date.now() - lastTestAt < speedLimits.backgroundEveryMs)
    return
  lastTestAt = Date.now()
  void runTests({ background: true }).catch(() => {})
}

// ── Choosing per provider ────────────────────────────────────────────────────

/**
 * The order to try the ways in for a provider: Direct first, then the
 * profiles that worked for it fastest first (by the speed test's download,
 * then its time to a first byte), then those not tested, in the order of the
 * list, then those that failed. Direct goes last when the last test found it
 * failing for this provider while a profile worked.
 */
export function levelsFor(provider) {
  const live = liveRoutes()
  const health = r => results.get(r.id)?.providers?.[provider]?.ok ?? results.get(r.id)?.ok
  const profiles = live.filter(r => r.id !== 'direct').map((r, i) => ({ r, i })).sort((a, b) => {
    const fa = health(a.r) === false
    const fb = health(b.r) === false
    if (fa !== fb)
      return fa ? 1 : -1
    const sa = results.get(a.r.id)?.speedBps ?? -1
    const sb = results.get(b.r.id)?.speedBps ?? -1
    if (sa !== sb)
      return sb - sa
    const la = results.get(a.r.id)?.providers?.[provider]?.latencyMs ?? results.get(a.r.id)?.latencyMs ?? Infinity
    const lb = results.get(b.r.id)?.providers?.[provider]?.latencyMs ?? results.get(b.r.id)?.latencyMs ?? Infinity
    return la - lb || a.i - b.i
  }).map(x => x.r)
  const direct = live.filter(r => r.id === 'direct')
  const directFails = direct.length && health(direct[0]) === false && profiles.some(r => health(r) !== false)
  const ordered = directFails ? [...profiles, ...direct] : [...direct, ...profiles]
  return ordered.map(r => ({ id: r.id, proxy: r.proxy }))
}

/** A provider's chain (the forum's, for es-proxy). */
export function chainFor(provider) {
  return chains.get(PROVIDER_IDS.has(provider) ? provider : 'plugin')
}

/** The error when no way got through: a TypeError, as fetch's own, with each way's reason. */
export function routesFailed(provider, attempts) {
  const label = PROVIDERS.find(p => p.id === provider)?.label ?? provider
  return Object.assign(new TypeError(`Could not reach ${label}: ${attemptsText(attempts, routeLabel)}`), { code: 'ROUTES_FAILED', attempts })
}

/** Mark an answer with the way it came. */
function tag(answer, route) {
  try {
    Object.defineProperty(answer, 'phRoute', { value: route, configurable: true })
  }
  catch {}
  return answer
}

/**
 * fetch for a provider, the first way that gets through, or `via` that one
 * way only. The answer carries the way as `phRoute`. Rejects with
 * routesFailed when no way got through. `conn`: one of a download's
 * connections, which keeps a connection to the host of its own (net.mjs).
 */
export async function routedFetch(provider, url, init = {}, { via = null, write = false, conn = null } = {}) {
  noteActivity()
  const chain = chainFor(provider)
  // A plain read from a file host (a post's link resolving, a page, an API) asks the next way as well when one
  // is slow to answer (routeChain.mjs): a way that is blocked costs seconds, not the full wait. Never the forum
  // (its reads are many and it limits them), never a write.
  const method = String(init.method ?? 'GET').toUpperCase()
  const stagger = !write && !via && provider !== 'forum' && (method === 'GET' || method === 'HEAD') ? routeLimits.staggerMs : 0
  const { answer, route, attempts } = await chain.run(
    (level, signal) => (level ? fetchThrough(level.proxy, url, { ...init, signal }, { conn }) : generalFetch(url, { ...init, signal }, { conn })),
    { signal: init.signal ?? undefined, via: via ?? undefined, write, stagger },
  )
  if (!answer)
    throw routesFailed(provider, attempts)
  return tag(answer, route)
}

/** The way a provider would take now: the one it uses, else the first it would try. */
export function currentRoute(provider) {
  if (!chainOn())
    return 'default'
  const st = chainFor(provider).state()
  return st.route ?? levelsFor(provider)[0]?.id ?? null
}

// A resolver's request (netFetch) finds its provider by its host, while routes are on.
setRouter((url, init) => {
  if (!chainOn())
    return null
  let host = ''
  try {
    host = new URL(url).hostname
  }
  catch {
    return null
  }
  const provider = providerOfHost(host)
  return provider ? routedFetch(provider, url, init) : null
})

// ── Applying settings, and what Settings shows ───────────────────────────────

const listeners = new Set()

/** Called with the live routes whenever they change (the desktop app drops sessions of ways gone). */
export function onRoutesChange(fn) {
  listeners.add(fn)
}

/** Use these settings (as the app sends them). Throws, changing nothing, on an address that can't be used. */
export async function setRouteSettings(raw) {
  const next = tidySettings(raw)
  const before = JSON.stringify(settings)
  const was = new Map(settings.profiles.map(p => [p.id, JSON.stringify({ ...p, name: '', enabled: true })]))
  settings = next
  setDnsMode(next.dns)
  if (JSON.stringify(next) !== before) {
    for (const c of chains.values())
      c.reset()
    // Results of ways that are gone, or whose address changed, say nothing now
    // (a new name, or switching one off and on again, keeps them).
    const now = new Map(next.profiles.map(p => [p.id, JSON.stringify({ ...p, name: '', enabled: true })]))
    for (const id of [...results.keys()]) {
      if (id !== 'direct' && (!now.has(id) || now.get(id) !== was.get(id)))
        results.delete(id)
    }
    await applySingbox()
    dropRouteAgentsExcept(liveRoutes().map(r => r.proxy).filter(Boolean))
    for (const fn of listeners)
      fn(liveRoutes())
  }
  return fullState()
}

/** `GET /routes`: the live ways and how they did. */
export function routesSummary() {
  return {
    routes: liveRoutes().map((r) => {
      const t = results.get(r.id)
      return {
        id: r.id,
        label: r.label,
        protocol: r.protocol,
        ok: t ? t.ok : null,
        ...(t?.latencyMs != null ? { latencyMs: t.latencyMs } : {}),
        ...(t?.speedBps != null ? { speedBps: t.speedBps } : {}),
        ...(t ? { testedAt: t.testedAt } : {}),
      }
    }),
  }
}

/** `GET /routes/providers`: the way each provider uses, since when, and how fast it was. */
export function providersSummary() {
  return {
    providers: PROVIDERS.map((p) => {
      const st = chainFor(p.id).state()
      const route = chainOn() ? st.route : 'default'
      const t = route ? results.get(route) : undefined
      const latencyMs = t?.providers?.[p.id]?.latencyMs ?? t?.latencyMs
      return {
        id: p.id,
        label: p.label,
        route,
        routeLabel: route ? routeLabel(route) : null,
        chosenAt: st.chosenAt,
        /** The way it would try first, when it has not used one lately. */
        next: route ? null : (levelsFor(p.id)[0]?.id ?? null),
        ...(latencyMs != null ? { latencyMs } : {}),
        ...(t?.speedBps != null ? { speedBps: t.speedBps } : {}),
      }
    }),
  }
}

/** Everything Settings → Network shows. */
export async function fullState() {
  const engines = {}
  for (const [kind, engine] of Object.entries(ENGINES)) {
    const mod = await engine.load()
    let status = null
    if (mod) {
      try {
        status = await mod.status()
      }
      catch (err) {
        status = { installed: false, error: err?.message }
      }
    }
    engines[kind] = {
      // No module (a build without it), or no build of the program for this system.
      supported: !!mod && status?.supported !== false,
      needed: settings.profiles.some(p => p.enabled && p.kind === kind),
      status,
      error: engine.error,
    }
  }
  const providers = providersSummary().providers
  return {
    chain: chainOn(),
    direct: settings.direct,
    dns: dnsMode(),
    routes: allRoutes().map(r => ({
      id: r.id,
      label: r.label,
      protocol: r.protocol,
      protocolLabel: r.id === 'direct' ? 'Direct' : protocolLabel(r.protocol),
      address: r.id === 'direct' ? null : (settings.profiles.find(p => p.id === r.id)?.kind === 'http' ? maskProxy(r.proxy) : null),
      enabled: r.enabled,
      available: r.available,
      why: r.why,
      test: results.get(r.id) ?? null,
      bestFor: providers.filter(p => p.route === r.id).map(p => p.id),
      last: Object.fromEntries(PROVIDERS.map(p => [p.id, chainFor(p.id).state().last[r.id] ?? null]).filter(([, v]) => v)),
    })),
    providers,
    singbox: engines.singbox,
    xray: engines.xray,
    testing: !!testing,
    lastTestAt: lastTestAt || null,
  }
}

/** For tests: back to no profiles and no results. */
export async function resetRoutes() {
  await setRouteSettings({ direct: true, dns: 'fallback', profiles: [] })
  results.clear()
  lastTestAt = 0
  for (const c of chains.values())
    c.reset()
}
