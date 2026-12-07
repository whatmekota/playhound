/**
 * Autoblow's cloud API, for the VacuGlide 2 and the VacuPump (experimental:
 * not tried on a real device yet). Discovery, requests, errors and a request
 * budget; what the motion makes each device do is lib/autoblowDrive.ts.
 *
 * The routes and shapes follow Autoblow's own JS SDK (MIT, @xsense/autoblow-sdk)
 * and its HTTP API reference (developers.autoblow.com). This is playhound's
 * own small client instead of the SDK: timeouts, no polyfills, and errors that
 * say what to do.
 *
 * - Discovery: GET latency.autoblowapi.com/autoblow/connected with the token
 *   says whether the device is online and which cluster it is on; everything
 *   else goes to that cluster.
 * - Commands only work while the device is in online mode (VacuGlide: hold the
 *   mode button about 2.5 s; VacuPump: its Online screen). Out of it, 502.
 * - CORS is open (any origin, the x-device-token header), so the page calls it
 *   straight from the browser, the desktop app and the Android app.
 * - 160 requests a minute per token. playhound keeps well under (RATE_BUDGET)
 *   and backs off on a 429.
 *
 * The device token is full control of the device. It goes in the
 * x-device-token header and nowhere else, except the event stream's URL,
 * where Autoblow's API wants it as a query parameter. Never log either, and
 * never put the token in a message: every message here is written by
 * playhound, and a server's own message has the token taken out.
 */

export const AUTOBLOW_DISCOVERY = 'https://latency.autoblowapi.com/autoblow/connected'
/** Clusters are regional hosts under this domain (eu-central-1.autoblowapi.com …): the token goes nowhere else. */
export const AUTOBLOW_DOMAIN = 'autoblowapi.com'
export const REQUEST_TIMEOUT_MS = 5000

export type AutoblowKind = 'vacuglide' | 'vacupump'

export const KIND_NAME: Record<AutoblowKind, string> = {
  vacuglide: 'VacuGlide',
  vacupump: 'VacuPump',
}

export interface AutoblowLink {
  /** https://<cluster>, no trailing slash. */
  base: string
  /** As the server says: vacuglide, vacupump, autoblow-ultra, or something newer. */
  deviceType: string
}

export interface AutoblowInfo {
  firmwareVersion?: number
  firmwareStatus?: string
  hardwareVersion?: string
  deviceType?: string
}

export interface GlideState {
  operationalMode: string | number
  targetSpeed: number
  strokePlusValve: boolean
  strokeMinusValve: boolean
}

export interface PumpState {
  operationalMode: string | number
  targetVacuumKpa: number
  currentVacuumKpa: number
}

export const GLIDE_ROUTES = {
  info: 'vacuglide/info',
  state: 'vacuglide/state',
  speed: 'vacuglide/target-speed',
  stop: 'vacuglide/target-speed/stop',
  longer: 'vacuglide/valve/stroke-plus',
  shorter: 'vacuglide/valve/stroke-minus',
} as const

export const PUMP_ROUTES = {
  info: 'vacupump/info',
  state: 'vacupump/state',
  target: 'vacupump/manual/target',
  start: 'vacupump/manual/start',
  stop: 'vacupump/manual/stop',
} as const

// ─── Errors ───────────────────────────────────────────────────────────────────

export type AutoblowErrorKind
  /** Not in online mode (502), or no device answered for the token. */
  = | 'offline'
  /** The device didn't answer in time (504), or the request timed out. */
    | 'timeout'
  /** 429: too many requests for this token. */
    | 'rate'
  /** 400: the server refused the command. */
    | 'invalid'
  /** 401/403: the token was refused. */
    | 'refused'
  /** No answer at all: offline, DNS, CORS. */
    | 'network'
  /** A device playhound doesn't drive (the Ultra, or something newer). */
    | 'unsupported'
  /** Anything else from the server. */
    | 'server'

export class AutoblowError extends Error {
  constructor(
    public kind: AutoblowErrorKind,
    message: string,
    public status = 0,
    /** For a 429: how long the server asked to wait, when it said (the browser often can't read it). */
    public retryAfterMs: number | null = null,
  ) {
    super(message)
    this.name = 'AutoblowError'
  }
}

/** A server's message, with the token taken out and cut short. */
export function scrub(text: unknown, token: string): string {
  let s = typeof text === 'string' ? text : text == null ? '' : JSON.stringify(text)
  if (token.length >= 4)
    s = s.split(token).join('•••')
  return s.length > 160 ? `${s.slice(0, 157)}…` : s
}

function serverMessage(body: unknown): string {
  const err = (body as { error?: unknown } | null)?.error
  if (err && typeof err === 'object') {
    const e = err as { message?: unknown, code?: unknown }
    return String(e.message ?? e.code ?? '')
  }
  return typeof err === 'string' ? err : ''
}

/** Seconds the server asked to wait, from Retry-After or x-ratelimit-reset, when the page may read them. */
export function retryAfterOf(headers: Headers | undefined): number | null {
  for (const name of ['retry-after', 'x-ratelimit-reset']) {
    const v = Number(headers?.get(name))
    if (Number.isFinite(v) && v > 0 && v <= 600)
      return v * 1000
  }
  return null
}

export const MESSAGES = {
  offline: 'The device isn\'t in online mode, or the token is wrong.',
  timeout: 'The device didn\'t answer in time.',
  rate: 'Too many requests to Autoblow\'s server: waiting before trying again.',
  refused: 'Autoblow\'s server refused this token. Check it and paste it again.',
  network: 'Can\'t reach Autoblow\'s server. Check the internet connection.',
  badToken: 'That doesn\'t look like a device token.',
  badCluster: 'Autoblow\'s server pointed somewhere unexpected, so playhound didn\'t send the token there.',
}

/** The error for an answer that isn't ok. Reads the body only for a 400. */
export async function errorFor(res: Response, token: string): Promise<AutoblowError> {
  const s = res.status
  if (s === 429)
    return new AutoblowError('rate', MESSAGES.rate, s, retryAfterOf(res.headers))
  if (s === 502)
    return new AutoblowError('offline', MESSAGES.offline, s)
  if (s === 504)
    return new AutoblowError('timeout', MESSAGES.timeout, s)
  if (s === 401 || s === 403)
    return new AutoblowError('refused', MESSAGES.refused, s)
  if (s === 400) {
    let msg = ''
    try {
      msg = serverMessage(await res.json())
    }
    catch {}
    const said = scrub(msg, token)
    return new AutoblowError('invalid', said ? `Autoblow's server refused the command: ${said}` : 'Autoblow\'s server refused the command.', s)
  }
  return new AutoblowError('server', `Autoblow's server had a problem (${s}).`, s)
}

// ─── Requests ─────────────────────────────────────────────────────────────────

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

export interface RequestOptions {
  method?: 'GET' | 'PUT'
  body?: unknown
  timeoutMs?: number
  /** Outlives the page: for the stop sent while playhound closes. */
  keepalive?: boolean
  fetch?: FetchLike
}

const defaultFetch: FetchLike = (url, init) => fetch(url, init)

/**
 * One request to `base`/`path` with the token. Resolves with the parsed
 * answer; rejects with an AutoblowError whose message never holds the token.
 */
export async function autoblowRequest<T>(base: string, path: string, token: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-device-token': token }
  const init: RequestInit = { method: opts.method ?? 'GET', headers }
  if (opts.body !== undefined) {
    headers['content-type'] = 'application/json'
    init.body = JSON.stringify(opts.body)
  }
  if (opts.keepalive)
    init.keepalive = true
  // A timer of its own rather than AbortSignal.timeout, which not every
  // WebView has.
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => ctrl.abort(), opts.timeoutMs ?? REQUEST_TIMEOUT_MS) : null
  if (ctrl)
    init.signal = ctrl.signal
  let res: Response
  try {
    res = await (opts.fetch ?? defaultFetch)(`${base}/${path}`, init)
  }
  catch (e) {
    if ((e as { name?: string })?.name === 'AbortError')
      throw new AutoblowError('timeout', MESSAGES.timeout)
    throw new AutoblowError('network', MESSAGES.network)
  }
  finally {
    if (timer !== null)
      clearTimeout(timer)
  }
  if (!res.ok)
    throw await errorFor(res, token)
  try {
    const text = await res.text()
    return (text ? JSON.parse(text) : {}) as T
  }
  catch {
    throw new AutoblowError('server', 'Autoblow\'s server sent an answer playhound couldn\'t read.', res.status)
  }
}

// ─── Discovery ────────────────────────────────────────────────────────────────

/** Trimmed, or null when it can't be one: the SDK wants at least 5 characters, and a token has no spaces. */
export function cleanToken(raw: string): string | null {
  const t = raw.trim()
  return t.length >= 5 && t.length <= 200 && !/\s/.test(t) ? t : null
}

/** https://<cluster> without a trailing slash, or null unless it is an https host under autoblowapi.com. */
export function clusterBase(cluster: string): string | null {
  const raw = /^[a-z][\w+.-]*:\/\//i.test(cluster) ? cluster : `https://${cluster}`
  let u: URL
  try {
    u = new URL(raw)
  }
  catch {
    return null
  }
  const host = u.hostname.toLowerCase()
  if (u.protocol !== 'https:' || (host !== AUTOBLOW_DOMAIN && !host.endsWith(`.${AUTOBLOW_DOMAIN}`)))
    return null
  return `https://${u.host}`
}

interface Connected {
  connected?: boolean
  cluster?: string
  deviceType?: string
}

/**
 * Which cluster the device is on, and what it is. An offline device and a
 * wrong token look the same here ({connected: false}): both are 'offline'.
 */
export async function discover(token: string, fetchFn?: FetchLike): Promise<AutoblowLink> {
  const discovery = new URL(AUTOBLOW_DISCOVERY)
  const c = await autoblowRequest<Connected>(discovery.origin, discovery.pathname.slice(1), token, { fetch: fetchFn })
  if (!c?.connected || !c.cluster)
    throw new AutoblowError('offline', MESSAGES.offline)
  const base = clusterBase(c.cluster)
  if (!base)
    throw new AutoblowError('server', MESSAGES.badCluster)
  if (c.deviceType)
    return { base, deviceType: String(c.deviceType) }
  // Older answers leave the type out; the cluster itself knows (as the SDK does).
  const again = await autoblowRequest<Connected>(base, 'autoblow/connected', token, { fetch: fetchFn })
  if (!again?.connected || !again.deviceType)
    throw new AutoblowError('offline', MESSAGES.offline)
  return { base, deviceType: String(again.deviceType) }
}

/** What playhound makes of a device type: one it drives, the Ultra (not yet), or something else. */
export function kindOf(deviceType: string): AutoblowKind | 'ultra' | null {
  const t = deviceType.toLowerCase()
  if (t === 'vacuglide' || t === 'vacupump')
    return t
  if (t.includes('ultra'))
    return 'ultra'
  return null
}

/** The device's button presses while online (VacuGlide), as server-sent events. The URL carries the token: never log it. */
export function eventsUrl(base: string, token: string): string {
  const u = new URL('/events/stream', base)
  u.searchParams.set('deviceToken', token)
  return u.toString()
}

// ─── Modes ────────────────────────────────────────────────────────────────────

/** The SDK's numeric mode codes, in case a state comes with a number instead of a name. */
const GLIDE_MODES: Record<number, string> = {
  41: 'LOCAL_SCRIPT_PLAYING',
  42: 'LOCAL_SCRIPT_PAUSED',
  43: 'TARGET_SPEED_PLAYING',
  44: 'TARGET_SPEED_PAUSED',
  50: 'ONLINE_CONNECTED',
  60: 'SYNC_SCRIPT_PLAYING',
  70: 'SYNC_SCRIPT_PAUSED',
  130: 'SETUP',
  140: 'LOADING_SETUP',
  141: 'LOADING_INTERACTIVE',
  150: 'FIRMWARE_UPDATING',
  500: 'ERROR',
  510: 'ERROR_MOTOR_STUCK',
  511: 'ERROR_MOTOR_OVERRUN',
}

const PUMP_MODES: Record<number, string> = {
  0: 'IDLE',
  10: 'MANUAL',
  20: 'WORKOUTS',
  21: 'WORKOUTS_PAUSED',
  30: 'PULSE',
  31: 'PULSE_PAUSED',
  40: 'STROKE',
  41: 'STROKE_PAUSED',
  60: 'SYNC_PLAYING',
  61: 'SYNC_PAUSED',
  90: 'EMERGENCY_STOP',
  150: 'FIRMWARE_UPDATING',
}

export function modeName(kind: AutoblowKind, mode: unknown): string | null {
  if (typeof mode === 'string')
    return mode || null
  if (typeof mode === 'number')
    return (kind === 'vacuglide' ? GLIDE_MODES : PUMP_MODES)[mode] ?? `MODE_${mode}`
  return null
}

/** The glide's motor turning on its own (a local or synced script, or a speed). */
export function glideRunning(mode: string | null): boolean {
  return mode === 'TARGET_SPEED_PLAYING' || mode === 'LOCAL_SCRIPT_PLAYING' || mode === 'SYNC_SCRIPT_PLAYING'
}

/** A mode in which the device can't be driven, said plainly; null when it can. */
export function modeProblem(kind: AutoblowKind, mode: string | null): string | null {
  switch (mode) {
    case 'ERROR_MOTOR_STUCK': return 'The VacuGlide\'s motor got stuck, so it stopped.'
    case 'ERROR_MOTOR_OVERRUN': return 'The VacuGlide stopped after running 4 hours without a pause.'
    case 'ERROR': return `The ${KIND_NAME[kind]} reports an error.`
    case 'EMERGENCY_STOP': return 'The VacuPump is in emergency stop.'
    case 'FIRMWARE_UPDATING': return `The ${KIND_NAME[kind]} is updating its firmware.`
    case 'SETUP':
    case 'LOADING_SETUP': return 'The VacuGlide is in WiFi setup.'
  }
  return null
}

// ─── The request budget ───────────────────────────────────────────────────────

/**
 * Autoblow allows 160 requests a minute per token. playhound keeps to 90 for
 * everything it chooses to send (speed changes, health reads), so another
 * app or a browser tab on the same token still has room; stops don't count
 * against that and may use the rest.
 */
export const RATE_BUDGET = { windowMs: 60_000, soft: 90 }
/** After a 429: nothing but stops for this long, doubling each time, to a minute. */
export const RATE_BACKOFF = { firstMs: 15_000, maxMs: 60_000 }

export interface RateBudget {
  /** May a request go now? Records it if so. A stop (`urgent`) always may, rate-limited or not. */
  take: (now: number, urgent?: boolean) => boolean
  /** Requests in the last minute. */
  used: (now: number) => number
  /** A 429 came back: wait. Returns how long. */
  limited: (now: number, retryAfterMs?: number | null) => number
  /** A request went through: the next 429 waits the shortest time again. */
  ok: () => void
  /** How long the back-off still has to go, ms (0 when free). */
  pausedFor: (now: number) => number
}

export function createRateBudget(opts: { windowMs?: number, soft?: number } = {}): RateBudget {
  const windowMs = opts.windowMs ?? RATE_BUDGET.windowMs
  const soft = opts.soft ?? RATE_BUDGET.soft
  const sent: number[] = []
  let pausedUntil = 0
  let streak = 0
  const prune = (now: number) => {
    while (sent.length && sent[0]! <= now - windowMs)
      sent.shift()
  }
  return {
    take(now, urgent = false) {
      prune(now)
      if (!urgent && (now < pausedUntil || sent.length >= soft))
        return false
      sent.push(now)
      return true
    },
    used(now) {
      prune(now)
      return sent.length
    },
    limited(now, retryAfterMs = null) {
      const wait = Math.min(RATE_BACKOFF.maxMs, Math.max(retryAfterMs ?? 0, RATE_BACKOFF.firstMs * 2 ** streak))
      streak = Math.min(streak + 1, 4)
      pausedUntil = Math.max(pausedUntil, now + wait)
      return wait
    },
    ok() {
      streak = 0
    },
    pausedFor(now) {
      return Math.max(0, pausedUntil - now)
    },
  }
}
