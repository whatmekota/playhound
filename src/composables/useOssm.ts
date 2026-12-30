/// <reference types="web-bluetooth" />
import type { OssmSettings } from '~/lib/ossm'
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, reactive, readonly, ref, watch } from 'vue'
import { desktop } from '~/lib/browserApi'
import {
  createOssmMover,
  OSSM_COMMAND,
  OSSM_DEFAULTS,
  OSSM_KNOB,
  OSSM_LATENCY,
  OSSM_SERVICE,
  OSSM_STATE,
  ossmMode,
  parseOssmSettings,
  parseOssmState,
  settingCommands,
  XTOYS_SERVICE,
} from '~/lib/ossm'
import { KEYS } from '~/lib/persist'
import { MISSING } from '~/lib/platform'
import { useDeviceStore } from '~/stores/deviceStore'
import { useSafetyStore } from '~/stores/safetyStore'

/**
 * An OSSM over Bluetooth, on its own firmware (experimental, not tried on a
 * real machine yet). The commands and how moves are sent are lib/ossm.ts;
 * this is the link, and when it may move.
 *
 * Like an Intiface stroker it is told one move per stroke, by useVideoSync
 * for scripts and useMotionEngine for everything else.
 *
 * Safety:
 * - Connecting moves nothing. Start does: a machine that hasn't found its
 *   ends since it was switched on runs to both of them first (homing), which
 *   is why Start says so. Start is never remembered.
 * - After homing it only goes on by itself when its firmware does. If it
 *   comes back to its menu instead, homing may have been stopped by hand on
 *   the machine, and starting again would run it again: Start is asked for.
 * - Someone stopping it on the machine (its knob held down) stops it here.
 * - Stop, panic, the idle cut-off, disconnecting and the link dropping all
 *   put it back in its menu, where its firmware stops the motor at once and
 *   lets go of it. A dropped link the firmware does by itself.
 * - A pause sends nothing more; the piece of the stroke under way (a second
 *   at most) finishes.
 * - The knob on the machine is a limit over the app's max unless turned off.
 */

export type OssmStatus = 'off' | 'connecting' | 'connected' | 'lost'
/**
 * stopped: in no streaming mode, or not ours. starting: asked for it. homing:
 * finding its ends. knob: wants its speed knob at zero first. ready: takes moves.
 */
export type OssmPhase = 'stopped' | 'starting' | 'homing' | 'knob' | 'ready'
export type OssmStopCause = 'hand' | 'panic' | 'idle' | 'machine' | 'homed' | 'error' | 'timeout'

const state = reactive({
  status: 'off' as OssmStatus,
  phase: 'stopped' as OssmPhase,
  name: null as string | null,
  /** What the machine says it is doing ("menu.idle"). */
  machine: null as string | null,
  /** The speed it says it has, %. */
  speed: null as number | null,
  stoppedBy: null as OssmStopCause | null,
  error: null as string | null,
})

const scope = effectScope(true)
const settings = scope.run(() => {
  const raw = useLocalStorage<OssmSettings>(KEYS.ossm.key, { ...OSSM_DEFAULTS })
  raw.value = parseOssmSettings(raw.value)
  return raw
})!

let device: BluetoothDevice | null = null
let command: BluetoothRemoteGATTCharacteristic | null = null
let knob: BluetoothRemoteGATTCharacteristic | null = null
let latency: BluetoothRemoteGATTCharacteristic | null = null
let stateChar: BluetoothRemoteGATTCharacteristic | null = null
/** One GATT operation at a time. */
let writing: Promise<unknown> = Promise.resolve()
/** Raised by a stop: moves still waiting to be written are dropped. */
let epoch = 0
let heardAt = 0
let askedAt = 0
let poll: ReturnType<typeof setInterval> | null = null
let reading = false
let closing = false
/** It went through homing since Start. */
let homed = false
let failures = 0
/** The streaming session that was on when Start was pressed: what it still says of that one is old news. */
let oldSession: string | null = null
let session: string | null = null

/** Its firmware restarts or a remote holds it: give up waiting for streaming mode after this. */
const START_LIMIT_MS = 15_000
/** Nothing heard for this long: ask (older firmware may not say everything by itself). */
const QUIET_MS = 3000
/** Between leaving one of its modes and entering another. */
const MODE_GAP_MS = 300

export const ossmSupported = typeof navigator !== 'undefined' && !!navigator.bluetooth

const bytes = (s: string) => new TextEncoder().encode(s) as Uint8Array<ArrayBuffer>

function queue(op: () => Promise<unknown>): Promise<boolean> {
  const p = writing.then(op).then(() => {
    failures = 0
    return true
  }, () => {
    // A link that takes nothing any more is worse than none: closed, the machine stops by itself.
    if (++failures >= 5 && device?.gatt?.connected)
      device.gatt.disconnect()
    return false
  })
  writing = p
  return p
}

/** A command that must arrive: written with an answer. */
function order(text: string) {
  const c = command
  return c ? queue(() => c.writeValueWithResponse(bytes(text))) : Promise.resolve(false)
}

const mover = createOssmMover((text) => {
  const c = command
  const mine = epoch
  if (!c)
    return
  void queue(async () => {
    if (mine !== epoch || state.phase !== 'ready')
      return
    await (c.properties.writeWithoutResponse ? c.writeValueWithoutResponse(bytes(text)) : c.writeValueWithResponse(bytes(text)))
  })
})

/** The settings, sent as they are now (on entering streaming mode, and when they change). */
async function configure() {
  if (knob)
    await queue(() => knob!.writeValueWithResponse(bytes(settings.value.knobLimits ? 'true' : 'false')))
  for (const c of settingCommands(settings.value))
    await order(c)
}

function toStopped(by: OssmStopCause | null) {
  epoch++
  mover.reset()
  state.phase = 'stopped'
  state.stoppedBy = by
}

/** Streaming mode is on: set it up, then take moves. */
async function enter() {
  const mine = epoch
  if (latency)
    await queue(() => latency!.writeValueWithResponse(bytes('true')))
  await configure()
  if (mine !== epoch || state.phase === 'stopped' || state.phase === 'ready')
    return
  mover.reset()
  state.phase = 'ready'
}

let entering = false
function heard(text: string) {
  const s = parseOssmState(text)
  if (!s)
    return
  heardAt = performance.now()
  state.machine = s.state
  session = s.session
  if (s.speed !== null)
    state.speed = s.speed
  if (state.phase === 'stopped')
    return
  const mode = ossmMode(s.state)

  if (mode === 'error') {
    toStopped('error')
    state.error = 'The OSSM reports an error (homing failed, or its travel is too short). Look at its screen, then restart it.'
    return
  }
  if (mode === 'streaming') {
    if (state.phase === 'starting' && oldSession && s.session === oldSession)
      return
    if (s.state === 'streaming.preflight') {
      state.phase = 'knob'
    }
    else if (s.state === 'streaming.idle' && state.phase !== 'ready' && !entering) {
      entering = true
      void enter().finally(() => (entering = false))
    }
    return
  }
  // Stopped on the machine itself, or its remote took it somewhere else.
  if (state.phase === 'ready' || state.phase === 'knob') {
    toStopped('machine')
    return
  }
  if (mode === 'homing') {
    homed = true
    state.phase = 'homing'
  }
  else if (homed) {
    toStopped('homed')
  }
}

function onNotify(ev: Event) {
  const v = (ev.target as BluetoothRemoteGATTCharacteristic).value
  if (v)
    heard(new TextDecoder().decode(v))
}

function readState() {
  const c = stateChar
  if (!c || reading)
    return
  reading = true
  void queue(async () => heard(new TextDecoder().decode(await c.readValue()))).finally(() => (reading = false))
}

function tick() {
  if (state.status !== 'connected' || state.phase === 'stopped')
    return
  const now = performance.now()
  if (state.phase === 'starting' && now - askedAt > START_LIMIT_MS) {
    toStopped('timeout')
    void order('go:menu')
    state.error = 'The OSSM did not go into its streaming mode. Put it in its main menu and update its firmware if it is an old one.'
    return
  }
  if (now - heardAt > (state.phase === 'ready' ? QUIET_MS : 900))
    readState()
}

function dropLink() {
  if (poll)
    clearInterval(poll)
  poll = null
  stateChar?.removeEventListener('characteristicvaluechanged', onNotify)
  device?.removeEventListener('gattserverdisconnected', onGone)
  command = knob = latency = stateChar = null
  toStopped(state.stoppedBy)
  state.machine = null
  state.speed = null
}

function onGone() {
  dropLink()
  device = null
  if (!closing) {
    state.status = 'lost'
    state.error = 'The Bluetooth link dropped. The OSSM stops by itself when that happens.'
  }
}

function explain(e: any): string | null {
  // The chooser closed without a pick.
  if (e?.name === 'NotFoundError' && !device)
    return null
  return e?.message ? `Could not connect: ${e.message}` : 'Could not connect to the OSSM'
}

async function connect(): Promise<boolean> {
  if (state.status === 'connecting' || state.status === 'connected')
    return state.status === 'connected'
  state.error = null
  if (!ossmSupported) {
    state.error = MISSING.bluetooth
    return false
  }
  device = null
  closing = false
  state.status = 'connecting'
  state.stoppedBy = null
  try {
    desktop?.bluetooth?.expect('ossm')
    const d = await navigator.bluetooth.requestDevice({
      filters: [{ services: [OSSM_SERVICE] }, { namePrefix: 'OSSM' }],
      optionalServices: [OSSM_SERVICE, XTOYS_SERVICE],
    })
    device = d
    if (!d.gatt)
      throw new Error('it has no Bluetooth services')
    d.addEventListener('gattserverdisconnected', onGone)
    const server = await d.gatt.connect()
    const service = await server.getPrimaryService(OSSM_SERVICE).catch(async (e) => {
      if (await server.getPrimaryService(XTOYS_SERVICE).then(() => true, () => false))
        throw new Error('it runs the XToys firmware (OSSM-Flow does too), and playhound speaks the OSSM\'s own. Flash the KinkyMakers firmware to use it here.')
      throw e
    })
    command = await service.getCharacteristic(OSSM_COMMAND)
    stateChar = await service.getCharacteristic(OSSM_STATE)
    // Not in every firmware version.
    knob = await service.getCharacteristic(OSSM_KNOB).catch(() => null)
    latency = await service.getCharacteristic(OSSM_LATENCY).catch(() => null)
    stateChar.addEventListener('characteristicvaluechanged', onNotify)
    await stateChar.startNotifications()
    failures = 0
    writing = Promise.resolve()
    reading = false
    state.name = d.name || 'OSSM'
    state.status = 'connected'
    poll = setInterval(tick, 500)
    readState()
    return true
  }
  catch (e) {
    const d = device
    closing = true
    state.error = explain(e)
    dropLink()
    d?.gatt?.disconnect()
    device = null
    state.status = 'off'
    return false
  }
}

/** Into streaming mode, homing first when the machine needs it: this moves it. */
function start(): boolean {
  if (state.status !== 'connected' || state.phase !== 'stopped' || useSafetyStore().panicked)
    return false
  state.error = null
  state.stoppedBy = null
  homed = false
  epoch++
  mover.reset()
  state.phase = 'starting'
  askedAt = performance.now()
  const mode = state.machine ? ossmMode(state.machine) : ''
  // Another mode has to be left first; streaming mode someone else started is entered afresh.
  oldSession = mode === 'streaming' ? session : null
  if (mode === 'strokeEngine' || mode === 'simplePenetration' || mode === 'streaming') {
    void order('go:menu')
    // Its task for the mode it leaves ends a moment later: entered at once, two would drive the motor.
    void queue(() => new Promise(r => setTimeout(r, MODE_GAP_MS)))
  }
  const mine = epoch
  void queue(async () => {
    if (mine === epoch)
      await command?.writeValueWithResponse(bytes('go:streaming'))
  })
  return true
}

/** Stop the motor now: its menu, where it lets go. */
function halt(by: OssmStopCause) {
  const was = state.phase
  if (was === 'stopped')
    return
  toStopped(by)
  void order('go:menu')
}

async function disconnect() {
  closing = true
  if (state.status === 'connected' && state.phase !== 'stopped') {
    toStopped(null)
    await Promise.race([order('go:menu'), new Promise(r => setTimeout(r, 800))])
  }
  const d = device
  dropLink()
  d?.gatt?.disconnect()
  device = null
  state.status = 'off'
  state.stoppedBy = null
  state.error = null
}

/** Its axis range and inversion, as every stroker gets them (Device → Axes). */
function ranged(pos: number): number {
  const a = useDeviceStore().axisConfigs.L0
  if (!a)
    return pos
  const p = a.min + pos * (a.max - a.min)
  return a.invert ? a.min + a.max - p : p
}

function move(pos: number, ms: number) {
  if (state.phase === 'ready' && !useSafetyStore().panicked)
    mover.move(ranged(pos), ms)
}

const testing = ref(false)
/** A slow half stroke out and back. Only while started. */
function test() {
  if (state.phase !== 'ready' || testing.value)
    return
  testing.value = true
  const mine = epoch
  const steps = [0.25, 0.75, 0.5]
  steps.forEach((p, i) => setTimeout(() => {
    if (mine === epoch)
      move(p, 1000)
    if (i === steps.length - 1)
      testing.value = false
  }, i * 1100))
}

scope.run(() => {
  watch(settings, () => {
    if (state.phase === 'ready')
      void configure()
  }, { deep: true })
})

/** Panic (useSafety): off, until started again by hand. */
export const ossmPanic = () => halt('panic')
export const ossmStop = (by: OssmStopCause) => halt(by)

const connected = computed(() => state.status === 'connected')
const ready = computed(() => state.phase === 'ready')

export function useOssm() {
  return {
    ossm: readonly(state),
    settings,
    connected,
    /** Takes moves. */
    ready,
    testing: readonly(testing),
    connect,
    disconnect,
    start,
    stop: () => halt('hand'),
    test,
    /** Go to `pos` (0–1) over `ms`; nothing unless started. */
    move,
    /** Playback stopped or jumped: nothing more until the next move, which goes gently. */
    halt: () => mover.halt(),
  }
}
