import type { TappedTempo } from '~/lib/tapTempo'
import { computed, ref, shallowRef, watch } from 'vue'
import {
  createOnsetDetector,
  periodToBpm,
  spectralFlux,
} from '~/lib/beatDetect'
import { desktop } from '~/lib/browserApi'
import { cancelFrame, requestFrame } from '~/lib/frames'
import { phaseError } from '~/lib/funscriptAnalysis'
import { createLiveTempo } from '~/lib/liveTempo'
import { createBeatGrid, createEnergyFollower } from '~/lib/musicMotion'
import { createTapper, scaleTempo, tappedBeats, tappedBpm, TAPS_FOR_TEMPO } from '~/lib/tapTempo'
import { audiblePage, pageOwner } from '~/plugins/webview'
import { useAudioStore } from '~/stores/audio'
import { useMotionStore } from '~/stores/motionStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useBinauralBeats } from './useBinauralBeats'
import { getAnalysedGrid, isAnalysedGridReady, useSoundtrack } from './useSoundtrack'
import { useStageTransport } from './useStageTransport'

/** Proportional gain steering the pulse onto the beat. */
const PHASE_GAIN = 0.3
/** Never bend tempo by more than this while correcting. */
const MAX_BEND = 0.25
/** A web page silent this long stops being listened to. */
const PAGE_QUIET_MS = 5000

// Singleton: one element, one source node, one analysis loop.
let ctx: AudioContext | null = null
/** The element whose sound was diverted into the graph (browsers without captureStream). */
let sourceEl: HTMLVideoElement | null = null
let analyser: AnalyserNode | null = null
let raf: number | null = null

// Chromium: the video's sound copied out (captureStream) rather than
// diverted, so the video plays on as it was and may move to the pop-out.
let capFrom: HTMLVideoElement | null = null
let capStream: MediaStream | null = null
let capTrack: MediaStreamTrack | null = null
let capNode: MediaStreamAudioSourceNode | null = null

// ─── Listening to a web page ──────────────────────────────────────────────────
// With no video playing, the sound of a plugin's web page (a PMV in the
// browser plugin) can be what the Music source follows: the desktop app hands
// over that page's audio alone (desktop/webview.mjs), and it goes through an
// analyser of its own. Chromium diverts a page's sound to whoever takes it,
// so it is played on to the speakers from here (silenced on panic).
let pageCtx: AudioContext | null = null
let pageAnalyser: AnalyserNode | null = null
/** The page's sound on its way to the speakers: taking it diverts it from them. */
let pageGain: GainNode | null = null
let pageStream: MediaStream | null = null
let pageId: number | null = null
/** Bumped on every start and stop, so a slow start that lost the race gives up. */
let pageSeq = 0
/** What the analyser hears: the player's video, a web page, or nothing. */
const listeningTo = ref<'video' | 'page' | null>(null)
/** The page is listened to for Music too, not only for a plugin's hits. */
const listenedForMusic = ref(false)
/** The Music source is following a web page's sound. Reactive. */
export const listeningToPage = computed(() => listeningTo.value === 'page' && listenedForMusic.value)

// ─── Hits in a plugin's own page (music.pageHits, plugin API 17) ──────────────
// A plugin that opens a page with a metronome on it (a tease) wants the
// clicks themselves, whatever the Motion source is, and drives the device
// from them. While one listens, a page of its own that makes sound is listened
// to even with the generator off Music; each onset goes to the plugins whose
// page it is.

export interface PageHit {
  /** performance.now() clock, ms. */
  at: number
  /** Over the running threshold: 1 is just over it. */
  strength: number
  /** The desktop id of the page it came from. */
  page: number
}

/** Listeners per plugin id. Reactive, so listening starts and stops with them. */
const pageHitWanted = ref<Record<string, number>>({})
const pageHitListeners = new Set<(hit: PageHit) => void>()
/** The page listened to now, desktop id, or null. Reactive. */
const heardPage = ref<number | null>(null)

/** Hear the onsets of pages `owner` made (it filters by `hit.page`). Returns an unsubscribe. */
export function onPageHit(owner: string, fn: (hit: PageHit) => void): () => void {
  pageHitListeners.add(fn)
  pageHitWanted.value = { ...pageHitWanted.value, [owner]: (pageHitWanted.value[owner] ?? 0) + 1 }
  let on = true
  return () => {
    if (!on)
      return
    on = false
    pageHitListeners.delete(fn)
    const n = (pageHitWanted.value[owner] ?? 1) - 1
    const next = { ...pageHitWanted.value }
    if (n > 0)
      next[owner] = n
    else
      delete next[owner]
    pageHitWanted.value = next
  }
}

/** The page being listened to now (desktop id), or null. Reactive. */
export function pageBeingHeard(): number | null {
  return heardPage.value
}

/**
 * The video's sound goes through this window's audio graph. Moved into the
 * pop-out window it would fall silent (and its clock all but stop), so the
 * pop-out leaves such a video where it is. Only where the sound can't be
 * copied out instead (no captureStream: Firefox, Safari): in Chromium the
 * Music source listens to a copy, which leaves the video free to move.
 * (Diverted, the video stayed behind in the main window, and with the
 * windows on different screens it stalled and stopped.)
 */
export function routesAudio(el: HTMLVideoElement | null): boolean {
  return !!el && sourceEl === el
}

/** This browser copies a video's sound out without taking it from the speakers. */
function canCopySound(el: HTMLVideoElement): el is HTMLVideoElement & { captureStream: () => MediaStream } {
  return typeof (el as any).captureStream === 'function'
}

/**
 * The copy's live audio track feeding the analyser. A reload (the video
 * carried into the pop-out, a new file) ends the tracks and adds new ones to
 * the same stream, so this is checked every frame. Video tracks are stopped
 * at once: copying an 8K picture frame by frame is work nobody wants.
 */
function linkCopy(): boolean {
  if (!capStream)
    return false
  for (const t of capStream.getVideoTracks()) {
    if (t.readyState === 'live')
      t.stop()
  }
  if (capTrack?.readyState === 'live')
    return true
  capNode?.disconnect()
  capNode = null
  capTrack = null
  const track = capStream.getAudioTracks().find(t => t.readyState === 'live')
  if (!track || !ctx || !analyser)
    return false
  capNode = ctx.createMediaStreamSource(new MediaStream([track]))
  capNode.connect(analyser)
  capTrack = track
  return true
}

// Loop state lives here, not per call: the shell and the Motion panel both
// construct this, and a second copy of the detector would silently observe
// nothing while the first one ran.
const detector = createOnsetDetector()
// Onsets steer a grid instead of each one resetting the phase: an off-beat
// hat used to yank the stroke half a beat over, which is what felt like
// vibrating rather than moving to the music.
const grid = createBeatGrid()
const loudness = createEnergyFollower()
const liveTempo = createLiveTempo()
let lastFrameMs = 0
let lastPublishMs = 0
let prevSpectrum: Float32Array<ArrayBuffer> | null = null
let spectrum: Float32Array<ArrayBuffer> | null = null
let periodMs = 0

const bpm = ref(0)
const locked = ref(false)
const available = ref(true)
// Published so the motion engine can lock to the beat without the binaural
// engine running — the pulse clock lives inside that graph, and requiring it
// meant "follow the music" did nothing unless a tone was playing.
const beatPeriodMs = ref(0)
/** Onsets seen since the track started — zero means no audio is arriving. */
const onsetCount = ref(0)
/** Whether any signal at all is reaching the analyser. */
const hasSignal = ref(false)
/**
 * Whether the beat grid has a tempo and a downbeat. Reactive, unlike the grid
 * itself, so whatever waits on a beat (the motion engine's "is the music
 * source live") re-evaluates the moment one appears.
 */
const beatReady = ref(false)
/** How loud the track is right now relative to itself, 0–1 (published ~10 Hz). */
const energy = ref(0)
/** Share of recent onsets on the beat grid, 0–1 (published ~10 Hz). */
const confidence = ref(0)

// ─── The analysed grid ────────────────────────────────────────────────────────
// When the whole soundtrack has been analysed, the beat comes from that
// instead: no settling, no drift, and it survives seeks. It is read against
// the <video> element's own clock, every frame — playerStore.currentTime only
// moves on timeupdate, a few times a second.

let videoEl: HTMLVideoElement | null = null
/** The playing video's URL, so the right <video> is found (previews use others). */
let videoSrc = ''

function playingVideo(): HTMLVideoElement | null {
  if (videoEl?.isConnected && (!videoSrc || videoEl.src === videoSrc || videoEl.hasAttribute('data-ph-main')))
    return videoEl
  // The player marks its own <video>; with an HLS stream its src is a blob.
  const main = document.querySelector<HTMLVideoElement>('video[data-ph-main]')
  if (main) {
    videoEl = main
    return main
  }
  const all = Array.from(document.querySelectorAll('video'))
  videoEl = all.find(v => v.src === videoSrc) ?? all[0] ?? null
  return videoEl
}

// ─── The tapped tempo ─────────────────────────────────────────────────────────
// A few taps on the beat (T) set the tempo by hand, for a track the analysis
// gets wrong or cannot hear. It wins over both other sources, lives on the
// video's clock so a pause or a speed change keeps it, and is forgotten when
// the video changes.
//
// With no video loaded it runs on the wall clock instead, so the beat of
// anything else (music in another app, a video in a plugin's web page) can be
// tapped and followed.

const tapper = createTapper()
const tapped = shallowRef<TappedTempo | null>(null)
/** Taps in the current run, to say how many more a tempo needs. */
const tapCount = ref(0)
/** Which clock the taps were made on. */
const tapClock = ref<'video' | 'wall'>('video')
const wallSeconds = () => performance.now() / 1000

/**
 * The player's video, if one is loaded and playing. Paused, its clock stands
 * still, so taps then are on the beat of something else (a page in a plugin's
 * browser, music in another app) and go on the wall clock.
 */
function loadedVideo(): HTMLVideoElement | null {
  const el = playingVideo()
  return el && (el.currentSrc || el.src) && el.readyState > 0 && !el.paused ? el : null
}

function tappedReading() {
  const t = tapped.value
  if (!t)
    return null
  if (tapClock.value === 'wall')
    return { beats: tappedBeats(t, wallSeconds()), bpm: tappedBpm(t) }
  const el = playingVideo()
  if (!el)
    return null
  return { beats: tappedBeats(t, el.currentTime), bpm: tappedBpm(t) * (el.playbackRate || 1) }
}

/** One tap on the beat: on the video's clock when one is loaded, otherwise on the wall clock. */
export function tapTempo(): boolean {
  const el = loadedVideo()
  const clock = el ? 'video' : 'wall'
  if (clock !== tapClock.value) {
    // Taps on one clock mean nothing on the other.
    tapper.reset()
    tapped.value = null
    tapClock.value = clock
  }
  tapped.value = tapper.tap(el ? el.currentTime : wallSeconds(), tapped.value)
  tapCount.value = tapper.count
  return true
}

/** A tempo tapped with no video loaded: it can drive the Music source on its own. */
export function hasFreeTapTempo(): boolean {
  return tapped.value !== null && tapClock.value === 'wall'
}

/** Back to the analysed or heard beat. */
export function clearTapTempo() {
  tapper.reset()
  tapped.value = null
  tapCount.value = 0
}

/** Double or halve the tapped tempo (a track tapped on every other beat). */
export function scaleTapTempo(factor: number) {
  if (tapped.value)
    tapped.value = scaleTempo(tapped.value, factor) ?? tapped.value
}

/** The tapped tempo in bpm at normal speed, or null, and how many taps a tempo still needs. */
export const tapState = computed(() => ({
  bpm: tapped.value ? Math.round(tappedBpm(tapped.value)) : null,
  taps: tapCount.value,
  needed: Math.max(0, TAPS_FOR_TEMPO - tapCount.value),
}))

/** The analysed grid at the video's current position, tempo in real time. */
function analysedReading() {
  // The analysis is of the video in the player, which is paused while a page plays.
  if (listeningTo.value === 'page')
    return null
  const g = getAnalysedGrid()
  const el = g && playingVideo()
  if (!g || !el)
    return null
  const r = g.at(el.currentTime)
  // At 1.5× speed the beat comes 1.5× as often.
  return { ...r, bpm: r.bpm * (el.playbackRate || 1) }
}

/**
 * Where we are in the beat, extrapolated between onsets. Null when unknown.
 *
 * Timed off performance.now() rather than the video's currentTime: that only
 * updates on timeupdate, roughly four times a second, which quantises every
 * onset to ~250ms and makes the tempo estimate impossible to settle.
 */
export function getBeatClock(): { phase: number, rateHz: number } | null {
  const t = tappedReading()
  if (t)
    return { phase: t.beats - Math.floor(t.beats), rateHz: t.bpm / 60 }
  const r = analysedReading()
  if (r)
    return { phase: r.beats - Math.floor(r.beats), rateHz: r.bpm / 60 }
  if (!grid.ready)
    return null
  const beats = grid.beatsAt(performance.now())
  return {
    phase: beats - Math.floor(beats),
    rateHz: 1000 / grid.periodMs,
  }
}

/** Reactive: true once the soundtrack has given up a tempo and a downbeat. */
export function isBeatReady(): boolean {
  return tapped.value !== null || isAnalysedGridReady() || beatReady.value
}

/** Reactive: a web page's sound is being followed and has given up a beat (or one was tapped). */
export function isPageBeatReady(): boolean {
  return listeningTo.value === 'page' && (tapped.value !== null || beatReady.value)
}

/**
 * The beat grid as the motion engine needs it: where we are in beats (a
 * continuous count, so bars and subdivisions can be derived), the tempo, how
 * sure the grid is, and how loud the music is. Null until a tempo is known.
 *
 * From the whole-track analysis when there is one — its count puts bar lines
 * on the analysed downbeats — and from live listening otherwise.
 */
export function getBeatGrid(): { beats: number, bpm: number, confidence: number, energy: number } | null {
  const t = tappedReading()
  if (t) {
    // Tapped to something the app cannot hear: no loudness to go by, so the
    // full depth range, not the loudness of the paused video's soundtrack.
    const energy = tapClock.value === 'wall' && listeningTo.value !== 'page'
      ? 1
      : analysedReading()?.energy ?? loudness.energy
    return { beats: t.beats, bpm: t.bpm, confidence: 1, energy }
  }
  const r = analysedReading()
  if (r)
    return { beats: r.beats, bpm: r.bpm, confidence: r.confidence, energy: r.energy }
  if (!grid.ready)
    return null
  return {
    beats: grid.beatsAt(performance.now()),
    bpm: 60000 / grid.periodMs,
    confidence: grid.confidence(),
    energy: loudness.energy,
  }
}

/**
 * Drive the session pulse from the music in the video.
 *
 * A PMV already carries a hard beat grid, and until now the app ignored it
 * entirely — inventing its own tempo while the music played underneath. This
 * feeds the existing pulse clock instead, so the device, the slideshow and the
 * binaural pulse all land on the track's beat.
 *
 * Opt-in, and it yields to a funscript: a script is a better description of
 * what should happen than a drum hit is.
 */
export function useVideoBeat() {
  const audio = useAudioStore()
  const player = usePlayerStore()
  const motion = useMotionStore()
  const safety = useSafetyStore()
  const { setPulse, getPulseClock } = useBinauralBeats()
  // Panic silences the page; its own mute does not reach sound taken from it.
  const stage = useStageTransport()
  const pageVolume = computed(() => safety.panicked || (stage.value && player.isMuted) ? 0 : stage.value ? player.volume : 1)
  watch(pageVolume, (level) => {
    if (pageGain)
      pageGain.gain.value = level
  })
  // Installs the soundtrack analysis wiring (once); the grid above reads it.
  useSoundtrack()

  /**
   * Route the video element through an analyser.
   *
   * createMediaElementSource can only be called once per element and diverts
   * its audio into the graph, so the connection to the destination has to be
   * made immediately or the video goes silent.
   */
  function ensureGraph(el: HTMLVideoElement): boolean {
    if (analyser && sourceEl === el)
      return true
    if (!sourceEl && canCopySound(el)) {
      try {
        const AC = (window as any).AudioContext ?? (window as any).webkitAudioContext
        ctx ??= new AC() as AudioContext
        if (!analyser) {
          analyser = ctx.createAnalyser()
          analyser.fftSize = 1024
          analyser.smoothingTimeConstant = 0
        }
        if (capFrom !== el) {
          capNode?.disconnect()
          capNode = null
          capTrack = null
          capStream = el.captureStream()
          capFrom = el
        }
        // No audio track until the video has loaded: tick links it then.
        linkCopy()
        return true
      }
      catch {
        // A video from another site without CORS can't be listened to. Its
        // sound is left alone (diverting it would only have silenced it).
        available.value = false
        return false
      }
    }
    // In the pop-out's window: this window's audio graph cannot take its sound.
    if (el.ownerDocument !== document)
      return false
    if (sourceEl && sourceEl !== el) {
      // A different element would need its own source node; the app only ever
      // has one video element, so this should not happen.
      return false
    }

    try {
      const AC = (window as any).AudioContext ?? (window as any).webkitAudioContext
      const audioCtx: AudioContext = new AC()
      const source = audioCtx.createMediaElementSource(el)
      const node = audioCtx.createAnalyser()
      node.fftSize = 1024
      // Onsets *are* the transients, so no temporal smoothing: averaging
      // successive spectra flattens the very rises the detector looks for.
      node.smoothingTimeConstant = 0

      source.connect(node)
      // Straight through as well, so the video is still audible.
      source.connect(audioCtx.destination)

      ctx = audioCtx
      analyser = node
      sourceEl = el
      return true
    }
    catch {
      // Most likely the element was already routed, or the browser refused.
      available.value = false
      analyser = null
      ctx = null
      return false
    }
  }

  function reset() {
    detector.reset()
    grid.reset()
    loudness.reset()
    beatReady.value = false
    lastFrameMs = 0
    energy.value = 0
    confidence.value = 0
    prevSpectrum = null
    liveTempo.reset()
    periodMs = 0
    beatPeriodMs.value = 0
    bpm.value = 0
    locked.value = false
    onsetCount.value = 0
    hasSignal.value = false
  }

  function tick() {
    if (listeningTo.value === 'video' && capStream)
      linkCopy()
    const an = listeningTo.value === 'page' ? pageAnalyser : listeningTo.value === 'video' && ctx ? analyser : null
    if (!an) {
      raf = null
      return
    }

    if (!spectrum || spectrum.length !== an.frequencyBinCount)
      spectrum = new Float32Array(an.frequencyBinCount)
    const bins = spectrum
    an.getFloatFrequencyData(bins)
    // Silence reads as -Infinity; treat it as a floor so flux stays finite.
    for (let i = 0; i < bins.length; i++) {
      if (!Number.isFinite(bins[i]))
        bins[i] = -140
    }

    // High-resolution, monotonic, and advancing every frame.
    const tMs = performance.now()

    // Loudness: the mean level of the lower two thirds of the spectrum, where
    // kick, bass and vocals live; the top end is mostly hats and air.
    const upto = Math.floor(bins.length * 0.66)
    let sum = 0
    for (let i = 0; i < upto; i++)
      sum += bins[i]
    loudness.push(sum / (upto || 1), lastFrameMs ? (tMs - lastFrameMs) / 1000 : 0)
    lastFrameMs = tMs
    const analysed = analysedReading()
    if (tMs - lastPublishMs > 100) {
      lastPublishMs = tMs
      energy.value = analysed ? analysed.energy : loudness.energy
      confidence.value = analysed ? analysed.confidence : grid.confidence()
      const tapReading = tappedReading()
      if (tapReading) {
        bpm.value = Math.round(tapReading.bpm)
        beatPeriodMs.value = 60000 / tapReading.bpm
      }
      else if (analysed) {
        bpm.value = Math.round(analysed.bpm)
        beatPeriodMs.value = 60000 / analysed.bpm
      }
    }

    if (prevSpectrum) {
      const flux = spectralFlux(prevSpectrum, bins)
      // Silence sits at the floor across every bin.
      if (!hasSignal.value && bins.some(v => v > -139))
        hasSignal.value = true

      // The tempo, from the onset strength over the last few seconds
      // (src/lib/liveTempo.ts); the onsets only place the beat.
      if (liveTempo.push(flux, tMs) && liveTempo.bpm > 0) {
        grid.setPeriod(60000 / liveTempo.bpm)
        periodMs = grid.periodMs
        if (!analysed && !tapped.value) {
          beatPeriodMs.value = periodMs
          bpm.value = Math.round(periodToBpm(periodMs))
        }
        beatReady.value = grid.ready
      }

      if (detector.push(flux, tMs)) {
        onsetCount.value++
        grid.onset(tMs)
        beatReady.value = grid.ready
        if (listeningTo.value === 'page' && pageId !== null && pageHitListeners.size && !safety.panicked) {
          const hit: PageHit = { at: tMs, strength: Math.round(detector.strength * 100) / 100, page: pageId }
          for (const fn of pageHitListeners) {
            try {
              fn(hit)
            }
            catch (err) {
              console.error('[music] a page hit listener failed', err)
            }
          }
        }
      }
    }
    // bins is reused each frame, so keep a copy to diff against.
    if (!prevSpectrum || prevSpectrum.length !== bins.length)
      prevSpectrum = new Float32Array(bins.length)
    prevSpectrum.set(bins)

    // ── Steer the pulse onto the beat ────────────────────────────────────
    // Not while a page is heard only for a plugin's hits: Music isn't on then.
    const clock = listeningTo.value === 'page' && !listenedForMusic.value ? null : getPulseClock()
    const beat = getBeatGrid()
    if (beat && clock) {
      const target = beat.beats - Math.floor(beat.beats)
      const err = phaseError(clock.phase, target)
      const bend = Math.max(-MAX_BEND, Math.min(MAX_BEND, err * PHASE_GAIN))
      const rateHz = beat.bpm / 60
      setPulse(
        rateHz * (1 + bend),
        audio.pulseEnabled.value ? audio.pulseDepth.value : 0,
        0.2,
      )
      locked.value = Math.abs(err) < 0.06
    }
    else {
      locked.value = false
    }

    raf = requestFrame(tick)
  }

  function start(el: HTMLVideoElement) {
    if (!ensureGraph(el))
      return
    if (listeningTo.value === 'page')
      stopPage()
    if (listeningTo.value !== 'video')
      reset()
    listeningTo.value = 'video'
    void ctx?.resume()
    if (raf === null)
      raf = requestFrame(tick)
  }

  function stop() {
    if (raf !== null) {
      cancelFrame(raf)
      raf = null
    }
    stopPage()
    listeningTo.value = null
    reset()
  }

  /** Take a web view's sound and listen to it. Quietly does nothing where that cannot be done. */
  async function startPage(id: number) {
    if (pageId === id && pageStream?.getAudioTracks().some(t => t.readyState === 'live'))
      return
    stopPage()
    const seq = ++pageSeq
    const web = desktop?.web
    if (!web?.listen || !navigator.mediaDevices?.getDisplayMedia)
      return
    try {
      if (!await web.listen(id) || seq !== pageSeq)
        return
      // Plain `audio: true` gets voice-call processing (echo cancelling,
      // noise suppression, automatic gain) in mono: music came out sounding
      // like a bad stream. Asked for as it is, it comes in stereo, untouched.
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 },
      })
      // Only the sound is wanted; the picture is dropped straight away.
      stream.getVideoTracks().forEach(t => t.stop())
      if (seq !== pageSeq || !stream.getAudioTracks().length) {
        stream.getTracks().forEach(t => t.stop())
        return
      }
      const AC = (window as any).AudioContext ?? (window as any).webkitAudioContext
      // 'playback': a bigger buffer, so the page's sound never crackles.
      const audioCtx: AudioContext = new AC({ latencyHint: 'playback' })
      const node = audioCtx.createAnalyser()
      node.fftSize = 1024
      node.smoothingTimeConstant = 0
      const source = audioCtx.createMediaStreamSource(stream)
      source.connect(node)
      // Taking the sound took it off the speakers: put it back.
      const gain = audioCtx.createGain()
      gain.gain.value = pageVolume.value
      source.connect(gain).connect(audioCtx.destination)
      pageGain = gain
      pageCtx = audioCtx
      pageAnalyser = node
      pageStream = stream
      pageId = id
      // The page closing or navigating away ends the track.
      stream.getAudioTracks()[0].addEventListener('ended', () => {
        if (pageStream === stream)
          stop()
      })
      reset()
      listeningTo.value = 'page'
      heardPage.value = id
      if (raf === null)
        raf = requestFrame(tick)
    }
    catch {
      // Refused or unsupported: the tapped tempo still works.
    }
  }

  function stopPage() {
    pageSeq++
    pageStream?.getTracks().forEach(t => t.stop())
    void pageCtx?.close().catch(() => {})
    pageStream = null
    pageCtx = null
    pageAnalyser = null
    pageGain = null
    pageId = null
    heardPage.value = null
    if (listeningTo.value === 'page')
      listeningTo.value = null
  }

  // Re-learn the tempo when the track changes; a tapped one was for that track.
  watch(() => player.videoPath, () => {
    reset()
    clearTapTempo()
  })
  watch(() => player.videoUrl, (url) => {
    videoSrc = url ?? ''
    videoEl = null
  }, { immediate: true })

  // Choosing the Music motion source implies wanting the analysis; leaving it
  // to a separate switch elsewhere was how this came to look broken.
  watch(() => motion.source, (s) => {
    if (s === 'music')
      audio.musicDrive.value = true
  }, { immediate: true })

  watch(
    // Detection only needs the video playing. Steering the *pulse* still
    // requires the audio engine, but the motion source does not.
    () => audio.musicDrive.value && player.isPlaying && !audio.scriptDrive.value,
    (on) => {
      if (!on) {
        if (listeningTo.value === 'video')
          stop()
        return
      }
      const el = document.querySelector<HTMLVideoElement>('video[data-ph-main]') ?? document.querySelector('video')
      if (el)
        start(el)
    },
  )

  // No video playing and a web page making sound: listen to the page. A
  // video starting takes over again (the watcher above).
  // A page going quiet for a moment (a seek, the gap between tracks) keeps
  // what was learned of its beat; only a few seconds of silence let it go.
  // A plugin listening for hits in its own pages (music.pageHits) has those
  // pages heard too, with the generator on anything.
  const forMusic = () => audio.musicDrive.value && !audio.scriptDrive.value
  const forPlugin = (id: number | null) => {
    const owner = pageOwner(id)
    return !!owner && (pageHitWanted.value[owner] ?? 0) > 0
  }
  watch(forMusic, (on) => {
    listenedForMusic.value = on
  }, { immediate: true })
  let quietTimer: ReturnType<typeof setTimeout> | undefined
  watch(
    () => {
      const id = audiblePage.value
      return !player.isPlaying && (forMusic() || forPlugin(id)) ? id : null
    },
    (id) => {
      clearTimeout(quietTimer)
      if (id !== null) {
        void startPage(id)
      }
      else if (listeningTo.value === 'page') {
        // A video starting takes over at once; silence waits a little.
        if (player.isPlaying || !(forMusic() || forPlugin(pageId)))
          stopPage()
        else
          quietTimer = setTimeout(() => listeningTo.value === 'page' && stop(), PAGE_QUIET_MS)
      }
    },
    { immediate: true },
  )

  return { bpm, locked, available, beatPeriodMs, onsetCount, hasSignal, energy, confidence, start, stop, listeningToPage }
}
