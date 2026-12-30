<script setup lang="ts">
import type { ButtplugClientDevice } from 'buttplug'
import type { MenuItem } from '~/components/ui/menu'
import type { Transport } from '~/composables/useDeviceConnect'
import type { VibeCurve, VibeSettings, VibeSource } from '~/lib/vibeMap'
import type { AxisConfig, DevicePreset } from '~/stores/deviceStore'
import { useIntervalFn } from '@vueuse/core'
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import AutoblowSection from '~/components/device/AutoblowSection.vue'
import CoyoteSection from '~/components/device/CoyoteSection.vue'
import DeviceLastCommand from '~/components/device/DeviceLastCommand.vue'
import EstimSection from '~/components/device/EstimSection.vue'
import HeadphoneDelayControl from '~/components/device/HeadphoneDelayControl.vue'
import IntifaceEngineSection from '~/components/device/IntifaceEngineSection.vue'
import LatencyControl from '~/components/device/LatencyControl.vue'
import OfsServerSection from '~/components/device/OfsServerSection.vue'
import OssmSection from '~/components/device/OssmSection.vue'
import SerialLogViewer from '~/components/device/SerialLogViewer.vue'
import TcodeNetLink from '~/components/device/TcodeNetLink.vue'
import { isStrengthToy, outputsOf, toyName, useButtplug } from '~/composables/useButtplug'
import { TONE_DOT as DOT, explainSerialError, TONE_TILE as TILE, useDeviceConnect } from '~/composables/useDeviceConnect'
import { useDeviceMemory } from '~/composables/useDeviceMemory'
import { useHandy } from '~/composables/useHandy'
import { useHeartRate } from '~/composables/useHeartRate'
import { useHeartSteer } from '~/composables/useHeartSteer'
import { usesEngine } from '~/composables/useIntifaceEngine'
import { useOfsServer } from '~/composables/useOfsServer'
import { useSectionOpen } from '~/composables/useSectionOpen'
import { useSettings } from '~/composables/useSettings'
import { axisOutput, useTCode } from '~/composables/useTCode'
import { useTCodeNet } from '~/composables/useTCodeNet'
import { toast } from '~/composables/useToast'
import { useVibeSync } from '~/composables/useVibeSync'
import { headphoneDelayMs, useDeviceLatency } from '~/composables/useVideoSync'
import { isVibeChannel } from '~/lib/axisMap'
import { webSerial } from '~/lib/browserApi'
import { HANDY_STARTUP_TRIES } from '~/lib/deviceMemory'
import { HANDY_OTA_URL } from '~/lib/handy'
import { DEFAULT_REST, guardLine, MAX_LINE_DROP, REST_MAX, REST_MIN } from '~/lib/heartRate'
import { defaultSteer, STEER_MAX, STEER_MIN, STEER_SPAN, STEER_SPEED_MAX, STEER_SPEED_MIN, steerTarget } from '~/lib/heartSteer'
import { isAndroidApp, MISSING } from '~/lib/platform'
import { serialLog } from '~/lib/serialLog'
import { canInvert, DEFAULT_VIBE, isScriptSource, knownSource, VIBE_LEAD_MAX, VIBE_SOURCES } from '~/lib/vibeMap'
import { cancelPaint, requestPaint } from '~/lib/videoSolo'
import { useDeviceStore } from '~/stores/deviceStore'
import { useMotionStore } from '~/stores/motionStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useStatsStore } from '~/stores/statsStore'
import { useUiStore } from '~/stores/uiStore'

const device = useDeviceStore()
const ui = useUiStore()
const bp = useButtplug()
const handy = useHandy()
const { homeAllAxes } = useTCode()
const net = useTCodeNet()
const ofs = useOfsServer()
const { downloadGoon, importGoon } = useSettings()
const conn = useDeviceConnect()
const {
  transport,
  tcodeNet,
  serialConnecting: connecting,
  connectSerial,
  disconnectSerial,
  serialSummary,
  bpUrl,
  bpConnecting,
  connectIntiface: connectBp,
  disconnectIntiface: disconnectBp,
  handyBle,
  handyLan,
  handyIcon,
  handyBusy,
  connectHandy,
  disconnectHandy,
  status,
  held,
  releaseOutput,
} = conn

const pct = (v: number) => `${Math.round(v * 100)}%`
/** Keep a sliver of travel; min == max would pin the axis (or a toy's range) in place. */
const MIN_SPAN = 0.05

// ─── Persistence ──────────────────────────────────────────────────────────────
// The device config is loaded at startup and saved on every change by the page itself
// (pages/index.vue), whatever panel is open: this panel no longer does either. It used to be
// the only thing that saved, so a change made while it was closed was lost.

// ─── Transport ────────────────────────────────────────────────────────────────
// Connecting, the status line and the test stroke are useDeviceConnect's,
// shared with the first-run setup.
onMounted(() => {
  // Land on whichever link is actually up, when only one is.
  const up = ([
    ['serial', device.connected || net.status.value !== 'idle'],
    ['buttplug', bp.connected.value],
    ['handy', handy.connected.value],
    ['ofs', ofs.state.value.players.length > 0],
  ] as const).filter(([, on]) => on)
  if (up.length === 1)
    transport.value = up[0][0]
  // And on the TCode link that is up, when only one is.
  const netOn = net.status.value !== 'idle'
  if (netOn !== device.serialUp)
    net.settings.value = { ...net.settings.value, link: netOn ? 'network' : 'usb' }
})

// ─── TCode link: USB (Web Serial) or the network ─────────────────────────────
const tcodeLink = computed({
  get: () => net.settings.value.link,
  set: (v: 'usb' | 'network') => conn.setTcodeLink(v),
})
/** Both links can be up at once (an OSR on USB and restim, say); the switch only picks which one to look at, and says which are on. */
const TCODE_LINKS = computed(() => [
  { value: 'usb' as const, label: device.serialUp ? 'USB · on' : 'USB', icon: 'i-carbon-usb', title: 'Web Serial: an OSR2, SR6 or SSR1 on a cable' },
  { value: 'network' as const, label: net.status.value !== 'idle' ? 'Network · on' : 'Network', icon: 'i-carbon-network-3', title: 'WebSocket or UDP: an ESP32 build on WiFi, or restim' },
])

const tcodeIcon = computed(() => (tcodeNet.value ? 'i-carbon-network-3' : 'i-carbon-usb'))
const TRANSPORTS = computed(() => [
  { value: 'serial' as const, label: 'TCode', icon: tcodeIcon.value, title: 'TCode over USB or the network (OSR2, SR6, SSR1, restim…)' },
  { value: 'buttplug' as const, label: 'Intiface', icon: 'i-brand-intiface', title: 'Any toy Intiface Central supports' },
  { value: 'handy' as const, label: 'Handy', icon: handyIcon.value, title: 'The Handy over WiFi, Bluetooth or the local network' },
  ...(ofs.available ? [{ value: 'ofs' as const, label: 'OFS', icon: 'i-carbon-data-share', title: 'A device player such as RustyFunPlayer, over the OpenFunscripter WebSocket API' }] : []),
])
const TRANSPORT_ICON = computed<Record<Transport, string>>(() => ({
  serial: tcodeIcon.value,
  buttplug: 'i-brand-intiface',
  handy: handyIcon.value,
  ofs: 'i-carbon-data-share',
}))

// ─── Serial ───────────────────────────────────────────────────────────────────
const showSerialOptions = ref(false)
const BAUD_RATES = [9600, 19200, 38400, 57600, 115200, 230400].map(v => ({ value: v, label: `${v}` }))
const TCODE_VERSIONS = [
  { value: 'v3' as const, label: 'v3 · 0000–9999' },
  { value: 'v2' as const, label: 'v2 · 000–999' },
]

// The read loop drops `connected` when the cable is pulled; say so (and wait for it to come back).
conn.watchSerialLoss()

// ─── The devices used last (useDeviceMemory) ─────────────────────────────────
const memo = useDeviceMemory()
const OFFER_ICON: Record<string, string> = {
  'intiface': 'i-brand-intiface',
  'tcode-net': 'i-carbon-network-3',
  'tcode-usb': 'i-carbon-usb',
  'handy-wifi': 'i-carbon-wifi',
  'handy-ble': 'i-carbon-bluetooth',
  'handy-lan': 'i-carbon-network-3',
}
/** A clock for the "trying again in 5 s" lines, ticking only while something waits to try again. */
const clockNow = ref(performance.now())
const waiting = computed(() => bp.reconnecting.value || !!memo.usbRetry.value || !!memo.handyStartup.value)
useIntervalFn(() => {
  if (waiting.value)
    clockNow.value = performance.now()
}, 500)
const secondsTo = (at: number) => Math.max(0, Math.ceil((at - clockNow.value) / 1000))

// ─── Buttplug ─────────────────────────────────────────────────────────────────
const bpEnabled = computed({
  get: () => bp.enabled.value,
  set: v => bp.setEnabled(v),
})

function deviceKinds(d: ButtplugClientDevice) {
  const o = outputsOf(d)
  const out: string[] = []
  if (o.linear)
    out.push('Linear')
  if (o.vibrate)
    out.push('Vibe')
  if (o.rotate)
    out.push('Rotate')
  if (o.oscillate)
    out.push('Oscillate')
  return out
}

// ─── The Handy (WiFi, Bluetooth or the local network) ────────────────────────────────────────────
const handyAdvanced = ref(!handy.hasBuiltInAppId && handy.link.value === 'wifi')
const HANDY_LINKS = [
  { value: 'wifi' as const, label: 'WiFi', icon: 'i-carbon-wifi', title: 'Through Handy\'s server, with the connection key from the Handy app' },
  { value: 'ble' as const, label: 'Bluetooth', icon: 'i-carbon-bluetooth', title: 'Straight to the Handy from this computer, no internet needed' },
  ...(handy.lanSupported ? [{ value: 'lan' as const, label: 'Local', icon: 'i-carbon-network-3', title: 'Over your own network to a Handy paired with this computer, no internet needed' }] : []),
]
const handyEnabled = computed({
  get: () => handy.enabled.value,
  set: v => handy.setEnabled(v),
})
const handyNeedsUpdate = computed(() => /firmware update/i.test(handy.error.value ?? ''))
const signedMs = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v)} ms`

const HANDY_PROTOCOLS = [
  { value: 'hsp' as const, label: 'Streamed', title: 'HSP: the next few seconds at a time; the knob and edges apply at once' },
  { value: 'hdsp' as const, label: 'Live', title: 'HDSP: every move sent as it happens, as MultiFunPlayer does' },
  { value: 'hssp' as const, label: 'Whole script', title: 'HSSP: the whole script up front; rides out a poor connection' },
]
/** Whole script needs Handy's server: the device fetches it from there. */
const handyProtocols = computed(() => (handyBle.value || handyLan.value ? HANDY_PROTOCOLS.filter(p => p.value !== 'hssp') : HANDY_PROTOCOLS))
const handyMode = computed({
  get: () => handy.mode.value,
  set: v => (handy.protocol.value = v),
})
const HANDY_PROTOCOL_HINT: Record<string, string> = {
  hsp: 'Streamed: a few seconds of the script at a time, played on the Handy\'s own clock, so the knob and edges apply within a second. The steadiest choice for fast scripts.',
  hdsp: 'Live: every move is sent as the video reaches it, early by half the round trip, as MultiFunPlayer does. Follows everything at once, but a slow or uneven connection shows in the strokes.',
  hssp: 'Whole script: uploaded to Handy\'s script hosting and played from there, so a poor connection matters least. A knob change uploads it again, and an edge stops the Handy instead of easing off.',
}
const handyScriptLine = computed(() => {
  const mode = handy.mode.value
  switch (handy.script.value) {
    case 'loading':
      return { tone: 'info' as const, text: mode === 'hsp' ? 'Starting a stream…' : 'Sending the script…' }
    case 'ready':
      if (handy.playing.value)
        return { tone: 'ok' as const, text: mode === 'hsp' ? 'Streaming with the video' : mode === 'hdsp' ? 'Moving live with the video' : 'Playing with the video' }
      return { tone: 'ok' as const, text: mode === 'hsp' ? 'Ready to stream' : mode === 'hdsp' ? 'Ready to move live' : 'Script on the device' }
    case 'failed':
      return { tone: 'danger' as const, text: 'The script could not be set up' }
    default:
      return { tone: 'idle' as const, text: 'Load a video with a stroke script, or start the motion generator' }
  }
})

// ─── Vibration (Buttplug strength toys) ───────────────────────────────────────
const session = useSessionControlStore()
const vibeOpen = ref<number | null>(null)
function toggleVibe(d: ButtplugClientDevice) {
  vibeOpen.value = vibeOpen.value === d.index ? null : d.index
}
const VIBE_CURVES: { value: VibeCurve, label: string, title: string }[] = [
  { value: 'gentle', label: 'Gentle', title: 'Low levels stay low; only busy parts get strong' },
  { value: 'linear', label: 'Linear', title: 'Straight through' },
  { value: 'punchy', label: 'Punchy', title: 'Even quiet parts are clearly felt' },
]
function sourceLabel(d: ButtplugClientDevice) {
  return VIBE_SOURCES.find(s => s.value === bp.vibeFor(d).source)?.label ?? ''
}
function setVibe(d: ButtplugClientDevice, patch: Partial<VibeSettings>) {
  bp.setVibe(d, patch)
}
const levelOf = (d: ButtplugClientDevice) => bp.levels[d.index] ?? 0

/** Its battery (0–1), or null for a toy that doesn't report one. */
const batteryOf = (d: ButtplugClientDevice) => bp.batteries[d.index] ?? null
function batteryIcon(b: number) {
  return b <= 0.15 ? 'i-carbon-battery-empty' : b <= 0.4 ? 'i-carbon-battery-quarter' : b <= 0.7 ? 'i-carbon-battery-half' : 'i-carbon-battery-full'
}

/** Timing: how much earlier the toy is sent its level, for its Bluetooth lag. */
const vibeSync = useVibeSync()
const scripts = useScriptStore()
const leadLabel = (v: number) => (v ? `${v} ms early` : 'On time')
function toggleLineUp(d: ButtplugClientDevice) {
  if (vibeSync.lineUpToy.value === d.index)
    vibeSync.stopLineUp()
  else
    vibeSync.startLineUp(d)
}

/** A toy with several motors: each can follow a source of its own. */
const SAME = '__same__'
function motorOptions(d: ButtplugClientDevice) {
  return [{ value: SAME, label: `Same as the toy (${sourceLabel(d)})` }, ...VIBE_SOURCES]
}
function motorSource(d: ButtplugClientDevice, feature: number) {
  return bp.vibeFor(d).motors?.[String(feature)] ?? SAME
}
function setMotorSource(d: ButtplugClientDevice, feature: number, v: string) {
  const motors = { ...bp.vibeFor(d).motors }
  if (v === SAME)
    delete motors[String(feature)]
  else
    motors[String(feature)] = v as VibeSource
  setVibe(d, { motors })
}
const motorLevel = (d: ButtplugClientDevice, feature: number) => bp.motorLevels[`${d.index}:${feature}`] ?? levelOf(d)
/** A source that reads the script: these follow a video's own vibe script when it has one. */
const followsScript = (d: ButtplugClientDevice) => isScriptSource(bp.vibeFor(d).source)
/** The video's own vibe scripts playing: V0, and V1 for a toy's second vibrator. */
const vibChannels = computed(() => new Set(scripts.activeScripts.filter(s => isVibeChannel(s.channel) && s.parsed.actions.length > 0).map(s => s.channel)))
const hasVibScript = computed(() => vibChannels.value.size > 0)
/** Two vibe scripts and a toy with two vibrators: each vibrator plays one (planMotors). */
const playsBothVibes = (d: ButtplugClientDevice) => vibChannels.value.size > 1 && bp.motorsOf(d).filter(m => m.kind === 'vibrate').length > 1
/**
 * Harmony: a toy's second (third…) vibrator run a little above or below the
 * first, so the two buzz at close strengths and beat against each other.
 * Off unless picked; the values are vibeMap's HARMONY_STEPS.
 */
const HARMONY_OPTIONS = [
  { value: 0, label: 'Off' },
  { value: 0.1, label: '10% above' },
  { value: 0.2, label: '20% above' },
  { value: 0.3, label: '30% above' },
  { value: -0.1, label: '10% below' },
  { value: -0.2, label: '20% below' },
  { value: -0.3, label: '30% below' },
]
const vibrators = (d: ButtplugClientDevice) => bp.motorsOf(d).filter(m => m.kind === 'vibrate')
/** Offered on vibrators after the toy's first: that one is what the others are set apart from. */
const canHarmony = (d: ButtplugClientDevice, m: { feature: number, kind: string }) => m.kind === 'vibrate' && vibrators(d)[0]?.feature !== m.feature
function harmonyOf(d: ButtplugClientDevice, feature: number): number {
  const v = bp.vibeFor(d).harmony?.[String(feature)]
  return HARMONY_OPTIONS.some(o => o.value === v) ? v as number : 0
}
function setHarmony(d: ButtplugClientDevice, feature: number, v: number) {
  const harmony = { ...bp.vibeFor(d).harmony }
  if (v)
    harmony[String(feature)] = v
  else
    delete harmony[String(feature)]
  setVibe(d, { harmony })
}
/** The second vibrator while it plays the video's second vibe script: written for that motor, so no harmony on top. */
function ownScript(d: ButtplugClientDevice, m: { feature: number }) {
  const cfg = bp.vibeFor(d)
  return vibChannels.value.size > 1 && vibrators(d)[1]?.feature === m.feature
    && isScriptSource(knownSource(cfg.motors?.[String(m.feature)]) ?? cfg.source)
}
/**
 * Strongest at the bottom: offered while the toy, or one of its motors,
 * follows a position it would turn over (canInvert), and not Script
 * position when a vibe script stands in for it.
 */
function invertable(d: ButtplugClientDevice) {
  const cfg = bp.vibeFor(d)
  const picked = bp.motorsOf(d).length > 1 ? Object.values(cfg.motors ?? {}).map(knownSource) : []
  return [cfg.source, ...picked].some(s => s && canInvert(s) && !(isScriptSource(s) && hasVibScript.value))
}
/** Strength floors and ceilings keep a sliver apart, like axis ranges. */
function setVibeMin(d: ButtplugClientDevice, v: number) {
  setVibe(d, { min: Math.min(v, bp.vibeFor(d).max - MIN_SPAN) })
}
function setVibeMax(d: ButtplugClientDevice, v: number) {
  setVibe(d, { max: Math.max(v, bp.vibeFor(d).min + MIN_SPAN) })
}

// ─── Heart rate ───────────────────────────────────────────────────────────────
const hr = useHeartRate()
const heart = hr.heartRate
// Open by itself while a monitor is connected or remembered, until the user folds or opens it.
const heartOpen = useSectionOpen('device', 'heart', () => heart.status === 'connected' || heart.status === 'reconnecting' || !!hr.savedDevice.value)
const amazfitOpen = ref(false)
const heartBusy = computed(() => heart.status === 'connecting')
const heartLinked = computed(() => heart.status === 'connected' || heart.status === 'reconnecting')

const heartSummary = computed(() => {
  if (heart.status === 'connected')
    return heart.bpm !== null ? `${heart.bpm} bpm` : 'Waiting…'
  if (heart.status === 'reconnecting')
    return 'Reconnecting'
  if (heart.status === 'unsupported')
    return 'Unavailable'
  return 'Off'
})

const heartDetail = computed(() => {
  switch (heart.status) {
    case 'unsupported':
      return MISSING.heartRate
    case 'connecting':
      return 'Pick the monitor in the dialog'
    case 'connected':
      if (heart.contact === false)
        return `${heart.deviceName} · no skin contact`
      return heart.bpm === null ? `${heart.deviceName} · waiting for the first beat` : (heart.deviceName ?? '')
    case 'reconnecting':
      return `Lost ${heart.deviceName ?? 'the monitor'}, trying again…`
    case 'lost':
      // Off, a drop is left to the user: it isn't retried, so it hasn't "stopped answering" yet.
      return hr.autoReconnect.value ? `${heart.deviceName ?? 'The monitor'} stopped answering` : `Lost ${heart.deviceName ?? 'the monitor'}`
    default:
      return hr.savedDevice.value ? `Last used: ${hr.savedDevice.value.name}` : 'Strap, arm band or a watch that broadcasts heart rate'
  }
})

/** Polyline points for the last two minutes, scaled to the visible range. */
const SPARK_W = 160
const SPARK_H = 40
const spark = computed(() => {
  const pts = hr.heartSparkline.value
  if (pts.length < 2)
    return null
  const base = heart.baseline
  let lo = Math.min(...pts, base ?? Infinity)
  let hi = Math.max(...pts, base ?? -Infinity)
  // Never zoom in so far that a two-beat wobble fills the box.
  if (hi - lo < 12) {
    const mid = (hi + lo) / 2
    lo = mid - 6
    hi = mid + 6
  }
  const y = (v: number) => SPARK_H - 3 - ((v - lo) / (hi - lo)) * (SPARK_H - 6)
  const step = SPARK_W / 119
  const x0 = SPARK_W - (pts.length - 1) * step
  const line = pts.map((v, i) => `${(x0 + i * step).toFixed(1)},${y(v).toFixed(1)}`).join(' ')
  return {
    line,
    area: `${x0.toFixed(1)},${SPARK_H} ${line} ${SPARK_W},${SPARK_H}`,
    base: base === null ? null : y(base),
  }
})

/** One heartbeat per beat, when there is one to show. */
const beatStyle = computed(() =>
  heart.status === 'connected' && heart.bpm ? { animationDuration: `${(60 / heart.bpm).toFixed(3)}s` } : undefined)

/** Reconnect without being asked, at startup and after a drop. */
const heartAuto = hr.autoReconnect
const guard = hr.guard
const stats = useStatsStore()
/** Edges this session, for a guard that fires sooner after each. */
const guardEdges = computed(() => (guard.value.lowerPerEdgeBpm ? stats.edgesThisSession() : 0))
const guardSummary = computed(() => {
  const now = guardLine(guard.value, guardEdges.value)
  const n = guardEdges.value
  const at = now === guard.value.aboveRestBpm ? `${now}` : `${now} (from ${guard.value.aboveRestBpm}, ${n} ${n === 1 ? 'edge' : 'edges'} in)`
  return `Edges at ${at}+ above resting, climbing ${guard.value.riseBpm} in 15 s`
})
const lowerFormat = (v: number) => (v ? `${v} bpm` : 'Off')

/** Resting rate: measured, or set by hand for everything that goes by it. */
const rest = hr.rest
const REST_MODES = [
  { value: 'measured' as const, label: 'Measured' },
  { value: 'manual' as const, label: 'Set by hand' },
]
const restMode = computed({
  get: () => (rest.value.manual ? 'manual' : 'measured'),
  set: (v: 'measured' | 'manual') => {
    // Starting from what was measured is a better guess than a stock number.
    const measured = heart.measuredBaseline
    rest.value = { manual: v === 'manual', bpm: v === 'manual' && measured !== null ? measured : rest.value.bpm }
  },
})
const restHint = computed(() => {
  if (rest.value.manual)
    return 'Arousal, the spike guard, rules and plugins go by this one.'
  return heart.measuredBaseline !== null
    ? `${heart.measuredBaseline} bpm, from the calmest part of the last ten minutes.`
    : 'Learned from the calmest part of the last ten minutes, about a minute after connecting.'
})

async function connectHeart() {
  await hr.connect()
  if (heart.error)
    toast.error('Heart-rate monitor', { detail: heart.error, key: 'heart' })
}
async function disconnectHeart() {
  await hr.disconnect()
  toast('Heart-rate monitor disconnected', { icon: 'i-carbon-favorite', key: 'heart' })
}

/** Heart rate steering the intensity knob: who it gives way to is in lib/heartSteer. */
const { settings: steer, steer: steering } = useHeartSteer()
const STEER_MODES = [
  { value: 'off' as const, label: 'Off' },
  { value: 'calm' as const, label: 'Calm me down', title: 'Intensity falls as your arousal rises' },
  { value: 'push' as const, label: 'Push me', title: 'Intensity rises with your arousal' },
]
const STEER_DEFAULTS = defaultSteer()
/** Calm runs from its high (at rest) to its low (full arousal); push the other way round. */
const steerEnds = computed(() => {
  const mode = steer.value.mode
  if (mode === 'off')
    return null
  const r = steer.value[mode]
  const d = STEER_DEFAULTS[mode]
  return mode === 'calm'
    ? { rest: r.high, peak: r.low, restReset: d.high, peakReset: d.low }
    : { rest: r.low, peak: r.high, restReset: d.low, peakReset: d.high }
})
function setSteerEnd(end: 'rest' | 'peak', v: number) {
  const mode = steer.value.mode
  if (mode === 'off')
    return
  const r = steer.value[mode]
  const round = (x: number) => Math.round(x * 100) / 100
  // Low and high keep a sliver apart, like axis ranges.
  steer.value[mode] = (mode === 'calm') === (end === 'rest')
    ? { low: r.low, high: round(Math.max(v, r.low + STEER_SPAN)) }
    : { low: round(Math.min(v, r.high - STEER_SPAN)), high: r.high }
}
const steerHint = computed(() => {
  switch (steer.value.mode) {
    case 'calm':
      return 'Intensity falls as your arousal rises. Moving the knob yourself switches this off.'
    case 'push':
      return 'Intensity rises with your arousal. Moving the knob yourself switches this off.'
    default:
      return heartLinked.value ? 'Let your arousal turn the intensity knob, down or up.' : 'Connect a monitor to let your arousal turn the intensity knob.'
  }
})
/** 1× is the usual pace: 3% a second up, 5% down. */
function steerSpeedLabel(v: number) {
  return v === 1 ? 'Usual' : `${Number.isInteger(v) ? v : v.toFixed(2).replace(/0$/, '')}×`
}
/** What it is doing now. */
const steerLine = computed(() => {
  const knob = pct(session.intensityScale)
  switch (steering.status) {
    case 'waiting':
      if (heart.status !== 'connected')
        return 'Waits for your monitor.'
      return heart.baseline === null ? 'Starts once your resting rate is known, about a minute in.' : 'Starting…'
    case 'steering':
      return steering.target === null || Math.abs(steering.target - session.intensityScale) < 0.015
        ? `Intensity ${knob}, following your arousal.`
        : `Intensity ${knob}, heading for ${pct(steering.target)}.`
    case 'edge':
      return 'An edge has the knob. Steering carries on after it.'
    case 'plugin':
      return `${steering.holder ?? 'A plugin'} has the knob. Steering waits until it hands it back.`
    case 'rule':
      return 'A rule is moving the knob. Steering carries on from where it stops.'
    case 'held':
      return `No heart rate. Holding ${knob}, and stopping after 10 s.`
    default:
      return ''
  }
})
/** The mapping as a line, arousal across and intensity up, with where you are on it. */
const STEER_W = 96
const STEER_H = 40
const steerGraph = computed(() => {
  const ends = steerEnds.value
  const mode = steer.value.mode
  if (!ends || mode === 'off')
    return null
  const top = Math.max(1, ends.rest, ends.peak)
  const y = (v: number) => STEER_H - 3 - (v / top) * (STEER_H - 6)
  const live = heart.status === 'connected' && heart.baseline !== null
  return {
    y0: y(ends.rest),
    y1: y(ends.peak),
    full: top > 1 ? y(1) : null,
    dot: live ? { x: 3 + heart.arousal * (STEER_W - 6), y: y(steerTarget(heart.arousal, mode, steer.value[mode])) } : null,
  }
})

// ─── Connection hero ──────────────────────────────────────────────────────────
// The status line and its tones are useDeviceConnect's.
const live = computed(() => status.value.tone === 'ok' || status.value.tone === 'info')

/** Which links are up, whatever tab is being looked at: each gets a dot on its segment. */
const linksUp = computed(() => TRANSPORTS.value.map(t => t.value === 'serial'
  ? device.serialUp || net.status.value !== 'idle'
  : t.value === 'buttplug'
    ? bp.connected.value
    : t.value === 'handy' ? handy.connected.value : ofs.state.value.players.length > 0))

// The moment a link comes up or is lost: one ring around the tile, or one short shake.
// Only on a change seen here, never for the state the panel opens in.
const moment = ref<{ kind: 'up' | 'lost', n: number } | null>(null)
watch(() => status.value.tone, (tone, was) => {
  if (tone === 'ok' && was !== 'ok')
    moment.value = { kind: 'up', n: (moment.value?.n ?? 0) + 1 }
  else if (tone === 'danger' && was !== 'danger')
    moment.value = { kind: 'lost', n: (moment.value?.n ?? 0) + 1 }
})

// ─── Axes ─────────────────────────────────────────────────────────────────────
const axesOpen = useSectionOpen('device', 'axes', true)
const expanded = ref<string | null>(null)
function toggleAxis(ch: string) {
  expanded.value = expanded.value === ch ? null : ch
}

function setMin(axis: AxisConfig, e: Event) {
  const el = e.target as HTMLInputElement
  const v = Math.min(Number(el.value), axis.max - MIN_SPAN)
  axis.min = Math.max(0, v)
  el.value = String(axis.min)
}
function setMax(axis: AxisConfig, e: Event) {
  const el = e.target as HTMLInputElement
  const v = Math.max(Number(el.value), axis.min + MIN_SPAN)
  axis.max = Math.min(1, v)
  el.value = String(axis.max)
}

/** Linear and rotary axes rest centred; vibration and suction rest off. */
const restDefault = (ch: string) => (ch.startsWith('L') || ch.startsWith('R') ? 0.5 : 0)

function test(ch: string) {
  // The Handy and Intiface's strokers are the stroke axis too: the same
  // sweep, through the same range and direction.
  const reached = conn.testStroke(ch)
  toast(`Testing ${device.axisConfigs[ch]?.label ?? ch}`, {
    detail: reached ? 'Bottom, top, then back to rest' : 'No device connected: the emulator shows it',
    icon: 'i-carbon-play',
    key: 'axis-test',
  })
}

async function home() {
  // A Stop for plugins, or their next command moves it off rest again.
  useMotionStore().holdPlugins()
  await homeAllAxes()
  toast('Sent every axis to rest', { icon: 'i-carbon-home', key: 'axis-home' })
}

// Live markers are written straight to the DOM on each frame: re-rendering the
// list through Vue sixty times a second would cost more than the device does.
const markers = new Map<string, HTMLElement>()
/** Where each marker was last put: a move under a thousandth of the track is not written. */
const written: Record<string, number> = {}
function markerRef(ch: string, el: unknown) {
  if (el instanceof HTMLElement) {
    if (markers.get(ch) !== el)
      delete written[ch]
    markers.set(ch, el)
  }
  else {
    markers.delete(ch)
  }
}
const shown: Record<string, number> = {}
let raf: number | null = null
function frame() {
  for (const [ch, el] of markers) {
    const cfg = device.axisConfigs[ch]
    if (!cfg)
      continue
    const rest = cfg.min + (cfg.invert ? 1 - cfg.defaultPos : cfg.defaultPos) * (cfg.max - cfg.min)
    const target = axisOutput[ch] ?? rest
    // Positions are targets the device eases toward, so ease the marker too.
    const cur = shown[ch] ?? target
    const next = cur + (target - cur) * 0.3
    shown[ch] = next
    // By transform, which costs no layout: the element is as wide as the track, so its own
    // width is the track's and a percentage moves the tick along it.
    if (Math.abs(next - (written[ch] ?? -1)) < 0.001)
      continue
    written[ch] = next
    el.style.transform = `translateX(${(next * 100).toFixed(2)}%)`
  }
  raf = requestPaint(frame)
}
function startFrames() {
  if (raf === null)
    raf = requestPaint(frame)
}
function stopFrames() {
  if (raf !== null)
    cancelPaint(raf)
  raf = null
}
onMounted(startFrames)
onActivated(startFrames)
onDeactivated(stopFrames)
onBeforeUnmount(stopFrames)

// ─── Latency ──────────────────────────────────────────────────────────────────
// Rarely needed, so it sits closed and only says what it is set to.
const latency = useDeviceLatency()
const latencyOpen = useSectionOpen('device', 'latency', false)
const latencySummary = computed(() => {
  const device = latency.value ? `${latency.value > 0 ? '+' : '−'}${Math.abs(latency.value)} ms` : ''
  const ears = headphoneDelayMs() ? `headphones ${headphoneDelayMs()} ms` : ''
  return [device, ears].filter(Boolean).join(' · ') || 'Off'
})

// ─── Presets ──────────────────────────────────────────────────────────────────
const presetsOpen = useSectionOpen('device', 'presets', false)
const activePresetId = computed(() => device.detectActivePreset())
const activePresetName = computed(() =>
  device.allPresets.find(p => p.id === activePresetId.value)?.name ?? 'Custom',
)

function presetMeta(p: DevicePreset) {
  const on = p.axes.filter(a => a.enabled)
  if (!on.length)
    return 'No axes'
  const [first, ...rest] = on
  const head = `${first.channel} ${pct(first.min)}–${pct(first.max)}${first.invert ? ' inv' : ''}`
  return rest.length ? `${head} · +${rest.length} more` : head
}

function applyPreset(p: DevicePreset) {
  device.applyPreset(p)
  toast(`Applied ${p.name}`, { icon: 'i-carbon-checkmark', key: 'preset' })
}

const newPresetName = ref('')
function savePreset() {
  const name = newPresetName.value.trim()
  if (!name)
    return
  device.saveAsPreset(name)
  newPresetName.value = ''
  toast.success(`Saved preset "${name}"`, { key: 'preset' })
}

const renamingId = ref<string | null>(null)
const renameValue = ref('')
const renameInput = ref<{ focus: () => void, select: () => void }[]>([])
async function startRename(p: DevicePreset) {
  renamingId.value = p.id
  renameValue.value = p.name
  await nextTick()
  renameInput.value[0]?.focus()
  renameInput.value[0]?.select()
}
function commitRename() {
  const id = renamingId.value
  const v = renameValue.value.trim()
  if (id && v)
    device.renamePreset(id, v)
  renamingId.value = null
}

function deletePreset(p: DevicePreset) {
  const idx = device.userPresets.findIndex(x => x.id === p.id)
  device.deletePreset(p.id)
  toast(`Deleted "${p.name}"`, {
    icon: 'i-carbon-trash-can',
    key: 'preset',
    action: { label: 'Undo', run: () => device.userPresets.splice(Math.max(0, idx), 0, p) },
  })
}

function presetMenu(p: DevicePreset): MenuItem[] {
  return [
    { label: 'Apply', icon: 'i-carbon-checkmark', run: () => applyPreset(p) },
    { label: 'Rename', icon: 'i-carbon-edit', run: () => void startRename(p) },
    { separator: true },
    { label: 'Delete', icon: 'i-carbon-trash-can', danger: true, run: () => deletePreset(p) },
  ]
}

// ─── More menu ────────────────────────────────────────────────────────────────
async function importFile() {
  try {
    await importGoon()
    toast.success('Settings imported', { icon: 'i-carbon-document-import' })
  }
  catch (e: any) {
    toast.error('Import failed', { detail: e?.message ?? 'That file could not be read' })
  }
}

function resetAxes() {
  const before = JSON.parse(JSON.stringify(device.axisConfigs)) as Record<string, AxisConfig>
  device.resetAllAxisConfigs()
  toast('Axes reset to defaults', {
    icon: 'i-carbon-reset',
    action: { label: 'Undo', run: () => (device.axisConfigs = before) },
  })
}

const moreMenu = computed<MenuItem[]>(() => [
  { heading: true, label: 'Settings file' },
  { label: 'Export .goon', icon: 'i-carbon-document-export', run: downloadGoon },
  { label: 'Import .goon', icon: 'i-carbon-document-import', run: () => void importFile() },
  { separator: true },
  { label: 'Reset all axes', icon: 'i-carbon-reset', danger: true, run: resetAxes },
])

const logOpen = useSectionOpen('device', 'log', false)
/**
 * How many lines the log holds, looked at once a second: read straight in the template, every
 * command sent (dozens a second) rendered this whole panel again, with the log closed.
 */
const logCount = ref(serialLog.value.length)
useIntervalFn(() => (logCount.value = serialLog.value.length), 1000)
</script>

<template>
  <UiPanel>
    <!-- ─── Connection ─────────────────────────────────────────────────────── -->
    <section class="p-3 card flex shrink-0 flex-col gap-3 relative overflow-hidden">
      <div
        class="conn-glow pointer-events-none transition-opacity inset-0 absolute duration-500"
        :class="status.tone === 'ok' ? 'opacity-100' : 'opacity-0'"
      />

      <div class="flex gap-3 items-center relative">
        <div
          class="rounded-[var(--radius-md)] center shrink-0 h-10 w-10 transition-colors relative duration-300"
          :class="[TILE[status.tone], moment?.kind === 'lost' ? 'conn-shake' : '']"
          @animationend.self="moment = null"
        >
          <span v-if="moment?.kind === 'up'" :key="moment.n" class="conn-ring" aria-hidden="true" @animationend="moment = null" />
          <span :class="TRANSPORT_ICON[transport]" class="text-[19px]" />
          <span
            class="rounded-full h-2.5 w-2.5 ring-2 ring-surface-850 transition-colors absolute duration-300 -right-0.5 -top-0.5"
            :class="[DOT[status.tone], live ? 'animate-pulse-dot' : '']"
          />
        </div>
        <div class="flex-1 min-w-0">
          <Transition name="t-fade" mode="out-in">
            <p :key="status.label" class="text-[14px] text-fg tracking-[-0.01em] font-semibold truncate">
              {{ status.label }}
            </p>
          </Transition>
          <p class="hint truncate">
            {{ status.detail }}
          </p>
        </div>
        <UiButton v-if="held" size="sm" variant="primary" icon="i-carbon-play-filled-alt" @click="releaseOutput">
          Turn on
        </UiButton>
      </div>

      <!-- Used last time, waiting on a click to come back (useDeviceMemory) -->
      <div
        v-for="o in memo.offers.value"
        :key="o.kind"
        class="px-2.5 py-2 rounded-[var(--radius-md)] bg-surface-950/60 flex gap-2.5 ring-1 ring-edge animate-fade-in items-center relative"
        data-testid="device-offer"
      >
        <span :class="OFFER_ICON[o.kind]" class="text-[16px] text-accent-300 shrink-0" />
        <div class="flex-1 min-w-0">
          <p class="text-[12.5px] text-fg font-medium truncate">
            {{ o.label }}
          </p>
          <p class="hint truncate">
            Used last time. One click connects it again.
          </p>
        </div>
        <UiButton size="sm" variant="primary" icon="i-carbon-plug" @click="memo.reconnectOffer(o.kind)">
          Reconnect
        </UiButton>
        <UiIconButton icon="i-carbon-close" label="Not now" size="xs" @click="memo.dismissOffer(o.kind)" />
      </div>

      <UiSegmented v-model="transport" :options="TRANSPORTS" block class="tp relative" :class="linksUp.map((up, i) => up ? `tp-up-${i + 1}` : '')" />

      <Transition name="t-fade" mode="out-in">
        <!-- TCode over the network -->
        <div v-if="transport === 'serial' && tcodeNet" key="tcode-net" class="flex flex-col gap-2.5 relative">
          <UiSegmented v-model="tcodeLink" :options="TCODE_LINKS" size="sm" block />
          <TcodeNetLink />
        </div>

        <!-- Serial -->
        <div v-else-if="transport === 'serial'" key="serial" class="flex flex-col gap-2.5 relative">
          <UiSegmented v-model="tcodeLink" :options="TCODE_LINKS" size="sm" block />
          <div v-if="!webSerial.supported" class="text-[12px] text-danger px-2.5 py-2 rounded-[var(--radius-md)] bg-danger/10 flex gap-2 ring-1 ring-danger/20">
            <span class="i-carbon-warning-alt text-[15px] mt-px shrink-0" />
            <span>{{ MISSING.serial }}</span>
          </div>

          <UiButton
            v-if="!device.connected"
            variant="primary"
            size="lg"
            block
            icon="i-carbon-plug"
            :loading="connecting"
            :disabled="!webSerial.supported"
            @click="connectSerial"
          >
            {{ connecting ? 'Waiting for a port…' : 'Choose port & connect' }}
          </UiButton>
          <UiButton v-else variant="secondary" size="md" block icon="i-carbon-close" @click="disconnectSerial">
            Disconnect
          </UiButton>

          <UiSwitch
            v-if="device.connected"
            v-model="device.deviceEnabled"
            size="sm"
            label="Send to device"
            hint="Off keeps the port open but sends nothing"
          />

          <div
            v-if="memo.usbRetry.value && !device.serialUp"
            class="text-[12px] text-warn px-2.5 py-2 rounded-[var(--radius-md)] bg-warn/10 flex gap-2 ring-1 ring-warn/20 animate-fade-in"
            data-testid="usb-retry"
          >
            <span class="i-carbon-renew text-[14px] mt-px shrink-0" />
            <span class="flex-1 min-w-0 break-words">
              Connection lost. Plug the device back in and playhound reconnects by itself.
              Looking again{{ secondsTo(memo.usbRetry.value.retryAt) ? ` in ${secondsTo(memo.usbRetry.value.retryAt)} s` : '…' }} (attempt {{ memo.usbRetry.value.attempt }}).
            </span>
            <div class="flex shrink-0 flex-col gap-0.5 -my-0.5">
              <UiButton size="xs" variant="ghost" @click="memo.retryUsbNow()">
                Retry now
              </UiButton>
              <UiButton size="xs" variant="ghost" @click="memo.stopUsb()">
                Stop
              </UiButton>
            </div>
          </div>
          <div
            v-else-if="device.connectionError && !device.connected"
            class="text-[12px] text-danger px-2.5 py-2 rounded-[var(--radius-md)] bg-danger/10 flex gap-2 ring-1 ring-danger/20 animate-fade-in"
          >
            <span class="i-carbon-error-filled text-[14px] mt-px shrink-0" />
            <span class="min-w-0">{{ explainSerialError(device.connectionError) }}</span>
          </div>

          <div class="flex flex-col">
            <button
              type="button"
              class="text-[11.5px] text-fg-faint px-1 focusable rounded-[var(--radius-sm)] flex gap-1.5 h-6 transition-colors items-center hover:text-fg-muted"
              :aria-expanded="showSerialOptions"
              @click="showSerialOptions = !showSerialOptions"
            >
              <span class="i-carbon-chevron-right text-[11px] transition-transform duration-200" :class="showSerialOptions ? 'rotate-90' : ''" />
              <span>Port options</span>
              <span class="num ml-auto">{{ serialSummary }}</span>
            </button>
            <Transition name="t-collapse">
              <div v-if="showSerialOptions">
                <div class="min-h-0 overflow-hidden">
                  <div class="pt-1.5 gap-2 grid grid-cols-2">
                    <UiSelect v-model="device.baudRate" label="Baud rate" :options="BAUD_RATES" :disabled="device.connected" />
                    <UiSelect v-model="device.tcodeVersion" label="TCode" :options="TCODE_VERSIONS" />
                  </div>
                  <p v-if="device.connected" class="hint mt-1.5">
                    Disconnect to change the baud rate.
                  </p>
                </div>
              </div>
            </Transition>
          </div>

          <!-- Changes with every command: a component of its own, so only that line renders again. -->
          <DeviceLastCommand />
        </div>

        <!-- A device player over the OFS WebSocket API -->
        <OfsServerSection v-else-if="transport === 'ofs'" key="ofs" />

        <!-- Intiface (the Buttplug protocol) -->
        <div v-else-if="transport === 'buttplug'" key="buttplug" class="flex flex-col gap-2.5 relative">
          <IntifaceEngineSection />
          <UiInput
            v-if="!usesEngine"
            v-model="bpUrl"
            icon="i-carbon-network-3"
            :label="isAndroidApp ? 'Intiface on your PC' : 'Intiface server'"
            :placeholder="isAndroidApp ? '192.168.1.20, your PC on the Wi-Fi' : 'ws://localhost:12345'"
            mono
            size="md"
            :disabled="bp.connected.value || bp.reconnecting.value || bpConnecting"
            @enter="connectBp"
          />

          <UiButton
            v-if="!bp.connected.value && !bp.reconnecting.value"
            variant="primary"
            size="lg"
            block
            icon="i-carbon-connect"
            :loading="bpConnecting"
            data-testid="bp-connect"
            @click="connectBp"
          >
            {{ usesEngine ? 'Start Intiface' : 'Connect to Intiface' }}
          </UiButton>
          <UiButton v-else variant="secondary" size="md" block icon="i-carbon-close" @click="disconnectBp">
            {{ bp.reconnecting.value ? 'Stop reconnecting' : 'Disconnect' }}
          </UiButton>

          <div
            v-if="bp.reconnecting.value"
            class="text-[12px] px-2.5 py-2 rounded-[var(--radius-md)] flex gap-2 ring-1 animate-fade-in"
            :class="bp.reconnectReason.value === 'startup' ? 'text-info bg-info/10 ring-info/20' : 'text-warn bg-warn/10 ring-warn/20'"
            data-testid="bp-retry"
          >
            <span class="i-carbon-renew text-[14px] mt-px shrink-0" />
            <span class="flex-1 min-w-0 break-words">
              {{ bp.reconnectReason.value === 'startup' ? (usesEngine ? 'Used last time: starting Intiface Engine.' : `Used last time: waiting for Intiface Central at ${bp.serverUrl.value}.`) : `Connection to Intiface lost.` }}
              Trying again{{ secondsTo(bp.retryAt.value) ? ` in ${secondsTo(bp.retryAt.value)} s` : '…' }} (attempt {{ bp.attempt.value }}).
            </span>
            <UiButton size="xs" variant="ghost" class="shrink-0 -my-0.5" @click="bp.retryNow()">
              Retry now
            </UiButton>
          </div>
          <div
            v-else-if="bp.error.value && !bp.connected.value"
            class="text-[12px] text-danger px-2.5 py-2 rounded-[var(--radius-md)] bg-danger/10 flex gap-2 ring-1 ring-danger/20 animate-fade-in"
          >
            <span class="i-carbon-error-filled text-[14px] mt-px shrink-0" />
            <span class="min-w-0 break-words">{{ bp.error.value }}</span>
          </div>

          <p v-if="!bp.connected.value && isAndroidApp && !usesEngine" class="hint">
            Intiface Central runs on your PC and the phone reaches it over Wi-Fi. On the PC, in Intiface Central's
            settings, turn on "Listen on all network interfaces" and start the server; then enter the PC's address
            here (ipconfig on the PC shows it). Both must be on the same Wi-Fi. The toys stay connected to the PC.
          </p>
          <p v-if="!bp.connected.value" class="hint">
            <template v-if="usesEngine">
              playhound starts Intiface Engine and looks for your toys: switch them on. Nothing else to open.
            </template>
            <template v-else>
              Open Intiface Central and press Start Server first.
            </template>
            Linear strokers follow the stroke axis with its range;
            vibrators follow the script's speed by default — pick another source per toy once connected.
          </p>

          <template v-else>
            <UiSwitch v-model="bpEnabled" size="sm" label="Send to devices" hint="Off keeps the link but sends nothing" />

            <div class="p-1.5 well flex flex-col gap-1">
              <div class="pl-1.5 flex gap-1 h-7 items-center">
                <span class="eyebrow">Devices</span>
                <span class="text-[11px] text-fg-faint num">{{ bp.deviceCount.value }}</span>
                <div class="ml-auto flex gap-1 items-center">
                  <UiButton
                    size="xs"
                    variant="ghost"
                    :icon="bp.scanning.value ? undefined : 'i-carbon-search'"
                    :loading="bp.scanning.value"
                    data-testid="bp-scan"
                    @click="bp.scanning.value ? bp.stopScan() : bp.startScan()"
                  >
                    {{ bp.scanning.value ? 'Stop scan' : 'Scan' }}
                  </UiButton>
                  <UiButton v-if="bp.deviceCount.value" size="xs" variant="ghost" icon="i-carbon-stop-filled-alt" @click="bp.stopAll()">
                    Stop all
                  </UiButton>
                </div>
              </div>
              <TransitionGroup name="t-list" tag="div" class="flex flex-col gap-1 relative">
                <div
                  v-for="d in bp.devices.value"
                  :key="d.index"
                  class="rounded-[var(--radius-sm)] bg-surface-850 transition-shadow duration-200"
                  :class="vibeOpen === d.index ? 'ring-1 ring-edge' : ''"
                >
                  <component
                    :is="isStrengthToy(d) ? 'button' : 'div'"
                    :type="isStrengthToy(d) ? 'button' : undefined"
                    class="px-2 text-left rounded-[var(--radius-sm)] flex gap-2 h-8 w-full items-center"
                    :class="isStrengthToy(d) ? 'focusable hover:bg-fg/4' : ''"
                    :aria-expanded="isStrengthToy(d) ? vibeOpen === d.index : undefined"
                    @click="isStrengthToy(d) && toggleVibe(d)"
                  >
                    <span
                      v-if="isStrengthToy(d)"
                      class="i-carbon-chevron-right text-[11px] text-fg-faint shrink-0 transition-transform duration-200"
                      :class="vibeOpen === d.index ? 'rotate-90' : ''"
                    />
                    <span v-else class="text-ok rounded-full bg-ok shrink-0 h-1.5 w-1.5" />
                    <span v-tip="toyName(d) !== d.name ? d.name : undefined" class="text-[12.5px] text-fg flex-1 min-w-0 truncate">{{ toyName(d) }}</span>
                    <span
                      v-if="batteryOf(d) !== null"
                      v-tip="`Battery ${pct(batteryOf(d)!)}`"
                      class="text-[11px] num flex shrink-0 gap-0.5 items-center"
                      :class="batteryOf(d)! <= 0.15 ? 'text-warn' : 'text-fg-faint'"
                    >
                      <span :class="batteryIcon(batteryOf(d)!)" class="text-[14px]" />
                      {{ Math.round(batteryOf(d)! * 100) }}%
                    </span>
                    <!-- Live strength: what was last sent to the motor -->
                    <span
                      v-if="isStrengthToy(d)"
                      v-tip="`${sourceLabel(d)} · ${pct(levelOf(d))}`"
                      class="rounded-full bg-surface-700 shrink-0 h-1.5 w-12 relative overflow-hidden"
                    >
                      <span
                        class="rounded-full bg-accent h-full transition-[width] ease-out left-0 top-0 absolute duration-100"
                        :style="{ width: pct(levelOf(d)) }"
                      />
                    </span>
                    <UiBadge v-for="k in deviceKinds(d)" :key="k" size="xs" :tone="k === 'Linear' ? 'info' : 'accent'">
                      {{ k }}
                    </UiBadge>
                  </component>

                  <Transition name="t-collapse">
                    <div v-if="vibeOpen === d.index && isStrengthToy(d)">
                      <div class="min-h-0 overflow-hidden">
                        <div class="px-2.5 pb-2.5 pt-1 flex flex-col gap-2.5">
                          <UiSelect
                            :model-value="bp.vibeFor(d).source"
                            label="Vibration source"
                            :options="VIBE_SOURCES"
                            @update:model-value="v => setVibe(d, { source: v })"
                          />
                          <p v-if="followsScript(d) && hasVibScript" class="hint flex gap-1.5 items-start">
                            <span class="i-carbon-information text-[13px] mt-px shrink-0" />
                            {{ playsBothVibes(d) ? 'This video has a vibe script for each motor, so Vibration 1 follows the first and Vibration 2 the second.' : 'This video has its own vibe script, so the toy follows that.' }}
                          </p>
                          <UiSwitch
                            v-if="invertable(d)"
                            :model-value="bp.vibeFor(d).invert ?? false"
                            size="sm"
                            label="Strongest at the bottom"
                            hint="Turns it over: hardest at the bottom of the stroke (or an axis's low end), quiet at the top"
                            @update:model-value="v => setVibe(d, { invert: v })"
                          />
                          <UiSlider
                            v-if="bp.vibeFor(d).source === 'script-speed' && !hasVibScript"
                            :model-value="bp.vibeFor(d).pulse ?? DEFAULT_VIBE.pulse ?? 0"
                            label="Feel each stroke"
                            :format="pct"
                            :reset="DEFAULT_VIBE.pulse"
                            hint="How much it dips and swells with every stroke. At 0 it follows the speed alone, so a steady pattern is one even buzz."
                            @update:model-value="v => setVibe(d, { pulse: v })"
                          />
                          <div class="gap-2 grid grid-cols-2">
                            <UiSlider
                              :model-value="bp.vibeFor(d).min"
                              label="Floor"
                              :format="pct"
                              :reset="0.1"
                              @update:model-value="v => setVibeMin(d, v)"
                            />
                            <UiSlider
                              :model-value="bp.vibeFor(d).max"
                              label="Ceiling"
                              :format="pct"
                              :reset="1"
                              @update:model-value="v => setVibeMax(d, v)"
                            />
                          </div>
                          <div class="flex flex-col gap-1.5">
                            <UiSlider
                              :model-value="bp.vibeFor(d).leadMs ?? 0"
                              label="Timing"
                              :min="0"
                              :max="VIBE_LEAD_MAX"
                              :step="10"
                              :reset="0"
                              :format="leadLabel"
                              hint="Bluetooth toys lag a little. Line up buzzes the toy with a click every second: slide until the two land together."
                              @update:model-value="v => setVibe(d, { leadMs: v })"
                            />
                            <UiButton
                              size="xs"
                              :variant="vibeSync.lineUpToy.value === d.index ? 'primary' : 'secondary'"
                              :icon="vibeSync.lineUpToy.value === d.index ? 'i-carbon-stop-filled-alt' : 'i-carbon-timer'"
                              class="self-start"
                              @click="toggleLineUp(d)"
                            >
                              {{ vibeSync.lineUpToy.value === d.index ? 'Stop lining up' : 'Line up' }}
                            </UiButton>
                          </div>
                          <div v-if="bp.motorsOf(d).length > 1" class="flex flex-col gap-1.5">
                            <span class="label">Motors</span>
                            <div v-for="m in bp.motorsOf(d)" :key="m.feature" class="flex flex-col gap-1">
                              <div class="flex gap-2 items-center">
                                <span class="text-[12px] text-fg-muted shrink-0 w-20 truncate">{{ m.label }}</span>
                                <UiSelect
                                  class="flex-1 min-w-0"
                                  :model-value="motorSource(d, m.feature)"
                                  :options="motorOptions(d)"
                                  @update:model-value="v => setMotorSource(d, m.feature, v)"
                                />
                                <span class="rounded-full bg-surface-700 shrink-0 h-1.5 w-8 relative overflow-hidden">
                                  <span class="rounded-full bg-accent h-full transition-[width] ease-out left-0 top-0 absolute duration-100" :style="{ width: pct(motorLevel(d, m.feature)) }" />
                                </span>
                              </div>
                              <div v-if="canHarmony(d, m)" class="pr-10 flex gap-2 items-center">
                                <span class="text-[12px] text-fg-faint text-right shrink-0 w-20">Harmony</span>
                                <UiSelect
                                  class="flex-1 min-w-0"
                                  :model-value="harmonyOf(d, m.feature)"
                                  :options="HARMONY_OPTIONS"
                                  :disabled="ownScript(d, m)"
                                  :aria-label="`Harmony for ${m.label}`"
                                  @update:model-value="v => setHarmony(d, m.feature, v)"
                                />
                              </div>
                              <span v-if="canHarmony(d, m) && ownScript(d, m)" class="hint pl-22">This video has a script for each motor.</span>
                            </div>
                            <span class="hint">Say a rotation follows the twist script while the vibration follows the stroke.</span>
                            <span v-if="vibrators(d).length > 1" class="hint">Harmony runs this motor a little above or below the first, so the two beat against each other; on most toys that feels wavy. Above stops at the toy’s ceiling, so the gap closes at full strength; below keeps it.</span>
                          </div>
                          <div class="flex flex-col gap-1">
                            <span class="label">Curve</span>
                            <UiSegmented
                              :model-value="bp.vibeFor(d).curve"
                              :options="VIBE_CURVES"
                              size="xs"
                              block
                              @update:model-value="v => setVibe(d, { curve: v })"
                            />
                          </div>
                          <div class="flex flex-col gap-1">
                            <div class="flex items-baseline justify-between">
                              <span class="label">Now</span>
                              <span class="text-[11.5px] text-fg num">{{ pct(levelOf(d)) }}</span>
                            </div>
                            <UiProgress :value="levelOf(d)" />
                          </div>
                          <p class="hint">
                            Scaled by session intensity ({{ pct(session.vibeIntensity) }} now), {{ session.settings.vibe === 'keep' ? 'so the knob turns it down too. During an edge it keeps going (Settings → Edges).' : session.settings.vibe === 'rise' ? 'so the knob turns it down too. During an edge it goes up (Settings → Edges).' : 'so the knob and an edge turn it down too.' }}
                            Stops on pause and panic.
                          </p>
                        </div>
                      </div>
                    </div>
                  </Transition>
                </div>
              </TransitionGroup>
              <div v-if="!bp.deviceCount.value" class="text-[12px] text-fg-faint px-2 py-3 text-center">
                <template v-if="bp.scanning.value">
                  <div class="flex flex-col gap-1.5">
                    <div class="skeleton rounded-[var(--radius-sm)] h-8" />
                    <span>Looking for devices — wake the toy now</span>
                  </div>
                </template>
                <template v-else>
                  Nothing found yet. Turn the device on and scan.
                </template>
              </div>
            </div>
          </template>
        </div>

        <!-- The Handy over WiFi (Handy's cloud API), Bluetooth or the local network -->
        <div v-else key="handy" class="flex flex-col gap-2.5 relative">
          <div :class="handy.connected.value || handyBusy ? 'pointer-events-none opacity-60' : ''" :aria-disabled="handy.connected.value || handyBusy">
            <UiSegmented v-model="handy.link.value" :options="HANDY_LINKS" size="sm" block />
          </div>
          <HandyLanPair v-if="handyLan" />
          <UiInput
            v-else-if="!handyBle"
            v-model="handy.connectionKey.value"
            icon="i-carbon-password"
            label="Connection key"
            placeholder="From the Handy app"
            mono
            size="md"
            :disabled="handy.connected.value || handyBusy"
            @enter="connectHandy"
          />

          <UiButton
            v-if="!handy.connected.value"
            variant="primary"
            size="lg"
            block
            :icon="handyBle ? 'i-carbon-bluetooth' : 'i-carbon-connect'"
            :loading="handyBusy"
            :disabled="(handyBle && !handy.bluetoothSupported) || (handyLan && (!handy.lanPairing.value || handy.pairing.value))"
            @click="connectHandy"
          >
            Connect to the Handy
          </UiButton>
          <UiButton v-else variant="secondary" size="md" block icon="i-carbon-close" @click="disconnectHandy">
            Disconnect
          </UiButton>
          <UiButton v-if="handyLan && handyBusy" variant="ghost" size="sm" block data-testid="handy-lan-stop" @click="disconnectHandy">
            Stop waiting
          </UiButton>

          <div
            v-if="memo.handyStartup.value && !handy.connected.value"
            class="text-[12px] text-info px-2.5 py-2 rounded-[var(--radius-md)] bg-info/10 flex gap-2 ring-1 ring-info/20 animate-fade-in"
            data-testid="handy-startup"
          >
            <span class="i-carbon-renew text-[14px] mt-px shrink-0" />
            <span class="flex-1 min-w-0 break-words">
              Connecting to the Handy used last time{{ handyBusy ? '…' : `: not online yet. Trying again${secondsTo(memo.handyStartup.value.retryAt) ? ` in ${secondsTo(memo.handyStartup.value.retryAt)} s` : '…'}` }}
              (try {{ memo.handyStartup.value.attempt }} of {{ HANDY_STARTUP_TRIES }}).
            </span>
            <UiButton size="xs" variant="ghost" class="shrink-0 -my-0.5" @click="memo.stopHandy()">
              Stop
            </UiButton>
          </div>
          <div
            v-else-if="handy.error.value"
            class="text-[12px] text-danger px-2.5 py-2 rounded-[var(--radius-md)] bg-danger/10 flex gap-2 ring-1 ring-danger/20 animate-fade-in"
          >
            <span class="i-carbon-error-filled text-[14px] mt-px shrink-0" />
            <span class="min-w-0 break-words">
              {{ handy.error.value }}
              <a v-if="handyNeedsUpdate" :href="HANDY_OTA_URL" target="_blank" rel="noopener" class="underline">Update it here.</a>
            </span>
          </div>

          <template v-if="handy.connected.value">
            <UiSwitch v-model="handyEnabled" size="sm" label="Send to device" hint="Off stops the Handy but keeps the link" />
            <div class="text-[12px] px-2.5 rounded-[var(--radius-sm)] bg-surface-950/60 flex gap-2 h-8 items-center">
              <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="DOT[handyScriptLine.tone]" />
              <span class="text-fg-muted truncate">{{ handyScriptLine.text }}</span>
              <span v-tip="handyLan ? 'Round trip to the Handy, measured on connect. Live moves leave half of it early.' : handyBle ? 'Round trip over Bluetooth, measured on connect. Live moves leave half of it early.' : 'Round trip to Handy\'s server, measured on connect. Live moves leave half of it early.'" class="text-[11px] text-fg-faint num ml-auto shrink-0">
                {{ handy.roundTripMs.value }} ms
              </span>
            </div>
            <UiSlider
              v-model="handy.offsetMs.value"
              label="Sync offset"
              :min="-500"
              :max="500"
              :step="10"
              :format="signedMs"
              :reset="0"
              hint="Positive moves the Handy earlier. Separate from Device latency, which is for USB and Intiface."
            />
          </template>

          <p v-else-if="handyBle" class="hint">
            For a Handy with firmware 4, straight from this computer: no internet and no connection key. playhound sends
            the stroke script a few seconds ahead and the Handy plays it itself, on a clock kept in step with this one,
            so fast scripts play as written. The intensity knob, edges and the stroke range still apply, and the motion
            generator (music, tap tempo, gamepad) drives it too. Close the Handy app's Bluetooth link first; only one
            program can hold it.
            <template v-if="!handy.bluetoothSupported">
              {{ MISSING.bluetooth }}
            </template>
          </p>
          <p v-else-if="handyLan" class="hint">
            For a Handy with firmware 4.4 or newer on the same network as this computer: no Handy server, no internet, and
            the reach and steadiness of WiFi. The intensity knob, edges and the stroke range still apply, and the motion
            generator drives it too. New, and not tried on a real Handy yet: reports welcome.
          </p>
          <p v-else class="hint">
            For a Handy on WiFi with firmware 4. playhound sends the stroke script a few seconds ahead and the Handy plays
            it itself, kept in time with the video through Handy's server, so fast scripts play as written. The intensity
            knob, edges and the stroke range still apply, and the motion generator (music, tap tempo, gamepad) drives it
            too. Needs an internet connection.
          </p>

          <div class="flex flex-col">
            <button
              type="button"
              class="text-[11.5px] text-fg-faint px-1 focusable rounded-[var(--radius-sm)] flex gap-1.5 h-6 transition-colors items-center hover:text-fg-muted"
              :aria-expanded="handyAdvanced"
              @click="handyAdvanced = !handyAdvanced"
            >
              <span class="i-carbon-chevron-right text-[11px] transition-transform duration-200" :class="handyAdvanced ? 'rotate-90' : ''" />
              <span>Advanced</span>
            </button>
            <Transition name="t-collapse">
              <div v-if="handyAdvanced">
                <div class="min-h-0 overflow-hidden">
                  <div class="pt-1.5 flex flex-col gap-1.5">
                    <div class="flex flex-col gap-1">
                      <span class="label">Sending the script</span>
                      <UiSegmented v-model="handyMode" :options="handyProtocols" size="xs" block />
                    </div>
                    <p class="hint">
                      {{ HANDY_PROTOCOL_HINT[handy.mode.value] }} The motion generator always goes live, since it has no script to send ahead.
                      <template v-if="handyBle || handyLan">
                        Whole script needs the WiFi link, since the Handy fetches it from Handy's server.
                      </template>
                    </p>
                    <UiInput
                      v-if="!handyBle && !handyLan"
                      v-model="handy.appIdOverride.value"
                      label="Application ID"
                      :placeholder="handy.hasBuiltInAppId ? 'Built in' : 'From the Handy developer portal'"
                      mono
                      size="sm"
                      :disabled="handy.connected.value"
                    />
                    <p v-if="!handyBle && !handyLan" class="hint">
                      {{ handy.hasBuiltInAppId ? 'Only needed to use your own instead of the one built in.' : 'This build has none: get one at user.handyfeeling.com.' }}
                    </p>
                  </div>
                </div>
              </div>
            </Transition>
          </div>
        </div>
      </Transition>

      <UiSwitch
        v-model="memo.autoConnect.value"
        size="sm"
        class="relative"
        label="Reconnect at startup"
        hint="The devices used last come back when playhound starts: Intiface, network links and the Handy by themselves, a USB port or Bluetooth device when the browser allows it, else with one click"
      />
    </section>

    <!-- ─── Axes ──────────────────────────────────────────────────────────── -->
    <UiSection
      v-model:open="axesOpen"
      title="Axes"
      icon="i-carbon-chart-line-data"
      collapsible
      :summary="`${device.enabledAxes.length} of ${device.orderedAxes.length} on`"
    >
      <template #actions>
        <UiIconButton icon="i-carbon-home" label="Send every axis to rest" size="xs" @click="home" />
      </template>

      <div class="flex flex-col gap-0.5 -mx-1.5">
        <div
          v-for="axis in device.orderedAxes"
          :key="axis.channel"
          class="rounded-[var(--radius-md)] transition-colors duration-200"
          :class="expanded === axis.channel ? 'bg-surface-800/70 ring-1 ring-edge' : ''"
        >
          <div class="pl-1.5 pr-2 flex gap-2 h-9 items-center">
            <button
              type="button"
              class="focusable rounded-[var(--radius-sm)] flex flex-1 gap-2 h-full min-w-0 items-center"
              :aria-expanded="expanded === axis.channel"
              :aria-label="`${axis.label} settings`"
              @click="toggleAxis(axis.channel)"
            >
              <span
                class="i-carbon-chevron-right text-[11px] text-fg-faint shrink-0 transition-transform duration-200"
                :class="expanded === axis.channel ? 'rotate-90' : ''"
              />
              <span
                class="text-[10.5px] font-medium font-mono rounded-[var(--radius-xs)] center shrink-0 h-5 w-7 transition-colors"
                :class="axis.enabled ? 'bg-accent-soft text-accent-300' : 'bg-fg/6 text-fg-faint'"
              >{{ axis.channel }}</span>
              <span class="text-[12.5px] text-left shrink-0 w-[4.25rem] truncate" :class="axis.enabled ? 'text-fg' : 'text-fg-muted'">
                {{ axis.label }}
              </span>
              <!-- Track: the shaded band is the allowed range, the tick is where the axis was last sent -->
              <span class="rounded-full bg-surface-700 flex-1 h-1.5 min-w-8 relative" :class="axis.enabled ? '' : 'opacity-40'">
                <span
                  class="rounded-full h-full transition-[left,width] absolute duration-200"
                  :class="axis.invert ? 'bg-warn/30' : 'bg-accent/30'"
                  :style="{ left: pct(axis.min), width: pct(axis.max - axis.min) }"
                />
                <!-- The tick rides a track-wide element moved by transform; the box around it keeps
                     that element, which slides out to the right, from widening the panel. -->
                <span class="pointer-events-none absolute overflow-hidden -inset-x-1 -inset-y-2">
                  <span :ref="el => markerRef(axis.channel, el)" class="inset-x-1 inset-y-0 absolute">
                    <span
                      class="rounded-full h-3 w-1 shadow-[var(--shadow-sm)] left-0 top-1/2 absolute -translate-x-1/2 -translate-y-1/2"
                      :class="axis.invert ? 'bg-warn' : 'bg-accent'"
                    />
                  </span>
                </span>
              </span>
            </button>
            <UiSwitch v-model="axis.enabled" size="sm" :aria-label="`Enable ${axis.label}`" />
          </div>

          <Transition name="t-collapse">
            <div v-if="expanded === axis.channel">
              <div class="min-h-0 overflow-hidden">
                <div class="px-3 pb-3 pt-1 flex flex-col gap-3">
                  <!-- Range: two thumbs on one track -->
                  <div class="flex flex-col gap-1">
                    <div class="flex items-baseline justify-between">
                      <span class="label">Range</span>
                      <span class="text-[11.5px] text-fg num">{{ pct(axis.min) }} – {{ pct(axis.max) }}</span>
                    </div>
                    <div class="h-4 relative">
                      <div class="inset-x-[7px] inset-y-0 absolute">
                        <div class="rounded-full bg-surface-700 h-1 inset-x-0 top-1/2 absolute -translate-y-1/2" />
                        <div
                          class="rounded-full h-1 top-1/2 absolute -translate-y-1/2"
                          :class="axis.invert ? 'bg-warn' : 'bg-accent'"
                          :style="{ left: pct(axis.min), width: pct(axis.max - axis.min) }"
                        />
                      </div>
                      <input
                        type="range"
                        class="dual"
                        min="0"
                        max="1"
                        step="0.01"
                        :value="axis.min"
                        :aria-label="`${axis.label} minimum`"
                        :style="{ zIndex: axis.min > 0.9 ? 3 : 2 }"
                        @input="setMin(axis, $event)"
                      >
                      <input
                        type="range"
                        class="dual"
                        min="0"
                        max="1"
                        step="0.01"
                        :value="axis.max"
                        :aria-label="`${axis.label} maximum`"
                        @input="setMax(axis, $event)"
                      >
                    </div>
                    <div class="text-[10.5px] text-fg-faint flex justify-between">
                      <span>{{ axis.channel.startsWith('L') ? 'Bottom' : 'Low' }}</span>
                      <span>{{ axis.channel.startsWith('L') ? 'Top' : 'High' }}</span>
                    </div>
                  </div>

                  <UiSlider
                    v-model="axis.defaultPos"
                    label="Rest position"
                    :format="pct"
                    :reset="restDefault(axis.channel)"
                    hint="Where Home and Stop leave it. Double-click to reset."
                  />

                  <UiSwitch
                    v-model="axis.invert"
                    size="sm"
                    tone="warn"
                    label="Invert"
                    hint="Flip direction, for a device mounted the other way up"
                  />

                  <div class="flex gap-1.5 items-center">
                    <UiButton size="xs" icon="i-carbon-play" :disabled="!axis.enabled" @click="test(axis.channel)">
                      Test sweep
                    </UiButton>
                    <UiButton size="xs" variant="ghost" icon="i-carbon-reset" class="ml-auto" @click="device.resetAxisConfig(axis.channel)">
                      Defaults
                    </UiButton>
                  </div>
                </div>
              </div>
            </div>
          </Transition>
        </div>
      </div>
    </UiSection>

    <!-- ─── E-stim audio (experimental) ───────────────────────────────────── -->
    <EstimSection />

    <!-- DG-LAB Coyote 3, e-stim over Bluetooth (experimental) -->
    <CoyoteSection />

    <!-- Autoblow VacuGlide 2 and VacuPump, over Autoblow's cloud (experimental) -->
    <AutoblowSection />

    <!-- OSSM, over Bluetooth on its own firmware (experimental) -->
    <OssmSection />

    <!-- ─── Heart rate ────────────────────────────────────────────────────── -->
    <UiSection
      v-model:open="heartOpen"
      title="Heart rate"
      icon="i-carbon-favorite"
      collapsible
      :live="heart.status === 'connected'"
      :summary="heartSummary"
    >
      <div class="flex gap-3 items-center">
        <div
          class="rounded-[var(--radius-md)] center shrink-0 h-11 w-11 transition-colors duration-300"
          :class="heartLinked ? 'bg-danger/12 text-danger' : 'bg-surface-800 text-fg-faint'"
        >
          <span
            class="text-[20px]"
            :class="[heartLinked ? 'i-carbon-favorite-filled' : 'i-carbon-favorite', beatStyle ? 'hr-beat' : '']"
            :style="beatStyle"
          />
        </div>
        <div class="flex-1 min-w-0">
          <div class="flex gap-1 items-baseline">
            <Transition name="t-fade" mode="out-in">
              <span :key="heart.bpm === null ? 'none' : 'bpm'" class="text-[22px] text-fg leading-none font-semibold num">
                {{ heart.bpm ?? '—' }}
              </span>
            </Transition>
            <span class="text-[11.5px] text-fg-faint">bpm</span>
          </div>
          <p class="hint mt-1 truncate">
            {{ heartDetail }}
          </p>
        </div>
        <svg
          v-if="spark"
          :viewBox="`0 0 ${SPARK_W} ${SPARK_H}`"
          class="text-danger shrink-0 h-10 w-24 animate-fade-in"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <polygon :points="spark.area" fill="currentColor" opacity="0.12" />
          <line
            v-if="spark.base !== null"
            x1="0"
            :x2="SPARK_W"
            :y1="spark.base"
            :y2="spark.base"
            stroke="currentColor"
            stroke-opacity="0.35"
            stroke-dasharray="3 3"
            vector-effect="non-scaling-stroke"
          />
          <polyline
            :points="spark.line"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linejoin="round"
            vector-effect="non-scaling-stroke"
          />
        </svg>
      </div>

      <div v-if="heart.status === 'connected'" class="gap-2 grid grid-cols-3 animate-fade-in">
        <UiStat size="sm" label="Resting" :value="heart.baseline ?? '…'" :hint="rest.manual ? 'Set by hand' : heart.baseline === null ? 'Learning, about a minute' : undefined" />
        <UiStat
          size="sm"
          label="Above rest"
          :value="heart.baseline === null || heart.bpm === null ? '—' : `${heart.bpm - heart.baseline > 0 ? '+' : ''}${heart.bpm - heart.baseline}`"
        />
        <UiStat size="sm" label="Arousal" :value="pct(heart.arousal)" :tone="heart.arousal > 0.66 ? 'danger' : heart.arousal > 0.33 ? 'warn' : 'fg'" />
      </div>

      <div class="flex gap-1.5 items-center">
        <UiButton
          v-if="!heartLinked"
          :variant="heart.status === 'lost' ? 'secondary' : 'primary'"
          icon="i-carbon-bluetooth"
          :loading="heartBusy"
          :disabled="!hr.supported"
          @click="connectHeart"
        >
          {{ heartBusy ? 'Searching…' : 'Connect monitor' }}
        </UiButton>
        <UiButton v-if="heart.status === 'lost'" variant="primary" icon="i-carbon-renew" @click="hr.reconnect()">
          Try again
        </UiButton>
        <UiButton v-if="heartLinked" variant="secondary" icon="i-carbon-close" @click="disconnectHeart">
          Disconnect
        </UiButton>
        <UiButton
          v-if="hr.savedDevice.value && !heartLinked"
          size="xs"
          variant="ghost"
          icon="i-carbon-trash-can"
          class="ml-auto"
          @click="hr.forget()"
        >
          Forget
        </UiButton>
      </div>

      <div
        v-if="heart.error"
        class="text-[12px] text-danger px-2.5 py-2 rounded-[var(--radius-md)] bg-danger/10 flex gap-2 ring-1 ring-danger/20 animate-fade-in"
      >
        <span class="i-carbon-error-filled text-[14px] mt-px shrink-0" />
        <span class="min-w-0">{{ heart.error }}</span>
      </div>

      <UiSwitch
        v-if="hr.supported"
        v-model="heartAuto"
        size="sm"
        tone="danger"
        label="Reconnect on its own"
        :hint="heartAuto ? 'At startup, and when it drops out' : 'Only when you press Connect or Try again'"
      />

      <div class="flex flex-col gap-2">
        <div class="flex gap-2 items-center">
          <div class="flex flex-1 flex-col gap-0.5 min-w-0">
            <span class="text-[12.5px] text-fg">Resting rate</span>
            <span class="hint">{{ restHint }}</span>
          </div>
          <UiSegmented v-model="restMode" :options="REST_MODES" size="xs" />
        </div>
        <UiSlider
          v-if="rest.manual"
          v-model="rest.bpm"
          :min="REST_MIN"
          :max="REST_MAX"
          :step="1"
          unit=" bpm"
          :reset="heart.measuredBaseline ?? DEFAULT_REST.bpm"
          tone="danger"
        />
      </div>

      <!-- The guard calls edges: with edges off (Settings → Edges) it has nothing to do. -->
      <template v-if="session.settings.enabled">
        <div class="divider-y" />

        <UiSwitch
          v-model="guard.enabled"
          size="sm"
          tone="danger"
          label="Edge when it spikes"
          :hint="guard.enabled ? guardSummary : 'Calls an edge when your heart rate climbs fast above resting'"
        />
        <Transition name="t-collapse">
          <div v-if="guard.enabled">
            <div class="min-h-0 overflow-hidden">
              <div class="pt-0.5 flex flex-col gap-2.5">
                <UiSlider
                  v-model="guard.aboveRestBpm"
                  label="Above resting"
                  :min="8"
                  :max="50"
                  :step="1"
                  unit=" bpm"
                  :reset="20"
                  tone="danger"
                  hint="Only fire once this far over your resting rate"
                />
                <UiSlider
                  v-model="guard.riseBpm"
                  label="Climb"
                  :min="4"
                  :max="30"
                  :step="1"
                  unit=" bpm / 15 s"
                  :reset="10"
                  tone="danger"
                  hint="…and only while rising at least this fast"
                />
                <UiSlider
                  :model-value="guard.lowerPerEdgeBpm ?? 0"
                  label="Sooner after each edge"
                  :min="0"
                  :max="10"
                  :step="1"
                  :format="lowerFormat"
                  :reset="0"
                  tone="danger"
                  :hint="`Lowers the line by this much for every edge this session, as you get closer: ${MAX_LINE_DROP} bpm at most, never under 5. A new session starts from the top again.`"
                  @update:model-value="guard.lowerPerEdgeBpm = $event"
                />
                <div class="gap-2 grid grid-cols-2">
                  <UiSlider v-model="guard.hysteresisBpm" label="Re-arm below" :min="2" :max="20" :step="1" unit=" bpm" :reset="6" />
                  <UiSlider v-model="guard.refractorySec" label="Then wait" :min="15" :max="300" :step="5" unit=" s" :reset="60" />
                </div>
                <p class="hint">
                  After firing it waits until your rate drops back under the threshold by the re-arm margin, and at least the wait time, before it can fire again.
                </p>
              </div>
            </div>
          </div>
        </Transition>
      </template>

      <!-- Steering the knob from arousal: shown once there is a monitor, or while a mode is on (to switch it off). -->
      <div class="divider-y" />
      <div class="flex flex-col gap-2">
        <div class="flex flex-col gap-0.5 min-w-0">
          <span class="text-[12.5px] text-fg">Steer intensity</span>
          <span class="hint">{{ steerHint }}</span>
        </div>
        <UiSegmented v-if="heartLinked || steer.mode !== 'off'" v-model="steer.mode" :options="STEER_MODES" size="xs" block />
        <Transition name="t-collapse">
          <div v-if="steerEnds && steerGraph">
            <div class="min-h-0 overflow-hidden">
              <div class="pt-0.5 flex flex-col gap-2.5">
                <div class="gap-2 grid grid-cols-2">
                  <UiSlider
                    :model-value="steerEnds.rest"
                    label="At rest"
                    :min="STEER_MIN"
                    :max="STEER_MAX"
                    :step="0.05"
                    :format="pct"
                    :reset="steerEnds.restReset"
                    tone="danger"
                    @update:model-value="setSteerEnd('rest', $event)"
                  />
                  <UiSlider
                    :model-value="steerEnds.peak"
                    label="Full arousal"
                    :min="STEER_MIN"
                    :max="STEER_MAX"
                    :step="0.05"
                    :format="pct"
                    :reset="steerEnds.peakReset"
                    tone="danger"
                    @update:model-value="setSteerEnd('peak', $event)"
                  />
                </div>
                <UiSlider
                  v-model="steer.speed"
                  label="How quickly it follows"
                  hint="How fast intensity moves as your heart rate changes. Faster also reacts to smaller wobbles."
                  :min="STEER_SPEED_MIN"
                  :max="STEER_SPEED_MAX"
                  :step="0.25"
                  :format="steerSpeedLabel"
                  :reset="1"
                  tone="danger"
                />
                <div class="flex gap-3 items-center">
                  <svg
                    :viewBox="`0 0 ${STEER_W} ${STEER_H}`"
                    class="text-danger rounded-[var(--radius-sm)] bg-surface-800 shrink-0 h-10 w-24"
                    role="img"
                    :aria-label="`Intensity ${pct(steerEnds.rest)} at rest, ${pct(steerEnds.peak)} at full arousal`"
                  >
                    <line
                      v-if="steerGraph.full !== null"
                      x1="0"
                      :x2="STEER_W"
                      :y1="steerGraph.full"
                      :y2="steerGraph.full"
                      stroke="currentColor"
                      stroke-opacity="0.3"
                      stroke-dasharray="3 3"
                    />
                    <polygon :points="`3,${STEER_H} 3,${steerGraph.y0} ${STEER_W - 3},${steerGraph.y1} ${STEER_W - 3},${STEER_H}`" fill="currentColor" opacity="0.12" />
                    <line x1="3" :y1="steerGraph.y0" :x2="STEER_W - 3" :y2="steerGraph.y1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                    <circle v-if="steerGraph.dot" :cx="steerGraph.dot.x" :cy="steerGraph.dot.y" r="3" fill="currentColor" class="transition-all duration-700" />
                  </svg>
                  <p class="hint flex-1 min-w-0">
                    {{ steerLine }}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </Transition>
      </div>

      <div class="flex flex-col">
        <button
          type="button"
          class="text-[11.5px] text-fg-faint px-1 focusable rounded-[var(--radius-sm)] flex gap-1.5 h-6 transition-colors items-center hover:text-fg-muted"
          :aria-expanded="amazfitOpen"
          @click="amazfitOpen = !amazfitOpen"
        >
          <span class="i-carbon-chevron-right text-[11px] transition-transform duration-200" :class="amazfitOpen ? 'rotate-90' : ''" />
          <span>Using an Amazfit / Zepp watch</span>
        </button>
        <Transition name="t-collapse">
          <div v-if="amazfitOpen">
            <div class="min-h-0 overflow-hidden">
              <div class="text-[12px] text-fg-muted leading-relaxed pl-1 pt-1.5 flex flex-col gap-2">
                <p>
                  Any monitor that broadcasts the standard Bluetooth heart-rate service works: chest straps and arm bands
                  (Polar, Garmin, Wahoo, Coospo…) need no setup at all. Watches only do it when told to.
                </p>
                <p>
                  Zepp OS calls it <span class="text-fg">Heart rate push</span>. Amazfit lists it for Zepp OS 3 and newer
                  (GTR 4, GTS 4, Balance, Active, T-Rex…); older or smaller models may not have it, so check your
                  firmware:
                </p>
                <ol class="pl-4 list-decimal flex flex-col gap-1">
                  <li>On the watch, open <span class="text-fg">Workout</span>, scroll to its <span class="text-fg">Settings</span> and look for <span class="text-fg">Heart rate push</span> (or <span class="text-fg">Push heart rate</span>). Turn it on.</li>
                  <li>If it is not there, look in the Zepp app under <span class="text-fg">Profile ›</span> your watch for <span class="text-fg">Discoverable</span> and <span class="text-fg">Heart rate sharing</span> (older Amazfit firmware put it there).</li>
                  <li>Start a workout (Free training or Indoor walking). Most models only broadcast while one is running.</li>
                  <li>Press <span class="text-fg">Connect monitor</span> here and pick the watch.</li>
                </ol>
                <p>
                  If neither setting exists, the watch keeps its heart rate to the Zepp app and cannot be used here; a cheap chest strap can.
                </p>
              </div>
            </div>
          </div>
        </Transition>
      </div>
    </UiSection>

    <!-- ─── Latency ───────────────────────────────────────────────────────── -->
    <UiSection
      v-model:open="latencyOpen"
      title="Latency"
      icon="i-carbon-time"
      collapsible
      :summary="latencySummary"
    >
      <LatencyControl />
      <div class="divider-y" />
      <HeadphoneDelayControl />
    </UiSection>

    <!-- ─── Presets ───────────────────────────────────────────────────────── -->
    <UiSection v-model:open="presetsOpen" title="Presets" icon="i-carbon-settings-adjust" collapsible :summary="activePresetName">
      <TransitionGroup name="t-list" tag="div" class="flex flex-col gap-0.5 relative -mx-1.5">
        <div
          v-for="p in device.allPresets"
          :key="p.id"
          class="group pr-1 rounded-[var(--radius-md)] flex gap-1 w-full transition-colors items-center"
          :class="activePresetId === p.id ? 'bg-accent-soft' : 'hover:bg-fg/5'"
        >
          <div v-if="renamingId === p.id" class="py-1 pl-1.5 flex-1 min-w-0">
            <UiInput
              ref="renameInput"
              v-model="renameValue"
              size="sm"
              @enter="commitRename"
              @escape="renamingId = null"
              @focusout="commitRename"
            />
          </div>
          <button
            v-else
            type="button"
            class="px-1.5 py-1.5 text-left focusable rounded-[var(--radius-md)] flex flex-1 gap-2.5 min-w-0 items-center"
            @click="applyPreset(p)"
          >
            <span
              class="rounded-full center shrink-0 h-4 w-4 transition-colors"
              :class="activePresetId === p.id ? 'bg-accent text-accent-contrast' : 'ring-1 ring-edge-strong'"
            >
              <span v-if="activePresetId === p.id" class="i-carbon-checkmark text-[11px]" />
            </span>
            <span class="flex flex-col min-w-0">
              <span class="text-[12.5px] flex gap-1.5 items-center" :class="activePresetId === p.id ? 'text-accent-300 font-medium' : 'text-fg'">
                <span class="truncate">{{ p.name }}</span>
                <UiBadge v-if="p.builtin" size="xs">Built-in</UiBadge>
              </span>
              <span class="text-[11px] text-fg-faint num truncate">{{ presetMeta(p) }}</span>
            </span>
          </button>
          <UiPopover v-if="!p.builtin && renamingId !== p.id" placement="bottom" align="end" flush>
            <template #trigger="{ toggle, open }">
              <UiIconButton
                icon="i-carbon-overflow-menu-horizontal"
                label="Preset actions"
                size="xs"
                :active="open"
                class="reveal"
                :class="open ? '!opacity-100' : ''"
                @click="toggle"
              />
            </template>
            <template #default="{ close }">
              <div class="p-1">
                <UiMenu :items="presetMenu(p)" @done="close" />
              </div>
            </template>
          </UiPopover>
        </div>
      </TransitionGroup>

      <div class="flex gap-1.5">
        <UiInput
          v-model="newPresetName"
          class="flex-1"
          placeholder="Save current axes as…"
          icon="i-carbon-add"
          @enter="savePreset"
        />
        <UiButton icon="i-carbon-save" :disabled="!newPresetName.trim()" @click="savePreset">
          Save
        </UiButton>
      </div>
    </UiSection>

    <!-- ─── Serial log ────────────────────────────────────────────────────── -->
    <UiSection
      v-model:open="logOpen"
      title="Serial log"
      icon="i-carbon-terminal"
      collapsible
      :summary="logCount ? `${logCount}` : 'empty'"
    >
      <SerialLogViewer />
    </UiSection>

    <template #footer>
      <UiButton icon="i-carbon-home" @click="home">
        Home
      </UiButton>
      <!-- The span carries the reason: a disabled button takes no pointer, so no tip of its own. -->
      <span v-tip="device.axisConfigs.L0?.enabled ? undefined : 'The stroke axis (L0) is switched off under Axes'" class="inline-flex">
        <UiButton icon="i-carbon-play" :disabled="!device.axisConfigs.L0?.enabled" @click="test('L0')">
          Test stroke
        </UiButton>
      </span>
      <div class="ml-auto flex gap-0.5 items-center">
        <UiIconButton
          icon="i-carbon-cube"
          :label="ui.isFloatingOpen('emulator') ? 'Hide emulator' : 'Show emulator'"
          :active="ui.isFloatingOpen('emulator')"
          @click="ui.toggleFloating('emulator')"
        />
        <UiPopover placement="top" align="end" flush>
          <template #trigger="{ toggle, open }">
            <UiIconButton icon="i-carbon-overflow-menu-vertical" label="More" :active="open" @click="toggle" />
          </template>
          <template #default="{ close }">
            <div class="p-1">
              <UiMenu :items="moreMenu" @done="close" />
            </div>
          </template>
        </UiPopover>
      </div>
    </template>
  </UiPanel>
</template>

<style scoped>
/* lub-dub, once per beat; the duration is set from the live rate */
.hr-beat {
  animation: hr-beat 1s ease-out infinite;
}
@keyframes hr-beat {
  0%,
  100% {
    transform: scale(1);
  }
  12% {
    transform: scale(1.18);
  }
  24% {
    transform: scale(1);
  }
  36% {
    transform: scale(1.1);
  }
  52% {
    transform: scale(1);
  }
}

/* A link that is up has a dot on its segment, whichever one is selected. */
.tp.tp-up-1 :deep([data-seg]:nth-of-type(1))::after,
.tp.tp-up-2 :deep([data-seg]:nth-of-type(2))::after,
.tp.tp-up-3 :deep([data-seg]:nth-of-type(3))::after,
.tp.tp-up-4 :deep([data-seg]:nth-of-type(4))::after {
  content: '';
  position: absolute;
  top: 4px;
  right: 6px;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--ok);
}

/* Just connected: one ring out from the tile. Just lost: one short shake. */
.conn-ring {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow: 0 0 0 2px var(--ok);
  pointer-events: none;
  opacity: 0;
  animation: conn-ring calc(var(--dur-slow) * 2) var(--ease-out);
}
@keyframes conn-ring {
  from {
    opacity: 0.9;
    transform: scale(1);
  }
  to {
    opacity: 0;
    transform: scale(1.45);
  }
}
.conn-shake {
  animation: conn-shake var(--dur-slow) var(--ease-in-out);
}
@keyframes conn-shake {
  20%,
  60% {
    transform: translateX(calc(-3px * var(--shift, 1)));
  }
  40%,
  80% {
    transform: translateX(calc(3px * var(--shift, 1)));
  }
}

.conn-glow {
  background: radial-gradient(120% 80% at 0% 0%, color-mix(in srgb, var(--ok) 10%, transparent), transparent 60%);
}

/* Two native ranges stacked on one track. The inputs ignore the pointer so
   either thumb can be grabbed; only the thumbs themselves take it back. */
.dual {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 16px;
  margin: 0;
  pointer-events: none;
  background: transparent;
}
.dual::-webkit-slider-runnable-track {
  background: transparent;
}
.dual::-moz-range-track {
  background: transparent;
}
.dual::-webkit-slider-thumb {
  pointer-events: auto;
}
.dual::-moz-range-thumb {
  pointer-events: auto;
}
</style>
