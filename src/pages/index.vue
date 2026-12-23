<script setup lang="ts">
import type { Component } from 'vue'
import type { ShellAction } from '~/lib/hotkeys'
import { useWindowSize } from '@vueuse/core'
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch, watchEffect } from 'vue'
import OsrEmulator from '~/components/device/OsrEmulator.vue'
import ScriptEditor from '~/components/editor/ScriptEditor.vue'
import UnsavedEditsModal from '~/components/editor/UnsavedEditsModal.vue'
import KerfusWindow from '~/components/face/KerfusWindow.vue'
import PluginBlockPrompt from '~/components/inspectors/PluginBlockPrompt.vue'
import AudioStage from '~/components/player/AudioStage.vue'
import CompactDock from '~/components/player/CompactDock.vue'
import HypnoOverlay from '~/components/player/HypnoOverlay.vue'
import NoPictureStage from '~/components/player/NoPictureStage.vue'
import NowPlayingBar from '~/components/player/NowPlayingBar.vue'
import PhoneControls from '~/components/player/PhoneControls.vue'
import PopoutCard from '~/components/player/PopoutCard.vue'
import VideoPlayer from '~/components/player/VideoPlayer.vue'
import PluginFloatings from '~/components/plugins/PluginFloatings.vue'
import PluginOverlays from '~/components/plugins/PluginOverlays.vue'
import AppNav from '~/components/shell/AppNav.vue'
import CommandPalette from '~/components/shell/CommandPalette.vue'
import CrashBanner from '~/components/shell/CrashBanner.vue'
import InspectorDrawer from '~/components/shell/InspectorDrawer.vue'
import InspectorRail from '~/components/shell/InspectorRail.vue'
import LockScreen from '~/components/shell/LockScreen.vue'
import MobileNav from '~/components/shell/MobileNav.vue'
import PanicCover from '~/components/shell/PanicCover.vue'
import PartySplash from '~/components/shell/PartySplash.vue'
import RecordingSheet from '~/components/shell/RecordingSheet.vue'
import SplashScreen from '~/components/shell/SplashScreen.vue'
import TitleBar from '~/components/shell/TitleBar.vue'
import ToastHost from '~/components/shell/ToastHost.vue'
import UpdateBanner from '~/components/shell/UpdateBanner.vue'
import WelcomeScreen from '~/components/shell/WelcomeScreen.vue'
import { playerChrome } from '~/composables/playerChrome'
import { startAchievements } from '~/composables/useAchievements'
import { saveLoopAsClip } from '~/composables/useClips'
import { useCompactLayout, useRailLayout } from '~/composables/useCompactLayout'
import { useDiscordPresence } from '~/composables/useDiscordPresence'
import { useEmulatorPhone } from '~/composables/useEmulatorPhone'
import { useGamepad } from '~/composables/useGamepad'
import { useHeartRate } from '~/composables/useHeartRate'
import { useHeartSteer } from '~/composables/useHeartSteer'
import { useMotionEngine } from '~/composables/useMotionEngine'
import { startNetProxySync } from '~/composables/useNetProxy'
import { startOfsServer } from '~/composables/useOfsServer'
import { usePhonePanel } from '~/composables/usePhonePanel'
import { usePopout } from '~/composables/usePopout'
import { startPrivacyLock } from '~/composables/usePrivacyLock'
import { useRemoteHost } from '~/composables/useRemoteHost'
import { useRules } from '~/composables/useRules'
import { useSafety } from '~/composables/useSafety'
import { useScriptPulse } from '~/composables/useScriptPulse'
import { KNOB_STEP, useSessionActions } from '~/composables/useSessionActions'
import { useSessionAudio } from '~/composables/useSessionAudio'
import { startSessionContext } from '~/composables/useSessionContext'
import { startSessionHistory } from '~/composables/useSessionHistory'
import { useSettings } from '~/composables/useSettings'
import { useStageTransport } from '~/composables/useStageTransport'
import { startSystemBars } from '~/composables/useSystemBars'
import { toast } from '~/composables/useToast'
import { startUiScale } from '~/composables/useUiScale'
import { startUpdates } from '~/composables/useUpdates'
import { useVibeSync } from '~/composables/useVibeSync'
import { clearTapTempo, tapState, tapTempo, useVideoBeat } from '~/composables/useVideoBeat'
import { useVideoPicture } from '~/composables/useVideoPicture'
import { useXrHost } from '~/composables/useXrHost'
import { desktop, openVideoFile, storage } from '~/lib/browserApi'
import { cancelFrame, requestFrame } from '~/lib/frames'
import { isTypingTarget, pressesButton } from '~/lib/hotkeys'
import { flushOnLeave, laterWrite } from '~/lib/laterWrite'
import { isMediaName } from '~/lib/mediaFiles'
import { KEYS } from '~/lib/persist'
import { videoStripHeight } from '~/lib/phonePanel'
import { isAndroidApp } from '~/lib/platform'
import { setupPending } from '~/lib/setup'
import { isSubtitleName } from '~/lib/subtitles'
import { preloadLazyViews, VIEW_COMPONENTS } from '~/lib/viewComponents'
import { useBookmarkStore } from '~/stores/bookmarkStore'
import { useDeviceStore } from '~/stores/deviceStore'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { useHypnoStore } from '~/stores/hypnoStore'
import { useLibraryStore } from '~/stores/libraryStore'
import { useMotionStore } from '~/stores/motionStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { usePluginStore } from '~/stores/pluginStore'
import { usePrivacyStore } from '~/stores/privacyStore'
import { useRecordingStore } from '~/stores/recordingStore'
import { useSafetyStore } from '~/stores/safetyStore'
import { useScriptEditStore } from '~/stores/scriptEditStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useStatsStore } from '~/stores/statsStore'
import { useSubtitleStore } from '~/stores/subtitleStore'
import { useUiStore } from '~/stores/uiStore'

defineOptions({ name: 'IndexPage' })

/** How long the device config rests before it is saved (as the Device panel had it). */
const DEVICE_SAVE_MS = 250
/** How long the player box keeps its transition after a full ↔ mini change: a little over --dur-slow. */
const MORPH_MS = 420

// The Android app's device picker and session service: its own chunk, never loaded elsewhere.
const AndroidDevices = isAndroidApp ? defineAsyncComponent(() => import('~/components/shell/AndroidDevices.vue')) : null
// The first-run setup: its own chunk, loaded only on a fresh install's first
// start or when Settings runs it again.
const SetupModal = defineAsyncComponent(() => import('~/components/setup/SetupModal.vue'))

// The dialogs that open now and then: out of the main chunk, and fetched once
// the page is up. All the dialogs are then mounted together, closed and in
// the order of the template (which decides which lies over which), so each
// opens with its transition and hears its own "opened".
const DIALOGS = {
  BulkInfoModal: () => import('~/components/library/BulkInfoModal.vue'),
  ConvertModal: () => import('~/components/library/ConvertModal.vue'),
  DeleteScriptsModal: () => import('~/components/library/DeleteScriptsModal.vue'),
  ShareCardModal: () => import('~/components/share/ShareCardModal.vue'),
  DownloadsModal: () => import('~/components/shell/DownloadsModal.vue'),
  PlayLinkModal: () => import('~/components/shell/PlayLinkModal.vue'),
  SettingsModal: () => import('~/components/shell/SettingsModal.vue'),
  ShortcutsModal: () => import('~/components/shell/ShortcutsModal.vue'),
}
const lazyDialogs = shallowRef<Partial<Record<keyof typeof DIALOGS, Component>> | null>(null)
onMounted(async () => {
  const loaded = await Promise.all(Object.entries(DIALOGS).map(async ([name, load]) => {
    // One that did not arrive (the web build, offline) is left out; the rest still mount.
    const component = await load().then(m => m.default as Component, () => undefined)
    return [name, component] as const
  }))
  lazyDialogs.value = Object.fromEntries(loaded.filter(([, c]) => c))
})
// The views and panels that load when first opened: fetched ahead, at a quiet
// moment, so the first opening does not wait for them.
onMounted(() => {
  const idle: (fn: () => void) => void = window.requestIdleCallback ? fn => window.requestIdleCallback(fn, { timeout: 4000 }) : fn => setTimeout(fn, 2000)
  idle(preloadLazyViews)
})

const ui = useUiStore()
const player = usePlayerStore()
const playback = usePlaybackStore()
const library = useLibraryStore()
const stats = useStatsStore()
const bookmarks = useBookmarkStore()
const safety = useSafetyStore()
const privacy = usePrivacyStore()
const hypno = useHypnoStore()
const sessionControl = useSessionControlStore()
const subtitles = useSubtitleStore()
const session = useSessionActions()
const popout = usePopout()
/** A video's picture can give way to the slideshow, the wall, hypno or its cover (AudioStage). */
const picture = useVideoPicture()
const plugins = usePluginStore()
const hotkeys = useHotkeyStore()
// Made here so it is listening (panic, a device dropping) whatever is open.
const recorder = useRecordingStore()
// Made here, at startup: it is also what asks before unsaved script edits are replaced.
const scriptEdit = useScriptEditStore()
/** The phone layout (Android app only): nav along the bottom, panels full screen. */
const compact = useCompactLayout()
/** Held sideways: the nav is a rail on the left and the player bar lies over the video. */
const rail = useRailLayout()
/** On a phone the emulator can dock: a strip above the player bar, or a panel beside the video. */
const emuPhone = useEmulatorPhone()
const emuDocked = computed(() => compact.value && ui.isFloatingOpen('emulator') && emuPhone.value.mode === 'dock')
/**
 * Fullscreen on a phone is the whole page (VideoPlayer asks for it), laid out
 * as the player alone: no nav, the phone's own bar over the video.
 */
const phoneFs = computed(() => compact.value && player.isFullscreen)
watchEffect(() => {
  if (compact.value)
    document.documentElement.classList.toggle('ph-phone-fs', phoneFs.value)
})
/**
 * On a phone, on the player with something loaded, a tool panel or the "…"
 * controls sit beside the video rather than over it (lib/phonePanel.ts):
 * upright the video keeps a strip at the top, its own shape at full width,
 * and the panel fills the room down to the player bar; sideways the panel is
 * a column on the right and the video re-centres in what is left.
 */
const phonePanel = usePhonePanel()
const besideUpright = computed(() => phonePanel.open.value && !rail.value)
const win = useWindowSize()
const videoAspect = computed(() => (player.sbs180 || !player.videoWidth || !player.videoHeight ? 16 / 9 : player.videoWidth / player.videoHeight))
const videoStripH = computed(() => videoStripHeight(win.width.value, win.height.value, videoAspect.value))
startUiScale()
startSystemBars()
startUpdates()
// Switched-on plugins load once the page is up, so a slow one can't hold it back.
onMounted(() => void plugins.start())
// A fresh install starts with the setup (decided in main.ts, lib/setup.ts).
// Until it is finished or skipped it comes back at every start.
onMounted(() => {
  if (setupPending())
    ui.setupOpen = true
})
/** Mounted when first opened and kept after, so closing it can fade out. */
const setupMounted = ref(false)
watch(() => ui.setupOpen, open => open && (setupMounted.value = true), { immediate: true })

// Instantiate these once at the shell level so they keep running whichever
// view or inspector happens to be open.
useMotionEngine()
useSessionAudio()
useScriptPulse()
useVideoBeat()
useHeartRate()
useRules()
useHeartSteer()
useVibeSync()
useDiscordPresence()
// The OFS WebSocket server for device players (desktop app), when switched on in the Device panel.
startOfsServer()
// Achievements look at all of the above, so they start last.
startAchievements()
// Stats → History: each session's graph and when devices were connected,
// and what was going on in it (what drove it, effects, rules that fired).
startSessionHistory()
startSessionContext()

// Panic needs to reach video, audio and the device at once.
const { toggle: togglePanic, resume: resumePanic, panic: engagePanic, release: releasePanic } = useSafety({
  pauseVideo: () => playback.pause(),
  playVideo: () => playback.resume(),
  isVideoPlaying: () => player.isPlaying,
})
// The app lock: locked at startup and after time away, through panic.
startPrivacyLock({ panic: () => engagePanic('lock'), release: releasePanic })

const transport = {
  next: () => void playback.next(),
  prev: () => void playback.prev(),
  random: () => void playback.random(),
  togglePlay: () => playback.togglePlay(),
  panic: () => togglePanic(),
}
// Gamepad: transport on the buttons, stroke rate or position on the sticks.
useGamepad({
  ...transport,
  edge: () => session.edge('gamepad'),
  nudgeIntensity: d => session.nudgeIntensity(d),
  nextPeak: () => session.nextPeak(),
})
// Phone remote, when switched on in the Remote inspector.
useRemoteHost({
  ...transport,
  edge: () => session.edge('remote'),
  release: () => session.release(),
  nudgeIntensity: d => sessionControl.nudgeIntensity(d),
})
// The headset player (desktop app only), when switched on in the Headset panel.
// Its panic button only ever engages panic: resuming is for the computer.
useXrHost({
  edge: () => session.edge('headset'),
  panic: () => engagePanic(),
  nudgeIntensity: d => sessionControl.nudgeIntensity(d),
})

// ─── Session control ─────────────────────────────────────────────────────────
// The edge envelope is a function of the clock; advance it every frame, here,
// since the shell is the one thing that always runs. Idle frames write the
// same values back, which Vue ignores.
let controlRaf = 0
function controlLoop() {
  sessionControl.tick()
  controlRaf = requestFrame(controlLoop)
}
onMounted(() => (controlRaf = requestFrame(controlLoop)))
onBeforeUnmount(() => cancelFrame(controlRaf))
// Hypno fades back with an edge. `holdBack` moves every frame while an edge
// falls or rebuilds: it goes onto the layer as a CSS variable from here, so
// the shell's template does not re-render sixty times a second for it.
const hypnoHold = ref<HTMLElement | null>(null)
watchEffect(() => hypnoHold.value?.style.setProperty('--ph-hold', String(sessionControl.holdBack)), { flush: 'post' })
// Panic cancels a running edge outright: on resume things come back as they
// were, not halfway through a hold nobody remembers calling.
watch(() => safety.panicked, p => p && sessionControl.reset())

// Device axes and motion settings have to be in place before anything moves,
// not only once their inspector has been opened.
const motion = useMotionStore()
const deviceSettings = useSettings()
deviceSettings.load()
{
  const saved = storage.get<unknown>(KEYS.motionConfig.key)
  if (saved)
    motion.deserialize(saved)
}
watch(() => motion.serialize(), v => storage.set(KEYS.motionConfig.key, v), { deep: true })
// The device's axes, port and presets are saved from here, whatever is open:
// an axis switched on by Motion's linked axes, a script, a rule or a plugin
// used to be kept only while the Device panel happened to be mounted. The
// watcher starts after the load above (which is synchronous) and never runs
// on its own, so what it writes is always the loaded config plus a change.
const deviceSave = laterWrite(() => deviceSettings.save(), DEVICE_SAVE_MS)
const deviceStore = useDeviceStore()
watch(() => deviceStore.serialize(), deviceSave.touch, { deep: true })
// The Device panel reads the saved config when it first mounts: have it
// current by then, so a change from the last moment is not read back as old.
watch(() => [ui.inspector, ui.pinned], deviceSave.flush, { flush: 'sync' })
const stopDeviceSaveOnLeave = flushOnLeave(deviceSave)
onBeforeUnmount(() => {
  stopDeviceSaveOnLeave()
  deviceSave.flush()
})

onMounted(() => {
  // Bring the last folder back at startup, whichever view is open.
  void library.restoreFolder()
  // Tell the local proxy which network proxy to use (Settings → Network);
  // in the Android app, the app itself (it fetches natively).
  startNetProxySync()
})

// ─── Stats ────────────────────────────────────────────────────────────────────
// A video opened is a play; only the time it plays counts (setPlaying).
watch(() => player.videoPath, (path) => {
  if (path)
    stats.startSession(path.split(/[\\/]/).pop() ?? path, player.isPlaying)
  else
    stats.endSession()
})
watch(() => player.isPlaying, on => stats.setPlaying(on))

// ─── Stage: player full size, or a mini player over another view ─────────────
const stageEl = ref<HTMLElement | null>(null)
const stageSize = ref({ w: 0, h: 0 })
let stageRo: ResizeObserver | null = null
onMounted(() => {
  if (!stageEl.value)
    return
  stageRo = new ResizeObserver(([e]) => {
    stageSize.value = { w: e.contentRect.width, h: e.contentRect.height }
  })
  stageRo.observe(stageEl.value)
})
onBeforeUnmount(() => stageRo?.disconnect())

// The dock is taller on the player (its timeline row) than under the other
// views, which moved the nav's lower buttons up and down on every view switch.
// The nav keeps them where they sit over the tallest dock seen at this window
// size, by the difference to the dock as it is now.
const dockRef = ref<{ $el?: Element } | null>(null)
const dockTallest = ref(0)
const dockNow = ref(0)
let dockRo: ResizeObserver | null = null
onMounted(() => {
  const el = dockRef.value?.$el
  if (!(el instanceof HTMLElement))
    return
  dockRo = new ResizeObserver(() => {
    const h = el.offsetHeight
    // Hidden (a plugin's page without the idle dock): nothing to go by.
    if (!h)
      return
    dockNow.value = h
    dockTallest.value = Math.max(dockTallest.value, h)
  })
  dockRo.observe(el)
})
onBeforeUnmount(() => dockRo?.disconnect())
// Another window size may wrap the dock differently: start again from what it is now.
watch([win.width, win.height], () => (dockTallest.value = dockNow.value))
const navLift = computed(() => Math.max(0, dockTallest.value - dockNow.value))

/** Closed by hand while away from the player; comes back on the next track. */
const miniDismissed = ref(false)
watch(() => playback.trackSeq, () => (miniDismissed.value = false))
watch(() => ui.onPlayer, on => on && (miniDismissed.value = false))

const mini = computed(() => !ui.onPlayer && !phoneFs.value)
/**
 * The box glides only between the full player and the mini one. The rest of
 * the time it has to sit exactly on the stage: a drawer opening, the window
 * or the script editor being resized give it a new size every frame, and a
 * transition would have the video chase each of them.
 */
const morphing = ref(false)
let morphTimer: ReturnType<typeof setTimeout> | undefined
watch(mini, () => {
  // Nothing to glide from before the stage has been measured.
  if (!stageSize.value.w)
    return
  morphing.value = true
  clearTimeout(morphTimer)
  morphTimer = setTimeout(() => (morphing.value = false), MORPH_MS)
})
onBeforeUnmount(() => clearTimeout(morphTimer))

/** The script editor, docked under the video on the player view. */
const editorShown = computed(() => scriptEdit.open && ui.onPlayer)
const editorHeight = computed(() => {
  const h = stageSize.value.h
  return Math.round(Math.min(scriptEdit.prefs.height, Math.max(200, h * 0.75)))
})

// A browser tab closing would lose unsaved edits without a word. (Not in the
// desktop app: there this event silently keeps the window open.)
function onBeforeUnload(e: BeforeUnloadEvent) {
  if (!desktop && scriptEdit.dirty)
    e.preventDefault()
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))
// Popped out, the video is in its own window; the corner stays empty.
const stageTransport = useStageTransport()
const hideIdleDock = computed(() => ui.view === 'plugin' && !player.videoUrl && !stageTransport.value
  && plugins.pages.some(p => p.manifest.id === ui.pluginView && p.page?.hideIdleDock))
const showingExternalOwner = computed(() => ui.view === 'plugin' && !!playback.external && playback.external.owner === ui.pluginView)
const playerVisible = computed(() => ui.onPlayer || (!!player.videoUrl && !showingExternalOwner.value && !miniDismissed.value && !popout.active.value))

const MINI_W = 352
/** On a narrow stage the mini player is smaller, to cover less of the view under it. */
const MINI_W_NARROW = 280
const MINI_NARROW_BELOW = 1200
const MINI_MARGIN = 16
/** On a phone the mini player is smaller, and clear of the bottom bar's sheet edge. */
const MINI_W_COMPACT = 220
const playerBox = computed(() => {
  const { w, h } = stageSize.value
  if (!mini.value)
    return { left: 0, top: 0, width: w, height: editorShown.value ? Math.max(0, h - editorHeight.value) : h, radius: 0 }
  // A phone: no floating video over the other views (the player bar shows it
  // in its thumbnail). It plays on out of sight, a pixel in the corner: the
  // sync and the device follow it, and a video that isn't on the page at all
  // may not be decoded.
  if (compact.value)
    return { left: 0, top: 0, width: 1, height: 1, radius: 0, hidden: true }
  const mw = compact.value ? Math.min(MINI_W_COMPACT, w * 0.6) : Math.min(w < MINI_NARROW_BELOW ? MINI_W_NARROW : MINI_W, Math.max(200, w * 0.4))
  const mh = mw * 9 / 16
  return { left: w - mw - MINI_MARGIN, top: h - mh - MINI_MARGIN, width: mw, height: mh, radius: 14 }
})

// What other parts of the page go by, on <html>: `ph-mini` while the mini
// player is on screen (toasts keep clear of it), `ph-playing` while something
// plays (full-window backdrops drop their blur over a moving picture).
const miniShown = computed(() => mini.value && playerVisible.value && !playerBox.value.hidden)
watchEffect(() => document.documentElement.classList.toggle('ph-mini', miniShown.value))
watchEffect(() => document.documentElement.classList.toggle('ph-playing', player.isPlaying))
onBeforeUnmount(() => document.documentElement.classList.remove('ph-mini', 'ph-playing'))

function closeMini() {
  playback.pause()
  miniDismissed.value = true
}

// ─── Open / drag and drop ─────────────────────────────────────────────────────
async function openSingleVideo() {
  try {
    const file = await openVideoFile()
    if (file) {
      ui.openView('player')
      await playback.playFile(file)
    }
  }
  catch (err) {
    console.error('Failed to open video:', err)
  }
}

const COLLECT_DIR_MAX = 5000
let dragDepth = 0

async function collectDir(entry: any, out: File[]) {
  if (out.length >= COLLECT_DIR_MAX)
    return
  if (entry.isFile) {
    await new Promise<void>(r => entry.file((f: File) => {
      out.push(f)
      r()
    }, () => r()))
  }
  else if (entry.isDirectory) {
    const reader = entry.createReader()
    // readEntries yields at most 100 per call, so loop until it comes back empty.
    let batch: any[]
    do {
      batch = await new Promise<any[]>(r => reader.readEntries(r, () => r([])))
      for (const e of batch) {
        if (out.length >= COLLECT_DIR_MAX)
          break
        await collectDir(e, out)
      }
    } while (batch.length > 0 && out.length < COLLECT_DIR_MAX)
  }
}

function hasFiles(e: DragEvent) {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files')
}

function onDragEnter(e: DragEvent) {
  if (!hasFiles(e))
    return
  dragDepth++
  ui.dragging = true
}
function onDragLeave(e: DragEvent) {
  if (!hasFiles(e))
    return
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0)
    ui.dragging = false
}
function onDragOver(e: DragEvent) {
  if (hasFiles(e))
    e.preventDefault()
}

async function onDrop(e: DragEvent) {
  if (!hasFiles(e))
    return
  e.preventDefault()
  dragDepth = 0
  ui.dragging = false
  const files: File[] = []
  try {
    for (const item of Array.from(e.dataTransfer?.items ?? [])) {
      if (item.kind !== 'file')
        continue
      const entry = item.webkitGetAsEntry?.()
      if (entry?.isDirectory) {
        await collectDir(entry as any, files)
      }
      else {
        const f = item.getAsFile()
        if (f)
          files.push(f)
      }
    }
    // Videos and audio files: a dropped audio file plays, script or not.
    const videos = files.filter(f => isMediaName(f.name))
    // Subtitles alone go on the video that is playing. With a video they
    // pair up in the library like scripts do.
    const subFiles = files.filter(f => isSubtitleName(f.name))
    if (!videos.length && subFiles.length) {
      if (!player.videoUrl) {
        toast.warn('Play a video first', { detail: 'Subtitles go on the video that is playing', icon: 'i-carbon-closed-caption' })
        return
      }
      for (const f of subFiles)
        await subtitles.addFile(f, player.videoPath)
      return
    }
    if (!videos.length) {
      toast.warn('Nothing playable in that drop', { detail: 'Drop a video or audio file, or a folder of them' })
      return
    }
    if (files.length > 1) {
      await library.addFiles(files)
      library.loadedAt = Date.now()
      toast.success(`Added ${videos.length} video${videos.length === 1 ? '' : 's'}`, { icon: 'i-carbon-folder' })
      if (videos.length > 1) {
        ui.openView('library')
        return
      }
    }
    ui.openView('player')
    await playback.playFile(videos[0])
  }
  catch (err) {
    console.error('Failed to handle dropped files:', err)
    toast.error('Could not read the dropped files')
  }
}

// ─── Hotkeys ──────────────────────────────────────────────────────────────────
function runShellAction(action: ShellAction) {
  switch (action) {
    case 'bookmark': {
      if (!player.videoPath)
        return
      const name = player.videoPath.split(/[\\/]/).pop() ?? player.videoPath
      bookmarks.add(name, player.currentTime)
      toast('Bookmark added', { icon: 'i-carbon-bookmark', key: 'bookmark' })
      break
    }
    case 'save-clip': saveLoopAsClip(); break
    case 'star': {
      if (!playback.canStar)
        return
      playback.toggleStar()
      if (!playback.currentEntry)
        break
      toast(playback.starred ? 'Starred' : 'Unstarred', { icon: playback.starred ? 'i-carbon-star-filled' : 'i-carbon-star', key: 'star' })
      break
    }
    case 'next': transport.next(); break
    case 'prev': transport.prev(); break
    case 'random': transport.random(); break
    case 'panic': togglePanic(); break
    case 'help': ui.shortcutsOpen = !ui.shortcutsOpen; break
    case 'shuffle': playback.toggleShuffle(); break
    case 'repeat': playback.cycleRepeat(); break
    case 'view-player': ui.openView('player'); break
    case 'view-library': ui.openView('library'); break
    case 'view-playlists': ui.openView('playlists'); break
    case 'queue': ui.toggleInspector('queue'); break
    case 'library-panel': ui.toggleInspector('library-panel'); break
    case 'device': ui.toggleInspector('device'); break
    case 'palette': ui.paletteOpen = !ui.paletteOpen; break
    case 'edge': session.edge('key'); break
    case 'edge-release': session.release(); break
    case 'intensity-up': session.nudgeIntensity(KNOB_STEP); break
    case 'intensity-down': session.nudgeIntensity(-KNOB_STEP); break
    case 'next-peak': session.nextPeak(); break
    case 'finish': session.finish(); break
    case 'came': session.came(); break
    case 'ban-clip': useProgrammeBans().banCurrent('clip'); break
    case 'ban-video': useProgrammeBans().banCurrent('video'); break
    case 'record': recorder.toggle(); break
    case 'tap-tempo': tapBeat(); break
    case 'tap-clear':
      clearTapTempo()
      toast('Tapped tempo forgotten', { detail: 'Back to the beat heard in the music', icon: 'i-carbon-music', key: 'tap' })
      break
  }
}

/** Tap tempo's key: one tap on the beat. Says how many more a tempo needs, then what it is. */
function tapBeat() {
  tapTempo()
  const s = tapState.value
  const elsewhere = motion.source === 'music' ? undefined : 'Used by the Music motion source'
  const forget = hotkeys.say('tap-clear')
  if (s.bpm === null)
    toast(s.needed > 0 ? `Tap ${s.needed} more on the beat` : 'Tap steadily on the beat', { icon: 'i-carbon-music', key: 'tap', duration: 2000 })
  else if (s.needed > 0)
    toast(`Beat put back · ${s.bpm} bpm`, { detail: elsewhere ?? 'Keep tapping to set a new tempo', icon: 'i-carbon-music', key: 'tap', duration: 2000 })
  else
    toast(`${s.bpm} bpm tapped`, { detail: elsewhere ?? `Keep tapping to refine it${forget ? `; ${forget} forgets it` : ''}`, icon: 'i-carbon-music', key: 'tap', duration: 2000 })
}

/**
 * The shell's keys: whatever lib/hotkeys has as `owner: 'shell'`, on the keys
 * the user set (hotkeyStore), plus the fixed ones — Ctrl K, ?, and Esc for
 * panic. The player's keys are VideoPlayer's; plugins' commands come last,
 * and can never be on one of playhound's keys.
 */
function onGlobalKeyDown(e: KeyboardEvent) {
  // The lock screen takes the keyboard (it catches keys before this does).
  if (privacy.locked)
    return
  // Ctrl/Cmd+K opens the palette from anywhere, even inside a field.
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') {
    e.preventDefault()
    runShellAction('palette')
    return
  }

  // Typing in a field: no shortcut runs, whatever key it is on.
  if (isTypingTarget(e.target))
    return
  // A dialog is up: it owns the keyboard.
  if (ui.paletteOpen || ui.settingsOpen || ui.setupOpen)
    return

  const mods = e.ctrlKey || e.metaKey || e.altKey
  // '?' is a shifted key, so match the character rather than the code.
  if (e.key === '?' && !mods) {
    e.preventDefault()
    runShellAction('help')
    return
  }

  // Esc always panics, Shift or not; panic's other keys come from the list.
  const action = (e.code === 'Escape' ? (mods ? null : 'panic') : hotkeys.match(e, 'shell')) as ShellAction | null
  if (!action) {
    // Plugins' shortcuts. Nothing of theirs runs while the screen is covered.
    if (!safety.panicked && plugins.runShortcut(e))
      e.preventDefault()
    return
  }
  if (pressesButton(e))
    return

  // Panic is the only thing that still works while the screen is covered.
  if (safety.panicked && action !== 'panic')
    return
  // Esc closes the shortcuts sheet before it panics.
  if (action === 'panic' && e.code === 'Escape' && ui.shortcutsOpen) {
    ui.shortcutsOpen = false
    return
  }

  e.preventDefault()
  runShellAction(action)
}

onMounted(() => window.addEventListener('keydown', onGlobalKeyDown))
onBeforeUnmount(() => window.removeEventListener('keydown', onGlobalKeyDown))

const stageView = computed(() => (ui.view === 'player' ? null : VIEW_COMPONENTS[ui.view]))
</script>

<template>
  <div
    class="ph-shell text-fg bg-surface-950 flex flex-col h-full select-none overflow-hidden"
    @dragenter="onDragEnter"
    @dragleave="onDragLeave"
    @dragover="onDragOver"
    @drop="onDrop"
  >
    <!-- h-full, not h-screen (100vh): exactly the window's height, as html,
         body and #app have it, so the page has nothing to scroll by
         (lib/android/pinPage.ts). -->
    <SplashScreen />
    <PartySplash />
    <!-- The desktop window is frameless; the page draws its title bar. -->
    <TitleBar v-if="desktop?.window" />
    <!-- The Android app, after a crash: offer the report, once. -->
    <CrashBanner v-if="isAndroidApp && !phoneFs" />
    <!-- The Android app: a newer release is out. -->
    <UpdateBanner v-if="isAndroidApp && !phoneFs" />

    <div class="flex flex-1 min-h-0" :class="besideUpright ? 'flex-col' : ''">
      <AppNav v-if="!compact" :lift="hideIdleDock ? 0 : navLift" :style="hideIdleDock ? { marginBottom: 'var(--dock-h)' } : undefined" @open="openSingleVideo" />

      <!-- Stage -->
      <main
        ref="stageEl"
        class="min-w-0 relative overflow-hidden"
        :class="besideUpright ? 'shrink-0' : 'flex-1'"
        :style="besideUpright ? { height: `${videoStripH}px` } : undefined"
      >
        <Transition name="t-view" mode="out-in">
          <KeepAlive :max="4" :include="['LibraryView', 'PlaylistsView', 'EroScriptsView', 'OrganizerView']">
            <component :is="stageView" v-if="stageView" :key="ui.view === 'plugin' ? `plugin:${ui.pluginView}` : ui.view" class="h-full w-full inset-0 absolute" />
          </KeepAlive>
        </Transition>

        <!-- The player never unmounts: script sync and the device follow the
             video, so it shrinks to a corner instead of going away. -->
        <div
          v-show="playerVisible"
          class="player-box bg-black absolute z-10 overflow-hidden"
          :class="[mini && !playerBox.hidden ? 'shadow-[var(--shadow-lg)] ring-1 ring-edge-strong' : '', playerBox.hidden ? 'opacity-0 pointer-events-none' : '', morphing ? 'is-morphing' : '']"
          :style="{
            left: `${playerBox.left}px`,
            top: `${playerBox.top}px`,
            width: `${playerBox.width}px`,
            height: `${playerBox.height}px`,
            borderRadius: `${playerBox.radius}px`,
          }"
        >
          <VideoPlayer :mini="mini" @expand="ui.openView('player')" @close-mini="closeMini">
            <template #overlay>
              <!-- An audio file has no picture: the visual picked for audio instead.
                   A video can have one in place of its picture too (not on the mini
                   player: the video itself reads better that small). -->
              <!-- One gives way to another (or to the picture) with a fade, not a cut. -->
              <Transition name="t-fade">
                <AudioStage v-if="player.audioOnly && player.videoUrl" key="audio" :compact="mini && !popout.active.value" />
                <AudioStage v-else-if="picture.covering.value && !(mini && !popout.active.value)" key="cover" :visual="picture.covering.value" />
                <!-- A video file with no picture here: which codec, and how to convert it. -->
                <NoPictureStage v-else-if="player.noPicture && player.videoUrl" key="nopic" :compact="mini && !popout.active.value" />
              </Transition>
              <!-- Fades back with an edge, like everything else that stimulates. -->
              <div v-if="hypno.enabled && !mini" ref="hypnoHold" class="hypno-hold inset-0 absolute">
                <HypnoOverlay />
              </div>
              <!-- Plugins' layers: on the full-size player and in fullscreen,
                   not on the mini player (too small, and its controls are
                   there) nor in the pop-out (another window, which a plugin's
                   styles don't reach). -->
              <PluginOverlays v-if="player.videoUrl && (!mini || player.isFullscreen) && !popout.active.value" />
            </template>
          </VideoPlayer>
          <Transition name="t-fade">
            <PopoutCard v-if="popout.active.value && !mini" class="inset-0 absolute z-20" />
            <WelcomeScreen v-else-if="!player.videoUrl && !mini" class="inset-0 absolute z-20" @open-file="openSingleVideo" />
          </Transition>
        </div>

        <ScriptEditor
          v-if="editorShown"
          class="inset-x-0 bottom-0 absolute z-20"
          :style="{ height: `${editorHeight}px` }"
        />
      </main>

      <!-- The emulator docked beside the video, held sideways -->
      <div v-if="emuDocked && rail" id="ph-emu-dock-side" class="emu-dock-side border-l border-edge shrink-0" />

      <InspectorDrawer />
      <!-- The phone's "…" player controls, beside the video (phone fullscreen
           has them in a sheet over it: CompactDock) -->
      <PhoneControls v-if="phonePanel.open.value && playerChrome.controls" docked class="ph-beside" />
      <InspectorRail v-if="!compact" />
    </div>

    <!-- The emulator docked above the player bar, upright -->
    <div v-if="emuDocked && !rail" id="ph-emu-dock-strip" class="emu-dock-strip border-t border-edge shrink-0" />

    <NowPlayingBar v-if="!compact" v-show="!hideIdleDock" ref="dockRef" />
    <CompactDock v-else />
    <MobileNav v-if="compact && !phoneFs" :rail="rail" @open="openSingleVideo" />

    <ToastHost />
    <CommandPalette @open-file="openSingleVideo" />
    <component :is="lazyDialogs.ShortcutsModal" v-if="lazyDialogs?.ShortcutsModal" />
    <component :is="lazyDialogs.SettingsModal" v-if="lazyDialogs?.SettingsModal" />
    <SetupModal v-if="setupMounted" />
    <component :is="lazyDialogs.PlayLinkModal" v-if="lazyDialogs?.PlayLinkModal" />
    <component :is="lazyDialogs.DownloadsModal" v-if="lazyDialogs?.DownloadsModal" />
    <RecordingSheet v-if="lazyDialogs" />
    <UnsavedEditsModal v-if="lazyDialogs" />
    <component :is="lazyDialogs.ShareCardModal" v-if="lazyDialogs?.ShareCardModal" />
    <component :is="lazyDialogs.ConvertModal" v-if="lazyDialogs?.ConvertModal" />
    <component :is="lazyDialogs.BulkInfoModal" v-if="lazyDialogs?.BulkInfoModal" />
    <component :is="lazyDialogs.DeleteScriptsModal" v-if="lazyDialogs?.DeleteScriptsModal" />
    <!-- After the other dialogs, so it opens over one a plugin was clicked in. -->
    <PluginBlockPrompt v-if="lazyDialogs" />

    <!-- Floating windows over whichever view is open -->
    <OsrEmulator v-if="ui.isFloatingOpen('emulator')" />
    <KerfusWindow v-if="ui.isFloatingOpen('kerfus')" />
    <PluginFloatings />

    <!-- Drop target -->
    <Transition name="t-fade">
      <div
        v-if="ui.dragging"
        class="ui-backdrop p-6 pointer-events-none inset-0 fixed z-[800]"
      >
        <div class="border-2 border-accent/60 rounded-[var(--radius-xl)] border-dashed bg-accent-soft flex flex-col gap-3 h-full w-full animate-scale-in items-center justify-center">
          <div class="text-accent-300 rounded-[var(--radius-lg)] bg-surface-850 center h-16 w-16 shadow-[var(--shadow-lg)]">
            <span class="i-carbon-drop-photo text-[30px]" />
          </div>
          <p class="text-[18px] text-fg font-semibold">
            Drop to play
          </p>
          <p class="text-[13px] text-fg-muted">
            A video plays straight away — a folder goes into the library
          </p>
        </div>
      </div>
    </Transition>

    <PanicCover v-if="safety.panicked" @resume="resumePanic" />
    <!-- Over everything, the panic cover included (it is teleported to <body>). -->
    <LockScreen v-if="privacy.locked" />

    <!-- Android: the Bluetooth / USB device picker and the session service -->
    <component :is="AndroidDevices" v-if="AndroidDevices" />
  </div>
</template>

<style scoped>
.hypno-hold {
  opacity: calc(1 - var(--ph-hold, 0));
}
.player-box.is-morphing {
  transition:
    left var(--dur-slow) var(--ease-out),
    top var(--dur-slow) var(--ease-out),
    width var(--dur-slow) var(--ease-out),
    height var(--dur-slow) var(--ease-out),
    border-radius var(--dur-slow) var(--ease-out);
}
</style>
