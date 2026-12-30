<script setup lang="ts">
import type { MenuItem } from '~/components/ui/menu'
import type { Chapter } from '~/lib/chapters'
import type { DockItem } from '~/lib/playerControls'
import { useElementSize, useLocalStorage } from '@vueuse/core'
import { computed, defineComponent, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import UiBadge from '~/components/ui/UiBadge.vue'
import UiContextMenu from '~/components/ui/UiContextMenu.vue'
import UiIconButton from '~/components/ui/UiIconButton.vue'
import UiKbd from '~/components/ui/UiKbd.vue'
import UiPopover from '~/components/ui/UiPopover.vue'
import UiSegmented from '~/components/ui/UiSegmented.vue'
import UiSlider from '~/components/ui/UiSlider.vue'
import UiSpinner from '~/components/ui/UiSpinner.vue'
import UiSwitch from '~/components/ui/UiSwitch.vue'
import { useAnyDevice } from '~/composables/useAnyDevice'
import { useAutoDirector } from '~/composables/useAutoDirector'
import { useBinauralBeats } from '~/composables/useBinauralBeats'
import { heartRate } from '~/composables/useHeartRate'
import { usePlayerControls } from '~/composables/usePlayerControls'
import { usePopout } from '~/composables/usePopout'
import { useQuickControls } from '~/composables/useQuickControls'
import { coolAfterFinish } from '~/composables/useRules'
import { useScriptAnalysis } from '~/composables/useScriptAnalysis'
import { KNOB_STEP, useSessionActions } from '~/composables/useSessionActions'
import { useSmoothPlayhead } from '~/composables/useSmoothPlayhead'
import { useStageTransport } from '~/composables/useStageTransport'
import { toast } from '~/composables/useToast'
import { useVideoSound } from '~/composables/useVideoSound'
import { chapterAt, chaptersForScript, nextChapter, prevChapter } from '~/lib/chapters'
import { effectiveMeta } from '~/lib/entryInfo'
import { KEYS } from '~/lib/persist'
import { DOCK_PRESETS, dockRoomFreed, TEMPO_ICON, TEMPO_STEPS, TEMPO_TEXT, TEMPO_WORDS } from '~/lib/playerControls'
import { getStrip } from '~/lib/previews'
import { MAX_INTENSITY, MIN_INTENSITY } from '~/lib/scriptScale'
import { ensureThumb } from '~/lib/thumbs'
import { formatTime } from '~/lib/time'
import { cancelPaint, requestPaint } from '~/lib/videoSolo'
import { vrFormat } from '~/lib/vrFormat'
import { useAudioStore } from '~/stores/audio'
import { useClipRunStore } from '~/stores/clipRunStore'
import { useHotkeyStore } from '~/stores/hotkeyStore'
import { useLibraryStore } from '~/stores/libraryStore'
import { MOTION_SOURCES, useMotionStore } from '~/stores/motionStore'
import { usePlaybackStore } from '~/stores/playbackStore'
import { usePlayerStore } from '~/stores/playerStore'
import { useQueueStore } from '~/stores/queueStore'
import { useRecordingStore } from '~/stores/recordingStore'
import { useScriptStore } from '~/stores/scriptStore'
import { useSessionControlStore } from '~/stores/sessionControlStore'
import { useUiStore } from '~/stores/uiStore'
import EdgeBadge from './EdgeBadge.vue'
import FunscriptTimeline from './FunscriptTimeline.vue'
import LoopControls from './LoopControls.vue'
import PlayerClock from './PlayerClock.vue'
import PlayPauseIcon from './PlayPauseIcon.vue'
import ScriptOffsetControl from './ScriptOffsetControl.vue'
import ScrubPreview from './ScrubPreview.vue'
import SoundControl from './SoundControl.vue'
import SpeedControl from './SpeedControl.vue'
import SubtitleControl from './SubtitleControl.vue'
import VrControls from './VrControls.vue'

/**
 * The dock: what is playing, the transport, and the session's vital signs.
 *
 * Always on screen, whichever view owns the stage. On the player view the
 * script timeline spans its top edge, with the script's chapters beside it;
 * elsewhere a slim progress line does.
 * The right side gives way as the window narrows: tools go into an overflow
 * menu first, then the status readouts, then the volume slider.
 * Each control can be hidden, or a preset picked (lib/playerControls):
 * Settings → Player controls, or right-click the dock.
 */
const ui = useUiStore()
const hotkeys = useHotkeyStore()
const popout = usePopout()
const player = usePlayerStore()
const playback = usePlaybackStore()
/** A boosted video shows its Sound button whatever the preset: sound over 100% is never hidden. */
const sound = useVideoSound()
const queue = useQueueStore()
const clipRun = useClipRunStore()
const scriptStore = useScriptStore()
const library = useLibraryStore()
const anyDevice = useAnyDevice()
const motion = useMotionStore()
const audio = useAudioStore()
const director = useAutoDirector()
const binaural = useBinauralBeats()
const control = useSessionControlStore()
const sessionActions = useSessionActions()
const rec = useRecordingStore()

const heatmap = useLocalStorage(KEYS.timelineHeatmap.key, true)
const controls = usePlayerControls()
const show = (id: DockItem) => controls.dock.value.has(id)
const quick = useQuickControls()
/** Plugins' commands picked as buttons (Settings → Player controls). */
const pluginButtons = computed(() => controls.pluginDock.value)

// ─── Strokes: as written, doubled, halved (the stroke script's tweak) ────────
const showTempo = computed(() => show('tempo') && !!scriptStore.primaryScript)
const tempoTip = computed(() => `Double / half strokes: ${TEMPO_WORDS[quick.tempo.value]} · click for ${{
  'as-is': 'double, then half (the script\'s own tempo)',
  'double': 'half',
  'half': 'as written',
}[quick.tempo.value]}`)
const TEMPO_OPTIONS = TEMPO_STEPS.map(value => ({ value, label: { 'as-is': 'As written', 'double': 'Double', 'half': 'Half' }[value] }))
const tempoModel = computed({
  get: () => quick.tempo.value,
  set: (v: typeof TEMPO_STEPS[number]) => {
    const s = scriptStore.primaryScript
    if (s)
      scriptStore.setTweaks(s.channel, { strokes: v })
  },
})

const stage = useStageTransport()
const hasTrack = computed(() => !!player.videoUrl && (!stage.value || playback.external?.owner === ui.pluginView))
const playing = computed(() => stage.value?.playing ?? player.isPlaying)
const title = computed(() => {
  if (playback.currentEntry)
    return playback.currentEntry.basename
  const name = player.videoPath?.split(/[\\/]/).pop() ?? ''
  return name.replace(/\.[^.]+$/, '')
})
const axes = computed(() => [...new Set(scriptStore.activeScripts.map(s => s.channel))])
// A running programme always has a next clip.
const canNext = computed(() => !!playback.takeover || queue.hasNext || director.enabled.value)

// ─── Thumbnail ───────────────────────────────────────────────────────────────
const thumb = ref<string | null>(null)
watch(() => [playback.trackSeq, playback.currentEntry?.thumbnailUrl] as const, () => {
  const e = playback.currentEntry
  thumb.value = e?.thumbnailUrl ?? null
  // Lands in entry.thumbnailUrl, which this watch is already following.
  if (e && !e.thumbnailUrl)
    void ensureThumb(e).catch(() => {})
}, { immediate: true })

// ─── Rating ──────────────────────────────────────────────────────────────────
const rating = computed(() => (playback.currentEntry ? effectiveMeta(playback.currentEntry).rating ?? 0 : 0))
async function rate(stars: number | null) {
  const e = playback.currentEntry
  if (!e)
    return
  // The stars it has already, picked again: none.
  if (!await library.setRating(e, stars === rating.value ? null : stars))
    toast.error('Could not save the rating')
}

// ─── Chapters ────────────────────────────────────────────────────────────────
const { analysis, source } = useScriptAnalysis()
const chapters = computed(() => chaptersForScript(source.value, player.videoDuration, analysis.value?.peaks, playback.scriptMetadata))
const currentChapter = computed(() =>
  chapters.value.length > 1 ? chapterAt(chapters.value, player.currentTime * 1000) : null)
const chaptersByAuthor = computed(() => chapters.value[0]?.source === 'author')
const fastestChapter = computed(() => Math.max(0.5, ...chapters.value.map(c => c.avgSpeed)))

/** Data colours for chapter kinds: calm to hot, like the heatmap. */
const KIND_DOT: Record<Chapter['kind'], string> = {
  break: 'bg-fg-faint',
  slow: 'bg-info',
  medium: 'bg-ok',
  fast: 'bg-warn',
  peak: 'bg-danger',
}

function skipChapter(dir: -1 | 1) {
  const ms = player.currentTime * 1000
  const c = dir > 0 ? nextChapter(chapters.value, ms) : prevChapter(chapters.value, ms)
  if (c)
    playback.seek(c.start / 1000)
}

function isLooping(c: Chapter) {
  return player.loopActive
    && Math.abs((player.loopStart ?? -1) - c.start / 1000) < 0.05
    && Math.abs((player.loopEnd ?? -1) - c.end / 1000) < 0.3
}

function loopChapter(c: Chapter) {
  if (isLooping(c)) {
    player.loopEnabled = false
    return
  }
  const a = c.start / 1000
  // A loop end at the very end would never be reached before the video ends.
  const b = player.videoDuration > 1 ? Math.min(c.end / 1000, player.videoDuration - 0.25) : c.end / 1000
  player.setLoopStart(a)
  player.setLoopEnd(b)
  player.loopEnabled = true
  if (player.currentTime < a || player.currentTime >= b)
    playback.seek(a)
  toast(`Looping ${c.name}`, { detail: `${formatTime(a)} – ${formatTime(b)}`, icon: 'i-carbon-repeat', key: 'loop' })
}

// ─── Intensity knob ──────────────────────────────────────────────────────────
const knobModel = computed({
  get: () => control.intensityScale,
  set: (v: number) => control.setIntensityScale(v),
})
const knobPct = computed(() => Math.round(control.intensityScale * 100))
const knobTip = computed(() => ({
  text: 'Intensity — shortens and slows scripts and generated motion, on the same beats. Double-click for full.',
  kbd: hotkeys.tip('intensity-down', 'intensity-up'),
}))

function onKnobWheel(e: WheelEvent) {
  e.preventDefault()
  control.nudgeIntensity(e.deltaY < 0 ? KNOB_STEP : -KNOB_STEP)
}

// ─── Volume ──────────────────────────────────────────────────────────────────
const volumeModel = computed({
  get: () => (player.isMuted ? 0 : player.volume),
  set: (v: number) => playback.setVolume(v),
})
const volumeIcon = computed(() => {
  if (player.isMuted || player.volume === 0)
    return 'i-carbon-volume-mute'
  return player.volume < 0.5 ? 'i-carbon-volume-down' : 'i-carbon-volume-up'
})

function onVolumeWheel(e: WheelEvent) {
  e.preventDefault()
  const step = e.deltaY < 0 ? 0.05 : -0.05
  playback.setVolume(Math.round(Math.max(0, Math.min(1, player.volume + step)) * 100) / 100)
}

// ─── Status: device, motion, binaural ───────────────────────────────────────
const motionLabel = computed(() => {
  if (!motion.enabled)
    return 'Off'
  return MOTION_SOURCES.find(s => s.id === motion.source)?.label ?? motion.source
})

/* eslint-disable vue/one-component-per-file -- two tiny render-only readouts,
   kept here because they exist only to isolate re-renders from the dock. */
/**
 * Live stroke meter. Its own component so following the stroke position, which
 * moves every frame, touches these few bars rather than the whole dock: and
 * not through a render either. Each bar is full height and scaled, so a
 * change is the compositor's work alone, written when the browser paints
 * next and, with the video on its own (fullscreen, popped out), a few times a
 * second (lib/videoSolo). Nothing runs while the position stands still.
 */
const METER_BARS = 9
const MotionMeter = defineComponent({
  name: 'MotionMeter',
  setup() {
    const m = useMotionStore()
    const root = ref<HTMLElement | null>(null)
    const shown: string[] = []
    let frame: number | null = null
    function paint() {
      frame = null
      const bars = root.value?.children
      if (!bars)
        return
      for (let i = 0; i < bars.length; i++) {
        const d = Math.abs(i / (METER_BARS - 1) - m.currentPos)
        const scale = `scaleY(${Math.max(0.18, 1 - d * 2.4).toFixed(2)})`
        if (shown[i] !== scale) {
          shown[i] = scale
          ;(bars[i] as HTMLElement).style.transform = scale
        }
      }
    }
    function paintSoon() {
      if (frame === null)
        frame = requestPaint(paint)
    }
    watch(() => m.currentPos, paintSoon, { flush: 'sync' })
    onMounted(paint)
    onBeforeUnmount(() => frame !== null && cancelPaint(frame))
    return () => h('span', { 'ref': root, 'class': 'flex gap-px h-3.5 w-10 items-end', 'aria-hidden': 'true' }, Array.from({ length: METER_BARS }, () =>
      h('span', { class: ['rounded-[1px] flex-1 h-full origin-bottom transition-transform duration-75', m.running ? 'bg-ok' : 'bg-fg/18'] })))
  },
})

const MotionRate = defineComponent({
  name: 'MotionRate',
  setup() {
    const m = useMotionStore()
    return () => h('span', { class: 'num text-fg-muted' }, m.running ? `${m.currentSpm.toFixed(0)} spm` : '—')
  },
})

function toggleBinaural() {
  if (audio.isPlaying.value) {
    binaural.stop()
    audio.isPlaying.value = false
  }
  else {
    if (binaural.start(audio.baseFrequency.value, audio.beatDelta.value, audio.volume.value, audio.waveType.value))
      audio.isPlaying.value = true
  }
}

/** The beat, as the dock's chip says it: "6", "7.5". */
const binauralHz = computed(() => String(Number(audio.beatDelta.value.toFixed(1))))
const binauralLabel = computed(() => `${audio.baseFrequency.value} Hz · Δ${audio.beatDelta.value.toFixed(1)}`)

// ─── Slim progress (off the player view) ────────────────────────────────────
const scrubEl = ref<HTMLElement | null>(null)
const scrubHover = ref(false)
const scrubX = ref(0)
const scrubbing = ref(false)
const scrubW = useElementSize(scrubEl).width

/** The second the slim bar last said to a screen reader: written when it changes, not through a render. */
let scrubSaid = ''
const { redraw: redrawScrub } = useSmoothPlayhead((t) => {
  const el = scrubEl.value
  if (!el)
    return
  const d = player.videoDuration
  const said = `${Math.floor(t)}/${Math.round(d)}`
  if (said !== scrubSaid || !el.hasAttribute('aria-valuetext')) {
    scrubSaid = said
    el.setAttribute('aria-valuenow', String(Math.floor(t)))
    el.setAttribute('aria-valuetext', `${formatTime(t, '0:00')} of ${formatTime(d, '0:00')}`)
  }
  if (scrubbing.value)
    return
  el.style.setProperty('--p', String(d > 0 ? Math.min(1, t / d) : 0))
})
watch(scrubEl, el => el && redrawScrub())

function scrubFraction(clientX: number) {
  const r = scrubEl.value?.getBoundingClientRect()
  return r && r.width ? Math.max(0, Math.min(1, (clientX - r.left) / r.width)) : 0
}

let seekRaf = 0
let pendingSeek = 0
function scrubTo(clientX: number) {
  const f = scrubFraction(clientX)
  scrubEl.value?.style.setProperty('--p', String(f))
  pendingSeek = f * player.videoDuration
  if (seekRaf)
    return
  seekRaf = requestAnimationFrame(() => {
    seekRaf = 0
    playback.seek(pendingSeek)
  })
}

function onScrubDown(e: PointerEvent) {
  if (e.button !== 0 || player.videoDuration <= 0)
    return
  scrubEl.value?.setPointerCapture(e.pointerId)
  scrubbing.value = true
  scrubTo(e.clientX)
}
function onScrubMove(e: PointerEvent) {
  const r = scrubEl.value?.getBoundingClientRect()
  if (r)
    scrubX.value = Math.max(0, Math.min(r.width, e.clientX - r.left))
  if (scrubbing.value)
    scrubTo(e.clientX)
}
function onScrubUp(e: PointerEvent) {
  if (scrubEl.value?.hasPointerCapture(e.pointerId))
    scrubEl.value.releasePointerCapture(e.pointerId)
  setTimeout(() => (scrubbing.value = false), 120)
}
const scrubHoverTime = computed(() => (scrubW.value ? (scrubX.value / scrubW.value) * player.videoDuration : 0))
const scrubChapter = computed(() =>
  chapters.value.length > 1 ? chapterAt(chapters.value, scrubHoverTime.value * 1000) : null)
const scrubStrip = computed(() => getStrip(playback.currentEntry))
/** Half the hover card's width, to keep it on screen at the edges. */
const scrubCardHalf = computed(() => (scrubStrip.value ? 82 : 48))

// ─── Responsive right side ───────────────────────────────────────────────────
/**
 * How much the right side can show, from the room it actually has. Tools
 * (speed, loop, offset, 180°) fold away first, then the status readouts,
 * then the volume slider and the shuffle/repeat toggles.
 */
const rightEl = ref<HTMLElement | null>(null)
const rightW = useElementSize(rightEl).width
const guessedLevel = computed(() => {
  // A running edge's countdown pill is wider than the idle button; what the
  // viewer hid leaves its room to the rest.
  const plugged = pluginButtons.value.length ? pluginButtons.value.length * 30 + 13 : 0
  const w = rightW.value - (control.phase !== 'idle' ? 170 : 0) + dockRoomFreed(controls.dock.value) - plugged
  if (!rightW.value)
    return 0
  if (w >= 800)
    return 0
  if (w >= 620)
    return 1
  if (w >= 300)
    return 2
  return 3
})
/**
 * The widths above are a guess, and what's on the right varies (readouts, an
 * edge, plugin buttons, an open drawer narrowing the bar). When the row still
 * doesn't fit, it would spill left over the transport and the time, so fold
 * one step more until it does. Anything that changes the room or the contents
 * starts over from the guess.
 */
const squeeze = ref(0)
const level = computed(() => Math.min(3, guessedLevel.value + squeeze.value))
watch([rightW, () => control.phase, () => pluginButtons.value.length, () => controls.dock.value], () => {
  squeeze.value = 0
})
/** The row is right-aligned, so it spills out on the left, which scrollWidth doesn't count: look at where the children start. */
function overflows(el: HTMLElement) {
  if (el.scrollWidth > el.clientWidth + 1)
    return true
  const left = el.getBoundingClientRect().left
  for (const kid of el.children) {
    const r = kid.getBoundingClientRect()
    if (r.width && r.left < left - 1)
      return true
  }
  return false
}
function checkFit() {
  const el = rightEl.value
  if (el && level.value < 3 && overflows(el)) {
    squeeze.value++
    return true
  }
  return false
}
watch(level, () => nextTick(checkFit))
/**
 * And whenever what is on the right changes: a control coming or going, or
 * one of them growing (a recording's chip, an edge's countdown). Looked at
 * once, at the next frame, where the layout is worked out anyway; measuring
 * after every render of the dock made the browser lay it out twice each time.
 */
let fitFrame = 0
function fitSoon() {
  if (fitFrame)
    return
  fitFrame = requestAnimationFrame(async () => {
    // Each fold changes the row, so look again before the frame is painted.
    for (let i = 0; i < 3 && checkFit(); i++)
      await nextTick()
    fitFrame = 0
  })
}
let fitSizes: ResizeObserver | null = null
let fitKids: MutationObserver | null = null
function watchKids(el: HTMLElement) {
  fitSizes?.disconnect()
  for (const kid of el.children)
    fitSizes?.observe(kid)
}
watch(rightEl, (el) => {
  fitSizes?.disconnect()
  fitKids?.disconnect()
  fitSizes = fitKids = null
  if (!el || typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined')
    return
  fitSizes = new ResizeObserver(fitSoon)
  fitKids = new MutationObserver(() => {
    watchKids(el)
    fitSoon()
  })
  fitKids.observe(el, { childList: true })
  watchKids(el)
}, { immediate: true, flush: 'post' })
onBeforeUnmount(() => {
  fitSizes?.disconnect()
  fitKids?.disconnect()
  cancelAnimationFrame(fitFrame)
})
const showTools = computed(() => level.value === 0)
const showStatus = computed(() => level.value <= 1)
const showVolumeSlider = computed(() => level.value <= 2)
const showModes = computed(() => level.value <= 2)
const TOOLS: DockItem[] = ['speed', 'tempo', 'loop', 'offset', 'vr']
const STATUS: DockItem[] = ['device', 'motion', 'binaural']
const anyTools = computed(() => TOOLS.some(show))
const anyStatus = computed(() => STATUS.some(show))
/** What the overflow menu holds: the controls shown that the width folded away. */
const more = computed(() => ({
  modes: !stage.value && !showModes.value && (show('shuffle') || show('repeat')),
  knob: !showStatus.value && show('intensity'),
  status: !showStatus.value && anyStatus.value,
  tools: !showTools.value && anyTools.value,
}))
const needsOverflow = computed(() => Object.values(more.value).some(Boolean))

// ─── Customizing: right-click the dock ───────────────────────────────────────
const menu = ref<{ x: number, y: number, items: MenuItem[] } | null>(null)

function openCustomize() {
  ui.settingsSection = 'controls'
  ui.settingsOpen = true
}

function onDockMenu(e: MouseEvent) {
  const preset = controls.prefs.value.dock.preset
  menu.value = {
    x: e.clientX,
    y: e.clientY,
    items: [
      { label: 'The bar shows', heading: true },
      ...DOCK_PRESETS.map(p => ({ label: p.label, hint: p.hint, checked: preset === p.id, run: () => controls.setDockPreset(p.id) })),
      { label: 'Your own', checked: preset === 'custom', run: () => controls.setDockPreset('custom') },
      { separator: true },
      { label: 'Cool down after I came', hint: 'Eases down over 20 s, then pauses', checked: coolAfterFinish.value, run: () => (coolAfterFinish.value = !coolAfterFinish.value) },
      { label: 'Customize the bar…', icon: 'i-carbon-settings-adjust', run: openCustomize },
    ],
  }
}
</script>

<template>
  <footer class="np-dock border-t border-edge bg-surface-900 shrink-0 relative z-30">
    <!-- Slim progress along the top edge, off the player view -->
    <div
      v-if="!ui.onPlayer && hasTrack"
      ref="scrubEl"
      class="group/scrub h-3 cursor-pointer inset-x-0 absolute z-1 -top-1.5"
      role="slider"
      aria-label="Seek"
      :aria-valuemin="0"
      :aria-valuemax="Math.round(player.videoDuration)"
      @pointerdown="onScrubDown"
      @pointermove="onScrubMove"
      @pointerup="onScrubUp"
      @pointercancel="onScrubUp"
      @pointerenter="scrubHover = true"
      @pointerleave="scrubHover = false"
    >
      <div class="bg-fg/10 h-[2px] transition-[height] inset-x-0 top-1/2 absolute duration-150 group-hover/scrub:h-1.5 -translate-y-1/2">
        <div v-if="scrubHover" class="bg-fg/12 inset-y-0 left-0 absolute" :style="{ width: `${scrubX}px` }" />
        <div class="np-fill bg-accent h-full w-full origin-left inset-y-0 left-0 absolute" />
      </div>
      <span class="np-knob rounded-full bg-fg opacity-0 h-3 w-3 shadow-[var(--shadow-md)] transition-opacity top-1/2 absolute group-hover/scrub:opacity-100 -translate-x-1/2 -translate-y-1/2" />
      <Transition name="t-fade">
        <div
          v-if="scrubHover && player.videoDuration > 0"
          class="text-fg mb-1 rounded-[var(--radius-md)] bg-surface-700 pointer-events-none ring-1 ring-edge shadow-[var(--shadow-lg)] bottom-full absolute overflow-hidden -translate-x-1/2"
          :style="{ left: `${Math.max(scrubCardHalf, Math.min(scrubW - scrubCardHalf, scrubX))}px` }"
        >
          <div v-if="scrubStrip && playback.currentEntry" class="bg-black w-40 aspect-video relative">
            <ScrubPreview :entry="playback.currentEntry" :progress="scrubHoverTime / player.videoDuration" />
          </div>
          <div class="text-[11px] font-medium px-2 flex gap-1.5 h-6 whitespace-nowrap items-center" :class="scrubStrip ? 'max-w-40' : 'max-w-60'">
            <span class="num">{{ formatTime(scrubHoverTime, '0:00') }}</span>
            <template v-if="scrubChapter">
              <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="KIND_DOT[scrubChapter.kind]" />
              <span class="truncate">{{ scrubChapter.name }}</span>
            </template>
          </div>
        </div>
      </Transition>
    </div>

    <!-- Script timeline across the top, on the player view -->
    <Transition name="t-collapse">
      <div v-if="ui.onPlayer && hasTrack" class="np-tl">
        <div class="np-tl-inner min-h-0">
          <div class="px-4 pt-2.5 flex gap-2 items-center">
            <FunscriptTimeline class="flex-1 h-11" :heatmap="heatmap" />

            <!-- Chapters: skip either way, or pick from the list -->
            <div v-if="chapters.length > 1 && (show('chapters') || show('peaks'))" class="flex shrink-0 gap-0.5 items-center">
              <template v-if="show('chapters')">
                <UiIconButton icon="i-carbon-skip-back-outline" label="Previous chapter" :kbd="hotkeys.tip('chapter-prev')" size="xs" @click="skipChapter(-1)" />
                <UiPopover placement="top" align="end" width="320px">
                  <template #trigger="{ toggle, open }">
                    <button
                      type="button"
                      class="text-[11.5px] px-2 focusable rounded-[var(--radius-sm)] flex gap-1.5 h-6 max-w-36 pressable items-center"
                      :class="open ? 'bg-fg/8 text-fg' : 'text-fg-muted hover:text-fg hover:bg-fg/7'"
                      :aria-label="`Chapters: ${currentChapter?.name ?? 'none'}`"
                      :aria-expanded="open"
                      @click="toggle"
                    >
                      <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="currentChapter ? KIND_DOT[currentChapter.kind] : 'bg-fg-faint'" />
                      <Transition name="t-fade" mode="out-in">
                        <span :key="currentChapter?.index ?? -1" class="truncate">{{ currentChapter?.name ?? 'Chapters' }}</span>
                      </Transition>
                      <span v-if="currentChapter" class="text-fg-faint num shrink-0">{{ currentChapter.index + 1 }}/{{ chapters.length }}</span>
                    </button>
                  </template>

                  <div class="flex flex-col gap-2">
                    <div class="px-1 flex gap-2 items-baseline justify-between">
                      <span class="eyebrow">Chapters</span>
                      <span class="hint">{{ chaptersByAuthor ? 'The script\'s own' : 'Made by playhound' }}</span>
                    </div>
                    <div class="scroll-y flex flex-col gap-0.5 max-h-[50vh]">
                      <div
                        v-for="c in chapters"
                        :key="c.index"
                        class="group/ch pr-1 rounded-[var(--radius-sm)] flex gap-1 transition-colors items-center"
                        :class="c === currentChapter ? 'bg-accent-soft' : 'hover:bg-fg/6'"
                      >
                        <button
                          type="button"
                          class="pl-2 text-left focusable rounded-[var(--radius-sm)] flex flex-1 gap-2 h-8 min-w-0 items-center"
                          @click="playback.seek(c.start / 1000)"
                        >
                          <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="KIND_DOT[c.kind]" />
                          <span class="text-[12.5px] flex-1 truncate" :class="c === currentChapter ? 'text-accent-300 font-medium' : 'text-fg'">{{ c.name }}</span>
                          <span
                            v-tip="`Average speed ${Math.round(c.avgSpeed * 100)}${c.avgSpm ? ` · ${Math.round(c.avgSpm)} strokes/min` : ''}`"
                            class="rounded-full bg-fg/8 shrink-0 h-1 w-8 overflow-hidden"
                          >
                            <span class="rounded-full h-full block" :class="KIND_DOT[c.kind]" :style="{ width: `${Math.min(100, (c.avgSpeed / fastestChapter) * 100)}%` }" />
                          </span>
                          <span class="text-[11px] text-fg-faint num text-right shrink-0 w-10">{{ formatTime(c.start / 1000) }}</span>
                        </button>
                        <UiIconButton
                          icon="i-carbon-repeat"
                          :label="isLooping(c) ? 'Stop looping' : 'Loop this chapter'"
                          size="xs"
                          :active="isLooping(c)"
                          :class="isLooping(c) ? '' : 'opacity-0 group-hover/ch:opacity-100 focus-visible:opacity-100'"
                          @click="loopChapter(c)"
                        />
                      </div>
                    </div>
                    <p v-if="!chaptersByAuthor" class="hint px-1">
                      This script has no chapters written in it, so these follow how fast it moves.
                    </p>
                    <p class="hint px-1">
                      <UiKbd>,</UiKbd> <UiKbd>.</UiKbd> skip chapters · right-click the timeline to loop one
                    </p>
                  </div>
                </UiPopover>
                <UiIconButton icon="i-carbon-skip-forward-outline" label="Next chapter" :kbd="hotkeys.tip('chapter-next')" size="xs" @click="skipChapter(1)" />
                <div v-if="show('peaks') || show('heatmap')" class="mx-1 divider-x" />
              </template>
              <template v-if="show('peaks')">
                <UiIconButton icon="i-carbon-fire" label="Next peak" :kbd="hotkeys.tip('next-peak')" size="xs" @click="sessionActions.nextPeak()" />
                <UiIconButton icon="i-carbon-flag-filled" label="Finish — the most intense part" :kbd="hotkeys.tip('finish')" size="xs" @click="sessionActions.finish()" />
                <div v-if="show('heatmap')" class="mx-1 divider-x" />
              </template>
            </div>

            <UiIconButton
              v-if="show('heatmap')"
              icon="i-carbon-chart-histogram"
              label="Speed heatmap on the timeline"
              size="xs"
              :active="heatmap"
              @click="heatmap = !heatmap"
            />
          </div>
        </div>
      </div>
    </Transition>

    <div class="px-4 gap-4 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1.4fr)] h-[var(--dock-h)] items-center" @contextmenu.prevent="onDockMenu">
      <!-- ═══ Now playing ═══ -->
      <div class="flex gap-2 min-w-0 items-center">
        <div v-if="stage" class="flex gap-3 min-w-0 items-center">
          <span class="i-carbon-image text-lg text-accent shrink-0" />
          <span class="text-sm font-semibold truncate">{{ stage.title }}</span>
          <UiBadge v-if="stage.item" size="xs">
            {{ stage.item }}
          </UiBadge>
        </div>
        <template v-else-if="hasTrack">
          <button
            type="button"
            class="group/np p-1 text-left focusable rounded-[var(--radius-md)] flex gap-3 min-w-0 transition-colors items-center -m-1"
            :class="ui.onPlayer ? 'cursor-default' : 'hover:bg-fg/5'"
            :aria-label="ui.onPlayer ? title : `Open the player: ${title}`"
            @click="ui.openView('player')"
          >
            <div
              v-if="level < 3"
              class="rounded-[var(--radius-sm)] bg-surface-800 shrink-0 h-[46px] w-[82px] ring-1 ring-edge relative overflow-hidden"
            >
              <Transition name="t-fade">
                <img v-if="thumb" :key="thumb" :src="thumb" alt="" class="h-full w-full inset-0 absolute object-cover">
              </Transition>
              <span v-if="!thumb" :class="player.audioOnly ? 'i-carbon-music' : 'i-carbon-video'" class="text-[18px] text-fg-faint left-1/2 top-1/2 absolute -translate-x-1/2 -translate-y-1/2" />
              <!-- Equaliser while playing -->
              <span v-if="player.isPlaying && !playback.loading" class="p-0.5 rounded-[3px] bg-black/55 flex gap-[2px] h-3.5 items-end bottom-1 left-1 absolute">
                <span v-for="i in 3" :key="i" class="np-eq rounded-[1px] bg-white h-full w-[2px] origin-bottom" :style="{ animationDelay: `${i * -0.27}s` }" />
              </span>
              <span v-if="playback.loading" class="text-white bg-black/50 center inset-0 absolute">
                <UiSpinner :size="16" />
              </span>
              <span
                v-else-if="!ui.onPlayer"
                class="text-[16px] text-white bg-black/50 opacity-0 center transition-opacity inset-0 absolute group-hover/np:opacity-100"
              >
                <span class="i-carbon-maximize" />
              </span>
            </div>
            <div class="min-w-0">
              <Transition name="np-swap" mode="out-in">
                <div :key="playback.trackSeq" class="min-w-0">
                  <p class="text-[13px] text-fg leading-tight font-medium truncate">
                    {{ title }}
                  </p>
                  <div class="text-[11.5px] text-fg-faint mt-1.5 flex gap-1.5 min-w-0 items-center">
                    <span v-if="playback.loading" class="skeleton rounded-[var(--radius-xs)] h-4 w-16" />
                    <UiBadge
                      v-else-if="axes.length"
                      v-tip="axes.join(' · ')"
                      tone="accent"
                      size="xs"
                      icon="i-carbon-activity"
                      class="num"
                    >
                      {{ axes.length === 1 ? axes[0] : `${axes.length} axes` }}
                    </UiBadge>
                    <UiBadge v-else size="xs">
                      No script
                    </UiBadge>
                    <UiBadge v-if="playback.currentEntry?.scriptType === 'merged'" size="xs">
                      merged
                    </UiBadge>
                    <UiBadge v-if="scriptStore.anyEdited" v-tip="'Edited, not saved yet'" tone="warn" size="xs">
                      edited
                    </UiBadge>
                    <UiBadge v-else-if="scriptStore.anyTweaked" v-tip="'Tweaked for this video in the Scripts panel'" tone="info" size="xs">
                      tweaked
                    </UiBadge>
                    <UiBadge v-if="clipRun.active" v-tip="clipRun.label" tone="accent" size="xs" icon="i-carbon-cut" class="num" :class="clipRun.aside ? 'opacity-60' : ''">
                      Clip {{ clipRun.position.at }}/{{ clipRun.position.of }}
                    </UiBadge>
                    <span v-else-if="queue.length > 1" class="num truncate">{{ queue.pos + 1 }} / {{ queue.length }}</span>
                  </div>
                </div>
              </Transition>
            </div>
          </button>
          <UiIconButton
            v-if="playback.canStar && show('star')"
            :icon="playback.starred ? 'i-carbon-star-filled' : 'i-carbon-star'"
            :label="playback.starred ? 'Unstar' : 'Star'"
            :kbd="hotkeys.tip('star')"
            size="sm"
            :class="playback.starred ? '!text-warn' : ''"
            @click="playback.toggleStar()"
          />
          <UiPopover v-if="playback.currentEntry && show('rating')" placement="top" align="start">
            <template #trigger="{ toggle, open }">
              <button
                v-tip="rating ? `Rated ${rating} of 5` : 'Rate it'"
                type="button"
                class="text-[12px] px-1 focusable rounded-[var(--radius-sm)] flex shrink-0 gap-1 h-7 min-w-7 pressable items-center justify-center"
                :class="open ? 'bg-fg/8 text-fg' : rating ? 'text-warn hover:bg-fg/7' : 'text-fg-muted hover:text-fg hover:bg-fg/7'"
                :aria-label="rating ? `Rating: ${rating} of 5` : 'Rate it'"
                :aria-expanded="open"
                data-testid="dock-rating"
                @click="toggle"
              >
                <span class="i-carbon-star-review text-[15px]" />
                <span v-if="rating" class="num">{{ rating }}</span>
              </button>
            </template>
            <template #default="{ close }">
              <div class="flex gap-0.5 items-center" role="group" aria-label="Rating">
                <button
                  v-for="s in 5"
                  :key="s"
                  type="button"
                  class="text-[20px] focusable rounded center h-7 w-7 pressable"
                  :class="rating >= s ? 'text-warn' : 'text-fg-faint hover:text-fg-muted'"
                  :aria-label="`${s} star${s === 1 ? '' : 's'}`"
                  :aria-pressed="rating === s"
                  @click="rate(s); close()"
                >
                  <span :class="rating >= s ? 'i-carbon-star-filled' : 'i-carbon-star'" />
                </button>
                <UiIconButton v-if="rating" icon="i-carbon-close" label="No rating" size="xs" @click="rate(null); close()" />
              </div>
            </template>
          </UiPopover>
          <UiIconButton
            v-if="clipRun.active"
            icon="i-carbon-stop-filled-alt"
            label="Stop playing clips"
            size="sm"
            @click="clipRun.stop()"
          />
        </template>

        <!-- A first video on its way (a stream waiting on its address): not "Nothing playing" -->
        <div v-else-if="playback.loading" class="flex gap-3 min-w-0 items-center" role="status">
          <div class="text-fg-muted rounded-[var(--radius-sm)] bg-surface-800 center shrink-0 h-[46px] w-[82px] ring-1 ring-edge">
            <UiSpinner :size="16" />
          </div>
          <div class="min-w-0">
            <p class="text-[13px] text-fg-muted font-medium">
              Opening…
            </p>
            <span class="skeleton mt-1.5 rounded-[var(--radius-xs)] h-4 w-16 block" />
          </div>
        </div>

        <div v-else class="flex gap-3 min-w-0 items-center">
          <div class="text-fg-faint border border-edge-strong rounded-[var(--radius-sm)] border-dashed center shrink-0 h-[46px] w-[82px]">
            <span class="i-carbon-music text-[18px]" />
          </div>
          <div class="min-w-0">
            <p class="text-[13px] text-fg-muted font-medium">
              Nothing playing
            </p>
            <button
              v-if="!ui.onPlayer || library.hasVideos"
              type="button"
              class="text-[11.5px] text-fg-faint mt-1 focusable truncate hover:text-accent-300"
              @click="ui.openView('library')"
            >
              {{ library.hasVideos ? 'Pick something from the library' : 'Open a folder in the library' }}
            </button>
            <p v-else class="text-[11.5px] text-fg-faint mt-1 truncate">
              Drop a video anywhere to play it
            </p>
          </div>
        </div>
      </div>

      <!-- ═══ Transport ═══ -->
      <div class="flex gap-1 items-center">
        <PlayerClock part="elapsed" class="text-[11.5px] text-fg-muted num text-right w-12" :class="hasTrack ? '' : 'opacity-0'" />
        <UiIconButton
          v-if="!stage && showModes && show('shuffle')"
          icon="i-carbon-shuffle"
          :label="queue.shuffle ? 'Shuffle on' : 'Shuffle off'"
          :kbd="hotkeys.tip('shuffle')"
          size="sm"
          :active="queue.shuffle"
          @click="playback.toggleShuffle()"
        />
        <UiIconButton icon="i-carbon-skip-back-filled" label="Previous" :kbd="hotkeys.tip('prev')" size="md" :disabled="!stage && !hasTrack" @click="stage ? stage.previous() : playback.prev()" />
        <button
          type="button"
          class="np-play text-[18px] text-accent-contrast mx-1 focusable rounded-full bg-accent center shrink-0 h-10 w-10 transition-[transform,filter,box-shadow] duration-150 disabled:opacity-40 active:scale-[0.92] hover:brightness-110"
          :disabled="!stage && !hasTrack"
          :aria-label="playing ? 'Pause' : 'Play'"
          @click="stage ? stage.toggle() : playback.togglePlay()"
        >
          <PlayPauseIcon :playing="playing" />
        </button>
        <UiIconButton icon="i-carbon-skip-forward-filled" label="Next" :kbd="hotkeys.tip('next')" size="md" :disabled="!stage && !canNext" @click="stage ? stage.next() : playback.next()" />
        <UiIconButton
          v-if="!stage && showModes && show('repeat')"
          :icon="queue.repeatMode === 'one' ? 'i-carbon-repeat-one' : 'i-carbon-repeat'"
          :label="queue.repeatMode === 'off' ? 'Repeat off' : queue.repeatMode === 'all' ? 'Repeat all' : 'Repeat one'"
          :kbd="hotkeys.tip('repeat')"
          size="sm"
          :active="queue.repeatMode !== 'off'"
          @click="playback.cycleRepeat()"
        />
        <PlayerClock part="end" class="text-[11.5px] text-fg-faint num text-left w-12 hover:text-fg-muted" :class="hasTrack ? '' : 'opacity-0 pointer-events-none'" />
      </div>

      <!-- ═══ Tools and status ═══ -->
      <div ref="rightEl" class="flex gap-1 min-w-0 items-center justify-end">
        <!-- Recording: on screen whichever view is open, and one click stops it -->
        <button
          v-if="rec.recording"
          v-tip="{ text: 'Recording · click to stop', kbd: hotkeys.tip('record') }"
          type="button"
          class="np-chip num !text-danger"
          aria-label="Stop recording"
          @click="rec.stop()"
        >
          <span class="text-danger rounded-full bg-danger shrink-0 h-2 w-2 animate-pulse-dot" />
          {{ formatTime(rec.elapsed) }}
        </button>
        <!-- Session: the edge button and the intensity knob -->
        <EdgeBadge v-if="show('edge') || control.phase !== 'idle'" />
        <UiIconButton v-if="(stage || hasTrack) && show('came')" icon="i-carbon-rain-drop" label="I came — mark it" :kbd="hotkeys.tip('came')" size="sm" class="hover:!text-[#f472b6]" @click="sessionActions.came()" />
        <!-- No script needed: with anything playing, or nothing -->
        <UiIconButton
          v-if="show('mood')"
          icon="i-carbon-magic-wand"
          :label="quick.mood.running.value ? `Stop: playhound is moving it (${quick.mood.mood.value.label})` : `Let playhound move it (${quick.mood.mood.value.label})`"
          size="sm"
          :active="quick.mood.running.value"
          @click="quick.toggleMood()"
        />
        <div
          v-if="showStatus && show('intensity')"
          v-tip="knobTip"
          class="pl-1.5 flex gap-1.5 items-center"
          @wheel="onKnobWheel"
        >
          <span class="i-carbon-meter-alt text-[14px]" :class="knobPct < 100 ? 'text-accent-300' : 'text-fg-muted'" />
          <UiSlider v-model="knobModel" class="w-16" :min="MIN_INTENSITY" :max="MAX_INTENSITY" :step="0.05" :reset="1" hide-value />
          <span class="text-[11.5px] num text-right w-8" :class="knobPct < 100 ? 'text-accent-300' : 'text-fg-muted'">{{ knobPct }}%</span>
        </div>
        <div v-if="show('edge') || show('came') || show('mood') || (showStatus && show('intensity'))" class="mx-1.5 divider-x" />

        <template v-if="showStatus && anyStatus">
          <button
            v-if="show('device')"
            v-tip="anyDevice ? 'Device connected' : 'No device — open the device panel'"
            type="button"
            class="np-chip"
            :class="ui.inspector === 'device' ? 'bg-fg/8 text-fg' : ''"
            @click="ui.toggleInspector('device')"
          >
            <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="anyDevice ? 'bg-ok animate-pulse-dot text-ok' : 'bg-fg/25'" />
            <span class="i-carbon-plug text-[14px]" />
          </button>
          <!-- Only once a monitor is paired; nothing to show otherwise. -->
          <button
            v-if="show('device') && (heartRate.status === 'connected' || heartRate.status === 'reconnecting')"
            v-tip="heartRate.baseline ? `Heart rate · resting ${Math.round(heartRate.baseline)}` : 'Heart rate'"
            type="button"
            class="np-chip num"
            :class="heartRate.status === 'reconnecting' ? 'opacity-50' : ''"
            @click="ui.toggleInspector('device')"
          >
            <span class="i-carbon-favorite-filled text-[13px] text-danger" :style="heartRate.bpm ? { animation: `np-beat ${60 / heartRate.bpm}s ease-out infinite` } : undefined" />
            <span>{{ heartRate.bpm ?? '—' }}</span>
          </button>
          <button
            v-if="show('motion')"
            v-tip="`Motion: ${motionLabel}`"
            type="button"
            class="np-chip"
            :class="ui.inspector === 'motion' ? 'bg-fg/8 text-fg' : ''"
            @click="ui.toggleInspector('motion')"
          >
            <MotionMeter />
            <MotionRate />
          </button>
          <div v-if="show('binaural')" class="flex items-center">
            <button
              v-tip="audio.isPlaying.value ? 'Stop binaural tone' : 'Play binaural tone'"
              type="button"
              class="text-[11px] focusable rounded-[var(--radius-sm)] center h-7 w-6 pressable"
              :class="audio.isPlaying.value ? 'text-info bg-info/14 hover:bg-info/22' : 'text-fg-muted hover:text-fg hover:bg-fg/7'"
              :aria-label="audio.isPlaying.value ? 'Stop binaural tone' : 'Play binaural tone'"
              @click="toggleBinaural"
            >
              <span :class="audio.isPlaying.value ? 'i-carbon-stop-filled-alt' : 'i-carbon-play-filled-alt'" />
            </button>
            <button
              v-tip="`Binaural tone: ${binauralLabel} · open its settings`"
              type="button"
              class="np-chip num"
              :class="[ui.inspector === 'binaural' ? 'bg-fg/8 text-fg' : '', audio.isPlaying.value ? '!text-info' : '']"
              @click="ui.toggleInspector('binaural')"
            >
              <span class="font-sans">Binaural</span> {{ binauralHz }} Hz
              <span v-if="audio.phase.value !== 'idle'" class="font-sans capitalize">· {{ audio.phase.value }}</span>
            </button>
          </div>
          <div class="mx-1.5 divider-x" />
        </template>

        <template v-if="showTools && anyTools">
          <SpeedControl v-if="show('speed')" />
          <button
            v-if="showTempo"
            v-tip="tempoTip"
            type="button"
            class="np-chip font-semibold num !gap-1"
            :class="quick.tempo.value !== 'as-is' ? '!text-accent-300 bg-accent-soft' : ''"
            :aria-label="tempoTip"
            @click="quick.stepTempo()"
          >
            <span :class="TEMPO_ICON" class="text-[13px] shrink-0" />
            {{ TEMPO_TEXT[quick.tempo.value] }}
          </button>
          <LoopControls v-if="show('loop')" />
          <ScriptOffsetControl v-if="show('offset')" />
          <UiPopover v-if="show('vr')" placement="top" align="end" width="260px">
            <template #trigger="{ toggle, open }">
              <button
                v-tip="'Side-by-side VR view'"
                type="button"
                class="text-[11.5px] font-semibold num px-2 focusable rounded-[var(--radius-sm)] h-7 pressable"
                :class="player.sbs180 ? 'text-accent-300 bg-accent-soft' : open ? 'bg-fg/8 text-fg' : 'text-fg-muted hover:text-fg hover:bg-fg/7'"
                :aria-pressed="player.sbs180"
                :aria-expanded="open"
                @click="toggle"
              >
                {{ vrFormat(player.vrFormat).short }}
              </button>
            </template>
            <div class="p-1 flex flex-col gap-3">
              <VrControls always />
            </div>
          </UiPopover>
          <div class="mx-1.5 divider-x" />
        </template>

        <!-- Plugins' commands the viewer put here -->
        <template v-if="pluginButtons.length">
          <button
            v-for="b in pluginButtons"
            :key="b.key"
            v-tip="`${b.command.title} · ${b.plugin.manifest.name}`"
            type="button"
            class="np-plug"
            :class="b.command.pressed ? 'is-on' : ''"
            :aria-label="b.command.title"
            :aria-pressed="b.command.pressed"
            @click="controls.runPlugin(b)"
          >
            <span v-if="b.command.icon" class="plugin-icon" v-html="b.command.icon" />
            <span v-else class="i-carbon-application" />
          </button>
          <div class="mx-1.5 divider-x" />
        </template>

        <SubtitleControl v-if="!stage && hasTrack && show('subtitles')" />
        <SoundControl v-if="!stage && hasTrack && (show('sound') || sound.boosted.value)" />
        <div class="flex gap-1 items-center" @wheel="onVolumeWheel">
          <UiIconButton :icon="volumeIcon" :label="player.isMuted ? 'Unmute' : 'Mute'" :kbd="hotkeys.tip('mute')" size="sm" @click="playback.toggleMute()" />
          <UiSlider
            v-if="showVolumeSlider && show('volume')"
            v-model="volumeModel"
            class="w-22"
            :class="player.isMuted ? 'opacity-50' : ''"
            hide-value
          />
        </div>

        <!-- Sound | the queue and the window -->
        <div class="mx-1.5 divider-x" />
        <UiIconButton
          v-if="show('queue')"
          icon="i-carbon-list-boxes"
          label="Queue"
          :kbd="hotkeys.tip('queue')"
          size="sm"
          :active="ui.inspector === 'queue'"
          @click="ui.toggleInspector('queue')"
        >
          <span
            v-if="queue.upcoming.length"
            class="text-[9.5px] text-accent-contrast leading-[14px] font-semibold num px-1 rounded-full bg-accent h-3.5 min-w-3.5 pointer-events-none absolute -right-0.5 -top-0.5"
          >{{ queue.upcoming.length > 99 ? '99+' : queue.upcoming.length }}</span>
        </UiIconButton>

        <!-- Overflow: whatever the width could not fit -->
        <UiPopover v-if="needsOverflow" placement="top" align="end" width="296px">
          <template #trigger="{ toggle, open }">
            <UiIconButton icon="i-carbon-overflow-menu-horizontal" label="More" size="sm" :active="open" :aria-expanded="open" @click="toggle" />
          </template>
          <div class="np-more p-1 flex flex-col gap-3 max-h-[70vh] overflow-y-auto">
            <section v-if="more.modes" class="flex flex-col gap-1.5">
              <span class="eyebrow">Queue</span>
              <UiSwitch v-if="show('shuffle')" :model-value="queue.shuffle" label="Shuffle" @update:model-value="playback.toggleShuffle()" />
              <div v-if="show('repeat')" class="flex items-center justify-between">
                <span class="text-[13px] text-fg">Repeat</span>
                <button
                  type="button"
                  class="text-[12px] px-2 focusable rounded-[var(--radius-sm)] flex gap-1.5 h-7 pressable items-center"
                  :class="queue.repeatMode !== 'off' ? 'bg-accent-soft text-accent-300' : 'bg-fg/6 text-fg-muted hover:text-fg'"
                  @click="playback.cycleRepeat()"
                >
                  <span :class="queue.repeatMode === 'one' ? 'i-carbon-repeat-one' : 'i-carbon-repeat'" />
                  {{ queue.repeatMode === 'off' ? 'Off' : queue.repeatMode === 'all' ? 'All' : 'One' }}
                </button>
              </div>
            </section>

            <section v-if="more.knob" class="flex flex-col gap-1.5">
              <span class="eyebrow">Session</span>
              <UiSlider
                v-model="knobModel"
                label="Intensity"
                :min="MIN_INTENSITY" :max="MAX_INTENSITY" :step="0.05" :reset="1"
                :format="v => `${Math.round(v * 100)}%`"
                hint="Shortens and slows scripts and generated motion · - / ="
              />
            </section>
            <section v-if="more.status" class="flex flex-col gap-1">
              <span class="eyebrow mb-0.5">Status</span>
              <button v-if="show('device')" type="button" class="np-row" @click="ui.toggleInspector('device')">
                <span class="rounded-full shrink-0 h-1.5 w-1.5" :class="anyDevice ? 'bg-ok' : 'bg-fg/25'" />
                <span class="flex-1">{{ anyDevice ? 'Device connected' : 'No device' }}</span>
                <span class="i-carbon-chevron-right text-fg-faint" />
              </button>
              <button v-if="show('motion')" type="button" class="np-row" @click="ui.toggleInspector('motion')">
                <MotionMeter />
                <span class="flex-1">Motion · {{ motionLabel }}</span>
                <MotionRate />
              </button>
              <div v-if="show('binaural')" class="np-row !pr-1">
                <span class="i-carbon-headphones text-fg-muted" />
                <button type="button" class="text-left flex-1 hover:text-accent-300" @click="ui.toggleInspector('binaural')">
                  Binaural <span class="text-fg-faint num">{{ binauralLabel }}</span>
                </button>
                <UiIconButton
                  :icon="audio.isPlaying.value ? 'i-carbon-stop-filled-alt' : 'i-carbon-play-filled-alt'"
                  :label="audio.isPlaying.value ? 'Stop tone' : 'Play tone'"
                  size="xs"
                  :active="audio.isPlaying.value"
                  @click="toggleBinaural"
                />
              </div>
            </section>

            <template v-if="more.tools">
              <section v-if="show('speed')">
                <SpeedControl inline />
              </section>
              <section v-if="showTempo" class="flex flex-col gap-1.5">
                <span class="eyebrow">Double / half strokes</span>
                <UiSegmented v-model="tempoModel" :options="TEMPO_OPTIONS" size="xs" />
              </section>
              <section v-if="show('loop')">
                <LoopControls inline />
              </section>
              <section v-if="show('offset')">
                <ScriptOffsetControl inline />
              </section>
              <section v-if="show('vr')">
                <VrControls />
              </section>
            </template>
          </div>
        </UiPopover>

        <UiIconButton
          v-if="!stage && show('popout') || popout.active.value"
          :icon="popout.active.value ? 'i-carbon-pop-in' : 'i-carbon-popup'"
          :label="popout.active.value ? 'Back into playhound' : 'Pop out — a small window that stays on top'"
          :kbd="hotkeys.tip('popout')"
          size="sm"
          :active="popout.active.value"
          :disabled="!hasTrack && !popout.active.value"
          @click="playback.togglePopout()"
        />
        <UiIconButton
          icon="i-carbon-maximize"
          label="Fullscreen"
          :kbd="hotkeys.tip('fullscreen')"
          size="sm"
          :disabled="!stage && !hasTrack"
          @click="stage ? stage.fullscreen() : playback.toggleFullscreen()"
        />
      </div>
    </div>
    <UiContextMenu v-model="menu" />
  </footer>
</template>

<style scoped>
@keyframes np-beat {
  0%,
  100% {
    transform: scale(1);
  }
  15% {
    transform: scale(1.25);
  }
}
.np-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
  transition:
    background-color var(--dur-fast),
    color var(--dur-fast),
    transform var(--dur-fast);
}
.np-chip:hover {
  background: color-mix(in srgb, var(--text) 7%, transparent);
  color: var(--text);
}
.np-chip:active {
  transform: scale(0.97);
}
.np-chip:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 60%, transparent);
}

.np-row {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 32px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  color: var(--text);
  text-align: left;
  transition: background-color var(--dur-fast);
}
button.np-row:hover {
  background: color-mix(in srgb, var(--text) 7%, transparent);
}

.np-fill {
  transform: scaleX(var(--p, 0));
}

/* A plugin's command, as a button. */
.np-plug {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  font-size: 16px;
  color: var(--text-muted);
  transition:
    background-color var(--dur-fast),
    color var(--dur-fast),
    transform var(--dur-fast);
}
.np-plug:hover {
  color: var(--text);
  background: color-mix(in srgb, var(--text) 7%, transparent);
}
.np-plug:active {
  transform: scale(0.94);
}
.np-plug:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 60%, transparent);
}
.np-plug.is-on {
  color: var(--accent-light);
  background: var(--accent-soft);
}

/* The overflow menu's sections, a line between each. */
.np-more > section + section {
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.np-knob {
  left: calc(var(--p, 0) * 100%);
}

.np-play {
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.18) inset,
    0 6px 16px -6px var(--accent);
}
.np-play:hover {
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.18) inset,
    0 8px 22px -6px var(--accent);
}

.np-eq {
  animation: ph-eq 0.8s ease-in-out infinite;
}

/* The timeline's hover readout sits above it, so the row only clips while it
   is opening or closing. */
.np-tl.t-collapse-enter-active > .np-tl-inner,
.np-tl.t-collapse-leave-active > .np-tl-inner {
  overflow: hidden;
}

/* Title swaps on track change. */
.np-swap-enter-active,
.np-swap-leave-active {
  transition:
    opacity var(--dur) var(--ease-out),
    transform var(--dur-slow) var(--ease-out);
}
.np-swap-enter-from {
  opacity: 0;
  transform: translateY(6px);
}
.np-swap-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>
