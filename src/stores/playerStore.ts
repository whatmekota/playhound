import type { NoPicture } from '~/lib/noPicture'
import type { VrEye, VrLayout } from '~/lib/vrFormat'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { isAudioName } from '~/lib/mediaFiles'
import { KEYS } from '~/lib/persist'
import { looksVr } from '~/lib/tags'
import { DEFAULT_VR_FORMAT, guessVrFormat, guessVrLayout, looksSbsBySize, looksTbBySize, VR_FORMATS, VR_LAYOUTS } from '~/lib/vrFormat'

// Legacy storage key kept so existing data survives the rename.
const LS_KEY = 'ph:player.prefs'
function load() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) ?? '{}') }
  catch { return {} }
}
const saved = load()

/**
 * What the user set the VR view to for a video (on or off, the eye, the
 * format), by file name, so it comes back the next time it plays.
 */
interface VrChoice { on?: boolean, eye?: VrEye, format?: string, layout?: VrLayout }
const isLayout = (x: unknown): x is VrLayout => VR_LAYOUTS.some(l => l.value === x)
const VR_CHOICES_KEY = KEYS.vrByVideo.key
const VR_CHOICES_MAX = 2000
function loadVrChoices(): Map<string, VrChoice> {
  try {
    const raw = JSON.parse(localStorage.getItem(VR_CHOICES_KEY) ?? '[]')
    return new Map(Array.isArray(raw) ? raw : [])
  }
  catch { return new Map() }
}

export const usePlayerStore = defineStore('player', () => {
  // Video state
  const videoPath = ref<string | null>(null)
  const videoUrl = ref<string | null>(null)
  /**
   * 'hls' when videoUrl is an HLS playlist, which the player plays with
   * hls.js; 'external' when the video plays in another app (a VR headset)
   * and only its clock is here (playbackStore.playExternal).
   */
  const videoKind = ref<'file' | 'hls' | 'external'>('file')
  /**
   * Sound with no picture: an audio file, or a stream that turned out to have
   * no video track. The stage then shows the visual picked for audio.
   */
  const audioOnly = ref(false)
  /**
   * A video file with no picture here, and why: a codec this app can't
   * decode (HEVC without the graphics card's decoder, WMV, Xvid…), or a file
   * that won't open at all. Set by VideoPlayer (composables/useNoPicture);
   * the stage then says so instead of showing black or the audio visual.
   */
  const noPicture = ref<NoPicture | null>(null)
  /** The picture's own size in pixels, once the media says (0 before, and for sound alone). */
  const videoWidth = ref(0)
  const videoHeight = ref(0)
  /**
   * Where the picture is drawn inside the player, in CSS px from its top-left
   * (object-contain: letterboxed or pillarboxed), and the player's size; null
   * with no picture. Kept by VideoPlayer, for plugins (player.picture).
   */
  const pictureRect = ref<{ x: number, y: number, width: number, height: number, areaWidth: number, areaHeight: number } | null>(null)
  const videoDuration = ref(0) // seconds
  const currentTime = ref(0) // seconds
  const isPlaying = ref(false)
  const playbackSpeed = ref<number>(saved.playbackSpeed ?? 1.0)
  const volume = ref<number>(saved.volume ?? 1.0)
  const isMuted = ref<boolean>(saved.isMuted ?? false)

  // SBS VR view (named for the 180° it started with)
  const sbs180 = ref(false)
  /** Layout of the VR video, an id from VR_FORMATS. */
  const vrFormat = ref<string>(VR_FORMATS.some(f => f.id === saved.vrFormat) ? saved.vrFormat : DEFAULT_VR_FORMAT)
  /** Which eye's half the VR view shows; the last one chosen, unless a video has its own. */
  const vrEye = ref<VrEye>(saved.vrEye === 'right' ? 'right' : 'left')
  /** Where the eyes are in the frame. Side by side unless the name or the user says otherwise. */
  const vrLayout = ref<VrLayout>('sbs')
  /** Open VR videos in the VR view by themselves (and flat ones out of it). */
  const vrAuto = ref<boolean>(saved.vrAuto ?? true)

  function toggleSbs() { sbs180.value = !sbs180.value }

  const vrChoices = loadVrChoices()
  // Set while playhound itself changes the VR view, so only the user's own changes are remembered.
  let applyingVr = false
  function rememberVr(change: VrChoice) {
    const name = videoPath.value
    if (applyingVr || !name || videoKind.value === 'external')
      return
    setVrChoice(name, change)
  }
  /** Remember how a video shows in VR, for the player here and the headset (useXrHost). */
  function setVrChoice(name: string, change: VrChoice) {
    const next = { ...vrChoices.get(name), ...change }
    vrChoices.delete(name)
    vrChoices.set(name, next)
    while (vrChoices.size > VR_CHOICES_MAX)
      vrChoices.delete(vrChoices.keys().next().value!)
    try { localStorage.setItem(VR_CHOICES_KEY, JSON.stringify([...vrChoices])) }
    catch {}
  }
  watch(sbs180, on => rememberVr({ on }), { flush: 'sync' })
  watch(vrEye, eye => rememberVr({ eye }), { flush: 'sync' })
  watch(vrFormat, format => rememberVr({ format }), { flush: 'sync' })
  watch(vrLayout, layout => rememberVr({ layout }), { flush: 'sync' })

  /** A video's file was renamed: what was set for its VR view goes with it. */
  function renameVrChoice(oldName: string, newName: string) {
    const c = vrChoices.get(oldName)
    if (!c || oldName === newName)
      return
    vrChoices.delete(oldName)
    vrChoices.set(newName, c)
    try { localStorage.setItem(VR_CHOICES_KEY, JSON.stringify([...vrChoices])) }
    catch {}
  }

  /**
   * A video was loaded: put the VR view back as the user left it for this
   * video, or, with vrAuto, on for a VR video and off for a flat one.
   * `isVr` is what the library knows (its name, a "vr" tag, its size).
   */
  function applyVr(isVr: boolean, title?: string) {
    const name = videoPath.value
    if (!name || videoKind.value === 'external')
      return
    const c = vrChoices.get(name)
    applyingVr = true
    try {
      // A title that says how it is laid out (a provided video's name is its id).
      if (title) {
        vrFormat.value = guessVrFormat(title) ?? vrFormat.value
        vrLayout.value = guessVrLayout(title) ?? vrLayout.value
      }
      if (c?.on !== undefined)
        sbs180.value = c.on
      else if (vrAuto.value)
        sbs180.value = isVr
      if (c?.eye)
        vrEye.value = c.eye
      if (c?.format && VR_FORMATS.some(f => f.id === c.format))
        vrFormat.value = c.format
      if (isLayout(c?.layout))
        vrLayout.value = c.layout
    }
    finally {
      applyingVr = false
    }
  }

  /**
   * How a video would show in the VR view, without loading it: as the user
   * left it for that video, or what its name gives away (the headset player
   * asks this for every video it lists).
   */
  function vrViewOf(name: string, isVr: boolean): { on: boolean, layout: VrLayout, format: string, eye: VrEye } {
    const c = vrChoices.get(name)
    return {
      on: c?.on ?? isVr,
      layout: isLayout(c?.layout) ? c.layout : guessVrLayout(name) ?? 'sbs',
      format: c?.format && VR_FORMATS.some(f => f.id === c.format) ? c.format : guessVrFormat(name) ?? DEFAULT_VR_FORMAT,
      eye: c?.eye === 'right' ? 'right' : 'left',
    }
  }

  /** What the user set for a video's VR view (on or off, layout, format, eye), or null for nothing yet. */
  function vrChoiceOf(name: string): Readonly<VrChoice> | null {
    return vrChoices.get(name) ?? null
  }

  // UI state
  const controlsVisible = ref(true)
  const controlsTimeout = ref<ReturnType<typeof setTimeout> | null>(null)

  // Loop section (A-B loop)
  const loopEnabled = ref(false)
  const loopStart = ref<number | null>(null) // seconds
  const loopEnd = ref<number | null>(null) // seconds

  // Fullscreen
  const isFullscreen = ref(false)

  // Computed
  const progress = computed(() =>
    videoDuration.value > 0 ? currentTime.value / videoDuration.value : 0,
  )

  const hasLoop = computed(() =>
    loopStart.value !== null && loopEnd.value !== null,
  )

  const loopActive = computed(() =>
    loopEnabled.value && hasLoop.value,
  )

  // Persist volume + speed
  watch([volume, isMuted, playbackSpeed, vrFormat, vrEye, vrAuto], () => {
    localStorage.setItem(LS_KEY, JSON.stringify({
      volume: volume.value,
      isMuted: isMuted.value,
      playbackSpeed: playbackSpeed.value,
      vrFormat: vrFormat.value,
      vrEye: vrEye.value,
      vrAuto: vrAuto.value,
    }))
  })

  // A video whose name says nothing but whose picture is big and 2:1 (side
  // by side) or square (top-bottom) is VR.
  watch([videoWidth, videoHeight], ([w, h]) => {
    const name = videoPath.value
    if (!name || !w || !h || audioOnly.value)
      return
    const tb = looksTbBySize(w, h)
    const chosen = vrChoices.get(name)
    if (tb && !chosen?.layout && !guessVrLayout(name)) {
      applyingVr = true
      vrLayout.value = 'tb'
      if (!chosen?.format && !guessVrFormat(name))
        vrFormat.value = tb
      applyingVr = false
    }
    if (!vrAuto.value || sbs180.value || chosen?.on !== undefined)
      return
    if (looksSbsBySize(w, h) || tb) {
      applyingVr = true
      sbs180.value = true
      applyingVr = false
    }
  })

  // Actions
  function setVideo(path: string, url: string, kind: 'file' | 'hls' | 'external' = 'file') {
    videoPath.value = path
    // A file name that says how it is laid out (_MKX200, _180_LR) wins over
    // the last choice; one that says nothing keeps it.
    applyingVr = true
    vrFormat.value = guessVrFormat(path) ?? vrFormat.value
    // Layout is the video's own: a new one starts side by side unless its name says.
    vrLayout.value = guessVrLayout(path) ?? 'sbs'
    applyingVr = false
    videoUrl.value = url
    videoKind.value = kind
    // By name until the media says (VideoPlayer, on loadedmetadata).
    audioOnly.value = isAudioName(path)
    noPicture.value = null
    videoWidth.value = 0
    videoHeight.value = 0
    currentTime.value = 0
    videoDuration.value = 0
    isPlaying.value = false
    if (path && !audioOnly.value)
      applyVr(looksVr({ name: path, path }))
  }

  function setLoopStart(t: number | null) {
    loopStart.value = t
  }

  function setLoopEnd(t: number | null) {
    loopEnd.value = t
  }

  function clearLoop() {
    loopStart.value = null
    loopEnd.value = null
    loopEnabled.value = false
  }

  function showControls() {
    controlsVisible.value = true
    if (controlsTimeout.value)
      clearTimeout(controlsTimeout.value)
    controlsTimeout.value = setTimeout(() => {
      if (isPlaying.value)
        controlsVisible.value = false
    }, 3000)
  }

  return {
    videoKind,
    audioOnly,
    noPicture,
    videoWidth,
    videoHeight,
    pictureRect,
    videoPath,
    videoUrl,
    videoDuration,
    currentTime,
    isPlaying,
    playbackSpeed,
    volume,
    isMuted,
    sbs180,
    vrFormat,
    vrEye,
    vrLayout,
    vrAuto,
    applyVr,
    vrViewOf,
    vrChoiceOf,
    setVrChoice,
    renameVrChoice,
    controlsVisible,
    controlsTimeout,
    loopEnabled,
    loopStart,
    loopEnd,
    isFullscreen,
    progress,
    hasLoop,
    loopActive,
    setVideo,
    setLoopStart,
    setLoopEnd,
    clearLoop,
    toggleSbs,
    showControls,
  }
})
