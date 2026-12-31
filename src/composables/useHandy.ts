/**
 * useHandy — the Handy (firmware 4), over WiFi through Handy's cloud API (v3),
 * straight over Bluetooth (lib/handyBle.ts), or over the local network to a
 * Handy paired with this computer (lib/handyLan.ts, desktop app).
 *
 * useVideoSync calls follow() every frame with the video's script time, and
 * only a play, a stop, a top-up of points or an occasional clock nudge goes
 * out: the device plays the strokes itself, so fast scripts cost nothing
 * extra. Every link speaks the same protocols, so one driver for Handy's API
 * and one for the two direct links turn the same commands into an API call or
 * a message to the device. Three ways to
 * play a script (see lib/handy.ts):
 *
 * - HSP, the default: the next few seconds of the stroke script are kept in
 *   the device's buffer, shaped by the knob, an edge and the stroke range as
 *   they are sent.
 * - HSSP: the whole shaped script is uploaded to Handy's script hosting and
 *   set up once; a knob change uploads it again, and an edge stops it.
 * - HDSP, live: one "go to P over T ms" per action, sent early by half the
 *   measured round trip, as MultiFunPlayer drives the Handy.
 *
 * Generated motion (the Music source, tap tempo, a session, the gamepad) has
 * no script to buffer, so it always goes live: liveMove() takes the moves the
 * motion engine plans (lib/strokePlan.ts).
 *
 * Over WiFi, client and device agree on time through Handy's server: the
 * application ID comes from VITE_HANDY_APP_ID at build time (an ID is meant
 * to be shipped in clients; one typed in the panel overrides it), and the
 * device is picked by its connection key, from the Handy app. Over
 * Bluetooth and the local network, playhound is the server: it measures the device's clock and
 * hands it the offset, so the same "play from T at server time S" works,
 * with no internet. HSSP needs the device to fetch the script itself, so it
 * is WiFi only; Bluetooth plays it streamed.
 *
 * Usage:
 *   const handy = useHandy()
 *   await handy.connect()
 *   handy.follow({ playing, at, rate, hold })   // every frame of a scripted video
 *   handy.liveMove(pos, ms)                     // generated motion
 *   handy.halt()                                // pause, end, panic
 */

import type { ComputedRef, EffectScope } from 'vue'
import type { PathScript } from '~/lib/directPath'
import type { FunscriptAction } from '~/lib/funscriptParser'
import type { HandyAction, HandyCommand, HandyRun, HandyWant, HspCommand, HspRun, TimeSample } from '~/lib/handy'
import type { HandyLanPairing } from '~/lib/handyLan'
import type { HandyDirectLink, HandyNotification } from '~/lib/handyRpc'
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, ref, shallowRef, watch } from 'vue'
import { desktop } from '~/lib/browserApi'
import { capPathSpeed } from '~/lib/directPath'
import { clockOffset, HANDY_API, HANDY_HOSTING, handyError, handyFunscript, handyScript, HSP_BATCH, roundTrip, scriptKey, stepHandy, stepHsp } from '~/lib/handy'
import { bluetoothSupported, handyModelName, openHandyBle, pickHandy } from '~/lib/handyBle'
import { openHandyLan, pairHandyLan, unpairHandyLan } from '~/lib/handyLan'
import { MODE_HSP, NOTE } from '~/lib/handyProto'
import { HandyLinkError, HandyLinkLost } from '~/lib/handyRpc'
import { KEYS } from '~/lib/persist'
import { isAndroidApp, MISSING } from '~/lib/platform'
import { logCommand } from '~/lib/serialLog'
import { createMovePlanner, scriptMove } from '~/lib/strokePlan'
import { ceilingPerMs, filterActions, motionFilters, motionFilterVersion } from '~/plugins/filters'
import { useDeviceStore } from '~/stores/deviceStore'
import { useMotionStore } from '~/stores/motionStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'

export type HandyProtocol = 'hsp' | 'hssp' | 'hdsp'
export type HandyLink = 'wifi' | 'ble' | 'lan'

const ENV_APP_ID = String(import.meta.env.VITE_HANDY_APP_ID ?? '').trim()
/** Clock samples on connect: 30, as Handy's docs and MultiFunPlayer both use. */
const TIME_SAMPLES = 30
/** Over Bluetooth a sample is quick and the clock is measured again now and then, with fewer. */
const BLE_TIME_SAMPLES = 20
const BLE_RESYNC_SAMPLES = 8
const BLE_RESYNC_MS = 5 * 60_000
/** Points per Bluetooth message: 50 stay under the ~509 bytes one write carries, as Edi found. */
const BLE_BATCH = 50
/** A dropped Bluetooth link is tried again after these pauses, then given up. */
const BLE_RETRY_MS = [500, 2000, 5000]
/** The local network: how long to wait for the Handy to dial in, at first and after a drop. */
const LAN_WAIT_MS = 90_000
/** Waits between tries to reach the Handy over Bluetooth for pairing. */
const PAIR_RETRY_MS = [700, 2000]
/** A device found stopped mid-script again within this long: what it says of itself is not to be trusted. */
const LOST_AGAIN_MS = 30_000
/** After a failed command, wait this long before trying again. */
const BACKOFF_MS = 3000
/** The knob and an edge's hold are rounded to this before shaping, so turning them does not reshape per step. */
const SHAPE_STEP = 0.05
/** An edge this deep stops the device under HSSP, which cannot ease off mid-script. */
const HSSP_HOLD_STOP = 0.02

class HandyApiError extends Error {
  constructor(message: string, readonly offline: boolean) {
    super(message)
  }
}

// ─── Shared state ─────────────────────────────────────────────────────────────
const connectionKey = useLocalStorage(KEYS.handyKey.key, '')
const appIdOverride = useLocalStorage(KEYS.handyAppId.key, '')
const enabled = useLocalStorage(KEYS.handyEnabled.key, true)
const protocol = useLocalStorage<HandyProtocol>(KEYS.handyProtocol.key, 'hsp')
const link = useLocalStorage<HandyLink>(KEYS.handyLink.key, 'wifi')
/** Only the desktop app can listen for a Handy on the local network. */
const lanSupported = !!desktop?.handyLan
if (link.value === 'lan' && !lanSupported)
  link.value = 'wifi'
/** The Handy that was told to dial in to this computer. */
const lanPairing = useLocalStorage<HandyLanPairing | null>(KEYS.handyLan.key, null, { serializer: { read: v => JSON.parse(v), write: v => JSON.stringify(v) } })
/** Bluetooth is being used to pair or unpair. */
const pairing = ref(false)
/**
 * A plugin's path (motion.direct) while the motion engine drives it: the
 * Handy plays it as a script, its points buffered ahead like a video's,
 * instead of taking it as live moves (which came out at most ten a second
 * and, over WiFi, a round trip late: a quick pattern turned to mush). Null
 * when no path plays; a video's script then has the Handy as before.
 */
const path = shallowRef<PathScript | null>(null)
/**
 * The protocol in use: Whole script needs Handy's server, so the direct links stream instead,
 * and so does a path (Whole script would upload a file for every one).
 */
const mode = computed<HandyProtocol>(() => {
  const proto = link.value !== 'wifi' && protocol.value === 'hssp' ? 'hsp' : protocol.value
  return proto === 'hssp' && path.value ? 'hsp' : proto
})
/** Script ms added on top of the script's own offset: positive plays the device earlier. */
const offsetMs = useLocalStorage(KEYS.handyOffset.key, 0)

const state = ref<'idle' | 'connecting' | 'connected'>('idle')
const error = ref<string | null>(null)
const info = ref<{ model: string, firmware: string } | null>(null)
/** The stroke script on the device: none to play, being set up, ready, or it could not be set up. */
const script = ref<'none' | 'loading' | 'ready' | 'failed'>('none')
const playing = ref(false)
/** Typical round trip to Handy's server (or, on a direct link, to the device), ms, measured on connect. */
const roundTripMs = ref(0)
/** How early a live move leaves: half the round trip, plus the user's offset. */
const leadMs = computed(() => Math.max(0, roundTripMs.value / 2 + offsetMs.value))
/** Bumped when live moves took the device out of the script protocol, so it is set up again. */
const modeEpoch = ref(0)

const appId = computed(() => appIdOverride.value.trim() || ENV_APP_ID)

let csOffset = 0
let run: HandyRun | HspRun | null = null
// ── Direct links: Bluetooth, the local network ──
let direct: HandyDirectLink | null = null
let bleDevice: BluetoothDevice | null = null
/** Bumped by every connect and disconnect, so a reconnect loop from an older link stops. */
let linkSeq = 0
let deviceClockAt = 0
/** Listening for the Handy on the local network, and who waits for it to dial in. */
let lan: { close: () => void } | null = null
/** This Handy doesn't take Back to Handy's server over the network: straight to Bluetooth. */
let lanUnpairFailed = false
let lanTimer: ReturnType<typeof setTimeout> | undefined
let lanSettled: (() => void) | null = null
let backoffUntil = 0
/** Commands go out one at a time, in order; follow() skips frames while one is out. */
let queue: Promise<void> = Promise.resolve()
let pending = 0
let preparedKey: string | null = null
/** How long an upload waits for the video's length when a repeated stretch needs it. */
const LENGTH_WAIT_MS = 4000
let prepareSeq = 0
const uploads = new Map<string, string>()
/** HSP: a session is set up on the device, and how many points a batch may carry. */
let hspSession = false
/**
 * The device may have forgotten its script session (it dropped off the network
 * and came back, or restarted): once the backoff is over it is set up again,
 * or every later play would go nowhere with the link still "connected".
 */
let sessionLost = false
/** When the device last said it stands still mid-script, and whether to still listen to that. */
let stoodStillAt = 0
let trustPlayState = true
let hspBatch = HSP_BATCH
/** HSP: the running count of points sent, which the API wants with every add. */
let streamIndex = 0

interface Base {
  actions: FunscriptAction[]
  /** The knob's top for this script: a path is never played past the 100% its plugin asked for. */
  knobMax?: number
  min: number
  max: number
  invert: boolean
}
// ── Live moves (HDSP) ──
/** The newest move waiting while one is on its way: only the latest matters. */
let nextMove: { pos: number, ms: number, queuedAt: number } | null = null
let moveInFlight = false
/** A live move left the device in HDSP: the script protocol needs its setup again. */
let needsSetup = false
const scriptPlanner = createMovePlanner()

let scope: EffectScope | null = null
let base: ComputedRef<Base | null> | null = null
let shapedCache: { base: Base, key: string, actions: HandyAction[] } | null = null

const clientNow = () => performance.timeOrigin + performance.now()
const step = (v: number) => Math.round(v / SHAPE_STEP) * SHAPE_STEP

async function api(method: 'GET' | 'PUT', path: string, body?: unknown): Promise<any> {
  const headers: Record<string, string> = {
    'X-Connection-Key': connectionKey.value.trim(),
    'X-Api-Key': appId.value,
  }
  if (body !== undefined)
    headers['Content-Type'] = 'application/json'
  const res = await fetch(`${HANDY_API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  })
  const data = await res.json().catch(() => null)
  const err = handyError(data, res.status)
  if (err)
    throw new HandyApiError(err.message, err.offline)
  return data?.result ?? data
}

/** Measure this client's offset to the server clock. */
async function syncClock() {
  const samples: TimeSample[] = []
  for (let i = 0; i < TIME_SAMPLES; i++) {
    const sent = clientNow()
    // A plain GET with no custom headers: no CORS preflight to skew the timing.
    const res = await fetch(`${HANDY_API}/servertime`, { signal: AbortSignal.timeout(5000) })
    const received = clientNow()
    const { server_time } = await res.json()
    if (Number.isFinite(server_time))
      samples.push({ sent, received, server: server_time })
  }
  if (!samples.length)
    throw new Error('Could not read the Handy server clock')
  csOffset = clockOffset(samples)
  roundTripMs.value = Math.round(roundTrip(samples))
}

/**
 * Send a live move, 0–100 on the device's scale. One request is out at a
 * time; a move that comes in meanwhile replaces any still waiting, and its
 * time is shortened by however long it waited. The server answers without
 * waiting for the device (immediate_rsp), and the slider stops at the
 * target rather than running on if the next move is late.
 */
function sendMove(pos: number, ms: number) {
  if (state.value !== 'connected' || clientNow() < backoffUntil)
    return
  if (mode.value !== 'hdsp')
    needsSetup = true
  nextMove = { pos, ms, queuedAt: clientNow() }
  if (!moveInFlight)
    void pumpMoves()
}

async function pumpMoves() {
  moveInFlight = true
  while (nextMove) {
    const m = nextMove
    nextMove = null
    const t = Math.max(20, Math.round(m.ms - (clientNow() - m.queuedAt)))
    try {
      await driver().move(Math.round(Math.max(0, Math.min(100, m.pos)) * 10) / 10, t)
    }
    catch (e) {
      error.value = describe(e)
      backoffUntil = clientNow() + BACKOFF_MS
      nextMove = null
      if (e instanceof HandyApiError && e.offline)
        info.value = null
    }
  }
  moveInFlight = false
}

function describe(e: unknown): string {
  if (e instanceof HandyLinkError)
    return `${e.message}.`.replace(/\.\.$/, '.')
  const name = (e as { name?: string })?.name
  if ((link.value === 'ble' || pairing.value) && e instanceof DOMException) {
    // The chooser was closed without picking: nothing to report.
    if (name === 'NotFoundError' && /cancel/i.test(e.message))
      return ''
    if (name === 'NotFoundError')
      return 'No Handy found. Make sure it is on, has firmware 4 and is close by, and that the Handy app is not connected to it over Bluetooth.'
    if (name === 'NotAllowedError' || name === 'SecurityError')
      return 'Bluetooth access was refused. Allow it for this site, or use the desktop app.'
    if (name === 'NetworkError')
      return `Could not reach the Handy over Bluetooth. It may be connected to the Handy app or another program; disconnect it there first.${pairing.value ? ' If it isn\'t, turn this computer\'s Bluetooth off and on, then try again.' : ''}`
    return e.message
  }
  if (e instanceof HandyApiError) {
    if (e.offline)
      return 'The Handy went offline. It goes on by itself once it is back on WiFi.'
    if (/unauthenticated/i.test(e.message))
      return 'Handy rejected the application ID.'
    if (/invalid connection key/i.test(e.message))
      return 'That connection key is not valid. Copy it again from the Handy app.'
    return e.message
  }
  if (e instanceof DOMException && e.name === 'TimeoutError')
    return 'Handy\'s server did not answer in time.'
  if (e instanceof TypeError)
    return 'Could not reach Handy\'s server. Check the internet connection, or set a proxy in Settings → Network.'
  return (e as Error)?.message ?? String(e)
}

type AnyCommand = HandyCommand | HspCommand

function enqueue(cmd: AnyCommand, proto: HandyProtocol = mode.value) {
  pending++
  queue = queue
    .then(() => send(cmd, proto))
    .catch((e) => {
      error.value = describe(e)
      backoffUntil = clientNow() + BACKOFF_MS
      // A play that failed did not start, and points that did not arrive leave
      // a hole: either way, start over with a fresh play after the backoff.
      if (cmd.kind === 'play' || cmd.kind === 'add') {
        run = null
        playing.value = false
      }
      sessionLost = true
      if (e instanceof HandyApiError && e.offline)
        info.value = null
    })
    .finally(() => {
      pending--
    })
}

const serverNow = () => Math.round(clientNow() + csOffset)
const toPoints = (points: HandyAction[]) => points.map(p => ({ t: p.at, x: p.pos }))

/** The same commands over either link. */
interface Driver {
  /** Start an HSP session; the device's buffer size in points, 0 when it does not say. */
  setupHsp: () => Promise<number>
  setupHssp: (url: string) => Promise<void>
  /** Play from script time `at`; under HSP, replacing the buffer with `add` first. */
  play: (proto: HandyProtocol, at: number, rate: number, add: { points: HandyAction[], tail: number } | null) => Promise<void>
  add: (points: HandyAction[], tail: number) => Promise<void>
  stop: (proto: HandyProtocol) => Promise<void>
  synctime: (proto: HandyProtocol, at: number) => Promise<void>
  /** A live move: 0–100 over `t` ms. */
  move: (xp: number, t: number) => Promise<void>
}

const wifi: Driver = {
  async setupHsp() {
    const st = await api('PUT', '/hsp/setup', {})
    const max = Number(st?.max_points)
    return Number.isFinite(max) && max > 0 ? max : 0
  },
  async setupHssp(url) {
    await api('PUT', '/hssp/setup', { url })
  },
  async play(proto, at, rate, add) {
    const body: Record<string, unknown> = { start_time: Math.round(at), server_time: serverNow(), playback_rate: rate }
    if (add) {
      body.pause_on_starving = false
      body.add = { points: toPoints(add.points), flush: true, tail_point_stream_index: add.tail }
    }
    await api('PUT', `/${proto}/play`, body)
  },
  async add(points, tail) {
    const st = await api('PUT', '/hsp/add', { points: toPoints(points), tail_point_stream_index: tail })
    // 0 not set up, 2 stopped: points are added only while it plays, so it lost the session on the way.
    if (trustPlayState && (st?.play_state === 0 || st?.play_state === 2)) {
      const now = clientNow()
      trustPlayState = now - stoodStillAt > LOST_AGAIN_MS
      stoodStillAt = now
      if (trustPlayState)
        throw new Error('The Handy stopped on its own. Starting it again…')
    }
  },
  async stop(proto) {
    await api('PUT', `/${proto}/stop`)
  },
  async synctime(proto, at) {
    await api('PUT', `/${proto}/synctime`, { current_time: Math.round(at), server_time: serverNow() })
  },
  async move(xp, t) {
    // 0–1, as over Bluetooth. Handy's API reference says 0–100, but the
    // device takes anything above 1 as the very top: a Handy 1 pinned there,
    // clanking, with only exact zeros bringing it down.
    await api('PUT', '/hdsp/xpt', { xp: xp / 100, t, stop_on_target: true, immediate_rsp: true })
  },
}

function directLink(): HandyDirectLink {
  if (!direct)
    throw new HandyLinkError('The Handy is not connected')
  return direct
}

const directDriver: Driver = {
  async setupHsp() {
    const l = directLink()
    await l.request({ kind: 'modeSet', mode: MODE_HSP })
    const r = await l.request({ kind: 'hspSetup', streamId: 1 + Math.floor(Math.random() * 0x7FFFFFF0) })
    return r.hsp?.maxPoints ?? 0
  },
  async setupHssp() {
    throw new HandyLinkError('Whole script needs the Handy on WiFi')
  },
  async play(_proto, at, rate, add) {
    const l = directLink()
    // Written back to back and answered in order: waiting for the points'
    // answer first would start the play a round trip late. Stamped as it
    // leaves, so the device takes the delay on the way off itself.
    const sent = [
      ...(add ? [l.request({ kind: 'hspAdd', points: toPoints(add.points), flush: true, tail: add.tail })] : []),
      l.request({ kind: 'hspPlay', startTime: Math.round(at), serverTime: serverNow(), rate }),
    ]
    await Promise.all(sent)
  },
  async add(points, tail) {
    await directLink().request({ kind: 'hspAdd', points: toPoints(points), flush: false, tail })
  },
  async stop() {
    await directLink().request({ kind: 'hspStop' })
  },
  async synctime(_proto, at) {
    await directLink().request({ kind: 'hspCurrentTimeSet', currentTime: Math.round(at), serverTime: serverNow(), filter: 0.5 })
  },
  async move(xp, t) {
    // No answer awaited, as HandyVRC-OSC sends them: the write queue keeps them in order.
    await directLink().send({ kind: 'hdspXpt', xp: xp / 100, t, stopOnTarget: true })
  },
}

function driver(): Driver {
  return link.value === 'wifi' ? wifi : directDriver
}

async function send(cmd: AnyCommand, proto: HandyProtocol) {
  const d = driver()
  switch (cmd.kind) {
    case 'play': {
      let add: { points: HandyAction[], tail: number } | null = null
      if ('points' in cmd && cmd.points.length) {
        streamIndex += cmd.points.length
        add = { points: cmd.points, tail: streamIndex }
      }
      logCommand(`[Handy] ${proto} play at=${Math.round(cmd.at)}ms rate=${cmd.rate}${add ? ` +${add.points.length} points` : ''}`)
      playing.value = true
      await d.play(proto, cmd.at, cmd.rate, add)
      error.value = null
      break
    }
    case 'add':
      streamIndex += cmd.points.length
      await d.add(cmd.points, streamIndex)
      break
    case 'stop':
      logCommand(`[Handy] ${proto} stop`)
      playing.value = false
      await d.stop(proto)
      break
    case 'synctime':
      await d.synctime(proto, cmd.at)
      break
  }
}

async function upload(text: string, key: string): Promise<string> {
  const hit = uploads.get(key)
  if (hit)
    return hit
  const form = new FormData()
  form.append('file', new Blob([text], { type: 'application/json' }), 'playhound.funscript')
  const res = await fetch(`${HANDY_HOSTING}/upload`, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) })
  const data = await res.json().catch(() => null)
  if (!res.ok || typeof data?.url !== 'string')
    throw new Error(handyError(data, res.status || 500)?.message ?? 'Could not upload the script to Handy')
  uploads.set(key, data.url)
  return data.url
}

/**
 * HSSP: put `text` on the device, unless it is already there. Setting up
 * stops any play, so the next frame starts it again from wherever the video is.
 */
async function prepareHssp(text: string | null) {
  const seq = ++prepareSeq
  if (text === null) {
    preparedKey = null
    script.value = 'none'
    halt()
    return
  }
  const key = scriptKey(text)
  if (key === preparedKey && script.value === 'ready')
    return
  script.value = 'loading'
  run = null
  playing.value = false
  try {
    const url = await upload(text, key)
    // A play or stop still on its way must not land after the new setup.
    await queue
    if (seq !== prepareSeq)
      return
    logCommand('[Handy] hssp setup')
    await driver().setupHssp(url)
    if (seq !== prepareSeq)
      return
    preparedKey = key
    script.value = 'ready'
    error.value = null
  }
  catch (e) {
    if (seq !== prepareSeq)
      return
    preparedKey = null
    script.value = 'failed'
    error.value = describe(e)
    // Offline or not answering: tried again while the video plays, less often than a stream's setup (it uploads).
    sessionLost = true
    backoffUntil = clientNow() + BACKOFF_MS * 3
  }
}

/**
 * HSP: a session on the device, once per connection. The points themselves
 * go with each play, so a new script only needs the next play to start over.
 */
async function prepareHsp(has: boolean) {
  const seq = ++prepareSeq
  run = null
  if (!has) {
    script.value = 'none'
    halt()
    return
  }
  if (hspSession) {
    script.value = 'ready'
    return
  }
  script.value = 'loading'
  playing.value = false
  try {
    await queue
    if (seq !== prepareSeq)
      return
    logCommand(`[Handy] hsp setup (${{ wifi: 'WiFi', ble: 'Bluetooth', lan: 'local network' }[link.value]})`)
    const max = await driver().setupHsp()
    if (seq !== prepareSeq)
      return
    // Half the buffer at most, so a top-up never pushes out points still to play.
    const cap = link.value === 'ble' ? BLE_BATCH : HSP_BATCH
    hspBatch = max > 0 ? Math.max(2, Math.min(cap, Math.floor(max / 2))) : cap
    streamIndex = 0
    hspSession = true
    script.value = 'ready'
    error.value = null
  }
  catch (e) {
    if (seq !== prepareSeq)
      return
    script.value = 'failed'
    error.value = describe(e)
    sessionLost = true
    backoffUntil = clientNow() + BACKOFF_MS
  }
}

/** Stop the device if it is playing (or about to). */
function halt(proto: HandyProtocol = mode.value) {
  if (proto === 'hdsp') {
    // Every live move stops on its target: nothing more to send.
    scriptPlanner.reset()
    playing.value = false
    return
  }
  if (state.value !== 'connected' || (!run && !pending && !playing.value))
    return
  run = null
  enqueue({ kind: 'stop' }, proto)
}

// ─── Direct links ────────────────────────────────────────────────────────────────

/**
 * Measure the device's clock against ours and hand it the offset, so the
 * device can read "server time" stamps as ours: playhound is the server.
 */
async function syncDeviceClock(l: HandyDirectLink, count: number) {
  const samples: TimeSample[] = []
  for (let i = 0; i < count; i++) {
    const sent = clientNow()
    const r = await l.request({ kind: 'clockOffsetGet' })
    const received = clientNow()
    if (r.clock)
      samples.push({ sent, received, server: r.clock.time })
  }
  if (!samples.length)
    throw new HandyLinkError('Could not read the Handy\'s clock')
  // clockOffset gives device ≈ ours + o; the device wants ours − its own.
  const rtd = roundTrip(samples)
  await l.request({ kind: 'clockOffsetSet', offset: Math.round(-clockOffset(samples)), rtd: Math.round(rtd) })
  csOffset = 0
  roundTripMs.value = Math.round(rtd)
  deviceClockAt = clientNow()
}

const PROBLEMS: Record<number, string> = {
  [NOTE.tempHigh]: 'The Handy is running hot and may stop moving. Give it a rest.',
  [NOTE.sliderBlocked]: 'The Handy\'s slider is blocked.',
}
const CLEARS: Record<number, number> = {
  [NOTE.tempOk]: NOTE.tempHigh,
  [NOTE.sliderUnblocked]: NOTE.sliderBlocked,
}

function onNotification(n: HandyNotification) {
  if (n.which === NOTE.error && n.error) {
    error.value = `The Handy reported an error${n.error.message ? `: ${n.error.message}` : ` (${n.error.code})`}.`
    logCommand(`[Handy] error ${n.error.code} ${n.error.message}`)
  }
  else if (PROBLEMS[n.which]) {
    error.value = PROBLEMS[n.which]
  }
  else if (CLEARS[n.which]) {
    if (error.value === PROBLEMS[CLEARS[n.which]])
      error.value = null
  }
  else if (n.which === NOTE.lowMemoryError) {
    // It dropped a message for want of memory: send smaller ones from now on.
    hspBatch = Math.max(10, Math.floor(hspBatch / 2))
    logCommand(`[Handy] low memory, batches of ${hspBatch} points from now on`)
  }
  else if (n.which === NOTE.hspStarving) {
    logCommand('[Handy] hsp ran out of points')
  }
}

/** Forget whatever the device was doing: a new link starts every protocol from scratch. */
function freshSession() {
  run = null
  playing.value = false
  backoffUntil = 0
  preparedKey = null
  hspSession = false
  sessionLost = false
  stoodStillAt = 0
  trustPlayState = true
  needsSetup = false
  nextMove = null
  scriptPlanner.reset()
}

async function attachBle(device: BluetoothDevice, seq: number, samples = BLE_TIME_SAMPLES) {
  direct?.close()
  direct = null
  const l = await openHandyBle(device, { onNotification, onDrop: () => onBleDrop(seq) })
  if (seq !== linkSeq) {
    l.close()
    return
  }
  direct = l
  await syncDeviceClock(l, samples)
  info.value = { model: handyModelName(device.name), firmware: '' }
  freshSession()
}

function onBleDrop(seq: number) {
  if (seq !== linkSeq)
    return
  direct = null
  freshSession()
  if (state.value !== 'connected')
    return
  state.value = 'connecting'
  error.value = 'Lost the Bluetooth link to the Handy. Reconnecting…'
  logCommand('[Handy] Bluetooth link dropped')
  void reconnectBle(seq)
}

async function reconnectBle(seq: number) {
  for (const wait of BLE_RETRY_MS) {
    await new Promise(r => setTimeout(r, wait))
    if (seq !== linkSeq || !bleDevice)
      return
    try {
      // Fewer clock samples: the video is likely playing, and the Handy waits.
      await attachBle(bleDevice, seq, BLE_RESYNC_SAMPLES * 2)
      if (seq !== linkSeq)
        return
      error.value = null
      state.value = 'connected'
      return
    }
    catch {}
  }
  if (seq !== linkSeq)
    return
  state.value = 'idle'
  info.value = null
  error.value = 'Lost the Bluetooth link to the Handy. Check it is on and close by, then connect again.'
}

// ── The local network ──

/** What the Handy says it is (ResponsePublicInfoGet.hw_model_number). */
const LAN_MODELS: Record<number, string> = { 3: 'Handy 2', 4: 'Handy 2 Pro' }

/** Whoever waits for connect() goes on: it is up, or it is over. */
function settleLan() {
  clearTimeout(lanTimer)
  lanSettled?.()
  lanSettled = null
}

function stopLan() {
  lan?.close()
  lan = null
  settleLan()
}

/** The Handy has a while to dial in; it tries by itself. */
function waitForLan(seq: number, message: string) {
  clearTimeout(lanTimer)
  lanTimer = setTimeout(() => {
    if (seq !== linkSeq)
      return
    direct = null
    state.value = 'idle'
    info.value = null
    error.value = message
    stopLan()
  }, LAN_WAIT_MS)
}

async function attachLan(l: HandyDirectLink, seq: number) {
  if (seq !== linkSeq)
    return
  direct = l
  // It dialled in anew, without the drop before being noticed.
  if (state.value === 'connected')
    state.value = 'connecting'
  try {
    await syncDeviceClock(l, BLE_TIME_SAMPLES)
    const i = (await l.request({ kind: 'publicInfoGet' }).catch(() => null))?.info
    if (seq !== linkSeq || direct !== l)
      return
    info.value = { model: (i && LAN_MODELS[i.model]) || 'Handy', firmware: i?.firmware ?? '' }
    freshSession()
    error.value = null
    state.value = 'connected'
    settleLan()
  }
  catch (e) {
    // Gone again already, or not answering: it dials in again, or the wait runs out.
    if (seq === linkSeq && direct === l)
      error.value = describe(e)
  }
}

function onLanDrop(seq: number) {
  if (seq !== linkSeq)
    return
  direct = null
  freshSession()
  if (state.value !== 'connected')
    return
  state.value = 'connecting'
  error.value = 'The Handy left the network. It goes on by itself once it is back.'
  logCommand('[Handy] local network link dropped')
  waitForLan(seq, 'The Handy did not come back on the network. Check it is on, then connect again.')
}

/** The script shaped for the knob and hold as they stand, rebuilt only when either moves a step. */
function shapedNow(b: Base, knob: number, hold: number): { shape: string, actions: HandyAction[] } {
  const key = `${step(knob).toFixed(2)}|${step(hold).toFixed(2)}`
  if (shapedCache?.base !== b || shapedCache.key !== key) {
    shapedCache = {
      base: b,
      key,
      actions: handyScript(b.actions, { knob: step(knob), hold: step(hold), min: b.min, max: b.max, invert: b.invert }),
    }
  }
  return { shape: key, actions: shapedCache.actions }
}

export function useHandy() {
  const scripts = useScriptStore()
  const device = useDeviceStore()
  const control = useSessionControlStore()
  const motion = useMotionStore()

  // Once per app: keep the device's script in step with the loaded one.
  if (!scope) {
    scope = effectScope(true)
    scope.run(() => {
      base = computed(() => {
        const axis = device.axisConfigs.L0
        const p = path.value
        if (p) {
          // A plugin's path, held to the speed ceiling as the engine holds
          // it for every other device. The knob, range and edges shape it
          // below like any script.
          return { actions: capPathSpeed(p.points, ceilingPerMs(motion.maxSpm)), knobMax: 1, min: axis?.min ?? 0, max: axis?.max ?? 1, invert: axis?.invert ?? false }
        }
        const s = scripts.activeScripts.find(x => x.channel === 'L0')
        if (!s || !s.parsed.actions.length)
          return null
        // The device plays points, not frames, so plugins' motion filters
        // run over every point, again whenever one is set or removed (under
        // Whole script that uploads the script again).
        void motionFilterVersion.value
        const actions = motionFilters.active()
          ? filterActions(s.parsed.actions, 'L0', motionFilters.apply, ceilingPerMs(motion.maxSpm))
          : s.parsed.actions
        return { actions, min: axis?.min ?? 0, max: axis?.max ?? 1, invert: axis?.invert ?? false }
      })
      /** HSSP: the whole shaped script as uploaded. */
      const hsspText = computed(() => {
        const b = base!.value
        if (!b || mode.value !== 'hssp')
          return null
        return handyFunscript(handyScript(b.actions, { knob: step(control.intensityScale), min: b.min, max: b.max, invert: b.invert }))
      })

      let timer: ReturnType<typeof setTimeout> | undefined
      watch([hsspText, base, state, mode, modeEpoch, () => scripts.awaitingLength], ([text, b, st, proto, , waiting]) => {
        clearTimeout(timer)
        if (st !== 'connected')
          return
        if (proto === 'hdsp') {
          // Nothing to set up: moves go one by one.
          ++prepareSeq
          run = null
          scriptPlanner.reset()
          script.value = b ? 'ready' : 'none'
          return
        }
        if (proto === 'hsp') {
          void prepareHsp(!!b)
          return
        }
        // A knob turned step by step or a range dragged settles first. A
        // repeated stretch waits for the video's length, which reshapes the
        // script (a few seconds at most: a video may never say).
        const wait = waiting ? LENGTH_WAIT_MS : script.value === 'ready' || script.value === 'loading' ? 800 : 0
        timer = setTimeout(() => void prepareHssp(text), wait)
      }, { immediate: true })

      // Switching protocol stops what the old one was playing, and the new
      // one starts from its setup: the device's mode followed the old one.
      watch(mode, (_now, was) => {
        if (state.value === 'connected')
          halt(was)
        run = null
        preparedKey = null
        hspSession = false
        needsSetup = false
        script.value = 'none'
      }, { flush: 'sync' })
    })
  }

  /** Pick a Handy and connect over Bluetooth. Must come from a click. */
  async function connectBle() {
    // Straight from the click: the chooser needs it.
    return connectBleWith(pickHandy)
  }

  /**
   * Connect over Bluetooth to a Handy the browser already lets this page use
   * (one from navigator.bluetooth.getDevices()), with no chooser: the startup
   * reconnect of the Handy used last.
   */
  async function connectBleDevice(known: BluetoothDevice) {
    return connectBleWith(async () => known)
  }

  async function connectBleWith(pick: () => Promise<BluetoothDevice>) {
    if (!bluetoothSupported) {
      error.value = isAndroidApp ? MISSING.bluetooth : 'This browser has no Web Bluetooth. Use Chrome, Edge or the desktop app, or connect over WiFi.'
      return
    }
    const seq = ++linkSeq
    state.value = 'connecting'
    try {
      const device = await pick()
      if (seq !== linkSeq)
        return
      bleDevice = device
      await attachBle(device, seq)
      if (seq !== linkSeq)
        return
      state.value = 'connected'
    }
    catch (e) {
      if (seq !== linkSeq)
        return
      direct?.close()
      direct = null
      bleDevice = null
      state.value = 'idle'
      info.value = null
      error.value = describe(e) || null
    }
  }

  /** Listen for the paired Handy; done once it is connected, or won't be. */
  async function connectLan() {
    const p = lanPairing.value
    if (!desktop?.handyLan) {
      error.value = 'The local network needs the desktop app.'
      return
    }
    if (!p) {
      error.value = 'Pair the Handy with this computer first.'
      return
    }
    const seq = ++linkSeq
    stopLan()
    state.value = 'connecting'
    const settled = new Promise<void>(resolve => (lanSettled = resolve))
    waitForLan(seq, 'The Handy did not come. Check it is on and on the same WiFi as this computer, turn it off and on once, and see that the firewall lets playhound through.')
    const listening = openHandyLan(desktop.handyLan, p, {
      onLink: l => void attachLan(l, seq),
      onNotification,
      onDrop: () => onLanDrop(seq),
    })
    lan = listening
    try {
      await listening.ready
    }
    catch (e) {
      if (seq !== linkSeq)
        return
      state.value = 'idle'
      error.value = describe(e)
      stopLan()
    }
    await settled
  }

  /**
   * Pick a Handy over Bluetooth for a moment, to change where it dials. Must
   * come from a click. A link that fails is tried again, so `run` may start
   * over after it took effect.
   */
  async function overBluetooth(run: (l: HandyDirectLink, d: BluetoothDevice) => Promise<void>): Promise<boolean> {
    if (pairing.value)
      return false
    error.value = null
    if (!bluetoothSupported) {
      error.value = MISSING.bluetooth
      return false
    }
    pairing.value = true
    try {
      const d = await pickHandy()
      for (let i = 0; ; i++) {
        try {
          const l = await openHandyBle(d, { onNotification: () => {}, onDrop: () => {} })
          try {
            await run(l, d)
          }
          finally {
            await l.close()
          }
          return true
        }
        catch (e) {
          if (i >= PAIR_RETRY_MS.length || !(e instanceof HandyLinkLost || e instanceof DOMException))
            throw e
          logCommand(`[Handy] Bluetooth failed while pairing, trying again: ${(e as Error).message}`)
          await new Promise(r => setTimeout(r, PAIR_RETRY_MS[i]))
        }
      }
    }
    catch (e) {
      error.value = describe(e) || null
      return false
    }
    finally {
      pairing.value = false
    }
  }

  /** Point a Handy at this computer. Must come from a click. */
  function pairLan() {
    return overBluetooth(async (l, d) => {
      lanPairing.value = await pairHandyLan(l, {
        addresses: await desktop!.handyLan!.addresses(),
        deviceId: d.id,
        name: handyModelName(d.name),
        previous: lanPairing.value,
        save: p => (lanPairing.value = p),
      })
    })
  }

  /** Send a Handy back to Handy's own server. Must come from a click. */
  async function unpairLan() {
    if (pairing.value)
      return false
    const p = lanPairing.value
    if (p && direct && link.value === 'lan' && state.value === 'connected' && !lanUnpairFailed) {
      // It is right here on the network: no Bluetooth needed, if it takes it that way.
      const l = direct
      pairing.value = true
      error.value = null
      try {
        halt()
        await unpairHandyLan(l, p.deviceId, p, true)
        lanPairing.value = null
        // It is leaving: nothing waits for its answers.
        stopLan()
        await disconnect()
        error.value = null
        return true
      }
      catch (e) {
        lanUnpairFailed = true
        logCommand(`[Handy] not unpaired over the network, Bluetooth next: ${(e as Error).message}`)
      }
      finally {
        pairing.value = false
      }
      // The chooser needs a fresh click.
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        error.value = 'The Handy did not take that over the network. Turn on its Bluetooth (hold its Bluetooth button), then press Back to Handy\'s server again.'
        return false
      }
    }
    const done = await overBluetooth(async (l, d) => {
      if (await unpairHandyLan(l, d.id, lanPairing.value))
        lanPairing.value = null
    })
    if (done && link.value === 'lan' && !lanPairing.value && state.value !== 'idle')
      await disconnect()
    return done
  }

  async function connect() {
    error.value = null
    if (link.value === 'ble')
      return connectBle()
    if (link.value === 'lan')
      return connectLan()
    if (!connectionKey.value.trim()) {
      error.value = 'Enter the connection key from the Handy app first.'
      return
    }
    if (!appId.value) {
      error.value = 'This build has no Handy application ID. Add one under Advanced.'
      return
    }
    state.value = 'connecting'
    try {
      const { connected } = await api('GET', '/connected')
      if (!connected)
        throw new Error('The Handy is not online. Turn it on and connect it to WiFi in the Handy app, then try again.')
      const i = await api('GET', '/info')
      if (i?.fw_status === 2)
        throw new Error(`The Handy needs a firmware update (it has ${i.fw_version ?? 'an old version'}; WiFi control needs v4).`)
      info.value = { model: String(i?.hw_model_name ?? 'Handy'), firmware: String(i?.fw_version ?? '') }
      await syncClock()
      freshSession()
      state.value = 'connected'
    }
    catch (e) {
      state.value = 'idle'
      info.value = null
      error.value = describe(e)
    }
  }

  async function disconnect() {
    halt()
    await queue
    prepareSeq++
    linkSeq++
    direct?.close()
    direct = null
    bleDevice = null
    state.value = 'idle'
    stopLan()
    info.value = null
    script.value = 'none'
    preparedKey = null
    hspSession = false
    run = null
    playing.value = false
  }

  /**
   * Called every frame while a video plays; sends only when something
   * changed. `hold` is the edge's (0–1). Ignored while a plugin's path has
   * the Handy (the motion engine lets go of it as soon as a script plays).
   */
  function follow(want: HandyWant & { hold: number }) {
    if (!path.value)
      drive(want)
  }

  /**
   * Called every frame while the motion engine drives a plugin's path
   * (motion.direct): the Handy plays it as a script on the path's clock.
   * Null when the path ends or the engine lets go: a video's script, if
   * any, gets the Handy back.
   */
  function followPath(p: PathScript | null, now = performance.now()) {
    if (p !== path.value)
      path.value = p
    if (p)
      drive({ playing: true, at: now - p.start, rate: 1, hold: control.holdBack })
  }

  function drive(want: HandyWant & { hold: number }) {
    if (state.value !== 'connected')
      return
    const again = sessionLost && want.playing && !pending && clientNow() >= backoffUntil
    if ((needsSetup || again) && mode.value !== 'hdsp') {
      // Live moves since the last setup switched the device to HDSP, or it lost the session.
      if (again)
        logCommand('[Handy] setting the script up again')
      needsSetup = false
      sessionLost = false
      hspSession = false
      preparedKey = null
      run = null
      script.value = 'none'
      modeEpoch.value++
      return
    }
    if (script.value !== 'ready' || pending)
      return
    const now = clientNow()
    if (now < backoffUntil)
      return
    if (direct && now - deviceClockAt > BLE_RESYNC_MS) {
      // Two clocks drift apart by a fraction of a second an hour: measure again now and then.
      const l = direct
      deviceClockAt = now
      pending++
      queue = queue.then(() => syncDeviceClock(l, BLE_RESYNC_SAMPLES)).catch(() => {}).finally(() => {
        pending--
      })
      return
    }
    if (mode.value === 'hdsp') {
      const b = base?.value
      if (!b || !want.playing || !enabled.value) {
        halt('hdsp')
        return
      }
      // The move that lands half a round trip from now, aimed at the next action.
      const t = want.at + leadMs.value * (want.rate || 1)
      const move = scriptPlanner.planned(scriptMove(shapedNow(b, knobFor(b), want.hold).actions, t, want.rate))
      if (move) {
        playing.value = true
        sendMove(move.pos * 100, move.ms)
      }
      return
    }
    const at = want.at + offsetMs.value
    let next: { cmd: AnyCommand | null, run: HandyRun | HspRun | null }
    if (mode.value === 'hssp') {
      next = stepHandy(run, { playing: want.playing && enabled.value && want.hold < HSSP_HOLD_STOP, at, rate: want.rate }, now)
    }
    else {
      const b = base?.value
      if (!b)
        return
      next = stepHsp(run as HspRun | null, { playing: want.playing && enabled.value, at, rate: want.rate }, now, shapedNow(b, knobFor(b), want.hold), hspBatch)
    }
    run = next.run
    if (next.cmd)
      enqueue(next.cmd)
  }

  function knobFor(b: Base): number {
    return b.knobMax === undefined ? control.intensityScale : Math.min(b.knobMax, control.intensityScale)
  }

  function setEnabled(v: boolean) {
    enabled.value = v
    if (!v)
      halt()
  }

  /** 0–1 on the stroke axis, through its range and direction, to the device's 0–100. */
  function devicePos(pos: number): number {
    const axis = device.axisConfigs.L0
    const lo = axis?.min ?? 0
    const hi = axis?.max ?? 1
    let p = lo + Math.max(0, Math.min(1, pos)) * (hi - lo)
    if (axis?.invert)
      p = lo + hi - p
    return p * 100
  }

  /** A move of generated motion (0–1 before the axis range), sent live. */
  function liveMove(pos: number, ms: number) {
    if (enabled.value)
      sendMove(devicePos(pos), ms)
  }

  /** Generated motion stopped: settle at the resting point, gently. */
  function liveRest(ms = 600) {
    if (enabled.value && state.value === 'connected')
      sendMove(devicePos(device.axisConfigs.L0?.defaultPos ?? 0.5), ms)
  }

  return {
    connectionKey,
    appIdOverride,
    hasBuiltInAppId: !!ENV_APP_ID,
    enabled,
    protocol,
    /** The protocol in use: Whole script falls back to Streamed on a direct link. */
    mode,
    link,
    bluetoothSupported,
    lanSupported,
    /** The Handy paired with this computer, for the local network. */
    lanPairing,
    /** Pairing or unpairing, over Bluetooth. */
    pairing,
    pairLan,
    unpairLan,
    offsetMs,
    state,
    connected: computed(() => state.value === 'connected'),
    roundTripMs,
    leadMs,
    liveMove,
    liveRest,
    error,
    info,
    script,
    playing,
    connect,
    connectBleDevice,
    /** The Bluetooth Handy in use, to find it again next time (its id is stable for this browser profile). */
    bleDeviceInfo: () => (bleDevice ? { id: bleDevice.id, name: bleDevice.name ?? undefined } : null),
    /** Over WiFi it can connect without a click: there is a connection key and an application ID. */
    canConnectWifi: () => !!connectionKey.value.trim() && !!appId.value,
    disconnect,
    follow,
    followPath,
    /** A plugin's path has the Handy (see followPath): a stopping video leaves it alone. */
    followingPath: computed(() => !!path.value),
    halt,
    setEnabled,
  }
}
