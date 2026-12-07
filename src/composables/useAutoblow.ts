import type { AutoblowInfo, AutoblowKind, AutoblowLink, GlideState, PumpState } from '~/lib/autoblow'
import type { Sent } from '~/lib/autoblowDrive'
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, reactive, readonly, ref, watch } from 'vue'
import {
  AutoblowError,
  autoblowRequest,
  cleanToken,
  createRateBudget,
  discover,
  eventsUrl,
  GLIDE_ROUTES,
  glideRunning,
  KIND_NAME,
  kindOf,
  MESSAGES,
  modeName,
  modeProblem,
  PUMP_ROUTES,
  scrub,
} from '~/lib/autoblow'
import {
  clampMaxSpeed,
  clampMaxVacuum,
  createPaceMeter,
  GLIDE_MAX_SPEED,
  GLIDE_TEST,
  glideWant,
  HOLD_STOP_MS,
  LIVE_MS,
  NOTHING_SENT,
  PUMP_HOLD_MS,
  PUMP_MAX_VACUUM,
  PUMP_TEST,
  PUMP_VENT_MS,
  pumpWant,
  RETRY_MS,
  stepGlide,
  stepPump,
  VALVE_PULSE_MS,
  wireKpa,
} from '~/lib/autoblowDrive'
import { KEYS } from '~/lib/persist'
import { usePlayerStore } from '~/stores/playerStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { addAxisListener } from './useTCode'

/**
 * Autoblow's VacuGlide 2 and VacuPump over Autoblow's cloud (experimental,
 * not tried on a real device yet). The requests are lib/autoblow.ts; what the
 * motion makes each device do is lib/autoblowDrive.ts. This is the link and
 * a 100 ms clock.
 *
 * Paste the device token, connect: discovery says which cluster and which
 * device; its info and state are read; nothing more is sent until Start
 * (never remembered). A VacuGlide found turning on its own is stopped.
 *
 * Safety:
 * - Stop needs the internet and Autoblow's server. If either goes, the
 *   device keeps its last speed or vacuum until it is stopped on the device.
 *   The panel says so.
 * - Stop, panic (autoblowPanic, from useSafety), the idle cut-off, the
 *   device's mode button, disconnecting and closing playhound stop it
 *   (closing: a keepalive request, best effort). Pausing, the video ending
 *   and the motion holding still stop the motor / let the vacuum out too,
 *   but leave it started, the way a stroker carries on when play resumes.
 * - A stop goes at once, queued behind a request already going, and is tried
 *   again every 1.5 s while it fails (a 429 included).
 * - The VacuPump: stopping manual mode keeps the vacuum, so every stop sets
 *   the target to 0 first, then stops manual mode 3 s later (Autoblow's own
 *   example).
 * - The VacuGlide's valves (stroke length) only move from the two buttons,
 *   one short pulse each; a lost answer to the open still sends the close.
 * - Health: the state is read every 5 s while nothing else goes. A 502 (out
 *   of online mode) loses the device at once, three other failures in a row
 *   too; nothing reconnects or restarts by itself.
 * - At most 90 requests a minute go by choice (lib/autoblow RATE_BUDGET);
 *   after a 429 only stops go until the back-off is over.
 *
 * The token is full control of the device: never logged, never in a message.
 */

export interface AutoblowSettings {
  /** VacuGlide: the speed the fastest strokes get, %. */
  maxSpeed: number
  /** VacuPump: the deepest vacuum, kPa below the room. */
  maxVacuum: number
}

export const AUTOBLOW_DEFAULTS: AutoblowSettings = {
  maxSpeed: GLIDE_MAX_SPEED.default,
  maxVacuum: PUMP_MAX_VACUUM.default,
}

export type AutoblowStatus = 'idle' | 'connecting' | 'connected' | 'lost'
export type AutoblowStopReason = 'panic' | 'idle' | 'button' | 'device' | 'link' | 'offline'

const CLOCK_MS = 100
/** Reading the state while nothing else goes: 12 a minute. */
const HEALTH_MS = 5000
/** Failures in a row (other than 502, which is at once) before the device counts as lost. */
const MAX_FAILURES = 3
/** A stop that keeps failing is tried this many times, RETRY_MS apart. */
const STOP_ATTEMPTS = 20
/** The device's speed buttons move Max speed this much. */
const BUTTON_STEP = 10
/** Event stream errors before it is given up for this connection (each reconnect is a request). */
const EVENT_ERRORS = 3

// ─── Shared state (one device for the whole app) ─────────────────────────────

let settingsRef: ReturnType<typeof useLocalStorage<AutoblowSettings>> | null = null
let tokenRef: ReturnType<typeof useLocalStorage<string>> | null = null
function stored() {
  // In a scope of their own: made inside a panel, they must outlive it.
  if (!settingsRef || !tokenRef) {
    effectScope(true).run(() => {
      settingsRef = useLocalStorage<AutoblowSettings>(KEYS.autoblow.key, { ...AUTOBLOW_DEFAULTS }, { mergeDefaults: true })
      tokenRef = useLocalStorage<string>(KEYS.autoblowToken.key, '')
    })
  }
  return { settings: settingsRef!, token: tokenRef! }
}

const state = reactive({
  status: 'idle' as AutoblowStatus,
  kind: null as AutoblowKind | null,
  error: null as string | null,
  /** Something worth knowing that isn't a failure (a firmware update due). */
  note: null as string | null,
  /** The device's mode as it last said (ONLINE_CONNECTED, TARGET_SPEED_PLAYING, MANUAL…). */
  mode: null as string | null,
  /** VacuGlide: the speed last confirmed, %. */
  speed: 0,
  /** VacuPump: the target last confirmed, kPa below the room. */
  vacuum: 0,
  /** VacuPump: what it measured, kPa below the room, when it said. */
  measured: null as number | null,
  valves: { longer: false, shorter: false },
  /** A valve press is under way. */
  pulsing: false,
  /** The stroke is moving. */
  live: false,
  /** VacuPump: letting the vacuum out. */
  venting: false,
  /** Backed off after a 429, ms still to go. */
  rateWaitMs: 0,
  /** Requests in the last minute. */
  used: 0,
})

/** Started by the user and not stopped since. Deliberately not persisted. */
const armed = ref(false)
const testing = ref(false)
const stoppedBy = ref<AutoblowStopReason | null>(null)

let link: AutoblowLink | null = null
/** The token connected with: what was pasted may change meanwhile. */
let token = ''
const budget = createRateBudget()
const meter = createPaceMeter()
/** The last command issued (speed %, or vacuum kPa), counted as done until it fails. */
let sent: Sent = NOTHING_SENT
let seq = 0
/** Stops (or 0 targets) queued or going. */
let stopping = 0
/** VacuPump: manual mode was started this session. */
let pumpManual = false
/** VacuPump: the latest release; an older one finishing doesn't end the newer one's "letting out". */
let releaseGen = 0
/** Anything was commanded since connecting: closing then sends a stop. */
let drove = false
let failures = 0
let lastRequestAt = Number.NEGATIVE_INFINITY
let inFlight = 0
let ops: Promise<unknown> = Promise.resolve()
let clock: ReturnType<typeof setInterval> | null = null
let testUntil = 0
let events: EventSource | null = null
let eventErrors = 0
let unlisten: (() => void) | null = null

let safety: ReturnType<typeof useSafetyStore> | null = null
let control: ReturnType<typeof useSessionControlStore> | null = null

const wait = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

function onAxis(channel: string, position: number) {
  if (channel === 'L0')
    meter.add(position, performance.now())
}

// ─── Requests, one at a time ─────────────────────────────────────────────────

type Reply = Partial<GlideState & PumpState>

/** Queued behind whatever is going. The budget is the caller's to check. */
function request<T>(path: string, opts: { body?: unknown, read?: boolean } = {}): Promise<T> {
  const l = link
  const t = token
  if (!l)
    return Promise.reject(new AutoblowError('offline', MESSAGES.offline))
  inFlight++
  const p = ops.then(() => {
    lastRequestAt = performance.now()
    return autoblowRequest<T>(l.base, path, t, { method: opts.read ? 'GET' : 'PUT', body: opts.body })
  }).then((r) => {
    if (link === l) {
      failures = 0
      budget.ok()
      if (state.error && state.status === 'connected')
        state.error = null
    }
    return r
  }).finally(() => {
    inFlight--
  })
  ops = p.catch(() => {})
  return p
}

function applyState(r: Reply | null | undefined) {
  const kind = state.kind
  if (!r || typeof r !== 'object' || !kind)
    return
  const mode = modeName(kind, r.operationalMode)
  if (mode)
    state.mode = mode
  if (kind === 'vacuglide') {
    if (typeof r.strokePlusValve === 'boolean')
      state.valves.longer = r.strokePlusValve
    if (typeof r.strokeMinusValve === 'boolean')
      state.valves.shorter = r.strokeMinusValve
  }
  else if (typeof r.currentVacuumKpa === 'number' && Number.isFinite(r.currentVacuumKpa)) {
    state.measured = Math.round(Math.max(0, -r.currentVacuumKpa) * 10) / 10
  }
  const problem = modeProblem(kind, mode)
  if (problem) {
    state.error = problem
    if (armed.value || testing.value)
      autoblowStop('device')
  }
}

function failed(e: unknown) {
  if (!link)
    return
  const err = e instanceof AutoblowError ? e : new AutoblowError('network', MESSAGES.network)
  const now = performance.now()
  if (err.kind === 'rate') {
    budget.limited(now, err.retryAfterMs)
    state.rateWaitMs = budget.pausedFor(now)
    return
  }
  if (err.kind === 'offline' || err.kind === 'refused') {
    lose(err.kind === 'offline' ? 'offline' : 'link', err.kind === 'refused' ? err.message : null)
    return
  }
  state.error = err.message
  if (++failures >= MAX_FAILURES)
    lose('link', null)
}

/** Issue a command: counted as done at once, set back to unknown if it fails (and nothing newer went meanwhile). */
function command(value: number, path: string, body: unknown, now: number) {
  const mine = ++seq
  sent = { value, at: now, ok: true }
  drove = true
  const isStop = value === 0
  if (isStop)
    stopping++
  request<Reply>(path, { body }).then((r) => {
    if (state.kind === 'vacuglide')
      state.speed = value
    else
      state.vacuum = value
    applyState(r)
  }, (e) => {
    if (mine === seq)
      sent = { value: null, at: performance.now(), ok: false }
    failed(e)
  }).finally(() => {
    if (isStop)
      stopping = Math.max(0, stopping - 1)
  })
}

function glideStop(now: number) {
  budget.take(now, true)
  command(0, GLIDE_ROUTES.stop, undefined, now)
}

function pumpTarget(kpa: number, now: number) {
  budget.take(now, kpa === 0)
  command(kpa, PUMP_ROUTES.target, { targetVacuumKpa: wireKpa(kpa) }, now)
}

// ─── The 100 ms clock ────────────────────────────────────────────────────────

function ensureClock() {
  if (clock === null)
    clock = setInterval(tick, CLOCK_MS)
}

function stopClock() {
  if (clock !== null)
    clearInterval(clock)
  clock = null
}

function tick() {
  if (!link) {
    stopClock()
    return
  }
  const now = performance.now()
  if ((armed.value || testing.value) && safety?.panicked) {
    autoblowPanic()
    return
  }
  const paused = budget.pausedFor(now)
  if (paused !== state.rateWaitMs)
    state.rateWaitMs = paused
  const used = budget.used(now)
  if (used !== state.used)
    state.used = used
  const heard = meter.heardAgo(now) <= LIVE_MS
  const live = heard && meter.movedAgo(now) < (state.kind === 'vacupump' ? PUMP_HOLD_MS : HOLD_STOP_MS)
  if (live !== state.live)
    state.live = live
  if (testing.value && now >= testUntil)
    endTest()

  drive(now, heard)

  if (inFlight === 0 && now - lastRequestAt >= HEALTH_MS && budget.take(now)) {
    const route = state.kind === 'vacuglide' ? GLIDE_ROUTES.state : PUMP_ROUTES.state
    request<Reply>(route, { read: true }).then(applyState, failed)
  }
}

function drive(now: number, heard: boolean) {
  const s = stored().settings.value
  const input = { armed: armed.value, live: heard, movedAgoMs: meter.movedAgo(now), pace: meter.pace(now) }
  if (state.kind === 'vacuglide') {
    const max = clampMaxSpeed(s.maxSpeed)
    const want = testing.value ? Math.min(GLIDE_TEST.speed, max) : glideWant(input, max)
    const cmd = stepGlide(sent, want, now)
    if (!cmd)
      return
    if (cmd.kind === 'stop') {
      if (!stopping)
        glideStop(now)
    }
    // A speed only on a quiet link: never a pile of them behind a slow one.
    else if (inFlight === 0 && budget.take(now)) {
      command(cmd.speed, GLIDE_ROUTES.speed, { targetSpeed: cmd.speed }, now)
    }
    return
  }
  if (state.kind !== 'vacupump' || !pumpManual)
    return
  const max = clampMaxVacuum(s.maxVacuum)
  const want = testing.value ? Math.min(PUMP_TEST.kpa, max) : pumpWant(input, control?.effectiveIntensity ?? 0, max)
  const next = stepPump(sent, want, now)
  if (next === null)
    return
  if (next === 0) {
    if (!stopping)
      pumpTarget(0, now)
  }
  else if (inFlight === 0 && budget.take(now)) {
    pumpTarget(next, now)
  }
}

// ─── Sessions ────────────────────────────────────────────────────────────────

/** VacuPump: target 0, then manual mode, so it holds nothing until the motion asks. */
async function beginPump(): Promise<boolean> {
  const now = performance.now()
  budget.take(now, true)
  budget.take(now, true)
  sent = { value: 0, at: now, ok: true }
  drove = true
  // A release still under way leaves the pump to this session (it checks pumpManual).
  releaseGen++
  state.venting = false
  try {
    applyState(await request<Reply>(PUMP_ROUTES.target, { body: { targetVacuumKpa: 0 } }))
    applyState(await request<Reply>(PUMP_ROUTES.start))
  }
  catch (e) {
    failed(e)
    if (!state.error)
      state.error = 'The VacuPump didn\'t start. Try again.'
    return false
  }
  if (state.mode && state.mode !== 'MANUAL') {
    state.error = 'The VacuPump didn\'t switch to manual mode, so playhound left it alone.'
    return false
  }
  pumpManual = true
  return true
}

/**
 * VacuPump: let the vacuum out (target 0), then stop manual mode once it
 * has had PUMP_VENT_MS; stopping alone would keep the vacuum. The 0 is
 * tried again while it fails (a 429 or a timeout), and the whole thing
 * carries on over the captured link if playhound disconnects meanwhile.
 */
async function releasePump() {
  const l = link
  const t = token
  if (!l)
    return
  pumpManual = false
  state.venting = true
  const gen = ++releaseGen
  sent = { value: 0, at: performance.now(), ok: true }
  ++seq
  stopping++
  const on = () => link === l
  const put = (path: string, body?: unknown) => {
    budget.take(performance.now(), true)
    return on() ? request<Reply>(path, { body }) : autoblowRequest<Reply>(l.base, path, t, { method: 'PUT', body })
  }
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await put(PUMP_ROUTES.target, { targetVacuumKpa: 0 })
        if (on()) {
          state.vacuum = 0
          applyState(r)
        }
        break
      }
      catch (e) {
        if (on())
          failed(e)
        const kind = (e as AutoblowError)?.kind
        // Out of online mode the server can't reach it: the panel says to use the hand button.
        if (kind === 'offline' || kind === 'refused' || attempt >= STOP_ATTEMPTS || (link !== l && link !== null))
          return
        await wait(RETRY_MS)
        // Started again meanwhile: that session has the pump now.
        if (on() && pumpManual)
          return
      }
    }
    await wait(PUMP_VENT_MS)
    if (on() && pumpManual)
      return
    try {
      const r = await put(PUMP_ROUTES.stop)
      if (on())
        applyState(r)
    }
    catch {}
  }
  finally {
    stopping = Math.max(0, stopping - 1)
    if (gen === releaseGen)
      state.venting = false
  }
}

/** VacuGlide: close whichever valve may be open (after a Stop or panic during a press). */
function closeValves() {
  const l = link
  if (!l || state.kind !== 'vacuglide')
    return
  const open: string[] = []
  if (state.valves.longer || state.pulsing)
    open.push(GLIDE_ROUTES.longer)
  if (state.valves.shorter || state.pulsing)
    open.push(GLIDE_ROUTES.shorter)
  for (const path of open) {
    budget.take(performance.now(), true)
    request<Reply>(path, { body: { valveState: false } }).then(applyState, failed)
  }
}

/** Off: the motor stops, or the vacuum goes out. `always` sends it even when it should already be off (panic, Stop). */
function endSession(always: boolean) {
  armed.value = false
  testing.value = false
  if (!link)
    return
  const now = performance.now()
  if (state.kind === 'vacuglide') {
    if ((always && drove) || (sent.value !== 0 && !stopping))
      glideStop(now)
    if (always)
      closeValves()
  }
  else if (pumpManual || (always && drove)) {
    void releasePump()
  }
}

function endTest() {
  testing.value = false
  if (state.kind === 'vacupump' && pumpManual && !armed.value)
    void releasePump()
}

/**
 * Panic: stop at once, and off until Start. Safe to call at any time,
 * connected or not.
 */
export function autoblowPanic() {
  const was = armed.value || testing.value
  endSession(true)
  if (was)
    stoppedBy.value = 'panic'
}

/** Stop: the motor stops or the vacuum goes out. Start brings it back. */
export function autoblowStop(reason: AutoblowStopReason | null = null) {
  const was = armed.value || testing.value
  endSession(reason === null || reason === 'panic' || reason === 'button')
  if (was || reason === null)
    stoppedBy.value = reason
}

// ─── The link ────────────────────────────────────────────────────────────────

function openEvents() {
  const l = link
  if (!l || state.kind !== 'vacuglide' || typeof EventSource === 'undefined')
    return
  let es: EventSource
  try {
    // The URL carries the token: never log it.
    es = new EventSource(eventsUrl(l.base, token))
  }
  catch {
    return
  }
  budget.take(performance.now(), true)
  events = es
  eventErrors = 0
  es.addEventListener('connected', () => {
    eventErrors = 0
  })
  // A short press of the mode button stops it (holding it leaves online mode).
  es.addEventListener('mode-button-pressed', () => {
    if (armed.value || testing.value)
      autoblowStop('button')
  })
  const nudge = (d: number) => {
    const s = stored().settings
    s.value = { ...s.value, maxSpeed: clampMaxSpeed(clampMaxSpeed(s.value.maxSpeed) + d) }
  }
  es.addEventListener('speed-plus-button-pressed', () => nudge(BUTTON_STEP))
  es.addEventListener('speed-minus-button-pressed', () => nudge(-BUTTON_STEP))
  es.onerror = () => {
    // It reconnects by itself, and each try is a request: not for long.
    budget.take(performance.now(), true)
    if (++eventErrors >= EVENT_ERRORS)
      closeEvents()
  }
}

function closeEvents() {
  events?.close()
  events = null
}

function resetDevice() {
  armed.value = false
  testing.value = false
  pumpManual = false
  stopping = 0
  sent = NOTHING_SENT
  failures = 0
  drove = false
  closeEvents()
  stopClock()
  unlisten?.()
  unlisten = null
  state.live = false
  state.speed = 0
  state.vacuum = 0
  state.measured = null
  state.valves = { longer: false, shorter: false }
  state.pulsing = false
  state.rateWaitMs = 0
}

const LOST: Record<AutoblowKind, { offline: string, link: string }> = {
  vacuglide: {
    offline: 'The VacuGlide left online mode. Check that it stopped. To go on, hold its mode (play) button about 2.5 s and connect again.',
    link: 'Autoblow\'s server stopped answering, so playhound stopped trying. Check that the VacuGlide stopped; if not, stop it on the device.',
  },
  vacupump: {
    offline: 'The VacuPump left its Online screen. If there is still vacuum, press the hand button on the pump to let it out.',
    link: 'Autoblow\'s server stopped answering, so playhound stopped trying. If there is still vacuum, press the hand button on the pump to let it out.',
  },
}

/** The device is gone: stop trying, say what to check. Nothing reconnects or restarts by itself. */
function lose(why: 'offline' | 'link', message: string | null) {
  const l = link
  const t = token
  const kind = state.kind
  const was = armed.value || testing.value
  const drive = drove
  link = null
  // One last try, unless it left online mode (the server can't reach it then).
  if (why === 'link' && l && drive && kind) {
    const path = kind === 'vacuglide' ? GLIDE_ROUTES.stop : PUMP_ROUTES.target
    void autoblowRequest(l.base, path, t, { method: 'PUT', body: kind === 'vacupump' ? { targetVacuumKpa: 0 } : undefined }).catch(() => {})
  }
  resetDevice()
  state.venting = false
  state.status = 'lost'
  if (was)
    stoppedBy.value = why
  state.error = message ?? (kind ? LOST[kind][why] : MESSAGES.offline)
}

function explain(e: unknown): string {
  return e instanceof AutoblowError ? e.message : MESSAGES.network
}

async function connect() {
  if (state.status === 'connecting')
    return
  const { token: pasted } = stored()
  const t = cleanToken(pasted.value)
  if (!t) {
    state.error = MESSAGES.badToken
    return
  }
  if (link)
    await disconnect()
  if (pasted.value !== t)
    pasted.value = t
  state.status = 'connecting'
  state.error = null
  state.note = null
  stoppedBy.value = null
  // The same budget across reconnects: Autoblow counts per token, per minute.
  try {
    const now = performance.now()
    budget.take(now, true)
    const found = await discover(t)
    const kind = kindOf(found.deviceType)
    if (kind === 'ultra')
      throw new AutoblowError('unsupported', 'The Autoblow Ultra isn\'t supported yet: playhound drives the VacuGlide and the VacuPump.')
    if (!kind) {
      const name = scrub(found.deviceType, t).replace(/[^\w .-]/g, '').slice(0, 40) || 'device'
      throw new AutoblowError('unsupported', `This is a ${name}, which playhound doesn't support yet. It drives the VacuGlide and the VacuPump.`)
    }
    const routes = kind === 'vacuglide' ? GLIDE_ROUTES : PUMP_ROUTES
    budget.take(performance.now(), true)
    const info = await autoblowRequest<AutoblowInfo>(found.base, routes.info, t)
    budget.take(performance.now(), true)
    const st = await autoblowRequest<Reply>(found.base, routes.state, t)

    resetDevice()
    link = found
    token = t
    state.kind = kind
    state.mode = null
    applyState(st)
    if (info?.firmwareStatus === 'UPDATE_REQUIRED')
      state.note = `The ${KIND_NAME[kind]} needs a firmware update, from Autoblow's app.`
    // Found turning on its own (another app left it going): stopped at once.
    sent = kind === 'vacuglide' && glideRunning(state.mode)
      ? { value: null, at: Number.NEGATIVE_INFINITY, ok: true }
      : { value: 0, at: Number.NEGATIVE_INFINITY, ok: true }
    if (sent.value === null)
      drove = true
    lastRequestAt = performance.now()
    meter.reset()
    unlisten = addAxisListener(onAxis)
    state.status = 'connected'
    openEvents()
    ensureClock()
  }
  catch (e) {
    state.status = 'idle'
    state.kind = null
    state.error = explain(e)
  }
}

async function disconnect() {
  const l = link
  const kind = state.kind
  const wasDriven = drove
  if (l && wasDriven) {
    const now = performance.now()
    armed.value = false
    testing.value = false
    if (kind === 'vacuglide') {
      glideStop(now)
      // Give the stop a moment to go out before the link is let go.
      await Promise.race([ops, new Promise(r => setTimeout(r, 1500))])
    }
    else if (kind === 'vacupump') {
      // Target 0 now; manual mode stops 3 s later on the captured link.
      void releasePump()
      await Promise.race([ops, new Promise(r => setTimeout(r, 1500))])
    }
  }
  link = null
  resetDevice()
  stoppedBy.value = null
  state.status = 'idle'
  state.kind = null
  state.mode = null
  state.error = null
  state.note = null
}

// ─── Composable ──────────────────────────────────────────────────────────────

let started = false
function setup() {
  safety = useSafetyStore()
  control = useSessionControlStore()
  const player = usePlayerStore()

  // Paused or ended: the motor stops / the vacuum goes out now, not when the
  // positions have been missing a while. Still started: play carries on.
  watch(() => player.isPlaying, (playing, was) => {
    if (was && !playing && link) {
      meter.reset()
      tick()
    }
  })

  if (typeof window !== 'undefined') {
    // Closing or reloading: a stop that outlives the page (keepalive). Best
    // effort; the VacuPump gets target 0 (venting), since stopping manual
    // mode before the vacuum is out would keep it.
    window.addEventListener('pagehide', () => {
      const l = link
      if (!l || !drove || !state.kind)
        return
      const pump = state.kind === 'vacupump'
      void autoblowRequest(l.base, pump ? PUMP_ROUTES.target : GLIDE_ROUTES.stop, token, {
        method: 'PUT',
        body: pump ? { targetVacuumKpa: 0 } : undefined,
        keepalive: true,
      }).catch(() => {})
    })
  }
}

export function useAutoblow() {
  if (!started) {
    started = true
    effectScope(true).run(setup)
  }
  const { settings: s, token: pasted } = stored()

  /** Start: follows the motion until stopped. Only while connected, not panicked, and not in an error mode. */
  async function start(): Promise<boolean> {
    state.error = null
    if (safety?.panicked) {
      state.error = 'Panic is on. Resume first.'
      return false
    }
    if (!link || !state.kind) {
      state.error = 'Connect first.'
      return false
    }
    const problem = modeProblem(state.kind, state.mode)
    if (problem) {
      state.error = problem
      return false
    }
    if (testing.value)
      endTest()
    stoppedBy.value = null
    if (state.kind === 'vacupump' && !pumpManual) {
      if (!(await beginPump()))
        return false
      // Panic or a disconnect may have come meanwhile.
      if (safety?.panicked || !link) {
        if (link)
          void releasePump()
        return false
      }
    }
    armed.value = true
    drove = true
    return true
  }

  /** A few gentle seconds, while nothing plays: to check the link works. */
  async function test(): Promise<boolean> {
    state.error = null
    if (!link || !state.kind || armed.value || testing.value)
      return false
    if (safety?.panicked) {
      state.error = 'Panic is on. Resume first.'
      return false
    }
    if (state.live || meter.heardAgo(performance.now()) <= LIVE_MS) {
      state.error = 'The test runs while nothing plays. Pause first.'
      return false
    }
    const problem = modeProblem(state.kind, state.mode)
    if (problem) {
      state.error = problem
      return false
    }
    if (state.kind === 'vacupump' && !pumpManual && !(await beginPump()))
      return false
    if (!link || safety?.panicked)
      return false
    stoppedBy.value = null
    testing.value = true
    drove = true
    testUntil = performance.now() + (state.kind === 'vacuglide' ? GLIDE_TEST.ms : PUMP_TEST.ms)
    return true
  }

  /** VacuGlide: one short valve pulse, longer or shorter stroke. Only ever from a button. */
  async function pulseValve(which: 'longer' | 'shorter') {
    const l = link
    const t = token
    if (!l || state.kind !== 'vacuglide' || state.pulsing || safety?.panicked)
      return
    const path = which === 'longer' ? GLIDE_ROUTES.longer : GLIDE_ROUTES.shorter
    state.pulsing = true
    drove = true
    try {
      budget.take(performance.now(), true)
      applyState(await request<Reply>(path, { body: { valveState: true } }))
      await new Promise(r => setTimeout(r, VALVE_PULSE_MS))
    }
    catch (e) {
      failed(e)
    }
    finally {
      // Closed whatever happened: a lost answer may still have opened it.
      for (let i = 0; i < 3; i++) {
        try {
          budget.take(performance.now(), true)
          const r = link === l
            ? await request<Reply>(path, { body: { valveState: false } })
            : await autoblowRequest<Reply>(l.base, path, t, { method: 'PUT', body: { valveState: false } })
          if (link === l)
            applyState(r)
          break
        }
        catch (e) {
          if (link === l)
            failed(e)
          if ((e as AutoblowError)?.kind === 'offline')
            break
          await new Promise(r => setTimeout(r, RETRY_MS))
        }
      }
      state.pulsing = false
    }
  }

  function setMaxSpeed(v: number) {
    s.value = { ...s.value, maxSpeed: clampMaxSpeed(v) }
  }

  function setMaxVacuum(v: number) {
    s.value = { ...s.value, maxVacuum: clampMaxVacuum(v) }
  }

  const connected = computed(() => state.status === 'connected')

  /** For the panel: what it is doing, in one word. */
  const phase = computed<'off' | 'idle' | 'testing' | 'on' | 'waiting' | 'venting'>(() => {
    if (state.status !== 'connected')
      return 'off'
    if (testing.value)
      return 'testing'
    if (state.venting)
      return 'venting'
    if (!armed.value)
      return 'idle'
    return state.live ? 'on' : 'waiting'
  })

  return {
    autoblow: readonly(state),
    settings: s,
    token: pasted,
    armed,
    testing,
    connected,
    phase,
    stoppedBy,
    connect,
    disconnect,
    start,
    stop: () => autoblowStop(null),
    panic: autoblowPanic,
    test,
    pulseValve,
    setMaxSpeed,
    setMaxVacuum,
  }
}
