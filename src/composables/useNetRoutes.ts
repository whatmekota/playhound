import { useLocalStorage } from '@vueuse/core'
import { ref, watch } from 'vue'
import { KEYS } from '~/lib/persist'
import { isAndroidApp } from '~/lib/platform'
import { toProfiles } from '../../server/profiles.mjs'
import { parseProfileInput } from '../../server/singboxLinks.mjs'
import { STREAM_PROXY } from './useStreams'

/**
 * The ways out to the internet (Settings → Network): Direct, any number of
 * proxy profiles, and how names are looked up (DNS). The local proxy does
 * the fetching (server/routes.mjs), so the app tells it on start and on every
 * change, as it does the general proxy (useNetProxy.ts).
 *
 * A profile is an http(s) proxy, or anything sing-box speaks (SOCKS, VLESS,
 * VMess, Trojan, Shadowsocks, Hysteria 2, TUIC, WireGuard…), which the
 * desktop app runs with sing-box. Each provider (the forum, MEGA, Gofile…)
 * picks its own way among them: Direct first, then the fastest profile.
 *
 * With no profile, everything goes the general way, as it always did. A
 * proxy set in the general field before profiles existed becomes Proxy 1
 * the first time, with Direct off, so nothing changes until you change it.
 *
 * The Android app has no local proxy: there the forum goes the ways the app
 * can (Direct and http proxies without a login; lib/android/net.ts), and
 * the rest (sing-box, DNS, speed tests) needs the desktop app.
 */

export type DnsMode = 'system' | 'fallback' | 'doh'

export interface RouteProfile {
  /** proxy1…proxy3 for the first three slots, else p-<random>. */
  id: string
  name: string
  enabled: boolean
  /** http: an http(s) proxy playhound uses itself; singbox: run by sing-box; xray: run by Xray-core (XHTTP and what else only it can do). */
  kind: 'http' | 'singbox' | 'xray'
  protocol: string
  url?: string
  outbound?: Record<string, unknown>
}

export interface NetRouteSettings {
  direct: boolean
  dns: DnsMode
  profiles: RouteProfile[]
}

/** How a way did in its last speed test. speedBps is bytes a second. */
export interface RouteTest {
  ok: boolean
  testedAt: number
  latencyMs?: number
  speedBps?: number
  error?: string
  speedError?: string
  providers: Record<string, { ok: boolean, latencyMs?: number, error?: string }>
}

export interface RouteRow {
  id: string
  label: string
  protocol: string
  protocolLabel: string
  address: string | null
  enabled: boolean
  available: boolean
  why: string | null
  test: RouteTest | null
  bestFor: string[]
  last: Record<string, { ok: boolean, status?: number, error?: string, at: number }>
}

export interface ProviderRow {
  id: string
  label: string
  route: string | null
  routeLabel: string | null
  chosenAt: number | null
  next: string | null
  latencyMs?: number
  speedBps?: number
}

/** sing-box's or Xray's state: whether this system has a build, whether a profile needs it, and how it runs. */
export interface EngineState {
  supported: boolean
  needed: boolean
  status: { installed?: boolean, version?: string | null, running?: boolean, error?: string | null } | null
  error: string | null
}

export interface RoutesState {
  chain: boolean
  direct: boolean
  dns: DnsMode
  routes: RouteRow[]
  providers: ProviderRow[]
  singbox: EngineState
  /** Absent from a proxy older than Xray support. */
  xray?: EngineState
  testing: boolean
  lastTestAt: number | null
}

export const DEFAULT_ROUTES: NetRouteSettings = { direct: true, dns: 'fallback', profiles: [] }

/** The settings to start from: a general proxy set before profiles existed becomes Proxy 1, alone. */
function initial(): NetRouteSettings {
  try {
    if (localStorage.getItem(KEYS.netRoutes.key) === null) {
      const proxy = (localStorage.getItem(KEYS.netProxy.key) ?? '').trim()
      if (proxy)
        return { direct: false, dns: 'fallback', profiles: [{ id: 'proxy1', name: 'Proxy 1', enabled: true, kind: 'http', protocol: proxy.startsWith('https:') ? 'https' : 'http', url: proxy }] }
    }
  }
  catch {}
  return { ...DEFAULT_ROUTES, profiles: [] }
}

// Made apart from its export: the auto-import scanner reads names after commas on an export line as more exports ("initial").
const stored = useLocalStorage<NetRouteSettings>(KEYS.netRoutes.key, initial(), { mergeDefaults: true })
export const netRoutes = stored

/** What the local proxy reports, or null while it cannot be reached. */
export const netRoutesState = ref<RoutesState | null>(null)
/** Why the settings were not taken (an address that can't be used), or null. */
export const netRoutesError = ref<string | null>(null)

async function call(path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${STREAM_PROXY}${path}`, body === undefined
    ? {}
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const out = await res.json().catch(() => ({}))
  if (Array.isArray(out?.routes) && 'providers' in out)
    netRoutesState.value = out as RoutesState
  if (!res.ok)
    throw new Error(out?.error ?? `The local proxy answered ${res.status}`)
  return out
}

async function push(value: NetRouteSettings) {
  if (isAndroidApp) {
    const { setForumRoutes } = await import('~/lib/android/net')
    setForumRoutes(value)
    netRoutesError.value = null
    return
  }
  try {
    await call('/routes/config', value)
    netRoutesError.value = null
  }
  catch (e: any) {
    if (e instanceof TypeError)
      throw e
    netRoutesError.value = e?.message ?? 'The local proxy did not take these settings'
  }
}

/** Ask the proxy how the ways are doing, without changing anything. */
export async function refreshNetRoutes() {
  if (isAndroidApp)
    return
  try {
    await call('/routes/state')
  }
  catch {
    netRoutesState.value = null
  }
}

/** A speed test of every way, or of one. Resolves once it has finished. */
export async function testRoutes(route?: string) {
  if (netRoutesState.value)
    netRoutesState.value = { ...netRoutesState.value, testing: true }
  await call('/routes/test', route ? { route } : {})
}

/** Get sing-box (on the user's say-so); the profiles waiting for it start after. */
export async function installSingbox() {
  await call('/routes/singbox/install', {})
}

/** Get Xray-core (on the user's say-so), for the profiles only it can run; they start after. */
export async function installXray() {
  await call('/routes/xray/install', {})
}

export interface ParsedProfiles {
  profiles: Omit<RouteProfile, 'id' | 'enabled'>[]
  errors: string[]
}

/**
 * Read pasted profiles: proxy addresses, share links, sing-box JSON, or a
 * provider's subscription address (the desktop app's proxy fetches it). In
 * the Android app they are read here, and a subscription needs the desktop app.
 */
export async function parseProfiles(text: string): Promise<ParsedProfiles> {
  if (isAndroidApp) {
    const read = parseProfileInput(text) as { profiles: any[], errors: string[], subscriptions?: string[] }
    const errors = [...read.errors]
    if (read.subscriptions?.length)
      errors.push('A subscription address needs the desktop app to fetch it.')
    return { profiles: toProfiles(read) as ParsedProfiles['profiles'], errors }
  }
  return call('/routes/parse', { text })
}

/** A new profile's id: the first free slot id for the first three, else a random one. */
export function newProfileId(taken: readonly string[]): string {
  for (const id of ['proxy1', 'proxy2', 'proxy3']) {
    if (!taken.includes(id))
      return id
  }
  let id = ''
  while (!id || taken.includes(id))
    id = `p-${Math.random().toString(36).slice(2, 8)}`
  return id
}

const isDefault = (v: NetRouteSettings) => v.direct && v.dns === 'fallback' && !v.profiles.length

let started = false

/**
 * Keep the proxy's routes in step with the setting. Called once, by the
 * general proxy's sync (useNetProxy.ts). Default settings are not sent on
 * start: the proxy starts on them anyway, and it is shared, so a second copy
 * of the app with a fresh profile must not switch everyone's routes off.
 */
export function startNetRoutesSync() {
  if (started)
    return
  started = true
  let timer: ReturnType<typeof setTimeout> | null = null
  const sync = (value: NetRouteSettings, attempt = 0) => {
    if (timer)
      clearTimeout(timer)
    push(value).catch(() => {
      // The proxy may still be starting (from source), or absent (the hosted page).
      netRoutesState.value = null
      if (attempt < 10)
        timer = setTimeout(() => sync(value, attempt + 1), 3000)
    })
  }
  let first = true
  watch(netRoutes, (v) => {
    const value = JSON.parse(JSON.stringify(v)) as NetRouteSettings
    if (first && isDefault(value) && !isAndroidApp) {
      first = false
      void refreshNetRoutes()
      return
    }
    first = false
    sync(value)
  }, { immediate: true, deep: true })
}
