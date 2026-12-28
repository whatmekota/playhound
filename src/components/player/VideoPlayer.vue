<script setup lang="ts">
import type { EffectScope } from 'vue'
import type { DesktopDisplay } from '~/lib/browserApi'
import type { PlayerAction } from '~/lib/hotkeys'
import type { VideoEntry } from '~/stores/libraryStore'
import { useElementSize, useLocalStorage } from '@vueuse/core'
import { computed, defineAsyncComponent, effectScope, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, watchEffect } from 'vue'
import ThanksAfterVideo from '~/components/thanks/ThanksAfterVideo.vue'
import UiButton from '~/components/ui/UiButton.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import UiSpinner from '~/components/ui/UiSpinner.vue'
import { playerChrome } from '~/composables/playerChrome'
import { useAutoDirector } from '~/composables/useAutoDirector'
import { useCompactLayout } from '~/composables/useCompactLayout'
import { useLoopSection } from '~/composables/useLoopSection'
import { expectsPicture, explainLoadedNoPicture } from '~/composables/useNoPicture'
import { MIN_OPACITY, usePopout } from '~/composables/usePopout'
import { useScriptAnalysis } from '~/composables/useScriptAnalysis'
import { sessionNotice, useSessionActions } from '~/composables/useSessionActions'
import { useSmoothPlayhead } from '~/composables/useSmoothPlayhead'
import { routesAudio } from '~/composables/useVideoBeat'
import { useVideoSound } from '~/composables/useVideoSound'
import { useVideoSync } from '~/composables/useVideoSync'
import { PhApp } from '~/lib/android/app'
import { isAndroidApp } from '~/lib/android/detect'
import { chapterAt, chaptersForScript, nextChapter, prevChapter } from '~/lib/chapters'
import { corsMedia } from '~/lib/corsMedia'
import { cancelFrame, requestFrame } from '~/lib/frames'
import { isTypingTarget, pressesButton } from '~/lib/hotkeys'
import { boostLabel } from '~/lib/loudness'
import { isAudioName } from '~/lib/mediaFiles'
import { KEYS } from '~/lib/persist'
import { containRect } from '~/lib/pictureRect'
import { playerBehaviour, seekLabel } from '~/lib/playerBehaviour'
import { requestStrip } from '~/lib/previews'
import { MAX_INTENSITY, MIN_INTENSITY } from '~/lib/scriptScale'
import { cueHtml, isSubtitleName } from '~/lib/subtitles'
import { ensureThumb, prefetchThumbs } from '~/lib/thumbs'
import { formatTime } from '~/lib/time'
import { setVideoSolo } from '~/lib/videoSolo'
import { vrFormat } from '~/lib/vrFormat'
import { vPictureFx } from '~/plugins/pictureFx'
import { useClipRunStore } from '~/stores/clipRunStore'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useQueueStore } from '~/stores/queueStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useSubtitleStore } from '~/stores/subtitleStore'
import { useUiStore } from '~/stores/uiStore'
import EdgeBadge from './EdgeBadge.vue'
import ExternalPlaybackCard from './ExternalPlaybackCard.vue'
import FunscriptTimeline from './FunscriptTimeline.vue'
import NowPlayingActions from './NowPlayingActions.vue'
import PhoneStrip from './PhoneStrip.vue'
import PictureSwitcher from './PictureSwitcher.vue'
import PlayerClock from './PlayerClock.vue'
import PlayPauseIcon from './PlayPauseIcon.vue'
import SubtitleText from './SubtitleText.vue'

const props = defineProps<{ mini?: boolean }>()

const emit = defineEmits<{ 'expand': [], 'close-mini': [] }>()

/**
 * The video, and everything drawn over it.
 *
 * It never unmounts: script sync and the device follow the <video> element,
 * so on other views the shell shrinks it to a corner (`mini`) instead.
 * Transport lives in the dock; over the video there is only what helps while
 * watching — the title, gesture feedback, the end-of-video card and, in
 * fullscreen, a control bar of its own (the dock is not there to use).
 *
 * Popped out, the whole element moves into the pop-out window (a Teleport
 * into that window's document) and draws a compact bar of its own there.
 */
// The VR view brings three.js with it: loaded when a VR video first shows, not with the app.
const SbsViewer = defineAsyncComponent(() => import('./SbsViewer.vue'))

const player = usePlayerStore()
const playback = usePlaybackStore()
const queue = useQueueStore()
const clipRun = useClipRunStore()
const scriptStore = useScriptStore()
const ui = useUiStore()
const safety = useSafetyStore()
const hotkeys = useHotkeyStore()
const director = useAutoDirector()
const { attach, start, stop, onSeeking, onSeeked } = useVideoSync()
const { checkLoop } = useLoopSection()
const control = useSessionControlStore()
const sessionActions = useSessionActions()
const knobModel = computed({
  get: () => control.intensityScale,
  set: (v: number) => control.setIntensityScale(v),
})

const rootEl = ref<HTMLDivElement | null>(null)
const videoEl = ref<HTMLVideoElement | null>(null)

const popout = usePopout()
/**
 * Popping out moves this element into the pop-out window, <video> and all.
 * Chromium reloads a media element that changes document, so the move is
 * carried: the device sync stops, and once the reloaded video knows its
 * length it is put back where it was, playing or not, and the sync starts
 * again. A moment's hitch, once, each way.
 *
 * The video used to stay in the main window and the pop-out painted its
 * frames, but a hardware-decoded video shown in another window starves its
 * decoder: frames dropped by the dozen and, with the windows on different
 * screens, playback stalled outright.
 *
 * Two kinds stay behind, parked in the main window (a move within one
 * document, which playback does not notice), with their frames painted in
 * the pop-out (see "Pop-out picture"): an HLS stream, which hls.js feeds
 * through a MediaSource a reload would lose, and a video the Music source
 * listens to in a browser that can't copy its sound out (no captureStream),
 * whose sound then runs through this window's audio graph. In Chromium (the
 * desktop app) it listens to a copy, and the video moves like any other.
 */
const rootTo = shallowRef<HTMLElement | null>(null)
const parked = ref(false)
const popped = computed(() => !!rootTo.value)
/** The video is between windows: its reload is not a real stop or restart. */
let carrying = false

watch(popout.target, async (el) => {
  if (player.videoKind === 'hls' || routesAudio(videoEl.value) || parked.value) {
    if (el) {
      parked.value = true
      await nextTick()
      if (popout.target.value === el)
        rootTo.value = el
    }
    else {
      rootTo.value = null
      await nextTick()
      if (!popout.target.value)
        parked.value = false
    }
    return
  }
  await carryVideo(() => (rootTo.value = el))
})

function once(el: EventTarget, type: string, ms: number) {
  return new Promise<boolean>((resolve) => {
    const ac = new AbortController()
    const timer = setTimeout(() => {
      ac.abort()
      resolve(false)
    }, ms)
    el.addEventListener(type, () => {
      clearTimeout(timer)
      ac.abort()
      resolve(true)
    }, { signal: ac.signal })
  })
}

/** Move the player (by `move`), then put the reloaded video back where it was. */
async function carryVideo(move: () => void) {
  const v = videoEl.value
  if (!v || v.readyState === 0) {
    move()
    return
  }
  const at = v.currentTime
  const playing = !v.paused
  const rate = v.playbackRate
  const since = performance.now()
  carrying = true
  if (playing)
    stop()
  move()
  await nextTick()
  try {
    // Not reloaded (a browser that keeps media across documents): nothing to do.
    if (videoEl.value !== v || (v.readyState > 0 && Math.abs(v.currentTime - at) < 0.5))
      return
    if (v.readyState === 0 && !(await once(v, 'loadedmetadata', 10000)))
      return
    applySpeed(v, rate)
    v.currentTime = Math.min(at + (playing ? (performance.now() - since) / 1000 * rate : 0), v.duration || at)
    if (playing)
      void v.play().catch(() => {})
    else
      v.pause()
    await once(v, 'seeked', 5000)
  }
  finally {
    carrying = false
    if (videoEl.value === v) {
      player.currentTime = v.currentTime
      player.isPlaying = !v.paused
      if (!v.paused)
        start()
    }
  }
}
const popOpacity = computed({
  get: () => popout.opacity.value,
  set: (v: number) => (popout.opacity.value = Math.max(MIN_OPACITY, Math.min(1, v))),
})

const hasVideo = computed(() => !!player.videoUrl)
/** The look-around VR view: never for an audio file, which has no picture to look around. */
const vrView = computed(() => player.sbs180 && !player.audioOnly)
/** The video plays in another app (a VR headset); only its clock is here. */
const isExternal = computed(() => player.videoKind === 'external')
/** A <video> of our own to show. */
const hasMedia = computed(() => hasVideo.value && !isExternal.value)
/** Fullscreen always gets the full chrome, even if it was entered from the mini player. */
const isMini = computed(() => !!props.mini && !player.isFullscreen && !popped.value)

function videoAspect() {
  const v = videoEl.value
  return v && v.videoWidth && v.videoHeight ? v.videoWidth / v.videoHeight : 16 / 9
}

function togglePopout() {
  void popout.toggle(videoAspect())
}
const heatmap = useLocalStorage(KEYS.timelineHeatmap.key, true)
/** The end-of-video card, while it counts down. */
const upNext = ref<{ entry: VideoEntry, directed: boolean, key: number, seconds: number } | null>(null)
/** In-player menu open in fullscreen or the pop-out (popovers cannot show there). */
const fsMenu = ref<'speed' | 'subs' | 'screens' | null>(null)
/** The screens the pop-out can fill, while its "Full screen on …" menu is open. */
const screens = shallowRef<DesktopDisplay[]>([])

/** The pop-out's full screen button: straight in with one screen, a choice with several. */
async function onPopFullScreen() {
  if (fsMenu.value === 'screens') {
    fsMenu.value = null
    return
  }
  const list = await popout.displays()
  if (list.length < 2) {
    void popout.setFullScreen(true)
    return
  }
  // The one it is on first: dragging it there and clicking is the usual way.
  screens.value = [...list].sort((a, b) => Number(b.current) - Number(a.current))
  fsMenu.value = 'screens'
}

function fullScreenOn(d: DesktopDisplay) {
  fsMenu.value = null
  void popout.setFullScreen(true, d.current ? undefined : d.id)
}

const title = computed(() => {
  if (playback.currentEntry)
    return playback.currentEntry.basename
  const name = player.videoPath?.split(/[\\/]/).pop() ?? ''
  return name.replace(/\.[^.]+$/, '')
})
const axes = computed(() => [...new Set(scriptStore.activeScripts.map(s => s.channel))])
// A running programme always has a next clip.
const canNext = computed(() => !!playback.takeover || queue.hasNext || director.enabled.value)

// ─── Media element ───────────────────────────────────────────────────────────
/** Waiting on data; the spinner only shows if it lasts, so quick seeks do not flash it. */
const stalled = ref(false)
const showSpinner = ref(false)
/** Reached the end with nothing to go on to. */
const ended = ref(false)
let spinnerTimer: ReturnType<typeof setTimeout> | undefined

/** The wait has gone on long enough to say so under the spinner. */
const slowLoad = ref(false)
const SLOW_LOAD_MS = 8000
let slowTimer: ReturnType<typeof setTimeout> | undefined

watch(() => stalled.value || playback.loading, (on) => {
  clearTimeout(spinnerTimer)
  clearTimeout(slowTimer)
  slowLoad.value = false
  if (on) {
    spinnerTimer = setTimeout(() => (showSpinner.value = true), 250)
    slowTimer = setTimeout(() => (slowLoad.value = true), SLOW_LOAD_MS)
  }
  else {
    showSpinner.value = false
  }
})

/**
 * The video stopped arriving: a stream that dropped, or one the network gave
 * up on. Said where the spinner would be, with a way to try again; it used
 * to just stop. Only the element's own network error or a fatal one from
 * hls.js sets it: a seek, a pause and the end of the file never do.
 */
const streamError = ref(false)
function clearStreamError() {
  streamError.value = false
}
watch(() => [player.videoUrl, playback.trackSeq], clearStreamError)

/** What "Try again" does for an HLS stream, while one is attached. */
let hlsRetry: (() => void) | null = null

async function retryStream() {
  const v = videoEl.value
  if (!v || carrying)
    return
  streamError.value = false
  if (hlsRetry) {
    stalled.value = true
    hlsRetry()
    play()
    return
  }
  // Through an ordinary pause, so the device stops and starts as it does for any other.
  const at = v.currentTime || player.currentTime
  v.pause()
  v.load()
  if (!(await once(v, 'loadedmetadata', 15000)) || videoEl.value !== v || carrying)
    return
  seek(at)
  play()
}

function onLoadedMetadata() {
  // With preload="metadata" a paused video may never reach canplay, so this
  // is the point a fresh load stops counting as stalled.
  stalled.value = false
  const el = videoEl.value
  if (el) {
    player.videoDuration = el.duration
    // No picture: an audio file, or a stream that turned out to be one. A
    // video file with none is a codec that can't be decoded here: the file
    // says which (useNoPicture), or that it holds sound only after all.
    const blank = !el.videoWidth && !el.videoHeight
    player.audioOnly = isAudioName(player.videoPath ?? '') || (blank && !expectsPicture())
    player.videoWidth = el.videoWidth
    player.videoHeight = el.videoHeight
    if (blank && !player.audioOnly)
      void explainLoadedNoPicture(false)
  }
  if (popped.value)
    popout.fit(videoAspect())
}

/** The title row's chip for a video with no picture: "No picture · HEVC", "Won't play · WMV". */
const noPictureChip = computed(() => {
  const n = player.noPicture
  return n ? [n.failed ? 'Won\'t play' : 'No picture', n.short].filter(Boolean).join(' · ') : ''
})

/** The file would not open, or its picture would not decode: say why, by its codec. */
function onMediaError() {
  stalled.value = false
  const el = videoEl.value
  const code = el?.error?.code
  // Not one left over from the video before, nor a load that was stopped.
  if (!el || !player.videoUrl || el.getAttribute('src') !== player.videoUrl)
    return
  // The data stopped coming (MEDIA_ERR_NETWORK): not while the video is between windows, which reloads it.
  if (code === 2 && !carrying)
    streamError.value = true
  if (code !== 3 && code !== 4)
    return
  void explainLoadedNoPicture(true)
}

function onTimeUpdate() {
  const v = videoEl.value
  if (!v || carrying)
    return
  player.currentTime = v.currentTime
  const seekTo = checkLoop(v.currentTime)
  if (seekTo !== null)
    v.currentTime = seekTo
  else
    armLoopJump(v)
}

/**
 * Repeat one: the <video> goes round by itself (its loop attribute), so its
 * end runs straight into its start. Waiting for "ended" to seek back and play
 * again paused everything for a moment at each turn: the devices were
 * stopped and sent home, the Handy told to stop and then play, vibration cut,
 * and the soft start eased the first second or two back in. The script
 * player carries the script round with it (useVideoSync). A programme or a
 * clip run decides what follows itself, through "ended", as before.
 */
const loopsItself = computed(() => queue.repeatMode === 'one' && !playback.takeover)

/**
 * The A–B loop's jump back, on time. timeupdate comes about four times a
 * second, so the video played on up to a quarter second past B before it;
 * in the loop's last moments a timer jumps at B itself (as clip runs cut).
 */
const LOOP_PRECISE_SEC = 0.3
let loopTimer: ReturnType<typeof setTimeout> | undefined
function armLoopJump(v: HTMLVideoElement) {
  clearTimeout(loopTimer)
  loopTimer = undefined
  const end = player.loopEnd
  if (!player.loopActive || end === null || v.paused || v.seeking)
    return
  const left = end - v.currentTime
  if (left <= 0 || left > LOOP_PRECISE_SEC)
    return
  loopTimer = setTimeout(() => {
    loopTimer = undefined
    const { loopStart, loopEnd } = player
    if (videoEl.value !== v || carrying || v.paused || v.seeking || !player.loopActive || loopStart === null || loopEnd === null)
      return
    // A timer may come a hair early; any earlier, the next timeupdate sees to it.
    if (loopEnd - v.currentTime < 0.05)
      v.currentTime = loopStart
  }, (left / Math.max(0.1, v.playbackRate)) * 1000)
}

function onPlay() {
  if (carrying)
    return
  player.isPlaying = true
  // Playing again (a replay, a seek back) overrides the countdown.
  clearUpNextTimers()
  upNext.value = null
  ended.value = false
  start()
}

function onPause() {
  clearTimeout(loopTimer)
  if (carrying)
    return
  player.isPlaying = false
  stop()
}

function onMediaEnded() {
  player.isPlaying = false
  stop()
  handleEnded()
}

// HLS streams (what yt-dlp gives for some sites) need hls.js: Chrome cannot
// play an .m3u8 by itself. Loaded only when one plays, so it costs nothing
// otherwise. Everything else still sets the <video>'s src as usual.
let hls: { destroy: () => void } | null = null
function dropHls() {
  hls?.destroy()
  hls = null
  hlsRetry = null
}
watch([videoEl, () => player.videoUrl, () => player.videoKind], async ([el, url, kind]) => {
  dropHls()
  if (!el || !url || kind !== 'hls')
    return
  const { default: Hls } = await import('hls.js')
  if (videoEl.value !== el || player.videoUrl !== url)
    return
  if (!Hls.isSupported()) {
    el.src = url
    return
  }
  const h = new Hls({ enableWorker: true })
  // hls.js retries by itself and reports what it could not get past as fatal.
  // A decoding one it can usually recover from, once; the rest is said, with Try again.
  let recovered = false
  let lastFatal = ''
  h.on(Hls.Events.ERROR, (_event, data) => {
    if (!data.fatal || hls !== h)
      return
    lastFatal = data.type
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered) {
      recovered = true
      h.recoverMediaError()
      return
    }
    stalled.value = false
    streamError.value = true
  })
  h.loadSource(url)
  h.attachMedia(el)
  hls = h
  hlsRetry = () => {
    if (lastFatal === Hls.ErrorTypes.MEDIA_ERROR)
      h.recoverMediaError()
    else
      h.startLoad()
  }
})
onBeforeUnmount(dropHls)

// ─── Playing in another app ──────────────────────────────────────────────────
// The device follows the other app's clock instead of a <video>: the same
// sync, attached to a clock that reads like one, started and stopped as the
// other app (or panic) plays and pauses.
let offExternal: (() => void) | null = null
watch(() => playback.external, (s, old) => {
  offExternal?.()
  offExternal = null
  if (old)
    stop()
  if (!s)
    return
  attach(s.media)
  offExternal = s.onEvent((e) => {
    if (e === 'play')
      start()
    else if (e === 'pause')
      stop()
    else
      onSeeked()
  })
  if (!s.media.paused)
    start()
})
onBeforeUnmount(() => offExternal?.())

/**
 * The speed on the element. The next video in the queue plays in the same
 * <video> (a new src), and every load puts playbackRate back to
 * defaultPlaybackRate: with only playbackRate set, the next video played at
 * 1× while the speed control still said otherwise.
 */
function applySpeed(el: HTMLVideoElement, s: number) {
  el.defaultPlaybackRate = s
  el.playbackRate = s
}

// Re-attach the sync whenever there is a new <video> element (one appears
// with the first video and again after nothing was loaded). Its volume is
// the sound's to set (useVideoSound): the volume itself, or all but nothing
// while a boosted or evened-out copy of the sound plays instead.
const sound = useVideoSound()
watch(videoEl, (el) => {
  sound.attach(el)
  if (!el)
    return
  stalled.value = true
  ended.value = false
  attach(el)
  el.muted = player.isMuted
  applySpeed(el, player.playbackSpeed)
})

watch(() => player.playbackSpeed, (s) => {
  if (videoEl.value)
    applySpeed(videoEl.value, s)
})
watch(() => player.isMuted, (m) => {
  if (videoEl.value)
    videoEl.value.muted = m
})

// ─── Controls (registered with the playback store) ──────────────────────────
function play() {
  // play() rejects when autoplay is refused or a newer load interrupts it;
  // either way the paused state already tells the story.
  videoEl.value?.play().catch(() => {})
}

function pause() {
  videoEl.value?.pause()
}

function togglePlay() {
  // Playing elsewhere: the other app's play button (the store passes it on).
  if (isExternal.value) {
    playback.togglePlay()
    return
  }
  const v = videoEl.value
  if (!v)
    return
  if (v.paused)
    play()
  else
    v.pause()
}

function seek(seconds: number) {
  const v = videoEl.value
  if (!v)
    return
  const d = player.videoDuration || v.duration || 0
  v.currentTime = Math.max(0, Math.min(d, seconds))
  player.currentTime = v.currentTime
  ended.value = false
}

function seekRelative(delta: number) {
  seek((videoEl.value?.currentTime ?? player.currentTime) + delta)
}

// Speed and volume are settings as much as element state, so they apply even
// with nothing loaded; the watchers above carry them to the element.
function setSpeed(speed: number) {
  player.playbackSpeed = Math.max(0.1, Math.min(10, speed))
}

function setVolume(vol: number) {
  player.volume = Math.max(0, Math.min(1, vol))
  if (vol > 0)
    player.isMuted = false
}

function toggleMute() {
  if (player.isMuted && player.volume === 0)
    player.volume = 0.5
  player.isMuted = !player.isMuted
}

/** The document the player is in: the main window's, or the pop-out's. */
function playerDoc() {
  return rootEl.value?.ownerDocument ?? document
}

/** The phone layout (Android app): touch first (onSurfaceClick, onPointerLeave), and fullscreen is the whole page. */
const compact = useCompactLayout()

// Fullscreen or popped out, the video is on its own: nothing else in the main
// window repaints every frame meanwhile, or some GPUs' decoders stall (see
// lib/videoSolo). Phone fullscreen is the whole page, so not there.
watchEffect(() => setVideoSolo(popped.value || (player.isFullscreen && !compact.value)))
onBeforeUnmount(() => setVideoSolo(false))

/**
 * Popped out, full screen is the pop-out window's (usePopout): it fills its
 * own screen while the main window stays usable on another.
 */
function toggleFullscreen() {
  if (popped.value) {
    void popout.setFullScreen(!popout.fullScreen.value)
    return
  }
  if (isAndroidApp) {
    setAppFullscreen(!player.isFullscreen)
    return
  }
  const doc = playerDoc()
  if (doc.fullscreenElement)
    void doc.exitFullscreen().catch(() => {})
  // On a phone the whole page goes fullscreen, so the phone's own player bar,
  // its sheets and the emulator come along (the shell lays itself out for it).
  else if (compact.value && !popped.value)
    void document.documentElement.requestFullscreen().catch(() => {})
  else
    void rootEl.value?.requestFullscreen().catch(() => {})
}

/** Fullscreen on or off, as a plugin asks (player.setFullscreen). Popped out, the pop-out keeps its own. */
async function setFullscreen(on: boolean): Promise<boolean> {
  if (popped.value || player.isFullscreen === on)
    return player.isFullscreen === on
  if (isAndroidApp) {
    setAppFullscreen(on)
    return true
  }
  // The view it was called with may still be on its way in: moving the player about would end fullscreen.
  await nextTick()
  await new Promise(resolve => requestAnimationFrame(resolve))
  try {
    if (!on)
      await document.exitFullscreen()
    else
      await (compact.value ? document.documentElement : rootEl.value)?.requestFullscreen()
    return !!document.fullscreenElement === on
  }
  catch {
    return false
  }
}

/**
 * The Android app's fullscreen. Capacitor turns the WebView's own down, so
 * the page lays itself out for it (player.isFullscreen) and the app hides
 * Android's bars, turns a wide video sideways and takes Back to leave it.
 */
function setAppFullscreen(on: boolean) {
  if (on === player.isFullscreen)
    return
  player.isFullscreen = on
  if (!on)
    fsMenu.value = null
  const v = videoEl.value
  const landscape = !!v && v.videoWidth > v.videoHeight * 1.1 && !vrView.value
  void PhApp.setFullscreen({ on, landscape }).catch(() => {})
  poke()
}
if (isAndroidApp) {
  const back = PhApp.addListener('fullscreenBack', () => setAppFullscreen(false))
  onBeforeUnmount(() => void back.then(h => h.remove()).catch(() => {}))
}

function onFullscreenChange() {
  if (popped.value || isAndroidApp)
    return
  const fs = playerDoc().fullscreenElement
  player.isFullscreen = !!rootEl.value && (fs === rootEl.value || (compact.value && fs === document.documentElement))
  if (!player.isFullscreen)
    fsMenu.value = null
  poke()
}

// The panic cover is outside this element, so it would be invisible over a
// fullscreen video. Leave fullscreen first. (The pop-out sees to its own.)
watch(() => safety.panicked, (p) => {
  if (p && document.fullscreenElement)
    void document.exitFullscreen().catch(() => {})
  if (p && isAndroidApp)
    setAppFullscreen(false)
})

// Popped out, the pop-out window's full screen is the player's. A window
// that closes takes its full screen with it.
watch([popped, popout.fullScreen], ([on, fs]) => {
  const was = player.isFullscreen
  player.isFullscreen = on ? fs : !!rootEl.value && document.fullscreenElement === rootEl.value
  if (was !== player.isFullscreen)
    fsMenu.value = null
  poke()
})

// ─── Chrome visibility ───────────────────────────────────────────────────────
/**
 * The pointer resting on the controls keeps them up a while longer, not for
 * good: a mouse left at the bottom of the screen used to hold the fullscreen
 * bar there for the whole video.
 */
const OVER_IDLE_MS = 8000
const awake = ref(true)
const overChrome = ref(false)
const lingering = ref(true)
/** H put the controls away: they stay away until the mouse moves or H again. */
const hiddenByKey = ref(false)
let idleTimer: ReturnType<typeof setTimeout> | undefined
let lingerTimer: ReturnType<typeof setTimeout> | undefined

function poke() {
  hiddenByKey.value = false
  awake.value = true
  lingering.value = true
  clearTimeout(idleTimer)
  clearTimeout(lingerTimer)
  // How long they stay is the viewer's (Player controls → Behaviour); 0 keeps them up.
  const hideAfter = playerBehaviour.value.hideAfterMs
  if (hideAfter > 0) {
    idleTimer = setTimeout(() => (awake.value = false), hideAfter)
    lingerTimer = setTimeout(() => (lingering.value = false), Math.max(OVER_IDLE_MS, hideAfter))
  }
}

function onPointerLeave(e: PointerEvent) {
  overChrome.value = false
  // A finger "leaves" every time it lifts: on a phone the bars fade on their timer.
  if (compact.value && e.pointerType === 'touch')
    return
  // Popped out, the drag strip along the top is the window's frame: the
  // pointer "leaves" onto it. Let the bars fade on their own instead.
  if (popped.value)
    return
  clearTimeout(idleTimer)
  awake.value = false
}

/** A menu over the title (add to playlist, more) or a dialog from one is open. */
const menusBusy = ref(false)
/** The phone's "what to show" list is open. */
const pictureBusy = ref(false)

/** Shown on their own: just moved, resting on them, or paused. H overrules these. */
const chromeWanted = computed(() =>
  !hiddenByKey.value && (awake.value || (overChrome.value && lingering.value) || !player.isPlaying))
const chromeVisible = computed(() =>
  hasVideo.value && !isMini.value
  && (chromeWanted.value || fsMenu.value !== null || !!upNext.value || menusBusy.value || pictureBusy.value))
/** The pop-out's own bars, outside fullscreen. They show with no video too, to close it by. */
const popChrome = computed(() => popped.value && !player.isFullscreen
  && (chromeWanted.value || !hasVideo.value || fsMenu.value !== null))
const hideCursor = computed(() => hasVideo.value && !isMini.value && player.isPlaying && !chromeVisible.value)

/** H: the controls over the video go away now, or come back. */
function toggleChromeByKey() {
  if (chromeVisible.value || popChrome.value) {
    clearTimeout(idleTimer)
    clearTimeout(lingerTimer)
    awake.value = false
    lingering.value = false
    hiddenByKey.value = true
  }
  else {
    poke()
  }
}
// Shared with the phone layout's player bar, which fades with these bars when held sideways.
watchEffect(() => (playerChrome.shown = chromeVisible.value))
playerChrome.poke = poke

// ─── Feedback: play/pause flash, seek ripple, OSD ────────────────────────────
const flash = ref<{ playing: boolean, key: number } | null>(null)
let flashTimer: ReturnType<typeof setTimeout> | undefined
let flashSeq = 0

function togglePlayWithFlash() {
  const v = videoEl.value
  if (!v)
    return
  const willPlay = v.paused
  togglePlay()
  if (isMini.value)
    return
  flash.value = { playing: willPlay, key: ++flashSeq }
  clearTimeout(flashTimer)
  flashTimer = setTimeout(() => (flash.value = null), 650)
}

const ripple = ref<{ side: 'left' | 'right', amount: number, key: number } | null>(null)
let rippleTimer: ReturnType<typeof setTimeout> | undefined
let rippleSeq = 0
let lastSkip = { side: '' as '' | 'left' | 'right', at: 0 }

function skip(side: 'left' | 'right') {
  const by = playerBehaviour.value.doubleTap
  seekRelative(side === 'left' ? -by : by)
  const prev = ripple.value
  ripple.value = { side, amount: prev?.side === side ? prev.amount + by : by, key: ++rippleSeq }
  clearTimeout(rippleTimer)
  rippleTimer = setTimeout(() => (ripple.value = null), 800)
  lastSkip = { side, at: performance.now() }
}

const osd = ref<{ icon: string, text: string, sub?: string, level?: number, kind?: string, key: number } | null>(null)
let osdTimer: ReturnType<typeof setTimeout> | undefined
let osdSeq = 0

/**
 * `kind`: the same kind again while one shows (a drag, a held key, the wheel)
 * changes it in place. A new key each time replayed its pop-in on every step,
 * and the notice flickered for as long as the change went on.
 */
function showOsd(icon: string, text: string, extra: { sub?: string, level?: number, kind?: string } = {}) {
  if (isMini.value || !hasVideo.value)
    return
  const same = !!extra.kind && osd.value?.kind === extra.kind
  osd.value = { icon, text, ...extra, key: same ? osd.value!.key : ++osdSeq }
  clearTimeout(osdTimer)
  osdTimer = setTimeout(() => (osd.value = null), 900)
}

const volumeIcon = computed(() => {
  if (player.isMuted || player.volume === 0)
    return 'i-carbon-volume-mute'
  return player.volume < 0.5 ? 'i-carbon-volume-down' : 'i-carbon-volume-up'
})

// Volume and speed can change from the dock, a hotkey or the remote; the OSD
// answers all of them the same way.
watch(() => [player.volume, player.isMuted] as const, ([v, muted]) => {
  const off = muted || v === 0
  showOsd(
    off ? 'i-carbon-volume-mute-filled' : v < 0.5 ? 'i-carbon-volume-down-filled' : 'i-carbon-volume-up-filled',
    off ? 'Muted' : `${Math.round(v * 100)}%`,
    { level: off ? 0 : v, kind: 'volume', sub: !off && sound.boosted.value ? `boost ${boostLabel(sound.boost.value)}` : undefined },
  )
})
// The boost changed for this video (not a new video bringing its own).
watch(() => [sound.boost.value, player.videoPath] as const, ([b, path], [, before]) => {
  if (path === before && player.videoUrl)
    showOsd('i-carbon-audio-console', b > 1 ? boostLabel(b) : 'Off', { sub: 'Boost', kind: 'boost' })
})
watch(() => player.playbackSpeed, s => showOsd('i-carbon-meter', `${Number(s.toFixed(2))}×`, { sub: 'Speed', kind: 'speed' }))

/** The icons that carry their number; other amounts get a plain one beside the text. */
const SEEK_ICON: Record<number, [string, string]> = {
  5: ['i-carbon-rewind-5', 'i-carbon-forward-5'],
  10: ['i-carbon-rewind-10', 'i-carbon-forward-10'],
  30: ['i-carbon-rewind-30', 'i-carbon-forward-30'],
}
function seekWithOsd(delta: number) {
  seekRelative(delta)
  showOsd(
    SEEK_ICON[Math.abs(delta)]?.[delta < 0 ? 0 : 1] ?? (delta < 0 ? 'i-carbon-skip-back' : 'i-carbon-skip-forward'),
    seekLabel(delta),
    { sub: formatTime(videoEl.value?.currentTime ?? player.currentTime, '0:00'), kind: 'seek' },
  )
}

// ─── Wheel: volume ───────────────────────────────────────────────────────────
let wheelAcc = 0

/**
 * The wheel over the picture sets the volume, 5% a notch. Not in the mini
 * player (it sits over a list you scroll), not in the VR view (the wheel
 * zooms there), and not over anything of the player's own that scrolls.
 */
function onWheel(e: WheelEvent) {
  if (isMini.value || vrView.value || !hasVideo.value || !e.deltaY)
    return
  if ((e.target as Element | null)?.closest?.('aside, input, .scroll-y'))
    return
  e.preventDefault()
  const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY
  let notches: number
  if (Math.abs(dy) >= 50) {
    // A mouse wheel: one step per click, however far the system scrolls.
    notches = Math.sign(dy)
    wheelAcc = 0
  }
  else {
    // A touchpad sends many small deltas; add them up.
    wheelAcc += dy
    notches = Math.trunc(wheelAcc / 100)
    wheelAcc -= notches * 100
  }
  if (notches)
    setVolume(Math.round(Math.max(0, Math.min(1, player.volume - notches * 0.05)) * 100) / 100)
}

// ─── Clicks on the video ─────────────────────────────────────────────────────
/** A second click inside this window makes it a double-click. */
const DOUBLE_MS = 280
/** Further clicks on the same edge within this window keep skipping. */
const CHAIN_MS = 700
let pendingToggle: ReturnType<typeof setTimeout> | null = null

function zoneOf(clientX: number): 'left' | 'centre' | 'right' {
  const r = rootEl.value?.getBoundingClientRect()
  if (!r || !r.width)
    return 'centre'
  const f = (clientX - r.left) / r.width
  return f < 1 / 3 ? 'left' : f > 2 / 3 ? 'right' : 'centre'
}

/**
 * Single click plays/pauses, but only once it is clear no second click is
 * coming; otherwise a double-click to seek would also pause.
 */
function onSurfaceClick(e: MouseEvent) {
  if (isMini.value) {
    emit('expand')
    return
  }
  // On a phone the first tap on a bare picture brings the controls back;
  // only a tap with them up plays or pauses, the way phone players work.
  if (compact.value && !chromeVisible.value && !pendingToggle) {
    poke()
    // A second tap straight after still makes a double tap (skip, fullscreen).
    pendingToggle = setTimeout(() => (pendingToggle = null), DOUBLE_MS)
    return
  }
  poke()
  const zone = zoneOf(e.clientX)
  if (zone !== 'centre' && lastSkip.side === zone && performance.now() - lastSkip.at < CHAIN_MS) {
    skip(zone)
    return
  }
  if (pendingToggle) {
    clearTimeout(pendingToggle)
    pendingToggle = null
    if (zone === 'centre')
      toggleFullscreen()
    else
      skip(zone)
    return
  }
  pendingToggle = setTimeout(() => {
    pendingToggle = null
    togglePlayWithFlash()
  }, DOUBLE_MS)
}

// The 180° viewer drags to look around and reports clicks itself, without
// coordinates, so it gets play/pause and fullscreen but no edge seeking.
function onSbsClick() {
  if (isMini.value) {
    emit('expand')
    return
  }
  if (pendingToggle)
    clearTimeout(pendingToggle)
  pendingToggle = setTimeout(() => {
    pendingToggle = null
    togglePlayWithFlash()
  }, DOUBLE_MS)
}

function onSbsDblClick() {
  if (pendingToggle)
    clearTimeout(pendingToggle)
  pendingToggle = null
  if (!isMini.value)
    toggleFullscreen()
}

// ─── Chapters ────────────────────────────────────────────────────────────────
const { analysis, source } = useScriptAnalysis()
const chapters = computed(() => chaptersForScript(source.value, player.videoDuration, analysis.value?.peaks, playback.scriptMetadata))
const currentChapter = computed(() =>
  chapters.value.length > 1 ? chapterAt(chapters.value, player.currentTime * 1000) : null)

function skipChapter(dir: -1 | 1) {
  if (chapters.value.length < 2) {
    showOsd('i-carbon-list', 'No chapters', { sub: hasVideo.value && !source.value ? 'No script' : undefined })
    return
  }
  const ms = (videoEl.value?.currentTime ?? player.currentTime) * 1000
  const c = dir > 0 ? nextChapter(chapters.value, ms) : prevChapter(chapters.value, ms)
  if (!c) {
    if (dir > 0)
      showOsd('i-carbon-skip-forward-outline', 'Last chapter')
    else
      showOsd('i-carbon-skip-back-outline', 'First chapter')
    return
  }
  seek(c.start / 1000)
  showOsd(dir > 0 ? 'i-carbon-skip-forward-outline' : 'i-carbon-skip-back-outline', c.name, {
    sub: `${c.index + 1} of ${chapters.value.length} · ${formatTime(c.start / 1000, '0:00')}`,
  })
}

// Session controls (knob nudges, peak jumps) report here while the player
// is what is on screen; elsewhere they toast. Not the intensity while the
// phone strip shows its level: it says so already, where the finger is.
watch(sessionNotice, (n) => {
  if (n && !(n.kind === 'intensity' && playerChrome.levelShown))
    showOsd(n.icon, n.text, { sub: n.sub, level: n.level, kind: n.kind })
})

// ─── Subtitles ───────────────────────────────────────────────────────────────
// The tracks are real <track> elements on the <video>, but kept 'hidden': the
// browser times the cues and this draws them. Its own drawing takes the style
// settings, and shows where the video's own rendering would not reach: the
// pop-out (a canvas copy of the picture) and the VR view (the <video> itself
// is invisible there).
const subs = useSubtitleStore()
const cueText = ref('')
let cueTrack: TextTrack | null = null

function readCues() {
  const list = cueTrack?.activeCues
  cueText.value = list ? Array.from(list, c => (c as VTTCue).text).join('\n') : ''
}

function syncTracks() {
  cueTrack?.removeEventListener('cuechange', readCues)
  cueTrack = null
  const v = videoEl.value
  if (v) {
    for (const el of Array.from(v.querySelectorAll('track'))) {
      const on = el.dataset.sub === subs.activeId
      el.track.mode = on ? 'hidden' : 'disabled'
      if (on)
        cueTrack = el.track
    }
  }
  cueTrack?.addEventListener('cuechange', readCues)
  readCues()
}
watch([videoEl, () => subs.tracks, () => subs.activeId], syncTracks, { flush: 'post' })

const subHtml = computed(() => (cueText.value ? cueHtml(cueText.value) : ''))
const subMenu = computed(() => [{ id: null as string | null, label: 'Off' }, ...subs.tracks])
/** Clear of whichever control bar is drawn over the bottom of the picture. */
const subLift = computed(() => {
  if (player.isFullscreen)
    return chromeVisible.value ? (compact.value ? 80 : 116) : 0
  return popChrome.value && hasVideo.value ? 64 : 0
})

/**
 * How much of the picture the player's own bars cover right now, top and
 * bottom, as CSS variables on the root: plugins' overlays (inside it) keep
 * clear with `bottom: var(--ph-controls-bottom)`, and sit over the picture
 * itself with the --ph-picture-* ones. See docs/plugins.md.
 */
const { width: areaW, height: areaH } = useElementSize(rootEl)
/**
 * How far the subtitles move up for the bar: only what it takes to clear it.
 * They already sit 5% of the picture and the viewer's own raise above the
 * bottom, which on a big screen is most of the bar's height, so there they
 * hardly move; they used to jump the bar's whole height on every move of the mouse.
 */
const subtitleLift = computed(() => {
  const bar = subLift.value
  if (!bar)
    return 0
  const already = areaH.value * (0.05 + subs.prefs.raise / 100)
  return Math.max(0, Math.round(bar - already))
})
/**
 * Where the picture sits in the player (object-contain), for plugins: a
 * portrait video is pillarboxed, so an overlay that belongs over the picture
 * reads this rather than the player's whole box. The look-around VR view
 * fills the player.
 */
watchEffect(() => {
  const W = areaW.value
  const H = areaH.value
  const vw = player.videoWidth
  const vh = player.videoHeight
  if (!W || !H || !vw || !vh || player.audioOnly || player.videoKind === 'external') {
    player.pictureRect = null
    return
  }
  if (vrView.value) {
    player.pictureRect = { x: 0, y: 0, width: W, height: H, areaWidth: W, areaHeight: H }
    return
  }
  player.pictureRect = containRect(W, H, vw, vh)
})
/**
 * The title row's height, kept while it is hidden: the audio stage starts
 * under it in a phone's portrait player, where there is room to spare.
 */
const headerRow = ref<HTMLElement | null>(null)
const { height: headerRowH } = useElementSize(headerRow, undefined, { box: 'border-box' })
const headerHeight = ref(0)
watch(headerRowH, (h) => {
  if (h)
    headerHeight.value = Math.ceil(h)
})
const controlsInset = computed(() => {
  const r = player.pictureRect
  return {
    '--ph-header-height': `${headerHeight.value}px`,
    '--ph-controls-top': `${chromeVisible.value && !popped.value ? 64 : 0}px`,
    '--ph-controls-bottom': `${subLift.value}px`,
    '--ph-picture-left': `${r ? r.x : 0}px`,
    '--ph-picture-top': `${r ? r.y : 0}px`,
    '--ph-picture-width': r ? `${r.width}px` : '100%',
    '--ph-picture-height': r ? `${r.height}px` : '100%',
  }
})

/** V: on and off. Shift + V: off, then each track in turn. */
function subtitleKey(cycle: boolean) {
  const ok = cycle ? subs.cycle() : subs.toggle()
  if (!ok)
    showOsd('i-carbon-closed-caption', 'No subtitles')
  else if (subs.active)
    showOsd('i-carbon-closed-caption-filled', subs.active.label, { sub: 'Subtitles' })
  else
    showOsd('i-carbon-closed-caption', 'Subtitles off')
}

/** Fullscreen and pop-out buttons: a menu for several tracks, else a toggle. */
function onSubsButton() {
  if (subs.tracks.length > 1 && player.isFullscreen)
    fsMenu.value = fsMenu.value === 'subs' ? null : 'subs'
  else if (subs.tracks.length > 1)
    subtitleKey(true)
  else
    subtitleKey(false)
}

// The pop-out is a window of its own: the shell's drop target is not in it.
function onPopDragOver(e: DragEvent) {
  if (popped.value && Array.from(e.dataTransfer?.types ?? []).includes('Files'))
    e.preventDefault()
}
function onPopDrop(e: DragEvent) {
  if (!popped.value)
    return
  e.preventDefault()
  const files = Array.from(e.dataTransfer?.files ?? []).filter(f => isSubtitleName(f.name))
  for (const f of files)
    void subs.addFile(f, player.videoPath)
}

onBeforeUnmount(() => cueTrack?.removeEventListener('cuechange', readCues))

// ─── Scrub previews ──────────────────────────────────────────────────────────
// The playing video's strip is built first, but not straight away: the
// strip decodes on a second <video>, and the first seconds of playback
// deserve the decoder to themselves.
const STRIP_DELAY_MS = 4000
let releaseStrip: (() => void) | null = null
let stripTimer: ReturnType<typeof setTimeout> | undefined
watch(() => playback.currentEntry, (entry) => {
  clearTimeout(stripTimer)
  releaseStrip?.()
  releaseStrip = null
  if (entry)
    stripTimer = setTimeout(() => (releaseStrip = requestStrip(entry, 'now')), STRIP_DELAY_MS)
}, { immediate: true })

// ─── Keyboard ────────────────────────────────────────────────────────────────
/**
 * The player's keys: lib/hotkeys' `owner: 'player'` actions, on the keys the
 * user set (hotkeyStore). The shell has the rest; the script editor, while it
 * is open, takes its own keys before either sees them.
 */
function seekStepOf(action: PlayerAction): number | undefined {
  const { seekStep, seekStepFar } = playerBehaviour.value
  const steps: Partial<Record<PlayerAction, number>> = { 'seek-back': -seekStep, 'seek-forward': seekStep, 'seek-back-far': -seekStepFar, 'seek-forward-far': seekStepFar }
  return steps[action]
}
function onKeyDown(e: KeyboardEvent) {
  if (isTypingTarget(e.target))
    return
  // A dialog is up, or the screen is covered: it owns the keyboard.
  if (ui.paletteOpen || ui.settingsOpen || ui.shortcutsOpen || safety.panicked)
    return
  if (!hasVideo.value)
    return
  const action = hotkeys.match(e, 'player') as PlayerAction | null
  // A button reached with Tab keeps Space; one that merely kept focus
  // after a mouse click should not swallow play/pause.
  if (!action || pressesButton(e))
    return
  const step = seekStepOf(action)
  if (isExternal.value) {
    // Playing elsewhere: play, pause and seek go to the other app.
    if (action === 'play-pause') {
      e.preventDefault()
      playback.togglePlay()
    }
    else if (step) {
      e.preventDefault()
      playback.seekRelative(step)
    }
    return
  }

  switch (action) {
    case 'play-pause':
      e.preventDefault()
      togglePlayWithFlash()
      break
    case 'seek-back':
    case 'seek-forward':
    case 'seek-back-far':
    case 'seek-forward-far':
      e.preventDefault()
      seekWithOsd(step!)
      if (player.isFullscreen)
        poke()
      break
    case 'volume-up':
      e.preventDefault()
      setVolume(Math.round((player.volume + 0.05) * 100) / 100)
      break
    case 'volume-down':
      e.preventDefault()
      setVolume(Math.round((player.volume - 0.05) * 100) / 100)
      break
    case 'mute':
      toggleMute()
      break
    case 'fullscreen':
      e.preventDefault()
      toggleFullscreen()
      break
    case 'popout':
      e.preventDefault()
      togglePopout()
      break
    case 'hide-controls':
      if (isMini.value)
        return
      e.preventDefault()
      toggleChromeByKey()
      break
    case 'faster':
      e.preventDefault()
      setSpeed(Math.min(4, Math.round((player.playbackSpeed + 0.25) * 100) / 100))
      break
    case 'slower':
      e.preventDefault()
      setSpeed(Math.max(0.25, Math.round((player.playbackSpeed - 0.25) * 100) / 100))
      break
    case 'speed-reset':
      e.preventDefault()
      setSpeed(1)
      break
    case 'subtitles':
    case 'subtitle-track':
      e.preventDefault()
      subtitleKey(action === 'subtitle-track')
      break
    case 'chapter-prev':
    case 'chapter-next':
      e.preventDefault()
      skipChapter(action === 'chapter-prev' ? -1 : 1)
      if (player.isFullscreen)
        poke()
      break
  }
}

// ─── End of video: "Up next" ─────────────────────────────────────────────────
/**
 * Seconds the "Up next" card waits before playing on; 0 skips the card and
 * plays the next video straight away. Settings → Playback, or the card's own
 * "always skip" link.
 */
const upNextDelay = useLocalStorage<number>(KEYS.upNextDelay.key, 5)
const upNextThumb = ref<string | null>(null)
const upNextLeft = ref(5)
let upNextTimer: ReturnType<typeof setTimeout> | undefined
let upNextTick: ReturnType<typeof setInterval> | undefined
let upNextSeq = 0

/**
 * What would play next. The director chooses by script shape when it is on,
 * and picks at random from a shortlist, so the choice is made once here and
 * then played exactly, rather than asking again on commit.
 */
function resolveUpNext(): { entry: VideoEntry, directed: boolean } | null {
  if (director.enabled.value) {
    const pick = director.pickNext(player.videoPath ?? undefined)
    if (pick)
      return { entry: pick, directed: true }
  }
  const entry = queue.peekNext()
  return entry ? { entry, directed: false } : null
}

async function loadThumb(entry: VideoEntry) {
  // Failure just leaves the placeholder.
  await ensureThumb(entry).catch(() => {})
  return entry.thumbnailUrl
}

function handleEnded() {
  // A running programme decides what comes next; the card would offer the
  // queue's idea instead and stall the reel for five seconds.
  if (playback.takeover) {
    void playback.onEnded()
    return
  }
  // Repeat-one and "nothing follows" are the store's call; only a real next
  // video earns the card.
  const choice = queue.repeatMode === 'one' ? null : resolveUpNext()
  if (!choice) {
    ended.value = queue.repeatMode !== 'one'
    void playback.onEnded()
    return
  }
  const delayMs = Math.max(0, upNextDelay.value) * 1000
  if (delayMs === 0) {
    // Instant: no card, straight on — exactly what "Play now" would do.
    if (choice.directed)
      void playback.play(choice.entry)
    else
      void playback.next()
    return
  }
  // The ring runs for the wait this countdown started with, whatever the setting becomes meanwhile.
  upNext.value = { ...choice, key: ++upNextSeq, seconds: delayMs / 1000 }
  upNextThumb.value = choice.entry.thumbnailUrl
  void loadThumb(choice.entry).then((url) => {
    if (upNext.value?.entry === choice.entry)
      upNextThumb.value = url
  })
  const deadline = Date.now() + delayMs
  upNextLeft.value = Math.ceil(delayMs / 1000)
  clearInterval(upNextTick)
  upNextTick = setInterval(() => (upNextLeft.value = Math.max(0, Math.ceil((deadline - Date.now()) / 1000))), 200)
  clearTimeout(upNextTimer)
  upNextTimer = setTimeout(commitUpNext, delayMs)
}

function clearUpNextTimers() {
  clearTimeout(upNextTimer)
  clearInterval(upNextTick)
}

function commitUpNext() {
  const choice = upNext.value
  clearUpNextTimers()
  upNext.value = null
  if (!choice)
    return
  if (choice.directed)
    void playback.play(choice.entry)
  else
    void playback.next()
}

function cancelUpNext() {
  if (!upNext.value)
    return
  clearUpNextTimers()
  upNext.value = null
  ended.value = true
}

function replay() {
  ended.value = false
  seek(0)
  play()
}

watch(() => playback.trackSeq, () => {
  clearUpNextTimers()
  upNext.value = null
  ended.value = false
})

/** Ring circumference for r = 21. */
const RING = 2 * Math.PI * 21

// ─── Fullscreen extras ───────────────────────────────────────────────────────
const sheetOpen = useLocalStorage(KEYS.fsUpNext.key, false)
const FS_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]

const upcoming = computed(() => queue.upcoming.slice(0, 60))
watch([sheetOpen, () => player.isFullscreen, upcoming], ([open, fs]) => {
  if (open && fs)
    prefetchThumbs(upcoming.value.slice(0, 24).map(q => q.entry))
})

/** Sound over 100%: said beside the volume in fullscreen and the pop-out, where the dock's Sound button isn't. */
const boostTip = computed(() => `Boosted to ${boostLabel(sound.boost.value)} for this video. Change it with the Sound button in the bottom bar.`)
const volumeModel = computed({
  get: () => (player.isMuted ? 0 : player.volume),
  set: (v: number) => setVolume(v),
})

// ─── Mini progress line ──────────────────────────────────────────────────────
// Followed only while the mini player is there to show it: on the player
// view, in fullscreen and popped out there is no line, and nothing runs for it.
const miniBar = ref<HTMLElement | null>(null)
let miniBarScope: EffectScope | null = null
watch(miniBar, (el) => {
  miniBarScope?.stop()
  miniBarScope = null
  if (!el)
    return
  miniBarScope = effectScope(true)
  miniBarScope.run(() => {
    const { redraw } = useSmoothPlayhead((t) => {
      const d = player.videoDuration
      el.style.setProperty('--p', String(d > 0 ? Math.min(1, t / d) : 0))
    }, true)
    redraw()
  })
})
onBeforeUnmount(() => miniBarScope?.stop())

function closeMini() {
  // The shell's contract predates the camelCase rule.
  // eslint-disable-next-line vue/custom-event-name-casing
  emit('close-mini')
}

// ─── Lifecycle ───────────────────────────────────────────────────────────────
onMounted(() => {
  playback.bindPlayer({ play, pause, togglePlay, seek, seekRelative, setSpeed, setVolume, toggleMute, toggleFullscreen, setFullscreen, togglePopout, frame, video: () => videoEl.value })
  window.addEventListener('keydown', onKeyDown)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  poke()
})

/** The picture showing now, as a small JPEG (for plugins that want a look). */
function frame(maxWidth: number, quality: number): string | null {
  const v = videoEl.value
  if (!v || !v.videoWidth || v.readyState < 2)
    return null
  const scale = Math.min(1, maxWidth / v.videoWidth)
  const c = document.createElement('canvas')
  c.width = Math.round(v.videoWidth * scale)
  c.height = Math.round(v.videoHeight * scale)
  const g = c.getContext('2d')
  if (!g)
    return null
  try {
    g.drawImage(v, 0, 0, c.width, c.height)
    return c.toDataURL('image/jpeg', quality)
  }
  catch {
    // A cross-origin stream taints the canvas: no picture to give.
    return null
  }
}

// ─── Pop-out picture ─────────────────────────────────────────────────────────
// The parked video's frames, drawn into the pop-out whenever either window
// paints. Paused, nothing changes and nothing is drawn.
const mirrorEl = ref<HTMLCanvasElement | null>(null)
let mirrorCtx: CanvasRenderingContext2D | null = null
let mirrorFrame: number | null = null
let mirrorAt = -1

function drawMirror() {
  mirrorFrame = requestFrame(drawMirror)
  const c = mirrorEl.value
  const v = videoEl.value
  if (!c || !mirrorCtx || !v || v.readyState < 2 || !v.videoWidth)
    return
  // No bigger than the window shows it: copying a whole 8K frame into a
  // 480-pixel pop-out is most of the cost for nothing.
  const dpr = c.ownerDocument.defaultView?.devicePixelRatio ?? 1
  const scale = Math.min(1, Math.min(c.clientWidth * dpr / v.videoWidth, c.clientHeight * dpr / v.videoHeight) || 1)
  const w = Math.max(1, Math.round(v.videoWidth * scale))
  const h = Math.max(1, Math.round(v.videoHeight * scale))
  if (c.width !== w || c.height !== h) {
    c.width = w
    c.height = h
    mirrorAt = -1
  }
  if (v.currentTime === mirrorAt && !v.seeking)
    return
  mirrorAt = v.currentTime
  mirrorCtx.drawImage(v, 0, 0, c.width, c.height)
}

watch(mirrorEl, (c) => {
  cancelFrame(mirrorFrame)
  mirrorFrame = null
  mirrorAt = -1
  mirrorCtx = c?.getContext('2d', { alpha: false }) ?? null
  if (c)
    drawMirror()
})

/** A seek lands after the frame is decoded; draw that one too. */
function onVideoSeeked() {
  mirrorAt = -1
  onSeeked()
}

onBeforeUnmount(() => {
  cancelFrame(mirrorFrame)
  playback.bindPlayer(null)
  window.removeEventListener('keydown', onKeyDown)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  for (const t of [idleTimer, lingerTimer, flashTimer, rippleTimer, osdTimer, spinnerTimer, slowTimer, pendingToggle ?? undefined])
    clearTimeout(t)
  clearUpNextTimers()
  clearTimeout(stripTimer)
  clearTimeout(loopTimer)
  releaseStrip?.()
  stop()
})

defineExpose({ play, pause, togglePlay, seek, seekRelative, setSpeed, setVolume, toggleMute, toggleFullscreen, togglePopout })
</script>

<template>
  <Teleport :to="rootTo" :disabled="!popped">
    <div
      ref="rootEl"
      class="ph-solo-keep group/vp bg-black h-full w-full select-none relative overflow-hidden"
      :class="hideCursor ? 'cursor-none' : ''"
      :data-ph-controls="chromeVisible || popChrome ? 'shown' : 'hidden'"
      :style="controlsInset"
      @pointermove="poke"
      @pointerleave="onPointerLeave"
      @wheel="onWheel"
      @dragover="onPopDragOver"
      @drop="onPopDrop"
    >
      <Teleport :to="popout.parking" :disabled="!parked">
        <video
          v-if="hasMedia"
          ref="videoEl"
          v-picture-fx
          class="h-full w-full inset-0 absolute object-contain"
          :class="vrView ? 'invisible' : ''"
          :src="player.videoKind === 'hls' ? undefined : player.videoUrl ?? undefined"
          :crossorigin="corsMedia(player.videoUrl) ? 'anonymous' : undefined"
          data-ph-main
          :muted="player.isMuted"
          :loop="loopsItself"
          preload="metadata"
          playsinline
          @loadstart="stalled = true"
          @loadedmetadata="onLoadedMetadata"
          @timeupdate="onTimeUpdate"
          @play="onPlay"
          @pause="onPause"
          @ended="onMediaEnded"
          @seeking="onSeeking"
          @seeked="onVideoSeeked"
          @waiting="stalled = true"
          @canplay="stalled = false"
          @playing="stalled = false; clearStreamError()"
          @error="onMediaError"
        >
          <track
            v-for="t in subs.tracks"
            :key="t.id"
            kind="subtitles"
            :src="t.url"
            :srclang="t.lang ?? undefined"
            :label="t.label"
            :data-sub="t.id"
            @load="readCues"
          >
        </video>
      </Teleport>
      <!-- Popped out with the video parked behind (an HLS stream), the picture.
         Not in the VR view, which draws from the video itself. -->
      <canvas
        v-if="parked && popped && hasMedia && !vrView"
        ref="mirrorEl"
        v-picture-fx
        class="h-full w-full inset-0 absolute object-contain"
      />

      <!-- Playing in another app: what and where, instead of a picture. -->
      <ExternalPlaybackCard v-if="isExternal" :mini="isMini" />

      <!-- 180° viewer over the (hidden but live) video -->
      <div v-if="vrView && hasMedia" v-picture-fx class="inset-0 absolute z-[1]">
        <SbsViewer
          :video-el="videoEl"
          :format="vrFormat(player.vrFormat)"
          :eye="player.vrEye"
          :layout="player.vrLayout"
          class="h-full w-full relative"
          @click="onSbsClick"
          @dblclick="onSbsDblClick"
        />
      </div>

      <!-- Gesture surface: click, double-click edges and centre -->
      <div
        v-if="hasMedia && !vrView"
        class="inset-0 absolute z-[1]"
        :class="isMini ? 'cursor-pointer' : ''"
        @click="onSurfaceClick"
      />

      <!-- Layers the shell draws over the picture (hypno). Inside the player's
         root so they come along into fullscreen. -->
      <div class="pointer-events-none inset-0 absolute z-[2]">
        <slot name="overlay" />
      </div>

      <!-- Subtitles: over the picture and the hypno layer, under the controls. -->
      <SubtitleText v-if="hasVideo && subHtml" :html="subHtml" :prefs="subs.prefs" :lift="subtitleLift" class="z-[3]" />

      <!-- Buffering -->
      <Transition name="t-fade">
        <!-- Also while a video is being opened with none loaded yet (a stream waiting on its address). -->
        <div v-if="showSpinner && !streamError && (hasVideo || playback.loading)" class="text-white/85 flex flex-col gap-3 pointer-events-none items-center inset-0 justify-center absolute z-[5]">
          <!-- No backdrop blur: over a stalled video on some GPUs it kept the video from recovering. -->
          <div class="rounded-full bg-black/60 center" :class="isMini ? 'h-10 w-10' : 'h-16 w-16'">
            <UiSpinner :size="isMini ? 18 : 28" />
          </div>
          <p v-if="slowLoad && !isMini" class="text-[12.5px] text-white/85 px-3 py-1 rounded-full bg-black/60" role="status">
            Still loading…
          </p>
        </div>
      </Transition>

      <!-- The stream stopped: say so, and offer another go -->
      <Transition name="t-fade">
        <div v-if="streamError && hasVideo" class="center pointer-events-none inset-0 absolute z-[25]" role="alert">
          <UiIconButton
            v-if="isMini"
            icon="i-carbon-restart" label="The video stopped loading — try again" variant="glass" size="md"
            class="pointer-events-auto !bg-black/60" @click.stop="retryStream"
          />
          <div v-else class="text-white px-5 py-4 text-center rounded-[var(--radius-lg)] bg-black/75 flex flex-col gap-2.5 max-w-[320px] pointer-events-auto ring-1 ring-white/12 items-center">
            <span class="i-carbon-cloud-offline text-[24px] text-white/70" />
            <p class="text-[14px] font-semibold">
              The video stopped loading
            </p>
            <p class="text-[12px] text-white/65 leading-snug">
              The connection dropped. Try again to carry on from here.
            </p>
            <UiButton variant="primary" size="sm" icon="i-carbon-restart" @click="retryStream">
              Try again
            </UiButton>
          </div>
        </div>
      </Transition>

      <!-- ═══ Mini player ═══════════════════════════════════════════════════ -->
      <template v-if="isMini && hasVideo">
        <div class="pointer-events-none inset-0 absolute z-20">
          <!-- Behind the title only: the picture itself stays as it is. -->
          <div
            class="vp-scrim-top h-16 transition-opacity inset-x-0 top-0 absolute duration-200 group-hover/vp:opacity-100"
            :class="player.isPlaying ? 'opacity-0' : 'opacity-100'"
          />
          <div
            class="px-2 pt-2 flex gap-1 transition-opacity items-start inset-x-0 top-0 absolute duration-200 group-hover/vp:opacity-100"
            :class="player.isPlaying ? 'opacity-0' : 'opacity-100'"
          >
            <p class="text-[12px] text-white font-medium pl-1 pt-1 flex-1 min-w-0 truncate drop-shadow">
              {{ title }}
            </p>
            <UiIconButton
              icon="i-carbon-popup" label="Pop out" :kbd="hotkeys.tip('popout')" variant="glass" size="xs" tip="bottom"
              class="pointer-events-auto" @click.stop="togglePopout"
            />
            <UiIconButton
              icon="i-carbon-maximize" label="Back to the player" variant="glass" size="xs" tip="bottom"
              class="pointer-events-auto" @click.stop="emit('expand')"
            />
            <UiIconButton
              icon="i-carbon-close" label="Close mini player" variant="glass" size="xs" tip="bottom"
              class="pointer-events-auto" @click.stop="closeMini"
            />
          </div>
          <button
            type="button"
            class="text-[18px] text-white rounded-full bg-black/60 center h-11 w-11 pointer-events-auto pressable transition-opacity left-1/2 top-1/2 absolute duration-200 hover:bg-black/75 group-hover/vp:opacity-100 -translate-x-1/2 -translate-y-1/2"
            :class="player.isPlaying ? 'opacity-0' : 'opacity-100'"
            :aria-label="player.isPlaying ? 'Pause' : 'Play'"
            @click.stop="togglePlay()"
          >
            <PlayPauseIcon :playing="player.isPlaying" />
          </button>
          <div class="bg-white/20 h-[3px] transition-[height] inset-x-0 bottom-0 absolute duration-150 group-hover/vp:h-1">
            <div ref="miniBar" class="mini-fill bg-accent h-full origin-left" />
          </div>
        </div>
      </template>

      <!-- ═══ Full player ═══════════════════════════════════════════════════ -->
      <template v-else-if="hasVideo">
        <!-- Top: what this is -->
        <Transition name="t-fade">
          <div
            v-if="chromeVisible && !popped"
            class="vp-shadow vp-scrim-top pb-8 pointer-events-none inset-x-0 top-0 absolute z-20"
          >
            <div ref="headerRow" class="px-5 pt-4 flex gap-3 items-start">
              <Transition name="vp-title" mode="out-in">
                <div :key="playback.trackSeq" class="flex-1 min-w-0">
                  <h2 class="text-[16px] text-white tracking-[-0.01em] font-semibold truncate drop-shadow">
                    {{ title }}
                  </h2>
                  <div class="text-[11.5px] text-white/65 mt-1.5 flex flex-wrap gap-1.5 items-center">
                    <span v-if="player.audioOnly" class="vp-chip">
                      <span class="i-carbon-music text-[10px] opacity-70" />
                      Audio
                    </span>
                    <span v-else-if="player.noPicture" class="vp-chip">
                      <span class="i-carbon-video-off text-[10px] opacity-70" />
                      {{ noPictureChip }}
                    </span>
                    <span v-if="playback.loading" class="vp-chip text-white/60">
                      <span class="keep-motion i-carbon-renew text-[11px] animate-spin" />
                      Reading script…
                    </span>
                    <template v-else-if="axes.length">
                      <span v-for="a in axes" :key="a" class="vp-chip font-mono">{{ a }}</span>
                      <span v-if="playback.currentEntry?.scriptType === 'merged'" class="vp-chip">merged</span>
                    </template>
                    <span v-else class="vp-chip text-white/55">No script</span>
                    <span v-if="player.playbackSpeed !== 1" class="vp-chip vp-chip-accent font-mono">{{ Number(player.playbackSpeed.toFixed(2)) }}×</span>
                    <span v-if="player.loopActive" class="vp-chip vp-chip-accent font-mono">A–B</span>
                    <Transition name="t-fade" mode="out-in">
                      <span v-if="currentChapter" :key="currentChapter.index" class="vp-chip">
                        <span class="i-carbon-bookmark text-[10px] opacity-70" />
                        {{ currentChapter.name }}
                        <span class="text-white/50 num">{{ currentChapter.index + 1 }}/{{ chapters.length }}</span>
                      </span>
                    </Transition>
                    <span v-if="clipRun.active" class="vp-chip vp-chip-accent" :class="clipRun.aside ? 'opacity-60' : ''">
                      <span class="i-carbon-cut text-[10px]" />
                      <span class="num">Clip {{ clipRun.position.at }}/{{ clipRun.position.of }}</span>
                    </span>
                    <span v-else-if="queue.sourceLabel && queue.length > 1" class="ml-1 truncate">
                      {{ queue.sourceLabel }} · {{ queue.pos + 1 }} of {{ queue.length }}
                    </span>
                  </div>
                </div>
              </Transition>
              <!-- What to show: the video, or the slideshow, wall, hypno or cover in its
                   place (kept per video); an audio file's choice is kept for every track. -->
              <PictureSwitcher v-if="hasMedia" v-model:busy="pictureBusy" />
              <UiIconButton
                v-if="playback.canStar"
                :icon="playback.starred ? 'i-carbon-star-filled' : 'i-carbon-star'"
                :label="playback.starred ? 'Unstar' : 'Star'"
                :kbd="hotkeys.tip('star')"
                variant="glass"
                size="md"
                tip="bottom"
                class="pointer-events-auto"
                :class="playback.starred ? '!text-warn' : ''"
                @click="playback.toggleStar()"
              />
              <!-- Menus open over <body>, which fullscreen does not show. -->
              <NowPlayingActions v-if="!player.isFullscreen" v-model:busy="menusBusy" :entry="playback.currentEntry" />
              <!-- The Android WebView has no window to pop out into. -->
              <UiIconButton
                v-if="!isAndroidApp"
                icon="i-carbon-popup"
                label="Pop out — a small window that stays on top"
                :kbd="hotkeys.tip('popout')"
                variant="glass"
                size="md"
                tip="bottom"
                class="pointer-events-auto"
                @click="togglePopout"
              />
            </div>
          </div>
        </Transition>

        <!-- Play / pause flash. It and the notice below come and go over the playing
             picture, so no frosted glass: a blur there is worked out again on every video frame. -->
        <div v-if="flash" :key="flash.key" class="center pointer-events-none inset-0 absolute z-10">
          <div class="vp-flash text-[30px] text-white rounded-full bg-black/60 center h-[72px] w-[72px]">
            <span :class="flash.playing ? 'i-carbon-play-filled-alt' : 'i-carbon-pause-filled'" />
          </div>
        </div>

        <!-- Double-click seek ripple -->
        <Transition name="t-fade">
          <div
            v-if="ripple"
            class="text-white flex flex-col gap-1 w-[36%] pointer-events-none items-center inset-y-0 justify-center absolute z-10"
            :class="ripple.side === 'left' ? 'left-0 vp-ripple-l' : 'right-0 vp-ripple-r'"
          >
            <div :key="ripple.key" class="vp-chevrons text-[18px] flex" :class="ripple.side === 'left' ? 'flex-row-reverse' : ''">
              <span v-for="i in 3" :key="i" :class="ripple.side === 'left' ? 'i-carbon-caret-left' : 'i-carbon-caret-right'" :style="{ animationDelay: `${(i - 1) * 90}ms` }" />
            </div>
            <span class="text-[13px] font-semibold num">{{ ripple.amount }} seconds</span>
          </div>
        </Transition>

        <!-- OSD: volume, speed, seek -->
        <Transition name="t-fade">
          <div v-if="osd" class="flex pointer-events-none inset-x-0 top-[16%] justify-center absolute z-30">
            <div :key="osd.key" class="vp-osd text-white px-4 rounded-full bg-black/70 flex gap-2.5 h-11 shadow-[var(--shadow-lg)] items-center">
              <span :class="osd.icon" class="text-[18px]" />
              <span class="text-[15px] font-semibold num">{{ osd.text }}</span>
              <span v-if="osd.sub" class="text-[12px] text-white/60 num">{{ osd.sub }}</span>
              <span v-if="osd.level !== undefined" class="rounded-full bg-white/25 h-1 w-24 overflow-hidden">
                <span class="rounded-full bg-white h-full block transition-[width] duration-150" :style="{ width: `${osd.level * 100}%` }" />
              </span>
            </div>
          </div>
        </Transition>

        <!-- A running edge: countdown and "I'm OK", clear of the title -->
        <div
          class="vp-edge pointer-events-auto right-4 absolute z-30"
          :class="chromeVisible ? 'top-[68px]' : 'top-4'"
        >
          <EdgeBadge variant="overlay" />
        </div>

        <!-- Phone: the quick buttons the viewer put over the side of the video -->
        <PhoneStrip v-if="compact && !popped" :shown="chromeVisible" />

        <!-- Ended, nothing next: offer a replay -->
        <Transition name="t-pop">
          <button
            v-if="ended && !upNext && !showSpinner"
            type="button"
            class="text-[26px] text-white rounded-full bg-black/60 center h-16 w-16 pressable left-1/2 top-1/2 absolute z-20 hover:bg-black/75 -translate-x-1/2 -translate-y-1/2"
            aria-label="Replay"
            @click="replay"
          >
            <span class="i-carbon-restart" />
          </button>
        </Transition>
        <!-- Ended, nothing next: now and then, a word for whoever made the script (never while playing) -->
        <div v-if="ended && !upNext && !showSpinner" class="mt-12 flex w-full pointer-events-none left-1/2 top-1/2 justify-center absolute z-20 -translate-x-1/2">
          <ThanksAfterVideo :key="playback.trackSeq" />
        </div>

        <!-- Fullscreen: control bar -->
        <Transition name="vp-bar">
          <div
            v-if="player.isFullscreen && chromeVisible && !compact"
            class="vp-fsbar px-5 pb-4 pt-16 pointer-events-none inset-x-0 bottom-0 absolute z-30 from-black/85 to-transparent via-black/45 bg-gradient-to-t"
            @pointerenter="overChrome = true"
            @pointerleave="overChrome = false"
          >
            <!-- Only the controls hold the bar up: the fade above them lets the pointer through to the video -->
            <FunscriptTimeline variant="overlay" :heatmap="heatmap" class="h-10 pointer-events-auto" />
            <div class="text-white pt-2.5 flex gap-1 pointer-events-auto items-center">
              <UiIconButton icon="i-carbon-skip-back-filled" label="Previous" :kbd="hotkeys.tip('prev')" variant="glass" size="md" :disabled="!hasVideo" @click="playback.prev()" />
              <button
                type="button"
                class="text-[20px] text-black rounded-full bg-white center h-10 w-10 shadow-[var(--shadow-md)] pressable hover:bg-white/90"
                :aria-label="player.isPlaying ? 'Pause' : 'Play'"
                @click="togglePlay()"
              >
                <PlayPauseIcon :playing="player.isPlaying" />
              </button>
              <UiIconButton icon="i-carbon-skip-forward-filled" label="Next" :kbd="hotkeys.tip('next')" variant="glass" size="md" :disabled="!canNext" @click="playback.next()" />

              <div class="ml-2 flex gap-1.5 items-center">
                <UiIconButton :icon="volumeIcon" :label="player.isMuted ? 'Unmute' : 'Mute'" :kbd="hotkeys.tip('mute')" variant="glass" size="md" @click="toggleMute()" />
                <UiSlider v-model="volumeModel" variant="glass" class="vp-fold-4 w-24" hide-value />
                <span v-if="sound.boosted.value" v-tip="boostTip" class="vp-boost">{{ boostLabel(sound.boost.value) }}</span>
              </div>

              <!-- Session: the dock is not there to use in fullscreen -->
              <div class="ml-2 flex gap-1.5 items-center">
                <UiIconButton
                  v-if="control.settings.enabled"
                  icon="i-carbon-temperature-hot"
                  label="Edge — back everything off"
                  :kbd="hotkeys.tip('edge')"
                  variant="glass"
                  size="md"
                  :active="control.phase !== 'idle'"
                  @click="sessionActions.edge('ui')"
                />
                <span class="i-carbon-meter-alt text-[15px] text-white/70" aria-hidden="true" />
                <UiSlider v-model="knobModel" variant="glass" class="vp-fold-2 w-20" :min="MIN_INTENSITY" :max="MAX_INTENSITY" :step="0.05" :reset="1" hide-value />
                <span class="text-[12px] text-white/75 num w-9">{{ Math.round(control.intensityScale * 100) }}%</span>
              </div>

              <span class="text-[12.5px] text-white/85 num ml-2">
                <PlayerClock part="elapsed" /> <span class="text-white/45">/ <PlayerClock part="end" class="hover:text-white/80" /></span>
              </span>

              <div v-if="chapters.length > 1" class="vp-fold-5 ml-3 flex gap-0.5 min-w-0 items-center">
                <UiIconButton icon="i-carbon-skip-back-outline" label="Previous chapter" :kbd="hotkeys.tip('chapter-prev')" variant="glass" size="sm" @click="skipChapter(-1)" />
                <span class="vp-fold-1 text-[12px] text-white/75 px-1 max-w-40 truncate">{{ currentChapter?.name }}</span>
                <UiIconButton icon="i-carbon-skip-forward-outline" label="Next chapter" :kbd="hotkeys.tip('chapter-next')" variant="glass" size="sm" @click="skipChapter(1)" />
                <UiIconButton icon="i-carbon-fire" label="Next peak" :kbd="hotkeys.tip('next-peak')" variant="glass" size="sm" @click="sessionActions.nextPeak()" />
                <UiIconButton icon="i-carbon-flag-filled" label="Finish — the most intense part" :kbd="hotkeys.tip('finish')" variant="glass" size="sm" @click="sessionActions.finish()" />
              </div>

              <div class="flex-1" />

              <UiIconButton class="vp-fold-3" icon="i-carbon-shuffle" :label="queue.shuffle ? 'Shuffle on' : 'Shuffle off'" :kbd="hotkeys.tip('shuffle')" variant="glass" size="md" :active="queue.shuffle" @click="playback.toggleShuffle()" />
              <UiIconButton
                :icon="queue.repeatMode === 'one' ? 'i-carbon-repeat-one' : 'i-carbon-repeat'"
                :label="queue.repeatMode === 'off' ? 'Repeat off' : queue.repeatMode === 'all' ? 'Repeat all' : 'Repeat one'"
                :kbd="hotkeys.tip('repeat')" variant="glass" size="md" class="vp-fold-3" :active="queue.repeatMode !== 'off'" @click="playback.cycleRepeat()"
              />
              <UiIconButton class="vp-fold-3" icon="i-carbon-chart-histogram" label="Speed heatmap on the timeline" variant="glass" size="md" :active="heatmap" @click="heatmap = !heatmap" />

              <!-- Subtitles, with the same in-player menu as speed below. -->
              <div v-if="subs.tracks.length" class="relative">
                <UiIconButton
                  :icon="subs.activeId ? 'i-carbon-closed-caption-filled' : 'i-carbon-closed-caption'"
                  :label="subs.active ? `Subtitles: ${subs.active.label}` : 'Subtitles off'"
                  :kbd="hotkeys.tip('subtitles')"
                  variant="glass"
                  size="md"
                  :active="!!subs.activeId || fsMenu === 'subs'"
                  @click="onSubsButton"
                />
                <Transition name="t-pop">
                  <div
                    v-if="fsMenu === 'subs'"
                    class="mb-2 p-1 rounded-[var(--radius-md)] bg-black/75 flex flex-col min-w-40 ring-1 ring-white/12 bottom-full right-0 absolute backdrop-blur-xl"
                  >
                    <button
                      v-for="t in subMenu"
                      :key="t.id ?? 'off'"
                      type="button"
                      class="text-[12.5px] px-3 text-left rounded-[var(--radius-sm)] flex gap-3 h-7 items-center justify-between"
                      :class="subs.activeId === t.id ? 'text-onvideo-accent bg-white/8' : 'text-white/85 hover:bg-white/12'"
                      @click="subs.select(t.id); fsMenu = null"
                    >
                      <span class="max-w-56 truncate">{{ t.label }}</span>
                      <span v-if="subs.activeId === t.id" class="i-carbon-checkmark text-[12px]" />
                    </button>
                  </div>
                </Transition>
              </div>

              <!-- Speed. Popovers teleport to <body>, which is not shown in
                 fullscreen, so this menu lives inside the player. -->
              <div class="relative">
                <button
                  type="button"
                  class="text-[12.5px] font-medium num px-2.5 rounded-[var(--radius-md)] h-8 pressable"
                  :class="fsMenu === 'speed' || player.playbackSpeed !== 1 ? 'text-onvideo bg-white/22' : 'text-white/85 hover:text-white hover:bg-white/14'"
                  aria-label="Playback speed"
                  @click="fsMenu = fsMenu === 'speed' ? null : 'speed'"
                >
                  {{ Number(player.playbackSpeed.toFixed(2)) }}×
                </button>
                <Transition name="t-pop">
                  <div
                    v-if="fsMenu === 'speed'"
                    class="mb-2 p-1 rounded-[var(--radius-md)] bg-black/75 flex flex-col min-w-24 ring-1 ring-white/12 bottom-full right-0 absolute backdrop-blur-xl"
                  >
                    <button
                      v-for="s in FS_SPEEDS"
                      :key="s"
                      type="button"
                      class="text-[12.5px] num px-3 text-left rounded-[var(--radius-sm)] flex h-7 items-center justify-between"
                      :class="player.playbackSpeed === s ? 'text-onvideo-accent bg-white/8' : 'text-white/85 hover:bg-white/12'"
                      @click="setSpeed(s); fsMenu = null"
                    >
                      {{ s }}×
                      <span v-if="player.playbackSpeed === s" class="i-carbon-checkmark text-[12px]" />
                    </button>
                  </div>
                </Transition>
              </div>

              <UiIconButton
                icon="i-carbon-list-boxes"
                :label="sheetOpen ? 'Hide up next' : 'Up next'"
                variant="glass"
                size="md"
                :active="sheetOpen"
                @click="sheetOpen = !sheetOpen"
              >
                <span
                  v-if="queue.upcoming.length"
                  class="text-[9.5px] text-accent-contrast leading-[14px] font-semibold num px-1 rounded-full bg-accent h-3.5 min-w-3.5 right-0 top-0 absolute"
                >{{ queue.upcoming.length > 99 ? '99+' : queue.upcoming.length }}</span>
              </UiIconButton>
              <UiIconButton icon="i-carbon-minimize" label="Exit fullscreen" :kbd="hotkeys.tip('fullscreen')" variant="glass" size="md" @click="toggleFullscreen()" />
            </div>
          </div>
        </Transition>

        <!-- Click-away for the fullscreen speed menu -->
        <div v-if="fsMenu" class="inset-0 absolute z-[25]" @click="fsMenu = null" />

        <!-- Fullscreen: up next sheet -->
        <Transition name="t-slide-right">
          <aside
            v-if="player.isFullscreen && sheetOpen && chromeVisible && !compact"
            class="text-white rounded-[var(--radius-lg)] bg-black/65 flex flex-col w-80 ring-1 ring-white/10 shadow-[var(--shadow-lg)] bottom-[124px] right-4 top-4 absolute z-30 overflow-hidden backdrop-blur-xl"
            @pointerenter="overChrome = true"
            @pointerleave="overChrome = false"
          >
            <header class="pl-4 pr-2 border-b border-white/10 flex shrink-0 gap-2 h-12 items-center">
              <div class="flex-1 min-w-0">
                <p class="text-[13px] font-semibold">
                  Up next
                </p>
                <p class="text-[11px] text-white/50 truncate">
                  {{ queue.sourceLabel || 'Queue' }} · {{ queue.upcoming.length }} to go
                </p>
              </div>
              <UiIconButton icon="i-carbon-close" label="Close" variant="glass" size="sm" tip="left" @click="sheetOpen = false" />
            </header>
            <div v-if="upcoming.length" class="p-1.5 scroll-y flex-1">
              <button
                v-for="(q, i) in upcoming"
                :key="q.uid"
                type="button"
                class="group p-1.5 text-left rounded-[var(--radius-md)] flex gap-2.5 w-full transition-colors items-center hover:bg-white/10"
                @click="playback.jumpTo(q.uid)"
              >
                <div class="rounded-[var(--radius-sm)] bg-white/8 shrink-0 h-9 w-16 relative overflow-hidden">
                  <img v-if="q.entry.thumbnailUrl" :src="q.entry.thumbnailUrl" alt="" class="h-full w-full object-cover">
                  <span v-else :class="q.entry.kind === 'audio' ? 'i-carbon-music' : 'i-carbon-video'" class="text-[14px] text-white/30 left-1/2 top-1/2 absolute -translate-x-1/2 -translate-y-1/2" />
                  <span class="text-[16px] bg-black/50 opacity-0 center transition-opacity inset-0 absolute group-hover:opacity-100">
                    <span class="i-carbon-play-filled-alt" />
                  </span>
                </div>
                <div class="flex-1 min-w-0">
                  <p class="text-[12.5px] text-white/90 leading-snug line-clamp-2">
                    {{ q.entry.basename }}
                  </p>
                  <p class="text-[10.5px] text-white/45 mt-0.5 flex gap-1.5 items-center">
                    <span class="num">{{ i + 1 }}</span>
                    <span v-if="q.entry.hasScript" class="text-onvideo-accent">{{ q.entry.scriptCount > 1 ? `${q.entry.scriptCount} axes` : 'script' }}</span>
                    <span v-if="q.manual">queued</span>
                  </p>
                </div>
              </button>
            </div>
            <div v-else class="px-6 text-center flex flex-1 flex-col gap-2 items-center justify-center">
              <span class="i-carbon-list-boxes text-[26px] text-white/30" />
              <p class="text-[13px] text-white/80 font-medium">
                Nothing queued
              </p>
              <p class="text-[12px] text-white/50">
                Play from the library or a playlist and the rest lines up here.
              </p>
            </div>
          </aside>
        </Transition>
      </template>

      <!-- ═══ Popped out: the pop-out window's own bars ═══════════════════════ -->
      <template v-if="popped && !player.isFullscreen">
        <!-- The desktop pop-out has no frame: this strip along the top moves it. -->
        <div v-if="popout.kind === 'desktop'" class="pop-drag h-7 inset-x-0 top-0 absolute z-[35]" />
        <Transition name="t-fade">
          <div
            v-if="popChrome"
            class="pb-6 pl-3 pr-1.5 pt-1.5 flex gap-1 pointer-events-none items-center inset-x-0 top-0 absolute z-[36] from-black/75 to-transparent bg-gradient-to-b"
          >
            <p class="text-[12px] text-white font-medium flex-1 min-w-0 truncate drop-shadow">
              {{ hasVideo ? title : 'Nothing playing' }}
            </p>
            <div
              v-if="popout.kind === 'desktop'"
              v-tip="{ text: 'Opacity', placement: 'bottom' }"
              class="pop-nodrag mr-1 flex shrink-0 gap-1.5 pointer-events-auto items-center"
              @pointerenter="overChrome = true"
              @pointerleave="overChrome = false"
            >
              <span class="i-carbon-opacity text-[13px] text-white/75" aria-hidden="true" />
              <UiSlider v-model="popOpacity" variant="glass" class="w-16" :min="MIN_OPACITY" :max="1" :step="0.05" :reset="1" hide-value />
            </div>
            <UiIconButton
              v-if="popout.kind === 'desktop'"
              icon="i-carbon-touch-1"
              :label="popout.shortcut.value ? `Let clicks through to the window underneath — ${popout.shortcut.value} takes them back` : 'Let clicks through to the window underneath — switch it off in playhound'"
              variant="glass"
              size="xs"
              tip="bottom"
              class="pop-nodrag pointer-events-auto"
              @click="popout.clickThrough.value = true"
            />
            <UiIconButton
              icon="i-carbon-pop-in"
              label="Back into playhound"
              :kbd="hotkeys.tip('popout')"
              variant="glass"
              size="xs"
              tip="bottom"
              class="pop-nodrag pointer-events-auto"
              @click="popout.close()"
            />
          </div>
        </Transition>
        <Transition name="vp-bar">
          <div
            v-if="popChrome && hasVideo"
            class="pb-2 pl-2.5 pr-1.5 pt-8 inset-x-0 bottom-0 absolute z-30 from-black/80 to-transparent via-black/40 bg-gradient-to-t"
            @pointerenter="overChrome = true"
            @pointerleave="overChrome = false"
          >
            <FunscriptTimeline variant="overlay" :heatmap="heatmap" class="h-7" />
            <div class="text-white mt-1.5 flex gap-1 items-center">
              <button
                type="button"
                class="text-[16px] text-black rounded-full bg-white center shrink-0 h-8 w-8 pressable hover:bg-white/90"
                :aria-label="player.isPlaying ? 'Pause' : 'Play'"
                @click="togglePlay()"
              >
                <PlayPauseIcon :playing="player.isPlaying" />
              </button>
              <span class="text-[11.5px] text-white/85 num ml-1.5 min-w-0 truncate">
                <PlayerClock part="elapsed" /> <span class="text-white/45">/ <PlayerClock part="end" class="hover:text-white/80" /></span>
              </span>
              <div class="flex-1" />
              <UiIconButton
                v-if="subs.tracks.length"
                :icon="subs.activeId ? 'i-carbon-closed-caption-filled' : 'i-carbon-closed-caption'"
                :label="subs.active ? `Subtitles: ${subs.active.label}` : 'Subtitles off'"
                :kbd="hotkeys.tip('subtitles')"
                variant="glass"
                size="sm"
                tip="top"
                :active="!!subs.activeId"
                @click="onSubsButton"
              />
              <UiIconButton :icon="volumeIcon" :label="player.isMuted ? 'Unmute' : 'Mute'" :kbd="hotkeys.tip('mute')" variant="glass" size="sm" tip="top" @click="toggleMute()" />
              <span v-if="sound.boosted.value" v-tip="boostTip" class="vp-boost">{{ boostLabel(sound.boost.value) }}</span>
              <UiIconButton
                v-if="control.settings.enabled"
                icon="i-carbon-temperature-hot"
                label="Edge — back everything off"
                :kbd="hotkeys.tip('edge')"
                variant="glass"
                size="sm"
                tip="top"
                :active="control.phase !== 'idle'"
                @click="sessionActions.edge('ui')"
              />
              <!-- Full screen: here, or on another screen when there are several.
                 The menu lives in the player: popovers open in the main window. -->
              <div v-if="popout.canFullScreen" class="relative">
                <UiIconButton
                  icon="i-carbon-maximize"
                  :label="popout.kind === 'desktop' ? 'Full screen' : 'Full screen (Esc leaves it)'"
                  :kbd="hotkeys.tip('fullscreen')"
                  variant="glass"
                  size="sm"
                  tip="top"
                  :active="fsMenu === 'screens'"
                  @click="onPopFullScreen"
                />
                <Transition name="t-pop">
                  <div
                    v-if="fsMenu === 'screens'"
                    class="mb-2 p-1 rounded-[var(--radius-md)] bg-black/75 flex flex-col min-w-44 ring-1 ring-white/12 bottom-full right-0 absolute z-40 backdrop-blur-xl"
                  >
                    <span class="text-[10.5px] text-white/50 tracking-[0.08em] font-semibold px-3 pb-1 pt-1.5 uppercase">Full screen on</span>
                    <button
                      v-for="d in screens"
                      :key="d.id"
                      type="button"
                      class="text-[12.5px] text-white/85 px-3 text-left rounded-[var(--radius-sm)] flex gap-3 h-7 items-center justify-between hover:bg-white/12"
                      @click="fullScreenOn(d)"
                    >
                      <span class="max-w-48 truncate">{{ d.label }}</span>
                      <span v-if="d.current" class="text-[11px] text-white/45 shrink-0">this screen</span>
                    </button>
                  </div>
                </Transition>
              </div>
            </div>
          </div>
        </Transition>
      </template>

      <!-- ═══ End of video: up next ═════════════════════════════════════════ -->
      <Transition name="t-fade">
        <div
          v-if="upNext && isMini"
          class="text-white px-4 bg-black/75 flex flex-col gap-1 items-center inset-0 justify-center absolute z-40"
          @click.stop
        >
          <button type="button" class="center h-12 w-12 pressable relative" aria-label="Play now" @click="commitUpNext">
            <svg viewBox="0 0 48 48" class="h-full w-full inset-0 absolute -rotate-90">
              <circle cx="24" cy="24" r="21" fill="none" stroke="currentColor" stroke-opacity="0.25" stroke-width="3" />
              <circle :key="upNext.key" class="vp-ring" cx="24" cy="24" r="21" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" :stroke-dasharray="RING" :style="{ '--ring': RING, 'animationDuration': `${upNext.seconds}s` }" />
            </svg>
            <span class="i-carbon-play-filled-alt text-[18px]" />
          </button>
          <p class="text-[10.5px] text-white/55 tracking-[0.08em] font-semibold mt-1 uppercase">
            Up next <span class="tracking-normal num normal-case">in {{ upNextLeft }}s</span>
          </p>
          <p class="text-[12px] font-medium max-w-full truncate">
            {{ upNext.entry.basename }}
          </p>
          <button type="button" class="text-[11px] text-white/55 hover:text-white" @click="cancelUpNext">
            Cancel
          </button>
        </div>
        <div
          v-else-if="upNext"
          class="p-4 bg-black/40 center inset-0 absolute z-40"
          @click.self="cancelUpNext"
        >
          <div class="vp-card text-white p-4 rounded-[var(--radius-xl)] bg-black/70 max-w-full w-[440px] ring-1 ring-white/12 shadow-[var(--shadow-lg)] backdrop-blur-xl">
            <div class="flex items-center justify-between">
              <span class="text-[10.5px] text-white/60 tracking-[0.08em] font-semibold uppercase">Up next</span>
              <span class="text-[12px] text-white/60 num">in {{ upNextLeft }}s</span>
            </div>
            <div class="mt-3 flex gap-3.5">
              <button
                type="button"
                class="group rounded-[var(--radius-md)] bg-white/8 shrink-0 h-[90px] w-[160px] relative overflow-hidden"
                aria-label="Play now"
                @click="commitUpNext"
              >
                <img v-if="upNextThumb" :src="upNextThumb" alt="" class="h-full w-full inset-0 absolute object-cover">
                <span v-else class="i-carbon-video text-[24px] text-white/25 left-1/2 top-1/2 absolute -translate-x-1/2 -translate-y-1/2" />
                <span class="bg-black/40 center transition-colors inset-0 absolute group-hover:bg-black/25">
                  <span class="center h-12 w-12 relative">
                    <svg viewBox="0 0 48 48" class="h-full w-full inset-0 absolute -rotate-90">
                      <circle cx="24" cy="24" r="21" fill="none" stroke="white" stroke-opacity="0.3" stroke-width="3" />
                      <circle :key="upNext.key" class="vp-ring" cx="24" cy="24" r="21" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" :stroke-dasharray="RING" :style="{ '--ring': RING, 'animationDuration': `${upNext.seconds}s` }" />
                    </svg>
                    <span class="i-carbon-play-filled-alt text-[18px] transition-transform group-hover:scale-110" />
                  </span>
                </span>
              </button>
              <div class="py-0.5 flex-1 min-w-0">
                <p class="text-[14px] leading-snug font-semibold line-clamp-2">
                  {{ upNext.entry.basename }}
                </p>
                <p class="text-[12px] text-white/60 mt-1">
                  {{ upNext.directed ? 'Picked by the director to match the session' : queue.sourceLabel ? `Next in ${queue.sourceLabel}` : 'Next in the queue' }}
                </p>
                <div class="mt-2 flex gap-1.5">
                  <span v-if="upNext.entry.hasScript" class="vp-chip vp-chip-accent">
                    {{ upNext.entry.scriptCount > 1 ? `${upNext.entry.scriptCount} axes` : 'Scripted' }}
                  </span>
                  <span v-else class="vp-chip text-white/55">No script</span>
                  <span v-if="upNext.entry.duration" class="vp-chip num">{{ formatTime(upNext.entry.duration) }}</span>
                </div>
              </div>
            </div>
            <div class="mt-4 flex gap-2 items-center justify-end">
              <button
                type="button"
                class="text-[12px] text-white/55 mr-auto underline-offset-2 hover:text-white hover:underline"
                @click="upNextDelay = 0; commitUpNext()"
              >
                Always skip the countdown
              </button>
              <UiButton variant="ghost" size="sm" class="!text-white/80 hover:!text-white hover:!bg-white/12" @click="cancelUpNext">
                Cancel
              </UiButton>
              <UiButton variant="primary" size="sm" icon="i-carbon-play-filled-alt" @click="commitUpNext">
                Play now
              </UiButton>
            </div>
          </div>
        </div>
      </Transition>

      <!-- Panic: the cover in the main window cannot reach this one. -->
      <div v-if="popped && safety.panicked" class="bg-black inset-0 absolute z-50" />
    </div>
  </Teleport>
</template>

<style scoped>
/* Text over the picture keeps its own contrast, so the scrim behind it can
   stay light. */
.vp-shadow {
  text-shadow:
    0 1px 2px rgba(0, 0, 0, 0.7),
    0 0 8px rgba(0, 0, 0, 0.35);
}
/* One scrim behind the whole top row, title and buttons alike: dark where
   they sit, gone by its lower edge. On a bright picture the buttons that
   stood straight on it were hard to see. */
.vp-scrim-top {
  background: linear-gradient(to bottom, rgb(0 0 0 / 0.72), rgb(0 0 0 / 0.5) 50%, rgb(0 0 0 / 0.18) 80%, transparent);
}

/* The frameless desktop pop-out is moved by its top strip, like a title bar. */
.pop-drag {
  -webkit-app-region: drag;
  app-region: drag;
}
.pop-nodrag {
  -webkit-app-region: no-drag;
  app-region: no-drag;
}

.vp-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--radius-xs);
  font-size: 10.5px;
  font-weight: 500;
  /* A tint over a dark fill, not over the picture: a white tint alone got
     lighter on a bright frame, and a blur per chip is a lot to redo each video frame. */
  background: color-mix(in srgb, #fff 14%, rgb(0 0 0 / 0.55));
  color: rgba(255, 255, 255, 0.9);
}
.vp-chip-accent {
  background: color-mix(in srgb, var(--accent) 30%, rgb(0 0 0 / 0.55));
  color: white;
}
/* The app: the same, nearly solid. */
:is(.ph-android, [data-glass='off']) .vp-chip {
  background: color-mix(in srgb, #fff 14%, rgb(0 0 0 / 0.8));
}
:is(.ph-android, [data-glass='off']) .vp-chip-accent {
  background: color-mix(in srgb, var(--accent) 30%, rgb(0 0 0 / 0.8));
}

/* Sound over 100% (useVideoSound), beside the volume: in the warning colour. */
.vp-boost {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 6px;
  border-radius: var(--radius-xs);
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  background: color-mix(in srgb, var(--warn) 26%, rgb(0 0 0 / 0.55));
  color: var(--warn);
}

.mini-fill {
  transform: scaleX(var(--p, 0));
}

/* Title swaps on track change: the old one lifts away, the new one rises in. */
.vp-title-enter-active,
.vp-title-leave-active {
  transition:
    opacity var(--dur) var(--ease-out),
    transform var(--dur-slow) var(--ease-out);
}
.vp-title-enter-from {
  opacity: 0;
  transform: translateY(6px);
}
.vp-title-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

/* The fullscreen bar gives way by its own width (a narrow or scaled-up
   screen), least needed first: the chapter's name, the intensity slider (its
   number stays, and the keys), shuffle, repeat and the heatmap switch (their
   keys still work), the volume slider, then the chapter buttons. Play, the
   time, speed, up next and Exit fullscreen never go: the row used to run off
   the right edge and take Exit with it. */
.vp-fsbar {
  container-type: inline-size;
}
@container (max-width: 1200px) {
  .vp-fold-1 {
    display: none !important;
  }
}
@container (max-width: 1060px) {
  .vp-fold-2 {
    display: none !important;
  }
}
@container (max-width: 940px) {
  .vp-fold-3 {
    display: none !important;
  }
}
@container (max-width: 800px) {
  .vp-fold-4 {
    display: none !important;
  }
}
@container (max-width: 680px) {
  .vp-fold-5 {
    display: none !important;
  }
}

/* Fullscreen bar slides up out of the bottom edge. */
.vp-bar-enter-active,
.vp-bar-leave-active {
  transition:
    opacity var(--dur) var(--ease-out),
    transform var(--dur-slow) var(--ease-out);
}
.vp-bar-enter-from,
.vp-bar-leave-to {
  opacity: 0;
  transform: translateY(12px);
}

.vp-flash {
  animation: vp-flash 650ms var(--ease-out) both;
}
@keyframes vp-flash {
  0% {
    opacity: 0;
    transform: scale(0.7);
  }
  25% {
    opacity: 1;
    transform: scale(1);
  }
  100% {
    opacity: 0;
    transform: scale(1.35);
  }
}

.vp-ripple-l {
  background: radial-gradient(ellipse at 0% 50%, rgba(255, 255, 255, 0.16), rgba(255, 255, 255, 0.04) 70%, transparent);
}
.vp-ripple-r {
  background: radial-gradient(
    ellipse at 100% 50%,
    rgba(255, 255, 255, 0.16),
    rgba(255, 255, 255, 0.04) 70%,
    transparent
  );
}
.vp-chevrons > span {
  animation: vp-chevron 600ms ease-out both;
}
@keyframes vp-chevron {
  0% {
    opacity: 0.15;
  }
  40% {
    opacity: 1;
  }
  100% {
    opacity: 0.15;
  }
}

.vp-edge {
  transition: top var(--dur-slow) var(--ease-out);
}

.vp-osd {
  animation: vp-osd 220ms var(--ease-spring) both;
}
@keyframes vp-osd {
  from {
    opacity: 0;
    transform: scale(0.9);
  }
}

.vp-card {
  animation: ph-rise var(--dur-slow) var(--ease-out) both;
}

.vp-ring {
  stroke-dashoffset: var(--ring);
  animation: vp-ring 5s linear forwards;
}
@keyframes vp-ring {
  to {
    stroke-dashoffset: 0;
  }
}
</style>
