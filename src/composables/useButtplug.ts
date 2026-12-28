/**
 * useButtplug — Buttplug.io integration via buttplug-js
 *
 * Connects to Intiface Central (or any Buttplug server) via WebSocket, or to
 * playhound's own Intiface Engine, started on the way (useIntifaceEngine).
 * Scans for devices and exposes a sendLinear() method that maps funscript
 * positions to linear strokers, and sendStrength() for toys that only know
 * "how hard" (vibrate, rotate, oscillate) — useVibeSync drives those, each
 * from the source chosen for it here (vibeSettings, persisted by toy name:
 * the one given it in Intiface, else the model's; Intiface hands out a new
 * index every session).
 *
 * Usage:
 *   const bp = useButtplug()
 *   await bp.connect('ws://localhost:12345')
 *   bp.sendLinear(channel, position01, durationMs)
 */

import type {
  ButtplugClientDevice,
} from 'buttplug'
import type { VibeSettings } from '~/lib/vibeMap'
import { useLocalStorage } from '@vueuse/core'
import {
  ButtplugBrowserWebsocketClientConnector,
  ButtplugClient,
  DeviceOutput,
  InputCommandType,
  InputType,
  OutputType,
} from 'buttplug'
import { computed, reactive, ref, shallowRef } from 'vue'
import { engineAddress } from '~/composables/useIntifaceEngine'
import { toast } from '~/composables/useToast'
import { keepTryingDelay, missingToys } from '~/lib/deviceMemory'
import { KEYS } from '~/lib/persist'
import { logCommand } from '~/lib/serialLog'
import { resumeInterval } from '~/lib/tcodeNet'
import { DEFAULT_VIBE } from '~/lib/vibeMap'
import { useDeviceStore } from '~/stores/deviceStore'

// ─── Singleton ────────────────────────────────────────────────────────────────
let client: ButtplugClient | null = null
/** Bumped by the user's Stop scan. */
let scanStops = 0
/** Counts open() calls: one overtaken while it waited for the engine gives up. */
let opens = 0
/** How long Scan looks for toys before it stops by itself. */
export const SCAN_MS = 20_000
let scanTimer: ReturnType<typeof setTimeout> | null = null

// ─── Coming back after a drop ─────────────────────────────────────────────────
// Intiface's WebSocket drops now and then (Intiface Central restarted, the PC
// slept, the phone's Wi-Fi blinked). A link the user connected and never
// disconnected tries again by itself, as the TCode network link does: 1 s,
// 2 s, 4 s, 8 s, then every 15 s (every 30 s once it has stayed away a few
// minutes, lib/deviceMemory keepTryingDelay), until it is back or they press
// Disconnect. At startup, Intiface used last is connected the same way
// (autoConnect, from composables/useDeviceMemory.ts): Intiface Central is
// often started after playhound, so nothing answering yet is no failure.

/** The user connected and hasn't disconnected since. */
let wanted = false
let retryTimer: ReturnType<typeof setTimeout> | null = null
/** The attempt the timer will make, so Retry now can make it at once. */
let retryRun: (() => Promise<void>) | null = null
/** Trying to get back after a drop, or to reach Intiface at startup. */
const reconnecting = ref(false)
/** Why: it was up and dropped ('lost'), or it hasn't been up yet since playhound started ('startup'). */
const reconnectReason = ref<'lost' | 'startup' | null>(null)
/** Attempts since it dropped (or since startup). */
const attempt = ref(0)
/** When the next attempt is due (performance.now()), while reconnecting. */
const retryAt = ref(0)
/** When the link last came up (performance.now()): moves are eased in for a moment after (lib/tcodeNet resumeInterval). */
let upAt = Number.NEGATIVE_INFINITY

function stopRetrying() {
  if (retryTimer !== null)
    clearTimeout(retryTimer)
  retryTimer = null
  retryRun = null
  reconnecting.value = false
  reconnectReason.value = null
  attempt.value = 0
  retryAt.value = 0
}

// ─── Shared reactive state ────────────────────────────────────────────────────
const connected = ref(false)
const scanning = ref(false)
const devices = shallowRef<ButtplugClientDevice[]>([])
const error = ref<string | null>(null)
/** Connected through playhound's own Intiface Engine, at this address; null otherwise. */
const engineLink = ref<string | null>(null)
const serverUrl = ref(localStorage.getItem(KEYS.buttplugUrl.key) ?? 'ws://localhost:12345')
// On unless switched off: a toy that connects and then sits still because a
// switch further down was off read as a broken connection.
const enabled = ref(localStorage.getItem(KEYS.buttplugEnabled.key) !== 'false')

/** The scan's over (stopped, timed out, or the link went): no timer left to end a later one. */
function endScan() {
  if (scanTimer !== null)
    clearTimeout(scanTimer)
  scanTimer = null
  scanning.value = false
}

/** Per-toy vibration settings, keyed by device name. */
let vibeStore: ReturnType<typeof useLocalStorage<Record<string, VibeSettings>>> | null = null
function vibeSettings() {
  vibeStore ??= useLocalStorage<Record<string, VibeSettings>>(KEYS.buttplugVibe.key, {})
  return vibeStore
}

/** Strength last sent to each toy (by index), 0–1, for the live meters. */
const levels = reactive<Record<number, number>>({})
/** The same per motor (`${index}:${feature}`), for toys whose motors follow sources of their own. */
const motorLevels = reactive<Record<string, number>>({})
/** Battery, 0–1, by toy index, for toys that report one; read every minute. */
const batteries = reactive<Record<number, number>>({})
/** Battery at or under this: a notice, once a session per toy. */
const BATTERY_LOW = 0.15
const BATTERY_EVERY_MS = 60_000
const warnedLow = new Set<string>()
let batteryTimer: ReturnType<typeof setInterval> | null = null

export interface ToyOutputs {
  linear: boolean
  vibrate: boolean
  rotate: boolean
  oscillate: boolean
}

/** What a device can do. Guarded: a half-described device must not break a list. */
export function outputsOf(d: ButtplugClientDevice): ToyOutputs {
  const has = (t: OutputType) => {
    try {
      return d.hasOutput(t)
    }
    catch {
      return false
    }
  }
  const linear = has(OutputType.HwPositionWithDuration)
  return {
    linear,
    vibrate: has(OutputType.Vibrate),
    rotate: has(OutputType.Rotate),
    // A stroker that also offers oscillate (the Lovense Solace Pro) has one
    // motor with two ways to drive it: speeds sent alongside the script's
    // positions would fight them, so it only ever gets positions.
    oscillate: has(OutputType.Oscillate) && !linear,
  }
}

export type MotorKind = 'vibrate' | 'rotate' | 'oscillate'
const MOTOR_OUTPUT: Record<MotorKind, OutputType> = { vibrate: OutputType.Vibrate, rotate: OutputType.Rotate, oscillate: OutputType.Oscillate }
const MOTOR_LABEL: Record<MotorKind, string> = { vibrate: 'Vibration', rotate: 'Rotation', oscillate: 'Oscillation' }

/** One motor of a toy: a Buttplug feature that takes a strength. */
export interface ToyMotor {
  feature: number
  kind: MotorKind
  /** "Vibration", "Vibration 2", "Rotation". */
  label: string
}

/** A toy's motors, in feature order. Guarded like outputsOf. */
export function motorsOf(d: ButtplugClientDevice): ToyMotor[] {
  const o = outputsOf(d)
  const out: ToyMotor[] = []
  try {
    for (const f of d.features.values()) {
      for (const kind of ['vibrate', 'rotate', 'oscillate'] as const) {
        if (o[kind] && f.hasOutput(MOTOR_OUTPUT[kind]))
          out.push({ feature: f.index, kind, label: MOTOR_LABEL[kind] })
      }
    }
  }
  catch {
    return []
  }
  // Number the ones that share a kind: "Vibration 1", "Vibration 2".
  for (const kind of ['vibrate', 'rotate', 'oscillate'] as const) {
    const same = out.filter(m => m.kind === kind)
    if (same.length > 1)
      same.forEach((m, i) => (m.label = `${MOTOR_LABEL[kind]} ${i + 1}`))
  }
  return out
}

/** Takes a strength rather than a position: vibrators, rotators, oscillators. */
export function isStrengthToy(d: ButtplugClientDevice): boolean {
  const o = outputsOf(d)
  return o.vibrate || o.rotate || o.oscillate
}

/**
 * What the toy is called: the name given it in Intiface Central when there
 * is one, so two of the same toy can be told apart (and set up apart), else
 * the model's name.
 */
export function toyName(d: ButtplugClientDevice): string {
  try {
    return d.displayName?.trim() || d.name
  }
  catch {
    return d.name
  }
}

function ensureVibe(d: ButtplugClientDevice) {
  const store = vibeSettings()
  const key = toyName(d)
  if (!isStrengthToy(d) || store.value[key])
    return
  // Named in Intiface after it was set up here: it keeps what it had under its model's name.
  store.value = { ...store.value, [key]: { ...(store.value[d.name] ?? DEFAULT_VIBE) } }
}

function clearLevels() {
  for (const k of Object.keys(levels))
    delete levels[Number(k)]
  for (const k of Object.keys(motorLevels))
    delete motorLevels[k]
}

/** The toy's battery, 0–1, or null when it has none or doesn't answer. */
async function readBattery(d: ButtplugClientDevice): Promise<number | null> {
  try {
    for (const f of d.features.values()) {
      if (!f.hasInput(InputType.Battery))
        continue
      const r = await f.runInput(InputType.Battery, InputCommandType.Read)
      if (!r || typeof r.value !== 'number')
        return null
      const top = f.input(InputType.Battery)?.valueRange[1] ?? 100
      return Math.max(0, Math.min(1, top > 1 ? r.value / top : r.value))
    }
  }
  catch {}
  return null
}

async function checkBatteries() {
  for (const d of devices.value) {
    const b = await readBattery(d)
    if (b === null) {
      delete batteries[d.index]
      continue
    }
    batteries[d.index] = b
    const name = toyName(d)
    if (b <= BATTERY_LOW && !warnedLow.has(name)) {
      warnedLow.add(name)
      toast.warn(`${name} is low on battery`, { detail: `${Math.round(b * 100)}% left`, icon: 'i-carbon-battery-low', key: `battery-${name}` })
    }
    else if (b > BATTERY_LOW + 0.1) {
      warnedLow.delete(name)
    }
  }
}

function watchBatteries(on: boolean) {
  if (batteryTimer !== null)
    clearInterval(batteryTimer)
  batteryTimer = on ? setInterval(() => void checkBatteries(), BATTERY_EVERY_MS) : null
  if (!on) {
    for (const k of Object.keys(batteries))
      delete batteries[Number(k)]
  }
}

export function useButtplug() {
  const deviceStore = useDeviceStore()

  /** Connect at the user's word: what is connected stays wanted until they disconnect. */
  async function connect(url = serverUrl.value) {
    stopRetrying()
    wanted = false
    await open(url)
    wanted = connected.value
  }

  /**
   * Connect to Intiface used last, at startup: wanted from the start, so
   * nothing answering yet is tried again (quietly, the panel says so) until it
   * does or the user presses Stop. Resolves after the first attempt.
   */
  async function autoConnect(url = serverUrl.value) {
    if (connected.value || reconnecting.value)
      return
    stopRetrying()
    wanted = true
    await open(url)
    if (!wanted)
      return
    if (connected.value) {
      const n = devices.value.length
      toast.success('Connected to Intiface', { detail: n ? `${n} device${n === 1 ? '' : 's'} ready, as last time` : 'As last time. Looking for your toys…', icon: 'i-brand-intiface', key: 'bp' })
    }
    else {
      reconnectReason.value = 'startup'
      scheduleRetry(url)
    }
  }

  /** The link dropped without anyone asking (or isn't there yet at startup): try again shortly, and keep trying. */
  function scheduleRetry(url: string) {
    if (!wanted || retryTimer !== null)
      return
    if (!reconnecting.value) {
      reconnecting.value = true
      reconnectReason.value ??= 'lost'
      if (reconnectReason.value === 'lost')
        toast.warn('Lost Intiface', { detail: 'Trying to reconnect…', icon: 'i-brand-intiface', key: 'bp' })
    }
    const wait = keepTryingDelay(attempt.value, Math.random())
    attempt.value++
    retryAt.value = performance.now() + wait
    const run = async () => {
      retryTimer = null
      retryRun = null
      if (!wanted)
        return
      await open(url)
      if (!wanted)
        return
      if (connected.value) {
        const startup = reconnectReason.value === 'startup'
        stopRetrying()
        const n = devices.value.length
        toast.success(startup ? 'Connected to Intiface' : 'Back on Intiface', { detail: n ? `${n} device${n === 1 ? '' : 's'} ready` : 'Scan if your toy doesn\'t show up', icon: 'i-brand-intiface', key: 'bp' })
        if (!n)
          void startScan()
      }
      else {
        scheduleRetry(url)
      }
    }
    retryRun = run
    retryTimer = setTimeout(run, wait)
  }

  /** While reconnecting: make the next attempt now rather than wait for it. */
  async function retryNow() {
    const run = retryRun
    if (!run || retryTimer === null)
      return
    clearTimeout(retryTimer)
    await run()
  }

  async function open(url: string) {
    const turn = ++opens
    if (client)
      await close()
    error.value = null
    // The built-in engine, when it's the way: started (downloaded first, the
    // first time) here, so a reconnect brings back an engine that stopped too.
    let engine: string | null = null
    try {
      engine = await engineAddress()
    }
    catch (e: any) {
      if (turn === opens)
        error.value = e?.message ?? 'Intiface Engine did not start'
      return
    }
    if (turn !== opens)
      return
    const to = engine ?? url
    const c = new ButtplugClient('playhound')
    client = c
    try {
      c.addListener('deviceadded', (d: ButtplugClientDevice) => {
        ensureVibe(d)
        devices.value = [...devices.value, d]
        // A toy that just woke can be anywhere: ease into the motion, as on connect.
        upAt = performance.now()
        void checkBatteries()
      })
      c.addListener('deviceremoved', (d: ButtplugClientDevice) => {
        devices.value = devices.value.filter(x => x.index !== d.index)
        delete levels[d.index]
        delete batteries[d.index]
      })
      c.addListener('disconnect', () => {
        // Our own close (a disconnect, or a new connection replacing it) has let go of it already.
        if (client !== c)
          return
        client = null
        connected.value = false
        engineLink.value = null
        endScan()
        devices.value = []
        clearLevels()
        watchBatteries(false)
        scheduleRetry(url)
      })

      // Use Browser WebSocket connector (works in browser, not Node)
      const connector = new ButtplugBrowserWebsocketClientConnector(to)
      await c.connect(connector)
      if (client !== c)
        return
      connected.value = true
      upAt = performance.now()
      engineLink.value = engine
      // The address typed stays what it was: the engine's is its own business.
      if (!engine) {
        serverUrl.value = url
        localStorage.setItem(KEYS.buttplugUrl.key, url)
      }
      // client.devices is a Map<number, ButtplugClientDevice>
      devices.value = [...(c.devices as unknown as Map<number, ButtplugClientDevice>).values()]
      devices.value.forEach(ensureVibe)
      watchBatteries(true)
      void checkBatteries()
    }
    catch (e: any) {
      if (client !== c)
        return
      error.value = e?.message ?? 'Connection failed'
      client = null
    }
  }

  /** Disconnect at the user's word: no reconnecting after it. */
  async function disconnect() {
    wanted = false
    // A connect still waiting for the engine gives up too.
    opens++
    stopRetrying()
    await close()
  }

  async function close() {
    const c = client
    // Let go first, so its 'disconnect' event knows it was asked for.
    client = null
    try { await c?.disconnect() }
    catch {}
    connected.value = false
    engineLink.value = null
    endScan()
    devices.value = []
    clearLevels()
    watchBatteries(false)
  }

  /** Look for toys for `ms` (or until Stop scan): Bluetooth ones turn up when they're switched on meanwhile. */
  async function startScan(ms = SCAN_MS) {
    if (!client)
      return
    if (scanTimer !== null)
      clearTimeout(scanTimer)
    scanning.value = true
    // A new scan's own time: an earlier one's end doesn't cut it short.
    scanTimer = setTimeout(() => {
      scanTimer = null
      void endSearch()
    }, ms)
    try { await client.startScanning() }
    catch (e: any) {
      error.value = e?.message
    }
  }

  async function endSearch() {
    endScan()
    try { await client?.stopScanning() }
    catch {}
  }

  /** The user's Stop scan: ends a search for the toys used last too. */
  function stopScan() {
    scanStops++
    return endSearch()
  }

  /**
   * Scan until every toy named in `names` is back (matched by the name given
   * it in Intiface, or the model's), or `ms` has passed: after a reconnect, the
   * toys used last turn up without anyone pressing Scan. Resolves to the names
   * still missing.
   */
  async function findToys(names: readonly string[], ms = 30_000): Promise<string[]> {
    const present = () => devices.value.flatMap(d => [toyName(d), d.name])
    let missing = missingToys(names, present())
    const until = Date.now() + ms
    // Asked each time round: a disconnect meanwhile ends the search.
    const stopsBefore = scanStops
    const linked = () => client !== null && scanStops === stopsBefore
    while (missing.length && linked() && Date.now() < until) {
      if (!scanning.value)
        void startScan()
      await new Promise(r => setTimeout(r, 1000))
      missing = missingToys(names, present())
    }
    if (!missing.length && scanning.value)
      void endSearch()
    return missing
  }

  /**
   * Send a position to all linear devices. position: 0–1, durationMs: movement time.
   * Called every frame from useFunscript alongside TCode sends.
   */
  async function sendLinear(position: number, durationMs: number) {
    if (!enabled.value || !connected.value || devices.value.length === 0)
      return

    const axisConfig = deviceStore.axisConfigs.L0
    let pos = position
    if (axisConfig) {
      const range = axisConfig.max - axisConfig.min
      pos = axisConfig.min + pos * range
      if (axisConfig.invert)
        pos = axisConfig.min + axisConfig.max - pos
    }
    pos = Math.max(0, Math.min(1, pos))
    // Right after the link (or a toy) comes up the stroker can be anywhere:
    // stretched moves glide it to the motion instead of throwing it there.
    const dur = Math.max(50, resumeInterval(Math.round(durationMs), performance.now() - upAt))

    logCommand(`[BP] pos=${pos.toFixed(3)} dur=${dur}ms`)

    for (const device of devices.value) {
      try {
        if (device.hasOutput(OutputType.HwPositionWithDuration)) {
          // Linear stroker (OSR2, Handy, etc.) — percent 0–1, duration in ms
          await device.runOutput(DeviceOutput.PositionWithDuration.percent(pos, dur))
        }
        // Vibrators are useVibeSync's: position makes a poor strength, and
        // two writers would fight over the same motor.
      }
      catch {
        // device might have disconnected mid-play, ignore
      }
    }
  }

  /**
   * Set a strength-type toy to `level` (0–1) on every motor it has: vibrate,
   * rotate (forwards) and oscillate alike. Errors are swallowed — a toy that
   * dropped off mid-session is removed by Intiface's own event.
   */
  async function sendStrength(device: ButtplugClientDevice, level: number) {
    const v = Math.max(0, Math.min(1, level))
    levels[device.index] = v
    // Every motor is at this now: a meter of one (sendMotor's, from when they
    // went their own ways) would show a level long gone.
    for (const k of Object.keys(motorLevels)) {
      if (k.startsWith(`${device.index}:`))
        delete motorLevels[k]
    }
    const o = outputsOf(device)
    const sends: Promise<void>[] = []
    if (o.vibrate)
      sends.push(device.runOutput(DeviceOutput.Vibrate.percent(v)))
    if (o.rotate)
      sends.push(device.runOutput(DeviceOutput.Rotate.percent(v)))
    if (o.oscillate)
      sends.push(device.runOutput(DeviceOutput.Oscillate.percent(v)))
    await Promise.allSettled(sends)
  }

  /** One motor of a toy (motorsOf) at `level`, 0–1. */
  async function sendMotor(device: ButtplugClientDevice, motor: ToyMotor, level: number) {
    const v = Math.max(0, Math.min(1, level))
    motorLevels[`${device.index}:${motor.feature}`] = v
    const f = device.features.get(motor.feature)
    if (!f)
      return
    const cmd = motor.kind === 'vibrate' ? DeviceOutput.Vibrate : motor.kind === 'rotate' ? DeviceOutput.Rotate : DeviceOutput.Oscillate
    try {
      await f.runOutput(cmd.percent(v))
    }
    catch {}
  }

  async function stopAll() {
    clearLevels()
    for (const device of devices.value) {
      try { await device.stop() }
      catch {}
    }
  }

  function setEnabled(val: boolean) {
    enabled.value = val
    localStorage.setItem(KEYS.buttplugEnabled.key, val ? 'true' : 'false')
  }

  /** Settings for one toy, falling back to the defaults for one never seen. */
  function vibeFor(d: ButtplugClientDevice): VibeSettings {
    const store = vibeSettings().value
    return store[toyName(d)] ?? store[d.name] ?? DEFAULT_VIBE
  }

  function setVibe(d: ButtplugClientDevice, patch: Partial<VibeSettings>) {
    const store = vibeSettings()
    store.value = { ...store.value, [toyName(d)]: { ...vibeFor(d), ...patch } }
  }

  const deviceCount = computed(() => devices.value.length)
  const hasLinear = computed(() => devices.value.some(d => d.hasOutput(OutputType.HwPositionWithDuration)))
  const hasVibrators = computed(() => devices.value.some(d => d.hasOutput(OutputType.Vibrate)))
  const strengthToys = computed(() => devices.value.filter(isStrengthToy))

  return {
    connected,
    reconnecting,
    reconnectReason,
    attempt,
    retryAt,
    scanning,
    devices,
    error,
    engineLink,
    serverUrl,
    enabled,
    deviceCount,
    hasLinear,
    hasVibrators,
    strengthToys,
    levels,
    motorLevels,
    batteries,
    motorsOf,
    connect,
    autoConnect,
    retryNow,
    disconnect,
    startScan,
    stopScan,
    findToys,
    sendLinear,
    stopAll,
    setEnabled,
    sendStrength,
    sendMotor,
    vibeFor,
    setVibe,
  }
}
