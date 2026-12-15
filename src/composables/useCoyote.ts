/// <reference types="web-bluetooth" />
import type { StrengthSync, Wave } from '~/lib/coyote'
import type { CoyoteMapping, StimState } from '~/lib/coyoteStim'
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, reactive, readonly, ref, watch } from 'vue'
import { desktop } from '~/lib/browserApi'
import {
  B0_MS,
  COYOTE_BATTERY,
  COYOTE_BATTERY_SERVICE,
  COYOTE_NAME_PREFIX,
  COYOTE_NOTIFY,
  COYOTE_SERVICE,
  COYOTE_WRITE,
  createStrengthSync,
  encodeB0,
  encodeBF,
  onStrengthReport,
  parseB1,
  parseBattery,
  planStrength,
  SILENT_WAVE,
  STRENGTH_MAX,
} from '~/lib/coyote'
import { boxMoved, nextSpeedLevel, stepStim, STIM_OFF, strengthsOf, swapWaves, wavesFor, waveShare } from '~/lib/coyoteStim'
import { isLive, quietHolds, stepSwap } from '~/lib/estim'
import { KEYS } from '~/lib/persist'
import { MISSING } from '~/lib/platform'
import { createAxisModel } from '~/lib/recording'
import { useSafetyStore } from '~/stores/safetyStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { lastStimBreak, stimVideo } from './stimQuiet'
import { addAxisListener } from './useTCode'

/**
 * DG-LAB Coyote 3 over Bluetooth (experimental, not tried on a real box
 * yet): the stroke as two channels of e-stim. The bytes are lib/coyote.ts;
 * the motion's waveforms and the safety rules are lib/coyoteStim.ts. This
 * is the link and the 100 ms clock.
 *
 * It follows the same feed as e-stim audio (useEstim): every position sent
 * toward the devices on L0 (addAxisListener), the intensity knob and edges
 * (effectiveIntensity), panic.
 *
 * Safety:
 * - Connecting sets the box's soft limits (BF) to the user's max, then both
 *   strengths to 0 with a silent waveform. Nothing more until Start, and
 *   Start is never remembered.
 * - While started, a B0 goes every 100 ms: strength rises slowly to the max
 *   and holds; the waveform is silent unless the stroke moves, starts from
 *   silence slowly, and falls fast (coyoteStim stepStim).
 * - Stop, panic (coyotePanic, from useSafety), the page going out of sight,
 *   the link failing and closing all set both strengths to 0 with a silent
 *   waveform at once, then keep sending silence until the box says 0.
 * - A break in the video (a seek, a pause, the end, another video or none;
 *   stimQuiet) silences the waveform from the next update, as e-stim audio
 *   goes quiet: silent until the video plays again, then the slow start from
 *   silence. The strengths stay where they are: they are the box's volume,
 *   and the waveform is what jumps with the video.
 * - "Swap A and B" crossfades the waveforms between the channels (swapWaves);
 *   the strengths and maxes stay with their channel, and the electrodes on it.
 * - The box's wheels: its B1 reports are its real strength, shown as is;
 *   turned down, that is the new top until the max slider moves. The box
 *   itself will not go past the soft limit, and the max is never raised
 *   past what the box was last told (BF) either.
 */

export interface CoyoteSettings {
  /** The most each channel may get, the box's own steps (0–200). Also the box's soft limit. */
  maxA: number
  maxB: number
  mapping: CoyoteMapping
  /** A and B swapped: what A would get goes to B and back (swapWaves); each keeps its own max. */
  swap: boolean
}

export const COYOTE_DEFAULT_MAX = 20

export const COYOTE_DEFAULTS: CoyoteSettings = {
  maxA: COYOTE_DEFAULT_MAX,
  maxB: COYOTE_DEFAULT_MAX,
  mapping: 'balance',
  swap: false,
}

export type CoyoteStatus = 'unsupported' | 'idle' | 'connecting' | 'connected' | 'lost'
export type CoyoteStopReason = 'panic' | 'hidden' | 'link' | 'idle'

const supported = typeof navigator !== 'undefined' && !!navigator.bluetooth
/** Write failures in a row before the link counts as broken. */
const MAX_FAILURES = 5
/** Battery: seldom, and a failure ignored (Howl: a read next to the stream of writes can fail). */
const BATTERY_POLL_MS = 60_000
/** Once off, silent updates keep going at least this many times, and at most the second. */
const QUIET_MIN = 3
const QUIET_MAX = 30

// ─── Shared state (one box for the whole app) ────────────────────────────────

let settingsRef: ReturnType<typeof useLocalStorage<CoyoteSettings>> | null = null
function settings() {
  // In a scope of its own: made inside a panel, it must outlive the panel.
  settingsRef ??= effectScope(true).run(() => useLocalStorage<CoyoteSettings>(KEYS.coyote.key, { ...COYOTE_DEFAULTS }, { mergeDefaults: true }))!
  return settingsRef
}

const maxOf = (v: unknown) => Math.max(0, Math.min(STRENGTH_MAX, Math.round(Number(v) || 0)))
const MAPPINGS: CoyoteMapping[] = ['balance', 'together', 'split']
const mappingOf = (v: unknown): CoyoteMapping => (MAPPINGS.includes(v as CoyoteMapping) ? v as CoyoteMapping : 'balance')

const state = reactive({
  status: (supported ? 'idle' : 'unsupported') as CoyoteStatus,
  deviceName: null as string | null,
  error: null as string | null,
  battery: null as number | null,
  /** The box's strength per channel, as it last said (or as last told, when it did not answer). */
  boxA: null as number | null,
  boxB: null as number | null,
  /** What is going out, 0–1 of the max, per channel. */
  outA: 0,
  outB: 0,
  /** The stroke is moving. */
  live: false,
  /** Fading in: the waveform from silence, or the strength toward the max. */
  starting: false,
  /** The B0 clock is running (started, or still sending silence after a stop). */
  running: false,
})

/** Started by the user and not stopped since. Deliberately not persisted. */
const armed = ref(false)
const stoppedBy = ref<CoyoteStopReason | null>(null)

let device: BluetoothDevice | null = null
let writeCh: BluetoothRemoteGATTCharacteristic | null = null
let notifyCh: BluetoothRemoteGATTCharacteristic | null = null
let batteryCh: BluetoothRemoteGATTCharacteristic | null = null
/** B0 as a write without response when the box offers it (Howl, Game Hub); BF with one when it can. */
let quick = true
let confirmLimits = false
let userClosed = false
const watched = new WeakSet<BluetoothDevice>()

let stim: StimState = STIM_OFF
let sync: StrengthSync = createStrengthSync()
/** The soft limits the box was last sent: the app's own max never goes past them. */
let boxLimit = { a: 0, b: 0 }
let loop: ReturnType<typeof setInterval> | null = null
let batteryTimer: ReturnType<typeof setInterval> | null = null
let limitsTimer: ReturnType<typeof setTimeout> | null = null
let lastTick = 0
let quietTicks = 0
let failures = 0
let speed = 0
let lastPos: number | null = null
/** The last break in the video it went quiet for (lastStimBreak().seq), and since when the quiet holds (quietHolds; null: none). */
let breakSeen = 0
let quietFrom: number | null = null
/** How far A and B are swapped now, 0–1: it follows the setting as a crossfade (stepSwap). */
let swapK = 0

const stroke = createAxisModel()
let lastCommandAt = Number.NEGATIVE_INFINITY
let unlisten: (() => void) | null = null

let safety: ReturnType<typeof useSafetyStore> | null = null
let control: ReturnType<typeof useSessionControlStore> | null = null

function onAxis(channel: string, position: number, intervalMs: number) {
  if (channel !== 'L0')
    return
  const now = performance.now()
  stroke.command(position, intervalMs, now)
  lastCommandAt = now
}

// ─── GATT, one operation at a time ───────────────────────────────────────────

let ops: Promise<unknown> = Promise.resolve()
let inFlight = 0

/** The browser runs one GATT operation per device at a time; overlapping ones fail. Queue them. */
function gatt<T>(fn: () => Promise<T>): Promise<T> {
  inFlight++
  const p = ops.then(fn).finally(() => {
    inFlight--
  })
  ops = p.catch(() => {})
  return p
}

function writeB0(bytes: Uint8Array): Promise<void> {
  const ch = writeCh
  if (!ch)
    return Promise.reject(new Error('The Coyote is not connected'))
  const data = bytes as Uint8Array<ArrayBuffer>
  return gatt(() => (quick ? ch.writeValueWithoutResponse(data) : ch.writeValueWithResponse(data)))
}

/** BF, the soft limits: the box keeps them, and has to have them before any strength goes up. */
async function sendLimits() {
  const ch = writeCh
  if (!ch)
    throw new Error('The Coyote is not connected')
  const s = settings().value
  const a = maxOf(s.maxA)
  const b = maxOf(s.maxB)
  const data = encodeBF(a, b) as Uint8Array<ArrayBuffer>
  await gatt(() => (confirmLimits ? ch.writeValueWithResponse(data) : ch.writeValueWithoutResponse(data)))
  // Lowered meanwhile: the lower of the two is what holds.
  const now = settings().value
  boxLimit = { a: Math.min(a, maxOf(now.maxA)), b: Math.min(b, maxOf(now.maxB)) }
}

function sendLimitsSoon() {
  if (limitsTimer !== null)
    clearTimeout(limitsTimer)
  limitsTimer = setTimeout(() => {
    limitsTimer = null
    if (writeCh)
      void sendLimits().catch(() => {})
  }, 200)
}

// ─── The 100 ms clock ────────────────────────────────────────────────────────

function ensureLoop() {
  if (loop === null) {
    lastTick = 0
    loop = setInterval(tick, B0_MS)
  }
  state.running = true
}

function stopLoop() {
  if (loop !== null)
    clearInterval(loop)
  loop = null
  state.running = false
  state.outA = 0
  state.outB = 0
  state.live = false
  state.starting = false
}

function tick() {
  if (!writeCh) {
    stopLoop()
    return
  }
  const now = performance.now()
  const dt = lastTick ? (now - lastTick) / 1000 : B0_MS / 1000
  lastTick = now
  // Out of sight, the page's timers slow down and this clock with them.
  if (armed.value && typeof document !== 'undefined' && document.hidden) {
    coyoteStop('hidden')
    return
  }
  if (armed.value && safety?.panicked) {
    coyotePanic()
    return
  }
  const s = settings().value
  // A break in the video: the waveform silent from this update, and back
  // from silence (ENV_START_SEC) once the video plays again.
  const brk = lastStimBreak()
  if (brk.seq !== breakSeen) {
    breakSeen = brk.seq
    quietFrom = brk.at
    stim = { ...stim, env: 0, starting: false }
    // The jump itself is no stroke: the speed counts from the new place.
    lastPos = null
  }
  if (quietFrom !== null && !quietHolds(quietFrom, now, stimVideo()))
    quietFrom = null
  const live = quietFrom === null && isLive(lastCommandAt, now)
  stim = stepStim(stim, {
    armed: armed.value,
    panicked: safety?.panicked ?? false,
    live,
    intensity: control?.effectiveIntensity ?? 0,
    maxA: Math.min(maxOf(s.maxA), boxLimit.a),
    maxB: Math.min(maxOf(s.maxB), boxLimit.b),
    boxA: sync.box?.a ?? null,
    boxB: sync.box?.b ?? null,
  }, dt)
  state.live = live
  swapK = stepSwap(swapK, !!s.swap, dt)
  // The link is behind: skip this one rather than pile writes up. The next
  // carries everything again.
  if (inFlight > 0)
    return
  send(now, mappingOf(s.mapping))
}

function send(now: number, mapping: CoyoteMapping, force = false) {
  const samples = [0, 25, 50, 75].map(o => stroke.at(now + o))
  speed = nextSpeedLevel(speed, lastPos, samples, B0_MS)
  lastPos = samples[samples.length - 1]!
  const on = armed.value && !force
  const waves: { a: Wave, b: Wave } = on ? swapWaves(wavesFor(mapping, samples, speed, stim.env), swapK) : { a: SILENT_WAVE, b: SILENT_WAVE }
  const plan = planStrength(sync, on ? strengthsOf(stim) : { a: 0, b: 0 }, now, { force })
  sync = plan.sync
  writeB0(encodeB0(plan.cmd, waves.a, waves.b)).then(() => {
    failures = 0
  }, () => {
    // Once per run of failures: the silence it sends may well fail too.
    if (++failures === MAX_FAILURES && writeCh)
      linkFailed()
  })

  state.boxA = sync.box?.a ?? null
  state.boxB = sync.box?.b ?? null
  const s = settings().value
  const share = (box: number | null, max: number, w: Wave) => (max > 0 && box !== null ? Math.min(1, box / max) * waveShare(w) : 0)
  state.outA = share(state.boxA, maxOf(s.maxA), waves.a)
  state.outB = share(state.boxB, maxOf(s.maxB), waves.b)
  state.starting = on && (stim.starting || stim.a.level < stim.a.cap || stim.b.level < stim.b.cap)

  // Off: keep sending silence until the box says (or is taken to be at) 0, then rest.
  if (!armed.value) {
    quietTicks++
    const zero = sync.box?.a === 0 && sync.box?.b === 0 && !sync.pending
    if ((quietTicks >= QUIET_MIN && zero) || quietTicks >= QUIET_MAX)
      stopLoop()
  }
}

/** Both strengths to 0 and a silent waveform, now (queued behind a write already going), then silence until confirmed. */
function sendOffNow() {
  armed.value = false
  stim = STIM_OFF
  quietTicks = 0
  if (!writeCh)
    return
  send(performance.now(), 'balance', true)
  ensureLoop()
}

/**
 * Panic: both channels to 0 and silence at once, and off until Start. Safe
 * to call at any time, connected or not.
 */
export function coyotePanic() {
  const was = armed.value
  sendOffNow()
  if (was)
    stoppedBy.value = 'panic'
}

/** Stop: both channels to 0 and silence at once. Start brings it back, from 0. */
export function coyoteStop(reason: CoyoteStopReason | null = null) {
  const was = armed.value
  sendOffNow()
  if (was || reason === null)
    stoppedBy.value = reason
}

function linkFailed() {
  const was = armed.value
  sendOffNow()
  if (was)
    stoppedBy.value = 'link'
  state.error = 'Writing to the box keeps failing. Disconnect, turn the box off and on, and connect again.'
}

// ─── The link ────────────────────────────────────────────────────────────────

function onNotify(e: Event) {
  const view = (e.target as BluetoothRemoteGATTCharacteristic).value
  if (!view)
    return
  const r = parseB1(view)
  if (!r)
    return
  const before = sync.box
  const pending = sync.pending
  const res = onStrengthReport(sync, r)
  sync = res.sync
  state.boxA = r.a
  state.boxB = r.b
  if (!armed.value)
    return
  if (res.source === 'wheel') {
    // Only the channel that moved: the other one's level may be mid-rise.
    if (!before || before.a !== r.a)
      stim = boxMoved(stim, 'a', r.a)
    if (!before || before.b !== r.b)
      stim = boxMoved(stim, 'b', r.b)
  }
  else if (res.source === 'ack' && pending) {
    // It took less than asked (its own limit): stop asking for more.
    if (pending.a !== null && r.a < pending.a)
      stim = boxMoved(stim, 'a', r.a)
    if (pending.b !== null && r.b < pending.b)
      stim = boxMoved(stim, 'b', r.b)
  }
}

function onBattery(e: Event) {
  const view = (e.target as BluetoothRemoteGATTCharacteristic).value
  if (!view)
    return
  const v = parseBattery(view)
  if (v !== null)
    state.battery = v
}

function pollBattery() {
  const ch = batteryCh
  // Not in the middle of the stream: the poll waits for a quiet moment.
  if (!ch || inFlight > 0)
    return
  void gatt(() => ch.readValue()).catch(() => {})
}

function dropLink() {
  writeCh = null
  notifyCh?.removeEventListener('characteristicvaluechanged', onNotify)
  notifyCh = null
  batteryCh?.removeEventListener('characteristicvaluechanged', onBattery)
  batteryCh = null
  armed.value = false
  stim = STIM_OFF
  sync = createStrengthSync()
  boxLimit = { a: 0, b: 0 }
  stopLoop()
  if (batteryTimer !== null)
    clearInterval(batteryTimer)
  batteryTimer = null
  if (limitsTimer !== null)
    clearTimeout(limitsTimer)
  limitsTimer = null
  state.boxA = null
  state.boxB = null
  state.battery = null
}

function onDisconnected() {
  const was = armed.value
  dropLink()
  if (userClosed || !device) {
    state.status = supported ? 'idle' : 'unsupported'
    return
  }
  state.status = 'lost'
  if (was)
    stoppedBy.value = 'link'
}

async function attach(d: BluetoothDevice) {
  if (!d.gatt)
    throw new Error('This device has no Bluetooth services')
  device = d
  userClosed = false
  if (!watched.has(d)) {
    d.addEventListener('gattserverdisconnected', onDisconnected)
    watched.add(d)
  }
  const server = d.gatt.connected ? d.gatt : await d.gatt.connect()
  const main = await server.getPrimaryService(COYOTE_SERVICE)
  const w = await main.getCharacteristic(COYOTE_WRITE)
  const n = await main.getCharacteristic(COYOTE_NOTIFY)
  n.addEventListener('characteristicvaluechanged', onNotify)
  await n.startNotifications()
  notifyCh = n
  writeCh = w
  quick = w.properties.writeWithoutResponse || !w.properties.write
  confirmLimits = w.properties.write
  failures = 0
  armed.value = false
  stim = STIM_OFF
  sync = createStrengthSync()
  boxLimit = { a: 0, b: 0 }

  // The box remembers its soft limits and strengths from whatever used it
  // last: set both before anything else (the document's own warning).
  await sendLimits()
  sendOffNow()

  try {
    const bs = await server.getPrimaryService(COYOTE_BATTERY_SERVICE)
    const bc = await bs.getCharacteristic(COYOTE_BATTERY)
    bc.addEventListener('characteristicvaluechanged', onBattery)
    batteryCh = bc
    // A read also fires characteristicvaluechanged.
    await gatt(() => bc.readValue()).catch(() => {})
    await gatt(() => bc.startNotifications()).catch(() => {})
  }
  catch {}
  if (batteryTimer === null)
    batteryTimer = setInterval(pollBattery, BATTERY_POLL_MS)

  state.status = 'connected'
  state.deviceName = d.name || 'Coyote 3'
  state.error = null
}

function explain(e: unknown): string | null {
  const err = e as { name?: string, message?: string }
  // The chooser was closed without picking: not an error worth showing.
  if (err?.name === 'NotFoundError' && /cancel/i.test(err.message ?? ''))
    return null
  if (err?.name === 'NotFoundError')
    return 'No Coyote found. Turn it on, keep it close, and close the DG-LAB app (the box takes one connection at a time).'
  if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError')
    return 'Bluetooth access was refused. Allow it for this site, or use the desktop app.'
  if (err?.name === 'NetworkError')
    return 'Could not connect. The box may still be connected to the DG-LAB app or another phone; disconnect it there first.'
  return err?.message || 'Could not connect to the Coyote'
}

/** Pick the box and connect. Must come from a click. */
async function connect() {
  if (!supported) {
    state.error = MISSING.heartRate
    return
  }
  state.error = null
  state.status = 'connecting'
  try {
    if (navigator.bluetooth.getAvailability && !(await navigator.bluetooth.getAvailability())) {
      state.status = 'idle'
      state.error = 'Bluetooth is off or this computer has no Bluetooth adapter.'
      return
    }
    desktop?.bluetooth?.expect('coyote')
    const d = await navigator.bluetooth.requestDevice({
      filters: [{ namePrefix: COYOTE_NAME_PREFIX }],
      optionalServices: [COYOTE_SERVICE, COYOTE_BATTERY_SERVICE],
    })
    await attach(d)
  }
  catch (e) {
    state.error = explain(e)
    // Half made: let go, so it does not sit there connected and unused.
    userClosed = true
    try {
      device?.gatt?.disconnect()
    }
    catch {}
    dropLink()
    device = null
    state.status = supported ? 'idle' : 'unsupported'
  }
}

/** Connect again to the box chosen before, without the chooser. */
async function reconnect() {
  if (!device)
    return connect()
  state.error = null
  state.status = 'connecting'
  try {
    await attach(device)
  }
  catch (e) {
    dropLink()
    state.status = 'lost'
    state.error = explain(e)
  }
}

async function disconnect() {
  userClosed = true
  if (writeCh) {
    sendOffNow()
    // Give the zero a moment to go out before the link closes.
    await Promise.race([ops, new Promise(r => setTimeout(r, 300))])
  }
  try {
    await notifyCh?.stopNotifications()
  }
  catch {}
  const d = device
  device = null
  dropLink()
  try {
    d?.gatt?.disconnect()
  }
  catch {}
  unlisten?.()
  unlisten = null
  stoppedBy.value = null
  state.status = supported ? 'idle' : 'unsupported'
  state.deviceName = null
  state.error = null
}

// ─── Composable ──────────────────────────────────────────────────────────────

let started = false
function setup() {
  safety = useSafetyStore()
  control = useSessionControlStore()
  const s = settings()

  // A new max goes to the box as its soft limit. Lowering takes effect here
  // at once (stepStim); raising waits until the box has it.
  watch([() => maxOf(s.value.maxA), () => maxOf(s.value.maxB)], () => {
    if (writeCh)
      sendLimitsSoon()
  })

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && armed.value)
        coyoteStop('hidden')
    })
  }
  if (typeof window !== 'undefined') {
    // Closing or reloading: zero and silence on the way out, then let go
    // (after the write; the browser closes the link with the page anyway).
    window.addEventListener('pagehide', () => {
      if (!writeCh)
        return
      sendOffNow()
      userClosed = true
      const d = device
      void ops.finally(() => {
        try {
          d?.gatt?.disconnect()
        }
        catch {}
      })
    })
  }
}

export function useCoyote() {
  if (!started) {
    started = true
    effectScope(true).run(setup)
  }
  const s = settings()

  /** Start: from 0, slowly up to the max. Only while connected, not panicked and in sight. */
  async function start(): Promise<boolean> {
    state.error = null
    if (safety?.panicked) {
      state.error = 'Panic is on. Resume first.'
      return false
    }
    if (!writeCh) {
      state.error = 'Connect the Coyote first.'
      return false
    }
    try {
      // Again, in case the box was used elsewhere or the last one got lost.
      await sendLimits()
    }
    catch (e) {
      state.error = `Could not set the box's limits: ${(e as Error)?.message ?? e}`
      return false
    }
    // Panic, or the page going away, may have come meanwhile.
    if (safety?.panicked || !writeCh || (typeof document !== 'undefined' && document.hidden))
      return false
    stoppedBy.value = null
    stim = STIM_OFF
    // A break that came before it started is no reason to wait.
    breakSeen = lastStimBreak().seq
    quietFrom = null
    swapK = s.value.swap ? 1 : 0
    unlisten ??= addAxisListener(onAxis)
    armed.value = true
    ensureLoop()
    return true
  }

  function setMax(ch: 'a' | 'b', v: number) {
    const max = Math.max(1, maxOf(v))
    s.value = ch === 'a' ? { ...s.value, maxA: max } : { ...s.value, maxB: max }
  }

  function setMapping(m: CoyoteMapping) {
    s.value = { ...s.value, mapping: mappingOf(m) }
  }

  /** A and B swapped, or not: a crossfade while it runs, never a jump. */
  function setSwap(on: boolean) {
    s.value = { ...s.value, swap: !!on }
  }

  const connected = computed(() => state.status === 'connected')

  /** For the panel: what it is doing, in one word. */
  const phase = computed<'off' | 'starting' | 'on' | 'waiting' | 'stopping'>(() => {
    if (state.status !== 'connected')
      return 'off'
    if (!armed.value)
      return state.running ? 'stopping' : 'off'
    if (!state.live)
      return 'waiting'
    return state.starting ? 'starting' : 'on'
  })

  return {
    supported,
    coyote: readonly(state),
    settings: s,
    armed,
    connected,
    phase,
    stoppedBy,
    connect,
    reconnect,
    disconnect,
    start,
    stop: () => coyoteStop(null),
    panic: coyotePanic,
    setMax,
    setMapping,
    setSwap,
  }
}
