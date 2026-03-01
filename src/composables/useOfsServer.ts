import type { Tone } from './useDeviceConnect'
import type { PositionAhead } from './useTCode'
import type { OfsMessage, OfsPlayer, OfsServerState } from '~/lib/browserApi'
import { useLocalStorage } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import { isEstimChannel } from '~/lib/axisMap'
import { desktop } from '~/lib/browserApi'
import { KEYS } from '~/lib/persist'
import { useMotionStore } from '~/stores/motionStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useScriptStore } from '~/stores/scriptStore'
import { addAxisListener } from './useTCode'
import { toast } from './useToast'
import { headphoneDelayMs } from './useVideoSync'

/**
 * The OpenFunscripter WebSocket API, served for device players such as
 * RustyFunPlayer or MultiFunPlayer (desktop app only; the server is
 * desktop/ofs.mjs). It announces itself over Funlink, so a player on this
 * computer offers to connect by itself.
 *
 * - A video with scripts goes as it is: the media, its scripts (with this
 *   video's tweaks and offsets) and where it plays. The player keeps time
 *   itself, as with OpenFunscripter, and may play, pause, seek and change the
 *   speed here.
 * - Everything else that moves the device (music, the motion generator,
 *   plugins, tap tempo) goes as live scripts, one per axis, that grow as the
 *   motion is made (funscript_append), a little ahead of the time sent.
 *
 * With ofs-ws-extended the players also say which devices they drive, which
 * the Device panel shows, and their travel ranges can be moved from there.
 */

export interface OfsSettings {
  on: boolean
  /** ofs-ws-extended; plain OFS when off. */
  extended: boolean
}

/** Funscript names by TCode channel, as device players match them (`video.twist.funscript`). */
const AXIS_NAMES: Record<string, string> = { L0: '', L1: 'surge', L2: 'sway', R0: 'twist', R1: 'roll', R2: 'pitch', V0: 'vib', V1: 'vib2', A0: 'suck', A1: 'pump' }
export function ofsScriptName(base: string, channel: string): string {
  const axis = AXIS_NAMES[channel] ?? channel
  return `${base}${axis ? `.${axis}` : ''}.funscript`
}

/** Live motion is sent this far ahead of the time the player is told, so it can move towards it. */
export const LIVE_LEAD_MS = 150
/** At most one live action per axis this often: smooth enough, and small for players that take the whole script. */
const LIVE_GAP_MS = 50
/** Live motion has no length; players are told a day so none of them stops at the end. */
const LIVE_DURATION_S = 24 * 60 * 60
/** How often a playing video's time goes out between seeks. */
const TIME_EVERY_MS = 250
/** A time this far from where the video should be by now is a seek, and goes at once. */
const SEEK_S = 0.3

const IDLE: OfsServerState = { on: false, extended: true, endpoint: '', error: '', players: [] }
const state = ref<OfsServerState>(IDLE)
let settings: ReturnType<typeof useLocalStorage<OfsSettings>> | null = null
let started = false

const playerName = (p: OfsPlayer) => [p.application ?? 'A device player', p.version].filter(Boolean).join(' ')
const send = (msg: OfsMessage) => desktop?.ofs?.send(msg)
/** Positions here run from 0 to 1, a funscript's from 0 to 100. */
const toPos = (p: number) => Math.round(Math.max(0, Math.min(1, p)) * 100)

// Sample generated motion at the action deadline. Direct commands keep their target.
export function liveAction(elapsedMs: number, position: number, intervalMs: number, ahead?: PositionAhead) {
  const horizon = LIVE_LEAD_MS + intervalMs
  return { at: Math.round(elapsedMs + horizon), pos: toPos(ahead ? ahead(horizon) : position) }
}

export function useOfsServer() {
  settings ??= useLocalStorage<OfsSettings>(KEYS.ofsServer.key, { on: false, extended: true }, { mergeDefaults: true })
  const available = !!desktop?.ofs

  const status = computed<{ tone: Tone, label: string, detail: string }>(() => {
    const s = state.value
    if (!available)
      return { tone: 'danger', label: 'Desktop app only', detail: 'A browser page cannot serve a socket' }
    if (s.error)
      return { tone: 'danger', label: 'Could not serve', detail: s.error }
    if (!s.on)
      return { tone: 'idle', label: 'Not serving', detail: 'For RustyFunPlayer, MultiFunPlayer or another OFS player' }
    if (!s.players.length)
      return { tone: 'info', label: 'Waiting for a player', detail: s.endpoint }
    const devices = s.players.flatMap(p => p.devices?.outputs ?? []).filter(o => o.status === 'connected').length
    return {
      tone: 'ok',
      label: 'Connected',
      detail: [s.players.map(playerName).join(', '), s.extended && `${devices} device${devices === 1 ? '' : 's'}`].filter(Boolean).join(' · '),
    }
  })

  /** Moves both ends of one output axis's travel on every extended player. */
  function setRange(output: string, axis: string, minimum: number, maximum: number) {
    send({ op: 'range', output, axis, minimum, maximum })
  }

  return { available, settings, state, status, setRange }
}

/** Once, at the shell: serves while switched on, whichever panel is open. */
export function startOfsServer() {
  const api = desktop?.ofs
  if (!api || started)
    return
  started = true
  const { settings } = useOfsServer()
  const player = usePlayerStore()
  const scripts = useScriptStore()
  const motion = useMotionStore()
  const playback = usePlaybackStore()

  // ─── The server, and who is connected ───────────────────────────────────────
  function took(next: OfsServerState) {
    const before = new Set(state.value.players.map(p => p.id))
    const now = new Set(next.players.map(p => p.id))
    for (const p of next.players) {
      if (!before.has(p.id))
        toast.success(`${playerName(p)} connected`, { detail: p.extended ? 'OFS WebSocket · ofs-ws-extended' : 'OFS WebSocket', icon: 'i-carbon-data-share', key: `ofs:${p.id}` })
    }
    for (const p of state.value.players) {
      if (!now.has(p.id))
        toast(`${playerName(p)} disconnected`, { icon: 'i-carbon-data-share', key: `ofs:${p.id}` })
    }
    state.value = next
  }
  api.onState(took)
  watch(settings!, s => void api.start(s.on, s.extended).then(took), { immediate: true, deep: true })

  // ─── What plays ─────────────────────────────────────────────────────────────
  const serving = computed(() => state.value.on)
  /** A video with scripts, and the script is what moves the device. */
  const scripted = computed(() => !!player.videoPath && (player.videoKind === 'external' || motion.source === 'funscript') && scripts.activeScripts.length > 0)
  const speed = computed(() => playback.external ? playback.externalRate : player.playbackSpeed)
  const base = computed(() => (player.videoPath ?? '').split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '') || 'playhound')

  let sent = new Set<string>()
  let liveStart = 0
  /** The last time sent, and when: a jump from where it should be by now is a seek. */
  let lastTime = { at: 0, t: 0 }
  const liveLast = new Map<string, number>()
  const livePending = new Map<string, { at: number, pos: number }[]>()

  // Starting over: a new server, a new video, or the script taking over from live motion or back.
  watch([serving, scripted, () => player.videoPath, () => state.value.endpoint], () => {
    if (!serving.value)
      return
    send({ op: 'clear' })
    sent = new Set()
    liveLast.clear()
    livePending.clear()
    if (scripted.value) {
      send({ op: 'media', path: player.videoPath })
      send({ op: 'duration', value: player.videoDuration })
      send({ op: 'speed', value: speed.value })
      send({ op: 'time', value: player.currentTime })
      send({ op: 'playing', value: player.isPlaying })
      sendScripts()
    }
    else {
      // Live motion runs on its own clock, which only goes forward, and has no end.
      liveStart = performance.now()
      send({ op: 'media', path: 'playhound' })
      send({ op: 'duration', value: LIVE_DURATION_S })
      send({ op: 'speed', value: 1 })
      send({ op: 'time', value: 0 })
      send({ op: 'playing', value: true })
    }
  }, { immediate: true })

  // ─── A video with scripts ───────────────────────────────────────────────────
  function sendScripts() {
    if (!serving.value || !scripted.value)
      return
    const now = new Set<string>()
    for (const s of scripts.activeScripts) {
      const name = ofsScriptName(base.value, s.channel)
      if (now.has(name))
        continue // An alternate take on the same axis: the first one plays, as here.
      now.add(name)
      // A positive offset plays the script earlier; the headphone delay
      // holds it back, so the player's device moves with the sound.
      const offset = (s.offsetMs ?? 0) - headphoneDelayMs()
      const actions = s.parsed.actions
        .map(a => ({ at: Math.round(a.at - offset), pos: toPos(a.pos) }))
        .filter(a => a.at >= 0)
      send({ op: 'script', name, actions })
    }
    for (const name of sent) {
      if (!now.has(name))
        send({ op: 'remove', name })
    }
    sent = now
  }
  watch(() => [scripts.activeScripts.map(s => [s.channel, s.parsed, s.offsetMs]), headphoneDelayMs()], sendScripts)

  const whileScripted = (fn: () => void) => () => serving.value && scripted.value && fn()
  watch(() => player.isPlaying, whileScripted(() => {
    send({ op: 'time', value: player.currentTime })
    send({ op: 'playing', value: player.isPlaying })
  }))
  watch(speed, whileScripted(() => send({ op: 'speed', value: speed.value })))
  watch(() => player.videoDuration, whileScripted(() => send({ op: 'duration', value: player.videoDuration })))
  watch(() => player.currentTime, whileScripted(() => {
    // Players run the clock themselves between updates; a seek goes at once.
    const now = performance.now()
    const expected = lastTime.t + (now - lastTime.at) / 1000 * speed.value
    if (!player.isPlaying || now - lastTime.at >= TIME_EVERY_MS || Math.abs(player.currentTime - expected) > SEEK_S) {
      lastTime = { at: now, t: player.currentTime }
      send({ op: 'time', value: player.currentTime })
    }
  }))

  // Players may run the video from their side, as with OpenFunscripter.
  api.onCommand(({ name, data }) => {
    if (!scripted.value)
      return
    if (name === 'change_play' && typeof data?.playing === 'boolean')
      data.playing ? playback.resume() : playback.pause()
    else if (name === 'change_time' && Number.isFinite(data?.time) && data.time >= 0)
      playback.seek(data.time)
    else if (name === 'change_playbackspeed' && Number.isFinite(data?.speed) && data.speed > 0)
      playback.setSpeed(data.speed)
  })

  // ─── Live motion ────────────────────────────────────────────────────────────
  // Every position the app sends (useTCode), before range and inversion, as
  // the player's devices apply their own: `intervalMs` says when it is reached.
  addAxisListener((channel, position, intervalMs, ahead) => {
    if (!serving.value || scripted.value || isEstimChannel(channel))
      return
    const action = liveAction(performance.now() - liveStart, position, intervalMs, ahead)
    if (action.at < (liveLast.get(channel) ?? Number.NEGATIVE_INFINITY) + LIVE_GAP_MS)
      return
    liveLast.set(channel, action.at)
    const list = livePending.get(channel) ?? []
    list.push(action)
    livePending.set(channel, list)
  })
  setInterval(() => {
    if (!serving.value || scripted.value || !livePending.size)
      return
    for (const [channel, actions] of livePending)
      send({ op: 'live', name: ofsScriptName('playhound', channel), actions })
    livePending.clear()
    send({ op: 'time', value: (performance.now() - liveStart) / 1000 })
  }, LIVE_GAP_MS)
}
