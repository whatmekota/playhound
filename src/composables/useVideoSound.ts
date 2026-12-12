import type { LevelState } from '~/lib/loudness'
import { useLocalStorage } from '@vueuse/core'
import { computed, effectScope, ref, shallowReactive, shallowRef, watch } from 'vue'
import { corsMedia } from '~/lib/corsMedia'
import { BOOST_MIN, clampBoost, dbToGain, levelStart, levelStep, LIMITER, LIMITER_MAKEUP_DB, rmsDb, soundCopyable } from '~/lib/loudness'
import { soundTrackOf } from '~/lib/mediaSound'
import { KEYS } from '~/lib/persist'
import { usePlayerStore } from '~/stores/playerStore'

/**
 * The player's sound louder than 100%, and loud and quiet videos evened out
 * (lib/loudness.ts for the why and the numbers).
 *
 * A <video> stops at 100%, so while either is wanted the sound is copied out
 * of it (captureStream, as the Music source listens) and played through Web
 * Audio: leveller → volume × boost → limiter → speakers, with the element
 * itself turned down to all but nothing. Copied rather than taken over
 * (createMediaElementSource), because a taken-over element can never be given
 * back: a video from a site without CORS would then play silent with no way
 * back, and the pop-out could no longer carry the video into its window (see
 * VideoPlayer's carryVideo). A copy is dropped at any time and the element
 * plays as it always did. The copy only takes over once it has been heard
 * carrying sound, and whenever it stops (a reload, the end of the video, the
 * audio engine asleep) the element's own volume comes straight back, so a
 * failure is never silence.
 *
 * The element is turned down, not muted: Chromium treats a muted video as one
 * without sound (it may pause it in the background, and on a phone it gives
 * up the audio focus), and its copy carries the sound before the volume is
 * applied either way. A volume of 0.0001 is 80 dB down: nothing you can hear
 * under the copy.
 *
 * Neither on, nothing is copied and nothing changes. Not for a video from a
 * site that doesn't answer CORS (the browser would hand over silence), nor in
 * a browser without captureStream (Firefox); the Sound button says so.
 */

/** The element's own volume while its copy is what you hear. */
const QUIET = 0.0001
/** How often the copy is checked on and the leveller listens, ms. */
const TICK_MS = 100
/** A copy that stopped (the video ended and played again) is made again at most this often, ms. */
const RECOPY_MS = 1000
/** Any sound at all, dBFS: the copy carries something (silence reads -Infinity). */
const HEARD_DB = -100
/** A playing copy silent this long is copied again, in case the old one went stale on a new load, ms. */
const UNHEARD_MS = 2000
/** After a new load, what the ear still holds is the old media's: it listens again only after this, ms. */
const STALE_MS = 300
/** Boosts remembered, by file name; the oldest go first. */
const MAX_BOOSTS = 2000

// ─── The boost for each video ─────────────────────────────────────────────────
// By file name, like the VR view and the picture: kept when the video plays
// again, carried along when it is renamed (stores/videoRename).

function loadBoosts(): Map<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(KEYS.boostByVideo.key) ?? '[]')
    if (!Array.isArray(raw))
      return new Map()
    return new Map(raw.filter(e => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'number').map(([k, v]) => [k, clampBoost(v)] as [string, number]).filter(([, v]) => v > BOOST_MIN))
  }
  catch {
    return new Map()
  }
}

const boosts = shallowReactive(loadBoosts())

function saveBoosts() {
  try {
    localStorage.setItem(KEYS.boostByVideo.key, JSON.stringify([...boosts]))
  }
  catch {}
}

function rememberBoost(name: string, v: number) {
  boosts.delete(name)
  if (v > BOOST_MIN)
    boosts.set(name, v)
  while (boosts.size > MAX_BOOSTS)
    boosts.delete(boosts.keys().next().value!)
  saveBoosts()
}

/** A video's file was renamed: its boost goes with it. */
export function renameBoost(oldName: string, newName: string) {
  const v = boosts.get(oldName)
  if (v === undefined || oldName === newName)
    return
  boosts.delete(oldName)
  boosts.set(newName, v)
  saveBoosts()
}

/** Why the sound can't be changed for what is loaded: this browser can't copy it, or the video comes from a site that won't let it. */
export type SoundBlocked = 'browser' | 'other-site' | null

const supported = typeof window !== 'undefined'
  && typeof (window as any).AudioContext === 'function'
  && typeof HTMLMediaElement !== 'undefined'
  && typeof (HTMLMediaElement.prototype as any).captureStream === 'function'

type VideoSoundApi = ReturnType<typeof create>
let shared: VideoSoundApi | null = null

/**
 * One for the app, in a scope of its own (the first component to ask may
 * unmount). The player hands it its <video> (attach); the Sound button,
 * Settings and the phone's controls read and set the rest.
 */
export function useVideoSound(): VideoSoundApi {
  shared ??= effectScope(true).run(create)!
  return shared
}

function create() {
  const player = usePlayerStore()
  /** Settings → Playback, and the Sound button: on for every video. */
  const normalise = useLocalStorage<boolean>(KEYS.soundNormalise.key, false)
  const el = shallowRef<HTMLVideoElement | null>(null)
  /** The boost of a video with no name to remember it by (some streams): for as long as it plays. */
  const unnamed = ref(BOOST_MIN)
  watch(() => player.videoUrl, () => (unnamed.value = BOOST_MIN))

  const boost = computed(() => (player.videoPath ? boosts.get(player.videoPath) ?? BOOST_MIN : unnamed.value))
  const boosted = computed(() => boost.value > BOOST_MIN)
  function setBoost(v: number) {
    const b = clampBoost(v)
    if (player.videoPath)
      rememberBoost(player.videoPath, b)
    else
      unnamed.value = b
  }

  /** The URL a copy failed for (captureStream refused it): left alone until another loads. */
  const failedUrl = ref<string | null>(null)
  const blocked = computed<SoundBlocked>(() => {
    if (!supported)
      return 'browser'
    const url = player.videoUrl
    if (!soundCopyable(url, player.videoKind, location.origin, corsMedia(url)) || failedUrl.value === url)
      return 'other-site'
    return null
  })
  const wanted = computed(() => normalise.value || boosted.value)
  const engaged = computed(() => wanted.value && !blocked.value && !!el.value)
  /** The copy is what you hear: the element is turned down. Reactive. */
  const live = ref(false)

  // ─── The graph ───────────────────────────────────────────────────────────────
  let ctx: AudioContext | null = null
  let nodes: { level: GainNode, volume: GainNode, highpass: BiquadFilterNode, analyser: AnalyserNode } | null = null
  let samples: Float32Array<ArrayBuffer> | null = null
  let stream: MediaStream | null = null
  let streamOf: HTMLVideoElement | null = null
  let track: MediaStreamTrack | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let copiedAt = 0
  /** The linked copy has carried sound since it was linked or the media changed: until then the element plays on as it is. */
  let heard = false
  /** Since when the copy has been waiting to be heard while the video played. */
  let unheardSince = 0
  /** Not before this (performance.now()): sound heard sooner may be the last media's. */
  let listenFrom = 0

  /** The copy has to be heard (again) before it carries the sound. */
  function unhear() {
    heard = false
    unheardSince = 0
    listenFrom = performance.now() + STALE_MS
  }
  let level: LevelState = levelStart()
  let lastTick = 0
  let timer: ReturnType<typeof setInterval> | null = null

  function graph(): AudioContext | null {
    if (ctx)
      return ctx
    try {
      const c = new AudioContext()
      // source → level → volume → limiter → speakers; the analyser hears the
      // source without its bass (lib/loudness LEVELLER), for the leveller.
      const lvl = c.createGain()
      const vol = c.createGain()
      const lim = c.createDynamicsCompressor()
      lim.threshold.value = LIMITER.threshold
      lim.knee.value = LIMITER.knee
      lim.ratio.value = LIMITER.ratio
      lim.attack.value = LIMITER.attack
      lim.release.value = LIMITER.release
      lvl.connect(vol).connect(lim).connect(c.destination)
      const hp = c.createBiquadFilter()
      hp.type = 'highpass'
      hp.frequency.value = 100
      const an = c.createAnalyser()
      an.fftSize = 4096
      hp.connect(an)
      nodes = { level: lvl, volume: vol, highpass: hp, analyser: an }
      vol.gain.value = 0
      c.addEventListener('statechange', tick)
      ctx = c
      return c
    }
    catch {
      return null
    }
  }

  /**
   * What the volume node passes: the volume and the boost, less the
   * limiter's own makeup gain (lib/loudness); nothing while the element
   * carries the sound.
   */
  function volumeGain(): number {
    if (!live.value || player.isMuted)
      return 0
    return Math.max(0, Math.min(1, player.volume)) * boost.value * dbToGain(-LIMITER_MAKEUP_DB)
  }

  /** The last moment of the copy, as the leveller's ear hears it (before any gain). */
  function listen(): number {
    if (!nodes)
      return -Infinity
    if (!samples || samples.length !== nodes.analyser.fftSize)
      samples = new Float32Array(nodes.analyser.fftSize)
    nodes.analyser.getFloatTimeDomainData(samples)
    return rmsDb(samples)
  }

  function dropCopy() {
    source?.disconnect()
    source = null
    track = null
    stream?.getTracks().forEach(t => t.stop())
    stream = null
    streamOf = null
  }

  function copy(v: HTMLVideoElement): boolean {
    try {
      stream = (v as HTMLVideoElement & { captureStream: () => MediaStream }).captureStream()
      streamOf = v
      copiedAt = performance.now()
      return true
    }
    catch {
      // Refused (a video from another site): its sound is left as it is.
      failedUrl.value = player.videoUrl
      dropCopy()
      return false
    }
  }

  /**
   * The copy's live sound track, linked into the graph. A reload (a new
   * file, the pop-out carrying the video) ends the copy's tracks and adds
   * new ones to the same stream; the end of the video ends them for good, so
   * the video playing again needs a new copy.
   */
  function link(v: HTMLVideoElement, c: AudioContext): boolean {
    if (streamOf !== v)
      dropCopy()
    // No sound to copy before the media is known, or in a video without any.
    if (v.readyState < 1 || soundTrackOf(v) === false)
      return false
    if (!stream && !copy(v))
      return false
    // Only the sound is wanted: copying the picture frame by frame is work nobody asked for.
    for (const t of stream!.getVideoTracks()) {
      if (t.readyState === 'live')
        t.stop()
    }
    if (track?.readyState === 'live')
      return true
    source?.disconnect()
    source = null
    track = null
    let t = stream!.getAudioTracks().find(x => x.readyState === 'live')
    if (!t && !v.paused && !v.ended && performance.now() - copiedAt > RECOPY_MS) {
      dropCopy()
      if (!copy(v))
        return false
      t = stream!.getAudioTracks().find(x => x.readyState === 'live')
    }
    if (!t || !nodes)
      return false
    source = c.createMediaStreamSource(new MediaStream([t]))
    source.connect(nodes.level)
    source.connect(nodes.highpass)
    track = t
    unhear()
    return true
  }

  function tick() {
    const v = el.value
    if (!engaged.value || !v) {
      live.value = false
      return
    }
    const c = graph()
    if (!c || !nodes) {
      live.value = false
      return
    }
    if (c.state === 'suspended')
      void c.resume().catch(() => {})
    const linked = link(v, c) && c.state === 'running'
    // The copy takes over once it is heard carrying sound, never on trust: a
    // copy the browser silences (a source it won't share, some decoder of a
    // phone's own) leaves the element playing as it was.
    if (linked && !heard && performance.now() >= listenFrom) {
      heard = listen() > HEARD_DB
      // Playing and still nothing: maybe a copy the new media never reached.
      // A silent stretch of a video only costs a fresh copy now and then.
      const now = performance.now()
      if (heard || v.paused)
        unheardSince = 0
      else if (!unheardSince)
        unheardSince = now
      else if (now - unheardSince > UNHEARD_MS && now - copiedAt > RECOPY_MS)
        dropCopy()
    }
    live.value = linked && heard

    const now = performance.now()
    const dt = lastTick ? (now - lastTick) / 1000 : 0
    lastTick = now
    if (normalise.value && live.value && !v.paused) {
      level = levelStep(level, listen(), dt)
      nodes.level.gain.setTargetAtTime(dbToGain(level.gainDb), c.currentTime, 0.05)
    }
  }

  function release() {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
    dropCopy()
    live.value = false
    lastTick = 0
    // Nothing to play: the audio engine sleeps until it is wanted again.
    if (ctx?.state === 'running')
      void ctx.suspend().catch(() => {})
  }

  watch(engaged, (on) => {
    if (!on) {
      release()
      return
    }
    tick()
    timer ??= setInterval(tick, TICK_MS)
  }, { immediate: true })

  // The element's volume and the graph's: one or the other carries the sound.
  watch([live, () => player.volume, () => player.isMuted, boost, el], () => {
    if (ctx && nodes)
      nodes.volume.gain.setTargetAtTime(volumeGain(), ctx.currentTime, 0.015)
    const v = el.value
    if (v)
      v.volume = live.value ? QUIET : Math.max(0, Math.min(1, player.volume))
  }, { immediate: true, flush: 'sync' })

  // A new video starts the leveller afresh; one that failed to copy may be tried again.
  watch(() => player.videoUrl, () => {
    // The copy may carry on through a new load: it has to be heard again.
    unhear()
    live.value = false
    level = levelStart()
    if (ctx && nodes)
      nodes.level.gain.setValueAtTime(1, ctx.currentTime)
    failedUrl.value = null
  })
  watch(normalise, (on) => {
    level = levelStart()
    if (!on && ctx && nodes)
      nodes.level.gain.setTargetAtTime(1, ctx.currentTime, 0.1)
  })

  /** The player's <video>, or null. A play starts the audio engine where the browser waits for a click to. */
  function attach(v: HTMLVideoElement | null) {
    if (el.value === v)
      return
    el.value?.removeEventListener('play', wake)
    v?.addEventListener('play', wake)
    el.value = v
  }
  function wake() {
    if (engaged.value)
      void graph()?.resume().catch(() => {})
  }

  return { normalise, boost, boosted, setBoost, blocked, wanted, live, attach }
}
